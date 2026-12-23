async function flagUnmappedBooks(db, mv, unmapped) {
  if (!unmapped || !unmapped.length) return;
  await db.ref(`/books/reviewQueue/${mv.id}`).set({movementId: String(mv.id || ""), type: String(mv.type || ""), sourceId: String(mv.sourceId || ""), accounts: unmapped, at: Date.now()});
}

function booksEntryNet(entry) {
  const out = {};
  if (!entry || typeof entry !== "object") return out;
  if (entry.net && typeof entry.net === "object") {
    Object.keys(entry.net).forEach((code) => { const value = Financial.money(entry.net[code]); if (value) out[String(code)] = value; });
  } else if (Array.isArray(entry.lines)) {
    entry.lines.forEach((line) => { const code = String((line && line.code) || ""); if (!code) return; out[code] = Financial.money((out[code] || 0) + Number(line.debit || 0) - Number(line.credit || 0)); });
  }
  return out;
}
function booksEntryMonth(entry) { const date = String((entry && entry.date) || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) : ""; }
function booksEntryDay(entry) { const date = String((entry && entry.date) || "").slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : ""; }
function addBooksNet(target, net) { Object.keys(net || {}).forEach((code) => { target[code] = Financial.money(Number(target[code] || 0) + Number(net[code] || 0)); }); return target; }
const BOOKS_NET_SCHEMA = 2;
// Monthly totals are rebuilt from per-day totals. A journal write re-reads only its own
// day (a handful of rows) and the month's day totals, instead of every row of the month
// (which grew to ~0.3 MB and was re-read about three times per sale).
async function booksDayTotal(db, day) {
  const snap = await db.ref("/books/journal").orderByChild("date").startAt(day).endAt(`${day}\uf8ff`).get();
  const total = {};
  Object.values(snap.val() || {}).forEach((entry) => { if (booksEntryDay(entry) === day) addBooksNet(total, booksEntryNet(entry)); });
  return total;
}
async function booksMonthFromDays(db, month) {
  const snap = await db.ref("/books/dailyNet").orderByKey().startAt(`${month}-01`).endAt(`${month}-31`).get();
  const total = {};
  Object.values(snap.val() || {}).forEach((day) => addBooksNet(total, day));
  return total;
}
function sameBooksNet(a, b) {
  const keys = new Set(Object.keys(a).concat(Object.keys(b)));
  for (const code of keys) if (Financial.money(a[code] || 0) !== Financial.money(b[code] || 0)) return false;
  return true;
}
async function applyBooksMonthlyDelta(db, before, after) {
  // Day and month totals depend only on each entry's date and net. A write that changes
  // neither (an updatedAt stamp, a memo, a rebuild that reproduces the same entry) cannot move
  // them, so it reads nothing. The nightly heal still recomputes the two open months.
  if (booksEntryDay(before) === booksEntryDay(after) && sameBooksNet(booksEntryNet(before), booksEntryNet(after))) return;
  const meta = (await db.ref("/books/monthlyNetMeta").get()).val() || {};
  if (Number(meta.schemaVersion) !== BOOKS_NET_SCHEMA) { await rebuildBooksMonthlyNet(db, (/* download-ok: migration monthly totals schema changed */await db.ref("/books/journal").get()).val() || {}); return; }
  const days = new Set([booksEntryDay(before), booksEntryDay(after)].filter(Boolean)), months = new Set();
  for (const day of days) {
    const total = await booksDayTotal(db, day);
    await db.ref(`/books/dailyNet/${day}`).set(Object.keys(total).length ? total : null);
    months.add(day.slice(0, 7));
  }
  for (const month of months) await db.ref(`/books/monthlyNet/${month}`).set(await booksMonthFromDays(db, month));
  await db.ref("/books/monthlyNetMeta").update({updatedAt: Date.now(), schemaVersion: BOOKS_NET_SCHEMA});
}
async function rebuildBooksMonthlyNet(db, journal) {
  const monthly = {}, daily = {};
  Object.values(journal || {}).forEach((entry) => {
    const day = booksEntryDay(entry); if (!day) return;
    const net = booksEntryNet(entry);
    addBooksNet(daily[day] || (daily[day] = {}), net);
    addBooksNet(monthly[day.slice(0, 7)] || (monthly[day.slice(0, 7)] = {}), net);
  });
  await db.ref("/books/dailyNet").set(daily);
  await db.ref("/books/monthlyNet").set(monthly);
  await db.ref("/books/monthlyNetMeta").set({rebuiltAt: Date.now(), updatedAt: Date.now(), months: Object.keys(monthly).length, days: Object.keys(daily).length, schemaVersion: BOOKS_NET_SCHEMA});
  return monthly;
}
// Nightly self-heal for the two months that can still change: recompute their day and
// month totals from the journal rows, so a lost or out-of-order trigger cannot leave a
// lasting difference between the summaries and the journal.
async function healRecentBooksNet(db, now = Date.now()) {
  const meta = (await db.ref("/books/monthlyNetMeta").get()).val() || {};
  if (Number(meta.schemaVersion) !== BOOKS_NET_SCHEMA) return {skipped: true};
  const month = financeDateFromTimestamp(now).slice(0, 7), first = new Date(`${month}-15T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() - 1);
  const previous = first.toISOString().slice(0, 7);
  const [journalSnap, daysSnap] = await Promise.all([
    db.ref("/books/journal").orderByChild("date").startAt(`${previous}-01`).endAt(`${month}-31\uf8ff`).get(),
    db.ref("/books/dailyNet").orderByKey().startAt(`${previous}-01`).endAt(`${month}-31`).get(),
  ]);
  const daily = {}, monthly = {[previous]: {}, [month]: {}}, writes = {};
  Object.values(journalSnap.val() || {}).forEach((entry) => {
    const day = booksEntryDay(entry); if (!day || !monthly[day.slice(0, 7)]) return;
    const net = booksEntryNet(entry);
    addBooksNet(daily[day] || (daily[day] = {}), net);
    addBooksNet(monthly[day.slice(0, 7)], net);
  });
  Object.keys(daysSnap.val() || {}).forEach((day) => { if (!daily[day]) writes[`books/dailyNet/${day}`] = null; });
  Object.keys(daily).forEach((day) => { writes[`books/dailyNet/${day}`] = daily[day]; });
  writes[`books/monthlyNet/${previous}`] = monthly[previous];
  writes[`books/monthlyNet/${month}`] = monthly[month];
  writes["books/monthlyNetMeta/healedAt"] = now;
  await db.ref().update(writes);
  return {months: [previous, month], days: Object.keys(daily).length};
}

// Compact immutable-history index. Clients use prior-month account totals plus
// only the selected month's journal rows instead of downloading the full ledger.
exports.updateBooksMonthlyNet = onValueWritten(
  {ref: "/books/journal/{entryId}", region: "asia-southeast1", retry: true},
  async (event) => applyBooksMonthlyDelta(getDatabase(), event.data.before.val(), event.data.after.val()),
);

async function booksCashAccountMap(db) {
  const [configuredSnap, accountsSnap] = await Promise.all([
    db.ref("/books/config/cashAccountMap").get(), db.ref("/cfAccounts").get(),
  ]);
  const map = Object.assign({}, configuredSnap.val() || {}), accounts = accountsSnap.val() || {};
  Object.keys(accounts).forEach((id) => { if (!map[id]) map[id] = BooksBridge.cashCodeForAccount(accounts[id]); });
  return map;
}

async function booksMovementContext(db,mv){
  const sourceId=String(mv&&mv.sourceId||"");let purchaseInvoice=null;
  if(sourceId){purchaseInvoice=(await db.ref(`/purchaseInvoices/${sourceId}`).get()).val()||null;if(!purchaseInvoice){const payable=(await db.ref(`/payables/${sourceId}`).get()).val()||{},derivedId=sourceId.indexOf("ap_")===0?sourceId.slice(3):sourceId,invoiceId=String(payable.purchaseInvoiceId||derivedId);purchaseInvoice=(await db.ref(`/purchaseInvoices/${invoiceId}`).get()).val()||null;}}
  return purchaseInvoice?{purchaseInvoice}:{};
}
// Books posting for one movement. Inventory items are read only for the purchase lines that
// need their account mapping (readCatalogKeyed), not the whole stock list.
async function booksSingleEntry(db,mv,cashMap){
  const source=await booksMovementContext(db,mv);
  return readCatalogKeyed(db,["inventory"],(maps)=>{const context=source.purchaseInvoice?{purchaseInvoice:source.purchaseInvoice,inventory:maps.inventory}:{};return{built:BooksBridge.buildSingle(mv,cashMap,context),unmapped:BooksBridge.mappedLines(mv,cashMap,context).unmapped};});
}

exports.mirrorPosMovementToBooks = onValueCreated(
  {ref: "/financialMovements/{movementId}", region: "asia-southeast1", retry: true},
  async (event) => {
    const mv = event.data.val();
    if (!mv || !Array.isArray(mv.lines) || !mv.lines.length) return;
    if (!mv.id) mv.id = event.params.movementId;
    const db = getDatabase();
    const cashMap = await booksCashAccountMap(db);
    const bucket = BooksBridge.bucketFor(mv);
    let unmapped;
    if (bucket.mode === "daily") {
      const ref = db.ref(`/books/journal/${bucket.key}`);
      // Already applied -> abort, so nothing is written and no journal trigger fires again.
      // updatedAt is part of the same write (it used to be a second write with its own triggers).
      await ref.transaction((cur) => {
        const next = BooksBridge.applyDaily(cur, mv, cashMap);
        return next === undefined ? undefined : Object.assign(next, {updatedAt: Date.now()});
      }, undefined, false);
      unmapped = BooksBridge.mappedLines(mv, cashMap, {}).unmapped;
    } else {
      const single = await booksSingleEntry(db, mv, cashMap), built = single.built;
      unmapped = single.unmapped;
      const ref = db.ref(`/books/journal/${built.entry.id}`);
      built.entry.createdAt = Date.now();
      await ref.transaction((current)=>current||built.entry,undefined,false);
    }
    await flagUnmappedBooks(db, mv, unmapped);
  },
);

// The date COGS posts on: the sale movement's date (which already follows the open-month rule), or
// the sale time when the sale has not posted yet. Deterministic, so a redelivery lands in the same
// bucket; a cost already in its sale-date bucket stays there.
async function cogsPostingTime(db, order, orderId) {
  const legacy = await db.ref(`/books/journal/${BooksBridge.cogsLegacyBucketKey(order)}/sources/cogs_${orderId}`).get();
  if (legacy.exists()) return 0;
  const saleAt = (await db.ref(`/financialMovements/sale_${orderId}/occurredAt`).get()).val();
  if (Number(saleAt) > 0) return BooksBridge.cogsPostedAt(false, saleAt);
  // The sale has not posted yet. In an open month it will post on its sale time, so COGS can too;
  // in a closed month it will post in the open month, so wait for it rather than land in the closed one.
  const saleTime = Number(order && (order.completedAt || order.receivedAt || order.occurredAt || order.timestamp)) || 0;
  if (!saleTime || await periodOpenFor(db, saleTime)) return 0;
  throw new Error(`COGS for ${orderId} waits for its sale to post: the sale month is closed.`);
}
// COGS leg: when an order's COGS snapshot is written, fold Dr COGS / Cr Inventory
// into the same daily-summary-per-channel entry. Idempotent via sources[cogs_<orderId>].
exports.mirrorPosCogsToBooks = onValueWritten(
  {ref: "/orders/{orderId}/cogsSnapshot", region: "asia-southeast1", retry: true},
  async (event) => {
    const after = event.data && event.data.after && event.data.after.val();
    if (!(Number(after) > 0)) return;
    await postOrderCogsToBooks(getDatabase(), event.params.orderId);
  },
);
// A repaired sale whose original cost was already in Books keeps that original daily posting; its
// difference is a separate costfix_ entry. A rebuild must therefore use the cost first posted.
function firstPostedCost(order) {
  const before = order && order.costRepair && order.costRepair.before;
  return before && Number(before.cogsSnapshot) > 0 ? Object.assign({}, order, before) : order;
}
async function postOrderCogsToBooks(db, orderId) {
    let order = (await db.ref(`/orders/${orderId}`).get()).val();
    if (!order) order = (await db.ref(`/archivedOrders/${orderId}`).get()).val();
    if (!order) return;
    // Inventory items are needed only for legacy orders without an account snapshot, and then
    // only the ingredients on the order.
    const categories = (await db.ref("/posSettings/invCategories").get()).val() || {};
    const postedAt = await cogsPostingTime(db, order, orderId);
    const mv = await readCatalogKeyed(db, ["inventory"], (maps) => BooksBridge.cogsMovement(firstPostedCost(order), orderId, maps.inventory, categories, postedAt));
    if (!mv.lines.length) return;
    const bucket = BooksBridge.bucketFor(mv);
    const ref = db.ref(`/books/journal/${bucket.key}`);
    // updatedAt is stamped inside the same write. A second write used to fire the three
    // journal triggers again for every COGS posting, including already-applied redeliveries.
    await ref.transaction((cur) => {
      const next = BooksBridge.applyDaily(cur, mv, {});
      return next === undefined ? undefined : Object.assign(next, {updatedAt: Date.now()});
    }, undefined, false);
}

// Rebuild every authoritative Finance movement into Books. This closes the
// one-time historical gap left by movements created before the Books trigger
// existed, and is safe to rerun because journal keys and daily source ids are stable.
exports.ensureBooksJournal = onCall(
  {region: "asia-southeast1", enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 540, memory: "512MiB"},
  async (request) => {
    const db = getDatabase(); const actor = await requirePortalPermission(db, request, ["cashflow", "receivables", "payables"]);
    await ensureBooksChart(db);
    await ensureHistoricalInternalUsageFinance(db,actor);
    await ensureHistoricalSecurityBankDrawings(db, actor);
    const [movementSnap, ordersSnap, archiveSnap, journalSnap, cashAccountsSnap, inventorySnap, categoriesSnap, purchasesSnap, payablesSnap, posSettingsSnap, activeShiftSnap] = /* download-ok: manual Books journal rebuild from all history */ await Promise.all([
      db.ref("/financialMovements").get(), db.ref("/orders").get(), db.ref("/archivedOrders").get(), db.ref("/books/journal").get(), db.ref("/cfAccounts").get(), db.ref("/inventory").get(), db.ref("/posSettings/invCategories").get(), db.ref("/purchaseInvoices").get(), db.ref("/payables").get(), db.ref("/posSettings").get(), db.ref("/posActiveShift").get(),
    ]);
    const movements = movementSnap.val() || {}, allOrders = Object.assign({}, archiveSnap.val() || {}, ordersSnap.val() || {}), purchases=purchasesSnap.val()||{}, payables=payablesSnap.val()||{}, inventory=inventorySnap.val()||{};
    const cashMap = await booksCashAccountMap(db), daily = {}, singles = {}, review = {}, voidedSourceIds = BooksBridge.fullyVoidedSourceIds(movements);
    const movementIds = Object.keys(movements).sort((a, b) => Number(movements[a].occurredAt || 0) - Number(movements[b].occurredAt || 0) || a.localeCompare(b));
    movementIds.forEach((id) => {
      const mv = Object.assign({id}, movements[id] || {}); if (!Array.isArray(mv.lines) || !mv.lines.length) return;
      // Deterministic projection: fold EVERY movement exactly as the live mirror does, so a rebuild
      // can never silently drop or re-add revenue. Orphan and fully-voided chains are netted by their
      // reversal movements (orphan_order_reversal / order_void), which ensureFinancialLedger posts
      // before this rebuild in the same Sync. The authority check is retained as a review-only flag.
      if (!BooksBridge.includeInAuthoritativeBooks(mv, voidedSourceIds, allOrders) && BooksBridge.isSaleMovement(mv)) review[`sales_authority_${id}`] = {movementId: id, type: String(mv.type || ""), sourceId: String(mv.sourceId || ""), accounts: [], detail: "Recognized in Books by deterministic projection but Admin Sales History has no qualifying completed/received order for this Finance movement. Verify the orphan or void/refund chain; the immutable Finance evidence remains available for audit.", at: Date.now()};
      const payable=payables[mv.sourceId]||{},derivedId=String(mv.sourceId||"").indexOf("ap_")===0?String(mv.sourceId).slice(3):String(mv.sourceId||""),purchaseInvoice=purchases[payable.purchaseInvoiceId]||purchases[mv.sourceId]||purchases[derivedId]||null,context={purchaseInvoice,inventory};
      const bucket = BooksBridge.bucketFor(mv), mapped = BooksBridge.mappedLines(mv, cashMap, context);
      if (mapped.unmapped.length) review[id] = {movementId: id, type: String(mv.type || ""), sourceId: String(mv.sourceId || ""), accounts: mapped.unmapped, at: Date.now()};
      if (bucket.mode === "daily") daily[bucket.key] = BooksBridge.applyDaily(daily[bucket.key] || null, mv, cashMap);
      else singles[bucket.key] = Object.assign(BooksBridge.buildSingle(mv, cashMap, context).entry, {createdAt: Date.now(), rebuiltAt: Date.now()});
    });
    let cogsPosted = 0, cogsReversed = 0, missingCogs = 0;
    const priorJournal = journalSnap.val() || {};
    Object.keys(allOrders).forEach((id) => {
      const order = allOrders[id] || {};
      const inv = inventorySnap.val() || {}, cats = categoriesSnap.val() || {};
      const legacyBucket = priorJournal[BooksBridge.cogsLegacyBucketKey(order)], inSaleDate = !!(legacyBucket && legacyBucket.sources && legacyBucket.sources[`cogs_${id}`]);
      const cogs = BooksBridge.cogsMovement(firstPostedCost(order), id, inv, cats, BooksBridge.cogsPostedAt(inSaleDate, movements[`sale_${id}`] && movements[`sale_${id}`].occurredAt));
      // Lines sold without a recipe are tracked in /uncostedSales and costed by their own linked
      // correction entry, so they are not unposted historical COGS. A recognized sale that still has
      // no COGS is a genuine gap to review.
      if (cogs.lines.length) { const bucket = BooksBridge.bucketFor(cogs); daily[bucket.key] = BooksBridge.applyDaily(daily[bucket.key] || null, cogs, cashMap); cogsPosted++; }
      else if (BooksBridge.recognizedOrderForCogs(order) && !(Number(order.costPendingLines) > 0 || order.costCorrections)) { missingCogs++; review[`cogs_missing_${id}`] = {movementId: `cogs_missing_${id}`, type: "unposted_cogs", sourceId: id, accounts: [{account: "cogs:missing_snapshot", code: "5090"}], detail: "Historical order has no reliable COGS snapshot; review in Unposted COGS Clearing without guessing a cost.", at: Date.now()}; }
      // Reconstruct the COGS reversal for returned stock, symmetric to the live onOrderInventoryReversal fold.
      const reversal = BooksBridge.cogsReversalMovement(order, id, inv, cats);
      if (reversal) { const bucket = BooksBridge.bucketFor(reversal); daily[bucket.key] = BooksBridge.applyDaily(daily[bucket.key] || null, reversal, cashMap); cogsReversed++; }
    });
    const existing = priorJournal, writes = {};
    let journalWrites = 0, journalUnchanged = 0;
    Object.keys(existing).forEach((key) => {
      const entry=existing[key]||{};
      if (entry.net && entry.source === "pos-bridge" && !daily[key]) writes[`books/journal/${key}`] = null;
      if (!daily[key]&&!singles[key]&&Array.isArray(entry.lines)&&entry.lines.some((line)=>String(line&&line.code||"")==="4995")) writes[`books/journal/${key}`]=Object.assign({},entry,{lines:entry.lines.map((line)=>String(line&&line.code||"")==="4995"?Object.assign({},line,{code:"5905"}):line),legacyAccountMigratedFrom:"4995",legacyAccountMigratedTo:"5905",legacyAccountMigratedAt:Date.now()});
    });
    // Write only entries the rebuild actually changes. Every journal write fires three
    // triggers and reaches every open Books/Admin journal listener; re-stamping ~800 identical
    // entries made one Sync cost about 40 MB of downloads (16 Sep 2026, 14:15 and 15:25 UTC).
    Object.keys(daily).forEach((key) => {
      if (sameJournalEntry(existing[key], daily[key], ["updatedAt"])) { journalUnchanged++; return; }
      daily[key].updatedAt = Date.now(); writes[`books/journal/${key}`] = daily[key];
    });
    // A rebuild may have read a movement before an in-place edit completed.
    // Never overwrite a newer audited revision with that older snapshot.
    for(const key of Object.keys(singles)){
      if(sameJournalEntry(existing[key],singles[key],["createdAt","rebuiltAt","updatedAt"])){journalUnchanged++;continue;}
      const tx=await db.ref(`/books/journal/${key}`).transaction((current)=>Number(current&&current.revision||0)>Number(singles[key].revision||0)?undefined:singles[key],undefined,false);
      if(tx.committed)journalWrites++;
    }
    // Register Cash Float (1005) is posted as dated events and never re-dated here. The rebuild
    // only converges the posted float to the live float after the journal batch below.
    const registerFloat = resolveRegisterFloat(posSettingsSnap.val(), activeShiftSnap.val());
    if (!sameJournalEntry(existing.historical_suspense_capital_20260826, historicalSuspenseCapitalEntry(), [])) writes["books/journal/historical_suspense_capital_20260826"] = historicalSuspenseCapitalEntry();
    // Reconciliation metadata is non-financial. It changes only how the audit
    // distinguishes verified legacy history from genuinely new exceptions.
    // It must never create or amend a journal or today's account balances.
    writes["books/reconciliationConfig"] = ReconciliationControls.DEFAULT_ACCOUNT_RULES;
    writes["books/reviewQueue"] = review;
    writes["books/config/cashAccountMap"] = cashMap;
    // Each journal entry fires three triggers (monthly totals, archive refresh, backup marker); keep
    // every write well under the 1,000-trigger limit.
    const paths = Object.keys(writes); for (let i = 0; i < paths.length; i += 150) { const batch = {}; paths.slice(i, i + 150).forEach((path) => { batch[path] = writes[path]; }); await db.ref().update(batch); }
    journalWrites += paths.filter((path) => path.indexOf("books/journal/") === 0).length;
    journalWrites += await reconcileRegisterFloatPosting(db, registerFloat);
    const openingCash = BooksBridge.r2(Object.values(cashAccountsSnap.val() || {}).reduce((sum, account) => sum + Number(account && account.opening || 0), 0));
    const netSales = BooksBridge.r2(Object.values(daily).reduce((sum, entry) => sum + BooksBridge.netSales(entry && entry.net), 0));
    // Totals are rebuilt from the journal as it now stands. When the rebuild changed nothing,
    // the journal read at the start is that journal, so it is not downloaded a second time.
    const rebuiltJournal = journalWrites ? (/* download-ok: manual Books journal rebuild */await db.ref("/books/journal").get()).val() || {} : existing;
    await rebuildBooksMonthlyNet(db, rebuiltJournal);
    const result = {at: Date.now(), by: actor.uid, movements: movementIds.length, dailyEntries: Object.keys(daily).length, singleEntries: Object.keys(singles).length, journalWrites, journalUnchanged, netSales, cogsPosted, cogsReversed, missingCogs, reviewItems: Object.keys(review).length, openingCash, fixedFloat: registerFloat.amount, registerFloatSource: registerFloat.source};
    await db.ref("/systemMaintenance/booksJournalSynced").set(result); return result;
  },
);

// Structural equality of two journal entries as the database stores them (null, empty
// objects and array holes dropped; key order ignored), leaving out bookkeeping stamps.
function journalComparable(value) {
  if (value === null || value === undefined || (typeof value === "number" && !Number.isFinite(value))) return undefined;
  if (typeof value !== "object") return value;
  const out = {};
  (Array.isArray(value) ? value.map((_, index) => String(index)) : Object.keys(value).sort()).forEach((key) => { const next = journalComparable(value[key]); if (next !== undefined) out[key] = next; });
  return Object.keys(out).length ? out : undefined;
}
function sameJournalEntry(current, next, ignored) {
  const stable = (value) => { const out = journalComparable(value); if (out && typeof out === "object") (ignored || []).forEach((key) => { delete out[key]; }); return JSON.stringify(out === undefined ? null : out); };
  return stable(current) === stable(next);
}

// Only usage reversals can need this repair, so they are read through the type index with
// their two linked records, instead of downloading both whole ledgers (~3.3 MB) on every Sync.
const RTDB_KEY_PATTERN=/^[^.#$\[\]\/]+$/;
async function ensureHistoricalInternalUsageFinance(db,actor){
  const reversals=(await db.ref("/inventoryMovements").orderByChild("type").equalTo("usage_reversal").get()).val()||{};
  for(const id of Object.keys(reversals)){
    const reversal=Object.assign({id},reversals[id]||{});if(reversal.type!=="usage_reversal")continue;
    if((await db.ref(`/financialMovements/invmove_${id}`).get()).exists())continue;
    const originalId=String(reversal.reversalOf||"");if(!RTDB_KEY_PATTERN.test(originalId))continue;
    const [originalInventorySnap,originalSnap]=await Promise.all([db.ref(`/inventoryMovements/${originalId}`).get(),db.ref(`/financialMovements/invmove_${originalId}`).get()]);
    const originalInventory=originalInventorySnap.val()||{},original=originalSnap.val();if(originalInventory.sourceType!=="internal-usage"||!original||!Array.isArray(original.lines)||!["inventory_staff_use","inventory_rnd_testing","inventory_waste"].includes(String(original.type||"")))continue;
    const usageAccount=String(original.usageAccount||(original.type==="inventory_rnd_testing"?"6078":original.type==="inventory_waste"?"5900":"6077")),lines=original.lines.map((line)=>Financial.line(line.account,Number(line.credit)||0,Number(line.debit)||0,`Historical internal-usage reversal · ${reversal.itemName||reversal.itemId||id}`)),movement=Financial.movement("inventory_usage_reversal","inventoryMovement",id,lines,{occurredAt:Number(reversal.occurredAt||reversal.createdAt||Date.now()),actorName:actor.role,itemId:String(reversal.itemId||""),usageAccount,reversalOf:originalId,automaticRepair:true});
    await commitFinancial(db,`invmove_${id}`,movement,actor);
  }
}

async function ensureHistoricalSecurityBankDrawings(db, actor) {
  const accounts = (await db.ref("/cfAccounts").get()).val() || {}, byCode = {};
  Object.keys(accounts).forEach((id) => { byCode[BooksBridge.cashCodeForAccount(accounts[id])] = id; });
  const rows = [{code: "1013", amount: 10050}, {code: "1014", amount: 3000}], occurredAt = Date.parse("2026-08-25T12:00:00+10:00");
  for (const row of rows) {
    const accountId = byCode[row.code];
    if (!accountId) throw new HttpsError("failed-precondition", `Security Bank cash account ${row.code} is not configured.`);
    const movementId = `books_manual_draw25_${row.code}`;
    const movement = Financial.movement("manual_books_owner_draw", "booksManualJournal", movementId, [Financial.line("equity:owner_draw", row.amount, 0, "Owner personal drawing"), Financial.line(`asset:cash_account:${accountId}`, 0, row.amount, "Owner personal drawing")], {occurredAt, actorName: actor.role, reference: "DRAW-25", originalJournalDate: "2026-08-25"});
    await commitFinancial(db, movementId, movement, actor);
  }
}

function resolveRegisterFloat(settings, activeShift) {
  settings = settings || {}; activeShift = activeShift || {};
  if (settings.fixedFloat != null && Financial.money(settings.fixedFloat) > 0) return {amount: Financial.money(settings.fixedFloat), source: "posSettings/fixedFloat", shiftId: activeShift.id || ""};
  const retained = activeShift.retainedFloat != null ? activeShift.retainedFloat : activeShift.openingFloat;
  if (Financial.money(retained) > 0) return {amount: Financial.money(retained), source: activeShift.id ? `posActiveShift/${activeShift.id}` : "posActiveShift", shiftId: activeShift.id || ""};
  return {amount: 4000, source: "financeControl/defaultFixedFloat", shiftId: activeShift.id || ""};
}

function firebaseSafeSourceKey(value, fallback) {
  return financeText(value, 160).replace(/[.#$\/\[\]]/g, "_") || fallback || "source";
}
function historicalSuspenseCapitalEntry() {
  const at = Date.parse("2026-08-26T00:00:00+10:00");
  const sourceRef = "books/review/suspense-through-2026-08-26", sources = {}; sources[firebaseSafeSourceKey(sourceRef, "historical_suspense")] = true;
  return {id: "historical_suspense_capital_20260826", date: "2026-08-26", ref: "EQUITY-RECLASS-20260826", memo: "One-time close of verified historical POS payment-reclassification residual to Owner's Capital", lines: [{code: "1900", debit: 995, credit: 0}, {code: "3000", debit: 0, credit: 995}], source: "finance-control", sourceType: "equityMigration", sourceId: "historical_pos_suspense_through_2026_08_26", sourceRef, sources, createdAt: at, rebuiltAt: at, schemaVersion: 1};
}

// Register Cash Float (1005) is a fixed imprest reclassified out of Cash in Register (1000).
// It is posted as dated events, never re-dated: one baseline entry on the day the float was
// established (Danilo, 19 Oct 2026: 26 Aug 2026), then one dated adjustment per change for the
// difference only. A past Balance Sheet therefore never moves when the float changes later.
// books/registerFloatState carries the posted total so triggers never read the journal.
const REGISTER_FLOAT_ESTABLISHED_DATE = "2026-08-26";
const REGISTER_FLOAT_STATE = "books/registerFloatState";

function registerFloatLines(amount) {
  amount = Financial.money(amount);
  return amount >= 0 ? [{code: "1005", debit: amount, credit: 0}, {code: "1000", debit: 0, credit: amount}] : [{code: "1000", debit: Financial.money(-amount), credit: 0}, {code: "1005", debit: 0, credit: Financial.money(-amount)}];
}
function registerFloatSources(control) {
  const sourceRef = financeText(control && control.source || "posSettings/fixedFloat", 160), sources = {};
  sources[firebaseSafeSourceKey(sourceRef, "register_float")] = true;
  return {sourceRef, sources};
}
function registerFloatControlEntry(amount, control) {
  const at = Date.parse(`${REGISTER_FLOAT_ESTABLISHED_DATE}T00:00:00+08:00`), {sourceRef, sources} = registerFloatSources(control);
  return {id: "register_float_control", date: REGISTER_FLOAT_ESTABLISHED_DATE, ref: "REGISTER-FLOAT", memo: "Register retained cash float · established 26 Aug 2026; total cash unchanged", lines: registerFloatLines(amount), source: "pos", sourceType: "registerFloat", sourceId: "fixedFloat", sourceRef, sources, createdAt: at, rebuiltAt: at, schemaVersion: 2};
}
function registerFloatChangeEntry(pending, control) {
  const before = Financial.money(pending.before), after = Financial.money(pending.after), at = Number(pending.at) || Date.now(), {sourceRef, sources} = registerFloatSources(control || {source: pending.source});
  return {id: `register_float_change_${pending.seq}`, date: BooksBridge.businessDate(at), ref: `REGISTER-FLOAT-${pending.seq}`, memo: `Register cash float changed from ${before.toFixed(2)} to ${after.toFixed(2)}; total cash unchanged`, lines: registerFloatLines(after - before), source: "pos", sourceType: "registerFloatChange", sourceId: financeText(pending.shiftId || "fixedFloat", 120), sourceRef, sources, floatBefore: before, floatAfter: after, createdAt: at, rebuiltAt: at, schemaVersion: 1};
}
function registerFloatEntryTotal(entry) {
  return Financial.money(((entry && entry.lines) || []).reduce((sum, line) => sum + (String(line && line.code) === "1005" ? Number(line.debit || 0) - Number(line.credit || 0) : 0), 0));
}

// First use after this release: adopt the existing standing entry's amount as the baseline.
// Nothing is posted here; the posted total simply starts where the books already stand.
async function registerFloatState(db, fallbackAmount, at) {
  const stateRef = db.ref(`/${REGISTER_FLOAT_STATE}`), current = (await stateRef.get()).val();
  if (current && current.schemaVersion === 1) return current;
  const legacy = (await db.ref("/books/journal/register_float_control").get()).val();
  const baselineAmount = legacy ? registerFloatEntryTotal(legacy) : Financial.money(Math.max(0, Number(fallbackAmount) || 0));
  const init = {postedTotal: baselineAmount, baselineAmount, baselineDate: financeText(legacy && legacy.date, 10), anchored: false, seq: 0, createdAt: at, updatedAt: at, schemaVersion: 1};
  const tx = await stateRef.transaction((cur) => (cur && cur.schemaVersion === 1 ? undefined : init), undefined, false);
  return tx.snapshot.val() || init;
}

// One-time move of the standing entry onto the established date. The amount is kept, so total
// cash is unchanged; only the 1000/1005 split for 26 Aug onward changes. A closed August period
// blocks it like any other posting until a manager reopens it, then the next Books sync completes it.
// Every month whose closing 1000/1005 split the re-date changes: 26 Aug through the month the
// standing entry sits in now. Any one of them closed blocks the move.
function registerFloatAnchorDates(currentDate) {
  const out = [], end = String(currentDate || REGISTER_FLOAT_ESTABLISHED_DATE).slice(0, 7);
  let [year, month] = REGISTER_FLOAT_ESTABLISHED_DATE.split("-").map(Number);
  for (let i = 0; i < 120; i++) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    out.push(i ? `${key}-01` : REGISTER_FLOAT_ESTABLISHED_DATE);
    if (key >= end) break;
    month++; if (month > 12) { month = 1; year++; }
  }
  return out;
}
async function anchorRegisterFloatBaseline(db, state, at) {
  if (!state || state.anchored) return state;
  const periods = {};
  let closed = "";
  for (const date of registerFloatAnchorDates(state.baselineDate)) { closed = await accountingPeriodClosedFor(db, date, periods); if (closed) break; }
  if (closed) {
    if (state.anchorBlockedPeriod !== closed) await db.ref(`/${REGISTER_FLOAT_STATE}`).update({anchorBlockedPeriod: closed, updatedAt: at});
    return Object.assign({}, state, {anchorBlockedPeriod: closed});
  }
  const baseline = Financial.money(state.baselineAmount), entry = baseline ? registerFloatControlEntry(baseline, {source: "posSettings/fixedFloat"}) : null;
  await db.ref().update({
    "books/journal/register_float_control": entry,
    [`${REGISTER_FLOAT_STATE}/anchored`]: true,
    [`${REGISTER_FLOAT_STATE}/baselineDate`]: REGISTER_FLOAT_ESTABLISHED_DATE,
    [`${REGISTER_FLOAT_STATE}/anchorBlockedPeriod`]: null,
    [`${REGISTER_FLOAT_STATE}/anchoredAt`]: at,
    [`${REGISTER_FLOAT_STATE}/updatedAt`]: at,
    [`operationalAudit/${at}_register_float_anchor`]: {action: "register_float_baseline_anchored", sourceType: "books", sourceId: "register_float_control", fromDate: state.baselineDate || null, toDate: REGISTER_FLOAT_ESTABLISHED_DATE, amount: baseline, journalId: "register_float_control", decidedBy: "Danilo, 19 Oct 2026", accounting: "Re-date the standing Dr 1005 / Cr 1000 float reclassification to the day the float was established; amount and total cash unchanged", ts: at, schemaVersion: 1},
  });
  return Object.assign({}, state, {anchored: true, anchoredNow: true, baselineDate: REGISTER_FLOAT_ESTABLISHED_DATE, anchorBlockedPeriod: null});
}

// A change claimed in the state node but not yet journalled (an interrupted run) is completed
// with the same key and content, so retries and concurrent runs cannot double-post it.
// The pending marker is cleared only while it still names this claim, so a slow run can never
// clear a newer claim another run has not journalled yet.
async function completeRegisterFloatPending(db, pending) {
  if (!pending || !pending.seq) return 0;
  const entry = registerFloatChangeEntry(pending), at = Number(pending.at) || Date.now();
  await db.ref().update({
    [`books/journal/${entry.id}`]: entry,
    [`operationalAudit/${at}_register_float_change_${pending.seq}`]: {action: financeText(pending.action || "register_float_changed", 40), sourceType: "registerFloat", sourceId: financeText(pending.shiftId || "fixedFloat", 120), before: entry.floatBefore, after: entry.floatAfter, journalId: entry.id, accounting: "Dated Dr/Cr 1005 vs 1000 adjustment for the float change only; total cash unchanged", ts: at, schemaVersion: 1},
  });
  await db.ref(`/${REGISTER_FLOAT_STATE}/pending`).transaction((cur) => (cur && Number(cur.seq) !== Number(pending.seq) ? undefined : null), undefined, false);
  return 1;
}

// Moves the posted float to the live float with one dated adjustment for the difference.
async function postRegisterFloatTarget(db, control, at, action) {
  const target = Financial.money(Math.max(0, Number(control && control.amount) || 0));
  let state = await registerFloatState(db, target, at);
  state = await anchorRegisterFloatBaseline(db, state, at);
  let written = (state && state.anchoredNow ? 1 : 0) + await completeRegisterFloatPending(db, state && state.pending);
  // Another run's unfinished claim is completed first, then this change is claimed again, so a
  // second change arriving moments later is never dropped.
  for (let attempt = 0; attempt < 3; attempt++) {
    let claim = null, blocking = null;
    const tx = await db.ref(`/${REGISTER_FLOAT_STATE}`).transaction((cur) => {
      claim = null; blocking = null;
      if (!cur) return cur;
      if (cur.pending) { blocking = cur.pending; return; }
      const before = Financial.money(cur.postedTotal);
      if (Math.abs(target - before) < 0.005) return;
      const seq = Math.trunc(Number(cur.seq) || 0) + 1;
      claim = {seq, before, after: target, at, action, source: financeText(control && control.source, 160), shiftId: financeText(control && control.shiftId, 120)};
      return Object.assign({}, cur, {postedTotal: target, seq, pending: claim, lastChangeAt: at, updatedAt: at});
    }, undefined, false);
    if (tx.committed && claim) return written + await completeRegisterFloatPending(db, claim);
    if (!blocking) return written;
    written += await completeRegisterFloatPending(db, blocking);
  }
  return written;
}

// Manual Books sync: anchor the baseline if still pending, finish any interrupted change, and
// converge the posted float to the live float. Returns the number of journal entries written.
// Triggers re-read the live float before posting, so a delayed or out-of-order event can never
// post a stale amount. The event only signals that the amount changed. Reached only on a change.
async function liveRegisterFloat(db) {
  const [settings, activeShift] = await Promise.all([readPosSettings(db, ["fixedFloat"]), db.ref("/posActiveShift").get()]);
  return resolveRegisterFloat(settings, activeShift.val() || {});
}

// Exception Center (auditFinancialControls): Books 1005 must equal the live float, and the
// 26 Aug 2026 start date must not sit waiting on a closed period. One small node and one
// bounded key-range read of the register float journal entries.
async function registerFloatControlIssues(db, floatControl) {
  const issues = [];
  const floatState=(/* download-ok: bounded one small register float state node */await db.ref("/books/registerFloatState").get()).val()||{},floatEntries=(await db.ref("/books/journal").orderByKey().startAt("register_float_").endAt("register_float_\uf8ff").get()).val()||{},floatBooks=Financial.money(Object.values(floatEntries).reduce((sum,entry)=>sum+((entry&&entry.lines)||[]).reduce((t,line)=>t+(String(line&&line.code)==="1005"?Number(line.debit||0)-Number(line.credit||0):0),0),0));
  if(floatState.anchorBlockedPeriod)issues.push({severity:"warning",kind:"register_float_anchor_blocked",source:"books/registerFloatState",sourceLabel:"Register Cash Float (Books 1005)",detail:`The float's 26 Aug 2026 start date is waiting because ${financeText(floatState.anchorBlockedPeriod,7)} is closed, so Balance Sheets from 26 Aug still show the float inside 1000 Cash in Register. Reopen that period, run Sync all Finance transactions, then close it again.`,amount:Financial.money(floatState.baselineAmount)});
  if(Math.abs(floatBooks-floatControl.amount)>.009)issues.push({severity:"critical",kind:"register_float_books_mismatch",source:"books/registerFloatState",sourceLabel:"Register Cash Float (Books 1005)",detail:`Books 1005 Register Cash Float holds ${floatBooks.toFixed(2)} but the live register float is ${floatControl.amount.toFixed(2)}. Run Sync all Finance transactions to post the dated difference.`,amount:Financial.money(floatControl.amount-floatBooks)});
  return issues;
}

function reconcileRegisterFloatPosting(db, control) {
  return postRegisterFloatTarget(db, control, Date.now(), "register_float_reconciled");
}

exports.syncRegisterCashFloat = onValueWritten(
  {ref: "/posSettings/fixedFloat", region: "asia-southeast1"},
  async (event) => {
    const db = getDatabase(), at = Date.now(), activeShift = (await db.ref("/posActiveShift").get()).val() || {};
    const before = resolveRegisterFloat({fixedFloat: event.data.before.val()}, activeShift), after = resolveRegisterFloat({fixedFloat: event.data.after.val()}, activeShift);
    if (Math.abs(before.amount - after.amount) < 0.005) return;
    await postRegisterFloatTarget(db, await liveRegisterFloat(db), at, "register_float_changed");
  },
);

// Active-shift float sync, run by onPosActiveShiftWritten (src/functions/30-orders.js).
// resolveRegisterFloat only reads retainedFloat/openingFloat from the shift and the same
// fixedFloat setting for both sides, so an unchanged shift float cannot change the amount and
// the settings read is skipped. A new shift with the same float changes nothing in the books.
function activeShiftFloatRaw(shift) {
  shift = shift || {};
  return Financial.money(shift.retainedFloat != null ? shift.retainedFloat : shift.openingFloat);
}
async function syncActiveRegisterCashFloat(db, beforeShift, afterShift, at) {
  if (Math.abs(activeShiftFloatRaw(beforeShift) - activeShiftFloatRaw(afterShift)) < 0.005) return;
  const settings = await readPosSettings(db, ["fixedFloat"]);
  const before = resolveRegisterFloat(settings, beforeShift), after = resolveRegisterFloat(settings, afterShift);
  if (Math.abs(before.amount - after.amount) < 0.005) return;
  await postRegisterFloatTarget(db, await liveRegisterFloat(db), at, "register_float_synced");
}

// Finance / Books owns cash-account maintenance. Opening changes are posted as
// append-only adjustments so later activity and the audit trail are preserved.
exports.manageCashAccount = onCall(
  {region: "asia-southeast1", enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["cashflow"]), data = request.data || {};
    if (financeText(data.action, 20) !== "upsert") throw new HttpsError("invalid-argument", "Unsupported cash-account action.");
    const id = financeKey(data.accountId, "Cash account"), commandId = financeKey(data.commandId, "Command ID"), name = financeText(data.name, 100), type = financeText(data.type, 20);
    if (!name || !["bank", "ewallet"].includes(type)) throw new HttpsError("invalid-argument", "Account name and a valid type are required.");
    const ref = db.ref(`/cfAccounts/${id}`), old = (await ref.get()).val() || {}, accounts=(await db.ref("/cfAccounts").get()).val()||{}, duplicateId=Object.keys(accounts).find((key)=>key!==id&&financeText(accounts[key]&&accounts[key].name,100).trim().toLowerCase()===name.trim().toLowerCase());if(duplicateId)throw new HttpsError("already-exists","A Finance cash account with this name already exists. Select the existing account instead of creating a duplicate.");const opening = Financial.money(data.opening), oldOpening = Financial.money(old.opening), date = financeDate(data.openingDate), occurredAt = Date.parse(`${date}T00:00:00+08:00`) || Date.now(), reference=financeText(data.reference,120), reason=financeText(data.reason,300);
    const feedMethods = Array.isArray(data.feedMethods) ? data.feedMethods.map((x) => financeText(x, 60)).filter(Boolean).slice(0, 20) : [];
    // The account number is the straight identity of a bank or wallet: GCash, G-Cash and G-cash are
    // one wallet, and only the digits say which account a customer paid. Stored as digits so the
    // customer-facing number can be matched to this account without depending on any label. A form
    // that does not carry the field keeps the recorded number instead of clearing it.
    const number = data.number === undefined || data.number === null || financeText(data.number, 40) === "" ? Financial.accountNumber(old.number) : Financial.accountNumber(data.number);
    if (number && (number.length < 6 || number.length > 24)) throw new HttpsError("invalid-argument", "An account number must be 6 to 24 digits.");
    // Every bank / e-wallet has its own Finance Books ledger account (Xero-style). A new account
    // gets the requested or next free code; an existing Asset code is linked only when it has
    // no balance of its own, so nothing is counted twice.
    if (Math.abs(Financial.money(opening - oldOpening)) >= 0.005 && (!reference || !reason)) throw new HttpsError("invalid-argument", "Opening-balance corrections require a supporting reference and reason.");
    const existing = Object.keys(old).length ? old : null, [chart, cashAccountMap, monthlyNet, monthlyMeta] = await Promise.all([
      ensureBooksChart(db), db.ref("/books/config/cashAccountMap").get().then((x) => x.val() || {}),
      /* download-ok: bounded monthly ledger totals (one row per month), read only when a bank account is created or linked */existing ? Promise.resolve({}) : db.ref("/books/monthlyNet").get().then((x) => x.val() || {}),
      existing ? Promise.resolve(true) : db.ref("/books/monthlyNetMeta").get().then((x) => x.exists()),
    ]);
    let link;
    try { link = BankLedgerLink.planCashAccountLink({accountId: id, existing, name, kind: type, requestedCode: financeText(data.booksCode, 4), accounts, configured: cashAccountMap, chart, monthlyNet, monthlyReady: monthlyMeta}); }
    catch (error) { if (error instanceof BankLedgerLink.LinkError) throw new HttpsError(error.status, error.message); throw error; }
    const now = Date.now();
    if (!existing) {
      const claim = await db.ref(`/books/config/cashAccountCodeClaims/${link.code}`).transaction((current) => !current || current.accountId === id || (!accounts[current.accountId] && now - Number(current.claimedAt || 0) > 120000) ? {accountId: id, claimedAt: current && current.accountId === id ? current.claimedAt : now} : undefined, undefined, false);
      if (!claim.committed) throw new HttpsError("already-exists", `Finance Books ${link.code} was just linked to another bank account. Refresh and try again.`);
    }
    const row = {name, type, number, opening, openingDate: date, feedMethods, booksCode: link.code, order: Number.isFinite(Number(old.order)) ? Number(old.order) : Object.keys(accounts).length, ts: old.ts || now, updatedAt: now, updatedBy: actor.uid};
    if (old.active === false) row.active = false;
    const writes = {[`cfAccounts/${id}`]: row, [`books/config/cashAccountMap/${id}`]: link.code}, delta = Financial.money(opening - oldOpening);
    if (link.createChartRow) writes[`booksChart/${link.code}`] = {code: link.code, name, type: "Asset", note: type === "ewallet" ? "E-wallet account" : "Bank account", active: true, system: false, sensitive: true, bankAccountId: id, createdAt: now, createdBy: actor.uid, updatedAt: now, updatedBy: actor.uid, schemaVersion: 1};
    else if (!existing) { writes[`booksChart/${link.code}/bankAccountId`] = id; writes[`booksChart/${link.code}/sensitive`] = true; writes[`booksChart/${link.code}/updatedAt`] = now; }
    if (link.renameChartRow) { writes[`booksChart/${link.code}/name`] = name; writes[`booksChart/${link.code}/updatedAt`] = now; }
    if (Math.abs(delta) >= 0.005) {
      if(!reference||!reason)throw new HttpsError("invalid-argument","Opening-balance corrections require a supporting reference and reason.");
      const value = Math.abs(delta), asset = `asset:cash_account:${id}`, lines = delta > 0 ? [Financial.line(asset, value, 0, "Opening cash adjustment"), Financial.line("equity:opening_balance", 0, value, "Opening cash adjustment")] : [Financial.line("equity:opening_balance", value, 0, "Opening cash adjustment"), Financial.line(asset, 0, value, "Opening cash adjustment")];
      const movementId = financeKey(`opening_adjust_${id}_${commandId}`, "Movement ID"), movement = Financial.movement("opening_balance_adjustment", "cashAccount", id, lines, {occurredAt, actorName: name,reference,reason,oldOpening,opening});
      writes[`financialMovements/${movementId}`] = financeRecord(movementId, movement, actor);
    }
    writes[`operationalAudit/${now}_cash_account_${id}`] = {action: existing ? "cash_account_upsert" : "bank_account_create", sourceType: "cashAccount", sourceId: id, booksCode: link.code, booksChartCreated: link.createChartRow, oldOpening, opening, adjustment:delta, openingDate: date, reference, reason, actorUid: actor.uid, actorRole: actor.role, ts: Date.now(), schemaVersion: 1};
    await db.ref().update(writes); return {accountId: id, booksCode: link.code, opening, adjustment: delta};
  },
);

// Seeded bank / e-wallet codes get their Cash Flow account here (Oct 2026): codes such as
// 1021 FoodPanda GCash Wallet come from the chart seed, never from "+ Add bank account", so no
// payment screen could select them. Idempotent: one fixed account id per code, the code claim
// blocks a parallel "+ Add bank account", and the row is created only when absent. Opening is
// zero and is only created when the code has no Books balance, so nothing is counted twice.
async function ensureSeededCashAccounts(db, chart, cashAccounts, configured, actor) {
  const accounts = Object.assign({}, cashAccounts || {}), created = [];
  if (!BankLedgerLink.cashLedgerCoverage({chart, accounts, configured}).orphanCodes.length) return {created, blocked: []};
  const [monthlyNet, monthlyReady] = await Promise.all([
    /* download-ok: bounded monthly ledger totals (one row per month), read only while a seeded bank code has no Cash Flow account */db.ref("/books/monthlyNet").get().then((x) => x.val() || {}),
    db.ref("/books/monthlyNetMeta").get().then((x) => x.exists()),
  ]);
  const plan = BankLedgerLink.plannedSeedCashAccounts({chart, accounts, configured, monthlyNet, monthlyReady});
  for (const row of plan.planned) try {
    const now = Date.now(), code = row.code, id = row.accountId, key = row.name.trim().toLowerCase();
    if (Object.keys(accounts).some((other) => String(accounts[other] && accounts[other].name || "").trim().toLowerCase() === key)) { plan.blocked.push({code, reason: `A Cash Flow account named ${row.name} already exists but does not post to Finance Books ${code}.`}); continue; }
    const claim = await db.ref(`/books/config/cashAccountCodeClaims/${code}`).transaction((current) => !current || current.accountId === id || (!accounts[current.accountId] && now - Number(current.claimedAt || 0) > 120000) ? {accountId: id, claimedAt: current && current.accountId === id ? current.claimedAt : now} : undefined, undefined, false);
    if (!claim.committed) { plan.blocked.push({code, reason: `Finance Books ${code} is being linked to another bank account. Refresh and try again.`}); continue; }
    const openingDate = BooksBridge.businessDate(row.openedAt || now), record = {name: row.name, type: row.type, number: "", opening: 0, openingDate, feedMethods: [], booksCode: code, order: Object.keys(accounts).length, ts: now, updatedAt: now, updatedBy: actor.uid, createdFrom: "books_chart_seed"};
    // The claim makes the code exclusive to this fixed id, so the account, its server-owned link, the
    // chart marker and the audit land in one atomic write (a crash cannot leave a half-linked account).
    // The audit key is fixed per code, so two Finance Books tabs opening at once record it once.
    if ((await db.ref(`/cfAccounts/${id}`).get()).exists()) continue;
    accounts[id] = record;
    await db.ref().update({[`cfAccounts/${id}`]: record, [`books/config/cashAccountMap/${id}`]: code, [`booksChart/${code}/bankAccountId`]: id, [`booksChart/${code}/sensitive`]: true, [`booksChart/${code}/updatedAt`]: now,
      [`operationalAudit/${Number(row.openedAt) || now}_cash_account_${id}`]: {action: "bank_account_create_from_chart_seed", sourceType: "cashAccount", sourceId: id, booksCode: code, booksChartCreated: false, oldOpening: 0, opening: 0, adjustment: 0, openingDate, reason: "Seeded bank / e-wallet Books code had no Cash Flow account", actorUid: actor.uid, actorRole: actor.role || "", ts: now, schemaVersion: 1}});
    created.push({code, accountId: id, name: row.name});
  } catch (error) { logger.error("seeded cash account not created", {code: row.code, error: String(error)}); plan.blocked.push({code: row.code, reason: "The Cash Flow account could not be created. Reopen Finance Books to retry."}); }
  return {created, blocked: plan.blocked};
}

// Platform (Grab/FoodPanda) order-number uniqueness. Every platform reference
// may be used ONCE. This trigger keeps an authoritative index the POS reads at
// entry to block a re-key, and records any duplicate that still slips through
// (offline/race) so nothing is silently double-counted in the receivable.
function platformRefKey(ref) {
  return String(ref || "").trim().toUpperCase().replace(/[.#$/\[\]\x00-\x1f\x7f]/g, "_");
}
const PLATFORM_CHANNELS = ["grabfood", "foodpanda"];
function platformOrderMatches(order, id, channel, key) {
  return !!order && String(order.channel || "").toLowerCase() === channel && platformRefKey(order.platformRef || order.id || id) === key;
}
async function readOrderRecord(db, orderId) {
  const id = String(orderId || "");
  if (!id || /[.#$/\[\]]/.test(id)) return null;
  const live = await db.ref(`/orders/${id}`).get();
  if (live.exists()) return {id, node: "orders", order: live.val() || {}};
  const archived = await db.ref(`/archivedOrders/${id}`).get();
  return archived.exists() ? {id, node: "archivedOrders", order: archived.val() || {}} : null;
}
// Platform-order lookups read the reference index and one order record. Only a
// missing or stale index entry (orders created before the index existed) falls
// back to that channel's orders through the `channel` index, never the whole
// order history, and the found order is then indexed so the next lookup is
// cheap. Before 16 Sep 2026 every lookup downloaded /orders + /archivedOrders
// (3.2 MB); a payout reconciliation session made 25 of them in 20 minutes.
async function findPlatformOrder(db, channels, ref, excludeOrderId) {
  const key = platformRefKey(ref), exclude = String(excludeOrderId || "");
  const wanted = (Array.isArray(channels) ? channels : [channels]).map((c) => String(c || "").toLowerCase()).filter((c) => PLATFORM_CHANNELS.includes(c));
  if (!key || !wanted.length) return null;
  for (const channel of wanted) {
    const entry = (await db.ref(`/platformRefIndex/${channel}/${key}`).get()).val();
    if (!entry || !entry.orderId || String(entry.orderId) === exclude) continue;
    const record = await readOrderRecord(db, entry.orderId);
    if (record && platformOrderMatches(record.order, record.id, channel, key)) return record;
  }
  for (const channel of wanted) {
    const [live, archived] = await Promise.all([
      db.ref("/orders").orderByChild("channel").equalTo(channel).get(),
      db.ref("/archivedOrders").orderByChild("channel").equalTo(channel).get(),
    ]);
    for (const [node, rows] of [["orders", live.val() || {}], ["archivedOrders", archived.val() || {}]]) {
      for (const id of Object.keys(rows)) {
        if (id === exclude || !platformOrderMatches(rows[id], id, channel, key)) continue;
        const order = rows[id];
        await db.ref(`/platformRefIndex/${channel}/${key}`).transaction((current) => current == null ? {orderId: id, ref: String(order.platformRef || id), at: Number(order.timestamp) || Date.now(), backfilledAt: Date.now()} : undefined, undefined, false);
        return {id, node, order};
      }
    }
  }
  return null;
}
async function existingPlatformOrder(db, channel, ref, excludeOrderId) {
  return findPlatformOrder(db, [channel], ref, excludeOrderId);
}

exports.indexPlatformOrderRef = onValueCreated(
  {ref: "/orders/{orderId}", region: "asia-southeast1"},
  async (event) => {
    const o = event.data.val();
    if (!o) return;
    const channel = String(o.channel || "").toLowerCase();
    if (channel !== "grabfood" && channel !== "foodpanda") return;
    const rawRef = o.platformRef || o.id;
    const key = platformRefKey(rawRef);
    if (!key) return;
    const orderId = event.params.orderId;
    const db = getDatabase();
    const idxRef = db.ref(`/platformRefIndex/${channel}/${key}`);
    const tx = await idxRef.transaction((cur) => {
      if (cur == null) return {orderId, ref: String(rawRef), at: Number(o.timestamp) || Date.now()};
      return; // occupied -> abort, keep the first order that claimed this ref
    });
    if (tx.committed) return; // we reserved it for this order (first use)
    const existing = tx.snapshot.val() || {};
    if (existing.orderId === orderId) return; // same order re-fired -> already ours
    // A different order already owns this reference -> duplicate. Do not hide it.
    await db.ref(`/platformRefDuplicates/${orderId}`).set({
      channel, ref: String(rawRef), key,
      duplicateOf: existing.orderId || "", orderId,
      total: Number(o.total) || 0, detectedAt: Date.now(),
    });
    await OrderRecords.mergeMetadataIntoAuthoritativeOrder(db, orderId, {dupPlatformRef:true});
    logger.warn("Duplicate platform reference", {channel, ref: String(rawRef), orderId, duplicateOf: existing.orderId});
  },
);

// ---------------------------------------------------------------------------
// Release 1C: customer-owned, server-priced online ordering.
// ---------------------------------------------------------------------------
