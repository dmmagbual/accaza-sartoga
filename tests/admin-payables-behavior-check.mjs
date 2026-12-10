import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
let source=fs.readFileSync('assets/js/admin/payables.js','utf8');
source=source.replace('window.__accazaRegisterModule(\'payables\',function(tab)',"window.__test={registerRow,canPayBill,load,submit,payBill,reverse,detail,setMode(v){mode=v;cursor=null;rows=[];},setRoot(v){root=v;},state(){return {rows,cursor,lastHasMore,generation};}};window.__accazaRegisterModule('payables',function(tab)");
const start=source.indexOf('function render(hasMore){'),end=source.indexOf('async function detail(id){',start);
source=source.slice(0,start)+"function render(hasMore){lastHasMore=hasMore;}\n"+source.slice(end);
let permission=true, commands=[], rejectFirst=false, dialogValues, readHandler, serial=0;
const store=new Map(),root={innerHTML:''};
const api={db:{},ref:(_db,path)=>path,orderByChild:v=>({field:v}),startAt:v=>({start:v}),endAt:(v,key)=>({end:v,key}),limitToLast:v=>({limit:v}),query:(path,...constraints)=>({path,constraints}),get:async target=>readHandler(target),postFinancialCommand:async payload=>{commands.push(payload);if(rejectFirst){rejectFirst=false;throw Error('Response lost');}return {data:{ok:true}};}};
const window={__canAccessPayables:()=>permission,__accaza:api,__accazaAuthz:{uid:'staff'},AccazaDate:{key:()=> '2026-12-01'},__accazaRegisterModule(){},AccazaFormDialog:{async run(spec,callback){return callback(dialogValues);}}};
const context={window,document:{getElementById:id=>id==='tab-payables'?{style:{display:'block'}}:root},sessionStorage:{get length(){return store.size;},key:i=>Array.from(store.keys())[i],getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},crypto:{randomUUID:()=>String(++serial)},alert(){},console};
vm.runInNewContext(source,context);
const t=window.__test;t.setRoot(root);
const knownBill={party:'Bien & Co.',documentNo:'PUR-2026-1042',status:'open',amount:120};
assert.match(t.registerRow(knownBill),/Bien &amp; Co\./);
assert.match(t.registerRow(knownBill),/PUR-2026-1042/);
assert.match(t.registerRow(knownBill),/data-ap-pay/);
for(const party of ['unknown',' Cannot Identify ',' ',null]){
 const row=t.registerRow({...knownBill,party});
 assert.match(row,/Supplier needs review/);
 assert.match(row,/View source/);
 assert.doesNotMatch(row,/data-ap-pay/);
}
for(const change of [{status:'paid'},{provisional:true},{type:'customer_change_refund'},{remainingAmount:0}]){
 assert.equal(t.canPayBill({...knownBill,...change}),false);
}
assert.equal(t.canPayBill({...knownBill,status:null}),false);
const data=Array.from({length:65},(_,i)=>({id:String(i).padStart(3,'0'),status:'open'})).concat([{id:'old',status:null},{id:'paid',status:'paid'}]);
readHandler=async q=>{const {constraints}=q,lo=constraints.find(x=>'start'in x).start,upper=constraints.find(x=>'end'in x),limit=constraints.find(x=>'limit'in x).limit;const match=data.filter(x=>x.status===lo&&(!upper.key||x.id<=upper.key)).slice(-limit);return {forEach(fn){match.forEach(x=>fn({key:x.id,val:()=>x}));}};};
await t.load(false);assert.equal(t.state().rows.length,50);assert.equal(t.state().lastHasMore,true);await t.load(true);assert.equal(t.state().rows.length,65);assert.equal(new Set(t.state().rows.map(x=>x.id)).size,65);
t.setMode('legacy');await t.load(false);assert.equal(t.state().rows[0].id,'old');
const draft={action:'pay_payable',documentId:'bill',amount:20,ref:'R'};rejectFirst=true;await assert.rejects(t.submit(draft),/Response lost/);await assert.rejects(t.submit({...draft,amount:30}),/previous submission/);assert.equal(commands.length,1);await t.submit(draft);assert.equal(commands[1].commandId,commands[0].commandId);assert.equal(commands[1].amount,20);
const batch={action:'pay_payable_batch',supplierId:'supplier',allocations:[{documentId:'bill',amount:5},{documentId:'second',amount:4}]};
rejectFirst=true;await assert.rejects(t.submit(batch),/Response lost/);
await assert.rejects(t.submit(draft),/earlier payment/);
const originalPost=api.postFinancialCommand;
api.postFinancialCommand=async()=>{throw Object.assign(Error('Balance changed'),{code:'functions/failed-precondition'});};
readHandler=async path=>{assert.match(path,/^financialMovements\//);return {exists:()=>false};};
await assert.rejects(t.submit(batch),/Balance changed/);
assert.equal(store.size,0);
api.postFinancialCommand=originalPost;
permission=false;await assert.rejects(t.submit(draft),/access/);permission=true;
let resolveRead;readHandler=()=>new Promise(resolve=>{resolveRead=resolve;});const before=root.innerHTML;const pending=t.detail('bill');window.__accazaPayablesDeactivate();resolveRead({val:()=>({party:'secret',status:'open'})});await pending;assert.equal(root.innerHTML,'');
readHandler=async()=>({val:()=>null});
dialogValues={date:'2026-12-01',ref:'REV-1',reason:'Correction'};
await t.reverse('bill','batch_payment_bill',{batchId:'batch-1'});
assert.equal(commands.at(-1).action,'reverse_payable_batch_payment');
assert.equal(commands.at(-1).paymentId,'batch_payment_bill');
await t.reverse('bill','payment-2',{});
assert.equal(commands.at(-1).action,'reverse_payable_payment');
dialogValues={amount:'12.50',date:'2026-12-01',source:'owner_capital',owner:'Owner',ref:'PAY-1'};
readHandler=async target=>target==='cfAccounts'?{val:()=>({})}:{val:()=>null};
await t.payBill('bill',100);
assert.equal(commands.at(-1).action,'pay_payable');
assert.equal(commands.at(-1).amount,12.5);
assert.equal(commands.at(-1).paymentSource,'owner_capital');
console.log('PASS: paginated open and legacy bills, partial retry identity, edited retry guard and stale details.');

