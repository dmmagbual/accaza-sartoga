// Review electronic receipts against bank and wallet statements.
var PAY_NOT_RECEIVED_REASONS=[{value:'no_transfer_found',label:'No matching transfer in the receiving account'},{value:'fake_proof',label:'Payment proof was not genuine'},{value:'customer_left',label:'Customer left without completing payment'},{value:'other',label:'Other (describe in the note)'}];
function payVerifyIsManager(){return['owner','superadmin','admin','manager'].indexOf(String((window.__accazaAuthz||{}).role||'').toLowerCase())>=0;}
function payVerifyAge(at){var d=Math.floor((Date.now()-(Number(at)||0))/86400000);return d<=0?'today':d===1?'1 day':d+' days';}
async function payVerifyLoadOrder(id){var a=A(),live=await a.get(a.ref(a.db,'orders/'+id));if(live.exists())return Object.assign({id:id},live.val());var arch=await a.get(a.ref(a.db,'archivedOrders/'+id));return arch.exists()?Object.assign({id:id},arch.val()):null;}
// "Received into" choice, like a Xero/QuickBooks deposit: active bank/e-wallet accounts, defaulting
// to the account the payment method is mapped to.
function payVerifyAccountField(o,accounts){accounts=accounts||cashAccountsMap;var direct=directRows(o);if(direct.length!==1)return[];var postedDirect=o.paymentPostingMode==='receiving_account',ids=Object.keys(accounts||{}).filter(function(id){var x=accounts[id];return x&&x.active!==false&&String(x.type||'').toLowerCase()!=='cash';});if(!ids.length)return[];var row=directRows(o)[0]||{},method=String(row.method||'').toLowerCase(),mapped=row.receivingAccountId&&accounts[row.receivingAccountId]?row.receivingAccountId:ids.find(function(id){return(accounts[id].feedMethods||[]).some(function(m){return String(m).toLowerCase()===method;});})||'';return[{name:'receivingAccountId',label:'Received into',type:'select',value:postedDirect?'':mapped,options:[{value:'',label:postedDirect?'Use the recorded receiving account':'Mapped account for '+(row.method||'this payment')}].concat(ids.sort().map(function(id){return{value:id,label:accounts[id].name||id};}))}];}
async function payVerifyQueuePages(a){var out={},cursor='',pageSize=100;for(var page=0;page<20;page++){var base=a.ref(a.db,'paymentVerificationQueue'),target=cursor?a.query(base,a.orderByKey(),a.startAt(cursor),a.limitToFirst(pageSize+1)):a.query(base,a.orderByKey(),a.limitToFirst(pageSize+1)),snap=await a.get(target),value=snap.val()||{},keys=Object.keys(value).sort(),rawCount=keys.length;if(cursor&&keys[0]===cursor)keys.shift();keys.slice(0,pageSize).forEach(function(key){out[key]=value[key];});if(rawCount<pageSize+1||!keys.length)return out;cursor=keys[Math.min(pageSize,keys.length)-1];}throw new Error('The payment review queue exceeds the 2,000-row safety limit. Run the Finance control review before loading more.');}
// Verify: manager-only payments are validated with an approval; others take the cashier check first.
async function payVerifyRun(id,row,done,amend,expected,batch){
  var a=A(),o;try{o=await payVerifyLoadOrder(id);}catch(e){if(batch)throw e;alert('Could not load payment: '+String(e&&e.message||e));return;}if(!o){if(batch)throw new Error('Order was not found.');alert('Order '+id+' was not found.');return;}
  if(['manager_validated','confirmed'].indexOf(o.paymentStatus)>=0){try{await a.processOrderAdjustment({action:'settle_verified_payment',orderId:id});if(!batch)(window.accazaToast||function(){})('Payment verification complete.','ok');}catch(e){if(batch)throw e;alert('Could not finish: '+String(e&&e.message||e));}if(done)done();return;}
  if(['pending','cashier_verified'].indexOf(o.paymentStatus)<0){if(batch)throw new Error('Payment is no longer awaiting verification.');alert('This payment is no longer awaiting verification.');if(done)done();return;}
  var manager=o.paymentStatus==='cashier_verified'||verificationPolicyForOrder(o)==='manager_only',postedDirect=o.paymentPostingMode==='receiving_account',amount=paymentReviewAmount(o),refs=directRows(o).map(function(p){return p.ref||'';}).filter(Boolean).join(', ');
  if(batch&&!manager)throw new Error('Cashier verification is required first.');
  var choices=cashAccountsMap;
  if(amend&&payVerifyIsManager()&&!Object.keys(choices).length){
    try{choices=(await a.get(a.ref(a.db,'cfAccounts'))).val()||{};}
    catch(e){alert('Could not load receiving accounts. Please retry Amend.');return;}
    if(!Object.keys(choices).length){alert('No receiving accounts available.');return;}
  }
  if(amend&&!batch&&payCorrectionAllowed(o))return payCorrectionRun(o,choices,done);
  var cashPart=paysOf(o).filter(function(p){return String(p.method||'').toLowerCase()==='cash';}).reduce(function(sum,p){return sum+(Number(p.amount)||0);},0);
  var fields=(manager?[]:[{name:'reference',label:'Transaction reference',value:refs,required:true,maxLength:120}]).concat(manager||!postedDirect?payVerifyAccountField(o,choices):[]).concat(manager?[]:[{name:'confirmed',label:'I matched '+peso(amount)+' to the actual bank or wallet statement',type:'checkbox',required:true}]);
  if(manager&&!amend&&(!expected||!expected.accountId)){var missing=new Error(directRows(o).length>1?'This payment has multiple electronic tenders and needs a controlled correction.':'Receiving account needs review. Use Amend to select it.');if(batch)throw missing;alert(missing.message);return;}
  function submit(v){
    var payload={orderId:id,receivingAccountId:v.receivingAccountId||''};
    if(manager&&!amend&&expected&&expected.accountId)payload.expectedPayment={accountId:expected.accountId,amount:expected.amount,method:expected.method,reference:expected.reference};
    if(!manager)return a.processOrderAdjustment(Object.assign({action:'cashier_verify_payment',reference:v.reference},payload));
    var options=postedDirect&&payload.receivingAccountId?{change:{receivingAccountId:payload.receivingAccountId}}:undefined;
    return a.managerApproval('validate_payment',id,amount,'Verify e-payment against the receiving account',options).then(function(ap){return a.processOrderAdjustment(Object.assign({action:'manager_validate_payment',approvalId:ap.approvalId},payload));});
  }
  var action=manager&&!amend?submit({}):F().run({title:manager?'Manager payment validation':'Verify payment',subtitle:[id,peso(amount),o.payment,refs].filter(Boolean).join(' · ')+(cashPart>0?'\nThis verifies only the electronic part. The other '+peso(cashPart)+' was cash, checked in the drawer count. Sale total '+peso(o.total)+'.':''),submitLabel:'Verify payment',busyLabel:'Verifying…',fields:fields},submit);
  return action.then(function(r){if(r===null||r===undefined)return;var out=(r&&r.data)||r||{};if(manager&&window.__posLog)window.__posLog('manager-validate-payment',id,peso(amount));if(manager){if(!batch)(window.accazaToast||function(){})('Payment verification complete.','ok');}else alert(out.paymentStatus==='cashier_verified'?'Cashier verification recorded. Manager validation is still required.':'Payment verification complete.');if(done)done();}).catch(function(e){if(batch)throw e;if(String(e&&e.message||e).indexOf('cancel')<0)alert('Could not verify: '+String(e&&e.message||e));});
}
function payVerifyWireSelectAll(root){
  var all=root.querySelector('[data-payment-select-all]');if(!all)return;
  var boxes=Array.from(root.querySelectorAll('[data-payment-select]'));
  function update(){var checked=boxes.filter(function(box){return box.checked;}).length;all.checked=boxes.length>0&&checked===boxes.length;all.indeterminate=checked>0&&checked<boxes.length;all.disabled=boxes.length===0;}
  all.onchange=function(){boxes.forEach(function(box){box.checked=all.checked;});update();};
  boxes.forEach(function(box){box.addEventListener('change',update);});
  update();
}
var payVerifyBatchRunning=false;
async function payVerifySelected(root,done){
  if(payVerifyBatchRunning)return;
  var checked=Array.from(root.querySelectorAll('[data-payment-select]:checked'));
  if(!checked.length){alert('Select payments to validate.');return;}
  var selected=checked.map(function(box){return {id:box.getAttribute('data-payment-select'),expected:{accountId:box.getAttribute('data-account'),amount:Number(box.getAttribute('data-amount')),method:box.getAttribute('data-method'),reference:box.getAttribute('data-reference')}};});
  payVerifyBatchRunning=true;
  var controls=Array.from(root.querySelectorAll('button,input')).map(function(control){return {element:control,disabled:control.disabled};});controls.forEach(function(item){item.element.disabled=true;});
  var failures=[],completed=0;
  for(var item of selected){try{await payVerifyRun(item.id,null,null,false,item.expected,true);completed++;}catch(e){failures.push(item.id+': '+String(e&&e.message||e));}}
  try{if(done)await done();}catch(e){failures.push('Refresh: '+String(e&&e.message||e));}finally{payVerifyBatchRunning=false;controls.forEach(function(item){item.element.disabled=item.disabled;});}
  if(failures.length)alert(completed+' validated. Could not validate '+failures.length+':\n'+failures.join('\n'));
  else (window.accazaToast||function(){})('Validated '+completed+' payment'+(completed===1?'':'s')+'.','ok');
}
async function payNotReceivedRun(id,row,done){
  var a=A();if(!payVerifyIsManager()){alert('Only a manager can record a payment as not received.');return;}
  return F().run({title:'Payment not received',subtitle:id+' · '+peso(row.amount)+' awaiting verification',submitLabel:'Reverse the unpaid sale',busyLabel:'Recording…',fields:[{name:'reasonCode',label:'Why',type:'select',required:true,options:PAY_NOT_RECEIVED_REASONS},{name:'note',label:'What was checked',type:'textarea',maxLength:300,required:true,help:'For example: the account and statement date range searched.'},{name:'confirmed',label:'I confirmed the full electronic amount is missing. The sale stays on record, and revenue and tax for '+peso(row.amount)+' are reversed, and the stock cost moves to Unpaid Sales Loss.',type:'checkbox',required:true}]},function(v){
    return a.managerApproval('payment_not_received',id,Number(row.amount)||0,'Payment not received: '+v.reasonCode).then(function(ap){return a.processOrderAdjustment({action:'payment_not_received',orderId:id,approvalId:ap.approvalId,reasonCode:v.reasonCode,note:v.note});});
  }).then(function(r){if(r===null||r===undefined)return;alert('Recorded as not received. The unpaid sale was reversed in Finance Books.');if(done)done();}).catch(function(e){if(String(e&&e.message||e).indexOf('cancel')<0)alert('Could not record: '+String(e&&e.message||e));});
}
async function openPaymentVerificationQueue(){
  var locationFilter="";
  var a=A(),m=document.createElement('div');m.className='pz-mask show';m.innerHTML='<div class="pz-modal" style="max-width:760px;"><h3>Payments awaiting verification</h3><p class="pz-sub">Match open receipts against bank and wallet statements. Receiving-account balances can include receipts that still need verification.</p><div data-content>Loading…</div><button class="pz-btn sec" data-close>Close</button></div>';document.body.appendChild(m);m.querySelector('[data-close]').onclick=function(){m.remove();};var content=m.querySelector('[data-content]');
  async function load(){
    content.textContent='Loading…';
    // Explicit manager screen: bounded key pages, loaded once per modal open (never a listener).
    var q=await payVerifyQueuePages(a),rows=Object.keys(q).map(function(k){return Object.assign({orderId:k},q[k]);}).sort(function(x,y){return(x.saleAt||0)-(y.saleAt||0);});
    var locations=new Map(rows.map(function(row){return [row.registerId||'main',row.eventName?row.eventName+' · '+row.registerName:'Main café'];}));
    if(locationFilter)rows=rows.filter(function(row){return (row.registerId||'main')===locationFilter;});
    // Completed unverified sales that never reached Finance Books (before this rule): post them first.
    var unposted=[];for(var node of ['orders','archivedOrders']){var snap=await a.get(a.query(a.ref(a.db,node),a.orderByChild('paymentStatus'),a.equalTo('pending'),a.limitToLast(200)));var v=snap.val()||{};Object.keys(v).forEach(function(id){var o=v[id]||{},st=o.status==='Archived'?o.prevStatus:o.status;if(!q[id]&&!o.voided&&(st==='Completed'||st==='Received'))unposted.push(Object.assign({id:id,node:node},o));});}
    var total=rows.reduce(function(s,r){return s+(Number(r.amount)||0);},0),held=rows.reduce(function(s,r){return s+(r.postingMode==='receiving_account'?0:Number(r.amount)||0);},0),h='<p><b>'+rows.length+'</b> open · <b>'+peso(total)+'</b> awaiting verification'+(held?' · '+peso(held)+' in 1060':'')+'</p>';
    if(rows.length&&payVerifyIsManager())h+='<label><input type="checkbox" data-payment-select-all> Select all</label> <button class="pz-btn ok" data-validate-selected>Validate selected</button>';
    h+=rows.length?rows.map(function(r){var old=Date.now()-(Number(r.saleAt)||0)>=86400000;return'<div style="border-top:1px solid #eee;padding:.45rem 0;display:flex;justify-content:space-between;gap:.5rem;flex-wrap:wrap;align-items:center;"><div>'+(payVerifyIsManager()?'<input type="checkbox" aria-label="Select '+esc(r.orderId)+'" data-payment-select="'+esc(r.orderId)+'" data-account="'+esc(payVerifyQueueAccount(r))+'" data-amount="'+esc(r.amount)+'" data-method="'+esc(r.methods||'')+'" data-reference="'+esc(r.references||'')+'"> ':'')+'<b>'+esc(r.orderId)+'</b> · '+esc(locations.get(r.registerId||'main'))+' · '+peso(r.amount)+' · '+esc(r.methods||'')+(r.references?' · ref '+esc(r.references):'')+'<div style="font-size:.76rem;color:'+(old?'#b3261e':'var(--tl)')+';">'+esc(r.saleDate||'')+' · '+esc(r.customer||'')+(r.postingMode==='receiving_account'?' · '+esc((r.accountIds||[]).map(function(id){return (cashAccountsMap[id]||{}).name||(String(id).indexOf('asset:unmapped_payment:')===0?'Receiving account needed':id);}).join(', ')):' · '+esc((cashAccountsMap[payVerifyMappedAccount({method:r.methods})]||{}).name||'Receiving account needs review')+' · 1060')+(r.staff?' · '+esc(r.staff):'')+' · waiting '+payVerifyAge(r.saleAt)+'</div></div><div><button class="pz-btn ok" data-verify="'+esc(r.orderId)+'" data-account="'+esc(payVerifyQueueAccount(r))+'" data-amount="'+esc(r.amount)+'" data-method="'+esc(r.methods||'')+'" data-reference="'+esc(r.references||'')+'">Verify</button> <button class="pz-btn sec" data-amend="'+esc(r.orderId)+'">Amend</button> '+(payVerifyIsManager()?'<button class="pz-btn warn" data-unpaid="'+esc(r.orderId)+'">Not received</button>':'')+'</div></div>';}).join(''):'<p class="pz-sub">Nothing is awaiting verification.</p>';
    if(unposted.length)h+='<h4 style="margin-top:1rem;">Completed sales not yet in Finance Books ('+unposted.length+' · '+peso(unposted.reduce(function(s,o){return s+(Number(o.total)||0);},0))+')</h4><p class="pz-sub">Post the sale to Finance Books, then verify the receipt or record it as not received.</p>'+unposted.map(function(o){return'<div style="border-top:1px solid #eee;padding:.4rem 0;display:flex;justify-content:space-between;gap:.5rem;flex-wrap:wrap;"><span><b>'+esc(o.id)+'</b> · '+peso(o.total)+' · '+esc(o.payment||'')+' · '+esc(new Date(Number(o.completedAt||o.timestamp)||0).toLocaleDateString('en-PH',{timeZone:'Asia/Manila'}))+(o.node==='archivedOrders'?' · archived':'')+'</span>'+(payVerifyIsManager()?'<button class="pz-btn sec" data-post="'+esc(o.id)+'">Post to Finance Books</button>':'')+'</div>';}).join('');
    content.innerHTML='<select aria-label="Register" data-location><option value="">All registers</option>'+Array.from(locations,function(pair){return '<option value="'+esc(pair[0])+'">'+esc(pair[1])+'</option>';}).join('')+'</select>'+h;
    var filter=content.querySelector('[data-location]');
    if(filter){filter.value=locationFilter;filter.onchange=function(){locationFilter=filter.value;load();};}
    payVerifyWireSelectAll(content);
    var validateSelected=content.querySelector('[data-validate-selected]');if(validateSelected)validateSelected.onclick=function(){payVerifySelected(content,load);};
    content.querySelectorAll('[data-verify]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-verify');b.disabled=true;Promise.resolve(payVerifyRun(id,q[id],load,false,{accountId:b.getAttribute('data-account'),amount:Number(b.getAttribute('data-amount')),method:b.getAttribute('data-method'),reference:b.getAttribute('data-reference')})).finally(function(){b.disabled=false;});};});
    content.querySelectorAll('[data-amend]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-amend');payVerifyRun(id,q[id],load,true);};});
    content.querySelectorAll('[data-unpaid]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-unpaid');payNotReceivedRun(id,Object.assign({orderId:id},q[id]),load);};});
    content.querySelectorAll('[data-post]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-post');if(!confirm('Post sale '+id+' to Finance Books?'))return;b.disabled=true;a.processOrderAdjustment({action:'recognize_unverified_sale',orderId:id}).then(function(){return load();}).catch(function(e){b.disabled=false;alert('Could not post: '+String(e&&e.message||e));});};});
  }
  load().catch(function(e){content.textContent='Could not load payments: '+String(e&&e.message||e);});
}
window.openPaymentVerificationQueue=openPaymentVerificationQueue;
