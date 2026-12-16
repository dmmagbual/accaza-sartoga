const EventRegister = require('./lib/event-register');

// Serialize short configuration changes and shift openings. No lock is taken at checkout or close.
async function withRegisterSetup(db,work){
  const lock=db.ref('/posRegisterSetupLock'), token=crypto.randomUUID(), now=Date.now();
  const claim=await lock.transaction(row=>row&&row.until>now?undefined:{token,until:now+90000},undefined,false);
  if(!claim.committed)throw new HttpsError('aborted','Another register is being set up. Retry shortly.');
  try{return await work();}finally{await lock.transaction(row=>!row||row.token===token?null:undefined,undefined,false);}
}
// Event staff must be linked POS accounts. The account is pinned so only that login opens or joins the booth.
async function eventStaffAccounts(db,staffIds){
  const ids=Object.keys(staffIds),accounts={};
  EventRegister.check(ids.length<=20,'Maximum 20 staff per register.');
  for(const staffId of ids){
    accounts[staffId]=(await db.ref('/posStaff/'+staffId+'/accountUid').get()).val();
    EventRegister.check(accounts[staffId],'Assign linked POS staff only.');
  }
  return accounts;
}
async function eventHasShifts(db,eventId){return (await db.ref('posEventShifts/'+eventId).limitToFirst(1).get()).exists();}
exports.managePosEvent=onCall({region:ORDER_REGION,enforceAppCheck:ENFORCE_APP_CHECK,timeoutSeconds:45,memory:'256MiB'},async request=>{
  const d=request.data||{},db=getDatabase(),actor=await requirePortalPermission(db,request,d.action==='availability'?['pos','registerOps']:[]);
  if(d.action==='results')return eventResults(db,EventRegister.key(d.eventId));
  if(d.action==='expenses')return eventExpenseChoices(db,EventRegister.key(d.eventId),d.date);
  if(d.action==='history')return {registers:(await db.ref('posEventHistory').orderByChild('createdAt').limitToLast(50).get()).val()||{}};
  return withRegisterSetup(db,async()=>{
    if(['tag','untag'].includes(d.action))return tagEventExpense(db,d,actor);
    const now=Date.now(),create=d.action==='create',id=create?'R'+crypto.randomBytes(6).toString('hex'):EventRegister.key(d.registerId);
    const path='posEventRegisters/'+id, archive='posEventHistory/'+id;
    const writes={['operationalAudit/event_'+id+'_'+now]:{action:'register_'+String(d.action),actorUid:actor.uid,ts:now,sourceId:id}};
    let eventId=null;
    if(create){
      const configs=(await db.ref('/posEventRegisters').limitToFirst(16).get()).val()||{};
      EventRegister.check(Object.keys(configs).length<16,'Complete earlier events first. Maximum 16 current registers.');
      eventId=d.eventId?EventRegister.key(d.eventId):'E'+crypto.randomBytes(6).toString('hex');
      const config=EventRegister.register({...d,eventId},actor,now);
      const prior=Object.values(configs).filter(x=>x.eventId===eventId);
      if(d.eventId)EventRegister.check(prior.length && prior.every(x=>x.eventName===config.eventName&&x.venue===config.venue&&x.start===config.start&&x.end===config.end&&x.registerName!==config.registerName),'Choose an existing event with matching dates, venue and a distinct register name.');
      config.staffAccounts=await eventStaffAccounts(db,config.staffIds);
      writes[path]=config;
      writes[archive]=config;
    }else{
      const config=(await db.ref('/posEventRegisters/'+id).get()).val();
      EventRegister.check(config,'Select a current event register.');
      eventId=config.eventId;
      if(d.action==='availability'){
        // The booth cashier marks what has run out; a manager is not needed on site.
        if(!POS_MANAGEMENT_ROLES.includes(actor.role)&&!Object.values(config.staffAccounts||{}).includes(actor.uid))
          throw new HttpsError('permission-denied','You are not assigned to this booth.');
        writes[path+'/unavailable']=EventRegister.map(d.unavailable);
      }else if(d.action==='update'){
        await updateEventRegister(db,id,config,d,actor,now,writes);
      }else{
        EventRegister.check(!(await db.ref('/posEventActive/'+id+'/id').get()).val(),'Close the register before reconciling.');
        if(d.action==='pending'&&config.status==='active')writes[path+'/status']='pending';
        else if(d.action==='reopen'&&config.status==='pending')writes[path+'/status']='active';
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
    return {registerId:id,eventId};
  });
});
// Dates and venue belong to the event, so every register of it moves together. Names are printed on
// receipts and Z reports, so they are fixed once the event has traded. An open shift keeps the prices
// it opened with; new prices apply from the next opening.
async function updateEventRegister(db,id,config,d,actor,now,writes){
  const pick=name=>d[name]===undefined?config[name]:d[name];
  const next=EventRegister.register({eventId:config.eventId,eventName:pick('eventName'),venue:pick('venue'),registerName:pick('registerName'),
    start:pick('start'),end:pick('end'),staffIds:pick('staffIds'),pricing:pick('pricing'),unavailable:config.unavailable},actor,now);
  const registers=(await db.ref('/posEventRegisters').limitToFirst(16).get()).val()||{};
  const family=Object.keys(registers).filter(key=>registers[key].eventId===config.eventId);
  EventRegister.check(!family.some(key=>key!==id&&registers[key].registerName===next.registerName),'Another register of this event already uses that name.');
  if(['eventName','venue','registerName'].some(name=>next[name]!==config[name]))
    EventRegister.check(!await eventHasShifts(db,config.eventId),'The event, venue and register names are fixed after the first shift. Change the dates, staff or prices only.');
  const staffAccounts=await eventStaffAccounts(db,next.staffIds),before={},after={};
  for(const name of ['eventName','venue','start','end','registerName','staffIds','pricing']){
    if(JSON.stringify(next[name])!==JSON.stringify(config[name])){before[name]=config[name];after[name]=next[name];}
  }
  for(const root of ['posEventRegisters/','posEventHistory/']){
    for(const key of family)for(const name of ['eventName','venue','start','end'])writes[root+key+'/'+name]=next[name];
    Object.assign(writes,{[root+id+'/registerName']:next.registerName,[root+id+'/staffIds']:next.staffIds,[root+id+'/staffAccounts']:staffAccounts,[root+id+'/pricing']:next.pricing});
  }
  Object.assign(writes['operationalAudit/event_'+id+'_'+now],{before:JSON.stringify(before).slice(0,4000),after:JSON.stringify(after).slice(0,4000)});
}
// The cashier counts and opens alone: no manager has to be at the booth (owner decision, 16 Dec 2026).
// The PIN, staff assignment, event dates, counted notes and cash source are still checked, the source
// must hold the money, and the opening is written to the audit trail with the cashier's name.
function checkBoothOpening(data){
  const value=data.openingFloat,source=data.floatSource,counts=data.openCount;
  EventRegister.check(typeof value==='number' && Number.isFinite(value) && value>=0 && value<=1000000 && Financial.money(value)===value,'Enter the actual booth opening amount.');
  EventRegister.check(value===0?source==='cashless':['cash','undeposited'].includes(source),'Select the source for this shift or choose cashless for a zero count.');
  EventRegister.check(counts && typeof counts==='object' && !Array.isArray(counts),'Enter a valid denomination count.');
  let cents;
  try{cents=ShiftHandover.countCash(counts);}catch(e){throw new HttpsError('invalid-argument',e.message);}
  EventRegister.check(cents===Math.round(value*100),'Opening cash must match the counted denominations.');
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
  checkBoothOpening(data);
  Object.assign(writes['operationalAudit/'+rec.openAt+'_pos_shift_open_'+rec.id],{registerId:id,eventId:cfg.eventId,openingFloat:value,floatSource:data.floatSource});
  Object.assign(rec,{eventId:cfg.eventId,eventName:cfg.eventName,venue:cfg.venue,registerName:cfg.registerName,eventPriceRule:JSON.stringify(cfg.pricing),floatSource:data.floatSource});
  // Freeze prices for this shift so a later menu edit cannot reprice offline receipts.
  const [items,groups]=await Promise.all([db.ref('/menuItems').limitToFirst(301).get(),db.ref('/optionGroups').limitToFirst(101).get()]);
  const menu=items.val()||{},options=groups.val()||{},snapshot={};
  EventRegister.check(Object.keys(menu).length<=300&&Object.keys(options).length<=100,'Review the event catalog size before opening.');
  for(const [key,item] of Object.entries(menu)){
    const prices={},extras={};
    for(const size of ['S','M','L']){
      const base=Number(item['price'+size]);
      // A size without a café price is not sold, so an increase must not give it one.
      if(Number.isFinite(base)&&(base>0||size==='S'&&base===0))prices[size]=EventRegister.price(base,key,cfg.pricing,size);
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
      EventRegister.check(!out.shortfall,`Undeposited Collection holds ₱${out.fromCustody.toFixed(2)} only. Choose Café Cash on Hand, or recount.`);
      const movement=Financial.movement('event_float','shift',rec.id,[
        Financial.line('asset:register_cash',value,0,cfg.eventName),
        Financial.line('asset:cash_awaiting_deposit',0,value,cfg.eventName)
      ],{occurredAt:rec.openAt,eventId:cfg.eventId,shiftReference:rec.shiftReference,custodyAllocations:out.allocations,actorName:rec.staff});
      return commitFinancial(db,'event_float_'+rec.id,movement,actor,{...writes,...out.writes});
    });
  }
  const mainId=(await db.ref('/posActiveShift/id').get()).val();
  EventRegister.check(mainId,'The café has no open shift to release cash from. Choose Undeposited Collection.');
  const balance=await availableCashOnHandAboveFloat(db);
  EventRegister.check(balance.available>=value,`The café has ₱${balance.available.toFixed(2)} above its float. Choose Undeposited Collection, or recount.`);
  const payout={id:'event_'+rec.id,amount:value,reason:'Event float '+cfg.eventName,ts:rec.openAt,staff:rec.staff,eventShiftId:rec.id};
  const held=[];
  try{
    for(const root of ['shifts/'+mainId,'posActiveShift']){
      const claim=await db.ref(root).transaction(row=>{
        if(!row)return null;
        if(row.id!==mainId||row.status!=='open'||Number(row.releasePending?.until)>Date.now())return;
        // The notes already moved. A count that goes below zero asks for a recount and never blocks (3 Nov 2026 rule).
        if(Math.round(OfflineSync.drawerDeltaValue(row.drawer||{})*100)-Math.round(value*100)<Math.round(balance.float*100))return;
        return {...row,releasePending:{id:rec.id,until:Date.now()+90000}};
      },undefined,false);
      if(!claim.committed||!claim.snapshot.exists())throw new HttpsError('failed-precondition','The café drawer count does not cover this float. Recount the café drawer, or choose Undeposited Collection.');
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
// Booth drawers for the operations scan: names the booth whose note count needs a recount.
async function eventDrawers(db){
  const regs=(await db.ref('/posEventRegisters').limitToFirst(16).get()).val()||{};
  return Promise.all(Object.keys(regs).map(async id=>({id,label:`${regs[id].eventName} · ${regs[id].registerName}`,drawer:(await db.ref('/posEventActive/'+id+'/drawer').get()).val()||{}})));
}
// Account changes must see booth shifts as well as the café shift.
async function onOpenEventShift(db,uid){
  const ids=Object.keys((await db.ref('/posEventRegisters').limitToFirst(16).get()).val()||{});
  const hits=await Promise.all(ids.map(async id=>{
    const [owner,crew]=await Promise.all(['accountUid','crew/'+uid].map(field=>db.ref('/posEventActive/'+id+'/'+field).get()));
    return owner.val()===uid||!!(crew.val()&&!crew.val().leftAt);
  }));
  return hits.includes(true);
}
// Read on manager request only. Posted movements remain immutable. Event tags reference them.
async function eventResults(db,eventId){
  const links=(await db.ref('posEventShifts/'+eventId).limitToFirst(101).get()).val()||{};
  EventRegister.check(Object.keys(links).length<=100,'More than 100 shifts. Review individual Z reports.');
  const shifts=[],totals={net:0,cost:0,expenses:0,variance:0,unresolved:0,orders:0};
  for(const id of Object.keys(links)){
    const shift=(await db.ref('shifts/'+id).get()).val();
    EventRegister.check(shift?.eventId===eventId,'Shift reference mismatch.');
    const orders=Object.entries(await shiftOrdersForAssurance(db,id));
    EventRegister.check(totals.orders+orders.length<=3000,'Large event. Review individual Z reports.');
    const row={reference:financeText(shift.shiftReference,80),register:shift.registerName,staff:shift.staff,status:shift.status,openAt:Number(shift.openAt)||0,openingFloat:Financial.money(shift.openingFloat),floatSource:shift.floatSource||'',variance:shift.status==='closed'?Financial.money(shift.variance):0,net:0,cost:0,orders:0};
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
    for(const field of ['net','cost','variance'])totals[field]=Financial.money(totals[field]+row[field]);
  }
  shifts.sort((a,b)=>a.openAt-b.openAt);
  const tags=(await db.ref('posEventCosts/'+eventId).limitToFirst(101).get()).val()||{};
  EventRegister.check(Object.keys(tags).length<=100,'Review direct costs separately. More than 100 tags.');
  const expenses=[];
  for(const key of Object.keys(tags)){
    const entry=(await db.ref('financialMovements/'+key).get()).val(),posted=(await eventExpenseDocument(db,key,entry)).amount;
    const amount=tags[key]===true?posted:Math.min(Number(tags[key])||0,posted);
    expenses.push({key,...eventExpenseLabel(entry),posted,amount});
    totals.expenses=Financial.money(totals.expenses+amount);
  }
  totals.contribution=Financial.money(totals.net-totals.cost-totals.expenses+totals.variance);
  return {eventId,...await eventIdentity(db,eventId),shifts,expenses,totals};
}
async function eventIdentity(db,eventId){
  const current=(await db.ref('/posEventRegisters').limitToFirst(16).get()).val()||{};
  let row=Object.values(current).find(r=>r.eventId===eventId);
  if(!row)row=Object.values((await db.ref('posEventHistory').orderByChild('eventId').equalTo(eventId).limitToFirst(1).get()).val()||{})[0];
  return row?{eventName:row.eventName,venue:row.venue,start:row.start,end:row.end}:{};
}
// Sales, shift cash and register variances are already in the event result, so they are never tagged.
const EVENT_OWN_SOURCES=['order','shift','discrepancy'];
function eventExpenseAmount(entry){
  const lines=(entry?.lines||[]).filter(line=>/^(expense:|coa:[56]\d{3}$)/.test(line.account));
  return Financial.money(lines.reduce((n,line)=>n+Number(line.debit||0)-Number(line.credit||0),0));
}
function eventExpenseLabel(entry){
  return {reference:References.movement(entry||{}),date:entry?financeDateFromTimestamp(Number(entry.occurredAt)||Date.now()):'',
    detail:[entry?.payee||entry?.supplierName||entry?.party,entry?.purpose||entry?.memo||(entry?.lines||[]).find(line=>Number(line.debit)>0)?.label].map(v=>References.clean(financeText(v,120))).filter(Boolean).join(' · ')};
}
function taggableExpense(entry){return !!entry&&!EVENT_OWN_SOURCES.includes(entry.sourceType)&&!entry.reversesMovementId&&!entry.reversalOf&&eventExpenseAmount(entry)>0;}
// What a document costs today. A voucher, purchase or bill keeps one source ID through its corrections
// and voids, so its expense is the net of all its postings. Other journals count with their reversals.
const EVENT_DOCUMENTS=['pettyVoucher','purchaseInvoice','payable'];
async function eventExpenseDocument(db,key,entry){
  if(!entry)return {amount:0,keys:[key]};
  const related=entry.sourceId?(await db.ref('/financialMovements').orderByChild('sourceId').equalTo(entry.sourceId).limitToFirst(101).get()).val()||{}:{};
  EventRegister.check(Object.keys(related).length<=100,'This expense has too many postings to total. Review it in Finance Books.');
  const document=EVENT_DOCUMENTS.includes(entry.sourceType);
  const keys=[...new Set([key,...Object.keys(related).filter(id=>document?related[id].sourceType===entry.sourceType:related[id].reversesMovementId===key||related[id].reversalOf===key)])];
  return {amount:Financial.money(Math.max(0,keys.reduce((sum,id)=>sum+eventExpenseAmount(id===key?entry:related[id]),0))),keys};
}
// One business day at a time keeps the read small. The manager picks by reference, never by database key.
async function eventExpenseChoices(db,eventId,date){
  EventRegister.check(/^\d{4}-\d{2}-\d{2}$/.test(date||''),'Choose the expense date.');
  const from=Date.parse(date+'T00:00:00+08:00');
  EventRegister.check(Number.isFinite(from),'Choose the expense date.');
  const rows=(await db.ref('/financialMovements').orderByChild('occurredAt').startAt(from).endAt(from+86399999).limitToFirst(600).get()).val()||{};
  const seen=new Set(),choices=Object.entries(rows).filter(([,entry])=>{
    const id=EVENT_DOCUMENTS.includes(entry.sourceType)?entry.sourceType+'/'+entry.sourceId:'';
    if(!taggableExpense(entry)||id&&seen.has(id))return false;
    seen.add(id);return true;
  }).slice(0,60);
  const expenses=await Promise.all(choices.map(async ([key,entry])=>{
    const {amount,keys}=await eventExpenseDocument(db,key,entry),tagged=await eventExpenseTag(db,keys);
    return {key,...eventExpenseLabel(entry),amount,tagged:!tagged?'':tagged===eventId?'this':'other'};
  }));
  // A voided expense nets to zero and is no longer offered.
  return {eventId,date,expenses:expenses.filter(row=>row.amount>0)};
}
async function eventExpenseTag(db,keys){
  return (await Promise.all(keys.map(async key=>(await db.ref('/posEventCostTags/'+key).get()).val()))).find(Boolean)||'';
}
async function tagEventExpense(db,d,actor){
  const eventId=EventRegister.key(d.eventId),key=financeKey(d.movementId,'Expense movement'),remove=d.action==='untag';
  // Rent and permits are usually paid before the first shift, so a current event is enough.
  EventRegister.check(await eventHasShifts(db,eventId)||(await eventIdentity(db,eventId)).eventName,'Unknown event.');
  const tag='posEventCostTags/'+key,prior=(await db.ref('/posEventCostTags/'+key).get()).val();
  EventRegister.check(remove?prior===eventId:!prior,'Check the existing event assignment for this expense.');
  let share=true;
  if(!remove){
    const entry=(await db.ref('financialMovements/'+key).get()).val();
    EventRegister.check(taggableExpense(entry),'Choose a posted operating expense that has not been reversed.');
    const expense=await eventExpenseDocument(db,key,entry);
    EventRegister.check(expense.amount>0,'This expense was voided.');
    EventRegister.check(!await eventExpenseTag(db,expense.keys),'Check the existing event assignment for this expense.');
    if(d.amount!=null){
      share=EventRegister.amount(d.amount);
      EventRegister.check(share>0&&share<=expense.amount,'The event share must be above zero and not more than the expense.');
    }
  }
  const now=Date.now();
  await db.ref().update({[tag]:remove?null:eventId,['posEventCosts/'+eventId+'/'+key]:remove?null:share,
    ['operationalAudit/event_cost_'+now+'_'+key]:{action:d.action,eventId,sourceId:key,actorUid:actor.uid,amount:share===true?null:share,ts:now}});
  return {eventId};
}
