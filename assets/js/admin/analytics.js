import{reconcileInventoryBooks,journalBasisThrough,canPostOpeningBalance,canPostReconciliationAdjustment}from'./inventory-books-reconciliation.mjs?v=547';
import{printDailyReport,exportDailyXlsx}from'./daily-report-output.mjs?v=646';
import{createPayoutAudit}from'./payout-audit.mjs?v=725';
import{openPlatformItemPicker}from'./platform-item-picker.mjs?v=799';
import{exportPnlCsv}from'./pnl-export.mjs?v=725';
import{createOperatingYearWeekly}from'./weekly-sales.mjs?v=802';
(function(){
'use strict';
var ordersMap={},archMap={},reviewsMap={},feedbacksMap={},custMap={},invMap={},recMap={},expMap={},expCatMap={},expItems={},monthlyExp={},adjMap={},usageMap={},payoutsMap={},varAcctMap={},receiptsMap={},posSettingsMap={},inventoryBooksJournal={},payoutCashAccounts={},payoutBooksChart={};
var inventoryBooksLoaded=false,inventoryBooksJournalLoaded=false,inventoryBooksMonthlyLoaded=false,inventoryBooksMonthly={},inventoryBooksPastMonth={key:'',rows:null};
var financialCloseState={},financialCloseLoading={};
var svFrom=null,svTo=null,svExpand=null;
var azRange='month', azFrom=null, azTo=null, pnlMonth=null, analyticsHistoryLoading=false;
var compactAnalytics={key:'',loading:false,error:'',current:null,previous:null,ytd:null,analyticsReady:false,request:0};
var poChannel='grabfood', poFrom=null, poTo=null, poAuditSearch='', poAppliedRange='', poQueue={live:{},archived:{},loading:false,error:'',complete:false,request:0};
var PO_CHANNELS=[{k:'grabfood',lbl:'GrabFood'},{k:'foodpanda',lbl:'FoodPanda'}];
var DEFAULT_VAR_ACCOUNTS=[
  {id:'va_ads',name:'Platform ads / marketing',type:'expense',order:1},
  {id:'va_marketing_success',name:'Grab marketing success fee',type:'expense',order:2},
  {id:'va_promo',name:'Other promo co-funding',type:'expense',order:3},
  {id:'va_fees',name:'Payment / processing fees',type:'expense',order:4},
  {id:'va_penalty',name:'Penalties / adjustments',type:'expense',order:5},
  {id:'va_refund',name:'Grab refund / cancellation deduction',type:'expense',order:6},
  {id:'va_refund_recovery',name:'Grab refund recovery / reversal',type:'revenue',order:7},
  {id:'va_incentive',name:'Incentives / rebates',type:'revenue',order:8}
];
function varAccounts(){var keys=Object.keys(varAcctMap);var list=keys.length?keys.map(function(k){return Object.assign({id:k},varAcctMap[k]);}):DEFAULT_VAR_ACCOUNTS.slice();return list.sort(function(a,b){return (a.order||0)-(b.order||0);});}
function A(){return window.__accaza;}
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function peso(n){n=Number(n)||0;return '₱'+n.toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});}
function peso0(n){n=Number(n)||0;return '₱'+Math.round(n).toLocaleString('en-PH');}
function pct(n){return (n>=0?'+':'')+(Math.round(n*10)/10)+'%';}
function uid(p){return p+Date.now().toString(36)+Math.random().toString(36).slice(2,6);}
function isTab(n){var el=document.getElementById('tab-'+n);return el&&el.style.display!=='none';}
var operatingYearWeekly=createOperatingYearWeekly({businessDate:function(ts){return businessDate(ts);},read:function(payload){return A().readHistoricalSalesRollup(payload);},summarize:function(months,period){return A().summarizeHistoricalSales(months,period);},addLive:function(summary,orders,period,sales){return A().addLiveSales(summary,orders,period,sales);},liveOrders:function(){return Object.values(ordersMap);},salesAuthority:function(){return window.AccazaSales;},esc:esc,fmt:fmtD,peso:peso0,changed:function(){if(isTab('analytics'))renderAnalytics();}});

var tries=0,iv=setInterval(function(){if(window.__accaza){clearInterval(iv);init();}else if(++tries>150)clearInterval(iv);},100);
/* Orders + archivedOrders feed every finance tab below — re-render whichever is
   open so loading older history (or live sales) refreshes the visible figures,
   not just Analytics. Fixes the Payout receivable staying stale after "Load older". */
function rerenderOrderTabs(){
  if(isTab('analytics'))renderAnalytics();
  if(isTab('payouts'))renderPayouts();
  if(isTab('stockvalue'))renderStockValue();
  if(isTab('dailyreport'))renderDailyReport();
}
function init(){
  var a=A();
  a.subscribe('orders',function(s){ordersMap=s.val()||{};rerenderOrderTabs();});
  a.subscribe('archivedOrders',function(s){archMap=s.val()||{};rerenderOrderTabs();});
  a.subscribe('reviews',function(s){reviewsMap=s.val()||{};if(isTab('analytics'))renderAnalytics();});
  a.subscribe('feedbacks',function(s){feedbacksMap=s.val()||{};});
  a.subscribe('appCustomers',function(s){custMap=s.val()||{};if(isTab('analytics'))renderAnalytics();});
  a.subscribe('recipes',function(s){recMap=s.val()||{};});
  a.subscribe('expenseItems',function(s){expItems=s.val()||{};if(isTab('pnl'))renderPnl();});
  a.subscribe('monthlyExpenses',function(s){monthlyExp=s.val()||{};if(isTab('pnl'))renderPnl();});
  a.subscribe('inventoryAdjustments',function(s){adjMap=s.val()||{};if(isTab('pnl'))renderPnl();if(isTab('stockvalue'))renderStockValue();});
  a.subscribe('internalUsage',function(s){usageMap=s.val()||{};if(isTab('pnl'))renderPnl();if(isTab('stockvalue'))renderStockValue();});
  a.subscribe('stockReceipts',function(s){receiptsMap=s.val()||{};if(isTab('stockvalue'))renderStockValue();});
  a.subscribe('inventory',function(s){invMap=s.val()||{};if(isTab('stockvalue'))renderStockValue();});
  // Stock Value: prior months from books/monthlyNet, current month live (hub-bounded).
  a.subscribe('books/journal',function(s){inventoryBooksJournal=s.val()||{};inventoryBooksJournalLoaded=true;inventoryBooksLoaded=inventoryBooksJournalLoaded&&inventoryBooksMonthlyLoaded;if(isTab('stockvalue'))renderStockValue();});
  a.subscribe('books/monthlyNet',function(s){inventoryBooksMonthly=s.val()||{};inventoryBooksMonthlyLoaded=true;inventoryBooksLoaded=inventoryBooksJournalLoaded&&inventoryBooksMonthlyLoaded;if(isTab('stockvalue'))renderStockValue();});
  a.subscribe('posSettings',function(s){posSettingsMap=s.val()||{};if(isTab('pnl'))renderPnl();});
  a.subscribe('platformPayouts',function(s){payoutsMap=s.val()||{};if(isTab('payouts'))renderPayouts();if(isTab('pnl'))renderPnl();if(isTab('analytics'))renderAnalytics();});
  a.subscribe('cfAccounts',function(s){payoutCashAccounts=s.val()||{};if(isTab('payouts'))renderPayouts();});
  a.subscribe('booksChart',function(s){payoutBooksChart=s.val()||{};if(isTab('payouts'))renderPayouts();});
  a.subscribe('platformVarAccounts',function(s){varAcctMap=s.val()||{};if(isTab('payouts'))renderPayouts();if(isTab('pnl'))renderPnl();});
}
// extend the POS tab switcher to also render our tabs
window.__accazaRegisterModule('analytics',function(name){ if(name==='analytics')renderAnalytics(); if(name==='payouts'){renderPayouts();loadPayoutQueue(false);} if(name==='stockvalue')renderStockValue(); if(name==='dailyreport')renderDailyReport(); });
window.addEventListener('accaza-historical-sales-change',function(){compactAnalytics={key:'',loading:false,error:'',current:null,previous:null,request:compactAnalytics.request+1};operatingYearWeekly.reset();if(isTab('analytics'))renderAnalytics();});

// Reporting is read-only: missing historical dates use the shared sales authority fallback.

/* ---------- sales model ---------- */
function isSale(o){return window.AccazaSales.qualifies(o);}
function allOrders(){var out={};[ordersMap,archMap].forEach(function(m){Object.keys(m).forEach(function(k){var o=m[k];if(o)out[String(o.id||k)]=o;});});return Object.values(out);}
function itemCost(li){var rec=recMap[li.itemKey];if(!rec)return null;var mult=(rec.sizeMult&&rec.sizeMult[li.size]!=null)?rec.sizeMult[li.size]:1,labels=li.optLabels||[],_it=((A()&&A().menuItemsMap)||{})[li.itemKey]||{key:li.itemKey},groups=(A()&&A().optionGroupsMap)||{},c=0;(rec.base||[]).forEach(function(b){var ing=invMap[b.ing];if(!ing||!window.AccazaCosting.rowMatchesSelections(_it,b,labels,groups))return;var per=b['qty'+(li.size||'M')],q=(per!=null&&per!=='')?(Number(per)||0):(Number(b.qty)||0)*mult;c+=q*(Number(ing.cost)||0);});var getChoiceIngs=window.__accazaChoiceIngs;labels.forEach(function(lb){(getChoiceIngs?getChoiceIngs(_it,rec,lb,li.size):[]).forEach(function(r){var ing=invMap[r.ing];if(ing)c+=(Number(r.qty)||0)*(Number(ing.cost)||0);});});return c*(Number(li.qty)||1);}
function orderCOGS(o){var corrected=o.correctedCogsSnapshot!=null,_x=Number(corrected?o.correctedExtraCost:o.extraCost)||0,lines=o.correctedLineItems||o.lineItems;
  if(corrected||o.cogsSnapshot!=null)return{cost:((Number(corrected?o.correctedCogsSnapshot:o.cogsSnapshot)||0)+(Number(o.costCorrectionTotal)||0)+_x)*(window.AccazaSales.recognizedShare?window.AccazaSales.recognizedShare(o):1),covered:o.cogsCovered!==false||(!!o.costCorrections&&!o.costPendingLines)};
  if(!lines)return{cost:_x,covered:false};var cost=0,any=false,all=true;lines.forEach(function(li){var c=itemCost(li);if(c==null)all=false;else{cost+=c;any=true;}});return{cost:cost+_x,covered:any&&all};}
function saleFields(o){var v=window.AccazaSales.amounts(o);return{ts:window.AccazaSales.stamp(o),gross:v.gross,discount:v.discount,refund:v.refund,net:v.net,payment:o.payment||'—',type:o.type||'—',lineItems:o.correctedLineItems||o.lineItems||null,phone:(o.phone||'').replace(/[^0-9]/g,''),name:o.name||'Walk-in',o:o};}
function salesBetween(from,to){return allOrders().filter(isSale).map(saleFields).filter(function(s){return s.ts>=from&&s.ts<to;});}
// Day and month boundaries are Manila midnights (Asia/Manila, UTC+8, no daylight saving), whatever
// time zone the viewing device uses (Sep 2026: the owner reviews reports from Port Moresby, UTC+10).
function dayStart(d){var key=/^\d{4}-\d{2}-\d{2}$/.test(String(d))?String(d):businessDate(d instanceof Date?d.getTime():d);return Date.parse(key+'T00:00:00+08:00');}
function addDays(ts,n){return Number(ts)+Number(n)*86400000;}
function localDateValue(v){return /^\d{4}-\d{2}-\d{2}$/.test(String(v||''))?Date.parse(String(v)+'T00:00:00+08:00'):NaN;}
function monthStartAt(ts){return Date.parse(businessDate(ts).slice(0,7)+'-01T00:00:00+08:00');}
function rangeBounds(){
  if(azFrom!=null&&azTo!=null)return[azFrom,azTo+1];
  var now=Date.now(),today=dayStart(now),end=addDays(today,1);if(azRange==='today')return[today,end];if(azRange==='7d')return[addDays(today,-6),end];if(azRange==='30d')return[addDays(today,-29),end];if(azRange==='month')return[monthStartAt(now),end];return[monthStartAt(now),end];
}
function businessDate(ts){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Number(ts)||0));}
function dateKeys(from,to){var out=[],d=new Date(Date.parse(businessDate(from)+'T00:00:00Z')),last=businessDate(to-1);while(d.toISOString().slice(0,10)<=last){out.push(d.toISOString().slice(0,10));d.setUTCDate(d.getUTCDate()+1);}return out;}
function fmtD(value){var key=/^\d{4}-\d{2}-\d{2}$/.test(String(value||''))?String(value):businessDate(value);return new Date(key+'T12:00:00+08:00').toLocaleDateString('en-PH',{month:'short',day:'numeric'});}
function azRangeLabel(from,to){var nm={today:'Today','7d':'Last 7 days','30d':'Last 30 days',month:'This month',all:'All time',custom:'Custom range'};return (nm[azRange]||azRange)+' · '+fmtD(from)+' – '+fmtD(to-86400000);}
function sharedPeriod(v){
  v=v||(window.AccazaAdminPeriods&&window.AccazaAdminPeriods.get&&window.AccazaAdminPeriods.get('sales'));if(!v)return;
  azRange='custom';
  azFrom=Number(v.startAt)||null;
  azTo=Number(v.endAt)||null;
}
async function ensureAnalyticsHistory(){
  // The hub loads the selected period plus the equally sized comparison period.
  // No creation-date pagination or full-history scan is needed here.
  var hub=A()&&A().hub;
  analyticsHistoryLoading=!!(hub&&['orders','archivedOrders'].some(function(path){var status=hub.historyStatus(path);return status.loading||status.error;}));
}
function compactMonth(timestamp){var d=new Date(Number(timestamp)+8*3600000);return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0');}
function currentAnalyticsMonth(){return businessDate(Date.now()).slice(0,7);}
function isCurrentMonthToDate(period){var today=businessDate(Date.now()),month=today.slice(0,7);return businessDate(period.startAt)===month+'-01'&&businessDate(period.endAt)===today;}
function refreshCompactAnalytics(){if(!compactAnalytics.months)return;compactAnalytics.current=A().addLiveSales(A().summarizeHistoricalSales(compactAnalytics.months,compactAnalytics.currentPeriod),Object.values(ordersMap),compactAnalytics.currentPeriod,window.AccazaSales);compactAnalytics.previous=A().summarizeHistoricalSales(compactAnalytics.months,compactAnalytics.previousPeriod);if(isCurrentMonthToDate(compactAnalytics.currentPeriod)){var startAt=Date.parse(currentAnalyticsMonth().slice(0,4)+'-01-01T00:00:00+08:00'),ytdPeriod={startAt:startAt,endAt:compactAnalytics.currentPeriod.endAt};compactAnalytics.ytd=A().addLiveSales(A().summarizeHistoricalSales(compactAnalytics.months,ytdPeriod),Object.values(ordersMap),ytdPeriod,window.AccazaSales);}else compactAnalytics.ytd=null;}
function loadCompactAnalytics(from,to){var span=to-from,key=from+':'+to;if(compactAnalytics.key===key&&(compactAnalytics.loading||compactAnalytics.current||compactAnalytics.error))return;var currentPeriod={startAt:from,endAt:to-1},previousPeriod={startAt:from-span,endAt:from-1},currentMtd=isCurrentMonthToDate(currentPeriod),readFrom=currentMtd?operatingYearWeekly.from():compactMonth(previousPeriod.startAt);compactAnalytics={key:key,loading:true,error:'',current:null,previous:null,ytd:null,analyticsReady:false,coverageComplete:false,missingMonths:[],months:null,currentPeriod:currentPeriod,previousPeriod:previousPeriod,schemaVersion:0,request:compactAnalytics.request+1};var request=compactAnalytics.request;A().readHistoricalSalesRollup({from:readFrom,to:compactMonth(currentPeriod.endAt),includeCashierRoster:currentMtd}).then(function(result){if(request!==compactAnalytics.request)return;if(!result||result.ready!==true||Number(result.schemaVersion)<2)throw new Error('Historical report summaries need one controlled maintenance run.');compactAnalytics.months=result.months||{};compactAnalytics.cashierRoster=result.cashierRoster||[];compactAnalytics.cashierHistoryReady=result.cashierHistoryReady;compactAnalytics.schemaVersion=Number(result.schemaVersion)||2;compactAnalytics.analyticsReady=result.analyticsReady===true;compactAnalytics.coverageComplete=result.coverageComplete===true;compactAnalytics.missingMonths=Array.isArray(result.missingMonths)?result.missingMonths:[];refreshCompactAnalytics();if(currentMtd)operatingYearWeekly.accept(result);}).catch(function(error){if(request===compactAnalytics.request)compactAnalytics.error=String(error&&error.message||error);}).finally(function(){if(request===compactAnalytics.request){compactAnalytics.loading=false;if(isTab('analytics'))renderAnalytics();}});}
function compactDrinkItems(summary){var menu=(A()&&A().menuItemsMap)||{},types=(window.__posSettings&&window.__posSettings.catType)||{},items={};Object.keys((summary&&summary.items)||{}).forEach(function(key){var row=summary.items[key]||{},line={itemKey:key,name:row.name||key,categoryId:row.categoryId||''};if(!window.AccazaSales.isDrinkLine(line,{menuItems:menu,catType:types}))return;var itemKey=window.AccazaSales.drinkKey(line)||key,name=window.AccazaSales.drinkLabel(line,menu)||row.name||key,item=items[itemKey]||(items[itemKey]={itemKey:itemKey,name:name,units:0,net:0});item.name=name;item.units+=Number(row.units)||0;item.net+=Number(row.net)||0;});return Object.values(items).sort(function(a,b){return b.net-a.net||b.units-a.units||a.name.localeCompare(b.name);});}
function compactWeekKey(day){var d=new Date(day+'T12:00:00+08:00'),shift=(d.getUTCDay()+6)%7;d.setUTCDate(d.getUTCDate()-shift);return d.toISOString().slice(0,10);}
function renderCompactAnalyticsV5(current,previous){var root=document.getElementById('analyticsRoot');if(!root)return;var days=Object.keys(current.days||{}).sort(),hours=current.hours||{},weekdays=current.weekdays||{},ytd=compactAnalytics.ytd||null,maxDay=Math.max.apply(null,days.map(function(day){return Number(current.days[day].net)||0;}).concat([1])),trend=previous.net>0?(current.net-previous.net)/previous.net*100:(current.net>0?100:0),aov=current.orders?current.net/current.orders:0,dowN=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
var comparisonReady=!!(ytd&&compactAnalytics.analyticsReady&&compactAnalytics.coverageComplete),missing=compactAnalytics.missingMonths||[],comparisonNote=!ytd?'<p class="az-note">Select the current month through today to compare MTD and YTD.</p>':missing.length?'<p class="az-note az-summary-hold"><b>YTD withheld:</b> '+esc(missing.join(', '))+' is not yet reconciled to the historical source records.</p>':'<p class="az-note">MTD/YTD detail is hidden until the date-level reporting summary is rebuilt. This prevents partial or duplicated totals.</p>',cashierHtml=comparisonNote,peakHtml=comparisonNote,weekdayHtml=comparisonNote,drinksHtml=comparisonNote;
if(comparisonReady){cashierHtml='<div class="az-cashier-pies">'+cashierPie('MTD · '+businessDate(compactAnalytics.currentPeriod.endAt).slice(0,7),current)+cashierPie('YTD · '+businessDate(compactAnalytics.currentPeriod.endAt).slice(0,4),ytd)+'</div>'+(compactAnalytics.cashierHistoryReady===false?'<p class="az-note">Archived sales may still be grouped under Maria until the cashier history is rebuilt.</p>':'');var hourKeys=Object.keys(Object.assign({},hours,ytd.hours||{})).sort(function(a,b){return Number(a)-Number(b);}),peakRows=hourKeys.map(function(hour){var h=Number(hour);return{label:(h%12||12)+(h<12?'am':'pm'),mtd:Number(hours[hour]&&hours[hour].net)||0,ytd:Number(ytd.hours&&ytd.hours[hour]&&ytd.hours[hour].net)||0};});peakHtml=peakRows.length?peakHourChart(peakRows):'<p class="az-note">No completed peak-hour sales in this period.</p>';var weekdayRows=[0,1,2,3,4,5,6].map(function(day){return{label:dowN[day],mtd:Number(weekdays[day]&&weekdays[day].net)||0,ytd:Number(ytd.weekdays&&ytd.weekdays[day]&&ytd.weekdays[day].net)||0,day:day};});weekdayHtml=weekdayLineChart(weekdayRows);var drinkRows=compactDrinkItems(ytd).slice(0,12);drinksHtml=drinkRows.length?topDrinkGrid(drinkRows):'<p class="az-note">No completed drink sales in this period.</p>';}
var weeklyHtml=operatingYearWeekly.html();
root.innerHTML='<div class="pz-h">📊 Sales Analytics</div><div class="az-note">Quota-safe historical summaries for the selected period.</div><div class="az-kpis">'+kpi('Net sales',peso(current.net),trend)+kpi('Transactions',String(current.orders))+kpi('Average sale',peso(aov))+'</div>'+operatingYearWeekly.monthlyHtml(compactAnalytics.currentPeriod)+'<div class="az-sec">Daily net sales</div><div class="pz-card">'+(days.length?days.map(function(day){return bar(fmtD(day),Number(current.days[day].net)||0,maxDay,peso0(current.days[day].net));}).join(''):'<p class="az-note">No completed sales in this period.</p>')+'</div><div class="az-sec">Sales by cashier</div><div class="pz-card az-cashier-card">'+cashierHtml+'</div><div class="az-sec">Weekly sales · operating year</div><div class="pz-card az-week-card">'+weeklyHtml+'</div><div class="az-sec">Top 12 drinks · YTD</div><div class="pz-card az-drinks-card">'+drinksHtml+'</div><div class="az-sec">Peak hours</div><div class="pz-card az-peak-card">'+peakHtml+'</div><div class="az-sec">Sales by day of week</div><div class="pz-card az-weekday-card">'+weekdayHtml+'</div>';}
function bar(label,val,max,disp,fillClass){var w=max>0?Math.max(2,Math.round(val/max*100)):0;return '<div class="az-bar-row"><div class="az-bar-lbl">'+esc(label)+'</div><div class="az-bar-track"><div class="az-bar-fill '+(fillClass||'')+'" style="width:'+w+'%;"></div></div><div class="az-bar-val">'+(disp!=null?disp:val)+'</div></div>';}
function cashierPie(label,summary){
  var rows=Object.values(A().reconcileCashierSales(summary,compactAnalytics.cashierRoster));
  var colors=new Map([['maria','#55785b'],['rya','#b58e50'],['alex','#7c6b9d'],['louize','#4e7890']]);
  var total=Math.max(0,Number(summary.net)||0),cursor=0,stops=[];
  rows.sort(function(a,b){return a.name.localeCompare(b.name,'en-PH');});
  rows.forEach(function(row){
    var key=row.name.toLowerCase(),hash=0;
    for(var i=0;i<row.key.length;i++)hash=(Math.imul(hash,31)+row.key.charCodeAt(i))>>>0;
    row.color=colors.get(key)||'hsl('+(hash%360)+' 42% 42%)';
    if(total>0&&row.net>0){
      var next=Math.min(100,cursor+row.net/total*100);
      stops.push(row.color+' '+cursor.toFixed(4)+'% '+next.toFixed(4)+'%');
      cursor=next;
    }
  });
  var pie=stops.length?'conic-gradient('+stops.join(',')+')':'var(--cr)';
  return '<div class="az-cashier-pie-panel"><div class="az-cashier-pie" style="--cashier-pie:'+pie+'"><div><b>'+peso0(total)+'</b><span>Total</span></div></div><div class="az-cashier-detail"><h3>'+esc(label)+'</h3>'+rows.map(function(row){
    var share=total>0?row.net/total*100:0;
    return '<div class="az-cashier-legend"><i style="--cashier-color:'+row.color+'"></i><span>'+esc(row.name)+'</span><b>'+peso0(row.net)+'<small>'+share.toFixed(1)+'%</small></b></div>';
  }).join('')+'</div></div>';
}
function topDrinkGrid(rows){var max=Math.max.apply(null,rows.map(function(row){return Number(row.net)||0;}).concat([1])),half=Math.ceil(rows.length/2),ordered=[];for(var i=0;i<half;i++){if(rows[i])ordered.push({row:rows[i],rank:i+1});if(rows[i+half])ordered.push({row:rows[i+half],rank:i+half+1});}return '<div class="az-drink-grid">'+ordered.map(function(entry){var row=entry.row,width=Math.max(2,Math.round((Number(row.net)||0)/max*100));return '<div class="az-drink-row"><span class="az-drink-rank">'+String(entry.rank).padStart(2,'0')+'</span><span class="az-drink-name">'+esc(row.name)+'</span><span class="az-drink-track"><i style="width:'+width+'%"></i></span><span class="az-drink-units">'+Number(row.units||0)+' cups</span><b>'+peso0(row.net)+'</b></div>';}).join('')+'</div>';}
function peakHourChart(rows){var max=Math.max.apply(null,rows.map(function(row){return Math.max(row.mtd,row.ytd);}).concat([1]));return '<div class="az-chart-key"><span class="az-key-mtd">MTD</span><span class="az-key-ytd">YTD</span></div><div class="az-peak-hours">'+rows.map(function(row){var mtd=Math.max(0,Math.round(row.mtd/max*100)),ytd=Math.max(0,Math.round(row.ytd/max*100));return '<div class="az-peak-row"><span>'+esc(row.label)+'</span><div><i><b class="az-peak-mtd" style="width:'+mtd+'%"></b></i><i><b class="az-peak-ytd" style="width:'+ytd+'%"></b></i></div><em>'+peso0(row.mtd)+'<br>'+peso0(row.ytd)+'</em></div>';}).join('')+'</div>';}
function weekdayLineChart(rows){var max=Math.max.apply(null,rows.map(function(row){return Math.max(row.mtd,row.ytd);}).concat([1])),top=Math.max(1000,Math.ceil(max/10000)*10000),left=72,right=828,topY=24,bottom=194,step=(right-left)/6,y=function(value){return bottom-(Math.max(0,Number(value)||0)/top)*(bottom-topY);},points=function(key){return rows.map(function(row,index){return(left+index*step).toFixed(1)+','+y(row[key]).toFixed(1);}).join(' ');},grid=[0,.25,.5,.75,1].map(function(part){var gy=y(top*part);return '<line x1="'+left+'" y1="'+gy+'" x2="'+right+'" y2="'+gy+'"></line><text x="'+(left-10)+'" y="'+(gy+4)+'" text-anchor="end">'+peso0(top*part)+'</text>';}).join(''),labels=rows.map(function(row,index){var x=left+index*step;return '<text x="'+x+'" y="220" text-anchor="middle">'+esc(row.label)+'</text><circle class="az-weekday-ytd-point" cx="'+x+'" cy="'+y(row.ytd)+'" r="4"></circle><circle class="az-weekday-mtd-point" cx="'+x+'" cy="'+y(row.mtd)+'" r="4"></circle>';}).join('');return '<div class="az-chart-key"><span class="az-key-mtd">MTD trend</span><span class="az-key-ytd">YTD trend</span></div><svg class="az-weekday-chart" viewBox="0 0 900 250" role="img" aria-label="MTD and YTD net sales trend from Sunday through Saturday"><g class="az-weekday-grid">'+grid+'</g><polyline class="az-weekday-ytd-line" points="'+points('ytd')+'"></polyline><polyline class="az-weekday-mtd-line" points="'+points('mtd')+'"></polyline><g class="az-weekday-axis">'+labels+'<text x="450" y="245" text-anchor="middle">Day of week</text><text transform="translate(16 112) rotate(-90)" text-anchor="middle">Net sales</text></g></svg>';}
function kpi(label,val,delta){var d='';if(delta!=null&&isFinite(delta))d='<div class="d '+(delta>0?'az-up':delta<0?'az-down':'az-flat')+'">'+pct(delta)+' vs prev</div>';return '<div class="az-kpi"><div class="v">'+val+'</div><div class="l">'+esc(label)+'</div>'+d+'</div>';}

/* ══════════ ANALYTICS ══════════ */
function renderAnalytics(){
  var root=document.getElementById('analyticsRoot'); if(!root)return;
  if(window.AccazaAdminPeriods)window.AccazaAdminPeriods.bind({scope:'sales',fromId:'analyticsPeriodFrom',toId:'analyticsPeriodTo',monthId:'analyticsPeriodMonth',applyId:'analyticsPeriodApply',labelId:'analyticsPeriodLabel'});
  sharedPeriod();
  if(compactAnalytics.months)refreshCompactAnalytics();
  operatingYearWeekly.refresh();
  var compactBounds=rangeBounds(),compactFrom=compactBounds[0],compactTo=compactBounds[1],compactPeriod={startAt:compactFrom,endAt:compactTo-1};loadCompactAnalytics(compactFrom,compactTo);
  if(!isCurrentMonthToDate(compactPeriod)||!compactAnalytics.loading)operatingYearWeekly.ensure();
  if(compactAnalytics.loading){root.innerHTML='<div class="az-note">Loading compact historical sales summary…</div>';return;}
  if(compactAnalytics.current){renderCompactAnalyticsV5(compactAnalytics.current,compactAnalytics.previous||{orders:0,net:0,cogs:0,days:{},payments:{},channels:{},items:{}});return;}
  if(compactAnalytics.error){root.innerHTML='<div class="az-note">Analytics summary unavailable: '+esc(compactAnalytics.error)+' Press Apply to retry.</div>';return;}
  try{ ensureAnalyticsHistory();if(analyticsHistoryLoading){root.innerHTML='<div class="az-note">Loading the selected sales period and comparison period… If loading fails, press Apply to retry.</div>';return;}renderAnalyticsBody(); }
  catch(err){ console.error('renderAnalytics error',err);
    root.innerHTML='<div class="pz-h">📊 Analytics</div><div style="background:#fde8e8;border:1px solid #f5b5b5;border-radius:8px;padding:1rem;color:#a11;font-size:0.85rem;">Analytics couldn’t finish building the shared-period report: <b>'+esc(String((err&&err.message)||err))+'</b>.</div>'; }
}
window.addEventListener('accaza-admin-period',function(e){if(!e.detail||e.detail.scope!=='sales')return;operatingYearWeekly.retry();compactAnalytics={key:'',loading:false,error:'',current:null,previous:null,ytd:null,analyticsReady:false,coverageComplete:false,missingMonths:[],request:compactAnalytics.request};var root=document.getElementById('analyticsRoot');if(root&&root.offsetParent!==null)renderAnalytics();});
function renderAnalyticsBody(){
  var root=document.getElementById('analyticsRoot');if(!root)return;
  var b=rangeBounds(),from=b[0],to=b[1];var span=to-from;
  var cur=salesBetween(from,to), prev=salesBetween(from-span,from);
  var net=cur.reduce(function(s,x){return s+x.net;},0), gross=cur.reduce(function(s,x){return s+x.gross;},0);
  var pnet=prev.reduce(function(s,x){return s+x.net;},0);
  var tx=cur.length, days=Math.max(1,Math.round(span/86400000));
  var aov=tx?net/tx:0;
  var cogsAll=cur.reduce(function(s,x){return s+(x.lineItems?orderCOGS(x.o).cost:0);},0);
  var margin=net>0?(net-cogsAll)/net*100:0;
  var trend=pnet>0?(net-pnet)/pnet*100:(net>0?100:0);
  // daily series
  var byDay={};cur.forEach(function(x){var k=businessDate(x.ts);byDay[k]=(byDay[k]||0)+x.net;});
  // All-time reporting lists only days that actually had sales. Rendering every
  // empty calendar day would create a long misleading zero-sales report.
  var dayKeys=azRange==='all'?Object.keys(byDay).sort():dateKeys(from,to);
  var maxDay=Math.max.apply(null,dayKeys.map(function(k){return byDay[k]||0;}).concat([1]));
  var hi=null,lo=null;dayKeys.forEach(function(k){var v=byDay[k]||0;if(hi===null||v>byDay[hi])hi=k;if(lo===null||v<byDay[lo])lo=k;});
  // hour
  var byHour={};cur.forEach(function(x){var h=new Date(x.ts+8*3600000).getUTCHours();byHour[h]=(byHour[h]||0)+x.net;});
  var maxHour=Math.max.apply(null,Object.keys(byHour).map(function(h){return byHour[h];}).concat([1]));
  // dow
  var dowN=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'],byDow={};cur.forEach(function(x){var d=new Date(x.ts+8*3600000).getUTCDay();byDow[d]=(byDow[d]||0)+x.net;});
  var maxDow=Math.max.apply(null,Object.keys(byDow).map(function(d){return byDow[d];}).concat([1]));
  // category / payment / type / items
  var byCat={},byPay={},byType={},items={};var totItems=0;
  cur.forEach(function(x){
    var payKey=window.AccazaSales.paymentKey(x.payment);byPay[payKey]=(byPay[payKey]||0)+x.net;
    byType[x.type]=(byType[x.type]||0)+x.net;
    var itemFactor=x.gross>0?Math.max(0,x.net/x.gross):0;(x.lineItems||[]).forEach(function(li){
      var mi=A().menuItemsMap[li.itemKey];var cat=mi?(A().getCatLabel?A().getCatLabel(mi.cat):mi.cat):'Other';
      byCat[cat]=(byCat[cat]||0)+li.qty*li.unitTotal;
      totItems+=li.qty;
      var _ct=(window.__posSettings&&window.__posSettings.catType)||{}; if(!window.AccazaSales.isDrinkLine(li,{menuItems:A().menuItemsMap,catType:_ct}))return; /* Top items = drinks only, using the same shared test Home Overview uses. Add-ons are options (optLabels), never line items, so already excluded. */
      var key=window.AccazaSales.drinkKey(li);if(!key)return;items[key]=items[key]||{key:key,name:window.AccazaSales.drinkLabel(li,A().menuItemsMap)||li.name||key,units:0,rev:0,cost:0};
      items[key].units+=li.qty;items[key].rev+=li.qty*li.unitTotal*itemFactor;var c=itemCost(li);if(c!=null)items[key].cost+=c;
    });
  });
  // prev-period item units for trend
  var pItems={};prev.forEach(function(x){(x.lineItems||[]).forEach(function(li){var ct=(window.__posSettings&&window.__posSettings.catType)||{};if(!window.AccazaSales.isDrinkLine(li,{menuItems:A().menuItemsMap,catType:ct}))return;var pk=window.AccazaSales.drinkKey(li);if(!pk)return;pItems[pk]=(pItems[pk]||0)+li.qty;});});
  var itemArr=Object.values(items);
  var topByRev=itemArr.slice().sort(function(a,b){return b.rev-a.rev;});
  var topByProfit=itemArr.slice().filter(function(i){return i.cost>0;}).map(function(i){return Object.assign({profit:i.rev-i.cost,margin:i.rev>0?(i.rev-i.cost)/i.rev*100:0},i);}).sort(function(a,b){return b.profit-a.profit;});
  var maxRev=Math.max.apply(null,topByRev.map(function(i){return i.rev;}).concat([1]));
  // customers
  var custIn={};cur.forEach(function(x){if(x.phone)custIn[x.phone]=(custIn[x.phone]||0)+x.net;});
  var pCustIn={};prev.forEach(function(x){if(x.phone)pCustIn[x.phone]=1;});
  var custCount=Object.keys(custIn).length;
  var newC=0;Object.keys(custIn).forEach(function(ph){var c=custMap[ph];if(c&&c.firstSeen&&c.firstSeen>=from)newC++;else if(!c)newC++;});
  var repeatC=custCount-newC;
  var custGrowth=Object.keys(pCustIn).length>0?(custCount-Object.keys(pCustIn).length)/Object.keys(pCustIn).length*100:(custCount>0?100:0);
  var repeatRev=0;cur.forEach(function(x){if(x.phone){var c=custMap[x.phone];if(c&&(c.orders||0)>1)repeatRev+=x.net;}});
  var topCust=Object.keys(custIn).map(function(ph){return{name:(custMap[ph]&&custMap[ph].name)||ph,spend:custIn[ph]};}).sort(function(a,b){return b.spend-a.spend;}).slice(0,5);
  // ratings
  var rlist=Object.values(reviewsMap).map(function(r){return{rating:Number(r.rating||r.stars||0),ts:r.timestamp||r.ts||0};}).filter(function(r){return r.rating>0;});
  var rIn=rlist.filter(function(r){return r.ts>=from&&r.ts<to;});
  var avgAll=rlist.length?rlist.reduce(function(s,r){return s+r.rating;},0)/rlist.length:0;
  // ops
  var ordersInRange=allOrders().filter(function(o){var ts=window.AccazaSales.stamp(o);return ts>=from&&ts<to;});
  var cancelled=ordersInRange.filter(function(o){return['Declined','Cancelled','Canceled','Voided'].indexOf(o.status)>-1||o.voided||(o.status==='Archived'&&['Declined','Cancelled'].indexOf(o.prevStatus)>-1);}).length;
  var cancelRate=ordersInRange.length?cancelled/ordersInRange.length*100:0;
  var prepList=cur.filter(function(x){return x.o.completedAt&&x.ts&&x.o.source!=='pos';}).map(function(x){return(Number(x.o.completedAt)-Number(x.o.timestamp))/60000;}).filter(function(m){return m>0&&m<600;});
  var avgPrep=prepList.length?prepList.reduce(function(s,m){return s+m;},0)/prepList.length:null;
  var target=15;var onTime=prepList.length?prepList.filter(function(m){return m<=target;}).length/prepList.length*100:null;
  var html='<div class="pz-h">📊 Analytics</div><p class="pz-sub">Every figure here traces to your own orders, recipes, and reviews.</p>';
  var _azF=tsToDate(from), _azT=tsToDate(to-86400000); // local date parts (not UTC) so date inputs match the range in UTC+10
  html+='<div class="az-note" id="azActive" style="margin:0 0 0.25rem;font-weight:600;color:var(--bd);">📅 Sales period: '+azRangeLabel(from,to)+'</div>'
    +'<div class="az-note" id="azHistoryNote" style="margin:0 0 0.7rem;">'+(analyticsHistoryLoading?'Loading complete sales history…':'Selected sales period and equal-length previous period loaded.')+'</div>';
  // KPIs
  html+='<div class="az-kpis">'
    +kpi('Net sales',peso(net),trend)
    +kpi('Gross sales',peso(gross))
    +kpi('Transactions',tx)
    +kpi('Avg order value',peso(aov))
    +kpi('Avg daily net',peso0(net/days))
    +kpi('Gross margin',(Math.round(margin*10)/10)+'%')
    +'</div>';
  html+='<div class="az-note">Highest day: '+(hi!==null?fmtD(hi)+' ('+peso0(byDay[hi]||0)+')':'—')+' · Lowest: '+(lo!==null?fmtD(lo)+' ('+peso0(byDay[lo]||0)+')':'—')+'</div>';
  // daily trend
  html+='<div class="az-sec">Daily net sales</div><div class="pz-card">'+dayKeys.map(function(k){return bar(fmtD(k),byDay[k]||0,maxDay,peso0(byDay[k]||0));}).join('')+'</div>';
  // two-col: hours + dow
  html+='<div style="display:grid;grid-template-columns:1fr 1fr;gap:1rem;" class="pz-posgrid">';
  html+='<div><div class="az-sec">Peak hours</div><div class="pz-card">'+Object.keys(byHour).sort(function(a,b){return a-b;}).map(function(h){return bar((h%12||12)+(h<12?'am':'pm'),byHour[h],maxHour,peso0(byHour[h]));}).join('')+'</div></div>';
  html+='<div><div class="az-sec">By day of week</div><div class="pz-card">'+[0,1,2,3,4,5,6].map(function(d){return bar(dowN[d],byDow[d]||0,maxDow,peso0(byDow[d]||0));}).join('')+'</div></div>';
  html+='</div>';
  // category / payment / type
  html+='<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:1rem;" class="pz-posgrid">';
  html+='<div><div class="az-sec">By category</div><div class="pz-card">'+chartObj(byCat)+'</div></div>';
  html+='<div><div class="az-sec">Payment mix</div><div class="pz-card">'+chartObj(byPay)+'</div></div>';
  html+='<div><div class="az-sec">Order type</div><div class="pz-card">'+chartObj(byType)+'</div></div>';
  html+='</div>';
  var walkInRev=0,onlineRev=0,eventRev=0,promoRev=0;
  cur.forEach(function(x){var lis=x.lineItems||[];if(!lis.length){if((x.o&&x.o.source==='pos')||x.type==='Walk-in')walkInRev+=x.net;else onlineRev+=x.net;return;}lis.forEach(function(li){var rev=(Number(li.qty)||0)*(Number(li.unitTotal)||0);if(li.stream==='events')eventRev+=rev;else if(li.stream==='promo')promoRev+=rev;else if((x.o&&x.o.source==='pos')||x.type==='Walk-in')walkInRev+=rev;else onlineRev+=rev;});});
  var chTot=walkInRev+onlineRev+eventRev+promoRev||1;
  html+='<div class="az-sec">Sales channel</div><div class="pz-card"><div class="az-kpis" style="margin:0;">'+kpi('Walk-in (counter)',peso0(walkInRev)+' · '+Math.round(walkInRev/chTot*100)+'%')+kpi('Online',peso0(onlineRev)+' · '+Math.round(onlineRev/chTot*100)+'%')+kpi('Events',peso0(eventRev)+' · '+Math.round(eventRev/chTot*100)+'%')+kpi('Promos',peso0(promoRev)+' · '+Math.round(promoRev/chTot*100)+'%')+'</div><div class="az-note">Revenue share by channel — walk-in, online, event packages, promos.</div></div>';
  // items
  html+='<div class="az-sec">Top drinks by net revenue</div><div class="pz-card"><table class="pz-tbl"><thead><tr><th>Drink</th><th>Units</th><th>Net revenue</th><th>Unit trend</th></tr></thead><tbody>'
    +topByRev.slice(0,10).map(function(i){var pv=pItems[i.key]||0;var tr=pv>0?(i.units-pv)/pv*100:(i.units>0?100:0);return '<tr><td>'+esc(i.name)+'</td><td>'+i.units+'</td><td>'+peso0(i.rev)+'</td><td class="'+(tr>0?'az-up':tr<0?'az-down':'az-flat')+'">'+(pv>0||i.units>0?pct(tr):'—')+'</td></tr>';}).join('')
    +'</tbody></table></div>';
  html+='<div class="az-sec">Most profitable items <span class="az-note">(revenue − recipe cost)</span></div><div class="pz-card">'
    +(topByProfit.length?'<table class="pz-tbl"><thead><tr><th>Item</th><th>Units</th><th>Profit</th><th>Margin</th></tr></thead><tbody>'
      +topByProfit.slice(0,10).map(function(i){return '<tr><td>'+esc(i.name)+'</td><td>'+i.units+'</td><td>'+peso0(i.profit)+'</td><td>'+(Math.round(i.margin)||0)+'%</td></tr>';}).join('')+'</tbody></table>'
      :'<p class="az-note">Add recipes with ingredient costs to see per-item profit.</p>')
    +'</div>';
  // customers
  html+='<div class="az-sec">Customers</div><div class="az-kpis">'
    +kpi('Customers',custCount,custGrowth)
    +kpi('New',custCount?Math.round(newC/custCount*100)+'%':'0%')
    +kpi('Repeat',custCount?Math.round(repeatC/custCount*100)+'%':'0%')
    +kpi('Repeat sales share',net>0?Math.round(repeatRev/net*100)+'%':'0%')
    +'</div><div class="az-note">Walk-in POS sales have no phone and aren\'t counted as identified customers.</div>';
  if(topCust.length)html+='<div class="pz-card" style="margin-top:0.5rem;"><b style="font-size:0.82rem;color:var(--bd);">Top customers</b>'+topCust.map(function(c){return '<div style="display:flex;justify-content:space-between;font-size:0.82rem;padding:0.25rem 0;"><span>'+esc(c.name)+'</span><span>'+peso0(c.spend)+'</span></div>';}).join('')+'</div>';
  // ops scorecard
  html+='<div class="az-sec">Operations scorecard</div><div class="az-kpis">'
    +kpi('Avg prep time',avgPrep!=null?Math.round(avgPrep)+' min':'—')
    +kpi('On-time (≤'+target+'m)',onTime!=null?Math.round(onTime)+'%':'—')
    +kpi('Cancel rate',(Math.round(cancelRate*10)/10)+'%')
    +kpi('Ratings avg',avgAll?avgAll.toFixed(2):'—')
    +'</div><div class="az-note">Prep time from online orders (place → complete). '+rIn.length+' new rating(s) this period.</div>';
  // ---- channel mix (in-store vs platforms) ----
  (function(){
    var chData={instore:{lbl:'In-store',gross:0,comm:0,cogs:0,tx:0},online:{lbl:'Online Orders',gross:0,comm:0,cogs:0,tx:0},grabfood:{lbl:'GrabFood',gross:0,comm:0,cogs:0,tx:0},foodpanda:{lbl:'FoodPanda',gross:0,comm:0,cogs:0,tx:0}};
    cur.forEach(function(x){var o=x.o;var c=(o&&o.channel&&chData[o.channel])?o.channel:'instore';var d=chData[c],direct=c==='instore'||c==='online';d.gross+=(direct?x.net:poGross(o));d.comm+=(direct?0:(Number(o.commission)||0));d.cogs+=(x.lineItems?orderCOGS(o).cost:0);d.tx++;});
    var order=['instore','online','grabfood','foodpanda'];
    var rows=order.map(function(k){var d=chData[k];if(!d.tx&&k!=='instore')return '';var netAfter=d.gross-d.comm-d.cogs;var mgn=d.gross>0?netAfter/d.gross*100:0;return '<tr><td>'+esc(d.lbl)+'</td><td class="r">'+d.tx+'</td><td class="r">'+peso(d.gross)+'</td><td class="r">'+(d.comm?('-'+peso(d.comm)):'—')+'</td><td class="r">'+peso(d.cogs)+'</td><td class="r">'+peso(netAfter)+'</td><td class="r '+(mgn>=0?'az-up':'az-down')+'">'+(Math.round(mgn*10)/10)+'%</td></tr>';}).join('');
    html+='<div class="az-sec">Channel mix</div><div class="pz-card"><table class="pnl-tbl"><thead><tr><th>Channel</th><th class="r">Tx</th><th class="r">Gross</th><th class="r">Commission</th><th class="r">COGS</th><th class="r">Net after comm.+COGS</th><th class="r">Margin</th></tr></thead><tbody>'+rows+'</tbody></table><div class="az-note">Online Orders are tracked separately from in-store sales and use their verified payment method. Platform gross is booked as revenue; commission is trued up in Platform Payouts.</div></div>';
  })();
  root.innerHTML=html;
  /* Date controls are handled by the single delegated listener installed in renderAnalytics().
     Keeping them there means a report-data error cannot make the controls unclickable. */
}
function chartObj(obj){var keys=Object.keys(obj).sort(function(a,b){return obj[b]-obj[a];});var max=Math.max.apply(null,keys.map(function(k){return obj[k];}).concat([1]));return keys.length?keys.map(function(k){return bar(k,obj[k],max,peso0(obj[k]));}).join(''):'<p class="az-note">No data.</p>';}
function pad(n){return(n<10?'0':'')+n;}

/* ══════════ P&L ══════════ */
function monthKey(ts){return businessDate(ts).slice(0,7);}
function monthLabel(mk){var p=mk.split('-');return new Date(p[0],p[1]-1,1).toLocaleDateString('en-PH',{month:'long',year:'numeric'});}
function prevMonthKey(mk){var p=mk.split('-');var d=new Date(p[0],p[1]-1,1);d.setMonth(d.getMonth()-1);return d.getFullYear()+'-'+pad(d.getMonth()+1);}
function usageNameFor(id){ if(id==='staff')return 'Staff consumption'; if(id==='rnd')return 'R&D / Testing'; var nm=null; Object.keys(usageMap).some(function(k){var u=usageMap[k];if(u&&u.kind===id&&u.kindName){nm=u.kindName;return true;}return false;}); return nm||id; }
var PNL_OPEX_LINES=[
  {id:'salaries',label:'Salaries and wages',re:/salary|salaries|wage|payroll/i},
  {id:'rent',label:'Rent',re:/rent|rental|lease/i},
  {id:'electricity',label:'Electricity',re:/electric/i},
  {id:'waterUtilities',label:'Water and other utilities',re:/water|utilit|internet|telephone|gas/i},
  {id:'transportation',label:'Transportation',re:/transport|travel|fuel|fare/i},
  {id:'repairs',label:'Repairs and maintenance',re:/repair|maintenance/i},
  {id:'officeAdmin',label:'Office and administrative expenses',re:/office|admin|supplies|pcf|petty cash/i},
  {id:'permits',label:'Permits and licenses',re:/permit|licen[cs]e|registration/i},
  {id:'depreciation',label:'Depreciation',re:/depreciation/i}
];
function pnlExpenseGroups(byItem){var out={operating:{},other:{interest:0,bank:0,other:0},tax:0};PNL_OPEX_LINES.forEach(function(x){out.operating[x.id]=0;});out.operating.other=0;Object.keys(byItem||{}).forEach(function(id){var x=byItem[id]||{},n=String(x.name||'');var a=Number(x.amount)||0;if(/income.?tax|tax expense/i.test(n)){out.tax+=a;return;}if(/interest/i.test(n)){out.other.interest+=a;return;}if(/bank charge|bank fee/i.test(n)){out.other.bank+=a;return;}if(/loan|debt repayment|principal/i.test(n)){out.other.other+=a;return;}var hit=PNL_OPEX_LINES.filter(function(d){return d.re.test(n);})[0];if(hit)out.operating[hit.id]+=a;else out.operating.other+=a;});return out;}
function emptyCogsCategories(){return{food:0,beverage:0,packaging:0,directLabor:0,unallocated:0};}
function cogsBucketForIngredient(id){var item=invMap[id]||{},cat=((posSettingsMap.invCategories||{})[item.category])||{};var label=String(cat.name||item.category||'').toLowerCase();if(/packag|cup|lid|straw|napkin|container/.test(label))return'packaging';if(/beverage|drink|coffee|tea|milk|syrup|powder/.test(label))return'beverage';if(/food|ingredient|bakery|kitchen|pastry|meal/.test(label))return'food';return'unallocated';}
function orderCogsCategories(o){var out=emptyCogsCategories(),snap=o&&(o.correctedCogsCategorySnapshot||o.cogsCategorySnapshot);if(snap){Object.keys(out).forEach(function(k){out[k]=Number(snap[k])||0;});return out;}var lines=o&&o.cogsDetail&&o.cogsDetail.lines;if(Array.isArray(lines)&&lines.length){lines.forEach(function(line){var b=cogsBucketForIngredient(line.ingredientId);out[b]+=Number(line.totalCost)||0;});return out;}out.unallocated=Number(o&&(o.correctedCogsSnapshot!=null?o.correctedCogsSnapshot:o.cogsSnapshot))||0;return out;}

/* ══════════ DAILY REPORT (all channels + register expenses) ══════════ */
function drNum(n){return (Math.round((Number(n)||0)*1000)/1000).toLocaleString('en-PH');}
function drTransactionTimestamp(o,saleTs){return Number(o&&o.completedAt)||Number(o&&o.receivedAt)||Number(o&&o.timestamp)||Number(o&&o.archivedAt)||Number(saleTs)||0;}
function drTransactionDateTime(ts,date,time){if(Number(ts)>0)return new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(Number(ts)));return [date,time].filter(Boolean).join(' · ')||'Date unavailable';}
function drTransactionDateKey(ts,date){if(Number(ts)>0)return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Number(ts)));return /^\d{4}-\d{2}-\d{2}/.test(String(date||''))?String(date).slice(0,10):'';}
function drTransactionDateLabel(ts,date){if(Number(ts)>0)return new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',day:'2-digit',month:'short',year:'numeric'}).format(new Date(Number(ts)));return date||'Date unavailable';}
function drTransactionTimeLabel(ts,time){if(Number(ts)>0)return new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit'}).format(new Date(Number(ts)));return time||'Time unavailable';}
function drSortTransactions(rows){return rows.sort(function(a,b){var at=Number(a.occurredAt)||Number.MAX_SAFE_INTEGER,bt=Number(b.occurredAt)||Number.MAX_SAFE_INTEGER;return at-bt;});}
function drMoney(n){return Math.round((Number(n)||0)*100)/100;}
function drMovementTotal(value,entries){if(typeof value==='number')return drMoney(value);return drMoney((entries||[]).reduce(function(sum,row){return sum+(Number(row&&row.amount)||0);},0));}
function drShiftCash(s,g){var z=s.zReport||s,opening=drMoney(z.openingFloat!=null?z.openingFloat:s.openingFloat),cashSales=drMoney(z.cashSales!=null?z.cashSales:g.cash),tips=drMoney(z.tips),cashRefunds=drMoney(z.cashRefunds),payIns=drMovementTotal(z.payIns,z.payInEntries||s.payIns),payOuts=drMovementTotal(z.payOuts,z.payOutEntries||s.payOuts),calculated=drMoney(opening+cashSales+tips+payIns-cashRefunds-payOuts),expected=z.expectedCash!=null?drMoney(z.expectedCash):calculated,counted=z.countedCash!=null?drMoney(z.countedCash):null,retained=z.actualFloatRetained!=null?drMoney(z.actualFloatRetained):(z.retainedFloat!=null?drMoney(z.retainedFloat):null),variance=counted==null?null:drMoney(counted-expected),settle=z.cashToSettle!=null?drMoney(z.cashToSettle):(counted!=null&&retained!=null?drMoney(Math.max(0,counted-retained)):null);return{opening:opening,cashSales:cashSales,tips:tips,cashRefunds:cashRefunds,payIns:payIns,payOuts:payOuts,calculated:calculated,expected:expected,counted:counted,variance:variance,retained:retained,settle:settle};}
function drReconciliation(rows){
  var out={sales:0,channelNet:0,tenderBeforeRefunds:0,refunds:0,netTender:0,tenderVariance:0,itemizedOrders:0,unitemizedOrders:0,missingPaymentOrders:0,itemizedLineSales:0,itemizedDiscounts:0,itemizedRefunds:0,unitemizedNet:0,lineBasisDifference:0,itemBridgeTotal:0,itemBridgeVariance:0,issues:[]};
  (rows||[]).forEach(function(r){
    var net=drMoney(r.net),refund=drMoney(r.refund),paymentAmount=drMoney(r.paymentAmount),lineSales=drMoney(r.lineSales),discount=drMoney(r.discount),hasLines=!!r.hasLines;
    out.sales++;out.channelNet+=net;out.tenderBeforeRefunds+=paymentAmount;out.refunds+=refund;
    if(hasLines){
      out.itemizedOrders++;out.itemizedLineSales+=lineSales;out.itemizedDiscounts+=discount;out.itemizedRefunds+=refund;
      var lineDifference=drMoney(net-(lineSales-discount-refund));out.lineBasisDifference+=lineDifference;
      if(Math.abs(lineDifference)>=.005)out.issues.push({kind:'line',reason:'Line-item basis differs from revenue basis',id:r.id||'—',dateTime:r.dateTime||'Date unavailable',amount:lineDifference});
    }else{
      out.unitemizedOrders++;out.unitemizedNet+=net;
      if(Math.abs(net)>=.005)out.issues.push({kind:'detail',reason:'No item-level detail (unitemized sales)',id:r.id||'—',dateTime:r.dateTime||'Date unavailable',amount:net});
    }
    var paymentDifference=drMoney(paymentAmount-refund-net);out.tenderVariance+=paymentDifference;
    if(r.paymentKnown===false){out.missingPaymentOrders++;out.issues.push({kind:'payment',reason:'Payment tender is missing or unmapped',id:r.id||'—',dateTime:r.dateTime||'Date unavailable',amount:paymentDifference});}
    else if(Math.abs(paymentDifference)>=.005)out.issues.push({kind:'payment',reason:'Payment tender differs from revenue basis',id:r.id||'—',dateTime:r.dateTime||'Date unavailable',amount:paymentDifference});
  });
  out.channelNet=drMoney(out.channelNet);out.tenderBeforeRefunds=drMoney(out.tenderBeforeRefunds);out.refunds=drMoney(out.refunds);out.netTender=drMoney(out.tenderBeforeRefunds-out.refunds);out.tenderVariance=drMoney(out.netTender-out.channelNet);out.itemizedLineSales=drMoney(out.itemizedLineSales);out.itemizedDiscounts=drMoney(out.itemizedDiscounts);out.itemizedRefunds=drMoney(out.itemizedRefunds);out.unitemizedNet=drMoney(out.unitemizedNet);out.lineBasisDifference=drMoney(out.lineBasisDifference);out.itemBridgeTotal=drMoney(out.itemizedLineSales-out.itemizedDiscounts-out.itemizedRefunds+out.unitemizedNet+out.lineBasisDifference);out.itemBridgeVariance=drMoney(out.itemBridgeTotal-out.channelNet);
  out.issues.sort(function(a,b){return Math.abs(Number(b.amount)||0)-Math.abs(Number(a.amount)||0);});
  out.tenderStatus=out.missingPaymentOrders?'Review required':Math.abs(out.tenderVariance)<.005?'Reconciled':'Explained difference';out.itemStatus=Math.abs(out.itemBridgeVariance)<.005?'Reconciled':'Review required';return out;
}
function dailyBounds(dstr){var s=Date.parse(dstr+'T00:00:00+08:00');return [s,s+86400000];}
function loadDailyShifts(d){var a=A(),bounds=dailyBounds(d),q=a.query(a.ref(a.db,'shifts'),a.orderByChild('openAt'),a.startAt(bounds[0]),a.endAt(bounds[1]-1));return a.get(q).then(function(sn){return sn.val()||{};});}
function closeStatusLabel(status){return String(status||'NOT RUN').replace(/_/g,' ');}
function closeControlHtml(d){
  var row=financialCloseState['daily_'+d],loading=financialCloseLoading['daily_'+d],status=row&&row.status||'NOT_RUN',tone=status==='CERTIFIED'||status==='RECONCILED'?'#eaf7ee':status==='RECONCILED_WITH_TIMING_ITEMS'?'#fff9e8':'#fff0ef',exceptions=row&&row.exceptions||[],timing=row&&row.timingItems||[],tot=row&&row.controlTotals||{};
  var issueRows=exceptions.slice(0,20).map(function(x){return '<tr><td>'+esc(x.control)+'</td><td>'+esc((window.AccazaRef?AccazaRef.exception(x):'')||'—')+'</td><td>'+esc(x.category)+'</td><td class="r">'+peso(Math.abs(Number(x.difference)||0))+'</td><td>'+esc(x.message||'')+'</td></tr>';}).join('');
  return '<section class="pz-card" style="margin-bottom:1rem;background:'+tone+';border:1px solid #d7c8b2;"><div style="display:flex;justify-content:space-between;gap:.7rem;align-items:center;flex-wrap:wrap;"><div><div class="pz-lbl">Shared Admin ↔ Finance control</div><div class="pz-h" style="font-size:1.05rem;">Daily Financial Close · '+esc(closeStatusLabel(status))+'</div><div class="pz-sub">'+(row?('Revision '+row.revision+' · '+row.transactionCount+' orders · '+exceptions.length+' exception(s) · '+timing.length+' timing item(s)'):'Run the server-authoritative close to compare transaction sources, control accounts and subledgers.')+'</div></div><div style="display:flex;gap:.4rem;flex-wrap:wrap;"><button class="pz-btn ok" id="drRunClose"'+(loading?' disabled':'')+'>'+(loading?'Running…':'Run daily reconciliation')+'</button>'+(row&&['RECONCILED','RECONCILED_WITH_TIMING_ITEMS'].indexOf(status)>-1?'<button class="pz-btn ok" id="drCertifyClose">Manager certify</button>':'')+'</div></div>'
    +(row?'<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:.45rem;margin-top:.65rem;"><div><span class="pz-lbl">Admin net sales</span><b>'+peso(row.admin&&row.admin.netSales)+'</b></div><div><span class="pz-lbl">Finance net revenue</span><b>'+peso(row.finance&&row.finance.netRevenue)+'</b></div><div><span class="pz-lbl">Sales difference</span><b>'+peso(tot.salesDifference)+'</b></div><div><span class="pz-lbl">Undeposited vs custody</span><b>'+peso(tot.cashCustodyDifference)+'</b></div><div><span class="pz-lbl">AR difference</span><b>'+peso(tot.receivablesDifference)+'</b></div><div><span class="pz-lbl">Supplier AP difference</span><b>'+peso(tot.payablesDifference)+'</b></div><div><span class="pz-lbl">Customer refunds payable</span><b>'+peso(row.subledgers&&row.subledgers.customerChangePayables)+'</b><small style="display:block;">difference '+peso(tot.customerChangePayablesDifference)+'</small></div></div>':'')
    +(issueRows?'<details style="margin-top:.65rem;"><summary><b>Open exceptions</b></summary><div style="overflow:auto;"><table class="pz-tbl"><thead><tr><th>Control</th><th>Source</th><th>Category</th><th class="r">Difference</th><th>Required action</th></tr></thead><tbody>'+issueRows+'</tbody></table></div></details>':'')+'</section>';
}
function loadFinancialClose(d){var key='daily_'+d;if(financialCloseLoading[key]||Object.prototype.hasOwnProperty.call(financialCloseState,key))return;financialCloseLoading[key]=true;A().runFinancialClose({action:'get',closeType:'DAILY_CLOSE',businessDate:d}).then(function(r){var x=(r&&r.data)||r||{};financialCloseState[key]=x.current||null;}).catch(function(){financialCloseState[key]=null;}).finally(function(){financialCloseLoading[key]=false;if(isTab('dailyreport'))renderDailyReport();});}
function wireFinancialClose(d){var a=A(),run=document.getElementById('drRunClose'),cert=document.getElementById('drCertifyClose');if(run)run.onclick=function(){financialCloseLoading['daily_'+d]=true;renderDailyReport();a.runFinancialClose({closeType:'DAILY_CLOSE',businessDate:d}).then(function(r){var x=(r&&r.data)||r||{};financialCloseState['daily_'+d]=x;alert(x.status==='EXCEPTIONS_OPEN'?'Close completed with '+(x.exceptions||[]).length+' exception(s). Certification remains blocked.':'Daily close reconciled. Review timing items, then certify.');}).catch(function(e){alert('Could not run close: '+((e&&e.message)||e));}).finally(function(){financialCloseLoading['daily_'+d]=false;renderDailyReport();});};if(cert)cert.onclick=function(){var row=financialCloseState['daily_'+d];window.AccazaFormDialog.run({title:'Certify Daily Financial Close',subtitle:d+' · revision '+row.revision+'. Certification locks this snapshot; later Finance activity reopens it for a new revision.',submitLabel:'Approve & certify',busyLabel:'Certifying…',fields:[{name:'reason',label:'Certification note',type:'textarea',required:true,maxLength:500},{name:'confirmed',label:'I reviewed the Admin, Finance, cash custody, inventory, AP/AR and timing-item controls',type:'checkbox',required:true}]},function(v){return a.managerApproval('certify_financial_close','daily_'+d,null,v.reason).then(function(ap){return a.runFinancialClose({action:'certify',closeType:'DAILY_CLOSE',businessDate:d,reason:v.reason,approvalId:ap.approvalId});});}).then(function(r){var x=(r&&r.data)||r||{};financialCloseState['daily_'+d]=Object.assign({},row,{status:'CERTIFIED',certification:x.certification});alert('Daily close certified.');renderDailyReport();}).catch(function(e){/* Audit A-17: errors inside the dialog show there; anything after it is shown, never swallowed */if(e&&e.code==='cancelled')return;alert('Something went wrong after this step: '+((e&&e.message)||e)+'\nCheck the record before trying again.');});};document.querySelectorAll('[data-dr-shift-close]').forEach(function(button){button.onclick=function(){var id=this.getAttribute('data-dr-shift-close');if(!id)return;var b=this;b.disabled=true;b.textContent='Reconciling…';a.runFinancialClose({closeType:'SHIFT_CLOSE',businessDate:d,shiftId:id}).then(function(r){var x=(r&&r.data)||r||{};alert('Shift close '+closeStatusLabel(x.status)+' · '+(x.exceptions||[]).length+' exception(s).');}).catch(function(e){alert('Could not run shift close: '+((e&&e.message)||e));}).finally(function(){b.disabled=false;b.textContent='Run shift reconciliation';});};});}
// Channel of a sale for the Daily Report. Platform tags win; POS-keyed = in-store; anything else (website orders, no shiftId) = online.
function drChannel(o){if(o.channel==='grabfood'||o.channel==='foodpanda')return o.channel;if(o.source==='pos'||o.channel==='instore')return 'instore';return 'online';}
// Audit A-08: the daily report depends on records from the start of its trading day (Manila).
if(typeof window!=='undefined')(window.AccazaReportStart=window.AccazaReportStart||{}).dailyreport=function(){var d=window.__dailyDate;return d?Date.parse(d+'T00:00:00+08:00'):0;};
function renderDailyReport(){
  var root=document.getElementById('dailyReportRoot'); if(!root)return;
  var d=window.__dailyDate||tsToDate(Date.now()); window.__dailyDate=d;
  loadFinancialClose(d);
  var a=A();
  loadDailyShifts(d).then(function(sh){buildDay(sh,false);}).catch(function(){buildDay({},true);});
  function buildDay(sh,shiftLoadError){
    // Trading-day attribution: a POS sale belongs to the day its SHIFT OPENED (business day runs past midnight);
    // online orders (no shift) fall on their own calendar date.
    var shiftDay={}; Object.keys(sh).forEach(function(k){var s=sh[k];if(s&&s.openAt)shiftDay[k]=tsToDate(s.openAt);});
    function tradingDay(o){return (o.shiftId&&shiftDay[o.shiftId])?shiftDay[o.shiftId]:tsToDate(o.timestamp||Date.parse(o.date)||0);}
    var sales=allOrders().filter(isSale).map(saleFields).filter(function(s){return tradingDay(s.o)===d;});
    var chan={instore:{lbl:'In-store',tx:0,gross:0,disc:0,refund:0,net:0,comm:0},grabfood:{lbl:'GrabFood',tx:0,gross:0,disc:0,refund:0,net:0,comm:0},foodpanda:{lbl:'FoodPanda',tx:0,gross:0,disc:0,refund:0,net:0,comm:0},online:{lbl:'Online Orders',tx:0,gross:0,disc:0,refund:0,net:0,comm:0}};
    var byMethod={},itemsM={},txns=[],refundsTot=0,netTot=0,byShift={},reconRows=[];
    sales.forEach(function(s){var o=s.o;var c=drChannel(o);var ch=chan[c];ch.tx++;var nt;
      if(c==='instore'||c==='online'){ch.gross+=s.gross;ch.disc+=s.discount;ch.net+=s.net;nt=s.net;netTot+=s.net;}
      else{var g=s.gross;nt=s.net;ch.gross+=g;ch.disc+=s.discount;ch.comm+=Number(o.commission)||0;ch.net+=nt;netTot+=nt;}
      ch.refund+=s.refund;
      refundsTot+=s.refund;
      var paymentRows=o.payments&&o.payments.length?o.payments:null;
      var pays=paymentRows||[{method:o.channel==='grabfood'?'GrabFood':o.channel==='foodpanda'?'FoodPanda':(o.payment||'—'),amount:Number(o.total)||0}];
      pays.forEach(function(p){byMethod[p.method]=(byMethod[p.method]||0)+(Number(p.amount)||0);});
      if(o.shiftId){var g2=byShift[o.shiftId]||(byShift[o.shiftId]={tx:0,net:0,cash:0,nonCash:0,cashTx:0});g2.tx++;g2.net+=nt;var hasCash=false;pays.forEach(function(p){var amount=Number(p.amount)||0;if(p.method==='Cash'){g2.cash+=amount;hasCash=true;}else g2.nonCash+=amount;});if(hasCash)g2.cashTx++;}
      var lineItems=o.correctedLineItems||o.lineItems||[],lineSales=0;lineItems.forEach(function(li){var qty=Number(li.qty)||0,unitTotal=Number(li.unitTotal)||0;lineSales+=qty*unitTotal;var k=li.itemKey||li.name||'?';if(!itemsM[k])itemsM[k]={name:li.name||k,qty:0,sales:0};itemsM[k].qty+=qty;itemsM[k].sales+=qty*unitTotal;});
      var occurredAt=drTransactionTimestamp(o,s.ts);txns.push({occurredAt:occurredAt,dateKey:drTransactionDateKey(occurredAt,o.date),dateLabel:drTransactionDateLabel(occurredAt,o.date),timeLabel:drTransactionTimeLabel(occurredAt,o.time),dateTime:drTransactionDateTime(occurredAt,o.date,o.time),id:o.id,shiftId:o.shiftId||'',channel:chan[c].lbl,method:pays.map(function(p){return p.method;}).join('+'),amount:Number(o.total)||0,refund:s.refund});
      reconRows.push({id:o.id,dateTime:drTransactionDateTime(occurredAt,o.date,o.time),net:nt,gross:s.gross,discount:s.discount,refund:s.refund,paymentAmount:pays.reduce(function(sum,p){return sum+(Number(p.amount)||0);},0),paymentKnown:!!paymentRows||o.total!=null||o.payment!=null,lineSales:lineSales,hasLines:lineItems.length>0});
    });
    drSortTransactions(txns);
    var items=Object.keys(itemsM).map(function(k){return itemsM[k];}).sort(function(a,b){return b.sales-a.sales;});
    var payouts=[];Object.keys(sh).forEach(function(k){var s=sh[k];(s.payOuts||[]).forEach(function(p){var pd=shiftDay[k]||tsToDate(Number(p.ts)||0);if(pd===d)payouts.push({time:new Date(Number(p.ts)||0).toLocaleTimeString('en-PH',{hour:'2-digit',minute:'2-digit'}),reason:p.reason||'pay-out',amount:Number(p.amount)||0});});});
    // shifts whose trading day == d, with per-shift rollup
    var shiftRows=Object.keys(sh).map(function(k){return Object.assign({id:k},sh[k]);}).filter(function(s){return shiftDay[s.id]===d;}).sort(function(a,b){return (a.openAt||0)-(b.openAt||0);}).map(function(s){var g=byShift[s.id]||{tx:0,net:0,cash:0,nonCash:0,cashTx:0},open=s.status!=='closed',cash=drShiftCash(s,g);return {id:s.id,shiftReference:s.shiftReference||'',eventName:s.eventName||'',registerName:s.registerName||'',staff:s.staff||'',openAt:s.openAt,closeAt:s.closeAt||null,open:open,tx:g.tx,net:g.net,nonCash:g.nonCash,cashTx:g.cashTx,cashControl:cash};});
    build(payouts,shiftRows,chan,byMethod,items,txns,refundsTot,netTot,sales,shiftLoadError,drReconciliation(reconRows));
  }
  function build(payouts,shiftRows,chan,byMethod,items,txns,refundsTot,netTot,sales,shiftLoadError,reconciliation){
    var payoutTot=payouts.reduce(function(s,p){return s+p.amount;},0);
    var cashReceived=Object.keys(byMethod).reduce(function(sum,method){return method==='Cash'?sum+(Number(byMethod[method])||0):sum;},0);
    var nonCashReceived=Object.keys(byMethod).reduce(function(sum,method){return method==='Cash'?sum:sum+(Number(byMethod[method])||0);},0);
    var itemsSold=items.reduce(function(sum,item){return sum+(Number(item.qty)||0);},0);
    var paymentTotal=cashReceived+nonCashReceived;
    var itemSalesTotal=items.reduce(function(sum,item){return sum+(Number(item.sales)||0);},0);
    var transactionTotal=txns.reduce(function(sum,t){return sum+(Number(t.amount)||0);},0);
    var channelTxTotal=0,channelGrossTotal=0,channelDiscountTotal=0,channelRefundTotal=0,channelCommissionTotal=0;Object.keys(chan).forEach(function(k){var x=chan[k];channelTxTotal+=Number(x.tx)||0;channelGrossTotal+=Number(x.gross)||0;channelDiscountTotal+=Number(x.disc)||0;channelRefundTotal+=Number(x.refund)||0;channelCommissionTotal+=Number(x.comm)||0;});
    var chRows=['instore','grabfood','foodpanda','online'].map(function(c){var x=chan[c];return '<tr><td>'+x.lbl+'</td><td class="r">'+x.tx+'</td><td class="r">'+peso(x.gross)+'</td><td class="r">'+(x.disc?'−'+peso(x.disc):'—')+'</td><td class="r">'+(x.refund?'−'+peso(x.refund):'—')+'</td><td class="r">'+peso(x.net)+'</td></tr>';}).join('');
    var channelMixRows=['instore','grabfood','foodpanda','online'].map(function(c){var x=chan[c];return '<tr><td>'+x.lbl+'</td><td class="r">'+x.tx+'</td><td class="r">'+peso(x.net)+'</td></tr>';}).join('');
    var platformRows=['grabfood','foodpanda'].map(function(c){var x=chan[c];if(!x.comm)return '';return '<tr><td>'+x.lbl+'</td><td class="r">'+peso(x.comm)+'</td></tr>';}).join('');
    var platformFeesHtml='<div class="az-sec">Platform fees (expense only)</div><div class="pz-card dr-detail-card" id="drPlatformFees" style="margin-bottom:.7rem;"><div class="az-note" style="margin-bottom:.55rem;"><b>Important:</b> commission is a selling expense. It is not deducted from revenue sales and never changes the channel net-sales figure.</div><table class="pz-tbl"><thead><tr><th>Platform</th><th class="r">Commission expense</th></tr></thead><tbody>'+(platformRows||'<tr><td colspan="2" style="color:var(--tl);">No platform commissions recorded.</td></tr>')+'<tr class="tot"><td>Total platform fees</td><td class="r">−'+peso(channelCommissionTotal)+'</td></tr></tbody></table></div>';
    var methodRows=Object.keys(byMethod).sort().map(function(m){return '<tr><td>'+esc(m)+'</td><td class="r">'+peso(byMethod[m])+'</td></tr>';}).join('')||'<tr><td colspan="2" style="color:var(--tl);">—</td></tr>';
    var itemRows=items.map(function(x){return '<tr><td>'+esc(x.name)+'</td><td class="r">'+drNum(x.qty)+'</td><td class="r">'+peso(x.sales)+'</td></tr>';}).join('')||'<tr><td colspan="3" style="color:var(--tl);">No sales this day.</td></tr>';
    var txnRows=txns.map(function(t){var rollover=t.dateKey&&t.dateKey!==d;return '<tr><td><span style="display:inline-block;border-radius:999px;padding:.13rem .42rem;font-weight:700;background:'+(rollover?'#fff0cf;color:#7a4b00':'#e7f1ff;color:#174f88')+';">'+esc(t.dateLabel)+'</span><span style="margin-left:.38rem;white-space:nowrap;">'+esc(t.timeLabel)+'</span><small style="display:block;margin-top:.16rem;color:'+(rollover?'#9a5d00':'var(--tl)')+';">'+(rollover?'After midnight · same trading shift':'Trading-date transaction')+'</small></td><td>'+esc(t.id)+'</td><td>'+esc(t.channel)+'</td><td>'+esc(t.method)+'</td><td class="r">'+peso(t.amount)+(t.refund?(' · R '+peso(t.refund)):'')+'</td></tr>';}).join('')||'<tr><td colspan="5" style="color:var(--tl);">No sales this day.</td></tr>';
    function signed(n){n=drMoney(n);return n<0?'−'+peso(Math.abs(n)):n>0?'+'+peso(n):peso(0);}
    function reconStatus(status){return '<span style="font-weight:700;color:'+(status==='Reconciled'?'#176b3a':status==='Review required'?'#a12b2b':'#7a4b00')+';">'+status+'</span>';}
    var reconIssueRows=(reconciliation.issues||[]).slice(0,20).map(function(x){return '<tr><td>'+esc(x.reason)+'</td><td>'+esc(x.id)+'</td><td>'+esc(x.dateTime)+'</td><td class="r">'+signed(x.amount)+'</td></tr>';}).join('');
    var bridgeRows='<tr><td>Payment tender before refunds</td><td class="r">'+peso(reconciliation.tenderBeforeRefunds)+'</td><td>Less: refunds '+peso(reconciliation.refunds)+'</td><td>Net tender '+peso(reconciliation.netTender)+'</td></tr>'
      +'<tr><td>Itemized line sales</td><td class="r">'+peso(reconciliation.itemizedLineSales)+'</td><td>Less: discounts '+peso(reconciliation.itemizedDiscounts)+'</td><td>Less: refunds '+peso(reconciliation.itemizedRefunds)+'</td></tr>'
      +'<tr><td>Unitemized net sales</td><td class="r">+'+peso(reconciliation.unitemizedNet)+'</td><td>'+reconciliation.unitemizedOrders+' order(s)</td><td>Orders without line detail</td></tr>'
      +'<tr><td>Line-basis difference</td><td class="r">'+signed(reconciliation.lineBasisDifference)+'</td><td colspan="2">Tax, rounding, or order-vs-line basis</td></tr>'
      +'<tr class="tot"><td>Itemized bridge total</td><td class="r">'+peso(reconciliation.itemBridgeTotal)+'</td><td colspan="2">Revenue sales target</td></tr>'
      +'<tr class="tot"><td>Itemized bridge variance</td><td class="r">'+signed(reconciliation.itemBridgeVariance)+'</td><td colspan="2">Target: ₱0.00 (tolerance ₱0.01)</td></tr>';
    var reconRows='<tr><td><b>Revenue sales</b></td><td class="r"><b>'+peso(reconciliation.channelNet)+'</b></td><td>'+reconStatus('Reconciled')+'</td><td>Gross − discounts − refunds</td></tr>'
      +'<tr><td>Tender collected after refunds</td><td class="r">'+peso(reconciliation.netTender)+'</td><td>'+reconStatus(reconciliation.tenderStatus)+'</td><td>Variance to revenue: '+signed(reconciliation.tenderVariance)+'</td></tr>'
      +'<tr class="tot"><td>Tender variance</td><td class="r">'+signed(reconciliation.tenderVariance)+'</td><td>'+reconStatus(reconciliation.tenderStatus)+'</td><td>Expected timing/basis difference or review item</td></tr>'
      +'<tr><td>Itemized line detail</td><td class="r">'+peso(reconciliation.itemizedLineSales)+'</td><td>'+reconStatus(reconciliation.unitemizedOrders?'Explained difference':'Reconciled')+'</td><td>'+reconciliation.itemizedOrders+' of '+reconciliation.sales+' orders itemized</td></tr>'
      +'<tr><td>Itemized bridge to revenue</td><td class="r">'+peso(reconciliation.itemBridgeTotal)+'</td><td>'+reconStatus(reconciliation.itemStatus)+'</td><td>Line sales less itemized discounts/refunds plus unitemized sales</td></tr>'
      +'<tr class="tot"><td>Itemized bridge variance</td><td class="r">'+signed(reconciliation.itemBridgeVariance)+'</td><td>'+reconStatus(reconciliation.itemStatus)+'</td><td>Target: ₱0.00 (tolerance ₱0.01)</td></tr>';
    var reconciliationHtml='<div class="az-sec">Sales Control</div><section class="pz-card dr-detail-card" id="drReconciliation" style="margin-bottom:.7rem;"><div class="az-note" style="margin-bottom:.65rem;"><b>Board view:</b> Revenue sales is the sales figure. Tender and item detail are supporting controls; any difference is shown as a signed variance. '+reconciliation.sales+' qualifying sale(s).</div><div style="overflow-x:auto;margin-bottom:.7rem;"><table class="pz-tbl"><thead><tr><th>Channel mix</th><th class="r">Transactions</th><th class="r">Revenue sales</th></tr></thead><tbody>'+channelMixRows+'<tr class="tot"><td>Total</td><td class="r">'+channelTxTotal+'</td><td class="r">'+peso(netTot)+'</td></tr></tbody></table></div><div style="overflow-x:auto;"><table class="pz-tbl"><thead><tr><th>Control</th><th class="r">Amount</th><th>Status</th><th>What it means</th></tr></thead><tbody>'+reconRows+'</tbody></table></div><details style="margin-top:.65rem;"><summary><b>Show calculation and exceptions</b></summary><div style="overflow:auto;margin-top:.55rem;"><table class="pz-tbl"><thead><tr><th>Bridge step</th><th class="r">Amount</th><th>Adjustment</th><th>Result / note</th></tr></thead><tbody>'+bridgeRows+'</tbody></table></div>'+(reconIssueRows?'<div style="overflow:auto;margin-top:.55rem;"><table class="pz-tbl"><thead><tr><th>Reason</th><th>Order</th><th>Date &amp; time</th><th class="r">Variance</th></tr></thead><tbody>'+reconIssueRows+'</tbody></table></div>':'<div class="az-note" style="margin-top:.55rem;color:#176b3a;"><b>No order-level exceptions above ₱0.01.</b></div>')+'</details></section>';
    var expRows=payouts.map(function(p){return '<tr><td>'+esc(p.time)+'</td><td>'+esc(p.reason)+'</td><td class="r">'+peso(p.amount)+'</td></tr>';}).join('')+(refundsTot?('<tr><td>—</td><td>Refunds</td><td class="r">'+peso(refundsTot)+'</td></tr>'):'');
    var shiftCards=shiftRows.map(function(s){var c=s.cashControl||{},status=s.open?'OPEN — close shift first':'CLOSED — ready to reconcile',tone=s.open?'#fff9e8':(c.variance!=null&&Math.abs(c.variance)>=.005?'#fff0ef':'#eaf7ee'),openClose=(s.openAt?drTransactionDateTime(s.openAt,'',''):'—')+(s.closeAt?(' → '+drTransactionDateTime(s.closeAt,'','')):(s.open?' → still open':''));return '<article class="pz-card" style="margin-bottom:.7rem;background:'+tone+';border:1px solid #d7c8b2;"><div style="display:flex;justify-content:space-between;gap:.7rem;align-items:flex-start;flex-wrap:wrap;"><div><div class="pz-lbl">'+esc((s.eventName?'Event · '+s.eventName+' · '+s.registerName+' · ':'')+(s.shiftReference||'Reference pending'))+' · '+esc(s.staff||'Register')+'</div><div class="pz-h" style="font-size:1.05rem;">'+esc(status)+'</div><div class="pz-sub">'+esc(openClose)+' · '+s.tx+' transaction(s)</div></div><button class="pz-btn sec" data-dr-shift-close="'+esc(s.id)+'"'+(s.open?' disabled title="Close this shift in Register Operations first"':'')+'>'+ (s.open?'Close in Register Operations':'Run shift reconciliation')+'</button></div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:.55rem;margin-top:.75rem;"><div><span class="pz-lbl">Cash sales</span><b>'+peso(c.cashSales)+'</b><small style="display:block;">'+s.cashTx+' cash tx</small></div><div><span class="pz-lbl">Non-cash sales</span><b>'+peso(s.nonCash)+'</b></div><div><span class="pz-lbl">Opening float</span><b>'+peso(c.opening)+'</b></div><div><span class="pz-lbl">Cash in</span><b>+'+peso(c.payIns)+'</b></div><div><span class="pz-lbl">Cash tips</span><b>+'+peso(c.tips)+'</b></div><div><span class="pz-lbl">Cash refunds</span><b>−'+peso(c.cashRefunds)+'</b></div><div><span class="pz-lbl">Cash out</span><b>−'+peso(c.payOuts)+'</b></div><div><span class="pz-lbl">Expected drawer</span><strong style="display:block;font-size:1.15rem;">'+peso(c.expected)+'</strong><small>Equation '+peso(c.calculated)+'</small></div><div><span class="pz-lbl">Counted drawer</span><strong style="display:block;font-size:1.15rem;">'+(c.counted==null?'Not counted':peso(c.counted))+'</strong></div><div><span class="pz-lbl">Shortage / overage</span><strong style="display:block;font-size:1.15rem;color:'+(c.variance!=null&&Math.abs(c.variance)>=.005?'#a12b2b':'#176b3a')+';">'+(c.variance==null?'Not finalized':peso(c.variance))+'</strong></div><div><span class="pz-lbl">Float retained</span><strong style="display:block;font-size:1.15rem;">'+(c.retained==null?'Not finalized':peso(c.retained))+'</strong></div><div><span class="pz-lbl">Cash to hand over</span><strong style="display:block;font-size:1.15rem;">'+(c.settle==null?'Not finalized':peso(c.settle))+'</strong></div></div></article>';}).join('')||'<div class="az-note">No shifts opened on this trading day.</div>';
    var onlineTx=txns.filter(function(t){return !t.shiftId;}),onlineNet=onlineTx.reduce(function(sum,t){return sum+(Number(t.amount)||0)-(Number(t.refund)||0);},0);
    var shiftLoadNotice=shiftLoadError?'<div class="az-note" style="margin-bottom:.7rem;color:#8a2b2b;background:#fff0ef;border:1px solid #e7b8b8;">Shift data could not load. Cash-by-shift totals may be incomplete; check the connection and reload the report.</div>':'';
    var shiftAccountability='<div class="az-sec">Shift Cash Accountability</div><section class="pz-card dr-detail-card" id="drShifts" style="margin-bottom:.7rem;"><div class="az-note" style="margin-bottom:.7rem;"><b>Expected drawer = opening float + cash sales + cash tips + cash in − cash refunds − cash out.</b> Cash to hand over is counted drawer cash less the retained float. Non-cash and online sales never increase drawer cash.</div>'+shiftLoadNotice+shiftCards+(onlineTx.length?'<div class="az-sec" style="margin-top:.9rem;">Online / no-shift sales</div><div class="az-note">'+onlineTx.length+' transaction(s) · net '+peso(onlineNet)+' · not assigned to a register drawer.</div>':'')+'</section>';
    var html='<div class="pz-h">📆 Daily Report</div>'
      +'<div style="display:flex;gap:0.5rem;align-items:end;flex-wrap:wrap;margin-bottom:0.4rem;"><div><span class="pz-lbl">Trading day</span><input class="pz-in" id="drDate" type="date" value="'+d+'"/></div><button class="pz-btn ok" id="drPrint" style="padding:0.4rem 0.9rem;">🖨 Print</button><button class="pz-btn sec" id="drExcel" style="padding:0.4rem 0.9rem;">⬇ Excel</button></div>'
      +'<div class="az-note" style="margin:0 0 0.7rem;">Trading day = the day a shift opened; a shift stays whole even if it runs past midnight. Online orders count on their own date.</div>'
      +'<section class="dr-summary" aria-labelledby="drSummaryTitle"><div class="dr-summary-head"><div><span>Close-of-day snapshot</span><h3 id="drSummaryTitle">Daily summary</h3></div><small>Choose an amount to view its detail</small></div><div class="dr-summary-grid">'
        +'<button class="dr-summary-item primary" data-dr-target="drChannels"><span>Revenue sales</span><strong>'+peso(netTot)+'</strong><small>All sales channels →</small></button>'
        +'<button class="dr-summary-item" data-dr-target="drTransactions"><span>Transactions</span><strong>'+sales.length+'</strong><small>View every order →</small></button>'
        +'<button class="dr-summary-item" data-dr-target="drMethods"><span>Cash tender</span><strong>'+peso(cashReceived)+'</strong><small>Before refunds →</small></button>'
        +'<button class="dr-summary-item" data-dr-target="drMethods"><span>Non-cash tender</span><strong>'+peso(nonCashReceived)+'</strong><small>Before refunds →</small></button>'
        +'<button class="dr-summary-item out" data-dr-target="drExpenses"><span>Register cash out</span><strong>'+peso(payoutTot+refundsTot)+'</strong><small>Expenses and refunds →</small></button>'
        +'<button class="dr-summary-item" data-dr-target="drItems"><span>Items sold</span><strong>'+drNum(itemsSold)+'</strong><small>Item detail →</small></button>'
        +'<button class="dr-summary-item" data-dr-target="drShifts"><span>Shifts</span><strong>'+shiftRows.length+'</strong><small>Cashier detail →</small></button>'
      +'</div></section>'
      +shiftAccountability
      +closeControlHtml(d)
      +reconciliationHtml
      +'<div class="az-sec">Sales by channel</div><div class="pz-card dr-detail-card" id="drChannels" style="margin-bottom:0.7rem;"><div class="az-note" style="margin-bottom:.55rem;"><b>Revenue sales only:</b> gross sales less discounts and refunds. Platform commission is not included here.</div><div style="overflow-x:auto;"><table class="pz-tbl"><thead><tr><th>Channel</th><th class="r">Tx</th><th class="r">Gross sales</th><th class="r">Discounts</th><th class="r">Refunds</th><th class="r">Revenue sales</th></tr></thead><tbody>'+(chRows||'<tr><td colspan="6" style="color:var(--tl);">No sales this day.</td></tr>')+'<tr class="tot"><td>Total revenue sales</td><td class="r">'+channelTxTotal+'</td><td class="r">'+peso(channelGrossTotal)+'</td><td class="r">−'+peso(channelDiscountTotal)+'</td><td class="r">−'+peso(channelRefundTotal)+'</td><td class="r">'+peso(netTot)+'</td></tr></tbody></table></div></div>'
      +platformFeesHtml
      +'<div class="az-sec">Tender collected by method</div><div class="pz-card dr-detail-card" id="drMethods" style="margin-bottom:0.7rem;"><table class="pz-tbl"><tbody>'+methodRows+'<tr class="tot"><td>Tender before refunds</td><td class="r">'+peso(paymentTotal)+'</td></tr><tr><td>Less: refunds</td><td class="r">−'+peso(reconciliation.refunds)+'</td></tr><tr class="tot"><td>Tender collected after refunds</td><td class="r">'+peso(reconciliation.netTender)+'</td></tr></tbody></table><div class="az-note">Tender is cash custody evidence, not a second sales total. The Sales Control card shows its variance to revenue sales.</div></div>'
      +'<div class="az-sec">Register expenses (cash out)</div><div class="pz-card dr-detail-card" id="drExpenses" style="margin-bottom:0.7rem;"><table class="pz-tbl"><thead><tr><th>Time</th><th>Reason</th><th class="r">Amount</th></tr></thead><tbody>'+(expRows||'<tr><td colspan="3" style="color:var(--tl);">None.</td></tr>')+'<tr class="tot"><td colspan="2">Total cash out</td><td class="r">'+peso(payoutTot+refundsTot)+'</td></tr></tbody></table></div>'
      +'<div class="az-sec">Itemized sales detail</div><div class="pz-card dr-detail-card" id="drItems" style="margin-bottom:0.7rem;"><div class="az-note" style="margin-bottom:.55rem;">Line-level sales detail is operational evidence. Orders without line items are shown as unitemized net sales in the reconciliation.</div><div style="overflow-x:auto;"><table class="pz-tbl"><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Sales</th></tr></thead><tbody>'+itemRows+'<tr class="tot"><td>Itemized line sales</td><td class="r">'+drNum(itemsSold)+'</td><td class="r">'+peso(itemSalesTotal)+'</td></tr></tbody></table></div></div>'
      +'<div class="az-sec">All transactions ('+txns.length+')</div><div class="pz-card dr-detail-card" id="drTransactions"><div style="overflow-x:auto;"><table class="pz-tbl"><thead><tr><th>Date &amp; time</th><th>Order</th><th>Channel</th><th>Method</th><th class="r">Amount</th></tr></thead><tbody>'+txnRows+'<tr class="tot"><td colspan="4">Total ('+txns.length+' transactions)</td><td class="r">'+peso(transactionTotal)+'</td></tr></tbody></table></div></div>';
    root.innerHTML=html;
    wireFinancialClose(d);
    var X={chan:chan,byMethod:byMethod,items:items,txns:txns,payouts:payouts,refundsTot:refundsTot,netTot:netTot,payoutTot:payoutTot,shiftRows:shiftRows,reconciliation:reconciliation};
    var di=document.getElementById('drDate'); if(di)di.onchange=function(){window.__dailyDate=this.value||d;renderDailyReport();};
    // Audit A-08: the print and the Excel file carry the same data coverage stamp as the screen.
    function drCoverage(){var c=window.AccazaReportCoverage&&window.AccazaReportCoverage('dailyreport');X.coverage=c?c.text:'';return X;}
    var pr=document.getElementById('drPrint'); if(pr)pr.onclick=function(){printDailyReport(d,drCoverage());};
    var ex=document.getElementById('drExcel'); if(ex)ex.onclick=function(){exportDailyXlsx(d,drCoverage());};
    root.querySelectorAll('[data-dr-target]').forEach(function(button){button.onclick=function(){var target=document.getElementById(this.getAttribute('data-dr-target'));if(!target)return;root.querySelectorAll('.dr-detail-card.focused').forEach(function(card){card.classList.remove('focused');});target.classList.add('focused');target.scrollIntoView({behavior:'smooth',block:'center'});setTimeout(function(){target.classList.remove('focused');},1800);};});
  }
}
function pnlFor(mk){
  var sales=allOrders().filter(isSale).map(saleFields).filter(function(s){return monthKey(s.ts)===mk;});
  var revenue=sales.reduce(function(s,x){return s+x.net;},0);
  var revenueByChannel={instore:0,grabfood:0,foodpanda:0,online:0},customerDiscounts=0;
  sales.forEach(function(x){var ch=drChannel(x.o);revenueByChannel[ch]+=(x.gross-x.refund);customerDiscounts+=x.discount;});
  var cogs=0,uncovered=0,cogsByCategory=emptyCogsCategories();sales.forEach(function(x){if(x.lineItems){var r=orderCOGS(x.o);cogs+=r.cost;if(!r.covered)uncovered++;var cg=orderCogsCategories(x.o);Object.keys(cogsByCategory).forEach(function(k){cogsByCategory[k]+=Number(cg[k])||0;});}else uncovered++;});
  var categorizedCogs=Object.keys(cogsByCategory).reduce(function(sum,k){return sum+cogsByCategory[k];},0);var cogsCategoryGap=Math.round((cogs-categorizedCogs)*100)/100;if(cogsCategoryGap)cogsByCategory.unallocated+=cogsCategoryGap;
  var variance=0;Object.keys(adjMap).forEach(function(k){var adj=adjMap[k];if(adj&&monthKey(adj.ts)===mk)variance+=Number(adj.varianceValue)||0;});
  var usageByType={},totalUsage=0;Object.keys(usageMap).forEach(function(k){var u=usageMap[k];if(!u||u.reversed||monthKey(u.ts)!==mk)return;var t=u.kind||'staff';var c=Number(u.cost)||0;usageByType[t]=(usageByType[t]||0)+c;totalUsage+=c;});
  var totalCogs=cogs+variance;
  var gp=revenue-totalCogs;
  var m=monthlyExp[mk]||{};var amounts=m.amounts||{};
  var byItem={},opex=0;
  Object.keys(expItems).forEach(function(id){var amt=Number(amounts[id])||0;byItem[id]={name:expItems[id].name,amount:amt};opex+=amt;});
  var expenseGroups=pnlExpenseGroups(byItem);
  // platform economics
  var platformCommission=0,platformGross=0,platformWht=0,platformVat=0,platformByChannel={grabfood:0,foodpanda:0};
  sales.forEach(function(x){var o=x.o;if(o&&o.channel&&o.channel!=='instore'){var charge=(Number(o.commission)||0)+(Number(o.platformVat)||0);platformCommission+=Number(o.commission)||0;platformGross+=Number(o.grossPlatform||o.subtotal||o.total)||0;platformWht+=Number(o.platformWht)||0;platformVat+=Number(o.platformVat)||0;if(platformByChannel[o.channel]!=null)platformByChannel[o.channel]+=charge;}});
  var reconExp=0,reconRev=0,reconBy={};
  Object.keys(payoutsMap).forEach(function(k){var p=payoutsMap[k];if(!p)return;if(monthKey(p.settledAt||p.periodEnd||0)!==mk)return;var allocs=p.allocations||{};Object.keys(allocs).forEach(function(aid){var amt=Number(allocs[aid])||0;if(!amt)return;var acct=varAcctMap[aid]||(DEFAULT_VAR_ACCOUNTS.filter(function(d){return d.id===aid;})[0])||{};reconBy[aid]=(reconBy[aid]||0)+amt;if(acct.type==='revenue')reconRev+=amt;else reconExp+=amt;});});
  var tips=0;sales.forEach(function(x){tips+=Number(x.o&&x.o.tipRounding)||0;});
  // CWT withheld by a platform is a tax credit/receivable, not a P&L expense.
  // Platform VAT remains with selling costs here unless it is reclassified to recoverable input VAT in the books of record.
  var platformCosts=platformCommission+platformVat+reconExp;
  var otherExpenseTotal=expenseGroups.other.interest+expenseGroups.other.bank+expenseGroups.other.other;
  var operatingExpenseTotal=opex-otherExpenseTotal-expenseGroups.tax+totalUsage;
  var operatingProfit=gp-platformCosts-operatingExpenseTotal;
  var otherIncome=tips+reconRev,otherNet=otherIncome-otherExpenseTotal;
  var profitBeforeTax=operatingProfit+otherNet;
  var net=profitBeforeTax-expenseGroups.tax;
  return{revenue:revenue,revenueByChannel:revenueByChannel,customerDiscounts:customerDiscounts,cogs:cogs,cogsByCategory:cogsByCategory,variance:variance,totalCogs:totalCogs,gp:gp,margin:revenue>0?gp/revenue*100:0,byItem:byItem,expenseGroups:expenseGroups,opex:opex,usageByType:usageByType,totalUsage:totalUsage,platformCommission:platformCommission,platformByChannel:platformByChannel,platformGross:platformGross,platformWht:platformWht,platformVat:platformVat,platformCosts:platformCosts,operatingExpenseTotal:operatingExpenseTotal,operatingProfit:operatingProfit,otherIncome:otherIncome,otherExpenseTotal:otherExpenseTotal,otherNet:otherNet,profitBeforeTax:profitBeforeTax,reconExp:reconExp,reconRev:reconRev,reconBy:reconBy,tips:tips,net:net,uncovered:uncovered,tx:sales.length,locked:!!m.locked};
}
function itemIdsSorted(){return Object.keys(expItems).sort(function(a,b){return((expItems[a].order||0)-(expItems[b].order||0))||(expItems[a].name||'').localeCompare(expItems[b].name||'');});}
function varianceDetailHtml(mk){
  function fq(n){n=Number(n)||0;return (Math.round(n*1000)/1000).toLocaleString('en-PH');}
  var list=Object.keys(adjMap).map(function(k){return adjMap[k];}).filter(function(x){return x&&monthKey(x.ts)===mk;}).sort(function(a,b){return (b.ts||0)-(a.ts||0);});
  if(!list.length)return '<div style="padding:0.6rem 0.9rem;color:var(--tl);font-size:0.8rem;">No stock adjustments recorded this month.</div>';
  var rows=list.map(function(x){var d=new Date(x.ts);var dl=d.toLocaleDateString('en-PH',{month:'short',day:'numeric'});return '<tr><td style="padding:0.25rem 0.5rem;">'+dl+'</td><td style="padding:0.25rem 0.5rem;">'+esc(x.name||'')+'</td><td style="padding:0.25rem 0.5rem;text-align:right;">'+((Number(x.delta)||0)>0?'+':'')+fq(x.delta)+' '+esc(x.unit||'')+'</td><td style="padding:0.25rem 0.5rem;">'+esc(x.reason||'')+'</td><td style="padding:0.25rem 0.5rem;text-align:right;font-weight:600;">'+peso(x.varianceValue)+'</td></tr>';}).join('');
  return '<div style="background:#faf7f2;padding:0.4rem 0.6rem;"><table style="width:100%;border-collapse:collapse;font-size:0.76rem;"><thead><tr style="color:var(--tl);text-align:left;"><th style="padding:0.25rem 0.5rem;">Date</th><th style="padding:0.25rem 0.5rem;">Item</th><th style="padding:0.25rem 0.5rem;text-align:right;">Qty Δ</th><th style="padding:0.25rem 0.5rem;">Reason</th><th style="padding:0.25rem 0.5rem;text-align:right;">COGS impact</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
}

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
// Commission rate for the re-key hint: live POS Settings when this page already holds them, else one
// small read of posSettings/channels (bounded: two channel rows). A failed read falls back to the default rate.
// The read is cached for the page and capped at 1.5 s, so an offline device still opens the form.
var platformChannelSettingsRead=null;
function platformRateFor(ch){
  var P=window.AccazaPlatformChannels;if(!P)return Promise.resolve(0);
  if(window.__posSettings)return Promise.resolve(P.rate(ch,window.__posSettings.channels));
  var a=A();if(!a||!a.get)return Promise.resolve(P.rate(ch,null));
  if(!platformChannelSettingsRead){
    platformChannelSettingsRead=Promise.race([
      Promise.resolve(a.get(a.ref(a.db,'posSettings/channels'))).then(function(s){return s&&s.val();}),
      new Promise(function(resolve){setTimeout(function(){resolve(null);},1500);})
    ]).then(function(v){if(v==null)platformChannelSettingsRead=null;return v;},function(){platformChannelSettingsRead=null;return null;});
  }
  return platformChannelSettingsRead.then(function(v){return P.rate(ch,v);});
}
// One form at a time: a second click while the rate loads must not open a second re-key form.
var reKeyOpening=false;
function reKeyMissedOrder(ch,chLbl){
  if(reKeyOpening)return Promise.resolve();reKeyOpening=true;
  return platformRateFor(ch).then(function(rate){reKeyOpening=false;reKeyMissedOrderWithRate(ch,chLbl,rate);}).catch(function(e){reKeyOpening=false;alert('The re-key form could not open: '+((e&&e.message)||String(e))+'.');});
}
function reKeyMissedOrderWithRate(ch,chLbl,rate){
  if(!window.AccazaFormDialog){alert('Form service unavailable. Refresh the portal.');return;}
  var a=A();
  if(!a||!a.recordPlatformCatchup||!a.managerApproval){alert('Re-key service unavailable. Refresh the portal.');return;}
  // Every item is picked from the menu with its size and options, so stock and cost post in full.
  openPlatformItemPicker({a:a,esc:esc,peso:peso,channel:ch,label:chLbl,title:'Re-key a missed '+chLbl+' order',subtitle:'Pick every item on the order, with its size and options. Prices come from Channel Pricing; change any that differ on '+chLbl+'.',submitLabel:'Continue',onSubmit:function(lines,total){
    return window.AccazaFormDialog.run({
      title:'Re-key a missed '+chLbl+' order',
      subtitle:lines.length+' item line(s), '+peso(total)+'. Books revenue, commission and the receivable on the order date, and deducts the stock the items used so their cost is recorded.',
      submitLabel:'Record missed order',
      busyLabel:'Recording…',
      fields:[
        {name:'ref',label:chLbl+' order number',type:'text',required:true,maxLength:60,placeholder:(ch==='grabfood'?'GF-123456':'FP-123456')},
        {name:'date',label:'Order date',type:'date',required:true},
        {name:'gross',label:'Gross amount (₱)',type:'number',required:true,min:0.01,step:'0.01',value:total||'',help:'Must match the order on '+chLbl+'.'},
        {name:'commission',label:'Commission (₱)'+(rate?(' — about '+(rate*100).toFixed(1)+'% of gross'):''),type:'number',required:true,min:0,step:'0.01',value:rate&&total?Math.round(total*rate*100)/100:'',validate:function(v,vals){if(Number(v)>Number(vals.gross||0)+0.009)return 'Commission cannot exceed the gross amount.';}},
        {name:'reference',label:'Reference / reason (audit trail)',type:'text',required:true,maxLength:200,value:'Missed '+chLbl+' order — late entry'}
      ]
    },function(v){
      return a.managerApproval('rekey_platform_order',v.ref,Number(v.gross),v.reference).then(function(ap){
        return a.recordPlatformCatchup({channel:ch,platformRef:v.ref,date:v.date,gross:Number(v.gross),commission:Number(v.commission),commissionRate:rate,reference:v.reference,lineItems:lines,approvalId:ap.approvalId});
      }).then(function(r){return (r&&r.data)||r||{};});
    });
  }}).then(function(d){
    if(!d)return;
    refreshPayoutPeriod();
    alert('Recorded missed '+chLbl+' order '+(d.platformRef||'')+'. Net receivable '+peso(d.net||0)+' posted and now appears as unsettled.');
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
    submitLabel:'Request approval & void',
    busyLabel:'Voiding…',
    fields:[{name:'accountingDate',label:'Posting date (original sale date)',type:'date',required:true,min:postingDate,max:postingDate,value:postingDate,help:'A void always posts on the sale date so Finance Books and Admin net sales agree.'},{name:'reason',label:'Void reason',type:'textarea',required:true,maxLength:300,placeholder:'e.g. Duplicate of GF-855'},{name:'confirmed',label:'I confirm this order should be voided',type:'checkbox',required:true}]
  },function(v){
    var change={accountingDate:v.accountingDate,amount:amount,reason:v.reason};return a.managerApproval('void',orderId,amount,v.reason,{change:change}).then(function(ap){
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
    submitLabel:'Request approval & reverse',
    busyLabel:'Reversing…',
    fields:[{name:'accountingDate',label:'Posting date',type:'date',required:true,max:window.AccazaDate.key(),value:window.AccazaDate.key()},{name:'reason',label:'Reversal reason',type:'textarea',required:true,maxLength:300,placeholder:'e.g. Wrong actual amount / orders included by mistake'},{name:'confirmed',label:'I understand the orders return to unsettled and the posting is reversed',type:'checkbox',required:true}]
  },function(v){
    var change={accountingDate:v.accountingDate,amount:0,reason:v.reason};return a.managerApproval('reverse_platform_payout',payoutId,null,v.reason,{change:change}).then(function(ap){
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
    return window.AccazaFormDialog.run({title:'Correct '+found.platformRef+' before settlement',subtitle:'Current gross '+peso(found.gross)+'. Correct the platform reference and verified statement figures. Amount changes update Finance Books; reference-only changes are audit-only. Items, COGS, and inventory do not change.',submitLabel:'Approve & correct',busyLabel:'Posting correction…',fields:[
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
      return a.managerApproval('correct_platform_presettlement',found.orderId,difference,v.reason).then(function(ap){return a.correctPlatformPresettlement({action:'correct',channel:ch,platformRef:found.platformRef,newPlatformRef:v.newPlatformRef,gross:Number(v.gross),commission:Number(v.commission),merchantPromo:Number(v.merchantPromo),deliveryFeeDiscount:Number(v.deliveryFeeDiscount),adsMarketing:Number(v.adsMarketing),marketingFee:Number(v.marketingFee),reason:v.reason,approvalId:ap.approvalId});}).then(function(r){return(r&&r.data)||r||{};});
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
      return window.AccazaFormDialog.run({title:'Add missed item to '+found.platformRef,subtitle:'Recorded gross '+peso(found.gross)+' + '+peso(total)+' = '+peso(Number(found.gross)+total)+'. The new total must match '+chLbl+'. The order keeps its number and shift.',submitLabel:'Approve & add',busyLabel:'Posting sale, stock and cost…',fields:[
        {name:'commission',label:'Commission on the added items (₱)',type:'number',required:true,min:0,step:'0.01',value:Math.round(total*rate*100)/100,help:'Filled in at this order\'s own rate.',validate:function(v){return Number(v)>total+0.009?'Commission cannot exceed the price of the items.':'';}},
        {name:'reason',label:'Reason',type:'text',required:true,maxLength:300,value:'Item missed by the cashier'},
        {name:'included',label:'The recorded gross already includes these items',type:'checkbox',help:'Tick only if the amount was corrected earlier. The sale stays the same; only stock and cost post.'}
      ]},function(v){
        var commission=Number(v.commission),cents=function(n){return Math.round(n*100)/100;},net=v.included?0:cents(total-commission-share(found.wht,total)-share(found.vat,total));
        return a.managerApproval('correct_platform_presettlement',found.orderId,net,v.reason).then(function(ap){return a.correctPlatformPresettlement({action:'add_items',requestId:requestId,channel:ch,platformRef:found.platformRef,lineItems:lines,commission:commission,amountAlreadyIncluded:!!v.included,reason:v.reason,approvalId:ap.approvalId});}).then(unwrap);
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
      var approvalChange={channel:ch,periodStart:(poFrom||''),periodEnd:(poTo||''),actualPayout:actual,allocations:allocs,loanRepayment:loanRepayment,orderIds:selected.map(function(e){return e.o.id||e.key;}),payoutDate:v.payoutDate,platformStatementReference:v.platformStatementReference||'',destinationAccountId:v.destinationAccountId||'',depositReference:v.depositReference||''};return a2.managerApproval('settle_platform_payout',pid,actual,'Settle '+chLbl+' payout',{change:approvalChange}).then(function(ap){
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

// Audit A-08: the P&L compares two months, so it depends on records from the start of the previous month.
if(typeof window!=='undefined')(window.AccazaReportStart=window.AccazaReportStart||{}).pnl=function(){return Date.parse(prevMonthKey(pnlMonth||monthKey(Date.now()))+'-01T00:00:00+08:00');};
function renderPnl(){
  var root=document.getElementById('pnlRoot');if(!root)return;
  if(!pnlMonth)pnlMonth=monthKey(Date.now());
  var cur=pnlFor(pnlMonth), pmk=prevMonthKey(pnlMonth), prev=pnlFor(pmk);
  var locked=cur.locked, ids=itemIdsSorted();
  function vrow(label,c,p,bold){var dv=c-p;var dp=p!==0?dv/Math.abs(p)*100:(c!==0?100:0);return '<tr'+(bold?' class="tot"':'')+'><td>'+esc(label)+'</td><td class="r">'+peso(c)+'</td><td class="r">'+peso(p)+'</td><td class="r '+(dv>0?'az-up':dv<0?'az-down':'az-flat')+'">'+(p!==0||c!==0?pct(dp):'\u2014')+'</td></tr>';}
  function reconClass(x,kind){var t=0;varAccounts().forEach(function(ac){if(ac.type==='revenue')return;var isKind=kind==='ads'?/advert|marketing|promo/i.test(ac.name||''):kind==='delivery'?/deliver|logistic|rider/i.test(ac.name||''):(!/advert|marketing|promo|deliver|logistic|rider/i.test(ac.name||''));if(isKind)t+=Number((x.reconBy||{})[ac.id])||0;});return t;}
  function opexRows(c,p){var out='';PNL_OPEX_LINES.forEach(function(x){out+=vrow(x.label,-(c.expenseGroups.operating[x.id]||0),-(p.expenseGroups.operating[x.id]||0));});var co=(c.expenseGroups.operating.other||0)+c.totalUsage,po=(p.expenseGroups.operating.other||0)+p.totalUsage;out+=vrow('Other identified operating expenses',-co,-po);return out;}
  var html='<div class="pz-h">\ud83d\udcb0 Profit &amp; Loss</div><p class="pz-sub">Management P&amp;L. Revenue = net sales \u00b7 COGS from recipe costs \u00b7 platform selling costs shown separately from operating overhead. Netsuite/Xero remain the books of record.</p>';
  html+='<div style="margin-bottom:1rem;display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;"><span class="pz-lbl" style="margin:0;">Month</span><input type="month" class="pz-in" id="pnlMonth" value="'+pnlMonth+'" style="width:auto;"/>'+(locked?'<span style="font-size:0.75rem;color:#2a9d5c;font-weight:600;">\ud83d\udd12 Saved</span>':'<span style="font-size:0.75rem;color:#e67e00;font-weight:600;">\u270f\ufe0f Draft \u2014 not saved</span>')+'<button class="pz-btn sec" id="pnlExport" style="padding:0.35rem 0.8rem;margin-left:auto;">\u2b07 Export CSV</button></div>';
  html+='<div class="pz-card" style="margin-bottom:1.2rem;"><table class="pnl-tbl"><thead><tr><th>'+esc(monthLabel(pnlMonth))+'</th><th>This month</th><th>'+esc(monthLabel(pmk))+'</th><th>Var</th></tr></thead><tbody>'
    +'<tr class="head"><td>Revenue</td><td></td><td></td><td></td></tr>'
    +vrow('In-store sales',cur.revenueByChannel.instore,prev.revenueByChannel.instore)
    +vrow('Online orders — Grab',cur.revenueByChannel.grabfood,prev.revenueByChannel.grabfood)
    +vrow('Online orders — Foodpanda',cur.revenueByChannel.foodpanda,prev.revenueByChannel.foodpanda)
    +vrow('Other online orders',cur.revenueByChannel.online,prev.revenueByChannel.online)
    +vrow('Less: Restaurant-funded customer discounts',-cur.customerDiscounts,-prev.customerDiscounts)
    +vrow('Total net revenue',cur.revenue,prev.revenue,true)
    +'<tr class="head"><td>Cost of sales</td><td></td><td></td><td></td></tr>'
    +vrow('Food ingredients',-cur.cogsByCategory.food,-prev.cogsByCategory.food)
    +vrow('Beverage ingredients',-cur.cogsByCategory.beverage,-prev.cogsByCategory.beverage)
    +vrow('Packaging',-cur.cogsByCategory.packaging,-prev.cogsByCategory.packaging)
    +vrow('Direct kitchen labor, if applicable',-cur.cogsByCategory.directLabor,-prev.cogsByCategory.directLabor)
    +vrow('Unallocated recipe costs',-cur.cogsByCategory.unallocated,-prev.cogsByCategory.unallocated)
    +'<tr><td>Consumption variance <button class="pz-btn sec" id="pnlVarBtn" style="padding:0.05rem 0.5rem;font-size:0.72rem;margin-left:0.4rem;">details</button></td><td class="r">'+peso(-cur.variance)+'</td><td class="r">'+peso(-prev.variance)+'</td><td class="r">'+((cur.variance!==0||prev.variance!==0)?pct(prev.variance!==0?((cur.variance-prev.variance)/Math.abs(prev.variance)*100):(cur.variance!==0?100:0)):'—')+'</td></tr>'
    +'<tr id="pnlVarDetail" style="display:none;"><td colspan="4" style="padding:0;">'+varianceDetailHtml(pnlMonth)+'</td></tr>'
    +vrow('Total cost of sales',-cur.totalCogs,-prev.totalCogs,true)
    +vrow('Gross profit',cur.gp,prev.gp,true)
    +'<tr><td style="color:var(--tl);font-size:0.78rem;">Gross margin</td><td class="r" style="color:var(--tl);">'+(Math.round(cur.margin*10)/10)+'%</td><td class="r" style="color:var(--tl);">'+(Math.round(prev.margin*10)/10)+'%</td><td></td></tr>'
    +'<tr class="head"><td>Selling and platform expenses</td><td></td><td></td><td></td></tr>'
    +vrow('Grab commission, including non-recoverable VAT',-cur.platformByChannel.grabfood,-prev.platformByChannel.grabfood)
    +vrow('Foodpanda commission, including non-recoverable VAT',-cur.platformByChannel.foodpanda,-prev.platformByChannel.foodpanda)
    +vrow('Platform advertising and promotions',-reconClass(cur,'ads'),-reconClass(prev,'ads'))
    +vrow('Delivery charges absorbed by the restaurant',-reconClass(cur,'delivery'),-reconClass(prev,'delivery'))
    +((reconClass(cur,'other')||reconClass(prev,'other'))?vrow('Other platform expenses',-reconClass(cur,'other'),-reconClass(prev,'other')):'')
    +vrow('Total selling and platform expenses',-cur.platformCosts,-prev.platformCosts,true)
    +'<tr class="head"><td>Operating expenses</td><td></td><td></td><td></td></tr>'
    +opexRows(cur,prev)
    +vrow('Total operating expenses',-cur.operatingExpenseTotal,-prev.operatingExpenseTotal,true)
    +vrow('Operating profit',cur.operatingProfit,prev.operatingProfit,true)
    +'<tr class="head"><td>Other income / expenses</td><td></td><td></td><td></td></tr>'
    +vrow('Interest expense',-cur.expenseGroups.other.interest,-prev.expenseGroups.other.interest)
    +vrow('Bank charges',-cur.expenseGroups.other.bank,-prev.expenseGroups.other.bank)
    +vrow('Other income',cur.otherIncome,prev.otherIncome)
    +((cur.expenseGroups.other.other||prev.expenseGroups.other.other)?vrow('Other expenses',-cur.expenseGroups.other.other,-prev.expenseGroups.other.other):'')
    +vrow('Total other income / expenses',cur.otherNet,prev.otherNet,true)
    +vrow('Profit before tax',cur.profitBeforeTax,prev.profitBeforeTax,true)
    +vrow('Income-tax expense',-cur.expenseGroups.tax,-prev.expenseGroups.tax)
    +vrow('Net profit',cur.net,prev.net,true)
    +((cur.platformWht||prev.platformWht)?vrow('Memo: creditable withholding tax (not an expense)',cur.platformWht,prev.platformWht):'')
    +'</tbody></table>'
    +((cur.platformGross||0)>0?'<p class="az-note" style="margin-top:0.5rem;">Revenue includes '+peso(cur.platformGross)+' platform gross (Grab/Panda). Commission and platform-service VAT are shown as selling expenses. Creditable withholding tax is excluded from profit and shown as a memo tax credit; confirm recoverability from the platform statement/BIR Form 2307. If the business claims input VAT, reclassify qualifying platform VAT to input VAT in the books of record.</p>':'')
    +(cur.uncovered>0?'<p class="az-note" style="margin-top:0.5rem;">\u26a0\ufe0f '+cur.uncovered+' sale(s) this month have items without a costed recipe \u2014 COGS is understated for those.</p>':'')
    +'</div>';
  html+='<div class="az-sec">Overhead expenses \u2014 '+esc(monthLabel(pnlMonth))+(locked?' <span style="color:#2a9d5c;font-size:0.8rem;">(saved)</span>':'')+'</div>';
  html+='<div class="pz-card"><table class="pz-tbl"><thead><tr><th>Expense item</th><th style="width:170px;">Amount \u20b1</th><th></th></tr></thead><tbody>'
    +(ids.length?ids.map(function(id){var amt=(cur.byItem[id]&&cur.byItem[id].amount)||0;return '<tr><td>'+esc(expItems[id].name)+'</td><td><input class="pz-in" type="number" step="any" data-amt="'+id+'" value="'+(amt||'')+'"'+(locked?' disabled':'')+' style="text-align:right;"/></td><td><button class="pz-btn warn" style="padding:0.2rem 0.5rem;" data-itemdel="'+id+'"'+(locked?' disabled':'')+'>\u2715</button></td></tr>';}).join(''):'<tr><td colspan="3" class="az-note" style="padding:0.8rem;">No expense items yet. Add your overhead items below (e.g. Rent, Electricity, Salaries).</td></tr>')
    +'<tr class="tot"><td>Total overhead</td><td class="r" id="ovTotal">'+peso(cur.opex)+'</td><td></td></tr>'
    +'</tbody></table>'
    +'<div style="margin-top:0.7rem;display:flex;gap:0.5rem;align-items:end;flex-wrap:wrap;">'
    +'<div><span class="pz-lbl">Add expense item</span><input class="pz-in" id="pnlExpName" placeholder="e.g. Electricity" style="width:200px;"/></div><button class="pz-btn sec" id="addItemBtn">+ Add item</button>'
    +'<div style="margin-left:auto;">'+(locked?'<button class="pz-btn" id="reopenBtn">\ud83d\udd13 Re-open to amend</button>':'<button class="pz-btn ok" id="saveBtn">\ud83d\udcbe Save month</button>')+'</div>'
    +'</div></div>';
  root.innerHTML=html;
  var _vb=document.getElementById('pnlVarBtn'); if(_vb)_vb.onclick=function(){var d=document.getElementById('pnlVarDetail'); if(d)d.style.display=(d.style.display==='none'?'table-row':'none');};
  document.getElementById('pnlMonth').onchange=function(){pnlMonth=this.value;renderPnl();};
  document.getElementById('pnlExport').onclick=function(){exportPnl(cur,prev,pmk,ids);};
  function recalcTotal(){var t=0;root.querySelectorAll('[data-amt]').forEach(function(i){t+=Number(i.value)||0;});var el=document.getElementById('ovTotal');if(el)el.textContent=peso(t);}
  root.querySelectorAll('[data-amt]').forEach(function(i){i.oninput=recalcTotal;});
  var addB=document.getElementById('addItemBtn');if(addB)addB.onclick=function(){var nm=(document.getElementById('pnlExpName').value||'').trim();if(!nm){alert('Type an item name first.');return;}var a=A();a.set(a.ref(a.db,'expenseItems/'+uid('ei_')),{name:nm,order:Object.keys(expItems).length,ts:Date.now()}).then(function(){document.getElementById('pnlExpName').value='';}).catch(function(e){alert('Could not add item: '+((e&&e.code)||e)+'. If PERMISSION_DENIED: re-publish the database rules and log in with your EMAIL, not the old username.');});};
  var saveB=document.getElementById('saveBtn');if(saveB)saveB.onclick=function(){var amounts={};root.querySelectorAll('[data-amt]').forEach(function(i){amounts[i.getAttribute('data-amt')]=Number(i.value)||0;});var a=A();a.set(a.ref(a.db,'monthlyExpenses/'+pnlMonth),{locked:true,amounts:amounts,savedAt:Date.now()}).then(function(){renderPnl();}).catch(function(e){alert('Could not save: '+((e&&e.code)||e)+'. If PERMISSION_DENIED: re-publish the database rules and log in with your EMAIL.');});};
  var reB=document.getElementById('reopenBtn');if(reB)reB.onclick=function(){if(!confirm('Re-open '+monthLabel(pnlMonth)+' to amend the figures?'))return;var a=A();a.update(a.ref(a.db,'monthlyExpenses/'+pnlMonth),{locked:false}).then(function(){renderPnl();});};
  root.querySelectorAll('[data-itemdel]').forEach(function(b){b.onclick=function(){var id=b.getAttribute('data-itemdel');if(!confirm('Remove "'+(expItems[id]?expItems[id].name:'')+'" from the item list? It is removed from every month.'))return;var a=A();a.remove(a.ref(a.db,'expenseItems/'+id));};});
}
function exportPnl(cur,prev,pmk,ids){exportPnlCsv(cur,prev,pmk,ids,{coverage:(window.AccazaReportCoverage&&window.AccazaReportCoverage('pnl')||{}).text||'',monthLabel:monthLabel,pnlMonth:pnlMonth,varAccounts:varAccounts,PNL_OPEX_LINES:PNL_OPEX_LINES});}

/* ══════════ STOCK VALUE / STOCK CARD ══════════ */
function svRange(){var f=svFrom,t=svTo;if(!f&&!t){t=businessDate(Date.now());f=t.slice(0,7)+'-01';}return {f:f||'',t:t||''};}
function fq(n){n=Number(n)||0;return (Math.round(n*1000)/1000).toLocaleString('en-PH');}
function invItems(){return Object.keys(invMap).map(function(k){return Object.assign({id:k},invMap[k]);}).sort(function(a,b){return (a.name||'').localeCompare(b.name||'');});}
function tsToDate(ts){return businessDate(ts||0);}
function inRng(d,rng){return (!rng.f||d>=rng.f)&&(!rng.t||d<=rng.t);}
function itemPeriod(id,cost,rng){var pQ=0,pV=0,uQ=0;
  Object.keys(receiptsMap).forEach(function(k){var r=receiptsMap[k];if(!r||r.ing!==id)return;var d=r.date||tsToDate(r.ts);if(inRng(d,rng)){pQ+=Number(r.qty)||0;pV+=Number(r.total)||0;}});
  [ordersMap,archMap].forEach(function(m){Object.keys(m).forEach(function(k){var o=m[k],usage=o.correctedInventoryUsage||o.inventoryUsage;if(!isSale(o)||!usage||!usage[id])return;var d=tsToDate(o.timestamp||Date.parse(o.date)||0);if(inRng(d,rng))uQ+=Number(usage[id])||0;});});
  Object.keys(usageMap).forEach(function(k){var u=usageMap[k];if(!u||u.reversed||!u.usage||!u.usage[id])return;var d=tsToDate(u.ts);if(inRng(d,rng))uQ+=Number(u.usage[id])||0;});
  return {pQ:pQ,pV:pV,uQ:uQ,uV:uQ*(Number(cost)||0)};
}
function itemMovements(id){
  var cost=Number((invMap[id]||{}).cost)||0;var out=[];
  /* A line removed by Amend is no longer part of the purchase (qty 0), so it has no row. A voided
     purchase keeps its receipt row, marked voided, plus a Void row on the void's posting date. */
  Object.keys(receiptsMap).forEach(function(k){var r=receiptsMap[k];if(!r||r.ing!==id||r.removed||!(Number(r.qty)>0))return;var label=(r.supplier?' · '+r.supplier:'')+(r.brand?' · '+r.brand:'')+(r.ref?' · '+r.ref:'');out.push({ts:r.ts||Date.parse(r.date)||0,date:r.date||tsToDate(r.ts),type:'Purchase'+label+(r.reversed?' (voided)':'')+(r.editRevision?' (amended)':''),in:Number(r.qty)||0,out:0});if(r.reversed){var vd=r.reversalAccountingDate||tsToDate(r.reversedAt);out.push({ts:Math.max(Number(r.ts)||0,new Date(vd+'T12:00:00').getTime()||0)+1,date:vd,type:'Void'+label,in:0,out:Number(r.qty)||0});}});
  Object.keys(adjMap).forEach(function(k){var x=adjMap[k];if(!x||x.ing!==id)return;var dl=Number(x.delta)||0;out.push({ts:x.ts||0,date:tsToDate(x.ts),type:'Adjust · '+(x.reason||''),in:dl>0?dl:0,out:dl<0?-dl:0});});
  Object.keys(usageMap).forEach(function(k){var u=usageMap[k];if(!u||u.reversed||!u.usage||!u.usage[id])return;out.push({ts:u.ts||0,date:tsToDate(u.ts),type:'Usage · '+(u.kindName||u.kind||''),in:0,out:Number(u.usage[id])||0});});
  var byDay={};[ordersMap,archMap].forEach(function(m){Object.keys(m).forEach(function(k){var o=m[k],usage=o.correctedInventoryUsage||o.inventoryUsage;if(!isSale(o)||!usage||!usage[id])return;var day=tsToDate(o.timestamp||Date.parse(o.date)||0);byDay[day]=(byDay[day]||0)+(Number(usage[id])||0);});});
  Object.keys(byDay).forEach(function(day){out.push({ts:new Date(day+'T12:00:00').getTime(),date:day,type:'Sales usage',in:0,out:byDay[day]});});
  out.sort(function(a,b){return (a.ts||0)-(b.ts||0);});return out;
}
function roundQty(n){return Math.round((Number(n)||0)*1000)/1000;}
function isWasteMovement(m){return /waste|wastage|spoil|expired|damage|variance|shrink|adjust/i.test(String(m.type||''));}
function itemReconciliation(id,rng){
  var movements=itemMovements(id);var current=Number((invMap[id]||{}).stock)||0;
  var fromTs=rng.f?localDateValue(rng.f):-Infinity;var toTs=rng.t?addDays(localDateValue(rng.t),1):Infinity;
  var ending=current;
  movements.forEach(function(m){if((Number(m.ts)||0)>=toTs)ending-=((Number(m.in)||0)-(Number(m.out)||0));});
  var received=0,issued=0,adjustment=0;
  movements.forEach(function(m){var ts=Number(m.ts)||0;if(ts<fromTs||ts>=toTs)return;
    if(/^Purchase/i.test(m.type||''))received+=Number(m.in)||0;
    else if(/^Void/i.test(m.type||''))received-=Number(m.out)||0;
    else if(isWasteMovement(m))adjustment+=(Number(m.in)||0)-(Number(m.out)||0);
    else issued+=Number(m.out)||0;
  });
  ending=roundQty(ending);received=roundQty(received);issued=roundQty(issued);adjustment=roundQty(adjustment);
  return {beginning:roundQty(ending-received+issued-adjustment),received:received,issued:issued,adjustment:adjustment,ending:ending};
}
function signedQty(n){n=roundQty(n);return n?(n>0?'+':'')+fq(n):'—';}
function inventoryBooksReconciliation(summaries,rng){
  var itemRows=summaries.map(function(x){return{id:x.item.id,name:x.item.name,inventoryAccount:x.item.inventoryAccount,quantity:x.flow.ending,unitCost:Number(x.item.cost)||0};});
  var journal=inventoryBooksEntriesThrough(rng.t);if(!journal)return null;
  return reconcileInventoryBooks(itemRows,journal,rng.t||'9999-12-31');
}
function inventoryBooksMonthKey(){var d=window.AccazaDate&&window.AccazaDate.key?window.AccazaDate.key():new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());return String(d).slice(0,7);}
// Monthly totals before the cutoff month plus that month's rows (live for this month; read once for a past month). Null while loading.
function inventoryBooksEntriesThrough(cutoff){
  var today=inventoryBooksMonthKey(),cut=/^\d{4}-\d{2}-\d{2}$/.test(String(cutoff||''))?String(cutoff):'',month=cut?cut.slice(0,7):today,live=today;
  Object.keys(inventoryBooksJournal).forEach(function(k){var m=String((inventoryBooksJournal[k]||{}).date||'').slice(0,7);if(/^\d{4}-\d{2}$/.test(m)&&m<live)live=m;});
  if(month>=live)return journalBasisThrough(inventoryBooksMonthly,inventoryBooksJournal,cut||month+'-31');
  var key=cut+'|'+JSON.stringify(inventoryBooksMonthly[month]||{}),A=window.__accaza;
  if(inventoryBooksPastMonth.key!==key&&A&&A.readBooksJournalRange){inventoryBooksPastMonth={key:key,rows:null};A.readBooksJournalRange(month+'-01',cut).then(function(rows){if(inventoryBooksPastMonth.key!==key)return;inventoryBooksPastMonth.rows=rows||{};if(isTab('stockvalue'))renderStockValue();}).catch(function(e){console.error('Stock value journal month load failed',e);if(inventoryBooksPastMonth.key===key)inventoryBooksPastMonth={key:'',rows:null};});}
  return inventoryBooksPastMonth.key===key&&inventoryBooksPastMonth.rows?journalBasisThrough(inventoryBooksMonthly,inventoryBooksPastMonth.rows,cut):null;
}
function inventoryReconciliationActionHtml(recon){
  if(recon.balanced)return '';
  var uNote=recon.unmappedCount+' stock item(s) unmapped. Map them first.';
  var blk=function(t,r){return '<div class="az-note az-warn"><b>'+t+':</b> blocked — '+r+'</div>';};
  var openLbl='Post / re-post beginning inventory',glLbl='Post current count variance';
  var openHtml=canPostOpeningBalance(recon)?'<button class="pz-btn ok" id="inventoryOpeningBalanceBtn">'+openLbl+' → Owner\'s Capital</button>':blk(openLbl,uNote);
  var glReason=recon.unmappedCount>0?uNote:('1290 Clearing carries '+peso(recon.clearingBalance)+' — post/re-post opening balance, or fix receiving.');
  var glHtml=canPostReconciliationAdjustment(recon)?'<button class="pz-btn" id="inventoryAutoAdjustBtn">'+glLbl+' → Gain / (Loss)</button>':blk(glLbl,glReason);
  return '<div style="margin-top:.75rem;display:flex;gap:.5rem;flex-wrap:wrap;">'+openHtml+glHtml+'<div class="az-note" style="width:100%;margin-top:.1rem;"><b>Choose by source:</b> beginning stock belongs to Owner\'s Capital and never affects profit. Use Gain / (Loss) only for a verified physical-count or valuation difference after operations began. Both actions preserve quantities and create dated audit references.</div></div>';
}
function inventoryReconciliationHtml(recon,ready,history){
  if(!ready)return '<div class="pz-card" style="margin-bottom:0.8rem;border-left:4px solid #b08d57;"><b>Inventory-to-Books reconciliation</b><div class="az-note" style="margin-top:0.35rem;">Preparing the authoritative Finance Books journal… No partial balance is presented as final.</div></div>';
  var roundingOnly=recon.balanced&&Math.abs(recon.totals.difference)>=0.005,status=recon.balanced?'<span style="color:#267354;">✓ Reconciled'+(roundingOnly?' · within ₱0.01 rounding tolerance':'')+'</span>':'<span style="color:#b44336;">⚠ Not reconciled</span>';
  var rows=recon.rows.map(function(r){var diff=r.difference,within=r.withinTolerance===true,meaning=Math.abs(diff)<0.005?'Balanced':(within?'Within rounding tolerance':(diff>0?'Stock valuation is higher':'Books balance is higher'));return '<tr><td><b>'+esc(r.code)+'</b> · '+esc(r.name)+'</td><td class="r">'+r.itemCount+'</td><td class="r">'+peso(r.stockValue)+'</td><td class="r">'+peso(r.booksValue)+'</td><td class="r" style="font-weight:700;color:'+(within?'#267354':'#b44336')+';">'+peso(diff)+'</td><td>'+meaning+'</td></tr>';}).join('');
  var action=inventoryReconciliationActionHtml(recon);
  return '<div class="pz-card" style="margin-bottom:0.8rem;"><div style="display:flex;justify-content:space-between;gap:0.6rem;flex-wrap:wrap;"><div><b>Inventory-to-Books reconciliation</b><div class="az-note">As of the selected To date · Difference = stock-item valuation − Finance Books balance.</div></div><div style="font-weight:700;">'+status+'</div></div><div style="overflow-x:auto;margin-top:0.7rem;"><table class="pz-tbl"><thead><tr><th>Inventory account</th><th class="r">Items</th><th class="r">Stock valuation</th><th class="r">Books balance</th><th class="r">Difference</th><th>Meaning</th></tr></thead><tbody>'+rows+'<tr style="font-weight:700;"><td>TOTAL</td><td></td><td class="r">'+peso(recon.totals.stockValue)+'</td><td class="r">'+peso(recon.totals.booksValue)+'</td><td class="r">'+peso(recon.totals.difference)+'</td><td>'+(recon.balanced?'Balanced':'Requires reconciliation')+'</td></tr></tbody></table></div><div class="az-note" style="margin-top:0.65rem;">Positive difference means stock valuation exceeds Books and needs an inventory debit or source repair. Negative difference means Books exceeds physical stock. Unmapped items: '+recon.unmappedCount+' · Receiving clearing 1290: '+peso(recon.clearingBalance)+'.</div>'+action+'</div>';
}
function postInventoryOpeningBalance(rng,btn){
  if(rng.t!==tsToDate(Date.now())){alert('Set the To date to today before posting the current opening inventory balance.');return;}
  var commandId=uid('invopen_');btn.disabled=true;btn.textContent='Preparing server preview\u2026';
  A().postFinancialCommand({action:'inventory_opening_balance',commandId:commandId,preview:true,date:rng.t}).then(function(r){r=r&&r.data?r.data:r||{};
    var reposting=!!r.alreadyPosted;
    var active=(r.rows||[]).filter(function(x){return Math.abs(Number(x.difference)||0)>=.005;}),
        detail=active.map(function(x){return x.code+' '+(x.difference>0?'Debit ':'Credit ')+peso(Math.abs(x.difference));}).join('\n'),
        offset=(r.totalDifference>=0?'Credit ':'Debit ')+peso(Math.abs(r.totalDifference));
    var message=(reposting?'RE-POST opening inventory balance? This reverses the prior opening and posts a clean one so Books match physical stock.':'Post the ONE-TIME opening inventory balance?')
      +'\n\nStock value: '+peso(r.totalStock)+'\nBooks before: '+peso(r.totalBooks)+'\nNet adjustment: '+peso(r.totalDifference)+'\n\n'+detail+'\n3900/Opening equity '+offset;
    if(!confirm(message)){btn.disabled=false;btn.textContent='Post / re-post opening inventory balance';return null;}
    btn.textContent=reposting?'Re-posting\u2026':'Posting\u2026';
    var payload=reposting?{action:'inventory_opening_balance_repost',commandId:commandId,date:rng.t}:{action:'inventory_opening_balance',commandId:commandId,date:rng.t,expectedDifference:r.totalDifference};
    return A().postFinancialCommand(payload);
  }).then(function(r){if(!r)return;r=r&&r.data?r.data:r||{};alert('Opening inventory balance '+(r.reposted?'re-posted':'posted')+'.\nAdjustment: '+peso(r.adjustment)+'\nJournal: '+((window.AccazaRef&&(AccazaRef.text(r.documentNo)||AccazaRef.movementById(r.movementId)))||'posted')+'\n\nFinance Books will refresh automatically.');}).catch(function(e){alert('Opening inventory balance was not posted: '+((e&&e.message)||(e&&e.code)||e));btn.disabled=false;btn.textContent='Post / re-post opening inventory balance';});
}
function autoAdjustInventoryReconciliation(rng,btn){
  if(rng.t!==tsToDate(Date.now())){alert('Set the To date to today before auto-adjusting the current inventory reconciliation.');return;}
  var commandId=uid('invrecon_');btn.disabled=true;btn.textContent='Checking current variance…';
  A().postFinancialCommand({action:'inventory_reconciliation_adjustment',commandId:commandId,preview:true,date:rng.t,adjustmentPurpose:'current-reconciliation',classificationConfirmed:true}).then(function(r){r=r&&r.data?r.data:r||{};
    var active=(r.adjustmentRows||[]).filter(function(x){return Math.abs(Number(x.difference)||0)>=.005;}),legacyGain=Math.abs(Number(r.legacyGainBalance)||0);
    if(!active.length&&legacyGain<.005){alert('Inventory and Finance Books are already reconciled.');return null;}
    var detail=active.map(function(x){return x.code+' '+(x.difference>0?'increase ':'decrease ')+peso(Math.abs(x.difference));}).join('\n');
    if(legacyGain>=.005)detail+=(detail?'\n':'')+'Consolidate legacy 4995 into 5905 '+peso(legacyGain);
    if(!confirm('Auto-adjust this inventory variance?\n\n'+detail+'\n\nThis does not change stock quantity or opening balance. It posts one dated Finance adjustment with a permanent audit reference.'))return null;
    btn.textContent='Posting current variance…';return A().postFinancialCommand({action:'inventory_reconciliation_adjustment',commandId:commandId,date:rng.t,expectedFingerprint:r.fingerprint,adjustmentPurpose:'current-reconciliation',classificationConfirmed:true});
  }).then(function(r){if(!r){btn.disabled=false;btn.textContent='Post current count variance → Gain / (Loss)';return;}r=r&&r.data?r.data:r||{};alert((r.duplicate?'Existing':'New')+' current inventory reconciliation recorded.\nJournal: '+((window.AccazaRef&&(AccazaRef.text(r.documentNo)||AccazaRef.movementById(r.movementId)))||'posted')+'\n\nFinance Books will refresh automatically.');}).catch(function(e){alert('Current inventory variance was not posted: '+((e&&e.message)||(e&&e.code)||e));btn.disabled=false;btn.textContent='Post current count variance → Gain / (Loss)';});
}
function renderStockValue(){
  var root=document.getElementById('stockValueRoot');if(!root)return;
  var rng=svRange();var items=invItems();
  var summaries=items.map(function(i){return {item:i,flow:itemReconciliation(i.id,rng)};});
  var history={loaded:Object.keys(inventoryBooksJournal).length,hasOlder:false};
  var recon=inventoryBooksLoaded?inventoryBooksReconciliation(summaries,rng):null;
  var reconReady=!!recon;
  var totalValue=summaries.reduce(function(s,x){return s+x.flow.ending*(Number(x.item.cost)||0);},0);
  var periodPurch=0;Object.keys(receiptsMap).forEach(function(k){var r=receiptsMap[k];if(!r||r.reversed||r.removed)return;var d=r.date||tsToDate(r.ts);if(inRng(d,rng))periodPurch+=Number(r.total)||0;});
  var periodUse=0;[ordersMap,archMap].forEach(function(m){Object.keys(m).forEach(function(k){var o=m[k];if(!isSale(o))return;var d=tsToDate(o.timestamp||Date.parse(o.date)||0);if(inRng(d,rng))periodUse+=Number(o.cogsSnapshot)||0;});});
  Object.keys(usageMap).forEach(function(k){var u=usageMap[k];if(!u||u.reversed)return;var d=tsToDate(u.ts);if(inRng(d,rng))periodUse+=Number(u.cost)||0;});
  var rows=summaries.map(function(x){var i=x.item,f=x.flow,cost=Number(i.cost)||0,val=f.ending*cost,unit=esc(i.unit||'');
    return '<tr><td><b>'+esc(i.name)+'</b><div class="az-note">'+unit+'</div></td><td class="r">'+fq(f.beginning)+'</td><td class="r" style="color:#267354;font-weight:600;">'+(f.received?fq(f.received):'—')+'</td><td class="r" style="color:#b44336;font-weight:600;">'+(f.issued?fq(f.issued):'—')+'</td><td class="r" style="color:#9a6700;font-weight:600;">'+signedQty(f.adjustment)+'</td><td class="r" style="font-weight:700;">'+fq(f.ending)+'</td><td class="r">'+peso(val)+'</td><td class="r">'+peso(cost)+'</td><td class="r"><button class="pz-btn sec" data-svcard="'+esc(i.id)+'" style="padding:0.2rem 0.55rem;white-space:nowrap;">Stock card</button></td></tr>';
  }).join('');
  var html='<div class="pz-h">📊 Inventory</div><p class="pz-sub">Financial inventory reconciliation for the selected period. Beginning balance + stock received − stock issued or consumed ± adjustment and wastage = ending balance. Ending value uses the current cost per unit.</p>'
    +'<div style="display:flex;gap:0.7rem;flex-wrap:wrap;margin-bottom:0.8rem;">'
      +'<div class="pz-card" style="flex:1;min-width:170px;"><div style="font-size:0.72rem;color:var(--tl);">Ending inventory value</div><div style="font-size:1.25rem;font-weight:700;color:var(--bd);">'+peso(totalValue)+'</div></div>'
      +'<div class="pz-card" style="flex:1;min-width:170px;"><div style="font-size:0.72rem;color:var(--tl);">Purchases (period)</div><div style="font-size:1.25rem;font-weight:700;color:#2a9d5c;">'+peso(periodPurch)+'</div></div>'
      +'<div class="pz-card" style="flex:1;min-width:170px;"><div style="font-size:0.72rem;color:var(--tl);">Usage / COGS (period)</div><div style="font-size:1.25rem;font-weight:700;color:#c0392b;">'+peso(periodUse)+'</div></div>'
    +'</div>'+inventoryReconciliationHtml(recon,reconReady,history)
    +'<div style="display:flex;gap:0.5rem;align-items:end;flex-wrap:wrap;margin-bottom:0.8rem;"><div><span class="pz-lbl">From</span><input class="pz-in" id="svFrom" type="date" value="'+rng.f+'"/></div><div><span class="pz-lbl">To</span><input class="pz-in" id="svTo" type="date" value="'+rng.t+'"/></div><button class="pz-btn sec" id="svExport" style="padding:0.3rem 0.7rem;">⬇ Excel</button></div>'
    +'<div class="pz-card"><div style="overflow-x:auto;"><table class="pz-tbl"><thead><tr><th>Item</th><th class="r" title="Balance immediately before the selected period">Beginning balance</th><th class="r">Stock received</th><th class="r">Stock issued or consumed</th><th class="r">Adjustment and wastage</th><th class="r">Ending balance</th><th class="r">Ending value</th><th class="r">Cost per unit</th><th class="r">Stock cards</th></tr></thead><tbody>'+(rows||'<tr><td colspan="9" class="az-note" style="padding:0.6rem;">No inventory items.</td></tr>')+'</tbody></table></div></div>';
  root.innerHTML=html;
  var ff=document.getElementById('svFrom');if(ff)ff.onchange=function(){svFrom=this.value||null;renderStockValue();};
  var ft=document.getElementById('svTo');if(ft)ft.onchange=function(){svTo=this.value||null;renderStockValue();};
  var ex=document.getElementById('svExport');if(ex)ex.onclick=exportStockValue;
  var autoAdjustBtn=document.getElementById('inventoryAutoAdjustBtn');if(autoAdjustBtn)autoAdjustBtn.onclick=function(){autoAdjustInventoryReconciliation(rng,autoAdjustBtn);};
  var openingBtn=document.getElementById('inventoryOpeningBalanceBtn');if(openingBtn)openingBtn.onclick=function(){postInventoryOpeningBalance(rng,openingBtn);};
  root.querySelectorAll('[data-svcard]').forEach(function(b){b.onclick=function(){openStockCard(b.getAttribute('data-svcard'));};});
}
function openStockCard(id){
  var inv=invMap[id]||{};var cost=Number(inv.cost)||0;var cur=Number(inv.stock)||0;
  var mv=itemMovements(id);var net=mv.reduce(function(s,m){return s+(Number(m.in)||0)-(Number(m.out)||0);},0);var opening=Math.round((cur-net)*1000)/1000;var run=opening;
  var rows=mv.map(function(m){run=Math.round((run+(Number(m.in)||0)-(Number(m.out)||0))*1000)/1000;return '<tr><td>'+esc(m.date)+'</td><td>'+esc(m.type)+'</td><td class="r" style="color:#2a9d5c;">'+(m.in?fq(m.in):'')+'</td><td class="r" style="color:#c0392b;">'+(m.out?fq(m.out):'')+'</td><td class="r">'+fq(run)+'</td><td class="r">'+peso(run*cost)+'</td></tr>';}).join('');
  var mask=document.createElement('div');mask.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem;';
  mask.innerHTML='<div style="background:#fff;border-radius:10px;max-width:660px;width:100%;max-height:90vh;overflow:auto;padding:1.2rem;">'
    +'<div style="display:flex;justify-content:space-between;align-items:center;"><div style="font-weight:700;color:var(--bd);">Stock card — '+esc(inv.name)+'</div><button class="pz-btn sec" id="scClose" style="padding:0.2rem 0.6rem;">✕</button></div>'
    +'<p class="pz-sub" style="margin:0.3rem 0 0.6rem;">Cost/unit '+peso(cost)+' · current stock '+fq(cur)+' '+esc(inv.unit||'')+' · value '+peso(cur*cost)+'</p>'
    +'<table class="pz-tbl"><thead><tr><th>Date</th><th>Movement</th><th class="r">In</th><th class="r">Out</th><th class="r">Balance</th><th class="r">Value</th></tr></thead><tbody>'
    +'<tr style="font-style:italic;color:var(--tl);"><td>—</td><td>Implied opening (before tracked movements)</td><td></td><td></td><td class="r">'+fq(opening)+'</td><td class="r">'+peso(opening*cost)+'</td></tr>'
    +(rows||'<tr><td colspan="6" class="az-note" style="padding:0.5rem;">No tracked movements yet.</td></tr>')
    +'</tbody></table></div>';
  document.body.appendChild(mask);
  mask.querySelector('#scClose').onclick=function(){document.body.removeChild(mask);};
  mask.onclick=function(e){if(e.target===mask)document.body.removeChild(mask);};
}
function exportStockValue(){
  if(!window.XLSX){alert('Excel library still loading — try again.');return;}
  var rng=svRange();var aoa=[['Item','Unit','Beginning balance','Stock received','Stock issued or consumed','Adjustment and wastage','Ending balance','Ending value','Cost per unit']];
  invItems().forEach(function(i){var cost=Number(i.cost)||0;var f=itemReconciliation(i.id,rng);aoa.push([i.name,i.unit||'',f.beginning,f.received,f.issued,f.adjustment,f.ending,f.ending*cost,cost]);});
  var wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(aoa),'Inventory');XLSX.writeFile(wb,'accaza-inventory-'+new Date().toISOString().slice(0,10)+'.xlsx');
}
})();
