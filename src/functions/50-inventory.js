const INVENTORY_MOVEMENT_TYPES = new Set([
  "opening_balance", "purchase", "sale_usage", "staff_use", "rnd_testing",
  "waste", "adjustment", "manual_edit", "usage_reversal",
  "void_reversal", "refund_reversal", "purchase_reversal", "purchase_quantity_correction", "purchase_cost_correction", "revaluation",
  "production", "production_reversal",
]);
function qty6(value) {
  return Math.round((Number(value) || 0) * 1000000) / 1000000;
}
/* One authority for recipe use on the server, mirroring the admin screens: the stock item TYPE
   decides it. Base, optional, both and consumable (packaging) are recipe items; operating and
   office supplies are not. A stored recipeItem flag is history, never a gate — legacy items carry
   a stale false that no screen could clear. */
function inventoryIsRecipeItem(item) { return String(item && item.type || "").indexOf("supply") < 0; }
function inventoryKey(value, label) {
  const key = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(key)) throw new HttpsError("invalid-argument", `${label} is invalid.`);
  return key;
}
function movementPermissions(type) {
  if (type === "purchase") return ["purchases", "inventory"];
  if (["staff_use", "rnd_testing", "usage_reversal"].includes(type)) return ["usage", "inventory"];
  if (["void_reversal", "refund_reversal"].includes(type)) return ["registerOps", "inventory"];
  return ["inventory"];
}
function openingMovement(itemId, item, now) {
  const qty = qty6(item && item.stock);
  const cost = qty6(item && item.cost);
  const id = `opening_${itemId}`;
  return {
    id, itemId, itemName: String(item && item.name || itemId).slice(0, 160),
    unit: String(item && item.unit || "").slice(0, 40), type: "opening_balance",
    qty, unitCost: cost, totalCost: money(qty * cost), balanceBefore: 0,
    balanceAfter: qty, costBefore: cost, costAfter: cost,
    sourceType: "migration", sourceId: "legacy-inventory", sourceLine: itemId,
    note: "Opening balance migrated from legacy inventory stock", actorUid: "server",
    actorName: "Release 3A migration", occurredAt: now, createdAt: now,
    version: 1, schemaVersion: 1,
  };
}
function seedInventoryAccounting(itemId, item, now) {
  const opening = openingMovement(itemId, item || {}, now);
  return {
    balance: opening.balanceAfter, unitCost: opening.costAfter, version: 1,
    initializedAt: now, lastMovementId: opening.id, lastMovementAt: now,
    applied: {[opening.id]: opening},
  };
}
// /inventoryAccounting/{itemId}.applied is the in-transaction idempotency set. It used to
// keep a full copy of every movement ever applied, so each sale re-downloaded the item's
// whole history (217 KB for a busy packaging item by Sep 2026) inside its transaction.
// A full copy is now kept only until its /inventoryMovements projection is written; then
// it becomes a small marker that is pruned after the retention window. Movements already
// projected are recognized before the transaction by their projection record.
// Markers only need to outlive the gap between the balance transaction and the projection
// write (seconds) plus event redelivery (retry-guard stops redelivery after two hours); after
// that the /inventoryMovements projection is the duplicate check, and projections are never
// deleted. 24 hours keeps a wide margin while holding a seventh of the markers that 7 days did
// -- every movement downloads this record twice (read + transaction).
const INVENTORY_APPLIED_RETENTION_MS = 24 * 3600000;
const INVENTORY_LEGACY_SETTLE_MS = 3600000;
function inventoryAppliedMarker(entry) { return !!(entry && typeof entry === "object" && Number(entry.projectedAt) > 0 && !entry.itemId); }
function compactInventoryApplied(applied, now) {
  const out = {};
  Object.keys(applied || {}).forEach((id) => {
    const entry = applied[id];
    if (inventoryAppliedMarker(entry) && Number(entry.projectedAt) < now - INVENTORY_APPLIED_RETENTION_MS) return;
    out[id] = entry;
  });
  return out;
}
// One-time, idempotent migration of legacy full copies: confirm (or restore) each old
// movement's projection, then replace the copy with a marker dated at the movement.
async function settleLegacyInventoryApplied(db, itemId, accounting, now) {
  const applied = accounting && accounting.applied || {};
  const legacy = Object.keys(applied).filter((id) => { const entry = applied[id]; return entry && !inventoryAppliedMarker(entry) && Number(entry.createdAt || 0) > 0 && Number(entry.createdAt) < now - INVENTORY_LEGACY_SETTLE_MS; });
  if (!legacy.length) return 0;
  const writes = {};
  for (let i = 0; i < legacy.length; i += 50) {
    const batch = legacy.slice(i, i + 50);
    const snaps = await Promise.all(batch.map((id) => db.ref(`/inventoryMovements/${id}`).get()));
    batch.forEach((id, index) => {
      if (!snaps[index].exists()) writes[`inventoryMovements/${id}`] = applied[id];
      writes[`inventoryAccounting/${itemId}/applied/${id}`] = {projectedAt: Number(applied[id].createdAt), version: Number(applied[id].version || 0), legacy: true};
    });
  }
  const restore = {}, mark = {};
  Object.keys(writes).forEach((path) => { (path.indexOf("inventoryMovements/") === 0 ? restore : mark)[path] = writes[path]; });
  if (Object.keys(restore).length) await db.ref().update(restore);
  await db.ref().update(mark);
  return legacy.length;
}
async function markInventoryProjected(db, itemId, ids, version, now) {
  const writes = {};
  ids.filter(Boolean).forEach((id) => { writes[`inventoryAccounting/${itemId}/applied/${id}`] = {projectedAt: now, version: Number(version || 0)}; });
  if (Object.keys(writes).length) await db.ref().update(writes);
}
async function repairInventoryProjections(db, itemId, accounting, item) {
  const version = Number(accounting.version || 0);
  const projection = {
    itemId, itemName: String(item && item.name || itemId).slice(0, 160),
    unit: String(item && item.unit || "").slice(0, 40),
    qty: qty6(accounting.balance), unitCost: qty6(accounting.unitCost),
    value: money(qty6(accounting.balance) * qty6(accounting.unitCost)),
    version, lastMovementId: accounting.lastMovementId || "",
    updatedAt: Number(accounting.lastMovementAt || Date.now()), schemaVersion: 1,
  };
  await Promise.all([
    db.ref(`/inventoryBalances/${itemId}`).transaction((current) => {
      if (current && Number(current.version || 0) > version) return;
      return projection;
    }),
    (async () => {
      // Read + conditional partial update (a transaction here aborted on the
      // admin SDK's initial null-cache pass, so /inventory.stock never synced
      // from the ledger). Only update fields the ledger owns; skip if a newer
      // ledger version already wrote.
      const invRef = db.ref(`/inventory/${itemId}`);
      const cur = (await invRef.get()).val();
      if (!cur) return;
      if (Number(cur.ledgerVersion || 0) > version) return;
      await invRef.update({stock: projection.qty, cost: projection.unitCost, ledgerVersion: version, ledgerUpdatedAt: projection.updatedAt});
    })(),
  ]);
  return projection;
}
const INVENTORY_BOOK_POSTING_TYPES = new Set(["waste", "staff_use", "rnd_testing", "adjustment", "manual_edit", "usage_reversal", "revaluation", "production", "production_reversal"]);
function inventoryBookAccountCode(item) {
  const code = String(item && item.inventoryAccount || "");
  return /^12[0-8]0$/.test(code) ? code : "1290";
}
// Every value-changing manual inventory movement posts a matching balanced
// Finance entry so inventory and the books can never diverge. Reconciliation
// adjustments/manual edits use one COGS basket (5905): debit is a loss and
// credit is a gain. Waste remains in 5900; staff and R&D use their mapped
// operating-expense accounts. Reversals exactly invert the original posting.
// Idempotent via commitFinancial(`invmove_${id}`); auto-mirrors to /books/journal.
function internalUsageAccount(type,movement){
  const fallback=type==="staff_use"?"6077":type==="rnd_testing"?"6078":"",requested=String(movement&&movement.usageAccount||fallback);
  if(!/^(5900|60\d{2})$/.test(requested)||requested==="5905")throw new HttpsError("failed-precondition","Internal usage requires an approved operating-expense account and cannot use inventory reconciliation 5905.");
  return requested;
}
function inventoryAdjustmentOffset(type,movement){
  const COST_OF_SALES_ACCOUNTS=["5000","5030","5040"],INVENTORY_OFFSET_CODES=["1200","1210","1220","1230","1240","1270","1280"];
  /* A batch card moves value between stock items: the produced pastry's own inventory account on the
     debit side, each consumed ingredient's account on the credit side. The offset is therefore always a
     12xx control account, never a P&L account, so a bake can never move profit. */
  if(type==="production"||type==="production_reversal"){
    const want=String(movement&&movement.offsetAccount||"").trim();
    if(!INVENTORY_OFFSET_CODES.includes(want))throw new HttpsError("failed-precondition","A batch card may only offset an inventory control account (12xx).");
    return want;
  }
  if(type==="revaluation"){
    /* A revaluation restates the cost of stock still on hand. It is a costing correction, not wastage,
       so 5900 is not offered. Owner's Capital is allowed only where the quantity path allows it too:
       correcting inventory the owner brought in, never an operating costing error. */
    const want=String(movement&&movement.offsetAccount||"5905").trim(),why=String(movement&&movement.adjustmentNature||"").trim().toLowerCase();
    if(!["3000","5905"].includes(want))throw new HttpsError("failed-precondition","A revaluation must offset 5905 Inventory Reconciliation Gain / (Loss), or 3000 Owner's Capital for a beginning inventory correction.");
    if(want==="3000"&&why!=="beginning-inventory")throw new HttpsError("failed-precondition","Owner's Capital may only offset a beginning inventory correction.");
    return want;
  }
  if(!["adjustment","manual_edit","waste"].includes(type))return "";
  const requested=String(movement&&movement.offsetAccount||"").trim(),nature=String(movement&&movement.adjustmentNature||movement&&movement.note||"").trim().toLowerCase();
  /* A costing correction puts back stock that was expensed but never consumed, so it credits the
     cost-of-sales account the error was charged to. It is not wastage and not a reconciliation
     gain, and no other adjustment may reach a cost-of-sales account. */
  if(COST_OF_SALES_ACCOUNTS.includes(requested)){
    if(nature!=="costing-correction")throw new HttpsError("failed-precondition","A cost of sales account may only offset a costing correction.");
    if(type!=="adjustment")throw new HttpsError("failed-precondition","A costing correction must be posted as a stock adjustment.");
    return requested;
  }
  if(nature==="costing-correction")throw new HttpsError("failed-precondition","A costing correction must offset the cost of sales account it was charged to.");
  if(!["3000","5900","5905"].includes(requested))throw new HttpsError("failed-precondition","Choose one approved Finance offset account: 3000 Owner's Capital, 5900 Wastage & Spoilage, or 5905 Inventory Reconciliation Gain / (Loss).");
  if(nature==="beginning-inventory"&&requested!=="3000")throw new HttpsError("failed-precondition","Beginning inventory must offset Owner's Capital and cannot affect profit or COGS.");
  if(requested==="3000"&&nature!=="beginning-inventory")throw new HttpsError("failed-precondition","Owner's Capital may only offset a beginning inventory correction.");
  if(String(movement&&movement.sourceType||"")==="new-inventory-item"&&requested!=="3000")throw new HttpsError("failed-precondition","New-item opening inventory must offset Owner's Capital.");
  if(String(movement&&movement.sourceType||"")==="inventory-xlsx"){
    const purpose=String(movement&&movement.importPurpose||"").trim().toLowerCase(),confirmed=movement&&movement.classificationConfirmed===true;
    if(!confirmed||!["opening","reconciliation"].includes(purpose))throw new HttpsError("failed-precondition","Choose and confirm the inventory import accounting purpose before posting.");
    if(purpose==="opening"&&(nature!=="beginning-inventory"||requested!=="3000"))throw new HttpsError("failed-precondition","A beginning-inventory import must post against Owner's Capital.");
    if(purpose==="reconciliation"&&(nature!=="inventory-reconciliation"||requested!=="5905"))throw new HttpsError("failed-precondition","A current inventory reconciliation import must post against account 5905.");
  }
  return requested;
}
async function postInventoryMovementToBooks(db, movement, item, actor, context) {
  const type = String(movement && movement.type || "");
  if (!INVENTORY_BOOK_POSTING_TYPES.has(type) || (context && context.nothingPosted)) return;
  const value = Financial.money(movement.totalCost); // signed: negative = stock out
  if (Math.abs(value) < 0.005 && type !== "usage_reversal") return;
  const invCode = inventoryBookAccountCode(item);
  const label = `${type.replace(/_/g, " ")} \u00b7 ${String(item && item.name || movement.itemId || "").slice(0, 120)}`;
  const varianceBasket = type === "adjustment" || type === "manual_edit",usageBasket=type==="staff_use"||type==="rnd_testing"?internalUsageAccount(type,movement):"",adjustmentOffset=inventoryAdjustmentOffset(type,movement);
  let lines;
  if(type==="usage_reversal"){
    const original=context&&context.originalFinancial;
    if(!original||!Array.isArray(original.lines)||!original.lines.length)throw new HttpsError("failed-precondition","The original internal-usage Finance posting is missing. Repair it before restoring inventory.");
    lines=original.lines.map((line)=>Financial.line(line.account,Number(line.credit)||0,Number(line.debit)||0,`Reverse ${label}`));
  } else
  if (value < 0) {
    const out = Financial.money(-value);
    lines = [Financial.line(adjustmentOffset?`coa:${adjustmentOffset}`:varianceBasket ? "coa:5905" : usageBasket?`coa:${usageBasket}`:"coa:5900", out, 0, label), Financial.line(`coa:${invCode}`, 0, out, label)];
  } else {
    lines = [Financial.line(`coa:${invCode}`, value, 0, label), Financial.line(adjustmentOffset?`coa:${adjustmentOffset}`:varianceBasket ? "coa:5905" : "coa:4990", 0, value, label)];
  }
  const mv = Financial.movement(`inventory_${type}`, "inventoryMovement", String(movement.id || ""), lines, {occurredAt: Number(movement.occurredAt || movement.createdAt || Date.now()), actorName: String(actor && actor.role || "server"), itemId: String(movement.itemId || ""), invAccount: invCode,inventorySourceType:String(movement.sourceType||""),adjustmentOffsetAccount:adjustmentOffset,adjustmentNature:String(movement.adjustmentNature||""),usageAccount:usageBasket||String(originalUsageAccount(context)||"")});
  await commitFinancial(db, `invmove_${String(movement.id || "")}`, mv, actor || {uid: "server", role: "server"});
}
// Receipts that meet a negative balance (31 Dec 2026). Units already sold beyond stock were charged to cost of
// sales at the old cost; the receipt then values them at its own cost, and until now nothing posted that
// difference, so stock value and Finance Books drifted apart. As in NetSuite and QuickBooks, it goes to the
// item's cost account. The same applies to what is left when a reversed purchase takes stock to zero.
// Purchase amendments post their own stock difference (43l), so they are left out.
const STOCK_TRUE_UP_TYPES = new Set(["purchase", "purchase_reversal", "purchase_quantity_correction", "production", "production_reversal"]);
// Returned stock comes back at today's cost while Finance Books reverse the cost originally charged. The
// difference goes back to the same cost account, so a voided sale leaves no cost of sales behind.
const STOCK_RETURN_TYPES = new Set(["void_reversal", "refund_reversal", "usage_reversal"]);
async function returnedStockValue(db, type, reversalOf, qty) {
  if (!STOCK_RETURN_TYPES.has(type) || !/^[A-Za-z0-9_-]{1,160}$/.test(String(reversalOf || ""))) return null;
  const original = (await db.ref(`/inventoryMovements/${reversalOf}`).get()).val();
  return original && qty6(original.qty) ? money(Math.abs(Number(original.totalCost) || 0) * Math.abs(qty / qty6(original.qty))) : null;
}
function stockTrueUpApplies(type, sourceType) {return STOCK_TRUE_UP_TYPES.has(type) && sourceType !== "purchase-amend";}
function stockTrueUpValue(movement, returnedValue) {
  if (returnedValue !== null) {
    const change = money(Number(movement.totalCost || 0) - returnedValue);
    return Math.abs(change) >= 0.05 ? change : 0; // a few centavos per returned ingredient is not worth a journal
  }
  const before = qty6(movement.balanceBefore), after = qty6(movement.balanceAfter);
  if (!stockTrueUpApplies(movement.type, movement.sourceType)) return 0;
  const value = money(after * qty6(movement.costAfter) - before * qty6(movement.costBefore) - Number(movement.totalCost || 0));
  // Unit costs keep six decimals, so ordinary receipts differ by a rounding of centavos. That is not posted.
  return before < 0 || after === 0 || Math.abs(value) > 0.01 + 0.000001 * (Math.abs(before) + Math.abs(after)) ? value : 0;
}
async function postStockTrueUpToBooks(db, movement, item, actor, context) {
  if (!movement || !movement.stockTrueUp) return;
  const value = Financial.money(movement.stockTrueUp); if (Math.abs(value) < 0.005) return;
  const inventory = inventoryBookAccountCode(item), cost = originalUsageAccount(context) || BooksBridge.itemAccounts(item).cost || "5090", amount = Math.abs(value), label = `${STOCK_RETURN_TYPES.has(movement.type) ? "Cost change on returned" : "Cost of"} ${String(item && item.name || movement.itemId || "").slice(0, 100)}${STOCK_RETURN_TYPES.has(movement.type) ? "" : " sold before it was received"}`;
  // Dated with its source document. Stock has already moved, so a month closed in the meantime moves the
  // posting to the day of the movement instead of failing it.
  const wanted = Number(movement.accountingAt || movement.occurredAt || movement.createdAt || Date.now());
  const occurredAt = await assertAccountingPeriodOpen(db, wanted, "revaluing this stock").then(() => wanted, (error) => {if (error instanceof HttpsError) return Number(movement.createdAt || Date.now()); throw error;});
  const lines = [Financial.line(`coa:${cost}`, value < 0 ? amount : 0, value > 0 ? amount : 0, label), Financial.line(`coa:${inventory}`, value > 0 ? amount : 0, value < 0 ? amount : 0, label)];
  await commitFinancial(db, `invmove_${String(movement.id || "")}_trueup`, Financial.movement("inventory_shortage_revaluation", "inventoryMovement", String(movement.id || ""), lines, {occurredAt, actorName: String(actor && actor.role || "server"), itemId: String(movement.itemId || ""), invAccount: inventory, inventorySourceType: String(movement.sourceType || "")}), actor || {uid: "server", role: "server"});
}
function originalUsageAccount(context){const original=context&&context.originalFinancial,line=original&&Array.isArray(original.lines)&&original.lines.find((row)=>/^coa:(5900|60\d{2})$/.test(String(row.account||"")));return line?String(line.account).slice(4):"";}
function openingCostMissing(item, itemId) {
  return new HttpsError("failed-precondition", `${String(item.name || itemId)} has positive opening stock without a unit cost. Restate its invoice-backed opening cost before posting inventory usage or adjustments.`);
}
// Every check an entry must pass BEFORE stock moves. Kept apart from the posting step so an entry of
// several lines is checked as a whole first (31 Dec 2026): a refused line used to leave the lines
// before it deducted, while the screen said that stock was not changed.
async function prepareInventoryMovement(db, raw) {
  raw = raw || {};
  const itemId = inventoryKey(raw.itemId, "Inventory item");
  const movementId = inventoryKey(raw.movementId, "Movement ID");
  const type = String(raw.type || "").trim();
  if (!INVENTORY_MOVEMENT_TYPES.has(type) || type === "opening_balance") {
    throw new HttpsError("invalid-argument", "Inventory movement type is invalid.");
  }
  const qty = qty6(raw.qty);
  const requestedCost = qty6(raw.unitCost);
  const setCost = raw.setCost === true || type === "purchase" || type === "purchase_reversal" || type === "purchase_quantity_correction" || type === "purchase_cost_correction" || type === "revaluation";
  if (type === "purchase" && qty > 0 && !(requestedCost > 0)) throw new HttpsError("invalid-argument", "A received purchase must have a unit cost greater than zero.");
  /* A batch card states what the bake it produced is worth, so its movements carry their own unit
     cost the way a purchase does: without it the pastry leg would move the item's old cost. */
  if ((type === "production" || type === "production_reversal") && qty !== 0 && !(requestedCost > 0)) throw new HttpsError("invalid-argument", "A batch card movement must carry a unit cost greater than zero.");
  /* Purchase Edit: a corrected purchase amount. Only the share of the delivery still on hand
     restates the stock value; the rest of the difference was already used and is charged to the
     item's cost account by the purchase correction journal (this movement posts no journal itself). */
  const costCorrectionValue = type === "purchase_cost_correction" ? Math.round((Number(raw.valueDelta) || 0) * 100) / 100 : 0, costCorrectionLineQty = type === "purchase_cost_correction" ? qty6(raw.lineQty) : 0;
  if (type === "purchase_cost_correction") {
    if (qty !== 0) throw new HttpsError("invalid-argument", "A purchase cost correction changes value only. Correct quantity separately.");
    if (!Number.isFinite(costCorrectionValue) || costCorrectionValue === 0 || Math.abs(costCorrectionValue) > 100000000) throw new HttpsError("invalid-argument", "The purchase cost correction amount is invalid.");
    if (!(costCorrectionLineQty > 0)) throw new HttpsError("invalid-argument", "The corrected purchase line quantity is required.");
  }
  if (type === "revaluation") {
    if (qty !== 0) throw new HttpsError("invalid-argument", "A revaluation changes the unit cost only. Use a stock adjustment to move quantity.");
    if (!(requestedCost >= 0)) throw new HttpsError("invalid-argument", "Enter the corrected unit cost.");
  }
  if (!Number.isFinite(qty) || Math.abs(qty) > 100000000) throw new HttpsError("invalid-argument", "Inventory quantity is invalid.");
  if (qty === 0 && !setCost) throw new HttpsError("invalid-argument", "Inventory movement quantity cannot be zero.");
  if (requestedCost < 0 || requestedCost > 100000000) throw new HttpsError("invalid-argument", "Inventory unit cost is invalid.");
  const itemRef = db.ref(`/inventory/${itemId}`);
  const item = (await itemRef.get()).val();
  if (!item) throw new HttpsError("not-found", "Inventory item no longer exists.");
  if (type === "manual_edit" && setCost && !(requestedCost > 0) && qty6(item.stock) + qty > 0) throw new HttpsError("invalid-argument", `${String(item.name || itemId)} would have stock without a unit cost. Enter its cost per unit.`);
  let postingContext={};
  if(type==="staff_use"||type==="rnd_testing"){
    const chart=await ensureBooksChart(db),usageAccount=internalUsageAccount(type,raw),row=chart[usageAccount];
    if(!row||row.active===false||!(row.type==="Expense"||usageAccount==="5900"))throw new HttpsError("failed-precondition",`Internal usage account ${usageAccount} must be an active Expense account (or 5900 Wastage & Spoilage).`);
    raw.usageAccount=usageAccount;raw.usageKind=String(raw.usageKind||type).slice(0,80);
  }
  if(type==="usage_reversal"){
    const reversalOf=inventoryKey(raw.reversalOf,"Original inventory movement ID"),[originalInventorySnap,originalFinancialSnap]=await Promise.all([db.ref(`/inventoryMovements/${reversalOf}`).get(),db.ref(`/financialMovements/invmove_${reversalOf}`).get()]),originalInventory=originalInventorySnap.val()||{},originalFinancial=originalFinancialSnap.val();
    // A line worth less than half a centavo never reached Finance Books, so its return has nothing to reverse there.
    const nothingPosted=originalInventory.sourceType==="internal-usage"&&!originalFinancial&&Math.abs(Number(originalInventory.totalCost)||0)<0.005;
    if(nothingPosted)postingContext={nothingPosted:true};
    else if(originalInventory.sourceType!=="internal-usage"||!originalFinancial||!["inventory_staff_use","inventory_rnd_testing","inventory_waste"].includes(String(originalFinancial.type||"")))throw new HttpsError("failed-precondition","Only a posted internal-usage movement can be reversed through Internal Usage.");
    else postingContext={originalFinancial};
  }
  if (["purchase", "waste", "staff_use", "rnd_testing", "adjustment", "manual_edit", "production", "production_reversal"].includes(type)) {
    const invAcct = String(item.inventoryAccount || ""), costAcct = String(item.costAccount || item.cogsAccount || "");
    const invOk = ["1200", "1210", "1220", "1230", "1240", "1270", "1280"].includes(invAcct);
    const costOk = ["5000", "5010", "5020", "5030", "5040", "6070", "6075"].includes(costAcct);
    if (!invOk || !costOk) throw new HttpsError("failed-precondition", `\u201c${String(item.name || itemId)}\u201d is missing its Inventory Asset (12xx) and/or COGS account (5xxx). Map the item under Stock Items before recording a ${type.replace(/_/g, " ")}.`);
  }
  const now = Date.now();
  if (Number(raw.occurredAt) && Number(raw.occurredAt) > now + 2 * 86400000) throw new HttpsError("invalid-argument", "An inventory movement can\u2019t be dated in the future.");
  /* Every check the Finance Books posting makes runs BEFORE stock moves. The offset-account and closed-month
     checks used to run only after the stock transaction, so a refused waste/adjustment left stock changed with
     no journal, and a retry re-posted the same stored movement and failed again (found in UAT, 21 Oct 2026).
     The validated values are the exact ones the stored movement keeps (same slicing as the movement record). */
  if (INVENTORY_BOOK_POSTING_TYPES.has(type)) {
    inventoryAdjustmentOffset(type, {offsetAccount: String(raw.offsetAccount || "").slice(0, 4), adjustmentNature: String(raw.adjustmentNature || "").slice(0, 80), note: String(raw.note || "").slice(0, 500)});
    await assertAccountingPeriodOpen(db, Number(raw.occurredAt || now), `recording this ${type.replace(/_/g, " ")}`);
  } else if (qty6(item.stock) < 0 && stockTrueUpApplies(type, String(raw.sourceType || type))) {
    await assertAccountingPeriodOpen(db, Number(raw.accountingAt || raw.occurredAt || now), "receiving stock on an item that is below zero");
  }
  // A legacy item with stock but no cost and no ledger is refused below as well; read only in that rare case.
  if (type !== "purchase" && qty6(item.stock) > 0 && !(qty6(item.cost) > 0) && !(await db.ref(`/inventoryAccounting/${itemId}`).get()).exists()) throw openingCostMissing(item, itemId);
  return {raw, itemId, movementId, type, qty, requestedCost, setCost, costCorrectionValue, costCorrectionLineQty, item, postingContext, now};
}

async function applyInventoryMovement(db, movementInput, actor, prepared) {
  const {raw, itemId, movementId, type, qty, requestedCost, setCost, costCorrectionValue, costCorrectionLineQty, item, postingContext, now} = prepared || await prepareInventoryMovement(db, movementInput);
  let duplicate = false, insufficient = false, insufficientValue = false, nothingToRevalue = false, negativeCost = false;
  const accountingRef = db.ref(`/inventoryAccounting/${itemId}`);
  const projectedSnap = await db.ref(`/inventoryMovements/${movementId}`).get();
  let existingAccounting = (await accountingRef.get()).val();
  if (existingAccounting && await settleLegacyInventoryApplied(db, itemId, existingAccounting, now)) existingAccounting = (await accountingRef.get()).val();
  if (projectedSnap.exists() && existingAccounting) {
    // Already applied and projected: never touch the balance again.
    const projected = projectedSnap.val();
    await postInventoryMovementToBooks(db, projected, item, actor, postingContext);
    await postStockTrueUpToBooks(db, projected, item, actor, postingContext);
    await repairInventoryProjections(db, itemId, existingAccounting, item);
    return {movement: projected, duplicate: true};
  }
  if (!existingAccounting && qty6(item.stock) > 0 && !(qty6(item.cost) > 0) && type !== "purchase") throw openingCostMissing(item, itemId);
  // RTDB transactions may invoke the updater once with an empty local cache
  // before the server value arrives.  A purchase reversal must not seed that
  // pass from the legacy inventory projection because its stock can be stale.
  // Preload the authoritative ledger so the first pass uses the real balance.
  const returnedValue = await returnedStockValue(db, type, raw.reversalOf, qty);
  const accountingSeed = existingAccounting || seedInventoryAccounting(itemId, item, now);
  const result = await accountingRef.transaction((current) => {
    negativeCost = false;
    const base = current || accountingSeed;
    const state = Object.assign({}, base, {applied: compactInventoryApplied(base.applied, now)});
    if (state.applied[movementId]) { duplicate = true; return state; }
    const before = qty6(state.balance);
    const costBefore = qty6(state.unitCost || item.cost);
    const after = qty6(before + qty);
    if (["purchase_reversal", "purchase_quantity_correction"].includes(type) && after < 0) {insufficient = true; return;}
    if (type === "revaluation" && !(before > 0)) {nothingToRevalue = true; return;}
    if (type === "revaluation" && costBefore < 0) {negativeCost = true; return;}
    let costAfter = costBefore, costCorrectionStock = 0;
    if (type === "purchase_cost_correction") {
      const onHand = Math.max(0, Math.min(before, costCorrectionLineQty));
      costCorrectionStock = before > 0 ? Math.round(costCorrectionValue * (onHand / costCorrectionLineQty) * 100) / 100 : 0;
      const valueAfter = (before * costBefore) + costCorrectionStock;
      if (before > 0 && valueAfter < -0.000001) {insufficientValue = true; return;}
      costAfter = before > 0 ? qty6(valueAfter / before) : costBefore;
    } else if (type === "purchase" && qty > 0 && requestedCost >= 0) {
      const denominator = before + qty;
      // A negative/zero opening balance represents prior uncosted consumption.
      // Blending it can create a nonsensical negative WAC, so the first receipt
      // that recovers such a balance establishes the new purchase cost.
      costAfter = before > 0 && denominator > 0 ? qty6(((before * costBefore) + (qty * requestedCost)) / denominator) : requestedCost;
    } else if (type === "purchase_reversal" && qty < 0 && requestedCost >= 0) {
      const remainingValue = (before * costBefore) + (qty * requestedCost);if (after > 0 && remainingValue < -0.000001) {insufficientValue=true;return;}
      costAfter = after > 0 ? qty6(remainingValue / after) : costBefore;
    } else if (type === "purchase_quantity_correction") {
      // This fixes units on the source document without changing money. Keep
      // the current carrying value and spread it over the corrected quantity.
      // Oversold stock has no carrying value to keep: like a purchase, the corrected line sets the cost.
      costAfter = before > 0 && after > 0 ? qty6((before * costBefore) / after) : after > 0 && requestedCost >= 0 ? requestedCost : costBefore;
    } else if ((type === "production" || type === "production_reversal") && requestedCost > 0) {
      // A bake blends into the pastries already on hand, as a purchase does (31 Dec 2026). It used to reprice all of
      // them at the new batch's cost. A bake taken back removes its own value the same way.
      const blended = (before * costBefore) + (qty * requestedCost);
      costAfter = before > 0 && after > 0 && blended > 0 ? qty6(blended / after) : before <= 0 && qty > 0 ? requestedCost : costBefore;
    } else if (setCost) {
      costAfter = requestedCost;
    }
    // Only an entry that would create a negative cost is refused; a sale is never held up by an old one.
    if (costAfter < 0 && !(costBefore < 0)) {negativeCost = true; return;}
    const version = Number(state.version || 0) + 1;
    const movement = {
      id: movementId, itemId,
      itemName: String(item.name || itemId).slice(0, 160), unit: String(item.unit || "").slice(0, 40),
      type, qty, unitCost: type === "purchase_cost_correction" ? costAfter : (type === "revaluation" || (type === "manual_edit" && setCost) || ["purchase", "purchase_reversal", "production", "production_reversal"].includes(type)) ? requestedCost : costBefore,
      /* A revaluation moves no quantity, so qty * cost is zero and nothing would reach the ledger.
         Its value is the restatement of the stock still on hand: qty on hand * (new cost - old cost). */
      ...(type === "purchase_cost_correction" ? {valueDelta: costCorrectionValue, stockValueDelta: costCorrectionStock, usedValueDelta: Math.round((costCorrectionValue - costCorrectionStock) * 100) / 100, lineQty: costCorrectionLineQty} : {}),
      totalCost: type === "purchase_cost_correction" ? costCorrectionStock : type === "purchase_quantity_correction" ? 0 : type === "revaluation" ? money(before * (requestedCost - costBefore)) :
        /* An entry that sets the cost (opening stock of a new item, a stock import) is worth the whole change in
           value. At the old cost a new item's opening stock was worth zero and never reached Finance Books. */
        type === "manual_edit" && setCost ? money(after * costAfter - before * costBefore) : money(qty * (["purchase", "purchase_reversal", "production", "production_reversal"].includes(type) ? requestedCost : costBefore)),
      balanceBefore: before, balanceAfter: after, costBefore, costAfter,
      sourceType: String(raw.sourceType || type).slice(0, 80),
      sourceId: String(raw.sourceId || "").slice(0, 160),
      sourceLine: String(raw.sourceLine || itemId).slice(0, 160),
      note: String(raw.note || "").slice(0, 500),
      actorUid: actor && actor.uid || "server",
      /* A stock adjustment is performed by the signed-in Admin, so the ledger names that person and
         not the cashier who happens to own the open POS shift. Sales and usage keep the on-duty
         staff name their caller supplies. */
      actorName: String((["adjustment", "waste", "manual_edit", "revaluation", "production", "production_reversal"].includes(type) && actor && actor.name) ? actor.name : (raw.actorName || actor && actor.role || "server")).slice(0, 120),
      occurredAt: Number(raw.occurredAt || now), createdAt: now, ...(Number(raw.accountingAt) ? {accountingAt: Number(raw.accountingAt)} : {}),
      reversalOf: String(raw.reversalOf || "").slice(0, 160), usageKind:String(raw.usageKind||"").slice(0,80),usageAccount:String(raw.usageAccount||"").slice(0,4),offsetAccount:String(raw.offsetAccount||"").slice(0,4),adjustmentNature:String(raw.adjustmentNature||"").slice(0,80),importPurpose:String(raw.importPurpose||"").slice(0,20),classificationConfirmed:raw.classificationConfirmed===true, version, schemaVersion: 3,
    };
    // These describe special entries only. A sale left all seven blank, one sixth of every stock record (31 Dec 2026).
    ["reversalOf", "usageKind", "usageAccount", "offsetAccount", "adjustmentNature", "importPurpose", "classificationConfirmed"].forEach((field) => {if (!movement[field]) delete movement[field];});
    const trueUp = stockTrueUpValue(movement, returnedValue); if (Math.abs(trueUp) >= 0.005) movement.stockTrueUp = trueUp;
    state.balance = after; state.unitCost = costAfter; state.version = version;
    state.lastMovementId = movementId; state.lastMovementAt = now;
    state.applied[movementId] = movement;
    return state;
  });
  if (!result.committed) {if (negativeCost) throw new HttpsError("failed-precondition", `${item.name || itemId} would have, or already has, a negative unit cost. Nothing was posted. Ask a super admin to check Sales awaiting cost before changing its cost.`);if (nothingToRevalue) throw new HttpsError("failed-precondition", `${item.name || itemId} has no stock on hand, so there is no value to restate. Receive stock first.`);if (insufficient) throw new HttpsError("failed-precondition", `Not enough remaining stock to reverse ${item.name || itemId}.`);if (insufficientValue) throw new HttpsError("failed-precondition", `The remaining stock value for ${item.name || itemId} cannot support this reversal.`);throw new Error(`Inventory transaction was not committed for ${itemId}`);}
  const accounting = result.snapshot.val();
  const appliedEntry = (accounting.applied || {})[movementId];
  let movement = inventoryAppliedMarker(appliedEntry) ? null : appliedEntry;
  const openingEntry = (accounting.applied || {})[`opening_${itemId}`];
  const opening = inventoryAppliedMarker(openingEntry) ? null : openingEntry;
  const writes = {};
  if (opening) writes[`inventoryMovements/${opening.id}`] = opening;
  if (movement) writes[`inventoryMovements/${movementId}`] = movement;
  if (Object.keys(writes).length) await db.ref().update(writes);
  // A concurrent attempt may already have projected and marked this movement.
  if (!movement && inventoryAppliedMarker(appliedEntry)) movement = (await db.ref(`/inventoryMovements/${movementId}`).get()).val();
  if (Object.keys(writes).length) await markInventoryProjected(db, itemId, [opening && opening.id, (accounting.applied || {})[movementId] === movement ? movementId : ""], accounting.version, Date.now());
  if (movement) await postInventoryMovementToBooks(db, movement, item, actor, postingContext);
  if (movement) await postStockTrueUpToBooks(db, movement, item, actor, postingContext);
  /* A stock adjustment that clears a large (or negative-book) difference is already its own
     treatment: the adjuster chose the reason and the Finance offset account, the movement posted
     the ledger entry, and /inventoryAdjustments/{id} keeps that audit record. The discrepancy row
     is therefore written HERE, once, already linked to the adjustment and the real actor, instead
     of by the browser as an unlinked "open" row that asked a manager to choose a treatment that
     had already been posted. */
  if (movement && ["adjustment","waste"].includes(type) && String(movement.sourceType || "") === "inventory-adjustment") {
    /* Best effort: the stock and the ledger entry are already committed, so a failure to write the
       audit flag must never report the adjustment itself as failed and invite a duplicate retry. */
    try { await recordStockAdjustmentDiscrepancy(db, movement, item, actor); }
    catch (error) { logger.warn("Stock adjustment discrepancy flag was not written", {movementId: String(movement.id || ""), error: String(error && error.message || error)}); }
  }
  await repairInventoryProjections(db, itemId, accounting, item);
  return {movement, duplicate};
}

// Inventory tolerance is one small settings node, cached briefly so a batch of adjustments
// costs at most one read instead of one per movement.
let stockAdjustmentTolerance={pct:null,loadedAt:0};
async function stockAdjustmentTolerancePct(db) {
  if (stockAdjustmentTolerance.pct!==null && Date.now()-stockAdjustmentTolerance.loadedAt<60000) return stockAdjustmentTolerance.pct;
  const value=Number((await db.ref("/posSettings/tolerances/invPct").get()).val());
  stockAdjustmentTolerance={pct:isFinite(value)&&value>=0?value:5,loadedAt:Date.now()};
  return stockAdjustmentTolerance.pct;
}
function inventoryAdjustmentDiscrepancyFields(movement, item, actor, actorName, occurredAt) {
  const before=qty6(movement.balanceBefore), after=qty6(movement.balanceAfter), qty=qty6(movement.qty), cost=qty6(movement.unitCost);
  const reason=String(movement.adjustmentNature || movement.type || "adjustment").slice(0,80);
  return {
    kind:"inventory", item:String(movement.itemName || item && item.name || movement.itemId || "").slice(0,160), ing:String(movement.itemId || ""),
    expectedQty:before, actualQty:after, variance:qty, value:money(-qty*cost),
    type:qty<0?"shortage":"overage", reason,
    status:"reviewed", financialStatus:"resolved_by_stock_adjustment", treatment:"stock_adjustment",
    offsetAccount:String(movement.offsetAccount || "").slice(0,4),
    adjustmentId:String(movement.sourceId || "").slice(0,160), movementId:String(movement.id || ""),
    resolutionMovementId:`invmove_${String(movement.id || "")}`,
    staff:actorName, actorUid:String(actor && actor.uid || ""), actorName,
    reviewedAt:occurredAt, reviewedBy:actorName, reviewedByUid:String(actor && actor.uid || ""),
    autoResolved:true, ts:occurredAt, date:financeDateFromTimestamp(occurredAt), schemaVersion:1,
  };
}
async function recordStockAdjustmentDiscrepancy(db, movement, item, actor) {
  const before=qty6(movement.balanceBefore), qty=qty6(movement.qty), cost=qty6(movement.unitCost);
  if (!qty) return;
  /* Same rule the adjustment screen used: a percentage of the book quantity, and any correction of
     a negative or zero book balance stays visible because the percentage is meaningless there. */
  const pct=before>0?Math.abs(qty)/before*100:100;
  const tolerance=await stockAdjustmentTolerancePct(db);
  if (!(pct>tolerance)) return;
  const occurredAt=Number(movement.occurredAt || movement.createdAt || Date.now());
  const actorName=String(actor && actor.name || movement.actorName || "Admin").slice(0,120);
  const key=`inv_${String(movement.id || "").slice(0,160)}`;
  await db.ref().update({
    [`discrepancies/${key}`]:inventoryAdjustmentDiscrepancyFields(movement, item, actor, actorName, occurredAt),
    [`operationalAudit/${Date.now()}_${key}`]:operationalAuditRecord("record_stock_adjustment_discrepancy","inventoryMovement",String(movement.id || ""),actor,{itemId:String(movement.itemId||""),qty,value:money(-qty*cost),variancePct:Math.round(pct*100)/100,tolerancePct:tolerance,offsetAccount:String(movement.offsetAccount||""),reason:String(movement.adjustmentNature||"")}),
  });
}
// One-time repair path for legacy inventory rows written by the browser without a link: match the
// row back to the stock adjustment that already treated it, then take the real actor from the
// movement (actorUid is server-set) and its name from the Admin record.
async function traceStockAdjustment(db, row) {
  const ing=String(row && row.ing || ""); if (!ing) return null;
  const ts=Number(row && row.ts || 0)||Date.now(), variance=qty6(row && row.variance);
  /* download-ok: rare one-time repair of legacy stock-adjustment flags; bounded ±1 hour indexed
     window on the ts index, then an exact item + quantity match. */
  const snap=await db.ref("/inventoryAdjustments").orderByChild("ts").startAt(ts-3600000).endAt(ts+3600000).get();
  const candidates=Object.keys(snap.val()||{}).map((key)=>Object.assign({id:key},snap.val()[key]||{})).filter((adj)=>String(adj.ing||"")===ing&&Math.abs(qty6(adj.delta)-variance)<0.000001);
  if (!candidates.length) return null;
  candidates.sort((a,b)=>Math.abs(Number(a.ts||0)-ts)-Math.abs(Number(b.ts||0)-ts));
  const adj=candidates[0], movementId=String(adj.movementId||""); if (!movementId) return null;
  const movement=(await db.ref(`/inventoryMovements/${financeKey(movementId,"Movement ID")}`).get()).val()||{};
  const actorUid=String(movement.actorUid||""), admin=actorUid?((await db.ref(`/admins/${actorUid}`).get()).val()||{}):{};
  const raw=admin&&typeof admin==="object"?admin:{};
  return {
    adjustmentId:String(adj.id||""), movementId,
    offsetAccount:String(adj.offsetAccount || movement.offsetAccount || "").slice(0,4),
    reason:String(adj.reason || movement.adjustmentNature || "adjustment").slice(0,80),
    actorUid, actorName:String(raw.name || raw.displayName || raw.email || adj.reason || "Admin").slice(0,120),
    occurredAt:Number(adj.ts || movement.occurredAt || ts),
  };
}

exports.postInventoryMovements = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 120, memory: "256MiB"},
  async (request) => {
    const db = getDatabase();
    const movements = listFromFirebase(request.data && request.data.movements);
    if (!movements.length || movements.length > 100) throw new HttpsError("invalid-argument", "Submit 1 to 100 inventory movements.");
    const serverOnly = new Set(["opening_balance", "sale_usage", "void_reversal", "refund_reversal", "purchase_reversal", "purchase_quantity_correction", "production", "production_reversal"]);
    if (movements.some((movement) => serverOnly.has(String(movement && movement.type || "")))) {
      throw new HttpsError("permission-denied", "That inventory movement type can only be posted by the server.");
    }
    // Purchases and internal usage are saved whole by savePurchase and saveInternalUsage. A page opened
    // before that change is stopped here, before stock moves, because it can no longer write the record.
    if (movements.some((movement) => String(movement && movement.type || "") === "purchase" || String(movement && movement.sourceType || "") === "internal-usage" || ["staff_use", "rnd_testing", "usage_reversal"].includes(String(movement && movement.type || "")))) {
      throw new HttpsError("failed-precondition", "This page is an older version. Press Ctrl + Shift + R to refresh it, then enter this again.", {stockUnchanged: true});
    }
    const actor = await requirePortalUser(db, request);
    if (!["owner", "superadmin", "admin", "manager"].includes(actor.role)) {
      const granted = (await db.ref(`/adminPerms/${actor.uid}`).get()).val() || {};
      const denied = movements.some((movement) => !movementPermissions(String(movement && movement.type || "")).some((key) => granted[key] === true));
      if (denied) throw new HttpsError("permission-denied", "This account cannot post one or more inventory movement types.");
    }
    // Nothing is posted until every line passes. The marker tells the screen that stock is untouched;
    // without it (a lost connection, a fault while posting) part of the entry may already be recorded.
    let prepared;
    try {
      prepared = await Promise.all(movements.map((movement) => prepareInventoryMovement(db, movement)));
    } catch (error) {
      if (error instanceof HttpsError) throw new HttpsError(error.code, error.message, {stockUnchanged: true});
      throw error;
    }
    const results = [];
    for (let index = 0; index < movements.length; index += 1) results.push(await applyInventoryMovement(db, movements[index], actor, prepared[index]));
    logger.info("Inventory movements posted", {uid: actor.uid, count: results.length, duplicates: results.filter((x) => x.duplicate).length});
    return {count: results.length, duplicates: results.filter((x) => x.duplicate).length, movements: results.map((x) => x.movement && x.movement.id)};
  },
);

exports.ensureInventoryLedger = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 300, memory: "512MiB"},
  async (request) => {
    const db = getDatabase();
    const actor = await requirePortalPermission(db, request, ["inventory"]);
    const markerRef = db.ref("/systemMaintenance/inventoryLedgerInitializedAt");
    const marker = Number((await markerRef.get()).val() || 0);
    if (marker && !(request.data && request.data.force === true && ["owner", "superadmin", "admin", "manager"].includes(actor.role))) {
      return {skipped: true, initializedAt: marker};
    }
    const inventory = /* download-ok: manual inventory ledger initialisation */(await db.ref("/inventory").get()).val() || {};
    const uncosted = Object.keys(inventory).filter((itemId) => qty6(inventory[itemId] && inventory[itemId].stock) > 0 && !(qty6(inventory[itemId] && inventory[itemId].cost) > 0));
    if (uncosted.length) throw new HttpsError("failed-precondition", `Inventory ledger initialization stopped: ${uncosted.slice(0, 8).map((itemId) => String(inventory[itemId].name || itemId)).join(", ")} ${uncosted.length > 8 ? `and ${uncosted.length - 8} more ` : ""}have positive stock without a unit cost. Enter invoice-backed opening costs first.`);
    let initialized = 0;
    for (const itemId of Object.keys(inventory)) {
      const ref = db.ref(`/inventoryAccounting/${itemId}`);
      const now = Date.now();
      let existed = false;
      const result = await ref.transaction((current) => {if (current) {existed = true; return current;} return seedInventoryAccounting(itemId, inventory[itemId], now);});
      const accounting = result.snapshot.val();
      const opening = accounting && accounting.applied && accounting.applied[`opening_${itemId}`];
      if (opening && !inventoryAppliedMarker(opening) && opening.id) await db.ref(`/inventoryMovements/${opening.id}`).set(opening);
      await repairInventoryProjections(db, itemId, accounting, inventory[itemId]);
      if (!existed) initialized++;
    }
    await markerRef.set(Date.now());
    logger.info("Inventory ledger ensured", {uid: actor.uid, items: Object.keys(inventory).length, initialized});
    return {items: Object.keys(inventory).length, initialized};
  },
);

function positiveOrderInventoryUsage(raw) {
  const usage={};
  Object.keys(raw||{}).forEach((itemId)=>{const quantity=qty6(raw[itemId]);if(quantity<0)throw new Error(`Order inventory usage cannot be negative for ${itemId}.`);if(quantity>0)usage[itemId]=quantity;});
  return usage;
}

function buildOrderInventoryPlan(costing, inv, ps, capturedAt) {
  const invCategories=ps.invCategories||{},categorySnapshot={food:0,beverage:0,packaging:0,directLabor:0,unallocated:0},accountSnapshot={};
  costing.lines.forEach((line)=>{const item=inv[line.ingredientId]||{},category=invCategories[item.category]||{},label=String(category.name||item.category||"").toLowerCase();let bucket="unallocated";if(/packag|cup|lid|straw|napkin|container/.test(label))bucket="packaging";else if(/beverage|drink|coffee|tea|milk|syrup|powder/.test(label))bucket="beverage";else if(/food|ingredient|bakery|kitchen|pastry|meal/.test(label))bucket="food";categorySnapshot[bucket]+=Number(line.totalCost)||0;const mapping=BooksBridge.itemAccounts(item),key=mapping.inventory&&mapping.cost?`${mapping.inventory}|${mapping.cost}`:"1290|5090";accountSnapshot[key]=Financial.money((accountSnapshot[key]||0)+Number(line.totalCost||0));});
  Object.keys(categorySnapshot).forEach((key)=>{categorySnapshot[key]=Math.round(categorySnapshot[key]*100)/100;});
  const uncosted=Array.isArray(costing.uncosted)?costing.uncosted:[];
  const plan={schemaVersion:1,capturedAt,capturedBy:"server",engineVersion:costing.engineVersion,usage:positiveOrderInventoryUsage(costing.usage),totalCost:costing.totalCost,categorySnapshot,accountSnapshot,cogsCovered:costing.cogsCovered,lines:costing.lines,warnings:costing.warnings};
  // Lines sold without a usable recipe carry no stock and no cost; they are recorded for
  // management to cost later. The database drops an empty usage map, so say so explicitly.
  plan.uncostedVersion=1;if(uncosted.length)plan.uncostedLines=uncosted;
  if(!Object.keys(plan.usage).length)plan.emptyUsage=true;
  return plan;
}

// Sale-time costing. Recipes, menu items, inventory and packaging rules are read record by
// record for the lines of this order (readCatalogKeyed), so a sale downloads a few KB instead
// of the whole catalog; the plan is identical to one built from the full catalog.
// A missing or broken recipe never refuses the sale (24 Sep 2026): that line is excluded from
// stock and cost and flagged in /uncostedSales for a manager to resolve.
async function calculateOrderInventoryPlan(db,order,capturedAt=Date.now(),orderId="") {
  const plan=await withCostingCatalog(db,(catalog,maps,ps)=>{
    const costing=UncostedSales.costOrderTolerant(Object.assign({},catalog,{lineItems:order.lineItems||[]}));
    return buildOrderInventoryPlan(costing,maps.inventory,ps,capturedAt);
  });
  // Logged from the finished plan only. The costing step runs again each time a record it needs has
  // been read (functions/lib/tracked-read.js); logging inside it reported about three false "no
  // usable recipe" warnings on every sale (31 Dec 2026).
  if((plan.uncostedLines||[]).length)logger.warn("Sale lines without a usable recipe",{orderId:orderId||String(order.id||""),lines:plan.uncostedLines.map(row=>`${row.itemKey}:${row.reason}`)});
  return plan;
}
// The costing context for sale-time costing and for later cost corrections of uncosted lines.
async function withCostingCatalog(db,compute){
  const [optSnap,ps]=await Promise.all([/* download-ok: catalog option recipes are menu configuration, not history (empty on 16 Sep 2026) */db.ref("/optionRecipes").get(),readPosSettings(db,["sharedBaseIngredients","optionCosts","packagingAssignments","invCategories"])]),optionRaw=optSnap.val()||{},optionRecipes={};
  Object.keys(optionRaw).forEach((key)=>{const row=optionRaw[key]||{};optionRecipes[row.label||key]=row;});
  return readCatalogKeyed(db,["recipes","inventory","menuItems","optionGroups","packagingRules"],(maps)=>compute({recipes:maps.recipes,inventory:maps.inventory,menuItems:maps.menuItems,sharedBaseIngredients:ps.sharedBaseIngredients||{},optionCosts:ps.optionCosts||{},optionRecipes,optionGroups:maps.optionGroups,packagingRules:maps.packagingRules,packagingAssignments:ps.packagingAssignments||{}},maps,ps));
}

exports.onOrderFinalize = onValueWritten(
  // Watch the complete order. A later POS retry can replace the order after
  // finalization and accidentally drop the confirmation metadata. Re-running
  // is safe because every ingredient movement has a deterministic ID.
  {ref: "/orders/{orderId}", region: "asia-southeast1", retry: true},
  async (event) => {
    const orderId = event.params.orderId;
    const db = getDatabase();
    const o = event.data.after.val();
    if (!o || (o.status !== "Completed" && o.status !== "Received") || !o.lineItems) return;
    if (o.inventoryDeducted && o.inventoryLedgerVersion === 1) return;
    try {
      await finalizeOrderInventory(db, orderId, o);
    } catch (err) {
      logger.error("onOrderFinalize failed", {orderId, error: String(err)});
      throw err;
    }
  },
);

// Shared by the trigger and by management recovery of sales that were stuck before
// 24 Sep 2026. Idempotent: the plan is immutable and every stock movement has a fixed ID.
async function finalizeOrderInventory(db, orderId, o) {
      // The immutable sale-time plan is read first. When it already exists (a
      // retry, or a re-write of an order that was finalized before archiving),
      // the catalog is not needed and is not downloaded again.
      const planSnap = await db.ref(`/orderInventoryPlans/${orderId}`).get();
      const hasPlan = planSnap.exists();
      // Otherwise the plan is costed now from the records this order uses.
      const capturedAt=Date.now(),candidate=hasPlan?null:await calculateOrderInventoryPlan(db,o,capturedAt,orderId);
      const planResult=await db.ref(`/orderInventoryPlans/${orderId}`).transaction((current)=>current||candidate,undefined,false),plan=planResult.snapshot.val();
      // A plan with no stock usage (every line uncosted) is stored without `usage`; it is valid.
      if(!UncostedSales.validPlan(plan))throw new Error("Immutable server inventory plan is missing for order "+orderId);
      const usage = positiveOrderInventoryUsage(plan.usage);
      const ids = Object.keys(usage);
      const cogs = Number(plan.totalCost)||0,cogsCategorySnapshot=plan.categorySnapshot||{},cogsAccountSnapshot=plan.accountSnapshot||{};

      await Promise.all(ids.map((ing) => applyInventoryMovement(db, {
        movementId: `sale_${orderId}_${ing}`,
        itemId: ing, type: "sale_usage", qty: -qty6(usage[ing]),
        sourceType: "order", sourceId: orderId, sourceLine: ing,
        note: `Ingredient usage for order ${orderId}`,
        occurredAt: Number(o.completedAt || o.receivedAt || Date.now()),
        actorName: o.onDuty || o.staff || "Order finalization",
      }, {uid: "server", role: "server"})));
      const uncostedLines = await uncostedLinesForPlan(db, plan, o.lineItems);
      const finalizationMetadata = {
        inventoryDeducted: true,
        inventoryUsage: usage,
        inventoryDeductedAt: Date.now(),
        cogsSnapshot: cogs,
        cogsCategorySnapshot,
        cogsCategorySnapshotVersion: 1,
        cogsAccountSnapshot,
        cogsAccountSnapshotVersion: 1,
        cogsCovered: plan.cogsCovered,
        // The line-by-line COGS trace stays in the immutable plan. Copying it onto the order
        // (about two thirds of every order record) made every order list download it again.
        cogsDetailSource: {
          path: `orderInventoryPlans/${orderId}`, engineVersion: plan.engineVersion, computedAt: plan.capturedAt,
          totalCost: cogs, lineCount: (plan.lines||[]).length, warningCount: (plan.warnings||[]).length,
        },
        costingEngineVersion: plan.engineVersion,
        deductedBy: "server",
        inventoryLedgerVersion: 1,
      };
      if (uncostedLines.length && o.voided !== true) finalizationMetadata.costPendingLines = uncostedLines.length;
      // Archiving can win the race while costing is running. A transaction will
      // never recreate a deleted live order; if it has already moved, attach the
      // exact same confirmation metadata to the archived source record instead.
      await OrderRecords.mergeMetadataIntoAuthoritativeOrder(db, orderId, finalizationMetadata);
      if (uncostedLines.length && o.voided !== true) await registerUncostedSale(db, orderId, o, uncostedLines, "sale");
      logger.info("Server deducted order", {orderId, items: ids.length, cogs, uncosted: uncostedLines.length});
      return {orderId, items: ids.length, uncosted: uncostedLines.length};
}

// Returns an order's deducted stock (void or refund with restock) and reverses its COGS leg. Shared by
// the live-order trigger and, since 16 Oct 2026, the archived-order trigger: a duplicate sale voided
// after archiving (for example from Books > Repair date mismatches) can now return its stock too.
async function reverseOrderInventoryAt(db, orderId, node) {
    const orderRef = db.ref(`/${node}/${orderId}`);
    const order = (await orderRef.get()).val();
    if (!order || order.inventoryReversed) return;
    const corrected = !!(order.completedOrderCorrectionId && order.correctedInventoryUsage), usage = positiveOrderInventoryUsage(corrected ? order.correctedInventoryUsage : (order.inventoryUsage || {}));
    if (order.inventoryDeducted !== true) {
      // A void/refund can be requested milliseconds after completion. Wait for
      // finalization so the reversal can link to—and exactly offset—the sale.
      throw new Error(`Order ${orderId} inventory finalization is not complete; retry reversal.`);
    }
    // A sale whose every line was uncosted took no stock: there is nothing to return, and the
    // reversal must complete rather than retry forever (24 Sep 2026).
    const type = order.voided ? "void_reversal" : "refund_reversal";
    await Promise.all(Object.keys(usage).map((itemId) => applyInventoryMovement(db, {
      movementId: `${type}_${orderId}_${itemId}`,
      itemId, type, qty: qty6(usage[itemId]), sourceType: "order_reversal",
      sourceId: orderId, sourceLine: itemId,
      note: String(order.inventoryReversalReason || order.refundReason || order.voidReason || "Inventory returned").slice(0, 500),
      reversalOf: corrected ? `crs_${order.correctionInventoryToken}_${itemId}` : `sale_${orderId}_${itemId}`, actorName: order.onDuty || order.staff || "Order reversal",
    }, {uid: "server", role: "server"})));
    // Cost corrections applied later to uncosted lines were real stock usage too.
    await reverseUncostedCostCorrections(db, orderId, order, type);
    await OrderRecords.mergeMetadataIntoAuthoritativeOrder(db, orderId, {
      inventoryReversed: true, inventoryReversedAt: Date.now(), inventoryReversalRequested: null,
      inventoryReversalLedgerVersion: 1,
    });
    // Reverse the sale's Books COGS leg (Dr COGS / Cr Inventory) now that its stock is returned,
    // so Inventory GL 12xx stays equal to physical and a cancelled sale leaves no stale COGS.
    // Idempotent via sources[cogs_reversal_<orderId>]; never a /financialMovements record.
    const invCategories = (await db.ref("/posSettings/invCategories").get()).val() || {};
    const cogsReversal = await readCatalogKeyed(db, ["inventory"], (maps) => BooksBridge.cogsReversalMovement(Object.assign({}, order, {inventoryReversed: true}), orderId, maps.inventory, invCategories));
    if (cogsReversal) {
      const bucket = BooksBridge.bucketFor(cogsReversal);
      await db.ref(`/books/journal/${bucket.key}`).transaction((current) => {
        const next = BooksBridge.applyDaily(current, cogsReversal, {});
        return next === undefined ? undefined : Object.assign(next, {updatedAt: Date.now()});
      }, undefined, false);
    }
    logger.info("Order inventory reversed", {orderId, type, items: Object.keys(usage).length});
}

exports.onOrderInventoryReversal = onValueWritten(
  {ref: "/orders/{orderId}/inventoryReversalRequested", region: ORDER_REGION, retry: true},
  async (event) => {
    if (event.data.after.val() !== true) return;
    await reverseOrderInventoryAt(getDatabase(), event.params.orderId, "orders");
  },
);

exports.onArchivedOrderInventoryReversal = onValueWritten(
  {ref: "/archivedOrders/{orderId}/inventoryReversalRequested", region: ORDER_REGION, retry: true},
  async (event) => {
    if (event.data.after.val() !== true) return;
    await reverseOrderInventoryAt(getDatabase(), event.params.orderId, "archivedOrders");
  },
);

// Release 8A: bounded retention. Idempotency claims, order locks, rate-limit
// windows, and daily telemetry accumulate forever otherwise. This daily sweep
// deletes only entries far past the window in which they can affect any live
// decision (locks/rate windows are minute-scale; command claims guard replay of
// long-closed orders; telemetry keeps ~4 months for trend review). Live data is
// never touched — cutoffs are deliberately generous.
