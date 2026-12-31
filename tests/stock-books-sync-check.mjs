#!/usr/bin/env node
/* Stock value equals Finance Books after every movement (31 Dec 2026). Receipts on a negative balance and the
   opening stock of new items changed stock value without a posting, which left ₱4,303.11 between the two. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
const require = createRequire(import.meta.url), NOW = Date.parse('2026-12-31T10:00:00+08:00'), cents = (value) => Math.round(value * 100) / 100;
const safety = require('../functions/lib/write-safety.js'), safe = {...safety, safeAtomicUpdate: (database, writes) => safety.safeAtomicUpdate(database, structuredClone(writes))};
const item = (stock, cost, extra = {}) => ({name: 'Straw', unit: 'pc', type: 'consumable', stock, cost, inventoryAccount: '1230', costAccount: '5040', ...extra});
function world(inventory) {
  const db = createFakeDatabase({admins: {sa: 'superadmin'}, suppliers: {s1: {name: 'Farm Co', active: true}}, inventory, inventoryAccounting: Object.fromEntries(Object.entries(inventory).map(([id, row]) => [id, {balance: row.stock, unitCost: row.cost, version: 1, applied: {}}]))});
  const {exports: fx, internal} = loadFunctions(db, {now: NOW, expose: ['applyInventoryMovement'], libOverrides: {'./lib/write-safety': safe}});
  const read = async (path) => (await db.ref(path).get()).val(), actor = {uid: 'sa', role: 'superadmin'};
  const move = async (raw) => (await internal.applyInventoryMovement(db, {itemId: 'straw', occurredAt: NOW, ...raw}, actor)).movement;
  const books = async (code) => cents(Object.values(await read('financialMovements') || {}).flatMap((row) => Object.values(row.lines)).filter((line) => line.account === `coa:${code}`).reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0));
  return {db, read, move, books, call: (name, data) => fx[name]({auth: {uid: 'sa', token: {}}, data})};
}
const value = async (w, id = 'straw') => cents(await w.read(`inventoryAccounting/${id}/balance`) * await w.read(`inventoryAccounting/${id}/unitCost`));

// 1. The real case of 18 Dec: 5,000 straws at 0.2978 received at -2,618 carried at 1.757.
{
  const w = world({straw: item(-2618, 1.757)}), start = await value(w);
  await w.call('savePurchase', {action: 'save', invoiceId: 'pinv_straw1', supplierId: 's1', ref: '', date: '2026-12-31', payMode: 'account', lines: [{itemId: 'straw', stockQty: 5000, qty: 5000, recvUnit: 'pc', total: 1489}]});
  assert.equal(cents(await value(w) - start), await w.books('1230'), 'stock and books move by the same amount');
  assert.equal(await w.books('5040'), -3820.19, 'too much cost of sales was charged at 1.757; the receipt gives it back');
  const id = 'invmove_purchase_pinv_straw1_straw_trueup', journal = await w.read(`financialMovements/${id}`); assert.equal(journal.type, 'inventory_shortage_revaluation');
  await w.call('savePurchase', {action: 'finish', invoiceId: 'pinv_straw1'}); await w.move({movementId: 'purchase_pinv_straw1_straw', type: 'purchase', qty: 5000, unitCost: 0.2978, sourceType: 'purchase-invoice', sourceId: 'pinv_straw1'});
  assert.equal(await w.books('5040'), -3820.19, 'a retry posts nothing more');
}
// 2. A receipt interrupted between stock and the posting is completed by its retry.
{
  const w = world({straw: item(-100, 1)}), raw = {movementId: 'purchase_x_straw', type: 'purchase', qty: 50, unitCost: 3, sourceType: 'purchase-invoice', sourceId: 'x'};
  await w.move(raw); await w.db.ref('financialMovements').set(null); await w.db.ref('financialCommandClaims').set(null);
  await w.move(raw); assert.equal(await w.books('1230'), -200); assert.equal(await w.books('5040'), 200, 'the 100 already sold cost 2 more each');
}
// 3. Positive stock and plain receipts post nothing extra; an amendment keeps its own posting; a closed month refuses first.
{
  const w = world({straw: item(10, 1)});
  assert.equal((await w.move({movementId: 'p1', type: 'purchase', qty: 5, unitCost: 4, sourceType: 'purchase-invoice'})).stockTrueUp, undefined);
  const plainSale = await w.move({movementId: 's1', type: 'sale_usage', qty: -30, sourceType: 'order'});
  for (const field of ['reversalOf', 'usageKind', 'usageAccount', 'offsetAccount', 'adjustmentNature', 'importPurpose', 'classificationConfirmed']) assert.ok(!(field in plainSale), `an ordinary sale stores no blank ${field}`);
  assert.equal((await w.move({movementId: 'p2', type: 'purchase', qty: 5, unitCost: 9, sourceType: 'purchase-amend'})).stockTrueUp, undefined); assert.equal(await w.read('financialMovements'), null);
  await w.db.ref('accountingPeriods/2026-12').set({status: 'closed'}); const before = await w.read('inventoryAccounting/straw/balance');
  await assert.rejects(w.move({movementId: 'p3', type: 'purchase', qty: 5, unitCost: 9, sourceType: 'purchase-invoice'}), /closed/); assert.equal(await w.read('inventoryAccounting/straw/balance'), before);
}
// 4. The opening stock of a new item reaches Owner's Capital; a stock import posts its whole change in value.
{
  const w = world({straw: item(0, 0), cup: item(10, 4)});
  await w.call('postInventoryMovements', {movements: [{movementId: 'manual_edit_new_straw', itemId: 'straw', type: 'manual_edit', qty: 50, unitCost: 67.5, setCost: true, offsetAccount: '3000', adjustmentNature: 'beginning-inventory', sourceType: 'new-inventory-item', sourceId: 'new'}]});
  assert.deepEqual([await w.books('1230'), await w.books('3000')], [3375, -3375]); assert.equal((await w.read('inventoryMovements/manual_edit_new_straw')).unitCost, 67.5);
  await w.call('postInventoryMovements', {movements: [{movementId: 'manual_edit_xlsx_cup', itemId: 'cup', type: 'manual_edit', qty: 2, unitCost: 5, setCost: true, offsetAccount: '5905', adjustmentNature: 'inventory-reconciliation', importPurpose: 'reconciliation', classificationConfirmed: true, sourceType: 'inventory-xlsx', sourceId: 'x'}]});
  assert.equal(await w.books('5905'), -20, '12 at 5 less 10 at 4');
}
// 4b. Returned stock: a sale or usage charged at the old cost and returned at the new one leaves nothing behind.
{
  const w = world({straw: item(0, 1.757)}); let sales = 0; const books = async () => cents(sales + await w.books('1230'));
  sales += (await w.move({movementId: 'sale_o1_straw', type: 'sale_usage', qty: -100, sourceType: 'order', sourceId: 'o1'})).totalCost;
  await w.call('saveInternalUsage', {action: 'save', id: 'use_ret001', kind: 'staff', label: 'Latte', usage: {straw: 10}});
  sales += (await w.move({movementId: 'p1', type: 'purchase', qty: 5000, unitCost: 0.2978, sourceType: 'purchase-invoice'})).totalCost;
  assert.equal(await books(), await value(w));
  await w.move({movementId: 'void_reversal_o1_straw', type: 'void_reversal', qty: 100, sourceType: 'order_reversal', sourceId: 'o1', reversalOf: 'sale_o1_straw'}); sales += 175.7; // Books reverse the original cost of sales
  await w.call('saveInternalUsage', {action: 'reverse', id: 'use_ret001'});
  assert.ok(Math.abs(await books() - await value(w)) <= 0.02); assert.equal(await w.books('6077'), 14.59, 'the usage account carries only what the receipt already gave back to cost of sales');
  assert.ok(Math.abs(await w.books('5040') + 14.59) <= 0.02, 'the voided sale leaves no cost of sales');
}
// 4c. A backdated purchase dates the difference with its bill; a month closed in between never blocks the stock.
{
  const w = world({straw: item(-10, 1)});
  await w.call('savePurchase', {action: 'save', invoiceId: 'pinv_back01', supplierId: 's1', ref: '', date: '2026-11-28', payMode: 'account', lines: [{itemId: 'straw', stockQty: 20, qty: 20, recvUnit: 'pc', total: 60}]});
  const day = async (id) => new Date((await w.read(`financialMovements/${id}`)).occurredAt + 28800000).toISOString().slice(0, 10);
  assert.deepEqual([await day('purchase_ap_pinv_back01'), await day('invmove_purchase_pinv_back01_straw_trueup')], ['2026-11-28', '2026-11-28']);
  const x = world({straw: item(0, 1)}); await x.move({movementId: 's1', type: 'sale_usage', qty: -5, sourceType: 'order', occurredAt: Date.parse('2026-11-20T10:00:00+08:00')}); await x.move({movementId: 'p1', type: 'purchase', qty: 50, unitCost: 2, sourceType: 'purchase-invoice'});
  await x.db.ref('accountingPeriods/2026-11').set({status: 'closed'}); await x.move({movementId: 'v1', type: 'void_reversal', qty: 5, reversalOf: 's1', occurredAt: Date.parse('2026-11-20T10:00:00+08:00')});
  assert.equal(new Date((await x.read('financialMovements/invmove_v1_trueup')).occurredAt + 28800000).toISOString().slice(0, 7), '2026-12');
  await assert.rejects(x.call('postInventoryMovements', {movements: [{movementId: 'e1', itemId: 'straw', type: 'manual_edit', qty: 5, unitCost: 0, setCost: true, offsetAccount: '5905', adjustmentNature: 'wastage', sourceType: 'x'}]}), /without a unit cost/);
}
const STOCK_RETURNS = ['void_reversal', 'refund_reversal', 'usage_reversal'];
// 5. Any order of receipts, sales, usage, bakes, reversals and corrections: the two never drift apart.
{
  let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = (list) => list[Math.floor(random() * list.length)];
  for (let run = 0; run < 25; run += 1) {
    const w = world({straw: item(Math.round(random() * 200 - 100), cents(random() * 5 + 0.1))}), start = await value(w), sold = [], used = []; let outside = 0, trueUps = 0;
    for (let step = 0; step < 40; step += 1) {
      const type = pick(['sale_usage', 'sale_usage', 'purchase', 'staff_use', 'production', 'purchase_quantity_correction', 'purchase_reversal', 'adjustment', 'manual_edit', 'void_reversal', 'refund_reversal', 'usage_reversal']), balance = await w.read('inventoryAccounting/straw/balance'), unitCost = cents(random() * 9 + 0.1), n = Math.ceil(random() * 60);
      const raw = {movementId: `m${run}_${step}`, type, unitCost, qty: ['sale_usage', 'staff_use'].includes(type) ? -n : n, sourceType: type === 'staff_use' ? 'internal-usage' : 'test', usageAccount: '6077'};
      if (type === 'production') raw.offsetAccount = '1210'; if (type === 'adjustment') Object.assign(raw, {offsetAccount: '5905', qty: pick([n, -n])}); if (type === 'manual_edit') Object.assign(raw, {offsetAccount: '5905', setCost: true});
      const from = type === 'usage_reversal' ? used : sold, origin = STOCK_RETURNS.includes(type) ? from.pop() : null; if (STOCK_RETURNS.includes(type)) {if (!origin) continue; Object.assign(raw, {qty: -origin.qty, reversalOf: origin.id});}
      if (type === 'purchase_reversal') raw.qty = -Math.max(1, Math.min(balance, pick([n, balance])));
      let movement; try { movement = await w.move(raw); } catch (error) { assert.match(error.message, /Not enough remaining stock|cannot support this reversal|negative unit cost|cannot be zero/); continue; }
      if (type === 'sale_usage') sold.push(movement); if (type === 'staff_use') used.push(movement); if (['void_reversal', 'refund_reversal'].includes(type)) outside += Math.abs(origin.totalCost);
      if (movement.stockTrueUp) trueUps += 1;
      // Sales post cost of sales and purchases post their bill elsewhere, both at the movement's own value.
      if (['sale_usage', 'purchase', 'purchase_reversal'].includes(type)) outside += movement.totalCost;
      const drift = cents(await value(w) - start - outside - await w.books('1230')); assert.ok(Math.abs(drift) <= 0.05 * (step + 1), `run ${run} step ${step} ${type}: drift ${drift}`);
    }
    if (run === 0) assert.ok(trueUps > 0);
  }
}
// 6. System Health reports a lasting gap, not a small one.
{
  const {buildOperationalExceptions} = require('../functions/lib/operational-exceptions.js'), gap = (difference) => buildOperationalExceptions({stockBooks: {rows: [{code: '1230', stockValue: 500, booksValue: 500 - difference, difference}, {code: '1290', difference: 900}]}}, NOW).exceptions.filter((row) => row.category === 'stock_books_gap');
  assert.equal(gap(99.99).length, 0); assert.equal(gap(-3814.1).length, 1); assert.match(gap(-3814.1)[0].detail, /1230: stock PHP 500\.00, books PHP 4314\.10/); assert.equal(buildOperationalExceptions({}, NOW).exceptions.filter((row) => row.category === 'stock_books_gap').length, 0);
}
// 7. Hot and Iced need no ingredient of their own; a real unmapped choice still does.
{
  const Costing = require('../functions/lib/costing.js'), run = (optLabels) => Costing.costOrder({menuItems: {latte: {name: 'Latte', cat: 'coffee', options: ['og_temp', 'og_shot']}}, optionGroups: {og_temp: {name: 'Temperature', choices: [{label: 'Hot'}, {label: 'Iced'}]}, og_shot: {name: 'Add Shot', choices: [{label: 'Extra'}, {label: 'Hot'}]}}, inventory: {milk: {name: 'Milk', unit: 'ml', cost: 0.1}}, recipes: {latte: {base: [{ing: 'milk', qtyS: 200, qtyM: 200, qtyL: 200}]}}, lineItems: [{itemKey: 'latte', size: 'M', qty: 1, optLabels}]});
  const scoped = Costing.costOrder({menuItems: {t: {name: 'Tea', cat: 'coffee', options: ['og_temp']}}, optionGroups: {og_temp: {name: 'Temperature', choices: [{label: 'Hot'}, {label: 'Iced'}]}}, inventory: {milk: {name: 'Milk', unit: 'ml', cost: 0.1}}, recipes: {t: {base: [{ing: 'milk', qtyS: 200, qtyM: 200, qtyL: 200, useFor: ['Hot']}]}}, lineItems: [{itemKey: 't', size: 'M', qty: 1, optLabels: ['Iced']}]});
  assert.equal(scoped.cogsCovered, false, 'a drink with no ingredient under this choice is still reported');
  assert.equal(run(['Hot']).cogsCovered, true); assert.equal(run(['Iced']).warnings.length, 0); assert.equal(run(['Hot', 'Extra']).cogsCovered, false); assert.equal(run(['Hot']).totalCost, run([]).totalCost);
  assert.equal(fs.readFileSync('functions/lib/costing.js', 'utf8'), fs.readFileSync('assets/js/shared/costing.js', 'utf8'));
}
// 8. The daily close flags a purchase only when its payment or bill is missing or it did not finish.
{
  const {buildClose} = require('../functions/lib/financial-close.js'), run = (invoice) => buildClose({closeType: 'DAILY_CLOSE', businessDate: '2026-12-31', cutoff: NOW, purchaseInvoices: {p1: {date: '2026-12-31', total: 5, movementIds: ['purchase_p1_straw'], ...invoice}}}).exceptions.filter((row) => (row.control || row.type || row.code) === 'purchase_posting').length;
  assert.deepEqual([run({payableId: 'ap_p1'}), run({paymentMovementId: 'x'}), run({fundingMovementId: 'x'}), run({}), run({payableId: 'ap_p1', postingState: 'posting'}), run({reversed: true})], [0, 0, 0, 1, 1, 0]);
}
// Items below zero are named on one System Health card, worst value first; archived items and rounding are left out.
{
  const {buildOperationalExceptions} = require('../functions/lib/operational-exceptions.js'), cards = (inventory) => buildOperationalExceptions({inventory}, NOW).exceptions.filter((row) => row.category === 'negative_stock');
  assert.equal(cards({a: {name: 'Milk', stock: 0, cost: 1}, b: {name: 'Sugar', stock: -0.004, cost: 5}, c: {name: 'Old cup', stock: -9, cost: 5, archivedAt: 1}, d: {name: 'No stock field'}}).length, 0);
  const [card, ...more] = cards({a: {name: 'Straw', stock: -40, unit: 'pc', cost: 0.3}, b: {name: 'Whipping cream', stock: -5200.5, unit: 'ml', cost: 0.4}});
  assert.equal(more.length, 0); assert.deepEqual([card.title, card.severity, card.tab], ['2 stock items are below zero', 'warning', 'inventory']);
  assert.match(card.detail, /^Whipping cream: -5,200\.5 ml; Straw: -40 pc\. Sales are never held up/);
  const many = cards(Object.fromEntries(Array.from({length: 23}, (_, n) => [`i${n}`, {name: `Item ${n}`, stock: -1 - n, unit: 'g', cost: 1}])))[0];
  assert.match(many.title, /^23 /); assert.match(many.detail, /; and 3 more\./); assert.ok(many.detail.startsWith('Item 22:'));
  assert.equal(buildOperationalExceptions({}, NOW).exceptions.filter((row) => row.category === 'negative_stock').length, 0);
}
console.log('PASS: stock value and Finance Books stay equal through receipts on negative stock, opening stock, bakes, usage and corrections, and a lasting gap is reported.');
