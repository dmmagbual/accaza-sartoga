/* Payment method grouping — regression guard.

   The POS writes a payment's method as "Bank Transfer · BDO" when a receiving account resolves
   and plain "Bank Transfer" when it does not (`src/admin/pos/00-shared-state.js` resolvedPayment).
   Every report that totalled by that label therefore split one method across two rows —
   "Bank Transfer · BDO ₱985" beside "Bank Transfer ₱440", "GCash · G-Cash" beside "GCash".

   The bare method is already stored as paymentMethod. Totals must key on it, never on the label. */
import fs from 'node:fs';
import path from 'node:path';
const root = path.join(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const failures = [];
const must = (source, marker, message) => { if (!source.includes(marker)) failures.push(message); };
const check = (condition, message) => { if (!condition) failures.push(message); };

/* ---------- executable: the real shared resolver ---------- */
const win = {};
new Function('window', read('assets/js/shared/sales-authority.js'))(win);
const key = win.AccazaSales.paymentKey;

check(key({method:'Bank Transfer · BDO', paymentMethod:'Bank Transfer', receivingAccountName:'BDO'}) === 'Bank Transfer',
  'A suffixed payment must key on its stored bare method.');
check(key({method:'Bank Transfer'}) === 'Bank Transfer',
  'An unsuffixed legacy payment must key on the same method.');
check(key({method:'GCash · G-Cash', receivingAccountName:'G-Cash'}) === 'GCash',
  'A legacy payment with no paymentMethod field must have its account suffix trimmed.');
check(key('Bank Transfer · BDO') === 'Bank Transfer',
  'An order-level payment label string must resolve the same way.');
check(key('Cash') === 'Cash' && key({method:'Cash'}) === 'Cash',
  'Cash must stay Cash — the Z-report reads byMethod.Cash for shift reconciliation.');
check(key(null) === 'Other' && key({}) === 'Other',
  'A missing payment must fall back to Other rather than an empty bucket.');
check(key('grabfood') === 'GrabFood' && key('GrabFood') === 'GrabFood',
  'Legacy GrabFood casing must resolve to one channel.');
check(key('foodpanda') === 'FoodPanda' && key('FoodPanda') === 'FoodPanda',
  'Legacy FoodPanda casing must resolve to one channel.');
check(key('ewalletgcash') === 'GCash' && key('gcashgcash') === 'GCash',
  'Legacy wallet/account concatenations must resolve to GCash.');
check(key('banktransferbdo') === 'Bank Transfer',
  'A legacy bank-transfer/account concatenation must resolve to Bank Transfer.');

/* The reported symptom, end to end: two labels, one row. */
const payments = [
  {method:'Bank Transfer · BDO', paymentMethod:'Bank Transfer', amount:985},
  {method:'Bank Transfer', amount:440},
  {method:'GCash · G-Cash', receivingAccountName:'G-Cash', amount:460},
  {method:'GCash', amount:605},
  {method:'Cash', amount:5230},
];
const mix = {};
payments.forEach((p) => { const k = key(p); mix[k] = (mix[k] || 0) + p.amount; });
check(Object.keys(mix).length === 3, `One row per method expected, got ${Object.keys(mix).length}: ${Object.keys(mix).join(', ')}`);
check(mix['Bank Transfer'] === 1425, `Bank Transfer must total 985 + 440 = 1425, got ${mix['Bank Transfer']}`);
check(mix['GCash'] === 1065, `GCash must total 460 + 605 = 1065, got ${mix['GCash']}`);
check(mix['Cash'] === 5230, 'Cash must be unaffected.');

/* ---------- the rail is not a channel: the wallet that received the money is ---------- */
const winAlias = {__posSettings:{payMethods:[{name:'Cash',cash:true},{name:'Bank Transfer'},{name:'E-Wallet',aliases:['GCash','PayMaya']}]}};
new Function('window', read('assets/js/shared/sales-authority.js'))(winAlias);
const aliasKey = winAlias.AccazaSales.paymentKey, account = winAlias.AccazaSales.paymentAccount;

check(aliasKey({method:'E-Wallet \u00b7 G-Cash', paymentMethod:'E-Wallet'}) === 'GCash',
  'An e-wallet sale must report the wallet that received the money, not the E-Wallet rail.');
check(aliasKey({method:'E-Wallet \u00b7 PayMaya', paymentMethod:'E-Wallet'}) === 'PayMaya',
  'The second wallet under the same rail must report as itself, or two wallets collapse into one row.');
check(aliasKey({method:'GCash \u00b7 G-Cash', receivingAccountName:'G-Cash', paymentMethod:'GCash'}) === 'GCash',
  'A sale posted under the wallet name must land in the same channel as one posted under the rail.');
check(aliasKey('gcash') === 'GCash' && aliasKey('paymaya') === 'PayMaya',
  'A resolved wallet key must not be folded into the rail by the method alias list.');
check(aliasKey('ewallet') === 'E-Wallet',
  'A summary key that names no wallet must still report the rail rather than guess a wallet.');
check(aliasKey({method:'E-Wallet \u00b7 ShopeePay', paymentMethod:'E-Wallet', receivingAccountName:'ShopeePay'}) === 'ShopeePay',
  'A wallet no allowlist knows must still report by its own name, or a third wallet disappears into the rail.');
check(aliasKey({method:'E-Wallet', paymentMethod:'E-Wallet', receivingAccountName:'E-Wallet'}) === 'E-Wallet',
  'A rail whose account merely repeats the rail name is not a wallet.');
check(aliasKey({method:'Bank Transfer \u00b7 Maya', paymentMethod:'Bank Transfer', receivingAccountName:'Maya'}) === 'Bank Transfer',
  'A bank account whose name looks like a wallet must stay on its bank method.');
check(aliasKey({method:'Bank Transfer \u00b7 BDO', paymentMethod:'Bank Transfer'}) === 'Bank Transfer',
  'A bank method must be untouched by the wallet rule.');
check(aliasKey({method:'E-Wallet \u00b7 BDO', paymentMethod:'E-Wallet', receivingAccountId:'acc_bdo'}, null, {acc_bdo:{name:'BDO',type:'bank'}}) === 'E-Wallet',
  'Only a wallet account may replace the rail: a bank account on an e-wallet rail stays the rail.');
check(account({method:'GCash \u00b7 G-Cash', receivingAccountName:'G-Cash'}) === 'G-Cash'
   && account({method:'E-Wallet \u00b7 PayMaya'}) === 'PayMaya'
   && account({method:'Cash'}) === '',
  'The receiving account must resolve from the stored name, or the label suffix for legacy rows.');

/* Merging the channels must not lose which wallet took the money. */
const wallet = [
  {method:'E-Wallet \u00b7 G-Cash', paymentMethod:'E-Wallet', receivingAccountName:'G-Cash', amount:605},
  {method:'E-Wallet \u00b7 PayMaya', paymentMethod:'E-Wallet', receivingAccountName:'PayMaya', amount:460},
];
const rolled = {}, byAccount = {};
wallet.forEach((p) => { const k = aliasKey(p); rolled[k] = (rolled[k]||0) + p.amount; (byAccount[k] = byAccount[k] || {})[account(p)] = p.amount; });
check(rolled['GCash'] === 605 && rolled['PayMaya'] === 460,
  `Each wallet must keep its own row, got ${JSON.stringify(rolled)}`);
check(rolled['E-Wallet'] === undefined, 'No sale may report under the rail once its wallet is known.');
check(byAccount['GCash'] && byAccount['GCash']['G-Cash'] === 605 && byAccount['PayMaya'] && byAccount['PayMaya']['PayMaya'] === 460,
  `The receiving-account split must survive the rail-to-wallet resolution, got ${JSON.stringify(byAccount)}`);

/* ---------- online orders carry no receiving account; resolve it the way the ledger does ---------- */
const accounts = {
  acc_bdo:{name:'BDO', type:'bank', feedMethods:['Bank Transfer']},
  acc_gcash:{name:'G-Cash', type:'ewallet', feedMethods:['GCash']},
};
check(account({method:'GCash', amount:605}, accounts) === 'G-Cash',
  'An online GCash payment must resolve to the account whose feedMethods claims it — the same lookup Financial.accountForPayment uses for the ledger.');
check(account({method:'Bank Transfer'}, accounts) === 'BDO',
  'An online bank transfer must resolve the same way.');
check(account({method:'GCash · G-Cash', receivingAccountName:'G-Cash'}, accounts) === 'G-Cash',
  'A stored account name must still win over the lookup.');
check(account({receivingAccountId:'acc_bdo', method:'Bank Transfer'}, accounts) === 'BDO',
  'A stored account id must resolve to that account, mirroring accountForPayment.');
check(account({method:'Cash'}, accounts) === '',
  'Cash has no receiving account and must not be invented one.');
check(account({method:'GCash'}, {}) === '' && account({method:'GCash'}) === '',
  'With no accounts loaded the resolver must stay silent rather than guess.');

/* The dashboard scope must be registered or the cfAccounts listener silently never attaches. */
must(read('assets/js/admin/realtime-hub.mjs'), "cfAccounts:['dashboard'",
  'realtime-hub.mjs: cfAccounts must be in the dashboard scope, or Overview never receives the accounts map.');
must(read('assets/js/admin/core.mjs'), "subscriptionHub.subscribe('cfAccounts'",
  'core.mjs: Overview must subscribe to cfAccounts.');
must(read('assets/js/admin/core.mjs'), 'cashAccounts:overviewCashAccounts',
  'core.mjs: the accounts map must reach the Overview renderer.');

/* ---------- every surface that totals payments must use it ---------- */
must(read('assets/js/shared/sales-authority.js'), 'paymentKey:paymentKey',
  'sales-authority.js: paymentKey must be exported on AccazaSales.');
must(read('assets/js/admin/overview-insights.mjs'), 'groupSummaryPayments(summary.payments||{},window.AccazaSales)',
  'Overview compact Payment Split must combine historical summary aliases before rendering.');

for (const file of ['assets/js/admin/overview-insights.mjs']) {
  const s = read(file);
  must(s, 'method=window.AccazaSales.paymentKey(p)', `${file}: Payment Split must bucket on the resolved method.`);
  must(s, 'Number(refunds[label])', `${file}: the refund lookup must stay on the FULL label — refundPayments is keyed by it.`);
  must(s, 'window.AccazaSales.paymentAccount(p,accounts)', `${file}: Payment Split must resolve the receiving account against the accounts map.`);
  must(s, 'function accountLines(method)', `${file}: Payment Split must render the receiving-account breakdown under each method.`);
}
for (const file of ['assets/js/admin/register.js', 'src/admin/register/20-z-report-payment-methods.js']) {
  const s = read(file);
  must(s, 'function zMethodRows(z,cell)', `${file}: one shared row-builder must render the Z-report method + account rows.`);
  must(s, 'window.AccazaSales.paymentAccount(p,cashAccountsMap)', `${file}: the Z-report must resolve the receiving account against the accounts map.`);
  must(s, 'z.byMethodAccount[m][acct', `${file}: the Z-report must capture the receiving-account split.`);
  must(s, 'data-pmalias', `${file}: POS Settings must let an operator record the old names a method absorbs.`);
  must(s, 'data-pmrename', `${file}: POS Settings must offer a rename, or an operator has to delete and recreate a method and orphan its history.`);
  must(s, "if(pm[i].cash===true||old.toLowerCase()==='cash')", `${file}: the cash method must refuse a rename — Finance identifies cash by the literal name, so renaming it diverts cash to a suspense account.`);
  must(s, 'if(lower.indexOf(old.toLowerCase())<0)aliases.push(old);', `${file}: a rename must record the old name as an alias so posted sales keep reporting under the method.`);
  must(s, "feedMethods:list.concat([nm])", `${file}: a rename must teach the linked receiving accounts the new name, or bare-method payments stop mapping to an account.`);
  for(const marker of ['payment-method-card','data-pmconfigure','aria-expanded','payment-method-status','Who confirms payment?','Advanced: reporting history','data-pmact','data-pmpolicy','data-pmacct-add','data-pmacct-remove','data-pmalias','data-pmrename','data-pmdel'])must(s, marker, `${file}: simplified payment-method card lost ${marker}.`);
}
const paymentCss=read('assets/css/admin-backoffice.css');
for(const marker of ['.payment-method-card','.payment-method-switch input:checked+.payment-method-switch-track','.payment-method-settings[hidden]','.payment-method-status.attention','@media(max-width:440px)'])must(paymentCss,marker,`Payment-method responsive styling missing ${marker}.`);
must(paymentCss,'.payment-methods-shell{width:100%;max-width:none!important}','Payment-method settings card must align with the other POS Settings cards.');
for (const file of ['assets/js/admin/register.js', 'src/admin/register/60-operations-shift-review.js', 'src/admin/register/80-shift-lifecycle-zreport.js', 'src/admin/register/90-shift-review-export.js']) {
  must(read(file), "zMethodRows(", `${file}: this Z-report view must use the shared row-builder, not its own method loop.`);
}
for (const file of ['assets/js/admin/register.js', 'src/admin/register/20-z-report-payment-methods.js']) {
  must(read(file), 'z.byMethod[m]=(z.byMethod[m]||0)+amt',
    `${file}: the Z-report must total by resolved method, not by label.`);
}
// Analytics draws from the compact summaries, so the rule lives where live orders join them.
must(read('assets/js/admin/historical-sales-summary.mjs'), 'payment=sales.paymentKey({method:order.payment||"Unspecified"})',
  'historical-sales-summary.mjs: live orders must join the summary by payment method, not by label.');

if (failures.length) { console.error('Payment method grouping check failed:\n- ' + failures.join('\n- ')); process.exit(1); }
console.log('PASS: Payment Split, the Z-report and Analytics total by method, absorbed method names fold into their current classification, and the receiving-account split survives the merge.');
