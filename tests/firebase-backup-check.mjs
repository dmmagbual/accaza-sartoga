// Daily check of Firebase's own backup (30 Dec 2026). It decides whether that file can stand as the
// recovery point, so a wrong "passed" is the failure that matters most here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const FB = require('../functions/lib/firebase-backup.js'), RecoveryValidation = require('../functions/lib/recovery-validation.js');
const Health = require('../functions/lib/production-health.js'), Certification = require('../functions/lib/release-certification.js');
const HOUR = 3600000, NOON = Date.parse('2026-12-30T04:00:00Z'), NAME = '2026-12-30T02:00:10Z_accaza-sartoga-default-rtdb_data.json.gz';

// Picking the file.
assert.equal(FB.takenAt(NAME), Date.parse('2026-12-30T02:00:10Z'));
assert.equal(FB.takenAt(NAME.replace('_data', '_rules')), 0, 'the rules file is not a data backup');
assert.deepEqual(FB.prefixes(Date.parse('2027-01-01T04:00:00Z')), ['2027-01-01', '2026-12-31'], 'the listing crosses a year end');
const yesterday = '2026-12-29T02:00:10Z_accaza-sartoga-default-rtdb_data.json.gz';
assert.equal(FB.pickNewest([yesterday, NAME, 'x', null], NOON).name, NAME);
assert.equal(FB.pickNewest([yesterday], NOON), null, 'yesterday\'s file must not pass as today\'s backup');
assert.equal(FB.pickNewest(['2026-12-31T02:00:10Z_a_data.json.gz'], NOON), null, 'a future time is not trusted');
assert.equal(FB.pickNewest([], NOON), null);

// List shape: the same rule the database library applies.
const shape = (value) => FB.toLibraryShape(JSON.parse(JSON.stringify(value)));
assert.deepEqual(shape({lines: {0: {a: 1}, 1: {b: {0: 'x'}}}}), {lines: [{a: 1}, {b: ['x']}]});
assert.deepEqual(shape({x: {5: 1}}), {x: {5: 1}}, 'one high key stays an object');
assert.deepEqual(shape({x: {'01': 1, 1: 2}}), {x: {'01': 1, 1: 2}}, 'a key with a leading zero is a name, not a position');
assert.equal(JSON.stringify(shape({x: {0: 'a', 2: 'b'}})), '{"x":["a",null,"b"]}', 'gaps match the library');
assert.deepEqual(shape({x: [], y: {}, z: null, n: 0, f: false}), {x: [], y: {}, z: null, n: 0, f: false});

// Content checks. Amounts and records are synthetic.
const database = (n = 100) => {
  const many = (prefix, make) => Object.fromEntries(Array.from({length: n}, (_, i) => [`${prefix}${i}`, make(i)]));
  return {
    financialMovements: many('m', () => ({lines: {0: {account: 'a', debit: 5, credit: 0}, 1: {account: 'b', debit: 0, credit: 5}}})),
    books: {journal: many('j', () => ({lines: {0: {code: '1000', debit: 5, credit: 0}, 1: {code: '4000', debit: 0, credit: 5}}}))},
    inventoryMovements: many('i', () => ({qty: -1})), archivedOrders: many('o', () => ({total: 5})), shifts: many('s', () => ({n: 1})), purchaseInvoices: many('p', () => ({total: 1})),
  };
};
const pack = (data) => zlib.gzipSync(Buffer.from(JSON.stringify(data)));
const clean = FB.parseFile(pack(database())).data;
assert.equal(RecoveryValidation.validateSnapshot(database()).length > 0, true, 'without the list conversion every balanced entry would be reported as broken');
assert.deepEqual(FB.inspect(clean, null).issues, []);
assert.ok(FB.inspect(clean, {financialMovements: 100, shifts: 104}).ok, 'a few removed records are normal');
assert.match(FB.inspect(clean, {inventoryMovements: 1000}).issues.join(), /inventoryMovements: 100 records, down from 1000/);
{ const data = FB.parseFile(pack(database())).data; data.financialMovements.m1.lines[0].debit = 6; assert.match(FB.inspect(data, null).issues.join(), /m1: debits and credits differ/); }
{ const data = FB.parseFile(pack(database())).data; delete data.books; assert.match(FB.inspect(data, null).issues.join(), /books_journal: no records/, 'a missing ledger fails even on the first run'); }
assert.throws(() => FB.parseFile(Buffer.from('null')), /does not hold a database/);
assert.throws(() => FB.parseFile(pack(database()).subarray(0, 200)), 'a cut-off file must not parse');

// Clean-day evidence for retiring the 03:00 backup.
const at = Date.parse('2026-12-30T02:00:00Z');
assert.equal(FB.cleanDays(null, at), 1);
assert.equal(FB.cleanDays({validation: 'passed', takenAt: at - 24 * HOUR, cleanDays: 3}, at), 4);
assert.equal(FB.cleanDays({validation: 'passed', takenAt: at, cleanDays: 3}, at), 3, 'a repeated run is not another day');
assert.equal(FB.cleanDays({validation: 'passed', takenAt: at - 48 * HOUR, cleanDays: 6}, at), 1, 'a skipped day starts again');
assert.equal(FB.cleanDays({validation: 'failed', takenAt: at - 24 * HOUR, cleanDays: 0}, at), 1);

// The scheduled job itself, run from the built bundle.
const bundle = fs.readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
const body = bundle.slice(bundle.indexOf('async function checkFirebaseBackup('), bundle.indexOf('exports.verifyFirebaseBackupDaily = onSchedule('));
assert.ok(body.length > 500, 'the job is in the built bundle');
async function run({files = {[NAME]: pack(database())}, firebase = null, latest = null, listError = null}) {
  const state = {firebase, latest}, logs = [], full = [];
  const db = {ref: (path) => ({
    get: async () => ({val: () => state[path.split('/').pop()]}),
    update: async (writes) => {
      if (path) { state.firebase = Object.assign({}, state.firebase, writes); return; }
      for (const [key, value] of Object.entries(writes)) { assert.match(key, /^systemHealth\/backups\/(firebase|latest)$/, 'only the backup record may be written'); state[key.split('/').pop()] = value; }
    }})};
  const bucket = (name) => { assert.equal(name, FB.BUCKET); return {
    getFiles: async ({prefix}) => { if (listError) throw new Error(listError); return [Object.keys(files).filter((x) => x.startsWith(prefix)).map((x) => ({name: x}))]; },
    file: (x) => ({download: async (options) => { assert.equal(options.decompress, false); return [files[x]]; }})}; };
  const ctx = vm.createContext({FirebaseBackup: FB, getDatabase: () => db, getStorage: () => ({bucket}), logger: {info: (m, c) => logs.push(['info', m, c]), error: (m, c) => logs.push(['error', m, c])}, createVerifiedDatabaseBackup: async (when) => { full.push(when); }, Object, String, Error, Promise, Date});
  vm.runInContext(`${body};globalThis.check = checkFirebaseBackup;`, ctx);
  const result = await ctx.check(NOON);
  return {state, logs, full, result};
}
const ours = {validation: 'passed', version: 'backup-v2', mode: 'full', takenAt: NOON - 9 * HOUR};
{ const r = await run({latest: ours});
  assert.equal(r.state.firebase.validation, 'passed'); assert.equal(r.state.firebase.cleanDays, 1); assert.match(r.state.firebase.dataSha256, /^[a-f0-9]{64}$/);
  assert.equal(r.state.latest, ours, 'while the 03:00 backup is good its record is left alone'); assert.equal(r.full.length, 0); }
{ const r = await run({latest: {...ours, takenAt: NOON - 33 * HOUR}});
  assert.equal(r.state.latest.mode, 'firebase', 'with no backup of ours today, the good Firebase file is the recovery point'); assert.equal(r.full.length, 0, 'and nothing is downloaded');
  const operational = {generatedAt: NOON, counts: {}}, big = {...r.state.latest, bytes: 200 * 1048576};
  assert.deepEqual(Health.evaluate({backup: big, telemetry: [], operational}, NOON).alerts, [], 'it reads as a healthy backup and not as a download risk');
  assert.ok(Health.evaluate({backup: {...big, mode: 'full'}, telemetry: [], operational}, NOON).alerts.some((x) => x.id === 'backup_download_budget'), 'our own full backup keeps its size warning');
  assert.equal(Certification.evaluate({backup: big}, NOON).checks.find((x) => x.id === 'backup_integrity').status, 'passed');
  assert.equal(Certification.evaluate({backup: {...big, version: 'other'}}, NOON).checks.find((x) => x.id === 'backup_integrity').status, 'blocked'); }
for (const [label, input, reason] of [
  ['missing', {files: {[yesterday]: pack(database())}}, /no Firebase backup file from today/],
  ['no permission', {listError: 'storage.objects.list denied'}, /denied/],
  ['cut off', {files: {[NAME]: pack(database()).subarray(0, 300)}}, /./],
  ['shrunken', {firebase: {validation: 'passed', takenAt: at - 24 * HOUR, cleanDays: 6, counts: {financialMovements: 5000}}}, /down from 5000/],
]) {
  const covered = await run({...input, latest: ours});
  assert.equal(covered.state.firebase.validation, 'failed', label); assert.equal(covered.state.firebase.cleanDays, 0); assert.match(covered.state.firebase.issues.join(), reason);
  assert.ok(covered.logs.some(([level, text]) => level === 'error' && text === 'Firebase backup check failed'), `${label}: the owner alert needs an ERROR log`);
  assert.equal(covered.full.length, 0, `${label}: no second download when today's own backup is good`); assert.equal(covered.state.latest, ours);
  const alone = await run({...input, latest: null}); assert.equal(alone.full.length, 1, `${label}: our own full backup must run instead`);
  if (label === 'shrunken') assert.equal(covered.state.firebase.counts.financialMovements, 5000, 'a shrunken file must not become the next baseline');
}

// Restore tools accept both kinds of file.
const own = RecoveryValidation.createEnvelope(clean, at, ['activeOrders']);
assert.deepEqual(FB.openBackup(Buffer.from(JSON.stringify(own)), 'accaza.json'), JSON.parse(JSON.stringify(own)));
const opened = FB.openBackup(pack(database()), NAME.replace(/:/g, '_'));
assert.equal(opened.takenAt, FB.takenAt(NAME)); assert.ok(RecoveryValidation.validateEnvelope(opened, {}).ok); assert.equal(opened.integrity.dataSha256, own.integrity.dataSha256, 'both formats of the same data have one fingerprint');

console.log('PASS: Firebase backup check: file choice, list shape, balance, record counts, fallback, health status and restore formats.');
