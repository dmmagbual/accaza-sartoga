// Bank reconciliation (Dec 2026): CSV reading, matching, the proof, and the real Cloud Function
// against the in-memory database. Danilo's rules, 24 Dec 2026: statements come in as CSV, the
// bookkeeper finishes alone, he reviews and flags, and nothing is blocked, only warned.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
import * as Csv from '../assets/js/books/bank-reconciliation.mjs';

const require = createRequire(import.meta.url);
const R = require('../functions/lib/bank-reconciliation.js');
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const plain = (value) => JSON.parse(JSON.stringify(value));

// ---------- CSV ----------
const bank = Csv.parseCsv('\uFEFFAccount,1234\r\n\r\nPosting Date,Particulars,Ref. No.,Withdrawals,Deposits,Balance\r\n12/01/2026,"DEPOSIT, ""MAIN""",D-1,,"2,500.00",12500\r\n12/02/2026,FEE,,15.00,,12485\r\n');
const at = Csv.headerIndex(bank), cols = Csv.guessColumns(bank[at].cells);
assert.equal(at, 1, 'account details above the headings are skipped');
assert.deepEqual([cols.date, cols.description, cols.reference, cols.moneyOut, cols.moneyIn], [0, 1, 2, 3, 4]);
const body = bank.slice(at + 1), mapped = Csv.mapRows(body, cols, Csv.guessDateFormat(body.map((r) => r.cells[0]), '2026-12'));
assert.deepEqual(mapped.map((r) => [r.date, r.description, r.moneyIn, r.moneyOut, r.error]), [['2026-12-01', 'DEPOSIT, "MAIN"', 2500, '', ''], ['2026-12-02', 'FEE', '', 15, '']]);
for (const [text, value] of [['₱1,234.50', 1234.5], ['(150.00)', -150], ['-150', -150], ['150.00-', -150], ['150 DR', -150], ['150.00 CR', 150], ['PHP 20', 20], ['', ''], ['-', ''], ['.50', 0.5]]) assert.equal(Csv.parseAmount(text), value, text);
for (const text of ['abc', '1,23.00', '12.3.4', '1 000']) assert.ok(Number.isNaN(Csv.parseAmount(text)), text);
assert.equal(Csv.parseDate('05/12/2026', 'dmy'), '2026-12-05'); assert.equal(Csv.parseDate('05/12/2026', 'mdy'), '2026-05-12');
assert.equal(Csv.guessDateFormat(['05/12/2026', '06/12/2026'], '2026-12'), 'dmy', 'the chosen month decides day and month order');
for (const text of ['5 Dec 2026', 'Dec 5, 2026', '2026-12-05 14:30', '05-Dec-26']) assert.equal(Csv.parseDate(text, 'mdy'), '2026-12-05', text);
assert.equal(Csv.parseDate('31/02/2026', 'dmy'), ''); assert.equal(Csv.parseDate('Total', 'dmy'), '');
const single = Csv.mapRows(Csv.parseCsv('Date;Details;Amount\n2026-12-01;In;100\n2026-12-02;Out;-40,00').slice(1), {date: 0, description: 1, reference: -1, moneyIn: -1, moneyOut: -1, amount: 2}, 'mdy');
assert.equal(single[0].moneyIn, 100); assert.match(single[1].error, /amount/, 'a decimal comma is refused, not misread');
assert.equal(Csv.mapRows([{line: 2, cells: ['2026-12-01', '5', '6']}], {date: 0, description: -1, reference: -1, moneyIn: 1, moneyOut: 2, amount: -1}, 'mdy')[0].error, 'it has both money in and money out');
assert.throws(() => Csv.parseCsv('a,"b'), /not closed/); assert.deepEqual(Csv.parseCsv(''), []);
const template = Csv.parseCsv(Csv.TEMPLATE); assert.ok(Csv.mapRows(template.slice(1), Csv.guessColumns(template[0].cells), 'mdy').every((r) => !r.error), 'our own template imports cleanly');

const typed = Csv.parseCsv('My wallet statement\nDate;Details;Amount;Type\n2026-12-01;Load;1,000.00;Credit\n2026-12-02;Sent;250.00;Debit\n'), typedAt = Csv.headerIndex(typed);
assert.deepEqual(Csv.mapRows(typed.slice(typedAt + 1), Csv.guessColumns(typed[typedAt].cells), 'mdy').map((r) => [r.moneyIn, r.moneyOut]), [[1000, ''], ['', 250]], 'a title line and a debit/credit column are read correctly');

// ---------- rules ----------
const row = (date, moneyIn, moneyOut, reference = '', description = '') => ({date, moneyIn, moneyOut, reference, description});
assert.throws(() => R.normalizeRows([row('2026-11-30', 5, '')], '2026-12'), /outside 2026-12/);
assert.throws(() => R.normalizeRows([row('2026-12-01', 0, '')], '2026-12'), /no amount/);
assert.throws(() => R.normalizeRows([row('2026-12-01', 5, 5)], '2026-12'), /both money in/);
assert.throws(() => R.normalizeRows([row('2026-12-01', -5, '')], '2026-12'), /positive/);
assert.throws(() => R.normalizeRows([row('2026-12-01', 1.234, '')], '2026-12'), /valid peso/, 'a third decimal is refused, not rounded');
assert.throws(() => R.normalizeRows([row('2026-02-30', 5, '')], '2026-02'), /not valid/);
assert.throws(() => R.normalizeRows(Array(2001).fill(row('2026-12-01', 5, '')), '2026-12'), /2000/);
const two = R.normalizeRows([row('2026-12-01', 100, '', 'A'), row('2026-12-01', 100, '', 'A')], '2026-12');
const firstAdd = R.addLines({}, two); assert.equal(firstAdd.added, 2, 'two real identical payments are both kept');
assert.deepEqual([R.addLines(firstAdd.lines, two).added, R.addLines(firstAdd.lines, two).skipped], [0, 2], 'the same file adds nothing');
assert.equal(R.addLines(firstAdd.lines, two.concat(R.normalizeRows([row('2026-12-02', 7, '')], '2026-12'))).added, 1, 'an overlapping file adds only new lines');
assert.equal(R.shiftMonth('2026-12', 1), '2027-01'); assert.equal(R.shiftMonth('2027-01', -1), '2026-12');
assert.deepEqual([R.monthRange('2026-12').startAt, R.monthRange('2026-12').endAt], [Date.parse('2026-11-30T16:00:00Z'), Date.parse('2026-12-31T16:00:00Z') - 1], 'Manila month');
assert.equal(R.bankingDays('2026-12-04', '2026-12-09'), 3, 'weekends do not count'); assert.equal(R.isLate({date: '2026-12-04', type: 'cash_deposit'}, '2026-12-10'), true);
assert.equal(R.isLate({date: '2026-12-04', type: 'platform_payout_deposit'}, '2026-12-10'), false);

const L = (id, date, amount, reference = '', description = '') => ({id, date, amount, reference, description, seq: 1});
const I = (id, date, amount, extra = {}) => Object.assign({id, date, amount, reference: '', description: '', sourceType: 'x', sourceId: id, type: ''}, extra);
const kinds = (lines, items) => R.suggest(lines, items, 'bdo').map((s) => [s.kind, s.lines.join('+'), s.items.join('+')]);
assert.deepEqual(kinds([L('l1', '2026-12-05', 500, 'REF12345')], [I('a', '2026-12-05', 500), I('b', '2026-12-01', 500, {reference: 'REF-12345'})]), [['exact', 'l1', 'b']], 'the reference wins over the nearest date');
assert.deepEqual(kinds([L('l1', '2026-12-05', 500)], [I('a', '2026-12-05', 500), I('b', '2026-12-06', 500)]), [['choose', 'l1', 'a+b']], 'two candidates are never auto-matched');
assert.deepEqual(kinds([L('l1', '2026-12-05', 500), L('l2', '2026-12-05', 500)], [I('a', '2026-12-05', 500)]).map((s) => s[0]), ['choose', 'choose'], 'one transaction, two equal lines');
assert.deepEqual(kinds([L('l1', '2026-12-05', 500, 'SAME99'), L('l2', '2026-12-20', 500, 'SAME99')], [I('a', '2026-12-05', 500, {reference: 'SAME99'})]).filter((s) => s[0] === 'exact' && s[1] === 'l2'), [], 'a shared reference proves neither line');
assert.deepEqual(kinds([L('l1', '2026-12-05', -500)], [I('a', '2026-12-05', 500)]), [], 'money out never matches money in');
assert.deepEqual(kinds([L('l1', '2026-12-20', 500)], [I('a', '2026-12-05', 500)]), [], 'outside three days needs a person');
assert.deepEqual(kinds([L('l1', '2026-12-06', 300)], [I('a', '2026-12-05', 100, {sourceType: 'order'}), I('b', '2026-12-05', 200, {sourceType: 'order'})]), [['group', 'l1', 'a+b']]);
assert.deepEqual(kinds([], [I('a', '2026-12-05', 100, {sourceId: 's'}), I('b', '2026-12-05', -100, {sourceId: 's'})]), [['pair', '', 'a+b']], 'a void pair is suggested, not exact');

assert.deepEqual(kinds([L('l1', '2026-12-05', -1500)], [I('a', '2026-12-05', -1500, {sourceId: 's', reversed: true}), I('b', '2026-12-05', 1500, {sourceId: 's', reversesId: 'a'})]), [['pair', '', 'a+b']], 'a voided posting is never offered for a real bank line');

// Random months: whatever is matched, the proof difference always equals what the lists cannot explain.
let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
for (let round = 0; round < 200; round++) {
  const lines = {}, items = {}, opening = rnd(100000); let bankTotal = 0, bookTotal = 0;
  for (let i = 0; i < 12; i++) { const amount = (rnd(9000) + 1) * (rnd(2) ? 1 : -1); if (rnd(4)) { lines[`l${i}`] = {date: '2026-12-05', amount, seq: i}; bankTotal += amount; } if (rnd(4)) { items[`i${i}`] = {id: `i${i}`, date: '2026-12-05', amount}; bookTotal += amount; } }
  const matches = {}; for (let i = 0; i < 12; i++) if (lines[`l${i}`] && items[`i${i}`] && rnd(2)) matches[`m${i}`] = R.buildMatch([`l${i}`], [`i${i}`], lines, items);
  const split = R.splitMatches(matches, lines, items), openLines = Object.keys(lines).filter((id) => !split.usedLines.has(id)).map((id) => lines[id]), openItems = Object.values(items).filter((item) => !split.usedItems.has(item.id));
  assert.equal(R.proof({ledger: opening + bookTotal, closing: opening + bankTotal, openItems, openLines, gap: 0}).difference, 0);
  assert.equal(R.proof({ledger: opening + bookTotal + 77, closing: opening + bankTotal, openItems, openLines, gap: 0}).difference, 77);
}

// ---------- the real function ----------
const NOW = Date.parse('2026-12-28T10:00:00+08:00'), when = (date) => Date.parse(`${date}T12:00:00+08:00`);
const bankMove = (id, date, amount, extra = {}) => Object.assign({id, type: 'manual_books_journal', sourceType: 'booksManualJournal', sourceId: id, occurredAt: when(date), postedAt: when(date), reference: id.toUpperCase(), lines: [{account: 'asset:cash_account:bdo', debit: Math.max(amount, 0), credit: Math.max(-amount, 0), label: `Move ${id}`}, {account: 'coa:3000', debit: Math.max(-amount, 0), credit: Math.max(amount, 0), label: ''}]}, extra);
const cents = (amount) => ({cashAccountCents: {bdo: Math.round(amount * 100)}});
const db = createFakeDatabase({
  admins: {owner: 'superadmin', book: {role: 'finance', name: 'Bookkeeper'}, boss: {role: 'manager'}, till: {role: 'cashier'}}, adminPerms: {book: {cashflow: true}, till: {posSell: true}},
  cfAccounts: {bdo: {name: 'BDO', type: 'bank'}, idle: {name: 'Security Bank 4538', type: 'bank'}, old: {name: 'Security Bank 4389', type: 'bank', active: false}}, books: {config: {cashAccountMap: {bdo: '1012', idle: '1013', old: '1014'}}, monthlyNet: {'2026-10': {1012: 1000}, '2026-11': {1012: 700}, '2026-12': {1012: 1500}}},
  cashFlowMonthly: {'2026-11': cents(700), '2026-12': cents(1500)}, cashFlowOpenings: {opening_bdo: {accountId: 'bdo', occurredAt: when('2026-10-01'), delta: cents(1000)}}, cashFlowIndexMeta: {complete: true},
  financialMovements: {
    opening_bdo: Object.assign(bankMove('opening_bdo', '2026-10-01', 1000), {type: 'opening_balance', sourceType: 'cashAccount', sourceId: 'bdo'}),
    nov_ok: bankMove('nov_ok', '2026-11-05', 500), nov_late: bankMove('nov_late', '2026-11-30', 200, {type: 'cash_deposit'}),
    dep: bankMove('dep', '2026-12-02', 2000), pay: bankMove('pay', '2026-12-10', -500), transit: bankMove('transit', '2026-12-27', 100), other_acct: Object.assign(bankMove('other_acct', '2026-12-03', 9), {lines: [{account: 'asset:cash_account:idle', debit: 9, credit: 0}, {account: 'coa:3000', debit: 0, credit: 9}]}),
    voided: bankMove('voided', '2026-12-12', 50, {sourceId: 'v'}), voided_rev: bankMove('voided_rev', '2026-12-12', -50, {sourceId: 'v', reversesMovementId: 'voided'}), fee: bankMove('fee_other', '2026-12-15', -100),
  },
});
const fx = loadFunctions(db, {now: NOW}).exports, val = async (p) => (await db.ref(p).get()).val();
const as = (uid) => (data) => fx.manageBankReconciliation({auth: {uid, token: {}}, data: Object.assign({month: '2026-12', accountId: 'bdo'}, data)}).then(plain);
const book = as('book'), owner = as('owner'), refuses = (promise, pattern) => assert.rejects(promise, (e) => pattern.test(e.message));
const ledgerBefore = JSON.stringify([await val('financialMovements'), await val('books')]);

await refuses(as('till')({action: 'open'}), /required permission/); await refuses(fx.manageBankReconciliation({data: {}}), /login/i);
await refuses(book({action: 'open', month: '2026-08'}), /starts with 2026-09/); await refuses(book({action: 'open', month: '2027-01'}), /not started/); await refuses(book({action: 'open', accountId: 'nope'}), /not found/);
const list = await book({action: 'list'}); assert.deepEqual(list.accounts.map((a) => [a.code, a.status, a.ledger]), [['1012', 'not_started', 320000], ['1013', 'not_started', 0]], 'inactive accounts are left out');

let d = await book({action: 'open'}); assert.equal(d.postingGap, 0); assert.deepEqual(d.items.map((i) => i.id).sort(), ['dep', 'fee', 'pay', 'transit', 'voided', 'voided_rev'], 'only this account and month');
await refuses(book({action: 'match', revision: 0, groups: [{lines: [], items: ['voided', 'voided_rev']}]}), /Upload the statement/);
const december = [row('2026-12-01', 200, '', '', 'late november deposit'), row('2026-12-03', 2000, '', 'DEP'), row('2026-12-10', '', 500, 'PAY'), row('2026-12-15', '', 100), row('2026-12-20', '', 15, '', 'Service charge')];
d = await book({action: 'upload', revision: 0, opening: 1500, closing: 3085, rows: december, fileName: 'dec.csv', columns: {date: 'Date', moneyIn: 'Money in'}});
assert.deepEqual([d.status, d.revision, d.lines.length, d.columns.date, d.notes.filter((n) => n.kind === 'gap').length], ['in_progress', 1, 5, 'Date', 0]);
await refuses(book({action: 'upload', revision: 0, opening: 1, closing: 1, rows: []}), /another window/);
d = await book({action: 'upload', revision: 1, opening: 1500, closing: 3085, rows: december}); assert.equal(d.lines.length, 5, 'uploading again adds nothing');
await refuses(book({action: 'upload', revision: 2, opening: 1500, closing: 3085, rows: december.concat(row('2026-12-05', 'x', ''))}), /Row 6/); assert.equal((await book({action: 'open'})).lines.length, 5, 'a bad file saves nothing');

assert.deepEqual((await book({action: 'opening_candidates'})).items.map((i) => i.id), ['nov_late', 'nov_ok']);
d = await book({action: 'opening_items', revision: 2, items: ['nov_late']}); assert.ok(d.items.find((i) => i.id === 'nov_late').carried);
const lineOf = (text) => d.lines.find((l) => l.description === text || l.reference === text);
await refuses(book({action: 'match', revision: 3, groups: [{lines: [lineOf('DEP').id], items: ['pay']}]}), /must be equal/);
d = await book({action: 'match', revision: 3, groups: d.suggestions.filter((s) => s.kind === 'exact')}); assert.deepEqual(d.matches.map((m) => m.items[0]).sort(), ['dep', 'fee', 'nov_late', 'pay']);
await refuses(book({action: 'match', revision: 4, groups: [{lines: [lineOf('DEP').id], items: ['dep']}]}), /already matched/);
d = await book({action: 'match', revision: 4, groups: [{items: ['voided', 'voided_rev']}]});
assert.deepEqual([d.proof.difference, d.proof.unrecordedCount, d.proof.timing, d.proof.clean], [0, 1, 10000, false], 'a bank line not in the books is never "Reconciled"');
await refuses(book({action: 'finish', revision: 5}), /note/);

// Record the charge the way the screen does: same command ID on retry, a new one only after a void.
const charge = lineOf('Service charge'); assert.match(charge.postId, /^bankrec_bdo_/); assert.equal((await book({action: 'open'})).lines.find((l) => l.id === charge.id).postId, charge.postId);
await db.ref(`financialMovements/${charge.postId}`).set(bankMove(charge.postId, '2026-12-20', -15)); await db.ref('books/monthlyNet/2026-12/1012').set(1485); await db.ref('cashFlowMonthly/2026-12').set(cents(1485));
assert.notEqual(R.nextPostId('bdo', charge.id, {[charge.postId]: {}, x: {reversesMovementId: charge.postId}}), charge.postId);
d = await book({action: 'open'}); assert.deepEqual(d.suggestions[0].items, [charge.postId]);
d = await book({action: 'match', revision: 5, groups: [{lines: [charge.id], items: [charge.postId]}]}); assert.equal(d.proof.clean, true);
await refuses(book({action: 'review'}), /Super Admin/);
d = await book({action: 'finish', revision: 6}); assert.deepEqual([d.status, d.finishedByName, d.editable], ['reconciled', 'Bookkeeper', false], 'she finishes it herself');
assert.deepEqual(Object.keys(await val('bankReconciliations/bdo/2026-12/timing')), ['transit']);
await refuses(book({action: 'unmatch', revision: 7, matchId: d.matches[0].id}), /Reopen/);

// Review and flag never change the ledger or the status.
d = await owner({action: 'review'}); assert.ok(d.review.at); await refuses(owner({action: 'flag', comment: ' '}), /Write what/);
d = await owner({action: 'flag', comment: 'Check this deposit', targetId: 'dep'}); assert.equal(d.status, 'reconciled'); assert.equal((await book({action: 'list'})).accounts[0].openFlags, 1);
d = await book({action: 'flag_done', flagId: d.flags[0].id, reply: 'Slip attached'}); assert.equal((await book({action: 'list'})).accounts[0].openFlags, 0);

// Month close: warns, names the account, and still closes.
const close = (data) => fx.manageAccountingPeriod({auth: {uid: 'boss', token: {}}, data: Object.assign({period: '2026-12', reason: 'Reviewed'}, data)}).then(plain);
assert.deepEqual((await book({action: 'close_check'})).warnings, [], 'reconciled and unused accounts give no warning');
await db.ref('financialMovements/pay/lines').set(bankMove('pay', '2026-12-10', -450).lines); await db.ref('books/monthlyNet/2026-12/1012').set(1535);
const warned = (await as('boss')({action: 'close_check'})).warnings; assert.deepEqual(warned.map((w) => [w.code, w.status]), [['1012', 'needs_recheck']], 'an amended payment is found at close');
const closed = await close({action: 'close'}); assert.deepEqual([closed.status, closed.bankWarnings.length], ['closed', 1], 'a warning never blocks the close');
assert.ok(Object.values(await val('operationalAudit')).some((a) => a.action === 'close_accounting_period' && /BDO/.test(a.unreconciledAccounts[0])), 'the audit keeps what was open'); await close({action: 'reopen'});
d = await book({action: 'open'}); assert.equal(d.status, 'needs_recheck'); assert.match(d.changes.join(' '), /PAY changed from -500\.00 .* to -450\.00/);

// Undoing the change restores the month without any extra work.
await db.ref('financialMovements/pay/lines').set(bankMove('pay', '2026-12-10', -500).lines); await db.ref('books/monthlyNet/2026-12/1012').set(1485);
assert.equal((await book({action: 'open'})).status, 'reconciled');
// Each other kind of later change is noticed: a void, a back-dated entry, a re-dated entry, an earlier-month entry.
const probe = async (path, value, pattern, ledger = 1485, ledgerPath = 'books/monthlyNet/2026-12/1012') => { const old = await val(path), oldLedger = await val(ledgerPath); await db.ref(path).set(value); await db.ref(ledgerPath).set(ledger); const seen = await book({action: 'open'}); assert.equal(seen.status, 'needs_recheck'); assert.match(seen.changes.join(' '), pattern); await db.ref(path).set(old); await db.ref(ledgerPath).set(oldLedger); assert.equal((await book({action: 'open'})).status, 'reconciled'); };
await probe('financialMovements/dep_void', bankMove('dep_void', '2026-12-02', -2000, {reversesMovementId: 'dep'}), /DEP_VOID .* was added after finishing/, -515);
await probe('financialMovements/dep/occurredAt', when('2026-12-04'), /changed from 2000\.00 on 2026-12-02 to 2000\.00 on 2026-12-04/);
await probe('financialMovements/dep/occurredAt', when('2026-11-04'), /no longer in this account and month/);
await probe('financialMovements/oct_entry', bankMove('oct_entry', '2026-10-09', 5), /earlier month/, 1005, 'books/monthlyNet/2026-10/1012');

// A payment reversed with a date in the next month leaves this month's figures alone, but is still reported.
await db.ref('financialMovements/dep/reversedByMovementId').set('dep_jan'); d = await book({action: 'open'}); assert.equal(d.status, 'needs_recheck'); assert.match(d.changes.join(' '), /DEP .*was reversed or voided after finishing/);
await db.ref('financialMovements/dep/reversedByMovementId').set(null); assert.equal((await book({action: 'open'})).status, 'reconciled');
// The account list and the Admin close both notice a change without anyone opening the account.
await db.ref('financialMovements/pay/lines').set(bankMove('pay', '2026-12-10', -450).lines); await db.ref('books/monthlyNet/2026-12/1012').set(1535);
assert.equal((await book({action: 'list'})).accounts[0].status, 'needs_recheck'); assert.equal(await val('bankReconciliationStatus/2026-12/bdo/status'), 'reconciled');
assert.equal((await close({action: 'close'})).bankWarnings[0].status, 'needs_recheck', 'closing from Admin rechecks too'); await close({action: 'reopen'});
await db.ref('financialMovements/pay/lines').set(bankMove('pay', '2026-12-10', -500).lines); await db.ref('books/monthlyNet/2026-12/1012').set(1485); await book({action: 'open'});

// Reopening keeps the finished version and frees the valid matches for editing.
await refuses(book({action: 'reopen', revision: 7}), /Write why/);
d = await book({action: 'reopen', revision: 7, reason: 'Wrong match'}); assert.deepEqual([d.status, d.matches.length, d.savedProof], ['in_progress', 6, null]);
assert.equal((await val('bankReconciliationHistory/bdo/2026-12/7')).reopenReason, 'Wrong match');
// A line removed by mistake takes only its own match with it.
d = await book({action: 'remove_line', revision: 8, lineId: d.lines.find((l) => l.reference === 'DEP').id}); assert.equal(d.matches.length, 5); assert.ok(d.notes.some((n) => n.kind === 'gap'));
d = await book({action: 'finish', revision: 9, note: 'Bank to confirm'}); assert.equal(d.status, 'finished_with_difference');
assert.equal((await book({action: 'close_check'})).warnings[0].label, 'finished with a difference');

// A kill switch exists, and reconciling never wrote to the ledger.
await db.ref('config/featureFlags/bankReconciliation').set(false); await refuses(book({action: 'list'}), /switched off/); await db.ref('config/featureFlags/bankReconciliation').set(null);
await db.ref(`financialMovements/${charge.postId}`).set(null); await db.ref('books/monthlyNet/2026-12/1012').set(1500);
assert.equal(JSON.stringify([await val('financialMovements'), await val('books')]), ledgerBefore, 'reconciling changes no movement and no journal');

// ---------- next month carries what was open ----------
const jan = createFakeDatabase({admins: {book: {role: 'finance'}}, adminPerms: {book: {cashflow: true}}, cfAccounts: {bdo: {name: 'BDO', type: 'bank'}}, books: {config: {cashAccountMap: {bdo: '1012'}}, monthlyNet: {'2026-11': {1012: 300}, '2026-12': {1012: 0}}},
  financialMovements: {a: bankMove('a', '2026-11-10', 200), b: bankMove('b', '2026-11-29', 100)}});
const fj = loadFunctions(jan, {now: NOW}).exports, go = (month) => (data) => fj.manageBankReconciliation({auth: {uid: 'book', token: {}}, data: Object.assign({month, accountId: 'bdo'}, data)}).then(plain), nov = go('2026-11'), dec = go('2026-12');
let n = await nov({action: 'upload', revision: 0, opening: 0, closing: 190, rows: [row('2026-11-10', 200, ''), row('2026-11-30', '', 10, '', 'fee')]});
n = await nov({action: 'match', revision: 1, groups: n.suggestions}); n = await nov({action: 'finish', revision: 2, note: 'Fee to record'}); assert.equal(n.status, 'finished_with_difference');
let e = await dec({action: 'upload', revision: 0, opening: 190, closing: 290, rows: [row('2026-12-01', 100, '')]});
assert.deepEqual([e.previousFinished, e.items.map((i) => [i.id, i.carried]), e.lines.filter((l) => l.carried).length], [true, [['b', true]], 1], 'open items and open bank lines carry over');
e = await dec({action: 'match', revision: 1, groups: e.suggestions.filter((s) => s.kind === 'exact')}); assert.equal(e.proof.difference, 0); e = await dec({action: 'finish', revision: 2, note: 'Fee still open'});
await nov({action: 'reopen', revision: 3, reason: 'Record the fee'}); e = await dec({action: 'open'}); assert.equal(e.status, 'needs_recheck'); assert.match(e.changes.join(' '), /month before this one was reopened/);
// While November is reopened, December's match on a carried item waits and survives other edits.
await dec({action: 'reopen', revision: 3, reason: 'Continue'}); await jan.ref('financialMovements/c').set(bankMove('c', '2026-12-09', 7)); await jan.ref('books/monthlyNet/2026-12/1012').set(7);
e = await dec({action: 'upload', revision: 4, opening: 190, closing: 297, rows: [row('2026-12-01', 100, ''), row('2026-12-09', 7, '')]}); assert.ok(e.notes.some((x) => x.kind === 'parked'));
e = await dec({action: 'match', revision: 5, groups: [{lines: [e.lines.find((l) => l.amount === 700).id], items: ['c']}]}); n = await nov({action: 'open'}); await nov({action: 'finish', revision: n.revision, note: 'Fee to record'});
e = await dec({action: 'open'}); assert.deepEqual(e.matches.flatMap((m) => m.items).sort(), ['b', 'c'], 'the carried match came back'); assert.equal(e.proof.difference, 0);
// Recorded, then voided: the bank line can never finish as reconciled on the voided posting.
await jan.ref('financialMovements/v1').set(bankMove('v1', '2026-12-15', -15)); await jan.ref('financialMovements/v1_void').set(bankMove('v1_void', '2026-12-15', 15, {reversesMovementId: 'v1'}));
e = await dec({action: 'upload', revision: 6, opening: 190, closing: 282, rows: [row('2026-12-15', '', 15)]}); const feeLine = e.lines.find((l) => l.amount === -1500).id;
assert.ok(!e.suggestions.some((x) => x.kind === 'exact' && x.lines.includes(feeLine))); e = await dec({action: 'match', revision: 7, groups: [{lines: [feeLine], items: ['v1']}]});
assert.deepEqual([e.proof.difference, e.proof.doubts, e.proof.clean], [0, 1, false]); assert.ok(e.notes.some((x) => x.kind === 'reversed'));
// An account with no transactions can still be proved from its balances.
await jan.ref('cfAccounts/quiet').set({name: 'Quiet', type: 'bank'}); await jan.ref('books/config/cashAccountMap/quiet').set('1015'); await jan.ref('books/monthlyNet/2026-11/1015').set(50);
let q = await nov({action: 'upload', accountId: 'quiet', revision: 0, opening: 50, closing: 50, rows: []}); q = await nov({action: 'finish', accountId: 'quiet', revision: 1}); assert.equal(q.status, 'reconciled');

// ---------- release wiring ----------
const rules = read('database.rules.json'); for (const node of ['bankStatements', 'bankReconciliations', 'bankReconciliationStatus', 'bankReconciliationHistory']) assert.ok(rules.includes(`"${node}": { ".read": false, ".write": false }`), `${node} is server-only`);
const manifest = JSON.parse(read('release-manifest.json')); for (const file of ['functions/lib/bank-reconciliation.js', 'assets/js/books/bank-reconciliation.mjs', 'src/functions/44d-bank-reconciliation.js']) assert.ok(manifest.authoritativeFiles.includes(file), file);
assert.ok(manifest.requiredFunctionExports.includes('manageBankReconciliation'));
assert.ok(read('src/books/app/10-application-shell.js').includes(`bank-reconciliation.mjs?v=${manifest.builds.books}`), 'the screen loads the current build');
assert.ok(read('sw.js').includes('/assets/js/books/bank-reconciliation.mjs'));
assert.ok(read('assets/js/books/live-pos.mjs').includes(`./finance-callables.mjs?v=${manifest.builds.books}"`), 'a browser must not keep an older connector file that lacks a new function');
const server = read('src/functions/44d-bank-reconciliation.js'); assert.ok(!/commitFinancial|financialMovements\/\$\{[^}]+\}\/|cfLedger|books\/journal/.test(server), 'the function never writes the ledger');
console.log('Bank reconciliation checks passed.');
