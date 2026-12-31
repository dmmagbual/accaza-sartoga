"use strict";

const {MAX_FAILED_EVENTS_PER_DAY} = require("./retry-guard");
const {replicaRepairFor} = require("./dead-letter-resolution");
const OrderService = require("./order-service");
const References = require("./references");
const Financial = require("./financial");
const BankLedgerLink = require("./bank-ledger-link");
const AccountingPeriods = require("./accounting-periods");
const TERMINAL = new Set(["Completed", "Received", "Rejected", "Archived"]);
const FINALIZED = new Set(["Completed", "Received"]);
function rows(value) {return Object.keys(value || {}).map((id) => Object.assign({id}, value[id] || {}));}
function stamp(row) {return Number(row.updatedAt || row.completedAt || row.receivedAt || row.timestamp || row.createdAt || row.closedAt || 0);}
const NEGATIVE_STOCK_SHOWN = 20;
// Archived items are out of use. Half a cent of a unit is rounding, not a shortage.
function negativeStock(inventory) {
  return Object.keys(inventory || {}).map((id) => {
    const row = inventory[id] || {}, stock = Number(row.stock);
    return {id, name: String(row.name || id).slice(0, 80), unit: String(row.unit || "").slice(0, 20), stock, value: stock * (Number(row.cost) || 0), archived: !!row.archivedAt};
  }).filter((row) => !row.archived && Number.isFinite(row.stock) && row.stock < -0.005).sort((a, b) => a.value - b.value || a.stock - b.stock || a.name.localeCompare(b.name));
}
function item(category, severity, id, title, detail, at, tab) {return {category, severity, id: String(id || "").slice(0, 160), title, detail, at: Number(at || 0), tab};}

// M-3: clearing/suspense accounts that must always settle to zero.
const CLEARING_ACCOUNTS = [
  {code: "1190", name: "Cash Shortage Under Review"},
  {code: "1290", name: "Inventory Receiving Clearing"},
  {code: "1900", name: "Suspense"},
  {code: "2090", name: "Unrecorded Payables Clearing"},
  {code: "5090", name: "Unposted COGS Clearing"},
];
const CLEARING_CODES = new Set(CLEARING_ACCOUNTS.map((a) => a.code));
// A standing General Ledger residual above this many pesos is flagged for review.
const CLEARING_RESIDUAL_THRESHOLD = 50;
// Smallest difference per inventory account that is reported.
const STOCK_BOOKS_GAP = 100;
// Dead-lettered background events stay on the live exception list for this long.
const DEAD_LETTER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
function round2(n) {return Math.round((Number(n) || 0) * 100) / 100;}
const TOTAL_CHECK_WINDOW_MS = 7 * 86400000;
const DENOM_LABELS = {b1000: "₱1,000 note", b500: "₱500 note", b200: "₱200 note", b100: "₱100 note", b50: "₱50 note", p20: "₱20", c10: "₱10 coin", c5: "₱5 coin", c1: "₱1 coin", c25: "25¢ coin", c10s: "10¢ coin", c5s: "5¢ coin"};
function drawerCountShortfalls(drawer) {return Object.keys(drawer || {}).filter((key) => Number(drawer[key]) < 0).map((key) => ({key, count: Number(drawer[key]), label: DENOM_LABELS[key] || key}));}
// Authoritative per-code balances from the Books General Ledger (/books/journal),
// where the POS semantic->chart-code mapping is already applied. Handles daily
// summary nodes (net map) and single journal entries (lines array), so the number
// always equals what Finance Books shows for that account.
function clearingBalancesFromJournal(journal) {
  const bal = {};
  Object.keys(journal || {}).forEach((key) => {
    const entry = journal[key];
    if (!entry || typeof entry !== "object") return;
    if (entry.net && typeof entry.net === "object") {
      Object.keys(entry.net).forEach((code) => {if (CLEARING_CODES.has(code)) bal[code] = round2((bal[code] || 0) + Number(entry.net[code] || 0));});
    } else if (Array.isArray(entry.lines)) {
      entry.lines.forEach((l) => {const code = String((l && l.code) || ""); if (CLEARING_CODES.has(code)) bal[code] = round2((bal[code] || 0) + (Number(l.debit) || 0) - (Number(l.credit) || 0));});
    }
  });
  return bal;
}
function clearingBalancesFromMonthlyNet(monthlyNet) {
  const balances = {};
  Object.values(monthlyNet || {}).forEach((month) => Object.keys(month || {}).forEach((code) => { if (CLEARING_CODES.has(code)) balances[code] = round2(Number(balances[code] || 0) + Number(month[code] || 0)); }));
  return balances;
}


/* Payment routing: a walk-in sale stores the receiving account the cashier picked, but an online sale
   stores no account at all, so the ledger resolves it through accountForMethod - the account whose
   feedMethods claims that method. The two agree only by configuration, never by construction. These
   checks make a divergence visible instead of letting online and POS money drift into two accounts. */
function paymentRoutingIssues(payMethods, cfAccounts, now, paymentSettings) {
  const out = [], methods = Array.isArray(payMethods) ? payMethods : [], accounts = cfAccounts || {};
  const lower = (v) => String(v == null ? "" : v).trim().toLowerCase();
  methods.forEach((method) => {
    if (!method || method.active === false) return;
    if (method.cash === true) {
      /* orderPosting decides a sale is cash by the literal name, not by this flag. */
      if (lower(method.name) !== "cash") out.push(item("payment_routing", "critical", `routing_cash_${lower(method.name)}`,
        `Cash method "${String(method.name || "").trim()}" is not named Cash`,
        `The till treats this method as cash, but Finance identifies a cash sale by the literal name "Cash". Sales taken on it post to an unmapped suspense account instead of Register Cash. Rename it back to Cash, or clear its cash flag.`,
        now, "possettings"));
      return;
    }
    const name = String(method.name || "").trim(); if (!name) return;
    const claimants = Object.keys(accounts).filter((id) => {
      const account = accounts[id] || {};
      if (account.active === false) return false;
      const feeds = Array.isArray(account.feedMethods) ? account.feedMethods : [];
      return feeds.some((feed) => Financial.methodKey(feed) === Financial.methodKey(name));
    });
    const label = (id) => String((accounts[id] || {}).name || id);
    if (claimants.length > 1) {
      out.push(item("payment_routing", "critical", `routing_multi_${lower(name)}`,
        `${claimants.length} accounts claim payment method ${name}`,
        `${claimants.map(label).join(", ")} all list ${name} in their feed methods. A new online ${name} order takes the account assigned to the method, but any ${name} order stored without a receiving account still resolves to whichever of these reads last - not necessarily the one a cashier picks at the till. Leave ${name} on exactly one account.`,
        now, "possettings"));
      return;
    }
    if (!claimants.length) {
      out.push(item("payment_routing", "warning", `routing_none_${lower(name)}`,
        `No receiving account claims payment method ${name}`,
        `No account lists ${name} in its feed methods. A new online ${name} order uses the account assigned to the method in POS Settings; an older ${name} order stored without a receiving account cannot be mapped at all. Assign the real receiving account to the method, and list ${name} there for the orders already taken.`,
        now, "possettings"));
      return;
    }
    const configured = Array.isArray(method.accountIds) ? method.accountIds.filter((id) => accounts[id]) : [];
    if (configured.length && configured.indexOf(claimants[0]) < 0) {
      out.push(item("payment_routing", "critical", `routing_split_${lower(name)}`,
        `${name} posts to different accounts at the till and online`,
        `A cashier can only pick ${configured.map(label).join(", ")}, but ${label(claimants[0])} still lists ${name} in its feed methods, so every ${name} order stored without a receiving account resolves there. Past and current ${name} money is landing in two different accounts. Assign ${name} to the one correct receiving account in POS Settings and clear ${name} from ${claimants.map(label).join(", ")}.`,
        now, "possettings"));
    }
  });
  /* Customer-facing payment rows. The checkout offers the bank or wallet the customer picks, and the
     order posts to the Finance account that row pays into. The account is identified by the row, or by
     the account number printed on it - never by a label, because GCash, G-Cash and G-cash are one
     wallet. A row with no account cannot be routed by the customer's own choice, and an account no
     active till method offers at all is reported so the shop can finish setting it up. */
  const settings = paymentSettings || {};
  // No payment settings at all means the customer-facing rows are not known here (or the caller
  // does not read them): report nothing rather than invent unlinked rows.
  if (!Object.keys(settings).length) return out;
  const label = (id) => String((accounts[id] || {}).name || id);
  const rows = [
    {key: "bdo", display: "BDO"},
    {key: "ub", display: "UnionBank"},
    {key: "bank3", display: String(settings.bank3Label || "").trim() || "The third bank account"},
    {key: "bank4", display: String(settings.bank4Label || "").trim() || "The fourth bank account"},
    {key: "gcash", display: "GCash"},
    {key: "maya", display: "PayMaya"},
  ];
  /* Reachable at the till means some active electronic method can hand a payment to this account:
     it is on that method's own account list, or - when the method lists no accounts - the account's
     feed methods claim that method by name. The account decides; the labels below are only whatever
     the shop called things. */
  const offeredAtTill = (id) => methods.some((m) => {
    if (!m || m.active === false || m.cash === true) return false;
    if (Array.isArray(m.accountIds)) return m.accountIds.indexOf(id) >= 0;
    const names = [m.name].concat(Array.isArray(m.aliases) ? m.aliases : []).map(Financial.methodKey).filter(Boolean);
    return names.some((name) => Array.isArray((accounts[id] || {}).feedMethods) && accounts[id].feedMethods.some((feed) => Financial.methodKey(feed) === name));
  });
  rows.forEach(({key, display: rowLabel}) => {
    if (settings[`${key}Enabled`] === false) return;
    // Only a row the customer can actually see: the fixed rows show unless switched off, while the
    // two spare banks and PayMaya need an account number before the customer sees them.
    const rowNumber = String(settings[`${key}Num`] || "").trim();
    const visible = key === "bdo" || key === "ub" || key === "gcash" || rowNumber;
    if (!visible) return;
    const account = Financial.receivingAccountForRow(key, settings, accounts);
    if (account && account.missing) {
      out.push(item("payment_routing", "critical", `routing_link_missing_${key}`,
        `${rowLabel} is linked to a receiving account that is gone`,
        `Customers are offered ${rowLabel}, but its linked Finance account no longer exists or is deactivated, so a payment to ${rowLabel} would be refused. Link the row to the real receiving account in POS Settings.`,
        now, "possettings"));
      return;
    }
    if (!account) {
      out.push(item("payment_routing", "warning", `routing_unlinked_${key}`,
        `${rowLabel} is visible to customers but no receiving account answers for it`,
        rowNumber
          ? `Customers can see ${rowLabel} at checkout and pay the number ${rowNumber}, but no Finance account is linked to it and no account records that number, so the payment cannot be routed by the customer's own choice. Link ${rowLabel} in POS Settings, or record ${rowNumber} on the receiving account.`
          : `Customers can see ${rowLabel} at checkout, but no receiving account is linked to it, so that payment cannot be routed by the customer's own choice. Link ${rowLabel} to its Finance account in POS Settings.`,
        now, "possettings"));
      return;
    }
    // The number printed on the row and the account it pays into must be the same account: the
    // digits are the identity, so a mismatch is reported whatever either side is called.
    const recorded = String((accounts[account.id] || {}).number || "").trim();
    if (rowNumber && recorded && Financial.accountNumber(rowNumber) !== Financial.accountNumber(recorded)) {
      out.push(item("payment_routing", "critical", `routing_number_mismatch_${key}`,
        `${rowLabel} shows a different account number than the account it pays into`,
        `Customers pay the number ${rowNumber} on the ${rowLabel} row, but that payment posts to ${label(account.id)}, whose recorded number is ${recorded}. One of the two is out of date, so the money would be booked to the wrong account. Correct the number on the row or on ${label(account.id)}.`,
        now, "possettings"));
      return;
    }
    if (!offeredAtTill(account.id)) {
      out.push(item("payment_routing", "warning", `routing_link_unassigned_${key}`,
        `${rowLabel} receives online payments an account no till method offers`,
        `Customers can choose ${rowLabel} and their payment posts to ${label(account.id)}, but no active payment method at the till offers ${label(account.id)}, so the same payment could not be taken at the counter. Assign ${label(account.id)} to the method the shop uses at the till if it should be offered there too.`,
        now, "possettings"));
    }
  });
  return out;
}

// Every bank / e-wallet Books code must be selectable as a Cash Flow account and every Cash Flow
// account must post to its own Books code (Oct 2026, after 1021 FoodPanda GCash Wallet was chart-only).
function cashLedgerCoverageIssues(booksChart, cashAccountMap, cfAccounts, now) {
  const chart = booksChart || {}, accounts = cfAccounts || {}, out = [];
  if (!Object.keys(chart).length) return out;
  const coverage = BankLedgerLink.cashLedgerCoverage({chart, accounts, configured: cashAccountMap || {}}), label = (code) => `${code} ${String(chart[code] && chart[code].name || "").trim()}`.trim(), name = (id) => String(accounts[id] && accounts[id].name || id);
  coverage.orphanCodes.forEach((code) => out.push(item("cash_account_coverage", "warning", `cash_coverage_code_${code}`, `Finance Books ${label(code)} has no Cash Flow account`,
    `No payment, payout or deposit screen can select this ${BankLedgerLink.ledgerAccountKind(code) === "ewallet" ? "e-wallet" : "bank"}. ${chart[code] && chart[code].system === true ? "Open Finance Books: it creates the Cash Flow account automatically when the code has no balance and no deactivated account; otherwise reactivate the account or clear the balance first." : "Use Make bank account in Finance Books, or deactivate the code."}`, now, "cashflow")));
  coverage.sharedCodes.forEach((row) => out.push(item("cash_account_coverage", "critical", `cash_coverage_shared_${row.code}`, `${row.accountIds.length} Cash Flow accounts post to Finance Books ${label(row.code)}`,
    `${row.accountIds.map(name).join(", ")} share one ledger account, so their balances cannot be reconciled separately. Give each bank or wallet its own Books code.`, now, "cashflow")));
  coverage.unlinkedAccounts.forEach((row) => out.push(item("cash_account_coverage", "critical", `cash_coverage_account_${row.accountId}`, `Cash Flow account ${name(row.accountId)} has no active bank Books code`,
    `It resolves to Finance Books ${row.code || "nothing"}, which is not an active bank or e-wallet account. Money received into it does not reach a reconcilable bank balance. Re-save it in Finance Books → Cash Flow.`, now, "cashflow")));
  return out;
}

function buildOperationalExceptions(input, now = Date.now()) {
  const exceptions = [], active = rows(input.activeOrders), orders = rows(input.orders);
  const financial = input.financialMovements || {},inventoryEvidence=input.inventoryMovementEvidence||{}, offline = rows(input.offlinePosSync), custody = rows(input.cashCustody);
  const thirtyMinutes = 1800000, fiveMinutes = 300000;
  active.forEach((order) => {const at = stamp(order), status = String(order.status || "Pending");if (!TERMINAL.has(status) && at && now - at > thirtyMinutes) exceptions.push(item("stuck_order", now - at > 7200000 ? "critical" : "warning", order.id, `Order ${order.id} is still ${status}`, "Review the live order and confirm its correct status.", at, "orders"));});
  // Order flow: a paid POS sale remains operationally live from queue through ready handover.
  // A ready drink is more urgent than a newly queued order, so it escalates first.
  active.forEach((order) => {if (order.voided === true || !order.service) return;const s = order.service, state = String(s.state || "");
    if (OrderService.needsService(order) && ["queued", "preparing", "ready"].includes(state)) {const at = Number(state === "ready" ? s.readyAt : state === "preparing" ? s.preparingAt : s.queuedAt) || Number(order.timestamp || 0), limit = state === "ready" ? 10 * 60000 : state === "preparing" ? 30 * 60000 : 3 * 3600000;if (at && now - at > limit) {const label=state === "ready" ? "ready to serve" : state === "preparing" ? "still being prepared" : "still in the order queue";exceptions.push(item("unserved_order", state === "ready" ? "critical" : "warning", `serve_${order.id}`, `Order ${order.id} (${order.name || "Walk-in"}) is ${label}`, state === "ready" ? "Hand it over now, or record it as not collected if the customer or rider has left." : "Confirm the current preparation stage with the staff on duty, then progress the order flow or record it as not collected.", at, "pos"));}}
    else if (state === "not_collected" && !s.reviewedAt) exceptions.push(item("uncollected_order", "warning", `uncollected_${order.id}`, `Order ${order.id} (${order.name || "Walk-in"}) was not collected`, `${String(s.notCollectedReason || "No reason given").slice(0, 160)}. Decide on a refund, remake or waste, then mark it reviewed in POS Shift Orders.`, Number(s.notCollectedAt || 0), "pos"));});
  offline.forEach((sync) => {const at = stamp(sync), state = String(sync.state || "unknown");if (state !== "synced" && at && now - at > fiveMinutes) exceptions.push(item("offline_sync", "critical", sync.id, `Offline sale ${References.text(sync.orderId)||"from a till"} did not finish`, `Server sync remains ${state}. Use the POS offline queue to retry from the originating device.`, at, "pos"));});
  orders.forEach((order) => {const status = String(order.status || ""), at = stamp(order);if (!FINALIZED.has(status) || order.voided === true) return;if (order.inventoryDeducted !== true || order.inventoryLedgerVersion !== 1){if(inventoryEvidence[order.id])exceptions.push(item("inventory_marker_gap","warning",order.id,`Inventory confirmation marker missing for order ${order.id}`,"Some order-specific inventory movements exist. Use Complete inventory posting to verify the existing evidence and post only proven missing ingredients once.",at,"inventory"));else exceptions.push(item("inventory_gap", "critical", order.id, `Inventory posting missing for order ${order.id}`, "The completed order has no confirmed server inventory deduction or order-specific movement evidence. Investigate before manually adjusting stock.", at, "inventory"));}if (!financial[`sale_${order.id}`]) exceptions.push(item("financial_gap", "critical", order.id, `Accounting posting missing for order ${order.id}`, "The completed order has no immutable sale movement. Open Finance Books → Cash Flow and select Run control audit.", at,"cashflow"));});
  // A positive Undeposited Collection balance is normal custody, not an
  // operational failure. Deposit timing and reconciliation remain controlled
  // in Register Operations, Undeposited Collection, Cash Flow, and Books.
  // The action queue reports the current business day only. Older telemetry
  // remains available in Technical diagnostics as history, not as a live task.
  let proofFailures = 0, clientErrors = 0;const currentTelemetry=Object.values(input.telemetry||{})[0]||{};proofFailures=Number(currentTelemetry.errors&&currentTelemetry.errors.proof_access)||0;Object.keys(currentTelemetry.errors||{}).forEach((key)=>{clientErrors+=Number(currentTelemetry.errors[key])||0;});
  if (proofFailures) exceptions.push(item("payment_proof", "warning", "payment-proof", `${proofFailures} payment-proof failure${proofFailures === 1 ? "" : "s"}`, "Review recent proof access attempts and confirm Storage and getPaymentProof are available.", now, "orders"));
  // Generic browser telemetry belongs in technical diagnostics. It does not
  // identify a business workflow that staff can repair, so it must not enter
  // the operational work queue or imply that normal service is unsafe.
  const clearingThreshold = Number(input.clearingThreshold) > 0 ? Number(input.clearingThreshold) : CLEARING_RESIDUAL_THRESHOLD;
  const clearingBalances = input.booksMonthlyNet ? clearingBalancesFromMonthlyNet(input.booksMonthlyNet) : clearingBalancesFromJournal(input.booksJournal);
  CLEARING_ACCOUNTS.forEach(({code, name}) => {
    const bal = round2(clearingBalances[code] || 0);
    if (Math.abs(bal) > clearingThreshold) exceptions.push(item("clearing_residual", "warning", `clearing_${code}`, `${name} (${code}) has not cleared to zero`, `Books General Ledger shows a ${bal > 0 ? "debit" : "credit"} residual of PHP ${Math.abs(bal).toFixed(2)} in ${code} ${name}. This clearing/suspense account must settle to zero \u2014 review and clear the pending posting in Finance Books.`, now, "cashflow"));
  });
  // Stock value against the inventory accounts (31 Dec 2026). Every stock movement now posts its full value, so
  // a lasting gap means something moved one side only. PHP 100 leaves room for a sale still being posted.
  const stockGaps = ((input.stockBooks || {}).rows || []).filter((row) => row.code !== "1290" && Math.abs(Number(row.difference) || 0) >= STOCK_BOOKS_GAP);
  if (stockGaps.length) exceptions.push(item("stock_books_gap", "warning", "stock_books_gap", "Stock value and Finance Books do not match", `${stockGaps.map((row) => `${row.code}: stock PHP ${Number(row.stockValue).toFixed(2)}, books PHP ${Number(row.booksValue).toFixed(2)}, difference PHP ${Number(row.difference).toFixed(2)}`).join("; ")}. Total difference PHP ${stockGaps.reduce((sum, row) => sum + Number(row.difference), 0).toFixed(2)}.`, now, "inventory"));
  // Stock below zero (31 Dec 2026): in December 23% of deductions came off items already below zero. One card names
  // them all, worst value first, because staff can only fix them by finding the missing purchase or counting.
  const belowZero = negativeStock(input.inventory);
  if (belowZero.length) exceptions.push(item("negative_stock", "warning", "negative_stock", `${belowZero.length} stock item${belowZero.length === 1 ? " is" : "s are"} below zero`, `${belowZero.slice(0, NEGATIVE_STOCK_SHOWN).map((row) => `${row.name}: ${row.stock.toLocaleString("en-PH", {maximumFractionDigits: 2})} ${row.unit}`.trim()).join("; ")}${belowZero.length > NEGATIVE_STOCK_SHOWN ? `; and ${belowZero.length - NEGATIVE_STOCK_SHOWN} more` : ""}. Sales are never held up. The shop used more than the records show as bought.`, now, "inventory"));
  paymentRoutingIssues(input.payMethods, input.cfAccounts, now, input.paymentSettings).forEach((x) => exceptions.push(x));
  cashLedgerCoverageIssues(input.booksChart, input.cashAccountMap, input.cfAccounts, now).forEach((x) => exceptions.push(x));
  // Shift crew safeguards: a POS sale the server refused is money in the drawer with no
  // sale behind it until management recovers or dismisses it; a handed-over shift has no
  // final Z report until management reconciles it.
  // Till count rule (Danilo, 3 Nov 2026): a sale always updates the note/coin count, so a count
  // below zero means the POS count is out of date. It clears itself once the drawer is recounted.
  drawerCountShortfalls(input.activeShiftDrawer).forEach((row) => exceptions.push(item("drawer_count_negative", "warning", `drawer_count_${row.key}`, `POS drawer count shows ${row.count} × ${row.label}`, "The cash already moved, so the sale was kept. The POS count is out of date: recount the drawer in Register Ops.", now, "ops")));
  (input.eventDrawers || []).forEach((booth) => drawerCountShortfalls(booth.drawer).forEach((row) => exceptions.push(item("drawer_count_negative", "warning", `drawer_count_${booth.id}_${row.key}`, `${booth.label}: drawer count shows ${row.count} × ${row.label}`, "The cash already moved, so the sale was kept. Recount the booth drawer in Register Ops.", now, "ops"))));
  // POS total check (D-01, flag only): the sale was accepted and posted at its charged total; the
  // lines, discount or tax did not add up to it. Shown for seven days; the order keeps totalCheck.
  rows(input.posTotalChecks).forEach((row) => {if (now - Number(row.at || 0) > TOTAL_CHECK_WINDOW_MS) return;if (row.eventIssues) exceptions.push(item("pos_total_check", "warning", `pos_event_price_${row.id}`, `Booth sale ${row.orderId || row.id} differs from the booth menu`, `${Object.keys(row.eventIssues).length} line(s) differ from the menu frozen at opening: ${Object.values(row.eventIssues).join("; ").slice(0, 300)} The sale is posted at the charged total.`, Number(row.at || 0), "ops"));if (row.linesMatch === true) return;exceptions.push(item("pos_total_check", "warning", `pos_total_${row.id}`, `POS sale ${row.orderId || row.id} total does not match its lines`, `Charged ₱${round2(row.total).toFixed(2)}; lines, discount and tax give ₱${round2(row.expectedTotal).toFixed(2)} (difference ₱${round2(row.difference).toFixed(2)}). Review the sale; it is already posted at the charged total.`, Number(row.at || 0), "ops"));});
  rows(input.posInvoiceVoided).forEach((row) => {if (now - Number(row.at || 0) > TOTAL_CHECK_WINDOW_MS) return;exceptions.push(item("invoice_cancelled", "warning", `invoice_cancelled_${row.id}`, `Invoice ${row.invoiceNumber || row.id} was cancelled: its order was not saved`, `₱${round2(Number(row.amountCents || 0) / 100).toFixed(2)} is included in the grand total; record it as a cancelled invoice. Source ${String(row.sourceId || "").slice(0, 60)}.`, Number(row.at || 0), "ops"));});
  rows(input.posSyncAlerts).forEach((alert) => {if (alert.state !== "open") return;exceptions.push(item("pos_sale_rejected", "critical", alert.id, `POS sale ${References.text(alert.orderId || (alert.command && alert.command.order && alert.command.order.id)) || "from a till"} was not saved`, `${String(alert.message || "The server refused this sale.").slice(0, 200)} Recover or dismiss it in Register Ops → Sales needing recovery.`, Number(alert.lastAt || alert.firstAt || 0), "ops"));});
  // Payments awaiting verification are deliberately NOT listed here (Danilo, 1 Nov 2026): the
  // register already shows every open payment in Register → Payments awaiting verification, so one
  // card per sale only piles up duplicate to-dos as the queue ages. The payment control itself is
  // still guarded below: a live review missing from 1060, or a 1060 balance that disagrees with the
  // open queue, is reported because that means the control is broken, not merely waiting.
  // A live cashier-only review must have a matching 1060 queue row. Archived cashier-verified sales
  // are intentionally accepted as received and never enter this control. A voided sale is out too:
  // the void reversed its receipt and removed the queue row on purpose.
  const queueByOrder = input.paymentVerificationQueue || {};
  rows(input.activeOrders).filter((order) => order.paymentStatus === "cashier_verified" && order.voided !== true).forEach((order) => {
    if (queueByOrder[order.id]) return;
    exceptions.push(item("payment_verification_missing", "critical", `payment_review_missing_${order.id}`, `Cashier-verified payment ${order.id} is missing from the financial review queue`, "Open Register → Manager revalidation and review the payment. If the queue row is still missing, ask Finance to trace the sale journal.", Number(order.completedAt || order.timestamp || now), "ops"));
  });
  // Control check: the 1060 balance in Books must equal the open verification queue. A difference
  // means a payment is stuck (verified but not moved to the bank) or a queue row is missing.
  if (input.paymentVerificationQueue && input.booksMonthlyNet) {
    const queued = round2(rows(input.paymentVerificationQueue).filter((row) => row.postingMode !== "receiving_account").reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
    const ledger = round2(Object.values(input.booksMonthlyNet || {}).reduce((sum, month) => sum + (Number(month && month["1060"]) || 0), 0));
    if (Math.abs(ledger - queued) > 0.009) exceptions.push(item("payment_verification_mismatch", "critical", "payment_verification_1060", `Payments Awaiting Verification (1060) is ₱${ledger.toFixed(2)} but open payments total ₱${queued.toFixed(2)}`, "A verified payment may not have moved to the bank, or an unverified payment is missing from the queue. Open Register → Payments awaiting verification and Finance Books → 1060 to find the order; report it if it does not clear.", now, "ops"));
  }
  // A closed month that still has payments in 1060 (Danilo, 2 Nov 2026): verifying them now would
  // post the bank receipt in a later month, so the closed month's bank balance would not match the
  // statement. One card per closed month, not per sale.
  AccountingPeriods.paymentVerificationsInClosedPeriods(input.paymentVerificationQueue, input.accountingPeriods).forEach((group) => {
    exceptions.push(item("payment_verification_closed_month", "warning", `payment_verification_closed_${group.period}`, `${group.period} is closed but ${group.count} payment${group.count === 1 ? "" : "s"} dated in it ${group.count === 1 ? "is" : "are"} still awaiting verification (₱${group.total.toFixed(2)})`, `Reopen ${group.period} in Finance Books if its balances need a correction. Resolve each payment in Register Ops → Payments awaiting verification before closing the month again. ${group.orderIds.slice(0, 5).join(", ")}${group.count > 5 ? ` and ${group.count - 5} more` : ""}.`, now, "operations"));
  });
  rows(input.pendingShiftHandovers).forEach((handover) => {exceptions.push(item("shift_handover_pending", now - Number(handover.at || 0) > 86400000 ? "critical" : "warning", handover.id, `Shift of ${handover.staff || "a cashier"} has a provisional Z report`, "The server issues the final Z report as soon as every sale is confirmed, and at the latest when the next shift ends. A manager can finalize it sooner in Register Ops.", Number(handover.at || 0), "ops"));});
  // A final Z issued with open items, or re-issued after a late sale changed the cash result.
  // A purchase or usage entry that stopped part-way (31 Dec 2026). A save takes at most two minutes, so five means it stopped.
  rows(input.stockEntryQueue).forEach((row) => {const startedAt = Number(row.startedAt || 0);if (now - startedAt < 5 * 60000) return;const usage = row.kind === "usage", reversal = row.action === "reverse";exceptions.push(item("unfinished_stock_entry", "critical", `entry_${row.id}`, usage ? `An internal usage ${reversal ? "reversal" : "entry"} did not finish` : "A purchase did not finish posting", `Some of it may be posted. Open ${usage ? `Internal Usage and press ${reversal ? "Reverse again" : "Finish"}` : "Purchases and choose Actions > Finish posting"}; it continues the same entry and cannot post twice.${row.error ? ` Reason: ${row.error}` : ""}`, startedAt, usage ? "usage" : "purchases"));});
  rows(input.shiftCloseFollowUps).forEach((row) => {if (row.state !== "open") return;const late = row.kind === "late_sale_variance";exceptions.push(item("shift_close_follow_up", "warning", `close_${row.id}`, late ? `Z report of ${row.staff || "a shift"} changed after a late sale` : row.kind === "z_amendment_failed" ? `Z report of ${row.staff || "a shift"} could not be re-issued` : `Shift of ${row.staff || "a cashier"} closed with open items`, late ? `Cash variance posted at close PHP ${Number(row.postedVariance || 0).toFixed(2)}, recalculated PHP ${Number(row.recalculatedVariance || 0).toFixed(2)}. Settle the difference in Discrepancies, then mark it reviewed in Register Ops.` : "Review the exceptions on its final Z report, recover any sale in Sales needing recovery, then mark it reviewed in Register Ops.", Number(row.at || 0), "ops"));});
  // Sales rung with a missing or broken recipe carry no cost until a manager resolves them.
  const uncostedByItem = {};
  rows(input.uncostedSales).forEach((row) => {if (row.status !== "open") return;const key = String(row.itemKey || "unknown");const group = uncostedByItem[key] || (uncostedByItem[key] = {name: String(row.itemName || key).slice(0, 120), count: 0, firstAt: 0, saleValue: 0});group.count++;group.saleValue = round2(group.saleValue + (Number(row.saleValue) || 0));const at = Number(row.occurredAt || 0);if (at && (!group.firstAt || at < group.firstAt)) group.firstAt = at;});
  Object.keys(uncostedByItem).forEach((key) => {const group = uncostedByItem[key];exceptions.push(item("uncosted_sale", "warning", `uncosted_${key}`, `${group.name}: ${group.count} sale${group.count === 1 ? "" : "s"} without recipe cost${group.saleValue > 0 ? ` (₱${group.saleValue.toFixed(2)} sales)` : ""}`, "The sales went through without stock or Cost of Sales for this item. Build or repair its recipe, then resolve them in Recipes \u2192 Sales awaiting cost.", group.firstAt || now, "recipes"));});
  // Background triggers that exhausted their bounded retry window. The event was
  // acknowledged to stop repeated redelivery (and repeated database downloads),
  // so the unfinished work must be visible until it ages out of the window; the
  // posting-specific gap checks above keep flagging any record left incomplete.
  rows(input.deadLetters).forEach((row) => {
    const at = Number(row.abandonedAt || 0);
    if (row.status !== "open" || !at || now - at > DEAD_LETTER_WINDOW_MS) return;
    const params = Object.keys(row.params || {}).map((key) => `${key} ${row.params[key]}`).join(", ");
    exceptions.push(item("background_failure", "critical", row.id, row.functionStopped ? `Background task ${String(row.function || "unknown").slice(0, 80)} stopped for today after repeated failures` : `Background task ${String(row.function || "unknown").slice(0, 80)} stopped retrying`,
      `${params ? params + ": " : ""}${String(row.error || "Unknown error").slice(0, 200)}. ${replicaRepairFor(row) ? `${row.functionStopped ? `More than ${MAX_FAILED_EVENTS_PER_DAY} events of this task failed today (${Number(row.failedEventsToday) || "many"}), so it stopped retrying them.` : "The system stopped retrying to protect the database."} This task only writes the sales-history copy used by Sales History and Overview; sales, cash, stock and Finance Books are not affected. Each health check rebuilds the copy from the saved order and closes this card itself. Do not re-enter the sale.` : `${row.functionStopped ? `More than ${MAX_FAILED_EVENTS_PER_DAY} events of this task failed today (${Number(row.failedEventsToday) || "many"}), so further failures are not retried until tomorrow. Fix the cause first;` : `The system stopped retrying after ${Number(row.attempts) > 1 ? `${Number(row.attempts) - 1} retries` : "its retry limit"} to protect the database;`} confirm the linked record and complete it through its controlled repair workflow.`}`,
      at, "operations"));
  });
  // Accaza AI provider health (Sep 2026): a question nothing could answer is critical; an
  // answer that only came from a backup provider (Groq, Cloudflare, Qwen Cloud, OpenRouter) is a
  // warning, because it means the primary provider failed for that question.
  Object.keys(input.aiProviderHealth || {}).sort().reverse().forEach((day) => {
    const health = input.aiProviderHealth[day];
    if (!health || typeof health !== "object") return;
    const last = health.lastEvent && typeof health.lastEvent === "object" ? health.lastEvent : {}, at = Number(last.at || health.updatedAt || 0);
    const reasons = (Array.isArray(last.failures) ? last.failures : []).map((row) => `${String(row && row.provider || "?").slice(0, 20)}: ${String(row && row.reason || "failed").slice(0, 120)}`).join("; ");
    const failed = Number(health.failedQuestions || 0), backup = health.backupAnswers && typeof health.backupAnswers === "object" ? health.backupAnswers : {};
    const backupCount = Object.keys(backup).reduce((total, key) => total + Number(backup[key] || 0), 0);
    if (failed > 0) exceptions.push(item("ai_provider", "critical", `ai_failed_${day}`, `Accaza AI could not answer ${failed} question${failed === 1 ? "" : "s"} on ${day}`,
      `Every provider failed for ${failed === 1 ? "that question" : "those questions"}.${reasons ? ` Last failure: ${reasons}.` : ""} Check the Gemini, Groq, Cloudflare, Qwen and OpenRouter keys and credit.`, at, "operations"));
    if (backupCount > 0) exceptions.push(item("ai_provider", "warning", `ai_backup_${day}`, `Accaza AI needed a backup provider ${backupCount} time${backupCount === 1 ? "" : "s"} on ${day}`,
      `Answered by ${Object.keys(backup).map((key) => `${key} ${Number(backup[key] || 0)}`).join(", ")} after the primary provider failed.${reasons ? ` Last failure: ${reasons}.` : ""} Repeated warnings mean Gemini is down or its key or quota needs attention.`, at, "operations"));
  });
  const rank = {critical: 0, warning: 1};exceptions.sort((a, b) => (rank[a.severity] - rank[b.severity]) || (b.at - a.at));
  return {generatedAt: now, scanned: {activeOrders: active.length, recentOrders: orders.length, offlineSyncs: offline.length, custodyRecords: custody.length}, counts: {critical: exceptions.filter((x) => x.severity === "critical").length, warning: exceptions.filter((x) => x.severity === "warning").length, total: exceptions.length}, exceptions: exceptions.slice(0, 100)};
}
module.exports = {buildOperationalExceptions, drawerCountShortfalls, TOTAL_CHECK_WINDOW_MS, DEAD_LETTER_WINDOW_MS, CLEARING_ACCOUNTS, CLEARING_RESIDUAL_THRESHOLD, clearingBalancesFromJournal, clearingBalancesFromMonthlyNet, paymentRoutingIssues, cashLedgerCoverageIssues};
