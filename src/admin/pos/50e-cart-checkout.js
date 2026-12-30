function renderPosCart(options){
  var p=document.getElementById('posCartPanel'); if(!p)return;
  var _rt=performance.now();if(!(options&&options.fresh))capturePosDraft(p);
  var shift=window.__posShift||null,correction=posCompletedCorrection;
  var keys=Object.keys(posCart);
  posScopedDisc=posScopedDisc.filter(function(d){return posCart[d.key];});
  (function(){var seen={};posScopedDisc=posScopedDisc.filter(function(d){seen[d.key]=(seen[d.key]||0)+1;return seen[d.key]<=(Number(posCart[d.key].qty)||0);});})();
  var qrPackageExtra=posQrTicket?(window.__posPkgs||[]).reduce(function(sum,pkg){return sum+(Number(pkg.extraCost)||0);},0):0;
  var sub=keys.reduce(function(s,k){return s+posCart[k].qty*posCart[k].unitTotal;},0)+qrPackageExtra;
  var lines=keys.map(function(k){var c=posCart[k];return '<div style="display:flex;justify-content:space-between;gap:0.5rem;padding:0.4rem 0;border-bottom:1px solid var(--cd);font-size:0.82rem;">'
      +'<div style="flex:1;"><b>'+esc(c.name)+'</b> ×'+c.qty+(c.details?'<div style="font-size:0.7rem;color:var(--tl);">'+esc(c.details)+'</div>':'')+'</div>'
      +'<div style="text-align:right;white-space:nowrap;">'+peso(c.qty*c.unitTotal)+'<br><button class="pz-btn warn" style="padding:0.1rem 0.4rem;font-size:0.7rem;" data-rm="'+k+'">remove</button></div></div>';}).join('');
  var seller=posSellerState(),crewNames=shift&&shift.crew?Object.keys(shift.crew).map(function(k){return shift.crew[k]&&!shift.crew[k].leftAt?shift.crew[k].staff:'';}).filter(Boolean):[];
  var shiftBar=!shift
    ? '<div style="background:#fde8e8;border:1px solid #f5c6c6;border-radius:6px;padding:0.4rem 0.6rem;font-size:0.76rem;color:#721c24;">🔴 No open shift — open one in <b>Register Ops</b> to start selling.</div>'
    : seller.ok
      ? '<div style="background:#e8f5ec;border:1px solid #b8dfc4;border-radius:6px;padding:0.4rem 0.6rem;font-size:0.76rem;color:#155724;">🟢 Shift open · Cashier <b>'+esc(shift.staff)+'</b>'+(seller.role==='crew'?' · You are ringing as <b>'+esc(seller.staff)+'</b> (crew)':'')+(crewNames.length?'<div style="font-size:0.7rem;margin-top:0.15rem;">Crew: '+esc(crewNames.join(', '))+'</div>':'')+'</div>'
      : '<div style="display:flex;align-items:center;gap:0.4rem;min-width:0;font-size:0.76rem;color:#8a5a00;"><button class="pz-btn ok" id="posJoinShift" style="flex:none;padding:0.25rem 0.6rem;font-size:0.74rem;">Join shift</button><span style="min-width:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;">🟠 This shift belongs to <b>'+esc(seller.owner)+'</b>. Join the shift to take payments under your own name.</span></div>';
  var isPlat=posIsPlatform();
  var _ccfg=channelsCfg();
  var chanOpts=[{k:'instore',lbl:window.posRegisterId?'Event Booth':'🏪 In-store'}].concat(POS_CHANNELS.filter(function(d){return _ccfg[d.k].active!==false;}).map(function(d){return {k:d.k,lbl:(d.k==='grabfood'?'🟢 ':'🩷 ')+_ccfg[d.k].label};}));
  var chLabel=isPlat?channelLabel(posChannel):'';
  var platDiscountRows=isPlat?'<div style="margin-top:0.55rem;padding:0.55rem;background:#f7f3ec;border:1px solid var(--cd);border-radius:7px;"><div class="pz-lbl" style="margin-bottom:0.35rem;">'+esc(chLabel)+' discounts</div>'
    +platDiscDefs(posChannel).map(function(r){return '<div style="display:grid;grid-template-columns:minmax(0,1fr) 112px;gap:0.45rem;align-items:end;margin-top:0.35rem;"><label><span class="pz-lbl">Discount type</span><input class="pz-in" data-plat-discount id="'+r[0]+'" placeholder="'+r[3]+'" value="'+r[2]+'"/></label><label><span class="pz-lbl">Discount '+(r[4]==='percent'?'%':'₱')+'</span><input class="pz-in" data-plat-discount id="'+r[1]+'" type="number" min="0" step="any" placeholder="0" style="text-align:right;"/></label></div>';}).join('')
    +'<div style="font-size:0.7rem;color:var(--tl);margin-top:0.45rem;">Enter the deduction labels shown by '+esc(chLabel)+'. Delivery-labelled rows and merchant-funded promos are mapped separately in Finance Books.</div></div>':'';
  var chanSel='<div style="margin-bottom:0.6rem;"><span class="pz-lbl">Channel</span><select class="pz-in" id="posChannelSel"'+(correction||posQrTicket||window.posRegisterId?' disabled':'')+'>'+chanOpts.map(function(o){return '<option value="'+o.k+'"'+(posChannel===o.k?' selected':'')+'>'+o.lbl+'</option>';}).join('')+'</select>'+(correction?'<div style="font-size:0.75rem;color:#8a5a00;background:#fff6e5;border:1px solid #f0dcae;border-radius:5px;padding:0.45rem 0.55rem;margin-top:0.3rem;"><b>Changing completed order #'+esc(correction.orderId)+'</b><br>Preparation has not started. '+esc(correction.paymentKind)+' '+peso(correction.originalTotal)+' remains confirmed. Rebuild the actual coffee order below.</div>':posQrTicket?'<div style="font-size:0.78rem;color:#155724;background:#e8f5ec;border:1px solid #b8dfc4;border-radius:6px;padding:0.55rem;margin-top:0.35rem;"><b>📱 QR Order '+esc(posQrTicket.queueNumber)+'</b> · '+esc(posQrTicket.name)+'<br>Unpaid ticket — collect payment through this normal POS checkout.</div>':isPlat?'<div style="font-size:0.72rem;color:#8a5a00;background:#fff6e5;border:1px solid #f0dcae;border-radius:5px;padding:0.3rem 0.45rem;margin-top:0.25rem;">'+esc(chLabel)+' — platform prices apply, sale is a <b>receivable</b> (not cash drawer), commission trued up at weekly payout.</div>':'')+'</div>';
  // The shift/crew banner and the sync status sit at the top of the sale panel so the
  // cashier sees them before taking payment (their containers were lost in a redesign).
  p.innerHTML=
    '<div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;margin-bottom:0.6rem;"><div id="posOfflineBar" style="flex:none;margin:0;"></div><div id="posShiftBar" style="flex:1 1 220px;min-width:0;margin:0;"></div></div>'
    +chanSel
    +'<div style="margin-bottom:0.6rem;"><span class="pz-lbl">Customer\'s name</span><input class="pz-in" id="posCust" placeholder="Walk-in"'+(correction?' readonly':'')+'/></div>'
    +(shift&&!isPlat&&!correction?'<button class="pz-btn sec" id="posPkgBtn" style="width:100%;margin-bottom:0.6rem;">🎁 Add Package / Promo</button>':'')+'<div style="font-weight:600;color:var(--bd);margin-bottom:0.5rem;">🛒 '+(correction?'Corrected coffee order':'Current sale')+'</div>'
    +(keys.length?lines+(qrPackageExtra?'<div style="display:flex;justify-content:space-between;gap:.5rem;padding:.45rem 0;border-bottom:1px solid var(--cd);font-size:.78rem;"><span>Package extra charges</span><b>'+peso(qrPackageExtra)+'</b></div>':''):'<p class="pz-sub" style="margin:0.5rem 0;">Tap items to add them.</p>')
    +'<div style="margin-top:0.6rem;">'
      +'<div style="display:flex;justify-content:space-between;font-size:0.82rem;margin-bottom:0.3rem;"><span>Subtotal</span><span>'+peso(sub)+'</span></div>'
      +(isPlat?'':correction?'':'<div style="display:flex;justify-content:space-between;align-items:center;font-size:0.82rem;margin-bottom:0.3rem;"><span>Discount ₱</span><input class="pz-in" id="posDisc" type="number" step="any" style="width:100px;text-align:right;" value="0"/></div>'
      +'<button class="pz-btn sec" id="posDiscBtn" style="width:100%;margin-bottom:0.4rem;font-size:0.8rem;">🧾 PWD / Senior / Athlete / Promo</button>'
      +posLoyaltyCartRow()
      +posLoyaltyRedeemButton()
      +posLoyaltyClaimRow()
      +(posScopedDisc.length?('<div style="font-size:0.76rem;margin-bottom:0.4rem;">'+posScopedDisc.map(function(d,ix){return '<div style="display:flex;justify-content:space-between;align-items:center;color:#155724;margin-bottom:0.15rem;"><span>'+esc((DISC_TYPES[d.type]||{}).label||d.type)+' · '+esc(d.name)+(d.idNumber?' ('+esc(d.idNumber)+')':'')+'</span><span style="white-space:nowrap;">−'+peso(d.value)+' <button class="pz-btn warn" data-sdrm="'+ix+'" style="padding:0 0.35rem;">✕</button></span></div>';}).join('')+'</div>'):'')
      +(posMeta.cashRounding?'<div style="display:flex;justify-content:space-between;font-size:0.75rem;color:var(--tl);margin-bottom:0.3rem;"><span>Cash rounding</span><span id="posRound">₱0.00</span></div>':''))
      +'<div id="posTaxRow" style="display:none;justify-content:space-between;font-size:0.75rem;color:var(--tl);margin-bottom:0.3rem;"><span id="posTaxLbl"></span><span id="posTaxAmt"></span></div>'
      +'<div style="display:flex;justify-content:space-between;font-weight:700;color:var(--bd);font-size:1rem;border-top:1px solid var(--cd);padding-top:0.4rem;"><span>'+(isPlat?'Gross':'Total')+'</span><span id="posTotal">'+peso(sub)+'</span></div>'
    +'</div>'
    +(correction?'<div style="margin-top:0.7rem;padding:0.55rem;background:#e8f5ec;border:1px solid #b8dfc4;border-radius:6px;font-size:0.78rem;color:#155724;"><b>Original '+esc(correction.paymentKind)+' payment stays recorded.</b><br>POS will calculate any cash refund from '+peso(correction.originalTotal)+'.</div>':isPlat
      ? '<div style="margin-top:0.7rem;border-top:1px solid var(--cd);padding-top:0.6rem;"><span class="pz-lbl">'+(posChannel==='grabfood'?'GrabFood order # (GF- is added automatically)':'FoodPanda order code (FP- is added automatically)')+'</span>'+(posChannel==='grabfood'?'<div style="display:flex;align-items:center;gap:0.3rem;"><span style="font-weight:700;color:var(--bd);">GF-</span><input class="pz-in" id="posPlatRef" placeholder="e.g. 123456" style="flex:1;"/></div>':'<div style="display:flex;align-items:center;gap:0.3rem;"><span style="font-weight:700;color:var(--bd);">FP-</span><input class="pz-in" id="posPlatRef" placeholder="e.g. o7km-49a7" style="flex:1;"/></div>')+platDiscountRows+'<div id="posPlatCalc" style="font-size:0.82rem;margin-top:0.5rem;"></div></div>'
      : '<div style="margin-top:0.7rem;display:flex;justify-content:space-between;align-items:center;"><span class="pz-lbl" style="margin:0;">Payment</span><label style="font-size:0.74rem;color:var(--tl);cursor:pointer;"><input type="checkbox" id="posSplitChk"/> Split</label></div>'
        +'<div id="posPaySingle"><select class="pz-in" id="posPay" style="margin-top:0.3rem;">'+posActiveMethods().map(function(m){return '<option value="'+m.name+'">'+m.name+'</option>';}).join('')+'</select>'
          +'<div id="posCashWrap" style="margin-top:0.5rem;">'+(denomTrackingOn()?posDenomPadHtml():'<span class="pz-lbl">Cash tendered ₱</span><input class="pz-in" id="posTender" type="number" step="any" placeholder="0"/><div id="posChange" style="font-size:0.82rem;color:var(--bd);font-weight:600;margin-top:0.3rem;"></div>')+'</div>'
          +'<div id="posKeepWrap" style="display:none;margin-top:0.4rem;padding:0.4rem 0.55rem;background:#fff6e5;border:1px solid #f0dcae;border-radius:6px;"><label style="font-size:0.8rem;display:flex;align-items:center;gap:0.4rem;cursor:pointer;"><input type="checkbox" id="posKeep"/> Customer kept the change (tip / no small change)</label><div id="posKeepAmtWrap" style="display:none;margin-top:0.3rem;font-size:0.8rem;">Amount kept ₱ <input class="pz-in" id="posKeepAmt" type="number" step="any" style="width:90px;text-align:right;"/> <span style="color:var(--tl);">→ Other Income (Tips)</span></div></div>'
          +'<div id="posRefWrap" style="display:none;margin-top:0.5rem;"><div id="posAccountWrap" style="margin-bottom:0.45rem;"></div><span class="pz-lbl">Confirmed amount received ₱</span><input class="pz-in" id="posPaidAmount" type="number" min="0" step=".01" placeholder="Defaults to order total"/><span class="pz-lbl" style="margin-top:.45rem;">Transaction reference — required</span><input class="pz-in" id="posPayRef" placeholder="e.g. wallet ref / bank txn ref"/><div style="font-size:0.72rem;color:var(--tl);margin-top:0.2rem;">Enter what actually arrived in GCash or the bank. If the corrected order is lower, POS will calculate the cash refund before completion.</div></div></div>'
        +'<div id="posPaySplit" style="display:none;margin-top:0.4rem;"><div id="posSplitRows"></div><button class="pz-btn sec" id="posAddPay" style="padding:0.25rem 0.6rem;">+ payment</button><div id="posSplitInfo" style="font-size:0.76rem;color:var(--tl);margin-top:0.3rem;"></div></div>')
    +'<div id="posVerifyState" style="display:none;margin-top:0.7rem;padding:0.45rem 0.6rem;border-radius:6px;font-size:0.76rem;"></div>'
    +'<button class="pz-btn ok" id="posCharge" style="width:100%;margin-top:0.8rem;padding:0.7rem;font-size:0.95rem;"'+((keys.length&&shift)?'':' disabled')+'>'+(isPlat?'Record '+esc(chLabel)+' sale':'Charge &amp; Complete')+'</button>'
    +'<div style="display:flex;gap:0.4rem;margin-top:0.4rem;">'
      +(isPlat||correction||posQrTicket?'':'<button class="pz-btn sec" id="posHold" style="flex:1;"'+(keys.length?'':' disabled')+'>Hold</button>')
      +'<button class="pz-btn sec" id="posClear" style="flex:1;"'+(keys.length||correction?'':' disabled')+'>'+(correction?'Cancel correction':'Clear')+'</button>'
    +'</div>';
  restorePosDraft(p);p.oninput=p.onchange=trackPosDraft;telemetry().metric('cart_render',performance.now()-_rt,true);if(window.__refreshWorkspaceStatus)window.__refreshWorkspaceStatus();
  var _chsel=document.getElementById('posChannelSel'); if(_chsel)_chsel.value=posChannel; if(_chsel)_chsel.onchange=function(){ var v=this.value; if(v===posChannel)return; if(Object.keys(posCart).length&&!confirm('Switching channel clears the current sale — prices differ between in-store and platform. Continue?')){ this.value=posChannel; return; } posChannel=v; posCart={}; window.__posPkgs=[]; posScopedDisc=[]; posPaymentVerification=null; posDraft=posDraft.posCust?{posCust:posDraft.posCust}:{}; setTimeout(buildPOS,0); };
  p.querySelectorAll('[data-rm]').forEach(function(b){b.onclick=function(){delete posCart[b.getAttribute('data-rm')];
    // Last item gone means this sale is gone: its money must not wait for the next customer.
    if(!Object.keys(posCart).length&&!correction){capturePosDraft(p);posPaymentVerification=null;posDraft=posDraft.posCust?{posCust:posDraft.posCust}:{};renderPosCart({fresh:true});return;}renderPosCart();};});
  var disc=document.getElementById('posDisc');
  // Kept in the sale draft, not only on screen, so a redraw never wipes what the cashier entered.
  var splitRows=posDraft.__splitRows||(posDraft.__splitRows=[]);
  var pay=null, splitChk=null;
  function grandTotal(){ var d=isPlat?0:((Number(disc&&disc.value)||0)+scopedDiscTotal()+posLoyaltyDiscount()); var tot=Math.max(0,sub-d);
    var tax=isPlat?null:posTaxNow(),row=document.getElementById('posTaxRow');
    /* VAT-exclusive mode: the add-on applies only to the taxable portion. Statutory
       senior/PWD/athlete units are VAT-exempt (RMC 72-2014), so their amount due
       carries no VAT add-on. Percentage tax has no exempt concept (helper returns 0). */
    if(tax&&tax.inclusive===false){var exempt=Math.min(tot,posExemptSales());var add=Math.round((tot-exempt)*tax.rate)/100; tot=Math.round((tot+add)*100)/100; if(row){row.style.display='flex';var tl=document.getElementById('posTaxLbl'),ta=document.getElementById('posTaxAmt');if(tl)tl.textContent=(tax.mode==='vat'?'VAT '+tax.rate+'%':'Percentage tax '+tax.rate+'%')+' added on top'+(exempt>0?' (senior/PWD portion VAT-EXEMPT)':'');if(ta)ta.textContent='+'+peso(add);}}
    else if(row)row.style.display='none';
    if(!isPlat&&posMeta.cashRounding){var r=Math.round(tot); var pr=document.getElementById('posRound'); if(pr)pr.textContent=peso(r-tot); tot=r;} var tEl=document.getElementById('posTotal'); if(tEl)tEl.textContent=peso(tot); return tot; }
  function draftElectronicPayments(){
    if(isPlat)return[];
    var tot=grandTotal();
    if(splitChk&&splitChk.checked)return splitRows.filter(function(r){return !isCashMethod(r.method);}).map(function(r){return{method:r.method,amount:Number(r.amount)||0,ref:String(r.ref||'').trim()};});
    var method=pay?pay.value:'Cash',acct=document.getElementById('posReceivingAccount'),received=Math.round((Number((document.getElementById('posPaidAmount')||{}).value)||tot)*100)/100;return isCashMethod(method)?[]:[resolvedPayment(method,acct&&acct.value,received,String((document.getElementById('posPayRef')||{}).value||'').trim())].filter(Boolean);
  }
  function refreshChargeAction(){
    var button=document.getElementById('posCharge'),state=document.getElementById('posVerifyState');if(!button)return;
    if(correction){var ct=grandTotal(),refund=Math.round((correction.originalTotal-ct)*100)/100;button.textContent=ct>correction.originalTotal+.009?'Corrected total exceeds original payment':refund>.009?'Complete Correction & Refund '+peso(refund)+' Cash':'Complete Order Correction';button.style.background=refund>.009?'#b36b00':'';button.disabled=posChargeBusy||!keys.length||!shift||ct>correction.originalTotal+.009;if(state){state.style.display='block';state.style.background='#fff6e5';state.style.border='1px solid #f0dcae';state.style.color='#704600';state.innerHTML='Original order '+peso(correction.originalTotal)+' · corrected order '+peso(ct)+(refund>.009?' · cash refund '+peso(refund):' · no refund');}return;}
    var direct=draftElectronicPayments(),policy=paymentVerificationPolicy(direct),signature=paymentVerificationSignature(direct,grandTotal()),receiptSig=JSON.stringify(direct.map(function(p){return[p.method,p.receivingAccountId,Math.round((+p.amount||0)*100)/100,p.ref];})),verified=policy==='cashier_manager'&&direct.length&&posPaymentVerification&&(posPaymentVerification.signature===signature||posPaymentVerification.receiptSignature===receiptSig&&direct.reduce(function(s,p){return s+(+p.amount||0);},0)>=grandTotal());
    if(isPlat){button.textContent='Record '+chLabel+' sale';button.style.background='';}
    else if(direct.length&&policy==='manager_only'){button.textContent='Record Sale · Manager Verification Required';button.style.background='#8a6d1b';}
    else if(direct.length&&!verified){button.textContent='Cashier Verify Payment';button.style.background='#2f80ed';}
    else{var paid=direct.reduce(function(s,p){return s+(+p.amount||0);},0),excess=Math.round((paid-grandTotal())*100)/100;button.textContent=excess>.009?'Complete Sale & Refund '+peso(excess)+' Cash':'Charge & Complete';button.style.background=excess>.009?'#b36b00':'';}
    if(state){if(verified){var refs=direct.map(function(r){return r.ref;}).filter(Boolean).join(', ');state.style.display='block';state.style.background='#e8f5ec';state.style.border='1px solid #b8dfc4';state.style.color='#155724';state.innerHTML='✓ Cashier verified'+(refs?' · Ref: '+esc(refs):'')+' · Complete the sale below.';}else{state.style.display='none';state.innerHTML='';}}
    if(shift&&!posSellerState().ok){button.textContent='Join the shift to take payment';button.style.background='';}
    button.disabled=posChargeBusy||!keys.length||!shift||!posSellerState().ok;
  }
  function invalidatePaymentVerification(){posPaymentVerification=null;refreshChargeAction();}
  // Platform discount rows. GrabFood: 2 percent + 2 amount rows. FoodPanda: 1 percent (Delivery / Pickup) + 3 open amount rows.
  // FoodPanda keeps its own input ids so a GrabFood draft can never carry into a FoodPanda order. [typeId,valueId,default label,fallback label,mode]
  function platDiscDefs(ch){return ch==='grabfood'?[['posPlatDiscType1','posPlatDiscPct1','Delivery / Pickup','Percentage discount 1','percent'],['posPlatDiscType2','posPlatDiscPct2','','Percentage discount 2','percent'],['posPlatDiscType3','posPlatDiscAmt1','','Amount discount 1','amount'],['posPlatDiscType4','posPlatDiscAmt2','','Amount discount 2','amount']]
    :[['posFpDiscType1','posFpDiscPct1','Delivery / Pickup','Percentage discount','percent'],['posFpDiscType2','posFpDiscAmt1','','Amount discount 1','amount'],['posFpDiscType3','posFpDiscAmt2','','Amount discount 2','amount'],['posFpDiscType4','posFpDiscAmt3','','Amount discount 3','amount']];}
  function platformDiscountData(gross){
    function val(id){return Math.max(0,Number((document.getElementById(id)||{}).value)||0);}
    function typ(id,fallback){return String((document.getElementById(id)||{}).value||'').trim()||fallback;}
    var defs=platDiscDefs(posChannel);
    var lines=defs.map(function(d){var v=val(d[1]),label=typ(d[0],d[3]),amt=d[4]==='percent'?Math.round(gross*v)/100:Math.round(v*100)/100,category=/delivery/i.test(label)?'delivery_fee_discount':'merchant_funded_promo';return {category:category,type:label,mode:d[4],value:v,amount:amt};}).filter(function(d){return d.value>0;});
    var merchantPromo=Math.round(lines.filter(function(d){return d.category==='merchant_funded_promo';}).reduce(function(s,d){return s+d.amount;},0)*100)/100;
    var deliveryFeeDiscount=Math.round(lines.filter(function(d){return d.category==='delivery_fee_discount';}).reduce(function(s,d){return s+d.amount;},0)*100)/100;
    return {pct:lines.filter(function(d){return d.category==='merchant_funded_promo'&&d.mode==='percent';}).reduce(function(s,d){return s+d.value;},0),merchantPromo:merchantPromo,deliveryFeeDiscount:deliveryFeeDiscount,amount:Math.round(lines.reduce(function(s,d){return s+d.amount;},0)*100)/100,lines:lines};
  }
  function refreshPlat(){ var el=document.getElementById('posPlatCalc'); if(!el)return; function r2(n){return Math.round((Number(n)||0)*100)/100;}
    var gross=grandTotal(); var rate=channelRate(posChannel); var whtR=channelWht(posChannel); var vatR=channelVat(posChannel);
    var discounts=platformDiscountData(gross),dPct=discounts.pct,dAmt=discounts.amount;
    var commBase=(posChannel==='grabfood')?r2(gross-(Number(discounts.merchantPromo)||0)):gross;
    commBase=Math.max(0,commBase);var comm=r2(commBase*rate); var wht=r2(gross*whtR); var vat=r2(gross*vatR);
    var net=r2(gross-comm-dAmt-wht-vat);
    function ln(l,v,c){return '<div style="display:flex;justify-content:space-between;'+(c?'color:'+c+';':'')+'"><span>'+l+'</span><span>'+(v<0?'-'+peso(-v):peso(v))+'</span></div>';}
    el.innerHTML=ln('Gross',gross)
      +discounts.lines.map(function(d){return ln(esc(d.type)+' ('+(d.mode==='percent'?d.value+'%':'amount')+')',-d.amount,'#c0392b');}).join('')
      +ln('Commission ('+(Math.round(rate*1000)/10)+'%'+((posChannel==='grabfood'&&dAmt)?' after discounts':'')+')',-comm,'#c0392b')
      +(whtR?ln('Withholding tax ('+(Math.round(whtR*10000)/100)+'%)',-wht,'#c0392b'):'')
      +(vatR?ln('VAT on services ('+(Math.round(vatR*1000)/10)+'%)',-vat,'#c0392b'):'')
      +'<div style="display:flex;justify-content:space-between;font-weight:700;border-top:1px solid var(--cd);padding-top:0.2rem;margin-top:0.2rem;"><span>Net receivable</span><span>'+peso(net)+'</span></div>'
      +'<div style="font-size:0.72rem;color:var(--tl);margin-top:0.25rem;">'+(posChannel!=='grabfood'?'Commission, WHT and VAT are on gross; discounts are deducted separately. ':dAmt?'Commission is on gross less merchant-funded promo; delivery fee discount is separate; WHT/VAT are on gross. ':'All deducted from gross. ')+'Estimate — trued up at the weekly payout reconciliation.</div>';
  }
  if(isPlat){ var _plr=document.getElementById('posPlatRef'); if(_plr)_plr.oninput=refreshPlat; p.querySelectorAll('[data-plat-discount]').forEach(function(inp){inp.oninput=refreshPlat;}); refreshPlat(); }
  else if(!correction) {
  var curChange=0,keptTip=posDraft.__keepTip;
  function updateKeep(){ var w=document.getElementById('posKeepWrap'); if(!w)return; var isc=isCashMethod(pay?pay.value:'Cash'); var show=isc&&curChange>0.001; w.style.display=show?'block':'none'; var k=document.getElementById('posKeep'); var kw=document.getElementById('posKeepAmtWrap'); var amt=document.getElementById('posKeepAmt'); if(!show){ if(k)k.checked=false; if(kw)kw.style.display='none'; return; } if(amt){amt.max=curChange;amt.placeholder=String(curChange);} if(k&&k.checked){ if(kw)kw.style.display='block'; if(amt&&!amt.value)amt.value=curChange; } posDraft.__keepTip=k&&k.checked?curChange:0; }
  function refreshSingle(){ if(denomTrackingOn())return refreshDenom(); var tot=grandTotal(); var tender=document.getElementById('posTender'); var t=Number(tender&&tender.value)||0; curChange=t?Math.max(0,Math.round((t-tot)*100)/100):0; var ch=document.getElementById('posChange'); if(ch)ch.textContent=t?('Change: '+peso(curChange)):''; updateKeep(); }
  pay=document.getElementById('posPay');
  function renderReceivingAccount(){var wrap=document.getElementById('posAccountWrap');if(!wrap)return;var opts=paymentAccountOptions(pay.value),saved=posDraft.posReceivingAccount&&posDraft.posReceivingAccount.value;if(!opts.length){wrap.innerHTML='<div style="color:#c0392b;font-weight:600;font-size:.75rem;">No receiving account is assigned in POS Settings. This method cannot be charged.</div>';return;}wrap.innerHTML='<span class="pz-lbl">Receiving account</span><select class="pz-in" id="posReceivingAccount">'+opts.map(function(a){return '<option value="'+esc(a.id)+'"'+(a.id===saved?' selected':'')+'>'+esc(a.name)+'</option>';}).join('')+'</select>'+(opts.length>1?'<div style="font-size:.7rem;color:var(--tl);margin-top:.15rem;">Select the account where this customer transfer was actually received.</div>':'');var sel=document.getElementById('posReceivingAccount');if(sel)sel.onchange=invalidatePaymentVerification;}
  function syncPayMethod(changed){var isc=isCashMethod(pay.value);document.getElementById('posCashWrap').style.display=isc?'block':'none';var rw=document.getElementById('posRefWrap');if(rw)rw.style.display=isc?'none':'block';if(!isc)renderReceivingAccount();updateKeep();if(changed)invalidatePaymentVerification();}pay.onchange=function(){syncPayMethod(true);};syncPayMethod(false);
  var tender0=document.getElementById('posTender'); if(tender0)tender0.oninput=refreshSingle;
  var pk=document.getElementById('posKeep'); if(pk)pk.onchange=function(){var kw=document.getElementById('posKeepAmtWrap'); if(kw)kw.style.display=this.checked?'block':'none'; var amt=document.getElementById('posKeepAmt'); if(this.checked&&amt&&!amt.value)amt.value=curChange; refreshSingle();};
  // Change given (1 Nov 2026): the POS suggests change from its note/coin count. When the cashier
  // hands over different notes, "Edit change given" records what actually left the drawer so the
  // count stays true. When the count cannot make the change, the cashier can record the bill break
  // or recount the drawer here instead of being told to ask the customer for exact money.
  var chgEdit=null,chgEditKey='';
  function chgEdOpen(seed){var box=document.getElementById('posChgEd'),info=document.getElementById('posDenomInfo');if(!info)return;if(!box){box=document.createElement('div');box.id='posChgEd';box.style.cssText='margin-top:0.4rem;padding:0.45rem;border:1px dashed var(--cd);border-radius:6px;';info.insertAdjacentElement('afterend',box);}
    if(!seed){chgEdit=null;box.style.display='none';box.innerHTML='';refreshDenom();return;}
    chgEdit=Object.assign({},seed);box.style.display='block';
    box.innerHTML='<span class="pz-lbl">Change given — notes/coins handed to the customer</span><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:0.3rem;margin-top:0.3rem;">'+POS_DENOMS.map(function(d){return '<label style="font-size:0.68rem;color:var(--tm);display:flex;flex-direction:column;gap:0.1rem;">'+d.lbl+'<input class="pz-in" type="number" min="0" step="1" data-pcg="'+d.k+'" value="'+(chgEdit[d.k]||'')+'" placeholder="0" style="padding:0.2rem 0.3rem;"/></label>';}).join('')+'</div><button type="button" class="pz-btn sec" id="posChgEdOff" style="margin-top:0.35rem;font-size:0.75rem;">Use the suggested change</button>';
    box.querySelectorAll('[data-pcg]').forEach(function(inp){inp.oninput=function(){var c={};box.querySelectorAll('[data-pcg]').forEach(function(x){var q=Math.floor(Number(x.value)||0);if(q>0)c[x.getAttribute('data-pcg')]=q;});chgEdit=c;refreshDenom();};});
    document.getElementById('posChgEdOff').onclick=function(){chgEdOpen(null);};refreshDenom();}
  function refreshDenom(){ window.__posChangeEdit=null; var tot=grandTotal(); var r=posRcvRead(); var el=document.getElementById('posDenomInfo'); if(!el)return;
    function ln(l,v,bold){return '<div style="display:flex;justify-content:space-between;'+(bold?'font-weight:700;':'')+'"><span>'+l+'</span><span>'+v+'</span></div>';}
    var key=JSON.stringify(r.counts)+'|'+tot;
    if(key!==chgEditKey){chgEditKey=key;if(chgEdit){chgEdit=null;var ob=document.getElementById('posChgEd');if(ob){ob.style.display='none';ob.innerHTML='';}}}
    posDraft.__chgEdit=chgEdit?{key:key,counts:chgEdit}:null;
    if(r.total<tot-0.001){ el.innerHTML=ln('Amount tendered',peso(r.total))+'<div style="color:var(--tl);margin-top:0.15rem;">'+peso(tot-r.total)+' more needed for the '+peso(tot)+' sale.</div>'; window.__posChange=null; curChange=0; updateKeep(); return; }
    var change=Math.round((r.total-tot)*100)/100; curChange=change; updateKeep();
    var html=ln('Amount tendered',peso(r.total)); var balanced=true;
    if(change<=0.001){ html+=ln('Change','—'); window.__posChange={amount:0,denoms:{},short:0}; }
    else{
      var avail=mergeDenoms(shiftDrawer(), r.counts), mc=makeChange(change, avail), due=Math.round((change-posKeepTip(change))*100)/100, shown=chgEdit||mc.denoms;
      window.__posChange={amount:change,denoms:mc.denoms,short:mc.short,due:due,dueDenoms:due===change?mc.denoms:makeChange(due,avail).denoms,received:r.counts};
      html+='<div style="margin-top:0.15rem;">'+(chgEdit?'Change given (edited):':'Change:')+'</div>'
        +POS_DENOMS.filter(function(d){return shown[d.k];}).map(function(d){return '<div style="display:flex;justify-content:space-between;padding-left:0.9rem;"><span>'+shown[d.k]+' × '+d.lbl+'</span><span>'+peso(shown[d.k]*d.v)+'</span></div>';}).join('')
        +ln('Change total',peso(chgEdit?posDenomTotal(chgEdit):change-mc.short));
      if(chgEdit){ window.__posChangeEdit=chgEdit; var gt=posDenomTotal(chgEdit),lack=posDenomLack(chgEdit,avail);
        if(Math.abs(gt-due)>0.001){balanced=false;html+='<div style="color:#c0392b;font-weight:600;margin-top:0.15rem;">⚠ Change given '+peso(gt)+' must equal the change due '+peso(due)+'.</div>';}
        if(lack.length){balanced=false;html+='<div style="color:#c0392b;font-weight:600;margin-top:0.15rem;">⚠ The POS count shows only '+lack.join(', ')+'. If the drawer has more, record the bill break or recount the drawer first.</div>';} }
      else if(!mc.ok){ balanced=false; html+='<div style="color:#c0392b;font-weight:600;margin-top:0.15rem;">⚠ The POS count cannot make '+peso(change)+' exactly — short '+peso(mc.short)+'. If the drawer has the coins, the POS count is out of date: record the bill break or recount the drawer. Otherwise ask for the exact amount &amp; edit the counts.</div>'; }
      var fix=!balanced&&window.__posCashSwap&&window.__posDrawerRecount;
      html+='<div style="display:flex;flex-wrap:wrap;gap:0.3rem;margin-top:0.3rem;">'+(chgEdit?'':'<button type="button" class="pz-btn sec" data-chg="edit" style="font-size:0.75rem;">✏️ Edit change given</button>')+(fix?'<button type="button" class="pz-btn sec" data-chg="swap" style="font-size:0.75rem;">🔁 Record bill break</button><button type="button" class="pz-btn sec" data-chg="recount" style="font-size:0.75rem;">🧮 Recount drawer</button>':'')+'</div>';
    }
    html+='<div style="border-top:1px solid var(--cd);margin-top:0.3rem;padding-top:0.2rem;">'+ln('Current sale',peso(tot),true)+'</div>'
      +'<div style="text-align:right;font-size:0.75rem;font-weight:600;margin-top:0.15rem;color:'+(balanced?'#155724':'#c0392b')+';">'+(balanced?'✓ balanced':'⚠ not balanced')+'</div>';
    el.innerHTML=html;
    el.querySelectorAll('[data-chg]').forEach(function(b){b.onclick=function(){var k=b.getAttribute('data-chg');var pc=window.__posChange||{};if(k==='edit')chgEdOpen(pc.dueDenoms||{});else if(k==='swap')window.__posCashSwap(refreshDenom);else window.__posDrawerRecount(refreshDenom,pc.received||{});};});
  }
  if(denomTrackingOn()){ document.querySelectorAll('[data-prd]').forEach(function(inp){inp.oninput=refreshDenom;}); var keptChg=posDraft.__chgEdit; refreshDenom(); if(keptChg&&keptChg.key===chgEditKey)chgEdOpen(keptChg.counts); }
  splitChk=document.getElementById('posSplitChk');
  function renderSplit(){
    var tot=grandTotal(); if(!splitRows.length)splitRows.push({method:shift&&shift.floatSource==='cashless'?(posActiveMethods()[0]||{}).name:'Cash',amount:tot,cash:isCashMethod(pay.value)?posRcvRead().counts:{}});
    var cont=document.getElementById('posSplitRows');
    cont.innerHTML=splitRows.map(function(r,i){var opts=posActiveMethods().map(function(m){return '<option'+(r.method===m.name?' selected':'')+'>'+m.name+'</option>';}).join('');var row='<div style="display:flex;gap:0.3rem;margin-bottom:0.3rem;"><select class="pz-in" data-pm="'+i+'" style="flex:1;">'+opts+'</select><input class="pz-in" data-pa="'+i+'" type="number" step="any" style="width:100px;" value="'+r.amount+'"/>'+(splitRows.length>1?'<button class="pz-btn warn" data-pd="'+i+'" style="padding:0.2rem 0.45rem;">✕</button>':'')+'</div>';
      if(!isCashMethod(r.method)){var accts=paymentAccountOptions(r.method);if(!r.receivingAccountId&&accts.length===1)r.receivingAccountId=accts[0].id;row+='<select class="pz-in" data-pacct="'+i+'" style="margin-bottom:.3rem;font-size:.78rem;">'+(accts.length?accts.map(function(a){return '<option value="'+esc(a.id)+'"'+(r.receivingAccountId===a.id?' selected':'')+'>'+esc(a.name)+'</option>';}).join(''):'<option value="">No receiving account assigned</option>')+'</select><input class="pz-in" data-pr="'+i+'" placeholder="Ref no. for '+r.method+' — required" value="'+esc(r.ref)+'" style="margin-bottom:0.5rem;font-size:0.78rem;"/>';}
      else if(denomTrackingOn()){row+='<div style="margin:0 0 0.5rem 0;padding:0.35rem 0.45rem;background:#f7f3ec;border-radius:6px;"><div style="font-size:0.7rem;color:var(--tl);margin-bottom:0.2rem;">Cash received for this portion — enter notes/coins</div><div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(60px,1fr));gap:0.25rem;">'+POS_DENOMS.map(function(d){return '<label style="font-size:0.6rem;color:var(--tm);display:flex;flex-direction:column;">'+d.lbl+'<input class="pz-in" type="number" min="0" step="1" data-sdrow="'+i+'" data-sdk="'+d.k+'" data-sdv="'+d.v+'" value="'+esc((r.cash||{})[d.k])+'" placeholder="0" style="padding:0.08rem 0.2rem;"/></label>';}).join('')+'</div><div data-sdinfo="'+i+'" style="font-size:0.72rem;font-weight:600;margin-top:0.2rem;"></div></div>';}
      return row;}).join('');
    function splitInfo(){var assigned=splitRows.reduce(function(s,r){return s+(Number(r.amount)||0);},0);document.getElementById('posSplitInfo').innerHTML='Assigned '+peso(assigned)+' / Total '+peso(grandTotal())+' · '+(Math.abs(assigned-grandTotal())<0.01?'<span style="color:#2a9d5c;">balanced</span>':'<span style="color:#e63946;">off by '+peso(grandTotal()-assigned)+'</span>');}
    splitInfo();
    function sdRecalc(i){if(!Object.keys(splitRows[i].cash||{}).length)return;var received=0;cont.querySelectorAll('[data-sdrow="'+i+'"]').forEach(function(inp){received+=(Number(inp.value)||0)*(Number(inp.getAttribute('data-sdv'))||0);});received=Math.round(received*100)/100;var amt=Number(splitRows[i].amount)||0;var info=cont.querySelector('[data-sdinfo="'+i+'"]');if(!info)return;if(received<amt-0.001){info.innerHTML='<span style="color:#c0392b;">Received '+peso(received)+' · short '+peso(amt-received)+'</span>';}else{info.innerHTML='Received '+peso(received)+' · change '+peso(Math.round((received-amt)*100)/100);}}
    cont.querySelectorAll('[data-pm]').forEach(function(s){s.onchange=function(){var row=splitRows[+s.getAttribute('data-pm')],opts=paymentAccountOptions(s.value);row.method=s.value;row.receivingAccountId=opts.length?opts[0].id:'';posPaymentVerification=null;renderSplit();refreshChargeAction();};});
    cont.querySelectorAll('[data-pa]').forEach(function(inp){inp.oninput=function(){splitRows[+inp.getAttribute('data-pa')].amount=Number(inp.value)||0;posPaymentVerification=null;splitInfo();refreshChargeAction();sdRecalc(+inp.getAttribute('data-pa'));};});
    cont.querySelectorAll('[data-pr]').forEach(function(inp){inp.oninput=function(){splitRows[+inp.getAttribute('data-pr')].ref=inp.value;invalidatePaymentVerification();};});
    cont.querySelectorAll('[data-pacct]').forEach(function(inp){inp.onchange=function(){splitRows[+inp.getAttribute('data-pacct')].receivingAccountId=inp.value;invalidatePaymentVerification();};});
    cont.querySelectorAll('[data-sdrow]').forEach(function(inp){inp.oninput=function(){var i=+inp.getAttribute('data-sdrow'),r=splitRows[i];(r.cash=r.cash||{})[inp.getAttribute('data-sdk')]=inp.value;sdRecalc(i);};});
    splitRows.forEach(function(r,i){sdRecalc(i);});
    cont.querySelectorAll('[data-pd]').forEach(function(b){b.onclick=function(){splitRows.splice(+b.getAttribute('data-pd'),1);posPaymentVerification=null;renderSplit();refreshChargeAction();};});
  }
  if(disc)disc.oninput=function(){ posPaymentVerification=null;if(splitChk.checked)renderSplit(); else refreshSingle();refreshChargeAction(); };
  function showPayMode(){var on=splitChk.checked;document.getElementById('posPaySingle').style.display=on?'none':'block';document.getElementById('posPaySplit').style.display=on?'block':'none';if(on)renderSplit();else refreshSingle();}
  splitChk.onchange=function(){ posPaymentVerification=null;if(this.checked&&splitRows.length===1)splitRows[0].amount=grandTotal();showPayMode();refreshChargeAction(); };
  document.getElementById('posAddPay').onclick=function(){posPaymentVerification=null;var methods=posActiveMethods(),defaultMethod=methods.length?methods[0].name:'Cash';splitRows.push({method:defaultMethod,amount:0});renderSplit();refreshChargeAction();};
  showPayMode();
  if(keptTip&&keptTip===curChange&&pk){pk.checked=true;refreshSingle();} // same change due: the customer is still leaving it
  var payRef=document.getElementById('posPayRef');if(payRef)payRef.oninput=invalidatePaymentVerification;var paidAmount=document.getElementById('posPaidAmount');if(paidAmount)paidAmount.oninput=invalidatePaymentVerification;
  }
  refreshChargeAction();
  updateOfflineUI();
  var _sb=document.getElementById('posShiftBar'); if(_sb)_sb.innerHTML=shiftBar; renderOfflineUI();
  var _db=document.getElementById('posDiscBtn'); if(_db)_db.onclick=openDiscountModal;
  posLoyaltyWireCart(p);
  posLoyaltyWireRedeem(p);
  // A reward priced on a different cart is not a discount we may charge, so this runs on
  // every render and hands the stamps back rather than quietly adjusting the amount.
  posLoyaltyCheckStale();
  p.querySelectorAll('[data-sdrm]').forEach(function(b){b.onclick=function(){posScopedDisc.splice(+b.getAttribute('data-sdrm'),1);renderPosCart();};});
  var _pb=document.getElementById('posPkgBtn');if(_pb)_pb.onclick=function(){if(window.__openPackagePicker)return window.__openPackagePicker();if(_pb.disabled)return;var old=_pb.textContent;_pb.disabled=true;_pb.textContent='Loading packages…';window.__accazaLoadAdminModule('packages').then(function(){window.__openPackagePicker();}).catch(function(e){alert('Packages could not open. Check the connection and try again. '+((e&&e.message)||''));}).finally(function(){_pb.disabled=false;_pb.textContent=old;});};
  document.getElementById('posClear').onclick=function(){if(correction){if(confirm('Cancel this correction? The original completed order will remain unchanged.')){posCompletedCorrection=null;posCart={};posDraft={};posPaymentVerification=null;window.__posPkgs=[];posScopedDisc=[];posLoyaltyReset();renderPosCart({fresh:true});}return;}if(Object.keys(posCart).length&&confirm(posQrTicket?'Clear this checkout? The QR ticket will remain available to resume.':'Clear this sale?')){posCart={};posDraft={};posPaymentVerification=null;posQrTicket=null;window.__posPkgs=[];posScopedDisc=[];posLoyaltyReset();renderPosCart({fresh:true});}};
  var _join=document.getElementById('posJoinShift'); if(_join)_join.onclick=function(){joinPosShift();};
  var _hold=document.getElementById('posHold'); if(_hold)_hold.onclick=function(){ if(!Object.keys(posCart).length)return; var a=A(); a.set(a.ref(a.db,'heldOrders/'+uid('hold_')),{cart:posCart,registerId:window.posRegisterId||'',ts:Date.now(),staff:(window.__posShift&&window.__posShift.staff)||'—',note:(document.getElementById('posCust').value||'').trim()}); posCart={};posDraft={};posPaymentVerification=null;window.__posPkgs=[]; renderPosCart({fresh:true}); alert('Order held. Recall it from Register Ops.'); };
  document.getElementById('posCharge').onclick=async function(){
    if(window.AccazaPosTabGuard&&!window.AccazaPosTabGuard.canCharge()){window.AccazaPosTabGuard.explain();return;}
    var chargeButton=this;if(posChargeBusy)return;posChargeBusy=true;chargeButton.disabled=true;chargeButton.textContent='Processing…';
    try{return await (async function(){
    if(!window.__posShift){alert('Open a shift first (Register Ops tab).');return;}
    var _seller=posSellerState();if(!_seller.ok){alert('This shift belongs to '+_seller.owner+'. Join the shift before taking payment.');return;}
    var tot=grandTotal();
    if(correction){await completeCompletedOrderCorrection(tot);return;}
    if(isPlat){
      if(tot<=0){alert('Add items to the sale first.');return;}
      var pref=(document.getElementById('posPlatRef').value||'').trim();
      if(!pref){alert(chLabel+' order # is required — key in the platform order number.');return;}
      if(posChannel==='grabfood'&&!/^gf-/i.test(pref)){pref='GF-'+pref;}
      if(posChannel==='foodpanda'&&!/^fp-/i.test(pref)){pref='FP-'+pref;}
      try{
        var _idxSnap=await A().get(A().ref(A().db,'platformRefIndex/'+posChannel+'/'+platformRefKey(pref)));
        if(_idxSnap&&_idxSnap.exists()){
          var _dupOrder=(_idxSnap.val()||{}).orderId||'';
          alert('⛔ '+chLabel+' order number '+pref+' has already been used'+(_dupOrder?(' — recorded as order '+_dupOrder):'')+'.\n\nA Grab/FoodPanda reference can only be used once. If that order needs correcting, void it first — do not re-enter the same number.');
          return;
        }
      }catch(_e){/* index lookup unavailable (offline) — allow; the server still flags any duplicate */}
      var _r2=function(n){return Math.round((Number(n)||0)*100)/100;};
      var prate=channelRate(posChannel),pwhtR=channelWht(posChannel),pvatR=channelVat(posChannel);
      var pdiscounts=platformDiscountData(tot),pdPct=pdiscounts.pct,pdAmt=pdiscounts.amount;
      if(pdAmt>tot){alert('Total platform discounts cannot be greater than the gross sale.');return;}
      var pcommBase=(posChannel==='grabfood')?_r2(tot-(Number(pdiscounts.merchantPromo)||0)):tot;
      var pcomm=_r2(pcommBase*prate), pwht=_r2(tot*pwhtR), pvat=_r2(tot*pvatR);
      var pNetSales=_r2(tot-pdAmt); var pnet=_r2(tot-pcomm-pdAmt-pwht-pvat);
      await chargeSale(sub,pNetSales,null,{channel:posChannel,platformRef:pref,gross:tot,discountPct:pdPct,discountAmt:pdAmt,discountLines:pdiscounts.lines,merchantPromo:Number(pdiscounts.merchantPromo)||0,deliveryFeeDiscount:Number(pdiscounts.deliveryFeeDiscount)||0,netSales:pNetSales,commission:pcomm,commissionRate:prate,wht:pwht,whtRate:pwhtR,vat:pvat,vatRate:pvatR,net:pnet});
      return;
    }
    var d=Number(disc&&disc.value)||0,discountApproval=null;
    var payments;
    if(splitChk.checked){ var assigned=splitRows.reduce(function(s,r){return s+(Number(r.amount)||0);},0); if(Math.abs(assigned-tot)>0.01){alert('Split payments must add up to the total.');return;}if(splitRows.some(function(r){return !(Number(r.amount)>0);})){alert('Each split payment must be greater than zero.');return;} if(splitRows.some(function(r){return !isCashMethod(r.method)&&!String(r.ref||'').trim();})){alert('Enter a reference number for every non-cash payment before charging.');return;}if(splitRows.some(function(r){return !isCashMethod(r.method)&&!resolvedPayment(r.method,r.receivingAccountId,r.amount,r.ref);})){alert('Assign a valid receiving account to every non-cash payment in POS Settings.');return;}
      var _splitBad=false;
      payments=splitRows.map(function(r,i){
        if(isCashMethod(r.method)){ var amt=Number(r.amount)||0;
          if(denomTrackingOn()){ var rc={},rt=0; document.querySelectorAll('[data-sdrow="'+i+'"]').forEach(function(inp){var q=Number(inp.value)||0;if(q>0){rc[inp.getAttribute('data-sdk')]=(rc[inp.getAttribute('data-sdk')]||0)+q;rt+=q*(Number(inp.getAttribute('data-sdv'))||0);}}); rt=Math.round(rt*100)/100; if(rt<amt-0.001)_splitBad=true; var chg=Math.round((rt-amt)*100)/100; var mc=makeChange(chg, mergeDenoms(shiftDrawer(),rc)); return {method:r.method,amount:amt,tendered:rt,change:chg,ref:'',cashReceived:rc,cashChange:mc.denoms,changeShort:mc.ok?0:mc.short}; }
          return {method:r.method,amount:amt,tendered:amt,change:0,ref:'',tipRounding:0};
        }
        return resolvedPayment(r.method,r.receivingAccountId,r.amount,r.ref);
      });
      if(_splitBad){alert('The cash received for a cash portion is less than that portion — enter the notes/coins received.');return;}
    }
    else { var m=pay.value; var isc=isCashMethod(m);
      if(!isc){ var ref1=(document.getElementById('posPayRef').value||'').trim(),acct1=(document.getElementById('posReceivingAccount')||{}).value||'',received=Math.round((Number((document.getElementById('posPaidAmount')||{}).value)||tot)*100)/100; if(!ref1){alert('Enter the '+m+' reference number before charging.');return;}var resolved=resolvedPayment(m,acct1,received,ref1);if(!resolved){alert('Assign a valid receiving account to '+m+' in POS Settings before charging.');return;}payments=[resolved]; }
      else if(denomTrackingOn()){ var r=posRcvRead(); if(r.total<tot-0.001){alert('Cash received ('+peso(r.total)+') is less than the total ('+peso(tot)+').');return;} var chg=Math.round((r.total-tot)*100)/100; var tip=posKeepTip(chg); var giveChg=Math.round((chg-tip)*100)/100; var ce=window.__posChangeEdit,mc; if(ce&&giveChg>0.001){ var lk=posDenomLack(ce,mergeDenoms(shiftDrawer(),r.counts)),ct=posDenomTotal(ce); if(Math.abs(ct-giveChg)>0.001){alert('Change given ('+peso(ct)+') must equal the change due ('+peso(giveChg)+'). Fix the change given, or tap "Use the suggested change".');return;} if(lk.length){alert('The POS count shows only '+lk.join(', ')+' in the drawer. Record the bill break or recount the drawer first.');return;} mc={denoms:Object.assign({},ce),ok:true,short:0}; } else { ce=null; mc=makeChange(giveChg, mergeDenoms(shiftDrawer(),r.counts)); } payments=[{method:m,amount:tot,tendered:r.total,change:giveChg,ref:'',cashReceived:r.counts,cashChange:mc.denoms,changeShort:mc.ok?0:mc.short,tipRounding:tip}]; if(ce)payments[0].changeEdited=true; }
      else { var tv=Number((document.getElementById('posTender')||{}).value)||0; if(tv&&tv<tot){alert('Cash tendered is less than the total.');return;} var chg2=tv?Math.max(0,Math.round((tv-tot)*100)/100):0; var tip2=posKeepTip(chg2); payments=[{method:m,amount:tot,tendered:tv,change:Math.round((chg2-tip2)*100)/100,ref:'',tipRounding:tip2}]; }
    }
    var verificationSignature=paymentVerificationSignature(payments,tot),direct=directPaymentRows(payments),verificationPolicy=paymentVerificationPolicy(payments),cashierVerification=null,receiptSignature=JSON.stringify(direct.map(function(p){return[p.method,p.receivingAccountId,Math.round((+p.amount||0)*100)/100,p.ref];})),receiptVerified=posPaymentVerification&&posPaymentVerification.receiptSignature===receiptSignature;
    if(direct.length&&boothOffline()&&!receiptVerified){if(!confirm(BOOTH_OFFLINE_NOTE))return;}
    else if(direct.length&&verificationPolicy==='cashier_manager'&&(!posPaymentVerification||posPaymentVerification.signature!==verificationSignature&&!receiptVerified)){
      var receivedTotal=Math.round(direct.reduce(function(s,p){return s+(+p.amount||0);},0)*100)/100;try{cashierVerification=await cashierVerificationGate(payments,receivedTotal,window.posRegisterId?'Event booth payment received':'In-store payment received');}catch(e){return;}
      posPaymentVerification={required:true,reference:cashierVerification.reference||'',signature:paymentVerificationSignature(payments,tot),receiptSignature:receiptSignature,receivedAmount:receivedTotal};var paidField=document.getElementById('posPaidAmount');if(paidField&&!paidField.value){paidField.value=receivedTotal;posDraft.posPaidAmount={value:String(receivedTotal),checked:false,type:'number'};}
      (window.accazaToast||function(){})('Payment verified · complete the sale when ready','ok');return;
    }
    cashierVerification=direct.length&&verificationPolicy==='cashier_manager'&&posPaymentVerification||{required:false};
    var prepaidRefund=null,ePaid=Math.round(direct.reduce(function(s,p){return s+(+p.amount||0);},0)*100)/100,aPaid=Math.round(payments.reduce(function(s,p){return s+(+p.amount||0);},0)*100)/100,excess=Math.round((aPaid-tot)*100)/100;
    if(direct.length&&excess<-.009){alert('Payments are '+peso(-excess)+' short of the corrected order total.');return;}
    if(excess>.009){if(splitChk.checked||direct.length!==1||payments.length!==1){alert('Before-completion cash refund supports one GCash, Maya, or bank payment only.');return;}if(window.__online===false){alert('Reconnect before recording or paying this cash refund.');return;}if(verificationPolicy!=='cashier_manager'||!receiptVerified){alert('Verify the full electronic payment before returning cash.');return;}var refundDenoms={};if(denomTrackingOn()){var changePlan=makeChange(excess,shiftDrawer());if(!changePlan.ok){alert('The drawer cannot provide exactly '+peso(excess)+' without using unavailable notes or coins.');return;}refundDenoms=changePlan.denoms;}var rv;try{rv=await F().run({title:'Complete corrected sale · cash refund',subtitle:'Received '+peso(ePaid)+' electronically · corrected sale '+peso(tot)+' · return '+peso(excess)+' cash',submitLabel:'Complete sale and record refund',busyLabel:'Saving sale and refund…',fields:[{name:'reason',label:'What changed?',type:'textarea',required:true,maxLength:300,placeholder:'Example: Large Iced Latte changed to Regular Iced Latte'},{name:'customerAcknowledgement',label:'Customer acknowledgement',required:true,maxLength:160,placeholder:'Customer name, receipt note, or signature reference'},{name:'confirmed',label:'I understand cash is handed over only after POS confirms this transaction',type:'checkbox',required:true}]},function(v){return v;});}catch(e){return;}prepaidRefund={amount:excess,paidAmount:ePaid,refundMethod:'Cash',reason:rv.reason,customerAcknowledgement:rv.customerAcknowledgement,shiftId:shift.id,denoms:refundDenoms};}
    if(d>0){var a0=A();if(!a0.managerApproval||!a0.consumeManagerApproval){alert('Privileged discount approval is unavailable. Refresh the portal.');return;}var discountSource='manual_discount_'+shift.id+'_'+Date.now();try{var dap=await a0.managerApproval('manual_discount',discountSource,d,'Approve manual POS discount');var dcr=await a0.consumeManagerApproval({action:'manual_discount',sourceId:discountSource,amount:d,operationKey:discountSource,approvalId:dap.approvalId}),dcd=(dcr&&dcr.data)||dcr||{};discountApproval={approvalId:dap.approvalId,approvedBy:dcd.approvedBy||'',approvedByUid:dcd.approvedByUid||'',approvedRole:dcd.approvedRole||'',sourceId:discountSource};}catch(e){if(String((e&&e.message)||e).indexOf('cancelled')<0)alert('Discount approval failed: '+((e&&e.message)||e));return;} }
    await chargeSale(sub,tot,payments,null,discountApproval,cashierVerification,prepaidRefund);
    })();}finally{posChargeBusy=false;if(document.body.contains(chargeButton))refreshChargeAction();}
  };
}
