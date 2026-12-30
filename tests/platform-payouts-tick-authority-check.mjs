// The Platform Payouts tick is the permission (Danilo, 30 Dec 2026): a staff account with the tick
// re-keys, corrects, settles, reverses and voids GrabFood/FoodPanda orders with no manager sign-in.
// Nobody else gains anything, the tick never reaches an in-store sale, and every action still names
// who did it in a server-only approval record.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

const require = createRequire(import.meta.url), safety = require('../functions/lib/write-safety.js');
const writeSafety = {...safety, safeAtomicUpdate: (db, writes) => {
  // The real database refuses one update that writes both a node and its child.
  const paths = Object.keys(writes); for (const a of paths) assert.ok(!paths.some((b) => b !== a && b.startsWith(`${a}/`)), `one write holds ${a} and its child`);
  return safety.safeAtomicUpdate(db, structuredClone(writes));
}};
const NOW = Date.parse('2026-12-30T10:00:00+08:00'), SOLD = Date.parse('2026-12-28T10:00:00+08:00');
const sale = (id, extra) => ({id, source: 'pos', channel: 'grabfood', platformRef: id, status: 'Completed', payment: 'GrabFood', payments: [{method: 'GrabFood', amount: 200, ref: id}], shiftId: 'SH-1', lineItems: [{itemKey: 'latte', name: 'Latte', size: 'S', qty: 1, unitTotal: 200}], subtotal: 200, total: 200, grossPlatform: 200, commission: 50, platformDiscount: 0, netSalesPlatform: 200, netPlatform: 150, settlementStatus: 'unsettled', timestamp: SOLD, completedAt: SOLD, ...extra});
const db = createFakeDatabase({
  admins: {boss: 'manager', louize: {role: 'staff', name: 'Louize'}, clerk: 'staff', finance: 'staff', cashier: 'cashier'},
  adminPerms: {louize: {payouts: true}, clerk: {orders: true}, finance: {receivables: true}, cashier: {registerOps: true}},
  cfAccounts: {union: {name: 'Union Bank', type: 'bank', active: true}}, menuItems: {latte: {name: 'Latte', priceS: 200}},
  shifts: {'SH-1': {id: 'SH-1', status: 'closed', staff: 'Rya'}},
  orders: {'GF-1': sale('GF-1'), 'GF-2': sale('GF-2'), 'GF-3': sale('GF-3'), 'GF-4': sale('GF-4'), 'POS-1': sale('POS-1', {channel: 'instore', platformRef: null, payment: 'Cash', payments: [{method: 'Cash', amount: 200}], timestamp: NOW, completedAt: NOW})},
});
const {exports: fx, internal: I} = loadFunctions(db, {now: NOW, expose: ['postOrderFinancial', 'verifiedPlatformRekey'], libOverrides: {'./lib/write-safety': writeSafety}});
const read = async (path) => (await db.ref(path).get()).val(), as = (uid, data) => ({auth: {uid, token: {}}, data});
for (const id of ['GF-1', 'GF-2', 'GF-3', 'GF-4', 'POS-1']) await I.postOrderFinancial(db, await read(`orders/${id}`), {}, {uid: 'server', role: 'server'}, {});
const receivable = async () => Math.round(Object.values(await read('financialMovements')).flatMap((m) => m.lines).filter((l) => l.account === 'asset:platform_receivable:grabfood').reduce((s, l) => s + Number(l.debit || 0) - Number(l.credit || 0), 0) * 100) / 100;

const rekey = {channel: 'grabfood', platformRef: 'GF-9', date: '2026-12-28', gross: 200, commission: 50, reference: 'Missed order', orderLines: [{itemKey: 'latte', size: 'S', qty: 1, unitTotal: 200}]};
const correct = {action: 'correct', channel: 'grabfood', platformRef: 'GF-1', newPlatformRef: 'GF-1', gross: 200, commission: 60, merchantPromo: 0, deliveryFeeDiscount: 0, adsMarketing: 0, marketingFee: 0, reason: 'Match statement'};
const settle = {payoutId: 'po_1', channel: 'grabfood', periodStart: '2026-12-28', periodEnd: '2026-12-28', actualPayout: 290, allocations: {}, orderIds: ['GF-1', 'GF-2'], payoutDate: '2026-12-29', depositReference: 'UB-1', destinationAccountId: 'union'};
const reverse = {payoutId: 'po_1', accountingDate: '2026-12-30', reason: 'Wrong amount'};
const voidGrab = {action: 'void', orderId: 'GF-3', accountingDate: '2026-12-28', reason: 'Duplicate'};
const calls = [['recordPlatformCatchup', rekey], ['correctPlatformPresettlement', correct], ['settlePlatformPayout', settle], ['processOrderAdjustment', voidGrab]];

// 1. Without the tick nothing opens up: no access at all, or access that still needs a manager.
for (const [name, data] of calls) await assert.rejects(fx[name](as('clerk', data)), /required permission/, `${name}: no tick, no access`);
for (const [name, data] of calls.slice(0, 3)) await assert.rejects(fx[name](as('finance', data)), /approval/i, `${name}: Receivables alone still needs a manager`);
await assert.rejects(fx.processOrderAdjustment(as('cashier', voidGrab)), /approval/i, 'a cashier with Shift & Register still needs a manager');
assert.equal(await read('financialApprovals'), null, 'a refused action leaves no approval');

// 2. The tick alone runs every action, and the ledger follows.
const start = await receivable();
const added = await fx.recordPlatformCatchup(as('louize', rekey));
assert.equal(await receivable(), start + 150);
assert.equal(await I.verifiedPlatformRekey(db, await read(`orders/${added.orderId}`)), true, 'the order archive guard accepts the re-key');
assert.equal((await fx.correctPlatformPresettlement(as('louize', correct))).net, 140);
assert.equal(await receivable(), start + 140);
await fx.settlePlatformPayout(as('louize', settle)); assert.equal((await read('orders/GF-1')).settlementStatus, 'settled'); assert.equal(await receivable(), start - 150);
await assert.rejects(fx.processOrderAdjustment(as('louize', {...voidGrab, orderId: 'GF-1'})), /payout/i, 'a settled order cannot be voided');
await fx.reversePlatformPayout(as('louize', reverse)); assert.equal(await receivable(), start + 140);
await fx.processOrderAdjustment(as('louize', voidGrab)); assert.equal((await read('orders/GF-3')).voided, true); assert.equal(await receivable(), start - 10);

// 3. Each action names who did it and the record cannot be used again.
const records = Object.entries(await read('financialApprovals'));
assert.deepEqual(records.map(([, r]) => r.action).sort(), ['correct_platform_presettlement', 'rekey_platform_order', 'reverse_platform_payout', 'settle_platform_payout', 'void']);
for (const [, r] of records) assert.deepEqual([r.basis, r.approvedBy, r.requestedBy, r.approvedEmail, r.approvedRole, r.usedAt > 0], ['platform_payouts_access', 'louize', 'louize', 'Louize', 'staff', true]);
assert.equal((await read('orders/GF-3')).voidApprovedBy, 'Louize');
// Same action, order, amount and unexpired: only `usedAt` stands between this record and a second use.
const manager = {action: 'rekey_platform_order', sourceId: 'GF-10', amount: 200, approvedBy: 'boss', approvedRole: 'manager', expiresAt: NOW + 6e5};
await db.ref('financialApprovals').update({USED: {...manager, usedAt: NOW}, FRESH: manager});
const next = {...rekey, platformRef: 'GF-10'};
await assert.rejects(fx.recordPlatformCatchup(as('finance', {...next, approvalId: 'USED'})), /already used/, 'a used record cannot be used again');
await fx.recordPlatformCatchup(as('finance', {...next, approvalId: 'FRESH'}));
assert.equal((await read('financialApprovals/FRESH')).usedAt > 0, true, 'a manager approval sent by an older page or by an account without the tick still works');

// Two submissions at once: one is saved, the other is refused, and the ledger moves once.
const once = async (label, run) => { const before = await receivable(), results = await Promise.allSettled([run(0), run(1)]), refused = results.filter((r) => r.status === 'rejected'); assert.equal(refused.length, 1, `${label}: exactly one is refused`); assert.match(refused[0].reason.message, /still being saved|already/, label); return Math.round((await receivable() - before) * 100) / 100; };
assert.equal(await once('re-key', () => fx.recordPlatformCatchup(as('louize', {...rekey, platformRef: 'GF-11'}))), 150);
assert.equal(await once('settle', (i) => fx.settlePlatformPayout(as('louize', {...settle, payoutId: `po_2${i}`, orderIds: ['GF-2'], actualPayout: 150}))), -150);
const race = await Promise.allSettled([fx.settlePlatformPayout(as('louize', {...settle, payoutId: 'po_3', orderIds: ['GF-4'], actualPayout: 150})), fx.processOrderAdjustment(as('louize', {...voidGrab, orderId: 'GF-4'}))]);
assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1, 'an order is never both settled and voided');
assert.equal(Object.keys(await read('paymentDecisionLocks') || {}).length, 0, 'every lock is released');

// Add missed item, on the tick alone.
await fx.correctPlatformPresettlement(as('louize', {action: 'lookup', channel: 'grabfood', platformRef: 'GF-1'}));
await db.ref('orders/GF-1/inventoryDeducted').set(true);
assert.equal((await fx.correctPlatformPresettlement(as('louize', {action: 'add_items', requestId: 'request_tick_add', channel: 'grabfood', platformRef: 'GF-1', lineItems: [{itemKey: 'latte', size: 'S', qty: 1, unitTotal: 200}], commission: 50, reason: 'Missed'}))).gross, 400);

// 4. The tick never reaches an in-store sale, even together with Shift & Register.
await assert.rejects(fx.processOrderAdjustment(as('louize', {action: 'void', orderId: 'POS-1', reason: 'x'})), /required permission/);
await db.ref('adminPerms/louize/registerOps').set(true);
await assert.rejects(fx.processOrderAdjustment(as('louize', {action: 'void', orderId: 'POS-1', reason: 'x'})), /approval/i);

// 5. Removing the tick takes effect at once.
await db.ref('adminPerms/louize').set({registerOps: true});
await assert.rejects(fx.processOrderAdjustment(as('louize', {...voidGrab, orderId: 'GF-1'})), /approval/i);
console.log('PASS: the Platform Payouts tick needs no manager approval for GrabFood/FoodPanda work, opens nothing else, and every action names who did it.');
