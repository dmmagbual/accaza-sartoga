import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const source=fs.readFileSync(path.join(process.cwd(),'assets','js','admin','sales-history.js'),'utf8');
const callbacks={},loadCalls=[];
let summaryCalls=0;
let moduleHandler=null,styleAdded=false,visibleSale=null;
const root={innerHTML:''},excelButton={};
let workbookRows,downloadName;
const hub={
  historyStatus(pathName){return{hasOlder:pathName==='archivedOrders',loading:false,error:null};},
  async loadOlder(pathName){loadCalls.push(pathName);return{loaded:0,hasOlder:false};}
};
const accaza={
  hub,
  async readHistoricalSalesRollup(){summaryCalls++;return{ready:true,schemaVersion:2,months:{}};},
  summarizeHistoricalSales(){return{orders:0,gross:0,discount:0,refund:0,net:0};},
  addLiveSales(summary){return summary;},
  subscribe(pathName,callback){callbacks[pathName]=callback;return function(){};}
};
const sessionValues=new Map();
const document={
  head:{appendChild(){styleAdded=true;}},
  createElement(){return{id:'',textContent:'',style:{}};},
  getElementById(id){if(id==='shExcel')return excelButton;if(id==='salesHistoryRoot')return root;if(id==='salesHistoryStyle'&&styleAdded)return{};return null;}
};
const window={
  __accaza:accaza,
  XLSX:{
    utils:{
      aoa_to_sheet(rows){workbookRows=rows;return {'!ref':'A1:J2'};},
      book_new(){return {};},book_append_sheet(){}
    },
    writeFile(_book,name){downloadName=name;}
  },
  sessionStorage:{getItem:key=>sessionValues.get(key)||null,setItem:(key,value)=>sessionValues.set(key,value),removeItem:key=>sessionValues.delete(key)},
  __accazaRegisterModule(name,handler){if(name==='saleshistory')moduleHandler=handler;},
  addEventListener(){},
  AccazaSales:{stamp(order){return order.timestamp||0;},qualifies(){return true;},amounts(){return{gross:0,discount:0,refund:0,net:0};}},
  AccazaSaleDetails:{link(id,label){return `<button data-sale-details="${id}">${label}</button>`;},bind(_root,getOrder){visibleSale=getOrder('POS-SHIFT');}},
  AccazaReportPeriod:{get(){return{period:'month'};}}
};
const sandbox={window,document,console,setTimeout,clearTimeout,Blob:function(){},URL:{createObjectURL(){return'';},revokeObjectURL(){}},Date,Object,Array,String,Number,Math,Promise,CustomEvent:function(){}};
vm.runInNewContext(source,sandbox,{filename:'sales-history.js'});
if(typeof moduleHandler!=='function')throw new Error('Sales History module did not register.');
moduleHandler('saleshistory');
for(const pathName of ['orders','archivedOrders','financialMovements']){
  if(typeof callbacks[pathName]!=='function')throw new Error(`Missing ${pathName} subscription.`);
  callbacks[pathName]({val(){return{};}});
}
await new Promise(resolve=>setTimeout(resolve,350));
if(loadCalls.length)throw new Error('Sales History downloaded older pages automatically instead of preserving the selected reporting boundary.');
if(summaryCalls!==1)throw new Error('Sales History must read one compact selected-period summary, not detail pages.');
moduleHandler('saleshistory');await new Promise(resolve=>setTimeout(resolve,0));
if(summaryCalls!==1)throw new Error('Revisiting Sales History must reuse its selected-period compact summary.');
if(!root.innerHTML.includes('Authoritative sales register'))throw new Error('Sales History did not render the selected reporting period after its bounded feeds loaded.');
if(!root.innerHTML.includes('Load 100 older sales'))throw new Error('Sales History must expose manual bounded paging when more records exist.');
if(!root.innerHTML.includes('Selected-period totals are compact and saved for this tab'))throw new Error('Sales History must disclose cached compact totals separately from paged rows.');
for(const marker of ['Updates paused — showing saved Sales History','The saved rows stay visible','New, corrected, refunded, or deleted sales are applied by exact order ID'])if(!source.includes(marker))throw new Error('Sales History saved-data behavior missing: '+marker);
callbacks.archivedOrders({val(){return{'POS-SHIFT':{timestamp:Date.now(),shiftId:'SH-ARCHIVED'}};}});
if(!root.innerHTML.includes('data-sale-details="POS-SHIFT"')||visibleSale?.id!=='POS-SHIFT'||visibleSale.shiftId!=='SH-ARCHIVED')throw new Error('The Sales History reference must open the existing dialog with the exact archived sale and shift link.');
window.AccazaAdminPeriods={get(){return {from:'2026-12-01',to:'2026-12-31'};}};
excelButton.onclick();
if(!root.innerHTML.includes('Download loaded sales (Excel)')||downloadName!=='accaza-sales-history-2026-12-01-to-2026-12-31-loaded.xlsx')throw new Error('Missing dated Excel download.');
if(workbookRows.length!==2||workbookRows[1][1]!=='POS-SHIFT'||workbookRows[1][9]!==0||loadCalls.length)throw new Error('Excel must use loaded sales and numeric amounts without fetching older records.');
console.log('PASS: Sales History reuses one compact selected-period total and renders bounded detail feeds without automatic historical downloads.');
