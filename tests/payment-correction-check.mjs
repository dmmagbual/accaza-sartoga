// Payment correction and replaced-sale void (Danilo, 24 Dec 2026, after POS-0699UZ).
// An admin corrects the cash/electronic split of an unverified sale while its shift is open, and a
// sale entered twice is voided without verifying its payment - but only when its replacement is named.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

const require = createRequire(import.meta.url), Financial = require('../functions/lib/financial.js');
const {buildClose} = require('../functions/lib/financial-close.js');
const NOW = Date.parse('2026-12-23T22:30:00+08:00'), SALE_AT = Date.parse('2026-12-23T21:31:00+08:00');
const wallet = (amount, ref, account = 'gcash') => ({method: `E-Wallet · ${account === 'gcash' ? 'G-Cash' : 'Maya'}`, paymentMethod: 'E-Wallet', receivingAccountId: account, receivingAccountName: account === 'gcash' ? 'G-Cash' : 'Maya', amount, tendered: 0, change: 0, ref});
const cash = (amount, tendered) => ({method: 'Cash', amount, tendered, change: tendered - amount, ref: '', cashReceived: {b100: 4}, cashChange: {b100: 2}});
const sale = (id, extra = {}) => ({id, source: 'pos', channel: 'instore', status: 'Completed', paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager', paymentPostingMode: 'receiving_account', shiftId: 'SH-A', staff: 'Nikko', syncedByUid: 'till_uid', payment: 'Split', payments: [cash(225, 425), wallet(440, '2990')], subtotal: 665, total: 665, tendered: 425, change: 200, cashReceived: {b100: 4}, completedAt: SALE_AT, timestamp: SALE_AT, ...extra});
const ids = ['MOVE', 'ALLCASH', 'REF', 'SWAP', 'LATER', 'BLOCK', 'DUP', 'DUPOK', 'DUPOK2', 'RACE', 'VOIDCORR', 'VOIDCORROK', 'NR', 'M1', 'M2', 'S1', 'S2', 'S3', 'CLOSING'];
const db = createFakeDatabase({
  admins: {admin_uid: 'admin', mgr_uid: 'manager', sa_uid: 'superadmin', till_uid: 'admin'},
  cfAccounts: {gcash: {name: 'G-Cash', type: 'ewallet'}, maya: {name: 'Maya', type: 'ewallet'}, bdo: {name: 'BDO', type: 'bank'}, off: {name: 'Old', type: 'bank', active: false}},
  posSettings: {payMethods: [{name: 'Cash', cash: true}, {name: 'E-Wallet', accountIds: ['gcash', 'maya'], verificationPolicy: 'cashier_manager'}, {name: 'Bank Transfer', accountIds: ['bdo', 'off'], verificationPolicy: 'manager_only'}]},
  shifts: {'SH-A': {id: 'SH-A', status: 'open', accountUid: 'till_uid', openAt: SALE_AT - 3600000}}, posActiveShift: {id: 'SH-A', status: 'open'},
  orders: Object.fromEntries([...ids.map((id) => [id, sale(id)]), ['BOOTH', sale('BOOTH', {registerId: 'r1'})], ['OLDDAY', sale('OLDDAY', {shiftId: 'SH-OLD', completedAt: SALE_AT - 86400000, timestamp: SALE_AT - 86400000})]]),
});
const tokens = {}, realWriteSafety = require('../functions/lib/write-safety.js');
const writeSafety = {...realWriteSafety, safeAtomicUpdate: async (database, writes) => { if (beforeCommit) await beforeCommit(); return realWriteSafety.safeAtomicUpdate(database, structuredClone(writes)); }};
const {exports: fx} = loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety, 'firebase-admin/auth': {getAuth: () => ({verifyIdToken: async (token) => tokens[token]})}}});
const req = (data, uid = 'admin_uid') => ({auth: {uid, token: {email: `${uid}@example.test`}}, data});
const read = async (path) => (await db.ref(path).get()).val();
const trigger = async (id, before = null) => { const order = await read(`orders/${id}`); await fx.onOrderFinancialPosting({params: {orderId: id}, data: {before: {val: () => before}, after: {val: () => order}}}); };
const net = async (id, account) => Object.values(await read('financialMovements') || {}).filter((m) => m.sourceId === id).flatMap((m) => m.lines).filter((l) => l.account === account).reduce((s, l) => Financial.money(s + Number(l.debit || 0) - Number(l.credit || 0)), 0);
const flow = async (id, account) => Object.values(await read('cfLedger') || {}).filter((r) => r.ref === id && r.accountId === account).reduce((s, r) => Financial.money(s + (r.dir === 'in' ? 1 : -1) * r.amount), 0);
const change = (cashAmount, tendered, electronic, extra = {}) => ({revision: 0, cash: {amount: cashAmount, tendered}, electronic, reason: 'Cashier typed the wrong split', ...extra});
const e = (amount, ref = '2990', receivingAccountId = 'gcash', paymentMethod = 'E-Wallet') => ({paymentMethod, receivingAccountId, amount, ref});
let n = 0, beforeCommit = null;
const approve = async (action, sourceId, amount, body = {}, by = 'admin_uid') => { const id = `AP_${++n}`, role = await read(`admins/${by}`); const {paymentCorrectionFingerprint, reversalApprovalFingerprint} = lib; const hash = action === 'void' ? reversalApprovalFingerprint('void', sourceId, body) : action === 'correct_sale_payment' ? paymentCorrectionFingerprint(sourceId, body) : null; await db.ref(`financialApprovals/${id}`).set({action, sourceId, amount, approvedBy: by, approvedRole: role, approvedEmail: `${by}@example.test`, expiresAt: NOW + 600000, ...(hash ? {changeHash: hash} : {})}); return id; };
// The fingerprints come from the shipped source, not a copy.
const lib = (() => { const src = fs.readFileSync('src/functions/43o-payment-split-correction.js', 'utf8'), ops = fs.readFileSync('src/functions/20-portal-operations.js', 'utf8'), pick = (s, name) => { const at = s.indexOf(`function ${name}(`); return s.slice(at, s.indexOf('\n}', at) + 2); }; const c = {Financial, crypto: require('node:crypto'), financeText: (v, m) => String(v == null ? '' : v).trim().slice(0, m)}; vm.createContext(c); vm.runInContext([pick(src, 'normalizedPaymentCorrection'), pick(src, 'paymentCorrectionFingerprint'), pick(ops, 'reversalApprovalFingerprint')].join('\n'), c); return c; })();
const correct = async (id, body, {uid = 'admin_uid', by = uid, approvedBody = body} = {}) => fx.processOrderAdjustment(req({action: 'correct_sale_payment', orderId: id, approvalId: await approve('correct_sale_payment', id, 665, approvedBody, by), change: body}, uid));
const voidSale = async (id, extra, {by = 'admin_uid', reason = `Replaced by ${extra.replacementOrderId}: duplicate`, date = '2026-12-23'} = {}) => fx.processOrderAdjustment(req({action: 'void', orderId: id, accountingDate: date, reason, approvalId: await approve('void', id, 665, {accountingDate: date, amount: 665, reason}, by), ...extra}));
for (const id of [...ids, 'BOOTH', 'OLDDAY']) await trigger(id);
const revenueBefore = await net('MOVE', 'revenue:sales');

// 1. Moving 100 from G-Cash to cash posts one balanced entry; revenue and the sale journal stay as they are.
const original = JSON.stringify(await read('financialMovements/sale_MOVE'));
const moved = await correct('MOVE', change(325, 500, [e(340)]));
assert.equal(moved.cashDifference, 100);
assert.deepEqual([await net('MOVE', 'asset:register_cash'), await net('MOVE', 'asset:cash_account:gcash'), await net('MOVE', 'revenue:sales')], [325, 340, revenueBefore]);
assert.equal(JSON.stringify(await read('financialMovements/sale_MOVE')), original, 'the posted sale is never edited');
const entry = await read('financialMovements/paysplit_MOVE_1');
assert.equal(Financial.totals(entry.lines).debit, Financial.totals(entry.lines).credit);
assert.equal(entry.occurredAt, SALE_AT, 'posted on the sale date');
assert.equal(await flow('MOVE', 'gcash'), 340, 'Cash Flow follows the ledger');
let o = await read('orders/MOVE');
assert.deepEqual([o.payment, o.tendered, o.change, o.paymentStatus, o.cashierVerifiedAmount], ['Split', 500, 175, 'cashier_verified', 340]);
assert.equal(o.cashReceived, undefined, 'the old note and coin record is kept only in history');
assert.equal(o.paymentCorrectionHistory[1].before.payments[0].amount, 225, 'the original entry stays on record');
assert.equal((await read('paymentVerificationQueue/MOVE')).amount, 340, 'the corrected amount still awaits verification');
assert.equal((await read('activeOrders/MOVE')).payments[0].amount, 325);
// A replay, a stale screen or a second approval cannot post twice; a real second correction can.
await assert.rejects(correct('MOVE', change(325, 500, [e(340)])), /changed on another screen/);
await correct('MOVE', change(225, 425, [e(440)], {revision: 1}));
assert.deepEqual([await net('MOVE', 'asset:register_cash'), await net('MOVE', 'asset:cash_account:gcash'), await flow('MOVE', 'gcash')], [225, 440, 440]);
// Validation after correction uses the corrected receipt and posts nothing more.
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'MOVE', approvalId: await approve('validate_payment', 'MOVE', 440), expectedPayment: {accountId: 'gcash', amount: 440, method: 'E-Wallet · G-Cash', reference: '2990'}}));
assert.equal(await net('MOVE', 'asset:cash_account:gcash'), 440);
await assert.rejects(correct('MOVE', change(325, 325, [e(340)], {revision: 2})), /awaiting verification/);

// 2. All cash: nothing is left to verify. 3. Reference or notes only: no journal. 4. Another account.
await correct('ALLCASH', change(665, 700, []));
o = await read('orders/ALLCASH');
assert.deepEqual([o.payment, o.paymentStatus, o.change, await read('paymentVerificationQueue/ALLCASH'), await net('ALLCASH', 'asset:cash_account:gcash'), await net('ALLCASH', 'asset:register_cash')], ['Cash', 'confirmed', 35, null, 0, 665]);
await trigger('ALLCASH', sale('ALLCASH'));
assert.equal(await read('paymentVerificationQueue/ALLCASH'), null, 'the posting trigger cannot reopen it');
await correct('REF', change(225, 300, [e(440, '7781')]));
assert.equal(await read('financialMovements/paysplit_REF_1'), null);
assert.deepEqual([(await read('orders/REF')).payments[1].ref, (await read('orders/REF')).change], ['7781', 75]);
await correct('SWAP', change(225, 425, [e(440, 'BT55', 'bdo', 'Bank Transfer')]));
o = await read('orders/SWAP');
assert.deepEqual([o.paymentStatus, o.cashierVerifiedBy, await net('SWAP', 'asset:cash_account:gcash'), await net('SWAP', 'asset:cash_account:bdo'), await flow('SWAP', 'bdo')], ['pending', undefined, 0, 440, 440]);
// Validating into yet another account moves the corrected receipt, not the original one.
await db.ref('orders/SWAP/paymentStatus').set('pending');
const hash = require('node:crypto').createHash('sha256').update(JSON.stringify(['validate_payment', 'SWAP', 'maya'])).digest('hex'), apSwap = await approve('validate_payment', 'SWAP', 440);
await db.ref(`financialApprovals/${apSwap}/changeHash`).set(hash);
await fx.processOrderAdjustment(req({action: 'manager_validate_payment', orderId: 'SWAP', approvalId: apSwap, receivingAccountId: 'maya'}));
assert.deepEqual([await net('SWAP', 'asset:cash_account:bdo'), await net('SWAP', 'asset:cash_account:maya')], [0, 440]);
// Not received after a correction reverses the corrected electronic amount only.
await correct('NR', change(265, 265, [e(400, 'N1')]));
await fx.processOrderAdjustment(req({action: 'payment_not_received', orderId: 'NR', approvalId: await approve('payment_not_received', 'NR', 400), reasonCode: 'no_transfer_found', note: 'checked'}));
assert.deepEqual([await net('NR', 'asset:cash_account:gcash'), await net('NR', 'asset:register_cash')], [0, 265]);

// 5. Refusals change nothing.
const frozen = async () => JSON.stringify([await read('orders/BLOCK'), await read('financialMovements'), await read('cfLedger')]), start = await frozen();
for (const [body, opts, why] of [
  [change(225, 425, [e(400)]), {}, /add up/], [change(325, 300, [e(340)]), {}, /less than the cash part/], [change(-1, 0, [e(666)]), {}, /greater than zero/], [change(665, 665, [e(0)]), {}, /greater than zero/],
  [change(0, 50, [e(665)]), {}, /Clear the cash received/], [change(225, 425, [e(440, '')]), {}, /reference/], [change(225, 425, [e(440, 'X123', 'off', 'Bank Transfer')]), {}, /active payment method/], [change(225, 425, [e(440, 'X123', 'bdo')]), {}, /not set up/],
  [change(225, 425, [e(440)]), {}, /Nothing was changed/], [change(325, 325, [e(340)], {reason: ''}), {}, /Explain why/],
  [change(325, 325, [e(340)]), {uid: 'mgr_uid'}, /Only an admin/], [change(325, 325, [e(340)]), {by: 'mgr_uid'}, /Only an admin/], [change(325, 325, [e(340)]), {by: 'till_uid'}, /took this sale/],
  [change(325, 325, [e(340)]), {approvedBody: change(425, 425, [e(240)])}, /does not match/],
]) await assert.rejects(correct('BLOCK', body, opts), why);
assert.equal(await frozen(), start);
await assert.rejects(correct('BOOTH', change(325, 325, [e(340)])), /booth/);
for (const [path, value, back] of [['shifts/SH-A/status', 'handover_pending', 'open'], ['posActiveShift/id', 'SH-B', 'SH-A']]) { await db.ref(path).set(value); await assert.rejects(correct('LATER', change(325, 325, [e(340)])), /shift is already closed/); await db.ref(path).set(back); }
tokens.mgr = {uid: 'mgr_uid', email: 'm@example.test'};

// 6. Voiding an unverified sale needs a named, valid replacement; an unpaid sale cannot be voided this way.
await assert.rejects(voidSale('DUP', {}, {reason: 'customer never paid'}), /not received instead/);
for (const [replacementOrderId, why] of [['DUP', /not another current/], ['GONE', /not another current/], ['OLDDAY', /different day/]]) await assert.rejects(voidSale('DUP', {voidCause: 'duplicate', replacementOrderId}), why);
await assert.rejects(voidSale('DUP', {voidCause: 'duplicate', replacementOrderId: 'DUPOK'}, {reason: 'duplicate'}), /must name the replacement/);
await assert.rejects(voidSale('DUP', {voidCause: 'duplicate', replacementOrderId: 'DUPOK'}, {by: 'till_uid'}), /took this sale/);
assert.equal((await read('orders/DUP')).voided, undefined);
await voidSale('DUP', {voidCause: 'duplicate', replacementOrderId: 'DUPOK'});
o = await read('orders/DUP');
assert.deepEqual([o.voided, o.voidReplacedBy, o.paymentStatus, o.managerValidatedAt], [true, 'DUPOK', 'cashier_verified', undefined], 'voided without being marked verified');
for (const account of ['asset:register_cash', 'asset:cash_account:gcash']) assert.equal(await net('DUP', account), 0);
assert.deepEqual([await flow('DUP', 'gcash'), await read('paymentVerificationQueue/DUP'), (await read('orders/DUPOK')).replacesOrderId, await net('DUPOK', 'asset:cash_account:gcash')], [0, null, 'DUP', 440]);
await trigger('DUP', {...o, voided: false});
assert.equal(await net('DUP', 'asset:cash_account:gcash'), 0, 'the trigger does not reverse twice');
await assert.rejects(voidSale('DUPOK2', {voidCause: 'duplicate', replacementOrderId: 'DUPOK'}), /already replaces/);
// Void and correction / verification share one lock.
const race = await Promise.allSettled([voidSale('RACE', {voidCause: 'wrong_entry', replacementOrderId: 'DUPOK2'}), correct('RACE', change(325, 325, [e(340)]))]);
assert.ok(race.some((r) => r.status === 'fulfilled'));
const raced = await read('orders/RACE');
assert.equal(await net('RACE', 'asset:register_cash'), raced.voided ? 0 : 325);
// Voiding a corrected sale reverses what it holds now.
await correct('VOIDCORR', change(325, 325, [e(340)]));
await voidSale('VOIDCORR', {voidCause: 'wrong_entry', replacementOrderId: 'VOIDCORROK'});
for (const account of ['asset:register_cash', 'asset:cash_account:gcash']) assert.equal(await net('VOIDCORR', account), 0);

// Two duplicates voided against each other at once never both disappear, and one sale replaces only one other.
const outcomes = async (...jobs) => (await Promise.allSettled(jobs)).filter((r) => r.status === 'fulfilled').length;
assert.ok(await outcomes(voidSale('M1', {voidCause: 'duplicate', replacementOrderId: 'M2'}), voidSale('M2', {voidCause: 'duplicate', replacementOrderId: 'M1'})) <= 1);
assert.ok(!((await read('orders/M1')).voided && (await read('orders/M2')).voided), 'one of the two sales always remains');
assert.ok(await outcomes(voidSale('S1', {voidCause: 'duplicate', replacementOrderId: 'S3'}), voidSale('S2', {voidCause: 'duplicate', replacementOrderId: 'S3'})) <= 1);
assert.equal(Object.keys(await read('paymentDecisionLocks') || {}).length, 0, 'no lock is left behind');
// Correcting to all cash does not open the ordinary void; refunded and platform sales are not replacements.
await assert.rejects(voidSale('ALLCASH', {}, {reason: 'customer never paid'}), /not received instead/);
await db.ref('orders/REFUNDED').set(sale('REFUNDED', {refundAmount: 665})); await db.ref('orders/PANDA').set(sale('PANDA', {channel: 'foodpanda'}));
for (const replacementOrderId of ['REFUNDED', 'PANDA']) await assert.rejects(voidSale('ALLCASH', {voidCause: 'duplicate', replacementOrderId}), /not another current/);
for (const id of ['REFUNDED', 'PANDA']) await db.ref(`orders/${id}`).set(null);
// A shift that closes while a correction commits gets its Z report re-issued with the corrected cash.
beforeCommit = async () => { beforeCommit = null; await db.ref('shifts/SH-A').update({status: 'closed', closeAt: NOW, countedCash: 0, variance: 0, cashSales: 1, zReport: {cashSales: 1, variance: 0, capturedAt: NOW}}); };
await correct('CLOSING', change(325, 325, [e(340)]));
const zed = await read('shifts/SH-A/zReport');
const cashNow = Object.values(await read('orders')).filter((x) => x.shiftId === 'SH-A' && !x.voided).flatMap((x) => (x.channel === 'instore' ? x.payments : [])).filter((p) => p.method === 'Cash').reduce((sum, p) => sum + p.amount, 0);
assert.deepEqual([zed.amendmentCount, zed.amendedOrderId, zed.cashSales, (await read('shiftZHistory/SH-A/1')).cashSales], [1, 'CLOSING', cashNow, 1]);
// A device cannot supply the server's correction evidence.
const sync = fs.readFileSync('functions/lib/offline-sync.js', 'utf8');
assert.match(sync, /"paymentCorrection", "paymentCorrectionHistory", "voidReplacedBy", "voidUnverifiedPayment", "replacesOrderId"\]\) delete order\[field\]/);

// 7. Every movement balances, and the daily close raises no sales or balance exception for these sales.
const movements = await read('financialMovements'); Object.values(movements).forEach((m) => assert.equal(Financial.totals(m.lines).debit, Financial.totals(m.lines).credit));
const close = buildClose({closeType: 'DAILY_CLOSE', businessDate: '2026-12-23', cutoff: NOW, shifts: await read('shifts'), orders: await read('orders'), financialMovements: movements});
// Any voided sale, however it was voided, is listed as sales_orphan by the close; that is unchanged here.
assert.deepEqual(close.exceptions.filter((x) => /sales|unbalanced/.test(x.control) && x.control !== 'sales_orphan'), []);
assert.ok(!close.timingItems.some((x) => x.id === 'payment_review_ALLCASH'), 'an all-cash correction leaves no open receipt review');

// 8. The forms: Amend shows both parts and refuses a wrong total; void asks for the replacement.
{
  let form, sent, message;
  const order = sale('POS-1', {total: 665}), other = sale('POS-2');
  const c = {window: {__accazaAuthz: {role: 'admin'}, __posSettings: {payMethods: [{name: 'Cash', cash: true}, {name: 'E-Wallet', accountIds: ['gcash', 'maya']}]}, AccazaDate: {key: () => '2026-12-23'}}, document: {getElementById: () => null}, activeShift: {id: 'SH-A', status: 'open'}, ordersMap: {'POS-1': order, 'POS-2': other}, peso: (v) => '₱' + Number(v).toFixed(2), paysOf: (x) => x.payments, directRows: (x) => x.payments.filter((p) => p.method !== 'Cash'), alert: (m) => { message = m; }, cashAccountsMap: {gcash: {name: 'G-Cash'}, maya: {name: 'Maya'}},
    F: () => ({run: async (config, submit) => { form = config; return submit(c.values); }}), A: () => ({managerApproval: async (...args) => { sent = {approval: args}; return {approvalId: 'AP'}; }, processOrderAdjustment: async (data) => { sent.data = data; return {data: {cashDifference: 100, paymentStatus: 'cashier_verified'}}; }})};
  vm.createContext(c);
  c.window.__posLog = () => {};
  vm.runInContext(fs.readFileSync('src/admin/register/52a-payment-correction.js', 'utf8') + fs.readFileSync('src/admin/register/99-voids-refunds.js', 'utf8').split('\nfunction refundSale(')[0].replace(/^\}\)\(\);?$/m, ''), c);
  assert.equal(c.payCorrectionAllowed(order), true);
  assert.equal(c.payCorrectionAllowed({...order, shiftId: 'SH-OLD'}), false);
  c.window.__accazaAuthz.role = 'manager'; assert.equal(c.payCorrectionAllowed(order), false);
  c.values = {cashAmount: 325, cashTendered: 500, account0: 'E-Wallet||gcash', amount0: 440, ref0: '2990', reason: 'typo', confirmed: true};
  await c.payCorrectionRun(order, c.cashAccountsMap);
  assert.match(message, /must equal the sale total/); assert.equal(sent, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(form.fields.slice(0, 5).map((f) => [f.name, f.value]))), [['cashAmount', 225], ['cashTendered', 425], ['account0', 'E-Wallet||gcash'], ['amount0', 440], ['ref0', '2990']]);
  c.values.amount0 = 340; await c.payCorrectionRun(order, c.cashAccountsMap);
  assert.deepEqual(JSON.parse(JSON.stringify(sent.data.change)), {revision: 0, cash: {amount: 325, tendered: 500}, electronic: [{paymentMethod: 'E-Wallet', receivingAccountId: 'gcash', amount: 340, ref: '2990'}], reason: 'typo'});
  assert.match(message, /Recount the drawer/);
  c.values = {accountingDate: '2026-12-23', reason: 'same transfer', voidCause: 'duplicate', replacementOrderId: 'pos-2'};
  c.voidSale('POS-1'); await new Promise((r) => setTimeout(r, 5));
  assert.equal(form.fields.find((f) => f.name === 'replacementOrderId').value, 'POS-2', 'the order with the same reference is suggested');
  assert.deepEqual([sent.data.reason, sent.data.replacementOrderId, sent.approval[4].change.reason], ['Replaced by POS-2: same transfer', 'POS-2', 'Replaced by POS-2: same transfer']);
}
console.log('PASS: payment corrections move only the difference, never verify, stop at shift close; unverified voids need a named replacement.');
