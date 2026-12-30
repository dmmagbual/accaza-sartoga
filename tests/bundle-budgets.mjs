// Single source of truth for every JavaScript byte budget (Sep 2026). The Phase 11 budget check
// and the Phase 6 / Phase 4C static guards all read these ceilings, so one file can never carry
// two different limits again.
// Budget policy (Sep 2026). A ceiling is a growth-review gate, not a measured device limit.
// When a bundle is re-baselined its ceiling is set about 5% above the reviewed size (rounded
// up to 100 bytes), so ordinary feature work does not stop a release. Once less than 2.5% of
// a ceiling is left, every run prints a warning (and annotates the GitHub check) so the bundle
// is split or its ceiling re-reviewed before it blocks. Ceilings are never raised automatically.
// A hard reserve is protected capacity inside a ceiling. Normal growth fails at the usable
// limit (ceiling minus reserve), so the reserve cannot be silently consumed by feature work.
// Owner decision (15 Oct 2026): a ceiling is a gauge, not a gate. Going past it prints a warning,
// annotates the GitHub check and shows on System Health > Release capacity, but never stops a
// release - with one exception. The POS keeps its protected emergency reserve as a hard stop, so
// an urgent till fix can always ship even after the POS bundle has grown. File size only affects
// how fast a screen opens; it never changes data, money or stock.
export const HARD_LIMIT_FILES=Object.freeze(['assets/js/admin/pos.js']);
export const isHardLimited=file=>HARD_LIMIT_FILES.includes(file);
export const BUDGET_WARN_ROOM=0.025;
// Any tracked runtime script at or above this size must have a ceiling below.
export const BUDGET_COVERAGE_MIN_BYTES=10000;
// Modules carved out of a guarded bundle keep a ceiling whatever their size.
export const SPLIT_MODULES=Object.freeze(['assets/js/admin/till-defaults.mjs','assets/js/admin/expiry-batches.mjs','assets/js/customer/feedback.mjs','assets/js/admin/audit-registers.mjs','assets/js/admin/report-coverage.mjs','assets/js/customer/public-reviews.mjs','assets/js/admin/order-rejection-dialog.mjs','assets/js/admin/chart-axes.mjs','assets/js/admin/daily-report-output.mjs','assets/js/admin/payout-audit.mjs','assets/js/admin/platform-item-picker.mjs','assets/js/admin/platform-order-entry.mjs','assets/js/admin/pnl-export.mjs','assets/js/admin/order-archive-panel.mjs','assets/js/admin/order-archive-eligibility.mjs','assets/js/admin/order-display.mjs','assets/js/admin/order-card-parts.mjs','assets/js/admin/payment-account-links.mjs','assets/js/admin/baking.js','assets/js/admin/baking-print.js','assets/js/admin/accaza-ai-manager.js','assets/js/customer/chatbot.mjs','assets/js/books/subledgers.js','assets/js/books/controlled-transactions.js']);
export const usableBudget=(maximum,reserve=0)=>maximum-reserve;
export const budgetState=(bytes,maximum,reserve=0)=>{
  const usable=usableBudget(maximum,reserve);
  return bytes>usable?'fail':usable-bytes<usable*BUDGET_WARN_ROOM?'warn':'ok';
};
export const BUNDLE_HARD_RESERVES=Object.freeze({
  // POS is the shop's lifeline. Keep 50 KB inaccessible to ordinary feature growth so a
  // release cannot use the last reviewed capacity before the module is split or re-assessed.
  'assets/js/admin/pos.js':50000
});
export const BUNDLE_BUDGETS=Object.freeze({
  'assets/js/admin/payables.js':24000,
  // HR attendance (Admin 776): workspace shell 35,359 bytes, lazy attendance workspace 13,245, tablet 11,037.
  'assets/js/hr.mjs':37200,
  'assets/js/hr-attendance-workspace.mjs':14000,
  'assets/js/hr-attendance.mjs':11600,
  'assets/js/admin/form-dialog.js':12300,
  // Also enforced by the Phase 6 customer-runtime guard in tests/static/10-syntax-rendering.mjs.
  // Sep 2026 re-baseline under the budget policy: reviewed 110,089 bytes (customer 85).
  // Oct 2026 (customer 96): the help chat moved to customer/chatbot.mjs (115,002 -> ~109,750 bytes).
  'assets/js/customer/core.mjs':115600,
  // Also enforced by the Phase 4C core guard in tests/static/30-server-release.mjs (formerly a
  // separate, tighter 126,000 ceiling). Sep 2026 re-baseline: reviewed 120,880 bytes (admin 611).
  // Oct 2026 (admin 646): Order Archive panel moved to order-archive-panel.mjs and 109 garbled
  // (double-encoded) characters repaired, 126,976 -> ~121,970 bytes. Ceiling unchanged.
  // 2 Nov 2026 (admin 737) re-baseline under the budget policy above: the 2.5% warning fired at
  // 123,825 bytes and stayed on for every release, so the owner set the ceiling ~5% above the
  // reviewed size instead of letting a gauge block work. Reviewed 124,019 bytes at 130,300; that
  // leaves 6,281 bytes (4.9%) of ordinary growth before the warning returns.
  'assets/js/admin/core.mjs':130300,
  // Build 491 adds stock-item archiving: a retire path for ledger items that cannot be deleted,
  // with the guards, pickers and filter that go with it.
  // Per-item pastry packaging overrides (Customize/Edit/Revert) add ~11.6 KB: private
  // packagingRules/item_<key> drafts, their editor, and Menu applicability wiring.
  // Build 498 adds completed-sale item correction before preparation: corrected-cart
  // checkout, server repricing, cash-refund controls, immutable inventory replacement,
  // linked receipt/audit evidence and explicit cashier feedback.
  // Keep the ceiling narrowly above the reviewed generated bundle.
  // Build 542 adds controlled cash-payment account selection while preserving split-payment routing.
  // Build 580 refreshes IndexedDB immediately before a forced shift-close health report,
  // preventing a stale browser count from blocking a cashier after all sales have synced.
  // Build 582 adds the shift crew till lock (join prompt, seller stamp on each sale).
  // Sep 2026 re-baseline under the budget policy above: reviewed 526,141 bytes (admin 611).
  // Build 615 (+23.0 KB, 526.3 -> 549.3 KB) adds the serving queue: left queue column, preparation
  // controls, Bar view, not-collected review and the close-of-shift review. The 2.5%
  // warning fired at 552,500; re-baselined under the budget policy to ~5% above the reviewed size.
  // Oct 2026 lifeline safeguard: reviewed at 575,062 bytes. The 650 KB envelope includes the
  // protected 50 KB reserve above, giving normal releases a 600 KB hard limit and 24,938 bytes
  // of usable growth at review time. Changing the reserve requires an explicit test update.
  // Oct 2026 (admin 647): unreachable code from the Recipes screens retired on 6 Sep (option
  // library, repair & restore incl. the COGS correction, consumables) and the Receive Stock and
  // brand-breakdown dialogs was deleted, 584,513 -> 527,670 bytes. Ceiling and reserve unchanged.
  'assets/js/admin/pos.js':650000,
  // Build 497 adds the visible cash-refund tag and preserved refund detail to shift reports.
  // +1.4 KB (Sep 2026): receipt images load on demand from pettyCashReceipts instead of riding
  // on every voucher in the Petty/Purchases listeners.
  // Build 540 adds the Cash Payments funding-account loading guard and in-place refresh.
  // Build 542 adds six server-validated cash-payment treatments and their audit fields.
  // Build 580 adds cashier handover and the bounded management recovery dialog.
  // Build 582 adds the shift crew panel, refused-sale recovery screen and per-seller Z lines.
  // Build 589 (+6.9 KB, 208.3 -> 215.1 KB): shift close no longer fails on a tablet blip; it waits,
  // retries once, tags the failed step, shows the server's automatic Z report and an in-page Z fallback.
  // Build 590 (+6.6 KB): every close ends with a Z report - provisional/exception/amended Z
  // rendering, the till-built provisional Z, and management follow-ups.
  // Build 596 (+3.4 KB, 220.0 -> 223.3 KB) replaces the dense payment-method form with
  // accessible summary cards and progressive configuration; no data read or listener is added.
  // Sep 2026 re-baseline under the budget policy above: reviewed 223,322 bytes (admin 611).
  // 30 Sep 2026 (+14.9 KB, 225.1 -> 240.0 KB) adds the Rewards stamps card to POS Settings:
  // the stamp list, the add/edit form and the fixed six-colour picker. It is config-only --
  // no listener and no loyalty history read -- and rides the already lazy-loaded register
  // bundle. Re-baselined under the budget policy to ~5% above the reviewed 240,003 bytes.
  // Sep 2026 re-baseline under the budget policy above: reviewed 223,322 bytes (admin 611).
// Oct 2026 (+25.5 KB, 240.0 -> 265.5 KB) adds BIR tax compliance: the dedicated Tax
// Compliance tab (VAT / percentage tax card with the BIR requirement checklist), the
// Company Information tab, and one-click quarterly 2550Q/2551Q return preparation with
// the annual accountant export. One-shot reads only (taxSettings, companyInfo,
// taxReturns history); no standing listener. Re-baselined under the budget policy to
// ~5% above the reviewed 265,488 bytes.
'assets/js/admin/audit-registers.mjs':5900, // 5 Nov 2026: read-only price history and cancelled invoice lists, loaded when opened; measured 5,052
'assets/js/admin/report-coverage.mjs':3200, // 5 Nov 2026: audit A-08 data coverage stamp; measured 2,712
'assets/js/admin/register-events.js':20000, // split from register.js 16 Dec 2026: event setup and results load when opened; measured 15,600
'assets/js/admin/register-tax.js':36000, // split from register.js 5 Nov 2026: Tax Compliance (owner-only) loads with its own tab; measured 31,865 source bytes
'assets/js/admin/register.js':319400, // reviewed 304,100; re-based 1 Nov 2026 (admin 733): the 300,000 review point was passed by 4,100 bytes after builds 728/731/732 added cashier features (verified-payment hold, in-page confirm, exact change and drawer recount). Trim cannot restore it -- no section declares an unreachable function and comments are only 9.7 KB (3.2%) -- and the helper-migration split is still deferred (reverted 13 Oct 2026; see docs/plans/register-bundle-headroom.md), so under the budget policy above the ceiling is set ~5% above the reviewed size. The bundle is generated from fifteen INTERDEPENDENT sections -- eager sections call helpers defined in the same or a later file (60-operations-shift-review calls shiftSales and openShiftReview from 90-shift-review-export; the always-on discrepancies subscription calls updateDiscBadge and discList from 30-discrepancy-controls) -- so a split is not a build-config change but a helper migration across the cashier's screen.
  // Build 527 secures completed-sale corrections while retaining the sales reconciliation bridge;
  // retain a narrow ceiling above the reviewed generated bundle.
  // Build 533 replaces Stock Value's whole-journal listener with monthly totals plus the
  // current month (about 0.4 KB of loader code in exchange for ~0.5 MB per tab open).
  // Build 547 decouples the opening-balance and gain/loss reconciliation buttons so each
  // gates on its own server precondition instead of a shared check that silently re-hid
  // the opening-balance repost whenever 1290 carried a balance (regression of PR #171).
  // Build 566 keeps compact, validated monthly summaries before reporting.
  // summaries and a bounded live-order merge. The extra renderer code prevents an
  // unbounded historical download and stays under this reviewed narrow ceiling.
  // Build 569 adds weekly, peak-hour, and menu-level drink views from the same
  // compact summaries, replacing the obsolete renderer without raw-order reads.
  // Build 574 adds MTD/YTD cashier, weekday and peak-hour rendering on the
  // bounded monthly summary. The module remains lazy-loaded under Analytics.
  // Build 580 adds source-coverage gating plus the compact Top drinks panel and
  // in-cell comparison bars; it does not add any historical-order download.
  // Build 585 adds the reviewed MTD/YTD cashier pies, Top 12 grid, dual thin
  // peak-hour bars and weekday trend lines without adding another data read.
  // Reviewed generated size: 180,306 bytes; the module remains Analytics-only.
  // Sep 2026 re-baseline under the budget policy above: reviewed 180,598 bytes (admin 611).
  // Oct 2026 (admin 646): Daily Report print view and Excel export moved to
  // daily-report-output.mjs, 187,556 -> 177,411 bytes. Ceiling unchanged.
  // Dec 2026 (admin 802): the unreachable raw-order renderer was deleted. Ceiling unchanged.
  'assets/js/admin/analytics.js':189700,
  'assets/js/admin/finance.js':75000,
  // Build 106 adds consistent interactive feedback to Finance Books buttons.
  // Build 110 adds only the AP-page hooks; its 6 KB form remains isolated below.
  // Build 115 adds supplier-advance details for account 1115.
  // Build 115 generated bundle is 205,505 bytes after the account-1115 drilldown;
  // retain a narrow ceiling so future Finance Books growth requires review.
  // Build 119 adds supplier-level AP balances, invoice payment history and bounded
  // partial-payment controls without adding another Firebase listener.
  // Books 124 adds the read-only original-journal viewer to every subsidiary
  // ledger row, exposing both entry legs without any additional Firebase read.
  // Sep 2026 re-baseline under the budget policy above: reviewed 223,307 bytes (books 132).
  'assets/js/books/app.js':199100, // startup bundle; 40-subledgers.js, 50-controlled-transactions.js and its 55-payable-batch decorator load only on controlled routes
  'assets/js/books/subledgers.js':71000, // reviewed 67,550; AR/AP renderer loads before its batch-payment decorator and the controlled tools
  'assets/js/books/controlled-transactions.js':49400, // reviewed 46,956; loaded on controlled Books routes only
  // Build 110 isolates the owner-only supplier AP cutover form from the core Books bundle.
  'src/books/opening-payables.js':7500,
  // Oct 2026 coverage (tests/bundle-coverage-check.mjs): every runtime script of 10 KB or more,
  // and every module split out of a guarded bundle, carries its own ceiling, so growth cannot
  // escape review by living in an unbudgeted file. Set ~5% above the reviewed size (rounded up
  // to 100 bytes) under the budget policy above.
  'assets/js/admin/rewards.js':94000, // reviewed 89,504
  'assets/js/admin/operations-dashboard.js':72400, // reviewed 68,880
  'assets/js/customer/qr-encoder.mjs':55400, // reviewed 52,722
  'assets/js/admin/catalog-admin.mjs':43800, // reviewed 41,684
  'assets/js/admin/overview-insights.mjs':42100, // reviewed 40,065
  'assets/js/admin/realtime-hub.mjs':36700, // reviewed 34,948
  'assets/js/customer/rewards.js':34700, // reviewed 32,991
  'assets/js/admin/sales-history.js':30000, // reviewed 28,541
  'assets/js/admin/live-operations.js':13500, // 16 Dec 2026 event booth cards; reviewed 11,253
  'assets/js/admin/reservations.mjs':28300, // reviewed 26,945
  'assets/js/books/live-pos.mjs':29500, // reviewed 26,882; re-based 13 Oct 2026; 23 Oct 2026: server-function connectors split to finance-callables.mjs, now 26,346
  'assets/js/books/finance-callables.mjs':3500, // 23 Oct 2026 split from live-pos.mjs (connectors, text unchanged); reviewed 3,301
  'assets/js/books/bank-reconciliation.mjs':37500, // 24 Dec 2026 new screen, loaded only when its tab opens; reviewed 35,067
  'assets/js/admin/undeposited.js':28100, // reviewed 26,670
  'assets/js/admin/staff-access.js':27600, // reviewed 25,250; re-based 13 Oct 2026: hand-written file, no sections to split, growth headroom restored
  'assets/js/shared/costing.js':23400, // reviewed 22,196
  'assets/js/admin/historical-period-store.mjs':20900, // reviewed 19,832
  'assets/js/admin/accaza-ai.js':19100, // reviewed 18,117; 16 Oct 2026: manager tools split out, now 11,854
  'assets/js/admin/accaza-ai-manager.js':8500, // 16 Oct 2026 split from accaza-ai.js (Operations Manual editor, Log issue); reviewed 8,004
  'assets/js/admin/packages.js':17500, // reviewed 16,576
  'assets/js/admin/admin-orders.mjs':15100, // reviewed 12,831 (29 Oct 2026): archive eligibility split out; order cards and bulk-archive results remain
  'assets/js/admin/order-rejection-dialog.mjs':2600, // split from admin-orders.mjs 5 Nov 2026 (website rejection with payment outcome), measured 2,046
  'assets/js/admin/order-archive-eligibility.mjs':3900, // reviewed 2,999; client explanation mirrors server archive protections
  'assets/js/shared/sales-authority.js':11500, // reviewed 10,1xx (29 Oct 2026): shared sale recognition now counts unverified sales and the unpaid-sale reversal
  'assets/js/admin/order-card-parts.mjs':4200, // reviewed 3,595; payment badge, verification policy, item list
  'assets/js/admin/order-display.mjs':1700, // reviewed 1,359; shared channel labels and archive outcomes
  'assets/js/admin/uncosted-sales.js':13600, // reviewed 12,896
  // Oct 2026 (admin 683): the Baking screen moved out of the POS bundle entirely, so the POS
  // ceiling and its 50 KB reserve are untouched. Reviewed at 26,105 bytes after each ingredient
  // line gained an editable recipe unit (Ingredient · Recipe unit · Quantity · Cost · Total cost).
  'assets/js/admin/baking.js':27400, // 16 Oct 2026: printable batch card split out, now 25,620
  'assets/js/admin/baking-print.js':2400, // 16 Oct 2026 split from baking.js; reviewed 2,215
  'assets/js/admin/channel-pricing.js':13400, // reviewed 12,727
  'assets/js/shared/serve-style-plan.js':13200, // reviewed 12,543
  'assets/js/admin/daily-report-output.mjs':11600, // reviewed 11,033
  'assets/js/admin/payout-audit.mjs':9100, // reviewed 7,833; settled payout audit view and print (29 Oct 2026)
  'assets/js/admin/platform-item-picker.mjs':14500, // menu picker for platform orders keyed from Payouts (29 Dec 2026); 30 Dec 2026: order entry split out, now 11,691
  'assets/js/admin/expiry-batches.mjs':8000, // 31 Dec 2026 expiry view, kept out of pos.js
  'assets/js/admin/till-defaults.mjs':7000, // 30 Dec 2026 Recipes-only till default panel, kept out of pos.js
  'assets/js/admin/platform-order-entry.mjs':4600, // 30 Dec 2026 split from platform-item-picker.mjs (missed-order number, date and discounts); reviewed 4,316
  'assets/js/admin/pnl-export.mjs':5000, // reviewed 4,290; P&L CSV export (29 Oct 2026)
  'assets/js/admin/order-archive-panel.mjs':5600, // reviewed 5,278
  'assets/js/admin/chart-axes.mjs':1400, // reviewed 1,254; admin 703 carved the chart axis helpers out of overview-insights.mjs
  'assets/js/admin/payment-account-links.mjs':4900, // reviewed 4,586; admin 675 moved it out of core.mjs to keep that guarded bundle inside its budget
  'assets/js/customer/feedback.mjs':3600, // split from customer core 5 Nov 2026 (contact and feedback forms)
  'assets/js/customer/public-reviews.mjs':4800, // split from customer core 5 Nov 2026 (public reviews), measured ~4,150
  'assets/js/customer/chatbot.mjs':6100, // reviewed 5,717
});
