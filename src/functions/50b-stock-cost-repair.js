// ---------------------------------------------------------------------------
// Repair of a purchase corrected while stock was below zero (24 Dec 2026).
// Eight packs of tissue were entered as 8 pieces, then corrected to 22,400 while 12,258 were
// oversold. The old rule spread the oversold value over the new stock and produced a unit cost of
// -96.01. Two things followed: a sale whose total cost turned negative never posted any Cost of
// Sales to Finance Books, and a later revaluation posted the false difference as a gain.
// The rule is fixed in applyInventoryMovement. This finds what it left behind, shows it, and - only
// for a super admin who confirms the exact figures - corrects it with linked entries:
//   1. each affected sale gets its true cost, posted on its own sale date like any other sale;
//   2. sales already posted at the wrong cost get one difference entry per day;
//   3. a revaluation gain is reduced to the gain that is real.
// Stock quantities, purchases and the posted entries themselves are never edited.
// ---------------------------------------------------------------------------
const STOCK_COST_REPAIR_ROLES = ["owner", "superadmin"];
async function findStockCostErrors(db) {
  const snap = await db.ref("/inventoryMovements").orderByChild("type").equalTo("purchase_quantity_correction").get(), rows = snap.val() || {};
  return Object.keys(rows).map((id) => Object.assign({}, rows[id], {id})).filter((row) => qty6(row.balanceBefore) < 0 && qty6(row.balanceAfter) > 0 && qty6(row.costAfter) < 0);
}
function repairedAccounts(order, pair, difference) {
  const accounts = Object.assign({}, order.cogsAccountSnapshot || {}); accounts[pair] = Financial.money(Number(accounts[pair] || 0) + difference);
  const categories = Object.assign({}, order.cogsCategorySnapshot || {}); categories.unallocated = Financial.money(Number(categories.unallocated || 0) + difference);
  return {cogsSnapshot: Financial.money(Object.keys(accounts).reduce((sum, key) => sum + Number(accounts[key] || 0), 0)), cogsAccountSnapshot: accounts, cogsCategorySnapshot: categories};
}
async function stockCostRepairPlan(db, correctionId) {
  const read = async (path) => (/* download-ok: action single records by exact id for one confirmed repair */await db.ref(path).get()).val(), id = financeKey(correctionId, "Stock correction"), correction = Object.assign({id}, await read(`/inventoryMovements/${id}`));
  if (correction.type !== "purchase_quantity_correction" || !(qty6(correction.balanceBefore) < 0) || !(qty6(correction.costAfter) < 0)) throw new HttpsError("failed-precondition", "This stock correction did not leave a wrong cost.");
  const itemId = financeKey(correction.itemId, "Stock item"), stop = (message) => { throw new HttpsError("failed-precondition", `${correction.itemName || itemId}: ${message}`); };
  const source = (await db.ref("/inventoryMovements").orderByChild("sourceId").equalTo(String(correction.sourceId || "")).get()).val() || {};
  const purchase = Object.keys(source).map((key) => Object.assign({}, source[key], {id: key})).find((row) => row.type === "purchase" && row.itemId === itemId);
  if (!purchase || Number(purchase.version) >= Number(correction.version)) stop("the purchase behind this correction was not found.");
  const boughtQty = qty6(Number(purchase.qty) + Number(correction.qty)), trueCost = Number(purchase.totalCost) / boughtQty;
  if (!(boughtQty > 0) || !(trueCost >= 0)) stop("the corrected purchase has no usable cost.");
  const accounting = (await read(`/inventoryAccounting/${itemId}/version`)) || 0, DAY = 86400000, byVersion = {};
  // Offline sales can carry an earlier sale time, so the scan starts two days before the purchase.
  for (let at = Number(purchase.occurredAt) - 2 * DAY; at <= Date.now(); at += DAY) {
    const rows = (await db.ref("/inventoryMovements").orderByChild("occurredAt").startAt(at).endAt(at + DAY - 1).get()).val() || {};
    Object.keys(rows).forEach((key) => { const row = rows[key]; if (row && row.itemId === itemId && Number(row.version) >= Number(purchase.version)) byVersion[Number(row.version)] = Object.assign({}, row, {id: key}); });
  }
  let end = 0;
  for (let version = Number(purchase.version); version <= Number(accounting); version += 1) {
    if (!byVersion[version]) stop(`stock entry ${version} was not found, so the correction would be incomplete.`);
    if (version > Number(correction.version) && !(qty6(byVersion[version].costAfter) < 0)) {end = version; break;}
  }
  if (!end) stop("its unit cost is still negative. Set the correct cost first.");
  const closing = byVersion[end]; if (closing.type !== "revaluation") stop("its cost was reset by an entry this repair does not support.");
  // A sale finishing at the moment of the reset can hold the old cost while its stock entry does not.
  for (const row of Object.values(byVersion).filter((entry) => Number(entry.version) > end && Number(entry.version) <= end + 20 && entry.type === "sale_usage" && entry.sourceType === "order")) if (Number((await findOrder(db, row.sourceId)).order.cogsSnapshot) < 0) stop(`sale ${row.sourceId} finished while the cost was being reset and needs a manual review.`);
  const window = Object.keys(byVersion).map(Number).filter((version) => version > Number(purchase.version) && version < end).sort((a, b) => a - b).map((version) => byVersion[version]);
  const sales = window.filter((row) => row.type === "sale_usage" && row.sourceType === "order"), other = window.filter((row) => row.id !== correction.id && !sales.includes(row));
  if (other.some((row) => !["staff_use", "usage_reversal"].includes(row.type)) || Math.abs(other.reduce((sum, row) => sum + Number(row.qty), 0)) > 0.000001) stop("other stock entries used the wrong cost and need a manual review.");
  const item = (await read(`/inventory/${itemId}`)) || {}, accounts = BooksBridge.itemAccounts(item), pair = `${accounts.inventory}|${accounts.cost}`, repairId = financeKey(`costfix_${id}`, "Repair ID").slice(0, 120);
  if (!accounts.inventory || !accounts.cost) stop("it has no inventory and cost accounts.");
  const orders = [];
  for (let i = 0; i < sales.length; i += 20) orders.push(...await Promise.all(sales.slice(i, i + 20).map(async (row) => {
    const found = await findOrder(db, row.sourceId), o = found.order, done = o.costRepair && o.costRepair.id === repairId ? o.costRepair.before : null, old = done ? Object.assign({}, o, done) : o;
    // A voided sale that never posted a cost has nothing to correct. Its stock use still counts below.
    if (o.voided && !(Number(old.cogsSnapshot) > 0) && !o.inventoryReversed) return null;
    if (o.voided || o.unpaidSale || o.inventoryReversed || o.completedOrderCorrectionId || !old.cogsAccountSnapshot) stop(`sale ${o.id} was voided, reversed or changed and needs a manual review.`);
    const plan = await read(`/orderInventoryPlans/${o.id}`), planLines = (plan && plan.lines ? Object.values(plan.lines) : []).filter((l) => l && l.ingredientId === itemId);
    if (planLines.length && Math.abs(planLines.reduce((sum, l) => sum + Number(l.totalCost || 0), 0) + Number(row.qty) * Number(row.unitCost)) > 0.05) stop(`sale ${o.id} was costed differently from its stock entry and needs a manual review.`);
    const next = repairedAccounts(old, pair, Financial.money(Number(row.totalCost) - Number(row.qty) * trueCost));
    if (!(next.cogsSnapshot > 0) || Object.values(next.cogsAccountSnapshot).some((value) => value < 0)) stop(`sale ${o.id} would still have a negative cost.`);
    const saleAt = Number((await read(`/financialMovements/sale_${o.id}/occurredAt`)) || 0); if (!saleAt) stop(`sale ${o.id} has not reached Finance Books yet.`);
    const legs = (value) => BooksBridge.cogsLines(Object.assign({}, o, value), {}, {}).reduce((net, l) => { net[l.account] = Financial.money((net[l.account] || 0) + l.debit - l.credit); return net; }, {});
    return {id: o.id, node: found.node, done: !!done, saleAt, date: financeDateFromTimestamp(saleAt), posted: Number(old.cogsSnapshot) > 0, before: Object.assign({cogsAccountSnapshot: old.cogsAccountSnapshot}, old.cogsCategorySnapshot ? {cogsCategorySnapshot: old.cogsCategorySnapshot} : {}, {cogsSnapshot: old.cogsSnapshot}), after: next, oldLegs: legs(old), newLegs: legs(next)};
  })));
  for (let i = orders.length - 1; i >= 0; i -= 1) if (!orders[i]) orders.splice(i, 1);
  const add = (net, legs, sign) => Object.keys(legs).forEach((account) => { net[account] = Financial.money((net[account] || 0) + sign * legs[account]); });
  const toLines = (net, label) => Object.keys(net).sort().filter((account) => Math.abs(net[account]) > 0.009).map((account) => Financial.line(account, Math.max(0, net[account]), Math.max(0, -net[account]), label));
  const costNet = {}, daily = {};
  orders.forEach((row) => { add(costNet, row.newLegs, 1); if (row.posted) { add(costNet, row.oldLegs, -1); daily[row.date] = daily[row.date] || {}; add(daily[row.date], row.newLegs, 1); add(daily[row.date], row.oldLegs, -1); } });
  // The real gain is what is left once oversold stock, the true purchase and true usage are counted.
  const posting = await read(`/financialMovements/invmove_${closing.id}`), usedQty = sales.reduce((sum, row) => sum - Number(row.qty), 0);
  if (!posting) stop("the revaluation has not reached Finance Books.");
  const realGain = Financial.money(Number(closing.balanceAfter) * Number(closing.costAfter) - (Number(purchase.balanceBefore) * Number(purchase.costBefore) + Number(purchase.totalCost) - usedQty * trueCost));
  const gainNet = {}; (posting.lines || []).forEach((l) => { gainNet[l.account] = Financial.money((gainNet[l.account] || 0) - Number(l.debit || 0) + Number(l.credit || 0)); });
  const legs = Object.keys(gainNet), inventoryLeg = legs.find((account) => account === `coa:${accounts.inventory}`), gainLeg = legs.find((account) => account !== inventoryLeg), postedGain = Financial.money(-gainNet[inventoryLeg]);
  if (legs.length !== 2 || !inventoryLeg || !gainLeg || !(postedGain > 0)) stop("the revaluation entry is not in the expected form.");
  const excess = Financial.money(postedGain - realGain), costMissing = Financial.money(Object.keys(costNet).filter((account) => /^coa:5/.test(account)).reduce((sum, account) => sum + costNet[account], 0));
  return {repairId, correctionId: id, itemId, itemName: String(correction.itemName || itemId), purchaseId: purchase.sourceId, boughtQty, trueCost: qty6(trueCost), revaluationId: closing.id, revaluationDocument: posting.documentNo || "", revaluedAt: Number(closing.occurredAt), saleCount: orders.length, unpostedCount: orders.filter((row) => !row.posted).length,
    postedGain, realGain, excess, costMissing, total: Financial.money(excess + costMissing), costLines: toLines(costNet, "Cost of Sales correction"), gainLines: toLines({[gainLeg]: excess, [inventoryLeg]: -excess}, "Remove false revaluation gain"),
    daily: Object.keys(daily).sort().map((date) => ({date, at: orders.find((row) => row.posted && row.date === date).saleAt, lines: toLines(daily[date], "Correct posted cost")})).filter((row) => row.lines.length), orders, pending: orders.filter((row) => !row.done).length};
}
function stockCostRepairView(plan) {
  return {correctionId: plan.correctionId, itemName: plan.itemName, boughtQty: plan.boughtQty, trueCost: plan.trueCost, revaluationDocument: plan.revaluationDocument, saleCount: plan.saleCount, unpostedCount: plan.unpostedCount, postedGain: plan.postedGain, realGain: plan.realGain, excess: plan.excess, costMissing: plan.costMissing, total: plan.total,
    lines: plan.costLines.concat(plan.gainLines).map((l) => ({account: l.account.replace(/^coa:/, ""), debit: l.debit, credit: l.credit}))};
}
async function listStockCostErrors(db) {
  const out = [];
  for (const row of await findStockCostErrors(db)) {
    if ((await db.ref(`/financialMovements/costfix_${row.id}_done`).get()).exists()) continue;
    out.push({correctionId: row.id, itemName: String(row.itemName || row.itemId), wrongCost: qty6(row.costAfter), at: Number(row.occurredAt)});
  }
  return out;
}
async function applyStockCostRepair(db, data, actor) {
  if (!STOCK_COST_REPAIR_ROLES.includes(actor.role)) throw new HttpsError("permission-denied", "Only a super admin can post a stock cost repair.");
  const reason = financeText(data.reason, 300); if (reason.length < 5) throw new HttpsError("invalid-argument", "Explain why this repair is being posted.");
  return withPaymentDecisionLock(db, `costfix_${financeKey(data.correctionId, "Stock correction")}`.slice(0, 160), actor, async () => {
    const plan = await stockCostRepairPlan(db, data.correctionId), finalId = `${plan.repairId}_done`;
    if ((await db.ref(`/financialMovements/${finalId}`).get()).exists()) return {duplicate: true, total: plan.total};
    if (data.expectedTotal == null || data.expectedExcess == null || Math.abs(Financial.money(data.expectedTotal) - plan.total) > 0.009 || Math.abs(Financial.money(data.expectedExcess) - plan.excess) > 0.009) throw new HttpsError("failed-precondition", "The figures changed since the preview. Review the new preview before posting.");
    for (const at of plan.orders.map((row) => row.saleAt).concat(plan.revaluedAt).filter((value, index, all) => all.findIndex((other) => financeDateFromTimestamp(other).slice(0, 7) === financeDateFromTimestamp(value).slice(0, 7)) === index)) await assertAccountingPeriodOpen(db, at, "posting this stock cost repair");
    const post = (id, at, lines, note, extra) => { const movement = Financial.movement("inventory_cost_repair", "inventoryCostRepair", plan.repairId, lines, Object.assign({occurredAt: at, actorName: financeText(actor.name || actor.role, 160), controlReason: `${note}. ${reason}`}, extra || {})); return commitFinancial(db, id, movement, actor, {}); };
    for (const day of plan.daily) await post(`${plan.repairId}_${day.date}`, day.at, day.lines, `${plan.itemName}: correct cost already posted on sales`);
    // Each sale keeps its original cost figures. Posting its Cost of Sales is idempotent by sale.
    for (let i = 0; i < plan.orders.length; i += 10) await Promise.all(plan.orders.slice(i, i + 10).map(async (row) => {
      if (!row.done) await OrderRecords.mergeMetadataIntoAuthoritativeOrder(db, row.id, Object.assign({}, row.after, {costRepair: {at: Date.now(), before: row.before, by: actor.uid, id: plan.repairId, itemId: plan.itemId}}));
      await postOrderCogsToBooks(db, row.id);
    }));
    // Posted last: this entry marks the repair complete, so an interrupted run resumes and never repeats.
    const now = Date.now();
    await post(finalId, plan.revaluedAt, plan.gainLines, `${plan.itemName}: reduce revaluation gain from ${plan.postedGain.toFixed(2)} to ${plan.realGain.toFixed(2)}`, {correctsMovementId: `invmove_${plan.revaluationId}`});
    await db.ref(`/operationalAudit/${now}_stock_cost_repair_${plan.itemId}`).set(operationalAuditRecord("stock_cost_repair", "inventory", plan.itemId, actor, {repairId: plan.repairId, reason, saleCount: plan.saleCount, postedGain: plan.postedGain, realGain: plan.realGain, costMissing: plan.costMissing, total: plan.total, trueCost: plan.trueCost}));
    return {applied: true, saleCount: plan.saleCount, excess: plan.excess, costMissing: plan.costMissing, total: plan.total};
  });
}
