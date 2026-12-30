
/* ══════════ PLATFORM PAYOUT RECONCILIATION ══════════ */
function poGross(o){return Number(o.grossPlatform||o.subtotal||o.total)||0;}
function poNet(o){return (o.netPlatform!=null)?(Number(o.netPlatform)||0):(poGross(o)-(Number(o.commission)||0)-(Number(o.platformDiscount)||0)-(Number(o.platformWht)||0)-(Number(o.platformVat)||0)-(Number(o.platformAdsMarketing)||0)-(Number(o.platformMarketingFee)||0));}
function poGrabDeductions(o){
  o=o||{};var mapped=o.platformMerchantPromo!=null||o.platformDeliveryFeeDiscount!=null,promo=mapped?(Number(o.platformMerchantPromo)||0):0,delivery=mapped?(Number(o.platformDeliveryFeeDiscount)||0):0;
  if(!mapped){(o.platformDiscountLines||[]).forEach(function(d){var amount=Number(d.amount)||0,category=String(d.category||'').toLowerCase(),label=String(d.type||'').toLowerCase();if(category==='delivery_fee_discount'||label.indexOf('delivery fee')>-1)delivery+=amount;else promo+=amount;});if(!(o.platformDiscountLines||[]).length)promo=Number(o.platformDiscount)||0;}
  return{merchantPromo:Math.round(promo*100)/100,deliveryFeeDiscount:Math.round(delivery*100)/100};
}
function refNorm(s){return String(s||'').toUpperCase().replace(/[^A-Z0-9]/g,'');}
function refEq(a,b){var x=refNorm(a),y=refNorm(b);if(!x||!y)return false;if(x===y)return true;var lo=x.length<y.length?x:y,hi=x.length<y.length?y:x;return lo.length>=5&&hi.slice(-lo.length)===lo;}
function poChannelKey(value){var key=String(value||'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');return key==='grabfood'?'grabfood':key==='foodpanda'?'foodpanda':'';}
function settledPayoutOrderIds(){var ids={};Object.keys(payoutsMap).forEach(function(k){var p=payoutsMap[k]||{};if(p.reversed)return;(p.orderIds||[]).forEach(function(id){if(id)ids[id]=k;});});return ids;}
function platEntries(){var out=[];Object.keys(ordersMap).forEach(function(k){var o=ordersMap[k];if(o&&o.source==='pos'&&o.channel&&o.channel!=='instore'&&!o.voided)out.push({key:k,node:'orders',o:o});});Object.keys(archMap).forEach(function(k){var o=archMap[k];if(o&&o.source==='pos'&&o.channel&&o.channel!=='instore'&&!o.voided)out.push({key:k,node:'archivedOrders',o:o});});return out;}
function poOrderStamp(o){return Number(o&&o.completedAt)||Number(o&&o.receivedAt)||Number(o&&o.timestamp)||Date.parse(o&&o.date)||0;}
function payoutPeriodBounds(from,to){
  if(!from||!to)return null;
  var start=dayStart(from),end=dayStart(to)+86400000-1;
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>end)throw new Error('Choose a valid From and To date.');
  if(end-start>93*86400000)throw new Error('Platform payout detail is limited to 93 days. Choose a shorter range.');
  return{key:String(from)+':'+String(to),startAt:start,endAt:end};
}
function payoutQueueEntries(current,live,archived){
  var out=[],seen={};
  // Freshly read rows win over the portal's in-memory copies: a reversed payout or a
  // re-read order must become visible again on Reload instead of being hidden by a stale snapshot.
  [[live||{},'orders'],[archived||{},'archivedOrders'],[current||{},'orders']].forEach(function(pair){Object.keys(pair[0]).forEach(function(k){var o=pair[0][k],id=String(o&&o.id||k),channel=poChannelKey(o&&o.channel);if(!o||o.archivePending||seen[id]||o.source!=='pos'||!channel||o.voided||(o.settlementStatus||'unsettled')==='settled')return;seen[id]=1;out.push({key:k,node:pair[1],o:o.channel===channel?o:Object.assign({},o,{channel:channel})});});});
  return out;
}
// The same rule the server settles by: punctuation and leading zeros do not make a different platform number.
function payoutRefKey(ch,ref){var compact=refNorm(ref),m=compact.match(ch==='grabfood'?/^GF0*(\d+)$/:/^FP0*(\d+)$/);return m?(ch==='grabfood'?'GF':'FP')+(m[1].replace(/^0+/,'')||'0'):compact;}
function duplicatePayoutOrders(ch,entries){var by={};entries.forEach(function(e){var key=payoutRefKey(ch,e.o.platformRef||e.o.id||e.key);if(key)(by[key]=by[key]||[]).push(e);});return Object.keys(by).map(function(k){return by[k];}).filter(function(rows){return rows.length>1;});}
function payoutPeriodReady(bounds){return !!(bounds&&poAppliedRange===bounds.key&&poQueue.complete&&!poQueue.loading&&!poQueue.error);}
function poUnsettled(ch,entries){var paid=settledPayoutOrderIds();return(entries||platEntries()).filter(function(e){var id=e.o.id||e.key;return e.o.channel===ch&&(e.o.settlementStatus||'unsettled')!=='settled'&&!paid[id];});}
var PO_UNSETTLED_PAGE_SIZE=200,PO_UNSETTLED_MAX_PAGES=100,PO_CHANNEL_QUERY_VARIANTS={grabfood:['grabfood','GrabFood','GRABFOOD','Grab Food','grab-food','Grab-Food','grab_food','Grab_Food','Grab.Food'],foodpanda:['foodpanda','FoodPanda','FOODPANDA','Food Panda','food-panda','Food-Panda','food_panda','Food_Panda','Food.Panda']};
function poLegacyUnsettled(o,ch){return !!o&&!o.archivePending&&o.source==='pos'&&poChannelKey(o.channel)===ch&&(o.settlementStatus==null||o.settlementStatus==='')&&!o.payoutId&&!o.voided;}
function loadUnsettledPath(a,path){
  var rows={},before=null,pages=0;
  function next(){
    if(++pages>PO_UNSETTLED_MAX_PAGES)return Promise.reject(new Error('The unsettled queue is larger than the safe reload limit. Settle older payouts or contact support.'));
    var base=a.ref(a.db,path),q=before==null?a.query(base,a.orderByChild('settlementStatus'),a.startAt('unsettled'),a.endAt('unsettled'),a.limitToLast(PO_UNSETTLED_PAGE_SIZE+1)):a.query(base,a.orderByChild('settlementStatus'),a.startAt('unsettled'),a.endBefore('unsettled',before),a.limitToLast(PO_UNSETTLED_PAGE_SIZE+1));
    return a.get(q).then(function(snap){var page=[];snap.forEach(function(child){page.push({key:child.key,value:child.val()||{}});});var hasOlder=page.length>PO_UNSETTLED_PAGE_SIZE;if(hasOlder)page.shift();page.forEach(function(row){rows[row.key]=row.value;});if(!hasOlder)return rows;before=page[0]&&page[0].key;if(!before)throw new Error('The unsettled queue cursor did not advance.');return next();});
  }
  return next();
}
function loadLegacyUnsettledPath(a,path,queryChannel,ch){
  var rows={},before=null,pages=0;
  function next(){
    if(++pages>PO_UNSETTLED_MAX_PAGES)return Promise.reject(new Error('The legacy '+ch+' order history is larger than the safe reload limit. Contact support before settling this payout.'));
    // download-ok: manual/once-per-session compatibility read. The channel index
    // limits this to GrabFood or FoodPanda history; only legacy blank-status rows
    // are retained, so normalized orders continue using the cheaper open query.
    var base=a.ref(a.db,path),q=before==null?a.query(base,a.orderByChild('channel'),a.startAt(queryChannel),a.endAt(queryChannel),a.limitToLast(PO_UNSETTLED_PAGE_SIZE+1)):a.query(base,a.orderByChild('channel'),a.startAt(queryChannel),a.endBefore(queryChannel,before),a.limitToLast(PO_UNSETTLED_PAGE_SIZE+1));
    return a.get(q).then(function(snap){var page=[];snap.forEach(function(child){page.push({key:child.key,value:child.val()||{}});});var hasOlder=page.length>PO_UNSETTLED_PAGE_SIZE;if(hasOlder)page.shift();page.forEach(function(row){if(poLegacyUnsettled(row.value,ch))rows[row.key]=row.value;});if(!hasOlder)return rows;before=page[0]&&page[0].key;if(!before)throw new Error('The legacy '+ch+' queue cursor did not advance.');return next();});
  }
  return next();
}
function loadUnsettledNode(a,path){var legacy=[];Object.keys(PO_CHANNEL_QUERY_VARIANTS).forEach(function(ch){PO_CHANNEL_QUERY_VARIANTS[ch].forEach(function(queryChannel){legacy.push(loadLegacyUnsettledPath(a,path,queryChannel,ch));});});return Promise.all([loadUnsettledPath(a,path)].concat(legacy)).then(function(parts){return Object.assign.apply(Object,[{}].concat(parts.slice(1)).concat([parts[0]]));});}
function loadPayoutQueue(force){
  if(!force&&(poQueue.loading||(poQueue.complete&&!poQueue.error)))return Promise.resolve(poQueue.complete);
  var a=A(),request=poQueue.request+1;
  if(!a||!a.get||!a.query||!a.orderByChild||!a.startAt||!a.endAt||!a.endBefore||!a.limitToLast){poQueue={live:{},archived:{},loading:false,error:'Unsettled-order reader is unavailable. Refresh the portal.',complete:false,request:request};renderPayouts();return Promise.resolve(false);}
  poQueue={live:{},archived:{},loading:true,error:'',complete:false,request:request};renderPayouts();
  // Load live first, then archive. Orders move only in that direction, so a
  // concurrent archive is present in at least one result and dedupes by ID.
  return loadUnsettledNode(a,'orders').then(function(live){return loadUnsettledNode(a,'archivedOrders').then(function(archived){return[live,archived];});}).then(function(results){
    if(request!==poQueue.request)return false;
    poQueue={live:results[0]||{},archived:results[1]||{},loading:false,error:'',complete:true,request:request};renderPayouts();return true;
  }).catch(function(error){if(request!==poQueue.request)return false;poQueue={live:{},archived:{},loading:false,error:String(error&&error.message||error),complete:false,request:request};renderPayouts();return false;});
}
function applyPayoutDates(){
  var bounds;try{bounds=payoutPeriodBounds(poFrom,poTo);}catch(error){poAppliedRange='';renderPayouts();return Promise.resolve(false);}
  if(!bounds){poAppliedRange='';renderPayouts();return Promise.resolve(false);}
  var ready=poQueue.complete&&!poQueue.loading&&!poQueue.error?Promise.resolve(true):loadPayoutQueue(false);
  return ready.then(function(ok){if(ok){poAppliedRange=bounds.key;renderPayouts();}return ok;});
}
var poReloadNote='',poReloadFailed=false;
function refreshPayoutPeriod(){
  return loadPayoutQueue(true).then(function(ok){
    if(ok){
      var entries=payoutQueueEntries(ordersMap,poQueue.live,poQueue.archived),stamps=entries.map(function(e){return poOrderStamp(e.o);}).filter(function(t){return t>0;}).sort(function(a,b){return a-b;}),applied='';poReloadFailed=false;
      if(stamps.length&&stamps[stamps.length-1]-stamps[0]<=93*86400000){poFrom=businessDate(stamps[0]);poTo=businessDate(stamps[stamps.length-1]);poAppliedRange=poFrom+':'+poTo;applied=' Showing '+poFrom+' to '+poTo+'.';}else if(stamps.length){poAppliedRange='';applied=' All orders loaded; choose and apply a period of 93 days or less to settle them in batches.';}
      poReloadNote='Unsettled queue reloaded at '+new Date().toLocaleTimeString('en-PH',{hour:'numeric',minute:'2-digit',second:'2-digit'})+' — '+PO_CHANNELS.map(function(d){return entries.filter(function(e){return e.o.channel===d.k;}).length+' '+d.lbl;}).join(', ')+' order(s) awaiting settlement.'+applied;
    }else{
      var why=String(poQueue.error||'the reader returned no result').replace(/\.+$/,'');poReloadFailed=true;poReloadNote='Could not reload the unsettled queue — '+why+'. Nothing was changed; try Reload again.';
    }
    renderPayouts();
    return ok;
  });
}
window.reloadUnsettledPlatformOrders=function(btn){if(!btn||btn.disabled)return;var old=btn.textContent;btn.disabled=true;btn.textContent='Reloading…';refreshPayoutPeriod().finally(function(){btn.disabled=false;btn.textContent=old;btn.focus();});};
// The Platform Payouts tick is the permission (30 Dec 2026): nobody is asked for a manager sign-in on
// this page, and the server checks the tick on every action. Managers keep their silent approval.
function payoutApproval(action,sourceId,amount,reason,options){var z=window.__accazaAuthz;return z&&z.isPrivileged?A().managerApproval(action,sourceId,amount,reason,options):Promise.resolve({approvalId:null});}
// Platform rates for a re-key: live POS Settings when this page already holds them, else one small
// read of posSettings/channels (bounded: two channel rows). A failed read falls back to the default
// rates; the server reads them again. The read is cached for the page and capped at 1.5 s, so an
// offline device still opens the form.
var platformChannelSettingsRead=null;
function platformChannelSettings(){
  if(window.__posSettings)return Promise.resolve(window.__posSettings.channels||null);
  var a=A();if(!a||!a.get)return Promise.resolve(null);
  if(!platformChannelSettingsRead){
    platformChannelSettingsRead=Promise.race([
      Promise.resolve(a.get(a.ref(a.db,'posSettings/channels'))).then(function(s){return s&&s.val();}),
      new Promise(function(resolve){setTimeout(function(){resolve(null);},1500);})
    ]).then(function(v){if(v==null)platformChannelSettingsRead=null;return v;},function(){platformChannelSettingsRead=null;return null;});
  }
  return platformChannelSettingsRead;
}
// One form at a time: a second click while the rates load must not open a second re-key form.
var reKeyOpening=false;
function reKeyMissedOrder(ch,chLbl){
  if(reKeyOpening)return Promise.resolve();reKeyOpening=true;
  return platformChannelSettings().then(function(settings){reKeyOpening=false;reKeyMissedOrderWithSettings(ch,chLbl,settings);}).catch(function(e){reKeyOpening=false;alert('The re-key form could not open: '+((e&&e.message)||String(e))+'.');});
}
// Says why an order number cannot be re-keyed, or '' when it looks free. It looks at the orders this
// page holds, then the number index. An account that cannot read the index still gets the server's check.
function reKeyDuplicate(ch,chLbl,ref){
  var P=window.AccazaPlatformChannels,a=A(),key=payoutRefKey(ch,ref),held=payoutQueueEntries(ordersMap,poQueue.live,poQueue.archived).filter(function(e){return e.o.channel===ch&&payoutRefKey(ch,e.o.platformRef||e.o.id||e.key)===key;})[0];
  if(held)return Promise.resolve(ref+' is already recorded: '+peso(poGross(held.o))+(held.o.date?', '+held.o.date:'')+'. Use Add missed item or Pre-settlement correction to change it.');
  return Promise.race([
    Promise.resolve().then(function(){return a.get(a.ref(a.db,'platformRefIndex/'+ch+'/'+P.refKey(ref)));}).then(function(s){return s&&s.exists()?ref+' is already recorded. A '+chLbl+' order number can only be used once.':'';}),
    new Promise(function(resolve){setTimeout(function(){resolve('');},3000);})
  ]).catch(function(){return '';});
}
function reKeyMissedOrderWithSettings(ch,chLbl,settings){
  var a=A(),P=window.AccazaPlatformChannels;
  if(!window.AccazaFormDialog||!P||!P.deductions){alert('Form service unavailable. Refresh the portal.');return;}
  if(!a||!a.recordPlatformCatchup||!a.managerApproval){alert('Re-key service unavailable. Refresh the portal.');return;}
  var rate=P.rate(ch,settings);
  // Every item is picked from the menu with its size and options, so stock and cost post in full.
  openPlatformItemPicker({a:a,esc:esc,peso:peso,channel:ch,label:chLbl,title:'Re-key a missed '+chLbl+' order',subtitle:'Enter the order number and date, then every item with its size and options. Prices come from Channel Pricing; change any that differ on '+chLbl+'.',submitLabel:'Continue',
    entry:{prefix:P.prefix(ch),placeholder:ch==='grabfood'?'e.g. 123456':'e.g. o7km-49a7',maxDate:window.AccazaDate.key(),rows:P.discountRows(ch),reference:function(v){return P.reference(ch,v);},compute:function(gross,discounts){return P.deductions(ch,gross,discounts,settings);},check:function(v){return reKeyDuplicate(ch,chLbl,P.reference(ch,v));}},
    onSubmit:function(lines,total,keyed){
    var x=P.deductions(ch,total,keyed.discounts,settings);
    return window.AccazaFormDialog.run({
      title:'Record '+keyed.platformRef,
      subtitle:keyed.date+' · '+lines.length+' item line(s)\nGross '+peso(x.gross)+(x.discount?'\nDiscounts -'+peso(x.discount):'')+(x.wht||x.vat?'\nWithholding tax and VAT -'+peso(x.wht+x.vat):'')+'\nBooks the sale, deductions and receivable on the order date, and deducts the stock the items used so their cost is recorded.',
      submitLabel:'Record missed order',
      busyLabel:'Recording…',
      fields:[
        {name:'commission',label:'Commission (₱)'+(rate?(' — '+(rate*100).toFixed(1)+'% of gross'+(ch==='grabfood'&&x.merchantPromo?' less promo':'')):''),type:'number',required:true,min:0,step:'0.01',value:x.commission,help:'Change it only if '+chLbl+' shows a different amount.',validate:function(v){try{P.deductions(ch,total,keyed.discounts,settings,v);return '';}catch(e){return e.message;}}},
        {name:'reference',label:'Reference / reason (audit trail)',type:'text',required:true,maxLength:200,value:'Missed '+chLbl+' order — late entry'}
      ]
    },function(v){
      return payoutApproval('rekey_platform_order',keyed.platformRef,total,v.reference).then(function(ap){
        return a.recordPlatformCatchup({channel:ch,platformRef:keyed.platformRef,date:keyed.date,gross:total,commission:Number(v.commission),commissionRate:rate,discounts:keyed.discounts,reference:v.reference,orderLines:lines,approvalId:ap.approvalId});
      }).then(function(r){return (r&&r.data)||r||{};});
    });
  }}).then(function(d){
    if(!d)return;
    refreshPayoutPeriod();
    alert('Recorded missed '+chLbl+' order '+(d.platformRef||'')+'. Gross '+peso(d.gross||0)+(d.discount?', discounts '+peso(d.discount):'')+', commission '+peso(d.commission||0)+(d.wht||d.vat?', withholding tax and VAT '+peso((d.wht||0)+(d.vat||0)):'')+'. Net receivable '+peso(d.net||0)+' posted and now appears as unsettled.');
  }).catch(function(e){var m=String((e&&e.message)||(e&&e.code)||e);if(m.indexOf('cancelled')<0)alert('Could not record the missed order: '+m);});
}
function voidPayoutOrder(orderId,o){
  if(!window.AccazaFormDialog){alert('Form service unavailable. Refresh the portal.');return;}
  var a=A();
  if(!a||!a.processOrderAdjustment||!a.managerApproval){alert('Void service unavailable. Refresh the portal.');return;}
  if(!o){alert('The order details changed after this payout list was rendered. Reload unsettled orders and try again.');return;}
  var total=Math.round((Number(o.total)||0)*100)/100,refunded=Math.round((Number(o.refundAmount)||0)*100)/100,amount=Math.round(Math.max(0,total-refunded)*100)/100,saleTs=Number(o.completedAt||o.receivedAt||o.timestamp)||Date.now(),postingDate=window.AccazaDate.key(saleTs);
  if(!(amount>0)){alert('This order has no remaining amount to void. Reload unsettled orders and review its current status.');return;}
  window.AccazaFormDialog.run({
    title:'Void order '+orderId,
    subtitle:'Reverses this order’s revenue and platform receivable and removes it from the open list. Use for duplicates or mistaken entries. The voided record is kept for audit.',
    submitLabel:'Void order',
    busyLabel:'Voiding…',
    fields:[{name:'accountingDate',label:'Posting date (original sale date)',type:'date',required:true,min:postingDate,max:postingDate,value:postingDate,help:'A void always posts on the sale date so Finance Books and Admin net sales agree.'},{name:'reason',label:'Void reason',type:'textarea',required:true,maxLength:300,placeholder:'e.g. Duplicate of GF-855'},{name:'confirmed',label:'I confirm this order should be voided',type:'checkbox',required:true}]
  },function(v){
    var change={accountingDate:v.accountingDate,amount:amount,reason:v.reason};return payoutApproval('void',orderId,amount,v.reason,{change:change}).then(function(ap){
      return a.processOrderAdjustment({action:'void',orderId:orderId,accountingDate:v.accountingDate,reason:v.reason,approvalId:ap.approvalId});
    });
  }).then(function(){if(ordersMap[orderId])ordersMap[orderId].voided=true;if(archMap[orderId])archMap[orderId].voided=true;if(poQueue.live[orderId])poQueue.live[orderId].voided=true;if(poQueue.archived[orderId])poQueue.archived[orderId].voided=true;refreshPayoutPeriod();alert('Order '+orderId+' voided. It no longer appears in the open payout list.');}).catch(function(e){var m=String((e&&e.message)||(e&&e.code)||e);if(m.indexOf('cancelled')<0)alert('Could not void the order: '+m);});
}
function reversePayout(payoutId,chLbl){
  if(!window.AccazaFormDialog){alert('Form service unavailable. Refresh the portal.');return;}
  var a=A();
  if(!a||!a.reversePlatformPayout||!a.managerApproval){alert('Reverse service unavailable. Refresh the portal.');return;}
  window.AccazaFormDialog.run({
    title:'Reverse settled '+chLbl+' payout',
    subtitle:'Unwinds this settlement: its orders go back to unsettled and the ledger posting is reversed, so you can re-settle correctly. The payout record is kept and marked reversed.',
    submitLabel:'Reverse payout',
    busyLabel:'Reversing…',
    fields:[{name:'accountingDate',label:'Posting date',type:'date',required:true,max:window.AccazaDate.key(),value:window.AccazaDate.key()},{name:'reason',label:'Reversal reason',type:'textarea',required:true,maxLength:300,placeholder:'e.g. Wrong actual amount / orders included by mistake'},{name:'confirmed',label:'I understand the orders return to unsettled and the posting is reversed',type:'checkbox',required:true}]
  },function(v){
    var change={accountingDate:v.accountingDate,amount:0,reason:v.reason};return payoutApproval('reverse_platform_payout',payoutId,null,v.reason,{change:change}).then(function(ap){
      return a.reversePlatformPayout({payoutId:payoutId,accountingDate:v.accountingDate,reason:v.reason,approvalId:ap.approvalId});
    }).then(function(r){return (r&&r.data)||r||{};});
  }).then(function(d){refreshPayoutPeriod();alert('Payout reversed. '+((d&&d.orderCount)||0)+' order(s) returned to unsettled and can be re-settled.');}).catch(function(e){var m=String((e&&e.message)||(e&&e.code)||e);if(m.indexOf('cancelled')<0)alert('Could not reverse the payout: '+m);});
}
function correctPlatformPresettlement(ch,chLbl,platformRef,entries){
  var a=A();if(!a||!a.correctPlatformPresettlement||!a.managerApproval){alert('Pre-settlement correction service unavailable. Refresh the portal.');return;}
  if(!window.AccazaFormDialog){alert('Form service unavailable. Refresh the portal.');return;}
  var choose=platformRef?Promise.resolve({platformRef:platformRef}):window.AccazaFormDialog.open({title:'Pre-settlement correction',subtitle:'Choose an unsettled '+chLbl+' order from the current list.',submitLabel:'Continue',fields:[{name:'platformRef',label:chLbl+' unsettled order',type:'select',required:true,options:(entries||[]).map(function(e){var o=e.o||{};return{value:o.platformRef||o.id||e.key,label:(o.platformRef||o.id||e.key)+' — '+peso(poGross(o))+' — '+(o.date||'date unavailable')};})}]});
  choose.then(function(v){return a.correctPlatformPresettlement({action:'lookup',channel:ch,platformRef:v.platformRef}).then(function(r){return(r&&r.data)||r||{};});})
  .then(function(found){
    if((found.settlementStatus||'unsettled')==='settled')throw new Error('This order is already settled. Reverse the payout before correcting it.');
    return window.AccazaFormDialog.run({title:'Correct '+found.platformRef+' before settlement',subtitle:'Current gross '+peso(found.gross)+'. Correct the platform reference and verified statement figures. Amount changes update Finance Books; reference-only changes are audit-only. Items, COGS, and inventory do not change.',submitLabel:'Save correction',busyLabel:'Posting correction…',fields:[
      {name:'newPlatformRef',label:'Correct '+chLbl+' order reference',type:'text',required:true,maxLength:60,value:found.platformRef},
      {name:'gross',label:'Verified gross order value (₱)',type:'number',required:true,min:0.01,value:found.gross},
      {name:'commission',label:'Verified commission (₱)',type:'number',required:true,min:0,value:found.commission,validate:function(v,vals){return Number(v)>Number(vals.gross||0)+0.009?'Commission cannot exceed verified gross.':'';}},
      {name:'merchantPromo',label:'Merchant-funded promo (₱)',type:'number',required:true,min:0,value:found.merchantPromo||0},
      {name:'deliveryFeeDiscount',label:'Delivery-fee discount (₱)',type:'number',required:true,min:0,value:found.deliveryFeeDiscount||0},
      {name:'adsMarketing',label:'Marketing / advertisements (₱)',type:'number',required:true,min:0,value:found.adsMarketing||0},
      {name:'marketingFee',label:'Marketing fee (₱)',type:'number',required:true,min:0,value:found.marketingFee||0,validate:function(v,vals){var deductions=Number(vals.commission||0)+Number(vals.merchantPromo||0)+Number(vals.deliveryFeeDiscount||0)+Number(vals.adsMarketing||0)+Number(v||0);return deductions>Number(vals.gross||0)+0.009?'Total verified deductions cannot exceed verified gross.':'';}},
      {name:'reason',label:'Correction reason',type:'textarea',required:true,maxLength:300,value:'Correct cashier entry to '+chLbl+' payout statement'},
      {name:'confirmed',label:'Items and quantities are correct; inventory must remain unchanged',type:'checkbox',required:true}
    ]},function(v){
      var correctedNet=Number(v.gross)-Number(v.commission)-Number(v.merchantPromo)-Number(v.deliveryFeeDiscount)-Number(v.adsMarketing)-Number(v.marketingFee)-Number(found.wht||0)-Number(found.vat||0),difference=Math.round(Math.abs(Number(found.net)-correctedNet)*100)/100;
      return payoutApproval('correct_platform_presettlement',found.orderId,difference,v.reason).then(function(ap){return a.correctPlatformPresettlement({action:'correct',channel:ch,platformRef:found.platformRef,newPlatformRef:v.newPlatformRef,gross:Number(v.gross),commission:Number(v.commission),merchantPromo:Number(v.merchantPromo),deliveryFeeDiscount:Number(v.deliveryFeeDiscount),adsMarketing:Number(v.adsMarketing),marketingFee:Number(v.marketingFee),reason:v.reason,approvalId:ap.approvalId});}).then(function(r){return(r&&r.data)||r||{};});
    });
  }).then(function(d){refreshPayoutPeriod();alert('Corrected '+d.previousPlatformRef+' to '+d.platformRef+' with gross '+peso(d.gross)+'. Net receivable is now '+peso(d.net)+'. '+(d.financialPosted?'Finance Books received the balanced amount correction. ':'The reference-only change required no journal entry. ')+'Sales History and the audit trail were updated; inventory was unchanged.');})
  .catch(function(e){var m=String((e&&e.message)||(e&&e.code)||e);if(m.indexOf('cancelled')<0)alert('Could not apply pre-settlement correction: '+m);});
}
// Add an item the cashier left off an unsettled order: same order, number and shift, and only the difference posts.
function addMissedItem(ch,chLbl,platformRef,entries){
  var a=A();if(!a||!a.correctPlatformPresettlement||!a.managerApproval||!window.AccazaFormDialog){alert('Add missed item is unavailable. Refresh the portal.');return;}
  var unwrap=function(r){return(r&&r.data)||r||{};},requestId='item_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,12);
  var choose=platformRef?Promise.resolve({platformRef:platformRef}):window.AccazaFormDialog.open({title:'Add missed item',subtitle:'Choose the unsettled '+chLbl+' order the item was left off.',submitLabel:'Continue',fields:[{name:'platformRef',label:chLbl+' unsettled order',type:'select',required:true,options:(entries||[]).map(function(e){var o=e.o||{};return{value:o.platformRef||o.id||e.key,label:(o.platformRef||o.id||e.key)+' — '+peso(poGross(o))+' — '+(o.date||'date unavailable')};})}]});
  return choose.then(function(v){return a.correctPlatformPresettlement({action:'lookup',channel:ch,platformRef:v.platformRef}).then(unwrap);}).then(function(found){
    if((found.settlementStatus||'unsettled')==='settled')throw new Error('This order is already settled. Reverse the payout first.');
    if(!found.hasStructuredItems)throw new Error('This order has no recorded items, so an item cannot be added to it.');
    var base=Number(found.gross)-(ch==='grabfood'?Number(found.merchantPromo||0):0),rate=base>0?Math.min(1,Number(found.commission||0)/base):0,share=function(x,added){return Number(found.gross)>0?Math.round(Number(x||0)*added/Number(found.gross)*100)/100:0;};
    return openPlatformItemPicker({a:a,esc:esc,peso:peso,channel:ch,label:chLbl,title:'Add missed item to '+found.platformRef,subtitle:'Pick only what was left off. The recorded order is '+peso(found.gross)+'.',submitLabel:'Continue',onSubmit:function(lines,total){
      return window.AccazaFormDialog.run({title:'Add missed item to '+found.platformRef,subtitle:'Recorded gross '+peso(found.gross)+' + '+peso(total)+' = '+peso(Number(found.gross)+total)+'. The new total must match '+chLbl+'. The order keeps its number and shift.',submitLabel:'Add item',busyLabel:'Posting sale, stock and cost…',fields:[
        {name:'commission',label:'Commission on the added items (₱)',type:'number',required:true,min:0,step:'0.01',value:Math.round(total*rate*100)/100,help:'Filled in at this order\'s own rate.',validate:function(v){return Number(v)>total+0.009?'Commission cannot exceed the price of the items.':'';}},
        {name:'reason',label:'Reason',type:'text',required:true,maxLength:300,value:'Item missed by the cashier'},
        {name:'included',label:'The recorded gross already includes these items',type:'checkbox',help:'Tick only if the amount was corrected earlier. The sale stays the same; only stock and cost post.'}
      ]},function(v){
        var commission=Number(v.commission),cents=function(n){return Math.round(n*100)/100;},net=v.included?0:cents(total-commission-share(found.wht,total)-share(found.vat,total));
        return payoutApproval('correct_platform_presettlement',found.orderId,net,v.reason).then(function(ap){return a.correctPlatformPresettlement({action:'add_items',requestId:requestId,channel:ch,platformRef:found.platformRef,lineItems:lines,commission:commission,amountAlreadyIncluded:!!v.included,reason:v.reason,approvalId:ap.approvalId});}).then(unwrap);
      });
    }});
  }).then(function(d){
    refreshPayoutPeriod();
    alert('Added to '+d.platformRef+': '+d.items+'. Gross is now '+peso(d.gross)+' and net receivable '+peso(d.net)+'. '
      +((d.costPending||[]).length?'Stock and cost are still waiting for: '+d.costPending.map(function(x){return x.itemName;}).join(', ')+'. Finish them in Recipes > Sales awaiting cost.':'Stock and cost of '+peso(d.cost)+' posted.')
      +(d.zReport==='reissued'?' The closed shift\'s Z report was re-issued with a note.':d.zReport==='failed'?' The Z report could not be re-issued; it is listed for review in Shift & Register.':''));
  }).catch(function(e){var m=String((e&&e.message)||(e&&e.code)||e);if(m.indexOf('cancelled')<0)alert('Could not add the missed item: '+m);});
}
function editPayoutMetadata(payoutId){
  var payout=payoutsMap[payoutId]||{},a=A();
  if(!payoutId||!payout.id&&!payoutsMap[payoutId]){alert('This platform payout is no longer available. Refresh the portal and try again.');return;}
  if(!a||!a.setPlatformPayoutDate||!window.AccazaFormDialog){alert('Payout editing is not ready. Refresh the portal and try again.');return;}
  window.AccazaFormDialog.run({title:'Edit payout information',subtitle:'Changing the payout date also updates every linked Finance Books and cash-ledger date. Amounts, linked orders, and the receiving account stay unchanged.',submitLabel:'Save information',busyLabel:'Saving…',fields:[
    {name:'payoutDate',label:'Actual payout date',type:'date',required:true,value:payout.payoutDate||''},
    {name:'platformStatementReference',label:'Platform statement / settlement ID',type:'text',maxLength:120,value:payout.platformStatementReference||'',placeholder:'e.g. Grab settlement ID'},
    {name:'depositReference',label:'Bank transaction / deposit reference',type:'text',maxLength:120,value:payout.depositReference||'',placeholder:'Required when the payout was deposited'},
    {name:'notes',label:'Notes',type:'textarea',maxLength:500,value:payout.notes||'',placeholder:'Optional explanation or supporting detail'}
  ]},function(v){return a.setPlatformPayoutDate({payoutId:payoutId,payoutDate:v.payoutDate||'',platformStatementReference:v.platformStatementReference||'',depositReference:v.depositReference||'',notes:v.notes||''}).then(function(r){return(r&&r.data)||r||{};});}).then(function(d){(window.accazaToast||function(){})(d.financialEffect==='linked_dates_updated'?'Payout information saved. All linked Finance Books dates were updated.':'Payout information saved.','ok');}).catch(function(e){var m=String((e&&e.message)||(e&&e.code)||e);if(m.indexOf('cancelled')<0)alert('Could not save payout information: '+m);});
}
var payoutAuditView=null;function payoutAudit(){return payoutAuditView||(payoutAuditView=createPayoutAudit({state:function(){return{ordersMap:ordersMap,archMap:archMap,payoutsMap:payoutsMap,payoutCashAccounts:payoutCashAccounts};},esc:esc,peso:peso,poGrabDeductions:poGrabDeductions,poGross:poGross,poNet:poNet,varAccounts:varAccounts}));}
function payoutAuditContent(p,printMode){return payoutAudit().content(p,printMode);}
function printPayoutAudit(payoutId){payoutAudit().print(payoutId);}
function renderPayouts(){
  var root=document.getElementById('payoutsRoot');if(!root)return;
  var a=A();
  var mgr=(window.__accazaAuthz||{}).isPrivileged;
  if(a&&mgr){var seed={};DEFAULT_VAR_ACCOUNTS.forEach(function(d){if(!varAcctMap[d.id])seed[d.id]={name:d.name,type:d.type,order:d.order};});if(Object.keys(seed).length)a.update(a.ref(a.db,'platformVarAccounts'),seed).catch(function(){});}
  var ch=poChannel;var chLbl=(PO_CHANNELS.filter(function(d){return d.k===ch;})[0]||{lbl:ch}).lbl;
  var accs=varAccounts();
  var bounds=null,boundsError='';try{bounds=payoutPeriodBounds(poFrom,poTo);}catch(error){boundsError=String(error&&error.message||error);}
  var queueReady=poQueue.complete&&!poQueue.loading&&!poQueue.error,queueEntries=queueReady?payoutQueueEntries(ordersMap,poQueue.live,poQueue.archived):[],rangeReady=payoutPeriodReady(bounds),unset=rangeReady?poUnsettled(ch,queueEntries):[];
  var owingOutstandingCh=Math.round(Object.keys(payoutsMap).reduce(function(sum,k){var p=payoutsMap[k]||{};return (p.channel===ch&&!p.reversed&&(Number(p.owingOutstanding)||0)>0.009)?sum+(Number(p.owingOutstanding)||0):sum;},0)*100)/100;
  var inRange=unset.filter(function(e){var t=poOrderStamp(e.o);return bounds&&t>=bounds.startAt&&t<=bounds.endAt;});
  var expected=inRange.reduce(function(s,e){return s+poNet(e.o);},0);
  var grossSum=inRange.reduce(function(s,e){return s+poGross(e.o);},0);
  var commSum=inRange.reduce(function(s,e){return s+(Number(e.o.commission)||0);},0);
  var promoSum=inRange.reduce(function(s,e){return s+poGrabDeductions(e.o).merchantPromo;},0);
  var deliveryDiscSum=inRange.reduce(function(s,e){return s+poGrabDeductions(e.o).deliveryFeeDiscount;},0);
  var adsMarketingSum=inRange.reduce(function(s,e){return s+(Number(e.o.platformAdsMarketing)||0);},0);
  var marketingFeeSum=inRange.reduce(function(s,e){return s+(Number(e.o.platformMarketingFee)||0);},0);
  var rangeStatus=poQueue.loading?'<div class="az-note" style="margin:.6rem 0;">Loading every unsettled platform order…</div>':poQueue.error?'<div class="az-note" style="margin:.6rem 0;border-color:#d58b8b;background:#fff3f3;"><b>Unsettled queue not loaded:</b> '+esc(poQueue.error)+' Nothing can be settled until it reloads successfully.</div>':!poFrom||!poTo?'<div class="az-note" style="margin:.6rem 0;">The cards above retain every unsettled platform order. Choose both dates, then click <b>Apply dates</b> to reconcile one payout statement.</div>':boundsError?'<div class="az-note" style="margin:.6rem 0;border-color:#d58b8b;background:#fff3f3;">'+esc(boundsError)+'</div>':!rangeReady?'<div class="az-note" style="margin:.6rem 0;border-color:#d8be74;background:#fff9e8;">Dates changed. Click <b>Apply dates</b>. Settlement remains locked until the filter is explicitly applied.</div>':'<div class="az-note" style="margin:.6rem 0;border-color:#7eb697;background:#f1faf4;"><b>Filter applied:</b> '+esc(poFrom)+' to '+esc(poTo)+'. The table is a date-filtered view of the complete unsettled queue.</div>';
  var reloadNote=poReloadNote?'<div class="az-note" style="margin:.6rem 0;border-color:'+(poReloadFailed?'#d58b8b':'#7eb697')+';background:'+(poReloadFailed?'#fff3f3':'#f1faf4')+';">'+esc(poReloadNote)+'</div>':'';
  var recvCards=queueReady?PO_CHANNELS.map(function(d){var u=poUnsettled(d.k,queueEntries),net=u.reduce(function(s,e){return s+poNet(e.o);},0);return '<div style="flex:1;min-width:170px;background:var(--cr);border:1px solid var(--cd);border-radius:8px;padding:0.7rem 0.9rem;"><div style="font-size:0.72rem;color:var(--tl);text-transform:uppercase;letter-spacing:0.05em;">'+esc(d.lbl)+' unsettled receivable · all dates</div><div style="font-size:1.2rem;font-weight:700;color:var(--bd);">'+peso(net)+'</div><div style="font-size:0.72rem;color:var(--tl);">'+u.length+' order(s) remain until settled</div></div>';}).join(''):'<div class="az-note">Unsettled platform receivables are loading.</div>';
  inRange.sort(function(x,y){return poOrderStamp(x.o)-poOrderStamp(y.o);});
  var duplicates=duplicatePayoutOrders(ch,inRange),isDuplicate=[].concat.apply([],duplicates);
  var duplicateBox=duplicates.length?'<div class="az-note" role="alert" style="margin:.6rem 0;border-color:#d58b8b;background:#fff3f3;"><b>Same '+esc(chLbl)+' number used more than once.</b> Correct the wrong number or void the duplicate before settling.'+duplicates.map(function(rows){return '<div style="margin-top:.5rem;">'+rows.map(function(e){var o=e.o,t=poOrderStamp(o);return '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin-top:.25rem;"><button type="button" class="pz-btn sec" data-pogoto="'+inRange.indexOf(e)+'" style="padding:.18rem .55rem;font-size:.75rem;">Go to order</button><span><b>'+esc(o.platformRef||o.id||e.key)+'</b> · '+esc(t?new Date(t).toLocaleString('en-GB',{timeZone:'Asia/Manila',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}):o.date||'date unavailable')+' · '+peso(poGross(o))+' · '+esc(o.id||e.key)+(o.staff?' · '+esc(o.staff):'')+'</span></div>';}).join('')+'</div>';}).join('')+'</div>':'';
  var ordRows=!rangeReady?'<tr><td colspan="11" class="az-note" style="padding:0.7rem;">Apply a complete date period before selecting payout orders.</td></tr>':inRange.length?inRange.map(function(e,i){var o=e.o,pr=o.platformRef||o.id||e.key,d=poGrabDeductions(o),details=window.AccazaSaleDetails||{link:function(id,label){return esc(label);}};return '<tr data-porow="'+i+'"'+(isDuplicate.indexOf(e)>-1?' style="background:#fff3f3;"':'')+'><td style="text-align:center;"><input type="checkbox" style="width:24px;height:24px;vertical-align:middle;" data-poinc="'+i+'" checked/></td><td>'+details.link(i,o.date||'Sale details')+'</td><td><button type="button" data-pocorrect="'+esc(pr)+'" class="pz-btn sec" style="padding:0.18rem 0.48rem;font-size:0.75rem;border-color:#b07a2b;color:#80520f;" title="Correct this unsettled order before settlement">'+esc(pr)+'</button><div>'+details.link(i,o.id||e.key)+'</div></td><td class="r">'+peso(poGross(o))+'</td><td class="r">'+peso(d.merchantPromo)+'</td><td class="r">'+peso(Number(o.commission)||0)+'</td><td class="r">'+peso(d.deliveryFeeDiscount)+'</td><td class="r">'+peso(Number(o.platformAdsMarketing)||0)+'</td><td class="r">'+peso(Number(o.platformMarketingFee)||0)+'</td><td class="r">'+peso(poNet(o))+'</td><td class="r"><button class="pz-btn sec" data-poadd="'+esc(pr)+'" style="padding:0.15rem 0.5rem;font-size:0.72rem;" title="Add an item the cashier left off this order">+ Item</button> <button class="pz-btn warn" data-povoid="'+esc(o.id||e.key)+'" style="padding:0.15rem 0.5rem;font-size:0.72rem;" title="Void this order (e.g. a duplicate)">Void</button></td></tr>';}).join(''):'<tr><td colspan="11" class="az-note" style="padding:0.7rem;">No unsettled '+esc(chLbl)+' orders in this complete period.</td></tr>';
  var allocRows=accs.map(function(ac){var payoutSourced=ac.id==='va_refund'||ac.id==='va_refund_recovery',captured=ac.id==='va_ads'?adsMarketingSum:(ac.id==='va_marketing_success'?marketingFeeSum:0),capturedNote=(ac.id==='va_ads'||ac.id==='va_marketing_success')?'<div style="font-size:0.68rem;color:#256b52;margin-top:0.15rem;">Already captured on selected orders: '+peso(captured)+'. Enter only an additional payout-level amount.</div>':'';return '<tr><td>'+esc(ac.name)+' <span style="font-size:0.7rem;color:var(--tl);">('+ac.type+')</span>'+capturedNote+(payoutSourced?'<div style="font-size:0.68rem;color:var(--tl);margin-top:0.15rem;">Source is recorded automatically from this payout</div>':'')+'</td><td style="width:220px;"><div style="display:flex;gap:0.3rem;align-items:center;"><input class="pz-in" type="number" min="0" step="any" data-alloc="'+esc(ac.id)+'" data-atype="'+ac.type+'" value="" placeholder="Additional only" style="text-align:right;"/><button class="pz-btn sec" data-allocfill="'+esc(ac.id)+'" title="Put the remaining unallocated payout-level amount here to balance" style="padding:0.15rem 0.4rem;font-size:0.72rem;white-space:nowrap;">⚖ Fill</button></div></td></tr>';}).join('');
  var loanAccounts=Object.keys(payoutBooksChart||{}).map(function(code){return Object.assign({code:code},payoutBooksChart[code]||{});}).filter(function(row){return row.active!==false&&row.type==='Liability'&&/^23\d{2}$/.test(String(row.code));}).sort(function(x,y){return String(x.code).localeCompare(String(y.code));});if(ch==='grabfood')allocRows+='<tr><td><b>GrabFood loan repayment</b> <span style="font-size:0.7rem;color:var(--tl);">(liability principal)</span><div style="font-size:0.68rem;color:var(--tl);margin-top:0.15rem;">Reduces the selected loan balance; it is not an expense. Use another expense row only for separately stated interest or fees.</div><select class="pz-in" id="poLoanAccount" style="margin-top:0.35rem;"><option value="">— select loan liability —</option>'+loanAccounts.map(function(row){return '<option value="'+esc(row.code)+'">'+esc(row.code+' · '+(row.name||'Loan liability'))+'</option>';}).join('')+'</select></td><td style="width:220px;"><div style="display:flex;gap:0.3rem;align-items:center;"><input class="pz-in" id="poLoanAmount" type="number" min="0" step="any" value="" placeholder="Principal deducted" style="text-align:right;"/><button class="pz-btn sec" id="poLoanFill" title="Put the remaining payout deduction against the selected GrabFood loan" style="padding:0.15rem 0.4rem;font-size:0.72rem;white-space:nowrap;">⚖ Fill</button></div></td></tr>';
  var hist=Object.keys(payoutsMap).map(function(k){return Object.assign({id:k},payoutsMap[k]);}).filter(function(p){if(p.channel!==ch)return false;var q=refNorm(poAuditSearch);if(!q)return true;var snapshotRefs=(p.orderSnapshots||[]).map(function(row){return row.platformRef||row.orderId||'';}),loan=p.loanRepayment||{};return refNorm([p.id,p.payoutDate,p.platformStatementReference,p.depositReference,loan.accountCode,loan.accountName].concat(p.orderIds||[],snapshotRefs).join(' ')).indexOf(q)>-1;}).sort(function(a,b){return (b.settledAt||0)-(a.settledAt||0);});
  var histRows=hist.length?hist.map(function(p){var reference=p.depositReference||p.platformStatementReference||'—',edit='<button class="pz-btn sec" data-poedit="'+esc(p.id)+'" style="padding:0.15rem 0.5rem;font-size:0.72rem;" title="Edit statement, bank reference and notes">Edit info</button>',group=' data-report-page-group="'+esc(p.id)+'"';return '<tr'+group+(p.reversed?' style="opacity:0.6;"':'')+'><td>'+esc(new Date(p.settledAt||0).toLocaleDateString('en-PH',{year:'numeric',month:'short',day:'numeric'}))+'</td><td>'+(p.reversed?(p.payoutDate?esc(p.payoutDate):'—'):'<input type="date" class="pz-in" data-podate="'+esc(p.id)+'" value="'+esc(p.payoutDate||'')+'" style="padding:0.15rem 0.35rem;font-size:0.74rem;width:140px;" title="Actual payout date from the platform statement"'+(mgr?'':' disabled')+'/>')+'</td><td>'+esc(reference)+'</td><td class="r">'+peso(p.expectedNet)+'</td><td class="r">'+peso(p.actualPayout)+'</td><td class="r '+((Number(p.variance)||0)<0?'az-down':(Number(p.variance)||0)>0?'az-up':'')+'">'+peso(p.variance)+'</td><td class="r">'+((p.orderIds||[]).length)+'</td><td class="r"><button class="pz-btn ok" data-poreview="'+esc(p.id)+'" style="padding:0.15rem 0.5rem;font-size:0.72rem;">Review</button> '+edit+' '+(p.reversed?'<span style="color:var(--tl);font-size:0.72rem;">reversed</span>':'<button class="pz-btn sec" data-porev="'+esc(p.id)+'" style="padding:0.15rem 0.5rem;font-size:0.72rem;border-color:#b46a3a;color:#8a4a1a;" title="Reverse this settlement — orders return to unsettled">Reverse</button>')+'</td></tr><tr id="poAudit_'+esc(p.id)+'"'+group+' style="display:none;"><td colspan="8">'+payoutAuditContent(p,false)+'</td></tr>';}).join(''):'<tr><td colspan="8" class="az-note" style="padding:0.6rem;">No matching settled payouts for '+esc(chLbl)+'.</td></tr>';

  var html='<div class="pz-h">💱 Platform Payout Reconciliation</div>'
    +'<p class="pz-sub">Weekly truth-up per platform. POS gross is booked as revenue and the flat commission as expense; here you enter the <b>actual payout</b> from Grab/Panda and allocate the difference to named accounts. Every peso is explained.</p>'
    +'<div style="display:flex;gap:0.7rem;flex-wrap:wrap;margin-bottom:1rem;">'+recvCards+'</div>'
    +rangeStatus+duplicateBox+reloadNote
    +'<div class="pz-card" style="margin-bottom:1rem;">'
      +'<div style="display:flex;gap:0.8rem;flex-wrap:wrap;align-items:end;margin-bottom:0.8rem;">'
        +'<div><span class="pz-lbl">Platform</span><select class="pz-in" id="poCh">'+PO_CHANNELS.map(function(d){return '<option value="'+d.k+'"'+(d.k===ch?' selected':'')+'>'+d.lbl+'</option>';}).join('')+'</select></div>'
        +'<div><span class="pz-lbl">From</span><input type="date" class="pz-in" id="poFrom" value="'+(poFrom||'')+'"/></div>'
        +'<div><span class="pz-lbl">To</span><input type="date" class="pz-in" id="poTo" value="'+(poTo||'')+'"/></div>'
        +'<button class="pz-btn ok" id="poApply"'+((!poFrom||!poTo||poQueue.loading)?' disabled':'')+'>Apply dates</button>'
        +'<button class="pz-btn sec" id="poReload" type="button" onclick="if(window.reloadUnsettledPlatformOrders)window.reloadUnsettledPlatformOrders(this)"'+(poQueue.loading?' disabled':'')+'>Reload unsettled</button>'
        +'<div style="font-size:0.74rem;color:var(--tl);">The cards keep <b>all</b> unsettled orders. Applied dates only narrow the statement-matching table.</div>'
        +'<div style="margin-left:auto;display:flex;gap:0.4rem;flex-wrap:wrap;"><button class="pz-btn sec" id="poCorrect" style="border-color:#b07a2b;color:#80520f;">✎ Pre-settlement correction</button><button class="pz-btn sec" id="poAddItem" style="border-color:#3a8a6a;color:#256b52;">➕ Add missed item</button><button class="pz-btn sec" id="poReKey" style="border-color:#3a8a6a;color:#256b52;">➕ Re-key missed order</button></div>'
      +'</div>'
      +'<details style="margin-bottom:0.6rem;"><summary style="cursor:pointer;font-weight:600;color:var(--bd);font-size:0.85rem;">📄 Match to payout statement (optional)</summary>'
        +'<div style="margin-top:0.4rem;"><span class="pz-lbl">Paste the order numbers from the '+esc(chLbl)+' payout report (one per line or comma-separated)</span><textarea class="pz-in" id="poStmt" rows="3" placeholder="'+(ch==='grabfood'?'GF-123456, GF-123457, GF-123460':'FP-123456, FP-123457')+'" style="width:100%;font-size:0.8rem;"></textarea><button class="pz-btn sec" id="poMatch" style="margin-top:0.4rem;">Match &amp; tick</button><div id="poMatchInfo" style="font-size:0.78rem;margin-top:0.4rem;"></div></div></details>'
      +'<p class="pz-sub" style="margin-top:0;">Tick only the orders that appear on <b>this</b> payout statement. Untick any that aren’t paid this cycle — they stay unsettled and roll to the next payout automatically.</p>'
      +'<div style="overflow-x:auto;"><table class="pnl-tbl"><thead><tr><th style="text-align:center;"><input type="checkbox" style="width:24px;height:24px;vertical-align:middle;" id="poAll" checked'+(rangeReady?'':' disabled')+' title="Select all"/></th><th>Date</th><th>Order #</th><th class="r">Gross</th><th class="r">Merchant promo</th><th class="r">Commission</th><th class="r">Delivery discount</th><th class="r">Marketing / adverts</th><th class="r">Marketing fee</th><th class="r">Expected net</th><th></th></tr></thead><tbody>'+ordRows
        +'<tr class="tot"><td></td><td colspan="2">Expected net (<span id="poCount">'+inRange.length+'</span> ticked)</td><td class="r" id="poGrossSum">'+peso(grossSum)+'</td><td class="r" id="poPromoSum">'+peso(promoSum)+'</td><td class="r" id="poCommSum">'+peso(commSum)+'</td><td class="r" id="poDeliveryDiscSum">'+peso(deliveryDiscSum)+'</td><td class="r" id="poAdsMarketingSum">'+peso(adsMarketingSum)+'</td><td class="r" id="poMarketingFeeSum">'+peso(marketingFeeSum)+'</td><td class="r" id="poExpected">'+peso(expected)+'</td><td></td></tr>'
      +'</tbody></table></div>'
      +(owingOutstandingCh>0?('<div style="margin-top:0.7rem;padding:0.55rem 0.75rem;border:1px solid #e6c07a;background:#fff8e8;border-radius:8px;font-size:0.8rem;color:#8a5a00;">⚠ Outstanding owing to '+esc(chLbl)+': <b>'+peso(owingOutstandingCh)+'</b> — this will be auto-netted from this payout.</div>'):'')
      +'<p class="pz-sub" style="margin:0.6rem 0 0;">Enter the <b>actual amount received</b>. Commission, merchant promo, delivery-fee discount, marketing/advertisements, and marketing fee saved on an order already reduce expected net and must not be entered again. Use settlement allocations only for payout-level amounts that cannot be assigned to an individual order. If penalties made the payout negative, the shortfall is recorded as owing and recovered from the next payout.</p>'
      +'<div style="display:flex;gap:0.8rem;flex-wrap:wrap;align-items:end;margin-top:0.9rem;">'
        +'<div><span class="pz-lbl">Actual payout received</span><input class="pz-in" type="number" step="any" id="poActual" placeholder="0" style="text-align:right;width:180px;"/></div>'
        +'<div style="align-self:center;"><span class="pz-lbl">Variance (actual − expected)</span><div id="poVariance" style="font-weight:700;font-size:1.05rem;">'+peso(0-expected)+'</div></div>'
      +'</div>'
      +'<div class="az-sec" style="margin-top:0.9rem;">Allocate remaining payout-level variance</div>'
      +'<p class="pz-sub" style="margin-top:0.2rem;">Do not repeat deductions already captured on individual orders. Enter only additional statement-level amounts: expense accounts and GrabFood loan principal reduce the payout; revenue accounts add. The allocations must equal the remaining variance before settlement.</p>'
      +'<table class="pz-tbl"><thead><tr><th>Account</th><th>Amount ₱</th></tr></thead><tbody>'+allocRows+'</tbody></table>'
      +'<div id="poBalance" style="margin-top:0.6rem;font-weight:600;"></div>'
      +'<button class="pz-btn ok" id="poSettle"'+((!rangeReady||!inRange.length)?' disabled':'')+' style="margin-top:0.7rem;padding:0.6rem 1.2rem;">Save &amp; settle '+esc(chLbl)+' payout</button>'
    +'</div>'
    +(!mgr?'':'<details style="margin-bottom:1rem;"><summary style="cursor:pointer;font-weight:600;color:var(--bd);">⚙️ Manage variance accounts</summary>'
      +'<div class="pz-card" style="margin-top:0.5rem;"><table class="pz-tbl"><tbody>'
        +accs.map(function(ac){return '<tr><td><input class="pz-in" data-acname="'+esc(ac.id)+'" value="'+esc(ac.name)+'"/></td><td style="width:130px;"><select class="pz-in" data-actype="'+esc(ac.id)+'"><option value="expense"'+(ac.type==='expense'?' selected':'')+'>expense</option><option value="revenue"'+(ac.type==='revenue'?' selected':'')+'>revenue</option></select></td><td style="width:60px;"><button class="pz-btn warn" data-acdel="'+esc(ac.id)+'" style="padding:0.2rem 0.5rem;">✕</button></td></tr>';}).join('')
        +'</tbody></table>'
        +'<div style="display:flex;gap:0.5rem;align-items:end;margin-top:0.6rem;flex-wrap:wrap;"><div><span class="pz-lbl">New account</span><input class="pz-in" id="poNewName" placeholder="e.g. FX adjustment" style="width:200px;"/></div><div><span class="pz-lbl">Type</span><select class="pz-in" id="poNewType"><option value="expense">expense</option><option value="revenue">revenue</option></select></div><button class="pz-btn sec" id="poAddAcc">+ Add</button><button class="pz-btn sec" id="poSaveAcc" style="margin-left:auto;">💾 Save account edits</button></div>'
      +'</div></details>')
    +'<div class="az-sec" style="display:flex;gap:.6rem;align-items:end;justify-content:space-between;flex-wrap:wrap;"><span>Settled payouts — '+esc(chLbl)+'</span><label style="font-size:.72rem;font-weight:400;">Search payout, reference or order #<input id="poAuditSearch" class="pz-in" value="'+esc(poAuditSearch)+'" placeholder="Search history" style="width:220px;margin-left:.35rem;"/></label></div>'
    +'<div class="pz-card"><table class="pnl-tbl" data-report-page-size="20"><thead><tr><th>Record Date</th><th>Payout date</th><th>Reference</th><th class="r">Expected</th><th class="r">Actual</th><th class="r">Variance</th><th class="r">Orders</th><th></th></tr></thead><tbody>'+histRows+'</tbody></table></div>';
  root.innerHTML=html;

  document.getElementById('poCh').onchange=function(){poChannel=this.value;if(window.AccazaReportPagination)window.AccazaReportPagination.reset('admin-tab-payouts');renderPayouts();};
  document.getElementById('poFrom').onchange=function(){poFrom=this.value||null;poAppliedRange='';renderPayouts();};
  document.getElementById('poTo').onchange=function(){poTo=this.value||null;poAppliedRange='';renderPayouts();};
  var poApply=document.getElementById('poApply');if(poApply)poApply.onclick=function(){applyPayoutDates();};
  var _rk=document.getElementById('poReKey'); if(_rk)_rk.onclick=function(){reKeyMissedOrder(ch,chLbl);};
  var _pc=document.getElementById('poCorrect'); if(_pc){_pc.disabled=!rangeReady||!inRange.length;_pc.title=inRange.length?'Choose an unsettled order to correct':'Apply dates with unsettled orders first';_pc.onclick=function(){correctPlatformPresettlement(ch,chLbl,null,inRange);};}
  var _ai=document.getElementById('poAddItem');if(_ai){_ai.disabled=!rangeReady||!inRange.length;_ai.title=inRange.length?'Add an item the cashier left off an unsettled order':'Apply dates with unsettled orders first';_ai.onclick=function(){addMissedItem(ch,chLbl,null,inRange);};}
  root.querySelectorAll('[data-pogoto]').forEach(function(b){b.onclick=function(){var row=root.querySelector('[data-porow="'+b.getAttribute('data-pogoto')+'"]');if(!row)return;var table=row.closest('table');if(row.hidden&&table.reportReveal)table.reportReveal(row);row.scrollIntoView({block:'center'});row.style.outline='3px solid #b0413e';var first=row.querySelector('[data-pocorrect]');if(first)first.focus({preventScroll:true});setTimeout(function(){row.style.outline='';},4000);};});
  root.querySelectorAll('[data-poadd]').forEach(function(b){b.onclick=function(){addMissedItem(ch,chLbl,b.getAttribute('data-poadd'));};});
  if(window.AccazaSaleDetails)window.AccazaSaleDetails.bind(root,function(index){var e=inRange[Number(index)];return e&&Object.assign({},e.o,{id:e.o.id||e.key});});
  root.querySelectorAll('[data-pocorrect]').forEach(function(b){b.onclick=function(){correctPlatformPresettlement(ch,chLbl,b.getAttribute('data-pocorrect'));};});
  root.querySelectorAll('[data-povoid]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-povoid'),entry=inRange.find(function(e){return String(e.o.id||e.key)===id;});voidPayoutOrder(id,entry&&entry.o);};});
  root.querySelectorAll('[data-porev]').forEach(function(b){b.onclick=function(){reversePayout(b.getAttribute('data-porev'),chLbl);};});
  root.querySelectorAll('[data-poedit]').forEach(function(b){b.onclick=function(){editPayoutMetadata(b.getAttribute('data-poedit'));};});
  root.querySelectorAll('[data-poreview]').forEach(function(b){b.onclick=function(){var row=document.getElementById('poAudit_'+b.getAttribute('data-poreview')),open=row&&row.style.display!=='none';if(row)row.style.display=open?'none':'table-row';b.textContent=open?'Review':'Close review';};});
  root.querySelectorAll('[data-poprint]').forEach(function(b){b.onclick=function(){printPayoutAudit(b.getAttribute('data-poprint'));};});
  var auditSearch=document.getElementById('poAuditSearch');if(auditSearch)auditSearch.onchange=function(){poAuditSearch=this.value||'';if(window.AccazaReportPagination)window.AccazaReportPagination.reset('admin-tab-payouts');renderPayouts();};
  root.querySelectorAll('[data-podate]').forEach(function(inp){inp.onchange=function(){var pid=inp.getAttribute('data-podate'),val=inp.value||'',old=payoutsMap[pid]&&payoutsMap[pid].payoutDate||'';var a=A();if(!a||!a.setPlatformPayoutDate){alert('Service unavailable. Refresh the portal.');inp.value=old;return;}if(!val){alert('Payout date is required.');inp.value=old;return;}inp.disabled=true;a.setPlatformPayoutDate({payoutId:pid,payoutDate:val}).then(function(r){var d=(r&&r.data)||r||{};if(payoutsMap[pid]){payoutsMap[pid].payoutDate=val;payoutsMap[pid].accountingOccurredAt=new Date(val+'T12:00:00+08:00').getTime();}(window.accazaToast||function(){})(d.financialEffect==='linked_dates_updated'?'Payout date and all linked Finance Books records updated.':'Payout date saved.','ok');}).catch(function(e){inp.value=old;alert('Could not save payout date: '+((e&&e.message)||e));}).finally(function(){inp.disabled=false;});};});
  var pendingPayoutId='';try{pendingPayoutId=sessionStorage.getItem('accazaOpenPayoutMetadata')||'';if(pendingPayoutId)sessionStorage.removeItem('accazaOpenPayoutMetadata');}catch(e){}if(pendingPayoutId)setTimeout(function(){editPayoutMetadata(pendingPayoutId);},0);
  function allocSum(){var rev=0,exp=0;root.querySelectorAll('[data-alloc]').forEach(function(i){var v=Number(i.value)||0;if(i.getAttribute('data-atype')==='revenue')rev+=v;else exp+=v;});var loan=Number((document.getElementById('poLoanAmount')||{}).value)||0;return rev-exp-loan;}
  function recompute(){var actual=Number((document.getElementById('poActual')||{}).value)||0;var variance=Math.round((actual-expected)*100)/100;var owingApply=(actual>=0)?owingOutstandingCh:0;var target=Math.round((variance+owingApply)*100)/100;var vEl=document.getElementById('poVariance');if(vEl){vEl.textContent=peso(variance);vEl.style.color=variance<0?'#c0392b':variance>0?'#2a9d5c':'var(--td)';}var alloc=Math.round(allocSum()*100)/100;var diff=Math.round((target-alloc)*100)/100;var bEl=document.getElementById('poBalance');var ok=Math.abs(diff)<0.01;if(bEl){bEl.innerHTML=(owingApply>0?('Prior owing '+peso(owingApply)+' auto-netted. '):'')+(actual<0?('Negative payout — '+peso(-actual)+' recorded as owing to '+esc(chLbl)+'. '):'')+'Allocate '+peso(target)+' (adjustments/penalties) — allocated '+peso(alloc)+' '+(ok?'<span style="color:#2a9d5c;">✓ balanced</span>':'<span style="color:#c0392b;">off by '+peso(diff)+' — click ⚖ Fill on your adjustment account</span>');}return ok;}
  var _pa=document.getElementById('poActual');if(_pa)_pa.oninput=recompute;
  root.querySelectorAll('[data-alloc]').forEach(function(i){i.oninput=recompute;});
  var poLoanAmount=document.getElementById('poLoanAmount');if(poLoanAmount)poLoanAmount.oninput=recompute;
  function allocTarget(){var actual=Number((document.getElementById('poActual')||{}).value)||0;var variance=Math.round((actual-expected)*100)/100;var owingApply=(actual>=0)?owingOutstandingCh:0;return Math.round((variance+owingApply)*100)/100;}
  function fillAlloc(id){var inp=root.querySelector('[data-alloc="'+id+'"]');if(!inp)return;var atype=inp.getAttribute('data-atype');var gap=Math.round((allocTarget()-Math.round(allocSum()*100)/100)*100)/100;var cur=Number(inp.value)||0;var nv=Math.round(((atype==='revenue')?(cur+gap):(cur-gap))*100)/100;if(nv<-0.005){alert('The remaining balance goes the other way — a '+atype+' account can’t hold it. Use a '+(atype==='expense'?'revenue':'expense')+' account (or check the actual payout you entered).');return;}inp.value=nv?nv:'';recompute();}
  root.querySelectorAll('[data-allocfill]').forEach(function(b){b.onclick=function(){fillAlloc(b.getAttribute('data-allocfill'));};});
  var poLoanFill=document.getElementById('poLoanFill');if(poLoanFill)poLoanFill.onclick=function(){var inp=document.getElementById('poLoanAmount'),gap=Math.round((allocTarget()-Math.round(allocSum()*100)/100)*100)/100,cur=Number(inp&&inp.value)||0,nv=Math.round((cur-gap)*100)/100;if(nv<-0.005){alert('The remaining balance increases the payout, so it cannot be posted as loan principal. Use a revenue allocation or check the actual payout.');return;}if(inp)inp.value=nv?nv:'';recompute();};
  function selectedEntries(){return inRange.filter(function(e,i){var cb=root.querySelector('[data-poinc="'+i+'"]');return cb&&cb.checked;});}
  function recomputeSel(){var g=0,p=0,c=0,d=0,a=0,m=0,n=0,cnt=0;inRange.forEach(function(e,i){var cb=root.querySelector('[data-poinc="'+i+'"]');if(cb&&cb.checked){var parts=poGrabDeductions(e.o);g+=poGross(e.o);p+=parts.merchantPromo;c+=(Number(e.o.commission)||0);d+=parts.deliveryFeeDiscount;a+=(Number(e.o.platformAdsMarketing)||0);m+=(Number(e.o.platformMarketingFee)||0);n+=poNet(e.o);cnt++;}});expected=Math.round(n*100)/100;grossSum=g;promoSum=p;commSum=c;deliveryDiscSum=d;adsMarketingSum=a;marketingFeeSum=m;var gEl=document.getElementById('poGrossSum');if(gEl)gEl.textContent=peso(g);var pEl=document.getElementById('poPromoSum');if(pEl)pEl.textContent=peso(p);var cEl=document.getElementById('poCommSum');if(cEl)cEl.textContent=peso(c);var dEl=document.getElementById('poDeliveryDiscSum');if(dEl)dEl.textContent=peso(d);var aEl=document.getElementById('poAdsMarketingSum');if(aEl)aEl.textContent=peso(a);var mEl=document.getElementById('poMarketingFeeSum');if(mEl)mEl.textContent=peso(m);var eEl=document.getElementById('poExpected');if(eEl)eEl.textContent=peso(expected);var ctEl=document.getElementById('poCount');if(ctEl)ctEl.textContent=cnt;recompute();}
  root.querySelectorAll('[data-poinc]').forEach(function(cb){cb.onchange=recomputeSel;});
  var poAll=document.getElementById('poAll');if(poAll)poAll.onchange=function(){var ck=this.checked;root.querySelectorAll('[data-poinc]').forEach(function(cb){cb.checked=ck;});recomputeSel();};
  var pmB=document.getElementById('poMatch');if(pmB)pmB.onclick=function(){
    if(!rangeReady){alert('Choose both dates and click Apply dates first.');return;}
    var raw=(document.getElementById('poStmt').value||'');
    var refs=raw.split(/[\n,;\t ]+/).map(function(s){return s.trim();}).filter(Boolean);
    if(!refs.length){alert('Paste the payout order numbers first.');return;}
    var stmtMatched={}, matchedInRange=0;
    inRange.forEach(function(e,i){var cb=root.querySelector('[data-poinc="'+i+'"]');if(!cb)return;var hit=false;refs.forEach(function(r,ri){if(refEq(r,e.o.platformRef)||refEq(r,e.o.id)){hit=true;stmtMatched[ri]=1;}});cb.checked=hit;if(hit)matchedInRange++;});
    recomputeSel();
    var allE=queueEntries.filter(function(e){return e.o.channel===ch;});
    var unmatched=refs.filter(function(r,ri){return !stmtMatched[ri];});
    var rows=unmatched.map(function(r){var e=allE.filter(function(en){return refEq(r,en.o.platformRef)||refEq(r,en.o.id);})[0];var reason;if(!e)reason='<span style="color:#c0392b;">not in the unsettled queue — verify the reference or review settled payouts</span>';else reason='<span style="color:#8a6d1b;">unsettled but outside the applied dates — widen the range, apply, then re-match</span>';return '<div>• '+esc(r)+' — '+reason+'</div>';}).join('');
    var info=document.getElementById('poMatchInfo');if(info)info.innerHTML='<b>'+matchedInRange+'</b> of '+refs.length+' statement order(s) matched &amp; ticked here.'+(unmatched.length?('<div style="margin-top:0.3rem;font-weight:600;">'+unmatched.length+' not matched in the list above:</div>'+rows):' <span style="color:#2a9d5c;">all matched ✓</span>');
  };
  recomputeSel();
  document.getElementById('poSettle').onclick=function(){
    if(!rangeReady){alert('Choose both dates and click Apply dates before settling.');return;}
    var selected=selectedEntries();
    if(!selected.length){alert('Tick at least one order that appears on this payout statement.');return;}
    var clash=duplicatePayoutOrders(ch,selected);
    if(clash.length){alert('Two ticked orders use the same '+chLbl+' number. They are listed in red above the table with their dates. Correct or void the duplicate first.');var show=root.querySelector('[data-pogoto]');if(show)show.focus();return;}
    var actual=Number((document.getElementById('poActual').value)||0);
    if(!recompute()){alert('Allocations and any loan repayment must equal the variance before you can settle.');return;}
    if(!window.AccazaFormDialog){alert('Form service unavailable. Refresh the portal.');return;}
    var allocs={};root.querySelectorAll('[data-alloc]').forEach(function(i){var id=i.getAttribute('data-alloc'),v=Number(i.value)||0;if(v)allocs[id]=v;});var loanAmount=Number((document.getElementById('poLoanAmount')||{}).value)||0,loanAccountCode=String((document.getElementById('poLoanAccount')||{}).value||''),loanRepayment=null;if(loanAmount||loanAccountCode){if(!(loanAmount>0)||!loanAccountCode){alert('Enter a positive GrabFood loan principal amount and select the loan liability it reduces.');return;}loanRepayment={amount:Math.round(loanAmount*100)/100,accountCode:loanAccountCode};}
    var pid=uid('po_');
    var left=inRange.length-selected.length;
    var a2=A();if(!a2.settlePlatformPayout||!a2.managerApproval){alert('3D payout approval service is not available. Refresh the portal.');return;}
    var destinations=Object.keys(payoutCashAccounts).map(function(id){return Object.assign({id:id},payoutCashAccounts[id]||{});}).filter(function(x){return x.active!==false;}).sort(function(a,b){return (a.order||0)-(b.order||0)||String(a.name||'').localeCompare(String(b.name||''));});
    if(actual>0&&!destinations.length){alert('Add the receiving bank or GCash account in Finance / Books → Cash Flow before settling this payout.');return;}
    var defaultDestination='';if(ch==='grabfood'){var union=destinations.find(function(x){return /union\s*bank/i.test(String(x.name||''));});defaultDestination=union?union.id:'';}else{var pandaId=String((payoutBooksChart['1021']||{}).bankAccountId||''),panda=destinations.find(function(x){return String(x.booksCode||'')==='1021'||x.id===pandaId;})||destinations.find(function(x){return /food\s*panda/i.test(String(x.name||''));});defaultDestination=panda?panda.id:'';}
    window.AccazaFormDialog.run({
      title:'Settle '+chLbl+' payout',
      subtitle:'Enter the payout date and select the account that actually received the money. Settlement and bank deposit post together. '+selected.length+' order(s), actual '+peso(actual)+'.',
      submitLabel:'Save & settle',
      busyLabel:'Settling…',
      fields:[{name:'payoutDate',label:'Payout date',type:'date',required:true},{name:'platformStatementReference',label:'Platform statement / settlement ID',type:'text',maxLength:120,placeholder:'Optional Grab or FoodPanda settlement ID'}].concat(actual>0?[{name:'destinationAccountId',label:'Deposited directly to',type:'select',required:true,value:defaultDestination,options:[{value:'',label:'— select receiving account —'}].concat(destinations.map(function(x){return{value:x.id,label:(x.name||x.id)+' · '+(x.type||'cash account')};})),help:ch==='grabfood'?'Select Union Bank unless the Grab statement shows a different receiving account.':(defaultDestination?'Select the dedicated FoodPanda GCash account.':'The FoodPanda GCash Wallet (Books 1021) has no Cash Flow account yet. Open Finance Books once to create it, then reopen this payout.')},{name:'depositReference',label:'Bank transaction / payout reference',type:'text',required:true,maxLength:120,placeholder:'Enter the reference shown in the receiving account'}]:[])
    },function(v){
      var approvalChange={channel:ch,periodStart:(poFrom||''),periodEnd:(poTo||''),actualPayout:actual,allocations:allocs,loanRepayment:loanRepayment,orderIds:selected.map(function(e){return e.o.id||e.key;}),payoutDate:v.payoutDate,platformStatementReference:v.platformStatementReference||'',destinationAccountId:v.destinationAccountId||'',depositReference:v.depositReference||''};return payoutApproval('settle_platform_payout',pid,actual,'Settle '+chLbl+' payout',{change:approvalChange}).then(function(ap){
        return a2.settlePlatformPayout({payoutId:pid,channel:ch,periodStart:(poFrom||''),periodEnd:(poTo||''),actualPayout:actual,allocations:allocs,loanRepayment:loanRepayment,orderIds:selected.map(function(e){return e.o.id||e.key;}),payoutDate:v.payoutDate,platformStatementReference:v.platformStatementReference||'',depositReference:v.depositReference||'',destinationAccountId:v.destinationAccountId||'',approvalId:ap.approvalId});
      }).then(function(r){return (r&&r.data)||r||{};});
    }).then(function(d){
      selected.forEach(function(e){var mp=(e.node==='archivedOrders')?archMap:ordersMap,k=(e.o&&e.o.id)||e.key;if(mp[k])mp[k].settlementStatus='settled';if(poQueue.live[k])poQueue.live[k].settlementStatus='settled';if(poQueue.archived[k])poQueue.archived[k].settlementStatus='settled';});
      renderPayouts();
      alert('Settled '+(d.orderCount||0)+' '+chLbl+' order(s).'+(d.depositMovementId?' The actual payout was posted directly to the selected receiving account.':'')+(left>0?(' '+left+' left unticked stay unsettled and carry to the next payout.'):'')+((Number(d.owingCreated)||0)>0?(' '+peso(d.owingCreated)+' recorded as owing to '+chLbl+' (recovered next payout).'):'')+((Number(d.owingApplied)||0)>0?(' Prior owing '+peso(d.owingApplied)+' auto-netted.'):'')+' Server variance '+peso(d.variance)+' posted to the audit ledger.');
    }).catch(function(err){var m=String((err&&err.message)||(err&&err.code)||err);if(m.indexOf('cancelled')<0)alert('Could not settle payout: '+m+'. Nothing was settled.');});
  };
  var _add=document.getElementById('poAddAcc');if(_add)_add.onclick=function(){var nm=(document.getElementById('poNewName').value||'').trim();if(!nm){alert('Type an account name.');return;}var t=document.getElementById('poNewType').value;var a3=A();a3.set(a3.ref(a3.db,'platformVarAccounts/'+uid('va_')),{name:nm,type:t,order:accs.length+1}).then(function(){});};
  var _sav=document.getElementById('poSaveAcc');if(_sav)_sav.onclick=function(){var a4=A();var ups={};root.querySelectorAll('[data-acname]').forEach(function(i){var id=i.getAttribute('data-acname');var nm=(i.value||'').trim();var tp=(root.querySelector('[data-actype="'+id+'"]')||{}).value||'expense';if(nm)ups[id]={name:nm,type:tp,order:(varAcctMap[id]&&varAcctMap[id].order)||0};});a4.update(a4.ref(a4.db,'platformVarAccounts'),ups).then(function(){alert('Account edits saved.');});};
  root.querySelectorAll('[data-acdel]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-acdel');if(!confirm('Remove this variance account? Past settled payouts keep their figures.'))return;var a5=A();a5.remove(a5.ref(a5.db,'platformVarAccounts/'+id));};});
}
