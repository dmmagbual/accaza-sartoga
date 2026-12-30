import {test,expect} from '@playwright/test';
import fs from 'node:fs';
// Regression (31 Dec 2026): "+ payment" redrew the split rows and wiped the notes/coins already
// entered. Runs the real checkout panel; only its neighbours (shift, settings, loyalty) are stubbed.
const src=name=>fs.readFileSync(new URL('../../src/admin/pos/'+name,import.meta.url),'utf8');
const helpers=src('00-shared-state.js').split('\n').filter(line=>/^function (capturePosDraft|trackPosDraft|restorePosDraft|esc)\(/.test(line)).join('\n');

test.beforeEach(async({page})=>{
  page.on('pageerror',e=>console.log('PAGEERROR '+e.message));
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({content:`var posDraft={},posChannel='instore',posCart={},posScopedDisc=[],posChargeBusy=false,posPaymentVerification=null,posCompletedCorrection=null,posQrTicket=null,posMeta={},charged=null,alerts=[];
window.alert=m=>alerts.push(m);window.confirm=()=>true;window.__posPkgs=[];window.__posSettings={denomTracking:true};window.__posShift={id:'s',staff:'Rya',drawer:{b100:10,b50:4,p20:5}};window.__online=true;
var POS_CHANNELS=[{k:'grabfood'}],noop=()=>{};
var peso=n=>'P'+(Math.round(n*100)/100),telemetry=()=>({metric:noop}),posIsPlatform=()=>posChannel!=='instore',channelsCfg=()=>({grabfood:{label:'GrabFood'}}),channelLabel=k=>k,channelRate=()=>0,channelWht=()=>0,channelVat=()=>0;
var posSellerState=()=>({ok:true,seller:'Rya'}),scopedDiscTotal=()=>0,posLoyaltyDiscount=()=>0,posTaxNow=()=>null,posExemptSales=()=>0;
var posActiveMethods=()=>[{name:'Cash'},{name:'GCash'}],isCashMethod=m=>m==='Cash',paymentAccountOptions=()=>[{id:'g1',name:'GCash Main'}];
var resolvedPayment=(m,a,amt,ref)=>({method:m,receivingAccountId:a||'g1',amount:amt,ref:ref}),paymentVerificationPolicy=d=>d.length?'cashier_manager':'none',paymentVerificationSignature=(d,t)=>JSON.stringify([d,t]);
var updateOfflineUI=noop,renderOfflineUI=noop,openDiscountModal=noop,posLoyaltyWireCart=noop,posLoyaltyWireRedeem=noop,posLoyaltyCheckStale=noop,posLoyaltyReset=noop,posLoyaltyCartRow=()=>'',posLoyaltyClaimRow=()=>'',posLoyaltyRedeemButton=()=>'';
var directPaymentRows=rows=>rows.filter(r=>!isCashMethod(r.method)),boothOffline=()=>false;
var chargeSale=async(...a)=>{charged=a;};
${helpers}
${src('50c-cash-denominations.js')}
${src('50e-cart-checkout.js')}
function buildPOS(){document.getElementById('root').innerHTML='<div id="posCartPanel"></div>';renderPosCart();}
function add(k,price){posCart[k]={name:k,qty:1,unitTotal:price};renderPosCart();}`});
  await page.evaluate(()=>{buildPOS();add('Latte',200);add('Mocha',300);});
});
const cash=(page,row,k)=>page.locator(`[data-sdrow="${row}"][data-sdk="${k}"]`);

test('adding, changing or removing a payment keeps the notes entered on the others',async({page})=>{
  await page.check('#posSplitChk');
  await page.fill('[data-pa="0"]','300');
  await cash(page,0,'b200').fill('2');
  await page.click('#posAddPay');
  await expect(cash(page,0,'b200')).toHaveValue('2');
  await expect(page.locator('[data-sdinfo="0"]')).toContainText('Received P400 · change P100');
  await expect(cash(page,1,'b200')).toHaveValue('');
  await page.fill('[data-pa="1"]','150');
  await cash(page,1,'b100').fill('2');
  await page.click('#posAddPay');
  await page.selectOption('[data-pm="2"]','GCash');
  await page.fill('[data-pr="2"]','REF"9');
  await page.fill('[data-pa="2"]','50');
  await page.click('#posAddPay');
  await expect(cash(page,0,'b200')).toHaveValue('2');
  await expect(cash(page,1,'b100')).toHaveValue('2');
  await expect(page.locator('[data-pr="2"]')).toHaveValue('REF"9');
  await page.click('[data-pd="3"]');
  await page.click('[data-pd="0"]'); // the second payer's notes must move up with their own row
  await expect(cash(page,0,'b100')).toHaveValue('2');
  await expect(cash(page,0,'b200')).toHaveValue('');
});

test('a category tap, a new item or a live refresh keeps the split and the money entered',async({page})=>{
  await page.check('#posSplitChk');
  await cash(page,0,'b500').fill('1');
  await page.evaluate(()=>{buildPOS();add('Tea',100);renderPosCart();});
  await expect(page.locator('#posPaySplit')).toBeVisible();
  await expect(page.locator('#posPaySingle')).toBeHidden();
  await expect(cash(page,0,'b500')).toHaveValue('1');
  await expect(page.locator('#posSplitInfo')).toContainText('off by P100');
});

test('single payment keeps its notes and edited change, and Split starts from those notes',async({page})=>{
  await page.fill('#posRcv_b500','1');
  await page.fill('#posRcv_b200','1');
  await page.click('[data-chg="edit"]');
  await page.fill('[data-pcg="b100"]','1');
  await page.fill('[data-pcg="p20"]','5');
  await page.evaluate(()=>buildPOS());
  await expect(page.locator('#posRcv_b500')).toHaveValue('1');
  await expect(page.locator('[data-pcg="p20"]')).toHaveValue('5');
  await page.evaluate(()=>add('Tea',50)); // a new total needs new change
  await expect(page.locator('#posRcv_b200')).toHaveValue('1');
  await expect(page.locator('[data-pcg="p20"]')).toHaveCount(0);
  await page.check('#posSplitChk');
  await expect(cash(page,0,'b500')).toHaveValue('1');
  await page.uncheck('#posSplitChk');
  await expect(page.locator('#posRcv_b500')).toHaveValue('1');
});

test('the charged split carries exactly the notes shown',async({page})=>{
  await page.check('#posSplitChk');
  await page.fill('[data-pa="0"]','300');
  await cash(page,0,'b200').fill('2');
  await page.click('#posAddPay');
  await page.fill('[data-pa="1"]','200');
  await cash(page,1,'b100').fill('2');
  await page.evaluate(()=>buildPOS());
  await page.click('#posCharge');
  await expect.poll(()=>page.evaluate(()=>!!charged||alerts.join())).toBe(true);
  const text=await page.evaluate(()=>JSON.stringify(charged));
  expect(text).toContain('"amount":300,"tendered":400,"change":100,"ref":"","cashReceived":{"b200":2}');
  expect(text).toContain('"amount":200,"tendered":200,"change":0,"ref":"","cashReceived":{"b100":2}');
});

test('entries never leak into the next sale, a cleared sale or another channel',async({page})=>{
  const enter=async()=>{await page.fill('#posRcv_b500','1');await page.check('#posSplitChk');await cash(page,0,'b500').fill('3');};
  const empty=async()=>{await expect(page.locator('#posSplitChk')).not.toBeChecked();await expect(page.locator('#posRcv_b500')).toHaveValue('');await page.check('#posSplitChk');await expect(cash(page,0,'b500')).toHaveValue('');await page.uncheck('#posSplitChk');};
  await enter();
  await page.click('#posClear');
  await empty();
  await page.evaluate(()=>add('Latte',200));
  await enter();
  await page.click('[data-rm]'); // the customer walks away and the lines are removed one by one
  await empty();
  await page.evaluate(()=>add('Latte',200));
  await enter();
  await page.selectOption('#posChannelSel','grabfood');
  await expect(page.locator('#posPlatRef')).toBeVisible();
  await page.selectOption('#posChannelSel','instore');
  await expect(page.locator('#posSplitChk')).toBeVisible();
  await empty();
});

test('a kept-change tip survives a redraw only while the change due is the same',async({page})=>{
  await page.fill('#posRcv_b500','1');
  await page.fill('#posRcv_b100','1');
  await page.check('#posKeep');
  await page.fill('#posKeepAmt','60');
  await page.evaluate(()=>{buildPOS();renderPosCart();});
  await expect(page.locator('#posKeep')).toBeVisible();
  await expect(page.locator('#posKeep')).toBeChecked();
  await expect(page.locator('#posKeepAmt')).toHaveValue('60');
  await page.click('#posCharge');
  await expect.poll(()=>page.evaluate(()=>JSON.stringify(charged))).toContain('"b500":1');
  const paid=await page.evaluate(()=>charged[2][0]);
  expect(paid).toMatchObject({tendered:600,change:40,tipRounding:60});
  await page.evaluate(()=>add('Tea',50));
  await expect(page.locator('#posKeep')).not.toBeChecked();
});
