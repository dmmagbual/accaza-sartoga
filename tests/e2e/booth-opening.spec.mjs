import {test,expect} from '@playwright/test';

test('a booth cashier opens alone: no manager sign-in, and a refused opening keeps the entry',async({page})=>{
  await page.route('**/booth-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body></body>'}));
  await page.goto('/booth-fixture');
  await page.addScriptTag({url:'/assets/js/admin/form-dialog.js'});
  await page.addScriptTag({path:'src/admin/register/80-shift-lifecycle-zreport.js'});
  await page.evaluate(()=>{
    window.approvals=0;window.openings=[];window.refuse='Undeposited Collection holds \u20b1500.00 only.';
    window.posRegisterId='R123456789abc';
    window.fixedFloatCfg=1000;window.peso=n=>'PHP '+n;window.posEventRegisters={[window.posRegisterId]:{status:'active',eventName:'Campus'}};window.eventLabel=r=>r.eventName;
    window.denomRead=()=>({total:1500,counts:{b500:3}});
    window.F=()=>window.AccazaFormDialog;
    window.A=()=>({managerApproval:async()=>{window.approvals++;},openLinkedPosShift:async data=>{
      if(window.refuse){const message=window.refuse;window.refuse='';throw new Error(message);}
      window.openings.push(data);return {data:{shift:{id:'internal',shiftReference:'S1',registerId:data.registerId,openingFloat:data.openingFloat,status:'open'}}};}});
    window.openShift();
  });
  const pin=page.locator('[data-afd="pin"]'),source=page.locator('[data-afd="floatSource"]'),submit=page.locator('[data-afd-submit]');
  await expect(page.getByText(/Manager authorization/i)).toHaveCount(0);
  await pin.fill('1234');
  await source.selectOption('undeposited');
  await submit.click();
  await expect(page.locator('[data-afd-error]')).toContainText('500.00 only');
  await expect(pin).toHaveValue('1234');
  await expect(source).toHaveValue('undeposited');
  await submit.click();
  await expect(page.getByText('Shift opened · Campus · S1 · PHP 1500')).toBeVisible();
  expect(await page.evaluate(()=>window.approvals)).toBe(0);
  const openings=await page.evaluate(()=>window.openings);
  expect(openings).toEqual([expect.objectContaining({registerId:'R123456789abc',openingFloat:1500,floatSource:'undeposited'})]);
  expect(openings[0].approvalId).toBeUndefined();
});

// Loads the two built files exactly as the portal does. Loading the source sections instead would hide
// a helper that is missing from the separately loaded file.
async function eventPage(page,registers,reply){
  await page.route('**/booth-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body><div><div id="opsRoot"></div></div><div id="taxComplianceRoot"></div></body>'}));
  await page.goto('/booth-fixture');
  await page.evaluate(()=>{
    window.calls=[];window.handlers={};window.reply=()=>({});window.AccazaDate={key:()=>'2026-12-16'};
    window.__accazaAuthz={uid:'u1',role:'owner'};window.__pos={available:name=>name!=='Cake',render(){}};
    window.__accazaRegisterModule=(name,handler)=>{window.tabs=window.tabs||{};window.tabs[name]=handler;};
    window.__accazaLoadAdminModule=()=>Promise.resolve();
    window.__accaza={menuItemsMap:{latte:{name:'Latte',priceS:155,priceM:165,priceL:175},cake:{name:'Cake',priceS:120}},callables:{},
      subscribe:(path,next)=>{window.handlers[path]=next;return ()=>{};},managePosEvent:async d=>{window.calls.push(d);return {data:window.reply(d)};}};
  });
  for(const file of ['register.js','register-events.js','register-tax.js'])await page.addScriptTag({url:'/assets/js/admin/'+file});
  await page.waitForFunction(()=>window.handlers.posEventRegisters);
  await page.evaluate(registers=>{
    const push=(path,value)=>window.handlers[path]({val:()=>value});
    push('posStaff',{s1:{name:'Rya',accountUid:'u1'},s2:{name:'Alex',accountUid:'u2'}});push('posEventRegisters',registers);push('posActiveShift',null);
  },registers);
  if(reply)await page.evaluate(reply);
}
const openManager=page=>page.locator('#opsRootRegister').getByRole('button',{name:'Events & registers'}).click();

test('the split Tax Compliance file draws in the built portal',async({page})=>{
  await eventPage(page,{});
  await page.evaluate(()=>window.tabs.register('taxcompliance'));
  await expect(page.locator('#taxCardBox')).toContainText('BIR Tax');
});

test('custom prices are entered per size and the café sold out items start the booth list',async({page})=>{
  await eventPage(page,{});
  await openManager(page);
  await page.getByRole('button',{name:'Create event'}).click();
  await page.getByLabel('Event name').fill('Campus fair');await page.getByLabel('Venue').fill('Dasma');await page.getByLabel('Register name').fill('Booth 01');
  await page.getByLabel('Menu pricing').selectOption('custom');
  await page.locator('[data-price=latte][data-size=S]').fill('180');
  await page.locator('[data-price=latte][data-size=L]').fill('210');
  await expect(page.locator('[data-price=cake]')).toHaveCount(1);
  await page.getByLabel('Rya').check();
  await page.getByRole('button',{name:'Create register'}).click();
  await expect.poll(()=>page.evaluate(()=>window.calls.length)).toBe(1);
  const call=await page.evaluate(()=>window.calls[0]);
  expect(call).toEqual(expect.objectContaining({action:'create',eventName:'Campus fair',staffIds:{s1:true},unavailable:{cake:true}}));
  expect(call.pricing).toEqual({mode:'custom',amount:0,prices:{latte:{S:180,L:210}}});
});

test('a manager edits dates and staff, while an assigned cashier only sees the sold out list',async({page})=>{
  await eventPage(page,{R123456789abc:{eventId:'E1',eventName:'Campus fair',venue:'Dasma',registerName:'Booth 01',start:'2026-12-15',end:'2026-12-16',status:'active',staffIds:{s1:true},pricing:{mode:'custom',prices:{latte:190}},lastShiftId:'x'}});
  await openManager(page);
  await page.getByRole('button',{name:'Edit',exact:true}).click();
  await expect(page.getByLabel('Event name')).not.toBeEditable();
  await expect(page.locator('[data-price=latte][data-size=M]')).toHaveValue('190');
  await page.getByLabel('End date').fill('2026-12-18');await page.getByLabel('Alex').check();
  await page.getByRole('button',{name:'Save changes'}).click();
  await expect.poll(()=>page.evaluate(()=>window.calls.length)).toBe(1);
  expect(await page.evaluate(()=>window.calls[0])).toEqual(expect.objectContaining({action:'update',registerId:'R123456789abc',end:'2026-12-18',staffIds:{s1:true,s2:true}}));
  await page.evaluate(()=>{window.__accazaAuthz.role='cashier';});await openManager(page);
  await expect(page.getByRole('button',{name:'Edit',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'End selling'})).toHaveCount(0);
  await page.getByRole('button',{name:'Sold out list'}).click();
  await page.getByLabel('Latte').check();
  await page.getByRole('button',{name:'Save list'}).click();
  await expect.poll(()=>page.evaluate(()=>window.calls.length)).toBe(2);
  expect(await page.evaluate(()=>window.calls[1])).toEqual({action:'availability',registerId:'R123456789abc',unavailable:{latte:true}});
});

test('event results read as a profit statement and expenses are added by reference',async({page})=>{
  await eventPage(page,{R123456789abc:{eventId:'E1234567',eventName:'Campus fair',venue:'Dasma',registerName:'Booth 01',start:'2026-12-15',end:'2026-12-16',status:'active',staffIds:{s1:true}}},()=>{window.reply=d=>d.action==='expenses'?{expenses:[{key:'petty_v1',reference:'PV-202612-0009',detail:'Mall',amount:1000,tagged:''}]}:
    {eventName:'Campus fair',venue:'Dasma',start:'2026-12-15',end:'2026-12-16',shifts:[{reference:'SH-RYA-AB12',register:'Booth 01',staff:'Rya',status:'closed',openAt:1765850000000,openingFloat:1000,floatSource:'undeposited',orders:3,net:900,variance:-20}],expenses:[],totals:{orders:3,net:900,cost:200,expenses:0,variance:-20,contribution:680,unresolved:0}};});
  await openManager(page);
  await page.getByRole('button',{name:'Event results'}).click();
  await expect(page.getByRole('heading',{name:'Campus fair'})).toBeVisible();
  await expect(page.getByRole('row',{name:/Event profit ₱680.00/})).toBeVisible();
  await expect(page.getByText('SH-RYA-AB12')).toBeVisible();
  await page.getByRole('button',{name:'Show expenses'}).click();
  await page.getByLabel('Event share of PV-202612-0009').fill('400');
  await page.getByRole('button',{name:'Add',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.calls.filter(c=>c.action==='tag'))).toEqual([{action:'tag',eventId:'E1234567',movementId:'petty_v1',amount:400}]);
});

test('a booth item offers only the add-ons frozen at opening',async({page})=>{
  await page.setContent('<div id="pzItemMask"></div><div id="pzItemBody"></div><h2 id="pzItemTitle"></h2><span id="pzItemTotal"></span>');
  await page.addScriptTag({path:'src/admin/pos/29b-till-defaults.js'});
  await page.addScriptTag({path:'src/admin/pos/50b-item-customization.js'});
  const labels=await page.evaluate(()=>{
    window.posRegisterId='R123456789abc';window.eventProduct=()=>({extras:{Oat:30}});
    const groups=[{id:'milk',choices:[{label:'Oat',price:30},{label:'Pistachio',price:50}]},{id:'new',required:true,choices:[{label:'Syrup',price:10}]}];
    window.A=()=>({getItemOptionGroups:()=>groups});
    const names=()=>window.posItemGroups({key:'latte'}).map(g=>[g.id,g.choices.map(c=>c.label)]);
    const booth=names();window.posRegisterId='';return {booth,cafe:names()};
  });
  expect(labels.booth).toEqual([['milk',['Oat']]]);
  const sizes=await page.evaluate(()=>{
    window.posRegisterId='R123456789abc';window.eventProduct=()=>({prices:{S:100},extras:{}});window.posBasePrice=(item,size)=>window.eventProduct().prices[size]||0;
    window.boothUnavailable=()=>false;window.posIsPlatform=()=>false;window.esc=String;window.peso=String;window.posChannel='instore';
    ['pzQtyM','pzQtyN','pzQtyP'].forEach(()=>{});window.A=()=>({menuItemsMap:{latte:{name:'Latte',priceS:100,priceM:120,priceL:140}},getItemOptionGroups:()=>[]});
    window.openPosItem('latte');return document.querySelectorAll('#pzItemBody [data-size]').length;
  });
  expect(sizes,'sizes added after opening are not offered at zero').toBe(0);
  expect(labels.cafe).toEqual([['milk',['Oat','Pistachio']],['new',['Syrup']]]);
});

test('booth labels keep the stored reference intact and missing shift opens Register Ops',async({page})=>{
  await page.setContent('<button data-pos-view="counter"></button><div id="posItems"></div>');
  await page.addScriptTag({path:'src/admin/pos/50a-register-shell.js'});
  await page.addScriptTag({path:'src/admin/register/60-operations-shift-review.js'});
  const labels=await page.evaluate(()=>{
    const s={eventName:'NU Dasma Booth',registerName:'Booth NU',shiftReference:'SH-NORTH'};
    window.posRegisterId='R123456789abc';
    window.posEventRegisters={[window.posRegisterId]:s};
    window.openAdminWorkspaceTab=key=>window.opened=key;
    window.drawPosItems();
    return [window.shiftReferenceLabel(s,true),window.durableRegisterReference(s,true),window.shiftReferenceLabel({shiftReference:'SH-MAIN'})];
  });
  expect(labels).toEqual(['Event · NU Dasma Booth · Booth NU · SH-NORTH','SH-NORTH','SH-MAIN']);
  await expect(page.locator('[data-pos-view=counter]')).toHaveText('Event Booth · NU Dasma Booth');
  await expect(page.getByText('Open your booth shift to start selling.')).toBeVisible();
  await page.getByRole('button',{name:'Go to Register Ops'}).click();
  expect(await page.evaluate(()=>window.opened)).toBe('ops');
});
