// A sale is a sale (Danilo, 29 Oct 2026). Every POS sale posts to Finance Books when captured; an
// unverified e-payment waits in 1060 Payments Awaiting Verification until a manager verifies it
// (money to the bank on the statement date) or records it as not received (the unpaid share of
// the sale is reversed and its cost moves to 6120 Unpaid Sales Loss). Admin counts the same sales.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

const require = createRequire(import.meta.url);
const Financial = require('../functions/lib/financial.js');
const realWriteSafety = require('../functions/lib/write-safety.js');
let beforeAtomicUpdate = null;
const writeSafety = {...realWriteSafety, safeAtomicUpdate: async (database, writes) => { if (beforeAtomicUpdate) await beforeAtomicUpdate(database, writes); return realWriteSafety.safeAtomicUpdate(database, structuredClone(writes)); }};
const NOW = Date.parse('2026-10-29T15:00:00+08:00'), SALE_AT = Date.parse('2026-10-27T10:00:00+08:00');
const sale = (id, extra = {}) => Object.assign({id, source: 'pos', channel: 'instore', status: 'Completed', paymentStatus: 'pending', shiftId: 'SH-A', staff: 'Rya', syncedByUid: 'till_uid', payment: 'Bank Transfer', payments: [{method: 'Bank Transfer', amount: 560, ref: 'BT-1'}], subtotal: 560, total: 560, completedAt: SALE_AT, timestamp: SALE_AT, cogsSnapshot: 200, cogsCategorySnapshot: {beverage: 200}, inventoryDeducted: true}, extra);
const approval = (action, sourceId, amount, by = 'mgr2_uid', role = 'manager') => ({action, sourceId, amount, approvedBy: by, approvedRole: role, approvedEmail: `${by}@example.test`, expiresAt: NOW + 600000});
const db = createFakeDatabase({
  admins: {mgr_uid: 'manager', mgr2_uid: 'manager', sa_uid: 'superadmin', till_uid: 'manager'},
  cfAccounts: {bdo: {name: 'BDO', feedMethods: ['Bank Transfer', 'GCash']}},
  shifts: {'SH-A': {status: 'closed', accountUid: 'till_uid'}},
  shiftCrews: {'SH-A': {crew_uid: {staff: 'Ana'}}},
  accountingPeriods: {'2026-08': {status: 'closed'}},
  financialApprovals: {
    AP_VAL: approval('validate_payment', 'POS-V1', 560), AP_SELF: approval('validate_payment', 'POS-S1', 560, 'crew_uid'),
    AP_SA: approval('validate_payment', 'POS-S1', 560, 'crew_uid', 'superadmin'), AP_NR: approval('payment_not_received', 'POS-N1', 560),
    AP_EARLY: approval('validate_payment', 'POS-E1', 560), AP_SPLIT: approval('payment_not_received', 'POS-SP1', 360),
    AP_CM: approval('validate_payment', 'POS-CM1', 560), AP_LEG: approval('validate_payment', 'POS-LEG1', 560),
    AP_SV: approval('validate_payment', 'POS-SV1', 360), AP_CNR: approval('payment_not_received', 'POS-CNR1', 560),
    AP_W1: approval('validate_payment', 'POS-W1', 560), AP_W2: approval('payment_not_received', 'POS-W2', 560),
    AP_RACE_VAL: approval('validate_payment', 'POS-RACE1', 560), AP_RACE_NR: approval('payment_not_received', 'POS-RACE1', 560),
  },
  orders: {'POS-V1': sale('POS-V1'), 'POS-S1': sale('POS-S1'), 'POS-N1': sale('POS-N1'), 'POS-AR1': sale('POS-AR1'), 'POS-VD1': sale('POS-VD1', {completedAt: NOW - 3600000, timestamp: NOW - 3600000}), 'POS-E1': sale('POS-E1'),
    'POS-R1': sale('POS-R1', {paymentStatus: 'manager_validated'}), 'POS-SP1': sale('POS-SP1', {payment: 'Split', payments: [{method: 'Cash', amount: 200}, {method: 'Bank Transfer', amount: 360, ref: 'BT-9'}]}),
    'POS-C1': sale('POS-C1', {payment: 'GCash', payments: [{method: 'GCash', amount: 560, ref: 'GC-1'}]}),
    'POS-CM1': sale('POS-CM1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}),
    'POS-LEG1': sale('POS-LEG1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}),
    'POS-SV1': sale('POS-SV1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager', payment: 'Split', payments: [{method: 'Cash', amount: 200}, {method: 'Bank Transfer', amount: 360, ref: 'BT-SV'}]}),
    'POS-CNR1': sale('POS-CNR1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}),
    'POS-RACE1': sale('POS-RACE1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}),
    'POS-W1': sale('POS-W1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}),
    'POS-W2': sale('POS-W2', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}),
    'POS-W3': sale('POS-W3', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}),
    'POS-PR1': sale('POS-PR1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager', refundAmount: 100, refundPayments: {Cash: 100}}),
  },
  archivedOrders: {
    'POS-AUG1': Object.assign(sale('POS-AUG1', {completedAt: Date.parse('2026-08-15T11:00:00+08:00'), timestamp: Date.parse('2026-08-15T11:00:00+08:00')}), {status: 'Archived', prevStatus: 'Completed', archivedAt: Date.parse('2026-08-20T00:00:00+08:00')}),
  },
});
const {exports: fx} = loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}});
const req = (data, uid = 'mgr_uid') => ({auth: {uid, token: {email: `${uid}@example.test`}}, data});
const read = async (path) => (await db.ref(path).get()).val();
const trigger = async (id) => { const order = await read(`orders/${id}`); await fx.onOrderFinancialPosting({params: {orderId: id}, data: {before: {val: () => null}, after: {val: () => order}}}); };
const lines = (mv, account) => (mv && mv.lines || []).filter((l) => l.account === account).reduce((s, l) => Financial.money(s + Number(l.debit || 0) - Number(l.credit || 0)), 0);

// 1. Captured -> posted: revenue on the sale date, the unverified payment in 1060, no bank, no Cash Flow.
for (const id of ['POS-V1', 'POS-S1', 'POS-N1', 'POS-VD1', 'POS-SP1', 'POS-C1', 'POS-CM1', 'POS-SV1', 'POS-CNR1', 'POS-RACE1']) await trigger(id);
const s1 = await read('financialMovements/sale_POS-V1');
assert.ok(s1, 'an unverified POS sale posts when captured');
assert.equal(lines(s1, 'asset:payment_verification'), 560, 'the unverified payment is debited to 1060');
assert.equal(lines(s1, 'asset:cash_account:bdo'), 0, 'nothing reaches the bank before verification');
assert.equal(Object.values(await read('cfLedger') || {}).length, 0, 'no Cash Flow entry before verification');
assert.equal((await read('paymentVerificationQueue/POS-V1')).amount, 560, 'the payment is queued for verification');
assert.equal(s1.occurredAt, SALE_AT, 'posted on the sale date');

// 1b. Cashier verification is still manager-pending: it stays in 1060 and creates no bank/Cash Flow.
const cmSale = await read('financialMovements/sale_POS-CM1');
assert.equal(lines(cmSale, 'asset:payment_verification'), 560, 'cashier-only verification must remain in 1060');
assert.equal(lines(cmSale, 'asset:cash_account:bdo'), 0, 'cashier-only verification must not reach the bank');
assert.ok(await read('paymentVerificationQueue/POS-CM1'), 'cashier-only verification must remain in the manager queue');
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-CM1', approvalId: 'AP_CM'}));
assert.equal(lines(await read('financialMovements/payver_POS-CM1'), 'asset:payment_verification'), -560, 'manager validation clears 1060');
assert.equal(lines(await read('financialMovements/payver_POS-CM1'), 'asset:cash_account:bdo'), 560, 'manager validation reaches the bank');

// 1c. Existing active reviews are reclassified without editing the old sale; archived reviews stay received.
const legacyOrder = await read('orders/POS-LEG1');
await db.ref('financialMovements/sale_POS-LEG1').set(Financial.orderPosting({...legacyOrder, paymentStatus: 'confirmed'}, {bdo: {feedMethods: ['Bank Transfer']}}, null));
await fx.processOrderAdjustment(req({action: 'prepare_payment_review', orderId: 'POS-LEG1'}));
const review = await read('financialMovements/payreview_POS-LEG1');
assert.equal(lines(review, 'asset:payment_verification'), 560, 'legacy active review is moved into 1060');
assert.equal(lines(review, 'asset:cash_account:bdo'), -560, 'legacy active review is removed from its posted bank');
assert.equal((await fx.processOrderAdjustment(req({action: 'prepare_payment_review', orderId: 'POS-LEG1'}))).duplicate, true, 'review preparation is idempotent');
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-LEG1', approvalId: 'AP_LEG'}));
assert.equal(lines(await read('financialMovements/payver_POS-LEG1'), 'asset:cash_account:bdo'), 560, 'legacy review returns to the manager-confirmed bank once');
const archivedAccepted = Financial.orderPosting(Object.assign(sale('ARCH-CM', {paymentStatus: 'cashier_verified'}), {status: 'Archived', prevStatus: 'Completed'}), {bdo: {feedMethods: ['Bank Transfer']}}, null);
assert.equal(lines(archivedAccepted, 'asset:payment_verification'), 0, 'archived cashier-verified sales remain accepted as received');
assert.equal(lines(archivedAccepted, 'asset:cash_account:bdo'), 560, 'archived accepted sales keep their bank posting');

// 1d. Split-tender manager approval binds to the electronic share, not the order total.
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-SV1', approvalId: 'AP_SV'}));
assert.equal(lines(await read('financialMovements/payver_POS-SV1'), 'asset:cash_account:bdo'), 360, 'only the electronic split reaches the bank');

// 1e. A manager may reject cashier-only evidence; refunds stay blocked until that outcome.
await assert.rejects(fx.processOrderAdjustment(req({action: 'refund', orderId: 'POS-CNR1', amount: 100, reason: 'test'})), /Verify this payment first/);
await fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-CNR1', approvalId: 'AP_CNR', reasonCode: 'no_transfer_found', note: 'Statement checked'}));
assert.equal(lines(await read('financialMovements/unpaid_POS-CNR1'), 'asset:payment_verification'), -560, 'cashier-only not-received clears 1060');
assert.equal((await read('orders/POS-CNR1')).paymentStatus, 'not_received');

// 1f. Validation and rejection share one per-order decision lock; only one outcome can post.
const race = await Promise.allSettled([
  fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-RACE1', approvalId: 'AP_RACE_VAL'})),
  fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-RACE1', approvalId: 'AP_RACE_NR', reasonCode: 'no_transfer_found', note: 'Statement checked'})),
]);
assert.equal(race.filter((result) => result.status === 'fulfilled').length, 1, 'only one payment decision may win');
assert.notEqual(!!(await read('financialMovements/payver_POS-RACE1')), !!(await read('financialMovements/unpaid_POS-RACE1')), 'validation and rejection movements are mutually exclusive');

// 1g. A pre-rule cashier review with an existing refund is fail-closed against double reversal.
const partial = await read('orders/POS-PR1');
await db.ref('financialMovements/sale_POS-PR1').set(Financial.orderPosting({...partial, paymentStatus: 'confirmed'}, {bdo: {feedMethods: ['Bank Transfer']}}, null));
await assert.rejects(fx.processOrderAdjustment(req({action: 'prepare_payment_review', orderId: 'POS-PR1'})), /already has a refund/);
await assert.rejects(fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-PR1', approvalId: 'AP_CNR', reasonCode: 'no_transfer_found', note: 'Statement checked'})), /already has a refund/);

// 2. Admin counts the same sale (shared sales authority), so Admin and Finance agree.
const ctx = {window: {}}; vm.createContext(ctx); vm.runInContext(fs.readFileSync('assets/js/shared/sales-authority.js', 'utf8').replace('(function(global){', '(function(global){').replace(/\}\)\(typeof window[^;]*;?\s*$/, '})(window);'), ctx);
const Sales = ctx.window.AccazaSales || ctx.AccazaSales;
assert.ok(Sales && Sales.qualifies(sale('X')), 'Admin counts an unverified completed sale');
assert.equal(Financial.recognizedSale(sale('X')), true);

// 3. Manager verification (QuickBooks bank deposit): Dr bank, Cr 1060, full amount, sale date, queue closed.
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-V1', approvalId: 'AP_VAL'}));
const pv = await read('financialMovements/payver_POS-V1');
assert.equal(lines(pv, 'asset:cash_account:bdo'), 560, 'verified money reaches the bank');
assert.equal(lines(pv, 'asset:payment_verification'), -560, '1060 is cleared');
assert.equal(pv.lines.length, 2, 'verification is one debit and one credit');
assert.equal(pv.occurredAt, SALE_AT, 'dated on the sale date');
assert.equal(await read('paymentVerificationQueue/POS-V1'), null, 'the queue row closes');
assert.equal(Object.values(await read('cfLedger') || {}).filter((r) => r.ref === 'POS-V1').length, 1, 'Cash Flow records the receipt once');
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-V1', approvalId: 'AP_VAL'})).catch(() => {});
assert.equal(lines(await read('financialMovements/payver_POS-V1'), 'asset:cash_account:bdo'), 560, 'a retry never posts the receipt twice');

// 3b. Flexible like a Xero/QuickBooks deposit: the verifier may choose the account the money landed in.
{const chosen = Financial.verificationPosting(sale('C1'), {bdo: {feedMethods: ['Bank Transfer']}, gcash: {name: 'GCash'}}, {clearing: 560, accountId: 'gcash'});
assert.equal(lines(chosen, 'asset:cash_account:gcash'), 560, 'the chosen receiving account gets the money');
assert.equal(lines(chosen, 'asset:cash_account:bdo'), 0);}

// 4. Separation of duties: the sale's cashier or crew cannot verify; a super admin can (flagged).
await assert.rejects(fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-S1', approvalId: 'AP_SELF'})), /cannot verify or reject its payment/);
assert.equal((await read('financialApprovals/AP_SELF')).usedAt, undefined, 'a refused verifier does not use up the approval');
beforeAtomicUpdate = async (database, writes) => {
  if (!writes['financialMovements/payver_POS-S1']) return;
  beforeAtomicUpdate = null;
  const order = (await database.ref('orders/POS-S1').get()).val();
  await database.ref('archivedOrders/POS-S1').set({...order, status: 'Archived', prevStatus: 'Completed'});
  await database.ref('orders/POS-S1').remove();
  await database.ref('activeOrders/POS-S1').remove();
};
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-S1', approvalId: 'AP_SA'}));
assert.equal((await read('financialMovements/payver_POS-S1/paymentVerification')).selfCheck, true, 'a super admin self-check is retained with the financial movement');
assert.equal(await read('orders/POS-S1'), null, 'settlement does not recreate an order archived during the financial commit');
assert.equal(await read('activeOrders/POS-S1'), null, 'settlement does not recreate its live projection');
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-S1', approvalId: 'AP_SA'}));
assert.equal(Object.keys(await read('financialMovements')).filter(id => id === 'payver_POS-S1').length, 1, 'retry keeps one settlement movement');

// 5. Payment not received (credit note + stock write-off): revenue and tax reversed, 1060 cleared, cost to 6120.
await assert.rejects(fx.processOrderAdjustment(req({action: 'refund', orderId: 'POS-N1', amount: 100, reason: 'test', approvalId: 'none'})), /Verify this payment first/);
await fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-N1', approvalId: 'AP_NR', reasonCode: 'fake_proof', note: 'BDO statement 27-29 Oct searched'}));
const nr = await read('financialMovements/unpaid_POS-N1'), saleN = await read('financialMovements/sale_POS-N1');
assert.equal(lines(nr, 'asset:payment_verification'), -560);
assert.equal(lines(nr, 'revenue:sales_reversal'), 560);
assert.equal(lines(nr, 'expense:unpaid_sales_loss'), 200, 'the cost of the goods moves to Unpaid Sales Loss');
assert.equal(lines(nr, 'cogs:beverage'), -200, 'and leaves COGS');
assert.equal(lines(saleN, 'asset:payment_verification') + lines(nr, 'asset:payment_verification'), 0, '1060 nets to zero');
assert.equal(nr.occurredAt, SALE_AT, 'open month: reversal dated on the sale date');
const nrOrder = await read('orders/POS-N1');
assert.deepEqual([nrOrder.paymentStatus, nrOrder.unpaidSale.amount, nrOrder.unpaidSale.reasonCode], ['not_received', 560, 'fake_proof']);
assert.equal(await read('paymentVerificationQueue/POS-N1'), null);
assert.equal(Financial.orderNetSales(nrOrder), Financial.sourceNetSales([saleN, nr], 'POS-N1'), 'Admin and Finance net sales agree after the reversal');
assert.equal(Sales.amounts(nrOrder).net, 0, 'Admin net sales drop to zero for a fully unpaid sale');
await assert.rejects(fx.processOrderAdjustment(req({action: 'void', orderId: 'POS-N1', reason: 'x', approvalId: 'none'})), /already reversed/);

// 6. Unverified payments cannot be archived (manual Archive), even from a closed shift.
await assert.rejects(fx.manageOrderArchive(req({action: 'archive', orderId: 'POS-AR1'})), /Verify this payment first/);
assert.ok(await read('orders/POS-AR1'), 'the unverified order stays live in the verification queue');

// 7. Catch-up for an archived August sale: closed month -> posted today with the original date kept.
const caught = await fx.processOrderAdjustment(req({action: 'recognize_unverified_sale', orderId: 'POS-AUG1'}));
assert.equal(caught.postedOn, 'today');
const aug = await read('financialMovements/sale_POS-AUG1');
assert.equal(aug.originalSaleDate, '2026-08-15');
assert.equal(lines(aug, 'asset:payment_verification'), 560);
assert.ok(await read('paymentVerificationQueue/POS-AUG1'), 'the August payment joins the verification queue');
assert.ok(await read('archivedOrders/POS-AUG1/salesRecognizedAt'), 'monthly history is refreshed');
assert.equal((await fx.processOrderAdjustment(req({action: 'recognize_unverified_sale', orderId: 'POS-AUG1'}))).duplicate, true, 'posting twice is a no-op');

// 8. Review cases.
// 8a. Voiding an unverified sale reverses 1060 and moves no bank cash.
// (Both void paths build the reversal with fullOrderVoidMovement; the trigger path is exercised here.)
const voided = {...(await read('orders/POS-VD1')), voided: true, voidedAt: NOW};
await db.ref('orders/POS-VD1').set(voided);
await fx.onOrderFinancialPosting({params: {orderId: 'POS-VD1'}, data: {before: {val: () => ({...voided, voided: false})}, after: {val: () => voided}}});
const voidMv = await read('financialMovements/void_POS-VD1');
assert.equal(lines(await read('financialMovements/sale_POS-VD1'), 'asset:payment_verification') + lines(voidMv, 'asset:payment_verification'), 0, 'the void credits 1060');
assert.equal(lines(voidMv, 'asset:cash_account:bdo'), 0, 'the void never touches the bank');
assert.equal(Object.values(await read('cfLedger') || {}).filter((r) => r.ref === 'POS-VD1').length, 0, 'no Cash Flow outflow for money that never arrived');
assert.equal(await read('paymentVerificationQueue/POS-VD1'), null);
// 8b. Verified before the sale posted: the trigger posts the sale to 1060 and settles it in the same run.
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-E1', approvalId: 'AP_EARLY'}));
assert.equal(lines(await read('financialMovements/sale_POS-E1'), 'asset:payment_verification'), 0, 'verified first: the sale posts straight to the bank');
const staleE1 = sale('POS-E1'); await fx.onOrderFinancialPosting({params: {orderId: 'POS-E1'}, data: {before: {val: () => null}, after: {val: () => staleE1}}});
assert.equal(await read('financialMovements/payver_POS-E1'), null, 'a stale trigger run does not post a second receipt');
// 8c. A verified sale left in 1060 (failed write) is settled by the next trigger run.
const cashierR1 = sale('POS-R1', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'});
await db.ref('financialMovements/sale_POS-R1').set(Financial.orderPosting(cashierR1, {bdo: {feedMethods: ['Bank Transfer']}}, null));
await fx.onOrderFinancialPosting({params: {orderId: 'POS-R1'}, data: {before: {val: () => cashierR1}, after: {val: () => sale('POS-R1', {paymentStatus: 'manager_validated', paymentVerificationPolicy: 'cashier_manager'})}}});
assert.equal(lines(await read('financialMovements/payver_POS-R1'), 'asset:payment_verification'), -560, 'the settlement step clears a stuck 1060 balance');
// 8c-2. The manual "finish verification" retry is the same idempotent step.
const r1Retry = await fx.processOrderAdjustment(req({action: 'settle_verified_payment', orderId: 'POS-R1'}));
assert.equal(r1Retry.settled, false, 'retrying a finished verification posts nothing');
assert.equal(r1Retry.nothingToSettle || r1Retry.duplicate, true, 'a finished verification has nothing left in 1060');
assert.equal(await read('financialMovements/payvalid_POS-R1'), null, 'no second deposit for a finished verification');
// 8d. The till login cannot verify its own sale on the cashier path either.
await assert.rejects(fx.processOrderAdjustment(req({action: 'cashier_verify_payment', orderId: 'POS-C1', reference: 'GC-1'}, 'till_uid')), /cannot verify or reject its payment/);
// 8e. Split cash + e-payment not received: only the e-payment share is reversed, with its share of cost.
await fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-SP1', approvalId: 'AP_SPLIT', reasonCode: 'no_transfer_found'}));
const sp = await read('financialMovements/unpaid_POS-SP1');
assert.equal(lines(sp, 'asset:payment_verification'), -360);
assert.equal(lines(sp, 'revenue:sales_reversal'), 360, 'the cash 200 stays a sale');
assert.equal(lines(sp, 'expense:unpaid_sales_loss'), Financial.money(200 * 360 / 560), 'cost moved to loss matches the unpaid share');
assert.equal(Sales.amounts(await read('orders/POS-SP1')).net, 200, 'Admin keeps the cash 200 as a sale');
assert.ok((await read('financialApprovals/AP_SPLIT')).usedAt, 'the approval is marked used');

// 9. Library: VAT is reversed with the unpaid sale.
const vatSale = Financial.orderPosting(sale('VAT1', {total: 112, subtotal: 112, payments: [{method: 'GCash', amount: 112}]}), {}, {mode: 'vat', rate: 12, inclusive: true});
assert.equal(lines(vatSale, 'asset:payment_verification'), 112);
const vatUnpaid = Financial.unpaidSalePosting(sale('VAT1', {total: 112, subtotal: 112}), 112, {mode: 'vat', rate: 12, inclusive: true}, []);
assert.equal(lines(vatUnpaid, 'liability:output_vat'), 12, 'output VAT is reversed with the unpaid sale');

// 1h. Orders cashier-verified between 29 Oct and the manager-review rule: the sale posted to 1060
// and the old cashier step already banked it (payver_ Dr bank / Cr 1060). 1060 is the net of all
// the order's movements, so these are never read as still open.
const bdoAccounts = {bdo: {feedMethods: ['Bank Transfer']}};
for (const id of ['POS-W1', 'POS-W2', 'POS-W3']) {
  const order = await read(`orders/${id}`);
  await db.ref(`financialMovements/sale_${id}`).set(Financial.orderPosting({...order, paymentStatus: 'pending'}, bdoAccounts, null));
  await db.ref(`financialMovements/payver_${id}`).set(Financial.verificationPosting(order, bdoAccounts, {clearing: 560, accountId: 'bdo'}));
}
const orderNet = async (id, account) => Object.values(await read('financialMovements') || {}).filter((mv) => mv.sourceId === id).reduce((sum, mv) => Financial.money(sum + lines(mv, account)), 0);
assert.equal(await orderNet('POS-W1', 'asset:payment_verification'), 0, 'window order starts with nothing in 1060');
// Not received first moves the banked receipt back into 1060 from the cashier deposit's bank lines
// (3 Nov 2026: the "Move current reviews to 1060" batch is retired), then reverses it once.
// A wrong approval (here the validate approval for another sale) moves no money.
await assert.rejects(fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-W2', approvalId: 'AP_W1', reasonCode: 'no_transfer_found', note: 'Statement checked'})), /approval is missing, expired, already used, or does not match/);
assert.equal(await read('financialMovements/payreview_POS-W2'), null, 'no move into 1060 without a matching approval');
await fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-W2', approvalId: 'AP_W2', reasonCode: 'no_transfer_found', note: 'Statement checked'}));
assert.equal(lines(await read('financialMovements/payreview_POS-W2'), 'asset:cash_account:bdo'), -560, 'not received reverses the cashier deposit bank line first');
assert.ok(await read('financialMovements/unpaid_POS-W2'), 'the unpaid sale is recorded against the restored 1060 balance');
await fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-W2', approvalId: 'AP_W2', reasonCode: 'no_transfer_found', note: 'Statement checked'})).catch(() => null);
assert.equal(Object.keys(await read('financialMovements') || {}).filter((key) => key === 'payreview_POS-W2' || key === 'unpaid_POS-W2').length, 2, 'a retry posts nothing twice');
assert.equal(await orderNet('POS-W2', 'asset:payment_verification'), 0, 'not received clears 1060 to zero, never negative');
assert.equal(await orderNet('POS-W2', 'asset:cash_account:bdo'), 0, 'not received leaves no money in the bank');
// The move back into 1060 runs only after the separation-of-duties check.
{
  const adj = (fs.readFileSync(new URL('../src/functions/43g-order-adjustments.js', import.meta.url), 'utf8') + fs.readFileSync(new URL('../src/functions/43ga-order-rejections.js', import.meta.url), 'utf8'));
  const block = adj.slice(adj.indexOf('if (data.action === "payment_not_received")'), adj.indexOf('if (data.action === "prepare_payment_review")'));
  assert.ok(block.indexOf('paymentVerifierCheck(') > 0 && block.indexOf('paymentVerifierCheck(') < block.indexOf('prepareActivePaymentReview('), 'the sale crew is refused before any money moves');
}
// Manager validation posts a second, distinct deposit (payvalid_) once; audit names the approving manager.
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'POS-W1', approvalId: 'AP_W1'}));
assert.equal(lines(await read('financialMovements/payvalid_POS-W1'), 'asset:cash_account:bdo'), 560, 'manager validation banks the reviewed receipt');
assert.equal(await orderNet('POS-W1', 'asset:payment_verification'), 0, '1060 is clear after validation');
assert.equal(await orderNet('POS-W1', 'asset:cash_account:bdo'), 560, 'the bank holds the receipt exactly once');
assert.equal(await read('paymentVerificationQueue/POS-W1'), null, 'no stranded queue row after validation');
const w1Audit = Object.values(await read('operationalAudit') || {}).find((row) => row.action === 'prepare_payment_review' && row.sourceId === 'POS-W1');
assert.equal(w1Audit && w1Audit.actorUid, 'mgr2_uid', 'reclassification inside validation is attributed to the approving manager');
assert.equal((await fx.processOrderAdjustment(req({action: 'settle_verified_payment', orderId: 'POS-W1'}))).settled, false, 'settlement retry posts nothing more');
assert.equal(await orderNet('POS-W1', 'asset:cash_account:bdo'), 560, 'retry leaves the bank unchanged');
// Voiding a banked window order reverses its Cash Flow inflow as well as the bank.
const w3 = {...(await read('orders/POS-W3')), voided: true, voidedAt: NOW};
await db.ref('orders/POS-W3').set(w3);
await fx.onOrderFinancialPosting({params: {orderId: 'POS-W3'}, data: {before: {val: () => ({...w3, voided: false})}, after: {val: () => w3}}});
assert.equal(await orderNet('POS-W3', 'asset:cash_account:bdo'), 0, 'void credits the bank the receipt reached');
const w3Flow = Object.values(await read('cfLedger') || {}).filter((row) => row.ref === 'POS-W3');
assert.equal(w3Flow.filter((row) => row.dir === 'out').reduce((sum, row) => Financial.money(sum + row.amount), 0), 560, 'void records the Cash Flow outflow for banked money');

// The posting mode is stamped by the server on new orders. Historical records above still clear 1060.
await db.ref('cfAccounts/wallet').set({name: 'Receiving wallet', type: 'ewallet'});
const directOrder = (id, extra = {}) => sale(id, {paymentPostingMode: 'receiving_account', ...extra});
const approve = (key, action, id, amount, extra = {}) => db.ref(`financialApprovals/${key}`).set({...approval(action, id, amount), ...extra});
for (const order of [directOrder('POS-DIRECT-M'), directOrder('POS-DIRECT-C', {paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'}), directOrder('POS-DIRECT-N', {payment: 'Split', payments: [{method: 'Cash', amount: 200}, {method: 'Bank Transfer', amount: 360, ref: 'BN-1'}]})]) {
  await db.ref(`orders/${order.id}`).set(order);
  await trigger(order.id);
  const movement = await read(`financialMovements/sale_${order.id}`), queue = await read(`paymentVerificationQueue/${order.id}`);
  assert.equal(lines(movement, 'asset:payment_verification'), 0);
  assert.equal(lines(movement, 'asset:cash_account:bdo'), queue.amount);
  assert.equal(queue.postingMode, 'receiving_account');
}
const legacySnapshotOrder = sale('POS-LEGACY-SNAPSHOT');
await db.ref('orders/POS-LEGACY-SNAPSHOT').set(legacySnapshotOrder);
await trigger('POS-LEGACY-SNAPSHOT');
await approve('AP_LEGACY_SNAPSHOT', 'validate_payment', 'POS-LEGACY-SNAPSHOT', 560);
const legacyExpected = {accountId:'bdo', amount:560, method:'Bank Transfer', reference:'BT-1'};
await assert.rejects(fx.processOrderAdjustment(req({action:'manager_validate_payment', orderId:'POS-LEGACY-SNAPSHOT', approvalId:'AP_LEGACY_SNAPSHOT', expectedPayment:{...legacyExpected, accountId:'wallet'}})), /Payment details changed/);
await fx.processOrderAdjustment(req({action:'manager_validate_payment', orderId:'POS-LEGACY-SNAPSHOT', approvalId:'AP_LEGACY_SNAPSHOT', expectedPayment:legacyExpected}));
assert.equal(await read('orders/POS-LEGACY-SNAPSHOT/paymentStatus'), 'manager_validated');
assert.equal(await read('orders/POS-LEGACY-SNAPSHOT/paymentReceivingAccountId'), 'bdo');
const retryOrder = sale('POS-LEGACY-MISSING');
await db.ref('orders/POS-LEGACY-MISSING').set(retryOrder);
await trigger('POS-LEGACY-MISSING');
await db.ref('orders/POS-LEGACY-MISSING/paymentStatus').set('manager_validated');
await db.ref('orders/POS-LEGACY-MISSING/paymentReceivingAccountId').set('deleted-account');
await assert.rejects(fx.processOrderAdjustment(req({action:'settle_verified_payment', orderId:'POS-LEGACY-MISSING'})), /verified receiving account no longer exists/);
assert.equal(await read('financialMovements/payver_POS-LEGACY-MISSING'), null);

await approve('AP_DIRECT_M', 'validate_payment', 'POS-DIRECT-M', 560);
const verifyDirect = (id, key, accountId) => fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: id, approvalId: key, receivingAccountId: accountId}));
const expectedPayment = {accountId: 'bdo', amount: 560, method: 'Bank Transfer', reference: 'BT-1'};
for (const stale of [{accountId:'wallet'}, {amount:559}, {method:'GCash'}, {reference:'old'}]) {
  await assert.rejects(fx.processOrderAdjustment(req({action:'manager_validate_payment', orderId:'POS-DIRECT-M', approvalId:'AP_DIRECT_M', expectedPayment:{...expectedPayment, ...stale}})), /Payment details changed/);
  assert.equal(await read('orders/POS-DIRECT-M/paymentStatus'), 'pending');
}
await fx.processOrderAdjustment(req({action:'manager_validate_payment', orderId:'POS-DIRECT-M', approvalId:'AP_DIRECT_M', expectedPayment}));
await verifyDirect('POS-DIRECT-M', 'AP_DIRECT_M');
assert.equal(await read('paymentVerificationQueue/POS-DIRECT-M'), null);
assert.equal(await read('financialMovements/payver_POS-DIRECT-M'), null);
assert.equal(await orderNet('POS-DIRECT-M', 'asset:cash_account:bdo'), 560);
await trigger('POS-DIRECT-M');
assert.equal(await read('paymentVerificationQueue/POS-DIRECT-M'), null, 'sale retry cannot reopen review');

await approve('AP_DIRECT_C', 'validate_payment', 'POS-DIRECT-C', 560, {changeHash: createHash('sha256').update(JSON.stringify(['validate_payment', 'POS-DIRECT-C', 'wallet'])).digest('hex')});
await assert.rejects(verifyDirect('POS-DIRECT-C', 'AP_DIRECT_C', 'bdo'), /approval.*does not match/);
await assert.rejects(verifyDirect('POS-DIRECT-C', 'AP_DIRECT_C'), /approval.*does not match/);
await verifyDirect('POS-DIRECT-C', 'AP_DIRECT_C', 'wallet');
await verifyDirect('POS-DIRECT-C', 'AP_DIRECT_C', 'wallet');
assert.equal(await orderNet('POS-DIRECT-C', 'asset:cash_account:bdo'), 0);
assert.equal(await orderNet('POS-DIRECT-C', 'asset:cash_account:wallet'), 560);
assert.equal(await orderNet('POS-DIRECT-C', 'asset:payment_verification'), 0);
assert.equal(await read('orders/POS-DIRECT-C/payments/0/receivingAccountId'), 'wallet');
assert.equal(await read('paymentVerificationQueue/POS-DIRECT-C'), null);
assert.equal((await read('financialMovements/payaccount_POS-DIRECT-C')).approvalId, 'AP_DIRECT_C');

await approve('AP_DIRECT_N', 'payment_not_received', 'POS-DIRECT-N', 360);
await fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'POS-DIRECT-N', approvalId: 'AP_DIRECT_N', reasonCode: 'no_transfer_found'}));
assert.equal(await orderNet('POS-DIRECT-N', 'asset:cash_account:bdo'), 0);
assert.equal(await orderNet('POS-DIRECT-N', 'asset:register_cash'), 200);
assert.equal(await orderNet('POS-DIRECT-N', 'asset:payment_verification'), 0);
assert.equal(await read('paymentVerificationQueue/POS-DIRECT-N'), null);
assert.equal((await read('cfLedger/cf_unpaid_POS-DIRECT-N_0')).amount, 360);

// A website completion event can carry the previous review state after a manager has validated.
const website = directOrder('WEB-DIRECT-RACE', {source: 'online', channel: 'online', status: 'Ready', paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager'});
await db.ref(`orders/${website.id}`).set(website);
await approve('AP_WEB_RACE', 'validate_payment', website.id, 560, {changeHash: createHash('sha256').update(JSON.stringify(['validate_payment', website.id, 'wallet'])).digest('hex')});
await verifyDirect(website.id, 'AP_WEB_RACE', 'wallet');
await db.ref(`orders/${website.id}/status`).set('Completed');
await fx.onOrderFinancialPosting({params: {orderId: website.id}, data: {before: {val: () => website}, after: {val: () => ({...website, status: 'Completed'})}}});
assert.equal(await read(`orders/${website.id}/paymentStatus`), 'manager_validated');
assert.equal(await read(`paymentVerificationQueue/${website.id}`), null);
assert.equal(await orderNet(website.id, 'asset:cash_account:bdo'), 0);
assert.equal(await orderNet(website.id, 'asset:cash_account:wallet'), 560);

console.log('PASS: direct and legacy payment posting, independent verification, exact receiving-account and unpaid corrections, and retry safety.');
