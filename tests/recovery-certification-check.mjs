import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const Recovery=require('../functions/lib/recovery-validation.js');

const source={maintenance:fs.readFileSync(new URL('../src/functions/60-maintenance.js',import.meta.url),'utf8'),rules:fs.readFileSync(new URL('../database.rules.json',import.meta.url),'utf8')};
const snapshot={
  inventory:{milk:{name:'Milk',stock:10,cost:5}}, inventoryBalances:{milk:{qty:10,value:50}},
  financialMovements:{purchase_one:{id:'purchase_one',sourceType:'purchase',sourceId:'invoice_one',lines:[{account:'inventory:milk',debit:50,credit:0},{account:'liability:payable:invoice_one',debit:0,credit:50}]}},
  books:{journal:{purchase_one:{id:'purchase_one',sourceType:'purchase',sourceId:'invoice_one',lines:[{code:'1210',debit:50,credit:0},{code:'2010',debit:0,credit:50}]}}},
  purchaseInvoices:{invoice_one:{id:'invoice_one',payableId:'payable_one',total:50}}, payables:{payable_one:{id:'payable_one',purchaseInvoiceId:'invoice_one',amount:50,remaining:50}},
};

const envelope=Recovery.createEnvelope(snapshot,1788105600000,new Set(['activeOrders','orderLocks']));
assert.equal(Recovery.validateEnvelope(envelope).ok,true);
const restored=JSON.parse(JSON.stringify(envelope));
assert.equal(Recovery.fingerprint(restored.data),Recovery.fingerprint(snapshot),'isolated restore changed the durable snapshot');
assert.deepEqual(restored.data,snapshot,'isolated restore did not reproduce every durable value');
const legacy={takenAt:1788105600000,version:'backup-v1',excluded:[],data:snapshot};
assert.equal(Recovery.validateEnvelope(legacy).ok,true,'historical backup-v1 files must remain recoverable');

// The record-by-record fingerprint must equal the original whole-text one, or every stored backup would read as corrupt.
const {createHash}=await import('node:crypto'),wholeText=(value)=>createHash('sha256').update(Recovery.canonicalJson(value)).digest('hex');
const shapes=[snapshot,{},[],null,0,'x',{a:{}},{a:{b:{}}},{a:[],b:[{z:1,a:2}],c:null,d:false,e:''},{10:{b:1},9:{a:2},'-1':3,'01':4,b:{20:1,3:{z:1,y:[2,{d:1,c:2}]}},a:5},{'\u00f1 "q"\\':{'\u20b1\n':'\ud83d\ude00'}},{a:undefined,b:{c:undefined,d:1}},{a:{b:undefined}}];
for(const shape of shapes) assert.equal(Recovery.fingerprint(shape),wholeText(shape),`fingerprint changed for ${JSON.stringify(shape)}`);
assert.equal(Recovery.fingerprint({b:{d:1,c:2},a:3}),Recovery.fingerprint({a:3,b:{c:2,d:1}}),'key order must not change the fingerprint');
{ let largest=0; const original=JSON.stringify,big={node:Object.fromEntries(Array.from({length:2000},(_,i)=>[`r${i}`,{note:'x'.repeat(200)}]))};
  JSON.stringify=(...args)=>{const text=original(...args); largest=Math.max(largest,text?text.length:0); return text;};
  try{Recovery.fingerprint(big);}finally{JSON.stringify=original;}
  assert.ok(largest<1000,`fingerprint built a ${largest}-character string; it must hash one record at a time`); }

const corrupt=JSON.parse(JSON.stringify(envelope)); corrupt.data.inventory.milk.stock=999;
assert.equal(Recovery.validateEnvelope(corrupt).ok,false,'corrupt backup was not rejected');
const unbalanced=Recovery.createEnvelope({...snapshot,financialMovements:{bad:{lines:[{debit:10,credit:0}]}}},1788105600000,[]);
assert.match(Recovery.validateEnvelope(unbalanced).issues.join(' '),/debits and credits differ/);

for(const node of ['financialMovements','books','inventoryBalances','systemHealth']){
  assert.match(source.rules,new RegExp(`"${node}"`),`permission review: ${node} has no explicit rule`);
}
for(const marker of ['RecoveryValidation.createEnvelope','RecoveryValidation.validateEnvelope','dataSha256','validation: "passed"']) assert.ok(source.maintenance.includes(marker),`backup safeguard missing: ${marker}`);
// 2 GiB was outgrown on 2 Dec 2026 (2076 MiB used) and that night has no backup. Neither path may drop below 4 GiB.
for(const name of ['backupDatabaseDaily = onSchedule','runDatabaseBackupNow = onCall','verifyFirebaseBackupDaily = onSchedule']){
  const options=source.maintenance.split(`exports.${name}(`)[1].split('async (')[0],memory=options.match(/memory: "(\d+)GiB"/);
  assert.ok(memory&&Number(memory[1])>=4,`${name}: the backup needs at least 4 GiB`);
  assert.match(options,/cpu: [1-9]/,`${name}: set the CPU explicitly; more memory must not silently add processors`);
}

console.log('PASS: Phase 12 backup integrity, isolated restore fidelity, balanced Finance data, and protected recovery nodes are verified.');
