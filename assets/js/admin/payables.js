(function(){
'use strict';
var root,mode='open',cursor=null,rows=[],generation=0,lastHasMore=false;
function byId(id){return document.getElementById(id);}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
const currency=new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'});
function money(n){return currency.format(Number(n)||0);}
function allowed(){return window.__canAccessPayables&&window.__canAccessPayables();}
function today(){return window.AccazaDate.key();}
function api(){return window.__accaza;}
function deactivate(){generation++;if(root)root.innerHTML='';rows=[];}
window.__accazaPayablesDeactivate=deactivate;
function fail(e){if(root)root.innerHTML='<p>Could not load payables. '+esc(e.message||e)+'</p><button id="apRetry">Retry</button>';var b=byId('apRetry');if(b)b.onclick=function(){load(false);};}
async function load(more){
 if(!allowed())return;
 var request=++generation,a=api();root.innerHTML='<p>Loading payables…</p>';
 try{
  var status=mode==='legacy'?null:mode;
  var constraints=[a.orderByChild('status'),a.startAt(status),a.endAt(status,more?cursor:undefined),a.limitToLast(more?52:51)];
  var snap=await a.get(a.query(a.ref(a.db,'payables'),...constraints));
  if(request!==generation||!allowed())return;
  var page=[];snap.forEach(function(child){if(!more||child.key!==cursor)page.push(Object.assign({id:child.key},child.val()));});
  var hasMore=page.length>50;if(hasMore)page.shift();
  cursor=page.length?page[0].id:null;rows=more?rows.concat(page.reverse()):page.reverse();render(hasMore);
 }catch(e){if(request===generation)fail(e);}
}
function isRefund(bill){return bill.type==='customer_change_refund';}
function needsSupplierReview(bill){
 return !isRefund(bill)&&(/^(?:unknown|cannot identify|unidentified|n\/a|-)$/i.test(String(bill.party||'unknown').trim())||!String(bill.party||'').trim());
}
function remainingBalance(bill){return Number(bill.remainingAmount!=null?bill.remainingAmount:bill.amount)||0;}
function canPayBill(bill){
 return bill.status==='open'&&!bill.provisional&&!isRefund(bill)&&!needsSupplierReview(bill)&&remainingBalance(bill)>0;
}
function canCloseRefund(bill){
 return bill.status==='open'&&isRefund(bill)&&bill.sourceType==='discrepancy'&&remainingBalance(bill)>0&&['owner','superadmin','admin','manager'].includes((window.__accazaAuthz||{}).role);
}
function billReference(bill){
 return window.AccazaRef?window.AccazaRef.bill(bill):bill.documentNo||bill.ref||'Reference unavailable';
}
function modeButton(id,label,value){
 var selected=value===mode;
 return '<button type="button" id="'+id+'" class="pz-btn'+(selected?'':' sec')+'" aria-pressed="'+selected+'">'+label+'</button>';
}
function billActions(bill){
 var review=needsSupplierReview(bill);
 return (canPayBill(bill)?'<button type="button" class="pz-btn" data-ap-pay>Pay bill</button> ':'')+(canCloseRefund(bill)?'<button type="button" class="pz-btn" data-ap-over>Close to 6110</button> ':'')+'<button type="button" class="pz-btn sec" data-ap-detail>'+(review?'View source':'Details')+'</button>';
}
function registerRow(bill){
 var review=needsSupplierReview(bill);
 return '<tr><th scope="row"'+(review?' class="ap-review"':'')+'>'+esc(review?'Supplier needs review':(isRefund(bill)?'Customer refund · ':'')+(bill.party||'unknown'))+'</th><td>'+esc(billReference(bill))+'</td><td>'+esc(bill.due||'—')+'</td><td class="r ap-amount">'+money(remainingBalance(bill))+'</td><td class="ap-actions">'+billActions(bill)+'</td></tr>';
}
function render(hasMore){
 lastHasMore=hasMore;
 root.innerHTML='<header class="ap-heading"><h2>Supplier Bills &amp; Payables</h2><button type="button" class="pz-btn sec" id="apRefresh">Refresh</button></header>'+
  '<div class="ap-toolbar" role="group" aria-label="Filter bills">'+modeButton('apOpen','Open bills','open')+modeButton('apPaid','Paid bills','paid')+modeButton('apLegacy','Older bills','legacy')+'</div>'+
  '<div id="apList"></div>'+(hasMore?'<button type="button" class="pz-btn sec" id="apMore">Load more bills</button>':'');
 var list=byId('apList');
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

 if(rows.length){
  var wrap=document.createElement('div');wrap.className='ap-table-wrap';wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','Supplier bills');
  wrap.innerHTML='<table class="pz-tbl ap-register"><thead><tr><th scope="col">Supplier</th><th scope="col">Bill reference</th><th scope="col">Due date</th><th scope="col" class="r">Outstanding</th><th scope="col">Action</th></tr></thead><tbody>'+rows.map(registerRow).join('')+'</tbody></table>';
  wrap.querySelectorAll('tbody tr').forEach(function(tr,index){
   var bill=rows[index],pay=tr.querySelector('[data-ap-pay]');
   tr.querySelector('[data-ap-detail]').onclick=function(){detail(bill.id);};
   var over=tr.querySelector('[data-ap-over]');if(over)over.onclick=function(){closeRefund(bill);};
   if(pay)pay.onclick=function(){payBill(bill.id,remainingBalance(bill));};
  });
  list.appendChild(wrap);
 }else{
  var empty=document.createElement('p');empty.className='ap-empty';empty.textContent='No bills found.';list.appendChild(empty);
 }
 byId('apOpen').onclick=function(){mode='open';cursor=null;load(false);};
 byId('apPaid').onclick=function(){mode='paid';cursor=null;load(false);};
 byId('apLegacy').onclick=function(){mode='legacy';cursor=null;load(false);};
 byId('apRefresh').onclick=function(){cursor=null;load(false);};
 var more=byId('apMore');if(more)more.onclick=function(){load(true);};
}
async function detail(id){
 if(!allowed())return;
 var request=++generation,a=api(),actor=window.__accazaAuthz&&window.__accazaAuthz.uid,snap;
 function current(){return request===generation&&actor&&window.__accazaAuthz&&window.__accazaAuthz.uid===actor&&allowed()&&byId('tab-payables').style.display!=='none';}
 try{snap=await a.get(a.ref(a.db,'payables/'+id));}catch(e){if(current())fail(e);return;}if(!current())return;
 var bill=snap.val();if(!bill){alert('This bill is no longer available.');return;}
 var remaining=remainingBalance(bill),review=needsSupplierReview(bill);
 var settlements=Object.entries(bill.settlements||{}).sort(function(a,b){return String((b[1]||{}).date||'').localeCompare(String((a[1]||{}).date||''));});
 var sourceType=bill.openingBalance?'Supplier opening balance':bill.purchaseInvoiceId?'Purchase invoice':bill.sourceType||'Payable entry';
 function field(label,value){return '<div><dt>'+label+'</dt><dd>'+esc(value||'—')+'</dd></div>';}
 var fields=field('Bill reference',billReference(bill))+field('Source type',sourceType)+field('Bill date',bill.date)+field('Due date',bill.due)+field('Original amount',money(bill.amount))+field('Outstanding',money(remaining));
 if(review)fields+=field('Recorded supplier',bill.party);
 var refs=window.AccazaRef,purchaseId=bill.purchaseInvoiceId||(bill.sourceType==='purchaseInvoice'?bill.sourceId:'');
 var sourceId=purchaseId||bill.movementId;
 function mayReadSource(){return !purchaseId||!!(window.canOpenAdminRoute&&window.canOpenAdminRoute('purchases'));}
 if(!sourceId&&refs&&bill.sourceId){
  var reference=refs.forSource(bill.sourceType,bill.sourceId,bill);
  if(reference!==refs.sourceLabel(bill.sourceType))fields+=field('Source reference',reference);
 }
 if(bill.reason)fields+=field('Reason',bill.reason);
 var html='<button type="button" id="apBack" class="pz-btn sec">Back to bills</button><header class="ap-heading"><h2>'+esc(review?'Supplier needs review':bill.party)+'</h2>'+
  (canPayBill(bill)?'<button type="button" class="pz-btn" id="apPay">Pay bill</button>':'')+'</header>'+
  '<section class="ap-panel"><h3>Bill and source details</h3><dl class="ap-facts">'+fields+'</dl><div id="apSourceRecord" role="status"></div></section>'+
  '<section class="ap-panel"><h3>Payment history</h3><div id="apSettlements"></div></section>';
 root.innerHTML=html;byId('apBack').onclick=function(){generation++;render(lastHasMore);};
 var list=byId('apSettlements');
 if(!settlements.length)list.textContent='No payments recorded.';
 settlements.forEach(function(pair){
  var payment=pair[1]||{},el=document.createElement('div');el.className='ap-history-row';
  el.innerHTML='<span>'+esc(payment.date||'—')+'</span><strong>'+money(payment.amount)+'</strong><span>'+esc(payment.reference||'')+'</span><span>'+esc(payment.status||'')+'</span>';
  if(payment.status!=='reversed'){
   var button=document.createElement('button');button.type='button';button.className='pz-btn sec';button.textContent='Reverse payment';
   button.onclick=function(){reverse(id,pair[0],payment);};el.appendChild(button);
  }
  list.appendChild(el);
 });
 var pay=byId('apPay');if(pay)pay.onclick=function(){payBill(id,remaining);};
 if(!sourceId)return;
 var target=byId('apSourceRecord');
 if(!mayReadSource()){target.textContent='Purchases access is required to view the linked invoice.';return;}
 if(typeof sourceId!=='string'||/[.#$\/\[\]\x00-\x1F\x7F]/.test(sourceId)){target.textContent='The linked source reference is invalid.';return;}
 target.textContent='Loading linked source…';
 try{
  var path=(purchaseId?'purchaseInvoices/':'financialMovements/')+sourceId;
  var doc=(await a.get(a.ref(a.db,path))).val();
  if(!current())return;
  if(!mayReadSource()){target.textContent='Purchases access is required to view the linked invoice.';return;}
  if(!doc){target.textContent='The linked source record could not be found.';return;}
  var linked=field(purchaseId?'Purchase reference':'Journal reference',refs?(purchaseId?refs.purchase(doc):refs.movement(doc)):doc.documentNo||doc.ref);
  if(purchaseId&&doc.supplier)linked+=field('Supplier on invoice',doc.supplier);
  if(doc.description)linked+=field('Description',doc.description);
  target.innerHTML='<dl class="ap-facts">'+linked+'</dl>';
 }catch(e){
  if(current())target.textContent='Could not load the linked source. Reopen the bill to retry.';
 }
}
async function submit(payload){
 if(!allowed())throw new Error('Payables access is required.');
 var actor=window.__accazaAuthz&&window.__accazaAuthz.uid;
 if(!actor)throw new Error('Sign in before posting.');
 var prefix='accaza-ap-pending:'+actor+':';
 var key=prefix+payload.action+':'+(payload.documentId||payload.supplierId);
 function paymentBills(command){
  if(command.action==='pay_payable')return [command.documentId];
  return command.action==='pay_payable_batch'?command.allocations.map(function(row){return row.documentId;}):[];
 }
 var selected=paymentBills(payload);
 for(var i=0;selected.length&&i<sessionStorage.length;i++){
  var other=sessionStorage.key(i);if(other===key||!other.startsWith(prefix))continue;
  var previous=JSON.parse(JSON.parse(sessionStorage.getItem(other)).draft);
  if(paymentBills(previous).some(function(id){return selected.includes(id);}))throw new Error('An earlier payment for this bill is unconfirmed. Retry the original submission in Supplier Bills & Payables.');
 }
 var saved=sessionStorage.getItem(key),draft=JSON.stringify(payload),pending=saved&&JSON.parse(saved);
 if(pending&&pending.draft!==draft)throw new Error('The previous submission has no confirmation. Restore the original values and retry.');
 if(!pending){pending={id:crypto.randomUUID(),draft:draft};sessionStorage.setItem(key,JSON.stringify(pending));}
 try{
  var result=await api().postFinancialCommand(Object.assign({commandId:pending.id},payload));
  sessionStorage.removeItem(key);return result;
 }catch(error){
  var code=String(error&&error.code||'').replace(/^functions\//,'');
  if(!saved&&['invalid-argument','permission-denied','unauthenticated','failed-precondition','not-found'].includes(code))sessionStorage.removeItem(key);
  if(saved&&(selected.length||payload.action==='close_customer_payable_to_over_short')&&['failed-precondition','not-found','invalid-argument'].includes(code)){
   // Supplier settlements use the command ID as their atomic movement key.
   var a=api(),movement=await a.get(a.ref(a.db,'financialMovements/'+pending.id));
   sessionStorage.removeItem(key);
   if(movement.exists())return {duplicate:true,movementId:pending.id};
  }
  throw error;
 }
}
async function closeRefund(bill){
 try{
  await window.AccazaFormDialog.run({title:'Close to Cash Over / Short',subtitle:money(remainingBalance(bill))+' moves from Customer Refund Payable (2030) to Cash Over / Short (6110). No cash is paid out. Use this only when no customer will claim it.',submitLabel:'Close refund',fields:[{name:'date',label:'Accounting date',type:'date',required:true,value:today()},{name:'reason',label:'Reason',type:'text',required:true}]},function(v){
   return submit({action:'close_customer_payable_to_over_short',documentId:bill.id,date:v.date,reason:v.reason});
  });await load(false);
 }catch(e){if(!String(e.code||e).includes('cancelled'))alert('Could not close refund: '+(e.message||e));}
}
async function payBill(id,remaining){
 if(window.canOpenAdminRoute && window.canOpenAdminRoute('petty')){
  var opened=await window.posSwitchTab('petty',byId('tabBtnCashPayments'));
  if(opened){
   var type=byId('pvType');
   if(type){type.value='ap_settlement';type.dispatchEvent(new CustomEvent('change',{detail:{billId:id}}));}
   else await window.openCashPayableSettlement(id);
  }
  return;
 }
 return paySingleBill(id,remaining);
}
async function paySingleBill(id,remaining){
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
// The dialog lives outside the voucher register so realtime voucher updates preserve the draft.
window.openCashPayableSettlement=async function(initialId){
 var tab=byId('tab-petty'),actor=window.__accazaAuthz&&window.__accazaAuthz.uid;
 function active(){return actor&&window.__accazaAuthz&&window.__accazaAuthz.uid===actor&&allowed()&&tab&&tab.style.display!=='none'&&window.canOpenAdminRoute('petty');}
 if(!active()||byId('apPaymentDialog'))return;
 var a=api(),dialog=document.createElement('dialog');
 dialog.id='apPaymentDialog';dialog.className='pz-card';
 dialog.setAttribute('aria-labelledby','apPaymentTitle');
 dialog.innerHTML='<form><h2 id="apPaymentTitle">Payment of Accounts Payable</h2><label class="pz-lbl">Supplier<select class="pz-in" name="supplier" required></select></label><div data-bills></div><button class="pz-btn sec" type="button" data-more hidden>Load more open bills</button><p role="status"></p><div class="ap-dialog-actions"><button type="button" class="pz-btn sec" data-close>Cancel</button><button class="pz-btn" type="submit" disabled>Review payment</button></div></form>';
 document.body.appendChild(dialog);dialog.showModal();
 var form=dialog.querySelector('form'),supplier=form.elements.supplier,list=form.querySelector('[data-bills]'),status=form.querySelector('[role=status]'),more=form.querySelector('[data-more]'),review=form.querySelector('[type=submit]');
 var bills=new Map(),draft=new Map(),next=null,loading=false,preparing=false;
 dialog.onclose=function(){dialog.remove();};
 form.querySelector('[data-close]').onclick=function(){dialog.close();};
 function balance(b){return Number(b.remainingAmount!=null?b.remainingAmount:b.amount);}
 function supplierKey(b){return String(b.supplierId||b.party||'');}
 function add(id,b){if(b&&canPayBill(b))bills.set(id,b);}
 function summary(){
  var total=0,remaining=0,valid=draft.size>0&&draft.size<=20;
  draft.forEach(function(value,id){
   var due=Math.round(balance(bills.get(id))*100),cents=Math.round(Number(value)*100);
   if(!/^\d+(?:\.\d{1,2})?$/.test(value)||cents<=0||cents>due)valid=false;
   total+=cents;remaining+=due-cents;
  });
  review.disabled=!valid||preparing||loading;
  status.textContent=draft.size>20?'Choose up to 20 bills per payment.':draft.size&&!valid?'Enter a positive amount within each outstanding balance, to two decimal places.':'Total to pay '+money(total/100)+' · Selected bills after payment '+money(remaining/100);
 }
 function draw(){
  list.replaceChildren();
  bills.forEach(function(b,id){
   if(supplierKey(b)!==supplier.value)return;
   var row=document.createElement('div');
   var label=document.createElement('label'),box=document.createElement('input'),amount=document.createElement('input');
   box.type='checkbox';box.checked=draft.has(id);
   label.append(box,' '+(billReference(b)||b.purchaseInvoiceId||id)+' · '+(b.due||'No due date')+' · '+money(balance(b)));
   amount.className='pz-in';amount.type='number';amount.step='0.01';amount.min='0.01';amount.max=balance(b).toFixed(2);amount.setAttribute('aria-label','Payment for '+billReference(b));
   amount.disabled=!box.checked;amount.value=draft.get(id)||'';
   box.onchange=function(){amount.disabled=!box.checked;amount.value=box.checked?amount.max:'';if(box.checked)draft.set(id,amount.value);else draft.delete(id);summary();};
   amount.oninput=function(){draft.set(id,amount.value);summary();};row.append(label,amount);list.append(row);
  });
  summary();
 }
 function populate(selected){
  var names=new Map();bills.forEach(function(b){names.set(supplierKey(b),b.party||b.supplierId);});
  supplier.replaceChildren(new Option(names.size?'Select supplier':'No eligible bills on this page',''));
  Array.from(names).sort(function(a,b){return a[1].localeCompare(b[1]);}).forEach(function(pair){supplier.add(new Option(pair[1],pair[0]));});
  supplier.value=selected;draw();
 }
 async function page(){
  if(loading||!active())return;
  loading=true;more.disabled=true;review.disabled=true;
  try{
   var snap=await a.get(a.query(a.ref(a.db,'payables'),a.orderByChild('status'),a.startAt('open'),a.endAt('open',next||undefined),a.limitToLast(next?52:51)));
   if(!dialog.open||!active())return;
   var pageRows=[];snap.forEach(function(child){if(child.key!==next)pageRows.push(child);});
   more.hidden=pageRows.length<=50;if(!more.hidden)pageRows.shift();
   next=pageRows.length?pageRows[0].key:null;pageRows.forEach(function(child){add(child.key,child.val());});
   loading=false;populate(supplier.value);
  }catch(e){loading=false;summary();status.textContent='Could not load bills: '+(e.message||e);more.hidden=false;}
  finally{loading=false;more.disabled=false;}
 }
 more.onclick=page;supplier.onchange=function(){draft.clear();draw();};
 form.onsubmit=async function(event){
  event.preventDefault();if(preparing||loading||review.disabled||!active())return;
  var selected=supplier.value,allocations=Array.from(draft,function(pair){return {documentId:pair[0],amount:Number(pair[1])};});
  var single=allocations.length===1,first=allocations[0],total=allocations.reduce(function(sum,row){return sum+Math.round(row.amount*100);},0)/100;
  var note=supplier.selectedOptions[0].text+' · '+allocations.length+' bill(s) · '+status.textContent;
  preparing=true;form.inert=true;review.disabled=true;
  try{
   var accounts=(await a.get(a.ref(a.db,'cfAccounts'))).val()||{};
   if(!dialog.open||!active())return;
   var opts=[{value:'',label:'Select funding account'},{value:'undeposited',label:'Undeposited Collection'},{value:'owner_capital',label:'Owner capital'}];
   Object.entries(accounts).forEach(function(pair){var account=pair[1];if(account.active!==false&&account.disabled!==true&&!['register','cash_float','cash_on_hand','owner_capital','undeposited'].includes(pair[0]))opts.push({value:pair[0],label:account.name||pair[0]});});
   dialog.close();
   await window.AccazaFormDialog.run({title:'Confirm supplier payment',subtitle:note,submitLabel:'Post '+money(total),fields:[
    {name:'source',label:'Pay from',type:'select',required:true,options:opts},
    {name:'owner',label:'Owner or partner if paid personally'},
    {name:'date',label:'Payment date',type:'date',value:today(),required:true},
    {name:'ref',label:'Payment reference',required:true,maxLength:120}
   ]},function(v){
    if(!active())throw new Error('Reopen Cash Payments with Payables access.');
    if(!v.ref.trim()||!v.source||!v.date||v.date>today())throw new Error('Check the funding account, payment date and reference.');
    if(v.source==='owner_capital'&&!String(v.owner||'').trim())throw new Error('Enter the owner or partner name.');
    var payload={date:v.date,ref:v.ref.trim(),paymentSource:v.source,accountId:v.source,ownerName:v.owner||''};
    if(single)Object.assign(payload,{action:'pay_payable',documentId:first.documentId,amount:first.amount});
    else Object.assign(payload,{action:'pay_payable_batch',supplierId:selected,allocations:allocations});
    return submit(payload);
   });
   if(active())alert('Payment posted: '+money(total)+'.');
  }catch(e){if(!String(e.code||e).includes('cancelled'))alert('Could not confirm payment: '+(e.message||e));}
  finally{preparing=false;form.inert=false;summary();}
 };
 try{
  if(initialId){
   var bill=(await a.get(a.ref(a.db,'payables/'+initialId))).val();
   if(!dialog.open||!active())return;
   add(initialId,bill);if(!bills.has(initialId))throw new Error('This bill is no longer eligible for payment.');
   draft.set(initialId,balance(bill).toFixed(2));populate(supplierKey(bill));
  }
  await page();
 }catch(e){dialog.close();alert(e.message||e);}
};
async function reverse(id,paymentId,payment){
 try{
 await window.AccazaFormDialog.run({title:payment.batchId?'Reverse bill allocation':'Reverse payment',subtitle:payment.batchId?'This restores the selected payment amount to this bill’s outstanding balance.':'',submitLabel:'Reverse',fields:[{name:'date',label:'Date',type:'date',required:true,value:today()},{name:'ref',label:'Reference',type:'text',required:true,value:payment.reference||''},{name:'reason',label:'Reason',type:'textarea',required:true}]},function(v){return submit({action:payment.batchId?'reverse_payable_batch_payment':'reverse_payable_payment',documentId:id,paymentId:paymentId,date:v.date,ref:v.ref.trim(),reason:v.reason.trim()});});await detail(id);
 }catch(e){if(!String(e.code||e).includes('cancelled'))alert('Reversal failed: '+(e.message||e));}
}
window.__accazaRegisterModule('payables',function(tab){if(tab!=='payables'||!allowed())return;root=byId('adminPayablesRoot');mode='open';cursor=null;load(false);});
})();
