#!/usr/bin/env node
/* Unit cost warning on purchases (Danilo, 31 Dec 2026): more than 50% above or below the item's current
   cost shows a warning sign and needs a reason before posting. It never blocks a purchase. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read = (file) => fs.readFileSync(`src/admin/pos/${file}.js`, 'utf8'), workspace = read('11h-purchase-workspace'), posting = read('20a-purchase-posting');
const calc = workspace.slice(workspace.indexOf('function purchCalc('), workspace.indexOf('function purchaseAccountOptions('));
const items = {tissue: {name: 'Brown tissue', unit: 'pc', stock: -12236, cost: 0.134238}, milk: {name: 'Milk', unit: 'ml', stock: 500, cost: 0.08}, fresh: {name: 'Fresh', unit: 'pc', stock: 0, cost: 0}};
const dialogs = [], alerts = [], calls = [];
let answer = null, fail = null;
const shared = read('00-shared-state'), save = shared.slice(shared.indexOf('function saveStockEntry('), shared.indexOf('/* True only when the server checked')), untouched = shared.slice(shared.indexOf('function stockUntouched(')).split('\n')[0];
const api = {savePurchase: async (entry) => { calls.push(JSON.parse(JSON.stringify(entry))); if (fail) throw fail; return {data: {documentNo: 'PUR-2026-0009'}}; }};
const box = vm.createContext({console, window: {AccazaDate: {key: () => '2026-12-31'}}, document: {querySelector: () => null, getElementById: () => null}, alert: (text) => alerts.push(text), A: () => api, F: () => ({run: async (config) => { dialogs.push(config); if (!answer) throw Object.assign(new Error('cancelled'), {code: 'cancelled'}); return {reason: answer}; }}),
  inventoryMap: items, inventorySkuMap: {}, peso: (n) => `P${Number(n).toFixed(2)}`, num: (n) => String(Math.round(n * 1000) / 1000), uid: (prefix) => `${prefix}1`, uNorm: (text) => String(text || '').toLowerCase(), compatUnits: (item) => [item.unit], convertToStock: (qty) => qty, ings: () => Object.entries(items).map(([id, item]) => ({id, ...item})), invNameKey: (text) => String(text || '').toLowerCase(), recipeUsesInventory: () => false, activeSkusFor: () => [], inventoryIsRecipeType: () => false, purchaseSupplierById: () => ({name: 'Supplier'}), renderPurchases() {}, purchaseExpenseAccount: () => true});
vm.runInContext(`${calc}\n${save}\n${untouched}\n${posting}`, box);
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
// Confirm posts one complete entry with the reason on it. An unconfirmed save is retried without asking again.
answer = 'New supplier price'; fail = new Error('offline');
box.postPurchases(); await settle();
assert.equal(dialogs.length, 2); assert.equal(calls.length, 1); assert.match(alerts.at(-1), /could not be confirmed.*cannot post twice/s);
assert.deepEqual(calls[0].costCheck, {reason: 'New supplier price', items: [{itemId: 'tissue', itemName: 'Brown tissue', before: 0.134238, entered: 79.375}]});
assert.deepEqual(calls[0].lines[1], {stockQty: 1000, qty: 1000, recvUnit: 'ml', total: 80, expiry: '', lot: '', brand: '', itemId: 'milk', skuId: ''});
// The first attempt may already have moved the item's cost; the retry must not ask again or change what it sends.
items.tissue.cost = 79.375; fail = null; box.postPurchases(); await settle(); items.tissue.cost = 0.134238;
assert.deepEqual(calls[1], calls[0]); assert.equal(dialogs.length, 2, 'the same confirmed cost is not asked twice'); assert.equal(box.window.__purch, null); assert.match(alerts.at(-1), /Purchase posted as PUR-2026-0009/);
// A lost answer after the draft created a new item, used up an advance or was edited: the first attempt is finished as sent.
const asked = []; box.confirm = (text) => { asked.push(text); return true; };
fail = new Error('offline'); draft = enter([{ing: 'milk', qty: 1000, lineTotal: 80}]); calls.length = 0; box.postPurchases(); await settle();
draft.lines[0].qty = 5; draft.supplierId = ''; fail = null; box.postPurchases(); await settle();
assert.deepEqual(calls[1], calls[0]); assert.equal(asked.length, 1); assert.match(asked[0], /finished exactly as you first entered it/); assert.equal(box.window.__purch, null);
fail = Object.assign(new Error('This purchase is already saved with different details.'), {code: 'functions/already-exists'}); draft = enter([{ing: 'milk', qty: 1000, lineTotal: 80}]); box.postPurchases(); await settle();
assert.equal(alerts.at(-1), 'This purchase is already saved with different details.'); assert.equal(draft.pending, null); fail = null;
// A refusal says plainly that nothing was recorded, and the entry stays on screen to correct.
fail = Object.assign(new Error('Select an active supplier.'), {details: {stockUnchanged: true}}); draft = enter([{ing: 'milk', qty: 1000, lineTotal: 80}]); box.postPurchases(); await settle();
assert.match(alerts.at(-1), /NOT posted\. Nothing was recorded/); assert.equal(box.window.__purch, draft); assert.ok(!box.window.__purchPosting); fail = null;
// Paid from a bank: the balance is checked before the first attempt, not again on its own retry (the money may already be out).
let balance = 100; box.window.__cf = {accounts: () => [{id: 'bdo', name: 'BDO', balance}], retryBalances() {}};
draft = Object.assign(enter([{ing: 'milk', qty: 1000, lineTotal: 101}]), {pay: 'paid', acct: 'bdo'}); calls.length = 0; box.postPurchases(); await settle(); assert.equal(calls.length, 0); assert.match(alerts.at(-1), /exceeds available BDO/);
draft = Object.assign(enter([{ing: 'milk', qty: 1000, lineTotal: 80}]), {pay: 'paid', acct: 'bdo'}); fail = new Error('offline'); box.postPurchases(); await settle(); balance = 20; fail = null; box.postPurchases(); await settle(); assert.deepEqual(calls[1], calls[0]); assert.equal(calls[1].accountId, 'bdo');
// Changing the amount after confirming asks again; a normal purchase never asks and sends no check.
draft = enter([{ing: 'tissue', qty: 8, lineTotal: 635}]); draft.costCheck = {key: 'old', reason: 'x', items: []};
box.postPurchases(); await settle(); assert.equal(dialogs.length, 3);
calls.length = 0; enter([{ing: 'milk', qty: 1000, lineTotal: 90}]); box.postPurchases(); await settle();
assert.equal(dialogs.length, 3); assert.equal(calls[0].costCheck, null);
assert.match(read('20c-purchase-amend'), /costChanges\.length\?purchaseCostWarning\(costChanges\)/, 'Amend shows the same warning');
console.log('PASS: an unusual unit cost shows a warning sign, needs a reason, is kept on the purchase and never blocks it.');
