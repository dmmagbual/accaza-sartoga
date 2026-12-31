import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root=process.cwd();
const directory=path.join(root,'tests','static');
const expected=[
  '00-context.mjs',
  '10-syntax-rendering.mjs',
  '20-access-customer.mjs',
  '30-server-release.mjs',
  '40-operations-ui.mjs',
  '45-operations-ui-continued.mjs',
  '50-executable-regressions.mjs',
  '60-finance-books.mjs',
  '70-xss-reconciliation-summary.mjs'
];
const actual=fs.readdirSync(directory).filter(name=>name.endsWith('.mjs')).sort();
if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error(`Static-check module inventory drifted: ${actual.join(', ')}`);
const runner=fs.readFileSync(path.join(root,'tests','static-check.mjs'),'utf8');
let combined='';
for(const file of expected){
  const source=fs.readFileSync(path.join(directory,file),'utf8');
  combined+=source+'\n';
  if(Buffer.byteLength(source,'utf8')>50000)throw new Error(`Static-check domain regrew beyond 50 KB: ${file}. Split it at a statement boundary into a new module (see 45-operations-ui-continued.mjs).`);
  // Early warning (Sep 2026): above 95% of the bound, split before the next guard blocks a release.
  if(Buffer.byteLength(source,'utf8')>47500){const message=`tests/static/${file} is ${Buffer.byteLength(source,'utf8')} bytes of its 50 KB bound. Split it before adding more guards.`;console.warn('STATIC MODULE SIZE WARNING: '+message);if(process.env.GITHUB_ACTIONS)console.log(`::warning file=tests/static/${file}::${message}`);}
  if(file!=='00-context.mjs'&&!runner.includes(`./static/${file}`))throw new Error(`Static-check runner omits domain: ${file}`);
}
if((combined.match(/\bfail\(/g)||[]).length!==583)throw new Error('Static-check failure-guard inventory changed from the reviewed baseline of 583');
if((combined.match(/spawnSync\(/g)||[]).length!==33)throw new Error('Static-check executable-check inventory changed from the reviewed baseline of 33');
const guardSource=combined.split(/\r?\n/).filter(line=>/\bfail\(|spawnSync\(/.test(line)).map(line=>line.trim()).join('\n');
const guardDigest=crypto.createHash('sha256').update(guardSource).digest('hex');
// Sep 2026: the Phase 6 customer-runtime and Phase 4C admin-core size guards now read their ceilings from
// tests/bundle-budgets.mjs instead of separate literals; guard count and every other guard line are unchanged.
// Sep 2026 (year-end close): the Books carry marker became openingCarry(month, because the carry now
// also takes the balance-sheet year; the guard's meaning is unchanged.
// Sep 2026 (receipt integrity): four reviewed guards require structured sold-menu lines, hide
// recipe-like options, preserve grouped legacy details, and reject mojibake in the print source.
// Sep 2026 (receipt parity): two reviewed guards require Completed Orders to use the same priced
// customer receipt as Shift Orders and prevent the retired kitchen-ticket template from returning.
// Sep 2026 (Rewards at the till): one reviewed guard now also requires the completed-sale reset to
// drop the attached Rewards member, so the next customer can never be credited for this sale. The
// guard count is unchanged at 554 - this is the same assertion, widened, not a new or weaker one.
// Sep 2026 (Rewards redemption): that same guard now pins posLoyaltyFinalize(oid) in the completed-sale
// sequence instead of posLoyaltyReset(). A finished sale must CLOSE the claimed reward against its
// order id, not release it - releasing would hand the stamps back for a drink already handed over.
// Still the same single guard, still 554.
// Oct 2026 (App Check lever): five new reviewed guards in 30-server-release.mjs pin enforcement to
// the committed defaults in src/functions/00-app-check-flags.js. The Functions bundle is a plain
// concatenation, so a flag declared after the first onCall options object that reads it is still in
// the temporal dead zone and throws at load. The guards therefore require the staff flag to be
// declared before any enforceAppCheck: use, require the order flag to keep its own committed default
// rather than inheriting the staff flag (so the staff surface can enforce while the public order path
// stays in monitor mode), and require process.env to be read exactly twice so no callable can drift
// back to a private raw read. Reviewed guard count 554 -> 559; executable checks unchanged at 33.
// Oct 2026 (deploy retry): the two reviewed --force guards were reshaped, not weakened, so both
// firebase deploy steps can retry once after a transient Cloud Functions API error. The count guard
// used to require exactly one --force line; it now requires that every --force deploy targets the
// shared "$only" list and that the list is still exactly the 44 idempotent retry functions, and the
// full-deploy guard now checks every full deploy line rather than only the first. Guard count is
// unchanged by this reshape.
// Oct 2026 (staff App Check observability): one reviewed guard requires the shared staff
// authorization boundary to log only the signed-in uid, resolved role and Boolean App Check
// presence. This measures every real staff callable before enforcement without exposing tokens or
// adding an anonymous telemetry endpoint. Reviewed guard count 559 -> 560.
// Oct 2026 (safe update delivery): the existing PWA update guard now pins the shared update-ready
// event instead of a second direct-reload bar. The guard count is unchanged.
// Oct 2026 (BIR tax compliance Phase 1): the server sales-reconciliation guard's orderNetSales
// marker now includes the taxSettings argument, so net sales must be derived under the effective
// tax regime rather than ignoring tax. Same single guard, widened, not weakened; count 560.
// Oct 2026 (Purchases & Payments Task 0.1): the existing role-landing guard now pins Finance
// to the consolidated Purchases & Payments group first, with Cash & Controls as its fallback.
// Same single guard, widened for the approved navigation; count and executable checks unchanged.
// Oct 2026 (custody-trigger deployment): one new guard requires the workflow to retire only the
// known obsolete custody projection function, and to fail closed when list/delete does not succeed.
// Reviewed guard count 560 -> 561.
// Oct 2026 (Books build 153): the offline-cache guard pins the new exact lazy bundle URL.
// Assertion meaning and reviewed guard count remain unchanged.
// Oct 2026 (unexplained shortage treatment): the unified cash-difference guard now also requires
// the Admin treatment selector to expose the server-authorized unexplained-shortage route.
// Assertion meaning is widened; reviewed guard count remains unchanged.
// Oct 2026 (Finance Books integrity Stage 1): three new reviewed guards pin commitFinancial's
// balance assertion at the write choke-point and retry:true on both journal mirror triggers, so a
// transient trigger failure redelivers (bounded) instead of silently dropping a journal or COGS leg.
// Reviewed guard count 561 -> 564; executable checks unchanged at 33.
// Oct 2026 (Finance Books integrity Stage 2): three new reviewed guards pin the deterministic
// rebuild projection and the COGS reversal pseudo-movement (gated on inventoryReversed), so a
// voided/refunded order reverses its Books COGS leg and the rebuild folds every movement symmetrically.
// Reviewed guard count 564 -> 567; executable checks unchanged at 33.
// Oct 2026 (Finance Books integrity Stage 3): two new reviewed guards pin the append-only revision
// history of in-place journal edits (cash-journal edit and reclassification), so a future edit can
// never overwrite a posted revision or drop the before/after history.
// Reviewed guard count 567 -> 569; executable checks unchanged at 33.
// Oct 2026 (Finance Books integrity Stage 4/5): three new reviewed guards pin the control audit's
// AR/AP/supplier-advances reconciliation, the date-anchored register float entry, and the client
// manual-journal net-sales boundary.
// Reviewed guard count 569 -> 572; executable checks unchanged at 33.
// Oct 2026 (deploy batching): the retry-acknowledgement --force guard now requires the shared
// "$batch_list" split from "$only" (PR #730/#732 hit the region Cloud Run CPU quota with a single
// --force pass). Assertion meaning unchanged; guard count stays at 572.
// Oct 2026 (payable batch cash-flow label): one new reviewed guard pins payable_paid_batch to the
// supplier-payment category so batch bill payments are not mislabeled as other cash out.
// Reviewed guard count 572 -> 573; executable checks unchanged at 33.
// Oct 2026 (region Cloud Run CPU quota): the deploy guard now also requires small acknowledgement
// batches with a pause between bursts, and an instance ceiling on the four catalog-version triggers
// that failed every quota-degraded deploy. These assertions replace nothing: they are new guards,
// reviewed against the failed runs (#730/#732, #739 attempt 1, runs 411/412).
// Reviewed guard count 573 -> 577; executable checks unchanged at 33.
// Oct 2026 (backup memory): the backup memory safeguard asserts a FLOOR (at least 512 MiB) instead of the
// literal "512MiB", because the snapshot outgrew it and the container was killed at 517-555 MiB used. Same
// single guard, still one fail() on the same line; count stays 577 and executable checks stay 33.
// Oct 2026 (register cash is not a spending source): the Purchase Balance Sheet cash-account guard
// now expects the live-register label and its disabled reason instead of "available above float",
// because the live register was removed from every spending source. Same single guard, widened for
// the approved change; guard count stays at 577 and executable checks stay at 33.
// Oct 2026 (Books 154, account number): one reviewed guard line in tests/static/30-server-release.mjs
// now pins the deferred Finance Books bundle to its new cache key (controlled-transactions.js?v=154)
// after Books was rebuilt to record an account number on each cash account. Same guard, same meaning;
// guard count stays at 577 and executable checks stay at 33.
// Oct 2026 (payment channel classification): the same reviewed guard in
// tests/static/30-server-release.mjs now pins the deferred Finance Books bundle to
// controlled-transactions.js?v=155, because Books was bumped to 155 so Finance Books stops serving a
// pre-fix copy of the shared sales authority from its old ?v=154 browser cache. Guard count stays at
// 577 and executable checks stay at 33.
// Oct 2026 (shift reference format): the durable shift-reference guard in 40-operations-ui.mjs
// now pins shiftReferenceFor instead of createShiftReference. createShiftReference was dead code
// no source called, and it still emitted the retired SHIFT-<date>-<initials>-<token> shape, so the
// guard protected nothing. Its replacement is the function that actually issues a new shift's
// reference at shift open. Same guard, same assertion strength; guard count stays 577 and
// executable checks stay at 33.
// Oct 2026 (owner release policy, 15 Oct): the Phase 6 customer-runtime and Phase 4C admin-core
// guards now fail only when the module is missing; their size check became a console warning,
// because byte ceilings are a gauge and only the POS emergency reserve may block a release (see
// tests/bundle-budgets.mjs). Reviewed guard count unchanged at 577; executable checks unchanged.
// Oct 2026 (void posts on sale date, Books 156): the same reviewed guard in
// tests/static/30-server-release.mjs now pins the deferred Finance Books bundle to
// controlled-transactions.js?v=156, because Books was bumped to 156 for the void sale-date repair
// screen. Same guard, same meaning; guard count stays at 577 and executable checks stay at 33.
// Oct 2026 (void sale-date visibility, Books 157): the same guard now pins
// controlled-transactions.js?v=157 after the Books bump for the always-visible Repair date mismatches
// button. Same guard, same meaning; guard count stays at 577 and executable checks stay at 33.
// Oct 2026 (register float dated postings, admin 699): the Register cash-float guard in
// tests/static/60-finance-books.mjs now pins the dated design: the baseline anchored to
// 26 Aug 2026, dated change entries, the closed-period check over every affected month, the
// pending-claim retry, the live-float re-read, the Books-vs-live Exception Center check and the
// rebuild reconciliation. The old registerFloatControlEntry(amount, at, control) signature is
// replaced by (amount, control), and the float date-anchor guard now pins the fixed 26 Aug date
// and the amount-only trigger return instead of the retired existingFloatEntry re-anchor. Same guards, stronger assertions; guard count stays at 577 and
// executable checks stay at 33.
// Oct 2026 (UAT environment switch, Books 158): the same guard in tests/static/30-server-release.mjs
// now pins controlled-transactions.js?v=158 after the Books bump for the Firebase environment switch
// in live-pos.mjs. Same guard, same meaning; guard count stays at 577 and executable checks stay at 33.
// 23 Oct 2026 (purchase date correction, admin 709): the Edit details guard in
// tests/static/45-operations-ui-continued.mjs no longer pins the retired "Use Amend to reverse and
// re-enter ... accounting date" text; it now pins the purchase-date field and its correct_date call.
// Same guard, stronger meaning; guard count stays at 577 and executable checks stay at 33.
// 23 Oct 2026 (Finance Books sign-in gate, Books 159): the guard in tests/static/30-server-release.mjs
// now pins controlled-transactions.js?v=159 after the Books bump. Same guard, same meaning; guard count
// stays at 577 and executable checks stay at 33.
// 23 Oct 2026 (live-pos.mjs size, Books 160): the server-function connectors moved unchanged from
// live-pos.mjs to finance-callables.mjs, so the Finance Books guard in tests/static/60-finance-books.mjs
// reads both files, and tests/static/30-server-release.mjs pins controlled-transactions.js?v=160. Same
// guards, same meaning; guard count stays at 577 and executable checks stay at 33.
// 23 Oct 2026 (cash over/short consolidation, Books 161): tests/static/30-server-release.mjs now pins
// controlled-transactions.js?v=161 after the Books bump. Same guard, same meaning; guard count stays at
// 577 and executable checks stay at 33.
// 24 Oct 2026 (Books startup capacity, Books 162): the same Admin-cache guard now pins both deferred
// bundles in dependency order: subledgers.js?v=162 and controlled-transactions.js?v=162. The app logic
// is byte-identical; only its delivery boundary changed. Guard count and executable checks stay unchanged.
// 27 Oct 2026 (Cash account setup relocation, Books 163): the same Admin-cache guard now pins the
// deferred Finance bundles at v163. The protected delivery boundary and guard count are unchanged.
// 25 Oct 2026 (Admin release capacity, Admin 713): the existing module-boundary guard now includes
// order-display.mjs after moving pure channel/outcome helpers out of admin-orders.mjs. Same guard,
// same boundary protection; guard count and executable checks stay unchanged.
// 26 Oct 2026 (Admin action-result clarity, Admin 715): the existing module-boundary guard accepts the
// versioned admin-orders.mjs import so a deployed button fix cannot reuse a stale nested module.
// Same boundary protection; guard count and executable checks stay unchanged.
// 28 Oct 2026 (Admin release capacity, Admin 716): the active-order item-list guard now reads
// order-card-parts.mjs, where orderItemsHtml moved unchanged (it takes escHtml as a parameter).
// Same markers, same meaning; guard count and executable checks stay unchanged.
// 29 Oct 2026 (A sale is a sale, Admin 723): the shared sales-authority guard now pins the new rule -- a
// completed sale counts whatever its payment status, and a payment marked not received reverses like a
// refund (refund=number(order.refundAmount)+unpaid(order)) -- instead of the old pending exclusion.
// Same guard, same count; guard count and executable checks stay unchanged.
// 30 Oct 2026 (Finance Books live chart, Books 164): the same Admin-cache guard now pins the deferred
// Finance bundles at v164. The chart applier moved back into app.js (tests/books-live-chart-check.mjs);
// the protected delivery boundary and guard count are unchanged.
// 30 Oct 2026 (management-assisted shift close, Admin 725): the existing fixed-float/Z-report guard
// now also pins the whole-drawer attestation and below-float confirmation. Same guard, stronger meaning;
// guard count stays at 577 and executable checks stay at 33.
// 31 Oct 2026 (Cloud Functions cold-start cost trim): three existing server-release guards now pin the
// lazy Storage loader and the merged onPosActiveShiftWritten trigger (closed-shift cleanup and the
// read-compare public order status), and the register-float guard pins the merged float sync. Same
// guards, same meaning; guard count stays at 577 and executable checks stay at 33.
// 2 Nov 2026 (POS launch measurement, Admin 735): the Phase 4 module-boundary guard now compares the
// source with cache-busting ?v= query strings removed, so history-pager can share one realtime-hub
// download instead of fetching a second copy. Same guards, same meaning; guard count stays at 577
// and executable checks stay at 33.
// 3 Nov 2026 (catalog module split, Admin 740): the Phase 4 module-boundary guard now pins the
// catalog module by path instead of the static-import literal, so it can be imported on demand after
// sign-in. Same guards, same meaning; guard count stays at 577 and executable checks stay at 33.
// 3 Nov 2026: the admin-only precache guard reads the Books build from release-manifest.json instead of a hardcoded number.
// 5 Nov 2026 (Invoice pending retired for new purchases, Admin 757): the Purchases review/GRNI UI guard
// pins the "Not paid yet? Choose On account." guidance instead of the retired "Invoice pending" radio label,
// and the payable reconciliation guard pins the On-account-only call (no new pending purchases).
// Same guards, same meaning; guard count stays at 577 and executable checks stay at 33.
// 15 Nov 2026 (App Check production override): four new guards in 30-server-release.mjs require production to ignore a runtime
// ENFORCE_APP_CHECK value and run the flag logic for production, UAT and unset cases; the staff-flag regex pins the new declaration.
// No existing guard was weakened. Guard count goes from 577 to 581 and executable checks stay at 33.
// 15 Nov 2026 (stock item type decides recipe use, Admin 764): the supply-classification guard pins the new
// inventoryIsRecipeType authority and the invNameKey name matcher instead of the retired
// recipeItem:isSupplyType(type)?false expression, and the Purchases guard pins the duplicate stock item message.
// No existing guard was weakened or removed. Guard count stays at 581 and executable checks stay at 33.
// 15 Nov 2026 (Stock Items Actions menu, Admin 766): the row-actions guard pins the single positioned
// Actions menu and its fixed-position panel instead of the retired five-column button grid, and a new
// guard requires every row action to survive inside the menu. Guard count goes from 581 to 582;
// executable checks stay at 33.
// 24 Dec 2026: one new guard in 30-server-release requires the deployment and quality workflows to use the
// same Java version. No existing guard was changed. Guard count goes from 582 to 583; checks stay at 33.
// 31 Dec 2026 (purchases and usage saved by the server, Admin 813): the purchase, new-item brand, fixed-asset and
// internal-usage guards pin the same IDs, accounts and links where they now live, in src/functions/50aa-stock-entries.js,
// instead of in the browser. No guard was removed or weakened. Guard count stays at 583; checks stay at 33.
// 31 Dec 2026 (hidden public website removed from Admin, Admin 815): the app-customer sign-in and order-tracker guards are
// replaced by one that keeps the public website out of admin.html; the public reservation guards read the customer site only;
// the Pages guard covers the build sources and a new one stops an exclusion from hiding a file a page loads; the Books period
// guard drops two unused markers. Guard count stays at 583; checks stay at 33.
if(guardDigest!=='df1f3d1fcef754d4697bba43e1063f4d3af482aa14f61133e2aa76da5c398890')throw new Error('Static-check guard source changed; review the assertion-level change and update the baseline deliberately');
for(const domain of ['syntax','access','release','operations','regressions','finance','summary'])if(!runner.includes(`name:'${domain}'`))throw new Error(`Static-check domain routing missing: ${domain}`);
console.log('PASS: all 583 static guards and 33 executable checks remain byte-equivalent and routed through bounded domain modules.');
