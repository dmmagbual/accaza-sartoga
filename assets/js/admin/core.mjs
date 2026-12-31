import{db,auth,callables,ref,set,get,push,update,remove,onValue,onChildAdded,onChildChanged,onChildRemoved,runTransaction,query,orderByChild,equalTo,limitToLast,startAt,endAt,endBefore,sendPasswordResetEmail,updatePassword,reauthenticateWithCredential,EmailAuthProvider}from"./firebase-client.mjs";
import{createSubscriptionHub}from"./realtime-hub.mjs?v=816";
import{createHistoryPager}from"./history-pager.mjs";
import{requestManagerApproval}from"./manager-approval.mjs?v=816";
import{installPortalAuth}from"./portal-auth.mjs";
import{createOrderAdmin,shouldAlertOrder}from"./admin-orders.mjs?v=816";
import{archiveOutcome}from"./order-display.mjs";
import{createOverviewInsights,mergeOverviewOrders}from"./overview-insights.mjs?v=816";
import{summarizeHistoricalSales,addLiveSales,reconcileCashierSales}from"./historical-sales-summary.mjs?v=816";
import{createCustomerRegistry}from"./customer-registry.mjs";
import{createReservationManager}from"./reservations.mjs";
import{escHtml,safeImageSrc}from"./shared-ui.mjs";
import{installWorkspaceShell}from"./workspace-shell.mjs";
import{sortArchivedOrders,summarizeArchivedOrders}from"./archive-order-sort.mjs";
import{createPaymentAccountLinks}from"./payment-account-links.mjs?v=758";
const paymentAccountLinks=createPaymentAccountLinks(()=>overviewCashAccounts||{});

const {getPaymentProof:getPaymentProofCall,getCurrentCashBalances:getCurrentCashBalancesCall,ensureActiveOrders:ensureActiveOrdersCall,updateOrderStatus:updateOrderStatusCall,postInventoryMovements:postInventoryMovementsCall,ensureInventoryLedger:ensureInventoryLedgerCall,validateRecipeDefinition:validateRecipeDefinitionCall,postFinancialCommand:postFinancialCommandCall,reconcilePurchasePayable:reconcilePurchasePayableCall,managePurchaseCorrection:managePurchaseCorrectionCall,manageFixedAsset:manageFixedAssetCall,settlePlatformPayout:settlePlatformPayoutCall,processOrderAdjustment:processOrderAdjustmentCall,ensureFinancialLedger:ensureFinancialLedgerCall,manageCashAccount:manageCashAccountCall,manageAccountingPeriod:manageAccountingPeriodCall,consumeManagerApproval:consumeManagerApprovalCall,manageChartAccount:manageChartAccountCall,auditFinancialControls:auditFinancialControlsCall,manageOrderArchive:manageOrderArchiveCall,reviewDiscrepancy:reviewDiscrepancyCall,reopenDiscrepancy:reopenDiscrepancyCall,managePettyVoucher:managePettyVoucherCall,setUndepositedOpeningBalance:setUndepositedOpeningBalanceCall,repairPettyVoucherFinancial:repairPettyVoucherFinancialCall,retireRevolvingFund:retireRevolvingFundCall,repairClosedShiftTurnover:repairClosedShiftTurnoverCall,repairShiftDeclaredTips:repairShiftDeclaredTipsCall,repairReversedPayoutDeposit:repairReversedPayoutDepositCall,reconcileUndepositedCustody:reconcileUndepositedCustodyCall,runFinancialClose:runFinancialCloseCall,archiveActivityLog:archiveActivityLogCall}=callables;
window.__accazaAuth=auth;
const readHistoricalOrders=function(payload){return callables.readHistoricalOrders(payload).then(function(result){return result.data||{};});};
const readHistoricalSalesRollup=function(payload){return callables.readHistoricalSalesRollup(payload).then(function(result){return result.data||{};});};
const subscriptionHub=createSubscriptionHub(db,{ref,onValue,onChildAdded,onChildChanged,onChildRemoved,query,orderByChild,limitToLast,startAt,endAt,endBefore,get,readHistoricalOrders,cacheScope:function(){return auth&&auth.currentUser&&auth.currentUser.uid||'';}});
const renderHistoryPager=createHistoryPager(subscriptionHub);
// Read-only audit registers (price history, cancelled invoice numbers) load only when opened (5 Nov 2026).
document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-audit-register]');if(!b)return;var root=document.getElementById(b.getAttribute('data-audit-target'));import('./audit-registers.mjs').then(function(m){return m.showAuditRegister(b.getAttribute('data-audit-register'),root);}).catch(function(err){if(root)root.textContent='Could not open this list: '+((err&&err.message)||err);});});
window.__fbForgot=function(){var current=(document.getElementById('adminUser').value||'').trim();if(!window.AccazaFormDialog){alert('Form service unavailable. Refresh and try again.');return;}window.AccazaFormDialog.run({title:'Reset portal password',subtitle:'Firebase will send the reset link to this account.',submitLabel:'Send reset link',busyLabel:'Sending…',fields:[{name:'email',label:'Firebase account email',type:'email',required:true,value:current,validate:function(v){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)?'':'Enter a valid email address.';}}]},function(v){return sendPasswordResetEmail(auth,v.email).then(function(){return v;});}).then(function(v){alert('Password reset link sent to '+v.email+'. Check inbox and spam.');}).catch(function(e){if(e&&e.code!=='cancelled')alert('Could not send reset: '+((e&&e.code)||e));});};
const reviewsRef=ref(db,'reviews'),paymentRef=ref(db,'payment');
window.__accaza={
  getSourceJournal:function(payload){return callables.getSourceJournal(payload).then(function(result){return result.data;});},
  db,ref,set,get,update,remove,onValue,runTransaction,query,orderByChild,equalTo,limitToLast,startAt,endAt,endBefore,callables,sendPasswordResetEmail:function(email){return sendPasswordResetEmail(auth,email);},hub:subscriptionHub,readHistoricalOrders,readHistoricalSalesRollup,summarizeHistoricalSales,addLiveSales,reconcileCashierSales,
  subscribe:function(path,callback,opts){return subscriptionHub.subscribe(path,callback,opts);},
  postInventoryMovements:function(movements){return postInventoryMovementsCall({movements:movements});},
  savePurchase:function(entry){return callables.savePurchase(entry);},
  saveInternalUsage:function(entry){return callables.saveInternalUsage(entry);},
  ensureInventoryLedger:function(){return ensureInventoryLedgerCall({});},
  validateRecipeDefinition:function(recipe){return validateRecipeDefinitionCall({recipe:recipe});},
  saveSharedChoiceIngredients:function(optionCosts){return callables.saveSharedChoiceIngredients({optionCosts:optionCosts});},
  postFinancialCommand:function(command){return postFinancialCommandCall(command);},
  reconcilePurchasePayable:function(command){return reconcilePurchasePayableCall(command);},
  managePurchaseCorrection:function(command){return managePurchaseCorrectionCall(command);},
  manageFixedAsset:function(command){return manageFixedAssetCall(command);},
  settlePlatformPayout:function(command){return settlePlatformPayoutCall(command);},
  processOrderAdjustment:function(command){return processOrderAdjustmentCall(command);},
  ensureFinancialLedger:function(){return ensureFinancialLedgerCall({});},
  manageCashAccount:function(command){return manageCashAccountCall(command);},
  manageAccountingPeriod:function(command){return manageAccountingPeriodCall(command);},
  managerApproval:requestManagerApproval,
  consumeManagerApproval:function(command){return consumeManagerApprovalCall(command);},
  manageChartAccount:function(command){return manageChartAccountCall(command);},
  auditFinancialControls:function(){return auditFinancialControlsCall({});},
  manageOrderArchive:function(command){return manageOrderArchiveCall(command);},
  updateOrderStatus:function(command){return updateOrderStatusCall(command);},
  acceptOnlineOrder:c=>callables.acceptOnlineOrder(c),
  manageQrOrderTicket:c=>callables.manageQrOrderTicket(c),
  reviewDiscrepancy:function(command){return reviewDiscrepancyCall(command);},
  reopenDiscrepancy:function(command){return reopenDiscrepancyCall(command);},
  managePettyVoucher:function(command){return managePettyVoucherCall(command);},
  manageSupplier:function(command){return callables.manageSupplier(command);},
  setUndepositedOpeningBalance:function(command){return setUndepositedOpeningBalanceCall(command);},
  repairPettyVoucherFinancial:function(command){return repairPettyVoucherFinancialCall(command);},
  retireRevolvingFund:function(command){return retireRevolvingFundCall(command);},
  getUndepositedControlSnapshot:function(){return callables.getUndepositedControlSnapshot({});},
  getCurrentCashBalances:function(){return getCurrentCashBalancesCall({});},
  repairClosedShiftTurnover:function(command){return repairClosedShiftTurnoverCall(command);},
  repairShiftDeclaredTips:function(command){return repairShiftDeclaredTipsCall(command);},
  repairReversedPayoutDeposit:function(command){return repairReversedPayoutDepositCall(command);},
  reconcileUndepositedCustody:function(command){return reconcileUndepositedCustodyCall(command);},
  runFinancialClose:function(command){return runFinancialCloseCall(command);},
  archiveActivityLog:function(){return archiveActivityLogCall({});},
  syncOfflinePosSale:function(command){return callables.syncOfflinePosSale(command);},
  managePosStaffIdentity:function(command){return callables.managePosStaffIdentity(command);},
  managePosEvent:function(command){return callables.managePosEvent(command);},
  openLinkedPosShift:function(command){return callables.openLinkedPosShift(command);},
  recordPlatformCatchup:function(command){return callables.recordPlatformCatchup(command);},
  correctPlatformPresettlement:function(command){return callables.correctPlatformPresettlement(command);},
  reversePlatformPayout:function(command){return callables.reversePlatformPayout(command);},
  setPlatformPayoutDate:function(command){return callables.setPlatformPayoutDate(command);},
  ensureShiftReference:function(command){return callables.ensureShiftReference(command);},
  manageStaffMessage:function(command){return callables.manageStaffMessage(command);},
  manageIncident:function(command){return callables.manageIncident(command);},
  getProductionCertification:function(){return callables.getProductionCertification({});},
  getProductionValidation:function(){return callables.getProductionValidation({});},
  recordClientTelemetry:function(command){return callables.recordClientTelemetry(command);},
  getOperationalExceptions:function(force){return callables.getOperationalExceptions({force:force===true,cached:true});},
  askAccazaAI:function(command){return callables.askAccazaAI(typeof command==='string'?{question:command}:command);},
  manageAccazaAiKnowledge:function(command){return callables.manageAccazaAiKnowledge(command);},
  manageAccazaAiIssue:function(command){return callables.manageAccazaAiIssue(command);},
  repairOrderInventoryMarker:function(orderId){return callables.repairOrderInventoryMarker({orderId:orderId});},
  resolveBackgroundFailure:function(id,note){return callables.resolveBackgroundFailure({deadLetterId:id,note:note});},
  runDatabaseBackupNow:function(){return callables.runDatabaseBackupNow({});},
  manageHistoricalOrderArchive:function(command){return callables.manageHistoricalOrderArchive(command);},
  readBooksJournalRange:function(from,to){return get(query(ref(db,'books/journal'),orderByChild('date'),startAt(String(from)),endAt(String(to)))).then(function(s){return s.val()||{};});},
  get menuItemsMap(){return menuItemsMap;},
  get optionGroupsMap(){return optionGroupsMap;},
  get categoriesMap(){return categoriesMap;},
  get adminOrdersMap(){return adminOrdersMap;},
  get currentUser(){return (typeof currentUser!=='undefined')?currentUser:null;},
  getMenuItems, getCats, getCatLabel, getCatIcon, getItemOptionGroups, formatPrice
};

let staffLoggedIn=false,superAdminLoggedIn=false,currentUser=null;

const DRINK_CATS=['coffee','noncaf','frappe','nonfrappe','soda'];
const TEMP_CATS=['coffee','noncaf'];
const MILK_CATS=['coffee','noncaf','frappe','nonfrappe'];
const SHOT_CATS=['coffee','frappe'];
const SYRUP_CATS=['coffee','noncaf','frappe','nonfrappe'];
const TOPPING_CATS=['coffee','noncaf','frappe','nonfrappe','soda'];

function legacyOptionIdsFor(cat){
  var ids=[];
  if(TEMP_CATS.includes(cat))ids.push('og_temp');
  if(DRINK_CATS.includes(cat))ids.push('og_sweet');
  if(MILK_CATS.includes(cat))ids.push('og_milk');
  if(SHOT_CATS.includes(cat))ids.push('og_shot');
  if(SYRUP_CATS.includes(cat))ids.push('og_syrup');
  if(TOPPING_CATS.includes(cat))ids.push('og_top');
  return ids;
}
function getEffectiveOptionIds(item){return item.options?item.options:(item.optionsSet?[]:legacyOptionIdsFor(item.cat));}
function getItemOptionGroups(item){
  return getEffectiveOptionIds(item).map(function(id){var g=optionGroupsMap[id];return g?Object.assign({},g,{id:id}):null;}).filter(Boolean).sort(function(a,b){return(a.order||0)-(b.order||0);});
}

let overviewCashAccounts={},categoriesMap={},menuItemsMap={},adminOrdersMap={},overviewOrdersMap={},archivedOrdersMap={},feedbacksMap={},reviewsMap={},availability={},overviewCatType={};
let optionGroupsMap={},ogLoaded=false,itemOptMigrated=false;
let orderAlertsStartedAt=null,unseenOrders=0,orderChimeTimer=null,audioCtx=null;
const seenOrderIds=new Set();
let adminLoggedIn=false;

const overviewInsights=createOverviewInsights({esc:escHtml,historyStatus:function(path){return subscriptionHub.historyStatus(path);},loadOlder:function(path){return subscriptionHub.loadOlder(path);},readMonthlyRollup:function(r){return readHistoricalSalesRollup({from:r.from.slice(0,7),to:r.to.slice(0,7)});},readPeriodSummary:function(r){return readHistoricalSalesRollup({from:overviewMonth(r.start),to:overviewMonth(r.end)});},readRankingSummary:function(r){return readHistoricalSalesRollup({from:overviewMonth(r.start),to:overviewMonth(r.end)});}});
window.addEventListener('accaza-historical-sales-change',function(){overviewInsights.invalidateSummaries();if(subscriptionHub.stats().activeScope==='dashboard')renderDashboard();});
function overviewMonth(stamp){var d=new Date(Number(stamp)+8*3600000);return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0');}

const reservationManager=createReservationManager({subscriptionHub:subscriptionHub,isPortalActive:function(){return adminLoggedIn||staffLoggedIn;},onReservationsChanged:updateStats,playChime:playChime,showDeletePopup:showDeletePopup});
const renderReservations=reservationManager.renderReservations,renderAdminCalendar=reservationManager.renderAdminCalendar;
// 3 Nov 2026: the catalog screens are only used after sign-in, so the module is imported on demand
// instead of during page load. Every call site runs post-auth (data subscriptions and loginSuccess),
// which moves ~41 KB off the pre-auth boot path without changing what the screens do.
const CATALOG_DEPS={getCategoriesMap:()=>categoriesMap,getMenuItemsMap:()=>menuItemsMap,getOptionGroupsMap:()=>optionGroupsMap,optionsReady:()=>ogLoaded,getAvailability:()=>availability,getCats,getMenuItems,getEffectiveOptionIds,isAvail,isStaffLoggedIn:()=>staffLoggedIn,showDeletePopup,invalidateCatalogCache:()=>subscriptionHub.invalidateMasterCache()};
let catalogAdmin=null;
function withCatalog(fn){if(catalogAdmin){fn(catalogAdmin);return;}import('./catalog-admin.mjs').then(function(m){if(!catalogAdmin)catalogAdmin=m.createCatalogAdmin(CATALOG_DEPS);fn(catalogAdmin);}).catch(function(){});}
function renderCategoryManager(){withCatalog(function(c){c.renderCategoryManager();});}
function renderOptionManager(){withCatalog(function(c){c.renderOptionManager();});}
function renderNewItemOptionChecklist(){withCatalog(function(c){c.renderNewItemOptionChecklist();});}
function renderStaffMenu(){withCatalog(function(c){c.renderStaffMenu();});}
function renderAvailabilityAdmin(){withCatalog(function(c){c.buildAvail();});}

document.getElementById('fbSync').classList.add('online');
setTimeout(()=>document.getElementById('fbSync').style.display='none',4000);

function getCats(){return Object.values(categoriesMap).sort((a,b)=>(a.order||0)-(b.order||0));}
function getCatLabel(id){const c=categoriesMap[id];return c?c.icon+' '+c.label:id;}
function isAvail(name){return availability[name]!==false;}
function getCatIcon(id){const c=categoriesMap[id];return c?c.icon:'☕';}
function getMenuItems(){return Object.entries(menuItemsMap).map(([k,v])=>({...v,key:k}));}
function formatPrice(item){if(item.priceM&&item.priceL)return'S ₱'+item.priceS+' · M ₱'+item.priceM+' · L ₱'+item.priceL;return'₱'+item.priceS;}

/* The category picker of the Add item form. */
function renderCategoryOptions(cats){
  const sel=document.getElementById('newItemCat');if(!sel)return;
  const prev=sel.value;sel.innerHTML=cats.map(c=>'<option value="'+c.id+'">'+c.icon+' '+c.label+'</option>').join('');if(prev&&cats.find(c=>c.id===prev))sel.value=prev;
}

subscriptionHub.subscribe('categories',snap=>{
  categoriesMap=snap.val()||{};
  renderCategoryOptions(getCats());
  if(adminLoggedIn){renderAvailabilityAdmin();renderCategoryManager();}
});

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
subscriptionHub.subscribe('optionGroups',snap=>{
  ogLoaded=true;
  optionGroupsMap=snap.val()||{};
  migrateItemOptions();
  if(adminLoggedIn){renderOptionManager();renderAvailabilityAdmin();}
  renderNewItemOptionChecklist();
});

subscriptionHub.subscribe('cfAccounts',snap=>{
  overviewCashAccounts=snap.val()||{};
  paymentAccountLinks.render();
  if(adminLoggedIn||staffLoggedIn){var ct=document.getElementById('tab-dashboard');if(ct&&ct.style.display!=='none')renderDashboard();}
});

subscriptionHub.subscribe('posSettings',snap=>{
  overviewCatType=((snap.val()||{}).catType)||{};
  if(adminLoggedIn||staffLoggedIn){var dt=document.getElementById('tab-dashboard');if(dt&&dt.style.display!=='none')renderDashboard();}
});

subscriptionHub.subscribe('menuItems',snap=>{
  menuItemsMap=snap.val()||{};
  migrateItemOptions();
  if(adminLoggedIn){renderAvailabilityAdmin();renderOptionManager();}
  if(staffLoggedIn)renderStaffMenu();
});

function playChime(){
  try{
    if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();
    if(audioCtx.state==='suspended')audioCtx.resume();
    var t=audioCtx.currentTime;
    for(var i=0;i<6;i++){
      var o=audioCtx.createOscillator(),gn=audioCtx.createGain();
      o.type='triangle';
      o.frequency.value=(i%2===0)?988:740;
      var st=t+i*0.3;
      gn.gain.setValueAtTime(0.0001,st);
      gn.gain.exponentialRampToValueAtTime(0.55,st+0.02);
      gn.gain.setValueAtTime(0.55,st+0.22);
      gn.gain.exponentialRampToValueAtTime(0.0001,st+0.3);
      o.connect(gn);gn.connect(audioCtx.destination);
      o.start(st);o.stop(st+0.32);
    }
  }catch(e){}
}
function clearOrderAlert(){
  unseenOrders=0;
  if(orderChimeTimer){clearInterval(orderChimeTimer);orderChimeTimer=null;}
  var t=document.getElementById('orderToast');if(t)t.style.display='none';
  var b=document.getElementById('ordersBadge');if(b)b.style.display='none';
}
function notifyNewOrders(fresh){
  unseenOrders+=fresh.length;
  var last=fresh[fresh.length-1];
  document.getElementById('orderToastTitle').textContent=unseenOrders>1?unseenOrders+' new orders received!':'New order from '+(last&&last.name?last.name:'a customer')+'!';
  document.getElementById('orderToastSub').textContent=(last&&last.total?'₱'+last.total.toLocaleString()+' · ':'')+'Tap to view orders';
  document.getElementById('orderToast').style.display='flex';
  var b=document.getElementById('ordersBadge');
  if(b){b.textContent=unseenOrders;b.style.display='inline-block';}
  playChime();
  if(orderChimeTimer)clearInterval(orderChimeTimer);
  orderChimeTimer=setInterval(playChime,3800);
}
window.ackNewOrders=function(){
  clearOrderAlert();
  if(window.__openPosOnlineOrders){window.__openPosOnlineOrders();return;}
  var ob=document.getElementById('tabBtnOrders');if(ob)ob.click();
  var ad=document.getElementById('adminDash');if(ad)ad.scrollIntoView({behavior:'smooth'});
};
(function(){var un=function(){try{if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==='suspended')audioCtx.resume();}catch(e){}document.removeEventListener('touchstart',un);document.removeEventListener('click',un);};document.addEventListener('touchstart',un,{passive:true});document.addEventListener('click',un);})();
subscriptionHub.subscribe('activeOrders',snap=>{
  var previousOrders=adminOrdersMap;
  adminOrdersMap=snap.val()||{};
  const now=Date.now();
  const initial=orderAlertsStartedAt===null;
  if(initial)orderAlertsStartedAt=now;
  const fresh=[];
  for(const [id,order] of Object.entries(adminOrdersMap)){
    if(seenOrderIds.has(id))continue;
    seenOrderIds.add(id);
    if(!initial&&(adminLoggedIn||staffLoggedIn)&&shouldAlertOrder(order,orderAlertsStartedAt,now))fresh.push(order);
  }
  if(fresh.length){notifyNewOrders(fresh);if(window.AccazaTelemetry)fresh.forEach(function(o){window.AccazaTelemetry.metric('realtime_order_arrival',Math.max(0,now-o.timestamp),true);});}
  if(adminLoggedIn||staffLoggedIn){var ot=document.getElementById('tab-orders'),dt=document.getElementById('tab-dashboard'),ct=document.getElementById('tab-appcustomers');if(ot&&ot.style.display!=='none')patchOrderCards(previousOrders,adminOrdersMap);if(dt&&dt.style.display!=='none')renderDashboard();if(ct&&ct.style.display!=='none')renderAppCustomers();}
  updateStats();
});
subscriptionHub.subscribe('orders',snap=>{overviewOrdersMap=snap.val()||{};if(dashboardAllowed()){var dt=document.getElementById('tab-dashboard');if(dt&&dt.style.display!=='none')renderDashboard();}});
subscriptionHub.subscribe('archivedOrders',snap=>{archivedOrdersMap=snap.val()||{};if(dashboardAllowed())renderDashboard();if(adminLoggedIn||staffLoggedIn)renderAppCustomers();var _ap=document.getElementById('archivePanel');if(_ap&&_ap.style.display!=='none'){try{renderArchive();}catch(e){}}});
subscriptionHub.subscribe('feedbacks',snap=>{feedbacksMap=snap.val()||{};if(adminLoggedIn||staffLoggedIn)renderComments();});
subscriptionHub.subscribe('reviews',snap=>{
  reviewsMap=snap.val()||{};
  if(adminLoggedIn||staffLoggedIn)renderAdminReviews();
});
subscriptionHub.subscribe('availability',snap=>{const s=snap.val();if(s)Object.keys(s).forEach(k=>availability[k]=s[k]);if(adminLoggedIn)renderAvailabilityAdmin();});
// The link picker lives in payment-account-links.mjs to keep this bundle inside its byte budget.
subscriptionHub.subscribe('payment',snap=>{
  const p=snap.val();if(!p)return;
  paymentAccountLinks.render(p);
  if(p.gcashNum)document.getElementById('editGcashNum').value=p.gcashNum;
  if(p.gcashName)document.getElementById('editGcashName').value=p.gcashName;
  if(p.bdoNum)document.getElementById('editBdoNum').value=p.bdoNum;
  if(p.ubNum)document.getElementById('editUbNum').value=p.ubNum;
  function setChk(id,val){var el=document.getElementById(id);if(el){el.checked=(val!==false);}}
  setChk('chkGcash',p.gcashEnabled!==false);
  setChk('chkBdo',p.bdoEnabled!==false);
  setChk('chkUb',p.ubEnabled!==false);
  setChk('chkMaya',p.mayaEnabled!==false);
  setChk('chkBank3',p.bank3Enabled!==false);
  setChk('chkBank4',p.bank4Enabled!==false);
  ['Gcash','Bdo','Ub','Maya','Bank3','Bank4'].forEach(function(k){
    var note=document.getElementById('chk'+k+'Note');
    var chk=document.getElementById('chk'+k);
    if(note&&chk)note.style.display=chk.checked?'none':'block';
  });
  const field=(id,value)=>{const el=document.getElementById(id);if(el)el.value=value;};
  if(p.mayaNum){field('editMayaNum',p.mayaNum);field('editMayaName',p.mayaName||'');}
  if(p.bank3Num){field('editBank3Label',p.bank3Label||'');field('editBank3Num',p.bank3Num);field('editBank3Name',p.bank3Name||'');}
  if(p.bank4Num){field('editBank4Label',p.bank4Label||'');field('editBank4Num',p.bank4Num);field('editBank4Name',p.bank4Name||'');}
});

window.showProof=function(src){var m=document.getElementById('proofModal');var im=document.getElementById('proofModalImg');if(im)im.src=src;if(m)m.style.display='flex';};
window.showStoredProof=async function(orderId,button){
  var old=button?button.textContent:'';if(button){button.disabled=true;button.textContent='Loading proof…';}
  try{var result=await getPaymentProofCall({orderId:orderId});var data=result&&result.data&&result.data.dataUrl;if(!data)throw new Error('The server returned no image.');window.showProof(data);}
  catch(e){try{if(window.AccazaTelemetry)window.AccazaTelemetry.error('proof_access');}catch(_e){}alert('Could not load payment proof: '+((e&&e.message)||e));}
  finally{if(button){button.disabled=false;button.textContent=old||'📎 View payment proof';}}
};

const customerRegistry=createCustomerRegistry({subscriptionHub:subscriptionHub,getOrders:function(){return adminOrdersMap;},getArchivedOrders:function(){return archivedOrdersMap;},escape:escHtml,isPortalActive:function(){return adminLoggedIn||staffLoggedIn;}});
const renderAppCustomers=customerRegistry.renderAppCustomers;
// Confirmation messages. Only the customer site defined this, so every Admin and POS toast was silent.
window.accazaToast=function(message,type){
  var wrap=document.getElementById('toastWrap');
  if(!wrap){wrap=document.createElement('div');wrap.id='toastWrap';wrap.setAttribute('role','status');wrap.setAttribute('aria-live','polite');document.body.appendChild(wrap);}
  var text=String(message==null?'':message);if(Array.from(wrap.children).some(function(row){return row.textContent===text;}))return;
  var row=document.createElement('div');row.className='toast'+(type==='ok'||type==='err'?' '+type:'');row.textContent=text;wrap.appendChild(row);
  setTimeout(function(){row.remove();},4000);
};
window.notifyCustomer=function(oid){
  var o=adminOrdersMap[oid]; if(!o)return;
  var first=((o.name||'').trim().split(' ')[0])||'there';
  var isDel=o.type==='Delivery';
  var msg=isDel
    ?'Hi '+first+'! \u2615 Your Accaza order #'+oid+' is ready for delivery. Kindly let us know once you\u2019ve booked your preferred delivery/courier service so we can hand it over. Maraming salamat! \u2014 Accaza Coffee House'
    :'Hi '+first+'! \u2615 Your Accaza order #'+oid+' is now ready for pick-up. See you soon at Saratoga Ave, La Mediterranea Subd., Governor\u2019s Drive, Dasmari\u00f1as. \u2014 Accaza Coffee House';
  var raw=((o.contact||o.phone||'')+'').replace(/[^0-9]/g,'');
  var intl=raw; if(intl.indexOf('0')===0){intl='63'+intl.slice(1);} else if(intl.indexOf('63')!==0&&intl.length===10&&intl.charAt(0)==='9'){intl='63'+intl;}
  var method=((o.contactMethod||'')+'').toLowerCase();
  try{if(navigator.clipboard)navigator.clipboard.writeText(msg);}catch(e){}
  function go(url,blank){var a=document.createElement('a');a.href=url;if(blank){a.target='_blank';a.rel='noopener';}document.body.appendChild(a);a.click();a.remove();}
  var enc=encodeURIComponent(msg);
  var t=window.accazaToast||function(){};
  if(method==='whatsapp'&&intl){go('https://wa.me/'+intl+'?text='+enc,true);t('Opening WhatsApp\u2026','ok');}
  else if(method==='sms'&&raw){go('sms:'+raw+'?&body='+enc,false);t('Opening Messages\u2026','ok');}
  else if(method==='viber'&&intl){go('viber://chat?number=%2B'+intl,false);t('Viber opened \u2014 message copied, just paste & send','ok');}
  else if(method==='email'&&o.contact){go('mailto:'+encodeURIComponent(o.contact)+'?subject='+encodeURIComponent('Your Accaza Order #'+oid)+'&body='+enc,false);t('Opening email\u2026','ok');}
  else if(intl){go('https://wa.me/'+intl+'?text='+enc,true);t('Opening WhatsApp \u2014 message copied','ok');}
  else{t('Message copied to clipboard','ok');}
};

function updateStats(){const orders=Object.values(adminOrdersMap),active=orders.filter(o=>o.status!=='Received');document.getElementById('statOrders').textContent=active.length;document.getElementById('statPending').textContent=active.filter(o=>o.status==='Pending').length;document.getElementById('statReservations').textContent=Object.keys(reservationManager.getReservations()).length;document.getElementById('statRevenue').textContent='₱'+active.filter(o=>o.status!=='Rejected').reduce((s,o)=>s+(o.total||0),0).toLocaleString();}

const orderAdmin=createOrderAdmin({getOrders:function(){return adminOrdersMap;},canManageArchive:function(){var verifiedRole=window.__accazaAuthz&&window.__accazaAuthz.role;return['owner','superadmin','admin','manager'].indexOf(String(verifiedRole||'').toLowerCase())>=0;},archiveContext:function(){return{role:window.__accazaAuthz&&window.__accazaAuthz.role,shift:window.__posShift||null};},canArchiveOrder:function(o){var verifiedRole=window.__accazaAuthz&&window.__accazaAuthz.role,manager=['owner','superadmin','admin','manager'].indexOf(String(verifiedRole||'').toLowerCase())>=0,shift=window.__posShift;return manager&&(!o.shiftId||!shift||shift.id!==o.shiftId||shift.status==='closed');},escHtml:escHtml,safeImageSrc:safeImageSrc,showDeletePopup:showDeletePopup,printOrder:function(id){if(window.printOrder)return window.printOrder(id);},notifyCustomer:function(id){if(window.notifyCustomer)return window.notifyCustomer(id);}});
const renderOrders=orderAdmin.renderOrders,patchOrderCards=orderAdmin.patchOrderCards;

window.togglePwVis=function(inputId,btn){var inp=document.getElementById(inputId);if(!inp)return;var show=inp.type==='password';inp.type=show?'text':'password';btn.textContent=show?'🙈':'👁️';};
window.changeAdminPassword=async function(){
  var cur=document.getElementById('cpCurrent').value;
  var nw=document.getElementById('cpNew').value;
  var conf=document.getElementById('cpConfirm').value;
  var msg=document.getElementById('cpMsg');
  function showMsg(text,ok){
    msg.textContent=text;
    msg.style.display='block';
    msg.style.background=ok?'rgba(45,158,95,0.12)':'rgba(192,57,57,0.1)';
    msg.style.color=ok?'#1a7a45':'#c0392b';
    msg.style.border='1px solid '+(ok?'rgba(45,158,95,0.3)':'rgba(192,57,57,0.3)');
  }
  if(!auth.currentUser||!auth.currentUser.email){showMsg('Your Firebase session has expired. Log in again.',false);return;}
  if(!cur||!nw||!conf){showMsg('Please fill in all fields.',false);return;}
  if(nw!==conf){showMsg('New passwords do not match.',false);return;}
  if(nw.length<6){showMsg('New password must be at least 6 characters.',false);return;}
  try{var credential=EmailAuthProvider.credential(auth.currentUser.email,cur);await reauthenticateWithCredential(auth.currentUser,credential);await updatePassword(auth.currentUser,nw);['cpCurrent','cpNew','cpConfirm'].forEach(function(id){document.getElementById(id).value='';});showMsg('\u2705 Password updated successfully!',true);}
  catch(e){var bad=e&&(e.code==='auth/invalid-credential'||e.code==='auth/wrong-password');showMsg(bad?'Current password is incorrect.':'Password could not be updated. Please try again.',false);}
};

if(window.AccazaAdminPeriods)window.AccazaAdminPeriods.setWaiter(function(){var scope=subscriptionHub.stats().activeScope,paths=scope==='saleshistory'?['orders','archivedOrders','financialMovements']:['orders'];return subscriptionHub.whenReady(paths);});
function renderDashboard(){
  if(!dashboardAllowed()||subscriptionHub.stats().activeScope!=='dashboard'){overviewInsights.stop();return;}
  function _rows(map){return Object.entries(map||{}).map(function(pair){var o=pair[1];return o&&o.id?o:Object.assign({_overviewKey:pair[0]},o||{});});}
  const active=_rows(adminOrdersMap);
  const historyOrders=_rows(overviewOrdersMap);
  const archived=_rows(archivedOrdersMap);
  function _isSale(o){return window.AccazaSales.qualifies(o);}
  function _tsOf(o){return window.AccazaSales.stamp(o);}
  const outcomes=mergeOverviewOrders(active,historyOrders,archived);
  const reconciledSales=mergeOverviewOrders([],historyOrders,archived);
  const sales=reconciledSales.filter(_isSale);
  // Today / week (from Sunday) / month start at Manila midnight, whatever the device's time zone.
  const todayKey=new Date(Date.now()+28800000).toISOString().slice(0,10),startToday=Date.parse(todayKey+'T00:00:00+08:00');
  const startWeek=startToday-new Date(todayKey+'T12:00:00Z').getUTCDay()*86400000;
  const startMonth=Date.parse(todayKey.slice(0,7)+'-01T00:00:00+08:00');
  function sumOrders(arr){return{rev:arr.reduce((s,o)=>s+window.AccazaSales.amounts(o).net,0),cnt:arr.length};}
  const t=sumOrders(sales.filter(o=>_tsOf(o)>=startToday)),w=sumOrders(sales.filter(o=>_tsOf(o)>=startWeek)),m=sumOrders(sales.filter(o=>_tsOf(o)>=startMonth)),a=sumOrders(sales);
  function setCard(id,rev,cnt){const el=document.getElementById(id);if(el)el.textContent='₱'+rev.toLocaleString();const cel=document.getElementById(id+'Count');if(cel)cel.textContent=cnt+' order'+(cnt!==1?'s':'');}
  setCard('dashToday',t.rev,t.cnt);setCard('dashWeek',w.rev,w.cnt);setCard('dashMonth',m.rev,m.cnt);setCard('dashAllTime',a.rev,a.cnt);
  overviewInsights.render({active:active,orders:historyOrders,archived:archived,outcomes:outcomes,sales:sales,historyComplete:subscriptionHub.historyStatus('orders').ready&&subscriptionHub.historyStatus('archivedOrders').ready,menuItems:menuItemsMap||{},catType:overviewCatType,drinkCategories:DRINK_CATS,cashAccounts:overviewCashAccounts||{}});
}

window.downloadArchivePDF=function(){
  const fromVal=document.getElementById('archiveFrom').value,toVal=document.getElementById('archiveTo').value;
  let orders=sortArchivedOrders(Object.values(archivedOrdersMap));
  if(fromVal)orders=orders.filter(o=>new Date(o.archivedAt||0)>=new Date(fromVal));
  if(toVal)orders=orders.filter(o=>new Date(o.archivedAt||0)<=new Date(toVal+'T23:59:59'));
  if(!orders.length){alert('No archived orders found for the selected date range.');return;}
  const archiveTotals=summarizeArchivedOrders(orders);const rejCnt=archiveTotals.excludedCount,totalRev=archiveTotals.completedRevenue;
  const gcashCnt=orders.filter(o=>o.payment==='GCash').length,bankCnt=orders.filter(o=>o.payment==='Bank Transfer').length;
  const rowH=52,headerH=238,pageW=800,totalH=headerH+orders.length*rowH+80;
  const canvas=document.createElement('canvas');canvas.width=pageW;canvas.height=totalH;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#e0d4c6';ctx.fillRect(0,0,pageW,totalH);
  ctx.fillStyle='#19241b';ctx.fillRect(0,0,pageW,headerH);
  ctx.fillStyle='#c9a36a';ctx.font='bold 28px Georgia,serif';ctx.textAlign='center';ctx.fillText('Accaza Coffee House',pageW/2,55);
  ctx.fillStyle='rgba(224,212,198,0.7)';ctx.font='14px Inter,sans-serif';ctx.fillText('Saratoga Ave, La Mediterranea, Dasmariñas, Cavite',pageW/2,82);
  ctx.fillStyle='#fff';ctx.font='bold 18px Georgia,serif';ctx.fillText('Order Archive Report',pageW/2,118);
  const dateRange=fromVal&&toVal?fromVal+' to '+toVal:fromVal?'From '+fromVal:toVal?'Up to '+toVal:'All Time';
  ctx.fillStyle='rgba(224,212,198,0.6)';ctx.font='12px Inter,sans-serif';ctx.fillText(dateRange,pageW/2,140);
  ctx.fillStyle='rgba(255,255,255,0.1)';ctx.fillRect(40,156,pageW-80,48);
  ctx.fillStyle='#c9a36a';ctx.font='bold 14px Inter,sans-serif';ctx.textAlign='left';ctx.fillText('Total Orders: '+orders.length,60,178);
  ctx.textAlign='center';ctx.fillText('Completed: '+archiveTotals.completedCount+' · Revenue: ₱'+totalRev.toLocaleString(),pageW/2,174);
  ctx.textAlign='right';ctx.fillText('Refunded: '+archiveTotals.refundedCount+' · ₱'+archiveTotals.refundedAmount.toLocaleString(),pageW-60,174);
  ctx.textAlign='left';ctx.fillText('Voided: '+archiveTotals.voidedCount+' · ₱'+archiveTotals.voidedAmount.toLocaleString(),60,194);
  ctx.textAlign='right';ctx.fillText('Rejected / other: '+rejCnt+' · GCash: '+gcashCnt+' · Bank: '+bankCnt,pageW-60,194);
  ctx.fillStyle='rgba(224,212,198,0.4)';ctx.font='11px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('Generated: '+new Date().toLocaleDateString('en-PH',{year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'}),pageW/2,220);
  let y=headerH+16;
  ctx.fillStyle='#19241b';ctx.font='bold 11px Inter,sans-serif';ctx.textAlign='left';
  ['Order ID','Customer','Items','Total','Payment','Type','Date'].forEach(function(h,i){ctx.fillText(h,[40,120,240,530,610,680,730][i],y);});
  ctx.strokeStyle='#cdbda7';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(40,y+8);ctx.lineTo(pageW-40,y+8);ctx.stroke();
  y+=rowH*0.6;
  orders.forEach(function(o,idx){
    if(idx%2===0){ctx.fillStyle='rgba(176,141,87,0.06)';ctx.fillRect(40,y-14,pageW-80,rowH);}
    ctx.fillStyle='#1c2420';ctx.font='11px Inter,sans-serif';ctx.textAlign='left';
    ctx.fillText((o.id||'—'),40,y+4);
    ctx.fillText((o.name||'—').slice(0,14),120,y+4);
    ctx.fillText(((o.items||'').length>35?o.items.slice(0,35)+'…':o.items||'—'),240,y+4);
    ctx.fillStyle=o.prevStatus==='Rejected'?'#c0392b':'#b08d57';ctx.font='bold 11px Inter,sans-serif';ctx.fillText((o.prevStatus==='Rejected'?'✗ ':'')+'₱'+(o.total||0).toLocaleString(),530,y+4);
    ctx.fillStyle='#1c2420';ctx.font='11px Inter,sans-serif';
    ctx.fillText(o.payment==='GCash'?'GCash':'Bank',610,y+4);ctx.fillText(o.type||'—',680,y+4);ctx.fillText(o.archivedDate||'—',730,y+4);
    ctx.strokeStyle='#cdbda7';ctx.lineWidth=0.5;ctx.beginPath();ctx.moveTo(40,y+rowH-14);ctx.lineTo(pageW-40,y+rowH-14);ctx.stroke();
    y+=rowH;
  });
  ctx.fillStyle='#19241b';ctx.fillRect(0,totalH-40,pageW,40);
  ctx.fillStyle='rgba(224,212,198,0.5)';ctx.font='11px Inter,sans-serif';ctx.textAlign='center';ctx.fillText('Accaza Coffee House · Confidential · For internal use only',pageW/2,totalH-14);
  const link=document.createElement('a');link.download='Accaza_Archive_'+new Date().toISOString().slice(0,10)+'.png';link.href=canvas.toDataURL('image/png');link.click();
};

function renderComments(){
  const types=['Contact','Complaint','Suggestion','Compliment','Other'];
  const empty={Contact:'No website messages yet.',Complaint:'No complaints yet. 🎉',Suggestion:'No suggestions yet.',Compliment:'No compliments yet.',Other:'No other feedback yet.'};
  const color={Contact:'#2f6f8f',Complaint:'#c0392b',Suggestion:'#f39c12',Compliment:'#2d9e5f',Other:'#888'};
  types.forEach(function(type){
    const el=document.getElementById('fbList'+type);if(!el)return;
    const items=Object.entries(feedbacksMap).filter(function(e){return e[1].type===type;});
    if(!items.length){el.innerHTML='<p style="color:var(--tl);padding:1rem;background:#fff;border-radius:8px;text-align:center;font-size:0.85rem;">'+empty[type]+'</p>';return;}
    el.innerHTML=items.map(function(e){const f=e[1]||{},key=escHtml(e[0]),status=f.status==='Resolved'?'Resolved':'Unread',name=escHtml(f.name),contact=escHtml(f.contact),date=escHtml(f.date),message=escHtml(f.message);return'<div style="background:#fff;border:1px solid #cdbda7;border-left:4px solid '+color[type]+';border-radius:8px;padding:1rem;margin-bottom:0.75rem;"><div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:0.5rem;"><div><div style="font-weight:500;font-size:0.9rem;color:#19241b;">'+name+'</div><div style="font-size:0.75rem;color:#79806f;">'+(contact?contact+' · ':'')+date+'</div></div><span style="font-size:0.72rem;padding:0.2rem 0.6rem;border-radius:999px;font-weight:500;background:'+(status==='Resolved'?'#d4edda':'#fef3cd')+';color:'+(status==='Resolved'?'#155724':'#856404')+';">'+status+'</span></div><p style="font-size:0.85rem;color:#44523f;font-style:italic;margin:0.4rem 0;">"'+message+'"</p><div class="staff-hide" style="display:flex;justify-content:flex-end;gap:0.5rem;margin-top:0.75rem;">'+(status==='Unread'?'<button data-markfb="'+key+'" style="background:#f0faf4;border:1px solid #a8d5b5;border-radius:6px;padding:0.35rem 0.85rem;font-size:0.78rem;color:#2d6a4f;cursor:pointer;">✅ Mark Resolved</button>':'')+(status==='Resolved'?'<button data-delfb="'+key+'" data-delfbname="'+name+'" style="background:#fff0f0;border:1px solid #e0b0b0;border-radius:6px;padding:0.35rem 0.85rem;font-size:0.78rem;color:#c0392b;cursor:pointer;">🗑️ Delete</button>':'')+'</div></div>';}).join('');
    el.querySelectorAll('button[data-markfb]').forEach(function(btn){btn.addEventListener('click',function(){update(ref(db,'feedbacks/'+this.dataset.markfb),{status:'Resolved'});});});
    el.querySelectorAll('button[data-delfb]').forEach(function(btn){btn.addEventListener('click',function(){showDeletePopup(this.dataset.delfbname,async function(){await remove(ref(db,'feedbacks/'+btn.dataset.delfb));});});});
  });
}

function renderAdminReviews(){
  const el=document.getElementById('adminReviewsList'),entries=Object.entries(reviewsMap);
  if(!entries.length){el.innerHTML='<div class="empty-state">No reviews added yet.</div>';return;}
  el.innerHTML=entries.map(function(e){const key=escHtml(e[0]),r=e[1]||{},name=escHtml(r.name),date=escHtml(r.date),review=escHtml(r.text),stars=Math.max(0,Math.min(5,parseInt(r.stars)||0));return'<div class="order-admin-card" style="display:flex;justify-content:space-between;align-items:flex-start;">'+'<div><div class="order-admin-name">'+name+' '+'⭐'.repeat(stars)+'</div>'+'<div class="order-admin-meta">'+date+'</div>'+'<div class="order-admin-items">"'+review+'"</div></div>'+(staffLoggedIn?'':'<button data-delrev="'+key+'" data-delrevname="'+name+'" style="background:none;border:1px solid #e0b0b0;border-radius:4px;padding:0.3rem 0.6rem;font-size:0.75rem;color:#c0392b;cursor:pointer;margin-left:1rem;flex-shrink:0;">Remove</button>')+'</div>';}).join('');
  el.querySelectorAll('button[data-delrev]').forEach(function(btn){btn.addEventListener('click',function(){showDeletePopup(this.dataset.delrevname,async function(){await remove(ref(db,'reviews/'+btn.dataset.delrev));});});});
}

window.addReview=async function(){
  const name=document.getElementById('newReviewName').value.trim(),stars=parseInt(document.getElementById('newReviewStars').value),text=document.getElementById('newReviewText').value.trim();
  if(!name||!text){alert('Please enter name and review.');return;}
  var dateVal=document.getElementById('newReviewDate').value.trim()||new Date().toLocaleDateString('en-PH',{year:'numeric',month:'long',day:'numeric'});
  await push(reviewsRef,{name,stars,text,date:dateVal});
  document.getElementById('newReviewName').value='';document.getElementById('newReviewDate').value='';document.getElementById('newReviewText').value='';
  document.getElementById('reviewAddConfirm').style.display='block';setTimeout(function(){document.getElementById('reviewAddConfirm').style.display='none';},2500);
};

window.savePayment=async function(){
  function getChk(id){var el=document.getElementById(id);return el?el.checked:true;}
  ['Gcash','Bdo','Ub','Maya','Bank3','Bank4'].forEach(function(k){
    var note=document.getElementById('chk'+k+'Note');
    if(note)note.style.display=getChk('chk'+k)?'none':'block';
  });
  const data={gcashNum:document.getElementById('editGcashNum').value,gcashName:document.getElementById('editGcashName').value,bdoNum:document.getElementById('editBdoNum').value,bdoName:document.getElementById('editBdoName')?document.getElementById('editBdoName').value:'',ubNum:document.getElementById('editUbNum').value,ubName:document.getElementById('editUbName')?document.getElementById('editUbName').value:'',mayaNum:document.getElementById('editMayaNum').value,mayaName:document.getElementById('editMayaName').value,bank3Label:document.getElementById('editBank3Label').value,bank3Num:document.getElementById('editBank3Num').value,bank3Name:document.getElementById('editBank3Name').value,bank4Label:document.getElementById('editBank4Label').value,bank4Num:document.getElementById('editBank4Num').value,bank4Name:document.getElementById('editBank4Name').value,gcashEnabled:getChk('chkGcash'),bdoEnabled:getChk('chkBdo'),ubEnabled:getChk('chkUb'),mayaEnabled:getChk('chkMaya'),bank3Enabled:getChk('chkBank3'),bank4Enabled:getChk('chkBank4')};
  // The receiving-account links are read from the link module: it returns the stored value for a
  // select that has not been hydrated yet, so saving the whole /payment object cannot wipe a link.
  Object.assign(data,paymentAccountLinks.values());
  await set(paymentRef,data);document.getElementById('saveConfirm').style.display='block';setTimeout(function(){document.getElementById('saveConfirm').style.display='none';},3000);
};

let archivePanelOpen=false;
window.toggleArchivePanel=function(){archivePanelOpen=!archivePanelOpen;document.getElementById('archivePanel').style.display=archivePanelOpen?'block':'none';var ordersList=document.getElementById('ordersList');if(ordersList){if(archivePanelOpen)ordersList.style.display='none';else ordersList.style.removeProperty('display');}var btn=document.getElementById('archiveToggleBtn');var hdg=document.getElementById('ordersHeading');if(btn){btn.textContent=archivePanelOpen?'← Back to Orders':'📦 View Archive';}if(hdg){hdg.textContent=archivePanelOpen?'Order Archive':'Active Orders';}subscriptionHub.activate(archivePanelOpen?'archive':'orders');if(archivePanelOpen)renderArchive();};
// 2 Nov 2026 (Danilo): the archived-orders panel is only needed when a manager opens it, so its
// module is imported on demand instead of on every Admin/POS boot. renderArchive() keeps its
// synchronous contract: the first call loads the module, then renders.
let orderArchivePanel=null;
const ARCHIVE_PANEL_DEPS={getArchivedOrders:()=>archivedOrdersMap,archiveOutcome,hub:subscriptionHub,isAdmin:()=>adminLoggedIn,showDeletePopup:(label,fn)=>showDeletePopup(label,fn),requestManagerApproval,manageOrderArchive:command=>manageOrderArchiveCall(command)};
function withArchivePanel(fn){if(orderArchivePanel){fn(orderArchivePanel);return;}import('./order-archive-panel.mjs').then(function(m){if(!orderArchivePanel)orderArchivePanel=m.createOrderArchivePanel(ARCHIVE_PANEL_DEPS);fn(orderArchivePanel);}).catch(function(){});}
function renderArchive(){withArchivePanel(function(p){p.render();});}
window.renderArchive=renderArchive;

function showDeletePopup(label,onConfirm){
  document.getElementById('deleteLabel').textContent=label;
  const isArchive=String(label).toLowerCase().includes('archive');
  document.getElementById('deleteConfirmBtn').textContent=isArchive?'Yes, Archive':'Yes, Delete';
  document.getElementById('deleteConfirmBtn').style.background=isArchive?'#41464b':'#c0392b';
  document.getElementById('deleteConfirmBtn').onclick=function(){onConfirm();document.getElementById('deletePopup').classList.remove('show');};
  document.getElementById('deletePopup').classList.add('show');
}

window.openAdmin=function(){document.getElementById('loginOverlay').classList.add('show');setTimeout(function(){document.getElementById('adminUser').focus();},150);};
window.closeAdmin=function(){document.getElementById('loginOverlay').classList.remove('show');document.getElementById('loginErr').style.display='none';document.getElementById('adminPass').value='';};

window.selectLoginRole=function(role){
  document.getElementById('loginForm').style.display='block';
  var aBtn=document.getElementById('roleAdminBtn'),sBtn=document.getElementById('roleStaffBtn');
  aBtn.style.background=role==='admin'?'var(--bd)':'#fff';
  aBtn.style.color=role==='admin'?'#fff':'var(--td)';
  aBtn.style.borderColor=role==='admin'?'var(--bd)':'var(--cd)';
  sBtn.style.background=role==='staff'?'var(--bl)':'#fff';
  sBtn.style.color=role==='staff'?'#fff':'var(--td)';
  sBtn.style.borderColor=role==='staff'?'var(--bl)':'var(--cd)';
  var fBtn=document.getElementById('forgotPwBtn');if(fBtn)fBtn.style.display='inline';
  document.getElementById('loginErr').style.display='none';
  setTimeout(function(){document.getElementById('adminUser').focus();},100);
};

// Staff-level module access. Keys must match PORTAL_PERMISSION_KEYS in src/functions/20b-portal-accounts.js.
var DEFAULT_STAFF_PERMS={dashboard:false,liveoperations:false,orders:true,reservations:true,pos:true,inventory:true,purchases:false,payables:false,recipes:true,usage:true,baking:false,registerOps:true,availability:true,comments:true,reviews:true,appcustomers:true,analytics:false,saleshistory:true,dailyreport:false,discrepancy:false,petty:true,undeposited:false,payouts:false,channelpricing:false,cashflow:false,stockvalue:false},roleLandingDone=false,currentStaffPerms=null,staffPermissionsReady=false;
// Tabs every staff account could see before they had their own key; an unsaved record keeps that.
var LEGACY_STAFF_PERMS={saleshistory:['orders'],undeposited:['petty','cashflow']};
// Admin roles always see the Dashboard; staff-level roles only with the Dashboard tick.
var staffDashboardAllowed=false;
function dashboardAllowed(){return adminLoggedIn||(staffLoggedIn&&staffDashboardAllowed);}
function staffPermsFrom(stored){var perms=Object.assign({},DEFAULT_STAFF_PERMS,stored||{});if(stored)Object.keys(LEGACY_STAFF_PERMS).forEach(function(key){if(stored[key]===undefined)perms[key]=LEGACY_STAFF_PERMS[key].some(function(from){return stored[from]===true;});});return perms;}
var _permTabMap={"'dashboard'":'dashboard',"'liveoperations'":'liveoperations',"'orders'":'orders',"'reservations'":'reservations',"'calendar'":'reservations',"'availSection'":'availability',"'commentsSection'":'comments',"'reviews'":'reviews',"'appcustomers'":'appcustomers',"'pos'":'pos',"'inventory'":'inventory',"'purchases'":'purchases',"'payables'":'payables',"'recipes'":'recipes',"'usage'":'usage',"'baking'":'baking',"'discrepancy'":'discrepancy',"'petty'":'petty',"'channelpricing'":'channelpricing',"'stockvalue'":'stockvalue',"'dailyreport'":'dailyreport',"'analytics'":'analytics',"'saleshistory'":'saleshistory',"'undeposited'":'undeposited',"'payouts'":'payouts',"'ops'":'registerOps'};
// Settings is locked for staff-level roles except Channel Pricing (ticked per account) and Change Password.
var _permAlwaysHide=["'payment'","'staffaccounts'","'packages'","'operations'","'possettings'","'accountingperiods'","'dedupe'","'rewards'","'companyinfo'","'taxcompliance'"];
var ADMIN_ALWAYS_ROUTES={inbox:1,changepw:1},ADMIN_MANAGEMENT_ROUTES={};
function canOpenAdminRoute(tab){
  if(adminLoggedIn)return true;
  if(!staffLoggedIn||!staffPermissionsReady||ADMIN_MANAGEMENT_ROUTES[tab])return false;
  var key=_permTabMap["'"+tab+"'"];
  return key?!!(currentStaffPerms&&currentStaffPerms[key]===true):ADMIN_ALWAYS_ROUTES[tab]===1;
}
window.canOpenAdminRoute=canOpenAdminRoute;
window.__canAccessPayables=function(){return canOpenAdminRoute('payables');};
function mountLegacyAdminPanels(){
  var wrap=document.querySelector('#adminDash .admin-wrap');if(!wrap)return;
  ['availSection','commentsSection'].forEach(function(id){var panel=document.getElementById(id);if(!panel)return;panel.classList.add('admin-tab-content','admin-integrated-panel');wrap.appendChild(panel);});
}
mountLegacyAdminPanels();
window.showAdminSection=function(id,btn){
  if(!canOpenAdminRoute(id)){alert('This account does not have access to this section.');return false;}
  var av=document.getElementById('availSection'),cm=document.getElementById('commentsSection');
  if(id==='availSection'){document.querySelectorAll('.admin-tab').forEach(function(b){b.classList.remove('active');});document.querySelectorAll('.admin-tab-content').forEach(function(t){t.style.display='none';});if(btn)btn.classList.add('active');if(av)av.style.display='block';subscriptionHub.activate('availability');renderAvailabilityAdmin();renderOptionManager();workspaceShell.update('availability');window.scrollTo({top:document.getElementById('adminDash').offsetTop,behavior:'smooth'});}
  else if(id==='commentsSection'){ document.querySelectorAll('.admin-tab').forEach(function(b){b.classList.remove('active');});document.querySelectorAll('.admin-tab-content').forEach(function(t){t.style.display='none';});if(btn)btn.classList.add('active');if(cm)cm.style.display='block';subscriptionHub.activate('comments');if(typeof renderComments==='function')renderComments();workspaceShell.update('comments');window.scrollTo({top:document.getElementById('adminDash').offsetTop,behavior:'smooth'}); }
  else { if(av)av.style.display='none'; if(cm)cm.style.display='none'; window.scrollTo({top:0,behavior:'smooth'}); }
  return true;
};
function applyStaffPerms(perms,ready){
  if(window.__closeSourceJournal)window.__closeSourceJournal();
  staffPermissionsReady=ready!==false;
  currentStaffPerms=staffPermissionsReady?perms:null;
  if(!canOpenAdminRoute('payables')&&window.__accazaPayablesDeactivate)window.__accazaPayablesDeactivate();
  staffDashboardAllowed=perms.dashboard===true;
  document.querySelectorAll('.admin-tab').forEach(function(btn){
    var oc=btn.getAttribute('onclick')||'';
    if(_permAlwaysHide.some(t=>oc.includes(t))){btn.style.display='none';return;}
    for(var k in _permTabMap){ if(oc.indexOf(k)!==-1){ btn.style.display=perms[_permTabMap[k]]?'':'none'; return; } }
  });
  var na=document.getElementById('navAvail'); if(na)na.style.display='none';
  var nc=document.getElementById('navComments'); if(nc)nc.style.display='none';
  document.querySelectorAll('.admin-group').forEach(function(gb){var g=gb.getAttribute('data-grp');var row=document.querySelector('.tabgrp[data-grp="'+g+'"]');var vis=false;if(row)row.querySelectorAll('.admin-tab').forEach(function(b){if(b.style.display!=='none')vis=true;});gb.style.display=vis?'':'none';});
  if(!staffPermissionsReady)return;
  var curG=document.querySelector('.admin-group.active');
  if(!curG||curG.style.display==='none'){var fg=null;document.querySelectorAll('.admin-group').forEach(function(gb){if(!fg&&gb.style.display!=='none')fg=gb;});if(fg)window.showTabGroup(fg.getAttribute('data-grp'),fg);}
  landRoleHome();
  // Saved ticks load after sign-in; draw the Dashboard once it becomes allowed and visible.
  if(dashboardAllowed()){var dashTab=document.getElementById('tab-dashboard');if(dashTab&&dashTab.style.display!=='none')renderDashboard();}
}
function roleLandingGroups(role){return {cashier:['pos'],kitchen:['orders'],finance:['purchasing','finance'],staff:['pos']}[String(role||'').toLowerCase()]||[];}
function landRoleHome(){
  if(roleLandingDone||!currentUser||!window.showTabGroup)return;
  // Staff and Cashier start on POS even when the Dashboard is ticked.
  var targets=roleLandingGroups(currentUser.serverRole);
  for(var i=0;i<targets.length;i++){var target=targets[i],group=document.querySelector('.admin-group[data-grp="'+target+'"]'),row=document.querySelector('.tabgrp[data-grp="'+target+'"]');if(!group||group.style.display==='none'||!row)continue;var first=null;row.querySelectorAll('.admin-tab').forEach(function(button){if(!first&&button.style.display!=='none')first=button;});if(first){roleLandingDone=true;window.showTabGroup(target,group);return;}}
}
async function loginSuccess(role,username,uid,serverRole,profile){
  if(window.__accazaPayablesDeactivate)window.__accazaPayablesDeactivate();
  roleLandingDone=false;
  currentUser={role,serverRole:serverRole||role,username,uid,title:profile&&profile.title||''};
  var effectiveRole=String(serverRole||role).toLowerCase();
  window.__accazaAuthz={uid,role:effectiveRole,isPrivileged:['owner','superadmin','admin','manager'].indexOf(effectiveRole)>-1};
  if(window.__accazaAiIdentityChanged)window.__accazaAiIdentityChanged();
  subscriptionHub.activate(role==='admin'?'dashboard':'auth-pending');subscriptionHub.authorize();
  ensureActiveOrdersCall({}).catch(function(e){console.warn('Active-order projection sweep deferred',e&&e.code);});
  try{sessionStorage.setItem('accaza_admin_session',JSON.stringify({username:username,uid:uid||null}));}catch(e){}
  try{if(!audioCtx)audioCtx=new(window.AudioContext||window.webkitAudioContext)();if(audioCtx.state==='suspended')audioCtx.resume();}catch(e){}
  document.getElementById('adminUser').value='';
  document.getElementById('adminPass').value='';
  closeAdmin();
  document.body.classList.remove('staff-mode');
  document.querySelectorAll('.admin-tab').forEach(function(t){t.style.removeProperty('display');});
  var accountAccessTab=document.getElementById('tabBtnAccountAccess');
  if(accountAccessTab)accountAccessTab.style.display='none';

  if(role==='admin'){
    currentStaffPerms=null;staffPermissionsReady=false;
    adminLoggedIn=true;superAdminLoggedIn=(effectiveRole==='superadmin');staffLoggedIn=false;
    document.getElementById('adminDash').style.display='block';
    document.getElementById('navAdminPanel').style.display='block';
    document.getElementById('navAvail').style.display='none';
    document.getElementById('navComments').style.display='none';
    document.getElementById('navAdminPanelLink').textContent='Admin panel';
    if(superAdminLoggedIn&&accountAccessTab)accountAccessTab.style.removeProperty('display');
    var hdr=document.querySelector('#adminDash .admin-header p');
    if(hdr)hdr.textContent=superAdminLoggedIn?((currentUser.title||'Systems Administrator')+': '+username+' · Super Admin'):(effectiveRole.charAt(0).toUpperCase()+effectiveRole.slice(1)+': '+username);
    setTimeout(function(){
      renderAvailabilityAdmin();renderCategoryManager();renderOptionManager();renderNewItemOptionChecklist();renderComments();renderOrders();renderReservations();
      renderAdminReviews();renderAdminCalendar();renderDashboard();
    },300);
  }else{
    staffLoggedIn=true;adminLoggedIn=false;superAdminLoggedIn=false;staffPermissionsReady=false;currentStaffPerms=null;
    document.body.classList.add('staff-mode');
    document.getElementById('adminDash').style.display='block';
    document.getElementById('navAdminPanel').style.display='block';
    document.getElementById('navComments').style.display='none';
    document.getElementById('navAdminPanelLink').textContent='Staff panel';
    (function(){applyStaffPerms({},false);get(ref(db,'adminPerms/'+uid)).then(function(sn){applyStaffPerms(staffPermsFrom(sn.val()),true);}).catch(function(){applyStaffPerms({},false);});})();
    var hdr=document.querySelector('#adminDash .admin-header p');
    if(hdr)hdr.textContent='Staff: '+username;
    setTimeout(function(){
      renderOrders();renderReservations();renderAdminCalendar();renderDashboard();
      renderAdminReviews();renderComments();renderStaffMenu();
    },300);
  }
  window.scrollTo(0,0);
  if(role==='admin')workspaceShell.update('dashboard');
}

installPortalAuth({subscriptionHub:subscriptionHub,onAuthorized:loginSuccess,openLogin:window.openAdmin,onSignedOut:function(){if(window.__closeSourceJournal)window.__closeSourceJournal();if(window.__accazaPayablesDeactivate)window.__accazaPayablesDeactivate();adminLoggedIn=false;superAdminLoggedIn=false;staffLoggedIn=false;staffDashboardAllowed=false;currentStaffPerms=null;staffPermissionsReady=false;currentUser=null;window.__posShift=null;if(window.__refreshWorkspaceStatus)window.__refreshWorkspaceStatus();}});
const workspaceShell=installWorkspaceShell({currentUser:function(){return currentUser;},subscriptionHub:subscriptionHub});
// Admin screens that moved to Finance Books. Opening one here would hide every Admin tab and
// leave a blank page, so they open the matching Books page instead.
window.AccazaFinanceBooksPages=Object.freeze({cashflow:'cashflow',receivables:'receivables',pnl:'pl'});
// Every open Books tab keeps its own live listeners, so repeated clicks reuse one named tab and
// switch its page in place (App.go) instead of opening or reloading Books again.
function openFinanceBooks(page){
  var url='books.html?tab='+page,books=window.open('','accazaFinanceBooks');
  if(!books){alert('Allow pop-ups for this site to open Finance Books.');return;}
  try{if(/books\.html$/.test(books.location.pathname)&&books.App&&typeof books.App.go==='function'){books.App.go(page);books.focus();return;}}catch(e){}
  books.location.href=url;books.focus();
}
window.switchTab=function(tab,btn){
  if(!canOpenAdminRoute(tab)){alert('This account does not have access to '+(tab==='payables'?'Supplier Bills & Payables':'this section')+'.');return false;}
  var booksPage=window.AccazaFinanceBooksPages[tab];
  if(booksPage){openFinanceBooks(booksPage);return true;}
  if(!document.getElementById('tab-'+tab)){console.warn('Admin has no screen for tab',tab);return false;}
  if(tab==='staffaccounts'&&!superAdminLoggedIn){alert('Super Admin access is required.');return false;}
  subscriptionHub.activate(tab);
  var legacyAvailability=document.getElementById('availSection'),legacyComments=document.getElementById('commentsSection');
  if(legacyAvailability)legacyAvailability.style.display='none';if(legacyComments)legacyComments.style.display='none';
  document.querySelectorAll('.admin-tab').forEach(function(b){b.classList.remove('active');});
  if(btn)btn.classList.add('active');
  document.querySelectorAll('.admin-tab-content').forEach(function(t){t.style.display='none';});
  document.getElementById('tab-'+tab).style.display='block';
  if(tab==='orders')clearOrderAlert();
  if(tab==='orders')renderOrders();
  if(tab==='reviews')renderAdminReviews();
  if(tab==='calendar')renderAdminCalendar();
  if(tab==='dashboard')renderDashboard();else overviewInsights.stop();
  if(tab==='appcustomers')renderAppCustomers();
  workspaceShell.update(tab);
  setTimeout(function(){renderHistoryPager(tab);},0);
  try{var _ab=document.querySelector('.admin-tab.active'); if(_ab){var _g=_ab.closest('.tabgrp'); if(_g){var _gn=_g.getAttribute('data-grp'); document.querySelectorAll('.tabgrp').forEach(function(r){r.style.display=(r===_g)?'flex':'none';}); document.querySelectorAll('.admin-group').forEach(function(x){x.classList.toggle('active', x.getAttribute('data-grp')===_gn);}); }}}catch(e){}
  return true;
};
window.showTabGroup=function(g,btn){
  document.querySelectorAll('.admin-group').forEach(function(b){b.classList.remove('active');});
  if(btn)btn.classList.add('active'); else {var gb=document.querySelector('.admin-group[data-grp="'+g+'"]'); if(gb)gb.classList.add('active');}
  document.querySelectorAll('.tabgrp').forEach(function(r){r.style.display=(r.getAttribute('data-grp')===g)?'flex':'none';});
  var row=document.querySelector('.tabgrp[data-grp="'+g+'"]'); if(!row)return;
  if(!row.querySelector('.admin-tab.active')){ var first=null; row.querySelectorAll('.admin-tab').forEach(function(b){ if(!first && b.style.display!=='none') first=b; }); if(first)first.click(); }
};

const nmKey=new Date(Date.now()+28800000).toISOString().slice(0,10);
const archFrom=document.getElementById('archiveFrom'),archTo=document.getElementById('archiveTo');
if(archFrom)archFrom.value=nmKey.slice(0,7)+'-01';
if(archTo)archTo.value=nmKey;
window.setPricingType = function(type) {
  var sized = document.getElementById('priceSizedFields');
  var two   = document.getElementById('priceTwoFields');
  var flat  = document.getElementById('priceFlatField');
  sized.style.display = 'none';
  two.style.display   = 'none';
  flat.style.display  = 'none';
  ['newItemPriceS','newItemPriceM','newItemPriceL'].forEach(function(id){ var el=document.getElementById(id); if(el) el.value=''; });
  ['newItemPriceTwoS','newItemPriceTwoL','newItemLabelS','newItemLabelL'].forEach(function(id){ var el=document.getElementById(id); if(el) el.value=''; });
  var flatEl = document.getElementById('newItemPriceFlat'); if(flatEl) flatEl.value='';
  if (type === 'two')  { two.style.display  = 'grid'; }
  else if (type === 'flat') { flat.style.display = 'block'; }
  else { sized.style.display = 'grid'; }
};
window.toggleNav = function() {
  var nl = document.querySelector('.nav-links');
  var hb = document.getElementById('hamburgerBtn');
  if (nl) { nl.classList.toggle('nav-open'); }
  if (hb) { hb.classList.toggle('open'); var open = nl && nl.classList.contains('nav-open'); hb.setAttribute('aria-expanded', open); }
};
document.addEventListener('DOMContentLoaded', function() {
  document.querySelectorAll('.nav-links a').forEach(function(a) {
    a.addEventListener('click', function() {
      var nl = document.querySelector('.nav-links');
      var hb = document.getElementById('hamburgerBtn');
      if (nl) nl.classList.remove('nav-open');
      if (hb) { hb.classList.remove('open'); hb.setAttribute('aria-expanded','false'); }
    });
  });
});
window.printOrder = function(orderId) {
  var o = orderId&&typeof orderId==='object' ? orderId : adminOrdersMap[orderId];
  if (!o) return;
  var addr='Saratoga Ave, La Mediterranea Subd., Governor\'s Drive, Dasmariñas';
  var dispRef=o.platformRef||o.id;
  function receiptPeso(n){n=Number(n)||0;return'&#8369;'+n.toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});}
  function legacyItemLines(text) {
    var out=[],buf='',depth=0;
    String(text||'').split('').forEach(function(ch){
      if(ch==='(') depth++;
      if(ch===')'&&depth>0) depth--;
      if(ch===','&&depth===0){ if(buf.trim()) out.push(buf.trim()); buf=''; }
      else buf+=ch;
    });
    if(buf.trim()) out.push(buf.trim());
    return out;
  }
  var sourceLines = Array.isArray(o.correctedLineItems)&&o.correctedLineItems.length ? o.correctedLineItems : o.lineItems;
  var soldLines = Array.isArray(sourceLines)&&sourceLines.length ? sourceLines.map(function(li){
    var name=String(li.name||li.itemKey||'Item'),size=String(li.size||''),qty=Math.max(1,Number(li.qty)||1),unitTotal=Number(li.unitTotal);
    if(size&&name.toLowerCase().indexOf('('+size.toLowerCase()+')')<0) name+=' ('+size+')';
    return {name:name,qty:qty,total:Number.isFinite(unitTotal)?qty*unitTotal:null};
  }) : legacyItemLines(o.correctedItems||o.items).map(function(text){
    var match=text.match(/\s+x(\d+)\s*$/i);
    return {name:match?text.slice(0,match.index).trim():text,qty:match?Math.max(1,Number(match[1])||1):1,total:null};
  });
  var rows=soldLines.length?soldLines.map(function(line){return'<tr><td>'+escHtml(line.name)+' &times;'+escHtml(line.qty)+'</td><td style="text-align:right;">'+(line.total==null?'':receiptPeso(line.total))+'</td></tr>';}).join(''):'<tr><td colspan="2">No item details recorded</td></tr>';
  /* Tax rendering mirrors Financial.taxSplit on the server: VAT = base - base/(1+rate/100) either way; percentage = base*rate/100 inclusive, base*rate/(100+rate) exclusive (the add-on inflated the charged amount). Tax base matches orderTaxBase (platform gross vs in-store total). Orders charged before a tax regime existed have no o.tax and render exactly as before. */
  var tax=(o.tax&&(o.tax.mode==='vat'||o.tax.mode==='percentage'))?o.tax:null;
  var taxRate=tax?(Number(tax.rate)||0):0,taxBase=0,taxAmount=0,taxExclusive=tax?tax.inclusive===false:false,exemptSales=0;
  if(tax){
    var tch=String(o.channel||'').toLowerCase(),tplat=(tch==='grabfood'||tch==='foodpanda');
    taxBase=Number(tplat?(o.grossPlatform!=null?o.grossPlatform:(o.subtotal!=null?o.subtotal:o.total)):o.total)||0;
    if(tax.mode==='vat'){
      /* Mirrors server orderExemptSales/orderOutputVat exactly (RMC 72-2014): the exempt charged portion carries no output VAT; VAT is extracted only from the taxable remainder, less VAT reversed on refunds. */
      exemptSales=Math.max(0,Math.min(Number(o.vatExemptSales)||0,taxBase));
      if(!(exemptSales>0)&&Array.isArray(o.discountLines)){exemptSales=(o.discountLines||[]).reduce(function(c,d){var ty=String((d&&d.type)||'').toLowerCase();return (ty==='senior'||ty==='pwd'||ty==='athlete')?c+((Number(d.basis)||0)*(1-(Number(d.rate)||0))):c;},0);exemptSales=Math.max(0,Math.min(Math.round(exemptSales*100)/100,taxBase));}
      var vBase=Math.max(0,taxBase-exemptSales),saleVat=Math.round((vBase-vBase/(1+taxRate/100))*100)/100,refundAmt=Math.max(0,Number(o.refundAmount)||0),refundVat=0;
      if(refundAmt>0){var exPart=(exemptSales>0&&taxBase>0)?Math.min(refundAmt,Math.round(refundAmt*exemptSales/taxBase*100)/100):0,rBase=Math.round(Math.max(0,refundAmt-exPart)*100)/100;refundVat=Math.round((rBase-rBase/(1+taxRate/100))*100)/100;}
      taxAmount=Math.max(0,Math.round((saleVat-refundVat)*100)/100);
    } else {
      taxAmount=Math.round((taxExclusive?taxBase*taxRate/(100+taxRate):taxBase*taxRate/100)*100)/100;
    }
  }
  /* Split sales list every saved tender; cash shows the amount applied to the sale, not the notes handed over. References print as last four characters only. */
  var splitPays=(Array.isArray(o.payments)?o.payments:Object.values(o.payments||{})).filter(Boolean),isSplit=splitPays.length>1;
  var splitRows=!isSplit?'':splitPays.map(function(p){
    /* An amended receiving account clears receivingAccountName, so the account inside the saved label is no longer true. */
    var ref=String(p.ref||'').trim(),label=(p.receivingAccountId&&!p.receivingAccountName&&p.paymentMethod)||p.method||p.paymentMethod||'Payment';
    return'<tr><td style="padding-left:10px;">'+escHtml(label)+(ref?'<br>Ref: '+(ref.length>4?'****':'')+escHtml(ref.slice(-4)):'')+'</td><td style="text-align:right;vertical-align:top;">'+receiptPeso(p.amount)+'</td></tr>';
  }).join('');
  var receiptHtml='<!doctype html><html><head><meta charset="UTF-8"/><title>Receipt '+escHtml(dispRef)+'</title><style>*{font-family:monospace;font-size:12px;color:#000;}body{padding:10px;}h2{text-align:center;margin:0 0 2px;}table{width:100%;border-collapse:collapse;}td{padding:2px 0;}hr{border:none;border-top:1px dashed #000;}@media print{button{display:none;}}</style></head><body>'
    +'<h2>Accaza Coffee House</h2><div style="text-align:center;">'+escHtml(addr)+'</div>'
    +(tax&&tax.tin?'<div style="text-align:center;">TIN: '+escHtml(tax.tin)+(tax.branchCode&&tax.branchCode!=='00000'?' / Branch '+escHtml(tax.branchCode):'')+'</div>':'')
    +(tax&&tax.ptu?'<div style="text-align:center;">PTU No.: '+escHtml(tax.ptu)+'</div>':'')
    +(tax?'<div style="text-align:center;font-weight:700;">'+(tax.mode==='vat'?'VAT':'NON-VAT')+'</div>':'')
    +'<hr>'
    +'<div>Order: '+escHtml(dispRef)+'</div>'+(o.invoiceNumber?'<div>Invoice No.: '+escHtml(o.invoiceNumber)+'</div>':'')+(o.completedOrderCorrection?'<div>Corrects original order: '+escHtml(o.originalOrderId)+'</div>':'')+'<div>'+escHtml(o.date||'')+' '+escHtml(o.time||'')+'</div><div>On Duty: '+escHtml(o.onDuty||o.staff||'-')+'</div><div>Customer: '+escHtml(o.name||'Walk-in')+'</div>'
    +'<hr><table>'+rows+'</table><hr>'
    +'<table><tr><td>Subtotal</td><td style="text-align:right;">'+receiptPeso(o.subtotal!=null?o.subtotal:o.total)+'</td></tr>'
    +((o.discountLines&&o.discountLines.length)?o.discountLines.map(function(d){var lbl={senior:'Senior 20%',pwd:'PWD 20%',athlete:'Athlete 20%',promo5:'Promo 5%'}[d.type]||d.type;return'<tr><td>'+escHtml(lbl)+(d.idNumber?' · '+escHtml(d.idNumber):'')+'</td><td style="text-align:right;">-'+receiptPeso(d.value)+'</td></tr>';}).join(''):'')
    +(function(){var sc=(o.discountLines||[]).reduce(function(s,d){return s+(Number(d.value)||0);},0);var man=(Number(o.discount)||0)-sc;return man>0.005?'<tr><td>Discount</td><td style="text-align:right;">-'+receiptPeso(man)+'</td></tr>':'';})()
    +(Number(o.loyaltyDiscount)>0?'<tr><td>Loyalty reward'+(o.loyaltyRewardName?' · '+escHtml(o.loyaltyRewardName):'')+'</td><td style="text-align:right;">-'+receiptPeso(o.loyaltyDiscount)+'</td></tr>':'')
    +(tax&&tax.mode==='vat'?(exemptSales>0?'<tr><td>VAT-EXEMPT (senior/PWD)</td><td style="text-align:right;">'+receiptPeso(exemptSales)+'</td></tr>':'')+'<tr><td>Net of VAT</td><td style="text-align:right;">'+receiptPeso(Math.round((taxBase-exemptSales-taxAmount)*100)/100)+'</td></tr><tr><td>VAT ('+taxRate+'%) '+(taxExclusive?'added':'included')+'</td><td style="text-align:right;">'+receiptPeso(taxAmount)+'</td></tr>':'')
    +(tax&&tax.mode==='percentage'?'<tr><td>Pct. tax ('+taxRate+'%) '+(taxExclusive?'added':'included')+'</td><td style="text-align:right;">'+receiptPeso(taxAmount)+'</td></tr>':'')
    +(tax&&Number(o.total)>=1000?'<tr><td>Buyer TIN (&#8369;1,000+)</td><td style="text-align:right;">________</td></tr>':'')
    +'<tr><td><b>TOTAL</b></td><td style="text-align:right;"><b>'+receiptPeso(o.total)+'</b></td></tr>'
    +'<tr><td>Payment</td><td style="text-align:right;">'+escHtml(o.payment||'-')+'</td></tr>'
    +splitRows
    +(o.completedOrderCorrection?'<tr><td>Original electronic payment</td><td style="text-align:right;">'+receiptPeso(o.originalPaidTotal)+'</td></tr>'+(Number(o.refundAmount)>0?'<tr><td>Cash refund</td><td style="text-align:right;">-'+receiptPeso(o.refundAmount)+'</td></tr>':''):'')
    +(o.preCompletionCashRefund?'<tr><td>Electronic amount received</td><td style="text-align:right;">'+receiptPeso(o.preCompletionCashRefund.paidAmount)+'</td></tr><tr><td>Cash refund</td><td style="text-align:right;">-'+receiptPeso(o.preCompletionCashRefund.amount)+'</td></tr>':'')
    +(o.platformRef?'<tr><td>Net (after comm.)</td><td style="text-align:right;">'+receiptPeso(o.netPlatform||0)+'</td></tr>':'')
    +(o.tendered?'<tr><td>'+(isSplit?'Cash received':'Cash')+'</td><td style="text-align:right;">'+receiptPeso(o.tendered)+'</td></tr><tr><td>Change</td><td style="text-align:right;">'+receiptPeso(o.change)+'</td></tr>':'')
    +(o.tipRounding?'<tr><td>Tip / kept change</td><td style="text-align:right;">'+receiptPeso(o.tipRounding)+'</td></tr>':'')
    +'</table><hr><div style="text-align:center;">Salamat! Please come again.</div>'
    +(tax?'<div style="text-align:center;font-size:9px;margin-top:4px;">'+(tax.mode==='vat'?(taxExclusive?'All prices are exclusive of VAT; VAT is added on top.':'All prices are VAT-inclusive.'):(taxExclusive?'All prices are exclusive of '+taxRate+'% percentage tax (NON-VAT); tax is added on top.':'All prices are inclusive of '+taxRate+'% percentage tax (NON-VAT).'))+'</div>':'<div style="text-align:center;font-size:9px;margin-top:4px;">This is not an official BIR receipt.</div>')
    +(tax?(tax.ptu?'<div style="text-align:center;font-size:9px;margin-top:2px;">This serves as your official invoice under BIR permit-to-use '+escHtml(tax.ptu)+'.</div>':'<div style="text-align:center;font-size:9px;margin-top:2px;">BIR permit-to-use number not yet set; this is not yet an official invoice.</div>'):'')
    +'<div style="text-align:center;margin-top:8px;"><button id="receiptPrint" type="button">Print</button></div></body></html>';
  var win = window.open('', '_blank', 'width=360,height=640');
  if(!win){alert('Allow pop-ups to print the receipt.');return;}
  win.document.write(receiptHtml);
  win.document.close();
  var printButton=win.document.getElementById&&win.document.getElementById('receiptPrint');
  if(printButton)printButton.addEventListener('click',function(){win.print();});
};
