#!/usr/bin/env node
/* Purchases and internal usage saved by one server command (31 Dec 2026, AP plan step 1.5): every funding
   mode balances, a refusal leaves nothing behind, an interrupted save finishes once, and pages on the old
   version are stopped before stock moves. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
const require = createRequire(import.meta.url), NOW = Date.parse('2026-12-31T10:00:00+08:00');
const safety = require('../functions/lib/write-safety.js'), plain = (value) => JSON.parse(JSON.stringify(value));
const safe = {...safety, safeAtomicUpdate: (database, writes) => safety.safeAtomicUpdate(database, structuredClone(writes))};
const item = (name, stock, cost, extra = {}) => ({name, unit: 'pc', type: 'consumable', stock, cost, inventoryAccount: '1230', costAccount: '5040', ...extra});

function world(overrides = {}, lib = safe) {
  const inventory = {cup: item('Cup', 100, 4), straw: item('Straw', 100, 0.3), milk: item('Milk', 10, 90, {unit: 'L', type: 'base', inventoryAccount: '1210', costAccount: '5010'}), water: item('Water', 100, 0.001), bad: item('Bad cost', 10, -5), loose: {name: 'Loose', unit: 'pc', stock: 5, cost: 1}, ...overrides.inventory};
  const db = createFakeDatabase({
    admins: {sa: 'superadmin', buyer: {role: 'staff'}, bar: {role: 'staff'}}, adminPerms: {buyer: {purchases: true}, bar: {usage: true}},
    suppliers: {s1: {name: 'Farm Co', active: true}, off: {name: 'Closed Co', active: false}}, inventory,
    inventorySku: {milkA: {masterId: 'milk', brand: 'Farm', active: true}, milkOld: {masterId: 'milk', brand: 'Old', active: false}},
    inventoryAccounting: Object.fromEntries(Object.entries(inventory).filter(([id]) => id !== 'loose').map(([id, row]) => [id, {balance: row.stock, unitCost: row.cost, version: 1, applied: {}}])),
    cfAccounts: {bdo: {name: 'BDO', type: 'bank', code: '1010', active: true, opening: 0}}, usageTypes: {staff: {name: 'Staff', expenseAccount: '6077'}, spoil: {name: 'Spoilage', expenseAccount: '5900'}},
    ...overrides.root,
  });
  const {exports: fx, internal} = loadFunctions(db, {now: NOW, expose: ['unfinishedStockEntries'], libOverrides: {'./lib/write-safety': lib}});
  const read = async (path) => (await db.ref(path).get()).val();
  const call = (name, uid, data) => fx[name]({auth: {uid, token: {}}, data: plain(data)});
  return {db, read, call, unfinished: () => internal.unfinishedStockEntries(db, NOW), buy: (data, uid = 'buyer') => call('savePurchase', uid, data), use: (data, uid = 'bar') => call('saveInternalUsage', uid, data)};
}
const purchase = (id, extra = {}) => ({action: 'save', invoiceId: `pinv_${id}`, supplierId: 's1', ref: '', date: '2026-12-31', due: '2027-01-15', by: 'Rya', payMode: 'account', inputVat: 0, lines: [{itemId: 'cup', stockQty: 50, qty: 50, recvUnit: 'pc', total: 250}, {itemId: 'milk', skuId: 'milkA', stockQty: 2, qty: 2, recvUnit: 'L', total: 200}], ...extra});
const refused = (pattern, why) => (error) => {assert.equal(error.details && error.details.stockUnchanged, true, why || String(error)); assert.match(error.message, pattern); return true;};
const net = (movement) => {const out = {}; Object.values(movement.lines).forEach((line) => {out[line.account] = Math.round(((out[line.account] || 0) + (line.debit || 0) - (line.credit || 0)) * 100) / 100;}); return out;};
async function assertBalanced(w) {for (const movement of Object.values(await w.read('financialMovements') || {})) assert.equal(Math.round(Object.values(net(movement)).reduce((sum, value) => sum + value, 0) * 100), 0, `${movement.id} must balance`);}
// Nothing of a refused entry may remain: no record, stock, posting, queue row or used-up number.
async function assertNoTrace(w, before, why) {
  for (const node of ['purchaseInvoices', 'stockReceipts', 'inventoryBatch', 'inventory', 'inventorySku', 'inventoryAccounting', 'inventoryMovements', 'financialMovements', 'payables', 'internalUsage', 'stockEntryQueue', 'fixedAssets']) assert.deepEqual(await w.read(node), before[node] ?? null, `${why}: ${node} must be unchanged`);
  assert.equal(Number((await w.read('documentCounters/PUR/2026')) || 0), Number(before.documentCounters?.PUR?.[2026] || 0), `${why}: no purchase number may be used up`);
}

// 1. On account: record, stock, batch, bill and number in one call; a repeat posts nothing more.
{
  const w = world(), saved = await w.buy(purchase('acct01'));
  assert.equal(saved.total, 450); assert.match(saved.documentNo, /^PUR-2026-0001$/);
  const invoice = await w.read('purchaseInvoices/pinv_acct01');
  assert.equal(invoice.postingState, 'complete'); assert.equal(invoice.payableId, 'ap_pinv_acct01'); assert.equal(invoice.createdBy, 'buyer');
  assert.deepEqual([await w.read('inventoryAccounting/cup/balance'), await w.read('inventoryAccounting/cup/unitCost'), await w.read('inventoryAccounting/milk/balance')], [150, 4.333333, 12]);
  assert.deepEqual(net(await w.read('financialMovements/purchase_ap_pinv_acct01')), {'coa:1210': 200, 'coa:1230': 250, 'liability:payable:ap_pinv_acct01': -450});
  assert.equal((await w.read('payables/ap_pinv_acct01')).due, '2027-01-15');
  assert.equal((await w.read('stockReceipts/rcpt_pinv_acct01_1')).skuBrand, 'Farm'); assert.equal((await w.read('inventoryBatch/bat_pinv_acct01_0')).qtyRemaining, 50);
  assert.equal(await w.read('stockEntryQueue'), null, 'a finished entry leaves the queue');
  const after = plain(await w.read('/'));
  assert.equal((await w.buy(purchase('acct01'))).duplicate, true); assert.deepEqual(plain(await w.read('financialMovements')), after.financialMovements); assert.equal(await w.read('inventoryAccounting/cup/balance'), 150);
  await assert.rejects(w.buy(purchase('acct01', {lines: [{itemId: 'cup', stockQty: 60, qty: 60, recvUnit: 'pc', total: 250}]})), /already saved with different details/);
  assert.equal(await w.read('inventoryAccounting/cup/balance'), 150); await assertBalanced(w);
}

// 2. Bank, owner (both treatments), Input VAT, expense and equipment lines, and a new item with its first brand.
{
  const w = world();
  await w.buy(purchase('bank01', {payMode: 'paid', accountId: 'bdo', inputVat: 54}));
  assert.deepEqual(net(await w.read('financialMovements/purchase_cash_pinv_bank01')), {'coa:1210': 200, 'coa:1230': 250, 'coa:1250': 54, 'asset:cash_account:bdo': -504});
  await w.buy(purchase('owner1', {payMode: 'owner_funded', ownerName: 'Danilo', ownerTreatment: 'reimburse'}));
  assert.equal((await w.read('payables/owner_pinv_owner1')).amount, 450);
  await w.buy(purchase('owner2', {payMode: 'owner_funded', ownerName: 'Danilo'}));
  assert.equal(net(await w.read('financialMovements/purchase_owner_pinv_owner2'))['equity:capital_in'], -450);
  const mixed = purchase('mixed1', {lines: [
    {newItem: {name: 'Oat Milk', unit: 'L', type: 'base', inventoryAccount: '1210', costAccount: '5010'}, brand: 'Oaty', stockQty: 3, qty: 3, recvUnit: 'L', total: 300}, {newItem: {name: 'oat  milk', unit: 'L', type: 'base', inventoryAccount: '1210', costAccount: '5010'}, brand: 'Oaty', stockQty: 1, qty: 1, recvUnit: 'L', total: 100},
    {lineType: 'expense', itemName: 'Delivery', expenseAccount: '6070', qty: 1, total: 60}, {lineType: 'fixed_asset', itemName: 'Grinder', assetCategory: 'equipment', qty: 2, total: 9000, usefulLifeMonths: 36, salvagePerUnit: 100, inServiceDate: '2026-12-31', location: 'Bar', custodian: 'Rya'}]});
  await assert.rejects(w.buy(mixed), refused(/cannot create stock items/), 'a purchases-only account still cannot create stock items');
  await w.buy(mixed, 'sa');
  const fresh = await w.read('inventory/ing_pinv_mixed1_0'); assert.deepEqual([fresh.name, fresh.stock, fresh.cost], ['Oat Milk', 4, 100]); assert.equal(await w.read('inventory/ing_pinv_mixed1_1'), null, 'one record for one new item');
  assert.equal((await w.read('inventorySku/sku_pinv_mixed1_0')).brand, 'Oaty'); assert.equal(Object.keys(await w.read('fixedAssets')).length, 2);
  assert.deepEqual(net(await w.read('financialMovements/purchase_ap_pinv_mixed1')), {'coa:1210': 400, 'coa:1500': 9000, 'coa:6070': 60, 'liability:payable:ap_pinv_mixed1': -9460});
  await assertBalanced(w);
}

// 3. Every refusal leaves no trace, including the ones that only the payment step finds.
{
  const w = world({root: {payables: {same: {status: 'open', supplierId: 's1', party: 'Farm Co', ref: 'SI-7', amount: 920}, other: {status: 'open', party: 'Someone Else', ref: 'SI-9', amount: 5}}, documentCounters: {PUR: {2026: 7}}}}), before = plain(await w.read('/'));
  const line = (extra) => ({lines: [{itemId: 'cup', stockQty: 5, qty: 5, recvUnit: 'pc', total: 20}, {itemId: 'cup', stockQty: 1, qty: 1, recvUnit: 'pc', total: 4, ...extra}]});
  const cases = [
    [{payMode: 'pending'}, /Choose how/], [{payMode: ''}, /Choose how/], [{supplierId: 'off'}, /active supplier/], [{date: '2027-02-01'}, /future/], [{lines: []}, /1 to 100 lines/], [{inputVat: 450}, /Input VAT/], [{payMode: 'paid', accountId: ''}, /Choose the account/],
    [line({itemId: 'gone'}), /no longer exists/], [line({stockQty: 0}), /invalid quantity/], [line({stockQty: -4}), /invalid quantity/], [line({total: -4}), /invalid amount/], [line({itemId: 'loose'}), /missing its Inventory Asset/], [line({itemId: 'straw', total: 0}), /unit cost greater than zero/], [line({itemId: 'bad'}), /negative unit cost/], [line({itemId: 'milk', skuId: 'milkOld'}), /approved brand/],
    [line({itemId: '', newItem: {name: 'CUP', unit: 'pc', type: 'consumable', inventoryAccount: '1230', costAccount: '5040'}, brand: 'x'}), /already a stock item/], [line({itemId: '', newItem: {name: 'Lid', unit: 'pc', type: 'consumable', inventoryAccount: '1230', costAccount: '5040'}}), /approved brand/], [line({itemId: '', newItem: {name: 'Lid', unit: 'pc', type: 'consumable', inventoryAccount: '1010', costAccount: '5040'}, brand: 'x'}), /Inventory Asset account/],
    [line({itemId: '', lineType: 'expense', itemName: 'Short', expenseAccount: '6110', total: 9}), /6000-series/], [line({itemId: '', lineType: 'fixed_asset', itemName: 'Oven', qty: 1.5, total: 900}), /whole number/],
    [line({itemId: '', lineType: 'fixed_asset', itemName: 'Oven', qty: 1, total: 900, usefulLifeMonths: 12, salvagePerUnit: 0, location: 'Bar', custodian: 'Rya', inServiceDate: '2027-01-20'}), /future/],
    [{ref: 'si-7', ...line({itemId: '', lineType: 'fixed_asset', itemName: 'Oven', qty: 1, total: 900, usefulLifeMonths: 12, salvagePerUnit: 0, location: 'Bar', custodian: 'Rya'})}, /already uses the reference/],
    // Found by the payment or bill step, after the draft was written.
    [{payMode: 'paid', accountId: 'undeposited', lines: [{itemId: 'cup', stockQty: 5, qty: 5, recvUnit: 'pc', total: 20}, {newItem: {name: 'Lid', unit: 'pc', type: 'consumable', inventoryAccount: '1230', costAccount: '5040'}, brand: 'x', stockQty: 5, qty: 5, recvUnit: 'pc', total: 5}]}, /exceeds available Undeposited/],
    [{payMode: 'paid', accountId: 'cash_on_hand'}, /live register/], [{payMode: 'advance', advanceId: 'none'}, /advance was not found/], [{ref: 'SI-9'}, /different supplier or amount/],
  ];
  for (const [extra, pattern] of cases) {await assert.rejects(w.buy(purchase('refuse', extra), 'sa'), refused(pattern, String(pattern))); await assertNoTrace(w, before, String(pattern));}
  await w.db.ref('accountingPeriods/2026-12').set({status: 'closed'});
  await assert.rejects(w.buy(purchase('refuse')), refused(/closed/)); await w.db.ref('accountingPeriods/2026-12').set(null); await assertNoTrace(w, before, 'closed month');
  // The corrected entry then posts under the same entry number, and takes the next purchase number.
  assert.equal((await w.buy(purchase('refuse'))).documentNo, 'PUR-2026-0008');
  // An item the draft created stays when another purchase has used it by the time the first one is refused.
  const x = world(), lid = purchase('first1', {payMode: 'paid', accountId: 'undeposited', lines: [{newItem: {name: 'Lid', unit: 'pc', type: 'consumable', inventoryAccount: '1230', costAccount: '5040'}, brand: 'x', stockQty: 5, qty: 5, recvUnit: 'pc', total: 5}]});
  const realRef = x.db.ref.bind(x.db); let used = false;
  x.db.ref = (path) => {const ref = realRef(path), claim = ref.transaction.bind(ref); ref.transaction = async (...args) => {if (!used && String(path).includes('cashCustodyPool')) {used = true; await x.buy(purchase('second', {lines: [{itemId: 'ing_pinv_first1_0', skuId: 'sku_pinv_first1_0', stockQty: 1, qty: 1, recvUnit: 'pc', total: 2}]}));} return claim(...args);}; return ref;};
  await assert.rejects(x.buy(lid, 'sa'), refused(/Undeposited/)); assert.ok(used);
  assert.equal((await x.read('inventory/ing_pinv_first1_0')).stock, 1); assert.ok(await x.read('inventorySku/sku_pinv_first1_0')); assert.equal(await x.read('purchaseInvoices/pinv_first1'), null); assert.equal(await x.read('stockReceipts/rcpt_pinv_first1_0'), null);
  // Someone without the permission cannot save.
  await assert.rejects(w.buy(purchase('noperm'), 'bar'), /permission/);
}

// 4. Interrupted: at every write in turn, then finished by the same call. Stock, bill and books post exactly once.
{
  const clean = world(); await clean.buy(purchase('cut001', {lines: [...purchase('x').lines, {lineType: 'fixed_asset', itemName: 'Grinder', qty: 1, total: 900, usefulLifeMonths: 36, salvagePerUnit: 0, location: 'Bar', custodian: 'Rya'}]}));
  const wanted = {}; for (const node of ['inventoryAccounting/cup/balance', 'inventoryAccounting/milk/balance', 'inventoryAccounting/cup/unitCost']) wanted[node] = await clean.read(node);
  const input = purchase('cut001', {lines: [...purchase('x').lines, {lineType: 'fixed_asset', itemName: 'Grinder', qty: 1, total: 900, usefulLifeMonths: 36, salvagePerUnit: 0, location: 'Bar', custodian: 'Rya'}]});
  let interruptions = 0;
  for (let cut = 1; cut < 60; cut += 1) {
    const w = world(), realRef = w.db.ref.bind(w.db); let writes = 0, armed = true;
    w.db.ref = (path) => {const ref = realRef(path); for (const method of ['update', 'set']) {const original = ref[method].bind(ref); ref[method] = async (...args) => {if (armed && ++writes >= cut) throw new Error('connection lost'); return original(...args);};} return ref;};
    let failure = null; try { await w.buy(input); } catch (error) { failure = error; }
    armed = false; if (!failure) break;
    interruptions += 1;
    const draft = await w.read('purchaseInvoices/pinv_cut001');
    if (draft && draft.postingState === 'posting') await assert.rejects(w.call('managePurchaseCorrection', 'sa', {action: 'reverse', invoiceId: 'pinv_cut001', reason: 'x', accountingDate: '2026-12-31'}), /did not finish posting/, 'an unfinished purchase cannot be voided');
    if (draft && cut % 2) await w.buy({action: 'finish', invoiceId: 'pinv_cut001'}); else await w.buy(input);
    for (const [node, value] of Object.entries(wanted)) assert.equal(await w.read(node), value, `cut ${cut}: ${node}`);
    assert.equal(Object.keys(await w.read('financialMovements')).length, 1, `cut ${cut}: one posting`); assert.equal(Object.keys(await w.read('payables')).length, 1); assert.equal(Object.keys(await w.read('fixedAssets')).length, 1);
    assert.equal((await w.read('purchaseInvoices/pinv_cut001')).postingState, 'complete'); assert.equal(await w.read('stockEntryQueue'), null); await assertBalanced(w);
  }
  assert.ok(interruptions > 6, `the save must be interrupted at several points (${interruptions})`);
  // An answer that was lost, then an edited entry: refused, and no unfinished row is left to alarm anyone.
  const lost = world(); await lost.buy(purchase('lost01')); await assert.rejects(lost.buy(purchase('lost01', {inputVat: 5})), /use Amend/); assert.equal(await lost.read('stockEntryQueue'), null);
  assert.equal((await lost.buy(purchase('lost01', {costCheck: {reason: 'New price', items: []}}))).duplicate, true, 'the cost reason does not change which entry this is');
  // Two devices or a double press: one wins, the other is told to wait.
  const w = world(), both = await Promise.allSettled([w.buy(input), w.buy(input)]);
  assert.deepEqual(both.map((row) => row.status).sort(), ['fulfilled', 'rejected']); assert.match(both.find((row) => row.status === 'rejected').reason.message, /already being saved/);
  assert.equal(await w.read('inventoryAccounting/cup/balance'), wanted['inventoryAccounting/cup/balance']); assert.equal(Object.keys(await w.read('payables')).length, 1);
}

// 5. Internal usage: cost equals Finance Books, waste types work, reversal returns everything once.
{
  const usage = (id, extra = {}) => ({action: 'save', id: `use_${id}`, kind: 'staff', itemKey: 'latte', size: 'S', qty: 1, label: 'Latte (S) ×1', recipient: 'Rya', recordingAccount: 'Alex', usage: {cup: 1, straw: 2, water: 3, milk: 0}, ...extra});
  const w = world(), saved = await w.use(usage('day001'));
  assert.equal(saved.cost, 4.6); assert.equal(await w.read('internalUsage/use_day001/cost'), 4.6); assert.equal(await w.read('inventoryAccounting/milk/balance'), 10, 'a zero line is ignored');
  assert.equal(Math.round(Object.values(await w.read('financialMovements')).reduce((sum, row) => sum + (net(row)['coa:6077'] || 0), 0) * 100) / 100, 4.6);
  assert.equal((await w.use(usage('day001'))).duplicate, true); assert.equal(await w.read('inventoryAccounting/cup/balance'), 99);
  await assert.rejects(w.use(usage('day001', {usage: {cup: 5}})), /already in the log with different details/);
  await assert.rejects(w.use(usage('spoil1', {kind: 'spoil', usage: {cup: 2}})), refused(/Inventory permission/)); await w.use(usage('spoil1', {kind: 'spoil', usage: {cup: 2}}), 'sa'); assert.equal(net(await w.read('financialMovements/invmove_waste_use_spoil1_cup'))['coa:5900'], 8);
  // Reversal, twice: stock comes back once, including the water line that was too small to post.
  await w.use({action: 'reverse', id: 'use_day001'}); assert.equal((await w.use({action: 'reverse', id: 'use_day001'})).duplicate, true);
  await w.use({action: 'reverse', id: 'use_spoil1'});
  assert.deepEqual([await w.read('inventoryAccounting/cup/balance'), await w.read('inventoryAccounting/straw/balance'), await w.read('inventoryAccounting/water/balance')], [100, 100, 100]);
  const totals = {}; Object.values(await w.read('financialMovements')).forEach((row) => Object.entries(net(row)).forEach(([key, value]) => {totals[key] = Math.round(((totals[key] || 0) + value) * 100) / 100;})); assert.ok(Object.values(totals).every((value) => value === 0), 'a reversed entry nets to zero');
  // An entry saved by the old screen (no posting state) still reverses.
  await w.use(usage('old001')); await w.db.ref('internalUsage/use_old001/postingState').set(null); await w.db.ref('internalUsage/use_old001/movementByItem').set(null); await w.use({action: 'reverse', id: 'use_old001'}); assert.equal(await w.read('inventoryAccounting/straw/balance'), 100);
  const before = plain(await w.read('/'));
  for (const [extra, pattern] of [[{kind: 'none'}, /usage type/], [{usage: {}}, /1 to 100/], [{usage: {cup: -1}}, /greater than zero/], [{usage: {cup: 1, gone: 1}}, /no longer exists/], [{usage: {cup: 1, loose: 1}}, /missing its Inventory Asset/], [{label: ''}, /menu item/]]) {await assert.rejects(w.use(usage('refuse', extra)), refused(pattern)); assert.deepEqual(plain(await w.read('/')), before, String(pattern));}
  await assert.rejects(w.use(usage('noperm'), 'buyer'), /permission/); await assertBalanced(w);
  // Interrupted while posting: listed for System Health, then finished once.
  for (let cut = 1; cut < 30; cut += 1) {
    const x = world(), realRef = x.db.ref.bind(x.db); let writes = 0, armed = true;
    x.db.ref = (path) => {const ref = realRef(path); for (const method of ['update', 'set']) {const original = ref[method].bind(ref); ref[method] = async (...args) => {if (armed && ++writes >= cut) throw new Error('connection lost'); return original(...args);};} return ref;};
    let failure = null; try { await x.use(usage('cut001')); } catch (error) { failure = error; }
    armed = false; if (!failure) break;
    const queue = await x.read('stockEntryQueue/use_cut001');
    if (!queue) {assert.equal(await x.read('internalUsage/use_cut001'), null, 'no queue row means nothing was saved'); await x.use(usage('cut001')); assert.equal(await x.read('inventoryAccounting/cup/balance'), 99); continue;}
    assert.equal(queue.kind, 'usage'); assert.equal(queue.token, '');
    const {buildOperationalExceptions} = require('../functions/lib/operational-exceptions.js'), alerts = (at) => buildOperationalExceptions({stockEntryQueue: {use_cut001: queue}}, at).exceptions.filter((row) => row.category === 'unfinished_stock_entry');
    assert.equal(alerts(queue.startedAt + 60000).length, 0); assert.equal(alerts(queue.startedAt + 600000)[0].severity, 'critical');
    await x.use(usage('cut001')); assert.deepEqual([await x.read('inventoryAccounting/cup/balance'), await x.read('inventoryAccounting/straw/balance'), await x.read('internalUsage/use_cut001/cost'), await x.read('stockEntryQueue')], [99, 98, 4.6, null], `cut ${cut}`);
  }
}

// 5b. An interrupted reversal is listed until it is finished, and stock comes back once.
{
  let listed = 0;
  for (let cut = 1; cut < 20; cut += 1) {
    const x = world(); await x.use({action: 'save', id: 'use_back01', kind: 'staff', label: 'Latte', usage: {cup: 1, straw: 2}});
    const realRef = x.db.ref.bind(x.db); let writes = 0, armed = true;
    x.db.ref = (path) => {const ref = realRef(path); for (const method of ['update', 'set']) {const original = ref[method].bind(ref); ref[method] = async (...args) => {if (armed && ++writes >= cut) throw new Error('connection lost'); return original(...args);};} return ref;};
    let failure = null; try { await x.use({action: 'reverse', id: 'use_back01'}); } catch (error) { failure = error; }
    armed = false; if (!failure) break;
    const row = await x.read('stockEntryQueue/use_back01'); if (row) {listed += 1; assert.equal(row.action, 'reverse');}
    await x.use({action: 'reverse', id: 'use_back01'}); assert.deepEqual([await x.read('inventoryAccounting/cup/balance'), await x.read('inventoryAccounting/straw/balance'), await x.read('stockEntryQueue')], [100, 100, null], `cut ${cut}`);
  }
  assert.ok(listed > 0);
  // The health scan drops rows whose entry is finished or gone, and keeps a real one.
  const w = world(); await w.use({action: 'save', id: 'use_done01', kind: 'staff', label: 'Latte', usage: {cup: 1}});
  await w.db.ref('internalUsage/use_open01').set({postingState: 'posting', usage: {cup: 1}});
  await w.db.ref('stockEntryQueue').set({use_done01: {kind: 'usage', action: 'save', token: '', claimedAt: 1, startedAt: 1}, use_open01: {kind: 'usage', action: 'save', token: '', claimedAt: 1, startedAt: 1}, pinv_gone01: {kind: 'purchase', action: 'save', token: '', claimedAt: 1, startedAt: 1}});
  assert.deepEqual(Object.keys(await w.unfinished()), ['use_open01']); assert.deepEqual(Object.keys(await w.read('stockEntryQueue')), ['use_open01']);
}

// 6. A page on the old version is stopped before any stock moves.
{
  const w = world();
  for (const row of [{type: 'purchase', sourceType: 'purchase-invoice', unitCost: 4, qty: 1}, {type: 'staff_use', sourceType: 'internal-usage', qty: -1}, {type: 'waste', sourceType: 'internal-usage', qty: -1, offsetAccount: '5900'}, {type: 'usage_reversal', sourceType: 'internal-usage', qty: 1, reversalOf: 'x'}])
    await assert.rejects(w.call('postInventoryMovements', 'sa', {movements: [{movementId: `m_${row.type}`, itemId: 'cup', sourceId: 'x', ...row}]}), refused(/older version/));
  assert.equal(await w.read('inventoryAccounting/cup/balance'), 100);
  await w.call('postInventoryMovements', 'sa', {movements: [{movementId: 'adj1', itemId: 'cup', type: 'waste', qty: -1, offsetAccount: '5900', adjustmentNature: 'wastage', sourceType: 'inventory-adjustment', sourceId: 'adj1'}]}); assert.equal(await w.read('inventoryAccounting/cup/balance'), 99, 'stock adjustments are unaffected');
}
console.log('PASS: one server command saves a purchase or usage entry completely or not at all, finishes an interrupted one exactly once, and balances in every funding mode.');
