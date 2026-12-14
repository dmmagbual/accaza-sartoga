function openShift(){
  var od=denomRead('opsOpenDenom'),float=Math.round(od.total*100)/100;
  var registerId=window.posRegisterId||'',booth=(window.posEventRegisters||{})[registerId];
  if(registerId&&(!booth||booth.status!=='active'))return alert('Choose an active booth in Events & registers before opening a shift.');
  if(Object.values(od.counts).some(function(q){return !Number.isInteger(q)||q<0||q>10000;}))return alert('Count whole notes and coins only.');
  var fixedMode=!registerId&&fixedFloatCfg!=null,mismatch=fixedMode&&Math.abs(float-fixedFloatCfg)>.009;
  var fields=[{name:'pin',label:'Your POS PIN',type:'password',required:true,maxLength:6,placeholder:'4–6 digits',validate:function(v){return /^[0-9]{4,6}$/.test(v)?'':'Enter a 4–6 digit PIN.';}}];
  if(registerId){
    fields.unshift(float?{name:'floatSource',label:'Where did the opening cash come from?',type:'select',required:true,options:[
      {value:'',label:'Select cash source'},{value:'cash',label:'Café Cash on Hand'},{value:'undeposited',label:'Undeposited Collection'}
    ]}:{name:'cashless',type:'checkbox',label:'Open cashless with ₱0. No cash payments or cash refunds.',required:true,validate:function(v){return v?'':'Confirm cashless operation or cancel and count your opening cash.';}});
  }
  if(mismatch)fields.push({name:'reason',label:'Reason opening float differs from fixed amount',type:'textarea',required:true,maxLength:300});
  var label=registerId?eventLabel(booth):'Main café';
  F().run({title:'Open my shift',subtitle:label+' · Counted '+peso(float)+(registerId?' · Manager authorization required.':' · Your signed-in staff profile will be recorded.'),submitLabel:mismatch?'Request exception & open':'Open my shift',busyLabel:'Opening…',fields:fields},async function(v){
    var p={registerId:registerId,pin:v.pin,openingFloat:float,openCount:od.counts,floatMode:fixedMode?'fixed':'opening-count'};
    var reply;
    try{
    if(registerId){
      p.floatSource=float?v.floatSource:'cashless';
      var reason=label+' · '+(float?(p.floatSource==='cash'?'Café Cash on Hand':'Undeposited Collection'):'Cashless')+' · '+((window.__accazaAuthz||{}).name||'Signed-in cashier');
      var approval=await A().managerApproval('booth_opening_float',registerId,float,reason,{change:{floatSource:p.floatSource,openCount:p.openCount}});
      p.approvalId=approval.approvalId;
    }else if(mismatch){
      var ap=await A().managerApproval('fixed_float_exception','pending',Math.abs(float-fixedFloatCfg),v.reason);
      p.reason=v.reason;p.approvalId=ap.approvalId;
    }
    reply=await A().openLinkedPosShift(p);}
    catch(e){
      var msg=String(e&&e.message||e||'');
      if(/unauthenticated/.test(e&&e.code||'')||/^unauthenticated$/i.test(msg))throw new Error('Sign-in was not accepted. Check your connection and staff session in Register Ops before retrying. Keep any unsynced sales on this device.');
      if(!msg||/^(internal|unavailable|deadline-exceeded)$/i.test(msg)||/cancelled|deadline-exceeded|unavailable/.test(e&&e.code||''))throw new Error('Opening could not be confirmed. Check Register Ops for an open shift before retrying. '+msg);
      throw e;
    }
    var shift=reply&&((reply.data&&reply.data.shift)||reply.shift);
    if(!shift||!shift.id||shift.status!=='open'||(shift.registerId||'')!==registerId)throw new Error('The server did not confirm this register. Check Register Ops before retrying.');
    return shift;
  }).then(function(shift){
    if(registerId)alert('Shift opened · '+label+' · '+(shift.shiftReference||'Reference pending')+' · '+peso(shift.openingFloat));
    if(window.__posLog)window.__posLog('shift-open',shift.id,'float '+peso(float)+(mismatch?' · fixed_float_exception':''));
  }).catch(function(e){if(e.code!=='cancelled')alert('Could not open your shift: '+((e&&e.message)||e));});
}
// 24 Sep 2026 (SH-945869): a tablet-side check failure sent a clean shift to handover. Wait out
// drops, allow 30 s, retry a transient server error once, and tag the failed step for the handover.
var CLOSE_CHECK_TIMEOUT_MS=30000,CLOSE_CHECK_RECONNECT_MS=15000;
function closeStepError(step,e){var err=(e&&typeof e==='object'&&typeof e.message==='string')?e:new Error(String((e&&e.message)||e||'Close check failed'));if(!err.closeStep)err.closeStep=step;return err;}
function closeCheckStep(step,work){return Promise.resolve(work).catch(function(e){throw closeStepError(step,e);});}
function waitForConnection(ms){if(window.__online!==false)return Promise.resolve();return new Promise(function(resolve,reject){var started=Date.now(),timer=setInterval(function(){if(window.__online!==false){clearInterval(timer);resolve();}else if(Date.now()-started>=ms){clearInterval(timer);reject(closeStepError('connection',new Error('The shift cannot close while offline. Keep the shift open until the connection returns and every sale is synchronized.')));}},250);});}
function transientCloseError(e){var code=String((e&&e.code)||'').replace(/^functions\//,'');return ['unavailable','deadline-exceeded','internal','unknown','aborted','resource-exhausted'].indexOf(code)>-1||/network|fetch|timeout|timed out/i.test(String((e&&e.message)||''));}
function closeCheckProgress(text){var el=document.getElementById('posCloseCheckStatus');if(!text){if(el)el.remove();return;}if(!el){el=document.createElement('div');el.id='posCloseCheckStatus';el.setAttribute('role','status');el.style.cssText='position:fixed;left:50%;top:1rem;transform:translateX(-50%);z-index:10000;background:#fff;border:1px solid #ccc;border-radius:8px;padding:.6rem 1rem;box-shadow:0 4px 16px rgba(0,0,0,.2);font-size:.85rem;';document.body.appendChild(el);}el.textContent=text;}
async function continuityReadyForClose(){
  var timer;closeCheckProgress('Checking that every sale is synchronized…');
  try{return await Promise.race([inspectShiftCloseQueue(),new Promise(function(_resolve,reject){timer=setTimeout(function(){reject(closeStepError('timeout',new Error('The sync check did not finish within '+Math.round(CLOSE_CHECK_TIMEOUT_MS/1000)+' seconds.')));},CLOSE_CHECK_TIMEOUT_MS);})]);}
  finally{clearTimeout(timer);closeCheckProgress('');}
}
async function inspectShiftCloseQueue(){
  await waitForConnection(CLOSE_CHECK_RECONNECT_MS);
  if(!window.AccazaOfflineQueue||!window.AccazaOfflineQueue.summary)throw closeStepError('queue',new Error('The durable transaction queue is unavailable. Refresh the POS before closing the shift.'));
  if(window.__flushOfflineQueue)await closeCheckStep('sync',window.__flushOfflineQueue());
  // Only this shift's sales block its close. Sales left on this device from an earlier
  // shift were captured by the server when refused and are recovered by management.
  var state=await closeCheckStep('queue',window.AccazaOfflineQueue.summary()),current=window.__posShift||{},outstanding=(state.rows||[]).filter(function(row){return row&&row.status!=='synced'&&!(row.order&&row.order.shiftId&&current.id&&row.order.shiftId!==current.id);}).length;
  if(outstanding)throw closeStepError('queue',new Error('The shift cannot close: '+outstanding+' sale(s) still require synchronization. Open the sync queue and retry them first.'));
  await waitForConnection(CLOSE_CHECK_RECONNECT_MS);
  if(window.__reportPosSyncHealth)await closeCheckStep('device report',window.__reportPosSyncHealth(true));
  var a=A(),shift=window.__posShift;if(!a||!a.callables||!a.callables.verifyShiftCloseReadiness||!shift||!shift.id)throw closeStepError('setup',new Error('The server close-verification service is unavailable. Refresh the POS before closing the shift.'));
  var health=window.AccazaPosSyncHealth;if(!health||!health.deviceId)throw closeStepError('setup',new Error('This POS device has no synchronization identity. Refresh the POS before closing the shift.'));
  var payload={shiftId:shift.id,deviceId:health.deviceId()};
  try{await a.callables.verifyShiftCloseReadiness(payload);}
  catch(e){
    // A business refusal is final; a dropped or slow request is retried once.
    if(!transientCloseError(e))throw closeStepError('server check',e);
    await new Promise(function(resolve){setTimeout(resolve,1500);});
    await waitForConnection(CLOSE_CHECK_RECONNECT_MS);
    if(window.__reportPosSyncHealth)await closeCheckStep('device report',window.__reportPosSyncHealth(true));
    await closeCheckStep('server check',a.callables.verifyShiftCloseReadiness(payload));
  }
  return state;
}
// Serving queue review taken just before the cash count (29 Sep 2026). It is recorded on the
// shift and printed on the Z report; it can never stop the close.
var pendingServiceReview=null;
async function closeShift(){
  if(!activeShift)return;var shift=activeShift;
  var closeAuthz=window.__accazaAuthz||{},managementClosingAnotherShift=['owner','superadmin','admin','manager'].indexOf(String(closeAuthz.role))>=0&&(!shift.accountUid||shift.accountUid!==closeAuthz.uid);
  if(managementClosingAnotherShift){openHandoverCount(shift,new Error('Management-assisted close: recount the entire drawer, including the retained float, and attest the count.'));return;}
  try{await continuityReadyForClose();}catch(error){openHandoverCount(shift,error);return;}
  pendingServiceReview=null;
  try{if(typeof window.__serveQueueCloseReview==='function'){var review=await window.__serveQueueCloseReview(shift);if(review&&review.cancelled)return;pendingServiceReview=review?JSON.parse(JSON.stringify(review)):null;}}catch(_reviewError){pendingServiceReview=null;}
  var recon=denomTrackingOnR()&&shift.drawer;
  var mask=document.createElement('div'); mask.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem;';
  document.body.appendChild(mask);
  function close(){document.body.removeChild(mask);}
  function box(inner){return '<div style="background:#fff;border-radius:10px;max-width:560px;width:100%;max-height:90vh;overflow:auto;padding:1.2rem;">'+inner+'</div>';}
  function closeWithCount(counts,total){close();finalizeClose(shift,total,counts);}
  if(!recon){
    mask.innerHTML=box('<div style="font-weight:700;color:var(--bd);margin-bottom:0.2rem;">Close shift — count the drawer</div><p class="pz-sub" style="margin-top:0.2rem;">Enter the quantity of each bill and coin. The expected figure is hidden until you submit (blind count).</p>'+denomGridHtml('opsCloseDenom')+'<div style="display:flex;gap:0.5rem;margin-top:1rem;"><button class="pz-btn ok" id="cS">Submit count &amp; Z-report</button><button class="pz-btn sec" id="cC">Cancel</button></div>');
    wireDenom('opsCloseDenom');
    mask.querySelector('#cC').onclick=close;
    mask.querySelector('#cS').onclick=function(){var r=denomRead('opsCloseDenom');closeWithCount(r.counts,r.total);};
    return;
  }
  var drawer=shift.drawer||{}; var exCash=computeZ(shift).expectedCash;
  // Boxed rows: each denomination is one bordered band so the label, count and amount read as a single line.
  var CC_BG='#faf6ef',CC_BD='#d9c9ae',CC_HL_BG='#fff1cf',CC_HL_BD='#c8a24a';
  function ccCell(extra){return 'padding:0.28rem 0.55rem;background:'+CC_BG+';border-top:1px solid '+CC_BD+';border-bottom:1px solid '+CC_BD+';'+(extra||'');}
  function ccFirst(extra){return ccCell('border-left:1px solid '+CC_BD+';border-radius:6px 0 0 6px;font-weight:700;'+(extra||''));}
  function ccLast(extra){return ccCell('text-align:right;border-right:1px solid '+CC_BD+';border-radius:0 6px 6px 0;'+(extra||''));}
  var CC_TABLE='<table style="width:100%;border-collapse:separate;border-spacing:0 3px;font-size:0.9rem;">';
  function renderBlind(){
    mask.innerHTML=box('<div style="font-weight:700;color:var(--bd);margin-bottom:0.2rem;">Close shift — count the drawer</div>'
      +'<p class="pz-sub" style="margin-top:0.2rem;">Count the drawer and enter each denomination. Expected stays hidden until you reveal (blind count).</p>'
      +'<div style="overflow-x:auto;">'+CC_TABLE+'<thead><tr><th style="text-align:left;padding:0.2rem 0.55rem;">Denom</th><th style="text-align:right;padding:0.2rem 0.55rem;">Actual count</th><th style="text-align:right;padding:0.2rem 0.55rem;">Amount</th></tr></thead><tbody>'
      +DENOMS.map(function(d){return '<tr data-ccrow="'+d.k+'" style="cursor:text;"><td style="'+ccFirst()+'">'+d.lbl+'</td><td style="'+ccCell('text-align:right;')+'"><input type="number" inputmode="numeric" min="0" step="1" data-cc="'+d.k+'" data-cv="'+d.v+'" placeholder="0" aria-label="'+d.lbl+' count" style="width:80px;text-align:right;border:1px solid #bbb;border-radius:4px;padding:0.12rem 0.35rem;font-size:0.95rem;background:#fff;"/></td><td data-ccamt="'+d.k+'" style="'+ccLast('color:#777;min-width:88px;')+'">—</td></tr>';}).join('')
      +'</tbody></table></div>'
      +'<div style="text-align:right;font-weight:700;margin-top:0.5rem;">Counted: <span id="ccTotal">₱0.00</span></div>'
      +'<div style="display:flex;gap:0.5rem;margin-top:1rem;"><button class="pz-btn ok" id="cR">Confirm cash count</button><button class="pz-btn sec" id="cC">Cancel</button></div>');
    function tot(){var t=0;mask.querySelectorAll('[data-cc]').forEach(function(i){var q=Number(i.value)||0,amt=q*(Number(i.getAttribute('data-cv'))||0);t+=amt;var a=mask.querySelector('[data-ccamt="'+i.getAttribute('data-cc')+'"]');if(a){a.textContent=q?peso(amt):'—';a.style.color=q?'#3b2a1a':'#777';}});var el=mask.querySelector('#ccTotal');if(el)el.textContent=peso(t);}
    function ccHighlight(tr,on){if(!tr)return;tr.querySelectorAll('td').forEach(function(td){td.style.background=on?CC_HL_BG:CC_BG;td.style.borderTopColor=on?CC_HL_BD:CC_BD;td.style.borderBottomColor=on?CC_HL_BD:CC_BD;if(td.style.borderLeftWidth)td.style.borderLeftColor=on?CC_HL_BD:CC_BD;if(td.style.borderRightWidth)td.style.borderRightColor=on?CC_HL_BD:CC_BD;});}
    mask.querySelectorAll('[data-cc]').forEach(function(i){var tr=i.closest('tr');i.oninput=tot;i.onfocus=function(){ccHighlight(tr,true);};i.onblur=function(){ccHighlight(tr,false);};if(tr)tr.onclick=function(e){if(e.target!==i)i.focus();};}); tot();
    mask.querySelector('#cC').onclick=close;
    mask.querySelector('#cR').onclick=function(){var counts={},total=0;mask.querySelectorAll('[data-cc]').forEach(function(i){var q=Number(i.value)||0;if(q>0){counts[i.getAttribute('data-cc')]=q;total+=q*(Number(i.getAttribute('data-cv'))||0);}});renderReveal(counts,Math.round(total*100)/100);};
  }
  function renderReveal(counts,total){
    var totalOnly=reconcileTotalOnlyR();
    var vary=Math.round((total-exCash)*100)/100; var tolv=Number(toleranceCfg.cashPeso)||0; var withinTol=Math.abs(vary)<=tolv;
    var denomTbl=totalOnly?'' : ('<div style="overflow-x:auto;">'+CC_TABLE+'<thead><tr><th style="text-align:left;padding:0.2rem 0.55rem;">Denom</th><th style="text-align:right;padding:0.2rem 0.55rem;">Actual</th><th style="text-align:right;padding:0.2rem 0.55rem;">Expected</th><th style="text-align:right;padding:0.2rem 0.55rem;">Var</th></tr></thead><tbody>'
      +DENOMS.map(function(d){var act=Number(counts[d.k])||0;var exp=Number(drawer[d.k])||0;if(!act&&!exp)return '';var dv=act-exp;var col=dv?(dv<0?'#c0392b':'#8a6d1b'):'#155724';return '<tr><td style="'+ccFirst()+'">'+d.lbl+'</td><td style="'+ccCell('text-align:right;')+'">'+act+'</td><td style="'+ccCell('text-align:right;color:#555;')+'">'+exp+'</td><td style="'+ccLast('font-weight:600;color:'+col+';')+'">'+(dv>0?'+':'')+dv+'</td></tr>';}).join('')
      +'</tbody></table><div style="font-size:0.72rem;color:var(--tl);margin-top:0.2rem;">Per-denomination differences are normal (change-making, breaking bills, tips kept). Only the total below decides the shift.</div></div>');
    mask.innerHTML=box('<div style="font-weight:700;color:var(--bd);margin-bottom:0.2rem;">Close shift — reconciliation</div>'
      +'<p class="pz-sub" style="margin-top:0.2rem;">Count confirmed &amp; locked. Review, then close. Privileged approval is needed to reopen and recount.</p>'
      +denomTbl
      +'<div style="margin-top:0.6rem;font-weight:700;"><div style="display:flex;justify-content:space-between;"><span>Counted</span><span>'+peso(total)+'</span></div><div style="display:flex;justify-content:space-between;"><span>Expected</span><span>'+peso(exCash)+'</span></div><div style="display:flex;justify-content:space-between;color:'+(withinTol?'#155724':'#c0392b')+';"><span>Variance</span><span>'+peso(vary)+'</span></div></div>'
      +'<div style="font-size:0.78rem;margin-top:0.3rem;color:'+(withinTol?'#155724':'#c0392b')+';">'+(withinTol?('✓ Within tolerance (±'+peso(tolv)+').'):('⚠ Over tolerance (±'+peso(tolv)+') — a discrepancy audit record will be logged.'))+'</div>'
      +(Math.abs(vary)>=.005?'<div style="margin-top:.65rem;padding:.65rem;border:1px solid #b7791f;background:#fffaf0;color:#7b4d0b;border-radius:6px;"><b>Manager reconciliation required after close</b><div style="font-size:.76rem;margin-top:.2rem;">Closing is allowed so operations can continue. The '+(vary>0?'overage':'shortage')+' will remain pending in Finance Books until a manager revalidates and resolves it in Discrepancies.</div></div>':'')
      +'<div style="display:flex;gap:0.5rem;margin-top:1rem;"><button class="pz-btn ok" id="cF">Close shift & Z-report</button><button class="pz-btn sec" id="cB">🔒 Reopen count (manager)</button></div>');
    mask.querySelector('#cB').onclick=function(){var a=A();if(!a.managerApproval||!a.consumeManagerApproval){alert('3D approval service is not available. Refresh the portal.');return;}a.managerApproval('reopen_cash_count',shift.id,null,'Reopen confirmed cash count').then(function(ap){return a.consumeManagerApproval({action:'reopen_cash_count',sourceId:shift.id,operationKey:'reopen_'+shift.id+'_'+Date.now(),approvalId:ap.approvalId});}).then(function(){renderBlind();}).catch(function(e){if(String((e&&e.message)||e).indexOf('cancelled')<0)alert('Could not reopen count: '+((e&&e.message)||e));});};
    mask.querySelector('#cF').onclick=function(){closeWithCount(counts,total);};
  }
  renderBlind();
}
async function finalizeClose(shift,counted,counts){
  try{await continuityReadyForClose();}catch(error){openHandoverCount(shift,error,counts);return;} // Your cash count was not submitted; the shift remains open until handover is acknowledged.
  var saleList;try{saleList=await loadShiftTransactions(shift.id);}catch(_e){saleList=shiftSales(shift);}
  var z=computeZ(shift,saleList),closedAt=Date.now();z.countedCash=counted;z.variance=Math.round((counted-z.expectedCash)*100)/100;z.closeCount=counts;z.expectedDrawer=shift.drawer||null;z.cashToSettle=Math.max(0,Math.round((counted-z.retainedFloat)*100)/100);
  z.actualFloatRetained=Math.max(0,Math.min(counted,z.retainedFloat));z.floatShortfall=Math.max(0,Math.round((z.retainedFloat-z.actualFloatRetained)*100)/100);
  var shiftRef=durableRegisterReference(shift,true),snapshot={schemaVersion:4,shiftReference:shiftRef,capturedAt:closedAt,calculation:'float + cash sales + tips - cash refunds + pay-ins - pay-outs',floatMode:shift.floatMode||(fixedFloatCfg!=null?'fixed':'opening-count'),configuredFloat:shift.registerId?null:shift.configuredFloat!=null?Number(shift.configuredFloat):(fixedFloatCfg!=null?fixedFloatCfg:null),openingFloat:Number(shift.openingFloat)||0,retainedFloat:z.retainedFloat,actualFloatRetained:z.actualFloatRetained,floatShortfall:z.floatShortfall,tolerance:Number(toleranceCfg.cashPeso)||0,reconcileTotalOnly:reconcileTotalOnlyR(),tx:z.tx,gross:z.gross,discounts:z.discounts,refunds:z.refunds,cashRefunds:z.cashRefunds,net:z.net,cashSales:z.cashSales,tips:z.tips,bySeller:z.bySeller||{},payIns:z.payIns,payOuts:z.payOuts,expectedCash:z.expectedCash,countedCash:counted,variance:z.variance,varianceStatus:Math.abs(z.variance)>=.005?'pending_manager_reconciliation':'reconciled',cashToSettle:z.cashToSettle,byMethod:z.byMethod,byChannel:z.byChannel,voidCount:z.voidCount,voidAmt:z.voidAmt,pending:z.pending,pendingCount:z.pendingCount,openCount:shift.openCount||{},closeCount:counts||{},expectedDrawer:shift.drawer||{},payInEntries:(shift.payIns||[]),payOutEntries:(shift.payOuts||[]),floatException:shift.floatException||null,sales:saleList.map(function(o){return{id:o.id||'',date:o.date||'',time:o.time||'',occurredAt:(window.AccazaSales&&window.AccazaSales.stamp?window.AccazaSales.stamp(o):0),timestamp:Number(o.timestamp)||0,total:Number(o.total)||0,correctedOrderTotal:o.correctedOrderTotal!=null?Number(o.correctedOrderTotal):null,correctedOrderId:o.correctedOrderId||'',completedOrderCorrectionId:o.completedOrderCorrectionId||'',channel:o.channel||'instore',payment:o.payment||'',payments:o.payments||null,refundAmount:Number(o.refundAmount)||0,refundPayments:o.refundPayments||null,refundHistory:o.refundHistory||null,preCompletionCashRefund:o.preCompletionCashRefund||null};})};
  var closed={status:'closed',shiftReference:shiftRef,closeAt:closedAt,openingFloat:shift.openingFloat,openCount:shift.openCount||null,closeCount:counts,drawerExpected:shift.drawer||null,tx:z.tx,gross:z.gross,discounts:z.discounts,refunds:z.refunds,cashRefunds:z.cashRefunds,tips:z.tips,net:z.net,byMethod:z.byMethod,voidCount:z.voidCount,voidAmt:z.voidAmt,payIns:z.payIns,payOuts:z.payOuts,expectedCash:z.expectedCash,countedCash:counted,variance:z.variance,varianceStatus:snapshot.varianceStatus,byChannel:z.byChannel,retainedFloat:z.retainedFloat,actualFloatRetained:z.actualFloatRetained,floatShortfall:z.floatShortfall,cashToSettle:z.cashToSettle,pending:z.pending,pendingCount:z.pendingCount,floatMode:snapshot.floatMode,configuredFloat:snapshot.configuredFloat,zReport:snapshot};
  // Cashless shifts have no drawer or cash movement collections. Keep the zero totals in the Z report.
  if(shift.floatSource==='cashless'){closed.payIns=null;closed.payOuts=null;closed.drawer=null;}
  if(pendingServiceReview){closed.serviceReview=pendingServiceReview;snapshot.serviceReview=pendingServiceReview;}
  var a=A(),writes={};writes['shifts/'+shift.id]=Object.assign({},shift,closed);if(shift.registerId)writes['posEventActive/'+shift.registerId]=null;else writes.posActiveShift=null;
  if(Math.abs(z.variance)>=.005){var did=uid('disc_');writes['discrepancies/'+did]={kind:'cash',expected:z.expectedCash,actual:counted,variance:z.variance,value:z.variance,type:z.variance<0?'shortage':'overage',overTolerance:Math.abs(z.variance)>snapshot.tolerance,shiftId:shift.id,shiftReference:shiftRef,staff:shift.staff||'',status:'open',financialStatus:'pending_manager_reconciliation',pendingMovementId:'shift_variance_'+shift.id,ts:closedAt};}
  a.update(a.ref(a.db),writes).then(function(){window.__posLog('shift-close',shift.id,'counted '+peso(counted)+' · variance '+peso(z.variance));showZ(Object.assign({},shift,closed),Object.assign({},z,{saleList:snapshot.sales,reportClosedAt:closedAt,reconcileTotalOnly:snapshot.reconcileTotalOnly}));}).catch(function(e){openHandoverCount(shift,closeStepError('save',e),counts);}); // The server path still ends with a Z report.
}
function zReportInPageWindow(){
  var host=document.createElement('div');host.setAttribute('data-z-report-overlay','');host.style.cssText='position:fixed;inset:0;z-index:10001;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:1rem;';
  host.innerHTML='<div style="background:#fff;border-radius:10px;width:min(420px,100%);height:min(720px,92vh);display:flex;flex-direction:column;overflow:hidden;"><div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;padding:.5rem .75rem;border-bottom:1px solid #ddd;"><b>Shift Z report</b><span><button class="pz-btn sec" data-z-print>Print</button> <button class="pz-btn sec" data-z-close>Close</button></span></div><iframe title="Shift Z report" style="flex:1;border:0;width:100%;"></iframe></div>';
  document.body.appendChild(host);var frame=host.querySelector('iframe');
  host.querySelector('[data-z-close]').onclick=function(){host.remove();};
  host.querySelector('[data-z-print]').onclick=function(){try{frame.contentWindow.focus();frame.contentWindow.print();}catch(_e){}};
  return frame.contentWindow;
}
// Z report built on this till when the server cannot be reached, so a close never ends
// without a report. It includes sales still queued here and is marked provisional.
async function localProvisionalZ(shift,counts,reason){
  var list=Object.keys(ordersMap).map(function(k){return Object.assign({id:k},ordersMap[k]);}).filter(function(o){return o&&o.shiftId===shift.id;}),seen={},queued=[];
  list.forEach(function(o){seen[o.id]=1;});
  try{queued=window.AccazaOfflineQueue&&window.AccazaOfflineQueue.all?await window.AccazaOfflineQueue.all():[];}catch(_e){queued=[];}
  queued.forEach(function(r){var o=r&&r.order;if(o&&o.shiftId===shift.id&&r.status!=='synced'&&!seen[o.id]){seen[o.id]=1;list.push(Object.assign({},o,{unsynced:true}));}});
  var z=computeZ(shift,list),counted=Math.round(DENOMS.reduce(function(s,d){return s+(Number((counts||{})[d.k])||0)*d.v;},0)*100)/100;
  z.countedCash=counted;z.variance=Math.round((counted-z.expectedCash)*100)/100;z.closeCount=counts||{};z.expectedDrawer=shift.drawer||{};z.cashToSettle=Math.max(0,Math.round((counted-z.retainedFloat)*100)/100);z.actualFloatRetained=Math.max(0,Math.min(counted,z.retainedFloat));z.floatShortfall=Math.max(0,Math.round((z.retainedFloat-z.actualFloatRetained)*100)/100);
  z.status='provisional';z.openItems={notReceived:true,closeCheckError:String(reason||'').slice(0,300)};if(pendingServiceReview)z.serviceReview=pendingServiceReview;z.saleList=list.filter(function(o){return o.voided||o.status==='Completed'||o.status==='Received';});z.reportClosedAt=Date.now();z.payInEntries=shift.payIns||[];z.payOutEntries=shift.payOuts||[];
  return z;
}
function zOpenItemsHtml(items){items=items||{};var out=[];(items.retainedSales||[]).forEach(function(r){out.push('Sale '+esc(r.orderId)+' '+peso(r.total)+' not yet confirmed');});(items.otherDevices||[]).forEach(function(r){out.push((Number(r.outstanding)||0)+' sale(s) waiting on another till');});(items.crewUnreported||[]).forEach(function(r){out.push(esc(r.staff)+'\'s till has not reported');});var p=(items.postingInventory||[]).length,f=(items.postingFinance||[]).length;if(p||f)out.push('Posting in progress: inventory '+p+', Finance Books '+f);if(items.closeCheckError)out.push('Close check: '+esc(items.closeCheckError));return out.length?'<ul style="margin:3px 0 0 16px;padding:0;">'+out.map(function(x){return '<li>'+x+'</li>';}).join('')+'</ul>':'';}
function zServiceReviewHtml(r){if(!r||!r.items||!r.items.length)return '';var label={served:'Served, not tapped',handover:'Handed over to next shift',not_collected:'Not collected'},c=r.counts||{};
  return '<div><b>Serving queue at close ('+r.items.length+')</b></div><div style="font-size:9px;">Served (not tapped) '+(Number(c.served)||0)+' · handed over '+(Number(c.handover)||0)+' · not collected '+(Number(c.notCollected)||0)+(r.recorded===false?' · recorded on this till only':'')+'</div><table>'
    +r.items.map(function(x){return '<tr><td>'+esc(x.name||x.orderId)+'<div style="font-size:9px;">'+esc(x.orderId)+(x.reason?' · '+esc(x.reason):'')+(x.error?' · '+esc(x.error):'')+'</div></td><td style="text-align:right;">'+esc(label[x.outcome]||x.outcome)+'</td></tr>';}).join('')+'</table><hr>';}
function zReportView(zReport){var r=zReport||{};return Object.assign({},r,{saleList:r.sales||[],reportClosedAt:r.capturedAt,closeCount:r.closeCount||{},expectedDrawer:r.expectedDrawer||{},reconcileTotalOnly:!!r.reconcileTotalOnly});}
function showZ(shift,z,existingWindow){
  // A blocked pop-up opens the Z report inside the page instead.
  var w=existingWindow||window.open('','_blank','width=380,height=680')||zReportInPageWindow();
  var methods=zMethodRows(z,'style="text-align:right;"');
  var methodTotal=Object.keys(z.byMethod||{}).reduce(function(s,m){return s+(Number(z.byMethod[m])||0);},0),channelTotal=Object.keys(z.byChannel||{}).reduce(function(s,c){return s+(Number(z.byChannel[c])||0);},0);
  var cashMoves=(z.payInEntries||[]).map(function(x){return{kind:'Cash in',sign:'+',amount:x.amount,reason:x.reason,by:x.by,ts:x.ts};}).concat((z.payOutEntries||[]).map(function(x){return{kind:'Cash out',sign:'−',amount:x.amount,reason:x.reason,by:x.by,ts:x.ts};})).sort(function(a,b){return(Number(a.ts)||0)-(Number(b.ts)||0);});
  var cashMoveRows=cashMoves.map(function(x){return '<tr><td>'+esc(x.ts?new Date(x.ts).toLocaleTimeString('en-PH',{hour:'2-digit',minute:'2-digit'}):'')+' '+esc(x.kind)+'<div style="font-size:9px;">'+esc(x.reason||'')+(x.by?' · '+esc(x.by):'')+'</div></td><td style="text-align:right;">'+x.sign+peso(x.amount)+'</td></tr>';}).join('');
  function saleStamp(o){return Number(o&&o.occurredAt)||Number(o&&o.completedAt)||Number(o&&o.receivedAt)||Number(o&&o.timestamp)||Number(o&&o.archivedAt)||0;}
  function saleDateTime(o){var ts=saleStamp(o);if(ts)return new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(ts));return [o&&o.date,o&&o.time].filter(Boolean).join(' · ')||'Date unavailable';}
  var saleList=(z.saleList||Object.keys(ordersMap).map(function(k){return ordersMap[k];}).filter(function(o){return o&&o.shiftId===shift.id&&(o.status==='Completed'||o.status==='Received');})).slice().sort(function(a,b){return(saleStamp(a)||Number.MAX_SAFE_INTEGER)-(saleStamp(b)||Number.MAX_SAFE_INTEGER);});
  var salesTotal=saleList.reduce(function(s,o){return s+(Number(o.total)||0)-(Number(o.refundAmount)||0);},0),countedDenomTotal=DENOMS.reduce(function(s,d){return s+(Number((z.closeCount||{})[d.k])||0)*d.v;},0),expectedDenomTotal=DENOMS.reduce(function(s,d){return s+(Number((z.expectedDrawer||{})[d.k])||0)*d.v;},0);
  var saleRows=saleList.map(function(o){var tag=(o.unsynced?' [not yet confirmed]':'')+(o.voided?' [VOID]':(Number(o.refundAmount)>0?' [R '+peso(o.refundAmount)+']':o.preCompletionCashRefund?' [Cash refund '+peso(o.preCompletionCashRefund.amount)+']':''));var ch=(o.channel&&o.channel!=='instore')?(' '+esc(o.channel==='grabfood'?'GF':'FP')):'';return '<tr><td>'+esc(o.id)+'<div style="font-size:9px;">'+esc(saleDateTime(o))+ch+'</div></td><td style="text-align:right;">'+peso(o.total)+esc(tag)+'</td></tr>';}).join('');
  w.document.write('<html><head><title>Z-Report '+esc(shiftReferenceLabel(shift))+'</title><style>*{font-family:monospace;font-size:12px;color:#000;}body{padding:10px;}h2,h3{text-align:center;margin:2px 0;}table{width:100%;border-collapse:collapse;}td{padding:2px 0;}hr{border:none;border-top:1px dashed #000;}@media print{button{display:none;}}</style></head><body>'
    +'<h2>Accaza Coffee House</h2><h3>'+(z.status==='provisional'?'PROVISIONAL ':'')+'SHIFT Z-REPORT</h3><hr>'
    +'<div>Shift reference: '+esc(shiftReferenceLabel(shift,true))+'</div><div>Cashier: '+esc(shift.staff)+'</div><div>Open: '+new Date(shift.openAt).toLocaleString('en-PH')+'</div><div>Close: '+new Date(z.reportClosedAt||shift.closeAt||Date.now()).toLocaleString('en-PH')+'</div>'
    +(z.invoiceRange?'<div>Invoice series: '+esc(z.invoiceRange.first)+' to '+esc(z.invoiceRange.last)+' ('+z.invoiceRange.count+' invoice'+(Number(z.invoiceRange.count)===1?'':'s')+')</div>':'')
    +'<div>Float policy: '+esc(shift.floatMode==='fixed'?'Fixed':'Opening count')+(shift.configuredFloat!=null?' '+peso(shift.configuredFloat):'')+'</div><hr>'
    +(z.status==='provisional'?'<div style="border:2px solid #000;padding:5px;margin:5px 0;"><b>PROVISIONAL Z REPORT</b><div>'+(z.openItems&&z.openItems.notReceived?'Built on this till: the server has not received this close yet. Submit it again when the connection returns.':'The server has not confirmed every sale yet. The final Z report is issued automatically, at the latest when the next shift ends.')+'</div>'+zOpenItemsHtml(z.openItems)+'</div><hr>':'')
    +(z.exceptions?'<div style="border:1px solid #b7791f;padding:5px;margin:5px 0;"><b>FINAL Z WITH OPEN ITEMS</b><div>Issued when the next shift ended. Management follows up on:</div>'+zOpenItemsHtml(z.exceptions)+'</div><hr>':'')
    +(z.amendmentCount?'<div style="border:1px solid #555;padding:5px;margin:5px 0;"><b>AMENDED Z REPORT ('+z.amendmentCount+')</b><div>Late sale '+esc(z.amendedOrderId||'')+' recovered after close. Cash variance posted at close: '+peso(z.postedVariance)+'; recalculated below.</div></div><hr>':'')
    +(z.closeMode==='automatic_handover'?'<div style="border:1px solid #555;padding:5px;margin:5px 0;">Closed by the server after the till close check could not finish. Every sale was confirmed synchronized and posted before closing.</div><hr>':'')
    +(z.legacyReport?'<div style="border:1px solid #8a6d1b;padding:5px;margin:5px 0;"><b>Historical summary:</b> some supporting details were not captured by the system version used at closure.</div><hr>':'')
    +'<table><tr><td>Transactions</td><td style="text-align:right;">'+z.tx+'</td></tr>'
    +'<tr><td>Gross sales</td><td style="text-align:right;">'+peso(z.gross)+'</td></tr>'
    +'<tr><td>Discounts</td><td style="text-align:right;">-'+peso(z.discounts)+'</td></tr>'
    +'<tr><td>Cash refunds</td><td style="text-align:right;">-'+peso(z.cashRefunds)+'</td></tr>'
    +'<tr><td><b>Net sales</b></td><td style="text-align:right;"><b>'+peso(z.net)+'</b></td></tr></table><hr>'
    +'<div><b>Sales by channel</b></div><table>'+([['instore','In-store'],['online','Online Orders'],['grabfood','GrabFood'],['foodpanda','FoodPanda']].map(function(c){var v=(z.byChannel&&z.byChannel[c[0]])||0;if(!v&&c[0]!=='instore')return '';return '<tr><td>'+c[1]+'</td><td style="text-align:right;">'+peso(v)+'</td></tr>';}).join(''))+'<tr style="border-top:1px solid #000;"><td><b>Total by channel</b></td><td style="text-align:right;"><b>'+peso(channelTotal)+'</b></td></tr></table><div style="font-size:9px;">Online Orders are verified non-cash sales. GrabFood/FoodPanda are platform receivables. None increases drawer cash.</div><hr>'
    +(Object.keys(z.bySeller||{}).length>1?'<div><b>Sales by staff</b></div><table>'+Object.keys(z.bySeller).map(function(k){var r=z.bySeller[k]||{};return '<tr><td>'+esc(r.name||k)+(r.role&&r.role!=='owner'?' ('+esc(r.role)+')':'')+' · '+(Number(r.tx)||0)+' sale(s)</td><td style="text-align:right;">'+peso(r.net)+'</td></tr>';}).join('')+'</table><hr>':'')
    +'<div><b>By payment method</b></div><table>'+methods+'<tr style="border-top:1px solid #000;"><td><b>Total by payment method</b></td><td style="text-align:right;"><b>'+peso(methodTotal)+'</b></td></tr></table><hr>'
    +'<div><b>Sales this shift ('+saleList.length+')</b></div><table>'+(saleRows||'<tr><td colspan="2">None</td></tr>')+'<tr style="border-top:1px solid #000;"><td><b>Total sales this shift</b></td><td style="text-align:right;"><b>'+peso(salesTotal)+'</b></td></tr></table><hr>'
    +(z.pendingCount?'<div style="color:#8a6d1b;"><b>⏳ Awaiting cashier verification: '+peso(z.pending)+' ('+z.pendingCount+')</b></div><div style="font-size:9px;">Not yet confirmed in the actual receiving account.</div><hr>':'')
    +(z.uncostedCount?'<div><b>Sold without recipe: '+z.uncostedCount+' line(s)</b></div><div style="font-size:9px;">Cost of sales pending manager review in Recipes.</div><hr>':'')
    +zServiceReviewHtml(z.serviceReview||shift.serviceReview)
    +(z.managerPendingCount?'<div style="color:#0c5460;"><b>🔎 Awaiting manager revalidation: '+peso(z.managerPending)+' ('+z.managerPendingCount+')</b></div><div style="font-size:9px;">Cashier verified; independent manager review remains open.</div><hr>':'')
    +(cashMoveRows?'<div><b>Cash movements</b></div><table>'+cashMoveRows+'<tr style="border-top:1px solid #000;"><td><b>Net cash movements</b></td><td style="text-align:right;"><b>'+peso((Number(z.payIns)||0)-(Number(z.payOuts)||0))+'</b></td></tr></table><hr>':'')
    +'<table><tr><td>Voids</td><td style="text-align:right;">'+z.voidCount+' ('+peso(z.voidAmt)+')</td></tr>'
    +'<tr><td>Opening cash float</td><td style="text-align:right;">'+peso(shift.openingFloat)+'</td></tr>'
    +'<tr><td style="padding-left:18px;">Add: Cash sales</td><td style="text-align:right;">+'+peso(z.cashSales)+'</td></tr>'
    +(z.tips?'<tr><td style="padding-left:18px;">Add: Cash tips / rounding</td><td style="text-align:right;">+'+peso(z.tips)+'</td></tr>':'')
    +(z.payIns?'<tr><td style="padding-left:18px;">Add: Cash pay-ins</td><td style="text-align:right;">+'+peso(z.payIns)+'</td></tr>':'')
    +(z.cashRefunds?'<tr><td style="padding-left:18px;">Less: Cash refunds</td><td style="text-align:right;">-'+peso(z.cashRefunds)+'</td></tr>':'')
    +(z.payOuts?'<tr><td style="padding-left:18px;">Less: Authorized cash pay-outs</td><td style="text-align:right;">-'+peso(z.payOuts)+'</td></tr>':'')
    +'<tr style="border-top:1px solid #000;"><td><b>Total cash to be accounted for</b></td><td style="text-align:right;"><b>'+peso(z.expectedCash)+'</b></td></tr>'
    +'<tr><td>Cash counted</td><td style="text-align:right;">'+peso(z.countedCash)+'</td></tr>'
    +'<tr><td><b>Variance — '+(z.variance>0?'overage':z.variance<0?'shortage':'reconciled')+'</b></td><td style="text-align:right;"><b>'+(z.variance>0?'+':'')+peso(z.variance)+'</b></td></tr></table>'
    +(Math.abs(Number(z.variance)||0)>=.005?'<div style="border:1px solid #b7791f;padding:5px;margin:5px 0;"><b>MANAGER REVALIDATION REQUIRED</b><div>Variance is pending resolution in Discrepancies. Shift closure is allowed so operations can continue.</div></div>':'')+'<hr>'
    +'<div><b>Cash to settle (imprest)</b></div><table>'
      +'<tr><td>Counted cash</td><td style="text-align:right;">'+peso(z.countedCash)+'</td></tr>'
      +'<tr><td>Target cash float</td><td style="text-align:right;">'+peso(z.retainedFloat)+'</td></tr>'
      +'<tr><td>Less: actual cash retained as float</td><td style="text-align:right;">-'+peso(z.actualFloatRetained!=null?z.actualFloatRetained:Math.min(Number(z.countedCash)||0,z.retainedFloat))+'</td></tr>'
      +((Number(z.floatShortfall)||0)>0?'<tr><td><b>Cash float shortfall</b></td><td style="text-align:right;"><b>'+peso(z.floatShortfall)+'</b></td></tr>':'')
      +'<tr><td><b>► CASH TO SETTLE (remit)</b></td><td style="text-align:right;"><b>'+peso(Math.max(0,Math.round(((Number(z.countedCash)||0)-z.retainedFloat)*100)/100))+'</b></td></tr></table>'
      +(z.floatMismatch?'<div style="font-size:9px;color:#c0392b;">⚠ Opened with '+peso(shift.openingFloat)+' but standard float is '+peso(fixedFloatCfg)+' — reconcile the float.</div>':'')
      +'<hr>'
    +(z.closeCount&&denomBreakdownRows(z.closeCount)?('<div><b>Cash counted by denomination</b></div><table>'+denomBreakdownRows(z.closeCount)+'<tr style="border-top:1px solid #000;"><td><b>Total cash counted</b></td><td style="text-align:right;"><b>'+peso(countedDenomTotal)+'</b></td></tr></table><hr>'):'')
    +((!(z.reconcileTotalOnly!=null?z.reconcileTotalOnly:reconcileTotalOnlyR())&&z.expectedDrawer)?('<div><b>Denomination check (expected → counted)</b></div><table>'+DENOMS.map(function(d){var exp=Number(z.expectedDrawer[d.k])||0;var act=Number((z.closeCount||{})[d.k])||0;if(!act&&!exp)return '';var dv=act-exp;return '<tr><td>'+d.lbl+'</td><td style="text-align:right;">'+exp+' → '+act+(dv?'  ('+(dv>0?'+':'')+dv+')':'  ✓')+'</td></tr>';}).join('')+'<tr style="border-top:1px solid #000;"><td><b>Total</b></td><td style="text-align:right;"><b>'+peso(expectedDenomTotal)+' → '+peso(countedDenomTotal)+' ('+peso(countedDenomTotal-expectedDenomTotal)+')</b></td></tr></table><hr>'):'')
    +'<div style="font-size:9px;text-align:center;">Total cash to be accounted for = opening float + cash sales + tips + pay-ins − cash refunds − authorized pay-outs. Variance = cash counted − total cash to be accounted for. Target and actual retained float are shown separately. Management report, not a BIR document.</div>'
    +'<div style="text-align:center;margin-top:8px;"><button onclick="window.print()">Print</button></div></body></html>');
  w.document.close();
}
