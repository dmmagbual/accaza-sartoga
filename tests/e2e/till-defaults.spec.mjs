import {test,expect} from '@playwright/test';

async function setup(page,extra={}){
  await page.route('**/till-fixture',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body><div id="tillDefaults"></div><div id="pzItemMask"><b id="pzItemTitle"></b><div id="pzItemBody"></div><b id="pzItemTotal"></b></div></body>'}));
  // Served beside the built files so the panel's relative import resolves as it does from pos.js.
  await page.route('**/assets/js/admin/fixture-*.js',r=>r.fulfill({path:'src/admin/pos/'+r.request().url().split('fixture-').pop()}));
  await page.goto('/till-fixture');
  await page.evaluate(extra=>{
    const temp={id:'temp',name:'Temperature',type:'single',required:true,choices:[{label:'Hot',price:0},{label:'Iced',price:0}]},sweet={id:'sweet',name:'Sweetness',type:'single',required:true,choices:[{label:'Less Sweet',price:0},{label:'Regular',price:0}]};
    const item=(name,more)=>({name,cat:'coffee',priceS:205,priceM:215,priceL:225,...more});
    window.menu={bol:item('Banana Oat Latte',extra.item),caf:item('Cafe Latte'),cap:item('Cappuccino',{tillDefaults:{size:'S'}}),tea:item('Tea',{cat:'noncaf'})};
    window.writes=[];window.logs=[];window.__accazaLoadAdminModule=async()=>{window.__posLog=(...a)=>window.logs.push(a);};window.fail=false;window.alerts=[];window.alert=m=>window.alerts.push(m);
    window.A=()=>({menuItemsMap:window.menu,getItemOptionGroups:()=>[temp,sweet],db:{},ref:()=>({}),update:(ref,u)=>{
      if(window.fail)return Promise.reject({code:'PERMISSION_DENIED'});
      window.writes.push(u);for(const k in u)window.menu[k.split('/')[1]].tillDefaults=u[k];return Promise.resolve();}});
    Object.assign(window,{posCart:{},posChannel:extra.channel||'instore',recSize:'M',esc:s=>String(s==null?'':s),uid:p=>p+Object.keys(window.posCart).length,peso:n=>'P'+n,renderPosCart(){},boothUnavailable:()=>false,posIsAvail:()=>true,
      posIsPlatform:()=>!!extra.channel,channelLabel:c=>c,posBasePrice:(it,s)=>extra.channel?(s==='S'?300:0):Number(it['price'+s])||0,optChoicePrice:(g,l,p)=>p});
  },extra);
  for(const f of ['29b-till-defaults','50b-item-customization'])await page.addScriptTag({url:'/assets/js/admin/fixture-'+f+'.js'});
}
const cart=page=>page.evaluate(()=>Object.values(window.posCart));

test('a saved default is pre-ticked, priced, changeable, and temperature is still asked',async({page})=>{
  await setup(page,{item:{tillDefaults:{size:'M',options:{sweet:'Regular'}}}});
  await page.evaluate(()=>openPosItem('bol'));
  await expect(page.locator('#pzItemTotal')).toHaveText('P215');
  await expect(page.locator('.pz-opt.on')).toHaveCount(2);
  await page.evaluate(()=>pzAddToCart());
  expect(await page.evaluate(()=>window.alerts)).toEqual(['Please select: Temperature']);
  await page.locator('.pz-opt',{hasText:'Iced'}).click();
  await page.locator('.pz-opt',{hasText:'Large'}).click();
  await page.locator('.pz-opt',{hasText:'Less Sweet'}).click();
  await page.evaluate(()=>pzAddToCart());
  const [line]=await cart(page);
  expect(line).toMatchObject({name:'Banana Oat Latte (L)',size:'L',unitTotal:225});
  expect([...line.optLabels].sort()).toEqual(['Iced','Less Sweet']);
});

test('a full default adds in one step; no default or a platform without that size still asks',async({page})=>{
  await setup(page,{item:{tillDefaults:{size:'M',options:{temp:'Hot',sweet:'Regular'}}}});
  await page.evaluate(()=>{openPosItem('bol');pzAddToCart();});
  expect((await cart(page))[0]).toMatchObject({size:'M',unitTotal:215,optLabels:['Hot','Regular'],details:'Hot, Regular'});
  await page.evaluate(()=>{openPosItem('caf');pzAddToCart();});
  expect(await page.evaluate(()=>window.alerts)).toEqual(['Please select a size.']);
  await setup(page,{channel:'grabfood',item:{tillDefaults:{size:'M',options:{temp:'Hot',sweet:'Regular'}}}});
  await page.evaluate(()=>{openPosItem('bol');pzAddToCart();});
  expect(await cart(page)).toEqual([]);
  expect(await page.evaluate(()=>window.alerts)).toEqual(['Please select a size.']);
});

test('ticking alone saves nothing; Save, Always ask and Apply to category write the default',async({page})=>{
  await setup(page);
  await page.evaluate(()=>{window.item={key:'bol',...window.menu.bol};window.__recCostSel={temp:'Hot',sweet:'Regular'};tillOpen(window.item,window.__recCostSel);drawTillDefaults(window.item);});
  const box=page.locator('#tillDefaults'),ask=box.locator('[data-tillask="temp"]');
  await expect(ask).toBeChecked();
  expect(await page.evaluate(()=>window.writes)).toEqual([]);
  await page.evaluate(()=>{window.fail=true;});
  await box.getByRole('button',{name:'Save as default'}).click();
  await expect(box).toContainText('Live now: none');
  expect(await page.evaluate(()=>window.alerts[0])).toContain('PERMISSION_DENIED');
  await page.evaluate(()=>{window.fail=false;});
  await box.getByRole('button',{name:'Save as default'}).click();
  await expect(box).toContainText('Live now: Size: Medium · Temperature: ask · Sweetness: Regular');
  await box.getByRole('button',{name:/Apply to category/}).click();
  await expect(box.locator('[data-tillitem]')).toHaveCount(2);
  await expect(box.locator('label',{hasText:'Cappuccino'}).locator('input')).not.toBeChecked();
  await box.getByRole('button',{name:'Apply to ticked items'}).click();
  await expect(box.locator('[data-tillitem]')).toHaveCount(0);
  expect(await page.evaluate(()=>window.writes)).toEqual([
    {'menuItems/bol/tillDefaults':{size:'M',options:{sweet:'Regular'}}},{'menuItems/caf/tillDefaults':{size:'M',options:{sweet:'Regular'}}}]);
  await expect.poll(()=>page.evaluate(()=>window.logs.map(l=>l[2]))).toEqual(['Size: Medium · Temperature: ask · Sweetness: Regular','copied to Cafe Latte']);
  await ask.uncheck();
  await box.getByRole('button',{name:'Save as default'}).click();
  await expect(box).toContainText('Temperature: Hot');
  // An item deleted elsewhere must not come back as a nameless menu entry.
  await page.evaluate(()=>{delete window.menu.bol;window.writes=[];});
  await box.getByRole('button',{name:'Save as default'}).click();
  expect(await page.evaluate(()=>window.writes)).toEqual([]);
});
