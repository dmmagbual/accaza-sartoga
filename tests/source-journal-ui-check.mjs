import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const code=fs.readFileSync('assets/js/admin/source-journal.js','utf8');
const loader=fs.readFileSync('assets/js/admin/module-loader.js','utf8');
const voucher=fs.readFileSync('src/admin/register/40-revolving-fund.js','utf8');
const purchase=fs.readFileSync('src/admin/pos/11h-purchase-workspace.js','utf8');
const actions=fs.readFileSync('src/admin/pos/20-purchasing.js','utf8');
assert.ok(loader.includes("sourcejournal:'source-journal.js'") && loader.includes("load('sourcejournal')"));
assert.ok(voucher.includes('data-voucher-journal') && voucher.includes("showSourceJournal('voucher'"));
assert.ok(purchase.includes('data-purchase-journal') && actions.includes("showSourceJournal('purchase'"));

let dialog,reply,requests=[],focuses=0;
function createDialog(){
  const content={innerHTML:'',textContent:''},closeButton={};
  return {innerHTML:'',style:{},content,closeButton,removed:false,
    setAttribute(){},querySelector(selector){return selector==='[data-journal-content]'?content:closeButton;},
    addEventListener(type,handler){this.closeHandler=handler;},showModal(){},close(){this.closeHandler();},remove(){this.removed=true;}};
}
const window={__accazaAuthz:{uid:'staff-1'},__accaza:{getSourceJournal(payload){requests.push(payload);return reply(payload);}}};
const document={body:{appendChild(node){dialog=node;}},createElement(){return createDialog();}};
vm.runInNewContext(code,{window,document,Promise,Number,String,Array});
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
let resolve;
reply=()=>new Promise(done=>{resolve=done;});
window.__showSourceJournal('voucher','v1','PV <1>',{isConnected:true,focus(){focuses++;}});
assert.match(dialog.innerHTML,/PV &lt;1&gt;/);
assert.match(dialog.innerHTML,/Loading journal entries/);
await tick();
resolve({data:{entries:[{date:'2026-12-01',ref:'PV-1',memo:'<unsafe>',lines:[{code:'6000',name:'Salaries',debit:45,credit:0}]}],missing:1,truncated:true}});
await tick();
assert.match(dialog.content.innerHTML,/6000 · Salaries/);
assert.match(dialog.content.innerHTML,/45.00/);
assert.match(dialog.content.innerHTML,/&lt;unsafe&gt;/);
assert.match(dialog.content.innerHTML,/1 linked posting/);
assert.match(dialog.content.innerHTML,/Additional linked entries/);
assert.equal(requests[0].id,'v1');
dialog.closeButton.onclick();
assert.equal(focuses,1);
reply=()=>Promise.reject(new Error('Access denied'));
window.__showSourceJournal('purchase','p1','PUR-1',null);
await tick();
assert.match(dialog.content.textContent,/Access denied/);
reply=()=>Promise.resolve({data:{entries:[],missing:0}});
window.__showSourceJournal('purchase','p2','PUR-2',null);
await tick();
assert.match(dialog.content.innerHTML,/No posted journal entries found/);
let finish;
reply=()=>new Promise(done=>{finish=done;});
window.__showSourceJournal('voucher','v2','PV-2',null);
await tick();
const closed=dialog;closed.close();
finish({data:{entries:[{memo:'secret',lines:[]}]}});
await tick();
assert.equal(closed.content.innerHTML,'');
reply=()=>new Promise(done=>{finish=done;});
window.__showSourceJournal('voucher','v3','PV-3',null);
await tick();
const signedOut=dialog;window.__accazaAuthz=null;
finish({data:{entries:[{memo:'private',lines:[]}]}});
await tick();
assert.equal(signedOut.removed,true);
assert.equal(signedOut.content.innerHTML,'');
console.log('PASS: journal entry points, loading, escaping, error, empty, truncation and closed-dialog safety.');
