const ACTIVE_ONLINE_TTL_MS = 48 * 60 * 60 * 1000;
const ACTIVE_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const READY_AUTO_COMPLETE_MS = 2 * 60 * 60 * 1000;

function readyForAutoComplete(order, now = Date.now()) {
  return !!order && order.channel === "online" && order.status === "Ready" && now - Number(order.statusUpdatedAt || order.readyAt || order.timestamp || 0) >= READY_AUTO_COMPLETE_MS;
}

function activeOrderProjection(order) {
  // Posting stamps no screen reads. Every open till and manager screen downloads the whole live list, so they
  // stay on /orders only (31 Dec 2026: 269 live orders had reached 857 KB, a quarter of it serving history).
  const serverOnly = ["syncedByUid", "deductedBy", "inventoryDeductedAt", "cumulativeGrandTotalCents", "cogsCategorySnapshotVersion", "cogsAccountSnapshotVersion", "costingEngineVersion"];
  const serviceServerOnly = ["history", "preparingByUid", "preparingByRole", "readyByUid", "readyByRole", "servedByUid", "servedByRole"];
  if (!order || typeof order !== "object") return null;
  const projected = Object.assign({}, order, {projectionVersion: 2});
  // serviceAttempt is the order-flow attempt trace (a no-change or refused tap, see
  // functions/lib/order-service.js). It is diagnostic evidence for the order record, never
  // something a live screen draws, so it stays out of the projection the rail downloads.
  [...serverOnly, "proof", "proofData", "orderInventoryPlan", "inventoryUsage", "cogsDetail", "cogsDetailSource", "cogsCategorySnapshot", "cogsAccountSnapshot", "audit", "history", "serviceAttempt"].forEach((field) => delete projected[field]);
  // Who tapped each serving step, and when, stays on the order record; the screens only draw the current stage.
  if (projected.service && typeof projected.service === "object") {
    projected.service = Object.assign({}, projected.service);
    serviceServerOnly.forEach((field) => delete projected.service[field]);
  }
  return projected;
}

function shouldProjectOrder(order, activeShift, now = Date.now()) {
  if (!order || typeof order !== "object") return false;
  if (order.inventoryReversalRequested === true && order.inventoryReversed !== true) return true;
  // Serving queue: a paid order waiting to be served (or a "not collected" order awaiting a
  // manager) stays live across shift changes instead of being archived at close.
  if (OrderService.keepsOrderLive(order)) return true;
  const status = String(order.status || "Pending");
  if (["Pending", "Confirmed", "Preparing", "Ready"].includes(status)) return true;
  // An unvalidated e-payment, or a refund still owed on a rejected website order, stays live.
  if (OrderService.paymentHoldReason(order)) return true;
  // A missed platform order re-keyed from Payout Reconciliation is a back-office record:
  // it was never on a till, so it has no shift, no serving state and no place in the live
  // order list. Its unsettled receivable is worked from Payout Reconciliation, which reads
  // live and archived orders alike. Checked after the open-status and payment-review rules
  // so the re-key fields can never hide an order that still needs a person.
  if (isPlatformRekeyOrder(order)) return false;
  if (["grabfood", "foodpanda"].includes(order.channel) && (order.settlementStatus || "unsettled") === "unsettled") return true;
  if (activeShift && order.shiftId && order.shiftId === activeShift.id) return true;
  const age = now - Number(order.timestamp || 0);
  if (order.source === "online" && age >= 0 && age <= ACTIVE_ONLINE_TTL_MS) return true;
  return false;
}

// Server-stamped by recordPlatformCatchup. Only shift-less Grab/FoodPanda orders qualify,
// so a till sale (which always carries its shift) can never be treated as a re-key.
function isPlatformRekeyOrder(order) {
  return !!order && typeof order === "object" && order.source === "pos" && order.enteredVia === "payout-rekey" && order.catchup === true && !order.shiftId && ["grabfood", "foodpanda"].includes(String(order.channel || ""));
}

// Closed-shift POS sales leave /orders as soon as they stop being live. A re-keyed order is
// excluded: its stock and Finance Books posting are still running when it is created, so it
// stays in /orders until the posting-gated order archive sweep (or a manager) archives it.
function archivesWhenNotLive(order) {
  return !!order && order.source === "pos" && (["Completed", "Received"].includes(order.status) || !!order.voided) && !isPlatformRekeyOrder(order);
}

// ---------------------------------------------------------------------------
// Release 5B: durable, idempotent POS offline-sale synchronization.
// IndexedDB retains the client command. This callable is the only authority
// that turns it into an order and applies denomination drawer deltas.
// ---------------------------------------------------------------------------
exports.syncOfflinePosSale = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["pos"]), data = request.data || {};
    let result;
    try {
      result = await OfflineSync.syncOfflinePosSaleCommand({db, actor, data, textField, money, listFromFirebase, activeOrderProjection,availableCash:availableCashOnHandAboveFloat,prepareOrder:async(order,now)=>({order,inventoryPlan:await calculateOrderInventoryPlan(db,order,now)})});
    } catch (error) {
      // Capture the rejected sale and alert management; the device keeps it queued too.
      try { await OfflineSync.recordSyncAlert(db, actor, data, error, Date.now(), (title, body) => {
        // Logged once per rejected sale (the same moment management is notified) so the
        // "Accaza CRITICAL - POS sale not saved" Cloud Monitoring alert can text the owner.
        logger.error("POS sale not saved", {alert: String(body || "").slice(0, 180)});
        return notifyStaff(db, title, body, "/admin.html#tab-ops", "management");
      }); } catch (alertError) { logger.error("POS sync alert could not be recorded", {error: String(alertError && alertError.message || alertError)}); }
      throw error;
    }
    try { await OfflineSync.resolveSyncAlert(db, result.transactionId, Date.now()); } catch (_resolveError) { /* the sale is saved; a stale alert clears on the next scan */ }
    return result;
  },
);

exports.getSupplierAdvanceDetails = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db=getDatabase();await requirePortalPermission(db,request,["registerOps","pos"]);await ensureLegacyVoucherReceiptsMoved(db);const data=request.data||{},supplierId=textField(data.supplierId,"Supplier ID",120),supplierName=textField(data.supplierName,"Supplier name",160),wanted=supplierName.toLowerCase(),rows=[];
    const add=(x,id,source,shiftId="")=>{const name=String(x.supplierName||x.recipient||"").trim();if(supplierId||wanted){if(!(supplierId&&x.supplierId===supplierId)&&!(wanted&&name.toLowerCase()===wanted))return;}const allocations=x.allocations||{},allocated=money(x.allocatedAmount!=null?x.allocatedAmount:Object.values(allocations).reduce((sum,row)=>sum+Number(row&&row.amount||0),0)),amount=money(x.amount),remaining=money(x.remainingAmount!=null?x.remainingAmount:Math.max(0,amount-allocated));rows.push({id,source,shiftId,supplierId:x.supplierId||"",supplierName:name,amount,allocatedAmount:allocated,remainingAmount:remaining,purpose:textField(x.purpose||x.reason||"","Purpose",300),reference:textField(x.reference||x.voucherNo||"","Reference",120),status:x.allocationStatus||x.status||"",fundingAccountId:x.fundingAccountId||(source==="register_shift"?"register":""),movementId:x.conversionMovementId||x.movementId||(source==="revolving_fund"?`petty_${id}`:""),allocations,createdAt:Number(x.createdAt||x.ts||0)});};
    const vouchers=(await db.ref("/pettyCashVouchers").orderByChild("transactionType").equalTo("purchase_advance").get()).val()||{};Object.keys(vouchers).forEach((id)=>{const x=vouchers[id]||{};if(x.transactionType==="purchase_advance"&&(x.status==="approved"||x.financialMovementId||x.conversionMovementId))add(x,id,"revolving_fund");});
    const shiftPayOuts=await supplierAdvanceShiftPayOuts(db);Object.keys(shiftPayOuts).forEach((shiftId)=>{shiftPayOuts[shiftId].forEach((x,index)=>{if(x&&x.type==="purchase_advance")add(x,x.id||`${shiftId}_${index}`,"register_shift",shiftId);});});
    rows.sort((a,b)=>b.createdAt-a.createdAt);return {accountCode:"1115",supplierId,supplierName,rows:rows.slice(0,200),truncated:rows.length>200};
  },
);

function archivedOrderRecord(order, now = Date.now(), reason = "closed-shift") {
  return Object.assign({}, order, {
    timestamp: Number(order.timestamp || order.completedAt || order.receivedAt || now),
    status: "Archived", prevStatus: order.status || "Completed", archivedAt: now,
    archivedDate: new Intl.DateTimeFormat("en-PH", {timeZone: "Asia/Manila", year: "numeric", month: "long", day: "numeric"}).format(new Date(now)),
    archiveReason: reason,
  });
}

async function rebuildActiveOrders(db, force = false) {
  const now = Date.now();
  const markerRef = db.ref("/systemMaintenance/activeOrdersLastSweep");
  // Every Admin/POS sign-in calls this. Inside the sweep interval only the marker and a
  // one-row existence probe are read; the projection itself is downloaded only to rebuild.
  const markerSnap = await markerRef.get();
  if (!force && now - Number(markerSnap.val() || 0) < ACTIVE_SWEEP_INTERVAL_MS && (await db.ref("/activeOrders").limitToFirst(1).get()).exists()) {
    return {skipped: true};
  }
  const [activeShiftSnap, activeSnap] = /* download-ok: bounded live orders only (archived at shift close), swept at most every six hours */await Promise.all([db.ref("/posActiveShift").get(), db.ref("/activeOrders").get()]);
  const ordersSnap = /* download-ok: bounded live orders only (archived at shift close), swept at most every six hours */await db.ref("/orders").get();
  const orders = ordersSnap.val() || {};
  const existing = activeSnap.val() || {};
  const openEvents=new Set();
  const eventIds=[...new Set(Object.values(orders).map(o=>o.shiftId).filter(id=>/^SH-R[0-9a-f]{12}-/.test(id)))];
  for(const id of eventIds)if((await db.ref(EventRegister.activePath(id)+'/id').get()).val()===id)openEvents.add(id);
  const activeShift = activeShiftSnap.val() || null;
  const writes = {};
  let kept = 0;
  Object.keys(orders).forEach((id) => {
    if (shouldProjectOrder(orders[id], openEvents.has(orders[id].shiftId)?{id:orders[id].shiftId}:activeShift, now)) {
      writes[`activeOrders/${id}`] = activeOrderProjection(orders[id]);
      kept++;
    } else if (archivesWhenNotLive(orders[id])) {
      writes[`archivedOrders/${id}`] = archivedOrderRecord(orders[id], now, "2c-migration");
      writes[`orders/${id}`] = null;
      writes[`activeOrders/${id}`] = null;
    }
  });
  Object.keys(existing).forEach((id) => {
    if (!Object.prototype.hasOwnProperty.call(orders, id) || !shouldProjectOrder(orders[id], openEvents.has(orders[id].shiftId)?{id:orders[id].shiftId}:activeShift, now)) writes[`activeOrders/${id}`] = null;
  });
  writes["systemMaintenance/activeOrdersLastSweep"] = now;
  await db.ref().update(writes);
  return {skipped: false, scanned: Object.keys(orders).length, active: kept};
}

function textField(value, name, max, required = false) {
  const valueText = String(value == null ? "" : value).trim();
  if (required && !valueText) throw new HttpsError("invalid-argument", `${name} is required.`);
  if (valueText.length > max) throw new HttpsError("invalid-argument", `${name} is too long.`);
  return valueText;
}
function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}
function listFromFirebase(value) {
  if (Array.isArray(value)) return value.filter((x) => x != null);
  if (value && typeof value === "object") return Object.keys(value).sort((a, b) => Number(a) - Number(b)).map((k) => value[k]).filter((x) => x != null);
  return [];
}
function legacyOptionIdsForServer(cat) {
  const ids = [];
  if (["coffee", "noncaf"].includes(cat)) ids.push("og_temp");
  if (["coffee", "noncaf", "frappe", "nonfrappe", "soda"].includes(cat)) ids.push("og_sweet");
  if (["coffee", "noncaf", "frappe", "nonfrappe"].includes(cat)) ids.push("og_milk");
  if (["coffee", "frappe"].includes(cat)) ids.push("og_shot");
  if (["coffee", "noncaf", "frappe", "nonfrappe"].includes(cat)) ids.push("og_syrup");
  if (["coffee", "noncaf", "frappe", "nonfrappe", "soda"].includes(cat)) ids.push("og_top");
  return ids;
}
function effectiveOptionIdsServer(item) {
  if (Array.isArray(item.options)) return item.options;
  if (item.options && typeof item.options === "object") return Object.values(item.options);
  return item.optionsSet ? [] : legacyOptionIdsForServer(item.cat);
}
function menuPriceServer(item, requestedSize) {
  const sized = Number(item.priceM) > 0 || Number(item.priceL) > 0;
  if (!sized) {
    const flat = Number(item.priceS);
    if (!Number.isFinite(flat) || flat < 0) throw new HttpsError("failed-precondition", `No valid price is configured for ${item.name || "an item"}.`);
    return {size: null, price: money(flat)};
  }
  const size = String(requestedSize || "").toUpperCase();
  if (!["S", "M", "L"].includes(size)) throw new HttpsError("invalid-argument", `Choose a valid size for ${item.name || "the item"}.`);
  const price = Number(item[`price${size}`]);
  if (!Number.isFinite(price) || price < 0) throw new HttpsError("failed-precondition", `${size} price is unavailable for ${item.name || "the item"}.`);
  return {size, price: money(price)};
}
function priceLineServer(raw, menuItems, optionGroups, availability) {
  if (!raw || typeof raw !== "object") throw new HttpsError("invalid-argument", "Invalid order line.");
  const itemKey = textField(raw.itemKey, "Item key", 120, true);
  const item = menuItems[itemKey];
  if (!item) throw new HttpsError("failed-precondition", "One selected menu item no longer exists.");
  if (item.available === false || availability[item.name] === false) throw new HttpsError("failed-precondition", `${item.name || "An item"} is currently unavailable.`);
  const qty = Number(raw.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 20) throw new HttpsError("invalid-argument", "Each item quantity must be between 1 and 20.");
  const base = menuPriceServer(item, raw.size);
  const groupIds = effectiveOptionIdsServer(item);
  const labels = Array.isArray(raw.optLabels) ? raw.optLabels : [];
  if (labels.length > 20) throw new HttpsError("invalid-argument", "Too many add-ons were selected.");
  const cleanLabels = [];
  const selectedByGroup = {};
  let optionTotal = 0;
  labels.forEach((labelRaw) => {
    const label = textField(labelRaw, "Add-on", 100, true);
    let match = null;
    for (const gid of groupIds) {
      const group = optionGroups[gid];
      const choice = listFromFirebase(group && group.choices).find((c) => c && c.label === label);
      if (choice) { match = {gid, group, choice}; break; }
    }
    if (!match) throw new HttpsError("failed-precondition", `${label} is not a valid option for ${item.name}.`);
    if (cleanLabels.includes(label)) throw new HttpsError("invalid-argument", `Duplicate add-on: ${label}.`);
    selectedByGroup[match.gid] = (selectedByGroup[match.gid] || 0) + 1;
    if ((match.group.type === "single" || match.group.type === "radio") && selectedByGroup[match.gid] > 1) {
      throw new HttpsError("invalid-argument", `Only one ${match.group.name || "option"} may be selected.`);
    }
    const addPrice = Number(match.choice.price) || 0;
    if (addPrice < 0 || addPrice > 100000) throw new HttpsError("failed-precondition", `Invalid configured price for ${label}.`);
    optionTotal += addPrice;
    cleanLabels.push(label);
  });
  const unit = money(base.price + optionTotal);
  return {
    itemKey,
    name: textField(item.name, "Menu item name", 160, true),
    size: base.size,
    optLabels: cleanLabels,
    qty,
    unitTotal: unit,
    stream: raw.stream === "promo" ? "promo" : raw.stream === "events" ? "events" : null,
    pkg: raw.pkg ? textField(raw.pkg, "Package ID", 120) : null,
    packageRole: raw.packageRole === "free" ? "free" : raw.packageRole === "paid" ? "paid" : null,
    cat: item.cat || "",
  };
}
function packageEligibleServer(pkg, line) {
  const eligibleItems = listFromFirebase(pkg.eligibleItems).map(String);
  return (pkg.eligibleCat && line.cat === pkg.eligibleCat) || eligibleItems.includes(line.itemKey);
}
function priceOrderLinesServer(rawLines, menuItems, optionGroups, availability, packages, eventMenu) {
  if (!Array.isArray(rawLines) || !rawLines.length || rawLines.length > 60) throw new HttpsError("invalid-argument", "Order must contain between 1 and 60 lines.");
  const lines = rawLines.map((line) => priceLineServer(line, menuItems, optionGroups, availability));
  if(eventMenu){
    const menu=JSON.parse(eventMenu);
    for(const line of lines){
      const product=menu[line.itemKey];
      line.unitTotal=Financial.money(product?.prices?.[line.size||'S']+line.optLabels.reduce((sum,k)=>sum+Number(product?.extras?.[k]),0));
    }
    EventRegister.validateLines({eventMenu},lines);
  }
  const totalQty = lines.reduce((sum, line) => sum + line.qty, 0);
  if (totalQty > 100) throw new HttpsError("invalid-argument", "Order quantity is too large.");
  let total = 0;
  const packageGroups = {};
  lines.forEach((line) => {
    if (!line.pkg) { total += line.unitTotal * line.qty; return; }
    (packageGroups[line.pkg] = packageGroups[line.pkg] || []).push(line);
  });
  const packageSnapshots = [];
  Object.keys(packageGroups).forEach((pkgId) => {
    const pkg = packages[pkgId];
    const group = packageGroups[pkgId];
    if (!pkg) throw new HttpsError("failed-precondition", "A selected package or promotion no longer exists.");
    group.forEach((line) => { if (!packageEligibleServer(pkg, line)) throw new HttpsError("failed-precondition", `${line.name} is not eligible for ${pkg.name || "this package"}.`); });
    const requiredQty = Number(pkg.qty) || 0;
    if (!Number.isInteger(requiredQty) || requiredQty < 1) throw new HttpsError("failed-precondition", "Package quantity is not configured correctly.");
    let gross = 0; let discount = 0; let count = 0;
    if (pkg.type === "promo") {
      const paid = group.filter((line) => line.packageRole === "paid");
      const free = group.filter((line) => line.packageRole === "free");
      const paidQty = paid.reduce((sum, line) => sum + line.qty, 0);
      const freeQty = free.reduce((sum, line) => sum + line.qty, 0);
      count = paidQty / requiredQty;
      if (!Number.isInteger(count) || count < 1 || freeQty !== count * (Number(pkg.freeQty) || 0) || paid.length + free.length !== group.length) {
        throw new HttpsError("invalid-argument", `Items do not match promotion ${pkg.name || pkgId}. Please remove it and add it again.`);
      }
      gross = group.reduce((sum, line) => sum + line.unitTotal * line.qty, 0);
      discount = free.reduce((sum, line) => sum + line.unitTotal * line.qty, 0);
      free.forEach((line) => { line.unitTotal = 0; line.name += " (FREE)"; });
      total += gross - discount;
    } else {
      const qty = group.reduce((sum, line) => sum + line.qty, 0);
      count = qty / requiredQty;
      if (!Number.isInteger(count) || count < 1) throw new HttpsError("invalid-argument", `Items do not match package ${pkg.name || pkgId}. Please remove it and add it again.`);
      gross = group.reduce((sum, line) => sum + line.unitTotal * line.qty, 0);
      discount = pkg.discType === "percent" ? gross * (Number(pkg.discValue) || 0) / 100 : pkg.discType === "fixed" ? (Number(pkg.discValue) || 0) * count : 0;
      discount = Math.min(gross, Math.max(0, money(discount)));
      const factor = gross > 0 ? (gross - discount) / gross : 1;
      group.forEach((line) => { line.unitTotal = money(line.unitTotal * factor); });
      const allocatedNet = money(group.reduce((sum, line) => sum + line.unitTotal * line.qty, 0));
      discount = money(gross - allocatedNet);
      total += allocatedNet;
    }
    const extraCost = money((Number(pkg.extraCost) || 0) * count);
    if (extraCost < 0 || extraCost > 200000) throw new HttpsError("failed-precondition", "Package extra cost is invalid.");
    total += extraCost;
    packageSnapshots.push({id: pkgId, name: textField(pkg.name || "Package", "Package name", 160), type: pkg.type || "package", gross: money(gross), discount: money(discount), extraCost, count});
  });
  return {lines, packages: packageSnapshots, total: money(total), extraCost: money(packageSnapshots.reduce((sum, p) => sum + p.extraCost, 0))};
}
async function enforceOrderRateLimit(db, uid) {
  const now = Date.now();
  const ref = db.ref(`/rateLimits/orders/${uid}`);
  let limited = false;
  await ref.transaction((current) => {
    const value = current || {start: now, count: 0};
    if (now - Number(value.start || 0) >= 60000) return {start: now, count: 1};
    if (Number(value.count || 0) >= 5) { limited = true; return; }
    return {start: value.start, count: Number(value.count || 0) + 1};
  });
  if (limited) throw new HttpsError("resource-exhausted", "Too many order attempts. Please wait one minute and try again.");
}
const QR_TICKET_TTL_MS = 15 * 60 * 1000;
// Public order paths only need to know whether a shift is open and which one. /posActiveShift
// grows with every sale (drawer and offlineSyncApplied), so read just its id and status.
async function readActiveShiftHead(db) {
  const [id, status] = await Promise.all([db.ref("/posActiveShift/id").get(), db.ref("/posActiveShift/status").get()]);
  return id.exists() ? {id: id.val(), status: status.val()} : null;
}
function qrBusinessDay(now) {
  return new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit"}).format(new Date(now));
}
async function archiveExpiredQrTickets(db, now) {
  const snap = await db.ref("/activeQrTickets").orderByChild("expiresAt").endAt(now).limitToFirst(20).get();
  const writes = {};
  for (const child of Object.values(snap.val() || {})) {
    if (!child || child.status !== "pending" || Number(child.expiresAt || 0) > now) continue;
    const transactionState = {seen: false};
    const claim = await db.ref(`/activeQrTickets/${child.id}`).transaction((row) => {
      row = transactionCurrent(row, child, transactionState);
      return row && row.status === "pending" && Number(row.expiresAt || 0) <= now ? Object.assign({}, row, {status: "expired", expiredAt: now}) : undefined;
    }, undefined, false);
    if (!claim.committed) continue;
    const expired = claim.snapshot.val();
    writes[`archivedQrTickets/${child.id}`] = Object.assign({}, expired, {archivedAt: now});
    writes[`activeQrTickets/${child.id}`] = null;
  }
  if (Object.keys(writes).length) await db.ref().update(writes);
}
async function currentQrPrice(db, rawLines, expectedTotal) {
  const [availSnap, taxSnap] = await Promise.all([db.ref("/availability").get(), db.ref("/taxSettings").get()]);
  const priced = await readCatalogKeyed(db, ["menuItems", "optionGroups", "packages"], (maps) => priceOrderLinesServer(rawLines, maps.menuItems, maps.optionGroups, availSnap.val() || {}, maps.packages));
  const taxSettings = taxSnap.val() || {}, tax = Financial.effectiveTaxFor(taxSettings, Date.now());
  let total = money(priced.total);
  if (tax && tax.inclusive === false) total = money(total + Math.round(total * tax.rate) / 100);
  if (priced.total <= 0 || total > 200000) throw new HttpsError("invalid-argument", "Calculated order total is outside the allowed range.");
  if (expectedTotal != null && (!Number.isFinite(Number(expectedTotal)) || Math.abs(money(expectedTotal) - total) > 0.01)) throw new HttpsError("failed-precondition", `The menu price changed. The current total is PHP ${total.toFixed(2)}. Refresh the menu and review your order.`);
  return {priced, total, tax: tax ? {mode: tax.mode, rate: tax.rate, inclusive: tax.inclusive !== false, tin: String(taxSettings.tin || ""), branchCode: String(taxSettings.branchCode || ""), ptu: String(taxSettings.ptu || "")} : null};
}
exports.createQrOrderTicket = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK_ORDERS, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    if (!request.auth || !request.auth.uid) throw new HttpsError("unauthenticated", "Customer session is not ready. Refresh and try again.");
    if (!request.app) logger.warn("createQrOrderTicket called without App Check", {uid: request.auth.uid});
    const db = getDatabase(), uid = request.auth.uid, input = request.data || {}, now = Date.now();
    // Rate limit first, then read only the two shift fields and the one ordering flag this needs:
    // a repeated or abusive call must not download the whole active-shift record each time.
    await enforceOrderRateLimit(db, uid);
    const [shift, acceptingSnap] = await Promise.all([readActiveShiftHead(db), db.ref("/publicOrderStatus/acceptingOrders").get()]);
    if (!shift || shift.status === "closed" || acceptingSnap.val() !== true) throw new HttpsError("failed-precondition", "Dine-in ordering is closed right now. Please order directly at the cashier.");
    const name = textField(input.name, "Name", 100, true);
    if (name.length < 2) throw new HttpsError("invalid-argument", "Enter your name so the cashier can find the ticket.");
    const current = await currentQrPrice(db, input.lineItems, input.expectedTotal);
    const signature = crypto.createHash("sha256").update(JSON.stringify({uid, shiftId: shift.id, lines: current.priced.lines, total: current.total})).digest("hex");
    const lockRef = db.ref(`/qrOrderLocks/${uid}/${signature}`);
    const lock = await lockRef.transaction((row) => row && now - Number(row.t || 0) < ORDER_LOCK_MS ? undefined : {t: now}, undefined, false);
    if (!lock.committed) throw new HttpsError("already-exists", "This exact order was already sent. Please proceed to the cashier.");
    const day = qrBusinessDay(now), counterRef = db.ref(`/qrOrderCounters/${day}`);
    const counter = await counterRef.transaction((value) => Math.max(0, Number(value) || 0) + 1, undefined, false);
    if (!counter.committed) { await lockRef.remove(); throw new HttpsError("internal", "A queue number could not be assigned. Please try again."); }
    const queueNumber = `Q-${String(counter.snapshot.val()).padStart(3, "0")}`;
    let ticketId = "QR-" + shortRefCode(now);
    for (let i = 1; i < 8 && (await db.ref(`/activeQrTickets/${ticketId}`).get()).exists(); i++) ticketId = "QR-" + shortRefCode(now + i);
    const itemText = current.priced.lines.map((line) => `${line.name}${line.size ? ` (${line.size})` : ""}${line.optLabels.length ? ` [${line.optLabels.join(", ")}]` : ""} x${line.qty}`).join(", ");
    const ticket = {id: ticketId, ownerUid: uid, queueNumber, name, type: "Dine-in", status: "pending", paymentStatus: "unpaid", items: itemText, subtotal: money(current.priced.total), total: current.total, tax: current.tax, lineItems: current.priced.lines, packages: current.priced.packages, extraCost: current.priced.extraCost, source: "customer_qr", channel: "instore", orderEntryMethod: "customer_qr", createdAt: now, expiresAt: now + QR_TICKET_TTL_MS, createdShiftId: shift.id, pricingVersion: "server-v1", pricedAt: now, schemaVersion: 1};
    try { await db.ref(`/activeQrTickets/${ticketId}`).set(ticket); await lockRef.update({id: ticketId, queueNumber}); }
    catch (error) { await lockRef.remove(); logger.error("QR ticket write failed", {ticketId, uid, error: String(error)}); throw new HttpsError("internal", "The cashier ticket could not be saved. Please try again."); }
    try { await archiveExpiredQrTickets(db, now); } catch (error) { logger.warn("Expired QR ticket cleanup failed", {error: String(error)}); }
    logger.info("Unpaid QR ticket created", {ticketId, queueNumber, uid, shiftId: shift.id, total: current.total});
    return {ticketId, queueNumber, total: current.total, expiresAt: ticket.expiresAt};
  },
);

exports.manageQrOrderTicket = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["orders", "pos"]), input = request.data || {}, now = Date.now();
    const action = textField(input.action, "Action", 20, true).toLowerCase(), ticketId = textField(input.ticketId, "Ticket ID", 120, true);
    if (!["claim", "release", "reject"].includes(action)) throw new HttpsError("invalid-argument", "Unsupported QR ticket action.");
    const shift = await readActiveShiftHead(db);
    if (!shift || shift.status === "closed") throw new HttpsError("failed-precondition", "Open a POS shift before handling QR orders.");
    const ref = db.ref(`/activeQrTickets/${ticketId}`), first = (await ref.get()).val();
    if (!first) throw new HttpsError("not-found", "This QR order is no longer pending.");
    if (first.createdShiftId !== shift.id) throw new HttpsError("failed-precondition", "This QR order belongs to a different POS shift.");
    if (action === "claim") {
      if (first.status === "claimed" && first.claimedBy === actor.uid) return {ticket: first, claimToken: first.claimToken, resumed: true};
      if (first.status !== "pending") throw new HttpsError("already-exists", "Another cashier already opened this QR order.");
      if (Number(first.expiresAt || 0) <= now) throw new HttpsError("deadline-exceeded", "This QR order expired. Ask the customer to order again.");
      const current = await currentQrPrice(db, first.lineItems, null), claimToken = crypto.randomBytes(24).toString("hex");
      const transactionState = {seen: false};
      const result = await ref.transaction((row) => {
        row = transactionCurrent(row, first, transactionState);
        if (!row || row.status !== "pending" || row.createdShiftId !== shift.id || Number(row.expiresAt || 0) <= now) return;
        return Object.assign({}, row, {status: "claimed", claimedAt: now, claimedBy: actor.uid, claimedByRole: actor.role, claimedShiftId: shift.id, claimToken, checkoutLineItems: current.priced.lines, subtotal: money(current.priced.total), total: current.total, tax: current.tax, packages: current.priced.packages, extraCost: current.priced.extraCost, priceChanged: Math.abs(Number(row.total || 0) - current.total) > 0.01, pricedAt: now});
      }, undefined, false);
      if (!result.committed) throw new HttpsError("already-exists", "Another cashier already opened this QR order.");
      const ticket = result.snapshot.val();
      await db.ref(`/operationalAudit/${now}_qr_claim_${ticketId}`).set({action: "claim_qr_order", sourceType: "qrOrderTicket", sourceId: ticketId, queueNumber: ticket.queueNumber, amount: ticket.total, shiftId: shift.id, actorUid: actor.uid, actorRole: actor.role, ts: now, schemaVersion: 1});
      return {ticket, claimToken, resumed: false};
    }
    if (action === "release") {
      if (first.status !== "claimed" || first.claimedBy !== actor.uid || first.claimedShiftId !== shift.id) throw new HttpsError("permission-denied", "Only the cashier who opened this QR order can release it.");
      const transactionState = {seen: false};
      const result = await ref.transaction((row) => {
        row = transactionCurrent(row, first, transactionState);
        return row && row.status === "claimed" && row.claimedBy === actor.uid ? Object.assign({}, row, {status: "pending", expiresAt: now + 5 * 60 * 1000, releasedAt: now, releasedBy: actor.uid, claimedAt: null, claimedBy: null, claimedByRole: null, claimedShiftId: null, claimToken: null, checkoutLineItems: null}) : undefined;
      }, undefined, false);
      if (!result.committed) throw new HttpsError("aborted", "The QR order changed. Refresh the list.");
      return {ticket: result.snapshot.val()};
    }
    if (first.status !== "pending" && !(first.status === "claimed" && first.claimedBy === actor.uid && first.claimedShiftId === shift.id)) throw new HttpsError("permission-denied", "Another cashier already opened this QR order.");
    const transactionState = {seen: false};
    const result = await ref.transaction((row) => {
      row = transactionCurrent(row, first, transactionState);
      return row && (row.status === "pending" || (row.status === "claimed" && row.claimedBy === actor.uid && row.claimedShiftId === shift.id)) ? Object.assign({}, row, {status: "rejected", rejectedAt: now, rejectedBy: actor.uid, rejectedByRole: actor.role}) : undefined;
    }, undefined, false);
    if (!result.committed) throw new HttpsError("aborted", "The QR order changed. Refresh the list.");
    const rejected = result.snapshot.val();
    await db.ref().update({[`archivedQrTickets/${ticketId}`]: Object.assign({}, rejected, {archivedAt: now}), [`activeQrTickets/${ticketId}`]: null, [`operationalAudit/${now}_qr_reject_${ticketId}`]: {action: "reject_qr_order", sourceType: "qrOrderTicket", sourceId: ticketId, queueNumber: rejected.queueNumber, amount: rejected.total, shiftId: shift.id, actorUid: actor.uid, actorRole: actor.role, ts: now, schemaVersion: 1}});
    return {ticketId, status: "rejected"};
  },
);
exports.createOnlineOrder = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK_ORDERS, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    if (!request.auth || !request.auth.uid) throw new HttpsError("unauthenticated", "Customer session is not ready. Refresh and try again.");
    if (!request.app) logger.warn("createOnlineOrder called without App Check", {uid: request.auth.uid});
    const uid = request.auth.uid;
    const input = request.data || {};
    const db = getDatabase();
    // Idempotency (audit C-02, 4 Nov 2026): the browser sends one request key per checkout and keeps
    // it across retries. A retry after a lost response returns the order already saved instead of
    // creating a second order, proof and invoice number. The key is claimed before any work.
    const requestId = /^[A-Za-z0-9_-]{8,64}$/.test(String(input.requestId || "")) ? String(input.requestId) : "";
    const requestRef = requestId ? db.ref(`/orderRequests/${uid}/${requestId}`) : null;
    if (requestRef) {
      const prior = (await requestRef.get()).val();
      if (prior && prior.orderId) return {orderId: prior.orderId, total: money(prior.total), duplicate: true};
    }
    await enforceOrderRateLimit(db, uid);
    const shift = await readActiveShiftHead(db);
    if (!shift || shift.status === "closed") throw new HttpsError("failed-precondition", "Online orders are closed right now. Please try again when the shop is accepting orders.");
    const name = textField(input.name, "Name", 100, true);
    const phone = textField(input.phone, "Phone", 40, true);
    if (phone.replace(/\D/g, "").length < 10) throw new HttpsError("invalid-argument", "Enter a valid phone number.");
    const orderType = input.type === "Delivery" ? "Delivery" : input.type === "Pick-up" ? "Pick-up" : "";
    if (!orderType) throw new HttpsError("invalid-argument", "Invalid order type.");
    const address = orderType === "Delivery" ? textField(input.address, "Delivery address", 300, true) : "";
    const payment = ["GCash", "PayMaya", "Bank Transfer"].includes(input.payment) ? input.payment : "";
    if (!payment) throw new HttpsError("invalid-argument", "Invalid payment method.");
    const contactMethod = ["whatsapp", "viber", "sms", "call", "email"].includes(input.contactMethod) ? input.contactMethod : "";
    if (!contactMethod) throw new HttpsError("invalid-argument", "Invalid contact method.");
    const contact = textField(input.contact, "Contact", 120, true);
    const notes = textField(input.notes, "Notes", 500);
    const proof = decodePaymentProof(input.proof);
    // Only the menu items, option groups and packages on this order are read (readCatalogKeyed).
    const availSnap = await db.ref("/availability").get();
    const taxSettings = (await db.ref("/taxSettings").get()).val() || {};
    const priced = await readCatalogKeyed(db, ["menuItems", "optionGroups", "packages"], (maps) => priceOrderLinesServer(input.lineItems, maps.menuItems, maps.optionGroups, availSnap.val() || {}, maps.packages));
    // Online menu prices are net. Under tax-exclusive pricing the tax is added on top
    // server-side (VAT and percentage tax alike) so the charged total, the receipt and
    // the Finance Books all derive from the one final number the customer approved.
    // The order is stamped with the tax regime even when inclusive so online receipts
    // show the same VAT/NON-VAT lines as POS receipts.
    const tax = Financial.effectiveTaxFor(taxSettings, Date.now());
    let finalTotal = money(priced.total);
    if (tax && tax.inclusive === false) finalTotal = money(finalTotal + Math.round(finalTotal * tax.rate) / 100);
    if (priced.total <= 0 || finalTotal > 200000) throw new HttpsError("invalid-argument", "Calculated order total is outside the allowed range.");
    const expectedTotal = Number(input.expectedTotal);
    if (!Number.isFinite(expectedTotal) || Math.abs(money(expectedTotal) - finalTotal) > 0.01) {
      throw new HttpsError("failed-precondition", `The menu price changed. The current total is PHP ${finalTotal.toFixed(2)}. Refresh the menu and review your order.`);
    }
    const signature = crypto.createHash("sha256").update(JSON.stringify({uid, type: orderType, lines: priced.lines, total: finalTotal})).digest("hex");
    const lockRef = db.ref(`/orderLocks/${uid}/${signature}`);
    const now = Date.now();
    if (requestRef) {
      // Claimed before the duplicate lock, so a crashed attempt never holds both. A pending claim
      // left by a request that failed before saving expires after two minutes.
      const claim = await requestRef.transaction((current) => (current && (current.orderId || now - Number(current.at || 0) < 120000) ? undefined : {state: "pending", at: now}), undefined, false);
      if (!claim.committed) {
        const held = claim.snapshot.val() || {};
        if (held.orderId) return {orderId: held.orderId, total: money(held.total), duplicate: true};
        throw new HttpsError("already-exists", "This order is still being saved. Wait a moment, then check your order tracker.");
      }
    const lock = await lockRef.transaction((current) => {
      if (current && now - Number(current.t || 0) < ORDER_LOCK_MS) return;
      return {t: now};
    });
    if (!lock.committed) {
      // The same order inside the lock window: hand back the order already saved, if there is one.
      const held = (await lockRef.get()).val();
      if (requestRef) { try { await requestRef.remove(); } catch (ignored) {} }
      if (held && held.id) return {orderId: held.id, total: finalTotal, duplicate: true};
      throw new HttpsError("already-exists", "This exact order was already submitted. Wait a minute before submitting it again.");
    }
    }
    let orderId = "OO-" + shortRefCode(now);
    for (let i = 1; i < 8 && (await db.ref("/orders/" + orderId).get()).exists(); i++) orderId = "OO-" + shortRefCode(now + i);
    const nowDate = new Date(now);
    const itemText = priced.lines.map((line) => `${line.name}${line.size ? ` (${line.size})` : ""}${line.optLabels.length ? ` [${line.optLabels.join(", ")}]` : ""} x${line.qty}`).join(", ");
    // The customer chooses which bank or wallet they are paying into, and that choice is the
    // account the money must post to. /payment links each customer-facing row (bdo, ub, bank3,
    // bank4, gcash, maya) to a Finance account; the row key is resolved and validated here - it must
    // belong to the payment method, be still switched on, and point at a live account - then stamped
    // on the payment. Posting, proofs, reports and reversals all use the stored account instead of
    // resolving by feed-method configuration that can point at a different bank. A client that sends
    // no row (an older cached bundle) resolves from the linked rows for that method; with no single
    // linked account nothing is stamped and the guard reports the drift.
    const [posSettings, paymentSettingsSnap, cashAccounts] = await Promise.all([readPosSettings(db, ["payMethods"]), db.ref("/payment").get(), db.ref("/cfAccounts").get()]);
    const accountsMap = cashAccounts.val() || {};
    const paymentSettings = paymentSettingsSnap.val() || {};
    const paymentRow = textField(input.paymentRow, "Payment account", 20);
    const chosen = paymentRow
      ? Financial.receivingAccountForCustomerChoice(payment, paymentRow, paymentSettings, accountsMap)
      : (Financial.receivingAccountForMethodFallback(payment, paymentSettings, posSettings.payMethods, accountsMap) || {});
    if (chosen.error) { try { await lockRef.remove(); } catch (ignored) {} if (requestRef) { try { await requestRef.remove(); } catch (ignored) {} } throw new HttpsError("failed-precondition", chosen.error); }
    const receiving = chosen.id ? chosen : null;
    const order = {
      id: orderId, ownerUid: uid, name, phone, type: orderType, address, payment, paymentAccountName: receiving ? receiving.name : "", contact, contactMethod,
      items: itemText, subtotal: money(priced.total), total: finalTotal, notes, status: "Pending", receivedByCustomer: false,
      tax: tax ? {mode: tax.mode, rate: tax.rate, inclusive: tax.inclusive !== false, tin: String(taxSettings.tin || ""), branchCode: String(taxSettings.branchCode || ""), ptu: String(taxSettings.ptu || "")} : null,
      time: new Intl.DateTimeFormat("en-PH", {timeZone: "Asia/Manila", hour: "2-digit", minute: "2-digit"}).format(nowDate),
      date: new Intl.DateTimeFormat("en-PH", {timeZone: "Asia/Manila", year: "numeric", month: "long", day: "numeric"}).format(nowDate),
      timestamp: now, lineItems: priced.lines.map(({cat, ...line}) => line), packages: priced.packages,
      extraCost: priced.extraCost, source: "online", pricingVersion: "server-v1", pricedAt: now,
      channel: "online", paymentStatus: "pending", paymentPostingMode: PaymentVerification.RECEIVING_ACCOUNT, payments: [Object.assign({method: payment, amount: finalTotal}, receiving ? {receivingAccountId: receiving.id, receivingAccountName: receiving.name} : {})],
    };
    const proofPath = `payment-proofs/${uid}/${orderId}.${proof.ext}`;
    const proofFile = getStorage().bucket(PROOF_BUCKET).file(proofPath);
    order.proofPath = proofPath;
    order.proofContentType = proof.contentType;
    order.proofBytes = proof.bytes.length;
    order.proofStorageVersion = 1;
    let invoiceStamp = null;
    try {
      await proofFile.save(proof.bytes, {
        resumable: false,
        validation: "crc32c",
        metadata: {contentType: proof.contentType, cacheControl: "private, max-age=0, no-store", metadata: {orderId, ownerUid: uid}},
      });
      invoiceStamp = await ShiftHandover.stampInvoice(db, order);
      order.invoiceNumber = invoiceStamp.invoiceNumber; order.invoiceSeq = invoiceStamp.invoiceSeq; order.cumulativeGrandTotalCents = invoiceStamp.cumulativeGrandTotalCents;
      await db.ref().update(Object.assign({[`orders/${orderId}`]: order, [`activeOrders/${orderId}`]: activeOrderProjection(order), [`customerOrders/${uid}/${orderId}`]: {createdAt: now, status: "Pending"}}, requestRef ? {[`orderRequests/${uid}/${requestId}`]: {state: "done", orderId, total: finalTotal, at: now}} : {}));
    } catch (error) {
      // An error after the write may still have committed it: then the order exists and is returned
      // as saved, rather than deleting its proof and letting a retry create a second order.
      let saved = false; try { saved = (await db.ref(`/orders/${orderId}`).get()).exists(); } catch (ignored) {}
      if (saved) { logger.warn("createOnlineOrder write reported an error but the order exists", {uid, orderId, error: String(error)}); return {orderId, total: finalTotal}; }
      // The order was not saved: its stamped number is recorded as cancelled (audit C-17).
      if (invoiceStamp) { try { await ShiftHandover.recordVoidedInvoice(db, invoiceStamp, orderId, "online_order_not_saved", Date.now()); } catch (ignored) {} }
      try { await proofFile.delete({ignoreNotFound: true}); } catch (ignored) {}
      try { await lockRef.remove(); } catch (ignored) {}
      if (requestRef) { try { await requestRef.remove(); } catch (ignored) {} }
      logger.error("createOnlineOrder proof/order write failed", {uid, orderId, error: String(error)});
      throw new HttpsError("internal", "Order could not be saved. Please try again.");
    }
    try {
      await db.ref(`/appCustomers/${uid}`).transaction((current) => {
        const profile = current || {};
        return Object.assign({}, profile, {name, phone, orders: Number(profile.orders || 0) + 1, firstSeen: profile.firstSeen || now, lastSeen: now, lastOrder: now, lastOrderId: orderId});
      });
    } catch (error) { logger.warn("Order saved but customer profile update failed", {uid, orderId, error: String(error)}); }
    try { await lockRef.update({id: orderId}); } catch (error) { logger.warn("Order saved but duplicate lock annotation failed", {uid, orderId}); }
    logger.info("Server-priced online order created", {orderId, uid, total: finalTotal, taxExclusive: Boolean(tax && tax.inclusive === false), appCheck: Boolean(request.app)});
    return {orderId, total: finalTotal};
  },
);

exports.getPaymentProof = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase();
    await requirePortalUser(db, request);
    const orderId = textField(request.data && request.data.orderId, "Order ID", 80, true);
    let order = (await db.ref(`/orders/${orderId}`).get()).val();
    if (!order) order = (await db.ref(`/archivedOrders/${orderId}`).get()).val();
    if (!order) throw new HttpsError("not-found", "Order not found.");
    const proofPath = String(order.proofPath || "");
    if (!/^payment-proofs\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]+$/.test(proofPath) || proofPath.includes("..")) {
      throw new HttpsError("not-found", "This order has no stored payment proof.");
    }
    const file = getStorage().bucket(PROOF_BUCKET).file(proofPath);
    try {
      const [metadata] = await file.getMetadata();
      const size = Number(metadata.size || 0);
      const contentType = String(metadata.contentType || order.proofContentType || "");
      if (!/^image\/(jpeg|png|webp)$/i.test(contentType) || size <= 0 || size > MAX_PROOF_BYTES) {
        throw new Error("Stored proof metadata is invalid");
      }
      const [bytes] = await file.download();
      return {dataUrl: `data:${contentType};base64,${bytes.toString("base64")}`, contentType, bytes: bytes.length};
    } catch (error) {
      logger.error("getPaymentProof failed", {orderId, proofPath, error: String(error)});
      throw new HttpsError("not-found", "Payment proof could not be loaded.");
    }
  },
);

exports.confirmOrderReceived = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK_ORDERS, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    if (!request.auth || !request.auth.uid) throw new HttpsError("unauthenticated", "Customer session is not ready.");
    const orderId = textField(request.data && request.data.orderId, "Order ID", 80, true);
    const db = getDatabase();
    const orderRef = db.ref(`/orders/${orderId}`);
    const snap = await orderRef.get();
    const order = snap.val();
    if (!order || order.ownerUid !== request.auth.uid) throw new HttpsError("permission-denied", "This order does not belong to this customer session.");
    if (order.status === "Received" && order.receivedByCustomer === true) return {status: "Received"};
    if (order.status !== "Ready" && order.status !== "Completed") throw new HttpsError("failed-precondition", "The order is not ready for receipt confirmation.");
    const receivedAt = Date.now();
    await orderRef.update({receivedByCustomer: true, status: "Received", receivedAt, receivedByUid: request.auth.uid});
    await db.ref(`/activeOrders/${orderId}`).update({receivedByCustomer: true, status: "Received", receivedAt, receivedByUid: request.auth.uid});
    await db.ref(`/customerOrders/${request.auth.uid}/${orderId}`).update({status: "Received", receivedAt});
    return {status: "Received"};
  },
);

exports.ensureActiveOrders = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase();
    const portal = await requirePortalUser(db, request);
    const canForce = ["owner", "superadmin", "admin", "manager"].includes(portal.role);
    const result = await rebuildActiveOrders(db, canForce && Boolean(request.data && request.data.force));
    logger.info("Active-order projection sweep", result);
    return result;
  },
);

// Archive pressed on an order that is already archived (manageOrderArchive). The archive record
// is the authority: once it is final and the order has left /orders, a live copy left behind by
// a late projection run is removed and audited instead of the press silently doing nothing.
async function removeStaleActiveOrderCopy(db, orderId, actor) {
  const [archived, archivePending, liveOrder, liveCopy] = await Promise.all([db.ref(`/archivedOrders/${orderId}`).limitToFirst(1).get(), db.ref(`/archivedOrders/${orderId}/archivePending`).get(), db.ref(`/orders/${orderId}`).limitToFirst(1).get(), db.ref(`/activeOrders/${orderId}`).limitToFirst(1).get()]);
  if (archivePending.val() === true) return {orderId, duplicate: true, pending: true};
  if (!archived.exists() || liveOrder.exists() || !liveCopy.exists()) return {orderId, duplicate: true};
  const now = Date.now();
  await db.ref().update({
    [`activeOrders/${orderId}`]: null,
    [`operationalAudit/${now}_${orderId}_stale_live_copy`]: operationalAuditRecord("remove_stale_active_order", "order", orderId, actor, {reason: "already_archived"}),
  });
  logger.warn("Stale active order copy removed", {orderId, source: "manual_archive"});
  return {orderId, duplicate: true, removedStaleCopy: true};
}

exports.syncActiveOrderProjection = onValueWritten(
  {ref: "/orders/{orderId}", region: ORDER_REGION},
  async (event) => {
    const db = getDatabase();
    const orderId = event.params.orderId;
    const order = event.data.after.val();
    if (!order) {
      await db.ref(`/activeOrders/${orderId}`).remove();
      return;
    }
    const activeShift = (await db.ref(/^SH-R[0-9a-f]{12}-/.test(order.shiftId)?EventRegister.activePath(order.shiftId):'/posActiveShift').get()).val() || null;
    if (shouldProjectOrder(order, activeShift)) {
      await db.ref(`/activeOrders/${orderId}`).set(activeOrderProjection(order));
      // Trigger runs can finish out of order. Archiving writes the claim and then deletes the
      // order, so a late run for the claim write used to re-create the live copy after the
      // archive had removed it (29 Oct 2026: five archived orders stuck on Orders). Re-check
      // with a one-child read and drop the copy when the order is already gone.
      if (!(await db.ref(`/orders/${orderId}`).limitToFirst(1).get()).exists()) {
        await db.ref(`/activeOrders/${orderId}`).remove();
        logger.warn("Stale active order copy removed", {orderId, source: "projection_trigger"});
      }
    } else if (archivesWhenNotLive(order) && !order.archivePending) {
      // A manual archive owns an order carrying its claim; a late run for the claim write must
      // not overwrite the finished, attributed archive record with this stale copy.
      const now = Date.now();
      await db.ref().update({[`archivedOrders/${orderId}`]: archivedOrderRecord(order, now), [`activeOrders/${orderId}`]: null, [`orders/${orderId}`]: null});
    } else {
      await db.ref(`/activeOrders/${orderId}`).remove();
    }
  },
);

// Closed-shift cleanup: archive the previous shift's finished POS orders once the active shift
// changes. Same-shift writes do nothing and cost no read.
async function pruneClosedShiftOrders(db, before, after) {
  if (!before || !before.id || (after && after.id === before.id)) return;
  const finished = (order) => !!order && order.source === "pos" && !shouldProjectOrder(order, after || null) && !isPlatformRekeyOrder(order);
  const snap = await db.ref("/orders").orderByChild("shiftId").equalTo(before.id).get();
  const ids = [];
  snap.forEach((child) => {if (finished(child.val())) ids.push(child.key);});
  // Ten orders at a time: a whole shift at once started a history copy per order in the same second, more than the
  // two copy workers accept, and the refused ones retried as errors. Each group is read again just before it moves,
  // so a posting, refund or void that finished meanwhile is archived with the order, never overwritten.
  const ordersPerWrite = 10, pauseMs = 1000;
  for (let start = 0; start < ids.length; start += ordersPerWrite) {
    if (start) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const group = ids.slice(start, start + ordersPerWrite), now = Date.now(), writes = {};
    const orders = await Promise.all(group.map((id) => db.ref(`/orders/${id}`).get()));
    orders.forEach((current, index) => {
      const id = group[index], order = current.val();
      if (!finished(order)) return;
      writes[`archivedOrders/${id}`] = archivedOrderRecord(order, now);
      writes[`activeOrders/${id}`] = null;
      writes[`orders/${id}`] = null;
    });
    if (Object.keys(writes).length) await db.ref().update(writes);
  }
}

// Publish only the customer-safe availability bit. Cashier and shift details
// remain protected under /posActiveShift. Every open customer page listens to
// /publicOrderStatus, so it is rewritten only when the bit differs from what is
// published (a tiny read), which also repairs any earlier missed update, or when
// updatedAt is older than 12 hours, so System Health's 36-hour freshness check
// (functions/lib/production-validation.js) still sees a current projection.
const PUBLIC_ORDER_STATUS_REFRESH_MS = 12 * 3600000;
async function syncPublicOrderStatus(db, after) {
  const acceptingOrders = !!(after && after.status !== "closed"), now = Date.now();
  const ref = db.ref("/publicOrderStatus"), current = (await ref.get()).val();
  const fresh = current && now - Number(current.updatedAt || 0) < PUBLIC_ORDER_STATUS_REFRESH_MS;
  if (fresh && current.acceptingOrders === acceptingOrders) return;
  await ref.set({acceptingOrders, updatedAt: now});
}

// One trigger for every /posActiveShift write (31 Oct 2026 Cloud Functions cost trim). It
// replaces syncActiveRegisterCashFloat, pruneClosedShiftOrders and syncPublicOrderStatus, which
// each started their own instance on every shift write. The three parts are unchanged and stay
// independent: each runs whatever the others do, and any failure is still reported.
exports.onPosActiveShiftWritten = onValueWritten(
  {ref: "/posActiveShift", region: ORDER_REGION},
  async (event) => {
    const db = getDatabase(), at = Date.now();
    const before = event.data.before.val(), after = event.data.after.exists() ? (event.data.after.val() || {}) : null;
    const parts = [
      ["publicOrderStatus", syncPublicOrderStatus(db, after)],
      ["registerFloat", syncActiveRegisterCashFloat(db, before, after, at)],
      ["closedShiftCleanup", pruneClosedShiftOrders(db, before, event.data.after.val())],
    ];
    const results = await Promise.allSettled(parts.map((part) => part[1]));
    const failed = results.map((result, i) => ({part: parts[i][0], result})).filter((row) => row.result.status === "rejected");
    failed.forEach((row) => logger.error("onPosActiveShiftWritten part failed", {part: row.part, error: String(row.result.reason && row.result.reason.message || row.result.reason)}));
    if (failed.length) throw failed[0].result.reason;
  },
);
