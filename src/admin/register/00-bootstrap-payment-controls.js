(function(){
'use strict';
var staffList={},activeShift=null,shiftsMap={},activityMap={},heldMap={},ordersMap={},discMap={},booksChartMap={},cashAccountsMap={},financialMovementsMap={},toleranceCfg={cashPeso:20,invPct:5},fixedFloatCfg=null,logCollapsed=true,cardShiftId=null,shiftReferenceRequests={},shiftReferenceFailures={};
var ordersReady=false,pettyVouchers={},pettyRepl={},pettySettings={},supplierMap={};
// One reference per document (3 Nov 2026): screens in every module label shifts, cash
// discrepancies, cash payments and journals from the maps this module already holds.
if(window.AccazaRef){AccazaRef.provide('shift',function(){var m=Object.assign({},shiftsMap);if(activeShift&&activeShift.id)m[activeShift.id]=Object.assign({},m[activeShift.id]||{},activeShift);return m;});AccazaRef.provide('discrepancy',function(){return discMap;});AccazaRef.provide('voucher',function(){return pettyVouchers;});AccazaRef.provide('movement',function(){return financialMovementsMap;});}
function A(){return window.__accaza;}
function F(){if(!window.AccazaFormDialog)throw new Error('Form service unavailable. Refresh the portal.');return window.AccazaFormDialog;}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function peso(n){n=Number(n)||0;return '₱'+n.toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});}
// Quantity formatter. The POS bundle has its own copy: each admin bundle is a sealed closure, so a
// helper defined in one is not visible in another (the shift review crashed on num() until 3 Nov 2026).
function num(n){n=Number(n)||0;return (Math.round(n*1000)/1000).toLocaleString('en-PH');}
function uid(p){return p+Date.now().toString(36)+Math.random().toString(36).slice(2,5);}
function shiftReference(value,fallback){return String(value||fallback||'Legacy shift').trim();}
function isTab(n){var el=document.getElementById('tab-'+n);return el&&el.style.display!=='none';}
function paysOf(o){return(o.payments&&o.payments.length)?o.payments:[{method:o.payment||'—',amount:Number(o.total)||0}];}
function completedCorrectionElectronicKindR(o){var pay=paysOf(o);if(pay.length!==1)return'';var row=pay[0]||{},base=String(row.paymentMethod||row.method||'').split(' · ')[0].trim(),account=row.receivingAccountId&&(cashAccountsMap[row.receivingAccountId]||{}),type=String(account&&account.type||'').toLowerCase(),name=String(row.receivingAccountName||(account&&account.name)||'').trim();if(base.toLowerCase()==='bank transfer'||type==='bank')return'bank';if(/gcash|g-cash|maya|paymaya|e-wallet|ewallet|wallet/i.test(base+' '+name)||type==='ewallet')return'ewallet';return'';}
function channelLabel(o){var c=o&&o.channel||'instore';return c==='online'?'Online Orders':c==='grabfood'?'GrabFood':c==='foodpanda'?'FoodPanda':'In-store';}
function directRows(o){return paysOf(o).filter(function(p){var m=String(p&&p.method||'').trim().toLowerCase();return m&&m!=='cash'&&m!=='grabfood'&&m!=='foodpanda';});}
function defaultVerificationPolicy(method){return /gcash|maya/i.test(String(method||''))?'cashier_manager':'manager_only';}
function verificationPolicyForOrder(o){var pm=(window.__posSettings&&window.__posSettings.payMethods)||[],direct=directRows(o);if(!direct.length)return null;if(o.registerId&&o.paymentVerificationPolicy==='manager_only')return 'manager_only';return direct.some(function(p){var base=p.paymentMethod||p.method,row=pm.find(function(m){return String(m&&m.name||'').trim().toLowerCase()===String(base||'').trim().toLowerCase();}),policy=row&&row.verificationPolicy;return (policy==='cashier_manager'||policy==='manager_only'?policy:defaultVerificationPolicy(base))==='manager_only';})?'manager_only':'cashier_manager';}

var tries=0,iv=setInterval(function(){if(window.__accaza){clearInterval(iv);init();}else if(++tries>150)clearInterval(iv);},100);
function init(){
  var a=A();
  a.subscribe('posStaff',function(s){staffList=s.val()||{};if(isTab('ops'))renderOps();if(isTab('possettings'))renderPosSettings();});
  a.subscribe('posEventRegisters',function(s){window.posEventRegisters=s.val()||{};showRegisterBars();if(window.posRegisterId&&window.__pos&&window.__pos.refreshEventMenu)window.__pos.refreshEventMenu();},{scopes:['ops','pos','possettings']});
  a.subscribe(window.posRegisterPath,function(s){activeShift=s.val()||null;window.__posShift=activeShift;eventDrawerReady=true;showRegisterBars();if(window.posRegisterId&&window.__pos&&window.__pos.refreshEventMenu)window.__pos.refreshEventMenu();if(window.__refreshWorkspaceStatus)window.__refreshWorkspaceStatus();if(window.__refreshOverviewCommand)window.__refreshOverviewCommand();if(window.__pos)window.__pos.render();if(isTab('ops'))renderOps();},{critical:true});
  a.subscribe('shifts',function(s){shiftsMap=s.val()||{};if(isTab('ops'))renderOps();});
  a.subscribe('activityLog',function(s){activityMap=s.val()||{};if(isTab('ops'))renderOps();});
  a.subscribe('heldOrders',function(s){heldMap=s.val()||{};if(isTab('ops'))renderOps();});
  a.subscribe('activeOrders',function(s){ordersMap=s.val()||{};ordersReady=true;if(isTab('ops'))renderOps();});
  a.subscribe('discrepancies',function(s){discMap=s.val()||{};updateDiscBadge();if(isTab('discrepancy'))renderDiscrepancies();});
  // Loan principal and interest selectors are derived from the Finance Books
  // chart. Re-render an open Cash Payments form when that asynchronous chart
  // snapshot arrives; otherwise its initially empty selector stays empty.
  a.subscribe('booksChart',function(s){booksChartMap=s.val()||{};if(isTab('petty'))renderPetty();});
  a.subscribe('cfAccounts',function(s){cashAccountsMap=s.val()||{};if(isTab('possettings'))renderPosSettings();});
  a.subscribe('financialMovements',function(s){financialMovementsMap=s.val()||{};});
  a.subscribe('pettyCashVouchers',function(s){pettyVouchers=s.val()||{};if(isTab('petty'))renderPetty();});
  a.subscribe('suppliers',function(s){supplierMap=s.val()||{};window.__accazaSuppliers=supplierMap;if(!window.__supplierLegacyInitRequested&&a.manageSupplier){window.__supplierLegacyInitRequested=true;a.manageSupplier({action:'initialize_legacy'}).catch(function(){window.__supplierLegacyInitRequested=false;});}if(isTab('petty'))renderPetty();});
  a.subscribe('pettyCashReplenishments',function(s){pettyRepl=s.val()||{};if(isTab('petty'))renderPetty();});
  a.subscribe('pettyCashSettings',function(s){pettySettings=s.val()||{};if(isTab('petty'))renderPetty();});
  a.subscribe('posSettings',function(s){var v=s.val()||{};if(v.tolerances)toleranceCfg=Object.assign({cashPeso:20,invPct:5},v.tolerances);fixedFloatCfg=(v.fixedFloat!=null?(Number(v.fixedFloat)||0):null);if(isTab('ops'))renderOps();});
}
// shared hooks used by the POS script
// ref stays the stable link; refLabel is the business reference people read (shift events log the shift reference).
window.__posLog=function(action,ref,detail){var a=A();var id=uid('log_');/* Audit SEC-04: the log is append-only and every entry carries the signed-in login. */var entry={ts:{'.sv':'timestamp'},clientTs:Date.now(),action:String(action||'').slice(0,80),ref:String(ref||'').slice(0,200),detail:String(detail||'').slice(0,500),staff:(activeShift&&activeShift.staff)||'—',byUid:(a.currentUser&&a.currentUser.uid)||''};var shift=ref&&((activeShift&&activeShift.id===ref)?activeShift:shiftsMap[ref]),label=shift?String(shift.shiftReference||'').trim().slice(0,120):'';if(label)entry.refLabel=label;a.set(a.ref(a.db,'activityLog/'+id),entry).catch(function(){});};
window.__posVoid=function(oid){voidSale(oid);};window.__posRefund=function(oid){refundSale(oid);};
// The Orders screen loads this module on the first tap, so its buttons wait for the live data a void,
// refund or payment check depends on. Rejects instead of doing nothing.
window.__posPrepareAction=async function(oid){
  var a=A(),end=Date.now()+15000;
  while(!ordersReady||!eventDrawerReady){if(Date.now()>end)throw new Error('Live orders and shift did not load.');await new Promise(function(done){setTimeout(done,100);});a=A();}
  if(!window.__posSettings)window.__posSettings=(await a.get(a.ref(a.db,'posSettings'))).val()||{};
  if(!ordersMap[oid])throw new Error('Order '+oid+' is no longer in the live order list. Open Sales History to check it.');
};
async function verifyPayment(oid){
  var order=ordersMap[oid],a=A();
  if(!order||order.paymentStatus!=='pending'){alert('This sale is not pending payment verification.');return;}
  if(verificationPolicyForOrder(order)!=='manager_only')return validatePayment(oid);
  // Manager check: send the same recorded account, amount and reference the Shift & Register list sends.
  var rows=directRows(order),row=rows[0]||{},amount=paymentReviewAmount(order);
  try{if(!row.receivingAccountId&&!Object.keys(cashAccountsMap).length)cashAccountsMap=(await a.get(a.ref(a.db,'cfAccounts'))).val()||{};}catch(e){alert('Could not load receiving accounts: '+((e&&e.message)||e));return;}
  var account=rows.length===1?payVerifyMappedAccount(row):'';
  if(!account)return validatePayment(oid,true);
  if(!confirm('Verify '+peso(amount)+' for '+oid+'?\n\nMethod: '+row.method+'\nReference: '+(row.ref||'none')+'\nReceived into: '+((cashAccountsMap[account]||{}).name||row.receivingAccountName||account)))return;
  return validatePayment(oid,false,{accountId:account,amount:amount,method:row.method||'',reference:row.ref||''});
}
function paymentReviewAmount(o){return directRows(o||{}).reduce(function(sum,row){return sum+(Number(row.amount)||0);},0);}
function validatePayment(oid,amend,expected){return payVerifyRun(oid,null,function(){if(typeof renderOps==='function')renderOps();},amend,expected);}
window.__posVerify=function(oid){return verifyPayment(oid);};
window.__accazaRegisterModule('register',function(name){ if(name==='ops')renderOps(); if(name==='possettings'){renderPosSettings();} if(name==='companyinfo'){renderCompanyInfo();} if(name==='taxcompliance'){renderTaxCompliance();} if(name==='discrepancy')renderDiscrepancies(); if(name==='petty')renderPetty(); });

function staffArr(){return Object.keys(staffList).map(function(k){return Object.assign({id:k},staffList[k]);}).sort(function(a,b){return(a.name||'').localeCompare(b.name||'');});}
