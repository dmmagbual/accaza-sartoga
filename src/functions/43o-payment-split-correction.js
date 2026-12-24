// ---------------------------------------------------------------------------
// Payment correction and replaced-sale void (Danilo, 24 Dec 2026).
// 1. An admin can correct how an in-store sale was paid (cash / bank / e-wallet) while its shift is
//    open and its electronic payment still awaits verification. The order, invoice, revenue, tax and
//    stock stay as they are; one linked entry moves the difference between the receiving accounts.
//    Correcting never verifies: any electronic part still needs a manager's validation.
// 2. A sale entered twice or entered wrongly can be voided without verifying its payment, but only
//    when the sale that replaces it is named. "A sale is a sale": an unpaid sale is never voided,
//    it is recorded as not received.
// ---------------------------------------------------------------------------
const PAYMENT_CORRECTION_ROLES = new Set(["owner", "superadmin", "admin"]);
const REPLACED_SALE_VOID_CAUSES = {duplicate: "Sale recorded twice", wrong_entry: "Entered wrongly and rung again"};
function normalizedPaymentCorrection(change) {
  const row = change && typeof change === "object" ? change : {}, cash = row.cash && typeof row.cash === "object" ? row.cash : {};
  return {
    revision: Math.max(0, Math.trunc(Number(row.revision) || 0)),
    cash: {amount: Financial.money(cash.amount), tendered: Financial.money(cash.tendered)},
    electronic: (Array.isArray(row.electronic) ? row.electronic : []).slice(0, 10).map((item) => ({paymentMethod: financeText(item && item.paymentMethod, 40), receivingAccountId: financeText(item && item.receivingAccountId, 160), amount: Financial.money(item && item.amount), ref: financeText(item && item.ref, 120)})),
    reason: financeText(row.reason, 300),
  };
}
function paymentCorrectionFingerprint(orderId, change) {
  const row = normalizedPaymentCorrection(change);
  return crypto.createHash("sha256").update(JSON.stringify(["payment-correction:v1", String(orderId), row.revision, row.cash.amount.toFixed(2), row.cash.tendered.toFixed(2), row.electronic.map((item) => [item.paymentMethod, item.receivingAccountId, item.amount.toFixed(2), item.ref]), row.reason])).digest("hex");
}
async function assertPaymentCorrectionShiftOpen(db, order) {
  const shiftId = financeKey(order.shiftId, "Shift ID"), [activeSnap, statusSnap] = await Promise.all([db.ref("/posActiveShift").get(), db.ref(`/shifts/${shiftId}/status`).get()]), active = activeSnap.val();
  if (!active || active.id !== shiftId || active.status === "closed" || ["closed", "handover_pending"].includes(statusSnap.val())) throw new HttpsError("failed-precondition", "This sale's shift is already closed, so its cash was counted. Its payment can no longer be corrected here.");
}
async function correctedPaymentRows(db, order, change) {
  const [settings, accountsSnap] = await Promise.all([readPosSettings(db, ["payMethods"]), db.ref("/cfAccounts").get()]);
  const methods = Array.isArray(settings.payMethods) && settings.payMethods.length ? settings.payMethods : [{name: "Bank Transfer"}, {name: "GCash"}, {name: "PayMaya"}], accounts = accountsSnap.val() || {}, rows = [];
  if (change.cash.amount < 0 || change.cash.tendered < 0 || change.electronic.some((item) => !(item.amount > 0))) throw new HttpsError("invalid-argument", "Payment amounts must be greater than zero.");
  if (change.cash.amount > 0) {
    if (change.cash.tendered < change.cash.amount - 0.009) throw new HttpsError("invalid-argument", "Cash received cannot be less than the cash part of the sale.");
    const old = (order.payments || []).filter((row) => row && PaymentVerification.isCashMethod(row.method));
    const same = old.length === 1 && Financial.money(old[0].amount) === change.cash.amount && Financial.money(old[0].tendered) === change.cash.tendered;
    rows.push(same ? Object.assign({}, old[0]) : {method: "Cash", amount: change.cash.amount, tendered: change.cash.tendered, change: Financial.money(change.cash.tendered - change.cash.amount), ref: ""});
  } else if (change.cash.tendered > 0) throw new HttpsError("invalid-argument", "Clear the cash received when no part of the sale was paid in cash.");
  change.electronic.forEach((item) => {
    const method = methods.find((row) => row && row.active !== false && row.cash !== true && !PaymentVerification.isCashMethod(row.name) && String(row.name || "").trim().toLowerCase() === item.paymentMethod.toLowerCase());
    const account = item.receivingAccountId && accounts[financeKey(item.receivingAccountId, "Receiving account")];
    if (!method || !account || account.active === false || String(account.type || "").toLowerCase() === "cash") throw new HttpsError("invalid-argument", "Choose an active payment method and the bank or e-wallet that received the money.");
    if (Array.isArray(method.accountIds) && method.accountIds.length && !method.accountIds.includes(item.receivingAccountId)) throw new HttpsError("invalid-argument", `${account.name || "That account"} is not set up to receive ${method.name}.`);
    if (!item.ref) throw new HttpsError("invalid-argument", "Every electronic payment needs its transaction reference.");
    const name = financeText(account.name || item.receivingAccountId, 120);
    rows.push({method: `${method.name} · ${name}`, paymentMethod: method.name, receivingAccountId: item.receivingAccountId, receivingAccountName: name, amount: item.amount, tendered: 0, change: 0, ref: item.ref});
  });
  if (!rows.length || Math.abs(rows.reduce((sum, row) => Financial.money(sum + row.amount), 0) - Financial.money(order.total)) > 0.009) throw new HttpsError("invalid-argument", `The corrected payments must add up to the sale total of ${Financial.money(order.total).toFixed(2)}.`);
  return {rows, methods};
}
// Same flag-only control as a new sale (audit D-09): the first sale to use a reference holds it.
async function claimCorrectedReferences(db, order, rows, now) {
  const duplicates = [];
  for (const row of rows) {
    const ref = String(row.ref || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 80), method = String(row.method || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 40);
    if (ref.length < 4) continue;
    try {
      const claimed = await db.ref(`/paymentReferenceClaims/${method}_${ref}`).transaction((current) => current && current.orderId !== order.id ? undefined : (current || {orderId: order.id, transactionId: order.clientTxnId || "", method: row.method, ref: row.ref, at: now}), undefined, false), holder = claimed.snapshot.val() || {};
      if (!claimed.committed && holder.orderId && holder.orderId !== order.id) duplicates.push({method: row.method, ref: row.ref, firstOrderId: holder.orderId});
    } catch (error) { console.warn("payment reference check failed", order.id, error && error.message); }
  }
  return duplicates;
}
async function correctSalePayment(db, orderId, data, actor) {
  if (!PAYMENT_CORRECTION_ROLES.has(String(actor.role || "").toLowerCase())) throw new HttpsError("permission-denied", "Only an admin or the owner can correct how a sale was paid.");
  const change = normalizedPaymentCorrection(data.change);
  if (!change.reason) throw new HttpsError("invalid-argument", "Explain why the payment is being corrected.");
  return withPaymentDecisionLock(db, orderId, actor, async () => {
    const found = await findOrder(db, orderId), o = found.order, id = financeKey(o.id, "Order ID"), prior = o.paymentCorrection || {}, currentRevision = Number(prior.revision || 0);
    if (found.node !== "orders" || o.source !== "pos" || String(o.channel || "instore").toLowerCase() !== "instore" || o.status !== "Completed") throw new HttpsError("failed-precondition", "Only a current in-store sale can have its payment corrected.");
    if (o.registerId) throw new HttpsError("failed-precondition", "Event booth sales cannot be corrected here. Void the sale and ring it again.");
    if (o.voided || o.unpaidSale || Financial.money(o.refundAmount) > 0 || o.preCompletionCashRefund || o.correctionPending || o.completedOrderCorrectionId || Financial.money(o.tipRounding) > 0) throw new HttpsError("failed-precondition", "This sale was already voided, refunded, changed, or includes a tip. Use a controlled financial correction.");
    if (!Financial.usesReceivingAccountForReview(o) || !Financial.paymentAwaitingVerification(o)) throw new HttpsError("failed-precondition", "Only a sale whose electronic payment is still awaiting verification can be corrected here.");
    if (currentRevision !== change.revision) throw new HttpsError("aborted", "This payment was changed on another screen. Refresh and review it again.");
    await assertPaymentCorrectionShiftOpen(db, o);
    const {rows, methods} = await correctedPaymentRows(db, o, change), direct = PaymentVerification.directPaymentRows(rows), oldRows = o.payments || [];
    const view = (list) => JSON.stringify(list.map((row) => [row.method, row.receivingAccountId || "", Financial.money(row.amount), Financial.money(row.tendered), String(row.ref || "")]).sort());
    if (view(rows) === view(oldRows)) throw new HttpsError("invalid-argument", "Nothing was changed.");
    const sale = await directReviewSale(db, o), receipts = directReviewReceipts(sale, paymentDirectAmount(o));
    const isCash = (row) => PaymentVerification.isCashMethod(row.method), cashReceipt = (row) => ({method: "Cash", account: "asset:register_cash", amount: Financial.money(row.amount)});
    const newReceipts = direct.map((row) => ({method: row.method, account: `asset:cash_account:${row.receivingAccountId}`, amount: row.amount}));
    const movement = Financial.paymentSplitCorrection(o, oldRows.filter(isCash).map(cashReceipt).concat(receipts), rows.filter(isCash).map(cashReceipt).concat(newReceipts));
    const pending = (await db.ref(`/financialApprovals/${financeKey(data.approvalId, "Privileged approval")}`).get()).val() || {}, verifier = await paymentVerifierCheck(db, o, pending.approvedBy, pending.approvedRole);
    const revision = currentRevision + 1, movementId = `paysplit_${id}_${revision}`;
    const approval = await claimManagerApproval(db, data, "correct_sale_payment", id, o.total, movementId, null, paymentCorrectionFingerprint(id, change));
    if (!PAYMENT_CORRECTION_ROLES.has(String(approval.record.approvedRole || "").toLowerCase())) throw new HttpsError("permission-denied", "Only an admin or the owner can approve a payment correction.");
    const now = Date.now(), policy = PaymentVerification.paymentPolicy(rows, methods), cash = rows.find(isCash), approvedBy = approval.record.approvedEmail || approval.record.approvedRole;
    const duplicates = await claimCorrectedReferences(db, o, direct, now), checked = policy === PaymentVerification.CASHIER_MANAGER;
    const cashDifference = Financial.money((cash ? cash.amount : 0) - oldRows.filter(isCash).reduce((sum, row) => sum + Financial.money(row.amount), 0));
    // The admin who entered the reference stands in for the cashier's first check; a manager still validates.
    const fields = {
      payments: rows, payment: rows.length > 1 ? "Split" : rows[0].method, tendered: cash ? Financial.money(cash.tendered) : 0, change: cash ? Financial.money(cash.change) : 0,
      paymentStatus: !direct.length ? "confirmed" : checked ? "cashier_verified" : "pending", paymentVerificationPolicy: policy, paymentReceivingAccountId: null,
      cashierVerifiedAt: checked ? now : null, cashierVerifiedBy: checked ? actor.uid : null, cashierVerifiedRole: checked ? actor.role : null, cashierVerifiedAmount: checked ? Financial.money(direct.reduce((sum, row) => sum + row.amount, 0)) : null,
      paymentReferenceCheck: duplicates.length ? {duplicates, at: now} : null,
      paymentCorrection: {revision, at: now, by: actor.uid, role: actor.role, approvedBy, approvalId: approval.id, reason: change.reason, movementId: movement ? movementId : null, receipts: newReceipts},
    };
    // The note and coin record describes the old entry. It is kept in the correction history only.
    if (!cash || !cash.cashReceived) Object.assign(fields, {cashReceived: null, cashChange: null, changeShort: null});
    const history = {revision, at: now, by: actor.uid, role: actor.role, approvedBy, approvedByUid: approval.record.approvedBy, approvalId: approval.id, reason: change.reason, selfCheck: verifier.selfCheck, movementId: movement ? movementId : null, cashDifference, before: {payments: oldRows, payment: o.payment || null, tendered: o.tendered || 0, change: o.change || 0, paymentStatus: o.paymentStatus, cashReceived: o.cashReceived || null, cashChange: o.cashChange || null}, after: {payments: rows}, schemaVersion: 1};
    const updated = Object.assign({}, o, fields), writes = Object.assign({}, approval.usedWrites);
    Object.keys(updated).forEach((key) => { if (updated[key] === null) delete updated[key]; });
    Object.keys(fields).forEach((key) => { writes[`orders/${id}/${key}`] = fields[key]; });
    writes[`orders/${id}/paymentCorrectionHistory/${revision}`] = history;
    writes[`activeOrders/${id}`] = activeOrderProjection(updated);
    writes[`paymentVerificationQueue/${id}`] = direct.length ? paymentVerificationQueueRow(updated, paymentDirectAmount(updated), movement ? movementId : `sale_${id}`, sale.occurredAt, newReceipts) : null;
    writes[`operationalAudit/${now}_correct_sale_payment_${id}`] = operationalAuditRecord("correct_sale_payment", "order", id, actor, {movementId: movement ? movementId : null, revision, cashDifference, reason: change.reason, approvalId: approval.id, approvedBy, selfCheck: verifier.selfCheck});
    await assertPaymentCorrectionShiftOpen(db, o);
    if (movement) {
      movement.occurredAt = await openPostingTime(db, sale.occurredAt);
      if (movement.occurredAt !== Number(sale.occurredAt)) movement.originalSaleDate = financeDateFromTimestamp(sale.occurredAt);
      movement.reference = id; movement.actorName = financeText(approvedBy, 160); movement.approvalId = approval.id; movement.approvedBy = financeText(approvedBy, 160); movement.controlReason = change.reason;
      addOrderCashWrites(writes, movement, movementId, o, actor);
      await commitFinancial(db, movementId, movement, actor, writes);
    } else await db.ref().update(writes);
    // The shift can close while this commits. Its Z report is then re-issued with the corrected cash; the
    // figures first posted at close are kept and a variance follow-up opens for a manager.
    try { await amendClosedShiftZ(db, financeKey(o.shiftId, "Shift ID"), actor, {reason: `Payment corrected on ${id}: ${change.reason}`, orderId: id}); }
    catch (error) {
      console.warn("Z report not re-issued after payment correction", id, error && error.message);
      await db.ref(`/shiftCloseFollowUps/${financeKey(o.shiftId, "Shift ID")}`).update({shiftId: o.shiftId, kind: "late_sale_variance", at: now, orderId: id, state: "open", schemaVersion: 1}).catch(() => null);
    }
    return {corrected: true, revision, movementId: movement ? movementId : "", cashDifference, paymentStatus: fields.paymentStatus, duplicateReferences: duplicates};
  });
}
// Unverified, or corrected (even to all cash) and never validated by a manager: correcting a sale must
// not become a way to void one the customer never paid.
function voidNeedsReplacement(order) {
  return !order.voided && Financial.usesReceivingAccountForReview(order) && (Financial.paymentAwaitingVerification(order) || (!!order.paymentCorrection && !order.managerValidatedAt));
}
// The approval binds the void reason, so the reason must name the sale that replaces this one.
async function assertReplacedSaleVoid(db, order, data) {
  const cause = financeText(data.voidCause, 40), replacementId = financeText(data.replacementOrderId, 160);
  if (!REPLACED_SALE_VOID_CAUSES[cause] || !replacementId) throw new HttpsError("failed-precondition", "This sale's electronic payment is not verified. To void it, choose why and enter the order number that replaces it. If the customer never paid, record the payment as not received instead.");
  const id = financeKey(replacementId, "Replacement order");
  if (id === order.id) throw new HttpsError("failed-precondition", `${id} is not another current, completed POS sale. Check the order number that replaces this one.`);
  const replacement = (await db.ref(`/orders/${id}`).get()).val();
  if (!replacement || replacement.voided === true || replacement.unpaidSale || replacement.source !== "pos" || String(replacement.channel || "instore").toLowerCase() !== "instore" || replacement.status !== "Completed" || !(Financial.money(replacement.total) - Financial.money(replacement.refundAmount) > 0)) throw new HttpsError("failed-precondition", `${replacementId} is not another current, completed POS sale. Check the order number that replaces this one.`);
  if (replacement.replacesOrderId && replacement.replacesOrderId !== order.id) throw new HttpsError("failed-precondition", `${replacementId} already replaces another voided sale.`);
  // The café trades around the clock: one shift can cross midnight.
  if (replacement.shiftId !== order.shiftId && financeDateFromTimestamp(Number(replacement.completedAt || replacement.timestamp)) !== financeDateFromTimestamp(Number(order.completedAt || order.timestamp))) throw new HttpsError("failed-precondition", `${replacementId} is from a different day.`);
  if (!financeText(data.reason, 300).includes(id)) throw new HttpsError("invalid-argument", "The void reason must name the replacement order.");
  const pending = (await db.ref(`/financialApprovals/${financeKey(data.approvalId, "Privileged approval")}`).get()).val() || {}, verifier = await paymentVerifierCheck(db, order, pending.approvedBy, pending.approvedRole);
  return {cause, causeLabel: REPLACED_SALE_VOID_CAUSES[cause], replacementId: id, selfCheck: verifier.selfCheck};
}
// Voiding a replaced sale after its shift closed (Danilo, 24 Dec 2026, POS-0699UZ). The drawer was already
// counted and turned over, so no cash can leave it: the cash the duplicate added to that shift's expected
// cash becomes part of the shift's own cash difference, for the same manager review. Everything commits
// with the void. An open shift needs none of this; its expected cash simply follows its sales.
// One change at a time to a shift's cash difference: a void after close, or the manager's review of it.
async function withShiftVarianceLocks(db, shiftIds, actor, work) {
  const [first, ...rest] = [...new Set(shiftIds)].sort();
  return first ? withPaymentDecisionLock(db, `shiftvar_${first}`.slice(0, 160), actor, () => withShiftVarianceLocks(db, rest, actor, work)) : work();
}
async function withDiscrepancyShiftLocks(request, work, perms = ["discrepancy", "registerOps"]) {
  const db = getDatabase(), actor = await requirePortalPermission(db, request, perms), data = request.data || {}, shiftIds = [];
  const ids = [data.discrepancyId, data.linkedDiscrepancyId].concat((Array.isArray(data.allocations) ? data.allocations : []).map((row) => row && row.details && row.details.oppositeDiscrepancyId)).map((value) => financeText(value, 160)).filter((value) => /^[A-Za-z0-9_-]+$/.test(value));
  for (const id of [...new Set(ids)].slice(0, 21)) {const row = (await db.ref(`/discrepancies/${id}`).get()).val(); if (row && row.kind === "cash" && row.shiftId) shiftIds.push(String(row.shiftId));}
  return withShiftVarianceLocks(db, shiftIds, actor, work);
}
async function closedShiftVoid(db, order, movement, approval, replaced, writes, now) {
  if (order.source !== "pos" || String(order.channel || "instore").toLowerCase() !== "instore") throw new HttpsError("failed-precondition", "Only an in-store sale can be voided as replaced.");
  const shiftId = financeKey(order.shiftId, "Shift ID"), shift = (await db.ref(`/shifts/${shiftId}`).get()).val() || {};
  if (shift.status === "handover_pending") throw new HttpsError("failed-precondition", "This sale's shift is still being closed. Try again when its Z report is final.");
  if (shift.status !== "closed") return null;
  if (!PAYMENT_CORRECTION_ROLES.has(String(approval.record.approvedRole || "").toLowerCase())) throw new HttpsError("permission-denied", "Only an admin or the owner can void a sale after its shift closed.");
  if (order.registerId || Financial.money(order.refundAmount) > 0 || Financial.money(order.tipRounding) > 0) throw new HttpsError("failed-precondition", "A booth, refunded or tipped sale cannot be voided after its shift closed. Use a controlled financial correction.");
  const register = "asset:register_cash", cash = Financial.money(movement.lines.reduce((sum, l) => sum + (l.account === register ? Number(l.credit || 0) - Number(l.debit || 0) : 0), 0));
  const zReport = shift.zReport || {}, before = Financial.money(zReport.postedVariance != null ? zReport.postedVariance : shift.variance), after = Financial.money(before + cash);
  if (Math.abs(Financial.money(zReport.variance != null ? zReport.variance : shift.variance) - before) > 0.009) throw new HttpsError("failed-precondition", "This shift's Z report changed after it closed. Settle that change in Discrepancies before voiding.");
  const closeVariance = Financial.money(shiftCloseVariance(shift)), posted = (await db.ref(`/financialMovements/shift_variance_${shiftId}`).get()).val(), followUp = (await db.ref(`/shiftCloseFollowUps/${shiftId}`).get()).val();
  if (followUp && followUp.state === "open") throw new HttpsError("failed-precondition", "This shift has an open close follow-up. Finish it in Shift handovers before voiding.");
  if (posted ? posted.type !== "shift_cash_variance_pending" || Math.abs(Financial.totals(posted.lines || []).debit - Math.abs(closeVariance)) > 0.009 : !!closeVariance) throw new HttpsError("failed-precondition", "This shift's cash difference in Finance Books does not match its close. Use a controlled financial correction.");
  if (!cash) return {shiftId, cash, before, after};
  const closeAt = Number(shift.closeAt) || 0, DAY = 86400000, near = (await db.ref("/discrepancies").orderByChild("ts").startAt(closeAt - DAY).endAt(closeAt + DAY).get()).val() || {};
  const cases = Object.keys(near).filter((key) => near[key] && near[key].kind === "cash" && near[key].shiftId === shiftId);
  if (cases.length > 1 || (before && !cases.length) || (cases.length && Math.abs(Financial.money(near[cases[0]].variance) - before) > 0.009)) throw new HttpsError("failed-precondition", "This shift's cash difference record does not match its Z report. Check Discrepancies before voiding.");
  if (cases.length && (near[cases[0]].status === "reviewed" || Object.keys(near[cases[0]].resolutionAllocations || {}).length)) throw new HttpsError("failed-precondition", "This shift's cash difference was already reviewed. Reverse its linked treatment and reopen it in Discrepancies, then void this sale.");
  const label = `${durableShiftReference(shift, shiftId)} · cash of voided duplicate ${order.id}`, side = (account, value) => value > 0 ? Financial.line(account, value, 0, label) : Financial.line(account, 0, -value, label);
  // Debit balance of each holding account for a difference: a shortage is an asset, an overage a liability.
  const shortage = Financial.money(Math.max(0, -after) - Math.max(0, -before)), overage = Financial.money(Math.max(0, before) - Math.max(0, after));
  movement.lines = movement.lines.filter((l) => l.account !== register).concat([["asset:cash_shortage_pending", shortage], ["liability:cash_overage_pending", overage]].filter((row) => row[1]).map((row) => side(row[0], row[1])));
  Financial.assertBalanced(movement.lines);
  const expected = Financial.money((shift.expectedCash != null ? shift.expectedCash : zReport.expectedCash) - cash), key = cases[0] || `disc_void_${financeKey(order.id, "Order ID")}`, old = near[key] || {};
  const row = {actual: Financial.money(shift.countedCash), expected, value: Math.abs(after), variance: after, type: after < 0 ? "shortage" : "overage", voidedDuplicate: {orderId: order.id, replacementOrderId: replaced.replacementId, cash, varianceBefore: before, at: now}};
  if (!cases.length) Object.assign(row, {kind: "cash", ts: closeAt, shiftId, shiftReference: durableShiftReference(shift, shiftId), staff: financeText(shift.staff, 100), overTolerance: true, pendingMovementId: `void_${order.id}`});
  Object.assign(row, after ? {status: old.status || "open", financialStatus: "pending_manager_reconciliation"} : {status: "reviewed", financialStatus: "resolved_by_void", reviewedAt: now, resolutionMovementId: `void_${order.id}`, note: `Explained by voided duplicate ${order.id}`});
  Object.keys(row).forEach((field) => { writes[`discrepancies/${key}/${field}`] = row[field]; });
  // Saved with the void and cleared once the Z report is re-issued, so an interruption is never silent.
  writes[`shiftCloseFollowUps/${shiftId}`] = {shiftId, shiftReference: durableShiftReference(shift, shiftId), staff: financeText(shift.staff, 100), kind: "z_amendment_failed", at: now, closedAt: closeAt, orderId: order.id, error: "The Z report still has to be re-issued after a voided duplicate.", state: "open", schemaVersion: 1};
  Object.assign(writes, {[`shifts/${shiftId}/closeVariance`]: closeVariance, [`shifts/${shiftId}/variance`]: after, [`shifts/${shiftId}/expectedCash`]: expected, [`shifts/${shiftId}/varianceStatus`]: after ? "pending_manager_reconciliation" : "reconciled", [`shifts/${shiftId}/zReport/postedVariance`]: after, [`shifts/${shiftId}/zReport/varianceStatus`]: after ? "pending_manager_reconciliation" : "reconciled"});
  return {shiftId, cash, before, after};
}
async function reissueClosedShiftZ(db, order, closed, actor, reason) {
  try {
    const ref = db.ref(`/shiftCloseFollowUps/${closed.shiftId}`), done = await amendClosedShiftZ(db, closed.shiftId, actor, {reason: `Duplicate ${order.id} voided: ${reason}`, orderId: order.id}), row = (await ref.get()).val();
    // Only its own reminder is cleared; a difference the re-issue found stays open.
    if (done && row && row.kind === "z_amendment_failed" && row.orderId === order.id) await ref.set(null);
  } catch (error) { console.warn("Z report not re-issued after a late void", order.id, error && error.message); }
}
