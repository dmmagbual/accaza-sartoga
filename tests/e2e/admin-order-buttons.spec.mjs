import {test,expect} from '@playwright/test';

// Real module loader, POS, Register and order cards; only the live data and server calls are stubbed.
async function open(page,{delay=0,fail=''}={}){
  await page.route('**/order-buttons.html',route=>route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><meta charset="utf-8"><body><div id="tab-orders"><div id="ordersList"></div></div></body>'}));
  if(fail)await page.route('**/'+fail+'*',route=>route.abort());
  await page.goto('/order-buttons.html');
  await page.evaluate(async delay=>{
    const now=Date.now(),base={source:'pos',status:'Completed',shiftId:'SH-1',staff:'Allen',date:'today',time:'now',items:'Latte x1',completedAt:now,timestamp:now,total:763};
    const orders={
      'GF-1':{...base,id:'GF-1',channel:'grabfood',payment:'GrabFood',name:'Grab customer',settlementStatus:'unsettled'},
      'GF-2':{...base,id:'GF-2',channel:'grabfood',payment:'GrabFood',name:'Settled customer',settlementStatus:'settled',payoutId:'P1'},
      'CASH-1':{...base,id:'CASH-1',channel:'instore',payment:'Cash',name:'Cash customer',payments:[{method:'Cash',amount:763}],inventoryDeducted:true},
      'POS-1':{...base,id:'POS-1',channel:'instore',payment:'BDO',name:'Bank customer',paymentStatus:'pending',paymentPostingMode:'receiving_account',payments:[{method:'BDO',amount:763,ref:'R-9',receivingAccountId:'bdo',receivingAccountName:'BDO Savings'}]}};
    const data={activeOrders:orders,posActiveShift:{id:'SH-1',status:'open',staff:'Allen',drawer:{b1000:1,b500:2,b200:2,b100:5,b50:2,p20:5,c10:5,c5:5,c1:10}},posSettings:{denomTracking:true,payMethods:[{name:'BDO',verificationPolicy:'manager_only'}]},cfAccounts:{bdo:{name:'BDO Savings',type:'bank',active:true}},'orders/POS-1':orders['POS-1']};
    const snap=v=>({val:()=>v===undefined?null:structuredClone(v),exists:()=>v!==undefined});
    window.calls=[];window.accazaToast=()=>{};window.__accazaAuthz={uid:'boss',role:'superadmin',isPrivileged:true};
    window.__accaza=new Proxy({db:{},currentUser:{uid:'boss'},callables:{},ref:(_db,path)=>path,get:async path=>snap(data[path]),
      // Only the always-on feeds reach the Orders tab, as in the live subscription hub.
      subscribe:(path,next)=>{if(['activeOrders','posActiveShift'].includes(path))setTimeout(()=>next(snap(data[path])),delay);return()=>{};},
      set:async()=>{},update:async()=>{},runTransaction:async(path,change)=>{window.calls.push(['drawer',path]);return{committed:true};},managerApproval:async(...args)=>{window.calls.push(['approval',...args.slice(0,3)]);return{approvalId:'AP'};},
      processOrderAdjustment:async command=>{window.calls.push(command);return{data:{paymentStatus:'manager_validated'}};}},{get:(t,k)=>k in t?t[k]:undefined});
    const load=src=>new Promise((ok,no)=>{const s=document.createElement('script');s.src=src;s.onload=ok;s.onerror=no;document.head.append(s);});
    for(const f of ['shared/business-date','shared/sales-authority','shared/serve-style-plan','shared/cash-change','shared/platform-channels','shared/references','admin/telemetry','admin/form-dialog','admin/pos-capacity','admin/module-loader'])await load('/assets/js/'+f+'.js');
    window.orders=orders;
  },delay);
  // The page's own order cards, without the Firebase client.
  await page.route('**/firebase-client.mjs*',route=>route.fulfill({contentType:'text/javascript',body:'export const callables={};'}));
  await page.evaluate(async()=>{
    const {createOrderAdmin}=await import('/assets/js/admin/admin-orders.mjs');
    const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    createOrderAdmin({escHtml:esc,safeImageSrc:()=>'',getOrders:()=>window.orders,canManageArchive:()=>true,archiveContext:()=>({}),canArchiveOrder:()=>true}).renderOrders();
  });
}

test('Void opens and posts straight from Orders, before any other tab was opened',async({page})=>{
  await open(page,{delay:600});page.on('dialog',d=>d.accept());
  const button=page.locator('[data-void="GF-1"]');await button.click();
  await expect(button).toBeDisabled();
  await expect(page.locator('#accazaFormDialog')).toContainText('Void completed sale');
  await expect(page.locator('#accazaFormDialog')).toContainText('GF-1');
  await expect(button).toBeEnabled();await expect(button).toHaveText('Void');
  await page.locator('#afd_reason').fill('Entered by mistake');await page.locator('[data-afd-submit]').click();
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(c=>c.action==='void'))).toMatchObject([{orderId:'GF-1',approvalId:'AP',reason:'Entered by mistake'}]);
});

test('Refund opens straight from Orders',async({page})=>{
  await open(page);page.on('dialog',d=>d.accept());await page.locator('[data-refund="CASH-1"]').click();
  await expect(page.locator('#accazaFormDialog')).toContainText('Refund completed sale');
  await page.locator('#afd_reason').fill('Drink not made');await page.locator('#afd_restock').check();await page.locator('[data-afd-submit]').click();await page.locator('#rtOk').click();
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(c=>c.action==='refund'))).toMatchObject([{orderId:'CASH-1',amount:763,restock:true,refundPayments:[{method:'Cash',amount:763}]}]);
  // POS settings were not loaded by this tab: without them the drawer's notes and coins would be left unchanged.
  await expect.poll(()=>page.evaluate(()=>window.calls.some(c=>c[0]==='drawer'&&c[1]==='shifts/SH-1/drawer'))).toBe(true);
});

test('a settled platform order explains why before any form opens',async({page})=>{
  const said=[];page.on('dialog',async d=>{await new Promise(done=>setTimeout(done,400));await d.accept();said.push(d.message());});
  await open(page);
  for(const action of ['void','refund']){await page.locator(`[data-${action}="GF-2"]`).click();await expect.poll(()=>said.pop()||'').toContain('Reverse that payout in Platform Payouts first, then '+action);}
  await expect(page.locator('#accazaFormDialog')).toHaveCount(0);expect(await page.evaluate(()=>window.calls)).toEqual([]);
});

test('Manager verify validates the recorded account, amount and reference',async({page})=>{
  const asked=[];page.on('dialog',d=>{asked.push(d.message());return d.accept();});
  await open(page);await page.locator('[data-verify="POS-1"]').click();
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(c=>c.action==='manager_validate_payment'))).toMatchObject([{orderId:'POS-1',expectedPayment:{accountId:'bdo',amount:763,method:'BDO',reference:'R-9'}}]);
  expect(asked[0]).toContain('BDO Savings');expect(asked[0]).toContain('R-9');
});

test('a failed download says so and the button works again',async({page})=>{
  // Close the message after a person could read it: one closed at once counts as blocked and is shown again in the page.
  const said=[];page.on('dialog',async d=>{await new Promise(done=>setTimeout(done,400));await d.accept();said.push(d.message());});
  await open(page,{fail:'register.js'});const button=page.locator('[data-void="GF-1"]');await button.click();
  await expect.poll(()=>said.length).toBe(1);expect(said[0]).toContain('Nothing was changed');
  await expect(button).toBeEnabled();
  await page.unroute('**/register.js*');await button.click();
  await expect(page.locator('#accazaFormDialog')).toContainText('Void completed sale');
});

test('Add Package / Promo picker waits for its packages',async({page})=>{
  await open(page);
  await page.evaluate(async()=>{const a=window.__accaza;let send;a.subscribe=(path,next)=>{if(path==='packages')send=next;return()=>{};};window.sendPackages=()=>send({val:()=>({p1:{name:'Party set',type:'package',qty:10}})});await window.__accazaLoadAdminModule('packages');window.__openPackagePicker();});
  await expect(page.locator('#pkgBody')).toContainText('Loading packages');
  await page.waitForTimeout(250);await page.evaluate(()=>window.sendPackages());
  await expect(page.locator('#pkgBody')).toContainText('Party set');
});
