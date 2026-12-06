/* Manual journals and Undeposited Collection custody (Danilo, 7 Dec 2026).

   Incident: a Finance Books manual journal moved ₱200,000 from Undeposited Collection to Union Bank.
   The ledger side was right, but the journal never touched the cash custody subledger, so the
   Undeposited Collection screen showed ₱217,438.27 on hand against ₱417,438.27 of custody.

   This runs the real Cloud Functions bundle against the in-memory database and proves:
   - a manual journal that credits Undeposited Collection draws custody down FIFO in the same commit
     (and refuses to post more than custody holds); one that debits it creates a custody row;
   - voiding or reversing such a journal restores custody in its own commit;
   - an existing journal that already skipped custody can be linked without being reversed: the ledger
     and the journal are untouched, custody is drawn down by the exact difference, the link is audited,
     and the same journal cannot be linked twice or when it is not the cause of the difference. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
import {createRequire} from 'node:module';

const realWriteSafety = createRequire(import.meta.url)('../functions/lib/write-safety.js');
const writeSafety = {...realWriteSafety, safeAtomicUpdate: (db, writes) => realWriteSafety.safeAtomicUpdate(db, structuredClone(writes))};

const NOW = Date.parse('2026-12-07T10:00:00+10:00');
const at = (date) => Date.parse(`${date}T00:00:00+10:00`);
const POOL = 'asset:cash_awaiting_deposit';
const L = (account, debit, credit) => ({account, debit, credit, label: account});
const custodyRow = (id, amount, closedAt) => ({shiftId: id, amount, depositedAmount: 0, remaining: amount, closedAt, status: 'awaiting_deposit'});

function world({withIncident = false} = {}) {
  const movements = {
    opening: {type: 'opening_balance', sourceType: 'cashAccount', sourceId: 'undeposited', occurredAt: at('2026-12-01'), lines: [L(POOL, 417438.27, 0), L('equity:opening_balance', 0, 417438.27)]},
  };
  if (withIncident) movements.mj_incident = {type: 'manual_books_journal', sourceType: 'booksManualJournal', sourceId: 'mj_incident', occurredAt: at('2026-12-05'), reference: 'UB-0512', memo: 'Deposit to Union Bank', lines: [L('asset:cash_account:union', 200000, 0), L(POOL, 0, 200000)]};
  const pool = withIncident ? 217438.27 : 417438.27;
  const c1 = custodyRow('C1', 400000, at('2026-12-01')), c2 = custodyRow('C2', 17438.27, at('2026-12-02'));
  return {
    admins: {super_uid: 'superadmin'},
    cfAccounts: {union: {name: 'Union Bank', type: 'bank', opening: 0, booksCode: '1011'}},
    books: {config: {cashAccountMap: {union: '1011'}}},
    cashBalanceSummary: {meta: {schemaVersion: 4, complete: true}, balances: {undepositedCents: Math.round(pool * 100)}},
    undepositedPageIndexMeta: {schemaVersion: 1, complete: true},
    financialMovements: movements,
    cashCustody: {C1: c1, C2: c2},
    cashCustodyOpenIndex: {C1: {id: 'C1', ...c1}, C2: {id: 'C2', ...c2}},
  };
}

const setup = (opts) => {
  const db = createFakeDatabase(world(opts));
  return {db, F: loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}}).exports, val: async (p) => (await db.ref(p).get()).val()};
};
const req = (data) => ({auth: {uid: 'super_uid', token: {email: 'super@example.test'}}, data});
const sumRemaining = (rows) => Math.round(Object.values(rows || {}).reduce((s, r) => s + Number(r && r.remaining || 0), 0) * 100) / 100;
const poolNet = (movements) => Math.round(Object.values(movements).reduce((s, m) => s + (m.lines || []).reduce((n, l) => n + (l.account === POOL ? Number(l.debit || 0) - Number(l.credit || 0) : 0), 0), 0) * 100) / 100;
const journal = (commandId, amount, direction = 'out') => ({action: 'manual_journal', commandId, date: '2026-12-07', memo: 'Deposit to Union Bank', ref: 'UB-0712', lines: direction === 'out' ? [{code: '1011', debit: amount, credit: 0}, {code: '1001', debit: 0, credit: amount}] : [{code: '1001', debit: amount, credit: 0}, {code: '1011', debit: 0, credit: amount}]});

/* 1. A journal out of Undeposited Collection draws custody down in the same commit. */
{
  const {db, F, val} = setup();
  await F.postFinancialCommand(req(journal('mj_out_1', 200000)));
  const movements = await val('financialMovements'), custody = await val('cashCustody'), index = await val('cashCustodyOpenIndex');
  assert.equal(poolNet(movements), 217438.27, 'ledger pool fell by the journal amount');
  assert.equal(sumRemaining(custody), 217438.27, 'custody fell by the same amount');
  assert.equal(custody.C1.remaining, 200000, 'FIFO: the oldest custody row is drawn first');
  assert.equal(custody.C2.remaining, 17438.27, 'the newer row is untouched');
  assert.equal(sumRemaining(index), 217438.27, 'the open-custody projection is written in the same update');
  assert.equal(movements.mj_out_1.custodyLinked, true);
  assert.deepEqual(movements.mj_out_1.custodyAllocations, {C1: 200000});

  /* The Admin Undeposited Collection ledger picks the journal up automatically from the movement trigger. */
  await F.syncUndepositedLedgerPageIndex({params: {movementId: 'mj_out_1'}, data: {before: {exists: () => false, val: () => null}, after: {exists: () => true, val: () => movements.mj_out_1}}});
  const row = await val('undepositedLedgerPageIndex/mj_out_1');
  assert.ok(row, 'the journal appears in the Admin Undeposited Collection ledger');
  assert.equal(row.outAmount, 200000);
  assert.equal(row.netAmount, -200000);
  assert.equal(row.type, 'manual_books_journal');
  assert.equal(row.reference, 'UB-0712');
  assert.equal(row.purpose, 'Deposit to Union Bank', 'the journal memo is carried to the Admin row');

  /* Replaying the same command id posts nothing twice. */
  await F.postFinancialCommand(req(journal('mj_out_1', 200000))).catch(() => {});
  assert.equal(sumRemaining(await val('cashCustody')), 217438.27, 'a retry cannot draw custody twice');

  /* 2. Reversing it restores custody and the ledger together. */
  await F.postFinancialCommand(req({action: 'reverse_manual_journal', commandId: 'rev_1', originalMovementId: 'mj_out_1', date: '2026-12-07', reason: 'Posted to the wrong bank'}));
  const after = await val('financialMovements'), custodyAfter = await val('cashCustody');
  assert.equal(poolNet(after), 417438.27, 'ledger pool restored by the reversal');
  assert.equal(sumRemaining(custodyAfter), 417438.27, 'custody restored by the reversal');
}

/* 3. A journal larger than custody is refused and posts nothing. */
{
  const {db, F, val} = setup();
  await assert.rejects(F.postFinancialCommand(req(journal('mj_big', 500000))), /custody holds only 417438\.27/);
  assert.equal(await val('financialMovements/mj_big'), null, 'nothing posted');
  assert.equal(sumRemaining(await val('cashCustody')), 417438.27, 'custody untouched');
}

/* 4. A journal into Undeposited Collection creates custody. */
{
  const {db, F, val} = setup();
  await F.postFinancialCommand(req(journal('mj_in_1', 5000, 'in')));
  assert.equal(poolNet(await val('financialMovements')), 422438.27);
  assert.equal(sumRemaining(await val('cashCustody')), 422438.27, 'custody grew by the same amount');
  assert.equal(sumRemaining(await val('cashCustodyOpenIndex')), 422438.27, 'projection grew too');
}

/* 5. The incident: an existing journal that skipped custody is linked, not reversed. */
{
  const {db, F, val} = setup({withIncident: true});
  const before = JSON.stringify(await val('financialMovements/mj_incident'));
  assert.equal(sumRemaining(await val('cashCustody')), 417438.27, 'incident state: custody still holds the cash');
  const call = (extra) => F.reconcileUndepositedCustody(req({movementId: 'mj_incident', ...extra}));
  const preview = await call({preview: true});
  assert.equal(preview.amount, 200000);
  assert.equal(preview.direction, 'outflow');
  await assert.rejects(call({reason: 'x', approvalId: 'missing'}), /approval/i, 'needs a manager approval');
  await db.ref('financialApprovals/A1').set({action: 'reconcile_undeposited_custody', sourceId: 'mj_incident', amount: 200000, approvedBy: 'super_uid', approvedRole: 'superadmin', approvedName: 'Super', approvedAt: NOW, expiresAt: NOW + 300000});
  const result = await call({reason: 'Cash was physically deposited to Union Bank on 5 Dec', approvalId: 'A1'});
  assert.equal(result.repaired, true);
  assert.equal(result.direction, 'outflow');
  assert.equal(result.newFinancialMovement, false);
  assert.equal(JSON.stringify(await val('financialMovements/mj_incident')), before, 'the journal is untouched');
  assert.equal(poolNet(await val('financialMovements')), 217438.27, 'the ledger is untouched');
  assert.equal(sumRemaining(await val('cashCustody')), 217438.27, 'custody now matches the ledger');
  assert.equal(sumRemaining(await val('cashCustodyOpenIndex')), 217438.27, 'projection matches too');
  assert.equal((await val('financialControlLinks/custodyRepairs/mj_incident')).direction, 'outflow', 'link recorded');
  const again = await call({preview: true});
  assert.equal(again.duplicate, true, 'a second link is a no-op');
  assert.equal(sumRemaining(await val('cashCustody')), 217438.27, 'and draws nothing more');

  /* Reversing the now-linked journal restores custody with the ledger. */
  await F.postFinancialCommand(req({action: 'reverse_manual_journal', commandId: 'rev_2', originalMovementId: 'mj_incident', date: '2026-12-07', reason: 'Wrong bank'}));
  assert.equal(poolNet(await val('financialMovements')), 417438.27);
  assert.equal(sumRemaining(await val('cashCustody')), 417438.27, 'a linked journal reverses cleanly');
}

/* 6. A journal that is not the cause of the difference is refused. */
{
  const {db, F, val} = setup({withIncident: true});
  await db.ref('cashCustody/C2/remaining').set(0);
  await assert.rejects(F.reconcileUndepositedCustody(req({movementId: 'mj_incident', preview: true})), /difference/, 'must be the exact journal that caused the difference');
}

/* 7. The Undeposited Collection screen and snapshot expose the opposite-direction gap. */
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const ui = read('assets/js/admin/undeposited.js');
assert.ok(ui.includes('custodyGap<-.009') && ui.includes('more cash than Finance'), 'screen offers the link when custody exceeds the ledger');
assert.ok(ui.includes("manual_books_journal:'Finance Books journal'") && ui.includes('!hasVoucher&&r.purpose'), 'Admin labels Finance Books journals and shows their memo');
assert.ok(read('src/functions/21a-undeposited-pages.js').includes('Math.abs(custodyGap)>.009'), 'the snapshot proposes candidates for a negative gap');
assert.ok(read('functions/index.js').includes('async function journalCustodyWrites('), 'the deployed bundle carries the fix (run npm run build:artifacts)');
console.log('PASS: manual journals move Undeposited Collection custody in the same commit, reverse cleanly, refuse more than custody holds, and an existing journal that skipped custody can be linked without being reversed.');
