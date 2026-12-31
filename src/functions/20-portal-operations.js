// Release 6A: privacy-safe, bounded operational telemetry. Only aggregate
// counters and timings are stored; no order/customer/payment content is accepted.
const CLIENT_METRICS = new Set(["pos_boot", "pos_build", "cart_render", "charge_to_durable", "offline_flush", "realtime_order_arrival", "module_load", "live_ready"]);
function telemetryKey(value) {return String(value || "").toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 50);}
exports.recordClientTelemetry = onCall(
  {region: ORDER_REGION, enforceAppCheck: false},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalUser(db, request), data = request.data || {}, raw = Array.isArray(data.events) ? data.events.slice(0, 20) : [];
    if (!raw.length) return {accepted: 0};
    const day = financeDateFromTimestamp(Date.now()), build = telemetryKey(data.build).slice(0, 24) || "unknown";
    const accepted = raw.map((event) => {
      const type = event && event.type === "error" ? "error" : "metric", name = telemetryKey(event && event.name);
      if (type === "metric" && !CLIENT_METRICS.has(name)) return null;
      if (type === "error" && !/^(js_[a-z0-9_-]+|unhandled_promise|proof_access)$/.test(name)) return null;
      return {type, name, duration: Math.max(0, Math.min(120000, Math.round(Number(event.duration) || 0))), ok: event.ok !== false};
    }).filter(Boolean);
    if (!accepted.length) return {accepted: 0};
    await db.ref(`/clientTelemetryDaily/${day}`).transaction((current) => {
      const row = current && typeof current === "object" ? current : {metrics: {}, errors: {}, builds: {}, updatedAt: 0};
      row.metrics = row.metrics || {}; row.errors = row.errors || {}; row.builds = row.builds || {};
      accepted.forEach((event) => {if (event.type === "metric") {const m = row.metrics[event.name] || {count: 0, totalMs: 0, maxMs: 0, failed: 0};m.count = Math.min(1000000, Number(m.count || 0) + 1);m.totalMs = Math.min(1000000000, Number(m.totalMs || 0) + event.duration);m.maxMs = Math.max(Number(m.maxMs || 0), event.duration);if (!event.ok) m.failed = Math.min(1000000, Number(m.failed || 0) + 1);row.metrics[event.name] = m;} else row.errors[event.name] = Math.min(1000000, Number(row.errors[event.name] || 0) + 1);});
      row.builds[build] = Math.min(1000000, Number(row.builds[build] || 0) + accepted.length);row.updatedAt = Date.now();row.lastRole = actor.role;return row;
    });
    return {accepted: accepted.length};
  },
);

// Release 7B: bounded, sanitized, management-only operational exception scan.
const OPERATIONAL_EXCEPTION_LOCK_MS = 60 * 1000;
const OPERATIONAL_EXCEPTION_CACHE_PATH = "/systemHealth/operationalExceptions/current";
const OPERATIONAL_EXCEPTION_LOCK_PATH = "/systemHealth/operationalExceptions/lock";

function cachedOperationalResult(row) {
  const result = row && row.result;
  if (!result || typeof result !== "object") return null;
  const exceptions = result.exceptions || [];
  const visible = exceptions.filter(item => item.category !== "payment_reference_reused");
  const removed = exceptions.length - visible.length;
  if (!removed) return result;
  const counts = result.counts;
  return {...result, exceptions: visible, counts: {...counts, warning: counts.warning - removed, total: counts.total - removed}};
}
function emptyOperationalResult() {return {generatedAt: 0, scanned: {activeOrders: 0, recentOrders: 0, offlineSyncs: 0, custodyRecords: 0}, counts: {critical: 0, warning: 0, total: 0}, exceptions: [], manualOnly: true};}
async function pauseOperationalCache(ms) {await new Promise((resolve) => setTimeout(resolve, ms));}

async function getCachedOperationalExceptions(db, now = Date.now(), force = false, automatic = false, minScannedAt = 0) {
  const cacheRef = db.ref(OPERATIONAL_EXCEPTION_CACHE_PATH), lockRef = db.ref(OPERATIONAL_EXCEPTION_LOCK_PATH), requestStartedAt = Date.now();
  let cached = (await cacheRef.get()).val() || {};
  if (!force) return cachedOperationalResult(cached) || emptyOperationalResult();
  if (automatic && Number(cached.scannedAt) >= minScannedAt && cachedOperationalResult(cached)) return cachedOperationalResult(cached);
  const owner = `scan_${requestStartedAt}_${Math.random().toString(36).slice(2)}`;
  const claim = await lockRef.transaction((current) => {
    if (current && Number(current.expiresAt) > Date.now()) return;
    return {owner, acquiredAt: Date.now(), expiresAt: Date.now() + OPERATIONAL_EXCEPTION_LOCK_MS};
  }, undefined, false);
  if (!claim.committed || !claim.snapshot.val() || claim.snapshot.val().owner !== owner) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await pauseOperationalCache(100);
      cached = (await cacheRef.get()).val() || {};
      if (Number(cached.scannedAt) >= requestStartedAt) return cachedOperationalResult(cached);
    }
    if (cachedOperationalResult(cached) && !automatic) return cachedOperationalResult(cached);
    throw new HttpsError("unavailable", "The shared operational health scan is still running. Try again shortly.");
  }
  try {
    cached = (await cacheRef.get()).val() || {};
    if (Number(cached.scannedAt) >= requestStartedAt || (automatic && Number(cached.scannedAt) >= minScannedAt && cachedOperationalResult(cached))) return cachedOperationalResult(cached);
    const result = await scanOperationalExceptions(db, now, automatic);
    await cacheRef.set({scannedAt: Date.now(), result, schemaVersion: 1});
    return result;
  } finally {
    await lockRef.transaction((current) => current && current.owner === owner ? null : current, undefined, false);
  }
}

// 60s matches the scan lock: a forced scan may now spend up to
// DeadLetterResolution.REPAIR_TIME_BUDGET_MS rebuilding dead-lettered replicas.
exports.getOperationalExceptions = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalUser(db, request);
    if (!["owner", "superadmin", "admin", "manager"].includes(actor.role)) throw new HttpsError("permission-denied", "Operational exceptions are restricted to management accounts.");
    const data = request.data || {};
    // Admin tabs opened before build 495 still poll this every minute, all day, and never
    // reload. Current clients send cached:true; a request with neither flag gets the empty
    // manual-only answer without downloading the saved scan, so a saved scan cannot turn
    // those stale tabs into a steady download again.
    if (data.force !== true && data.cached !== true) return Object.assign(emptyOperationalResult(), {staleClient: true});
    return getCachedOperationalExceptions(db, Date.now(), data.force === true);
  },
);

async function scanOperationalExceptions(db, now, automatic = false) {
    const days = [];for (let offset = 0; offset < 7; offset++) days.push(financeDateFromTimestamp(now - offset * 86400000));
    const [activeSnap, ordersSnap, offlineSnap, custodySnap, inventoryMovementSnap, booksMonthlyNetSnap, booksMonthlyNetMetaSnap, posSettingsSnap, cfAccountsSnap, paymentSettingsSnap, deadLetterSnap, posSyncAlertSnap, pendingHandoverSnap, uncostedSnap, closeFollowUpSnap, stockEntries, inventorySnap, aiHealthTodaySnap, aiHealthYesterdaySnap, booksChartSnap, cashAccountMapSnap, activeDrawerSnap, posTotalCheckSnap, posInvoiceVoidedSnap, ...telemetrySnaps] = await Promise.all([db.ref("/activeOrders").limitToLast(250).get(),db.ref("/orders").limitToLast(100).get(),db.ref("/offlinePosSync").orderByChild("updatedAt").limitToLast(100).get(),db.ref("/cashCustody").orderByChild("closedAt").limitToLast(100).get(),db.ref("/inventoryMovements").orderByChild("occurredAt").limitToLast(500).get(),db.ref("/books/monthlyNet").get(),db.ref("/books/monthlyNetMeta").get(),db.ref("/posSettings/payMethods").get(),db.ref("/cfAccounts").get(),db.ref("/payment").get(),db.ref(`/${RetryGuard.DEAD_LETTER_ROOT}`).orderByChild("abandonedAt").startAt(now - OperationalExceptions.DEAD_LETTER_WINDOW_MS).limitToLast(50).get(),db.ref("/posSyncAlerts").orderByChild("state").equalTo("open").limitToLast(100).get(),db.ref("/pendingShiftHandovers").orderByChild("at").limitToFirst(50).get(),db.ref("/uncostedSales").orderByChild("status").equalTo("open").limitToFirst(200).get(),db.ref("/shiftCloseFollowUps").orderByChild("state").equalTo("open").limitToFirst(50).get(),unfinishedStockEntries(db, now),/* download-ok: catalog stock item list (about 55 KB), read with the monthly totals it is compared with */db.ref("/inventory").get(),db.ref(`/accazaAiProviderHealth/${days[0]}`).get(),db.ref(`/accazaAiProviderHealth/${days[1]}`).get(),/* download-ok: bounded chart of accounts (about 90 rows) for the bank-account coverage check */db.ref("/booksChart").get(),db.ref("/books/config/cashAccountMap").get(),db.ref("/posActiveShift/drawer").get(),db.ref("/posTotalChecks").orderByChild("at").startAt(now - OperationalExceptions.TOTAL_CHECK_WINDOW_MS).limitToLast(50).get(),db.ref("/posInvoiceVoided").orderByChild("at").startAt(now - OperationalExceptions.TOTAL_CHECK_WINDOW_MS).limitToLast(50).get(),...days.map((day) => db.ref(`/clientTelemetryDaily/${day}`).get())]);
    let booksMonthlyNet = booksMonthlyNetSnap.val() || {};
    if (!booksMonthlyNetMetaSnap.exists()) {if (automatic) throw new Error("Automatic operational scan requires the monthly Books summary; run a manual health check to rebuild it.");booksMonthlyNet = await rebuildBooksMonthlyNet(db, (/* download-ok: fallback monthly totals have never been built */await db.ref("/books/journal").get()).val() || {});}
    const orders = ordersSnap.val() || {},orderIds=Object.keys(orders).slice(0,100),financialPairs=await Promise.all(orderIds.map(async(id)=>{const snap=await db.ref(`/financialMovements/sale_${id}`).get();return[id,snap.exists()?snap.val():null];}));
    const financialMovements = {},inventoryMovementEvidence={};financialPairs.forEach(([id, value]) => {if (value) financialMovements[`sale_${id}`] = value;});Object.values(inventoryMovementSnap.val()||{}).forEach(m=>{if(m&&m.sourceType==="order"&&m.sourceId)inventoryMovementEvidence[m.sourceId]=true;});const telemetry = {};days.forEach((day, i) => {telemetry[day] = telemetrySnaps[i].val() || {};});
    const deadLetters = deadLetterSnap.val() || {};
    await repairHistoricalReplicaDeadLetters(db, deadLetters, now);
    await verifyOpenDeadLetters(db, deadLetters, now);
    const paymentQueueSnap = /* download-ok: bounded complete open control subledger; truncation could falsely reconcile 1060 */await db.ref("/paymentVerificationQueue").get();
    const accountingPeriodsSnap = await db.ref("/accountingPeriods").orderByChild("updatedAt").limitToLast(120).get();
    return OperationalExceptions.buildOperationalExceptions({paymentVerificationQueue: paymentQueueSnap.val() || {}, accountingPeriods: accountingPeriodsSnap.val() || {}, activeOrders: activeSnap.val() || {}, orders, offlinePosSync: offlineSnap.val() || {}, cashCustody: custodySnap.val() || {}, financialMovements,inventoryMovementEvidence, telemetry, booksMonthlyNet, payMethods: posSettingsSnap.val() || [], cfAccounts: cfAccountsSnap.val() || {}, booksChart: booksChartSnap.val() || {}, cashAccountMap: cashAccountMapSnap.val() || {}, paymentSettings: paymentSettingsSnap.val() || {}, deadLetters, posSyncAlerts: posSyncAlertSnap.val() || {}, pendingShiftHandovers: pendingHandoverSnap.val() || {}, uncostedSales: uncostedSnap.val() || {}, shiftCloseFollowUps: closeFollowUpSnap.val() || {}, stockEntryQueue: stockEntries, inventory: inventorySnap.val() || {}, stockBooks: BooksBridge.inventoryReconciliationSnapshot(inventorySnap.val() || {}, Object.fromEntries(Object.entries(booksMonthlyNet).map(([month, net]) => [month, {net}]))), activeShiftDrawer: activeDrawerSnap.val() || {}, eventDrawers: await eventDrawers(db), posTotalChecks: posTotalCheckSnap.val() || {}, posInvoiceVoided: posInvoiceVoidedSnap.val() || {}, aiProviderHealth: {[days[0]]: aiHealthTodaySnap.val(), [days[1]]: aiHealthYesterdaySnap.val()}}, now);
}


// Background-task dead letters close only on evidence (25 Sep 2026). The health scan
// closes one when its linked record proves the work is now complete; a manager can
// close one with a written note, but never while its linked record is still incomplete.
// See functions/lib/dead-letter-resolution.js.
async function readDeadLetterProbe(db, row) {
  const target = DeadLetterResolution.probeFor(row);
  if (!target) return null;
  const read = async (root) => {
    const values = await Promise.all(target.probe.fields.map((field) => db.ref(`/${root}/${target.id}/${field}`).get().then((snap) => snap.val())));
    const out = {};target.probe.fields.forEach((field, i) => {out[field] = values[i];});
    return out;
  };
  const live = await read("orders");
  return {live, archived: Object.keys(live).some((key) => live[key] !== null) ? null : await read("archivedOrders")};
}

async function closeDeadLetter(db, id, fields, actor, details) {
  // Cold cache: the first pass sees null; returning null makes the server hand back the real record.
  const result = await db.ref(`/${RetryGuard.DEAD_LETTER_ROOT}/${id}`).transaction((current) => current === null ? null : DeadLetterResolution.closeIfOpen(current, fields), undefined, false);
  const after = result.snapshot && result.snapshot.val();
  if (!result.committed || !after || after.status !== "resolved" || Number(after.resolvedAt) !== Number(fields.resolvedAt) || after.resolvedBy !== fields.resolvedBy) return false;
  const at = Number(fields.resolvedAt) || Date.now();
  await db.ref(`/operationalAudit/${at}_dead_letter_${id}`).set(operationalAuditRecord(fields.resolution === "manual" ? "resolve_background_failure" : "verify_background_failure", "functionDeadLetter", id, actor, details));
  return true;
}

async function verifyOpenDeadLetters(db, deadLetters, now) {
  const windowMs = OperationalExceptions.DEAD_LETTER_WINDOW_MS;
  const candidates = Object.keys(deadLetters || {}).filter((id) => {
    const row = deadLetters[id] || {}, at = Number(row.abandonedAt || 0);
    return row.status === "open" && at && now - at <= windowMs && DeadLetterResolution.probeFor(row);
  }).slice(0, DeadLetterResolution.MAX_VERIFY_PER_SCAN);
  await Promise.all(candidates.map(async (id) => {
    const row = deadLetters[id];
    try {
      const check = DeadLetterResolution.evaluate(row, await readDeadLetterProbe(db, row));
      if (check.state !== "complete") return;
      const fields = DeadLetterResolution.resolutionFields({method: "verified", note: check.text, evidence: {recordId: check.recordId, state: check.state, checkedAt: now}, now});
      if (await closeDeadLetter(db, id, fields, {uid: "server", role: "server"}, {function: row.function, recordId: check.recordId, note: check.text})) deadLetters[id] = Object.assign({}, row, fields);
    } catch (error) {
      // A failed check leaves the card open; it never breaks the health scan.
      logger.warn("Dead letter verification skipped", {deadLetter: id, error: String(error && error.message || error)});
    }
  }));
}

// Historical replica dead letters repair themselves (Oct 2026); see
// DeadLetterResolution.REPLICA_REPAIRS. Orders run one at a time so the repair can
// never contend with itself on the shared monthly summary, within a per-scan order
// and time budget. A failed repair leaves its cards open for the next scan.
async function repairHistoricalReplicaDeadLetters(db, deadLetters, now) {
  const queue = DeadLetterResolution.replicaRepairQueue(deadLetters, now, OperationalExceptions.DEAD_LETTER_WINDOW_MS).slice(0, DeadLetterResolution.MAX_REPAIR_PER_SCAN);
  if (!queue.length) return;
  const firestore = getFirestore(), started = Date.now();
  for (const group of queue) {
    if (Date.now() - started > DeadLetterResolution.REPAIR_TIME_BUDGET_MS) break;
    try {
      const result = await syncHistoricalReplicaFromSource(db, firestore, group.orderId);
      if (!result.closable) continue;
      const at = Date.now(), text = DeadLetterResolution.replicaRepairText(group.orderId, result);
      const fields = DeadLetterResolution.resolutionFields({method: "verified", note: text, evidence: {recordId: group.orderId, state: result.state, evidenceVerified: result.verified === true, issues: result.issues || [], letters: group.ids.length, checkedAt: at}, now: at});
      for (const id of group.ids) {
        if (await closeDeadLetter(db, id, fields, {uid: "server", role: "server"}, {function: deadLetters[id].function, recordId: group.orderId, note: text})) deadLetters[id] = Object.assign({}, deadLetters[id], fields);
      }
    } catch (error) {
      logger.warn("Historical replica repair skipped", {orderId: group.orderId, error: String(error && error.message || error)});
    }
  }
}

async function dropFromCachedOperationalScan(db, id) {
  await db.ref(OPERATIONAL_EXCEPTION_CACHE_PATH).transaction((current) => {
    if (!current || !current.result) return current;
    const result = DeadLetterResolution.withoutException(current.result, id);
    return result === current.result ? undefined : Object.assign({}, current, {result});
  }, undefined, false);
}

exports.resolveBackgroundFailure = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalUser(db, request);
    if (!["owner", "superadmin", "admin", "manager"].includes(actor.role)) throw new HttpsError("permission-denied", "Only management accounts can close a background failure.");
    const data = request.data || {}, id = String(data.deadLetterId || "");
    if (!/^[a-f0-9]{40}$/.test(id)) throw new HttpsError("invalid-argument", "Background failure ID is invalid.");
    const note = DeadLetterResolution.cleanNote(data.note);
    if (!note.ok) throw new HttpsError("invalid-argument", note.message);
    const row = (await db.ref(`/${RetryGuard.DEAD_LETTER_ROOT}/${id}`).get()).val();
    if (!row) throw new HttpsError("not-found", "This background failure no longer exists.");
    if (row.status !== "open") {await dropFromCachedOperationalScan(db, id);return {deadLetterId: id, duplicate: true, resolution: row.resolution || null};}
    // A replica task is repaired before it may be closed, so a click can never hide
    // sales missing from Sales History. A sale that is still live closes itself once it
    // is archived. Only an order that exists nowhere may be closed on a manager's note.
    const replica = DeadLetterResolution.replicaRepairFor(row);
    let check;
    if (replica) {
      let result;
      try { result = await syncHistoricalReplicaFromSource(db, getFirestore(), replica.id); } catch (error) {
        throw new HttpsError("unavailable", `The sales-history copy of order ${replica.id} could not be rebuilt yet (${String(error && error.message || error).slice(0, 120)}). Try again in a minute; nothing needs to be re-entered.`);
      }
      if (result.state === "not_archived") throw new HttpsError("failed-precondition", `Order ${replica.id} is still a live order. Its sales-history copy is made when it is archived, and this card closes itself at the next health check after that.`);
      check = {state: result.state, recordId: replica.id};
    } else check = DeadLetterResolution.evaluate(row, await readDeadLetterProbe(db, row));
    if (check.state === "incomplete") throw new HttpsError("failed-precondition", check.text);
    const now = Date.now(), fields = DeadLetterResolution.resolutionFields({method: "manual", note: note.text, actor, evidence: {recordId: check.recordId || null, state: check.state, checkedAt: now}, now});
    const closed = await closeDeadLetter(db, id, fields, actor, {function: row.function, recordId: check.recordId || null, check: check.state, note: note.text});
    await dropFromCachedOperationalScan(db, id);
    return {deadLetterId: id, duplicate: !closed, check: check.state};
  },
);

// Phase 16: bounded, read-only production certification snapshot. It does not
// certify the release or mutate operational, inventory, or accounting data.
exports.getProductionCertification = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db=getDatabase(),actor=await requirePortalUser(db,request);if(!["owner","superadmin","admin","manager"].includes(actor.role))throw new HttpsError("permission-denied","Production certification is restricted to management accounts.");
    const now=Date.now(),today=financeDateFromTimestamp(now),yesterday=financeDateFromTimestamp(now-86400000),[backup,todayTelemetry,yesterdayTelemetry,incidents,admins,permissions,todayClose,yesterdayClose,operational]=await Promise.all([db.ref("/systemHealth/backups/latest").get(),db.ref(`/clientTelemetryDaily/${today}`).get(),db.ref(`/clientTelemetryDaily/${yesterday}`).get(),db.ref("/incidents").orderByChild("createdAt").limitToLast(100).get(),db.ref("/admins").get(),db.ref("/adminPerms").get(),db.ref(`/financialCloseIndex/${today}`).get(),db.ref(`/financialCloseIndex/${yesterday}`).get(),getCachedOperationalExceptions(db,now)]),backupValue=backup.val()||{},health=ProductionHealth.evaluate({backup:backupValue,telemetry:[todayTelemetry.val()||{},yesterdayTelemetry.val()||{}],operational},now);
    return ReleaseCertification.evaluate({backup:backupValue,health,incidents:incidents.val()||{},admins:admins.val()||{},permissions:permissions.val()||{},closeIndexes:[todayClose.val()||{},yesterdayClose.val()||{}],operational},now);
  },
);

// Phase 17: bounded, read-only production validation. It returns counts and
// control states only; no customer, payment, reservation, review, inventory,
// subledger, Finance, or Books content is returned or changed.
exports.getProductionValidation = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db=getDatabase(),actor=await requirePortalUser(db,request);if(!["owner","superadmin","admin","manager"].includes(actor.role))throw new HttpsError("permission-denied","Production validation is restricted to management accounts.");
    const now=Date.now(),today=financeDateFromTimestamp(now),yesterday=financeDateFromTimestamp(now-86400000);
    const [menu,categories,publicStatus,calendar,reviews,payment,orders,backup,todayTelemetry,yesterdayTelemetry,incidents,admins,permissions,todayClose,yesterdayClose,movements,audits,approvals,operational]=await Promise.all([
      /* download-ok: bounded validation of the published menu catalog and live order status, opened on demand from System Health */db.ref("/menuItems").get(),db.ref("/categories").get(),db.ref("/publicOrderStatus").get(),db.ref("/calBlocks").get(),shallowDatabaseKeys(db,"reviews"),db.ref("/payment").get(),
      db.ref("/orders").limitToLast(25).get(),db.ref("/systemHealth/backups/latest").get(),db.ref(`/clientTelemetryDaily/${today}`).get(),db.ref(`/clientTelemetryDaily/${yesterday}`).get(),
      db.ref("/incidents").orderByChild("createdAt").limitToLast(100).get(),db.ref("/admins").get(),db.ref("/adminPerms").get(),db.ref(`/financialCloseIndex/${today}`).get(),db.ref(`/financialCloseIndex/${yesterday}`).get(),db.ref("/financialMovements").limitToLast(100).get(),db.ref("/operationalAudit").limitToLast(100).get(),db.ref("/financialApprovals").limitToLast(100).get(),getCachedOperationalExceptions(db,now)
    ]);
    const backupValue=backup.val()||{},health=ProductionHealth.evaluate({backup:backupValue,telemetry:[todayTelemetry.val()||{},yesterdayTelemetry.val()||{}],operational},now),certification=ReleaseCertification.evaluate({backup:backupValue,health,incidents:incidents.val()||{},admins:admins.val()||{},permissions:permissions.val()||{},closeIndexes:[todayClose.val()||{},yesterdayClose.val()||{}],operational},now);
    const validation=ProductionValidation.evaluate({menuItems:menu.val()||{},categories:categories.val()||{},publicOrderStatus:publicStatus.val()||{},calendarReadable:true,calendarBlockCount:calendar.numChildren(),reviewsReadable:true,reviewCount:reviews.length,payment:payment.val()||{},orders:orders.val()||{},certification},now);validation.assurance=AssuranceControls.evaluate({movements:movements.val()||{},audits:audits.val()||{},approvals:approvals.val()||{},admins:admins.val()||{},permissions:permissions.val()||{}});return validation;
  },
);

// Future orders recover against an immutable server plan captured before the
// first stock write. Legacy orders predate that safeguard, so their existing
// immutable movement evidence is sealed without guessing from today's recipe.
exports.repairOrderInventoryMarker = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db=getDatabase(),actor=await requirePortalPermission(db,request,["inventory"]),orderId=financeKey((request.data||{}).orderId,"Order ID"),order=(await db.ref(`/orders/${orderId}`).get()).val();
    if(!order||!["Completed","Received"].includes(order.status)||order.voided===true)throw new HttpsError("failed-precondition","Only a completed, non-voided order can restore inventory confirmation.");
    if(order.inventoryDeducted===true&&order.inventoryLedgerVersion===1)return{orderId,duplicate:true,items:Object.keys(order.inventoryUsage||{}).length};
    const [planSnap,movementSnap,invSnap,settingsSnap]=/* download-ok: manual inventory marker repair for one order */await Promise.all([db.ref(`/orderInventoryPlans/${orderId}`).get(),db.ref("/inventoryMovements").orderByKey().startAt(`sale_${orderId}_`).endAt(`sale_${orderId}_\uf8ff`).get(),db.ref("/inventory").get(),db.ref("/posSettings").get()]),movements=movementSnap.val()||{},actualIds=Object.keys(movements).sort(),repairedAt=Date.now();
    // A sale whose every line was sold without a recipe has a valid empty plan and no movements:
    // finishing it confirms the sale and flags its lines instead of refusing (24 Sep 2026).
    if(!actualIds.length&&planSnap.exists()&&UncostedSales.validPlan(planSnap.val())&&!Object.keys(UncostedSales.planUsage(planSnap.val())).length){const done=await finalizeOrderInventory(db,orderId,order);return{orderId,items:0,uncosted:done.uncosted,emptyPlan:true};}
    if(!actualIds.length)throw new HttpsError("failed-precondition","No order-linked inventory movements exist. No stock was changed.");
    actualIds.forEach(movementId=>{const movement=movements[movementId]||{},itemId=String(movement.itemId||"");if(!itemId||movementId!==`sale_${orderId}_${itemId}`||movement.sourceType!=="order"||movement.sourceId!==orderId||movement.type!=="sale_usage"||!(Number(movement.qty)<0))throw new HttpsError("failed-precondition",`Inventory evidence is invalid for ${itemId||movementId}. No stock was changed.`);});
    let plan=planSnap.val(),legacy=!plan;if(legacy){const usage={},lines=actualIds.map(id=>{const m=movements[id],quantity=qty6(-Number(m.qty)),cost=Math.abs(Number(m.totalCost)||quantity*Number(m.unitCost||0));usage[m.itemId]=quantity;return{itemKey:"legacy-order",itemName:String(m.itemName||m.itemId),size:"",orderQty:1,source:"historical-movement-evidence",ingredientId:m.itemId,ingredientName:String(m.itemName||m.itemId),quantityPerServing:quantity,totalQuantity:quantity,stockUnit:String(m.unit||"unit"),unitCost:qty6(m.unitCost),totalCost:qty6(cost),costSource:"recorded-inventory-movement",costEffectiveAt:Number(m.createdAt||m.occurredAt||0)};}),totalCost=Financial.money(lines.reduce((sum,line)=>sum+Number(line.totalCost||0),0));plan=buildOrderInventoryPlan({engineVersion:"movement-evidence-v1",usage,lines,totalCost,cogsCovered:lines.every(line=>line.unitCost>0),warnings:[{code:"LEGACY_PLAN_SEALED",message:"Original recipe snapshot was unavailable; immutable posted movements were retained without using the current recipe."}]},invSnap.val()||{},settingsSnap.val()||{},repairedAt);await db.ref(`/orderInventoryPlans/${orderId}`).transaction(current=>current||plan,undefined,false);}
    const usage=positiveOrderInventoryUsage(plan.usage),expectedIds=Object.keys(usage).sort();if(!expectedIds.length)throw new HttpsError("failed-precondition","The immutable inventory plan is empty.");
    actualIds.forEach(movementId=>{const movement=movements[movementId],itemId=movement.itemId,expected=-qty6(usage[itemId]);if(!expectedIds.includes(itemId)||Math.abs(Number(movement.qty)-expected)>.000001)throw new HttpsError("failed-precondition",`Inventory evidence conflicts with the immutable sale-time plan for ${itemId}. No stock was changed.`);});
    const missingIds=legacy?[]:expectedIds.filter(itemId=>!movements[`sale_${orderId}_${itemId}`]);for(const itemId of missingIds)await applyInventoryMovement(db,{movementId:`sale_${orderId}_${itemId}`,itemId,type:"sale_usage",qty:-qty6(usage[itemId]),sourceType:"order",sourceId:orderId,sourceLine:itemId,note:`Complete interrupted ingredient usage for order ${orderId}`,occurredAt:Number(order.completedAt||order.receivedAt||order.timestamp||Date.now()),actorName:actor.role},{uid:actor.uid,role:actor.role});
    const verifiedSnap=await db.ref("/inventoryMovements").orderByKey().startAt(`sale_${orderId}_`).endAt(`sale_${orderId}_\uf8ff`).get(),verifiedMovements=verifiedSnap.val()||{},verifiedIds=Object.keys(verifiedMovements).sort();if(verifiedIds.length!==expectedIds.length)throw new HttpsError("internal","Inventory completion did not produce the immutable movement set.");const movementTimes=verifiedIds.map(id=>Number(verifiedMovements[id].createdAt||verifiedMovements[id].occurredAt||0)).filter(Boolean),metadata={inventoryDeducted:true,inventoryUsage:usage,inventoryDeductedAt:movementTimes.length?Math.max(...movementTimes):repairedAt,cogsSnapshot:plan.totalCost,cogsCategorySnapshot:plan.categorySnapshot||{},cogsCategorySnapshotVersion:1,cogsAccountSnapshot:plan.accountSnapshot||{},cogsAccountSnapshotVersion:1,cogsCovered:plan.cogsCovered,cogsDetail:{engineVersion:plan.engineVersion,computedAt:plan.capturedAt,totalCost:plan.totalCost,lines:plan.lines||[],warnings:plan.warnings||[]},costingEngineVersion:plan.engineVersion,deductedBy:legacy?"server-legacy-movement-seal":missingIds.length?"server-partial-finalization-repair":"server-marker-repair",inventoryLedgerVersion:1,inventoryMarkerRepairedAt:repairedAt};const target=await OrderRecords.mergeMetadataIntoAuthoritativeOrder(db,orderId,metadata);await db.ref(`operationalAudit/${repairedAt}_inventory_marker_${orderId}`).set(operationalAuditRecord("repair_order_inventory_marker","order",orderId,actor,{items:expectedIds.length,cogs:plan.totalCost,movementIds:verifiedIds,completedMovementIds:missingIds.map(itemId=>`sale_${orderId}_${itemId}`),legacyMovementEvidenceSealed:legacy,targetNode:target.node,accounting:legacy?"Sealed the order's existing immutable stock movements and COGS evidence; the current editable recipe was not used and no stock changed.":missingIds.length?"Completed only movements missing from the immutable sale-time plan; COGS posts once through the order source link.":"Restored confirmation metadata from the immutable sale-time plan; no stock changed."}));return{orderId,duplicate:false,items:expectedIds.length,completed:missingIds.length,legacyEvidenceSealed:legacy,cogs:plan.totalCost,targetNode:target.node};
  },
);

// Release 7A: portal order-status changes are authenticated, transition-
// validated, idempotent server commands. Customer receipt remains a separate
// UID-owned command and offline POS creation remains syncOfflinePosSale.
exports.updateOrderStatus = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase();
    const actor = await requirePortalPermission(db, request, ["orders", "pos"]);
    return OrderStatus.updateOrderStatusCommand({
      db, actor, data: request.data || {}, activeOrderProjection, shouldProjectOrder,
      error: (code, message) => new HttpsError(code, message),
    });
  },
);

// A website order becomes a POS-channel order only after staff verifies its
// payment and accepts it into the currently open shift.
exports.acceptOnlineOrder = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["orders", "pos"]);
    const orderId = String(request.data && request.data.orderId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(orderId)) throw new HttpsError("invalid-argument", "Order ID is invalid.");
    const [shiftSnap, orderSnap] = await Promise.all([db.ref("/posActiveShift").get(), db.ref(`/orders/${orderId}`).get()]);
    const shift = shiftSnap.val() || null, order = orderSnap.val() || null;
    if (!shift || !shift.id || shift.status === "closed") throw new HttpsError("failed-precondition", "Open a POS shift before accepting online orders.");
    if (!order) throw new HttpsError("not-found", "Online order not found.");
    if (order.source !== "online" && order.channel !== "online") throw new HttpsError("failed-precondition", "Only website orders can enter the Online Orders channel.");
    if (["Rejected", "Completed", "Received"].includes(String(order.status || ""))) throw new HttpsError("failed-precondition", "This order can no longer be accepted into POS.");
    if (!["cashier_verified", "manager_validated", "confirmed"].includes(order.paymentStatus)) throw new HttpsError("failed-precondition", "The cashier must verify the customer payment before accepting this order.");
    if (order.shiftId) {
      if (order.shiftId === shift.id && order.channel === "online") return {orderId, shiftId: shift.id, duplicate: true};
      throw new HttpsError("failed-precondition", "This order is already assigned to another shift.");
    }
    const now = Date.now(), status = order.status === "Pending" ? "Confirmed" : order.status;
    const captured = Object.assign({}, order, {
      channel: "online", shiftId: shift.id, staff: shift.staff || shift.cashier || actor.role,
      posCaptured: true, acceptedAt: now, acceptedBy: actor.uid, acceptedRole: actor.role,
      status, statusUpdatedAt: now, statusUpdatedBy: actor.uid,
      payments: Array.isArray(order.payments) && order.payments.length ? order.payments : [{method: order.payment || "Online payment", amount: Financial.money(order.total)}],
    });
    const writes = {
      [`orders/${orderId}`]: captured,
      [`activeOrders/${orderId}`]: activeOrderProjection(captured),
      [`operationalAudit/${now}_accept_${orderId}`]: {action: "accept_online_order", sourceType: "order", sourceId: orderId, shiftId: shift.id, actorUid: actor.uid, actorRole: actor.role, ts: now, schemaVersion: 1},
    };
    if (Financial.usesReceivingAccountForReview(order)) {
      delete writes[`orders/${orderId}`];
      ["channel", "shiftId", "staff", "posCaptured", "acceptedAt", "acceptedBy", "acceptedRole"].forEach((field) => { writes[`orders/${orderId}/${field}`] = captured[field]; });
    }
    if (captured.ownerUid) writes[`customerOrders/${captured.ownerUid}/${orderId}/status`] = status;
    await db.ref().update(writes);
    return {orderId, shiftId: shift.id, status, duplicate: false};
  },
);

const MANAGER_APPROVAL_ACTIONS = new Set([
  "validate_payment", "payment_not_received", "correct_sale_payment", "refund", "void", "settle_platform_payout", "reopen_cash_count", "reopen_discrepancy",
  "delete_archived_order", "review_discrepancy", "approve_petty_voucher", "correct_petty_voucher", "void_replace_legacy_petty_voucher",
  "reject_petty_voucher", "void_petty_voucher", "return_supplier_payment", "manual_discount", "cash_in", "fixed_float_exception", "reverse_purchase",
  "rekey_platform_order", "reverse_platform_payout", "correct_platform_presettlement", "set_undeposited_opening_balance", "retire_revolving_fund",
  "repair_closed_shift_turnover", "repair_shift_declared_tips", "repair_reversed_payout_deposit", "reconcile_undeposited_custody", "certify_financial_close",
  "convert_suspense_supplier_advance", "adopt_journal_staff_advance", "correct_completed_order", "completed_order_cash_refund", "liquidate_staff_advance", "reverse_staff_advance_settlement",
]);
function transactionCurrent(current, initial, state) {
  const value = current == null && !state.seen ? initial : current;
  state.seen = true;
  return value;
}
async function claimManagerApproval(db, data, action, sourceId, amount, operationKey, disallowApprovedByUid, expectedChangeHash) {
  const approvalId = financeKey(data && data.approvalId, "Privileged approval"); const ref = db.ref(`/financialApprovals/${approvalId}`), now = Date.now();
  const matches = (row) => !!row && row.action === action && row.sourceId === String(sourceId) && Number(row.expiresAt || 0) >= now && !row.usedAt && !(disallowApprovedByUid && row.approvedBy === disallowApprovedByUid) && !(amount != null && Math.abs(Financial.money(row.amount) - Financial.money(amount)) > 0.009) && !(row.claimKey && row.claimKey !== operationKey) && !(expectedChangeHash && row.changeHash !== expectedChangeHash);
  const initial = (await ref.get()).val();
  if (!matches(initial)) throw new HttpsError("failed-precondition", "Privileged approval is missing, expired, already used, or does not match this action.");
  const transactionState = {seen: false};
  const claimed = await ref.transaction((row) => {row = transactionCurrent(row, initial, transactionState); return matches(row) ? Object.assign({}, row, {claimKey: operationKey, claimedAt: now}) : undefined;}, undefined, false);
  if (!claimed.committed) throw new HttpsError("failed-precondition", "Privileged approval was changed or used before this action completed. Request a new approval.");
  return {id: approvalId, record: initial, usedWrites: {[`financialApprovals/${approvalId}/usedAt`]: now, [`financialApprovals/${approvalId}/usedBy`]: operationKey}};
}
// Platform Payouts work needs no second person (Danilo, 30 Dec 2026): giving an account the
// Platform Payouts tick is the approval. The tick is read again here on every action, so removing it
// takes effect at once. The action still leaves a used record in /financialApprovals naming who did
// it, because the order archive guard, the ledger and the audit trail link to that record. An
// approval sent by an older page, or by an account without the tick, is checked as before.
async function platformPayoutAuthority(db, data, actor, action, sourceId, amount, operationKey, reason, expectedChangeHash) {
  const granted = ["superadmin", "admin", "manager"].includes(actor.role) || (await db.ref(`/adminPerms/${actor.uid}/payouts`).get()).val() === true;
  if (!granted || (data && data.approvalId)) return claimManagerApproval(db, data, action, sourceId, amount, operationKey, null, expectedChangeHash);
  const now = Date.now(), id = `approval_${crypto.randomBytes(12).toString("hex")}`;
  const record = {action, sourceId: String(sourceId), amount: amount == null ? null : Financial.money(amount), reason: financeText(reason, 300), basis: "platform_payouts_access", requestedBy: actor.uid, approvedBy: actor.uid, approvedEmail: financeText(actor.email || actor.name, 160), approvedName: actor.name || "", approvedRole: actor.role, approvedAt: now, expiresAt: now, changeHash: expectedChangeHash || null, claimKey: operationKey, usedAt: now, usedBy: operationKey, schemaVersion: 1};
  // One path per field, so a caller can add its own field to the same record in the same write.
  return {id, record, usedWrites: Object.fromEntries(Object.entries(record).filter(([, value]) => value != null).map(([key, value]) => [`financialApprovals/${id}/${key}`, value]))};
}
// One payout action at a time per platform. Settling, reversing, correcting, re-keying and voiding all
// read the same orders before they write, so two at once could settle or re-key one order twice.
// A second action is refused and can be repeated; nothing waits. A lock left by a crash expires.
function withPlatformPayoutLock(db, channel, actor, work) {
  const key = String(channel || "").toLowerCase(), channels = PLATFORM_CHANNELS.includes(key) ? [key] : PLATFORM_CHANNELS;
  return channels.reduceRight((next, name) => () => withPaymentDecisionLock(db, `platform_payouts_${name}`, actor, next, "Another payout action for this platform is still being saved. Nothing was changed. Wait a moment, reload and try again."), work)();
}
function reversalApprovalFingerprint(action, sourceId, change) {
  const row = change || {};
  return crypto.createHash("sha256").update(JSON.stringify(["reversal-date:v1", financeText(action, 60), financeText(sourceId, 160), financeText(row.accountingDate, 10), Financial.money(row.amount).toFixed(2), financeText(row.reason, 500)])).digest("hex");
}
function platformPayoutApprovalFingerprint(sourceId, change) {
  const row=change||{},allocations=row.allocations&&typeof row.allocations==="object"?row.allocations:{},loan=row.loanRepayment&&typeof row.loanRepayment==="object"?row.loanRepayment:{},allocationRows=Object.keys(allocations).sort().map((id)=>[financeText(id,160),Financial.money(allocations[id]).toFixed(2)]),orderIds=(Array.isArray(row.orderIds)?row.orderIds:[]).map((id)=>financeText(id,160)).filter(Boolean).sort();
  return crypto.createHash("sha256").update(JSON.stringify(["platform-payout:v1",financeText(sourceId,160),financeText(row.channel,30),financeText(row.periodStart,10),financeText(row.periodEnd,10),Financial.money(row.actualPayout).toFixed(2),allocationRows,financeText(loan.accountCode,4),Financial.money(loan.amount).toFixed(2),orderIds,financeText(row.payoutDate,10),financeText(row.platformStatementReference,120),financeText(row.destinationAccountId,120),financeText(row.depositReference,120)])).digest("hex");
}

exports.createManagerApproval = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(); const requester = await requirePortalUser(db, request); const data = request.data || {}, action = financeText(data.action, 40); if (!MANAGER_APPROVAL_ACTIONS.has(action)) throw new HttpsError("invalid-argument", "Approval action is invalid.");
    let decoded; try {decoded = await getAdminAuth().verifyIdToken(String(data.managerIdToken || ""), true);} catch (_error) {throw new HttpsError("permission-denied", "Privileged sign-in could not be verified.");}
    const managerSnap = await db.ref(`/admins/${decoded.uid}`).get(), managerRole = portalRoleValue(managerSnap.val()); if (!["superadmin", "admin", "manager"].includes(managerRole)) throw new HttpsError("permission-denied", "That Firebase account is not a Super Admin, Admin, or Manager account.");
    if (["correct_completed_order", "completed_order_cash_refund"].includes(action) && decoded.uid === requester.uid) throw new HttpsError("permission-denied", "Completed-order changes require approval from a different authorized manager account.");
    const sourceId = financeText(data.sourceId, 160); if (!sourceId) throw new HttpsError("invalid-argument", "Approval source is required."); const amount = data.amount == null ? null : Financial.money(data.amount), now = Date.now(), id = `approval_${crypto.randomBytes(12).toString("hex")}`;
    // A cash voucher correction approval binds the exact change (date, amount, category, payee ...).
    const bindsVoucherChange = ["correct_petty_voucher","void_replace_legacy_petty_voucher"].includes(action), bindsReversalDate = ["void_petty_voucher","reverse_purchase","void","reverse_platform_payout"].includes(action), bindsPlatformPayout=action==="settle_platform_payout";
    if (action === "correct_sale_payment" && !PAYMENT_CORRECTION_ROLES.has(managerRole)) throw new HttpsError("permission-denied", "Only an admin or the owner can approve a payment correction.");
    const receivingAccountId = action === "validate_payment" && data.change && data.change.receivingAccountId ? financeKey(data.change.receivingAccountId, "Receiving account") : "";
    const changeHash = action === "correct_sale_payment" && data.change ? paymentCorrectionFingerprint(sourceId, data.change) : receivingAccountId ? receivingAccountApprovalFingerprint(sourceId, receivingAccountId) : bindsVoucherChange && data.change && typeof data.change === "object" ? voucherChangeFingerprint(sourceId, data.change, action) : bindsReversalDate && data.change && typeof data.change === "object" ? reversalApprovalFingerprint(action, sourceId, data.change) : bindsPlatformPayout&&data.change&&typeof data.change==="object"?platformPayoutApprovalFingerprint(sourceId,data.change):"";
    if ((bindsVoucherChange || bindsReversalDate || bindsPlatformPayout) && !changeHash) throw new HttpsError("failed-precondition", "This approval screen is out of date. Refresh the portal and try the correction again.");
    await db.ref(`/financialApprovals/${id}`).set({action, sourceId, amount, reason: financeText(data.reason, 300), requestedBy: requester.uid, approvedBy: decoded.uid, approvedEmail: financeText(decoded.email, 160), approvedName: financeText(decoded.name, 160), approvedRole: managerRole, approvedAt: now, expiresAt: now + 5 * 60 * 1000, changeHash: changeHash || null, schemaVersion: 1});
    return {approvalId: id, approvedBy: decoded.email || managerRole, expiresAt: now + 5 * 60 * 1000};
  },
);

exports.consumeManagerApproval = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {const db = getDatabase(); await requirePortalPermission(db, request, ["registerOps", "pos"]); const data = request.data || {}, action = financeText(data.action, 40), sourceId = financeText(data.sourceId, 160), op = financeKey(data.operationKey || `${action}_${sourceId}`, "Operation ID"), approval = await claimManagerApproval(db, data, action, sourceId, data.amount, op); await db.ref().update(approval.usedWrites); return {approvalId: approval.id, approvedBy: approval.record.approvedName || approval.record.approvedEmail || approval.record.approvedRole, approvedByUid: approval.record.approvedBy, approvedRole: approval.record.approvedRole};},
);

// ---------------------------------------------------------------------------
// Release 3E: server-owned operational controls and retention.
// ---------------------------------------------------------------------------
