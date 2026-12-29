import {test,expect} from '@playwright/test';

// Runs the real admin page, Analytics bundle and compact-summary code; only Firebase is replaced.
async function openAnalytics(page,{fail=false}={}){
  const errors=[];page.on('pageerror',error=>errors.push(String(error)));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:4173)/,route=>route.abort());
  await page.clock.setFixedTime(new Date('2027-01-02T04:00:00Z'));
  await page.goto('/admin.html',{waitUntil:'domcontentloaded'});
  await page.evaluate(async fail=>{
    document.querySelectorAll('body > section').forEach(el=>{el.style.display='none';});
    document.getElementById('adminDash').style.display='block';
    document.querySelectorAll('[id^="tab-"]').forEach(el=>{el.style.display='none';});
    document.getElementById('tab-analytics').style.display='block';
    const summary=await import('/assets/js/admin/historical-sales-summary.mjs');
    const day=(instore,grabfood)=>({orders:2,grossCents:instore+grabfood,netCents:instore+grabfood,channels:{instore:{orders:1,netCents:instore},grabfood:{orders:1,netCents:grabfood}}});
    const month=days=>({schemaVersion:3,analyticsSchemaVersion:2,days});
    window.analyticsReads=[];window.analyticsFeeds=[];window.failReads=fail;
    let register;window.__accazaRegisterModule=(name,handler)=>{if(name==='analytics')register=handler;};
    window.__accaza={...summary,menuItemsMap:{},
      subscribe:(path,cb)=>{window.analyticsFeeds.push(path);cb({val:()=>null});},
      readHistoricalSalesRollup:async query=>{window.analyticsReads.push(query);if(window.failReads)throw new Error('offline');
        return{ready:true,schemaVersion:3,analyticsReady:true,coverageComplete:true,missingMonths:[],cashierRoster:[],months:{'2026-11':month({'2026-11-05':day(30000000,10000000)}),'2026-12':month({'2026-12-05':day(50000000,20000000)}),'2027-01':month({'2027-01-01':day(5000000,1000000)})}};}};
    window.AccazaAdminPeriods.setMonth('sales','2027-01');
    await import('/assets/js/admin/analytics.js');
    await new Promise(resolve=>setTimeout(resolve,300));
    register('analytics');
  },fail);
  return errors;
}

test('Sales Analytics shows monthly sales and channels side by side across a year end',async({page})=>{
  const errors=await openAnalytics(page),root=page.locator('#analyticsRoot');
  await expect(root.getByText('Monthly sales by channel',{exact:true})).toBeVisible();
  const table=root.locator('.az-month-table');
  await expect(table.locator('tbody tr')).toHaveCount(3);
  await expect(table.locator('tbody tr').nth(1)).toContainText('Dec 2026');
  await expect(table.locator('tbody tr').nth(1)).toContainText('₱700,000');
  await expect(table.locator('tfoot')).toContainText('₱1,160,000');
  await expect(root.locator('.az-channel-panels h4')).toHaveText(['In-store','GrabFood','Online Orders','FoodPanda']);
  // In-store and GrabFood stand side by side on one scale: 500,000 against 200,000 in December.
  const bars=root.locator('.az-group-plot').nth(1).locator('i'),a=await bars.nth(0).boundingBox(),b=await bars.nth(1).boundingBox();
  expect(b.x).toBeGreaterThan(a.x);expect(a.height/b.height).toBeCloseTo(2.5,1);
  // The rest of the tab still draws, and the charts never widen the page.
  for(const title of ['Daily net sales','Sales by cashier','Weekly sales · operating year','Peak hours','Sales by day of week'])await expect(root.getByText(title,{exact:true})).toBeVisible();
  expect(await root.evaluate(el=>{const edge=el.getBoundingClientRect().right+1;return[...el.querySelectorAll('*')].filter(x=>x.getBoundingClientRect().right>edge).map(x=>x.tagName+'.'+(x.getAttribute('class')||'')+' '+Math.round(x.getBoundingClientRect().right-edge)).slice(0,12);})).toEqual([]);
  expect(await page.evaluate(()=>window.analyticsReads.map(q=>q.from+':'+q.to))).toEqual(['2026-02:2027-01']);
  const feeds=await page.evaluate(()=>window.analyticsFeeds);
  for(const path of ['reviews','feedbacks','appCustomers'])expect(feeds).not.toContain(path);
  expect(errors.filter(e=>/analytics|monthly|weekly|not defined/i.test(e))).toEqual([]);
});

test('a failed Analytics summary stops, says so, and Apply reads again',async({page})=>{
  await openAnalytics(page,{fail:true});const root=page.locator('#analyticsRoot');
  await expect(root).toContainText('Press Apply to retry');
  await page.waitForTimeout(400);
  expect(await page.evaluate(()=>window.analyticsReads.length)).toBe(1);
  await page.evaluate(()=>{window.failReads=false;window.AccazaAdminPeriods.setMonth('sales','2027-01');});
  await expect(root.getByText('Monthly sales by channel',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.analyticsReads.length)).toBe(2);
});
