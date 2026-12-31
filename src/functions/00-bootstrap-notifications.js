/**
 * Accaza Coffee House — Auto Web-Push (FCM) on order completion
 * Firebase Cloud Functions (2nd gen). FREE: no per-message cost.
 *
 * Trigger: when an order's status changes to "Completed", send a Web Push
 * notification to the customer's installed app (pick-up or delivery message).
 */
const DatabaseTriggers = require("firebase-functions/v2/database");
const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {defineSecret} = require("firebase-functions/params");
const {onSchedule} = require("firebase-functions/v2/scheduler");
const {setGlobalOptions} = require("firebase-functions/v2/options");
const {initializeApp, getApp} = require("firebase-admin/app");
const {getAuth: getAdminAuth} = require("firebase-admin/auth");
const {getDatabase} = require("firebase-admin/database");
// Every function runs as the limited account from tools/access/setup-functions-account.ps1, not as the default
// compute account, which holds Editor on the whole project. The Firebase CLI sets GCLOUD_PROJECT, so UAT and production
// each use their own. Write the full address: the CLI passes the short "name@" form unexpanded to secrets and schedules
// and the deployment fails. A new Google service needs its right added in that script first.
setGlobalOptions({serviceAccount: `accaza-functions@${process.env.GCLOUD_PROJECT}.iam.gserviceaccount.com`});
// Cold-start cost control (31 Oct 2026): Firestore, Messaging and Storage add roughly half of the
// module load time every function instance pays on start-up, and Cloud Run bills that time. Only
// the historical archive, Accaza AI, payment-proof and notification functions use them, so each
// SDK loads on first use. Call sites are unchanged: getFirestore(), FieldPath.documentId(), etc.
function lazyAdminModule(name) {
  let loaded = null;
  return () => loaded || (loaded = require(name));
}
function lazyAdminClass(load, key) {
  return new Proxy({}, {get(_target, prop) {
    const cls = load()[key], value = cls[prop];
    return typeof value === "function" ? value.bind(cls) : value;
  }});
}
const firestoreModule = lazyAdminModule("firebase-admin/firestore");
const messagingModule = lazyAdminModule("firebase-admin/messaging");
const storageModule = lazyAdminModule("firebase-admin/storage");
const getFirestore = (...args) => firestoreModule().getFirestore(...args);
const FieldPath = lazyAdminClass(firestoreModule, "FieldPath");
const FieldValue = lazyAdminClass(firestoreModule, "FieldValue");
const getMessaging = (...args) => messagingModule().getMessaging(...args);
const getStorage = (...args) => storageModule().getStorage(...args);
const logger = require("firebase-functions/logger");
const crypto = require("node:crypto");
const {AsyncLocalStorage} = require("node:async_hooks");
const Costing = require("./lib/costing");
const Financial = require("./lib/financial");
const OrderFinancialTrigger = require("./lib/order-financial-trigger");
const OfflineSync = require("./lib/offline-sync");
const PaymentVerification = require("./lib/payment-verification");
const OrderCorrection = require("./lib/order-correction");
const OrderStatus = require("./lib/order-status");
const OrderService = require("./lib/order-service");
const SupplierMaster = require("./lib/supplier-master");
const OperationalExceptions = require("./lib/operational-exceptions");
// One reference per document (3 Nov 2026): messages and stored labels name documents by their
// business reference, never by database key. Byte-identical to assets/js/shared/references.js.
const References = require("./lib/references");
// GrabFood/FoodPanda rates and deduction rules. Byte-identical to assets/js/shared/platform-channels.js.
const PlatformChannels = require("./lib/platform-channels");
const BooksBridge = require("./lib/books-bridge");
const BankLedgerLink = require("./lib/bank-ledger-link");
const BankReconciliation = require("./lib/bank-reconciliation");
const FinancialClose = require("./lib/financial-close");
const AccountingPeriods = require("./lib/accounting-periods");
const CashJournalEdit = require("./lib/cash-journal-edit");
const JournalReclassification = require("./lib/journal-reclassification");
const CashOverShortReclass = require("./lib/cash-over-short-reclass");
const ReconciliationControls = require("./lib/reconciliation-controls");
const SupplierAdvancePosting = require("./lib/supplier-advance-posting");
const ApIntegrity = require("./lib/ap-integrity");
const RecoveryValidation = require("./lib/recovery-validation");
const FirebaseBackup = require("./lib/firebase-backup");
const BackupDelta = require("./lib/backup-delta");
const ProductionHealth = require("./lib/production-health");
const IncidentControls = require("./lib/incident-controls");
const ReleaseCertification = require("./lib/release-certification");
const ProductionValidation = require("./lib/production-validation");
const AssuranceControls = require("./lib/assurance-controls");
const OrderRecords = require("./lib/order-records");
const RetryGuard = require("./lib/retry-guard");
const DeadLetterResolution = require("./lib/dead-letter-resolution");
const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");
const ACCAZA_AI_HISTORY_KEY = defineSecret("ACCAZA_AI_HISTORY_KEY");
// Cloudflare Workers AI replaced Cerebras on 31 Oct 2026 (Cerebras prepaid credit ran out).
const CLOUDFLARE_AI_TOKEN = defineSecret("CLOUDFLARE_AI_TOKEN");
const CLOUDFLARE_ACCOUNT_ID = defineSecret("CLOUDFLARE_ACCOUNT_ID");
const GROQ_API_KEY = defineSecret("GROQ_API_KEY");
const QWEN_API_KEY = defineSecret("QWEN_API_KEY");
// OpenRouter free models returned 31 Oct 2026 as the last Accaza AI backup (Danilo's decision).
const OPENROUTER_API_KEY = defineSecret("OPENROUTER_API_KEY");
// Every `retry: true` database trigger is bounded: transient failures still
// retry, but an event that keeps failing past the retry window is recorded in
// /functionDeadLetters and acknowledged instead of being redelivered (and its
// reads re-downloaded) for days. See functions/lib/retry-guard.js.
const retryGuardDeps = {
  now: () => Date.now(),
  functionName: () => process.env.FUNCTION_TARGET || process.env.K_SERVICE || "unknown",
  recordDeadLetter: (key, record) => getDatabase().ref(`/${RetryGuard.DEAD_LETTER_ROOT}/${key}`).set(record),
  // One small record per failing event; a successful retry leaves it for the daily prune.
  countFailure: async (key, info) => {
    const result = await getDatabase().ref(`/${RetryGuard.ATTEMPTS_ROOT}/${key}`).transaction((current) => ({function: info.function, eventId: info.eventId, count: (Number(current && current.count) || 0) + 1, firstFailedAt: Number(current && current.firstFailedAt) || info.at, lastFailedAt: info.at}), undefined, false);
    return Number(result.snapshot.val() && result.snapshot.val().count) || 0;
  },
  clearFailures: (key) => getDatabase().ref(`/${RetryGuard.ATTEMPTS_ROOT}/${key}`).remove(),
  // Distinct failed events per function per Manila day (one tiny record per function and day).
  recordFunctionFailure: async ({function: name, day, newEvent}) => {
    const safe = String(name || "unknown").replace(/[.#$\[\]\/]/g, "_").slice(0, 100);
    const result = await getDatabase().ref(`/${RetryGuard.BUDGET_ROOT}/${safe}/${day}`).transaction((current) => ({events: (Number(current && current.events) || 0) + (newEvent ? 1 : 0), failures: (Number(current && current.failures) || 0) + 1, updatedAt: Date.now()}), undefined, false);
    return result.snapshot.val() || {};
  },
  logError: (message, context) => logger.error(message, context),
};
const onValueUpdated = RetryGuard.wrapTriggerFactory(DatabaseTriggers.onValueUpdated, retryGuardDeps);
const onValueWritten = RetryGuard.wrapTriggerFactory(DatabaseTriggers.onValueWritten, retryGuardDeps);
const onValueCreated = RetryGuard.wrapTriggerFactory(DatabaseTriggers.onValueCreated, retryGuardDeps);
const onValueDeleted = RetryGuard.wrapTriggerFactory(DatabaseTriggers.onValueDeleted, retryGuardDeps);
const SharedChoiceValidation = require("./lib/shared-choice-validation");
const HistoricalArchive = require("./lib/historical-archive");
const FirestoreRetry = require("./lib/firestore-retry");
const UncostedSales = require("./lib/uncosted-sales");
const TrackedRead = require("./lib/tracked-read");
const RegisterDrawer = require("./lib/register-drawer");

initializeApp();

// Keyed catalog reads (Sep 2026 download audit): a computation over recipes, menu items or
// inventory downloads only the records it looks up. See functions/lib/tracked-read.js.
function catalogSpec(db, paths) {
  const spec = {};
  paths.forEach((path) => {
    spec[path] = {
      readKey: async (key) => (await db.ref(`/${path}/${key}`).get()).val(),
      // Used only if the computation lists every key of the map; the equivalence tests prove
      // that costing, pricing and COGS mirroring never do.
      readAll: async () => (/* download-ok: fallback computation enumerated the catalog */ await db.ref(`/${path}`).get()).val() || {},
    };
  });
  return spec;
}
function readCatalogKeyed(db, paths, compute) {
  return TrackedRead.trackedRead(catalogSpec(db, paths), compute);
}
// Named POS settings only; the whole settings node is not needed by any single operation.
async function readPosSettings(db, names) {
  const values = await Promise.all(names.map((name) => db.ref(`/posSettings/${name}`).get()));
  const out = {};
  names.forEach((name, index) => { const value = values[index].val(); if (value !== null && value !== undefined) out[name] = value; });
  return out;
}

const SHOP_NAME = "Accaza Coffee House";
const PICKUP_ADDR = "Saratoga Ave, La Mediterranea Subd., Governor's Drive, Dasmarinas";

// Order reference: PREFIX-XXXXXX (6 base36 chars from the timestamp). Online
// orders use the "OO-" prefix; uniqueness is confirmed against /orders below.
function shortRefCode(seed) { return (Number(seed) % 2176782336).toString(36).toUpperCase().padStart(6, "0"); }

exports.notifyOnComplete = onValueUpdated(
  {ref: "/orders/{orderId}/status", region: "asia-southeast1"},
  async (event) => {
    const before = event.data.before.val();
    const after = event.data.after.val();
    if (after !== "Ready" || before === "Ready") return;

    const orderId = event.params.orderId;
    const db = getDatabase();
    const snap = await db.ref("/orders/" + orderId).get();
    const o = snap.val();
    if (!o) return;
    if (o.pushNotified) return; // never notify twice

    const customerKey = o.ownerUid || String(o.phone || "").replace(/[^0-9]/g, "");
    if (!customerKey) return;
    const tokSnap = await db.ref("/appCustomers/" + customerKey + "/pushToken").get();
    const token = tokSnap.val();
    if (!token) {
      logger.info("No push token for customer; skipping", {orderId, customerKey});
      return;
    }

    const first = (String(o.name || "").trim().split(" ")[0]) || "there";
    const isDelivery = o.type === "Delivery";
    const title = SHOP_NAME;
    const body = isDelivery
      ? `Hi ${first}! Your order #${orderId} is ready for your courier to collect. ` +
        `Please send your booked courier (e.g. Lalamove or Grab Express) to ${PICKUP_ADDR}. Maraming salamat!`
      : `Hi ${first}! Your order #${orderId} is now ready for pick-up. See you soon at ${PICKUP_ADDR}. Thank you!`;

    try {
      await getMessaging().send({
        token: token,
        data: {title: title, body: body, orderId: String(orderId), link: "/"},
        webpush: {headers: {Urgency: "high"}, fcmOptions: {link: "/"}},
      });
      await OrderRecords.mergeMetadataIntoAuthoritativeOrder(db, orderId, {pushNotified: true, pushNotifiedAt: Date.now()});
      logger.info("Push sent", {orderId, customerKey});
    } catch (err) {
      const code = err && err.code;
      logger.error("Push failed", {orderId, code, error: String(err)});
      // Clean up dead tokens so we don't keep retrying a stale device
      if (code === "messaging/registration-token-not-registered" ||
          code === "messaging/invalid-argument") {
        try { await db.ref("/appCustomers/" + customerKey + "/pushToken").remove(); } catch (e) {}
      }
    }
  }
);

// ---------------------------------------------------------------------------
// Staff web-push: alert all registered staff devices on new online orders and
// new reservations, even when the admin app is closed. Tokens live under
// /staffPushTokens/{uid}; dead tokens are pruned on send.
// ---------------------------------------------------------------------------
async function notifyStaff(db, title, body, link, audience) {
  const [tokenSnap, adminsSnap] = await Promise.all([db.ref("/staffPushTokens").get(), db.ref("/admins").get()]);
  const tokens = tokenSnap.val() || {}, admins = adminsSnap.val() || {}, target = String(audience || "all").toLowerCase();
  const messaging = getMessaging();
  await Promise.all(Object.keys(tokens).map(async (uid) => {
    const rawRole=admins[uid],role=String(rawRole===true?"owner":(typeof rawRole==="string"?rawRole:(rawRole&&rawRole.role)||"staff")).toLowerCase();
    if(target!=="all"&&!(target==="management"&&["owner","superadmin","admin","manager"].includes(role))&&!(target==="cashier"&&["cashier","staff"].includes(role))&&target!==role)return;
    const token = tokens[uid] && tokens[uid].token;
    if (!token) return;
    try {
      await messaging.send({
        token,
        data: {title, body, link: link || "/admin.html"},
        webpush: {headers: {Urgency: "high"}, fcmOptions: {link: link || "/admin.html"}},
      });
    } catch (err) {
      const code = err && err.code;
      if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-argument") {
        try { await db.ref("/staffPushTokens/" + uid).remove(); } catch (ignored) {}
      }
    }
  }));
}

exports.notifyStaffOnOrder = onValueCreated(
  {ref: "/orders/{orderId}", region: "asia-southeast1"},
  async (event) => {
    const o = event.data.val();
    if (!o || o.source !== "online") return; // POS/platform sales are entered by staff already
    const db = getDatabase();
    const who = String(o.name || "A customer");
    const items = String(o.items || "").slice(0, 80);
    await notifyStaff(db, "🛎️ New online order", `${who} · PHP ${Number(o.total) || 0}${items ? " · " + items : ""}`, "/admin.html");
  },
);

exports.notifyStaffOnReservation = onValueCreated(
  {ref: "/reservations/{resId}", region: "asia-southeast1"},
  async (event) => {
    const r = event.data.val();
    if (!r) return;
    const db = getDatabase();
    await notifyStaff(db, "📅 New reservation", `${String(r.name || "Guest")} · ${String(r.date || "")} ${String(r.time || "")} · ${r.guests || 1} guest(s)`, "/admin.html");
  },
);

// Website contact form: on a new /feedbacks entry of type "Contact", alert staff
// devices via push. The message itself is stored under /feedbacks and shown in the
// admin "Contact Messages" list, so delivery never depends on email.
exports.notifyOnContactMessage = onValueCreated(
  {ref: "/feedbacks/{fbId}", region: "asia-southeast1"},
  async (event) => {
    const f = event.data.val();
    if (!f || f.type !== "Contact") return;
    const db = getDatabase();
    const who = String(f.name || "Someone");
    const contact = String(f.contact || "").slice(0, 120);
    await notifyStaff(db, "✉️ New website message", `${who}${contact ? " · " + contact : ""}`, "/admin.html");
  },
);

// ---------------------------------------------------------------------------
// Accaza Books bridge: mirror every POS financialMovement into /books/journal.
// Sale movements roll up into a daily-summary-per-channel entry; all other
// movements post as their own discrete entry. Idempotent by sources[id].
// ---------------------------------------------------------------------------
