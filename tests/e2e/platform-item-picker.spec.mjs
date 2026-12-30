import {test,expect} from '@playwright/test';

// Real Platform Payouts screen, item picker and form dialog; only live data and server calls are stubbed.
async function open(page,{fail='',extra={}}={}){
  await page.route('**/payouts.html',route=>route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/css/admin/site.css"><link rel="stylesheet" href="/assets/css/admin/pos-inventory-recipes.css"><style>:root{--cd:#cdbda9;--bd:#19241b;--cr:#fffdf9;--tl:#6d5d4d;--tm:#6d5d4d;--td:#19241b}</style><body><section id="tab-payouts" class="active" style="overflow-x:auto"><div id="payoutsRoot"></div></section></body>'}));
  await page.goto('/payouts.html');
  await page.evaluate(async({fail,extra})=>{
    const sold=Date.parse('2026-12-26T02:44:00+08:00'),latte=n=>({name:n,cat:'coffee',priceS:195,priceM:205,priceL:215,img:'/missing.png',optionsSet:true,options:['temp','top']});
    const data={menuItems:{latte:latte('Cafe Latte (CAFL)'),tonic:{...latte('Espresso Tonic'),available:false},cookie:{name:'Cookie <b>',cat:'pastry',priceS:90,optionsSet:true}},categories:{coffee:{id:'coffee',label:'Coffee Based',icon:'☕',order:1},pastry:{id:'pastry',label:'Pastries',icon:'🥐',order:2}},
      optionGroups:{temp:{name:'Temperature',type:'single',choices:[{label:'Hot'},{label:'Iced'}]},top:{name:'Toppings',type:'multi',choices:[{label:'Whipped Cream'}]}},channelPrices:{grabfood:{latte:{S:230,M:245,L:260},tonic:{S:200,M:210,L:220},cookie:{S:110},__opt:{'top::Whipped Cream':25}}},platformRefIndex:{grabfood:{'GF-77':{orderId:'GF-OLD'}}}};
    const orders={'GF-1':{id:'GF-1',platformRef:'GF-1',source:'pos',channel:'grabfood',status:'Completed',settlementStatus:'unsettled',grossPlatform:763,total:763,commission:190.75,netPlatform:572.25,timestamp:sold,date:'December 26, 2026',shiftId:'SH-1',lineItems:[{itemKey:'latte',qty:1}]},...extra};
    const snap=v=>({val:()=>v==null?null:structuredClone(v),exists:()=>v!=null,forEach:()=>{}});
    window.__accazaRegisterModule=()=>{};window.calls=[];window.accazaToast=()=>{};window.__accazaAuthz={uid:'boss',role:'superadmin',isPrivileged:true};window.__posSettings={channels:{grabfood:{rate:.25}}};
    const call=name=>async payload=>{window.calls.push([name,payload]);if(payload.action==='lookup')return{data:{orderId:'GF-1',platformRef:'GF-1',gross:763,commission:190.75,merchantPromo:0,wht:0,vat:0,settlementStatus:'unsettled',hasStructuredItems:true}};if(fail&&window.calls.filter(c=>c[1].action==='add_items').length===1)throw new Error(fail);if(name==='rekey')return{data:{platformRef:payload.platformRef,gross:payload.gross,discount:98,commission:payload.commission,wht:0,vat:0,net:417}};return{data:{platformRef:payload.platformRef,items:'Cafe Latte x2',gross:1333,net:999.75,cost:92,costPending:[],zReport:'reissued'}};};
    const base={db:{},currentUser:{uid:'boss'},ref:(_db,path)=>path||'',endBefore:()=>null,get:async path=>path==='orders'?{val:()=>orders,forEach:fn=>Object.entries(orders).forEach(([key,o])=>fn({key,val:()=>o}))}:snap(data[path]??path.split('/').reduce((v,k)=>v==null?v:v[k],data)),query:path=>path,orderByChild:()=>null,equalTo:()=>null,limitToLast:()=>null,limitToFirst:()=>null,startAt:()=>null,endAt:()=>null,
      subscribe:(path,next)=>{setTimeout(()=>next(snap(['orders','activeOrders'].includes(path)?orders:null)),0);return()=>{};},update:async()=>{},set:async()=>{},managerApproval:async(...args)=>{window.calls.push(['approval',args.slice(0,3)]);return{approvalId:'AP'};},correctPlatformPresettlement:call('correct'),recordPlatformCatchup:call('rekey')};
    window.__accaza=new Proxy(base,{get:(t,k)=>k in t?t[k]:undefined});
    const load=(src,type)=>new Promise((ok,no)=>{const s=document.createElement('script');s.src=src;if(type)s.type=type;s.onload=ok;s.onerror=no;document.head.append(s);});
    for(const f of ['shared/business-date','shared/sales-authority','shared/platform-channels','shared/references','shared/report-pagination','admin/form-dialog'])await load('/assets/js/'+f+'.js').catch(()=>{});
    await load('/assets/js/admin/analytics.js','module');
  },{fail,extra});
}
async function applyDates(page,from,to){
  await page.locator('#poFrom').fill(from);await page.locator('#poFrom').dispatchEvent('change');await page.locator('#poTo').fill(to);await page.locator('#poTo').dispatchEvent('change');await page.locator('#poApply').click();
}
async function addLatte(page){
  const picker=page.locator('#platformItemPicker');
  await picker.getByRole('button',{name:'Coffee Based'}).first().click();
  await expect(picker.locator('.pip-row')).toHaveCount(2);await expect(picker.locator('[data-pip-item="latte"]')).toContainText('S ₱230 · M ₱245 · L ₱260');await expect(picker.locator('[data-pip-item="tonic"]')).toContainText('Not available today');
  await picker.locator('[data-pip-item="latte"]').click();
  await picker.locator('[data-pip-add]').click();await expect(picker.locator('.pip-choice .pip-error')).toHaveText('Choose a size.');
  await picker.locator('[data-pip-size="L"]').click();await picker.locator('[data-pip-add]').click();await expect(picker.locator('.pip-choice .pip-error')).toHaveText('Choose: Temperature.');
  await picker.locator('[data-pip-label="Hot"]').click();await picker.locator('[data-pip-label="Iced"]').click();await expect(picker.locator('[data-pip-label="Hot"]')).not.toHaveClass(/ on/);
  await picker.locator('[data-pip-label="Whipped Cream"]').click();await expect(picker.locator('[data-pip-price]')).toHaveValue('285');
  await picker.locator('[data-pip-qty]').fill('2');await picker.locator('[data-pip-add]').click();
  await expect(picker.locator('.pip-line')).toContainText('2× Cafe Latte (CAFL) (L)');await expect(picker.locator('.pip-line')).toContainText('Iced · Whipped Cream');await expect(picker.locator('[data-pip-total]')).toContainText('570.00');
  return picker;
}
const LATTE={itemKey:'latte',size:'L',optLabels:['Iced','Whipped Cream'],qty:2,unitTotal:285};

test('a missed order is keyed in full from the menu, with sizes and options',async({page},info)=>{
  page.on('dialog',d=>new Promise(done=>setTimeout(done,350)).then(()=>d.accept()));
  const said=[];page.on('dialog',d=>said.push(d.message()));
  await open(page);await page.locator('#poReKey').click();const early=page.locator('#platformItemPicker'),problem=early.locator('[data-pip-entry-error]');
  await expect(early.locator('[data-pip-ref]')).toBeFocused();
  for(const used of ['77','gf-1']){await early.locator('[data-pip-ref]').fill(used);await early.locator('[data-pip-ref]').blur();await expect(problem).toContainText('is already recorded');}
  await early.locator('[data-pip-ref]').fill('');
  const picker=await addLatte(page);
  await picker.locator('[data-pip-search]').fill('cook');await picker.getByRole('button',{name:'All',exact:true}).click();await picker.locator('[data-pip-item="cookie"]').click();await expect(picker.locator('[data-pip-size]')).toHaveCount(0);await picker.locator('[data-pip-add]').click();
  await expect(picker.locator('.pip-line').nth(1)).toContainText('Cookie <b>');
  await picker.locator('[data-pip-search]').fill('');if(process.env.PICKER_SHOTS)await page.screenshot({path:`${process.env.PICKER_SHOTS}/${info.project.name}.png`});
  const form=page.locator('#accazaFormDialog'),next=picker.locator('[data-pip-done]');
  await next.click();await expect(problem).toHaveText('Enter the GrabFood order number.');await picker.locator('[data-pip-ref]').fill('9');
  await next.click();await expect(problem).toHaveText('Enter the order date.');await picker.locator('[data-pip-date]').fill('2026-12-26');
  await expect(picker.locator('.pip-sum')).toContainText('Commission (25%)');await expect(picker.locator('.pip-sum .net')).toContainText('510.00');
  const value=picker.locator('[data-pip-disc-value]'),type=picker.locator('[data-pip-disc-type]');await expect(type.first()).toHaveValue('Delivery / Pickup');
  await value.nth(0).fill('90');await value.nth(1).fill('90');await expect(picker.locator('.pip-sum')).toContainText('Total discounts cannot be more than the gross amount.');await next.click();await expect(form).toHaveCount(0);
  await value.nth(0).fill('10');await value.nth(1).fill('');await type.nth(2).fill('Promo <i>');await value.nth(2).fill('30');
  await expect(problem).toHaveText('');await expect(picker.locator('.pip-sum')).toContainText('Promo <i>');await expect(picker.locator('.pip-sum')).toContainText('Commission (25% after promo)');await expect(picker.locator('.pip-sum .net')).toContainText('419.50');
  if(process.env.PICKER_SHOTS){await picker.locator('.pip-sum').scrollIntoViewIfNeeded();await page.screenshot({path:`${process.env.PICKER_SHOTS}/${info.project.name}-discounts.png`});}
  await next.click();await expect(form.locator('#afdTitle')).toHaveText('Record GF-9');await expect(form.locator('#afd_commission')).toHaveValue('162.5');
  await form.locator('[data-afd-cancel]').click();await expect(picker.locator('.pip-line')).toHaveCount(2);await expect(value.nth(2)).toHaveValue('30');await next.click();
  await form.locator('[data-afd-submit]').click();
  await expect(picker).toHaveCount(0);
  const sent=await page.evaluate(()=>window.calls.find(c=>c[0]==='rekey')[1]);
  expect(sent).toMatchObject({channel:'grabfood',platformRef:'GF-9',date:'2026-12-26',gross:680,commission:162.5,discounts:[{type:'Delivery / Pickup',value:'10'},{type:'',value:''},{type:'Promo <i>',value:'30'},{type:'',value:''}],approvalId:'AP',orderLines:[LATTE,{itemKey:'cookie',size:'S',optLabels:[],qty:1,unitTotal:110}]});
  // The approval names the prefixed number: the server refuses one given for "9".
  expect(await page.evaluate(()=>window.calls.find(c=>c[0]==='approval')[1])).toEqual(['rekey_platform_order','GF-9',680]);
  await expect.poll(()=>said.join(' ')).toContain('discounts ₱98.00');
});

test('a foodpanda order shows its taxes; a slow or refused number check never loses or changes the entry',async({page})=>{
  page.on('dialog',d=>new Promise(done=>setTimeout(done,350)).then(()=>d.accept()));
  await open(page);
  await page.evaluate(()=>{const a=window.__accaza,real=a.get;window.__posSettings.channels.foodpanda={rate:.3,wht:.005,vat:.036};
    a.get=path=>String(path).startsWith('platformRefIndex/')?new Promise((ok,no)=>setTimeout(()=>no(new Error('PERMISSION_DENIED')),700)):real(path);});
  await page.locator('#poCh').selectOption('foodpanda');
  await page.locator('#poReKey').click();const picker=page.locator('#platformItemPicker'),form=page.locator('#accazaFormDialog');
  await expect(picker.locator('.pip-ref b')).toHaveText('FP-');
  await picker.locator('[data-pip-item="cookie"]').click();await picker.locator('[data-pip-price]').fill('1000');await picker.locator('[data-pip-add]').click();
  await expect(picker.locator('.pip-disc')).toHaveCount(4);await picker.locator('[data-pip-disc-value]').nth(1).fill('50');
  await expect(picker.locator('.pip-sum')).toContainText('Withholding tax (0.5%)');await expect(picker.locator('.pip-sum')).toContainText('VAT on services (3.6%)');await expect(picker.locator('.pip-sum .net')).toContainText('609.00');
  await picker.locator('[data-pip-date]').fill('2026-12-26');await picker.locator('[data-pip-ref]').fill('o7km-49a7');
  await picker.locator('[data-pip-done]').click();expect(await picker.locator('.pip-box').evaluate(n=>n.inert)).toBe(true);
  await expect(form.locator('#afdTitle')).toHaveText('Record FP-o7km-49a7');expect(await picker.locator('.pip-box').evaluate(n=>n.inert)).toBe(false);await expect(form.locator('#afd_commission')).toHaveValue('300');
});

test('an account with only the Platform Payouts tick is never asked for a manager',async({page})=>{
  page.on('dialog',d=>new Promise(done=>setTimeout(done,350)).then(()=>d.accept()));
  await open(page);await page.evaluate(()=>{window.__accazaAuthz={uid:'louize',role:'staff',isPrivileged:false};});
  await page.locator('#poReKey').click();const picker=page.locator('#platformItemPicker'),form=page.locator('#accazaFormDialog');
  await picker.locator('[data-pip-item="cookie"]').click();await picker.locator('[data-pip-add]').click();
  await picker.locator('[data-pip-ref]').fill('9');await picker.locator('[data-pip-date]').fill('2026-12-26');await picker.locator('[data-pip-done]').click();
  await form.locator('[data-afd-submit]').click();await expect(picker).toHaveCount(0);
  expect(await page.evaluate(()=>window.calls.map(c=>c[0]))).toEqual(['rekey']);
});

test('a missed item is added to its order; a failed try keeps the entries and the same request',async({page})=>{
  const said=[];page.on('dialog',async d=>{await new Promise(done=>setTimeout(done,350));said.push(d.message());await d.accept();});
  await open(page,{fail:'Connection lost'});
  await applyDates(page,'2026-12-26','2026-12-26');
  if(!(await page.locator('[data-poadd="GF-1"]').count()))await page.waitForTimeout(500);
  await page.locator('[data-poadd="GF-1"]').click();const picker=await addLatte(page);await picker.locator('[data-pip-done]').click();
  const form=page.locator('#accazaFormDialog');await expect(form).toContainText('1,333.00');await expect(form.locator('#afd_commission')).toHaveValue('142.5');
  await form.locator('[data-afd-submit]').click();await expect(form).toContainText('Connection lost');await form.locator('[data-afd-submit]').click();
  await expect.poll(()=>said.join(' ')).toContain('Z report was re-issued');
  const sent=await page.evaluate(()=>window.calls.filter(c=>c[1].action==='add_items').map(c=>c[1]));
  expect(sent).toHaveLength(2);expect(sent[0].requestId).toBe(sent[1].requestId);expect(sent[1]).toMatchObject({platformRef:'GF-1',commission:142.5,amountAlreadyIncluded:false,lineItems:[LATTE]});
  expect(await page.evaluate(()=>window.calls.find(c=>c[0]==='approval')[1])).toEqual(['correct_platform_presettlement','GF-1',427.5]);
});

test('orders sharing a platform number are listed with their dates and can be reached',async({page})=>{
  const said=[];page.on('dialog',async d=>{await new Promise(done=>setTimeout(done,350));said.push(d.message());await d.accept();});
  const base={source:'pos',channel:'grabfood',status:'Completed',settlementStatus:'unsettled',commission:0,staff:'Allen <b>',lineItems:[]},extra={};
  for(let i=0;i<70;i++)extra['GF-N'+i]={...base,id:'GF-N'+i,platformRef:'GF-7'+(100+i),grossPlatform:100,total:100,timestamp:Date.parse('2026-11-05T10:00:00+08:00')+i*36e5,date:'November 2026'};
  extra['GF-U1K5AR']={...base,id:'GF-U1K5AR',platformRef:'GF-0123',grossPlatform:440,total:440,timestamp:Date.parse('2026-11-03T14:05:00+08:00'),date:'November 3, 2026'};
  extra['GF-XQ3E31']={...base,id:'GF-XQ3E31',platformRef:'gf 123',grossPlatform:450,total:450,timestamp:Date.parse('2026-11-28T09:30:00+08:00'),date:'November 28, 2026'};
  await open(page,{extra});await applyDates(page,'2026-11-01','2026-11-30');
  const box=page.locator('#payoutsRoot [role="alert"]').filter({hasText:'used more than once'});
  await expect(box).toContainText('GF-0123 · 3 Nov 2026, 2:05 pm · ₱440.00 · GF-U1K5AR · Allen <b>');await expect(box).toContainText('gf 123 · 28 Nov 2026, 9:30 am · ₱450.00 · GF-XQ3E31');
  await page.evaluate(()=>window.AccazaReportPagination.apply(document.getElementById('payoutsRoot'),'t'));await expect(page.locator('[data-porow]').filter({hasText:'GF-XQ3E31'})).toBeHidden();
  await expect(box.locator('[data-pogoto]')).toHaveCount(2);await box.locator('[data-pogoto]').nth(1).click();
  await expect(page.locator('[data-porow]').filter({hasText:'GF-XQ3E31'})).toBeInViewport();
  await page.locator('#poSettle').click();await expect.poll(()=>said.join(' ')).toContain('use the same GrabFood number');await expect(page.locator('#accazaFormDialog')).toHaveCount(0);
});
