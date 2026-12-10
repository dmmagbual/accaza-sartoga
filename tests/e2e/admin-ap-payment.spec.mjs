import {test,expect} from '@playwright/test';

test.beforeEach(async({page})=>{
  await page.route('**/*',route=>route.request().isNavigationRequest()
    ?route.fulfill({contentType:'text/html',body:'<!doctype html><style>body{overflow-x:hidden}</style><meta name="viewport" content="width=device-width,initial-scale=1"><div id="tab-payables"><div id="adminPayablesRoot"></div></div><div id="tab-petty" style="display:none"><div id="pettyRoot"></div></div>'})
    :route.abort());
  await page.goto('/ap-fixture');
  await page.evaluate(()=>{
    const bill=(party,ref,amount)=>({party,ref,amount,status:'open',due:'2026-12-15'});
    const bills=new Map([['000',bill('Bien','INV-OLDER',80)]]);
    for(let i=1;i<=51;i++)bills.set(String(i).padStart(3,'0'),bill('unknown','unknown',5));
    bills.set('052',bill('Bien','INV-NEW',120));
    window.commands=[];
    window.AccazaDate={key:()=>'2026-12-09'};
    window.__accazaAuthz={uid:'fixture-user'};
    window.__canAccessPayables=()=>true;
    window.canOpenAdminRoute=()=>true;
    const modules=new Map();
    window.__accazaRegisterModule=(name,start)=>modules.set(name,start);
    window.__accazaLoadAdminModule=async name=>{if(!modules.has(name))throw Error('Unexpected module '+name);};
    window.openRegister=()=>modules.get('payables')('payables');
    window.posSwitchTab=async(tab='petty')=>{
      if(tab!=='petty')throw Error('Unexpected tab '+tab);
      document.getElementById('tab-payables').style.display='none';
      document.getElementById('tab-petty').style.display='block';
      modules.get('register')(tab);
      return true;
    };
    window.__accaza={
      subscribe(){},
      ref:(_,path)=>path,query:(path,...constraints)=>({path,...Object.assign({},...constraints)}),
      orderByChild:field=>({field}),startAt:status=>({status}),endAt:(_,cursor)=>({cursor}),limitToLast:limit=>({limit}),
      async get(q){
        if(q==='cfAccounts')return {val:()=>({bank:{name:'Operating bank'},cash_float:{name:'Till float'},closed:{active:false,name:'Old bank'}})};
        if(typeof q==='string'&&q.startsWith('payables/'))return {val:()=>bills.get(q.slice(9))};
        if(q.path!=='payables'||q.field!=='status'||![51,52].includes(q.limit))throw Error('Unexpected query');
        const rows=[...bills].filter(([key,v])=>v.status===q.status&&(!q.cursor||key<=q.cursor)).slice(-q.limit);
        return {forEach(fn){rows.forEach(([key,v])=>fn({key,val:()=>v}));}};
      },
      async postFinancialCommand(payload){window.commands.push(payload);return {data:{ok:true}};}
    };
  });
  await page.addStyleTag({path:'styles.css'}); await page.addStyleTag({path:'assets/css/admin-backoffice.css'});
  for(const path of ['assets/js/shared/references.js','assets/js/admin/form-dialog.js','assets/js/admin/register.js','assets/js/admin/payables.js'])await page.addScriptTag({path});
  await page.evaluate(()=>{window.alert=()=>{};});
});

test('Pay bill preselects the document and keeps partial allocations across bounded pages',async({page})=>{
  await page.evaluate(()=>window.openRegister());
  await page.getByRole('button',{name:'Pay bill',exact:true}).click();
  await expect(page.locator('#pvType')).toHaveValue('ap_settlement');
  await expect(page.locator('#pvCreate')).toHaveText('Choose supplier bills');
  const dialog=page.getByRole('dialog',{name:'Payment of Accounts Payable'});
  await expect(dialog.getByRole('combobox')).toHaveValue('Bien');
  await expect(dialog.getByRole('checkbox',{name:/INV-NEW/})).toBeChecked();
  await expect(dialog.getByRole('spinbutton')).toHaveValue('120.00');
  await dialog.getByRole('spinbutton').fill('30.25');
  await dialog.getByRole('button',{name:'Load more open bills'}).click();
  await expect(dialog.getByRole('checkbox',{name:/INV-OLDER/})).toBeVisible();
  await dialog.getByRole('checkbox',{name:/INV-OLDER/}).check();
  await expect(dialog.getByRole('status')).toContainText('110.25');
  await expect(dialog.getByRole('status')).toContainText('89.75');
  await expect(dialog.getByRole('option',{name:'unknown'})).toHaveCount(0);
  await dialog.getByRole('button',{name:'Review payment'}).click();
  const confirm=page.getByRole('dialog',{name:'Confirm supplier payment'});
  await expect(confirm).toContainText('110.25');
  await expect(confirm.getByRole('option',{name:'Till float'})).toHaveCount(0);
  await expect(confirm.getByRole('option',{name:'Old bank'})).toHaveCount(0);
  await confirm.getByLabel(/Pay from/).selectOption('bank');
  await confirm.getByLabel(/Payment reference/).fill('BANK-458');
  await confirm.getByRole('button',{name:/Post.*110.25/}).click();
  await expect(confirm).toHaveCount(0);
  const commands=await page.evaluate(()=>window.commands);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({action:'pay_payable_batch',supplierId:'Bien',accountId:'bank',paymentSource:'bank',date:'2026-12-09',ref:'BANK-458',allocations:[{documentId:'052',amount:30.25},{documentId:'000',amount:80}]});
});

test('Cash Payments validates a partial single bill and posts only the selected amount',async({page})=>{
  await page.evaluate(()=>window.posSwitchTab('petty'));
  const transactionType=page.locator('#pvType');
  await expect(transactionType).toHaveValue('expense');
  await transactionType.selectOption({label:'Payment of Accounts Payable'});
  const dialog=page.getByRole('dialog',{name:'Payment of Accounts Payable'});
  await dialog.getByRole('combobox').selectOption('Bien');
  await dialog.getByRole('checkbox',{name:/INV-NEW/}).check();
  const amount=dialog.getByRole('spinbutton'),review=dialog.getByRole('button',{name:'Review payment'});
  await amount.fill('121');await expect(review).toBeDisabled();
  await amount.fill('0');await expect(review).toBeDisabled();
  await amount.fill('45.10');await expect(review).toBeEnabled();
  await expect(dialog.getByRole('status')).toContainText('74.90');
  await review.click();
  const confirm=page.getByRole('dialog',{name:'Confirm supplier payment'});
  await confirm.getByLabel(/Pay from/).selectOption('owner_capital');
  await confirm.getByLabel(/Payment reference/).fill('OWNER-1');
  await confirm.getByRole('button',{name:/Post.*45.10/}).click();
  await expect(confirm.getByRole('alert')).toContainText(/owner or partner/i);
  await confirm.getByLabel(/Owner or partner/).fill('Dan');
  await confirm.getByRole('button',{name:/Post.*45.10/}).click();
  await expect(confirm).toHaveCount(0);
  const commands=await page.evaluate(()=>window.commands);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({action:'pay_payable',documentId:'052',amount:45.1,accountId:'owner_capital',ownerName:'Dan',ref:'OWNER-1'});
});

test('source details resolve a cold linked invoice by key and retain bill access on source failures',async({page})=>{
  await page.evaluate(()=>{
    const api=window.__accaza,original=api.get;
    window.purchaseAccess=true;window.sourceState='found';window.sourceReads=[];
    window.canOpenAdminRoute=tab=>tab!=='purchases'||window.purchaseAccess;
    api.get=async q=>{
      if(q==='payables/052')return {val:()=>({party:'Bien',ref:'INV-NEW',amount:120,status:'open',purchaseInvoiceId:'pinv_link'})};
      if(q==='purchaseInvoices/pinv_link'){
        window.sourceReads.push(q);
        if(window.sourceState==='error')throw Error('offline');
        if(window.sourceState==='wait')await new Promise(resolve=>{window.finishSource=resolve;});
        return {val:()=>window.sourceState==='missing'?null:{documentNo:'PUR-2026-0042',supplier:'Bien Trading',description:'Paper cups'}};
      }
      return original(q);
    };
    window.openRegister();
  });
  const details=page.getByRole('row').filter({hasText:'INV-NEW'}).getByRole('button',{name:'Details'});
  const back=page.getByRole('button',{name:'Back to bills'});
  await details.click();
  await expect(page.getByText('PUR-2026-0042')).toBeVisible();
  await expect(page.getByText('Paper cups')).toBeVisible();
  await back.click();
  await page.evaluate(()=>{window.purchaseAccess=false;});
  await details.click();
  await expect(page.getByText(/Purchases access is required/)).toBeVisible();
  expect(await page.evaluate(()=>window.sourceReads)).toHaveLength(1);
  await back.click();
  await page.evaluate(()=>{window.purchaseAccess=true;window.sourceState='missing';});
  await details.click();
  await expect(page.getByText(/linked source record could not be found/)).toBeVisible();
  await back.click();
  await page.evaluate(()=>{window.sourceState='error';});
  await details.click();
  await expect(page.getByText(/Could not load the linked source/)).toBeVisible();
  await expect(page.getByText('No payments recorded.')).toBeVisible();
  await back.click();
  await page.evaluate(()=>{window.sourceState='wait';});
  await details.click();
  await expect(page.getByText('Loading linked source…')).toBeVisible();
  await back.click();
  await page.evaluate(()=>window.finishSource());
  await expect(details).toBeVisible();
  await expect(page.getByText('Paper cups')).toHaveCount(0);
});

test('a delayed funding read preserves the selected allocation and opens one confirmation',async({page})=>{
  await page.evaluate(async()=>{
    const api=window.__accaza,original=api.get;
    window.accountReads=0;
    api.get=async q=>{
      if(q==='cfAccounts'){window.accountReads++;await new Promise(resolve=>{window.finishAccounts=resolve;});}
      return original(q);
    };
    await window.posSwitchTab();await window.openCashPayableSettlement('052');
  });
  const dialog=page.getByRole('dialog',{name:'Payment of Accounts Payable'});
  await dialog.getByRole('spinbutton').fill('37.50');
  await dialog.getByRole('button',{name:'Review payment'}).click();
  await expect.poll(()=>page.evaluate(()=>window.accountReads)).toBe(1);
  await page.evaluate(()=>document.querySelector('#apPaymentDialog form').requestSubmit());
  expect(await page.evaluate(()=>window.accountReads)).toBe(1);
  await page.evaluate(()=>window.finishAccounts());
  const confirm=page.getByRole('dialog',{name:'Confirm supplier payment'});
  await expect(confirm).toHaveCount(1);
  await expect(confirm.getByRole('button',{name:/Post.*37.50/})).toBeVisible();
});
