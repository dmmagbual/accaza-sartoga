// Correct how an in-store sale was paid (cash and electronic together) before its shift closes.
// The server repeats every check here; this only decides which form Amend opens.
function payCorrectionAllowed(o){
  var role=String((window.__accazaAuthz||{}).role||'').toLowerCase();
  return['owner','superadmin','admin'].indexOf(role)>=0&&o.source==='pos'&&(o.channel||'instore')==='instore'&&!o.registerId&&o.status==='Completed'&&o.paymentPostingMode==='receiving_account'&&!(Number(o.refundAmount)>0)&&!(Number(o.tipRounding)>0)&&!o.preCompletionCashRefund&&!o.completedOrderCorrectionId&&!!activeShift&&activeShift.id===o.shiftId&&activeShift.status!=='closed';
}
function payCorrectionChoices(o,accounts){
  var out=[],seen={};
  function add(method,id){var account=accounts[id],key=method+'||'+id;if(!method||seen[key]||!account||account.active===false||String(account.type||'').toLowerCase()==='cash')return;seen[key]=1;out.push({value:key,label:method+' · '+(account.name||id)});}
  directRows(o).forEach(function(p){add(p.paymentMethod||'',p.receivingAccountId);});
  ((window.__posSettings&&window.__posSettings.payMethods)||[]).forEach(function(m){
    if(!m||m.active===false||m.cash||String(m.name||'').toLowerCase()==='cash')return;
    var ids=Array.isArray(m.accountIds)&&m.accountIds.length?m.accountIds:Object.keys(accounts).filter(function(id){return(accounts[id].feedMethods||[]).some(function(f){return String(f).toLowerCase()===String(m.name).toLowerCase();});});
    ids.forEach(function(id){add(m.name,id);});
  });
  return out;
}
function payCorrectionChange(o,v){
  var r2=function(n){return Math.round((Number(n)||0)*100)/100;},cash=r2(v.cashAmount),electronic=[],sum=cash;
  directRows(o).forEach(function(p,i){var amount=r2(v['amount'+i]);if(!(amount>0))return;var pick=String(v['account'+i]||'').split('||');if(pick.length!==2)throw new Error('Choose where the electronic payment was received.');if(!v['ref'+i])throw new Error('Enter the electronic payment reference.');electronic.push({paymentMethod:pick[0],receivingAccountId:pick[1],amount:amount,ref:v['ref'+i]});sum=r2(sum+amount);});
  if(Math.abs(sum-r2(o.total))>.009)throw new Error('Cash and electronic add up to '+peso(sum)+'. They must equal the sale total of '+peso(o.total)+'.');
  var tendered=r2(v.cashTendered);
  if(cash>0&&tendered<cash)throw new Error('Cash received cannot be less than the cash part.');
  if(!(cash>0)&&tendered>0)throw new Error('Set cash received to 0 when nothing was paid in cash.');
  return{revision:Number((o.paymentCorrection||{}).revision)||0,cash:{amount:cash,tendered:cash>0?tendered:0},electronic:electronic,reason:v.reason};
}
function payCorrectionRun(o,accounts,done){
  var a=A(),choices=payCorrectionChoices(o,accounts),cash=paysOf(o).filter(function(p){return String(p.method||'').toLowerCase()==='cash';}),sum=function(key){return cash.reduce(function(t,p){return t+(Number(p[key])||0);},0);};
  var fields=[{name:'cashAmount',label:'Cash part of the sale',type:'number',min:0,max:Number(o.total)||0,step:'0.01',value:sum('amount'),required:true,help:'The cash kept for this sale, after change.'},{name:'cashTendered',label:'Cash received from the customer',type:'number',min:0,step:'0.01',value:sum('tendered'),required:true,help:'The notes and coins handed over, before change.'}];
  directRows(o).forEach(function(p,i){var tag=directRows(o).length>1?' '+(i+1):'';fields.push({name:'account'+i,label:'Electronic'+tag+' received into',type:'select',value:(p.paymentMethod||'')+'||'+(p.receivingAccountId||''),options:[{value:'',label:'Choose method and account'}].concat(choices)},{name:'amount'+i,label:'Electronic'+tag+' amount',type:'number',min:0,max:Number(o.total)||0,step:'0.01',value:Number(p.amount)||0,required:true,help:'Enter 0 if this payment did not happen.'},{name:'ref'+i,label:'Electronic'+tag+' reference',value:p.ref||'',maxLength:120});});
  fields.push({name:'reason',label:'Why is it being corrected?',type:'textarea',rows:2,maxLength:300,required:true},{name:'confirmed',label:'I checked these amounts with the cashier and the actual transfer',type:'checkbox',required:true});
  return F().run({title:'Amend payment',subtitle:o.id+' · sale total '+peso(o.total)+'\nCash and electronic must add up to the total. This does not verify the electronic payment.',submitLabel:'Save correction',busyLabel:'Saving…',fields:fields},function(v){
    var change=payCorrectionChange(o,v);
    return a.managerApproval('correct_sale_payment',o.id,Number(o.total)||0,v.reason,{change:change}).then(function(ap){return a.processOrderAdjustment({action:'correct_sale_payment',orderId:o.id,approvalId:ap.approvalId,change:change});});
  }).then(function(r){
    var out=(r&&r.data)||r||{},lines=['Payment corrected.'],diff=Number(out.cashDifference)||0;
    if(window.__posLog)window.__posLog('correct-sale-payment',o.id,'cash '+(diff>=0?'+':'')+diff.toFixed(2));
    if(out.paymentStatus!=='confirmed')lines.push('The electronic part still needs to be verified.');
    if(diff)lines.push('Expected drawer cash changed by '+(diff>0?'+':'-')+peso(Math.abs(diff))+'. Recount the drawer so the notes and coins match.');
    if((out.duplicateReferences||[]).length)lines.push('Reference already used on '+out.duplicateReferences.map(function(d){return d.firstOrderId;}).join(', ')+'. Check that this is not the same transfer.');
    alert(lines.join('\n'));if(done)done();
  }).catch(function(e){if(e&&e.code==='cancelled')return;alert('Could not correct the payment: '+String(e&&e.message||e));});
}
