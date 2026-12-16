function savedShiftCashSales(shift) {
  const sales = shift && shift.zReport && Array.isArray(shift.zReport.sales) ? shift.zReport.sales : [];
  let cash = 0;
  sales.forEach((order) => {
    const rows = Array.isArray(order.payments) && order.payments.length ? order.payments : [{method: order.payment, amount: order.total}];
    rows.forEach((row) => {if (String(row && row.method || "").toLowerCase() === "cash") cash = Financial.money(cash + Financial.money(row.amount));});
    const refunds = order.refundPayments || {};
    cash = Financial.money(cash - Financial.money(refunds.Cash || refunds.cash));
  });
  return cash;
}

exports.repairClosedShiftTurnover = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["cashflow", "registerOps"]), data = request.data || {}, shiftId = financeKey(data.shiftId, "Shift ID"), movementId = `shift_custody_${shiftId}`;
    const [shiftSnap, movementSnap, custodySnap] = await Promise.all([db.ref(`/shifts/${shiftId}`).get(), db.ref(`/financialMovements/${movementId}`).get(), db.ref(`/cashCustody/${shiftId}`).get()]);
    const shift = shiftSnap.val() || null;
    if (!shift || shift.status !== "closed") throw new HttpsError("failed-precondition", "Select a closed shift.");
    // A booth hands over its opening float with its sales. Cash the café released to a booth already left its drawer.
    const amount = Financial.money(Math.max(0, savedShiftCashSales(shift) + (shift.registerId ? Number(shift.openingFloat) || 0 : 0) - EventRegister.releasedCents(shift) / 100));
    if (!(amount > 0)) throw new HttpsError("failed-precondition", "The saved shift transaction lines contain no cash turnover to repair.");
    if (movementSnap.exists() || custodySnap.exists()) return {shiftId, amount, duplicate: true, preview: data.preview === true};
    if (data.preview === true) return {shiftId, amount, staff: financeText(shift.staff, 100), closedAt: Number(shift.closeAt || 0), preview: true, duplicate: false};
    const approval = await claimManagerApproval(db, data, "repair_closed_shift_turnover", shiftId, amount, movementId), now = Date.now(), approvedBy = approval.record.approvedName || approval.record.approvedEmail || approval.record.approvedRole;
    const movement = Financial.movement("shift_cash_to_custody", "shift", shiftId, [Financial.line("asset:cash_awaiting_deposit", amount, 0, "Confirmed closed-shift cash received"), Financial.line("asset:register_cash", 0, amount, "Closed-shift cash handed over")], {occurredAt:Number(shift.closeAt||now),actorName:approvedBy,approvalId:approval.id,repair:true,controlReason:"Manager confirmed omitted cash was physically received"});
    const writes = Object.assign({}, approval.usedWrites, {[`cashCustody/${shiftId}`]:{shiftId,...(financeText(shift.shiftReference,80)?{shiftReference:financeText(shift.shiftReference,80)}:{}),staff:financeText(shift.staff,100),amount,depositedAmount:0,remaining:amount,retainedFloat:Financial.money(shift.retainedFloat),status:"awaiting_deposit",closedAt:Number(shift.closeAt||now),movementId,source:"closed_shift_turnover_repair",schemaVersion:2},[`shifts/${shiftId}/turnoverCorrection`]:{amount,movementId,postedAt:now,postedBy:actor.uid,approvedBy,approvalId:approval.id,reason:"Confirmed cash received into Undeposited Collection",schemaVersion:1},[`operationalAudit/${now}_${shiftId}_turnover_repair`]:operationalAuditRecord("repair_closed_shift_turnover","shift",shiftId,actor,{amount,movementId,approvalId:approval.id,approvedBy})});
    const committed = await commitFinancial(db,movementId,movement,actor,writes);
    return {shiftId,amount,movementId,duplicate:committed.duplicate,repaired:!committed.duplicate};
  },
);

// Recognizes tips a closed shift declared in its Z report when the automatic close posting never
// ran (shifts closed before tips were posted). The same deterministic shift_tips_<id> movement as
// the close trigger is used, so it can never post twice. It is refused unless the shift's own
// Register Cash postings still show exactly that gap, so a difference already absorbed by another
// correction is never recognized a second time.
exports.repairShiftDeclaredTips = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["cashflow", "registerOps"]), data = request.data || {}, shiftId = financeKey(data.shiftId, "Shift ID"), movementId = `shift_tips_${shiftId}`;
    const [shiftSnap, movementSnap] = await Promise.all([db.ref(`/shifts/${shiftId}`).get(), db.ref(`/financialMovements/${movementId}`).get()]);
    const shift = shiftSnap.val() || null;
    if (!shift || shift.status !== "closed") throw new HttpsError("failed-precondition", "Select a closed shift.");
    const tips = shiftDeclaredTips(shift);
    if (!(tips > 0)) throw new HttpsError("failed-precondition", "This shift's Z report declares no tips.");
    if (movementSnap.exists()) return {shiftId, amount: tips, duplicate: true, preview: data.preview === true};
    if (Number(shift.closeAt || 0) < RegisterDrawer.PER_SHIFT_CONTROL_FROM) throw new HttpsError("failed-precondition", "This shift closed under the old drawer model, whose register differences were settled by the historical register reset. Use a documented Finance correction if one is still needed.");
    const anchor = Number(shift.openAt || shift.closeAt || 0), windowSnap = /* download-ok: manual tips repair reads only the shift's posting window */ await db.ref("/financialMovements").orderByChild("occurredAt").startAt(Math.max(0, anchor - 86400000)).get();
    const registerNet = RegisterDrawer.shiftRegisterNet(shiftId, shift, windowSnap.val() || {}).net;
    if (Math.abs(registerNet + tips) > 0.009) throw new HttpsError("failed-precondition", `Register Cash for this shift nets to ${registerNet.toFixed(2)}, not -${tips.toFixed(2)}. The tips are already reflected, or another difference on this shift must be resolved first.`);
    const shiftReference = financeText(shift.shiftReference, 80) || shiftId;
    if (data.preview === true) return {shiftId, shiftReference, amount: tips, staff: financeText(shift.staff, 100), closedAt: Number(shift.closeAt || 0), registerNet, preview: true, duplicate: false};
    const approval = await claimManagerApproval(db, data, "repair_shift_declared_tips", shiftId, tips, movementId), now = Date.now(), approvedBy = approval.record.approvedName || approval.record.approvedEmail || approval.record.approvedRole;
    const movement = shiftTipsMovement(shift, shiftId, shiftReference, {actorName: approvedBy, approvalId: approval.id, repair: true, controlReason: "Tips declared in the Z report left the drawer with the shift turnover but were never recognized"});
    const writes = Object.assign({}, approval.usedWrites, {[`operationalAudit/${now}_${shiftId}_tips_repair`]: operationalAuditRecord("repair_shift_declared_tips", "shift", shiftId, actor, {amount: tips, movementId, approvalId: approval.id, approvedBy, accounting: "Dr Cash in Register / Cr Other Income at the shift's closing time"})});
    const committed = await commitFinancial(db, movementId, movement, actor, writes);
    return {shiftId, amount: tips, movementId, duplicate: committed.duplicate, repaired: !committed.duplicate};
  },
);

// Links a historical Finance journal that increased Undeposited Collection
// without creating the matching physical-cash custody record. This repairs
// only the subledger: the existing balanced journal remains the sole GL entry.
exports.reconcileUndepositedCustody = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db=getDatabase(),actor=await requirePortalPermission(db,request,["cashflow","registerOps"]),data=request.data||{},movementId=financeKey(data.movementId,"Finance movement ID"),now=Date.now();
    const [movementSnap,movementsSnap,custodySnap,linkSnap]=/* download-ok: manual custody repair tool */await Promise.all([db.ref(`/financialMovements/${movementId}`).get(),db.ref("/financialMovements").get(),db.ref("/cashCustody").get(),db.ref(`/financialControlLinks/custodyRepairs/${movementId}`).get()]);
    if(linkSnap.exists())return{movementId,amount:Financial.money(linkSnap.val().amount),duplicate:true,preview:data.preview===true};
    const movement=movementSnap.val(),allMovements=movementsSnap.val()||{},custodyRows=custodySnap.val()||{};
    if(!movement||!Array.isArray(movement.lines)||movement.reversalOf||movement.reversedByMovementId)throw new HttpsError("failed-precondition","Select an active balanced Finance journal.");
    const totals=Financial.totals(movement.lines),net=Financial.money(movement.lines.reduce((sum,line)=>sum+(line.account==="asset:cash_awaiting_deposit"?(Number(line.debit)||0)-(Number(line.credit)||0):0),0)),amount=Math.abs(net),outflow=net<0;
    if(Math.abs(totals.debit-totals.credit)>.009||!(amount>0))throw new HttpsError("failed-precondition","The selected journal must be balanced and must change Undeposited Collection.");
    if(movement.custodyLinked===true||Object.values(custodyRows).some((row)=>row&&row.movementId===movementId))throw new HttpsError("already-exists","This Finance journal already has a cash custody record.");
    let pool=0;Object.values(allMovements).forEach((m)=>{if(!m||!Array.isArray(m.lines))return;m.lines.forEach((line)=>{if(line.account==="asset:cash_awaiting_deposit")pool=Financial.money(pool+Number(line.debit||0)-Number(line.credit||0));});});
    const custodyRemaining=Financial.money(Object.values(custodyRows).reduce((sum,row)=>sum+Number(row&&row.remaining||0),0)),difference=Financial.money(pool-custodyRemaining);
    if(Math.abs(difference-net)>.009)throw new HttpsError("failed-precondition",`The selected journal changes Undeposited Collection by ${net.toFixed(2)}, but the current ledger-to-custody difference is ${difference.toFixed(2)}. Select the exact journal that caused the difference.`);
    if(data.preview===true)return{movementId,amount,difference,direction:outflow?"outflow":"inflow",memo:financeText(movement.memo||movement.reference||movement.sourceId,200),occurredAt:Number(movement.occurredAt||movement.postedAt||0),preview:true,duplicate:false};
    const reason=financeText(data.reason,500);if(!reason)throw new HttpsError("invalid-argument",outflow?"Explain why this existing journal removed physical cash from Undeposited Collection.":"Explain why this existing journal represents physical cash awaiting deposit.");
    if(outflow){
      /* Journal credited Undeposited Collection without drawing custody down: draw the same amount FIFO, exactly as a deposit does. The journal and ledger are not touched. */
      const held=[];
      try{
        await claimCustodyPool(db,`reconcile_undeposited_custody_${movementId}`,held);
        const approvalOut=await claimManagerApproval(db,data,"reconcile_undeposited_custody",movementId,amount,`reconcile_undeposited_custody_${movementId}`),approvedByOut=approvalOut.record.approvedName||approvalOut.record.approvedEmail||approvalOut.record.approvedRole,out=await poolCustodyOutflow(db,amount);
        if(out.shortfall>.009)throw new HttpsError("failed-precondition",`Cash custody holds only ${Financial.money(amount-out.shortfall).toFixed(2)} of the ${amount.toFixed(2)} this journal removed. Refresh and review before linking.`);
        const writesOut=Object.assign({},approvalOut.usedWrites,out.writes,{[`financialControlLinks/custodyRepairs/${movementId}`]:{movementId,direction:"outflow",allocations:out.allocations,amount,reason,linkedAt:now,linkedBy:actor.uid,approvedBy:approvedByOut,approvalId:approvalOut.id,schemaVersion:2},[`operationalAudit/${now}_${movementId}_custody_reconcile`]:operationalAuditRecord("reconcile_undeposited_custody","booksManualJournal",movementId,actor,{amount,direction:"outflow",allocations:out.allocations,reason,approvalId:approvalOut.id,approvedBy:approvedByOut,newFinancialMovement:false,expectedDifferenceAfter:0})});
        Object.assign(writesOut,custodyIndexWrites(await touchedCustodyRows(db,out.writes),out.writes));
        await safeFinancialUpdate(db,writesOut,"undeposited custody link");
        return{movementId,amount,direction:"outflow",allocations:out.allocations,differenceBefore:difference,differenceAfter:0,duplicate:false,repaired:true,newFinancialMovement:false};
      }finally{await releaseCustodyClaims(held);}
    }
    const approval=await claimManagerApproval(db,data,"reconcile_undeposited_custody",movementId,amount,`reconcile_undeposited_custody_${movementId}`),approvedBy=approval.record.approvedName||approval.record.approvedEmail||approval.record.approvedRole,custodyId=`journal_custody_${movementId}`,occurredAt=Number(movement.occurredAt||movement.postedAt||now);
    const writes=Object.assign({},approval.usedWrites,{[`cashCustody/${custodyId}`]:{shiftId:custodyId,staff:`Finance journal recovery · ${approvedBy}`,amount,depositedAmount:0,remaining:amount,retainedFloat:0,status:"awaiting_deposit",closedAt:occurredAt,movementId,source:"historical_finance_journal_custody_reconciliation",reference:financeText(movement.reference||movement.sourceId,120),createdAt:now,createdBy:actor.uid,approvalId:approval.id,schemaVersion:3},[`financialControlLinks/custodyRepairs/${movementId}`]:{movementId,custodyId,amount,reason,linkedAt:now,linkedBy:actor.uid,approvedBy,approvalId:approval.id,schemaVersion:1},[`operationalAudit/${now}_${movementId}_custody_reconcile`]:operationalAuditRecord("reconcile_undeposited_custody","booksManualJournal",movementId,actor,{amount,custodyId,reason,approvalId:approval.id,approvedBy,newFinancialMovement:false,expectedDifferenceAfter:0})});
    await db.ref().update(writes);return{movementId,custodyId,amount,differenceBefore:difference,differenceAfter:0,duplicate:false,repaired:true,newFinancialMovement:false};
  },
);

// One-time, date-bounded cutover: clears historical variance-control balances
// without deleting source history. Later discrepancies remain operationally open.
exports.legacyOwnerCapitalReset = onCall({region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"}, async (request) => {
  const db=getDatabase(),actor=await requirePortalPermission(db,request,["cashflow","discrepancy"]),data=request.data||{},cutoffDate=financeDate(data.cutoffDate||data.date||financeDateFromTimestamp(Date.now())),date=financeDate(data.date||cutoffDate),reason=financeText(data.reason,500),id=`legacy_owner_capital_reset_v5_${cutoffDate}`;
  if(!["owner","superadmin","admin","manager"].includes(actor.role))throw new HttpsError("permission-denied","Only a manager may run the legacy financial reset.");
  if(cutoffDate>"2026-08-29"||date>"2026-08-29")throw new HttpsError("failed-precondition","The legacy close is limited to August 29, 2026 or earlier so August 30 and later activity remains operationally visible.");
  const [journalSnap,discrepancySnap,existingSnap]=/* download-ok: manual legacy owner-capital reset */await Promise.all([db.ref("/books/journal").get(),db.ref("/discrepancies").get(),db.ref(`/financialMovements/${id}`).get()]);
  const normal={"4990":"credit","6110":"debit","1190":"debit","2100":"credit"},balances={"4990":0,"6110":0,"1190":0,"2100":0};
  const journal=journalSnap.val()||{},journalById=new Map(Object.entries(journal).map(([key,value])=>[key,Object.assign({id:key},value||{})]));
  Object.values(journal).forEach((entry)=>{if(!entry)return;const entryDate=String(entry.date||financeDateFromTimestamp(entry.occurredAt||entry.postedAt||0)).slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)||entryDate>cutoffDate)return;(entry.lines||[]).forEach((line)=>{const code=String(line.code||"");if(!Object.prototype.hasOwnProperty.call(balances,code))return;balances[code]=Financial.money(balances[code]+(normal[code]==="debit"?(Number(line.debit)||0)-(Number(line.credit)||0):(Number(line.credit)||0)-(Number(line.debit)||0)));});});
  // A reversal posted in August for an original dated before August is zero
  // all-time, but leaves a misleading negative August expense. Reclass only
  // those linked reversal lines to opening equity; genuine August expenses
  // are deliberately excluded.
  const augustStart="2026-08-01",crossPeriodReversals={"6100":0,"6110":0},crossPeriodSources=[];
  Object.entries(journal).forEach(([key,entry])=>{if(!entry)return;const entryDate=String(entry.date||financeDateFromTimestamp(entry.occurredAt||entry.postedAt||0)).slice(0,10);if(entryDate<augustStart||entryDate>cutoffDate)return;(entry.lines||[]).forEach((line)=>{const code=String(line.code||"");if(!Object.prototype.hasOwnProperty.call(crossPeriodReversals,code))return;crossPeriodReversals[code]=Financial.money(crossPeriodReversals[code]+(Number(line.debit)||0)-(Number(line.credit)||0));});if(entry.reversalOf){const original=journalById.get(String(entry.reversalOf)),originalDate=String(original&&(original.date||financeDateFromTimestamp(original.occurredAt||original.postedAt||0))||"").slice(0,10);if(originalDate&&originalDate<augustStart)crossPeriodSources.push({reversalId:key,originalId:String(entry.reversalOf),reversalDate:entryDate,originalDate});}});
  const lines=[];Object.keys(balances).forEach((code)=>{const value=Financial.money(balances[code]);if(Math.abs(value)<.005)return;if(value>0){lines.push(Financial.line(`coa:${code}`,normal[code]==="debit"?0:value,normal[code]==="debit"?value:0,"Legacy cutover"));lines.push(Financial.line("equity:owner_capital",normal[code]==="debit"?value:0,normal[code]==="debit"?0:value,"Legacy cutover"));}else{const v=Math.abs(value);lines.push(Financial.line(`coa:${code}`,normal[code]==="debit"?v:0,normal[code]==="debit"?0:v,"Legacy cutover"));lines.push(Financial.line("equity:owner_capital",normal[code]==="debit"?0:v,normal[code]==="debit"?v:0,"Legacy cutover"));}});
  Object.keys(crossPeriodReversals).forEach((code)=>{const net=Financial.money(crossPeriodReversals[code]);if(net>=-0.005)return;const value=Math.abs(net);lines.push(Financial.line(`coa:${code}`,value,0,"Close remaining negative August legacy expense activity"));lines.push(Financial.line("equity:owner_capital",0,value,"Negative legacy expense activity reclassified to opening equity"));});
  const protectedDate="2026-08-30",protectedShortage=120,protectedDiscrepancies=[],affected=Object.entries(discrepancySnap.val()||{}).filter(([key,row])=>{if(!row||row.status==="legacy_closed")return false;const rowDate=String(row.date||financeDateFromTimestamp(row.closedAt||row.ts||row.createdAt||0)).slice(0,10),isProtected=rowDate===protectedDate&&Number(row.variance)<0&&Math.abs(Math.abs(Number(row.variance))-protectedShortage)<.005;if(isProtected){protectedDiscrepancies.push(key);return false;}return true;}).map(([key])=>key);
  if(data.preview===true)return{preview:true,date,cutoffDate,balances,crossPeriodReversals,crossPeriodSources,affectedDiscrepancies:affected.length,protectedDiscrepancies:protectedDiscrepancies.length,protectedDate,protectedShortage,duplicate:existingSnap.exists(),movementId:existingSnap.exists()?id:""};if(existingSnap.exists())return{duplicate:true,movementId:id,date,cutoffDate,balances,crossPeriodReversals,crossPeriodSources,affectedDiscrepancies:affected.length,protectedDiscrepancies:protectedDiscrepancies.length};if(!reason)throw new HttpsError("invalid-argument","A legacy cutover reason is required.");if(!lines.length&&!affected.length)throw new HttpsError("failed-precondition","There are no remaining legacy balances, negative August legacy expenses, or discrepancies to close.");
  const now=Date.now(),writes={};affected.forEach((key)=>{writes[`discrepancies/${key}/status`]="legacy_closed";writes[`discrepancies/${key}/financialStatus`]="legacy_cleanup_closed";writes[`discrepancies/${key}/legacyCutover`]={movementId:id,cutoffDate,closedAt:now,closedBy:actor.uid,reason,protectedException:`${protectedDate} shortage ${protectedShortage.toFixed(2)} retained`};});writes[`operationalAudit/${now}_${id}`]=operationalAuditRecord("legacy_owner_capital_reset","legacyCutover",id,actor,{date,cutoffDate,balances,crossPeriodReversals,crossPeriodSources,affectedDiscrepancies:affected.length,protectedDiscrepancies:protectedDiscrepancies.length,protectedDate,protectedShortage,reason});
  const movement=Financial.movement("legacy_owner_capital_reset","legacyCutover",id,lines,{occurredAt:accountingTimestamp(date,now),actorName:actor.role,reference:`LEGACY-CUTOVER-${cutoffDate}`,memo:reason});const committed=await commitFinancial(db,id,movement,actor,writes);return{movementId:id,cutoffDate,balances,affectedDiscrepancies:affected.length,duplicate:committed.duplicate};
});

// Financial Close input (Sep 2026 download audit). The close used to download twelve whole
// history nodes (about 7.5 MB on 16 Sep 2026, growing daily) for every run. It now reads the
// ledger and cash custody in full (the control balances are all-time) and everything else
// through indexes: the orders and shifts of the business day, the records those orders point
// to, and only open subledger items. FinancialClose.buildClose receives every record that can
// change its result, so the reconciliation is identical; see tests/financial-close-input-check.mjs.
function manilaDayRange(day){const start=Date.parse(`${day}T00:00:00.000+08:00`);return{start,end:start+86399999};}
async function financialCloseInput(db,closeType,businessDate,shiftId){
  const range=manilaDayRange(businessDate),val=(snap)=>snap.val()||{};
  const [movementSnap,custodySnap,dayShiftSnap,receivableSnap,payableSnap,advanceSnap,payoutNullSnap,payoutEmptySnap,invoiceSnap,advanceShifts,taxSettingsSnap]=await Promise.all([
    /* download-ok: manual Financial Close reconciles all-time control balances from the ledger */db.ref("/financialMovements").get(),
    /* download-ok: manual custody at cutoff needs every custody row and its later recoveries */db.ref("/cashCustody").get(),
    db.ref("/shifts").orderByChild("openAt").startAt(range.start).endAt(range.end).get(),
    db.ref("/receivables").orderByChild("status").equalTo("open").get(),db.ref("/payables").orderByChild("status").equalTo("open").get(),
    db.ref("/pettyCashVouchers").orderByChild("transactionType").equalTo("purchase_advance").get(),
    db.ref("/platformPayouts").orderByChild("depositMovementId").equalTo(null).get(),db.ref("/platformPayouts").orderByChild("depositMovementId").equalTo("").get(),
    db.ref("/purchaseInvoices").orderByChild("date").equalTo(businessDate).get(),supplierAdvanceShiftPayOuts(db),db.ref("/taxSettings").get(),
  ]);
  const shifts=val(dayShiftSnap);
  if(shiftId&&!shifts[shiftId]){const row=(await db.ref(`/shifts/${shiftId}`).get()).val();if(row)shifts[shiftId]=row;}
  await Promise.all(Object.keys(advanceShifts).filter((id)=>!shifts[id]).map(async(id)=>{const row=(await db.ref(`/shifts/${id}`).get()).val();if(row)shifts[id]=row;}));
  // Candidate orders: every order of a business-day shift, and every order stamped on the day.
  const orderQueries=(path)=>[
    ...Object.keys(shifts).map((id)=>db.ref(`/${path}`).orderByChild("shiftId").equalTo(id).get()),
    ...["completedAt","receivedAt","timestamp"].map((field)=>db.ref(`/${path}`).orderByChild(field).startAt(range.start).endAt(range.end).get()),
  ];
  const [liveSnaps,archivedSnaps]=await Promise.all([Promise.all(orderQueries("orders")),Promise.all(orderQueries("archivedOrders"))]);
  const live={},archived={};liveSnaps.forEach((snap)=>Object.assign(live,val(snap)));archivedSnaps.forEach((snap)=>Object.assign(archived,val(snap)));
  const movements=val(movementSnap);
  // Orders named by the day's sale movements decide the cutoff timing check.
  const dayIds=new Set();Object.values(movements).forEach((movement)=>{if(!movement||!["order_sale","order_refund","order_void"].includes(String(movement.type||"")))return;const at=Number(movement.completedAt||movement.receivedAt||movement.timestamp||movement.occurredAt||movement.postedAt||movement.ts||movement.closeAt||movement.openAt||0);if(BooksBridge.businessDate(at)===businessDate&&movement.sourceId)dayIds.add(String(movement.sourceId));});
  // A live order always wins over its archived copy, so both locations are checked for each id.
  const ids=new Set([...Object.keys(live),...Object.keys(archived),...dayIds]);
  await Promise.all([...ids].map(async(id)=>{
    if(!TrackedRead.trackable(id))return;
    const [liveRow,archivedRow]=await Promise.all([live[id]?null:db.ref(`/orders/${id}`).get(),archived[id]?null:db.ref(`/archivedOrders/${id}`).get()]);
    if(liveRow&&liveRow.exists())live[id]=liveRow.val();if(archivedRow&&archivedRow.exists())archived[id]=archivedRow.val();
  }));
  const orders=Object.assign({},archived,live);
  // The business day of an order follows its shift; the opening time of every referenced shift is read.
  await Promise.all([...new Set(Object.values(orders).map((order)=>String(order&&order.shiftId||"")).filter((id)=>TrackedRead.trackable(id)&&!shifts[id]))].map(async(id)=>{const openAt=(await db.ref(`/shifts/${id}/openAt`).get()).val();if(openAt!==null&&openAt!==undefined)shifts[id]={openAt};}));
  // Item movements and Books COGS sources of those orders.
  const inventoryMovements={};
  await Promise.all(Object.keys(orders).map(async(id)=>Object.assign(inventoryMovements,val(await db.ref("/inventoryMovements").orderByChild("sourceId").equalTo(id).get()))));
  const cogsDay=(order)=>BooksBridge.businessDate(Number(order&&(order.completedAt||order.receivedAt||order.occurredAt||order.timestamp))||Date.now());
  let booksJournal={};
  const days=[...new Set(Object.values(orders).map(cogsDay))];
  (await Promise.all(days.map((day)=>db.ref("/books/journal").orderByChild("date").equalTo(day).get()))).forEach((snap)=>Object.assign(booksJournal,val(snap)));
  const cogsFound=(id)=>Object.keys(booksJournal).some((key)=>booksJournal[key]&&booksJournal[key].sources&&booksJournal[key].sources[`cogs_${id}`]);
  if(Object.keys(orders).some((id)=>Number(orders[id]&&orders[id].cogsSnapshot||0)>0&&!cogsFound(id)))booksJournal=(/* download-ok: fallback an expected COGS source is not in its daily bucket; search every journal entry before reporting it missing */await db.ref("/books/journal").get()).val()||{};
  const platformPayouts=Object.assign({},val(payoutNullSnap),val(payoutEmptySnap));
  // buildClose lists exceptions in record order, so every map is handed over in database key order.
  const keyed=(map)=>{const out={};Object.keys(map||{}).sort(BackupDelta.keyCompare).forEach((key)=>{out[key]=map[key];});return out;};
  return{closeType,businessDate,shiftId,orders:keyed(live),archivedOrders:keyed(archived),shifts:keyed(shifts),financialMovements:movements,inventoryMovements:keyed(inventoryMovements),purchaseInvoices:keyed(val(invoiceSnap)),booksJournal:keyed(booksJournal),cashCustody:val(custodySnap),receivables:keyed(val(receivableSnap)),payables:keyed(val(payableSnap)),pettyCashVouchers:keyed(val(advanceSnap)),platformPayouts:keyed(platformPayouts),taxSettings:val(taxSettingsSnap)};
}

exports.runFinancialClose = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "512MiB"},
  async (request) => {
    const db=getDatabase(),actor=await requirePortalPermission(db,request,["dailyreport","cashflow","registerOps"]),data=request.data||{},closeType=data.closeType==="SHIFT_CLOSE"?"SHIFT_CLOSE":"DAILY_CLOSE",businessDate=financeText(data.businessDate,10),shiftId=closeType==="SHIFT_CLOSE"?financeKey(data.shiftId,"Shift ID"):"";
    if(!/^\d{4}-\d{2}-\d{2}$/.test(businessDate))throw new HttpsError("invalid-argument","Business date must use YYYY-MM-DD.");
    const closeId=closeType==="SHIFT_CLOSE"?`shift_${shiftId}`:`daily_${businessDate.replace(/-/g,"_")}`,closeRef=db.ref(`/financialCloses/${closeId}`),existing=(await closeRef.get()).val()||{};
    if(data.action==="get")return{closeId,current:existing.current||null,latestRevision:Number(existing.latestRevision||0)};
    const now=Date.now(),claimToken=crypto.randomBytes(12).toString("hex"),claimRef=db.ref(`/financialCloseClaims/${closeId}`),claim=await claimRef.transaction((value)=>{if(value&&value.status==="processing"&&Number(value.claimedAt||0)>now-300000)return;return{status:"processing",token:claimToken,claimedAt:now,claimedBy:actor.uid,operationType:data.action==="certify"?"financial_close_certify":data.preview===true?"financial_close_preview":"financial_close"};},undefined,false);
    if(!claim.committed||!claim.snapshot.val()||claim.snapshot.val().token!==claimToken)throw new HttpsError("aborted","This close is already being reconciled. Refresh and retry after it finishes.");
    try{
      if(data.action==="certify"){
        const latest=(await closeRef.get()).val()||{},current=latest.current;if(!current)throw new HttpsError("failed-precondition","Run the reconciliation before certifying this close.");if(!["RECONCILED","RECONCILED_WITH_TIMING_ITEMS"].includes(current.status))throw new HttpsError("failed-precondition","Open exceptions must be resolved or documented before certification.");if(current.certification&&current.certification.approvalId){await claimRef.set({status:"duplicate",token:claimToken,completedAt:Date.now(),revision:current.revision,snapshotHash:current.snapshotHash});return{closeId,revision:current.revision,status:"CERTIFIED",duplicate:true};}
        const reason=financeText(data.reason,500);if(!reason)throw new HttpsError("invalid-argument","A certification note is required.");const approval=await claimManagerApproval(db,data,"certify_financial_close",closeId,null,`certify_financial_close_${closeId}_${current.revision}`),approvedBy=approval.record.approvedName||approval.record.approvedEmail||approval.record.approvedRole,certification={approvalId:approval.id,approvedAt:now,approvedBy,approvedByUid:approval.record.approvedBy,note:reason,snapshotHash:current.snapshotHash};
        await db.ref().update(Object.assign({},approval.usedWrites,{[`financialCloses/${closeId}/current/status`]:"CERTIFIED",[`financialCloses/${closeId}/current/certification`]:certification,[`financialCloses/${closeId}/revisions/${current.revision}/status`]:"CERTIFIED",[`financialCloses/${closeId}/revisions/${current.revision}/certification`]:certification,[`operationalAudit/${now}_${closeId}_certify`]:operationalAuditRecord("certify_financial_close","financialClose",closeId,actor,{revision:current.revision,snapshotHash:current.snapshotHash,approvalId:approval.id,approvedBy,reason})}));await claimRef.set({status:"certified",token:claimToken,completedAt:Date.now(),revision:current.revision,snapshotHash:current.snapshotHash});return{closeId,revision:current.revision,status:"CERTIFIED",certification,duplicate:false};
      }
      if(data.preview===true){const input=await financialCloseInput(db,closeType,businessDate,shiftId),selectedShift=shiftId&&input.shifts[shiftId],cutoff=closeType==="SHIFT_CLOSE"?Number(selectedShift&&selectedShift.closeAt||Date.now()):(Date.parse(`${businessDate}T23:59:59.999+08:00`)||Date.now());if(closeType==="SHIFT_CLOSE"&&(!selectedShift||selectedShift.status!=="closed"))throw new HttpsError("failed-precondition","Only a closed shift can be reconciled and certified.");input.cutoff=cutoff;const result=FinancialClose.buildClose(input),latestPreview=(await closeRef.get()).val()||{};await claimRef.set({status:"preview_complete",token:claimToken,completedAt:Date.now(),snapshotHash:result.snapshotHash});return Object.assign({closeId,revision:Number(latestPreview.latestRevision||0)+1,preview:true,duplicate:false},result);}
      const input=await financialCloseInput(db,closeType,businessDate,shiftId),selectedShift=shiftId&&input.shifts[shiftId],cutoff=closeType==="SHIFT_CLOSE"?Number(selectedShift&&selectedShift.closeAt||Date.now()):(Date.parse(`${businessDate}T23:59:59.999+08:00`)||Date.now());if(closeType==="SHIFT_CLOSE"&&(!selectedShift||selectedShift.status!=="closed"))throw new HttpsError("failed-precondition","Only a closed shift can be reconciled and certified.");input.cutoff=cutoff;
      const result=FinancialClose.buildClose(input),latest=(await closeRef.get()).val()||{},latestCurrent=latest.current;
      if(latestCurrent&&latestCurrent.snapshotHash===result.snapshotHash&&latestCurrent.status!=="REOPENED"){await claimRef.set({status:"duplicate",token:claimToken,completedAt:Date.now(),revision:latestCurrent.revision,snapshotHash:result.snapshotHash});return Object.assign({closeId,revision:latestCurrent.revision,duplicate:true},latestCurrent);}
      const revision=Math.max(0,Math.floor(Number(latest.latestRevision)||0))+1,record=Object.assign({},result,{closeId,revision,preparedAt:now,preparedBy:actor.uid,preparedRole:actor.role,previousRevision:latest.latestRevision||null,status:result.status});
      const writes={[`financialCloses/${closeId}/closeId`]:closeId,[`financialCloses/${closeId}/closeType`]:closeType,[`financialCloses/${closeId}/businessDate`]:businessDate,[`financialCloses/${closeId}/shiftId`]:shiftId||null,[`financialCloses/${closeId}/latestRevision`]:revision,[`financialCloses/${closeId}/current`]:record,[`financialCloses/${closeId}/revisions/${revision}`]:record,[`financialCloseIndex/${businessDate}/${closeId}`]:{closeId,closeType,shiftId:shiftId||null,revision,status:record.status,snapshotHash:record.snapshotHash,preparedAt:now,exceptionCount:record.exceptions.length,timingItemCount:record.timingItems.length},[`operationalAudit/${now}_${closeId}_reconcile`]:operationalAuditRecord("run_financial_close","financialClose",closeId,actor,{revision,status:record.status,snapshotHash:record.snapshotHash,exceptionCount:record.exceptions.length,timingItemCount:record.timingItems.length,controlTotals:record.controlTotals})};
      await db.ref().update(writes);await claimRef.set({status:"posted",token:claimToken,completedAt:Date.now(),revision,snapshotHash:record.snapshotHash});return Object.assign({duplicate:false},record);
    }catch(error){throw error;}finally{await claimRef.transaction((value)=>value&&value.token===claimToken&&value.status==="processing"?null:value,undefined,false);}
  },
);

async function reopenCertifiedFinancialCloses(date,activityId,activity) {
  const db=getDatabase(),index=(await db.ref(`/financialCloseIndex/${date}`).get()).val()||{},now=Date.now(),writes={};
  Object.keys(index).forEach((closeId)=>{const row=index[closeId]||{};if(row.status!=="CERTIFIED")return;writes[`financialCloses/${closeId}/current/status`]="REOPENED";writes[`financialCloses/${closeId}/current/reopenedAt`]=now;writes[`financialCloses/${closeId}/current/reopenedByActivityId`]=activityId;writes[`financialCloses/${closeId}/subsequentActivity/${activityId}`]=Object.assign({detectedAt:now},activity||{});writes[`financialCloseIndex/${date}/${closeId}/status`]="REOPENED";writes[`financialCloseIndex/${date}/${closeId}/reopenedAt`]=now;});if(Object.keys(writes).length)await db.ref().update(writes);
}

exports.reopenFinancialCloseOnMovement = onValueCreated(
  {ref:"/financialMovements/{movementId}",region:ORDER_REGION},
  async (event)=>{const movement=event.data.val()||{},movementId=event.params.movementId,date=BooksBridge.businessDate(movement.occurredAt||movement.postedAt||Date.now());await reopenCertifiedFinancialCloses(date,`movement_${movementId}`,{kind:"financial_movement",movementId,type:movement.type||"",sourceType:movement.sourceType||"",sourceId:movement.sourceId||"",occurredAt:Number(movement.occurredAt||movement.postedAt||Date.now())});},
);

exports.reopenFinancialCloseOnOrderChange = onValueWritten(
  {ref:"/orders/{orderId}",region:ORDER_REGION},
  async (event)=>{const order=event.data.after.val()||event.data.before.val();if(!order)return;const orderId=event.params.orderId,date=order.shiftId?(await getDatabase().ref(`/shifts/${order.shiftId}/openAt`).get()).val():0,businessDate=BooksBridge.businessDate(date||order.completedAt||order.receivedAt||order.timestamp||Date.now());await reopenCertifiedFinancialCloses(businessDate,`order_${orderId}_${Date.now()}`,{kind:"admin_order_change",orderId,shiftId:order.shiftId||"",status:order.status||"",occurredAt:Number(order.completedAt||order.receivedAt||order.timestamp||Date.now())});},
);

// Repairs only the narrow historical case where a payout was reversed first
// and a legacy deposit was posted afterward. The correction is append-only:
// it restores platform clearing, removes the duplicate cash receipt, and
// preserves every original movement and source link.
exports.repairReversedPayoutDeposit = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["cashflow", "receivables"]), data = request.data || {}, payoutId = financeKey(data.payoutId, "Payout ID"), reason = financeText(data.reason, 300), movementId = `repair_reversed_payout_deposit_${payoutId}`;
    if (!reason) throw new HttpsError("invalid-argument", "A correction reason is required.");
    const payout = (await db.ref(`/platformPayouts/${payoutId}`).get()).val();
    if (!payout) throw new HttpsError("not-found", "Payout not found.");
    if (payout.depositReversalMovementId) return {payoutId, movementId:payout.depositReversalMovementId, amount:Financial.money(payout.actualPayout), duplicate:true};
    if (payout.reversed !== true || !payout.depositMovementId) throw new HttpsError("failed-precondition", "Only a reversed payout with an unreversed deposit can be repaired.");
    const amount = Financial.money(payout.actualPayout), channel = financeText(payout.channel, 30), accountId = financeKey(payout.accountId, "Cash account ID"), depositId = financeKey(payout.depositMovementId, "Deposit movement ID");
    if (!(amount > 0)) throw new HttpsError("failed-precondition", "The payout deposit amount is invalid.");
    const [depositSnap, accountSnap] = await Promise.all([db.ref(`/financialMovements/${depositId}`).get(), db.ref(`/cfAccounts/${accountId}`).get()]), deposit = depositSnap.val(), account = accountSnap.val();
    if (!deposit || deposit.type !== "platform_payout_deposit" || deposit.sourceId !== payoutId) throw new HttpsError("failed-precondition", "The linked deposit movement does not match this payout.");
    if (!account) throw new HttpsError("failed-precondition", "The linked receiving account is unavailable.");
    const cashAccount = `asset:cash_account:${accountId}`, clearingAccount = `asset:platform_clearing:${channel}`, cashDebit = Financial.money((deposit.lines||[]).filter((line)=>line.account===cashAccount).reduce((sum,line)=>sum+Number(line.debit||0)-Number(line.credit||0),0)), clearingCredit = Financial.money((deposit.lines||[]).filter((line)=>line.account===clearingAccount).reduce((sum,line)=>sum+Number(line.credit||0)-Number(line.debit||0),0));
    if (Math.abs(cashDebit-amount)>0.009 || Math.abs(clearingCredit-amount)>0.009) throw new HttpsError("failed-precondition", "The linked deposit lines do not match the payout amount and accounts.");
    const approval = await claimManagerApproval(db, data, "repair_reversed_payout_deposit", payoutId, amount, movementId), now = Date.now(), approvedBy = approval.record.approvedName || approval.record.approvedEmail || approval.record.approvedRole, reference = financeText(payout.depositReference || payoutId, 120), movement = Financial.movement("reversed_payout_deposit_repair", "platformPayout", payoutId, [Financial.line(clearingAccount,amount,0,"Restore clearing for deposit posted after payout reversal"),Financial.line(cashAccount,0,amount,`Reverse orphaned payout deposit from ${account.name}`)], {occurredAt:now,actorName:approvedBy,approvalId:approval.id,approvedBy,reason,reference,reversalOf:depositId,repair:true});
    const writes = Object.assign({}, approval.usedWrites, {[`platformPayouts/${payoutId}/depositReversalMovementId`]:movementId,[`platformPayouts/${payoutId}/depositReversedAt`]:now,[`platformPayouts/${payoutId}/depositReversalReason`]:reason,[`platformPayouts/${payoutId}/depositReversalApprovalId`]:approval.id,[`cfLedger/fm_${movementId}`]:cashLedgerRecord({date:financeDateFromTimestamp(now),accountId,dir:"out",category:"Platform payout deposit correction",amount,party:channel,ref:reference,auto:true},movementId,movement,actor),[`operationalAudit/${now}_${payoutId}_deposit_repair`]:operationalAuditRecord("repair_reversed_payout_deposit","platformPayout",payoutId,actor,{amount,channel,accountId,accountName:account.name,depositMovementId:depositId,repairMovementId:movementId,approvalId:approval.id,approvedBy,reason})});
    const committed = await commitFinancial(db, movementId, movement, actor, writes);
    return {payoutId, amount, movementId, accountId, duplicate:committed.duplicate, repaired:!committed.duplicate};
  },
);

exports.setUndepositedOpeningBalance = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["petty", "cashflow"]), data = request.data || {}, amount = Financial.money(data.amount), date = financeDate(data.date), reference = financeText(data.reference, 120), reason = financeText(data.reason, 500);
    if (!(amount > 0)) throw new HttpsError("invalid-argument", "Beginning balance must be greater than zero.");
    if (!reference) throw new HttpsError("invalid-argument", "A cash-count or opening-balance reference is required.");
    if (!reason) throw new HttpsError("invalid-argument", "An opening-balance basis is required.");
    const movementId = "undeposited_opening_balance", custodyId = "undeposited_opening_balance", existing = await db.ref(`/financialMovements/${movementId}`).get();
    if (existing.exists()) throw new HttpsError("already-exists", "The Undeposited Collection beginning balance has already been posted.");
    const approval = await claimManagerApproval(db, data, "set_undeposited_opening_balance", "undepositedCollection", amount, movementId), approvedBy = approval.record.approvedName || approval.record.approvedEmail || approval.record.approvedRole, occurredAt = Date.parse(`${date}T00:00:00+08:00`) || Date.now(), movement = Financial.movement("undeposited_opening_balance", "cashCustody", custodyId, [Financial.line("asset:cash_awaiting_deposit", amount, 0, "Undeposited Collection beginning balance"), Financial.line("equity:opening_balance", 0, amount, "Opening balance source")], {occurredAt,actorName:approvedBy,approvalId:approval.id,reference,reason});
    const writes = Object.assign({}, approval.usedWrites, {[`cashCustody/${custodyId}`]:{shiftId:custodyId,staff:"Beginning balance",amount,depositedAmount:0,remaining:amount,retainedFloat:0,status:"awaiting_deposit",closedAt:occurredAt,movementId,source:"undeposited_opening_balance",reference,createdAt:Date.now(),createdBy:actor.uid,schemaVersion:2},[`undepositedOpeningBalance`]:{amount,date,reference,reason,movementId,custodyId,postedAt:Date.now(),postedBy:actor.uid,approvedBy,approvalId:approval.id,schemaVersion:1},[`operationalAudit/${Date.now()}_undeposited_opening_balance`]:operationalAuditRecord("set_undeposited_opening_balance","cashCustody",custodyId,actor,{amount,date,reference,reason,approvalId:approval.id,movementId})});
    const committed = await commitFinancial(db, movementId, movement, actor, writes); return {amount,date,reference,movementId,duplicate:committed.duplicate};
  },
);

// A cash payment funded from a bank or e-wallet also writes that account's cash register row
// (cfLedger/fm_petty_<id>). Payments approved before 17 Sep 2026 posted the Finance movement
// without it, so the account register read higher than Finance Books. Rebuild the missing row
// from the posted movement itself (amount, account and business date), once. The row carries the
// movement's own Manila date so the cash-ledger date check never re-dates the posting.
async function backfillVoucherCashLedger(db, voucherId, movement, actor) {
  const movementId = `petty_${voucherId}`, key = `fm_${movementId}`;
  const voucher = (await db.ref(`/pettyCashVouchers/${voucherId}`).get()).val();
  if (!voucher || voucher.status !== "approved" || voucher.voided === true) return false;
  const cashLines = (movement && Array.isArray(movement.lines) ? movement.lines : []).filter((line) => String(line && line.account || "").indexOf("asset:cash_account:") === 0);
  if (cashLines.length !== 1) return false;
  const [own, linked] = await Promise.all([db.ref(`/cfLedger/${key}`).get(), db.ref("/cfLedger").orderByChild("movementId").equalTo(movementId).get()]);
  if (own.exists() || Object.keys(linked.val() || {}).length) return false;
  const line = cashLines[0], accountId = String(line.account).slice("asset:cash_account:".length), amount = Financial.money(Number(line.credit || 0) - Number(line.debit || 0));
  if (!accountId || !(Math.abs(amount) > 0)) return false;
  const posting = revolvingFundPosting(voucher), now = Date.now();
  const row = cashLedgerRecord({date: BooksBridge.businessDate(Number(movement.occurredAt || movement.postedAt) || now), accountId, dir: amount > 0 ? "out" : "in", category: voucher.transactionType === "customer_refund" ? "Customer refund payable" : posting.label, amount: Math.abs(amount), party: financeText(voucher.recipient || voucher.requesterName, 160), ref: financeText(voucher.voucherNo, 60)}, movementId, movement, actor);
  await db.ref().update({[`cfLedger/${key}`]: row, [`operationalAudit/${now}_${voucherId}_cash_ledger_backfill`]: operationalAuditRecord("backfill_voucher_cash_ledger", "pettyVoucher", voucherId, actor, {movementId, accountId, amount: Math.abs(amount), accounting: "No Finance posting changed; the cash account register row now matches the posted movement."})});
  return true;
}

exports.repairPettyVoucherFinancial = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["petty", "cashflow"]), data = request.data || {}, id = financeKey(data.voucherId, "Voucher ID"), movementId = `petty_${id}`, [existing,voucherSnap] = await Promise.all([db.ref(`/financialMovements/${movementId}`).get(),db.ref(`/pettyCashVouchers/${id}`).get()]);
    if (existing.exists()) return {voucherId:id,movementId,duplicate:true,cashLedgerRepaired:await backfillVoucherCashLedger(db,id,existing.val(),actor)};
    const voucher = voucherSnap.val();
    if (!voucher || voucher.status !== "approved" || voucher.voided === true) throw new HttpsError("failed-precondition", "Only an active approved cash payment with a missing posting can be repaired.");
    if (voucher.conversionMovementId) throw new HttpsError("failed-precondition", "This cash payment was adopted or converted from an existing Finance journal and cannot be recreated as a new Undeposited Collection payment.");
    const value = Financial.money(voucher.amount); if (!(value > 0)) throw new HttpsError("failed-precondition", "The approved cash payment amount is invalid.");
    const custodyClaims = []; try { await claimCustodyPool(db, movementId, custodyClaims);
    const isAdvance = voucher.transactionType === "purchase_advance", posting = revolvingFundPosting(voucher), custodyOut = await poolCustodyOutflow(db, value);
    if (custodyOut.shortfall > 0.009) throw new HttpsError("failed-precondition", `Post the Undeposited Collection beginning balance first. Available cash is short by ${custodyOut.shortfall.toFixed(2)}.`);
    const movement = Financial.movement(isAdvance?"revolving_fund_purchase_advance":posting.movementType,"pettyVoucher",id,[Financial.line(isAdvance?`asset:purchase_cash_advance:${id}`:posting.account,value,0,isAdvance?(voucher.recipient||"Supplier payment pending allocation"):posting.label),Financial.line("asset:cash_awaiting_deposit",0,value,"Paid from Undeposited Collection")],{occurredAt:cashPaymentOccurredAt(voucher),approvedAt:Number(voucher.approvedAt||0),actorName:voucher.approvedBy||"Manager",voucherNo:financeText(voucher.voucherNo,60),category:financeText(voucher.category,80),payee:financeText(voucher.recipient||voucher.requesterName,160),purpose:financeText(voucher.purpose,300),custodyAllocations:custodyOut.allocations,repairedAt:Date.now(),repairedBy:actor.uid});
    const now=Date.now(),writes=Object.assign({},custodyOut.writes,{[`pettyCashVouchers/${id}/financialMovementId`]:movementId,[`pettyCashVouchers/${id}/financialRepairedAt`]:now,[`pettyCashVouchers/${id}/financialRepairedBy`]:actor.uid,[`operationalAudit/${now}_${id}_financial_repair`]:operationalAuditRecord("repair_petty_voucher_financial","pettyVoucher",id,actor,{amount:value,movementId,custodyAllocations:custodyOut.allocations})}),committed=await commitFinancial(db,movementId,movement,actor,writes);
    return {voucherId:id,movementId,amount:value,duplicate:committed.duplicate};
    } finally { await releaseCustodyClaims(custodyClaims); }
  },
);

// A void recorded before the posting-date rule went in was dated by the moment the Void button was
// pressed, so a payment that left and returned in one month was reversed in a later month and both
// months were misstated (owner: PV-202610-0034, paid 29 Sep 2026, voided 10 Oct 2026). This re-dates
// the reversal that already exists — the movement, its Finance Books journal, the custody return row,
// the bank register row and the Admin ledger projection move with it — at the SAME movement id: no
// second journal, nothing deleted, amounts, accounts and custody totals untouched. Both the month it
// sits in and the month it moves to must be open, the change is stamped and audited, and re-running it
// is a no-op. Preview first; apply is Owner / Super Admin / Admin only.
const REVERSAL_DATE_REPAIR_ROLES = ["owner", "superadmin", "admin"];
function reversalDateRowLocked(row) {
  return !!row && (row.bankReconciled === true || row.reconciled === true || !!row.reconciledAt || !!row.bankReconciliationId || !!row.statementId);
}
async function reversalDateRepairDetail(db, voucherId) {
  const key = financeKey(voucherId, "Voucher ID"), movementId = `petty_void_${key}`;
  const [date, voided, amount, number, accounting, movementSnap, journalSnap, custodySnap, ledgerSnap] = await Promise.all([
    db.ref(`/pettyCashVouchers/${key}/date`).get(), db.ref(`/pettyCashVouchers/${key}/voided`).get(), db.ref(`/pettyCashVouchers/${key}/amount`).get(),
    db.ref(`/pettyCashVouchers/${key}/voucherNo`).get(), db.ref(`/pettyCashVouchers/${key}/reversalAccountingDate`).get(),
    db.ref(`/financialMovements/${movementId}`).get(), db.ref(`/books/journal/${movementId}`).get(),
    db.ref(`/cashCustody/${movementId}`).get(), db.ref(`/cfLedger/fm_${movementId}`).get(),
  ]);
  const paidDate = financeText(date.val(), 10);
  if (!paidDate) throw new HttpsError("not-found", "The cash voucher was not found.");
  if (voided.val() !== true) throw new HttpsError("failed-precondition", "Only a voided cash voucher has a reversal to re-date.");
  const movement = movementSnap.val();
  if (!movement || !Array.isArray(movement.lines)) throw new HttpsError("failed-precondition", "The void reversal posting is missing, so there is nothing to re-date.");
  const journal = journalSnap.val() || null, custody = custodySnap.val() || null, ledger = ledgerSnap.val() || null;
  return {
    voucherId: key, voucherNo: financeText(number.val(), 60), amount: Financial.money(amount.val()), paidDate,
    reversalAccountingDate: financeText(accounting.val(), 10), movementId, movement, journal, custody, ledger,
    currentDate: BooksBridge.businessDate(Number(movement.occurredAt) || 0),
    journalDate: journal ? financeText(journal.date, 10) : "",
    custodyDate: custody ? BooksBridge.businessDate(Number(custody.closedAt) || 0) : "",
    custodyRemaining: custody ? Financial.money(custody.remaining) : 0,
    registerLocked: reversalDateRowLocked(ledger),
  };
}
exports.repairReversalAccountingDate = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["petty", "cashflow"]), data = request.data || {}, action = financeText(data.action, 20) || "preview";
    if (action === "candidates") {
      const rows = (/* download-ok: manual reversal-date repair; Admin projection rows only, never voucher receipts */(await db.ref("/undepositedLedgerPageIndex").get()).val()) || {};
      const voidRows = Object.values(rows).filter((row) => row && row.sourceType === "pettyVoucher" && row.sourceId && /_void$/.test(String(row.type || ""))).slice(0, 50), candidates = [];
      for (const row of voidRows) {
        const paidDate = financeText((await db.ref(`/pettyCashVouchers/${financeKey(row.sourceId, "Voucher ID")}/date`).get()).val(), 10), reversalDate = BooksBridge.businessDate(Number(row.occurredAt) || 0);
        if (!paidDate || paidDate === reversalDate) continue;
        candidates.push({voucherId: row.sourceId, voucherNo: financeText(row.voucherNo, 60), amount: Financial.money(row.inAmount || row.amount), paidDate, reversalDate, movementId: row.id});
      }
      return {action: "candidates", scanned: voidRows.length, candidates};
    }
    if (action !== "preview" && action !== "apply") throw new HttpsError("invalid-argument", "Choose candidates, preview or apply.");
    const detail = await reversalDateRepairDetail(db, data.voucherId);
    const targetDate = financeText(data.accountingDate, 10) || detail.reversalAccountingDate || detail.paidDate;
    financeDate(targetDate, true);
    if (targetDate < detail.paidDate) throw new HttpsError("invalid-argument", `The reversal cannot be dated before the payment itself (${detail.paidDate}).`);
    const report = Object.assign({}, detail, {action, targetDate, movesMonth: targetDate.slice(0, 7) !== detail.currentDate.slice(0, 7), unchanged: targetDate === detail.currentDate, canApply: REVERSAL_DATE_REPAIR_ROLES.includes(actor.role)});
    if (action === "preview") return report;
    if (!REVERSAL_DATE_REPAIR_ROLES.includes(actor.role)) throw new HttpsError("permission-denied", "Only an Owner, Super Admin or Admin may re-date a posted reversal.");
    const reason = financeText(data.reason, 300); if (!reason) throw new HttpsError("invalid-argument", "A correction reason is required.");
    if (targetDate === detail.currentDate || (detail.movement.reversalAccountingDateRepair && financeText(detail.movement.reversalAccountingDateRepair.toDate, 10) === targetDate)) return Object.assign({}, report, {duplicate: true});
    assertVoucherDateNotFuture(targetDate, Date.now());
    if (detail.registerLocked) throw new HttpsError("failed-precondition", "This reversal is already reconciled in the bank register. Un-reconcile it before re-dating it.");
    await assertAccountingPeriodOpen(db, detail.currentDate, "moving this void reversal");
    await assertAccountingPeriodOpen(db, targetDate, "moving this void reversal");
    const now = Date.now(), targetTs = Date.parse(`${targetDate}T00:00:00+08:00`), stamp = {fromDate: detail.currentDate, toDate: targetDate, reason, repairedAt: now, repairedBy: actor.uid, schemaVersion: 1};
    const updatedMovement = Object.assign({}, detail.movement, {occurredAt: targetTs, reversalAccountingDateRepair: stamp});
    const writes = {[`financialMovements/${detail.movementId}`]: updatedMovement};
    if (detail.journal) writes[`books/journal/${detail.movementId}`] = Object.assign({}, detail.journal, {date: targetDate, reversalDateRevision: Number(detail.journal.reversalDateRevision || 0) + 1, updatedAt: now, updatedBy: actor.uid, reversalAccountingDateRepair: stamp});
    if (detail.custody) { writes[`cashCustody/${detail.movementId}/closedAt`] = targetTs; const index = cashCustodyProjection(detail.movementId, Object.assign({}, detail.custody, {closedAt: targetTs})); if (index) writes[`cashCustodyOpenIndex/${detail.movementId}`] = index; }
    const ledgerIndex = undepositedMovementProjection(detail.movementId, updatedMovement); if (ledgerIndex) writes[`undepositedLedgerPageIndex/${detail.movementId}`] = ledgerIndex;
    if (detail.ledger) writes[`cfLedger/fm_${detail.movementId}`] = Object.assign({}, detail.ledger, {date: targetDate, updatedAt: now, updatedBy: actor.uid});
    writes[`pettyCashVouchers/${detail.voucherId}/reversalAccountingDate`] = targetDate;
    writes[`pettyCashVouchers/${detail.voucherId}/reversalAccountingTimestamp`] = targetTs;
    writes[`pettyCashVouchers/${detail.voucherId}/reversalAccountingDateReason`] = reason;
    writes[`pettyCashVouchers/${detail.voucherId}/reversalAccountingDateRepairedAt`] = now;
    writes[`operationalAudit/${now}_reversal_date_${detail.voucherId}`] = operationalAuditRecord("repair_reversal_accounting_date", "pettyVoucher", detail.voucherId, actor, {movementId: detail.movementId, voucherNo: detail.voucherNo, amount: detail.amount, from: detail.currentDate, to: targetDate, reason, custodyRowRestated: !!detail.custody, journalRestated: !!detail.journal, registerRowRestated: !!detail.ledger, accounting: "The void reversal is dated the day the cash came back, so the month carrying the payment also carries its return. Amounts, accounts, custody totals and all-time balances are unchanged; voidedAt still records when the void was executed."});
    assertNoOverlappingUpdatePaths(writes, "reversal accounting date repair");
    await safeFinancialUpdate(db, writes, "reversal accounting date repair");
    if (detail.journal) await applyBooksMonthlyDelta(db, detail.journal, writes[`books/journal/${detail.movementId}`]);
    return Object.assign({}, report, {duplicate: false, custodyRestated: !!detail.custody, journalRestated: !!detail.journal, registerRestated: !!detail.ledger});
  },
);
exports.archiveActivityLog = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(); const actor = await requirePortalPermission(db, request, ["registerOps"]), cutoff = Date.now() - 60 * 24 * 60 * 60 * 1000;
    const snap = await db.ref("/activityLog").orderByChild("ts").endAt(cutoff).limitToFirst(500).get(), writes = {}; let count = 0;
    snap.forEach((child) => {writes[`activityLogArchive/${child.key}`] = Object.assign({}, child.val() || {}, {archivedAt: Date.now(), archivedBy: actor.uid}); writes[`activityLog/${child.key}`] = null; count++;});
    if (count) await db.ref().update(writes); return {archived: count, hasMore: count === 500};
  },
);

// ---------------------------------------------------------------------------
// Release 2C: bounded operational order projection.
// /orders remains authoritative. /activeOrders contains only orders needed by
// the live register/admin workflow and never carries legacy embedded proofs.
// ---------------------------------------------------------------------------
