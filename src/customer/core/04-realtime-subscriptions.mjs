
// ── BOUNDED CUSTOMER CALENDAR READ ──
// Calendar blocks are keyed by YYYY-MM-DD. Keep only the month currently shown
// in memory and on the wire; the reservation UI requests this when it becomes
// visible or when the customer changes month.
var _customerCalendarBlocksUnsub=null;
var _customerCalendarBlocksKey='';
var _customerCalendarBlocksRequest=0;
window.__customerCalendarBlocksLoading=false;
window.__customerCalendarBlocksReady=false;
window.__loadCustomerCalendarBlocks=function(year,month){
  var key=String(year)+'-'+String(month+1).padStart(2,'0');
  if(key===_customerCalendarBlocksKey&&window.__customerCalendarBlocksReady)return;
  _customerCalendarBlocksKey=key;
  _customerCalendarBlocksRequest++;
  var requestId=_customerCalendarBlocksRequest;
  if(_customerCalendarBlocksUnsub){_customerCalendarBlocksUnsub();_customerCalendarBlocksUnsub=null;}
  calBlocks={};
  window.__customerCalendarBlocksLoading=true;
  window.__customerCalendarBlocksReady=false;
  var lastDay=new Date(year,month+1,0).getDate();
  var monthPrefix=key+'-';
  var boundedQuery=query(calBlocksRef,orderByKey(),startAt(monthPrefix+'01'),endAt(monthPrefix+String(lastDay).padStart(2,'0')));
  _customerCalendarBlocksUnsub=onValue(boundedQuery,function(snap){
    if(requestId!==_customerCalendarBlocksRequest)return;
    calBlocks=snap.val()||{};
    window.__customerCalendarBlocksLoading=false;
    window.__customerCalendarBlocksReady=true;
    renderCustomerCalendar();
  },function(){
    if(requestId!==_customerCalendarBlocksRequest)return;
    // Preserve the existing fail-open behavior if Firebase is temporarily
    // unavailable, but never leave the calendar permanently in a loading state.
    calBlocks={};
    window.__customerCalendarBlocksLoading=false;
    window.__customerCalendarBlocksReady=true;
    renderCustomerCalendar();
  });
};

// ── FIREBASE LISTENERS ──
function applyCategoriesSnapshot(snap){
  // An empty node shows as empty. The browser never writes sample catalog data (31 Dec 2026).
  categoriesMap=snap.val()||{};
  categoriesListCache=null;
  rebuildTabs();
  scheduleCatalogRender();
}

function migrateItemOptions(){
  if(itemOptMigrated)return;
  if(!Object.keys(menuItemsMap).length||!Object.keys(optionGroupsMap).length)return;
  var updates={};
  Object.keys(menuItemsMap).forEach(function(k){
    var it=menuItemsMap[k];
    if(it&&!it.optionsSet){
      var ids=legacyOptionIdsFor(it.cat);
      updates['menuItems/'+k+'/optionsSet']=true;
      if(ids.length)updates['menuItems/'+k+'/options']=ids;
    }
  });
  itemOptMigrated=true;
  if(Object.keys(updates).length)update(ref(db),updates).catch(function(){});
}
function applyOptionGroupsSnapshot(snap){
  optionGroupsMap=snap.val()||{};
  migrateItemOptions();
}

function applyMenuSnapshot(snap){
  menuItemsMap=snap.val()||{};
  menuItemsListCache=null;
  migrateItemOptions();
  scheduleCatalogRender();
}
var _publicCatalogVersionKey='bootstrap',_pReq=0,_publicCatalogLoading=null;
var PUBLIC_CATALOG_CACHE_KEY='accaza_public_catalog_v1';
function readPublicCatalogCache(){try{var c=JSON.parse(localStorage.getItem(PUBLIC_CATALOG_CACHE_KEY)||'null');return c&&c.categories&&c.optionGroups&&c.menuItems?c:null;}catch(e){return null;}}
function applyPackagesSnapshot(snapshot){packagesMap=snapshot&&snapshot.val?snapshot.val()||{}:{};if(window.dispatchEvent)window.dispatchEvent(new CustomEvent('accaza-public-packages',{detail:{packages:packagesMap}}));}
function applyCachedPublicCatalog(c){applyCategoriesSnapshot({val:()=>c.categories});applyOptionGroupsSnapshot({exists:()=>true,val:()=>c.optionGroups});applyMenuSnapshot({val:()=>c.menuItems});applyPackagesSnapshot({val:()=>c.packages||{}});}
async function loadVersionedPublicCatalog(k){if(_publicCatalogLoading===k)return;_publicCatalogLoading=k;var id=++_pReq,c=readPublicCatalogCache();if(c&&String(c.version||'')===k&&c.packages){applyCachedPublicCatalog(c);_publicCatalogLoading=null;return;}try{var s=await Promise.all([get(categoriesRef),get(optionGroupsRef),get(menuRef),get(packagesRef)]);if(id!==_pReq||k!==_publicCatalogVersionKey)return;applyCategoriesSnapshot(s[0]);applyOptionGroupsSnapshot(s[1]);applyMenuSnapshot(s[2]);applyPackagesSnapshot(s[3]);try{localStorage.setItem(PUBLIC_CATALOG_CACHE_KEY,JSON.stringify({version:k,categories:categoriesMap,optionGroups:optionGroupsMap,menuItems:menuItemsMap,packages:packagesMap}));}catch(e){}}catch(e){if(id===_pReq&&c)applyCachedPublicCatalog(c);}if(id===_pReq)_publicCatalogLoading=null;}
onValue(publicCatalogVersionRef,s=>{var v=s&&s.val?s.val():null;v=v&&typeof v==='object'?v.version:v;_publicCatalogVersionKey=v==null||v===''?'bootstrap':String(v);loadVersionedPublicCatalog(_publicCatalogVersionKey);},()=>{_publicCatalogVersionKey='bootstrap';loadVersionedPublicCatalog('bootstrap');});
function clearOrderAlert(){
  unseenOrders=0;
  if(orderChimeTimer){clearInterval(orderChimeTimer);orderChimeTimer=null;}
  var t=document.getElementById('orderToast');if(t)t.style.display='none';
  var b=document.getElementById('ordersBadge');if(b)b.style.display='none';
}
window.ackNewOrders=function(){
  clearOrderAlert();
  var ob=document.getElementById('tabBtnOrders');if(ob)ob.click();
  var ad=document.getElementById('adminDash');if(ad)ad.scrollIntoView({behavior:'smooth'});
};
// CUSTOMER 'ORDER READY' IN-APP ALERT (free; works while the app is open)
var _readyAlerted;try{_readyAlerted=new Set(JSON.parse(localStorage.getItem('accaza_ready_alerted')||'[]'));}catch(e){_readyAlerted=new Set();}
var _ordersSeeded=false,_readyTimer=null,_readyStop=null;
function _saveReadyAlerted(){try{localStorage.setItem('accaza_ready_alerted',JSON.stringify(Array.from(_readyAlerted)));}catch(e){}}
function stopReadyAlert(){if(_readyTimer){clearInterval(_readyTimer);_readyTimer=null;}if(_readyStop){clearTimeout(_readyStop);_readyStop=null;}}
window.dismissReadyAlert=function(){stopReadyAlert();var el=document.getElementById('orderReadyAlert');if(el)el.style.display='none';};
function playReadyChime(){
  try{
    if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();
    if(audioCtx.state==='suspended')audioCtx.resume();
    var t=audioCtx.currentTime;
    var notes=[523.25,659.25,783.99,1046.5]; // C5 E5 G5 C6 — cheerful ascending arpeggio
    notes.forEach(function(f,i){
      var o=audioCtx.createOscillator(),gn=audioCtx.createGain();
      o.type='triangle';o.frequency.value=f;
      var st=t+i*0.17;
      gn.gain.setValueAtTime(0.0001,st);
      gn.gain.exponentialRampToValueAtTime(0.6,st+0.02);
      gn.gain.setValueAtTime(0.6,st+0.13);
      gn.gain.exponentialRampToValueAtTime(0.0001,st+0.33);
      o.connect(gn);gn.connect(audioCtx.destination);
      o.start(st);o.stop(st+0.36);
    });
  }catch(e){}
}
function triggerReadyAlert(o){
  var el=document.getElementById('orderReadyAlert');if(!el)return;
  var sub=document.getElementById('orderReadySub');
  if(sub)sub.textContent='Order #'+(o.id||'')+' \u2014 '+((o.type==='Delivery')?'ready for courier pick-up':'ready for pick-up');
  el.style.display='flex';
  try{playReadyChime();}catch(e){}
  stopReadyAlert();
  _readyTimer=setInterval(function(){try{playReadyChime();}catch(e){}try{if(navigator.vibrate)navigator.vibrate([500,200,500]);}catch(e){}},3800);
  try{if(navigator.vibrate)navigator.vibrate([500,200,500,200,500]);}catch(e){}
  _readyStop=setTimeout(function(){if(window.dismissReadyAlert)window.dismissReadyAlert();},45000);
}
function checkMyReadyOrders(){
  try{
    myOrderIds.forEach(function(id){
      var o=myOrdersMap[id];if(!o)return;
      if(o.status==='Ready'){
        if(!_ordersSeeded){_readyAlerted.add(id);}
        else if(!_readyAlerted.has(id)){_readyAlerted.add(id);_saveReadyAlerted();triggerReadyAlert(o);}
      }else if(_readyAlerted.has(id)){_readyAlerted.delete(id);_saveReadyAlerted();if(window.dismissReadyAlert)window.dismissReadyAlert();}
    });
    if(!_ordersSeeded){_ordersSeeded=true;_saveReadyAlerted();}
  }catch(e){}
}
(function(){var un=function(){try{if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==='suspended')audioCtx.resume();}catch(e){}document.removeEventListener('touchstart',un);document.removeEventListener('click',un);};document.addEventListener('touchstart',un,{passive:true});document.addEventListener('click',un);})();
onValue(availRef,snap=>{const s=snap.val();if(s)Object.keys(s).forEach(k=>availability[k]=s[k]);scheduleCatalogRender();});
/* The customer chooses which bank the transfer was sent to, and the order records that account so
   finance posts the money where it actually landed instead of to whichever account happens to
   claim Bank Transfer. A row is offered only when the shop linked it to a receiving account: a
   bank the shop cannot route is never shown as payable. Until any row is linked the block keeps
   its previous behaviour and the order carries no choice, so nothing changes mid-cutover. */
var bankRows=[{key:'bdo',el:'bdoRow',label:'BDO'},{key:'ub',el:'ubRow',label:'UnionBank'},{key:'bank3',el:'bank3Row',label:'Other bank'},{key:'bank4',el:'bank4Row',label:'Other bank'}];
window.setPaymentRow=function(key){
  paymentRow=key||'';
  var wrap=document.getElementById('bankChoice');
  if(!wrap||wrap.style.display==='none'){return;}
  bankRows.forEach(function(r){var el=document.getElementById(r.el);if(el)el.style.display=r.key===paymentRow?'':'none';});
};
function renderBankChoice(p){
  paymentSettings=p||{};
  var wrap=document.getElementById('bankChoice'),select=document.getElementById('bankChoiceSelect');
  if(!wrap||!select)return;
  var offered=bankRows.filter(function(r){return p[r.key+'Enabled']!==false&&String(p[r.key+'AccountId']||'')&&document.getElementById(r.el);});
  if(!offered.length){wrap.style.display='none';select.textContent='';paymentRow='';return;}
  select.textContent='';
  offered.forEach(function(r){
    var option=document.createElement('option');option.value=r.key;
    option.textContent=r.key==='bank3'?(p.bank3Label||'Other bank'):r.key==='bank4'?(p.bank4Label||'Other bank'):r.label;
    select.appendChild(option);
  });
  var keep=offered.some(function(r){return r.key===paymentRow;})?paymentRow:offered[0].key;
  select.value=keep;wrap.style.display='block';
  select.onchange=function(){if(window.setPaymentRow)window.setPaymentRow(select.value);};
  window.setPaymentRow(keep);
}
onValue(paymentRef,snap=>{
  const p=snap.val();if(!p)return;
  if(p.gcashNum)document.getElementById('gcashNum').textContent=p.gcashNum;
  if(p.gcashName)document.getElementById('gcashName').textContent=p.gcashName;
  if(p.bdoNum)document.getElementById('bankNum').textContent=p.bdoNum;
  if(p.ubNum)document.getElementById('bankNum2').textContent=p.ubNum;
  var editGcashNum=document.getElementById('editGcashNum');if(p.gcashNum&&editGcashNum)editGcashNum.value=p.gcashNum;
  var editGcashName=document.getElementById('editGcashName');if(p.gcashName&&editGcashName)editGcashName.value=p.gcashName;
  var editBdoNum=document.getElementById('editBdoNum');if(p.bdoNum&&editBdoNum)editBdoNum.value=p.bdoNum;
  var editUbNum=document.getElementById('editUbNum');if(p.ubNum&&editUbNum)editUbNum.value=p.ubNum;
  // Enabled flags → update admin toggles
  function setChk(id,val){var el=document.getElementById(id);if(el){el.checked=(val!==false);}}
  setChk('chkGcash',p.gcashEnabled!==false);
  setChk('chkBdo',p.bdoEnabled!==false);
  setChk('chkUb',p.ubEnabled!==false);
  setChk('chkMaya',p.mayaEnabled!==false);
  setChk('chkBank3',p.bank3Enabled!==false);
  setChk('chkBank4',p.bank4Enabled!==false);
  // Show/hide individual bank rows in customer panel
  var bdoRow=document.getElementById('bdoRow');
  var ubRow=document.getElementById('ubRow');
  if(bdoRow)bdoRow.style.display=p.bdoEnabled!==false?'block':'none';
  if(ubRow)ubRow.style.display=p.ubEnabled!==false?'block':'none';
  // QR codes
  var qrGcash=document.getElementById('qrGcash');
  var qrUnionBank=document.getElementById('qrUnionBank');
  var checkoutUnionBankQr=document.getElementById('checkoutUnionBankQr');
  // The bank-issued QR is tied to this receiving account.
  var unionBankQrAvailable=p.ubEnabled!==false&&String(p.ubNum||'').replace(/\D/g,'')==='109332379862';
  var qrSection=document.getElementById('qrSection');
  if(qrGcash)qrGcash.style.display=p.gcashEnabled!==false?'block':'none';
  if(qrUnionBank)qrUnionBank.style.display=unionBankQrAvailable?'':'none';
  if(checkoutUnionBankQr)checkoutUnionBankQr.style.display=unionBankQrAvailable?'':'none';
  if(qrSection)qrSection.style.display=(p.gcashEnabled!==false||unionBankQrAvailable)?'block':'none';
  ['Gcash','Bdo','Ub','Maya','Bank3','Bank4'].forEach(function(k){
    var note=document.getElementById('chk'+k+'Note');
    var chk=document.getElementById('chk'+k);
    if(note&&chk)note.style.display=chk.checked?'none':'block';
  });
  // GCash customer button
  var gcashBtn=document.getElementById('btnGcash');
  if(gcashBtn)gcashBtn.style.display=p.gcashEnabled!==false?'':'none';
  // Bank Transfer button (show if any bank enabled)
  var bankBtn=document.getElementById('btnBank');
  if(bankBtn)bankBtn.style.display=(p.bdoEnabled!==false||p.ubEnabled!==false||p.bank3Enabled!==false||p.bank4Enabled!==false)?'':'none';
  // Auto-select first visible payment method
  (function(){
    var gcashOk=p.gcashEnabled!==false;
    var mayaOk=!!(p.mayaNum&&p.mayaEnabled!==false);
    var bankOk=(p.bdoEnabled!==false||p.ubEnabled!==false||p.bank3Enabled!==false||p.bank4Enabled!==false);
    var needSwitch=(paymentType==='gcash'&&!gcashOk)||(paymentType==='maya'&&!mayaOk)||(paymentType==='bank'&&!bankOk);
    if(needSwitch){
      var first=gcashOk?'gcash':mayaOk?'maya':bankOk?'bank':null;
      if(first)setPayment(first);
    }
  })();
  // PayMaya
  var mayaBtn=document.getElementById('btnMaya');
  if(p.mayaNum){document.getElementById('mayaNum').textContent=p.mayaNum;
    if(p.mayaName)document.getElementById('mayaName').textContent=p.mayaName;
    if(document.getElementById('editMayaNum'))document.getElementById('editMayaNum').value=p.mayaNum;
    if(document.getElementById('editMayaName'))document.getElementById('editMayaName').value=p.mayaName||'';
    if(mayaBtn)mayaBtn.style.display=(p.mayaEnabled!==false)?'':'';
  }else{if(mayaBtn)mayaBtn.style.display='none';}
  if(mayaBtn&&p.mayaNum)mayaBtn.style.display=(p.mayaEnabled!==false)?'':'none';
  // Extra Bank
  var b3row=document.getElementById('bank3Row');
  if(p.bank3Num){
    document.getElementById('bank3Num').textContent=p.bank3Num;
    document.getElementById('bank3AccName').textContent=p.bank3Name||'ACCAZA';
    if(p.bank3Label){document.getElementById('bank3LabelDisp').textContent=p.bank3Label+' Account';}
    if(document.getElementById('editBank3Label'))document.getElementById('editBank3Label').value=p.bank3Label||'';
    if(document.getElementById('editBank3Num'))document.getElementById('editBank3Num').value=p.bank3Num;
    if(document.getElementById('editBank3Name'))document.getElementById('editBank3Name').value=p.bank3Name||'';
    if(b3row)b3row.style.display=p.bank3Enabled!==false?'block':'none';
  }else{if(b3row)b3row.style.display='none';}
  // Extra Bank 2
  var b4row=document.getElementById('bank4Row');
  if(p.bank4Num){
    document.getElementById('bank4Num').textContent=p.bank4Num;
    document.getElementById('bank4AccName').textContent=p.bank4Name||'ACCAZA';
    if(p.bank4Label){document.getElementById('bank4LabelDisp').textContent=p.bank4Label+' Account';}
    if(document.getElementById('editBank4Label'))document.getElementById('editBank4Label').value=p.bank4Label||'';
    if(document.getElementById('editBank4Num'))document.getElementById('editBank4Num').value=p.bank4Num;
    if(document.getElementById('editBank4Name'))document.getElementById('editBank4Name').value=p.bank4Name||'';
    if(b4row)b4row.style.display=p.bank4Enabled!==false?'block':'none';
  }else{if(b4row)b4row.style.display='none';}
  renderBankChoice(p);
});
