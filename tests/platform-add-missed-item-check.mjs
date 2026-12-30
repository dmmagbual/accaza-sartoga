// An item the cashier left off a GrabFood/foodpanda order (29 Dec 2026). It is added to the same order,
// number and shift; only the difference posts, on the sale date; its stock and cost post once and
// come back on a void. The Z report of a closed shift is re-issued with a note.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

const require = createRequire(import.meta.url), safety = require('../functions/lib/write-safety.js'), {createHash} = require('node:crypto');
const writeSafety = {...safety, safeAtomicUpdate: (db, writes) => safety.safeAtomicUpdate(db, structuredClone(writes))};
const NOW = Date.parse('2026-12-29T09:50:00+08:00'), SOLD = Date.parse('2026-12-26T02:44:00+08:00');
const menuItems = {latte: {name: 'Cafe Latte', cat: 'coffee', priceS: 195, priceM: 205, priceL: 215, options: ['temp', 'top']}, cookie: {name: 'Cookie', cat: 'pastry', priceS: 90}, mystery: {name: 'New Cake', cat: 'pastry', needsBuilding: true, priceS: 150}};
const optionGroups = {temp: {name: 'Temperature', type: 'single', choices: [{label: 'Hot'}, {label: 'Iced'}]}, top: {name: 'Toppings', type: 'multi', choices: [{label: 'Whipped Cream'}]}};
const recipes = {latte: {base: [{ing: 'milk', qtyS: 200, qtyM: 250, qtyL: 300}], choiceAdd: {top: {'Whipped Cream': {ings: [{ing: 'cream', qtyS: 20, qtyM: 20, qtyL: 20}]}}}}, cookie: {base: [{ing: 'dough', qtyS: 1, qtyM: 1, qtyL: 1}]}};
const inventory = {milk: {name: 'Milk', unit: 'ml', stock: 10000, cost: 0.1, inventoryAccount: '1230', costAccount: '5000'}, cream: {name: 'Cream', unit: 'g', stock: 1000, cost: 0.5, inventoryAccount: '1230', costAccount: '5000'}, dough: {name: 'Dough', unit: 'pcs', stock: 100, cost: 12, inventoryAccount: '1220', costAccount: '5030'}};
const order = (id, extra) => ({id, source: 'pos', channel: 'grabfood', platformRef: id, status: 'Completed', payment: 'GrabFood', payments: [{method: 'GrabFood', amount: 205, ref: id}], shiftId: 'SH-1', staff: 'Allen',
  lineItems: [{itemKey: 'latte', name: 'Cafe Latte (M)', size: 'M', optLabels: ['Hot'], qty: 1, unitTotal: 205}], items: 'Cafe Latte (M) (Hot) x1', subtotal: 205, total: 205, grossPlatform: 205, commission: 51.25, commissionRate: 0.25, platformDiscount: 0, platformMerchantPromo: 0, platformDeliveryFeeDiscount: 0, netSalesPlatform: 205, netPlatform: 153.75, settlementStatus: 'unsettled', timestamp: SOLD, completedAt: SOLD, ...extra});
const db = createFakeDatabase({admins: {boss: 'superadmin', clerk: 'staff'}, adminPerms: {clerk: {orders: true}}, cfAccounts: {}, menuItems, optionGroups, recipes, inventory,
  shifts: {'SH-1': {id: 'SH-1', status: 'closed', staff: 'Allen', openAt: SOLD - 36e5, closeAt: SOLD + 36e5, openingFloat: 4000, countedCash: 4000, variance: 0, zReport: {net: 205, countedCash: 4000, variance: 0, capturedAt: SOLD + 36e5}}},
  orders: {'GF-A': order('GF-A'), 'GF-B': order('GF-B'), 'GF-C': order('GF-C'), 'GF-LATE': order('GF-LATE'), 'GF-PAID': order('GF-PAID', {settlementStatus: 'settled', payoutId: 'P1'}), 'GF-VOID': order('GF-VOID', {voided: true}), 'GF-REF': order('GF-REF', {refundAmount: 20}), 'GF-WAIT': order('GF-WAIT'),
    'FP-A': order('FP-A', {channel: 'foodpanda', grossPlatform: 200, total: 200, subtotal: 200, netSalesPlatform: 200, commission: 60, platformWht: 1, platformVat: 7.2, netPlatform: 131.8})},
  activeOrders: {'GF-A': order('GF-A')}});
const {exports: fx, internal: I} = loadFunctions(db, {now: NOW, expose: ['finalizeOrderInventory', 'reverseOrderInventoryAt', 'postOrderFinancial'], libOverrides: {'./lib/write-safety': writeSafety}});
const read = async (path) => (await db.ref(path).get()).val(), auth = (uid) => ({uid, token: {}}), server = {uid: 'server', role: 'server'};
const ids = ['GF-A', 'GF-B', 'GF-C', 'GF-LATE', 'GF-PAID', 'GF-REF', 'FP-A'];
for (const id of ids) { await I.finalizeOrderInventory(db, id, await read(`orders/${id}`)); await I.postOrderFinancial(db, await read(`orders/${id}`), {}, server, {}); }
let n = 0;
const approve = async (sourceId, amount, action = 'correct_platform_presettlement', extra = {}) => { const id = `AP${++n}`; await db.ref(`financialApprovals/${id}`).set({action, sourceId, amount, approvedBy: 'boss', approvedRole: 'superadmin', expiresAt: NOW + 6e5, ...extra}); return id; };
const add = async (ref, net, lineItems, data = {}, uid = 'boss') => JSON.parse(JSON.stringify(await fx.correctPlatformPresettlement({auth: auth(uid), data: {action: 'add_items', requestId: `request_${ref}_${++n}`, channel: ref.startsWith('FP') ? 'foodpanda' : 'grabfood', platformRef: ref, lineItems, commission: 0, reason: 'Missed item', approvalId: await approve(ref, net), ...data}})));
const net = async (id) => { const out = {}; Object.values(await read('financialMovements')).filter((m) => m.sourceId === id).forEach((m) => m.lines.forEach((l) => { out[l.account] = Math.round(((out[l.account] || 0) + Number(l.debit || 0) - Number(l.credit || 0)) * 100) / 100; })); return out; };
const stock = async (id) => Number((await read(`inventory/${id}`)).stock);
const latte = {itemKey: 'latte', size: 'L', optLabels: ['Iced', 'Whipped Cream'], qty: 2, unitTotal: 215}, cookie = {itemKey: 'cookie', size: 'S', optLabels: [], qty: 1, unitTotal: 90};

// 1. Sale, stock and cost of the added items, once.
{
  const before = {milk: await stock('milk'), cream: await stock('cream'), dough: await stock('dough')}, request = {requestId: 'request_first_add', commission: 130};
  const done = await add('GF-A', 390, [latte, cookie], request), o = await read('orders/GF-A');
  assert.deepEqual([done.grossAdded, done.gross, done.net, done.cost, done.costPending, done.zReport], [520, 725, 543.75, 92, [], 'reissued']);
  assert.deepEqual([o.total, o.subtotal, o.grossPlatform, o.netSalesPlatform, o.commission, o.netPlatform, o.payments[0].amount], [725, 725, 725, 725, 181.25, 543.75, 725]);
  assert.deepEqual([o.shiftId, o.platformRef, o.timestamp, o.settlementStatus], ['SH-1', 'GF-A', SOLD, 'unsettled'], 'same shift, number and date');
  assert.deepEqual(o.lineItems.map((l) => [l.name, l.qty, l.unitTotal, (l.optLabels || []).join('+')]), [['Cafe Latte (M)', 1, 205, 'Hot'], ['Cafe Latte (L)', 2, 215, 'Iced+Whipped Cream'], ['Cookie', 1, 90, '']]);
  assert.equal(o.items, 'Cafe Latte (M) (Hot) x1, Cafe Latte (L) (Iced, Whipped Cream) x2, Cookie x1');
  assert.deepEqual([before.milk - await stock('milk'), before.cream - await stock('cream'), before.dough - await stock('dough')], [600, 40, 1], 'the options\' own ingredients are deducted');
  assert.deepEqual([o.costCorrectionTotal, o.costPendingLines], [92, undefined]);
  const active = await read('activeOrders/GF-A'); assert.deepEqual([active.total, active.lineItems.length], [725, 3], 'the live order list follows');
  const movement = await read('financialMovements/platform_presettle_GF-A_1'); assert.equal(movement.occurredAt, SOLD, 'posted on the sale date');
  const books = await net('GF-A'); assert.deepEqual([books['asset:platform_receivable:grabfood'], books['expense:platform_commission'], books['revenue:sales'], books['coa:1230'], books['coa:1220'], books['coa:5000'], books['coa:5030']], [543.75, 181.25, -725, -80, -12, 80, 12]);
  const shift = await read('shifts/SH-1'); assert.deepEqual([shift.zReport.amendmentKind, shift.zReport.amendedOrderId, shift.zReport.countedCash, shift.zReport.postedVariance], ['item_added', 'GF-A', 4000, 0]); assert.ok(await read('shiftZHistory/SH-1/1'), 'the first Z report is kept');
  const again = await add('GF-A', 390, [latte, cookie], request); assert.equal(again.duplicate, true); assert.equal(again.cost, 92);
  assert.equal((await read('orders/GF-A')).total, 725); assert.equal(before.milk - await stock('milk'), 600, 'a retry posts nothing twice'); assert.equal((await read('shifts/SH-1')).zReport.amendmentCount, 1, 'and does not re-issue the Z report again');
  await db.ref('orders/GF-A/preSettlementCorrections/1/zReissuedAt').set(null); assert.equal((await add('GF-A', 390, [latte, cookie], request)).zReport, 'reissued', 'a retry finishes an interrupted Z report');
}
// 2. Voiding later clears the whole order and returns all its stock.
{
  const reason = 'Cancelled', changeHash = createHash('sha256').update(JSON.stringify(['reversal-date:v1', 'void', 'GF-A', '2026-12-26', '725.00', reason])).digest('hex');
  await fx.processOrderAdjustment({auth: auth('boss'), data: {action: 'void', orderId: 'GF-A', accountingDate: '2026-12-26', reason, restock: true, approvalId: await approve('GF-A', 725, 'void', {changeHash})}});
  const kept = await net('GF-A'); assert.deepEqual([kept['asset:platform_receivable:grabfood'], kept['revenue:sales'], kept['coa:5000'], kept['coa:5030']], [0, 0, 80, 12], 'the void reverses the sale; cost follows the stock');
  const cream = await stock('cream'), dough = await stock('dough'); await I.reverseOrderInventoryAt(db, 'GF-A', 'orders');
  assert.deepEqual([await stock('cream') - cream, await stock('dough') - dough], [40, 1]);
  assert.ok(Object.values(await net('GF-A')).every((value) => value === 0), JSON.stringify(await net('GF-A')));
  const back = Object.values(await read('financialMovements')).filter((m) => m.type === 'order_cost_correction_reversal'); assert.equal(back.length, 2); assert.ok(back.every((m) => m.occurredAt === Date.parse('2026-12-26T00:00:00+08:00')), 'cost reverses on the void date, like the sale');
}
// 3. The total was corrected earlier: only stock and cost post. A second item can be added after the first.
{
  const done = await add('GF-B', 0, [cookie], {amountAlreadyIncluded: true}); assert.deepEqual([done.grossAdded, done.gross, done.cost], [0, 205, 12]); assert.equal(await read('financialMovements/platform_presettle_GF-B_1'), null);
  const second = await add('GF-B', 67.5, [cookie], {commission: 22.5}); assert.deepEqual([second.gross, second.net], [295, 221.25]); assert.equal((await read('orders/GF-B')).lineItems.length, 3);
}
// 4. An item with no recipe is sold; its cost waits in Sales awaiting cost.
{
  const done = await add('GF-C', 150, [{itemKey: 'mystery', size: 'S', qty: 1, unitTotal: 150}]); assert.deepEqual(done.costPending.map((x) => x.itemName), ['New Cake']);
  assert.equal((await read('orders/GF-C')).costPendingLines, 1); assert.equal(Object.values(await read('uncostedSales')).filter((r) => r.orderId === 'GF-C' && r.status === 'open').length, 1);
}
// 5. FoodPanda withholding tax and VAT follow the added sale.
{
  const done = await add('FP-A', 65.9, [{...cookie, unitTotal: 100}], {commission: 30}), o = await read('orders/FP-A'); assert.deepEqual([o.platformWht, o.platformVat, o.netPlatform, done.net], [1.5, 10.8, 197.7, 197.7]);
  assert.equal(Math.round((await net('FP-A'))['asset:platform_receivable:foodpanda'] * 100) / 100, 197.7);
}
// 6. A sale whose posting is still missing is posted at its original amount first, never twice.
{
  await db.ref('financialMovements/sale_GF-LATE').set(null); await db.ref('financialCommandClaims/sale_GF-LATE').set(null); await add('GF-LATE', 90, [cookie]); await I.postOrderFinancial(db, await read('orders/GF-LATE'), {}, server, {});
  const books = await net('GF-LATE'); assert.deepEqual([books['revenue:sales'], books['asset:platform_receivable:grabfood']], [-295, 243.75]);
}
// 7. Correcting the amount later keeps the added item's cost on the order.
{
  const approvalId = await approve('GF-LATE', 5); await fx.correctPlatformPresettlement({auth: auth('boss'), data: {action: 'correct', channel: 'grabfood', platformRef: 'GF-LATE', gross: 295, commission: 46.25, reason: 'Statement', approvalId}});
  const o = await read('orders/GF-LATE'); assert.deepEqual([o.commission, o.netPlatform, o.costCorrectionTotal, o.lineItems.length, o.preSettlementCorrectionVersion], [46.25, 248.75, 12, 2, 2]); assert.equal((await net('GF-LATE'))['asset:platform_receivable:grabfood'], 248.75);
}
// 8. Refusals leave the order and the approval untouched.
{
  const cases = [['GF-PAID', [cookie], /settled payout/], ['GF-VOID', [cookie], /voided/], ['GF-REF', [cookie], /refunded/], ['GF-WAIT', [cookie], /still posting/], ['GF-NONE', [cookie], /No matching/], ['GF-B', [], /Enter the items/], ['GF-B', [{...cookie, qty: 0}], /quantity/], ['GF-B', [{...cookie, qty: 1.5}], /quantity/], ['GF-B', [{...cookie, unitTotal: -1}], /valid price/], ['GF-B', [{...cookie, unitTotal: 0}], /price of the missed item/],
    ['GF-B', [{...latte, optLabels: ['Oat']}], /not an option/], ['GF-B', [{...latte, optLabels: ['Hot', 'Iced']}], /Choose only one/], ['GF-B', [{...latte, itemKey: 'gone'}], /not on the menu/]], before = JSON.stringify(await read('orders'));
  for (const [ref, lines, message] of cases) { await assert.rejects(add(ref, 90, lines), message, `${ref} ${message}`); assert.equal((await read(`financialApprovals/AP${n}`)).usedAt, undefined); }
  await assert.rejects(add('GF-B', 1, [cookie]), /does not match/, 'the approval must be for this amount');
  await assert.rejects(add('GF-B', 90, [cookie], {}, 'clerk'), /permission|access/i);
  assert.equal(JSON.stringify(await read('orders')), before);
  await db.ref('accountingPeriods/2026-12').set({status: 'closed'}); await assert.rejects(add('GF-B', 90, [cookie]), /period|closed|locked/i); assert.equal(JSON.stringify(await read('orders')), before);
}
// 9. A payout names every order that stops it by platform number, date, time and amount, before any approval is used.
{
  const at = (value) => ({timestamp: Date.parse(value), completedAt: Date.parse(value)});
  for (const [id, extra] of [['GF-U1K5AR', {platformRef: 'GF-0123', ...at('2026-11-03T14:05:00+08:00')}], ['GF-XQ3E31', {platformRef: 'GF-123', ...at('2026-11-28T09:30:00+08:00')}], ['GF-OUT', {platformRef: 'GF-9', ...at('2026-10-31T23:59:00+08:00')}], ['GF-FLAG', {platformRef: 'GF-8', ...at('2026-11-04T08:00:00+08:00')}], ['GF-OK', {platformRef: 'GF-7', ...at('2026-11-05T08:00:00+08:00')}]]) await db.ref(`orders/${id}`).set(order(id, extra));
  await db.ref('platformRefDuplicates/GF-FLAG').set({key: 'GF-8'});
  const settle = async (orderIds) => fx.settlePlatformPayout({auth: auth('boss'), data: {payoutId: `po_${++n}`, channel: 'grabfood', periodStart: '2026-11-01', periodEnd: '2026-11-30', orderIds, actualPayout: 0, payoutDate: '2026-12-01', allocations: {}}});
  await assert.rejects(settle(['GF-OK', 'GF-U1K5AR', 'GF-XQ3E31']), (error) => /same platform reference/.test(error.message) && error.message.includes('GF-0123 · 3 Nov 2026, 2:05 pm · ₱205.00 (GF-U1K5AR)') && error.message.includes('GF-123 · 28 Nov 2026, 9:30 am · ₱205.00 (GF-XQ3E31)') && !error.message.includes('GF-OK'));
  await assert.rejects(settle(['GF-OUT']), /outside the applied payout dates[^]*GF-9 · 31 Oct 2026, 11:59 pm/);
  await assert.rejects(settle(['GF-FLAG']), /duplicate platform number[^]*GF-8 · 4 Nov 2026/);
  await assert.rejects(settle(['GF-PAID', 'GF-VOID']), /Not eligible[^]*GF-PAID[^]*GF-VOID/);
  await assert.rejects(settle(['GF-OK']), /Variance allocations/, 'a clean order passes the order checks and goes on to the payout figures');
}
console.log('PASS: a missed platform item posts its sale, commission, stock and cost once, re-issues the Z report, and reverses with the order.');
