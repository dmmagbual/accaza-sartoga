#!/usr/bin/env node
/* Stock entry safety (31 Dec 2026). From 20 to 22 Dec one unusable ingredient made 11 internal usage entries
   fail after earlier lines were deducted, while the screen said stock was not changed; the entry number was
   then reused for other drinks. Also: false recipe warnings, Manila dates, and dead Admin buttons. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
const require = createRequire(import.meta.url), NOW = Date.parse('2026-12-31T10:00:00+08:00');
const safety = require('../functions/lib/write-safety.js'), writeSafety = {...safety, safeAtomicUpdate: (database, writes) => safety.safeAtomicUpdate(database, structuredClone(writes))};
const plain = (value) => JSON.parse(JSON.stringify(value));

// 1. A refused line leaves every other line untouched, and says so.
{
  const item = (name, cost) => ({name, unit: 'pc', stock: 100, cost, inventoryAccount: '1230', costAccount: '5040', kind: 'cogs'});
  const db = createFakeDatabase({admins: {sa: 'superadmin'}, inventory: {cup: item('Cup', 4), straw: item('Straw', 0.3), tissue: item('Tissue', 0.13), loose: {name: 'Loose', unit: 'pc', stock: 5, cost: 1}, legacy: item('Legacy', 0)},
    inventoryAccounting: Object.fromEntries([['cup', 4], ['straw', 0.3], ['tissue', 0.13]].map(([id, unitCost]) => [id, {balance: 100, unitCost, version: 1, applied: {}}]))});
  const {exports: fx} = loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}});
  const read = async (path) => (await db.ref(path).get()).val();
  const row = (id, itemId, extra) => ({movementId: `staff_use_${id}_${itemId}`, itemId, type: 'waste', qty: -1, unitCost: 1, sourceType: 'stock-entry', sourceId: id, offsetAccount: '5900', adjustmentNature: 'wastage', occurredAt: NOW, ...extra});
  const post = (movements) => fx.postInventoryMovements({auth: {uid: 'sa', token: {}}, data: {movements}});
  for (const [bad, why] of [[row('u1', 'tissue', {unitCost: -96}), 'a negative unit cost'], [row('u1', 'gone'), 'a deleted item'], [row('u1', 'legacy'), 'a legacy item without a cost'], [row('u1', 'loose'), 'an unmapped item'], [row('u1', 'tissue', {qty: 0}), 'a zero quantity'], [row('u1', 'tissue', {offsetAccount: '1010'}), 'a refused account']]) {
    await assert.rejects(post([row('u1', 'cup'), row('u1', 'straw'), bad]), (error) => { assert.equal(error.details && error.details.stockUnchanged, true, why); return true; }, why);
    assert.equal(await read('inventoryAccounting/cup/balance'), 100, `${why}: the first line must not be deducted`);
    assert.equal(await read('inventoryMovements'), null, `${why}: no movement may be written`);
    assert.equal(await read('financialMovements'), null, `${why}: nothing may reach Finance Books`);
  }
  await db.ref('accountingPeriods/2026-12').set({status: 'closed'});
  await assert.rejects(post([row('u1', 'cup')]), (error) => error.details.stockUnchanged === true && /closed/.test(error.message));
  await db.ref('accountingPeriods/2026-12').set(null);
  // The good entry posts once, and a retry of the same entry changes nothing.
  const good = [row('u2', 'cup'), row('u2', 'straw'), row('u2', 'tissue')];
  assert.equal((await post(good)).duplicates, 0);
  assert.equal((await post(good)).duplicates, 3);
  assert.deepEqual([await read('inventoryAccounting/cup/balance'), await read('inventoryAccounting/tissue/balance')], [99, 99]);
  assert.equal(Object.keys(await read('financialMovements')).length, 3);
  for (const movement of Object.values(await read('financialMovements'))) assert.equal(Math.round(Object.values(movement.lines).reduce((sum, line) => sum + (line.debit || 0) - (line.credit || 0), 0) * 100), 0, 'every posting balances');
  // Two lines on one item in the same entry both count.
  await post([row('u3', 'cup'), row('u3', 'cup', {movementId: 'staff_use_u3_cup_b', qty: -2})]);
  assert.equal(await read('inventoryAccounting/cup/balance'), 96);
  // A failure while posting carries no "unchanged" marker, so the screen cannot claim it.
  const broken = createFakeDatabase(plain(await read('/')));
  const {exports: failing} = loadFunctions(broken, {now: NOW, libOverrides: {'./lib/write-safety': {...writeSafety, safeAtomicUpdate: async () => { throw new Error('connection lost'); }}}});
  await assert.rejects(failing.postInventoryMovements({auth: {uid: 'sa', token: {}}, data: {movements: [row('u4', 'cup')]}}), (error) => !(error.details && error.details.stockUnchanged));
}

// 2. The screen: honest message, same number for the same entry, a new number once the content changes.
{
  const shared = fs.readFileSync('src/admin/pos/00-shared-state.js', 'utf8'), pick = (name) => { const at = shared.indexOf(`function ${name}(`); assert.ok(at > 0, name); return shared.slice(at, shared.indexOf('\n', at)); };
  const sent = [], alerts = [], fields = {usageItem: {value: 'latte'}, usageSize: {value: 'S'}, usageQty: {value: '1'}, usageRecipient: {value: 'Rya'}};
  let fail = null, serial = 0;
  const api = {menuItemsMap: {latte: {name: 'Latte'}, mocha: {name: 'Mocha'}}, saveInternalUsage: async (entry) => { sent.push(plain(entry)); if (fail) throw fail; return {data: {id: entry.id, cost: 21.5}}; }};
  const usageMap = {use_a: {label: 'Latte', cost: 9}, use_b: {label: 'Done', reversed: true}};
  const box = vm.createContext({console, window: {}, document: {getElementById: (id) => fields[id] || null}, alert: (text) => alerts.push(text), confirm: () => true, A: () => api, uid: (prefix) => `${prefix}${++serial}`, usageKind: 'staff', usageAdhoc: false, usageRows: {}, usageRecipeName: '', inventoryMap: {}, usageMap, peso: String, ingUnit: () => 'ml', ingCost: () => 1, usageTypeAccount: () => '6077', usageTypeName: () => 'Staff', computeUsage: ([line]) => (line.itemKey === 'latte' ? {milk: 200, straw: 1} : {cocoa: 20, straw: 1}), renderUsage() {}, usageTypesList: () => []});
  const save = shared.slice(shared.indexOf('function saveStockEntry('), shared.indexOf('/* True only when the server checked'));
  vm.runInContext([save, pick('stockUntouched'), fs.readFileSync('src/admin/pos/40-internal-usage.js', 'utf8').replace(/^var usage(Kind|Adhoc|Rows|RecipeName)[^\n]*\n/gm, '')].join('\n') + '\nrenderUsage=function(){};', box);
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5)), record = async () => { box.recordUsage(); await wait(); };
  fail = Object.assign(new Error('Tissue has a negative cost.'), {details: {stockUnchanged: true}});
  await record(); assert.match(alerts.at(-1), /NOT recorded\. Stock was not changed/);
  fail = new Error('deadline exceeded');
  await record(); assert.doesNotMatch(alerts.at(-1), /not changed/); assert.match(alerts.at(-1), /Finish last entry.*cannot deduct twice/s);
  // The unconfirmed entry is finished exactly as it was sent, whatever the form shows by then.
  fields.usageItem.value = 'mocha'; fields.usageRecipient.value = '';
  fail = null; const late = box.window.__usagePending; box.sendUsage(late); await wait();
  assert.deepEqual(sent[2], sent[1]); assert.equal(sent[2].recipient, 'Rya'); assert.equal(box.window.__usagePending, null); assert.match(alerts.at(-1), /^Recorded\. Stock deducted; 21\.5 /, 'the cost shown is the one the server posted');
  await record(); await record(); assert.equal(new Set([sent[0].id, sent[2].id, sent[3].id, sent[4].id]).size, 4, 'every new entry has its own number, so a shared straw is always deducted');
  // The live log must not redraw the form while an entry is being saved.
  assert.match(fs.readFileSync('src/admin/pos/40-internal-usage.js', 'utf8'), /function renderUsage\(\)\{\n  if\(window\.__usageSaving\)return;/);
  // Reverse and Finish send only the entry number; a reversed entry sends nothing.
  box.reverseUsage('use_a'); box.reverseUsage('use_b'); box.usageAction('use_a', 'finish', 'No.'); await wait();
  assert.deepEqual(sent.slice(5), [{action: 'reverse', id: 'use_a'}, {action: 'finish', id: 'use_a'}]);
  fail = Object.assign(new Error('not-found'), {code: 'functions/not-found'}); await record(); assert.match(alerts.at(-1), /NOT recorded.*being updated/, 'a server still being updated has recorded nothing');
  fail = Object.assign(new Error('This usage entry was not found.'), {code: 'functions/not-found'}); await record(); assert.doesNotMatch(alerts.at(-1), /being updated/); box.window.__usagePending = null;
  for (const file of ['40-internal-usage', '11d-stock-adjustments']) assert.doesNotMatch(fs.readFileSync(`src/admin/pos/${file}.js`, 'utf8'), /FAILED — stock was not changed/, `${file} must not promise that stock is unchanged after any failure`);
}

// 3. A recipe warning is logged once, for a real gap only, with the order it belongs to.
{
  const warnings = [], logger = {info() {}, error() {}, log() {}, warn: (message, detail) => warnings.push([message, detail])};
  const db = createFakeDatabase({menuItems: {latte: {name: 'Latte', cat: 'coffee', priceS: 100}, bare: {name: 'Bare', cat: 'coffee', priceS: 100}}, recipes: {latte: {base: [{ing: 'milk', qty: 200, qtyS: 200}]}}, inventory: {milk: {name: 'Milk', unit: 'ml', stock: 1000, cost: 0.1, inventoryAccount: '1210', costAccount: '5010'}}});
  const {internal} = loadFunctions(db, {now: NOW, expose: ['calculateOrderInventoryPlan'], libOverrides: {'firebase-functions/logger': logger}});
  const plan = await internal.calculateOrderInventoryPlan(db, {id: 'POS-1', lineItems: [{itemKey: 'latte', size: 'S', qty: 1}]});
  assert.equal((plan.uncostedLines || []).length, 0); assert.equal(plan.usage.milk, 200); assert.deepEqual(warnings, [], 'a costed sale logs nothing');
  await internal.calculateOrderInventoryPlan(db, {id: 'POS-2', lineItems: [{itemKey: 'bare', size: 'S', qty: 1}]});
  assert.deepEqual(plain(warnings), [['Sale lines without a usable recipe', {orderId: 'POS-2', lines: ['bare:missing_recipe']}]]);
}

// 4. A record without a date is reported on its Manila day.
{
  const Controls = require('../functions/lib/reconciliation-controls.js'), late = Date.parse('2026-12-31T22:30:00+08:00');
  const rows = Controls.controlAccountIssues({late: {postedAt: late, lines: [{code: '1290', debit: 100, credit: 0}]}}, {});
  assert.equal(rows.find((row) => row.code === '1290').newestDate, '2026-12-31');
  assert.doesNotMatch(fs.readFileSync('functions/lib/reconciliation-controls.js', 'utf8'), /10 \* 60 \* 60 \* 1000/);
}

// 5. Every button written in the Admin page has a function behind it (the archive Filter button had none).
{
  const html = fs.readFileSync('admin.html', 'utf8'), scripts = fs.readdirSync('assets/js/admin').filter((file) => /\.m?js$/.test(file)).map((file) => fs.readFileSync(`assets/js/admin/${file}`, 'utf8')).join('\n');
  const pwa = fs.readFileSync('assets/js/pwa-register.js', 'utf8'), inline = pwa + [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join('\n');
  const names = new Set([...html.matchAll(/\son(?:click|change|input|submit|keydown)="([^"]+)"/g)].flatMap((match) => [...match[1].matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*\(/g)].map((call) => call[1])));
  const language = new Set(['if', 'return', 'function', 'confirm', 'alert', 'setTimeout']);
  const missing = [...names].filter((name) => !language.has(name) && !new RegExp(`window\\.${name.replace(/\$/g, '\\$')}\\s*=`).test(scripts + inline) && !new RegExp(`(^|\\n)\\s*(async )?function ${name.replace(/\$/g, '\\$')}\\(`).test(inline));
  assert.ok(names.has('renderArchive') && names.size > 30); assert.deepEqual(missing, [], 'an Admin button calls a function the page cannot reach');
}
console.log('PASS: a refused stock entry changes nothing and says so, retries are safe, recipe warnings are real, dates are Manila, and every Admin button works.');
