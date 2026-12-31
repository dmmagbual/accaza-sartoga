/* Unclaimed customer refunds close to 6110 Cash Over / Short (Danilo, 31 Dec 2026).

   Till overages reviewed as "customer refund" sat in Supplier Bills & Payables with no way out except
   Owner's Capital. This runs the real Cloud Functions bundle against the in-memory database. */
import assert from 'node:assert/strict';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url), realWriteSafety = require('../functions/lib/write-safety.js'), Bridge = require('../functions/lib/books-bridge.js');
const writeSafety = {...realWriteSafety, safeAtomicUpdate: (db, writes) => realWriteSafety.safeAtomicUpdate(db, structuredClone(writes))};
const NOW = Date.parse('2026-12-31T10:00:00+08:00'), ID = 'cash_overage_refund_d1_a1', LIABILITY = `liability:customer_change_refund:${ID}`;
const refund = (extra) => ({party: 'unknown', type: 'customer_change_refund', amount: 134, remainingAmount: 134, paidAmount: 0, date: '2026-10-05', ref: 'cannot identify', status: 'open', movementId: 'cash_difference_d1_1', liabilityAccount: LIABILITY, sourceType: 'discrepancy', sourceId: 'd1', discrepancyId: 'd1', shiftId: 's1', ...extra});
function setup(payable = refund(), more = {}) {
  const db = createFakeDatabase({admins: {super_uid: 'superadmin'}, payables: {[ID]: payable}, discrepancies: {d1: {status: 'partially_resolved', financialStatus: 'awaiting', shiftId: 's1'}}, ...more});
  return {F: loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}}).exports, val: async (p) => (await db.ref(p).get()).val()};
}
const call = (F, extra = {}, uid = 'super_uid') => F.postFinancialCommand({auth: {uid, token: {email: 'x@example.test'}}, data: {action: 'close_customer_payable_to_over_short', commandId: 'close_1', documentId: ID, date: '2026-12-31', reason: 'Unclaimed, customer unknown', ...extra}});

/* 1. Posts Dr 2030 / Cr 6110 for the remaining balance and closes the row in the same commit. */
{
  const {F, val} = setup(refund({remainingAmount: 100.5, paidAmount: 33.5}));
  assert.equal((await call(F)).amount, 100.5);
  const m = await val('financialMovements/close_1'), p = await val(`payables/${ID}`);
  const net = Object.fromEntries(m.lines.map((l) => [l.account, Number(l.debit || 0) - Number(l.credit || 0)]));
  assert.deepEqual(net, {[LIABILITY]: 100.5, 'revenue:register_cash_overage': -100.5}, 'balanced, and no cash account is touched');
  assert.equal(Bridge.mapAccount(LIABILITY, {}).code, '2030');
  assert.equal(Bridge.mapAccount('revenue:register_cash_overage', {}).code, '6110');
  assert.equal(p.status, 'over_short_closed'); assert.equal(p.remainingAmount, 0); assert.equal(p.paidAmount, 33.5, 'an earlier part refund is kept');
  assert.equal(p.settlementMovementId, 'close_1');
  const d = await val('discrepancies/d1');
  assert.equal(d.status, 'partially_resolved', 'the rest of the cash case is not disturbed'); assert.equal(d.overShortCloses[ID].amount, 100.5);
  assert.ok(Object.keys(await val('operationalAudit')).some((k) => k.includes('over_short')), 'audited');
  /* 2. A retry posts nothing; a second close under a new command is refused. */
  assert.equal((await call(F)).duplicate, true);
  await assert.rejects(call(F, {commandId: 'close_2'}), /no longer open/);
  assert.deepEqual(Object.keys(await val('financialMovements')), ['close_1']);
}
/* 3. Two managers at once: exactly one posting. */
{
  const {F, val} = setup();
  const done = await Promise.allSettled([call(F), call(F, {commandId: 'close_2'})]);
  assert.equal(done.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(Object.keys(await val('financialMovements')).length, 1);
}
/* 4. Refusals leave no posting behind. */
for (const [label, payable, extra, uid, more, message] of [
  ['website order refund', refund({sourceType: 'order_rejection', discrepancyId: null}), {}, 'super_uid', {}, /cash overage/],
  ['supplier bill', refund({type: 'inventory'}), {}, 'super_uid', {}, /cash overage/],
  ['zero balance', refund({remainingAmount: 0}), {}, 'super_uid', {}, /no remaining balance/],
  ['negative balance', refund({remainingAmount: -5}), {}, 'super_uid', {}, /no remaining balance/],
  ['no reason', refund(), {reason: ' '}, 'super_uid', {}, /will not be claimed/],
  ['dated before the refund', refund(), {date: '2026-10-04'}, 'super_uid', {}, /cannot be before/],
  ['missing row', refund(), {documentId: 'nope'}, 'super_uid', {}, /not found/],
  ['staff with Payables access', refund(), {}, 'staff_uid', {admins: {super_uid: 'superadmin', staff_uid: 'staff'}, staffAccounts: {staff_uid: {active: true, permissions: {payables: true}}}}, /manager|permission/i],
  ['closed month', refund(), {date: '2026-10-31'}, 'super_uid', {accountingPeriods: {'2026-10': {status: 'closed'}}}, /closed|period|month/i],
]) {
  const {F, val} = setup(payable, more);
  await assert.rejects(call(F, extra, uid), message, label);
  assert.equal(await val('financialMovements'), null, `${label}: nothing posted`);
  assert.equal((await val(`payables/${ID}`)).status, 'open', `${label}: row unchanged`);
}
console.log('PASS: unclaimed customer refunds close to 6110 once, balanced, audited and manager-only.');
