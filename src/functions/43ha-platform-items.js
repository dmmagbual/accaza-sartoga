
// Items on a Grab/FoodPanda order entered outside the till (29 Dec 2026): a missed order re-keyed
// from Platform Payouts, or an item the cashier left off an order already recorded.
// Sizes and options are checked against the menu exactly as the POS offers them, because an
// option (iced, milk, whipped cream) carries its own ingredients.
async function platformEntryLines(db, rawLines) {
  const rows = Array.isArray(rawLines) ? rawLines : [], out = [], groups = {};
  if (!rows.length) throw new HttpsError("invalid-argument", "Enter the items on this order so its stock and cost are recorded.");
  if (rows.length > 20) throw new HttpsError("invalid-argument", "A missed order can hold at most 20 item lines.");
  for (const [index, row] of rows.entries()) {
    const no = `Item ${index + 1}`, itemKey = financeKey(row && row.itemKey, no), size = financeText(row && row.size, 2).toUpperCase() || "M", qty = Number(row && row.qty);
    if (!["S", "M", "L"].includes(size)) throw new HttpsError("invalid-argument", `${no} needs a size of S, M or L.`);
    if (!(Number.isInteger(qty) && qty >= 1 && qty <= 50)) throw new HttpsError("invalid-argument", `${no} needs a quantity from 1 to 50.`);
    const item = (await db.ref(`/menuItems/${itemKey}`).get()).val();
    if (!item) throw new HttpsError("failed-precondition", `${no} is not on the menu.`);
    const unitTotal = Financial.money(row.unitTotal);
    if (!(unitTotal >= 0 && unitTotal <= 100000)) throw new HttpsError("invalid-argument", `${no} needs a valid price.`);
    const labels = Array.isArray(row.optLabels) ? row.optLabels.map((label) => financeText(label, 100)).filter(Boolean) : [], perGroup = {};
    if (labels.length > 20 || new Set(labels).size !== labels.length) throw new HttpsError("invalid-argument", `${no} has repeated or too many options.`);
    for (const id of labels.length ? effectiveOptionIdsServer(item) : []) if (!(id in groups)) groups[id] = (await db.ref(`/optionGroups/${financeKey(id, "Option group")}`).get()).val();
    for (const label of labels) {
      const id = effectiveOptionIdsServer(item).find((key) => listFromFirebase(groups[key] && groups[key].choices).some((choice) => choice && choice.label === label));
      if (!id) throw new HttpsError("failed-precondition", `${label} is not an option for ${financeText(item.name, 120) || no}.`);
      perGroup[id] = (perGroup[id] || 0) + 1;
      if (groups[id].type !== "multi" && perGroup[id] > 1) throw new HttpsError("invalid-argument", `Choose only one ${financeText(groups[id].name, 80) || "option"} for ${financeText(item.name, 120) || no}.`);
    }
    out.push({itemKey, name: `${financeText(item.name, 120) || itemKey}${Number(item.priceM) > 0 || Number(item.priceL) > 0 ? ` (${size})` : ""}`, categoryId: financeText(item.cat, 80), optLabels: labels, qty, size, unitTotal});
  }
  return out;
}
function platformItemText(lines) {
  return lines.map((line) => `${line.name}${line.optLabels.length ? ` (${line.optLabels.join(", ")})` : ""} x${line.qty}`).join(", ");
}

// Post the stock and Cost of Sales of added lines through the same linked, reversible cost
// correction a sale without a recipe uses. A line that cannot be costed yet stays open in
// Recipes > Sales awaiting cost; it is never lost and never posted twice.
async function postAddedItemCosts(db, orderId, rowIds, actor, reason) {
  const rows = (await Promise.all(rowIds.map(async (id) => (await db.ref(`/uncostedSales/${id}`).get()).val()))).filter((row) => row && ["open", "applying"].includes(row.status)), pending = [];
  let results = [];
  if (rows.length) try { results = await withCostingCatalog(db, (catalog) => rows.map((row) => UncostedSales.costRow(row, catalog))); } catch (error) { logger.error("added item costing failed", {orderId, error: String(error)}); }
  for (const [index, row] of rows.entries()) {
    const result = results[index];
    if (!result || !result.ok) { pending.push({itemName: row.itemName, message: result ? result.message : "The recipe could not be read."}); continue; }
    const applied = await applyUncostedRow(db, {id: row.id, occurredAt: row.occurredAt, usage: result.usage, cost: result.totalCost, postedToOriginalDate: await uncostedPeriodOpen(db, Number(row.occurredAt) || Date.now())}, actor, reason);
    if (!applied.applied && applied.skipped !== "voided") pending.push({itemName: row.itemName, message: applied.error || "Its cost is already being posted."});
  }
  const order = await findOrderRecord(db, orderId), corrections = (order && order.costCorrections) || {};
  return {cost: Financial.money(rowIds.reduce((sum, id) => sum + Number(corrections[id] && corrections[id].amount || 0), 0)), pending};
}

// The closed shift's Z report is re-issued with the corrected sale; its cash count and posted
// variance stay as closed, because a platform order never touches the drawer.
async function reissueZForAddedItems(db, order, actor, reason) {
  const shiftId = financeText(order.shiftId, 120);
  if (!shiftId || !/^[A-Za-z0-9_-]+$/.test(shiftId)) return "";
  try { return await amendClosedShiftZ(db, shiftId, actor, {reason: `Missed item added: ${reason}`, orderId: order.id, kind: "item_added"}) ? "reissued" : ""; }
  catch (error) {
    logger.error("Z report not re-issued after a missed item was added", {orderId: order.id, error: String(error)});
    const shift = (await db.ref(`/shifts/${shiftId}`).get()).val() || {}, reference = financeText(shift.shiftReference, 80);
    await db.ref(`/shiftCloseFollowUps/${shiftId}`).transaction((current) => current && current.state === "open" ? current : Object.assign({shiftId, staff: shift.staff || "", kind: "z_amendment_failed", at: Date.now(), orderId: order.id, error: String(error && error.message || error).slice(0, 300), state: "open", schemaVersion: 1}, reference ? {shiftReference: reference} : {}), undefined, false);
    return "failed";
  }
}

// Add an item the cashier left off an unsettled platform order. The order keeps its number and
// shift; only the difference is posted, dated on the sale date.
async function addPlatformOrderItems(db, actor, data, channel) {
  const requestId = correctionRequestKey(data.requestId), requested = financeText(data.platformRef, 60), reason = financeText(data.reason, 300);
  if (!reason) throw new HttpsError("invalid-argument", "A reason is required.");
  const match = await findPlatformOrder(db, channel ? [channel] : PLATFORM_CHANNELS, requested);
  if (!match) throw new HttpsError("not-found", "No matching GrabFood or FoodPanda order was found.");
  const posted = await withPaymentDecisionLock(db, match.id, actor, async () => {
    const current = await readOrderRecord(db, match.id), o = Object.assign({}, current && current.order, {id: match.id});
    const earlier = Object.values(o.preSettlementCorrections || {}).find((row) => row && row.requestId === requestId);
    if (earlier) return {order: o, node: current.node, history: earlier, duplicate: true};
    if (o.voided || o.inventoryReversed) throw new HttpsError("failed-precondition", "A voided order cannot be changed.");
    if (Financial.money(o.refundAmount) > 0) throw new HttpsError("failed-precondition", "This order was refunded. Items can no longer be added to it.");
    if ((o.settlementStatus || "unsettled") === "settled" || o.payoutId) throw new HttpsError("failed-precondition", "This order is already in a settled payout. Reverse that payout first.");
    const existing = listFromFirebase(o.lineItems), status = o.status === "Archived" ? o.prevStatus : o.status;
    if (!["Completed", "Received"].includes(status) || !existing.length) throw new HttpsError("failed-precondition", "Only a completed order with recorded items can take a missed item.");
    if (o.inventoryDeducted !== true) throw new HttpsError("failed-precondition", "The stock for this order is still posting. Wait a moment and try again.");
    const lines = await platformEntryLines(db, data.lineItems);
    if (existing.length + lines.length > 60) throw new HttpsError("invalid-argument", "An order can hold at most 60 lines.");
    // "Already included": the total was corrected earlier, so only the item, its stock and its cost are missing.
    const included = data.amountAlreadyIncluded === true, added = included ? 0 : Financial.money(lines.reduce((sum, line) => sum + line.unitTotal * line.qty, 0)), commissionAdded = included ? 0 : Financial.money(data.commission);
    if (!included && !(added > 0)) throw new HttpsError("invalid-argument", "Enter the Grab or FoodPanda price of the missed item.");
    if (commissionAdded < 0 || commissionAdded > added + 0.009) throw new HttpsError("invalid-argument", "Commission on the item must be between 0 and its price.");
    const oldGross = Financial.money(o.grossPlatform != null ? o.grossPlatform : (o.subtotal != null ? o.subtotal : o.total)), oldNet = Financial.money(o.netPlatform != null ? o.netPlatform : oldGross - Financial.money(o.commission) - Financial.money(o.platformDiscount) - Financial.money(o.platformWht) - Financial.money(o.platformVat) - Financial.money(o.platformAdsMarketing) - Financial.money(o.platformMarketingFee));
    // Withholding tax and VAT on the platform's service follow gross sales, at the rate this order already carries.
    const share = (value) => oldGross > 0 ? Financial.money(Financial.money(value) * added / oldGross) : 0, whtAdded = share(o.platformWht), vatAdded = share(o.platformVat), netAdded = Financial.money(added - commissionAdded - whtAdded - vatAdded);
    if (netAdded < 0) throw new HttpsError("invalid-argument", "The deductions exceed the price of the missed item.");
    const plus = (value, amount) => Financial.money(Financial.money(value) + amount), version = Math.max(1, Number(o.preSettlementCorrectionVersion || 0) + 1), movementId = `platform_presettle_${o.id}_${version}`, saleAt = Number(o.timestamp) || Date.now();
    if (added > 0) await assertAccountingPeriodOpen(db, saleAt, "adding an item to this sale");
    const approval = await platformPayoutAuthority(db, data, actor, "correct_platform_presettlement", o.id, netAdded, movementId, reason), approvedBy = approval.record.approvedEmail || approval.record.approvedRole, now = Date.now();
    const accounts = (await db.ref("/cfAccounts").get()).val() || {}, taxSettings = (await db.ref("/taxSettings").get()).val() || {}, tax = Financial.effectiveTaxFor(taxSettings, saleAt);
    // The original sale must be in the ledger at its original amount before a difference is added to it.
    if (added > 0) await postOrderFinancial(db, o, accounts, {uid: "server", role: "server"}, taxSettings);
    const lineItems = existing.concat(lines), money = {grossPlatform: plus(oldGross, added), subtotal: plus(o.subtotal != null ? o.subtotal : oldGross, added), total: plus(o.total, added), commission: plus(o.commission, commissionAdded), netPlatform: plus(oldNet, netAdded)};
    if (o.netSalesPlatform != null) money.netSalesPlatform = plus(o.netSalesPlatform, added);
    if (whtAdded) money.platformWht = plus(o.platformWht, whtAdded);
    if (vatAdded) money.platformVat = plus(o.platformVat, vatAdded);
    const payments = listFromFirebase(o.payments);
    if (added > 0 && payments.length === 1) money.payments = [Object.assign({}, payments[0], {amount: plus(payments[0].amount, added)})];
    const fields = Object.assign({}, added > 0 ? money : {}, {lineItems, items: [financeText(o.items, 4000), platformItemText(lines)].filter(Boolean).join(", "), itemsAddedAt: now, itemsAddedBy: actor.uid, preSettlementCorrected: true, preSettlementCorrectionVersion: version, preSettlementCorrectedAt: now, preSettlementCorrectedBy: actor.uid, preSettlementCorrectionReason: reason}), corrected = Object.assign({}, o, fields);
    const uncosted = UncostedSales.registerRows({order: corrected, orderId: o.id, variant: `add${version}`, now, businessDate: financeDateFromTimestamp(Number(o.completedAt || o.receivedAt || o.timestamp) || now), lines: lines.map((line, index) => ({lineIndex: existing.length + index, itemKey: line.itemKey, itemName: line.name, size: line.size, qty: line.qty, optLabels: line.optLabels, message: "Item added after the sale. Its stock and cost are not posted yet."}))}), rowIds = Object.keys(uncosted);
    fields.costPendingLines = Number(o.costPendingLines || 0) + rowIds.length;
    const movement = added > 0 ? Financial.postingDifference(Financial.orderPosting(o, accounts, tax), Financial.orderPosting(corrected, accounts, tax), "platform_presettlement_correction", o.id, "Missed item added") : null;
    const ref = financeText(o.platformRef || o.id, 60), history = {version, kind: "items_added", requestId, items: lines, uncostedSaleIds: rowIds, amountAlreadyIncluded: included, grossAdded: added, commissionAdded, whtAdded, vatAdded, netAdded, before: {gross: oldGross, commission: Financial.money(o.commission), net: oldNet}, after: {gross: plus(oldGross, added), commission: plus(o.commission, commissionAdded), net: plus(oldNet, netAdded)}, reason, platformRef: ref, approvalId: approval.id, approvedBy, actorUid: actor.uid, actorRole: actor.role, at: now, movementId: movement ? movementId : ""};
    const writes = Object.assign({}, approval.usedWrites, {[`${current.node}/${o.id}/preSettlementCorrections/${version}`]: history, [`operationalAudit/${now}_platform_item_added_${o.id}`]: {action: "add_platform_order_items", sourceType: "order", sourceId: o.id, platformRef: ref, channel: o.channel, items: platformItemText(lines), before: history.before, after: history.after, amountAlreadyIncluded: included, reason, approvalId: approval.id, actorUid: actor.uid, actorRole: actor.role, financialEffect: movement ? "posting_difference" : "none", ts: now, schemaVersion: 1}});
    Object.keys(fields).forEach((key) => { writes[`${current.node}/${o.id}/${key}`] = fields[key]; });
    rowIds.forEach((id) => { writes[`uncostedSales/${id}`] = Object.assign(uncosted[id], {addedAfterSale: true}); });
    if ((await db.ref(`/activeOrders/${o.id}`).get()).exists()) Object.keys(fields).forEach((key) => { writes[`activeOrders/${o.id}/${key}`] = fields[key]; });
    if (movement) {
      Object.assign(movement, {occurredAt: saleAt, approvalId: approval.id, approvedBy, correctionRecordedAt: now, platformRef: ref});
      const committed = await commitFinancial(db, movementId, movement, actor, writes);
      if (committed.duplicate) throw new HttpsError("aborted", "This order was changed at the same time. Refresh and try again.");
    } else await db.ref().update(writes);
    return {order: corrected, node: current.node, history, duplicate: false};
  });
  // The sale is posted. Everything below can be repeated safely by a retry of the same request.
  const {order, history} = posted, cost = order.voided ? {cost: 0, pending: []} : await postAddedItemCosts(db, order.id, listFromFirebase(history.uncostedSaleIds), actor, reason);
  // Recorded on the correction, so a retry after an interruption re-issues the Z report, and only then.
  const zReport = history.zReissuedAt || order.voided ? "" : await reissueZForAddedItems(db, order, actor, reason);
  if (zReport === "reissued") await db.ref(`/${posted.node}/${order.id}/preSettlementCorrections/${history.version}/zReissuedAt`).set(Date.now());
  return {orderId: order.id, platformRef: history.platformRef, items: platformItemText(listFromFirebase(history.items).map((line) => Object.assign({optLabels: []}, line))), grossAdded: history.grossAdded, gross: history.after.gross, net: history.after.net, cost: cost.cost, costPending: cost.pending, zReport, duplicate: posted.duplicate};
}
