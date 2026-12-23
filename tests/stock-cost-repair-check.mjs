// Brown tissue, 20-24 Dec 2026: 8 packs entered as 8 pieces, corrected to 22,400 while stock was
// oversold. The old rule gave -96.01 a piece; negative-cost sales then posted no Cost of Sales and a
// revaluation posted a false 823,358.65 gain. This proves the rule, the guards and the repair.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

const require = createRequire(import.meta.url), Financial = require('../functions/lib/financial.js'), safety = require('../functions/lib/write-safety.js');
const writeSafety = {...safety, safeAtomicUpdate: (db, writes) => safety.safeAtomicUpdate(db, structuredClone(writes))};
const T0 = Date.parse('2026-12-20T03:44:00+08:00'), H = 3600000, NOW = Date.parse('2026-12-24T09:30:00+08:00'), r2 = Financial.money, q6 = (n) => Math.round(n * 1e6) / 1e6;
const admins = {sa: 'superadmin', mgr: 'manager'}, item = {name: 'Tissue', unit: 'pc', inventoryAccount: '1230', costAccount: '5040', stock: -10, cost: 0.13};
const build = (extra = {}) => {
  // purchase 8 @79.375 -> sale 5 @79.375 -> qty fix -> two sales @negative -> staff use and its undo -> revaluation
  const mv = {}, orders = {}, fin = {}; let version = 10, balance = -12236, cost = 0.134238;
  const push = (id, type, qty, at, more = {}) => { const before = balance, costBefore = cost; balance += qty; if (more.costAfter != null) cost = more.costAfter; mv[id] = {id, itemId: 'tis', itemName: 'Tissue', type, qty, unitCost: costBefore, totalCost: r2(qty * costBefore), balanceBefore: before, balanceAfter: balance, costBefore, costAfter: cost, version: version++, occurredAt: at, sourceType: 'x', ...more}; return mv[id]; };
  push('p1', 'purchase', 8, T0, {sourceId: 'pinv', unitCost: 79.375, totalCost: 635, costAfter: 79.375});
  const sell = (id, qty, at, channel, node = orders) => { const row = push(`sale_${id}_tis`, 'sale_usage', -qty, at, {sourceType: 'order', sourceId: id}), milk = 30.25, tissue = r2(-row.totalCost); node[id] = {source: 'pos', channel, status: 'Completed', timestamp: at, total: 215, payments: [{method: 'Cash', amount: 215}], cogsSnapshot: r2(milk + tissue), cogsAccountSnapshot: {'1210|5010': milk, '1230|5040': tissue}, cogsCategorySnapshot: {beverage: milk, unallocated: tissue}, inventoryDeducted: true, inventoryUsage: {tis: qty}}; fin[`sale_${id}`] = {type: 'order_sale', sourceId: id, occurredAt: at, lines: []}; };
  sell('HIGH', 5, T0 + H, 'instore');
  push('c1', 'purchase_quantity_correction', 22392, T0 + 4 * H, {sourceId: 'pinv', totalCost: 0, costAfter: q6((balance * cost) / (balance + 22392))});
  sell('NEG1', 5, T0 + 30 * H, 'grabfood'); const archived = {}; sell('NEG2', 10, T0 + 60 * H, 'instore', archived); archived.NEG2.status = 'Archived'; archived.NEG2.prevStatus = 'Completed';
  push('u1', 'staff_use', -5, T0 + 61 * H); push('u2', 'usage_reversal', 5, T0 + 62 * H);
  const wrong = cost, gain = r2(balance * (0.1642 - wrong));
  push('rev1', 'revaluation', 0, NOW - H, {costAfter: 0.1642, totalCost: gain});
  fin.invmove_rev1 = {type: 'inventory_revaluation', sourceType: 'inventoryMovement', sourceId: 'rev1', documentNo: 'IR-1', occurredAt: NOW - H, lines: [Financial.line('coa:1230', gain, 0, ''), Financial.line('coa:5905', 0, gain, '')]};
  const db = createFakeDatabase({admins, cfAccounts: {s1: {name: 'Security Bank 4538', type: 'bank', booksCode: '1013'}, s2: {name: 'Security Bank 4389', type: 'bank', booksCode: '1014'}}, inventory: {tis: {...item, stock: balance, cost: 0.1642}}, inventoryAccounting: {tis: {version: version - 1, balance, unitCost: 0.1642}}, inventoryMovements: mv, orders, archivedOrders: archived, financialMovements: fin,
    books: {journal: {'2026-12-20_instore': {date: '2026-12-20', channel: 'instore', net: {5010: 30.25, 1210: -30.25, 5040: 396.87, 1230: -396.87}, sources: {cogs_HIGH: true}}}}, ...extra});
  return {db, balance, wrong, gain};
};
const run = async (db, data, uid = 'sa') => JSON.parse(JSON.stringify(await loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}}).exports.manageUncostedSales({auth: {uid, token: {}}, data})));
const {db, balance, wrong, gain} = build(), read = async (path) => (await db.ref(path).get()).val();
assert.ok(wrong < -95 && gain > 800000, 'the fixture reproduces the live error');
const listed = await run(db, {action: 'list'});
assert.deepEqual(listed.costErrors.map((x) => x.correctionId), ['c1']); assert.equal(listed.canRepairCost, true);
const view = await run(db, {action: 'preview_cost_error', correctionId: 'c1'}, 'mgr');
const trueCost = 635 / 22400, usage = 20 * trueCost;
assert.deepEqual([view.saleCount, view.unpostedCount, view.postedGain], [3, 2, gain]);
assert.equal(view.realGain, r2(balance * 0.1642 - (-12236 * 0.134238 + 635 - usage)));
assert.equal(r2(view.lines.reduce((s, l) => s + l.debit - l.credit, 0)), 0);
const frozen = JSON.stringify([await read('orders'), await read('financialMovements'), await read('books')]);
await assert.rejects(run(db, {action: 'repair_cost_error', correctionId: 'c1', expectedTotal: view.total, expectedExcess: view.excess, reason: 'fix tissue'}, 'mgr'), /super admin/);
await assert.rejects(run(db, {action: 'repair_cost_error', correctionId: 'c1', expectedTotal: view.total + 1, expectedExcess: view.excess, reason: 'fix tissue'}), /figures changed/);
assert.equal(JSON.stringify([await read('orders'), await read('financialMovements'), await read('books')]), frozen, 'preview and refusals post nothing');
const go = {action: 'repair_cost_error', correctionId: 'c1', expectedTotal: view.total, expectedExcess: view.excess, reason: 'Tissue packs entered as pieces'};
assert.equal((await run(db, go)).applied, true);
const journal = await read('books/journal'), fin = await read('financialMovements'), at = async (id) => await read(`orders/${id}`) || await read(`archivedOrders/${id}`);
for (const [id, qty] of [['HIGH', 5], ['NEG1', 5], ['NEG2', 10]]) { const o = await at(id); assert.equal(o.cogsSnapshot, r2(30.25 + r2(qty * trueCost)), id); assert.ok(o.costRepair.before.cogsSnapshot !== o.cogsSnapshot); }
assert.deepEqual([journal['2026-12-21_grabfood'].net[5010], journal['2026-12-22_instore'].net[5010]], [30.25, 30.25], 'the missing cost posts on each sale date');
assert.equal(journal['2026-12-20_instore'].net[5040], 396.87, 'the sale already posted is not posted twice');
const day = fin.costfix_c1_2026_12_20 || fin['costfix_c1_2026-12-20'], net = (m, a) => m.lines.filter((l) => l.account === a).reduce((s, l) => r2(s + l.debit - l.credit), 0);
assert.equal(net(day, 'coa:5040'), r2(r2(5 * trueCost) - 396.87));
assert.equal(net(fin.costfix_c1_done, 'coa:5905'), view.excess);
assert.equal(r2(gain - net(fin.costfix_c1_done, 'coa:5905')), view.realGain, 'only the real gain remains');
Object.values(fin).forEach((m) => assert.equal(Financial.totals(m.lines).debit, Financial.totals(m.lines).credit));
const after = JSON.stringify([await read('orders'), await read('financialMovements'), await read('books')]);
assert.equal((await run(db, go)).duplicate, true); assert.equal(JSON.stringify([await read('orders'), await read('financialMovements'), await read('books')]), after, 'a repeat posts nothing');
assert.deepEqual((await run(db, {action: 'list'})).costErrors, []);
// A Books rebuild (the Sync button) reaches the same totals: nothing is corrected twice.
{ const totals = async () => { const sum = {}; for (const j of Object.values(await read('books/journal'))) for (const [code, value] of j.net ? Object.entries(j.net) : (j.lines || []).map((l) => [l.code, l.debit - l.credit])) if (/^(5|12)/.test(code)) sum[code] = r2((sum[code] || 0) + value); return Object.entries(sum).filter(([, v]) => v).sort(); };
  for (const [id, m] of Object.entries(await read('financialMovements'))) if (m.lines && m.lines.length) await loadFunctions(db, {now: NOW}).exports.mirrorPosMovementToBooks({params: {movementId: id}, data: {val: () => m, after: {val: () => m}}});
  const live = await totals();
  await loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}}).exports.ensureBooksJournal({auth: {uid: 'sa', token: {}}, data: {}});
  assert.deepEqual(await totals(), live); assert.equal(Object.fromEntries(live)[5040], r2(r2(5 * trueCost) * 2 + r2(10 * trueCost))); }
// An interrupted run finishes to the same result.
{ const again = build().db, get = async (path) => (await again.ref(path).get()).val(); await run(again, go); const full = await get('books/journal'); await again.ref('financialMovements/costfix_c1_done').set(null); await again.ref('financialCommandClaims/costfix_c1_done').set(null); assert.equal((await run(again, go)).applied, true); assert.deepEqual(JSON.stringify(Object.values(await get('books/journal')).map((j) => j.net)), JSON.stringify(Object.values(full).map((j) => j.net))); }
// Refusals: a voided sale, a closed month, a missing stock entry.
{ const {db: other} = build(); await other.ref('orders/NEG1/voided').set(true); const v = await run(other, {action: 'preview_cost_error', correctionId: 'c1'}); assert.deepEqual([v.saleCount, v.realGain], [2, view.realGain], 'a voided sale without a posted cost is left out, not a blocker'); }
for (const [path, value, why] of [['orders/HIGH/voided', true, /manual review/], ['orderInventoryPlans/NEG1', {lines: [{ingredientId: 'tis', totalCost: 396.88}]}, /costed differently/], ['accountingPeriods/2026-12', {status: 'closed'}, /closed/], ['inventoryMovements/sale_NEG1_tis', null, /was not found/]]) { const {db: other} = build(); await other.ref(path).set(value); await assert.rejects(run(other, go), why); assert.equal((await other.ref('financialMovements/costfix_c1_done').get()).exists(), false); }

// The rule itself, through the shipped stock ledger.
{
  const stock = createFakeDatabase({admins, inventory: {a: {...item, stock: -10}, b: {...item, stock: 8, cost: 79.375}, bad: {...item, stock: 100, cost: -96}}, inventoryAccounting: {a: {balance: -10, unitCost: 79.375, version: 1, applied: {}}, b: {balance: 8, unitCost: 79.375, version: 1, applied: {}}, bad: {balance: 100, unitCost: -96, version: 1, applied: {}}}});
  const {applyInventoryMovement: apply} = loadFunctions(stock, {now: NOW, expose: ['applyInventoryMovement'], libOverrides: {'./lib/write-safety': writeSafety}}).internal || {};
  if (apply) {
    const actor = {uid: 'sa', role: 'superadmin'}, move = (id, itemId, type, qty, unitCost) => apply(stock, {movementId: id, itemId, type, qty, unitCost, sourceType: 't', sourceId: id, occurredAt: NOW, offsetAccount: '5905'}, actor);
    assert.equal((await move('m1', 'a', 'purchase_quantity_correction', 22392, 0.028348)).movement.costAfter, 0.028348, 'oversold stock takes the corrected purchase cost');
    assert.equal((await move('m2', 'b', 'purchase_quantity_correction', 22392, 0.028348)).movement.costAfter, 0.028348, 'stock on hand keeps its carrying value');
    await assert.rejects(move('m3', 'bad', 'revaluation', 0, 0.16), /negative unit cost/);
    assert.equal((await move('m4', 'bad', 'sale_usage', -5, 0)).movement.balanceAfter, 95, 'a sale is never held up');
  } else assert.fail('applyInventoryMovement must be testable');
}
console.log('PASS: oversold stock takes the corrected purchase cost, false gains are refused, and the repair posts the exact missing cost once.');
