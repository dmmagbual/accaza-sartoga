import assert from 'node:assert/strict';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
import Event from '../functions/lib/event-register.js';
import Safety from '../functions/lib/write-safety.js';
import Handover from '../functions/lib/shift-handover.js';
const now=Date.parse('2026-12-12T04:00:00Z');
const db=createFakeDatabase({menuItems:{latte:{priceS:95,optionsSet:true}},admins:{m:'manager',a:'cashier',b:'cashier'},adminPerms:{a:{pos:true},b:{pos:true}},
  posStaff:{a:{name:'Cafe',accountUid:'a'},b:{name:'Booth',accountUid:'b'}}});
const {exports:f,internal}=loadFunctions(db,{expose:['posPinSecret','eventDrawers','onOpenEventShift'],now,libOverrides:{'./lib/write-safety':{...Safety,safeAtomicUpdate:(db,w)=>Safety.safeAtomicUpdate(db,structuredClone(w))}}});
for(const id of ['a','b'])await db.ref('posStaffSecrets/'+id).set(internal.posPinSecret('5432'));
const req=(uid,data)=>({auth:{uid,token:{}},data});
const setup={action:'create',eventName:'Market',venue:'Campus',registerName:'North',staffIds:{b:true},start:'2026-12-11',end:'2026-12-12',pricing:{mode:'fixed',amount:5}};
await assert.rejects(f.managePosEvent(req('a',setup)),/permission/);
const {registerId,eventId}=await f.managePosEvent(req('m',setup));
assert.equal(db.data().posEventRegisters[registerId].openingFloat,undefined);
// No approval is created anywhere below: the booth cashier opens alone (owner decision, 16 Dec 2026).
const opening=(id,source='cashless',amount=0,openCount={})=>({pin:'5432',openingFloat:amount,openCount,registerId:id,floatSource:source});
const open=async(uid,id)=>f.openLinkedPosShift(req(uid,id?opening(id):{pin:'5432',openingFloat:0,openCount:{}}));
await assert.rejects(open('a',registerId),/assignment/);
const main=(await open('a')).shift;
await db.ref('posSettings/fixedFloat').set(4000);
await db.ref('posEventRegisters/'+registerId).update({openingFloat:4000,floatSource:'undeposited'});
const zero=opening(registerId);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,pin:'0000'})),/PIN/);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,openingFloat:-1})),/invalid/);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,openingFloat:100,floatSource:'undeposited',openCount:{b50:1}})),/match/);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,openingFloat:null})),/amount/);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,floatSource:'cash'})),/source/);
const booth=(await f.openLinkedPosShift(req('b',zero))).shift;
assert.equal(booth.floatSource,'cashless');
assert.equal(booth.floatMode,'opening-count');
assert.equal(booth.configuredFloat,null);
assert.equal(db.data().financialApprovals,undefined,'no manager approval is needed or created');
const openAudit=Object.values(db.data().operationalAudit).find(row=>row.sourceId===booth.id);
assert.deepEqual([openAudit.actorUid,openAudit.registerId,openAudit.floatSource,openAudit.openingFloat],['b',registerId,'cashless',0]);
assert.equal(db.data().financialMovements,undefined);
const txn0='pos_event_zero_test';
await assert.rejects(f.syncOfflinePosSale(req('b',{transactionId:txn0,order:{id:'POS-BOOTHZERO',clientTxnId:txn0,shiftId:booth.id,source:'pos',status:'Completed',timestamp:now,total:100,subtotal:100,payment:'Cash',payments:[{method:'Cash',amount:100,tendered:100,change:0}],lineItems:[{itemKey:'latte',qty:1,unitTotal:100}]},drawerDelta:{b100:1}})),/disabled/);
assert.equal(db.data().posActiveShift.id,main.id);
assert.equal(db.data().posEventActive[registerId].id,booth.id);
assert.equal(Event.activePath(booth.id),'/posEventActive/'+registerId);
await assert.rejects(open('b',registerId),/existing drawer/);
await assert.rejects(f.managePosEvent(req('m',{action:'pending',registerId})),/Close/);
const order={eventId:'forged'};
Event.stamp(order,booth);
assert.equal(order.eventId,eventId);
Event.stamp(order,main);
assert.equal(order.eventId,undefined);
assert.equal(Handover.cashSnapshot(booth,{b100:5},200).cashToSettle,500);
assert.equal(Handover.cashSnapshot(main,{b100:5},200).cashToSettle,300);
console.log('PASS independent event drawers, permissions, ownership, attribution and turnover');

// Back-office expense tags reference existing movements. No second posting.
const call=data=>f.managePosEvent(req('m',data));
await db.ref().update({
  'orders/POS-12345':{id:'POS-12345',shiftId:booth.id,status:'Completed',inventoryDeducted:true,cogsSnapshot:35},
  'financialMovements/sale_POS-12345':{sourceId:'POS-12345',lines:[{account:'revenue:sales',credit:100}]},
  'financialMovements/refund_12345':{sourceId:'POS-12345',lines:[{account:'revenue:sales_reversal',debit:10}]},
  'financialMovements/rent':{sourceId:'rent',sourceType:'pettyVoucher',documentNo:'PV-202612-0007',payee:'Campus office',occurredAt:now,lines:[{account:'coa:6010',debit:15}]}
});
await call({action:'tag',eventId,movementId:'rent'});
await assert.rejects(call({action:'tag',eventId,movementId:'rent'}),/existing/);
const report=await call({action:'results',eventId});
assert.deepEqual({...report.totals},{orders:1,net:90,cost:35,expenses:15,variance:0,unresolved:0,contribution:40});
assert.equal(report.eventName,'Market');
assert.equal(report.shifts[0].reference,booth.shiftReference);
assert.equal(report.expenses[0].reference,'PV-202612-0007');
assert.ok(!JSON.stringify(report.shifts).includes(booth.id),'no internal shift key reaches the screen');
await db.ref().update({['shifts/'+booth.id+'/status']:'closed',['posEventActive/'+registerId]:null});
await call({action:'pending',registerId});
await assert.rejects(call({action:'complete',registerId}),/verification/);
await db.ref('shiftCloseReceipts/'+booth.id).set({status:'verified'});
await call({action:'complete',registerId});
await assert.rejects(open('b',registerId),/assignment/);
const funded=await call(setup);
const fund=async(id,source='undeposited')=>f.openLinkedPosShift(req('b',opening(id,source,100,{b100:1})));
await assert.rejects(fund(funded.registerId),/holds ₱0\.00 only/);
await db.ref('cashCustody/source').set({remaining:150,amount:150,closedAt:now-500});
const shift=(await fund(funded.registerId)).shift;
assert.equal(db.data().cashCustody.source.remaining,50);
const movement=db.data().financialMovements['event_float_'+shift.id];
assert.equal(movement.lines[0].debit,100);
assert.equal(movement.lines[1].credit,100);
await assert.rejects(fund(funded.registerId),/existing drawer/);
assert.equal(db.data().cashCustody.source.remaining,50);
console.log('PASS posted event contribution, refunds, completed register, custody funding and retry');

await db.ref().update({['shifts/'+shift.id+'/status']:'closed',['posEventActive/'+funded.registerId]:null,
  'financialMovements/cafe_cash':{id:'cafe_cash',sourceType:'order',occurredAt:now,postedAt:now,lines:[{account:'asset:register_cash',debit:5000},{account:'revenue:sales',credit:5000}]},
  'posActiveShift/drawer':{b100:50},['shifts/'+main.id+'/drawer']:{b100:50}});
const local=await call(setup);
const cashShift=(await fund(local.registerId,'cash')).shift;
assert.equal(cashShift.fundingShiftId,main.id);
assert.equal(db.data().posActiveShift.payOuts[0].amount,100);
assert.equal(db.data().shifts[main.id].payOuts[0].eventShiftId,cashShift.id);
assert.equal(db.data().posActiveShift.drawer.b100['.sv'].increment,-1);
assert.equal(db.data().cashCustody.source.remaining,50);
assert.equal(db.data().financialMovements['event_float_'+cashShift.id],undefined);
console.log('PASS same-account transfer, drawer payout and atomic denomination decrement request');

const txn='pos_event_sale_0001';
const cmd={transactionId:txn,order:{id:'POS-EVT123',clientTxnId:txn,eventId:'fake',shiftId:cashShift.id,source:'pos',status:'Completed',timestamp:now,total:100,subtotal:100,payment:'Cash',payments:[{method:'Cash',amount:100,tendered:100,change:0}],lineItems:[{itemKey:'latte',qty:1,unitTotal:100}]},drawerDelta:{b100:1}};
await f.syncOfflinePosSale(req('b',cmd));
await f.syncOfflinePosSale(req('b',cmd));
assert.throws(()=>Event.validateLines(cashShift,[{itemKey:'latte',qty:1,unitTotal:95}]),/price/);
assert.equal(db.data().orders['POS-EVT123'].eventId,cashShift.eventId);
assert.equal(db.data().activeOrders['POS-EVT123'].registerId,local.registerId);
assert.equal(db.data().posEventActive[local.registerId].drawer.b100,2);
assert.equal(db.data().shifts[cashShift.id].drawer.b100,2);
assert.equal(db.data().posActiveShift.id,main.id);
assert.equal(db.data().posActiveShift.offlineSyncApplied,undefined);
console.log('PASS queued booth sale replay credits its own shift and drawer exactly once');

// 16 Dec 2026: a price or add-on that differs from the opening menu never loses a paid sale.
const oddTxn='pos_event_odd_0001',odd=structuredClone(cmd);
Object.assign(odd,{transactionId:oddTxn});Object.assign(odd.order,{id:'POS-EVTODD',clientTxnId:oddTxn});
odd.order.lineItems=[{itemKey:'latte',name:'Latte',qty:1,unitTotal:100,optLabels:['New syrup']}];
await f.syncOfflinePosSale(req('b',odd));
assert.equal(db.data().orders['POS-EVTODD'].total,100);
assert.match(Object.values(db.data().posTotalChecks['POS-EVTODD'].eventIssues)[0],/Latte: Unknown event add-on/);
assert.equal(db.data().posTotalChecks['POS-EVT123'],undefined,'a matching booth sale is not flagged');
assert.deepEqual(Event.lineIssues({registerId:'R'},[{itemKey:'x'}]),[],'a shift without a frozen menu never blocks');
console.log('PASS changed add-on is saved and flagged');

// Booth without signal: GCash is accepted with a reference and waits for a manager.
await db.ref('posSettings/payMethods').set([{name:'GCash',verificationPolicy:'cashier_manager'}]);
const gcash=(n,extra={})=>{const id='pos_event_gcash_000'+n,c=structuredClone(cmd);c.transactionId=id;c.drawerDelta={};
  Object.assign(c.order,{id:'POS-EVTG'+n,clientTxnId:id,payment:'GCash',payments:[{method:'GCash',amount:100,ref:'REF90000'+n,receivingAccountId:'gcash'}],...extra});return c;};
await assert.rejects(f.syncOfflinePosSale(req('b',gcash(1))),/Cashier verification is required/);
await f.syncOfflinePosSale(req('b',gcash(2,{offlineRung:true})));
assert.equal(db.data().orders['POS-EVTG2'].paymentStatus,'pending');
assert.equal(db.data().orders['POS-EVTG2'].paymentVerificationPolicy,'manager_only');
const noRef=gcash(3,{offlineRung:true});noRef.order.payments[0].ref='';
await assert.rejects(f.syncOfflinePosSale(req('b',noRef)),/reference/);
await f.syncOfflinePosSale(req('b',gcash(4,{offlineRung:true,cashierVerificationIntent:true})));
assert.equal(db.data().orders['POS-EVTG4'].paymentStatus,'cashier_verified','a payment checked before the signal dropped keeps its verification');
console.log('PASS offline booth payment waits for manager verification');

// Prices: per size, older one-price events still work, percentages end in whole pesos.
const rule={mode:'custom',prices:{latte:{S:180,L:220},mocha:200}};
assert.deepEqual(['S','M','L'].map(z=>Event.price(150,'latte',rule,z)),[180,150,220]);
assert.deepEqual(['S','M','L'].map(z=>Event.price(150,'mocha',rule,z)),[200,200,200]);
assert.deepEqual([155,165,175].map(p=>Event.price(p,'x',{mode:'percent',amount:10})),[171,182,193]);
await assert.rejects(call({...setup,pricing:{mode:'custom',prices:{latte:{XL:5}}}}),/custom price/);
await assert.rejects(call({...setup,pricing:{mode:'custom',prices:{latte:{S:0}}}}),/custom price/);
console.log('PASS prices per size and whole-peso percentages');

// Accounts with an open booth shift, and booth drawers needing a recount, are visible to management.
assert.equal(await internal.onOpenEventShift(db,'b'),true);
assert.equal(await internal.onOpenEventShift(db,'zz'),false);
assert.equal((await internal.eventDrawers(db)).find(row=>row.id===local.registerId).label,'Market · North');

// Sold out list: the assigned cashier may update it, other staff may not.
await f.managePosEvent(req('b',{action:'availability',registerId:local.registerId,unavailable:{latte:true}}));
assert.equal(db.data().posEventRegisters[local.registerId].unavailable.latte,true);
await assert.rejects(f.managePosEvent(req('a',{action:'availability',registerId:local.registerId,unavailable:{}})),/not assigned/);
await assert.rejects(f.managePosEvent(req('b',{action:'update',registerId:local.registerId,end:'2026-12-20'})),/permission/);

// Editing: the extra day and new staff apply, names are fixed after trading, reopen undoes End selling.
await call({action:'update',registerId:local.registerId,end:'2026-12-20',staffIds:{a:true,b:true},pricing:{mode:'standard'}});
const edited=db.data().posEventRegisters[local.registerId];
assert.deepEqual([edited.end,edited.staffAccounts.a,edited.pricing.mode,edited.lastShiftId],['2026-12-20','a','standard',cashShift.id]);
assert.equal(JSON.parse(db.data().posEventActive[local.registerId].eventMenu).latte.prices.S,100,'the open shift keeps its opening prices');
await assert.rejects(call({action:'update',registerId:local.registerId,eventName:'Other'}),/fixed after the first shift/);
await assert.rejects(call({action:'update',registerId:local.registerId,end:'2026-12-01'}),/dates/);
const spare=await call({...setup,eventName:'Fair'});
await call({action:'pending',registerId:spare.registerId});
await assert.rejects(call({action:'reopen',registerId:local.registerId}),/Close/);
await call({action:'reopen',registerId:spare.registerId});
assert.equal(db.data().posEventRegisters[spare.registerId].status,'active');
await call({action:'update',registerId:spare.registerId,eventName:'Night fair'});
assert.equal(db.data().posEventHistory[spare.registerId].eventName,'Night fair');
console.log('PASS event edit, reopen and booth sold out list');

// Rent is tagged by reference before the first shift, may be shared, and a void removes it.
await db.ref().update({
  'financialMovements/booth_rent':{id:'booth_rent',sourceType:'pettyVoucher',sourceId:'v9',documentNo:'PV-202612-0009',payee:'Mall',occurredAt:now,lines:[{account:'coa:6010',debit:1000},{account:'asset:cash_awaiting_deposit',credit:1000}]},
  'financialMovements/stock_buy':{id:'stock_buy',sourceType:'purchaseInvoice',sourceId:'p1',occurredAt:now,lines:[{account:'asset:inventory',debit:50},{account:'asset:cash_awaiting_deposit',credit:50}]}});
const choices=(await call({action:'expenses',eventId:spare.eventId,date:'2026-12-12'})).expenses;
assert.ok(choices.some(row=>row.reference==='PV-202612-0009'&&row.amount===1000&&row.detail.startsWith('Mall')));
assert.ok(!choices.some(row=>row.key==='stock_buy'||row.key.startsWith('sale_')),'stock purchases and sales are not event expenses');
assert.equal(choices.find(row=>row.key==='rent').tagged,'other');
await assert.rejects(call({action:'tag',eventId:spare.eventId,movementId:'booth_rent',amount:1200}),/share/);
await call({action:'tag',eventId:spare.eventId,movementId:'booth_rent',amount:400});
assert.equal((await call({action:'results',eventId:spare.eventId})).totals.expenses,400);
await db.ref('financialMovements/booth_rent_void').set({sourceType:'pettyVoucher',sourceId:'v9',occurredAt:now,lines:[{account:'coa:6010',credit:1000},{account:'asset:cash_awaiting_deposit',debit:1000}]});
assert.equal((await call({action:'results',eventId:spare.eventId})).totals.expenses,0);
assert.ok(!(await call({action:'expenses',eventId:spare.eventId,date:'2026-12-12'})).expenses.some(row=>row.reference==='PV-202612-0009'),'a voided expense is no longer offered');
console.log('PASS expenses by reference, shared and voided');

// Control audit: café and booth trade together and every peso is accounted for at each step.
const Drawer=(await import('../functions/lib/register-drawer.js')).default;
const sale=(id,amount)=>({id,sourceType:'order',sourceId:id,lines:[{account:'asset:register_cash',debit:amount,credit:0},{account:'revenue:sales',debit:0,credit:amount}]});
const handed=(id,amount)=>({sourceType:'shift',sourceId:id,lines:[{account:'asset:cash_awaiting_deposit',debit:amount,credit:0},{account:'asset:register_cash',debit:0,credit:amount}]});
for(const source of ['cash','undeposited']){
  const shifts={CAFE:{id:'CAFE',status:'open',openingFloat:4000,...(source==='cash'?{payOuts:[{amount:1000,eventShiftId:'BOOTH'},{amount:30}]}:{})},BOOTH:{id:'BOOTH',registerId:'R1',status:'open',floatSource:source,openingFloat:1000}};
  const movements={base:{lines:[{account:'asset:register_cash',debit:4000,credit:0}]},a:sale('A',2000),b:sale('B',1500)};
  if(source==='undeposited')movements.f={sourceType:'shift',sourceId:'BOOTH',lines:[{account:'asset:register_cash',debit:1000,credit:0},{account:'asset:cash_awaiting_deposit',debit:0,credit:1000}]};
  const audit=active=>{const c=Drawer.registerDrawerControl({movements,orderShiftOf:o=>({A:'CAFE',B:'BOOTH'}[o]),floatAmount:4000,activeShift:active,shifts});return [c.residual,c.shiftsOff.length];};
  assert.deepEqual(audit(shifts.CAFE),[0,0],source+': both open');
  shifts.BOOTH.status='handover_pending';movements.bh=handed('BOOTH',2500);
  assert.deepEqual(audit(shifts.CAFE),[0,0],source+': booth handed over');
  Object.assign(shifts.BOOTH,{status:'closed',closeAt:now});
  assert.deepEqual(audit(shifts.CAFE),[0,0],source+': booth closed, café open');
  // Both close paths replace the payOuts rows with a total; the rows stay in the Z report.
  Object.assign(shifts.CAFE,{status:'closed',closeAt:now,payOuts:source==='cash'?1030:0,zReport:{payOutEntries:shifts.CAFE.payOuts||[],sales:[]}});movements.ch=handed('CAFE',source==='cash'?1000:2000);
  assert.deepEqual(audit({}),[0,0],source+': both closed');
  movements.bh=handed('BOOTH',2400);
  assert.deepEqual(audit({}),[100,1],source+': a real gap is still reported');
}
console.log('PASS control audit with café and booth drawers');

// Real posting code: a manager verifies the offline payment in one step, and a real voucher void leaves the event.
{
  const db=createFakeDatabase({menuItems:{latte:{priceS:100,optionsSet:true}},admins:{m:'manager',m2:'manager',b:'cashier',s:'staff'},adminPerms:{b:{pos:true},s:{pos:true,registerOps:true}},posStaff:{b:{name:'Booth',accountUid:'b'}},
    cfAccounts:{gcash:{name:'GCash',type:'ewallet',active:true,feedMethods:['GCash']}},posSettings:{payMethods:[{name:'GCash'}]}});
  const {exports:f,internal}=loadFunctions(db,{expose:['posPinSecret','postControlledPettyVoucherUnlocked'],now,libOverrides:{'./lib/write-safety':{...Safety,safeAtomicUpdate:(d,w)=>Safety.safeAtomicUpdate(d,structuredClone(w))}}});
  await db.ref('posStaffSecrets/b').set(internal.posPinSecret('5432'));
  const {registerId,eventId}=await f.managePosEvent(req('m',{...setup,pricing:{mode:'standard'}}));
  const shift=(await f.openLinkedPosShift(req('b',{pin:'5432',openingFloat:0,openCount:{},registerId,floatSource:'cashless'}))).shift;
  const id='pos_event_verify_01';
  await f.syncOfflinePosSale(req('b',{transactionId:id,drawerDelta:{},order:{id:'POS-OFFG1',clientTxnId:id,shiftId:shift.id,source:'pos',status:'Completed',channel:'instore',offlineRung:true,timestamp:now,total:100,subtotal:100,payment:'GCash',payments:[{method:'GCash',amount:100,ref:'REF900077',receivingAccountId:'gcash',receivingAccountName:'GCash'}],lineItems:[{itemKey:'latte',qty:1,unitTotal:100}]}}));
  await assert.rejects(f.processOrderAdjustment(req('s',{action:'cashier_verify_payment',orderId:'POS-OFFG1',reference:'REF900077'})),/manager-only/);
  await db.ref('financialApprovals/AP_OFF').set({action:'validate_payment',sourceId:'POS-OFFG1',amount:100,requestedBy:'m',approvedBy:'m',approvedRole:'manager',approvedName:'M',approvedAt:now,expiresAt:now+300000});
  await f.processOrderAdjustment(req('m',{action:'manager_validate_payment',orderId:'POS-OFFG1',approvalId:'AP_OFF'}));
  assert.equal(db.data().orders['POS-OFFG1'].paymentStatus,'manager_validated');
  const voucher={status:'approved',transactionType:'expense',category:'Rent',amount:1000,date:'2026-12-12',voucherNo:'PV-202612-0001',recipient:'Mall',purpose:'Booth rent',approvedBy:'m',fundingAccountId:'gcash',fundingSource:'gcash'},actor={uid:'m',role:'manager'};
  await db.ref('pettyCashVouchers/v1').set(voucher);
  await internal.postControlledPettyVoucherUnlocked(db,'v1',{},voucher,actor);
  const run=data=>f.managePosEvent(req('m',{eventId,...data}));
  await run({action:'tag',movementId:'petty_v1'});
  assert.equal((await run({action:'results'})).totals.expenses,1000);
  await internal.postControlledPettyVoucherUnlocked(db,'v1',voucher,{...voucher,status:'reversed',voided:true,voidDate:'2026-12-12',voidedAt:now},actor);
  assert.ok(db.data().financialMovements.petty_void_v1);
  assert.equal((await run({action:'results'})).totals.expenses,0);
}
console.log('PASS manager verifies an offline booth payment once, and a voided voucher leaves the event');
// Turnover repair after a real close: the booth float is never added to the café shift again.
assert.equal(Event.releasedCents({payOuts:1030,zReport:{payOutEntries:[{amount:1000,eventShiftId:'B'},{amount:30}]}}),100000);
assert.equal(Event.releasedCents({payOuts:1030}),0);
assert.equal(Event.releasedCents(null),0);
