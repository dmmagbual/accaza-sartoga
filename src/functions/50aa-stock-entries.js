
// Purchases and internal usage saved by one server command (31 Dec 2026, AP plan step 1.5).
// The browser used to send stock, the record, the payment and the asset cards one after another, so a
// dropped connection left stock without its invoice or usage record. Now the server checks the whole
// entry, saves the record as "posting", posts everything under fixed IDs, and marks it "complete".
//   - Refused before anything posted: the draft is removed and the error carries stockUnchanged.
//   - Interrupted after something posted: the record stays "posting", is listed in /stockEntryQueue
//     (System Health reads it), and the same call or "Finish" continues it. Nothing can post twice.
const STOCK_ENTRY_LEASE_MS = 180000;
const PURCHASE_INVENTORY_ACCOUNTS = ["1200", "1210", "1220", "1230", "1240", "1270", "1280"], PURCHASE_COST_ACCOUNTS = ["5000", "5010", "5020", "5030", "5040", "6070", "6075"];
const PURCHASE_ITEM_TYPES = ["base", "option", "both", "consumable", "operating_supply", "office_supply"];
const DEFAULT_USAGE_ACCOUNTS = {staff: {name: "Staff consumption", expenseAccount: "6077"}, rnd: {name: "R&D / Testing", expenseAccount: "6078"}};

function stockEntryRefusal(message, code = "failed-precondition") {return new HttpsError(code, message, {stockUnchanged: true});}
function stockMovementKey(prefix, source, itemId) {return `${prefix}_${source}_${itemId}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 160);}
function stockNameKey(name) {return String(name == null ? "" : name).trim().toLowerCase().replace(/\s+/g, " ");}
// The cost check only explains the entry, so it is not part of what identifies it.
function entryFingerprint(content) {return crypto.createHash("sha256").update(JSON.stringify(Object.assign({}, content, {costCheck: null}))).digest("hex");}
function assertPurchasePosted(invoice) {
  if (invoice && invoice.postingState === "posting") throw new HttpsError("failed-precondition", "This purchase did not finish posting. Use Actions > Finish posting first, then make the change.");
}
// Anything thrown while the entry is only being checked means nothing was recorded.
async function checkedEntry(check) {
  try { return await check(); } catch (error) {
    if (error instanceof HttpsError) throw new HttpsError(error.code, error.message, Object.assign({}, error.details, {stockUnchanged: true}));
    throw error;
  }
}
// Is this entry really part-way? Its own record decides, so a queue row can never outlive the entry.
async function stockEntryOpen(db, id, row) {
  const record = (await db.ref(`/${row.kind === "usage" ? "internalUsage" : "purchaseInvoices"}/${id}`).get()).val();
  if (!record || record.reversed === true) return false;
  if (record.postingState === "posting") return true;
  if (row.action !== "reverse") return false;
  const returned = await Promise.all(Object.keys(record.usage || {}).map((itemId) => db.ref(`/inventoryMovements/${stockMovementKey("usage_reversal", id, itemId)}/id`).get()));
  return returned.some((snap) => snap.exists());
}
// One save of an entry at a time. The queue row exists only while an entry is unfinished.
async function withStockEntry(db, kind, action, id, actor, work) {
  const ref = db.ref(`/stockEntryQueue/${id}`), token = crypto.randomBytes(12).toString("hex"), claimedAt = Date.now();
  const claim = await ref.transaction((current) => {
    if (current && current.token && Number(current.claimedAt || 0) > claimedAt - STOCK_ENTRY_LEASE_MS) return undefined;
    return {kind, action, startedAt: Number(current && current.startedAt) || claimedAt, claimedAt, token, actorUid: actor.uid, schemaVersion: 1};
  });
  if (!claim.committed || !claim.snapshot.exists() || claim.snapshot.val().token !== token) throw new HttpsError("aborted", "This entry is already being saved. Wait a moment, then check the list before trying again.");
  const release = (failure) => ref.transaction((current) => (current && current.token === token ? (failure ? Object.assign({}, current, {token: "", failedAt: Date.now(), error: financeText(failure, 200)}) : null) : current));
  try {
    const result = await work();
    await release("");
    return result;
  } catch (error) {
    // If even the record cannot be read, keep the row: the health scan checks it again later.
    const open = await stockEntryOpen(db, id, {kind, action}).catch(() => true);
    await release(open ? String(error && error.message || error) : "");
    throw error;
  }
}
// System Health: rows whose entry is finished, reversed or gone are dropped here, never reported.
async function unfinishedStockEntries(db, now) {
  const rows = (await db.ref("/stockEntryQueue").limitToFirst(50).get()).val() || {}, open = {};
  for (const id of Object.keys(rows)) {
    const row = rows[id] || {};
    if (row.token && Number(row.claimedAt || 0) > now - STOCK_ENTRY_LEASE_MS) continue;
    if (await stockEntryOpen(db, id, row)) open[id] = row;
    else await db.ref(`/stockEntryQueue/${id}`).transaction((current) => (current && current.claimedAt === row.claimedAt ? null : current));
  }
  return open;
}
async function requireInventoryPermission(db, actor, message) {
  if (["owner", "superadmin", "admin", "manager"].includes(actor.role) || (await db.ref(`/adminPerms/${actor.uid}/inventory`).get()).val() === true) return;
  throw new HttpsError("permission-denied", message);
}
// A short retry for a dropped connection between services. Movements have fixed IDs, so a repeat is safe.
async function postStockLine(db, movement, actor) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await applyInventoryMovement(db, Object.assign({}, movement), actor); } catch (error) {
      if (error instanceof HttpsError || attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 300));
    }
  }
}

function purchaseStockMovements(invoiceId, invoice) {
  const totals = {};
  (invoice.lines || []).filter((line) => line && line.itemId && !line.lineType).forEach((line) => {
    const row = totals[line.itemId] || (totals[line.itemId] = {qty: 0, value: 0});
    row.qty = qty6(row.qty + Number(line.qty || 0)); row.value = Financial.money(row.value + Number(line.total || 0));
  });
  return Object.keys(totals).map((itemId) => ({
    movementId: stockMovementKey("purchase", invoiceId, itemId), itemId, type: "purchase", qty: totals[itemId].qty,
    unitCost: totals[itemId].qty > 0 ? qty6(totals[itemId].value / totals[itemId].qty) : 0, sourceType: "purchase-invoice", sourceId: invoiceId,
    note: `${invoice.supplier || "Supplier"}${invoice.ref ? ` · ${invoice.ref}` : ""}`, actorName: invoice.by || "Admin", occurredAt: Number(invoice.ts), accountingAt: Date.parse(`${invoice.date}T00:00:00+08:00`),
  }));
}
// Everything a purchase creates before it posts, so a refused purchase leaves no trace.
function purchaseDraftPaths(invoiceId, invoice) {
  const paths = new Set([`purchaseInvoices/${invoiceId}`]);
  (invoice.receiptIds || []).forEach((id) => {paths.add(`stockReceipts/${id}`); paths.add(`inventoryBatch/${String(id).replace(/^rcpt_/, "bat_")}`);});
  (invoice.lines || []).forEach((line) => {
    if (String(line.itemId || "").startsWith(`ing_${invoiceId}_`)) paths.add(`inventory/${line.itemId}`);
    if (String(line.skuId || "").startsWith(`sku_${invoiceId}_`)) paths.add(`inventorySku/${line.skuId}`);
  });
  return [...paths];
}

// A purchase that is not entered keeps no number (Danilo, 7 Oct 2026). The number goes back only while it
// is still the last one drawn; otherwise the gap stays, because issued numbers never move.
async function returnPurchaseNumber(db, documentNo) {
  const match = /^PUR-(\d{4})-(\d+)$/.exec(String(documentNo || "")); if (!match) return;
  await db.ref(`/documentCounters/PUR/${match[1]}`).transaction((current) => (Number(current) === Number(match[2]) ? Number(current) - 1 : current));
}

// The request reduced to the fields a purchase keeps. The same fields identify a retry.
function purchaseRequest(data) {
  const text = financeText, payMode = text(data.payMode, 20), cost = data.costCheck && typeof data.costCheck === "object" ? data.costCheck : null;
  const lines = (Array.isArray(data.lines) ? data.lines : []).slice(0, 101).map((raw) => {
    const line = raw || {}, qty = Number(line.qty) || 0, total = Financial.money(line.total);
    if (line.lineType === "expense") return {lineType: "expense", itemName: text(line.itemName, 160), expenseAccount: text(line.expenseAccount, 4), qty, total};
    if (line.lineType === "fixed_asset") return {lineType: "fixed_asset", itemName: text(line.itemName, 120), assetCategory: line.assetCategory === "furniture" ? "furniture" : "equipment", qty, total, usefulLifeMonths: Math.round(Number(line.usefulLifeMonths) || 0), salvagePerUnit: Financial.money(line.salvagePerUnit), inServiceDate: text(line.inServiceDate, 10), location: text(line.location, 120), custodian: text(line.custodian, 120)};
    const fresh = line.newItem && typeof line.newItem === "object" ? line.newItem : null;
    return {itemId: fresh ? "" : text(line.itemId, 160), newItem: fresh ? {name: text(fresh.name, 160).trim(), unit: text(fresh.unit, 40), type: text(fresh.type, 40) || "base", inventoryAccount: text(fresh.inventoryAccount, 4), costAccount: text(fresh.costAccount, 4)} : null,
      skuId: text(line.skuId, 160), brand: text(line.brand, 120).trim(), qty: qty6(line.stockQty), recvQty: qty, recvUnit: text(line.recvUnit, 40), total, expiry: text(line.expiry, 10), lot: text(line.lot, 80)};
  });
  return {
    supplierId: text(data.supplierId, 160), ref: text(data.ref, 120).trim(), date: text(data.date, 10), due: payMode === "account" ? text(data.due, 10) : "", by: text(data.by, 120).trim(), description: text(data.description, 500).trim(), payMode,
    ownerName: payMode === "owner_funded" ? text(data.ownerName, 120).trim() : "", ownerTreatment: payMode === "owner_funded" ? (data.ownerTreatment === "reimburse" ? "reimburse" : "capital") : "",
    accountId: payMode === "paid" ? text(data.accountId, 120) : "", advanceId: payMode === "advance" ? text(data.advanceId, 160) : "", inputVat: Financial.money(data.inputVat), lines,
    costCheck: cost ? {reason: text(cost.reason, 200), items: (Array.isArray(cost.items) ? cost.items : []).slice(0, 100).map((row) => ({itemId: text(row && row.itemId, 160), itemName: text(row && row.itemName, 160), before: Number(row && row.before) || 0, entered: Number(row && row.entered) || 0}))} : null,
  };
}

// Every check, then the complete set of records. Writes nothing.
async function buildPurchase(db, actor, invoiceId, input, now) {
  if (!["paid", "account", "owner_funded", "advance"].includes(input.payMode)) throw new HttpsError("invalid-argument", "Choose how this purchase is settled: Paid now, On account, Paid personally by owner/partner, or Apply supplier advance.");
  if (input.payMode === "paid" && !input.accountId) throw new HttpsError("invalid-argument", "Choose the account that paid this purchase.");
  if (input.payMode === "advance" && !input.advanceId) throw new HttpsError("invalid-argument", "Select an approved advance payment for this supplier.");
  if (input.payMode === "owner_funded" && !input.ownerName) throw new HttpsError("invalid-argument", "Enter the owner or partner who paid personally.");
  if (!input.lines.length || input.lines.length > 100) throw new HttpsError("invalid-argument", "A purchase needs 1 to 100 lines.");
  if (input.inputVat < 0) throw new HttpsError("invalid-argument", "Input VAT cannot be negative.");
  const supplier = await requireActiveSupplier(db, input.supplierId, ""), date = financeDate(input.date), due = input.due ? financeDate(input.due, true) : "";
  await assertAccountingPeriodOpen(db, Date.parse(`${date}T00:00:00+08:00`), "recording this purchase");
  const items = {}, skus = {}, writes = {}, invoiceLines = [], receiptIds = [], newItems = {}, newSkus = {};
  await Promise.all([...new Set(input.lines.map((line) => line.itemId).filter(Boolean))].map(async (id) => {items[id] = (await db.ref(`/inventory/${inventoryKey(id, "Inventory item")}`).get()).val();}));
  await Promise.all([...new Set(input.lines.map((line) => line.skuId).filter(Boolean))].map(async (id) => {skus[id] = (await db.ref(`/inventorySku/${inventoryKey(id, "Approved brand")}`).get()).val();}));
  // Danilo, 15 Nov 2026: a purchase may never open a second record for an item already in stock.
  const stockNames = {};
  if (input.lines.some((line) => line.newItem)) {
    await requireInventoryPermission(db, actor, "This account cannot create stock items. Ask someone with the Inventory permission to add the new item first.");
    const inventory = /* download-ok: action a purchase that creates a new stock item compares its name with every item */(await db.ref("/inventory").get()).val() || {};
    Object.keys(inventory).forEach((id) => {stockNames[stockNameKey(inventory[id] && inventory[id].name)] = inventory[id];});
  }
  // Asset cards are registered against this purchase's own bill, so it may not be matched to a bill that already exists.
  if (input.payMode === "account" && input.ref && input.lines.some((line) => line.lineType === "fixed_asset")) {
    const bills = (await db.ref("/payables").orderByChild("supplierId").equalTo(supplier.id).get()).val() || {};
    if (Object.values(bills).some((bill) => bill && bill.status === "open" && stockNameKey(bill.ref) === stockNameKey(input.ref))) throw new HttpsError("failed-precondition", `An open bill from this supplier already uses the reference ${input.ref}. Check it is not the same invoice before recording this equipment.`);
  }
  const chart = input.lines.some((line) => line.lineType === "expense") ? await ensureBooksChart(db) : {};
  let total = 0;
  input.lines.forEach((line, index) => {
    if (!Number.isFinite(line.total) || line.total < 0 || line.total > 100000000) throw new HttpsError("invalid-argument", `Line ${index + 1} has an invalid amount.`);
    total = Financial.money(total + line.total);
    if (line.lineType === "expense") {
      const account = chart[line.expenseAccount];
      if (!line.itemName || !(line.qty > 0) || !(line.total > 0)) throw new HttpsError("invalid-argument", "A one-time expense needs a description, a quantity and a cost greater than zero.");
      if (!account || account.active === false || account.type !== "Expense" || !/^6\d{3}$/.test(line.expenseAccount) || line.expenseAccount === "6110") throw new HttpsError("failed-precondition", "Choose an active 6000-series operating-expense account for every one-time expense. Cash Over / Short is controlled separately.");
      invoiceLines.push({lineType: "expense", itemName: line.itemName, expenseAccount: line.expenseAccount, qty: line.qty, unit: "use", unitCost: Math.round(line.total / line.qty * 100000) / 100000, total: line.total});
      return;
    }
    if (line.lineType === "fixed_asset") {
      const unitCost = line.qty > 0 ? Financial.money(line.total / line.qty) : 0;
      if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > 100) throw new HttpsError("invalid-argument", "Equipment quantity must be a whole number from 1 to 100.");
      if (!(unitCost > 0) || line.usefulLifeMonths < 1 || line.salvagePerUnit < 0 || line.salvagePerUnit >= unitCost) throw new HttpsError("invalid-argument", "Equipment needs a cost, a useful life in months, and a salvage value below its unit cost.");
      if (!line.itemName || !line.location || !line.custodian) throw new HttpsError("invalid-argument", "Equipment needs a name, a location and a custodian.");
      invoiceLines.push({lineType: "fixed_asset", itemName: line.itemName, assetCategory: line.assetCategory, qty: line.qty, unit: "asset", unitCost, total: line.total, usefulLifeMonths: line.usefulLifeMonths, depreciationMethod: "straight-line", salvagePerUnit: line.salvagePerUnit, inServiceDate: financeDate(line.inServiceDate || date), location: line.location, custodian: line.custodian});
      return;
    }
    if (!(line.qty > 0) || line.qty > 100000000) throw new HttpsError("invalid-argument", `Line ${index + 1} has an invalid quantity or unit.`);
    let itemId = line.itemId, item, sku = null, skuId = "";
    const unitCost = Math.round(line.total / line.qty * 100000) / 100000;
    if (line.newItem) {
      const fresh = line.newItem, key = stockNameKey(fresh.name), existing = stockNames[key];
      if (!fresh.name) throw new HttpsError("invalid-argument", `Line ${index + 1} needs an item name.`);
      if (existing) throw new HttpsError("already-exists", `“${existing.name}” is already a stock item${existing.archivedAt ? ", currently archived. Restore it under Stock Items, then choose it on this line" : ". Choose it as an existing item on this line instead"}.`);
      if (!PURCHASE_ITEM_TYPES.includes(fresh.type)) throw new HttpsError("invalid-argument", `“${fresh.name}” has an unknown item type.`);
      if (!PURCHASE_INVENTORY_ACCOUNTS.includes(fresh.inventoryAccount) || !PURCHASE_COST_ACCOUNTS.includes(fresh.costAccount)) throw new HttpsError("failed-precondition", `“${fresh.name}” needs an Inventory Asset account and a cost account.`);
      if (inventoryIsRecipeItem(fresh) && !line.brand) throw new HttpsError("invalid-argument", `Enter the first approved brand for new recipe item “${fresh.name}”.`);
      if (!newItems[key]) {
        const id = `ing_${invoiceId}_${index}`;
        newItems[key] = {id, record: Object.assign({name: fresh.name, unit: fresh.unit, type: fresh.type, recipeItem: inventoryIsRecipeItem(fresh), inventoryAccount: fresh.inventoryAccount, costAccount: fresh.costAccount, stock: 0, cost: 0, reorder: 0, updatedAt: now}, fresh.type === "consumable" ? {serves: "both", size: "", qtyPerOrder: 1} : {})};
        writes[`inventory/${id}`] = newItems[key].record;
      }
      itemId = newItems[key].id; item = newItems[key].record; items[itemId] = item;
      if (inventoryIsRecipeItem(fresh)) {
        const skuKey = `${itemId}::${stockNameKey(line.brand)}`; skuId = newSkus[skuKey] || (newSkus[skuKey] = `sku_${invoiceId}_${index}`);
        if (!writes[`inventorySku/${skuId}`]) writes[`inventorySku/${skuId}`] = {masterId: itemId, brand: line.brand, supplierId: supplier.id, supplier: supplier.name, purchaseUnit: line.recvUnit, packSize: null, purchaseCost: null, convToBase: 1, costPerBase: unitCost, active: true, priority: 0, branchAvail: ["main"], seededFrom: "purchase", createdAt: now, updatedAt: now};
      }
    } else {
      item = items[itemId];
      if (!item) throw new HttpsError("not-found", `Line ${index + 1}: the stock item no longer exists. Refresh and choose it again.`);
      if (line.skuId) {
        sku = skus[line.skuId];
        if (!sku || sku.masterId !== itemId || sku.active === false) throw new HttpsError("failed-precondition", `Select an active approved brand for “${item.name || itemId}”.`);
        skuId = line.skuId;
      }
    }
    const brand = sku ? String(sku.brand || "") : line.brand, receiptId = `rcpt_${invoiceId}_${index}`, unit = String(item.unit || ""), name = String(item.name || "");
    receiptIds.push(receiptId);
    writes[`stockReceipts/${receiptId}`] = {ing: itemId, skuId, skuBrand: brand, name, unit, qty: line.qty, recvQty: line.recvQty, recvUnit: line.recvUnit, unitCost, total: line.total, supplierId: supplier.id, supplier: supplier.name, brand, ref: input.ref, date, receivedBy: input.by, payMode: input.payMode, invoiceId, ts: now};
    writes[`inventoryBatch/bat_${invoiceId}_${index}`] = {skuId, masterId: itemId, brand, supplierId: supplier.id, supplier: supplier.name, qtyRecv: line.qty, qtyRemaining: line.qty, unit, unitCost, recvDate: date, expiry: line.expiry, lot: line.lot, branch: "main", source: "purchase", invoiceId, receiptId, createdAt: now};
    invoiceLines.push({receiptId, itemId, itemName: name, recipeItem: inventoryIsRecipeItem(item), skuId, skuBrand: brand, qty: line.qty, unit, unitCost, total: line.total});
  });
  if (input.inputVat > 0 && input.inputVat >= total) throw new HttpsError("invalid-argument", "Input VAT must be less than the line amounts. Enter the line costs net of VAT and the VAT shown on the supplier invoice.");
  total = Financial.money(total + input.inputVat);
  if (!(total > 0)) throw new HttpsError("invalid-argument", "The purchase total must be greater than zero.");
  const invoice = {supplierId: supplier.id, supplier: supplier.name, ref: input.ref, date, due, by: input.by, description: input.description, payMode: input.payMode, ownerName: input.ownerName, ownerTreatment: input.ownerTreatment, accountId: input.accountId, purchaseAdvanceId: input.advanceId, payableId: "", total, inputVat: input.inputVat, lineCount: invoiceLines.length, expenseLineCount: invoiceLines.filter((line) => line.lineType === "expense").length, lines: invoiceLines, receiptIds, ts: now, createdBy: actor.uid, createdByName: financeText(actor.name, 120), requestHash: entryFingerprint(input), postingState: "posting", schemaVersion: 2};
  const movements = purchaseStockMovements(invoiceId, invoice);
  invoice.movementIds = movements.map((movement) => movement.movementId);
  if (input.costCheck && input.costCheck.reason) invoice.costCheck = input.costCheck;
  await Promise.all(movements.filter((movement) => !writes[`inventory/${movement.itemId}`]).map(async (movement) => {
    const item = items[movement.itemId], stock = qty6(item.stock), cost = Number(item.cost) || 0;
    await prepareInventoryMovement(db, Object.assign({}, movement));
    if (stock > 0 && stock * cost + movement.qty * movement.unitCost < 0) throw new HttpsError("failed-precondition", `${item.name || movement.itemId} has a negative unit cost. Correct it under Stock Items first.`);
  }));
  if (movements.some((movement) => !(movement.unitCost > 0))) throw new HttpsError("invalid-argument", "Every stock item received needs a cost greater than zero.");
  writes[`purchaseInvoices/${invoiceId}`] = invoice;
  return {invoice, writes};
}

function purchaseSettlement(invoiceId, invoice) {
  if (invoice.payMode === "account") return {movementId: `purchase_ap_${invoiceId}`, run: (request) => reconcilePurchasePayableCommand(Object.assign({}, request, {data: {invoiceId, due: invoice.due || ""}}))};
  if (invoice.payMode === "owner_funded") return {movementId: `purchase_owner_${invoiceId}`, run: (request) => postFinancialCommandRequest(Object.assign({}, request, {data: {action: "purchase_owner_funded", commandId: `purchase_owner_${invoiceId}`, invoiceId, date: invoice.date, ownerName: invoice.ownerName, ownerTreatment: invoice.ownerTreatment}}))};
  const advanceId = invoice.payMode === "advance" ? invoice.purchaseAdvanceId : "";
  return {movementId: `purchase_cash_${invoiceId}`, run: (request) => postFinancialCommandRequest(Object.assign({}, request, {data: {action: "purchase_paid", commandId: `purchase_cash_${invoiceId}`, invoiceId, date: invoice.date, accountId: advanceId ? "" : invoice.accountId, advanceId}}))};
}
// The payment or bill posts first: it is the step that can still be refused (not enough cash, a closed
// month, a used-up advance), and a refusal then removes the draft before any stock has moved.
async function finishPurchase(db, request, actor, invoiceId, invoice) {
  const caller = {auth: request.auth, app: request.app, rawRequest: request.rawRequest}, read = async () => (await db.ref(`/purchaseInvoices/${invoiceId}`).get()).val() || {};
  const linked = (row) => !!(row.payableId || row.paymentMovementId || row.fundingMovementId);
  if (!linked(invoice)) {
    const settlement = purchaseSettlement(invoiceId, invoice);
    try { await settlement.run(caller); } catch (error) {
      const refused = error instanceof HttpsError && !["aborted", "internal", "unavailable", "deadline-exceeded"].includes(error.code);
      if (!refused || linked(await read()) || (await db.ref(`/financialMovements/${settlement.movementId}`).get()).exists()) throw error;
      const drawn = (await read()).documentNo, undo = {};
      // An item or brand this draft created stays if another entry has used it since.
      for (const path of purchaseDraftPaths(invoiceId, invoice)) {const own = /^inventory\/(.+)$/.exec(path); if (!own || !(await db.ref(`/inventoryAccounting/${own[1]}`).get()).exists()) undo[path] = null;}
      Object.keys(undo).filter((path) => path.startsWith("inventorySku/")).forEach((path) => {const line = (invoice.lines || []).find((row) => `inventorySku/${row.skuId}` === path); if (line && undo[`inventory/${line.itemId}`] === undefined) delete undo[path];});
      await db.ref().update(undo);
      await returnPurchaseNumber(db, drawn);
      throw stockEntryRefusal(error.message, error.code);
    }
  }
  for (const movement of purchaseStockMovements(invoiceId, invoice)) await postStockLine(db, movement, actor);
  if ((invoice.lines || []).some((line) => line && line.lineType === "fixed_asset")) await manageFixedAssetCommand(Object.assign({}, caller, {data: {action: "register_purchase", commandId: `fa_purchase_${invoiceId}`, invoiceId}}));
  const now = Date.now();
  await db.ref().update({[`purchaseInvoices/${invoiceId}/postingState`]: "complete", [`purchaseInvoices/${invoiceId}/postedAt`]: now, [`operationalAudit/${now}_purchase_saved_${invoiceId}`]: operationalAuditRecord("save_purchase", "purchaseInvoice", invoiceId, actor, {amount: Financial.money(invoice.total), payMode: invoice.payMode, lineCount: Number(invoice.lineCount || 0)})});
  const saved = await read();
  return {invoiceId, documentNo: saved.documentNo || "", total: Financial.money(saved.total), lineCount: Number(saved.lineCount || 0), duplicate: false};
}

exports.savePurchase = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 120, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), data = request.data || {}, action = financeText(data.action, 20) || "save";
    const actor = await requirePortalPermission(db, request, ["purchases"]), invoiceId = financeKey(data.invoiceId, "Purchase invoice ID");
    if (!/^pinv_[A-Za-z0-9]{6,60}$/.test(invoiceId) || !["save", "finish"].includes(action)) throw stockEntryRefusal("This purchase request is not valid. Refresh and enter it again.", "invalid-argument");
    return withStockEntry(db, "purchase", action, invoiceId, actor, async () => {
      const saved = (await db.ref(`/purchaseInvoices/${invoiceId}`).get()).val();
      if (action === "finish") {
        if (!saved || saved.reversed === true) throw stockEntryRefusal("This purchase was not found or is already voided.", "not-found");
        if (saved.postingState !== "posting") return {invoiceId, documentNo: saved.documentNo || "", total: Financial.money(saved.total), lineCount: Number(saved.lineCount || 0), duplicate: true};
        return finishPurchase(db, request, actor, invoiceId, saved);
      }
      const input = purchaseRequest(data);
      if (saved) {
        if (saved.requestHash !== entryFingerprint(input)) throw new HttpsError("already-exists", `This purchase is already saved with different details. Nothing was added by this attempt. Find it in the purchase list and ${saved.postingState === "posting" ? "choose Actions > Finish posting" : "use Amend to change it"}.`);
        if (saved.postingState !== "posting") return {invoiceId, documentNo: saved.documentNo || "", total: Financial.money(saved.total), lineCount: Number(saved.lineCount || 0), duplicate: true};
        return finishPurchase(db, request, actor, invoiceId, saved);
      }
      const draft = await checkedEntry(() => buildPurchase(db, actor, invoiceId, input, Date.now()));
      await db.ref().update(draft.writes);
      return finishPurchase(db, request, actor, invoiceId, draft.invoice);
    });
  },
);

function usageDetailLines(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0, 100).map((row) => ({ing: financeText(row && row.ing, 160), name: financeText(row && row.name, 160), qty: Number(row && row.qty) || 0, unit: financeText(row && row.unit, 40), cost: Financial.money(row && row.cost)}));
}
function usageRequest(data) {
  const usage = {}, raw = data.usage && typeof data.usage === "object" ? data.usage : {}, sections = data.sections && typeof data.sections === "object" ? data.sections : null;
  Object.keys(raw).sort().forEach((id) => {const qty = qty6(raw[id]); if (qty !== 0) usage[id] = qty;});
  return {
    kind: financeText(data.kind, 80), itemKey: financeText(data.itemKey, 160), size: financeText(data.size, 10), qty: Number(data.qty) || 1, adhoc: data.adhoc === true, recipeName: financeText(data.recipeName, 160),
    label: financeText(data.label, 500), recipient: financeText(data.recipient, 120), reason: financeText(data.reason, 160), note: financeText(data.note, 500), recordingAccount: financeText(data.recordingAccount, 120) || "Admin", usage,
    addonLines: usageDetailLines(data.addonLines), sections: sections ? {base: usageDetailLines(sections.base), addon: usageDetailLines(sections.addon), cons: usageDetailLines(sections.cons)} : null,
  };
}
function internalUsageMovements(id, record) {
  const type = record.expenseAccount === "5900" ? "waste" : (record.kind === "rnd" ? "rnd_testing" : "staff_use");
  return Object.keys(record.usage || {}).map((itemId) => Object.assign({
    movementId: stockMovementKey(type, id, itemId), itemId, type, qty: -qty6(record.usage[itemId]), sourceType: "internal-usage", sourceId: id,
    note: record.label || "", usageAccount: record.expenseAccount, usageKind: record.kind, actorName: record.recordingAccount || "Admin", occurredAt: Number(record.ts),
  }, type === "waste" ? {offsetAccount: "5900", adjustmentNature: "wastage"} : {}));
}
// The recorded cost is what the stock ledger and Finance Books actually took.
async function finishInternalUsage(db, actor, id, record) {
  let cost = 0;
  for (const movement of internalUsageMovements(id, record)) {
    const posted = await postStockLine(db, movement, actor);
    cost = Financial.money(cost + Math.abs(Number(posted.movement && posted.movement.totalCost) || 0));
  }
  const now = Date.now();
  await db.ref().update({[`internalUsage/${id}/cost`]: cost, [`internalUsage/${id}/postingState`]: "complete", [`internalUsage/${id}/postedAt`]: now, [`operationalAudit/${now}_usage_saved_${id}`]: operationalAuditRecord("save_internal_usage", "internalUsage", id, actor, {amount: cost, usageKind: record.kind, items: Object.keys(record.usage || {}).length})});
  return {id, cost, duplicate: false};
}
async function buildInternalUsage(db, actor, input, now, id) {
  const types = (await db.ref("/usageTypes").get()).val() || {}, type = types[input.kind] || DEFAULT_USAGE_ACCOUNTS[input.kind], itemIds = Object.keys(input.usage);
  if (!type) throw new HttpsError("failed-precondition", "This usage type no longer exists. Refresh and choose it again.");
  const expenseAccount = String(type.expenseAccount || (input.kind === "rnd" ? "6078" : input.kind === "waste" ? "5900" : "6077"));
  if (expenseAccount === "5900") await requireInventoryPermission(db, actor, "This usage type is charged to Wastage & Spoilage. Ask someone with the Inventory permission to record it.");
  if (!input.label) throw new HttpsError("invalid-argument", "Choose a menu item or name the recipe first.");
  if (!itemIds.length || itemIds.length > 100) throw new HttpsError("invalid-argument", "An internal usage entry needs 1 to 100 ingredients.");
  if (itemIds.some((itemId) => !(input.usage[itemId] > 0))) throw new HttpsError("invalid-argument", "Every ingredient quantity must be greater than zero.");
  const record = Object.assign({}, input, {kindName: financeText(type.name || input.kind, 120), expenseAccount, category: "", itemKey: input.itemKey || null, size: input.size || null, recipeName: input.recipeName || null, addonLines: input.addonLines.length ? input.addonLines : null, ts: now, reversed: false, createdBy: actor.uid, requestHash: entryFingerprint(input), postingState: "posting", schemaVersion: 2});
  const movements = internalUsageMovements(id, record), prepared = await Promise.all(movements.map((movement) => prepareInventoryMovement(db, Object.assign({}, movement))));
  record.movementIds = movements.map((movement) => movement.movementId);
  record.movementByItem = {}; movements.forEach((movement) => {record.movementByItem[movement.itemId] = movement.movementId;});
  record.cost = Financial.money(prepared.reduce((sum, row) => sum + Math.abs(row.qty) * (Number(row.item.cost) || 0), 0));
  return record;
}
async function reverseInternalUsage(db, actor, id, record) {
  if (record.reversed === true) return {id, cost: Financial.money(record.cost), reversed: true, duplicate: true};
  if (record.postingState === "posting") throw stockEntryRefusal("This entry did not finish posting. Press Finish first, then reverse it.");
  const ids = Array.isArray(record.movementIds) ? record.movementIds : [], itemIds = Object.keys(record.usage || {}), now = Date.now();
  const movements = itemIds.map((itemId, index) => ({
    movementId: stockMovementKey("usage_reversal", id, itemId), itemId, type: "usage_reversal", qty: qty6(record.usage[itemId]), sourceType: "internal-usage", sourceId: id, note: record.label || id, actorName: financeText(actor.name, 120), occurredAt: now,
    reversalOf: record.movementByItem && record.movementByItem[itemId] || ids.find((key) => String(key).endsWith(`_${itemId.replace(/[^A-Za-z0-9_-]/g, "_")}`)) || ids[index] || "",
  }));
  if (!movements.length) throw stockEntryRefusal("This entry has no ingredients to return.");
  await checkedEntry(() => Promise.all(movements.map((movement) => prepareInventoryMovement(db, Object.assign({}, movement)))));
  for (const movement of movements) await postStockLine(db, movement, actor);
  await db.ref().update({[`internalUsage/${id}/reversed`]: true, [`internalUsage/${id}/reversedAt`]: now, [`internalUsage/${id}/reversedBy`]: actor.uid, [`internalUsage/${id}/reversalMovementIds`]: movements.map((movement) => movement.movementId), [`operationalAudit/${now}_usage_reversed_${id}`]: operationalAuditRecord("reverse_internal_usage", "internalUsage", id, actor, {amount: Financial.money(record.cost)})});
  return {id, cost: Financial.money(record.cost), reversed: true, duplicate: false};
}

exports.saveInternalUsage = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 120, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), data = request.data || {}, action = financeText(data.action, 20) || "save";
    const actor = await requirePortalPermission(db, request, ["usage"]), id = financeKey(data.id, "Internal usage ID");
    if (!/^use_[A-Za-z0-9]{6,60}$/.test(id) || !["save", "finish", "reverse"].includes(action)) throw stockEntryRefusal("This usage request is not valid. Refresh and enter it again.", "invalid-argument");
    return withStockEntry(db, "usage", action, id, actor, async () => {
      const saved = (await db.ref(`/internalUsage/${id}`).get()).val();
      if (action !== "save" && !saved) throw stockEntryRefusal("This usage entry was not found.", "not-found");
      if (action === "reverse") return reverseInternalUsage(db, actor, id, saved);
      if (action === "finish") return saved.postingState === "posting" ? finishInternalUsage(db, actor, id, saved) : {id, cost: Financial.money(saved.cost), duplicate: true};
      const input = usageRequest(data);
      if (saved) {
        if (saved.requestHash !== entryFingerprint(input)) throw new HttpsError("already-exists", "This entry is already in the log with different details. Nothing was added by this attempt. Check the log before entering it again.");
        return saved.postingState === "posting" ? finishInternalUsage(db, actor, id, saved) : {id, cost: Financial.money(saved.cost), duplicate: true};
      }
      const record = await checkedEntry(() => buildInternalUsage(db, actor, input, Date.now(), id));
      await db.ref(`/internalUsage/${id}`).set(record);
      return finishInternalUsage(db, actor, id, record);
    });
  },
);
