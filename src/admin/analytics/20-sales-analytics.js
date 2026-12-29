
/* ══════════ ANALYTICS ══════════ */
function renderAnalytics(){
  var root=document.getElementById('analyticsRoot'); if(!root)return;
  if(window.AccazaAdminPeriods)window.AccazaAdminPeriods.bind({scope:'sales',fromId:'analyticsPeriodFrom',toId:'analyticsPeriodTo',monthId:'analyticsPeriodMonth',applyId:'analyticsPeriodApply',labelId:'analyticsPeriodLabel'});
  sharedPeriod();
  if(compactAnalytics.months)refreshCompactAnalytics();
  operatingYearWeekly.refresh();
  var compactBounds=rangeBounds(),compactFrom=compactBounds[0],compactTo=compactBounds[1],compactPeriod={startAt:compactFrom,endAt:compactTo-1};loadCompactAnalytics(compactFrom,compactTo);
  if(!compactAnalytics.error&&(!isCurrentMonthToDate(compactPeriod)||!compactAnalytics.loading))operatingYearWeekly.ensure();
  if(compactAnalytics.loading){root.innerHTML='<div class="az-note">Loading compact historical sales summary…</div>';return;}
  if(compactAnalytics.error){root.innerHTML='<div class="az-note">Analytics summary unavailable: '+esc(compactAnalytics.error)+' Press Apply to retry.</div>';return;}
  if(!compactAnalytics.current)return;
  try{ renderCompactAnalyticsV5(compactAnalytics.current,compactAnalytics.previous||{orders:0,net:0,cogs:0,days:{},payments:{},channels:{},items:{}});}
  catch(err){ console.error('renderAnalytics error',err);
    root.innerHTML='<div class="pz-h">📊 Analytics</div><div style="background:#fde8e8;border:1px solid #f5b5b5;border-radius:8px;padding:1rem;color:#a11;font-size:0.85rem;">Analytics couldn’t finish building the shared-period report: <b>'+esc(String((err&&err.message)||err))+'</b>.</div>'; }
}
window.addEventListener('accaza-admin-period',function(e){if(!e.detail||e.detail.scope!=='sales')return;operatingYearWeekly.retry();compactAnalytics={key:'',loading:false,error:'',current:null,previous:null,ytd:null,analyticsReady:false,coverageComplete:false,missingMonths:[],request:compactAnalytics.request};var root=document.getElementById('analyticsRoot');if(root&&root.offsetParent!==null)renderAnalytics();});
function pad(n){return(n<10?'0':'')+n;}

/* ══════════ P&L ══════════ */
function monthKey(ts){return businessDate(ts).slice(0,7);}
function monthLabel(mk){var p=mk.split('-');return new Date(p[0],p[1]-1,1).toLocaleDateString('en-PH',{month:'long',year:'numeric'});}
function prevMonthKey(mk){var p=mk.split('-');var d=new Date(p[0],p[1]-1,1);d.setMonth(d.getMonth()-1);return d.getFullYear()+'-'+pad(d.getMonth()+1);}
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
