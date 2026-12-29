// 29 Dec 2026: monthly net sales and monthly sales by channel in Sales Analytics.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {monthlySalesRows,monthlySalesHtml,monthlyChannelHtml,axisSteps,rollingFromMonth} from '../assets/js/admin/monthly-sales.mjs';
import {createOperatingYearWeekly} from '../assets/js/admin/weekly-sales.mjs';
import {summarizeHistoricalSales,addLiveSales} from '../assets/js/admin/historical-sales-summary.mjs';

const row=(net,channels)=>({orders:net?1:0,gross:net,net,channels:Object.fromEntries(Object.entries(channels||{}).map(([key,value])=>[key,{orders:1,net:value}]))});
const days={
  '2026-01-01':row(0),
  '2026-07-25':row(1200.10,{instore:1000.05,grabfood:200.05}),
  '2026-07-26':row(800,{instore:800}),
  '2026-09-01':row(500,{instore:300,online:100,foodpanda:60}),
  '2026-12-29':row(900,{instore:900}),
  '2026-12-30':row(777,{instore:777}),
};
const rows=monthlySalesRows(days,'2026-12-29');
assert.deepEqual(rows.map(r=>r.month),['2026-07','2026-08','2026-09','2026-10','2026-11','2026-12'],'months run from the first sale to the current month, with empty months kept');
assert.equal(rows[0].net,2000.10,'a month is the cent-exact sum of its days');
assert.equal(rows[1].net,0,'a month without sales stays visible at zero');
assert.equal(rows[2].channels.instore,340,'sales without a channel count as In-store, not dropped');assert.equal(rows[2].channels.online,100,'Online Orders holds only sales tagged online');assert.equal(rows[2].channels.unclassified,undefined);
assert.equal(rows.at(-1).net,900,'a day after the report day is not counted');
for(const r of rows)assert.equal(Math.round(Object.values(r.channels).reduce((a,b)=>a+b,0)*100),Math.round(r.net*100),`${r.month}: channels must add up to net sales`);
assert.equal(rows[0].opening,true);assert.equal(rows.at(-1).toDate,true);
assert.equal(monthlySalesRows(days,'2026-12-31').at(-1).toDate,false,'a finished month is not marked to date');
assert.deepEqual(monthlySalesRows({},'2026-12-29'),[]);assert.deepEqual(monthlySalesRows({'2026-12-01':row(0)},'2026-12-29'),[],'no sales gives no chart');
assert.equal(rollingFromMonth('2026-12-29'),'2026-01');assert.equal(rollingFromMonth('2027-01-02'),'2026-02','the window crosses the year end');
assert.deepEqual(monthlySalesRows(days,'2027-01-02').map(r=>r.month).slice(0,1).concat(monthlySalesRows(days,'2027-01-02').at(-1).month),['2026-07','2027-01'],'January keeps last year on the chart');
assert.equal(monthlySalesRows({'2026-02-03':row(5,{instore:5})},'2027-01-02')[0].opening,false,'the edge of the 12-month window is not an opening month');

const peso=n=>'₱'+Number(n).toFixed(2);
const single=monthlySalesHtml(rows,peso),channel=monthlyChannelHtml(rows,peso);
assert.equal((single.match(/az-month-col"/g)||[]).length,6);assert.ok(single.includes('--h:1.0000')&&single.includes('Dec')&&single.includes('To date'));
assert.deepEqual([...channel.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map(m=>m[1]),['Month','In-store','GrabFood','FoodPanda','Online Orders','Total'],'Online Orders is the last channel and there is no separate untagged column');
assert.ok(!channel.includes('No channel'));
assert.ok(channel.includes('<b>₱3400.10</b></td></tr></tfoot>'),'the grand total equals all months');
assert.equal((channel.match(/title="Sep 2026 · /g)||[]).length,4,'every channel has its own bar in each month');
assert.ok(channel.includes('title="Sep 2026 · GrabFood: ₱0.00" style="--h:0.0000'),'a channel without sales that month draws no bar');
assert.equal((channel.match(/<h4>/g)||[]).length,4,'each channel has its own month-by-month panel');
assert.deepEqual(axisSteps(362009),[0,100000,200000,300000,400000]);assert.deepEqual(axisSteps(0),[0,.5,1]);
for(const max of [1,7,99,1000,54321,999999]){const steps=axisSteps(max);assert.ok(steps.at(-1)>=max&&steps.length<=6,`axis for ${max}`);}
assert.ok(!/NaN|undefined|Infinity/.test(single+channel+monthlyChannelHtml(monthlySalesRows({'2026-12-01':{orders:1,net:0,gross:50}},'2026-12-29'),peso)),'a fully refunded month still draws');

// The controller: one bounded read feeds the weekly and monthly charts, across a year end.
const realNow=Date.now,at=iso=>{Date.now=()=>Date.parse(iso);};
const month=(entries)=>({schemaVersion:3,analyticsSchemaVersion:2,days:Object.fromEntries(entries.map(([day,cents])=>[day,{orders:1,grossCents:cents,netCents:cents,channels:{instore:{orders:1,netCents:cents}}}]))});
const businessDate=ts=>new Date(Number(ts)+8*3600000).toISOString().slice(0,10);
const sales={qualifies:()=>true,stamp:o=>o.timestamp,amounts:o=>({gross:o.total,discount:0,refund:0,net:o.total}),paymentKey:()=>'cash'};
function controller(response,live=[]){
  const reads=[];
  const c=createOperatingYearWeekly({businessDate,read:async q=>{reads.push(q);if(response instanceof Error)throw response;return response;},summarize:summarizeHistoricalSales,addLive:addLiveSales,liveOrders:()=>live,salesAuthority:()=>sales,esc:String,fmt:String,peso,changed(){}});
  return{c,reads};
}
const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
try{
  at('2027-01-02T10:00:00+08:00');
  const good={ready:true,schemaVersion:3,analyticsReady:true,coverageComplete:true,missingMonths:[],months:{'2026-12':month([['2026-12-10',100000]]),'2027-01':month([['2027-01-01',20000]])}};
  const {c,reads}=controller(good,[{timestamp:Date.now(),total:50,channel:'grabfood',source:'pos'}]);
  c.ensure();c.ensure();await flush();c.ensure();
  assert.deepEqual(reads,[{from:'2026-02',to:'2027-01'}],'one summary read of at most 12 months, never repeated on redraw');
  const html=c.monthlyHtml({endAt:Date.now()});
  assert.ok(html.includes('Dec 2026: ₱1000.00')&&html.includes('Jan 2027: ₱250.00'),'last year and live orders are both in the monthly chart');
  assert.ok(!html.includes('not yet archived'));
  assert.ok(c.monthlyHtml({endAt:Date.parse('2026-12-31T23:59:59+08:00')}).includes('not yet archived'),'an older period says today is not included');
  const weekly=c.html();assert.ok(weekly.includes('₱250.00')&&!weekly.includes('₱1000.00'),'the weekly chart stays on the current operating year');
  at('2027-02-01T10:00:00+08:00');c.ensure();await flush();
  assert.equal(reads.length,2,'a page left open into a new month reloads once');
  const bad=controller(new Error('offline'));bad.c.ensure();await flush();assert.ok(bad.c.monthlyHtml().includes('unavailable: offline'));
  bad.c.ensure();await flush();assert.equal(bad.reads.length,1,'a failed read waits for Apply');bad.c.retry();bad.c.ensure();await flush();assert.equal(bad.reads.length,2,'Apply reads again after a failure');
  const held=controller({...good,coverageComplete:false,missingMonths:['2026-11']});held.c.ensure();await flush();
  assert.ok(held.c.monthlyHtml().includes('withheld')&&!held.c.monthlyHtml().includes('az-month-bars'),'incomplete history is withheld, not charted');
}finally{Date.now=realNow;}

const model=fs.readFileSync('src/admin/analytics/10-sales-model-history.js','utf8');
assert.ok(model.includes('operatingYearWeekly.monthlyHtml(compactAnalytics.currentPeriod)'),'Sales Analytics must show the monthly charts');
assert.ok(model.includes('readFrom=currentMtd?operatingYearWeekly.from()'),'the current-month read must cover the same 12 months, so January can compare with December');
// Admin 802 removed the unreachable raw-order renderer. Only it used reviews, comments and app customers,
// yet opening Analytics downloaded all three in full.
const bundle=fs.readFileSync('assets/js/admin/analytics.js','utf8'),hub=fs.readFileSync('assets/js/admin/realtime-hub.mjs','utf8');
for(const path of ['reviews','feedbacks','appCustomers']){
  assert.ok(!bundle.includes(`subscribe('${path}'`),`Analytics must not subscribe to ${path}`);
  const scope=(hub.match(new RegExp(`[ ,]${path}:\\[([^\\]]*)\\]`))||[])[1];
  assert.ok(scope&&!scope.includes("'analytics'"),`opening Analytics must not download ${path}`);
}
for(const name of ['renderAnalyticsBody','ensureAnalyticsHistory','analyticsHistoryLoading','reviewsMap','custMap'])assert.ok(!bundle.includes(name),`${name} was removed as unreachable`);
assert.ok(fs.readFileSync('sw.js','utf8').includes('/assets/js/admin/monthly-sales.mjs'));
// A failed summary read must stop and show its message. It used to start again from its own redraw,
// calling the Cloud Function in a loop for as long as Analytics stayed open.
{
  const vm=await import('node:vm'),source=model.slice(model.indexOf('function loadCompactAnalytics('),model.indexOf('function compactDrinkItems('));
  let reads=0;
  const ctx=vm.createContext({console,Promise,Number,String,Array,Error,compactAnalytics:{key:'',request:0},isCurrentMonthToDate:()=>false,compactMonth:()=>'2026-12',operatingYearWeekly:{accept(){},from:()=>'2026-01'},refreshCompactAnalytics(){},isTab:()=>true,A:()=>({readHistoricalSalesRollup:()=>{if(++reads>20)ctx.stop=true;return Promise.reject(new Error('offline'));}})});
  vm.runInContext(source+';function renderAnalytics(){if(globalThis.stop)return;loadCompactAnalytics(1,2);}',ctx);
  vm.runInContext('loadCompactAnalytics(1,2)',ctx);
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(reads,1,`a failed summary read must not repeat by itself (read ${reads} times)`);
}
console.log('PASS: monthly sales and channel charts reconcile to net sales, keep 12 months across a year end, and add no extra read.');
