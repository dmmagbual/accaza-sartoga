const REJECTED_ORDER_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

function operationalAuditRecord(action, sourceType, sourceId, actor, details = {}) {
  return Object.assign({
    action, sourceType, sourceId, actorUid: actor.uid, actorRole: actor.role,
    ts: Date.now(), schemaVersion: 1,
  }, details);
}

// One eligibility decision and one archive write, shared by the manager action
// and the scheduled order-archive sweep, so the two can never disagree about
// what may leave /orders. `strict` adds the guards only the automatic sweep
// needs: an order the till may still be settling (unpaid, or completed moments
// ago) is left for a human.
const ORDER_ARCHIVE_SWEEP_GRACE_MS = 30 * 60 * 1000;
const ORDER_ARCHIVE_CLAIM_STALE_MS = 10 * 60 * 1000;
const ORDER_ARCHIVE_FINAL_STATUSES = ["Completed", "Received", "Rejected"];
const ORDER_ARCHIVE_REFUSAL = {
  not_found: "Order not found.",
  current_shift: "Orders from the current active shift cannot be archived.",
  shift_missing: "The order is not linked to a confirmed closed shift.",
  shift_open: "Orders cannot be archived while their shift is open.",
  not_final: "Only completed, received, rejected, or voided orders can be archived.",
  serving_queue: "This order is still in the serving queue. Mark it served or not collected first.",
  payment_review: "Verify this payment first: a manager has not validated this e-payment yet.",
  refund_owed: "A refund is still owed. Record it as paid in Register Ops first.",
  inventory_reversal: "This order is still waiting for its inventory reversal.",
  platform_unsettled: "This platform receivable is still unsettled.",
  posting_incomplete: "The order is still posting to inventory or Finance Books.",
};

function orderArchiveFingerprint(value) {
  function stable(input) {
    if (Array.isArray(input)) return input.map(stable);
    if (!input || typeof input !== "object") return input;
    return Object.keys(input).sort().reduce((out, key) => { out[key] = stable(input[key]); return out; }, {});
  }
  return crypto.createHash("sha256").update(JSON.stringify(stable(value || {}))).digest("hex");
}

// A re-keyed platform order has no shift by design. The order fields alone are not proof
// (staff with order access can write /orders), so the exemption requires the used manager
// approval that recordPlatformCatchup claimed, bound to this exact order. /financialApprovals
// and /platformRefIndex are server-only.
async function verifiedPlatformRekey(db, order) {
  if (!isPlatformRekeyOrder(order)) return false;
  let approvalId = "";
  try { approvalId = financeKey(order.catchupApprovalId, "Privileged approval"); } catch (_error) { return false; }
  const approval = (await db.ref(`/financialApprovals/${approvalId}`).get()).val();
  if (!approval || approval.action !== "rekey_platform_order" || !approval.usedAt || String(approval.usedBy || "") !== `rekey_${approval.sourceId}`) return false;
  // Re-keys since 29 Oct 2026 stamp the order they created on the approval.
  if (approval.usedForOrderId) return approval.usedForOrderId === order.id;
  // Earlier re-keys: the approved reference must be this order's, and the first-claim
  // reference index must name this order.
  const ref = String(order.platformRef || ""), key = platformRefKey(ref);
  if (!key || String(approval.sourceId) !== ref) return false;
  const index = (await db.ref(`/platformRefIndex/${order.channel}/${key}`).get()).val();
  return !!index && index.orderId === order.id;
}

async function orderArchiveCheck(db, orderId, options = {}) {
  const orderSnap = await db.ref(`/orders/${orderId}`).get();
  if (!orderSnap.exists()) {
    const archivedSnap = await db.ref(`/archivedOrders/${orderId}`).get();
    return {ok: false, reason: archivedSnap.exists() ? "already_archived" : "not_found"};
  }
  const storedOrder = orderSnap.val() || {}, staleArchiveClaim = storedOrder.archivePending && Number(storedOrder.archivePendingAt || 0) < Date.now() - ORDER_ARCHIVE_CLAIM_STALE_MS;
  const archiveSource = Object.assign({}, storedOrder);
  if (staleArchiveClaim) { delete archiveSource.archivePending; delete archiveSource.archivePendingAt; }
  const order = Object.assign({id: orderId}, archiveSource);
  if (order.shiftId) {
    let shiftId = "";
    try { shiftId = financeKey(order.shiftId, "Shift ID"); } catch (error) { return {ok: false, reason: "shift_invalid", error}; }
    if (options.excludeShiftId && shiftId === options.excludeShiftId) return {ok: false, reason: "current_shift"};
    const shift = (await db.ref(`/shifts/${shiftId}`).get()).val() || null;
    if (!shift) return {ok: false, reason: "shift_missing"};
    if (shift.status !== "closed") return {ok: false, reason: "shift_open"};
  } else if (order.source === "pos" && !(await verifiedPlatformRekey(db, order))) {
    return {ok: false, reason: "shift_missing"};
  }
  if (!ORDER_ARCHIVE_FINAL_STATUSES.includes(String(order.status || "")) && order.voided !== true) return {ok: false, reason: "not_final"};
  if (OrderService.keepsOrderLive(order)) return {ok: false, reason: "serving_queue"};
  // Unverified e-payments stay in the verification queue (manual and automatic archive alike).
  const paymentHold = OrderService.paymentHoldReason(order);
  if (paymentHold) return {ok: false, reason: paymentHold};
  if (options.strict) {
    // Reuse the live-projection rule instead of a second guess: an order the
    // register or the manager validation queue still shows - an electronic
    // payment awaiting a manager (cashier_verified), an unsettled platform order,
    // a requested inventory reversal - must not leave the live list even when its
    // shift is closed. Its own shift is already proven closed above, so the
    // active-shift clause of that rule cannot apply here.
    if (order.correctionPending || (storedOrder.archivePending && !staleArchiveClaim)) return {ok: false, reason: "still_live"};
    if (order.inventoryReversalRequested === true && order.inventoryReversed !== true) return {ok: false, reason: "inventory_reversal"};
    const channel = String(order.channel || "").toLowerCase().replace(/[^a-z0-9]/g, ""), platformUnsettled = ["grabfood", "foodpanda"].includes(channel) && (order.settlementStatus || "unsettled") === "unsettled";
    // Danilo-approved manual cleanup (29 Oct 2026): an unsettled platform receivable
    // may move to the archive because Payout Reconciliation reads both authoritative
    // nodes. The stored order keeps settlementStatus=unsettled; only this temporary
    // eligibility copy suppresses the live-projection reason. Scheduled sweeps do not
    // set the option and remain conservative.
    const projectionOrder = options.allowPlatformUnsettled && platformUnsettled ? Object.assign({}, order, {channel, settlementStatus: "settled"}) : order;
    if (shouldProjectOrder(projectionOrder, null)) return {ok: false, reason: platformUnsettled ? "platform_unsettled" : "still_live"};
    const settledAt = Number(order.completedAt || order.receivedAt || order.timestamp || 0);
    if (!settledAt || Date.now() - settledAt < ORDER_ARCHIVE_SWEEP_GRACE_MS) return {ok: false, reason: "too_recent"};
    if (String(order.status || "") !== "Rejected" || order.voided === true) {
      const saleMovement = await db.ref(`/financialMovements/sale_${orderId}`).get();
      if (!saleMovement.exists() || order.inventoryDeducted !== true || Number(order.inventoryLedgerVersion || 0) < 1) return {ok: false, reason: "posting_incomplete"};
    }
  }
  return {ok: true, order, fingerprint: orderArchiveFingerprint(archiveSource)};
}

async function archiveOrderNow(db, order, actor, source, expectedFingerprint) {
  const now = Date.now(), orderId = order.id, fingerprint = expectedFingerprint || orderArchiveFingerprint(order);
  const attemptId = `${now}_${crypto.randomBytes(6).toString("hex")}`;
  const liveRef = db.ref(`/orders/${orderId}`);
  let recoveredStaleClaim = false;
  const claimed = await liveRef.transaction((current) => {
    // A cold Admin SDK cache calls this with null before it reads the server; returning
    // undefined there aborts the transaction for good, so keep null as null.
    if (!current) return null;
    const sourceRecord = Object.assign({}, current);
    if (sourceRecord.archivePending) {
      if (Number(sourceRecord.archivePendingAt || 0) >= now - ORDER_ARCHIVE_CLAIM_STALE_MS) return;
      delete sourceRecord.archivePending;
      delete sourceRecord.archivePendingAt;
      recoveredStaleClaim = true;
    }
    if (orderArchiveFingerprint(sourceRecord) !== fingerprint) return;
    return Object.assign({}, sourceRecord, {archivePending: attemptId, archivePendingAt: now});
  }, undefined, false);
  if (!claimed.committed) return {orderId, changed: true};
  const pending = Object.assign(archivedOrderRecord(order, now, source), {
    archivePending: true, archiveAttemptId: attemptId, archiveSourceFingerprint: fingerprint,
    archivedByUid: actor.uid, archivedByRole: actor.role,
  });
  const archiveRef = db.ref(`/archivedOrders/${orderId}`);
  const abandon = async () => {
    await archiveRef.transaction((current) => current && current.archiveAttemptId === attemptId ? null : current, undefined, false);
    await liveRef.transaction((current) => current && current.archivePending === attemptId ? Object.assign({}, current, {archivePending: null, archivePendingAt: null}) : current, undefined, false);
  };
  const staged = await archiveRef.transaction((current) => {
    if (current && current.archivePending !== true) return;
    return pending;
  }, undefined, false);
  if (!staged.committed) {
    await liveRef.transaction((current) => current && current.archivePending === attemptId ? Object.assign({}, current, {archivePending: null, archivePendingAt: null}) : current, undefined, false);
    return {orderId, duplicate: true};
  }

  if (order.shiftId) {
    const [activeIdSnap, shiftStatusSnap] = await Promise.all([db.ref("/posActiveShift/id").get(), db.ref(`/shifts/${order.shiftId}/status`).get()]);
    if (String(activeIdSnap.val() || "") === String(order.shiftId) || String(shiftStatusSnap.val() || "") !== "closed") {
      await abandon();
      return {orderId, changed: true};
    }
  }

  // The transaction is the concurrency boundary: the live record is removed
  // only when every field still matches the eligibility snapshot. A payment,
  // service, correction, posting or shift-related update aborts this attempt.
  const removed = await liveRef.transaction((current) => {
    if (!current) return null;
    if (current.archivePending !== attemptId) return;
    const sourceRecord = Object.assign({}, current);
    delete sourceRecord.archivePending;
    delete sourceRecord.archivePendingAt;
    if (orderArchiveFingerprint(sourceRecord) !== fingerprint) return;
    return null;
  }, undefined, false);
  if (!removed.committed) {
    await abandon();
    return {orderId, changed: true};
  }

  await archiveRef.transaction((current) => {
    if (!current || current.archiveAttemptId !== attemptId) return current;
    const finalRecord = Object.assign({}, current);
    delete finalRecord.archivePending;
    delete finalRecord.archiveAttemptId;
    delete finalRecord.archiveSourceFingerprint;
    return finalRecord;
  }, undefined, false);
  await db.ref().update({
    [`activeOrders/${orderId}`]: null,
    [`operationalAudit/${now}_${orderId}`]: operationalAuditRecord("archive_order", "order", orderId, actor, {previousStatus: order.status || "", archiveAttemptId: attemptId, recoveredStaleClaim, archiveSource: source, shiftId: order.shiftId || null, channel: order.channel || null, paymentStatus: order.paymentStatus || null, settlementStatus: order.settlementStatus || null}),
  });
  return {orderId, archivedAt: now};
}

const ORDER_ARCHIVE_MANUAL_SCAN_LIMIT = 300;
const ORDER_ARCHIVE_MANUAL_ARCHIVE_LIMIT = 150;

async function archiveEligibleOrdersNow(db, actor) {
  const actorKey = String(actor.uid || "manager").replace(/[.#$\[\]\/]/g, "_").slice(0, 160), stateRef = db.ref(`/systemMaintenance/manualOrderArchive/${actorKey}`);
  const [activeShiftSnap, keys, stateSnap] = await Promise.all([
    db.ref("/posActiveShift").get(),
    /* download-ok: explicit manager cleanup reads keys only; values are fetched one at a time under a 300-row cap */ shallowDatabaseKeys(db, "orders"),
    stateRef.get(),
  ]);
  const activeShift = activeShiftSnap.val() || {}, excludeShiftId = String(activeShift.id || "");
  keys.sort();
  const previousCursor = String(stateSnap.val() && stateSnap.val().cursor || ""), from = previousCursor ? keys.findIndex((key) => key > previousCursor) : 0;
  const candidates = keys.slice(from === -1 ? 0 : from).slice(0, ORDER_ARCHIVE_MANUAL_SCAN_LIMIT);
  const summary = {live: keys.length, scanned: 0, archived: 0, archivedPlatformUnsettled: 0, archivedManagerValidated: 0, currentShiftId: excludeShiftId || null, policy: "previous_shift_manager_validated_or_platform_unsettled", skipped: {}};
  for (const orderId of candidates) {
    if (summary.archived >= ORDER_ARCHIVE_MANUAL_ARCHIVE_LIMIT) break;
    summary.scanned++;
    try {
      const check = await orderArchiveCheck(db, orderId, {strict: true, excludeShiftId, allowPlatformUnsettled: true});
      if (!check.ok) { summary.skipped[check.reason] = (summary.skipped[check.reason] || 0) + 1; continue; }
      const result = await archiveOrderNow(db, check.order, actor, "manual-bulk-server", check.fingerprint);
      if (result.changed) summary.skipped.changed = (summary.skipped.changed || 0) + 1;
      else if (!result.duplicate) {
        summary.archived++;
        const channel = String(check.order.channel || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        if (["grabfood", "foodpanda"].includes(channel) && (check.order.settlementStatus || "unsettled") === "unsettled") summary.archivedPlatformUnsettled++;
        if (["manager_validated", "confirmed"].includes(String(check.order.paymentStatus || ""))) summary.archivedManagerValidated++;
      }
    } catch (error) {
      summary.skipped.error = (summary.skipped.error || 0) + 1;
      logger.warn("Manual order archive skipped an order", {orderId, error: String(error && error.message || error)});
    }
  }
  const lastKey = summary.scanned ? candidates[summary.scanned - 1] : "", hasMore = !!lastKey && lastKey < keys[keys.length - 1];
  summary.cursor = hasMore ? lastKey : "";
  summary.hasMore = hasMore;
  const auditAt = Date.now();
  await db.ref().update({
    [`systemMaintenance/manualOrderArchive/${actorKey}`]: {cursor: summary.cursor, updatedAt: auditAt, schemaVersion: 1},
    [`operationalAudit/${auditAt}_manual_order_archive`]: operationalAuditRecord("bulk_archive_orders", "orderArchive", "eligible_previous_orders", actor, summary),
  });
  return summary;
}

exports.manageOrderArchive = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 300, memory: "256MiB"},
  async (request) => {
    const db = getDatabase();
    const actor = await requirePortalPermission(db, request, ["orders"]);
    const data = request.data || {};
    const action = financeText(data.action, 40);
    const now = Date.now();
    if (action === "archive_eligible") {
      if (!["owner", "superadmin", "admin", "manager"].includes(actor.role)) {
        throw new HttpsError("permission-denied", "Only managers may archive orders.");
      }
      return archiveEligibleOrdersNow(db, actor);
    }
    if (action === "archive") {
      if (!["owner", "superadmin", "admin", "manager"].includes(actor.role)) {
        throw new HttpsError("permission-denied", "Only managers may archive orders.");
      }
      const orderId = financeKey(data.orderId, "Order ID");
      const activeShift = (await db.ref("/posActiveShift").get()).val() || {};
      const check = await orderArchiveCheck(db, orderId, {excludeShiftId: String(activeShift.id || "")});
      if (!check.ok) {
        if (check.reason === "already_archived") return removeStaleActiveOrderCopy(db, orderId, actor);
        if (check.error) throw check.error;
        throw new HttpsError(check.reason === "not_found" ? "not-found" : "failed-precondition", ORDER_ARCHIVE_REFUSAL[check.reason] || "This order cannot be archived.");
      }
      return archiveOrderNow(db, check.order, actor, "manual-server", check.fingerprint);
    }
    if (action === "delete") {
      const orderId = financeKey(data.orderId, "Order ID");
      const snap = await db.ref(`/archivedOrders/${orderId}`).get();
      if (!snap.exists()) throw new HttpsError("not-found", "Archived order not found.");
      const order = snap.val() || {};
      const archivedAt = Number(order.archivedAt || 0);
      if (String(order.prevStatus || "") !== "Rejected") {
        throw new HttpsError("failed-precondition", "Financial sales are retained and cannot be permanently deleted. Only rejected orders are eligible.");
      }
      if (!archivedAt || now - archivedAt < REJECTED_ORDER_RETENTION_MS) {
        throw new HttpsError("failed-precondition", "Rejected orders must remain archived for at least 90 days before deletion.");
      }
      const financialSnap = await db.ref(`/financialMovements/sale_${orderId}`).get();
      if (financialSnap.exists()) throw new HttpsError("failed-precondition", "This order has a financial posting and cannot be deleted.");
      const approval = await claimManagerApproval(db, data, "delete_archived_order", orderId, Financial.money(order.total), `delete_archived_order_${orderId}`);
      await db.ref().update(Object.assign({}, approval.usedWrites, {
        [`archivedOrders/${orderId}`]: null,
        [`deletionAudit/orders/${orderId}`]: {
          orderId, previousStatus: order.prevStatus || "Rejected", archivedAt,
          deletedAt: now, deletedBy: actor.uid, approvalId: approval.id,
          approvedBy: approval.record.approvedEmail || approval.record.approvedRole,
          policy: "rejected-order-90-days", schemaVersion: 1,
        },
        [`operationalAudit/${now}_${orderId}`]: operationalAuditRecord("delete_archived_order", "order", orderId, actor, {approvalId: approval.id}),
      }));
      return {orderId, deletedAt: now};
    }
    throw new HttpsError("invalid-argument", "Archive action is invalid.");
  },
);

