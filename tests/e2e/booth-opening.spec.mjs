import {test,expect} from '@playwright/test';

test('booth float approval stays above the PIN form and cancellation preserves the shift entry',async({page})=>{
  await page.route('**/booth-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body></body>'}));
  await page.route('**/firebase-client.mjs',route=>route.fulfill({contentType:'text/javascript',body:`
    export const firebaseConfig={}, auth={currentUser:{uid:'cashier'}}, inMemoryPersistence={};
    export const initializeApp=()=>({}), deleteApp=()=>{}, initializeAccazaAppCheck=()=>{}, getAuth=()=>({}), setPersistence=()=>{};
    export const signInWithEmailAndPassword=async()=>({user:{getIdToken:async()=>'fixture-token'}});
    export const callables={createManagerApproval:async data=>{
      window.approvals.push(data);
      return {data:{approvalId:'approved-float'}};
    }};
  `}));
  await page.goto('/booth-fixture');
  await page.addScriptTag({url:'/assets/js/admin/form-dialog.js'});
  await page.addScriptTag({path:'src/admin/register/80-shift-lifecycle-zreport.js'});
  await page.evaluate(async()=>{
    const {requestManagerApproval}=await import('/assets/js/admin/manager-approval.mjs');
    window.approvals=[];
    window.openings=[];
    window.posRegisterId='R123456789abc';
    window.fixedFloatCfg=1000;window.peso=n=>'PHP '+n;window.posEventRegisters={[window.posRegisterId]:{status:'active',eventName:'Campus'}};window.eventLabel=r=>r.eventName;
    window.denomRead=()=>({total:1500,counts:{b500:3}});
    window.F=()=>window.AccazaFormDialog;
    window.A=()=>({managerApproval:requestManagerApproval,openLinkedPosShift:async data=>{window.openings.push(data);return {data:{shift:{id:'internal',shiftReference:'S1',registerId:data.registerId,openingFloat:data.openingFloat,status:'open'}}};}});
    window.openShift();
  });

  const pin=page.locator('[data-afd="pin"]'),reason=page.locator('[data-afd="floatSource"]');
  const submit=page.locator('[data-afd-submit]');
  const explanation='undeposited';
  await pin.fill('1234');
  await reason.selectOption(explanation);
  await submit.click();
  await expect(submit).toBeDisabled();
  // Use real pointer actions. Visibility alone would pass for a covered prompt.
  await page.locator('#maEmail').click();
  await page.locator('#maCancel').click();
  const error=page.locator('[data-afd-error]');
  await expect(error).toBeVisible();
  await expect(error).toContainText(/approval.*cancelled/i);
  await expect(pin).toHaveValue('1234');
  await expect(reason).toHaveValue(explanation);
  await expect(submit).toBeEnabled();
  expect(await page.evaluate(()=>[window.approvals.length,window.openings.length])).toEqual([0,0]);

  await submit.click();
  await page.locator('#maEmail').fill('manager@example.test');
  await page.locator('#maPass').fill('fixture');
  await page.locator('#maOk').click();
  await expect(page.getByText('Shift opened · Campus · S1 · PHP 1500')).toBeVisible();
  await page.getByRole('button',{name:'OK'}).click();
  await expect(page.locator('#accazaFormDialog')).toHaveCount(0);
  expect(await page.evaluate(()=>window.approvals)).toEqual([expect.objectContaining({action:'booth_opening_float',amount:1500,sourceId:'R123456789abc'})]);
  expect(await page.evaluate(()=>window.openings)).toEqual([expect.objectContaining({registerId:'R123456789abc',approvalId:'approved-float',openingFloat:1500,floatSource:'undeposited'})]);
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
