// POS-0699UZ (24 Dec 2026): a sale rung twice, noticed after its shift closed. Voiding it must reverse
// the sale on its own date, return the second stock deduction, take no cash from today's drawer, and add
// the duplicate's cash to the closed shift's difference: 74 over becomes 299 over.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

const require = createRequire(import.meta.url), Financial = require('../functions/lib/financial.js'), safety = require('../functions/lib/write-safety.js');
const writeSafety = {...safety, safeAtomicUpdate: (db, writes) => safety.safeAtomicUpdate(db, structuredClone(writes))};
const NOW = Date.parse('2026-12-24T10:30:00+08:00'), SOLD = Date.parse('2026-12-23T21:31:00+08:00'), CLOSED = Date.parse('2026-12-24T03:15:00+08:00');
const order = (id, extra = {}) => ({id, source: 'pos', channel: 'instore', status: 'Completed', paymentStatus: 'cashier_verified', paymentVerificationPolicy: 'cashier_manager', paymentPostingMode: 'receiving_account', shiftId: 'SH-1', staff: 'Nikko', syncedByUid: 'till', payment: 'Split', payments: [{method: 'Cash', amount: 225, tendered: 425, change: 200}, {method: 'E-Wallet · G-Cash', paymentMethod: 'E-Wallet', receivingAccountId: 'gcash', amount: 440, ref: '2990'}], subtotal: 665, total: 665, completedAt: SOLD, timestamp: SOLD, inventoryDeducted: true, inventoryUsage: {milk: 1}, cogsSnapshot: 146.35, ...extra});
const world = async ({extra = {}, variance = 74, status = 'closed', disc = {}, orders = {}, shift = {}} = {}) => {
  const counted = 4000 + 450 + variance, db = createFakeDatabase({
    admins: {sa: 'superadmin', mgr: 'manager', till: 'manager'}, cfAccounts: {gcash: {name: 'G-Cash', type: 'ewallet'}}, posSettings: {payMethods: [{name: 'Cash', cash: true}, {name: 'E-Wallet', accountIds: ['gcash']}]},
    shifts: {'SH-1': {id: 'SH-1', status, shiftReference: 'SH-NIKK-97A9', staff: 'Nikko', accountUid: 'till', openAt: SOLD - 3e6, closeAt: CLOSED, openingFloat: 4000, countedCash: counted, expectedCash: 4450, variance, varianceStatus: variance ? 'pending_manager_reconciliation' : 'reconciled', cashSales: 450, zReport: {expectedCash: 4450, variance, countedCash: counted, cashSales: 450, tx: 2, capturedAt: CLOSED}, ...shift}},
    posActiveShift: status === 'open' ? {id: 'SH-1', status: 'open'} : {id: 'SH-2', status: 'open'},
    financialMovements: variance && status === 'closed' ? {'shift_variance_SH-1': {type: 'shift_cash_variance_pending', sourceId: 'SH-1', occurredAt: CLOSED, lines: variance > 0 ? [Financial.line('asset:register_cash', variance, 0, ''), Financial.line('liability:cash_overage_pending', 0, variance, '')] : [Financial.line('asset:cash_shortage_pending', -variance, 0, ''), Financial.line('asset:register_cash', 0, -variance, '')]}} : {},
    discrepancies: variance ? {d1: {kind: 'cash', shiftId: 'SH-1', ts: CLOSED, status: 'open', variance, value: Math.abs(variance), expected: 4450, actual: counted, type: variance > 0 ? 'overage' : 'shortage', ...disc}} : {},
    ...extra,
    orders: {DUP: order('DUP'), KEEP: order('KEEP', {completedAt: SOLD + 14e5, timestamp: SOLD + 14e5}), ...orders}});
  const {exports: fx} = loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}}), read = async (path) => (await db.ref(path).get()).val();
  for (const id of ['DUP', 'KEEP', ...Object.keys(orders)]) { const o = await read(`orders/${id}`); await fx.onOrderFinancialPosting({params: {orderId: id}, data: {before: {val: () => null}, after: {val: () => o}}}); }
  let n = 0;
  const doVoid = async (id, {replacementOrderId = 'KEEP', voidCause = 'duplicate', by = 'sa', date = '2026-12-23', restock} = {}) => {
    const reason = `Replaced by ${replacementOrderId}: twice`, ap = `AP${++n}`, role = await read(`admins/${by}`), {createHash} = require('node:crypto');
    const changeHash = createHash('sha256').update(JSON.stringify(['reversal-date:v1', 'void', id, date, '665.00', reason])).digest('hex');
    await db.ref(`financialApprovals/${ap}`).set({action: 'void', sourceId: id, amount: 665, approvedBy: by, approvedRole: role, approvedEmail: by, expiresAt: NOW + 6e5, changeHash});
    return fx.processOrderAdjustment({auth: {uid: 'sa', token: {}}, data: {action: 'void', orderId: id, accountingDate: date, reason, approvalId: ap, restock, ...(voidCause ? {voidCause, replacementOrderId} : {})}});
  };
  const net = async (id, account) => Object.values(await read('financialMovements')).filter((m) => m.sourceId === id).flatMap((m) => m.lines).filter((l) => l.account === account).reduce((s, l) => Financial.money(s + Number(l.debit || 0) - Number(l.credit || 0)), 0);
  return {db, fx, read, doVoid, net};
};

// 1. The live case.
{
  const w = await world(), out = await w.doVoid('DUP'), mv = await w.read('financialMovements/void_DUP'), o = await w.read('orders/DUP'), d = await w.read('discrepancies/d1'), s = await w.read('shifts/SH-1');
  assert.equal(out.varianceAfter, 299);
  assert.deepEqual([Financial.totals(mv.lines).debit, Financial.totals(mv.lines).credit], [665, 665]);
  assert.deepEqual([await w.net('DUP', 'asset:cash_account:gcash'), mv.lines.some((l) => l.account === 'asset:register_cash'), await w.net('DUP', 'liability:cash_overage_pending')], [0, false, -225], 'no cash leaves a drawer that was already counted');
  assert.equal(new Date(mv.occurredAt + 288e5).toISOString().slice(0, 10), '2026-12-23');
  assert.deepEqual([o.voided, o.paymentStatus, o.managerValidatedAt, o.inventoryReversalRequested, o.voidReplacedBy], [true, 'cashier_verified', undefined, true, 'KEEP'], 'voided, never verified, stock returned');
  assert.deepEqual([d.variance, d.value, d.expected, d.actual, d.type, d.status, d.financialStatus], [299, 299, 4225, 4524, 'overage', 'open', 'pending_manager_reconciliation']);
  assert.deepEqual([s.variance, s.expectedCash, s.zReport.variance, s.zReport.postedVariance, s.zReport.cashSales, s.zReport.amendmentCount, s.countedCash], [299, 4225, 299, 299, 225, 1, 4524]);
  assert.equal((await w.read('shiftZHistory/SH-1/1')).cashSales, 450, 'the first Z report is kept');
  assert.equal(await w.read('shiftCloseFollowUps/SH-1'), null, 'the variance is already carried to Discrepancies, so no extra follow-up');
  assert.equal(await w.net('KEEP', 'asset:cash_account:gcash'), 440);
  await w.fx.onOrderFinancialPosting({params: {orderId: 'DUP'}, data: {before: {val: () => ({...o, voided: false})}, after: {val: () => o}}});
  assert.equal(await w.net('DUP', 'liability:cash_overage_pending'), -225, 'the trigger posts nothing more');
  await assert.rejects(w.doVoid('DUP'), /already voided/);
}
// 2. Shortages: reduced, cleared, or turned into an overage.
for (const [variance, after, shortage, overage] of [[-300, -75, -225, 0], [-225, 0, -225, 0], [-100, 125, -100, -125], [0, 225, 0, -225]]) {
  const w = await world({variance}); assert.equal((await w.doVoid('DUP')).varianceAfter, after);
  assert.deepEqual([await w.net('DUP', 'asset:cash_shortage_pending'), await w.net('DUP', 'liability:cash_overage_pending')], [shortage, overage]);
  const d = await w.read(variance ? 'discrepancies/d1' : 'discrepancies/disc_void_DUP');
  assert.deepEqual([d.variance, d.status, d.shiftId], [after, after ? 'open' : 'reviewed', 'SH-1']);
}
// 3. An open shift that crossed midnight: expected cash follows its sales, nothing goes to a variance.
{ const w = await world({status: 'open'}); assert.equal((await w.doVoid('DUP')).varianceAfter, null); assert.equal(await w.net('DUP', 'asset:register_cash'), 0); assert.equal((await w.read('discrepancies/d1')).variance, 74); }
// 4. A verified or cash-only duplicate works too; a made-again item keeps its stock use unless ticked.
{ const cash = {payment: 'Cash', payments: [{method: 'Cash', amount: 665, tendered: 665, change: 0}], paymentStatus: 'confirmed', paymentPostingMode: null}; const w = await world({orders: {CASH: order('CASH', cash)}}); assert.equal((await w.doVoid('CASH', {voidCause: 'wrong_entry'})).varianceAfter, 739); assert.equal((await w.read('orders/CASH')).inventoryReversalRequested, undefined); }
// 5. Refusals change nothing.
for (const [setup, options, why] of [
  [{}, {by: 'mgr'}, /Only an admin/], [{status: 'handover_pending'}, {}, /still being closed/], [{disc: {status: 'reviewed'}}, {}, /already reviewed/], [{disc: {resolutionAllocations: {a: {amount: 10}}}}, {}, /already reviewed/],
  [{disc: {variance: 70}}, {}, /does not match/], [{shift: {zReport: {variance: 74, postedVariance: 299, capturedAt: CLOSED}}}, {}, /changed after it closed/], [{extra: {shiftCloseFollowUps: {'SH-1': {state: 'open'}}}}, {}, /open close follow-up/],
  [{extra: {financialMovements: {}}}, {}, /does not match its close/], [{extra: {paymentDecisionLocks: {'shiftvar_SH-1': {token: 't', claimedAt: NOW}}}}, {}, /already being decided/], [{orders: {DUP: order('DUP', {tipRounding: 5})}}, {}, /tipped/], [{orders: {DUP: order('DUP', {registerId: 'r'})}}, {}, /booth/], [{orders: {DUP: order('DUP', {paymentStatus: 'manager_validated'})}}, {voidCause: ''}, /use Refund instead/],
]) { const w = await world(setup), before = JSON.stringify([await w.read('orders'), await w.read('financialMovements'), await w.read('discrepancies'), await w.read('shifts')]); await assert.rejects(w.doVoid('DUP', options), why); assert.equal(JSON.stringify([await w.read('orders'), await w.read('financialMovements'), await w.read('discrepancies'), await w.read('shifts')]), before); }
{ const w = await world(); await w.db.ref('accountingPeriods/2026-12').set({status: 'closed'}); await assert.rejects(w.doVoid('DUP'), /closed/); }
// 6. Finance Sync and a late close trigger use the difference at close, never the voided cash again.
for (const variance of [0, 74]) {
  const w = await world({variance}); await w.doVoid('DUP'); const shift = await w.read('shifts/SH-1'), before = await w.net('SH-1', 'asset:register_cash');
  assert.equal(shift.closeVariance, variance);
  const {internal} = loadFunctions(w.db, {now: NOW, expose: ['backfillShiftVariance'], libOverrides: {'./lib/write-safety': writeSafety}}); await internal.backfillShiftVariance(w.db, 'SH-1', shift);
  await w.fx.onShiftCloseFinancial({params: {shiftId: 'SH-1'}, data: {before: {val: () => 'open'}, after: {val: () => 'closed'}}});
  assert.equal(await w.net('SH-1', 'asset:register_cash'), before); assert.equal(Financial.money(await w.net('SH-1', 'liability:cash_overage_pending') + await w.net('DUP', 'liability:cash_overage_pending')), -(variance + 225));
}
// 7. Two duplicates of one shift voided together cannot both use the same starting difference.
{ const w = await world({shift: {countedCash: 4974, expectedCash: 4900, cashSales: 900, zReport: {expectedCash: 4900, variance: 74, countedCash: 4974, cashSales: 900, tx: 4, capturedAt: CLOSED}}, disc: {expected: 4900, actual: 4974}, orders: {DUP2: order('DUP2'), KEEP2: order('KEEP2')}}); await Promise.allSettled([w.doVoid('DUP'), w.doVoid('DUP2', {replacementOrderId: 'KEEP2'})]); for (const [id, keep] of [['DUP', 'KEEP'], ['DUP2', 'KEEP2']]) if (!(await w.read(`orders/${id}`)).voided) await w.doVoid(id, {replacementOrderId: keep}); assert.equal((await w.read('discrepancies/d1')).variance, 524); assert.equal(Financial.money(await w.net('DUP', 'liability:cash_overage_pending') + await w.net('DUP2', 'liability:cash_overage_pending')), -450); assert.equal(Object.keys(await w.read('paymentDecisionLocks') || {}).length, 0); }
// 8. A Z report left behind by an interruption is re-issued from its follow-up.
{ const w = await world(); await w.doVoid('DUP'); await w.db.ref('shifts/SH-1/zReport/variance').set(74); await w.db.ref('shiftCloseFollowUps/SH-1').set({shiftId: 'SH-1', kind: 'z_amendment_failed', orderId: 'DUP', state: 'open'}); await w.fx.manageShiftHandover({auth: {uid: 'sa', token: {}}, data: {action: 'review_followup', shiftId: 'SH-1', reason: 'Re-issue the Z'}}); assert.equal((await w.read('shifts/SH-1')).zReport.variance, 299); assert.equal((await w.read('shiftCloseFollowUps/SH-1')).state, 'reviewed'); }
console.log('PASS: a duplicate voided after its shift closed reverses on the sale date, returns stock, and moves its cash into that shift\'s difference once.');
