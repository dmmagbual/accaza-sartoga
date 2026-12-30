// Discounts, withholding tax and VAT on a missed Grab/FoodPanda order re-keyed from Platform Payouts
// (30 Dec 2026). The figures must equal what the till would have recorded for the same order, the
// server must work them out itself, and the posting must balance and reverse in full.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

const require = createRequire(import.meta.url), read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const P = require('../functions/lib/platform-channels.js'), F = require('../functions/lib/financial.js');
assert.equal(read('functions/lib/platform-channels.js'), read('assets/js/shared/platform-channels.js'), 'browser and server platform rules must be identical');

// 1. The till's own code, run on the same inputs, is the reference.
const till = read('src/admin/pos/50e-cart-checkout.js');
const defs = till.slice(till.indexOf('function platDiscDefs('), till.indexOf('function refreshPlat()'));
const charge = till.slice(till.indexOf('var prate=channelRate(posChannel)'), till.indexOf('await chargeSale(sub,pNetSales'));
assert.ok(defs.length > 500 && charge.includes('pnet='), 'till platform calculation not found');
function atTill(channel, tot, discounts, rates) {
  const values = {}, ids = new Function(`${defs};return platDiscDefs`)()(channel);
  ids.forEach((d, i) => { values[d[0]] = discounts[i] ? discounts[i].type : d[2]; values[d[1]] = discounts[i] ? discounts[i].value : 0; });
  const document = {getElementById: (id) => ({value: values[id]})};
  return new Function('document', 'posChannel', 'tot', 'rates', 'alert', `var _r2=function(n){return Math.round((Number(n)||0)*100)/100;},channelRate=()=>rates.rate,channelWht=()=>rates.wht,channelVat=()=>rates.vat;${defs};${charge};return {lines:pdiscounts.lines,discount:pdAmt,discountPct:pdPct,merchantPromo:pdiscounts.merchantPromo,deliveryFeeDiscount:pdiscounts.deliveryFeeDiscount,commission:pcomm,wht:pwht,vat:pvat,netSales:pNetSales,net:pnet};`)(document, channel, tot, rates, () => { throw new Error('refused'); });
}
const cases = [[], [{type: 'Delivery / Pickup', value: 10}], [{type: 'Delivery / Pickup', value: '7.5'}, {type: 'Mega promo', value: 12.5}, {type: '', value: 33.33}, {type: 'delivery voucher', value: 19.99}], [{type: '', value: 5}, {type: 'Ads', value: 0}, {type: 'Bundle', value: 0.01}]];
let compared = 0;
for (const channel of ['grabfood', 'foodpanda']) for (const gross of [195, 680, 763.35, 1333.33]) for (const discounts of cases) {
  const rates = P.CHANNELS.find((c) => c.k === channel), mine = P.deductions(channel, gross, discounts, null), theirs = atTill(channel, gross, discounts, rates);
  for (const key of Object.keys(theirs)) assert.deepEqual(mine[key], theirs[key], `${channel} ${gross} ${key} must match the till`);
  compared++;
}
assert.equal(compared, 32);
assert.deepEqual(P.discountRows('grabfood').map((r) => r.mode), ['percent', 'percent', 'amount', 'amount']);
assert.deepEqual(P.discountRows('foodpanda').map((r) => r.mode), ['percent', 'amount', 'amount', 'amount']);

// 2. Figures that cannot be right are refused; POS Settings rates win over the defaults.
assert.throws(() => P.deductions('grabfood', 100, [{value: -1}]), /zero or more/);
assert.throws(() => P.deductions('grabfood', 100, [{value: 'x'}]), /zero or more/);
assert.throws(() => P.deductions('grabfood', 100, [{value: 101}]), /100%/);
assert.throws(() => P.deductions('grabfood', 100, [{value: 60}, {value: 50}]), /more than the gross/);
assert.throws(() => P.deductions('grabfood', 100, [{value: 90}], null, 20), /cannot be more than the gross/);
assert.throws(() => P.deductions('grabfood', 100, Array(5).fill({value: 1})), /at most 4/);
assert.throws(() => P.deductions('instore', 100, []), /GrabFood or FoodPanda/);
assert.equal(P.deductions('foodpanda', 1000, [], {foodpanda: {rate: 0.2, wht: 0, vat: 0.01}}).net, 790);
assert.equal(P.deductions('grabfood', 1000, [], null, 0).commission, 0, 'a zero commission typed by the user is kept');
assert.deepEqual(['123', ' GF-123', 'gf-123', 'GF-', '', null].map((v) => P.reference('grabfood', v)), ['GF-123', 'GF-123', 'GF-123', '', '', '']);
assert.equal(P.reference('foodpanda', 'o7km-49a7'), 'FP-o7km-49a7');

// 3. The server records and posts them.
const realWriteSafety = require('../functions/lib/write-safety.js');
const writeSafety = {...realWriteSafety, safeAtomicUpdate: (db, writes) => realWriteSafety.safeAtomicUpdate(db, structuredClone(writes))};
const NOW = Date.parse('2026-12-30T10:00:00+08:00'), approval = (ref, amount) => ({action: 'rekey_platform_order', sourceId: ref, amount, approvedBy: 'mgr_uid', approvedRole: 'manager', approvedName: 'Manager', expiresAt: NOW + 600000});
const db = createFakeDatabase({admins: {mgr_uid: 'manager'}, menuItems: {latte: {name: 'Latte', priceL: 500}}, posSettings: {channels: {foodpanda: {rate: 0.3, wht: 0.005, vat: 0.036}}},
  financialApprovals: {A1: approval('GF-1', 1000), A2: approval('FP-2', 1000), A3: approval('GF-3', 1000), A4: approval('GF-4', 1000)}});
const {exports: fx, internal} = loadFunctions(db, {now: NOW, expose: ['platformRefKey'], libOverrides: {'./lib/write-safety': writeSafety}});
const value = async (path) => (await db.ref(path).get()).val();
const rekey = (data) => fx.recordPlatformCatchup({auth: {uid: 'mgr_uid', token: {email: 'manager@example.test'}}, data: {date: '2026-12-26', gross: 1000, reference: 'Missed order', orderLines: [{itemKey: 'latte', size: 'L', qty: 2, unitTotal: 500}], ...data}});
for (const ref of ['gf-1.2/3', ' GF-a#b[c]$ ']) assert.equal(P.refKey(ref), internal.platformRefKey(ref), 'the browser looks up the same index key as the server');

const grabDiscounts = [{type: 'Delivery / Pickup', value: 10}, {type: 'Promo', value: 5}, {type: 'Bundle', value: 20}, {type: '', value: ''}];
const grab = await rekey({channel: 'grabfood', platformRef: 'GF-1', commission: 232.5, commissionRate: 0.25, approvalId: 'A1', discounts: grabDiscounts});
assert.deepEqual([grab.discount, grab.commission, grab.wht, grab.vat, grab.net], [170, 232.5, 0, 0, 597.5]);
const order = await value(`orders/${grab.orderId}`);
assert.deepEqual([order.subtotal, order.grossPlatform, order.platformDiscount, order.platformMerchantPromo, order.platformDeliveryFeeDiscount, order.platformDiscountPct, order.netSalesPlatform, order.total, order.netPlatform], [1000, 1000, 170, 70, 100, 5, 830, 830, 597.5]);
// Every money field the till stores on a platform sale is on the re-key too, with the till's meaning.
const stored = read('src/admin/pos/50f-sale-persistence.js').split('\n').find((l) => l.includes('order.grossPlatform=platform.gross'));
for (const [, field] of stored.matchAll(/order\.(\w+)=/g)) assert.notEqual(order[field], undefined, `${field} is stored by the till but not by the re-key`);
assert.deepEqual([order.discount, order.commissionRate], [170, 0.25], 'the receipt can show the discount');
assert.deepEqual(order.platformDiscountLines.map((l) => [l.type, l.category, l.amount]), [['Delivery / Pickup', 'delivery_fee_discount', 100], ['Promo', 'merchant_funded_promo', 50], ['Bundle', 'merchant_funded_promo', 20]]);
const net = (movements, account) => F.money(movements.flatMap((m) => m.lines).filter((l) => l.account === account).reduce((s, l) => s + l.debit - l.credit, 0));
const movementsOf = async (id) => Object.values(await value('financialMovements') || {}).filter((m) => m.sourceId === id);
let rows = await movementsOf(grab.orderId);
assert.ok(rows.length, 'the re-key posts to Finance Books');
for (const m of rows) assert.equal(F.money(m.lines.reduce((s, l) => s + l.debit - l.credit, 0)), 0, 'the posting balances');
assert.deepEqual([net(rows, 'asset:platform_receivable:grabfood'), net(rows, 'expense:platform_commission'), net(rows, 'revenue:platform_discount'), net(rows, 'revenue:sales')], [597.5, 232.5, 170, -1000]);
assert.equal(rows.flatMap((m) => m.lines).some((l) => /estimate_variance/.test(l.account)), false, 'nothing falls into estimate variance');
const reversal = F.netMovementCorrection(rows, grab.orderId, 'order_void', 'void');
assert.equal(net([...rows, reversal], 'asset:platform_receivable:grabfood'), 0, 'a void clears the receivable'); assert.equal(net([...rows, reversal], 'revenue:platform_discount'), 0);
const audit = Object.values(await value('operationalAudit')).find((r) => r.sourceId === grab.orderId);
assert.deepEqual([audit.net, audit.discounts.length, audit.commission], [597.5, 3, 232.5], 'the audit record keeps the deductions');

// FoodPanda withholding tax and VAT come from POS Settings, and the browser cannot override them.
const panda = await rekey({channel: 'foodpanda', platformRef: 'FP-2', commission: 300, commissionRate: 0.3, approvalId: 'A2', discounts: [{type: 'Delivery / Pickup', value: 0}, {type: 'Promo', value: 50}], wht: 0, vat: 0, net: 700});
assert.deepEqual([panda.discount, panda.wht, panda.vat, panda.net], [50, 5, 36, 609]);
rows = await movementsOf(panda.orderId);
assert.deepEqual([net(rows, 'asset:platform_receivable:foodpanda'), net(rows, 'asset:withholding_tax'), net(rows, 'expense:platform_service_vat')], [609, 5, 36]);

// A page opened before this release sends no discounts and still works.
const old = await rekey({channel: 'grabfood', platformRef: 'GF-3', commission: 250, commissionRate: 0.25, approvalId: 'A3', orderLines: undefined, lineItems: [{itemKey: 'latte', size: 'L', qty: 2, unitTotal: 500}]});
assert.deepEqual([old.discount, old.net], [0, 750]); assert.equal((await value(`orders/${old.orderId}`)).total, 1000);

// Refusals happen before the approval is used, so it can be used for the corrected entry.
await assert.rejects(rekey({channel: 'grabfood', platformRef: 'GF-4', commission: 0, approvalId: 'A4', discounts: [{value: 60}, {value: 50}]}), /more than the gross/);
await assert.rejects(rekey({channel: 'grabfood', platformRef: 'GF-1', commission: 0, approvalId: 'A4', discounts: []}), /already recorded/);
assert.equal((await value('financialApprovals/A4')).claimKey, undefined, 'a refused entry does not use up the approval');
console.log('PASS: re-keyed platform orders take the till\'s discounts, withholding tax and VAT; 32 cases equal the till, and postings balance and reverse in full.');
