#!/usr/bin/env node
/* Unit cost warning on purchases (Danilo, 31 Dec 2026): more than 50% above or below the item's current
   cost shows a warning sign and needs a reason before posting. It never blocks a purchase. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = (file) => fs.readFileSync(`src/admin/pos/${file}.js`, 'utf8'), workspace = read('11h-purchase-workspace'), posting = read('20a-purchase-posting');
const calc = workspace.slice(workspace.indexOf('function purchCalc('), workspace.indexOf('function purchaseAccountOptions('));
const items = {tissue: {name: 'Brown tissue', unit: 'pc', stock: -12236, cost: 0.134238}, milk: {name: 'Milk', unit: 'ml', stock: 500, cost: 0.08}, fresh: {name: 'Fresh', unit: 'pc', stock: 0, cost: 0}};
const invoices = {}, dialogs = [], alerts = [], calls = [];
let answer = null, payFails = false;
const api = {db: {}, ref: (_db, path) => path, get: async (path) => ({val: () => invoices[path.split('/')[1]] || null}), update: async (_ref, value) => { calls.push(['save', JSON.parse(JSON.stringify(value))]); }, manageSupplier: async () => ({}), reconcilePurchasePayable: async () => { calls.push(['bill']); if (payFails) throw new Error('offline'); }};
const box = vm.createContext({console, window: {AccazaDate: {key: () => '2026-12-31'}}, document: {querySelector: () => null, getElementById: () => null}, alert: (text) => alerts.push(text), A: () => api, F: () => ({run: async (config) => { dialogs.push(config); if (!answer) throw Object.assign(new Error('cancelled'), {code: 'cancelled'}); return {reason: answer}; }}),
  inventoryMap: items, inventorySkuMap: {}, purchaseInvoicesMap: invoices, peso: (n) => `P${Number(n).toFixed(2)}`, num: (n) => String(Math.round(n * 1000) / 1000), uid: (prefix) => `${prefix}1`, uNorm: (text) => String(text || '').toLowerCase(), compatUnits: (item) => [item.unit], convertToStock: (qty) => qty, ings: () => Object.entries(items).map(([id, item]) => ({id, ...item})), invNameKey: (text) => String(text || '').toLowerCase(), recipeUsesInventory: () => false, activeSkusFor: () => [], inventoryIsRecipeType: () => false, purchaseSupplierById: () => ({name: 'Supplier'}), movementId: (...parts) => parts.join('_'), postMovements: async (rows) => { calls.push(['stock', rows.length]); }, renderPurchases() {}, purchaseExpenseAccount: () => true});
vm.runInContext(`${calc}\n${posting}`, box);
const change = (line) => box.purchaseCostChange({mode: 'existing', costMode: 'total', ...line}, box.purchCalc({mode: 'existing', costMode: 'total', ...line}));

// The entry that started this: 8 packs booked as 8 pieces.
const wrong = change({ing: 'tissue', qty: 8, lineTotal: 635});
assert.equal(Math.round(wrong.ratio), 591); assert.match(box.purchaseCostChangeText(wrong), /₱79\.38 per pc, current cost ₱0\.1342 \(591\.3 times higher\)/);
// Limits: exactly 50% either way is quiet; past it warns; cheap costs keep four decimals.
for (const [total, expected] of [[80, false], [120, false], [120.1, true], [40, false], [39.9, true], [160, true]]) assert.equal(!!change({ing: 'milk', qty: 1000, lineTotal: total}), expected, `₱${total} for 1,000 ml`);
assert.match(box.purchaseCostChangeText(change({ing: 'milk', qty: 1000, lineTotal: 20})), /₱0\.02 per ml.*75% lower/);
// Nothing to compare: no current cost, new item, blank or zero line, expense, equipment, unknown item.
for (const line of [{ing: 'fresh', qty: 5, lineTotal: 500}, {mode: 'new', newName: 'X', newUnit: 'pc', qty: 1, lineTotal: 9}, {ing: 'milk', qty: 0, lineTotal: 50}, {ing: 'milk', qty: 10, lineTotal: 0}, {ing: 'milk', qty: '', lineTotal: ''}, {mode: 'expense', expenseDescription: 'x', qty: 1, lineTotal: 9}, {mode: 'asset', assetName: 'x', qty: 1, lineTotal: 9}, {ing: 'none', qty: 1, lineTotal: 9}]) assert.equal(change(line), null, JSON.stringify(line));
assert.match(box.purchaseLinePreview({mode: 'existing', ing: 'tissue', costMode: 'total', qty: 8, lineTotal: 635}, box.purchCalc({mode: 'existing', ing: 'tissue', costMode: 'total', qty: 8, lineTotal: 635})), /^⚠ Check cost: /);

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const enter = (lines) => { box.window.__purch = {supplierId: 's', pay: 'account', lines: lines.map((line) => ({mode: 'existing', costMode: 'total', ...line}))}; return box.window.__purch; };
// Cancel posts nothing and keeps the entry.
let draft = enter([{ing: 'tissue', qty: 8, lineTotal: 635}, {ing: 'milk', qty: 1000, lineTotal: 80}]);
box.postPurchases(); await settle();
assert.equal(dialogs.length, 1); assert.match(dialogs[0].title, /⚠/); assert.match(dialogs[0].subtitle, /Brown tissue/); assert.doesNotMatch(dialogs[0].subtitle, /Milk/); assert.equal(dialogs[0].fields[0].required, true);
assert.deepEqual(calls, []); assert.equal(box.window.__purch, draft); assert.ok(!box.window.__purchPosting);
// Confirm posts, and the reason stays on the purchase. A failed step can be retried without asking again.
answer = 'New supplier price'; payFails = true;
box.postPurchases(); await settle();
assert.equal(dialogs.length, 2); assert.deepEqual(calls.map((call) => call[0]), ['stock', 'save', 'bill']);
assert.deepEqual(calls[1][1]['purchaseInvoices/pinv_1'].costCheck, {reason: 'New supplier price', items: [{itemId: 'tissue', itemName: 'Brown tissue', before: 0.134238, entered: 79.375}]});
// The stock step already moved the item's cost; the retry must not ask again or drop the recorded reason.
items.tissue.cost = 79.375; calls.length = 0;
payFails = false; box.postPurchases(); await settle(); items.tissue.cost = 0.134238;
assert.equal(calls.find((call) => call[0] === 'save')[1]['purchaseInvoices/pinv_1'].costCheck.items[0].before, 0.134238);
assert.equal(dialogs.length, 2, 'the same confirmed cost is not asked twice'); assert.equal(box.window.__purch, null);
// A retry of a saved purchase. The same content: a linked record is left alone, an unlinked one is saved again.
const milk = {ing: 'milk', qty: 1000, lineTotal: 80}, savedMilk = {total: 80, payMode: 'account', accountId: '', lines: [{itemId: 'milk', qty: 1000, total: 80}]};
const again = async (saved, lines, pay) => { calls.length = 0; alerts.length = 0; invoices.pinv_1 = saved; draft = enter(lines); draft.invoiceId = 'pinv_1'; if (pay) Object.assign(draft, pay); box.postPurchases(); await settle(); delete invoices.pinv_1; return calls.map((call) => call[0]); };
assert.deepEqual(await again({...savedMilk, payableId: 'ap1'}, [milk]), ['stock', 'bill']);
assert.deepEqual(await again({...savedMilk, payableId: ''}, [milk]), ['stock', 'save', 'bill']);
assert.deepEqual(await again({...savedMilk, payableId: '', payMode: 'advance'}, [milk]), ['stock', 'save', 'bill'], 'an unpaid purchase may still change how it is settled');
// Changed content: refused before any stock moves, linked or not.
for (const saved of [{...savedMilk, payableId: 'ap1'}, {...savedMilk, payableId: ''}]) for (const lines of [[milk, {ing: 'fresh', qty: 5, lineTotal: 50}], [{...milk, qty: 900}], [{...milk, lineTotal: 85}]]) {
  assert.deepEqual(await again(saved, lines), [], 'no stock may move'); assert.match(alerts.at(-1), /already saved with different details/); assert.ok(!box.window.__purchPosting);
}
assert.deepEqual(await again({...savedMilk, payMode: 'paid', paymentMovementId: 'mv'}, [milk]), [], 'a paid purchase cannot be turned into a bill by a retry');
// Changing the amount after confirming asks again; a normal purchase never asks and stores no check.
draft = enter([{ing: 'tissue', qty: 8, lineTotal: 635}]); draft.costCheck = {key: 'old', reason: 'x', items: []};
box.postPurchases(); await settle(); assert.equal(dialogs.length, 3);
calls.length = 0; enter([{ing: 'milk', qty: 1000, lineTotal: 90}]); box.postPurchases(); await settle();
assert.equal(dialogs.length, 3); assert.equal('costCheck' in calls.find((call) => call[0] === 'save')[1]['purchaseInvoices/pinv_1'], false);
assert.match(read('20c-purchase-amend'), /costChanges\.length\?purchaseCostWarning\(costChanges\)/, 'Amend shows the same warning');
console.log('PASS: an unusual unit cost shows a warning sign, needs a reason, is kept on the purchase and never blocks it.');
