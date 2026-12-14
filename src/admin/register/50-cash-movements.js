
function cashMove(dir){
  if(activeShift&&activeShift.floatSource==='cashless')return alert('Cashless booth. No drawer movements are allowed.');
  if(!activeShift){alert('Open a shift first.');return;}
  var shiftId=activeShift.id;
  var mask=document.createElement('div'); mask.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem;';
  var denom=denomTrackingOnR();
  mask.innerHTML='<div style="background:#fff;border-radius:10px;max-width:'+(denom?'520':'400')+'px;width:100%;max-height:90vh;overflow:auto;padding:1.2rem;">'
    +'<div style="font-weight:700;color:var(--bd);margin-bottom:0.5rem;">Cash in — add to drawer</div>'
    +(denom?('<span class="pz-lbl">Notes/coins added</span>'+denomGridHtml('cmDenom')):'<div><span class="pz-lbl">Amount ₱</span><input class="pz-in" id="cmAmt" type="number" step="any"/></div>')
    +'<div style="margin-top:0.5rem;"><span class="pz-lbl">Reason</span><select class="pz-in" id="cmReason"><option>Owner top-up</option><option>Change float</option><option>Return</option><option>Other</option></select></div>'
    +'<div style="margin-top:0.5rem;padding:0.45rem 0.55rem;background:#f4efe7;border-radius:6px;font-size:0.76rem;color:var(--tl);">Super Admin, Admin, or Manager approval is recorded when you submit.</div>'
    +'<div style="display:flex;gap:0.5rem;margin-top:1rem;"><button class="pz-btn ok" id="cmSubmit">Add to drawer</button><button class="pz-btn sec" id="cmCancel">Cancel</button></div></div>';
  document.body.appendChild(mask);
  if(denom)wireDenom('cmDenom');
  mask.querySelector('#cmCancel').onclick=function(){document.body.removeChild(mask);};
  mask.querySelector('#cmSubmit').onclick=async function(){
    var amt, counts=null;
    if(denom){var rd=denomRead('cmDenom'); amt=rd.total; counts=rd.counts;} else { amt=Number(mask.querySelector('#cmAmt').value)||0; }
    if(!amt||amt<0){alert('Enter a valid amount / notes.');return;}
    var reason=mask.querySelector('#cmReason').value||'Other',a=A(),btn=this;if(!a.managerApproval||!a.consumeManagerApproval){alert('Privileged cash-in approval is unavailable. Refresh the portal.');return;}if(!activeShift||activeShift.id!==shiftId){alert('The active shift changed. Close this window and try again.');return;}btn.disabled=true;btn.textContent='Approving…';var sourceId='cash_in_'+shiftId+'_'+Date.now();
    try{var ap=await a.managerApproval('cash_in',sourceId,amt,reason);if(!activeShift||activeShift.id!==shiftId)throw new Error('The active shift changed before the cash-in was recorded.');var cr=await a.consumeManagerApproval({action:'cash_in',sourceId:sourceId,amount:amt,operationKey:sourceId,approvalId:ap.approvalId}),cd=(cr&&cr.data)||cr||{},approver=cd.approvedBy||'Privileged account';if(!activeShift||activeShift.id!==shiftId)throw new Error('The active shift changed before the cash-in was recorded.');var arr=(activeShift.payIns||[]).slice();arr.push({amount:amt,reason:reason,by:approver,approvedByUid:cd.approvedByUid||'',approvedRole:cd.approvedRole||'',ts:Date.now(),denoms:counts||null,approvalId:ap.approvalId});await Promise.all([a.update(a.ref(a.db,'shifts/'+shiftId),{payIns:arr}),a.update(a.ref(a.db,(window.posRegisterPath||'posActiveShift')),{payIns:arr})]);if(denom&&counts)saveDrawer(mergeD(drawerNow(),counts));window.__posLog('cash-in',reason,peso(amt)+' by '+approver+' · '+ap.approvalId);document.body.removeChild(mask);alert('Recorded. Expected drawer increased by '+peso(amt)+'.');}catch(e){btn.disabled=false;btn.textContent='Add to drawer';if(String((e&&e.message)||e).indexOf('cancelled')<0)alert('Cash-in approval failed: '+((e&&e.message)||e));}
  };
}
function paymentReviewDetails(o){
  var rows=paysOf(o);
  if(rows.length===1&&String(rows[0].method||'').toLowerCase()==='cash')return esc(o.payment||'Cash');
  return rows.map(function(p){
    var method=String(p.paymentMethod||p.method||'—'),cash=method.trim().toLowerCase()==='cash';
    var id=payVerifyMappedAccount(p),savedName=String(p.receivingAccountName||'').trim();
    var account=savedName||(cashAccountsMap[id]||{}).name||id;
    if(savedName&&!id)account+=' (ID missing)';
    return '<div>'+esc(method)+' · '+peso(p.amount)+(cash?'':(' · '+(account?'Receiving account: '+esc(account):'Receiving account not recorded')))+(p.ref?' · Ref '+esc(p.ref):'')+'</div>';
  }).join('');
}
function payVerifyMappedAccount(row){
  if(row.receivingAccountId)return String(row.receivingAccountId).trim();
  if(String(row.receivingAccountName||'').trim())return '';
  var method=String(row.paymentMethod||row.method||'').trim().toLowerCase(),matches=Object.keys(cashAccountsMap||{}).filter(function(id){var account=cashAccountsMap[id]||{};return account.active!==false&&String(account.type||'').toLowerCase()!=='cash'&&(account.feedMethods||[]).some(function(m){return String(m).trim().toLowerCase()===method;});});
  return matches.length===1?matches[0]:'';
}
function payVerifyQueueAccount(row){
  var ids=row.accountIds||[];
  if(!ids.length)return payVerifyMappedAccount({method:row.methods});
  if(ids.length!==1||String(ids[0]).indexOf('asset:unmapped_payment:')===0)return '';
  return String(ids[0]||'').trim();
}
function payVerifySnapshotAttrs(o){var rows=paysOf(o).filter(function(p){var m=String(p.method||'').trim().toLowerCase();return m&&m!=='cash'&&m!=='grabfood'&&m!=='foodpanda';}),row=rows[0]||{},account=rows.length===1?payVerifyMappedAccount(row):'',amount=rows.reduce(function(sum,p){return sum+(Number(p.amount)||0);},0);return 'data-account="'+esc(account)+'" data-amount="'+esc(amount)+'" data-method="'+esc(row.method||'')+'" data-reference="'+esc(row.ref||'')+'"';}
function pendingPanel(){
  var details=typeof window!=='undefined'&&window.AccazaSaleDetails||{link:function(id,label){return esc(label);}};
  var all=Object.keys(ordersMap).map(function(k){return Object.assign({id:k},ordersMap[k]);}).filter(function(o){return !o.voided&&['grabfood','foodpanda'].indexOf(o.channel)<0;}).sort(function(a,b){return (a.timestamp||0)-(b.timestamp||0);}),rejectedWeb=function(o){return (o.source==='online'||o.channel==='online')&&o.status==='Rejected';},legacyHeld=function(o){return rejectedWeb(o)&&!o.rejection&&!(!o.shiftId&&o.posCaptured!==true&&o.paymentStatus==='pending');},list=all.filter(function(o){return o.paymentStatus==='pending'&&(!rejectedWeb(o)||legacyHeld(o));}),review=all.filter(function(o){return o.paymentStatus==='cashier_verified'&&(!rejectedWeb(o)||legacyHeld(o));}),owed=all.filter(function(o){return rejectedWeb(o)&&o.rejection&&o.rejection.outcome==='refund_due'&&o.rejection.refundStatus!=='paid';});
  var tot=list.reduce(function(s,o){return s+(Number(o.total)||0);},0);
  var h='<div class="pz-card" style="margin-bottom:1rem;border:1px solid #ffe0a3;background:#fffdf5;">';
  h+='<div style="display:flex;justify-content:space-between;align-items:center;"><span style="font-weight:700;color:#8a6d1b;">⏳ Payments to verify</span><span style="font-weight:700;color:#8a6d1b;">'+peso(tot)+' · '+list.length+'</span></div>';
  if(!list.length){h+='<p class="pz-sub" style="margin:0.4rem 0 0;">Nothing awaiting payment verification.</p>';}else{
  h+='<p class="pz-sub" style="margin:0.3rem 0 0.6rem;">The saved policy decides whether the cashier may record the first check or a manager must verify directly.</p>';
  h+='<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:0.8rem;"><thead><tr style="text-align:left;color:var(--tl);"><th style="padding:0.3rem;">Sale</th><th style="padding:0.3rem;">Amount</th><th style="padding:0.3rem;">Method</th><th style="padding:0.3rem;">Ref no.</th><th style="padding:0.3rem;">Sale date / time</th><th></th></tr></thead><tbody>';
  h+=list.map(function(o){var refs=(o.payments||[]).filter(function(p){return p.ref;}).map(function(p){return esc(p.ref);}).join(', ')||'—';var meth=paymentReviewDetails(o),managerOnly=verificationPolicyForOrder(o)==='manager_only';return '<tr style="border-top:1px solid #eee;"><td style="padding:0.3rem;font-weight:600;">'+(managerOnly&&payVerifyIsManager()?'<input type="checkbox" aria-label="Select '+esc(o.id)+'" data-payment-select="'+esc(o.id)+'" '+payVerifySnapshotAttrs(o)+'> ':'')+details.link(o.id,o.id)+'</td><td style="padding:0.3rem;">'+peso(o.total)+'</td><td style="padding:0.3rem;">'+meth+'</td><td style="padding:0.3rem;">'+refs+'</td><td style="padding:0.3rem;color:var(--tl);">'+details.link(o.id,[o.date,o.time].filter(Boolean).join(' · ')||'Sale details')+'</td><td style="padding:0.3rem;"><button class="pz-btn ok" '+(managerOnly?'data-validate':'data-verify')+'="'+esc(o.id)+'" '+(managerOnly?payVerifySnapshotAttrs(o):'')+' style="padding:0.25rem 0.6rem;">'+(managerOnly?'Manager verify':'Cashier verify')+'</button>'+(managerOnly?' <button class="pz-btn sec" data-amend="'+esc(o.id)+'">Amend</button>':'')+'</td></tr>';}).join('');
  h+='</tbody></table></div>';}
  if(payVerifyIsManager()&&(list.length||review.length))h+='<label><input type="checkbox" data-payment-select-all> Select all</label> <button class="pz-btn ok" data-validate-selected>Validate selected</button>';
  h+='<div style="border-top:1px solid #eadfca;margin-top:.8rem;padding-top:.8rem;display:flex;justify-content:space-between;gap:.5rem;align-items:center;"><b style="color:#0c5460;">Manager revalidation · '+review.length+'</b>'+'</div>';
  if(!review.length)h+='<p class="pz-sub" style="margin:.35rem 0 0;">No cashier-verified payments awaiting review.</p>';else h+='<div style="overflow-x:auto;margin-top:.45rem;"><table style="width:100%;border-collapse:collapse;font-size:.8rem;"><tbody>'+review.map(function(o){var refs=paysOf(o).filter(function(p){return p.ref;}).map(function(p){return esc(p.ref);}).join(', ')||'—';return'<tr style="border-top:1px solid #eee;"><td style="padding:.35rem;font-weight:600;">'+(!legacyHeld(o)&&payVerifyIsManager()?'<input type="checkbox" aria-label="Select '+esc(o.id)+'" data-payment-select="'+esc(o.id)+'" '+payVerifySnapshotAttrs(o)+'> ':'')+details.link(o.id,o.id)+'<div>'+details.link(o.id,[o.date,o.time].filter(Boolean).join(' · ')||'Sale details')+'</div></td><td style="padding:.35rem;">'+peso(o.total)+'</td><td style="padding:.35rem;">'+paymentReviewDetails(o)+'</td><td style="padding:.35rem;">'+refs+'</td><td style="padding:.35rem;">'+(legacyHeld(o)?'<button class="pz-btn warn" data-rejection-outcome="'+esc(o.id)+'" style="padding:.25rem .6rem;">Rejected: choose refund outcome</button>':'<button class="pz-btn ok" data-validate="'+esc(o.id)+'" '+payVerifySnapshotAttrs(o)+' style="padding:.25rem .6rem;">Manager validate</button> <button class="pz-btn sec" data-amend="'+esc(o.id)+'">Amend</button>')+'</td></tr>';}).join('')+'</tbody></table></div>';
  // Website orders rejected with "refund due" stay here until a manager records the payback.
  h+='<div style="border-top:1px solid #eadfca;margin-top:.8rem;padding-top:.8rem;display:flex;justify-content:space-between;gap:.5rem;align-items:center;"><b style="color:#842029;">Refunds owed · '+owed.length+'</b><span style="font-weight:700;color:#842029;">'+peso(owed.reduce(function(s,o){return s+(Number(o.rejection.refundAmount)||0);},0))+'</span></div>';
  if(!owed.length)h+='<p class="pz-sub" style="margin:.35rem 0 0;">No refunds owed on rejected online orders.</p>';else h+='<div style="overflow-x:auto;margin-top:.45rem;"><table style="width:100%;border-collapse:collapse;font-size:.8rem;"><tbody>'+owed.map(function(o){return'<tr style="border-top:1px solid #eee;"><td style="padding:.35rem;font-weight:600;">'+esc(o.id)+'</td><td style="padding:.35rem;">'+peso(o.rejection.refundAmount)+'</td><td style="padding:.35rem;">'+esc(o.payment||'')+'</td><td style="padding:.35rem;">'+esc(o.name||'')+(o.phone?' · '+esc(o.phone):'')+'</td><td style="padding:.35rem;"><button class="pz-btn warn" data-rejection-refund="'+esc(o.id)+'" style="padding:.25rem .6rem;">Record refund paid</button></td></tr>';}).join('')+'</tbody></table></div>';
  h+='</div>';
  return h;
}
function recordRejectionRefund(oid){
  var o=ordersMap[oid],a=A();
  if(!o||!o.rejection||o.rejection.outcome!=='refund_due'||o.rejection.refundStatus==='paid'){alert('This order has no refund owed.');return;}
  if(!window.AccazaFormDialog||!a.processOrderAdjustment){alert('Refund service unavailable. Refresh the portal.');return;}
  window.AccazaFormDialog.run({title:'Record refund paid · '+oid,subtitle:'Records that '+peso(o.rejection.refundAmount)+' was sent back to '+(o.name||'the customer')+' (paid by '+(o.payment||'e-payment')+', payment '+String(o.paymentStatus||'pending').replace('_',' ')+'). Finance Books clears 2030 Customer Refund Payable from the account the refund is sent from. Manager only.',submitLabel:'Record refund paid',busyLabel:'Recording…',fields:[
    // No cash option: a till payout would leave the drawer short with no paid-out record.
    {name:'method',label:'Refund sent by',type:'select',required:true,value:'',options:[{value:'',label:'Choose…'},'GCash','Maya','Bank transfer']},
    {name:'reference',label:'Refund reference',type:'text',required:true,maxLength:120,placeholder:'Transfer reference number'}
  ]},function(v){return a.processOrderAdjustment({action:'record_rejection_refund',orderId:oid,refundMethod:v.method,refundReference:v.reference});}).then(function(){(window.accazaToast||function(){})('Refund recorded','ok');}).catch(function(e){var m=String((e&&e.message)||e);if(m.indexOf('cancelled')<0)alert('Could not record the refund: '+m);});
}
