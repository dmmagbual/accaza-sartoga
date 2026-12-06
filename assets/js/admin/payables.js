(function(){
'use strict';
var root,mode='open',cursor=null,rows=[],generation=0,lastHasMore=false;
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function money(n){return '₱'+(Number(n)||0).toFixed(2);}
function allowed(){return window.__canAccessPayables&&window.__canAccessPayables();}
function today(){return window.AccazaDate.key();}
function api(){return window.__accaza;}
function deactivate(){generation++;if(root)root.innerHTML='';rows=[];}
window.__accazaPayablesDeactivate=deactivate;
function fail(e){if(root)root.innerHTML='<p>Could not load payables. '+esc(e.message||e)+'</p><button id="apRetry">Retry</button>';var b=document.getElementById('apRetry');if(b)b.onclick=function(){load(false);};}
async function load(more){
 if(!allowed())return;
 var request=++generation,a=api();root.innerHTML='<p>Loading payables…</p>';
 try{
  var status=mode==='legacy'?null:mode;
  var constraints=[a.orderByChild('status'),a.startAt(status),a.endAt(status,cursor||undefined),a.limitToLast(more?52:51)];
  var snap=await a.get(a.query(a.ref(a.db,'payables'),...constraints));
  if(request!==generation||!allowed())return;
  var page=[];snap.forEach(function(child){if(!more||child.key!==cursor)page.push(Object.assign({id:child.key},child.val()));});
  var hasMore=page.length>50;if(hasMore)page.shift();
  cursor=page.length?page[0].id:null;rows=more?rows.concat(page.reverse()):page.reverse();render(hasMore);
 }catch(e){if(request===generation)fail(e);}
}
function render(hasMore){
 lastHasMore=hasMore;
 root.innerHTML='<h2>Supplier Bills &amp; Payables</h2><p><button id="apOpen">Open bills</button> <button id="apPaid">Paid bills</button> <button id="apLegacy">Older bills</button> <button id="apRefresh">Refresh</button></p><div id="apList"></div>'+(hasMore?'<button id="apMore">More bills</button>':'');
 var list=document.getElementById('apList');
 var uid=window.__accazaAuthz&&window.__accazaAuthz.uid;
 var prefix='accaza-ap-pending:'+uid+':';
 for(var i=0;i<sessionStorage.length;i++){
  var key=sessionStorage.key(i);
  if(!key||!key.startsWith(prefix))continue;
  try{
   var saved=JSON.parse(sessionStorage.getItem(key)),payload=JSON.parse(saved.draft);
   var pending=document.createElement('div');
   pending.className='pz-card';
   pending.textContent='Unconfirmed '+payload.action.replaceAll('_',' ')+' · '+(payload.ref||'')+' ';
   var retry=document.createElement('button');
   retry.type='button';retry.textContent='Retry original submission';
   retry.onclick=(function(draft){return function(){this.disabled=true;submit(draft).then(function(){load(false);}).catch(function(e){alert('Could not confirm submission: '+(e.message||e));load(false);});};})(payload);
   pending.appendChild(retry);list.appendChild(pending);
  }catch(e){}
 }

 rows.forEach(function(row){var el=document.createElement('div');el.className='pz-card';el.innerHTML='<strong>'+esc(row.party||'Supplier')+'</strong> · '+esc(row.ref||'')+'<br>Due '+esc(row.due||'—')+' · Outstanding '+money(row.remainingAmount!=null?row.remainingAmount:row.amount)+' <button type="button">Details</button>';el.querySelector('button').onclick=function(){detail(row.id);};list.appendChild(el);});
 if(!rows.length){var empty=document.createElement('p');empty.textContent='No bills found.';list.appendChild(empty);}
 document.getElementById('apOpen').onclick=function(){mode='open';cursor=null;load(false);};
 document.getElementById('apPaid').onclick=function(){mode='paid';cursor=null;load(false);};
 document.getElementById('apLegacy').onclick=function(){mode='legacy';cursor=null;load(false);};
 document.getElementById('apRefresh').onclick=function(){cursor=null;load(false);};
 var more=document.getElementById('apMore');if(more)more.onclick=function(){load(true);};
}
async function detail(id){
 if(!allowed())return;var request=++generation,a=api(),snap;try{snap=await a.get(a.ref(a.db,'payables/'+id));}catch(e){if(request===generation&&allowed())fail(e);return;}if(request!==generation||!allowed()||document.getElementById('tab-payables').style.display==='none')return;
 var bill=snap.val();if(!bill){alert('This bill is no longer available.');return;}
 var remaining=Number(bill.remainingAmount!=null?bill.remainingAmount:bill.amount)||0;
 var settlements=Object.entries(bill.settlements||{});
 var html='<button id="apBack">Back</button><h2>'+esc(bill.party||'Payable')+'</h2><p>'+esc(bill.ref||'')+' · Outstanding '+money(remaining)+'</p>';
 if((bill.status==='open'||!bill.status)&&!bill.provisional&&bill.type!=='customer_change_refund')html+='<button id="apPay">Pay bill</button>';
 html+='<h3>Payment history</h3><div id="apSettlements"></div>';
 root.innerHTML=html;document.getElementById('apBack').onclick=function(){render(lastHasMore);};
 var list=document.getElementById('apSettlements');
 settlements.forEach(function(pair){var s=pair[1]||{},el=document.createElement('div');el.textContent=(s.date||'')+' '+money(s.amount)+' '+(s.reference||'')+' '+(s.status||'');if(s.status!=='reversed'){var button=document.createElement('button');button.textContent='Reverse payment';button.onclick=function(){reverse(id,pair[0],s);};el.appendChild(button);}list.appendChild(el);});
 var pay=document.getElementById('apPay');if(pay)pay.onclick=function(){payBill(id,remaining);};
}
async function submit(payload){
 if(!allowed())throw new Error('Payables access is required.');
 var actor=window.__accazaAuthz&&window.__accazaAuthz.uid;
 if(!actor)throw new Error('Sign in before posting.');
 var key='accaza-ap-pending:'+actor+':'+payload.action+':'+payload.documentId;
 var saved=sessionStorage.getItem(key),draft=JSON.stringify(payload),pending=saved&&JSON.parse(saved);
 if(pending&&pending.draft!==draft)throw new Error('The previous submission has no confirmation. Restore the original values and retry.');
 if(!pending){pending={id:crypto.randomUUID(),draft:draft};sessionStorage.setItem(key,JSON.stringify(pending));}
 try{
  var result=await api().postFinancialCommand(Object.assign({commandId:pending.id},payload));
  sessionStorage.removeItem(key);return result;
 }catch(error){
  var code=String(error&&error.code||'').replace(/^functions\//,'');
  if(!saved&&['invalid-argument','permission-denied','unauthenticated','failed-precondition'].includes(code))sessionStorage.removeItem(key);
  throw error;
 }
}
async function payBill(id,remaining){
 try{
 var a=api(),snap=await a.get(a.ref(a.db,'cfAccounts'));if(!allowed())return;
 var opts=[{value:'undeposited',label:'Undeposited Collection'},{value:'owner_capital',label:'Owner capital'}];
 Object.entries(snap.val()||{}).forEach(function(pair){var x=pair[1]||{};if(x.active!==false&&x.disabled!==true)opts.push({value:pair[0],label:x.name||pair[0]});});
 await window.AccazaFormDialog.run({title:'Pay supplier bill',submitLabel:'Post payment',fields:[{name:'amount',label:'Amount',type:'number',required:true,value:remaining,step:'0.01'},{name:'date',label:'Date',type:'date',required:true,value:today()},{name:'source',label:'Pay from',type:'select',required:true,options:opts},{name:'owner',label:'Owner or partner if paid personally',type:'text'},{name:'ref',label:'Payment reference',type:'text',required:true}]},function(v){
  var amount=Number(v.amount);if(!(amount>0)||amount>remaining)throw new Error('Enter an amount within the outstanding balance.');
  if(v.source==='owner_capital'&&!String(v.owner||'').trim())throw new Error('Enter the owner or partner name.');
  return submit({action:'pay_payable',documentId:id,amount:amount,date:v.date,paymentSource:v.source,accountId:v.source,ownerName:v.owner||'',ref:v.ref.trim()});
 });await detail(id);
 }catch(e){if(!String(e.code||e).includes('cancelled'))alert('Payment failed: '+(e.message||e));}
}
async function reverse(id,paymentId,payment){
 try{
 await window.AccazaFormDialog.run({title:payment.batchId?'Reverse batch payment':'Reverse payment',subtitle:payment.batchId?'This reverses the entire batch across all included bills.':'',submitLabel:'Reverse',fields:[{name:'date',label:'Date',type:'date',required:true,value:today()},{name:'ref',label:'Reference',type:'text',required:true,value:payment.reference||''},{name:'reason',label:'Reason',type:'textarea',required:true}]},function(v){return submit({action:payment.batchId?'reverse_payable_batch_payment':'reverse_payable_payment',documentId:id,paymentId:paymentId,date:v.date,ref:v.ref.trim(),reason:v.reason.trim()});});await detail(id);
 }catch(e){if(!String(e.code||e).includes('cancelled'))alert('Reversal failed: '+(e.message||e));}
}
window.__accazaRegisterModule('payables',function(tab){if(tab!=='payables'||!allowed())return;root=document.getElementById('adminPayablesRoot');mode='open';cursor=null;load(false);});
})();
