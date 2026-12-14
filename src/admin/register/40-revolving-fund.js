
/* ---------- Revolving Fund (legacy petty-cash storage keys retained) ---------- */
var PETTY_CATS=[
  {id:'operating_supplies',label:'Cleaning & operating supplies'},
  {id:'office_supplies',label:'Office & administrative supplies'},
  {id:'utilities',label:'Utilities'},
  {id:'internet_phone',label:'Internet & phone'},
  {id:'marketing',label:'Marketing & promotions'},
  {id:'repairs',label:'Repairs & maintenance'},
  {id:'bank_fees',label:'Bank & payment fees'},
  {id:'rent',label:'Rent'},
  {id:'salaries',label:'Salaries & wages'},
  {id:'transport',label:'Transportation / delivery'},
  {id:'staff_meals',label:'Staff meals / welfare'},
  {id:'other_expense',label:'Other operating expense'}
];
function pettyCategoryLabel(v){if(v.transactionType==='owner_withdrawal')return 'Owner withdrawal — Owner\'s Drawings (3100)';var found=PETTY_CATS.find(function(c){return c.id===v.category;});return found?found.label:(v.category||'Expense');}
function fv(id){var el=document.getElementById(id);return el?el.value:'';}
function cashPaymentSuppliers(){return Object.keys(supplierMap).map(function(id){return Object.assign({id:id},supplierMap[id]);}).filter(function(x){return x.active!==false&&!x.mergedInto;}).sort(function(a,b){return String(a.name||'').localeCompare(String(b.name||''),undefined,{sensitivity:'base'});});}
function cashPaymentSupplierOptions(selected){return '<option value="">— select supplier —</option>'+cashPaymentSuppliers().map(function(x){return '<option value="'+esc(x.id)+'"'+(selected===x.id?' selected':'')+'>'+esc(x.name)+'</option>';}).join('');}
// Paid from = the finance module's account list (window.__cf), same as Purchases. Never show a partial list (Sep 2026).
function cashPaymentFundingReady(){var cf=window.__cf;return !!(cf&&typeof cf.accounts==='function');}
function cashPaymentFundingAccounts(){return cashPaymentFundingReady()?(window.__cf.accounts()||[]).filter(function(x){return x&&x.id&&!x.disabled&&['cash_on_hand','cash_float','register'].indexOf(x.id)<0;}):[];}
function cashPaymentFundingOptions(selected){var accs=cashPaymentFundingAccounts();if(!accs.length)return '<option value="">Loading cash, bank and e-wallet accounts…</option>';var sel=accs.some(function(x){return x.id===selected;})?selected:(accs.some(function(x){return x.id==='undeposited';})?'undeposited':accs[0].id);return accs.map(function(x){return '<option value="'+esc(x.id)+'"'+(sel===x.id?' selected':'')+'>'+esc(x.name)+'</option>';}).join('');}
function refreshCashPaymentFundingSelect(){var el=document.getElementById('pvFundAcct');if(!el)return;var keep=el.value;el.innerHTML=cashPaymentFundingOptions(keep);el.disabled=!cashPaymentFundingAccounts().length;}
function cashPaymentFundingLabel(id){id=id||'undeposited';var found=cashPaymentFundingAccounts().find(function(x){return x.id===id;});if(found)return found.name;if(id==='undeposited')return 'Undeposited Collection';if(id==='cash_on_hand')return 'Cash on Hand';var row=cashAccountsMap[id];return row&&row.name?row.name:id;}
var customerRefundPayables=[];
function booksChartRows(filter){return Object.keys(booksChartMap||{}).map(function(k){return Object.assign({code:k},booksChartMap[k]||{});}).filter(function(x){return x.active!==false&&(!filter||filter(x));}).sort(function(a,b){return String(a.code||'').localeCompare(String(b.code||''));});}
function chartOptions(filter,selected,placeholder){var rows=booksChartRows(filter);return '<option value="">'+esc(placeholder||'— select account —')+'</option>'+rows.map(function(x){return '<option value="'+esc(x.code)+'"'+(String(selected||'')===String(x.code)?' selected':'')+'>'+esc(x.code+' · '+(x.name||''))+'</option>';}).join('');}
function loanAccountOptions(selected){return chartOptions(function(x){return x.type==='Liability'&&/^23\d{2}$/.test(String(x.code));},selected,'— select loan liability —');}
function interestAccountOptions(selected){return chartOptions(function(x){return x.type==='Expense';},selected,'— select interest expense —');}
function staffOptions(selected){return '<option value="">— select staff member —</option>'+staffArr().filter(function(x){return x.active!==false;}).map(function(x){return '<option value="'+esc(x.id)+'"'+(String(selected||'')===String(x.id)?' selected':'')+'>'+esc(x.name||x.email||x.id)+'</option>';}).join('');}
function refundPayableOptions(selected){return '<option value="">— select open refund payable —</option>'+customerRefundPayables.map(function(x){return '<option value="'+esc(x.id)+'"'+(String(selected||'')===String(x.id)?' selected':'')+'>'+esc((x.party||'Customer')+' · '+(window.AccazaRef?AccazaRef.bill(x):'')+' · '+peso(x.remainingAmount))+'</option>';}).join('');}
function refreshRefundPayableSelect(selected){var el=document.getElementById('pvRefundPayable');if(el)el.innerHTML=refundPayableOptions(selected||el.value);}
function loadCustomerRefundPayables(){var a=A(),el=document.getElementById('pvRefundPayable');if(el){el.disabled=true;el.innerHTML='<option value="">Loading open refund payables…</option>';}if(!a||!a.postFinancialCommand)return Promise.reject(new Error('Finance service unavailable.'));return a.postFinancialCommand({action:'list_customer_refund_payables',commandId:uid('refund_list_')}).then(function(r){var d=(r&&r.data)||r||{};customerRefundPayables=Array.isArray(d.rows)?d.rows:[];refreshRefundPayableSelect();if(!customerRefundPayables.length&&el)el.innerHTML='<option value="">No open customer refund payables</option>';if(el)el.disabled=false;return customerRefundPayables;});}
if(!window.__cashPaymentFundingListener){window.__cashPaymentFundingListener=true;window.addEventListener('accaza:cash-balances-updated',function(){if(isTab('petty'))refreshCashPaymentFundingSelect();});}
function createCashPaymentSupplier(){return F().run({title:'Create supplier',subtitle:'The new supplier will be shared immediately with Cash Payments, Purchases, Payables, inventory allocations and Finance Books.',submitLabel:'Create & select',busyLabel:'Creating…',fields:[{name:'name',label:'Official supplier name',required:true,maxLength:120}]},function(v){return A().manageSupplier({action:'create',name:v.name});}).then(function(r){return(r&&r.data)||r||{};});}
function pettyBalance(){
  var open=Number((pettySettings&&pettySettings.openingBalance)||0);
  var rep=Object.keys(pettyRepl).reduce(function(s,k){return s+(Number(pettyRepl[k].amount)||0);},0);
  var dis=Object.keys(pettyVouchers).reduce(function(s,k){var v=pettyVouchers[k];return s+((v.status==='approved'&&!v.voided)?(Number(v.amount)||0):0);},0);
  var advances=Object.keys(pettyVouchers).reduce(function(s,k){var v=pettyVouchers[k];return s+((v.status==='approved'&&!v.voided&&v.transactionType==='purchase_advance')?Math.max(0,Number(v.remainingAmount!=null?v.remainingAmount:v.amount)||0):0);},0);
  var staffAdvances=Object.keys(pettyVouchers).reduce(function(s,k){var v=pettyVouchers[k];return s+((v.status==='approved'&&!v.voided&&v.transactionType==='staff_advance')?Math.max(0,Number(v.remainingAmount!=null?v.remainingAmount:v.amount)||0):0);},0);
  return {opening:open,replen:rep,disb:dis,remaining:open+rep-dis,advances:advances,staffAdvances:staffAdvances,accountability:open+rep-dis+advances+staffAdvances};
}
function compressImage(file,cb){
  if(!file){cb('');return;}
  var rd=new FileReader();
  rd.onload=function(e){var img=new Image();img.onload=function(){var max=900,w=img.width,h=img.height,sc=Math.min(1,max/Math.max(w,h));w=Math.round(w*sc);h=Math.round(h*sc);var c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(img,0,0,w,h);try{cb(c.toDataURL('image/jpeg',0.6));}catch(err){cb('');}};img.onerror=function(){cb('');};img.src=e.target.result;};
  rd.onerror=function(){cb('');};
  rd.readAsDataURL(file);
}
function nextVoucherNo(cb){
  // The server assigns the PV number after the new request has been saved.
  cb('');
}
/* One Actions menu per voucher (same buttons and data-pv* hooks inside), like Purchases. */
function cashVoucherActionsMenu(act){return act?'<details class="purchase-actions"><summary class="pz-btn sec">Actions ▾</summary><div class="purchase-actions-menu">'+act+'</div></details>':'';}
function renderPetty(){
  var root=document.getElementById('pettyRoot'); if(!root)return;
  var keepSettlement=(document.getElementById('pvType')||{}).value==='ap_settlement';
  var bal=pettyBalance();
  var vs=Object.keys(pettyVouchers).map(function(k){return Object.assign({id:k},pettyVouchers[k]);}).sort(function(a,b){return (b.createdAt||0)-(a.createdAt||0);});
  var pend=vs.filter(function(v){return v.status==='pending';});
  var catOpts=PETTY_CATS.map(function(c){return '<option value="'+esc(c.id)+'">'+esc(c.label)+'</option>';}).join('');
  var today=window.AccazaDate.key();
  function vrowHtml(v){
    var st=v.voided?'<span style="color:#c0392b;">VOID</span>':(v.status==='approved'?'<span style="color:#155724;">approved</span>':(v.status==='rejected'?'<span style="color:#c0392b;">rejected</span>':'<span style="color:#8a6d1b;">pending</span>'));
    var remaining=Number(v.remainingAmount!=null?v.remainingAmount:v.amount)||0;
    var hasSettlements=Object.keys(v.settlements||{}).some(function(k){return v.settlements[k]&&!v.settlements[k].reversedAt;});
    var legacy=v.status==='approved'&&!v.effectivePosting&&Object.keys(v.correctionMovementIds||{}).length>0;
    var canEditLoan=v.transactionType!=='loan_repayment'||(v.status==='approved'&&!legacy);
    var edit=(canEditLoan&&['pending','approved'].indexOf(v.status)>=0&&!v.voided&&!v.returnedAt)?'<button class="pz-btn sec" data-pved="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">'+(legacy?'Repair & replace':'Edit')+'</button> ':'';
    var isAct=v.status==='approved'&&!v.voided,canRepairDate=v.voided&&String((window.__accazaAuthz||{}).role||'').toLowerCase()==='superadmin';var act=v.status==='pending'?(edit+'<button class="pz-btn ok" data-pvap="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Approve</button> <button class="pz-btn warn" data-pvrj="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Reject</button>'):(edit+'<button class="pz-btn sec" data-pvpr="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Print</button>'+((canRepairDate)?' <button class="pz-btn sec" data-pvrd="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Correct reversal date</button>':'')+((isAct&&v.transactionType==='purchase_advance'&&remaining>0)?' <button class="pz-btn sec" data-pvrt="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Return balance</button>':'')+((isAct&&v.transactionType==='staff_advance'&&remaining>0)?' <button class="pz-btn ok" data-pvliq="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Liquidate</button>':'')+((isAct&&v.transactionType==='staff_advance'&&hasSettlements)?' <button class="pz-btn sec" data-pvrs="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Reverse settlement</button>':'')+((isAct&&!legacy&&!(v.transactionType==='purchase_advance'&&(Object.keys(v.allocations||{}).length||v.returnedAt))&&!(v.transactionType==='staff_advance'&&hasSettlements))?' <button class="pz-btn warn" data-pvvd="'+esc(v.id)+'" style="padding:0.2rem 0.5rem;">Void</button>':''));
    var rc=(v.receiptImg||v.hasReceipt)?'<a href="#" data-pvimg="'+esc(v.id)+'" style="color:var(--bd);">Receipt</a>':(v.purpose?'<span title="'+esc(v.purpose)+'" style="color:#155724;">Manager explanation</span>':'<span style="color:#c0392b;">Missing</span>');
    var kind=v.transactionType==='purchase_advance'?'Supplier payment — pending inventory allocation':v.transactionType==='staff_advance'?'Staff advance — pending liquidation':pettyCategoryLabel(v),alloc=v.transactionType==='purchase_advance'?('<div style="font-size:.7rem;color:var(--tl);">'+peso(v.remainingAmount!=null?v.remainingAmount:v.amount)+' awaiting allocation'+' · paid from '+esc(cashPaymentFundingLabel(v.fundingAccountId))+'</div>'):v.transactionType==='staff_advance'?('<div style="font-size:.7rem;color:var(--tl);">'+peso(remaining)+' of '+peso(v.amount)+' outstanding</div>'):'';
    return '<tr'+(v.voided?' style="opacity:0.55;"':'')+'><td>'+(v.voucherNo?'<button type="button" class="pz-btn sec" data-voucher-journal="'+esc(v.id)+'" aria-label="View journal for '+esc(v.voucherNo)+'">'+esc(v.voucherNo)+'</button>':'<span style="color:var(--tl);">Awaiting approval</span>')+'</td><td>'+esc(v.date||'')+'</td><td style="text-align:right;">'+peso(v.amount)+'</td><td>'+esc(kind)+alloc+'</td><td>'+esc(v.recipient||v.requesterName||'')+'</td><td>'+esc(v.approvedBy||v.approverName||'')+'</td><td>'+rc+'</td><td>'+st+'</td><td>'+cashVoucherActionsMenu(act)+'</td></tr>';
  }
  var repl=Object.keys(pettyRepl).map(function(k){return pettyRepl[k];}).sort(function(a,b){return (b.ts||0)-(a.ts||0);});
  var custodian=(pettySettings&&pettySettings.custodian)||'';
  var fundingSel=(document.getElementById('pvFundAcct')||{}).value||'undeposited';
  root.innerHTML='<div class="pz-h">💵 Cash Payments</div>'
    +'<p class="pz-sub">Approved cash payments are charged to the selected cash, bank, or e-wallet account. Choose the controlled debit treatment: operating expense, owner withdrawal, supplier advance, loan repayment, staff advance, or settlement of an existing customer refund payable. A receipt or clear manager-reviewed explanation is required; only an approved voucher is posted to cash and Finance Books.</p>'
    +'<div class="pz-card" style="margin-bottom:1rem;background:#f8f6f1;"><div style="display:flex;gap:.6rem;align-items:end;flex-wrap:wrap;"><div style="flex:1;min-width:220px;"><span class="pz-lbl">Current cash custodian</span><input class="pz-in" id="rfCustodian" value="'+esc(custodian)+'" placeholder="Manager responsible for the physical cash"/></div><button class="pz-btn sec" id="rfCustodianSave">Save custodian</button><button class="pz-btn ok" id="rfOpenPurchases">Open detailed Purchases</button></div><div class="az-note">Undeposited Collection has one accountable custodian. A handover should include a physical cash count.</div></div>'
      +'<div style="display:flex;gap:0.5rem;flex-wrap:wrap;margin-bottom:1rem;"><button class="pz-btn sec" id="pvAdoptJournal">Adopt journal-created staff advance</button>'
      +'<div class="pz-card" style="flex:2;min-width:220px;background:#f5faf6;"><div style="font-size:0.75rem;color:var(--tl);">Funding source</div><div style="font-weight:700;color:var(--bd);">Selected at payment entry</div><div style="font-size:.72rem;color:var(--tl);margin-top:2px;">Use Undeposited Collection for physical cash custody, or select the bank or e-wallet that actually paid. Cash in Register and Cash on Hand cannot fund cash payments.</div></div>'
      +'<div class="pz-card" style="flex:1;min-width:180px;"><div style="font-size:0.75rem;color:var(--tl);">Payments awaiting inventory allocation</div><div style="font-weight:700;color:#8a5a00;">'+peso(bal.advances)+'</div></div>'
      +'<div class="pz-card" style="flex:1;min-width:180px;"><div style="font-size:0.75rem;color:var(--tl);">Staff advances outstanding</div><div style="font-weight:700;color:#8a5a00;">'+peso(bal.staffAdvances)+'</div></div>'
    +'</div>'
    +'<div style="display:flex;gap:1rem;flex-wrap:wrap;margin-bottom:1rem;">'
      +'<div class="pz-card" style="flex:2;min-width:280px;"><div style="font-weight:600;color:var(--bd);margin-bottom:0.5rem;">Record a cash payment</div><p class="pz-sub" style="margin:-0.25rem 0 0.6rem;">For costs with no itemised supplier invoice, and for paying a supplier before delivery. Goods or an itemised invoice belong in Purchases; choose Payment of Accounts Payable to settle an existing bill.</p>'
        +'<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem;">'
          +'<div><span class="pz-lbl">Transaction type</span><select class="pz-in" id="pvType"><option value="expense">Operating expense</option><option value="owner_withdrawal">Owner withdrawal — not an expense</option>'+(window.__canAccessPayables&&window.__canAccessPayables()?'<option value="ap_settlement">Payment of Accounts Payable</option>':'')+'<option value="purchase_advance">Supplier advance</option><option value="loan_repayment">Loan repayment — principal / interest</option><option value="staff_advance">Staff advance</option><option value="customer_refund">Pay existing customer refund payable</option></select></div>'
          +'<div><span class="pz-lbl">Date</span><input class="pz-in" id="pvDate" type="date" max="'+today+'" value="'+today+'"/></div>'
          +'<div><span class="pz-lbl">Amount ₱</span><input class="pz-in" id="pvAmount" type="number" step="any"/></div>'
          +'<div><span class="pz-lbl">Paid from</span><select class="pz-in" id="pvFundAcct"'+(cashPaymentFundingAccounts().length?'':' disabled')+'>'+cashPaymentFundingOptions(fundingSel)+'</select><div class="az-note">Choose Undeposited Collection or the bank / e-wallet account actually used. Cash in Register and Cash on Hand are unavailable.</div></div>'
          +'<div><span class="pz-lbl">Category</span><select class="pz-in" id="pvCat">'+catOpts+'</select></div>'
          +'<div id="pvLoanWrap" style="display:none;"><span class="pz-lbl">Loan liability</span><select class="pz-in" id="pvLoanAccount">'+loanAccountOptions('')+'</select><div class="az-note">Select the liability account being reduced. Do not post a loan payment to an expense account.</div></div>'
          +'<div id="pvLoanInterestWrap" style="display:none;"><span class="pz-lbl">Interest portion ₱</span><input class="pz-in" id="pvLoanInterest" type="number" min="0" step="0.01" value="0"/><select class="pz-in" id="pvLoanInterestAccount">'+interestAccountOptions('')+'</select><div class="az-note">Principal equals total payment less interest. Select the interest expense account when interest is included.</div></div>'
          +'<div id="pvStaffWrap" style="display:none;"><span class="pz-lbl">Staff member</span><select class="pz-in" id="pvStaff">'+staffOptions('')+'</select><div class="az-note">Posts to Staff Advances (1120) and keeps the named staff member in the audit record.</div></div>'
          +'<div id="pvRefundWrap" style="display:none;"><span class="pz-lbl">Open customer refund payable</span><select class="pz-in" id="pvRefundPayable"><option value="">Select transaction type to load open refund payables</option></select><div class="az-note">This must settle an existing customer refund payable; it cannot create an unsupported refund.</div></div>'
          +'<div id="pvRequesterWrap"><span class="pz-lbl">Requester / payee</span><input class="pz-in" id="pvRequester"/></div>'
          +'<div id="pvSupplierWrap" style="display:none;"><span class="pz-lbl">Supplier</span><div style="display:flex;gap:.35rem;"><select class="pz-in" id="pvSupplier">'+cashPaymentSupplierOptions('')+'</select><button type="button" class="pz-btn sec" id="pvNewSupplier">＋ New supplier</button></div><div class="az-note">Payment to supplier — allocate to inventories in Purchases when the goods arrive.</div></div>'
          +'<div><span class="pz-lbl">Explanation / purpose</span><input class="pz-in" id="pvPurpose" placeholder="Required when no receipt is attached"/></div>'
          +'<div><span class="pz-lbl">Approver (intended)</span><input class="pz-in" id="pvApprover"/></div>'
          +'<div><span class="pz-lbl">Proof of payment (optional)</span><input class="pz-in" id="pvReceipt" type="file" accept="image/*"/><div class="az-note" id="pvEvidenceNote">No attachment? Enter a clear purpose above for manager approval and audit.</div></div>'
        +'</div><div style="margin-top:0.7rem;"><button class="pz-btn ok" id="pvCreate">Create voucher</button></div></div>'
    +'</div>'
    +(pend.length?('<div class="pz-card" style="margin-bottom:1rem;border:1px solid #ffe0a3;background:#fffdf5;"><div style="font-weight:700;color:#8a6d1b;margin-bottom:0.5rem;">⏳ Pending approval ('+pend.length+')</div><div style="overflow-x:auto;"><table class="pz-tbl"><thead><tr><th>Voucher</th><th>Date</th><th style="text-align:right;">Amount</th><th>Category</th><th>Requester</th><th>Approver</th><th>Evidence</th><th>Status</th><th></th></tr></thead><tbody>'+pend.map(vrowHtml).join('')+'</tbody></table></div></div>'):'')
    +'<div class="pz-card" style="margin-bottom:1rem;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;"><div style="font-weight:600;color:var(--bd);">Voucher register</div><button class="pz-btn sec" id="pettyExport" style="padding:0.25rem 0.7rem;">⬇ Export Excel</button></div><div style="overflow-x:auto;"><table class="pz-tbl" data-report-page-size="20"><thead><tr><th>Voucher</th><th>Date</th><th style="text-align:right;">Amount</th><th>Category</th><th>Requester</th><th>Approver</th><th>Evidence</th><th>Status</th><th></th></tr></thead><tbody>'+(vs.length?vs.map(vrowHtml).join(''):'<tr><td colspan="9" style="color:var(--tl);padding:0.6rem;">No vouchers yet.</td></tr>')+'</tbody></table></div></div>'
  ;
  var cs=document.getElementById('rfCustodianSave');if(cs)cs.onclick=function(){var name=(fv('rfCustodian')||'').trim();if(!name){alert('Enter the manager responsible for the physical cash.');return;}A().update(A().ref(A().db,'pettyCashSettings'),{custodian:name,custodianUpdatedAt:Date.now()}).then(function(){alert('Cash custodian saved.');});};
  var op=document.getElementById('rfOpenPurchases');if(op)op.onclick=function(){var btn=document.getElementById('tabBtnPurchases');if(btn)posSwitchTab('purchases',btn);};
  var c=document.getElementById('pvCreate'); if(c)c.onclick=createVoucher;
  var pt=document.getElementById('pvType'),pc=document.getElementById('pvCat'),lastExpenseCat='operating_supplies';
  function syncPettyCategory(){if(!pt||!pc)return;var type=pt.value,note=document.getElementById('pvEvidenceNote'),supplierWrap=document.getElementById('pvSupplierWrap'),requesterWrap=document.getElementById('pvRequesterWrap'),loanWrap=document.getElementById('pvLoanWrap'),interestWrap=document.getElementById('pvLoanInterestWrap'),staffWrap=document.getElementById('pvStaffWrap'),refundWrap=document.getElementById('pvRefundWrap'),isAdvance=type==='purchase_advance',isLoan=type==='loan_repayment',isStaff=type==='staff_advance',isRefund=type==='customer_refund';if(type==='expense'){pc.disabled=false;pc.innerHTML=catOpts;pc.value=lastExpenseCat;pc.title='Select the Finance Books expense category.';}else{lastExpenseCat=PETTY_CATS.some(function(x){return x.id===pc.value;})?pc.value:lastExpenseCat;pc.disabled=true;if(type==='owner_withdrawal'){pc.innerHTML='<option value="owner_draw">Owner\'s Drawings (3100) — not an expense</option>';pc.title="Posts automatically to Owner's Drawings (3100).";}else if(isAdvance){pc.innerHTML='<option value="purchase_allocation">Purchases — pending inventory allocation</option>';pc.title='Itemize and allocate this payment later in Purchases.';}else if(isLoan){pc.innerHTML='<option value="loan_repayment">Loan repayment</option>';pc.title='Posts principal to the selected loan liability and interest to the selected expense account.';}else if(isStaff){pc.innerHTML='<option value="staff_advance">Staff advance — account 1120</option>';pc.title='Posts to Staff Advances (1120).';}else{pc.innerHTML='<option value="customer_refund">Customer refund payable</option>';pc.title='Settles the selected customer refund payable.';}}if(supplierWrap)supplierWrap.style.display=isAdvance?'block':'none';if(requesterWrap)requesterWrap.style.display=(isAdvance||isRefund||isLoan||isStaff)?'none':'block';if(loanWrap)loanWrap.style.display=isLoan?'block':'none';if(interestWrap)interestWrap.style.display=isLoan?'block':'none';if(staffWrap)staffWrap.style.display=isStaff?'block':'none';if(refundWrap)refundWrap.style.display=isRefund?'block':'none';if(note)note.textContent=isAdvance?'Proof of payment is optional. Without it, the purchase purpose is retained as the manager-reviewed audit evidence.':isRefund?'Select an existing customer refund payable; the approval will settle only its remaining balance.':'No attachment? Enter a clear explanation above for manager approval and audit.';if(isRefund&&!customerRefundPayables.length)loadCustomerRefundPayables().catch(function(e){if(note)note.textContent='Could not load refund payables: '+((e&&e.message)||e);});}
  if(pt&&pc){pc.onchange=function(){if(pt.value==='expense')lastExpenseCat=pc.value;};function openSettlement(initialId){
    window.__accazaLoadAdminModule('payables').then(function(){
      return window.openCashPayableSettlement(initialId);
    }).catch(function(e){alert('Could not open bill payment: '+(e.message||e));});
  }
    function setPaymentMode(){
      var settlement=pt.value==='ap_settlement';
      pt.parentElement.parentElement.classList.toggle('ap-settlement-mode',settlement);
      c.textContent=settlement?'Choose supplier bills':'Create voucher';
      c.onclick=settlement?function(){openSettlement();}:createVoucher;
      if(!settlement)syncPettyCategory();
    }
    if(keepSettlement&&window.__canAccessPayables&&window.__canAccessPayables())pt.value='ap_settlement';
    pt.onchange=function(event){setPaymentMode();if(pt.value==='ap_settlement')openSettlement(event&&event.detail&&event.detail.billId);};
    setPaymentMode();
  }
  var pvn=document.getElementById('pvNewSupplier');if(pvn)pvn.onclick=function(){createCashPaymentSupplier().then(function(x){supplierMap[x.supplierId]=Object.assign({},supplierMap[x.supplierId]||{},{name:x.name,active:true});var sel=document.getElementById('pvSupplier');if(sel){sel.innerHTML=cashPaymentSupplierOptions(x.supplierId);sel.value=x.supplierId;}}).catch(function(e){if(String((e&&e.code)||e).indexOf('cancelled')<0)alert('Could not create supplier: '+((e&&e.message)||e));});};
  var ra=document.getElementById('prAdd'); if(ra)ra.onclick=addReplenishment;
  var os=document.getElementById('pvOpenSave'); if(os)os.onclick=function(){var a=A();a.update(a.ref(a.db,'pettyCashSettings'),{openingBalance:Number(fv('pvOpening'))||0}).then(function(){alert('Opening balance saved.');});};
  var ex=document.getElementById('pettyExport'); if(ex)ex.onclick=exportPetty;
  var adopt=document.getElementById('pvAdoptJournal');if(adopt)adopt.onclick=adoptJournalStaffAdvance;
  root.querySelectorAll('details.purchase-actions').forEach(function(menu){menu.addEventListener('toggle',function(){if(!menu.open)return;root.querySelectorAll('details.purchase-actions[open]').forEach(function(other){if(other!==menu)other.removeAttribute('open');});});menu.querySelectorAll('button').forEach(function(item){item.addEventListener('click',function(){menu.removeAttribute('open');});});});
  root.querySelectorAll('[data-pvap]').forEach(function(b){b.onclick=function(){approveVoucher(b.getAttribute('data-pvap'));};});
  root.querySelectorAll('[data-pved]').forEach(function(b){b.onclick=function(){editVoucher(b.getAttribute('data-pved'));};});
  root.querySelectorAll('[data-pvrj]').forEach(function(b){b.onclick=function(){rejectVoucher(b.getAttribute('data-pvrj'));};});
  root.querySelectorAll('[data-pvvd]').forEach(function(b){b.onclick=function(){voidVoucher(b.getAttribute('data-pvvd'));};});
  root.querySelectorAll('[data-pvrd]').forEach(function(b){b.onclick=function(){correctVoucherReversalDate(b.getAttribute('data-pvrd'));};});
  root.querySelectorAll('[data-pvrt]').forEach(function(b){b.onclick=function(){returnSupplierPayment(b.getAttribute('data-pvrt'));};});
  root.querySelectorAll('[data-pvliq]').forEach(function(b){b.onclick=function(){liquidateStaffAdvance(b.getAttribute('data-pvliq'));};});
  root.querySelectorAll('[data-pvrs]').forEach(function(b){b.onclick=function(){reverseStaffAdvanceSettlement(b.getAttribute('data-pvrs'));};});
  root.querySelectorAll('[data-voucher-journal]').forEach(function(b){b.onclick=function(){var v=pettyVouchers[b.getAttribute('data-voucher-journal')];window.showSourceJournal('voucher',b.getAttribute('data-voucher-journal'),v&&v.voucherNo,b);};});
  root.querySelectorAll('[data-pvpr]').forEach(function(b){b.onclick=function(){printVoucher(b.getAttribute('data-pvpr'));};});
  root.querySelectorAll('[data-pvimg]').forEach(function(b){b.onclick=function(e){e.preventDefault();showVoucherReceipt(b.getAttribute('data-pvimg'));};});
}
function editVoucher(id){
  var v=pettyVouchers[id];if(!v||['pending','approved'].indexOf(v.status)<0||v.voided||v.returnedAt)return;
  var approved=v.status==='approved',loanDateOnly=v.transactionType==='loan_repayment',legacy=approved&&!v.effectivePosting&&Object.keys(v.correctionMovementIds||{}).length>0;
  if(loanDateOnly&&(!approved||legacy))return;
  if(['staff_advance','customer_refund'].indexOf(v.transactionType)>=0){
    alert('This payment cannot be edited. Void it with approval and record a correcting entry.');return;
  }
  var isExpense=(v.transactionType||'expense')==='expense',allocated=Object.keys(v.allocations||{}).reduce(function(sum,k){return sum+(Number(v.allocations[k]&&v.allocations[k].amount)||0);},0),fields=[];
  var today=window.AccazaDate.key(),noFuture=function(d){return d>today?'Cash vouchers cannot be future-dated. Use the date the money actually left ('+today+' or earlier).':'';};
  fields.push({name:'date',label:'Payment date',type:'date',required:true,max:today,value:v.date||today,validate:noFuture,help:legacy?'The original BDO posting will be reversed on its own date and one linked replacement will be posted here. Both months must be open.':approved?'Changing the date reverses the posting on its old date and re-posts it on the new date. Both months must be open.':''});
  if(!loanDateOnly){
    fields.push({name:'amount',label:'Amount ₱',type:'number',required:true,min:allocated>0?allocated:0.01,step:0.01,value:Number(v.amount)||0,help:allocated>0?peso(allocated)+' is already allocated to inventory and cannot be reduced.':'Approved amount changes create a linked Finance Books correction.'});
    if(isExpense)fields.push({name:'category',label:'Expense category',type:'select',required:true,value:v.category||'other_expense',options:PETTY_CATS.map(function(c){return {value:c.id,label:c.label};})});
    if(v.transactionType==='purchase_advance')fields.push({name:'supplierId',label:'Supplier',type:'select',required:true,value:v.supplierId||'',options:cashPaymentSuppliers().map(function(x){return{value:x.id,label:x.name};}),help:allocated>0?'Supplier is locked because inventory has already been allocated. Reverse the linked purchase first to change it.':'Uses the shared supplier master.'});else fields.push({name:'payee',label:'Requester / payee',required:true,maxLength:160,value:v.recipient||v.requesterName||''});fields.push({name:'purpose',label:'Purpose',maxLength:300,value:v.purpose||''});if(!approved)fields.push({name:'approverName',label:'Intended approver',maxLength:160,value:v.approverName||''});
  }
  fields.push({name:'reason',label:'Correction reason',type:'textarea',required:true,maxLength:300,placeholder:'Explain why this cash payment record is being corrected'});
  F().run({title:legacy?'Repair legacy cash payment':'Edit cash payment',subtitle:legacy?(v.voucherNo||id)+' · Guided void and replace · funding stays '+cashPaymentFundingLabel(v.fundingAccountId):(v.voucherNo||id)+(approved?' · Approved entry — manager approval and Finance Books correction required':' · Pending entry — no financial posting yet'),submitLabel:legacy?'Approve, void & replace':approved?'Request approval & correct':'Save correction',busyLabel:legacy?'Validating and replacing…':'Correcting…',danger:legacy,fields:fields},function(x){
    if(loanDateOnly)Object.assign(x,{amount:v.amount,payee:v.recipient||v.requesterName,purpose:v.purpose});
    var selected=v.transactionType==='purchase_advance'&&supplierMap[x.supplierId],type=v.transactionType||'expense',command={action:legacy?'void_replace_legacy':'correct',voucherId:id,date:x.date,amount:Math.round(Number(x.amount)*100)/100,category:isExpense?x.category:(type==='purchase_advance'?'Supplier payment pending inventory allocation':type==='owner_withdrawal'?'owner_draw':v.category),supplierId:type==='purchase_advance'?x.supplierId:'',payee:String(type==='purchase_advance'?(selected&&selected.name||''):(x.payee||'')).trim().slice(0,160),purpose:String(x.purpose||'').trim().slice(0,300),approverName:approved?(v.approverName||''):x.approverName,reason:String(x.reason||'').trim().slice(0,500)},authz=window.__accazaAuthz||{},change={expectedRev:Math.floor(Number(v.correctionRevision)||0),date:command.date,amount:command.amount,category:command.category,payee:command.payee,supplierId:command.supplierId,purpose:command.purpose,approverName:command.approverName,reason:command.reason,fundingAccountId:v.fundingAccountId||'undeposited'};if(allocated>0&&command.supplierId!==v.supplierId)throw new Error('Reverse the linked inventory purchase before changing this supplier.');if(!approved)return A().managePettyVoucher(command);var approvalRequest=legacy?A().managerApproval('void_replace_legacy_petty_voucher',id,command.amount,command.reason,{change:change,requireIndependent:authz.role!=='superadmin'}):A().managerApproval('correct_petty_voucher',id,command.amount,command.reason,{change:change,requireIndependent:authz.role!=='superadmin'});return approvalRequest.then(function(ap){command.approvalId=ap.approvalId;return A().managePettyVoucher(command);});}).then(function(r){var d=(r&&r.data)||r||{};window.__posLog(legacy?'petty-legacy-replace':'petty-correct',v.voucherNo,'from '+peso(v.amount));alert(legacy?'Original voucher voided. Replacement '+(d.replacementVoucherNo||'voucher')+' was posted on '+(d.date||'the corrected date')+' against '+cashPaymentFundingLabel(v.fundingAccountId)+'. The false Undeposited rows were removed from that screen.':approved?'Cash payment corrected. The linked Finance Books correction and audit trail were recorded.':'Pending cash payment updated.');}).catch(function(e){if(String((e&&e.code)||e).indexOf('cancelled')<0&&String((e&&e.message)||e).indexOf('cancelled')<0)alert((legacy?'Could not repair and replace cash payment: ':'Could not edit cash payment: ')+((e&&e.message)||e));});
}
function createVoucher(){
  if(fv('pvType')==='ap_settlement')return;
  var amount=Number(fv('pvAmount'))||0; if(!amount){alert('Enter an amount.');return;}
  var date=fv('pvDate')||window.AccazaDate.key(); if(date>window.AccazaDate.key()){alert('Cash vouchers cannot be future-dated. Use the date the money actually left (today or earlier).');return;} var category=fv('pvCat'); var approver=(fv('pvApprover')||'').trim(),transactionType=fv('pvType')||'expense',purpose=(fv('pvPurpose')||'').trim();
  var supplierId=transactionType==='purchase_advance'?fv('pvSupplier'):'',supplier=supplierId&&supplierMap[supplierId],loanAccountCode=transactionType==='loan_repayment'?fv('pvLoanAccount'):'',interestAmount=transactionType==='loan_repayment'?Math.round((Number(fv('pvLoanInterest'))||0)*100)/100:0,interestAccountCode=transactionType==='loan_repayment'?fv('pvLoanInterestAccount'):'',staffId=transactionType==='staff_advance'?fv('pvStaff'):'',staff=staffId&&staffList[staffId],payableId=transactionType==='customer_refund'?fv('pvRefundPayable'):'',refund=payableId&&customerRefundPayables.find(function(x){return x.id===payableId;}),requester=transactionType==='purchase_advance'?(supplier&&supplier.name||''):transactionType==='customer_refund'?(refund&&refund.party||''):(transactionType==='loan_repayment'?'Loan repayment':transactionType==='staff_advance'?(staff&&staff.name||''):(fv('pvRequester')||'').trim());if(transactionType==='purchase_advance'&&(!supplierId||!supplier||supplier.active===false)){alert('Select an active supplier or create one here before recording the inventory payment.');return;}if(transactionType==='loan_repayment'&&(!loanAccountCode||interestAmount<0||interestAmount>amount||((interestAmount>0)&&!interestAccountCode))){alert('Select the loan liability and, when applicable, the interest expense account. Interest cannot exceed the total payment.');return;}if(transactionType==='staff_advance'&&(!staffId||!staff||staff.active===false)){alert('Select an active staff member.');return;}if(transactionType==='customer_refund'&&(!payableId||!refund)){alert('Select an open customer refund payable.');return;}if(!requester){alert('Enter the requester or payee name.');return;}
  var fundingAccountId=fv('pvFundAcct');if(!fundingAccountId||!cashPaymentFundingAccounts().some(function(x){return x.id===fundingAccountId;})){alert('Select the cash, bank or e-wallet account this payment was paid from. If the list is still loading, wait a moment and try again.');return;}
  if(transactionType==='owner_withdrawal')category='owner_draw';
  if(transactionType==='purchase_advance'&&!purpose){alert('Enter what inventory will be purchased or allocated.');return;}
  var fileEl=document.getElementById('pvReceipt'); var file=fileEl&&fileEl.files&&fileEl.files[0];
  if(!file&&!purpose){alert('Attach a receipt or enter a clear explanation for the manager to review.');return;}
  var btn=document.getElementById('pvCreate'); if(btn)btn.disabled=true;
  compressImage(file,function(img){
    nextVoucherNo(function(no){
      var a=A();var id=uid('pv_');
      // Receipt images are stored beside the voucher so the voucher list stays small (Sep 2026).
       var createdAt=Date.now(),controlledPosting=['loan_repayment','staff_advance','customer_refund'].indexOf(transactionType)>=0,writes={},authz=window.__accazaAuthz||{};writes['pettyCashVouchers/'+id]={voucherNo:no,date:date,amount:amount,transactionType:transactionType,category:transactionType==='purchase_advance'?'Supplier payment pending inventory allocation':category,supplierId:transactionType==='purchase_advance'?supplierId:'',supplierName:transactionType==='purchase_advance'?requester:'',requesterName:requester,recipient:requester,purpose:purpose,remainingAmount:['purchase_advance','staff_advance'].indexOf(transactionType)>=0?amount:null,liquidatedAmount:transactionType==='staff_advance'?0:null,fundingAccountId:fundingAccountId,debitAccountCode:loanAccountCode,interestAmount:interestAmount,interestAccountCode:interestAccountCode,staffId:staffId,staffName:transactionType==='staff_advance'?requester:'',payableId:payableId,payableType:transactionType==='customer_refund'?'customer_change_refund':'',conversionMovementId:controlledPosting?'controlled_pending':'',approverName:approver,hasReceipt:!!img,status:'pending',createdBy:(activeShift&&activeShift.staff)||'Admin',createdByUid:authz.uid||'',createdAt:createdAt,schemaVersion:3};if(img)writes['pettyCashReceipts/'+id]={meta:{createdAt:createdAt,bytes:img.length},image:img};
      a.update(a.ref(a.db),writes).then(function(){window.__posLog('petty-create',no,peso(amount));renderPetty();}).catch(function(e){alert('Could not save voucher: '+e);if(btn)btn.disabled=false;});
    });
  });
}
function approveVoucher(id){
  var v=pettyVouchers[id]; if(!v||v.status!=='pending')return;
  if(!v.receiptImg&&!v.hasReceipt&&!(v.purpose||'').trim()){alert('Add a clear explanation or attach a receipt before approval.');return;}
  var a=A();if(!a.managePettyVoucher||!a.managerApproval){alert('Cash-payment approval service is not available. Refresh the portal.');return;}
  a.managerApproval('approve_petty_voucher',id,Number(v.amount)||0,'Approve '+(v.voucherNo||('cash voucher for '+(v.recipient||v.requesterName||'payee')))).then(function(ap){return a.managePettyVoucher({action:'approve',voucherId:id,approvalId:ap.approvalId});}).then(function(){window.__posLog('petty-approve',v.voucherNo,peso(v.amount));alert(v.transactionType==='purchase_advance'?'Supplier payment approved. Finance Books will post the selected cash account and the advance will be available in Purchases for allocation.':'Voucher approved.');}).catch(function(e){if(String((e&&e.message)||e).indexOf('cancelled')<0)alert('Approval failed: '+((e&&e.message)||e));});
}
function rejectVoucher(id){
  var v=pettyVouchers[id]; if(!v||v.status!=='pending')return;
  var a=A();if(!a.managePettyVoucher||!a.managerApproval){alert('Cash-payment approval service is not available. Refresh the portal.');return;}
  F().run({title:'Reject cash-payment voucher',subtitle:v.voucherNo+' · '+peso(v.amount),submitLabel:'Request rejection approval',busyLabel:'Processing…',fields:[{name:'reason',label:'Rejection reason',type:'textarea',required:true,maxLength:300,placeholder:'Explain why this voucher is being rejected'}]},function(x){return a.managerApproval('reject_petty_voucher',id,Number(v.amount)||0,x.reason).then(function(ap){return a.managePettyVoucher({action:'reject',voucherId:id,reason:x.reason,approvalId:ap.approvalId});}).then(function(){window.__posLog('petty-reject',v.voucherNo,x.reason);});}).then(function(){alert('Voucher rejected.');}).catch(function(e){/* Audit A-17: errors inside the dialog show there; anything after it is shown, never swallowed */if(e&&e.code==='cancelled')return;alert('Something went wrong after this step: '+((e&&e.message)||e)+'\nCheck the record before trying again.');});
}
function voidVoucher(id){
  var v=pettyVouchers[id]; if(!v||v.status!=='approved'||v.voided)return;
  var a=A();if(!a.managePettyVoucher||!a.managerApproval){alert('Cash-payment approval service is not available. Refresh the portal.');return;}
  var today=window.AccazaDate.key();F().run({title:'Void cash-payment voucher',subtitle:v.voucherNo+' · '+peso(v.amount),submitLabel:'Request void approval',busyLabel:'Processing…',fields:[{name:'accountingDate',label:'Posting date',type:'date',required:true,min:v.date||'',max:today,value:v.date||today,help:'Use the original date for an invalid entry, or the later date when a valid payment was actually reversed.'},{name:'reason',label:'Void reason',type:'textarea',required:true,maxLength:300,placeholder:'Explain why this approved voucher must be voided'}]},function(x){var change={accountingDate:x.accountingDate,amount:Number(v.amount)||0,reason:x.reason};return a.managerApproval('void_petty_voucher',id,Number(v.amount)||0,x.reason,{change:change}).then(function(ap){return a.managePettyVoucher({action:'void',voucherId:id,accountingDate:x.accountingDate,reason:x.reason,approvalId:ap.approvalId});}).then(function(){window.__posLog('petty-void',v.voucherNo,x.reason+' · posting date '+x.accountingDate);});}).then(function(){alert(!v.fundingAccountId||v.fundingAccountId==='undeposited'?'Voucher voided and Undeposited Collection cash restored on the selected posting date.':'Voucher voided. The amount was returned to the bank / cash account on the selected posting date.');}).catch(function(e){/* Audit A-17: errors inside the dialog show there; anything after it is shown, never swallowed */if(e&&e.code==='cancelled')return;alert('Something went wrong after this step: '+((e&&e.message)||e)+'\nCheck the record before trying again.');});
}
function correctVoucherReversalDate(id){var v=pettyVouchers[id];if(!v||!v.voided)return;var a=A(),today=window.AccazaDate.key();F().run({title:'Correct cash-payment reversal date',subtitle:(v.voucherNo||id)+' · '+peso(v.amount)+'. Amount and accounts stay unchanged.',submitLabel:'Save date correction',busyLabel:'Updating date…',fields:[{name:'accountingDate',label:'Accounting date',type:'date',required:true,min:v.date||'',max:today,value:v.reversalAccountingDate||v.date||today},{name:'reason',label:'Reason for date correction',type:'textarea',required:true,maxLength:300,value:'Correct reversal date to match the intended accounting period'}]},function(x){return a.managePettyVoucher({action:'correct_reversal_date',voucherId:id,expectedRevision:Math.max(0,Math.trunc(Number(v.reversalAccountingDateRevision)||0)),accountingDate:x.accountingDate,reason:x.reason});}).then(function(){alert('Cash-payment reversal date corrected. Finance Books, cash/custody records and close summaries now use the selected date.');}).catch(function(e){if(String((e&&e.message)||e).indexOf('cancelled')<0)alert('Could not correct reversal date: '+((e&&e.message)||e));});}
function returnSupplierPayment(id){
  var v=pettyVouchers[id];if(!v||v.transactionType!=='purchase_advance'||v.status!=='approved'||v.voided)return;var remaining=Number(v.remainingAmount!=null?v.remainingAmount:v.amount)||0;if(!(remaining>0)){alert('No unallocated balance remains.');return;}var a=A();F().run({title:'Return unallocated supplier payment',subtitle:(v.recipient||'Supplier')+' · '+peso(remaining)+' will return to Undeposited Collection.',submitLabel:'Request approval & record return',busyLabel:'Recording return…',fields:[{name:'reason',label:'Return reason / reference',type:'textarea',required:true,maxLength:300}]},function(x){return a.managerApproval('return_supplier_payment',id,remaining,x.reason).then(function(ap){return a.managePettyVoucher({action:'return',voucherId:id,reason:x.reason,approvalId:ap.approvalId});});}).then(function(){alert('Unallocated payment returned to Undeposited Collection and Finance Books.');}).catch(function(e){if(String((e&&e.message)||e).indexOf('cancelled')<0)alert('Could not record return: '+((e&&e.message)||e));});
}
function addReplenishment(){
  var amt=Number(fv('prAmount'))||0; if(!(amt>0)){alert('Enter an amount greater than zero.');return;}
  var source=fv('prSource');if(source==='register'&&activeShift&&activeShift.floatSource==='cashless')return alert('A cashless booth cannot fund a replenishment.'); var note=(fv('prNote')||'').trim(); var a=A();
  // Audit SEC-05: the entry is stamped with the server's time and saved before any drawer pay-out, so a
  // refused write can never leave a pay-out with no Revolving Fund record behind it.
  a.set(a.ref(a.db,'pettyCashReplenishments/'+uid('pr_')),{amount:amt,source:source,note:note,by:(activeShift&&activeShift.staff)||'Admin',ts:{'.sv':'timestamp'},clientTs:Date.now(),date:window.AccazaDate.key()}).then(function(){
  if(source==='register'){
    if(!activeShift){alert('Recorded to the Revolving Fund. No shift is open, so no register drawer pay-out was posted.');}
    else{ var po=(activeShift.payOuts||[]).slice(); var poEntry={amount:amt,reason:'Revolving Fund replenish',type:'revolving_fund_replenishment',ts:Date.now()};
      if(denomTrackingOnR()){ var mc=makeChangeD(amt,drawerNow()); poEntry.denoms=mc.denoms; saveDrawer(subD(drawerNow(),mc.denoms)); if(!mc.ok)alert('Note: the drawer can’t provide exactly '+peso(amt)+' (short '+peso(mc.short)+'). Recorded the closest notes removed — reconcile at count.'); }
      po.push(poEntry); a.update(a.ref(a.db,'shifts/'+activeShift.id),{payOuts:po}); a.update(a.ref(a.db,(window.posRegisterPath||'posActiveShift')),{payOuts:po}); }
  }
  window.__posLog('petty-replenish',source,peso(amt));
  }).catch(function(e){alert('The replenishment was NOT recorded and no drawer pay-out was posted: '+((e&&e.message)||e));});
}
function voucherReceipt(id,v){if(v&&v.receiptImg)return Promise.resolve(v.receiptImg);if(!v||!v.hasReceipt)return Promise.resolve('');var sourceId=v.receiptSourceVoucherId||id,sourceVoucher=sourceId!==id&&pettyVouchers[sourceId];if(sourceVoucher&&sourceVoucher.receiptImg)return Promise.resolve(sourceVoucher.receiptImg);var a=A();return a.get(a.ref(a.db,'pettyCashReceipts/'+sourceId+'/image')).then(function(s){return String(s.val()||'');}).catch(function(){return '';});}
function safeReceiptSrc(s){s=String(s||'');return /^data:image\/(?:jpeg|png|webp);base64,/i.test(s)?s:'';}
function showVoucherReceipt(id){
  var v=pettyVouchers[id];if(!v)return;
  var w=window.open('','_blank','width=520,height=720');if(!w){alert('Allow pop-ups to view the receipt.');return;}
  w.document.write('<title>Receipt '+esc(v.voucherNo||'')+'</title><p style="font-family:Arial,sans-serif">Loading receipt…</p>');
  voucherReceipt(id,v).then(function(src){src=safeReceiptSrc(src);w.document.body.innerHTML=src?'<img style="max-width:100%" alt="Receipt" src="'+src+'">':'<p style="font-family:Arial,sans-serif">Receipt image is unavailable.</p>';});
}
function printVoucher(id){
  var v=pettyVouchers[id]; if(!v)return;
  var w=window.open('','_blank','width=420,height=640'); if(!w){alert('Allow pop-ups to print the voucher.');return;}
  voucherReceipt(id,v).then(function(img){img=safeReceiptSrc(img);
  w.document.write('<html><head><title>'+esc(v.voucherNo||'Cash Voucher')+'</title><style>*{font-family:Arial,sans-serif;color:#000;}body{padding:18px;}h2{text-align:center;margin:2px 0;}table{width:100%;border-collapse:collapse;margin-top:8px;}td{padding:4px 2px;vertical-align:top;}hr{border:none;border-top:1px dashed #000;}img{max-width:100%;margin-top:8px;border:1px solid #ccc;}.sig{margin-top:34px;display:flex;justify-content:space-between;}.sig div{width:45%;border-top:1px solid #000;text-align:center;font-size:11px;padding-top:3px;}@media print{button{display:none;}}</style></head><body>'
    +'<h2>Accaza Coffee House</h2><div style="text-align:center;font-weight:bold;">CASH VOUCHER</div><hr>'
    +'<table><tr><td>Voucher No.</td><td style="text-align:right;font-weight:bold;">'+esc(v.voucherNo||'Awaiting approval')+'</td></tr>'
    +'<tr><td>Date</td><td style="text-align:right;">'+esc(v.date||'')+'</td></tr>'
    +'<tr><td>Amount</td><td style="text-align:right;font-weight:bold;">'+peso(v.amount)+'</td></tr>'
    +'<tr><td>Category</td><td style="text-align:right;">'+esc(v.category||'')+'</td></tr>'
    +'<tr><td>Requested by</td><td style="text-align:right;">'+esc(v.requesterName||'')+'</td></tr>'
    +'<tr><td>Approved by</td><td style="text-align:right;">'+esc(v.approvedBy||v.approverName||'')+'</td></tr>'
    +'<tr><td>Status</td><td style="text-align:right;">'+(v.voided?'VOID':esc(v.status||''))+'</td></tr></table>'
    +(img?'<div style="font-size:11px;margin-top:8px;">Receipt:</div><img src="'+img+'"/>':'')
    +'<div class="sig"><div>Received by</div><div>Approved by</div></div>'
    +'<div style="text-align:center;margin-top:16px;"><button onclick="window.print()">Print</button></div>'
    +'</body></html>'); w.document.close();
  });
}
function exportPetty(){
  if(!window.XLSX){alert('Excel library still loading — try again.');return;}
  var keepSettlement=(document.getElementById('pvType')||{}).value==='ap_settlement';
  var bal=pettyBalance();
  var aoa=[['voucherNo','date','amount','category','requester','approvedBy','status','voided','createdBy']];
  Object.keys(pettyVouchers).map(function(k){return pettyVouchers[k];}).sort(function(a,b){return (a.createdAt||0)-(b.createdAt||0);}).forEach(function(v){aoa.push([v.voucherNo||'',v.date||'',Number(v.amount)||0,v.category||'',v.requesterName||'',v.approvedBy||v.approverName||'',v.status||'',v.voided?'yes':'',v.createdBy||'']);});
  aoa.push([]);aoa.push(['Opening',bal.opening]);aoa.push(['Replenishments',bal.replen]);aoa.push(['Disbursements',bal.disb]);aoa.push(['Remaining',bal.remaining]);
  var wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(aoa),'PettyCash');
  XLSX.writeFile(wb,'accaza-revolving-fund-'+window.AccazaDate.key()+'.xlsx');
}
function archiveOldActivity(){
  if(!confirm('Move activity-log entries older than 60 days to the server-owned archive? Up to 500 entries are processed per click.'))return;
  var a=A();if(!a.archiveActivityLog){alert('3E retention service is not available. Refresh the portal.');return;}
  a.archiveActivityLog().then(function(res){var d=(res&&res.data)||res||{};alert(d.archived?('Archived '+d.archived+' entries.'+(d.hasMore?' Click again to archive the next batch.':'')):'No activity-log entries older than 60 days.');}).catch(function(e){alert('Could not archive activity log: '+((e&&e.message)||e));});
}
function adoptJournalStaffAdvance(){
  var a=A();if(!a.postFinancialCommand||!a.managerApproval){alert('Finance approval service is not available. Refresh the portal.');return;}
  var staffOptions=Object.keys(staffList||{}).filter(function(id){return staffList[id]&&staffList[id].active!==false;}).map(function(id){return {value:id,label:staffList[id].name||id};});
  if(!staffOptions.length){alert('No active staff members are available. Add or reactivate the staff member first.');return;}
  F().run({title:'Adopt journal-created staff advance',subtitle:'Links one existing original Finance Books journal to Cash Payments. It does not pay cash or change the original journal again.',submitLabel:'Request approval & adopt',busyLabel:'Adopting…',fields:[
    {name:'originalMovementId',label:'Original Finance Books journal ID',required:true,maxLength:160,help:'Use the journal ID shown in Finance Books. It must contain only Debit Staff Advances (1120) and Credit one cash, bank, Undeposited Collection, or Revolving Fund account.'},
    {name:'staffId',label:'Staff member',type:'select',required:true,options:staffOptions},
    {name:'amount',label:'Original advance amount ₱',type:'number',required:true,min:0.01,step:0.01,help:'Must exactly equal the Staff Advances debit in the original journal.'},
    {name:'reference',label:'Original payment / receipt reference',required:true,maxLength:120},
    {name:'purpose',label:'Advance purpose',required:true,maxLength:300},
    {name:'reason',label:'Adoption reason',type:'textarea',required:true,maxLength:300,value:'Link existing journal-created staff advance to Cash Payments for controlled liquidation'}
  ]},function(x){var amount=Math.round((Number(x.amount)||0)*100)/100;if(!(amount>0))throw new Error('Enter the original advance amount.');return a.managerApproval('adopt_journal_staff_advance',x.originalMovementId,amount,x.reason).then(function(ap){return a.postFinancialCommand({action:'adopt_journal_staff_advance',commandId:uid('stladv_adopt_'),originalMovementId:x.originalMovementId,staffId:x.staffId,amount:amount,reference:x.reference,purpose:x.purpose,reason:x.reason,approvalId:ap.approvalId});});}).then(function(r){var d=(r&&r.data)||r||{};window.__posLog('staff-advance-adopt-journal',d.voucherId||'',peso(d.amount||0));alert(d.duplicate?'This journal is already linked to its staff advance.':'Journal linked. You can now liquidate it from Cash Payments.');}).catch(function(e){if(String((e&&e.code)||e).indexOf('cancelled')<0&&String((e&&e.message)||e).indexOf('cancelled')<0)alert('Could not adopt staff advance journal: '+((e&&e.message)||e));});
}
function liquidateStaffAdvance(id){
  var v=pettyVouchers[id];if(!v||v.transactionType!=='staff_advance'||v.status!=='approved'||v.voided)return;
  var remaining=Number(v.remainingAmount!=null?v.remainingAmount:v.amount)||0;if(!(remaining>0)){alert('No outstanding balance remains.');return;}
  var a=A();if(!a.managePettyVoucher||!a.managerApproval){alert('Cash-payment approval service is not available. Refresh the portal.');return;}
  F().run({title:'Liquidate staff advance',subtitle:(v.recipient||v.staffName||'Staff')+' · '+peso(remaining)+' outstanding of '+peso(v.amount),submitLabel:'Request approval & record',busyLabel:'Recording…',fields:[
    {name:'settlementType',label:'Settlement type',type:'select',required:true,options:[{value:'cash',label:'Cash repayment'},{value:'payroll_deduction',label:'Payroll deduction — charge Salaries & Wages'},{value:'write_off',label:'Write off — uncollectible (owner/superadmin only)'}]},
    {name:'amount',label:'Amount ₱',type:'number',required:true,max:remaining,step:0.01,value:remaining,help:'Up to '+peso(remaining)+' outstanding.'},
    {name:'date',label:'Date',type:'date',required:true,value:window.AccazaDate.key()},
    {name:'accountId',label:'Received into (cash repayment only)',type:'select',required:false,options:cashPaymentFundingAccounts().map(function(x){return{value:x.id,label:x.name};})},
    {name:'reason',label:'Reference / reason',type:'textarea',required:true,maxLength:300,placeholder:'Required; explain why if this is a write-off'}
  ]},function(x){var amount=Math.round((Number(x.amount)||0)*100)/100;if(!(amount>0))throw new Error('Enter an amount greater than zero.');if(amount>remaining+0.009)throw new Error('Amount cannot exceed the outstanding balance of '+peso(remaining)+'.');var commandId=uid('stladv_');return a.managerApproval('liquidate_staff_advance',id,amount,x.reason).then(function(ap){return a.managePettyVoucher({action:'liquidate',voucherId:id,commandId:commandId,settlementType:x.settlementType,amount:amount,date:x.date,accountId:x.accountId,reason:x.reason,approvalId:ap.approvalId});});}).then(function(){window.__posLog('staff-advance-liquidate',v.voucherNo,peso(remaining));alert('Settlement recorded.');}).catch(function(e){if(String((e&&e.code)||e).indexOf('cancelled')<0&&String((e&&e.message)||e).indexOf('cancelled')<0)alert('Could not record settlement: '+((e&&e.message)||e));});
}
function reverseStaffAdvanceSettlement(id){
  var v=pettyVouchers[id];if(!v||v.transactionType!=='staff_advance')return;
  var rows=Object.keys(v.settlements||{}).map(function(k){return Object.assign({id:k},v.settlements[k]);}).filter(function(s){return !s.reversedAt;});
  if(!rows.length){alert('No active settlements to reverse.');return;}
  var a=A();if(!a.managePettyVoucher||!a.managerApproval){alert('Cash-payment approval service is not available. Refresh the portal.');return;}
  F().run({title:'Reverse staff advance settlement',subtitle:(v.recipient||v.staffName||'Staff')+' · Super Admin only',submitLabel:'Request approval & reverse',busyLabel:'Reversing…',fields:[
    {name:'settlementId',label:'Settlement to reverse',type:'select',required:true,options:rows.map(function(s){return {value:s.id,label:(s.type==='cash'?'Cash repayment':s.type==='payroll_deduction'?'Payroll deduction':'Write-off')+' · '+peso(s.amount)+' · '+(s.date||'')};})},
    {name:'date',label:'Reversal date',type:'date',required:true,value:window.AccazaDate.key()},
    {name:'reason',label:'Reversal reason',type:'textarea',required:true,maxLength:300,placeholder:'Required: explain why this settlement is being reversed'}
  ]},function(x){var chosen=rows.filter(function(s){return s.id===x.settlementId;})[0];if(!chosen)throw new Error('Select a settlement to reverse.');return a.managerApproval('reverse_staff_advance_settlement',id,Number(chosen.amount)||0,x.reason).then(function(ap){return a.managePettyVoucher({action:'reverse_settlement',voucherId:id,settlementId:x.settlementId,date:x.date,reason:x.reason,approvalId:ap.approvalId});});}).then(function(){window.__posLog('staff-advance-reverse-settlement',v.voucherNo,'');alert('Settlement reversed.');}).catch(function(e){if(String((e&&e.code)||e).indexOf('cancelled')<0&&String((e&&e.message)||e).indexOf('cancelled')<0)alert('Could not reverse settlement: '+((e&&e.message)||e));});
}
// Retired (Oct 2026). Releasing purchase cash from the drawer posted no Finance Books entry
// after drawer funding was retired, so applying the advance later credited Supplier Advances
// (1115) with nothing behind it. The dead body that wrote `shifts/<id>/payOuts` purchase
// advances is removed so the route cannot be revived by deleting one guard line. Supplier
// payments are created in Cash Payments and funded from Undeposited Collection, Cash on Hand or
// a bank account, which posts the advance and makes it allocatable in Purchases.
function purchaseCashAdvance(){ alert('Supplier payments now come from Undeposited Collection. Open the Cash Payments tab, choose "Supplier advance", then itemize it in Purchases.'); }
