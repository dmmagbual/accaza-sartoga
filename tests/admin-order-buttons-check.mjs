// 26 Dec 2026: Void, Refund and Verify on the Orders screen did nothing, because the module that holds
// them loads only with other tabs. Every always-loaded Admin file must load a module before it calls it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';

// 1. No silent button: `if(window.x)window.x()` where x exists only in a module loaded on demand.
{
  const base = 'assets/js/admin/', read = (file) => fs.readFileSync(file, 'utf8'), loader = read(`${base}module-loader.js`);
  const lazy = [...loader.slice(0, loader.indexOf('var routes')).matchAll(/'([^']+\.js)'/g)].map((m) => path.posix.normalize(base + m[1]));
  const defined = (text) => [...text.matchAll(/window\.(\w+)\s*=(?!=)/g)].map((m) => m[1]);
  const lazyNames = new Set(lazy.flatMap((file) => defined(read(file)))), eager = fs.readdirSync(base).map((file) => base + file).filter((file) => /\.m?js$/.test(file) && !lazy.includes(file));
  eager.forEach((file) => defined(read(file)).forEach((name) => lazyNames.delete(name)));
  // Closing something that was never opened, or falling back to the Orders tab, is not a dead button.
  const allowed = new Set(['__accazaPayablesDeactivate', '__closeSourceJournal', '__openPosOnlineOrders']);
  const silent = eager.flatMap((file) => [...read(file).matchAll(/if\(window\.(\w+)\)\s*\{?\s*window\.\1\(/g)].filter((m) => lazyNames.has(m[1]) && !allowed.has(m[1])).map((m) => `${file}: ${m[1]}`));
  assert.deepEqual(silent, [], 'a button calls an on-demand module without loading it');
  assert.ok(eager.some((file) => defined(read(file)).includes('accazaToast')), 'Admin must define its own confirmation messages');
  assert.ok(!read(`${base}pos.js`).includes('Packages module still loading'), 'Add Package / Promo must load its module');
}
// 2. A platform order inside a settled payout cannot be voided until the payout is reversed.
{
  const NOW = Date.parse('2026-12-26T22:00:00+08:00'), SOLD = Date.parse('2026-12-26T02:44:00+08:00'), require = createRequire(import.meta.url), {createHash} = require('node:crypto'), safety = require('../functions/lib/write-safety.js');
  const writeSafety = {...safety, safeAtomicUpdate: (database, writes) => safety.safeAtomicUpdate(database, structuredClone(writes))};
  const order = (id, channel, extra) => ({id, source: 'pos', channel, status: 'Completed', payment: channel, shiftId: 'SH-1', subtotal: 763, total: 763, commission: 0, netPlatform: 763, completedAt: SOLD, timestamp: SOLD, ...extra});
  const db = createFakeDatabase({admins: {sa: 'superadmin'}, cfAccounts: {}, orders: {
    REFUND: order('REFUND', 'grabfood', {settlementStatus: 'unsettled'}), OPEN: order('OPEN', 'grabfood', {settlementStatus: 'unsettled'}), NEW: order('NEW', 'foodpanda', {}), BACK: order('BACK', 'grabfood', {settlementStatus: 'unsettled', payoutId: ''}),
    PAID: order('PAID', 'grabfood', {settlementStatus: 'settled', payoutId: 'P1'}), LINKED: order('LINKED', 'foodpanda', {payoutId: 'P2'})}});
  const {exports: fx} = loadFunctions(db, {now: NOW, libOverrides: {'./lib/write-safety': writeSafety}}), read = async (key) => (await db.ref(key).get()).val();
  const doVoid = async (id) => {
    const reason = 'Entered by mistake', changeHash = createHash('sha256').update(JSON.stringify(['reversal-date:v1', 'void', id, '2026-12-26', '763.00', reason])).digest('hex');
    await db.ref(`financialApprovals/AP${id}`).set({action: 'void', sourceId: id, amount: 763, approvedBy: 'sa', approvedRole: 'superadmin', expiresAt: NOW + 6e5, changeHash});
    return fx.processOrderAdjustment({auth: {uid: 'sa', token: {}}, data: {action: 'void', orderId: id, accountingDate: '2026-12-26', reason, approvalId: `AP${id}`}});
  };
  const doRefund = async (id) => {
    await db.ref(`financialApprovals/RF${id}`).set({action: 'refund', sourceId: id, amount: 100, approvedBy: 'sa', approvedRole: 'superadmin', expiresAt: NOW + 6e5});
    return fx.processOrderAdjustment({auth: {uid: 'sa', token: {}}, data: {action: 'refund', orderId: id, amount: 100, reason: 'Wrong item', approvalId: `RF${id}`}});
  };
  for (const id of ['PAID', 'LINKED']) {
    await assert.rejects(doVoid(id), /already in a settled payout/);
    assert.equal((await read(`orders/${id}`)).voided, undefined); assert.equal(await read(`financialMovements/void_${id}`), null); assert.equal((await read(`financialApprovals/AP${id}`)).usedAt, undefined, 'the approval is not spent');
    await assert.rejects(doRefund(id), /settled payout.*then refund the order/);
    assert.equal((await read(`orders/${id}`)).refundAmount, undefined); assert.equal(await read(`financialMovements/refund_${id}_10000`), null); assert.equal((await read(`financialApprovals/RF${id}`)).usedAt, undefined, 'the refund approval is not spent');
  }
  await doRefund('REFUND'); assert.equal((await read('orders/REFUND')).refundAmount, 100, 'an unsettled platform order can still be refunded');
  assert.equal((await read('financialMovements/refund_REFUND_10000')).lines.find((l) => l.account === 'asset:platform_receivable:grabfood').credit, 100);
  for (const id of ['OPEN', 'NEW', 'BACK']) {
    await doVoid(id); const lines = Object.values(await read('financialMovements')).filter((m) => m.sourceId === id).flatMap((m) => m.lines), net = {};
    lines.forEach((l) => {net[l.account] = Math.round(((net[l.account] || 0) + Number(l.debit || 0) - Number(l.credit || 0)) * 100) / 100;});
    assert.ok(Object.values(net).every((value) => value === 0), `${id} nets to zero: ${JSON.stringify(net)}`); assert.equal((await read(`orders/${id}`)).voided, true);
    await assert.rejects(doVoid(id), /already voided/);
  }
}
console.log('PASS: Admin buttons load their module first, and settled platform orders cannot be voided or refunded.');
