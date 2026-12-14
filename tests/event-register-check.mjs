import assert from 'node:assert/strict';
import {createFakeDatabase} from './helpers/fake-rtdb.mjs';
import {loadFunctions} from './helpers/functions-sandbox.mjs';
import Event from '../functions/lib/event-register.js';
import Safety from '../functions/lib/write-safety.js';
import Handover from '../functions/lib/shift-handover.js';
const now=Date.parse('2026-12-12T04:00:00Z');
const db=createFakeDatabase({menuItems:{latte:{priceS:95,optionsSet:true}},admins:{m:'manager',a:'cashier',b:'cashier'},adminPerms:{a:{pos:true},b:{pos:true}},
  posStaff:{a:{name:'Cafe',accountUid:'a'},b:{name:'Booth',accountUid:'b'}}});
const {exports:f,internal}=loadFunctions(db,{expose:['posPinSecret','boothOpeningHash'],now,libOverrides:{'./lib/write-safety':{...Safety,safeAtomicUpdate:(db,w)=>Safety.safeAtomicUpdate(db,structuredClone(w))}}});
for(const id of ['a','b'])await db.ref('posStaffSecrets/'+id).set(internal.posPinSecret('5432'));
const req=(uid,data)=>({auth:{uid,token:{}},data});
const setup={action:'create',eventName:'Market',venue:'Campus',registerName:'North',staffIds:{b:true},start:'2026-12-11',end:'2026-12-12',pricing:{mode:'fixed',amount:5}};
await assert.rejects(f.managePosEvent(req('a',setup)),/permission/);
assert.throws(()=>internal.boothOpeningHash('r','b',-1,{}),/amount/);
const {registerId,eventId}=await f.managePosEvent(req('m',setup));
assert.equal(db.data().posEventRegisters[registerId].openingFloat,undefined);
let seq=0;
async function approved(uid,id,source='cashless',amount=0,openCount={}){
  const data={pin:'5432',openingFloat:amount,openCount,registerId:id,floatSource:source,approvalId:'booth_approval_'+(++seq)};
  const changeHash=internal.boothOpeningHash(id,uid,amount,data);
  await db.ref('financialApprovals/'+data.approvalId).set({action:'booth_opening_float',sourceId:id,amount,requestedBy:uid,approvedBy:'m',expiresAt:now+10000,changeHash});
  return data;
}
const open=async(uid,id)=>f.openLinkedPosShift(req(uid,id?await approved(uid,id):{pin:'5432',openingFloat:0,openCount:{}}));
await assert.rejects(open('a',registerId),/assignment/);
const main=(await open('a')).shift;
await db.ref('posSettings/fixedFloat').set(4000);
await db.ref('posEventRegisters/'+registerId).update({openingFloat:4000,floatSource:'undeposited'});
const zero=await approved('b',registerId);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,openingFloat:null})),/amount/);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,floatSource:'cash'})),/source/);
await assert.rejects(f.openLinkedPosShift(req('b',{...zero,approvalId:'missing'})),/approval/);
const booth=(await f.openLinkedPosShift(req('b',zero))).shift;
assert.equal(booth.floatSource,'cashless');
assert.equal(booth.floatMode,'opening-count');
assert.equal(booth.configuredFloat,null);
assert.equal(db.data().financialApprovals[zero.approvalId].usedBy,'open_'+booth.id);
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
  'financialMovements/rent':{sourceId:'rent',lines:[{account:'coa:6010',debit:15}]}
});
await call({action:'tag',eventId,movementId:'rent'});
await assert.rejects(call({action:'tag',eventId,movementId:'rent'}),/existing/);
const report=await call({action:'results',eventId});
assert.deepEqual({...report.totals},{orders:1,net:90,cost:35,expenses:15,unresolved:0});
await db.ref().update({['shifts/'+booth.id+'/status']:'closed',['posEventActive/'+registerId]:null});
await call({action:'pending',registerId});
await assert.rejects(call({action:'complete',registerId}),/verification/);
await db.ref('shiftCloseReceipts/'+booth.id).set({status:'verified'});
await call({action:'complete',registerId});
await assert.rejects(open('b',registerId),/assignment/);
const funded=await call(setup);
const fund=async(id,source='undeposited')=>f.openLinkedPosShift(req('b',await approved('b',id,source,100,{b100:1})));
const changed=await approved('b',funded.registerId,'undeposited',100,{b100:1});
await assert.rejects(f.openLinkedPosShift(req('b',{...changed,floatSource:'cash'})),/approval/);
await assert.rejects(f.openLinkedPosShift(req('b',{...changed,openCount:{b50:2}})),/approval/);
await assert.rejects(fund(funded.registerId),/Insufficient/);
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
