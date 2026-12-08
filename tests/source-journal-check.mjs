import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const calls=[],data={
 '/pettyCashVouchers/v1':{voucherNo:'PV-1'},
 '/purchaseInvoices/p1':{documentNo:'PUR-1',payableId:'ap1'},
 '/payables/ap1':{purchaseInvoiceId:'p1',settlements:{batchline:{batchId:'batch1',amount:30}}},
 '/financialMovements/batch1':{sourceType:'payableBatch',sourceId:'batch1',type:'payable_paid_batch',lines:[{account:'liability:payable:ap1',debit:30}]},
 '/books/journal/batch1':{date:'2026-12-05',lines:[{code:'6000',debit:30},{code:'1010',credit:30}]},
 '/books/journal/m2':{date:'2026-12-05',lines:[{code:'6000',debit:20},{code:'1010',credit:20}]},
 '/pettyCashVouchers/v2':{sourceJournalId:'orig',conversionMovementId:'conv'},
 '/pettyCashVouchers/v3':{sourceJournalId:'orig',conversionMovementId:'wrong'},
 '/pettyCashVouchers/v4':{conversionMovementId:'journal_adoption'},
 '/suspenseAdvanceConversions/orig':{voucherId:'v2',movementId:'conv'},
 '/financialMovements/conv':{voucherId:'v2',sourceId:'orig'},
 '/books/journal/orig':{lines:[{code:'1010',credit:25}]}, '/books/journal/conv':{lines:[{code:'6000',debit:25}]},
 '/booksChart/6000':{name:'Salaries'}, '/booksChart/1010':{name:'Bank'},
 '/books/journal/m1':{date:'2026-12-05',lines:[{code:'6000',debit:100},{code:'1010',credit:100}]},
};
const sources={v1:{m1:{sourceType:'pettyVoucher'},other:{sourceType:'purchaseInvoice'}},p1:{missing:{sourceType:'purchaseInvoice'}},ap1:{m2:{sourceType:'payable'}}};
const db={ref(path){return {get:async()=>({exists:()=>!!data[path],val:()=>data[path]}),orderByChild(field){assert.equal(field,'sourceId');return {equalTo(id){return {limitToFirst(limit){calls.push({id,limit});const values=sources[id]||{};return {get:async()=>({numChildren:()=>Object.keys(values).length,forEach(fn){for(const [key,value] of Object.entries(values))fn({key,val:()=>value});}})};}};}};}};}};
const exports={};let allowed=true;
const context={exports,onCall:(_opts,fn)=>fn,ORDER_REGION:'test',ENFORCE_APP_CHECK:false,getDatabase:()=>db,requirePortalPermission:async(_db,_request,permissions)=>{if(!allowed)throw Error('denied');calls.push(permissions[0]);},financeKey:(id)=>{if(!/^[a-z0-9]+$/.test(id))throw Error('invalid');return id;},HttpsError:class extends Error{},Promise,String,Number,Array};
vm.runInNewContext(fs.readFileSync('src/functions/43m-source-journal.js','utf8'),context);
const voucher=await exports.getSourceJournal({data:{type:'voucher',id:'v1'}});
assert.equal(voucher.entries.length,1);assert.equal(voucher.entries[0].lines[0].name,'Salaries');assert.equal(voucher.entries[0].lines[1].credit,100);
assert.equal(calls[0],'petty');assert.equal(calls[1].limit,101);
const purchase=await exports.getSourceJournal({data:{type:'purchase',id:'p1'}});assert.equal(purchase.missing,1);assert.equal(purchase.entries.find(x=>x.id==='m2').id,'m2');assert.equal(purchase.entries.find(x=>x.id==='batch1').batch,true);
const converted=await exports.getSourceJournal({data:{type:'voucher',id:'v2'}});assert.deepEqual(Array.from(converted.entries,x=>x.id),['orig','conv']);
assert.equal((await exports.getSourceJournal({data:{type:'voucher',id:'v3'}})).incomplete,true);
assert.equal((await exports.getSourceJournal({data:{type:'voucher',id:'v4'}})).incomplete,true);
allowed=false;await assert.rejects(exports.getSourceJournal({data:{type:'voucher',id:'v1'}}),/denied/);
console.log('PASS: source journal validates access, bounds reads, returns posted account lines and reports missing entries.');

