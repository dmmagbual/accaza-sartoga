const EventRegister = require('./lib/event-register');

// Serialize short configuration changes and shift openings. No lock is taken at checkout or close.
async function withRegisterSetup(db,work){
  const lock=db.ref('/posRegisterSetupLock'), token=crypto.randomUUID(), now=Date.now();
  const claim=await lock.transaction(row=>row&&row.until>now?undefined:{token,until:now+90000},undefined,false);
  if(!claim.committed)throw new HttpsError('aborted','Another register is being set up. Retry shortly.');
  try{return await work();}finally{await lock.transaction(row=>!row||row.token===token?null:undefined,undefined,false);}
}
exports.managePosEvent=onCall({region:ORDER_REGION,enforceAppCheck:ENFORCE_APP_CHECK,timeoutSeconds:45,memory:'256MiB'},async request=>{
  const db=getDatabase(),actor=await requirePortalPermission(db,request,[]),d=request.data||{};
  if(d.action==='results')return eventResults(db,EventRegister.key(d.eventId));
  if(d.action==='history')return {registers:(await db.ref('posEventHistory').orderByChild('createdAt').limitToLast(50).get()).val()||{}};
  return withRegisterSetup(db,async()=>{
    if(['tag','untag'].includes(d.action))return tagEventExpense(db,d,actor);
    const now=Date.now(),create=d.action==='create',id=create?'R'+crypto.randomBytes(6).toString('hex'):EventRegister.key(d.registerId);
    const path='posEventRegisters/'+id, archive='posEventHistory/'+id;
    const writes={['operationalAudit/event_'+id+'_'+now]:{action:'register_'+String(d.action),actorUid:actor.uid,ts:now,sourceId:id}};
    if(create){
      const configs=(await db.ref('/posEventRegisters').limitToFirst(16).get()).val()||{};
      EventRegister.check(Object.keys(configs).length<16,'Complete earlier events first. Maximum 16 current registers.');
      const eventId=d.eventId?EventRegister.key(d.eventId):'E'+crypto.randomBytes(6).toString('hex');
      const config=EventRegister.register({...d,eventId},actor,now);
      const prior=Object.values(configs).filter(x=>x.eventId===eventId);
      if(d.eventId)EventRegister.check(prior.length && prior.every(x=>x.eventName===config.eventName&&x.venue===config.venue&&x.start===config.start&&x.end===config.end&&x.registerName!==config.registerName),'Choose an existing event with matching dates, venue and a distinct register name.');
      config.staffAccounts={};
      EventRegister.check(Object.keys(config.staffIds).length<=20,'Maximum 20 staff per register.');
      for(const staffId of Object.keys(config.staffIds)){
        config.staffAccounts[staffId]=(await db.ref('/posStaff/'+staffId+'/accountUid').get()).val();
        EventRegister.check(config.staffAccounts[staffId],'Assign linked POS staff only.');
      }
      writes[path]=config;
      writes[archive]=config;
    }else{
      const config=(await db.ref('/posEventRegisters/'+id).get()).val();
      EventRegister.check(config,'Select a current event register.');
      if(d.action==='availability'){
        const items=EventRegister.map(d.unavailable);
        writes[path+'/unavailable']=items;
      }else{
        EventRegister.check(!(await db.ref('/posEventActive/'+id+'/id').get()).val(),'Close the register before reconciling.');
        if(d.action==='pending'&&config.status==='active')writes[path+'/status']='pending';
        else if(d.action==='complete'&&config.status==='pending'){
          if(config.lastShiftId){
            const last=(await db.ref('/shifts/'+config.lastShiftId+'/status').get()).val();
            EventRegister.check(last==='closed','Finish shift handover before completing.');
            const receipt=(await db.ref('/shiftCloseReceipts/'+config.lastShiftId).get()).val();
            EventRegister.check(receipt&&receipt.status==='verified','Wait for server close verification and resolve outstanding postings first.');
          }
          writes[path]=null;
          writes[archive+'/status']='completed';
          writes[archive+'/completedAt']=now;
        }else throw new HttpsError('failed-precondition','Invalid event transition.');
      }
    }
    await db.ref().update(writes);
    return {registerId:id,eventId:create?writes[path].eventId:null};
  });
});
// Approval binds the authenticated cashier, register, funding source and exact denominations.
function boothOpeningHash(registerId,uid,value,change){
  const source=change?.floatSource,counts=change?.openCount;
  EventRegister.check(typeof value==='number' && Number.isFinite(value) && value>=0 && value<=1000000 && Financial.money(value)===value,'Enter the actual booth opening amount.');
  EventRegister.check(value===0?source==='cashless':['cash','undeposited'].includes(source),'Select the source for this shift or choose cashless for a zero count.');
  EventRegister.check(counts && typeof counts==='object' && !Array.isArray(counts),'Enter a valid denomination count.');
  let cents;
  try{cents=ShiftHandover.countCash(counts);}catch(e){throw new HttpsError('invalid-argument',e.message);}
  EventRegister.check(cents===Math.round(value*100),'Opening cash must match the counted denominations.');
  return crypto.createHash('sha256').update(JSON.stringify([registerId,uid,source,cents,Object.entries(counts).sort()])).digest('hex');
}
async function openEventRegister(db,rec,actor,writes,data){
  const id=rec.registerId, path='posEventRegisters/'+id;
  const cfg=(await db.ref('/posEventRegisters/'+id).get()).val(),today=financeDateFromTimestamp(rec.openAt);
  if(!cfg||cfg.status!=='active'||cfg.staffAccounts?.[rec.staffId]!==actor.uid||today<cfg.start||today>cfg.end)
    throw new HttpsError('permission-denied','Check event dates, assignment and register status.');
  if((await db.ref('posEventActive/'+id).get()).exists())throw new HttpsError('failed-precondition','This booth already has an open shift.');
  if(cfg.lastShiftId&&(await db.ref('shifts/'+cfg.lastShiftId+'/status').get()).val()!=='closed')
    throw new HttpsError('failed-precondition','Resolve the previous handover first.');
  const value=rec.openingFloat;
  const fingerprint=boothOpeningHash(id,actor.uid,data.openingFloat,data);
  const approval=await claimManagerApproval(db,data,'booth_opening_float',id,value,'open_'+rec.id,null,fingerprint);
  const approver=approval.record.approvedBy;
  EventRegister.check(approval.record.requestedBy===actor.uid && approval.record.amount===value && approver,'The opening approval does not match this cashier or amount.');
  const manager=(await db.ref('/admins/'+approver).get()).val();
  if(!['superadmin','admin','manager'].includes(portalRoleValue(manager))||manager?.disabled===true||manager?.active===false)
    throw new HttpsError('permission-denied','Request approval from an active manager.');
  Object.assign(writes,approval.usedWrites);
  writes['operationalAudit/'+rec.openAt+'_pos_shift_open_'+rec.id].approvalId=approval.id;
  Object.assign(rec,{eventId:cfg.eventId,eventName:cfg.eventName,venue:cfg.venue,registerName:cfg.registerName,eventPriceRule:JSON.stringify(cfg.pricing),floatSource:data.floatSource,floatAuthorizedBy:approver,floatApprovalId:approval.id});
  // Freeze prices for this shift so a later menu edit cannot reprice offline receipts.
  const [items,groups]=await Promise.all([db.ref('/menuItems').limitToFirst(301).get(),db.ref('/optionGroups').limitToFirst(101).get()]);
  const menu=items.val()||{},options=groups.val()||{},snapshot={};
  EventRegister.check(Object.keys(menu).length<=300&&Object.keys(options).length<=100,'Review the event catalog size before opening.');
  for(const [key,item] of Object.entries(menu)){
    const prices={},extras={};
    for(const size of ['S','M','L']){
      const base=Number(item['price'+size]);
      if(Number.isFinite(base)&&base>=0)prices[size]=EventRegister.price(base,key,cfg.pricing);
    }
    for(const group of effectiveOptionIdsServer(item)){
      for(const choice of listFromFirebase(options[group]?.choices))if(choice?.label)extras[choice.label]=Number(choice.price)||0;
    }
    snapshot[key]={prices,extras};
  }
  rec.eventMenu=JSON.stringify(snapshot);
  EventRegister.check(rec.eventMenu.length<=90000,'Review event menu size.');
  writes['posEventActive/'+id]=rec;
  writes[path+'/lastShiftId']=rec.id;
  writes['posEventShifts/'+cfg.eventId+'/'+rec.id]=id;
  if(!value)return db.ref().update(writes);
  await assertAccountingPeriodOpen(db,rec.openAt,'funding an event drawer');
  if(rec.floatSource==='undeposited'){
    return withCustodyPool(db,'event_'+rec.id,async()=>{
      const out=await poolCustodyOutflow(db,value);
      EventRegister.check(!out.shortfall,'Insufficient undeposited cash.');
      const movement=Financial.movement('event_float','shift',rec.id,[
        Financial.line('asset:register_cash',value,0,cfg.eventName),
        Financial.line('asset:cash_awaiting_deposit',0,value,cfg.eventName)
      ],{occurredAt:rec.openAt,eventId:cfg.eventId,shiftReference:rec.shiftReference,custodyAllocations:out.allocations,actorName:rec.staff});
      return commitFinancial(db,'event_float_'+rec.id,movement,actor,{...writes,...out.writes});
    });
  }
  const mainId=(await db.ref('/posActiveShift/id').get()).val();
  EventRegister.check(mainId,'Open the café drawer to release cash on hand.');
  const balance=await availableCashOnHandAboveFloat(db);
  EventRegister.check(balance.available>=value,'Insufficient café cash above the protected float.');
  const payout={id:'event_'+rec.id,amount:value,reason:'Event float '+cfg.eventName,ts:rec.openAt,staff:rec.staff,approvedBy:approver,eventShiftId:rec.id};
  const held=[];
  try{
    for(const root of ['shifts/'+mainId,'posActiveShift']){
      const claim=await db.ref(root).transaction(row=>{
        if(!row)return null;
        if(row.id!==mainId||row.status!=='open'||Number(row.releasePending?.until)>Date.now())return;
        const drawer={...row.drawer};
        for(const [k,n] of Object.entries(rec.openCount)){
          if(!(drawer[k]>=n))return;
          drawer[k]-=n;
        }
        if(ShiftHandover.countCash(drawer)<Math.round(balance.float*100))return;
        return {...row,releasePending:{id:rec.id,until:Date.now()+90000}};
      },undefined,false);
      if(!claim.committed||!claim.snapshot.exists())throw new HttpsError('failed-precondition','Check the café shift, protected float and available denominations.');
      held.push(root);
      const row=claim.snapshot.val();
      // Atomic server increments preserve concurrent drawer deltas from queued sales.
      for(const [k,n] of Object.entries(rec.openCount))writes[root+'/drawer/'+k]={'.sv':{increment:-n}};
      writes[root+'/payOuts/'+(row.payOuts||[]).length]=payout;
      writes[root+'/releasePending']=null;
      writes[root+'/eventReleaseVersion']=rec.id;
    }
    if((await db.ref('/shiftHandovers/'+mainId+'/state').get()).exists())throw new HttpsError('aborted','The café shift is being handed over.');
    rec.fundingShiftId=mainId;
    await db.ref().update(writes);
  }catch(error){
    await Promise.all(held.map(root=>db.ref(root+'/releasePending').transaction(v=>!v||v.id===rec.id?null:undefined,undefined,false)));
    throw error;
  }
}

// Only current drawer denomination maps, never shift histories or transaction logs.
async function eventCashHeld(db){
  const regs=(await db.ref('/posEventRegisters').limitToFirst(16).get()).val()||{};
  const totals=await Promise.all(Object.keys(regs).map(async id=>{
    const [drawer,extra]=await Promise.all(['drawer','untrackedCash'].map(field=>db.ref('/posEventActive/'+id+'/'+field).get()));
    return Math.max(0,Math.round((OfflineSync.drawerDeltaValue(drawer.val())+Number(extra.val()||0))*100));
  }));
  return totals.reduce((sum,n)=>sum+n,0)/100;
}
// Read on manager request only. Posted movements remain immutable. Event tags reference them.
async function eventResults(db,eventId){
  const links=(await db.ref('posEventShifts/'+eventId).limitToFirst(101).get()).val()||{};
  EventRegister.check(Object.keys(links).length<=100,'More than 100 shifts. Review individual Z reports.');
  const shifts=[],totals={net:0,cost:0,expenses:0,unresolved:0,orders:0};
  for(const id of Object.keys(links)){
    const shift=(await db.ref('shifts/'+id).get()).val();
    EventRegister.check(shift?.eventId===eventId,'Shift reference mismatch.');
    const orders=Object.entries(await shiftOrdersForAssurance(db,id));
    EventRegister.check(totals.orders+orders.length<=1200,'Large event. Review individual Z reports.');
    const row={id,register:shift.registerName,staff:shift.staff,status:shift.status,net:0,cost:0,orders:0};
    for(let i=0;i<orders.length;i+=20){
      await Promise.all(orders.slice(i,i+20).map(async ([orderId,o])=>{
        if(o.voided)return;
        const moves=(await db.ref('/financialMovements').orderByChild('sourceId').equalTo(orderId).limitToFirst(51).get()).val()||{};
        const cost=o.correctedCogsSnapshot??o.cogsSnapshot;
        if(!moves['sale_'+orderId]||Object.keys(moves).length>50||cost==null||o.costPendingLines>0||!o.inventoryDeducted||o.inventoryReversalRequested&&!o.inventoryReversed)totals.unresolved++;
        row.orders++;
        row.net=Financial.money(row.net+Financial.sourceNetSales(Object.values(moves),orderId));
        if(!o.inventoryReversed)row.cost=Financial.money(row.cost+Number(cost||0));
      }));
    }
    shifts.push(row);
    totals.orders+=row.orders;
    totals.net=Financial.money(totals.net+row.net);
    totals.cost=Financial.money(totals.cost+row.cost);
  }
  const tags=(await db.ref('posEventCosts/'+eventId).limitToFirst(101).get()).val()||{};
  EventRegister.check(Object.keys(tags).length<=100,'Review direct costs separately. More than 100 tags.');
  const expenses=[];
  for(const key of Object.keys(tags)){
    const entry=(await db.ref('financialMovements/'+key).get()).val();
    const amount=eventExpenseAmount(entry);
    expenses.push({key,amount});
    totals.expenses=Financial.money(totals.expenses+amount);
  }
  return {eventId,shifts,expenses,totals};
}
function eventExpenseAmount(entry){
  const lines=(entry?.lines||[]).filter(line=>/^(expense:|coa:6\d{3}$)/.test(line.account));
  EventRegister.check(entry&&entry.sourceType!=='order'&&lines.length,'Choose a posted non-sale operating expense or its reversal.');
  return Financial.money(lines.reduce((n,line)=>n+Number(line.debit||0)-Number(line.credit||0),0));
}
async function tagEventExpense(db,d,actor){
  const eventId=EventRegister.key(d.eventId),key=financeKey(d.movementId,'Expense movement');
  EventRegister.check((await db.ref('posEventShifts/'+eventId).limitToFirst(1).get()).exists(),'Unknown event.');
  const tag='posEventCostTags/'+key,prior=(await db.ref('/posEventCostTags/'+key).get()).val(),remove=d.action==='untag';
  EventRegister.check(remove?prior===eventId:!prior,'Check the existing event assignment for this expense.');
  eventExpenseAmount((await db.ref('financialMovements/'+key).get()).val());
  const now=Date.now();
  await db.ref().update({[tag]:remove?null:eventId,['posEventCosts/'+eventId+'/'+key]:remove?null:true,
    ['operationalAudit/event_cost_'+now+'_'+key]:{action:d.action,eventId,sourceId:key,actorUid:actor.uid,ts:now}});
  return {eventId};
}
