import {test, expect} from '@playwright/test';
import {createFakeDatabase} from '../helpers/fake-rtdb.mjs';
import {loadFunctions} from '../helpers/functions-sandbox.mjs';
import {installBooksFirebaseFixture} from './books-firebase-fixture.mjs';

// The real screen against the real Cloud Function on an in-memory database (Dec 2026).
const NOW = '2026-12-28T02:00:00Z', at = (date) => Date.parse(`${date}T12:00:00+08:00`);
const move = (id, date, amount, reference) => ({id, type: 'manual_books_journal', sourceType: 'booksManualJournal', sourceId: id, occurredAt: at(date), reference, lines: [{account: 'asset:cash_account:bdo', debit: Math.max(amount, 0), credit: Math.max(-amount, 0), label: `Cash deposit ${reference}`}, {account: 'coa:3000', debit: Math.max(-amount, 0), credit: Math.max(amount, 0)}]});
test.use({timezoneId: 'Pacific/Port_Moresby'});

async function open(page, role) {
  const db = createFakeDatabase({
    admins: {u: {role, name: role === 'superadmin' ? 'Danilo' : 'Bookkeeper'}}, adminPerms: {u: {cashflow: true}}, cfAccounts: {bdo: {name: 'BDO', type: 'bank'}},
    books: {config: {cashAccountMap: {bdo: '1012'}}, monthlyNet: {'2026-11': {1012: 1000}, '2026-12': {1012: 2600}}}, financialMovements: {dep1: move('dep1', '2026-12-02', 2500, 'DEP-1001'), late: move('late', '2026-12-27', 100, 'DEP-1002')},
  });
  const fx = loadFunctions(db, {now: Date.parse(NOW)}).exports, request = (data) => ({auth: {uid: 'u', token: {}}, data});
  const answer = async (work) => { try { return {ok: JSON.parse(JSON.stringify(await work()))}; } catch (error) { return {error: error.message}; } };
  await page.clock.setSystemTime(new Date(NOW));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:4173|www\.gstatic\.com)/, (route) => route.abort());
  await installBooksFirebaseFixture(page, {books: {monthlyNet: {'2026-12': {1012: 2600, 3000: -2600}}}});
  await page.exposeFunction('__testBank', (data) => answer(() => fx.manageBankReconciliation(request(data))));
  await page.exposeFunction('__testClose', (data) => answer(() => fx.manageAccountingPeriod(request(data))));
  await page.exposeFunction('__testJournal', (data) => answer(async () => {
    const bank = data.lines.find((line) => line.code === '1012'), value = bank.debit - bank.credit;
    if (!(await db.ref(`financialMovements/${data.commandId}`).get()).exists()) { await db.ref(`financialMovements/${data.commandId}`).set(move(data.commandId, data.date, value, data.ref)); await db.ref('books/monthlyNet/2026-12/1012').set(2600 + value); }
    return {movementId: data.commandId};
  }));
  await page.goto('/books.html', {waitUntil: 'domcontentloaded'});
  await expect.poll(() => page.evaluate(() => window.__booksUser || '')).toBe('owner@example.test');
  await page.evaluate(() => { const use = (fn) => (data) => fn(data).then((r) => { if (r.error) throw new Error(r.error); return r.ok; }); window.__bankReconciliation = use(window.__testBank); window.__financeCmd = use(window.__testJournal); window.__manageAccountingPeriod = use(window.__testClose); window.App.go('bankrec'); });
  await expect(page.locator('#bankRecScreen')).toContainText('BDO');
  return db;
}
const CSV = 'Account,1012\nPosting Date,Particulars,Ref No,Withdrawals,Deposits\n03/12/2026,OTC DEPOSIT,DEP-1001,,"2,500.00"\n20/12/2026,SERVICE CHARGE,,15.00,\n';

test('upload, match, record a charge, finish and review', async ({page}, info) => {
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  const db = await open(page, 'superadmin'), screen = page.locator('#bankRecScreen');
  await screen.getByRole('button', {name: 'Open'}).click();
  await screen.locator('#brOpening').fill('1,000.00'); await screen.locator('#brClosing').fill('3485');
  await screen.locator('#brFile').setInputFiles({name: 'dec.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV)});
  await expect(screen).toContainText('from 3 Dec 2026 to 20 Dec 2026'.replace(/(\d+) (\w+) (\d+)/g, '$2 $1, $3'));
  await expect(screen.locator('#brOpening')).toHaveValue('1,000.00');
  // Live figures redraw Finance Books every few seconds; the typed balance and the chosen file must survive.
  await page.evaluate(() => window.App.render()); await expect(screen.locator('#brClosing')).toHaveValue('3485');
  await screen.getByRole('button', {name: 'Save statement'}).click();
  await expect(screen).toContainText('2 line(s) added');
  await screen.getByRole('button', {name: 'Accept 1 exact match'}).click();
  await expect(screen).toContainText('1 bank line(s) not matched');
  await page.screenshot({path: info.outputPath('matching.png'), fullPage: true});
  page.once('dialog', (dialog) => { expect(dialog.message()).toContain('6080'); dialog.accept(); });
  await screen.getByRole('button', {name: 'Record bank charge'}).click();
  await expect(screen).toContainText('Ready to finish');
  await expect(screen).toContainText('₱3,485.00');
  await screen.getByRole('button', {name: 'Finish: reconciled'}).click();
  await expect(screen.locator('.page-head')).toContainText('Reconciled');
  await screen.getByRole('button', {name: 'Mark reviewed'}).click(); await expect(screen.locator('.page-head')).toContainText('reviewed by Danilo');
  await page.screenshot({path: info.outputPath('finished.png'), fullPage: true});
  expect(Object.keys((await db.ref('bankReconciliations/bdo/2026-12/timing').get()).val())).toEqual(['late']);
  expect(errors).toEqual([]);
});

test('closing the month warns and lets the manager continue', async ({page}) => {
  const db = await open(page, 'superadmin'), seen = [];
  page.on('dialog', (dialog) => { seen.push(dialog.message()); dialog.accept(dialog.type() === 'prompt' ? 'Reviewed' : undefined); });
  await page.evaluate(() => window.App.go('settings')); await page.locator('#bookPeriodMonth').fill('2026-12'); await page.locator('#bookPeriodMonth').dispatchEvent('change');
  await page.getByRole('button', {name: 'Close selected month'}).click();
  await expect.poll(async () => (await db.ref('accountingPeriods/2026-12/status').get()).val()).toBe('closed');
  // The page still shows its confirmation after the server has closed the month; wait for it before the test ends.
  await expect.poll(() => seen.some((text) => /is now closed/.test(text))).toBe(true);
  expect(seen.some((text) => /1012 BDO: not started/.test(text) && /Close the month anyway/.test(text))).toBe(true);
});

test('a bookkeeper without a manager role is told how to record a charge', async ({page}) => {
  await open(page, 'finance'); const screen = page.locator('#bankRecScreen');
  await screen.getByRole('button', {name: 'Open'}).click();
  await screen.locator('#brOpening').fill('1000'); await screen.locator('#brClosing').fill('3485');
  await screen.locator('#brFile').setInputFiles({name: 'dec.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV)});
  await screen.getByRole('button', {name: 'Save statement'}).click();
  await expect(screen).toContainText('needs a manager'); await expect(screen.getByRole('button', {name: 'Record bank charge'})).toHaveCount(0); await expect(screen.getByRole('button', {name: 'Flag month'})).toHaveCount(0);
});

test('a bad file is refused with its row number and nothing is saved', async ({page}) => {
  const db = await open(page, 'finance'), screen = page.locator('#bankRecScreen');
  await screen.getByRole('button', {name: 'Open'}).click();
  await screen.locator('#brOpening').fill('0'); await screen.locator('#brClosing').fill('0');
  await screen.locator('#brFile').setInputFiles({name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('Date,Details,Amount\n2026-12-01,<img src=x onerror=alert(1)>,100\n2026-12-02,Total,abc\n')});
  await expect(screen).toContainText('Row 3: the amount could not be read'); await screen.getByRole('button', {name: 'Save statement'}).click();
  await expect(screen).toContainText('Correct the rows shown'); expect((await db.ref('bankStatements').get()).val()).toBeNull(); await expect(screen.locator('img')).toHaveCount(0);
});
