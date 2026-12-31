import {test,expect} from '@playwright/test';
import fs from 'node:fs';

async function page0(page,body=''){
  await page.route('**/stock-fixture',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body>'+body+'</body>'}));
  await page.route('**/assets/js/admin/fixture-expiry.js',r=>r.fulfill({path:'src/admin/pos/11b-expiry-batches.js'}));
  await page.goto('/stock-fixture');
}

test('the expiry view loads on demand, edits an expiry and discards a lot',async({page})=>{
  await page0(page);
  await page.evaluate(()=>{
    window.updates=[];window.adjusted=[];window.confirm=()=>true;window.AccazaDate={key:()=>'2026-12-31'};
    const batches={b1:{masterId:'milk',qtyRecv:10,expiry:'2026-12-30',brand:'Farm',lot:'L1',closed:false},b2:{masterId:'milk',qtyRecv:5,expiry:'2027-06-01',lot:'L2'}};
    Object.assign(window,{inventoryMap:{milk:{name:'Milk <b>',unit:'L',stock:12}},esc:s=>String(s==null?'':s).replace(/</g,'&lt;'),num:String,finalizeAdjust:(...a)=>window.adjusted.push(a),
      A:()=>({db:{},ref:(_d,p)=>p,query:p=>p,orderByChild:x=>x,endAt:x=>x,get:async()=>({val:()=>batches}),update:async(p,v)=>{window.updates.push([p,v]);Object.assign(batches[p.split('/')[1]],v);}})});
  });
  await page.addScriptTag({url:'/assets/js/admin/fixture-expiry.js'});
  await page.evaluate(()=>openExpiryView());
  await expect(page.getByRole('cell',{name:'EXPIRED'})).toBeVisible();await expect(page.getByText('Milk <b>').first()).toBeVisible();
  await page.locator('[data-xpd="b2"]').fill('2027-01-31');await page.locator('[data-xpsave="b2"]').click();
  await expect.poll(()=>page.evaluate(()=>window.updates.length)).toBe(1);
  expect(await page.evaluate(()=>window.updates[0])).toMatchObject(['inventoryBatch/b2',{expiry:'2027-01-31'}]);
  await page.locator('[data-xpdisc="b1"]').click();
  await expect.poll(()=>page.evaluate(()=>window.adjusted)).toEqual([['milk',12,-7,'wastage']]);
  await page.locator('#xpClose').click();await expect(page.getByText('Expiry / batches')).toHaveCount(0);
});

test('the unit cost warning shows both costs and needs a reason; going back posts nothing',async({page})=>{
  await page0(page);await page.addScriptTag({url:'/assets/js/admin/form-dialog.js'});
  const read=f=>fs.readFileSync('src/admin/pos/'+f+'.js','utf8'),w=read('11h-purchase-workspace'),shared=read('00-shared-state');
  await page.evaluate(()=>{
    window.posted=[];window.AccazaDate={key:()=>'2026-12-31'};const items={tissue:{name:'Brown tissue',unit:'pc',stock:100,cost:0.134238}};
    Object.assign(window,{inventoryMap:items,inventorySkuMap:{},purchaseInvoicesMap:{},peso:n=>'P'+n,num:n=>String(n),uid:p=>p+'1',uNorm:s=>String(s||''),compatUnits:i=>[i.unit],convertToStock:q=>q,ings:()=>[{id:'tissue',...items.tissue}],invNameKey:s=>String(s||''),recipeUsesInventory:()=>false,inventoryIsRecipeType:()=>false,purchaseSupplierById:()=>({name:'S'}),movementId:(...a)=>a.join('_'),postMovements:async()=>{window.posted.push('stock');},renderPurchases(){},F:()=>window.AccazaFormDialog,
      A:()=>({savePurchase:async entry=>{window.posted.push(entry);return{data:{documentNo:'PUR-2026-0001'}};}})});
    window.__purch={supplierId:'s',pay:'account',lines:[{mode:'existing',ing:'tissue',costMode:'total',qty:8,lineTotal:635}]};
  });
  await page.addScriptTag({content:w.slice(w.indexOf('function purchCalc('),w.indexOf('function purchaseAccountOptions('))+read('20a-purchase-posting')+shared.slice(shared.indexOf('function saveStockEntry('),shared.indexOf('function esc('))});
  page.on('dialog',d=>d.accept());
  await page.evaluate(()=>postPurchases());
  const box=page.getByRole('dialog');
  await expect(box).toContainText('⚠ Unit cost changed');await expect(box).toContainText('₱79.38 per pc, current cost ₱0.1342');
  await box.getByRole('button',{name:'Cancel'}).click();await expect(box).toHaveCount(0);
  expect(await page.evaluate(()=>window.posted)).toEqual([]);
  await page.evaluate(()=>postPurchases());
  await box.getByRole('button',{name:'Cost is correct, post'}).click();await expect(box).toContainText('Why is the cost different? is required.');
  await box.locator('input').fill('New pack');await box.getByRole('button',{name:'Cost is correct, post'}).click();
  await expect.poll(()=>page.evaluate(()=>window.posted.length)).toBe(1);
  expect(await page.evaluate(()=>window.posted[0].costCheck.reason)).toBe('New pack');
});
