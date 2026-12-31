
function advanceFundingAccount(row) {
  const id = financeText(row && row.fundingAccountId, 120) || "undeposited";
  if (id === "cash_on_hand") return {kind:"cash_on_hand", account:"asset:register_cash", id:"cash_on_hand"};
  if (id === "undeposited") return {kind:"undeposited", account:"asset:cash_awaiting_deposit", id:"undeposited"};
  if (id === "revolving_fund") return {kind:"revolving_fund", account:"asset:petty_cash", id:"revolving_fund"};
  return {kind:"account", account:`asset:cash_account:${id}`, id};
}
function revolvingFundPosting(row) {
  const type = financeText(row && row.transactionType, 40).toLowerCase(), raw = financeText(row && row.category, 80), key = raw.toLowerCase();
  if (type === "owner_withdrawal" || key === "owner_draw" || key === "owner draw" || key === "owner withdrawal") return {account:"equity:owner_draw", label:"Owner withdrawal", movementType:"revolving_fund_owner_withdrawal"};
  if (type === "staff_advance") return {account:"coa:1120", label:`Staff advance · ${financeText(row && (row.staffName || row.recipient || row.requesterName), 160) || "Staff member"}`, movementType:"staff_advance"};
  if (type === "loan_repayment") return {account:`coa:${financeText(row && row.debitAccountCode, 4)}`, label:`Loan principal repayment · ${financeText(row && row.debitAccountName, 120) || financeText(row && row.debitAccountCode, 4)}`, movementType:"loan_repayment"};
  const map = {
    operating_supplies:["expense:supplies","Cleaning & operating supplies"], supplies:["expense:supplies","Cleaning & operating supplies"],
    office_supplies:["expense:office_supplies","Office & administrative supplies"], utilities:["expense:utilities","Utilities"],
    internet_phone:["expense:internet","Internet & phone"], "internet & phone":["expense:internet","Internet & phone"],
    marketing:["expense:marketing","Marketing & promotions"], repairs:["expense:repairs","Repairs & maintenance"], "repairs & maintenance":["expense:repairs","Repairs & maintenance"],
    bank_fees:["expense:bank_charges","Bank & payment fees"], rent:["expense:rent","Rent"], salaries:["expense:salaries","Salaries & wages"],
    transport:["expense:transportation","Transportation / delivery"], "transportation / delivery":["expense:transportation","Transportation / delivery"],
    staff_meals:["expense:staff_meals","Staff meals / welfare"], "staff meals":["expense:staff_meals","Staff meals / welfare"],
    miscellaneous:["expense:other_expense","Other operating expense"], other_expense:["expense:other_expense","Other operating expense"]
  }, mapped = map[key] || ["expense:other_expense", raw || "Other operating expense"];
  return {account:mapped[0], label:mapped[1], movementType:"petty_cash_expense"};
}

// Append-only repair for historical cash payments whose Admin category was
// previously collapsed into Miscellaneous. It changes expense classification
// only: Undeposited Collection, custody allocations, and the voucher stay intact.
exports.repairPettyExpenseClassifications = onCall({region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "512MiB"}, async (request) => {
  const db=getDatabase(),actor=await requirePortalPermission(db,request,["cashflow","registerOps"]),data=request.data||{},reason=financeText(data.reason,500);
  if(!["owner","superadmin","admin","manager"].includes(actor.role))throw new HttpsError("permission-denied","Only a manager may repair cash-payment classifications.");
  const [voucherSnap,movementSnap]=/* download-ok: manual classification repair tool */await Promise.all([db.ref("/pettyCashVouchers").get(),db.ref("/financialMovements").get()]),vouchers=voucherSnap.val()||{},movements=movementSnap.val()||{},repairs=[],blocked=[];
  for(const [id,row] of Object.entries(vouchers)){
    if(!row||row.status!=="approved"||row.voided===true||row.transactionType==="purchase_advance"||row.transactionType==="owner_withdrawal")continue;
    const amount=Financial.money(row.amount),target=revolvingFundPosting(row),repairMovementId=`petty_category_reclass_v1_${id}`;if(!(amount>0)||!/^expense:/.test(target.account)||movements[repairMovementId])continue;
    const nets={};Object.entries(movements).forEach(([movementId,movement])=>{if(!movement||movement.sourceType!=="pettyVoucher"||movement.sourceId!==id||movementId.indexOf("petty_category_reclass_v1_")===0)return;(movement.lines||[]).forEach((line)=>{const account=String(line.account||"");if(!/^expense:/.test(account))return;nets[account]=Financial.money((nets[account]||0)+(Number(line.debit)||0)-(Number(line.credit)||0));});});
    const total=Financial.money(Object.values(nets).reduce((sum,value)=>sum+Number(value||0),0));if(Math.abs(total-amount)>.009){blocked.push({voucherId:id,voucherNo:financeText(row.voucherNo,60),amount,expenseNet:total,reason:"Expense movements do not equal the active voucher amount"});continue;}
    const accounts=new Set([...Object.keys(nets),target.account]),lines=[];accounts.forEach((account)=>{const desired=account===target.account?amount:0,delta=Financial.money(desired-Number(nets[account]||0));if(Math.abs(delta)<.005)return;lines.push(Financial.line(account,delta>0?delta:0,delta<0?-delta:0,account===target.account?`Reclassify ${financeText(row.voucherNo||id,60)} to ${target.label}`:`Remove ${financeText(row.voucherNo||id,60)} from prior category`));});
    const debits=Financial.money(lines.reduce((sum,line)=>sum+Number(line.debit||0),0)),credits=Financial.money(lines.reduce((sum,line)=>sum+Number(line.credit||0),0));if(lines.length&&Math.abs(debits-credits)<.009)repairs.push({voucherId:id,voucherNo:financeText(row.voucherNo,60),amount,targetAccount:target.account,targetLabel:target.label,lines,movementId:repairMovementId});
  }
  if(data.preview===true)return{preview:true,repairCount:repairs.length,blockedCount:blocked.length,repairs:repairs.map(r=>({voucherId:r.voucherId,voucherNo:r.voucherNo,amount:r.amount,targetLabel:r.targetLabel})),blocked};
  if(!reason)throw new HttpsError("invalid-argument","Explain why the historical cash-payment classifications are being repaired.");
  let posted=0,duplicates=0;for(const repair of repairs){const now=Date.now(),movement=Financial.movement("petty_cash_expense_reclassification","pettyVoucher",repair.voucherId,repair.lines,{occurredAt:now,actorName:actor.role,reference:repair.voucherNo||repair.voucherId,memo:reason,classificationRepair:true}),writes={[`pettyCashVouchers/${repair.voucherId}/classificationRepair`]:{movementId:repair.movementId,targetAccount:repair.targetAccount,targetLabel:repair.targetLabel,repairedAt:now,repairedBy:actor.uid,reason,schemaVersion:1},[`operationalAudit/${now}_${repair.movementId}`]:operationalAuditRecord("repair_petty_expense_classification","pettyVoucher",repair.voucherId,actor,{movementId:repair.movementId,amount:repair.amount,targetAccount:repair.targetAccount,targetLabel:repair.targetLabel,reason,cashChanged:false,custodyChanged:false})},result=await commitFinancial(db,repair.movementId,movement,actor,writes);if(result.duplicate)duplicates++;else posted++;}
  return{repairCount:repairs.length,posted,duplicates,blockedCount:blocked.length,blocked};
});
function cashPaymentOccurredAt(row) {
  const date = financeText(row && row.date, 10);
  return (/^\d{4}-\d{2}-\d{2}$/.test(date) && Date.parse(`${date}T00:00:00+08:00`)) || Number(row && (row.approvedAt || row.createdAt)) || Date.now();
}
function cashVoucherReversalOccurredAt(row) {
  const date = financeText(row && row.reversalAccountingDate, 10);
  return (/^\d{4}-\d{2}-\d{2}$/.test(date) && Date.parse(`${date}T00:00:00+08:00`)) || Number(row && row.voidedAt) || Date.now();
}
function pettyDebitLines(row, posting, value, booksChart) {
  const type=financeText(row && row.transactionType,40);
  if(type==="loan_repayment"){
    const interest=Financial.money(row && row.interestAmount || 0),principal=Financial.money(value-interest),interestCode=financeText(row && row.interestAccountCode,4),principalCode=financeText(row && row.debitAccountCode,4),principalRow=booksChart&&booksChart[principalCode],interestRow=interestCode&&booksChart[interestCode];
    if(principal<0||(!principal&&!interest)||!principalRow||principalRow.active===false||principalRow.type!=="Liability"||!/23\d{2}/.test(principalCode))throw new HttpsError("failed-precondition","Loan principal account is invalid or inactive.");
    if(interest>0&&(!interestRow||interestRow.active===false||interestRow.type!=="Expense"))throw new HttpsError("failed-precondition","Loan interest account is invalid or inactive.");
    return [Financial.line(`coa:${principalCode}`,principal,0,`Loan principal repayment · ${principalRow.name}`)].concat(interest>0?[Financial.line(`coa:${interestCode}`,interest,0,`Loan interest · ${interestRow.name}`)]:[]);
  }
  if(type==="staff_advance"){const staffAdvance=booksChart&&booksChart['1120'];if(!staffAdvance||staffAdvance.active===false||staffAdvance.type!=="Asset")throw new HttpsError("failed-precondition","Staff Advances account 1120 is missing or inactive.");return [Financial.line("coa:1120",value,0,posting.label)];}
  return [Financial.line(posting.account,value,0,posting.label)];
}
async function postControlledPettyVoucher(db,id,before,after,actor) {
  const isVoid=after&&after.voided===true&&(before||{}).voided!==true;
  if(!isVoid&&after&&advanceFundingAccount(after).kind==="undeposited")return withCustodyPool(db,`petty_${id}`,()=>postControlledPettyVoucherUnlocked(db,id,before,after,actor));
  return postControlledPettyVoucherUnlocked(db,id,before,after,actor);
}
async function postControlledPettyVoucherUnlocked(db,id,before,after,actor,extraWrites = {}) {
  const value=Financial.money(after.amount),type=financeText(after.transactionType,40),isRefund=type==="customer_refund",funding=advanceFundingAccount(after),posting=revolvingFundPosting(after),booksChart=(type==="loan_repayment"||type==="staff_advance"?await ensureBooksChart(db):null),now=Date.now(),isVoid=after.voided===true&&before.voided!==true;
  if(!(value>0)||(!isVoid&&after.status!=="approved")||(isVoid&&after.status!=="reversed"))return false;
  const movementId=isVoid?`petty_void_${id}`:`petty_${id}`;
  if((await db.ref(`/financialMovements/${movementId}`).get()).exists())return true;
  let writes=Object.assign({},extraWrites),custodyOut={writes:{},allocations:{},shortfall:0},lines=[],payable=null,reversesMovementId="";
  if(!isVoid&&funding.kind==="undeposited"){custodyOut=await poolCustodyOutflow(db,value);if(custodyOut.shortfall>0.009)throw new HttpsError("failed-precondition",`Cash payment exceeds available Undeposited Collection by ${custodyOut.shortfall.toFixed(2)}.`);Object.assign(writes,custodyOut.writes);}
  if(isRefund){payable=(await db.ref(`/payables/${financeKey(after.payableId,"Customer refund payable ID")}`).get()).val();if(!payable||payable.type!=="customer_change_refund")throw new HttpsError("failed-precondition","The linked customer refund payable is missing.");const current=Financial.money(payable.remainingAmount!=null?payable.remainingAmount:payable.amount),next=Financial.money(isVoid?current+value:current-value);if(!isVoid&&payable.status!=="open")throw new HttpsError("failed-precondition","The linked customer refund payable is no longer open.");if(!isVoid&&value>current+0.009)throw new HttpsError("failed-precondition","The refund payment exceeds the payable's remaining balance.");if(isVoid&&next>Financial.money(payable.amount)+0.009)throw new HttpsError("failed-precondition","Reversing this refund would exceed the original payable.");const liability=payable.liabilityAccount||`liability:customer_change_refund:${after.payableId}`,asset=funding.account;lines=isVoid?[Financial.line(asset,value,0,"Reverse customer refund"),Financial.line(liability,0,value,"Restore customer refund payable")]:[Financial.line(liability,value,0,"Customer change / refund paid"),Financial.line(asset,0,value,"Customer change / refund paid")];writes[`payables/${after.payableId}/status`]=isVoid?(next>0?"open":"paid"):(next>0?"open":"paid");writes[`payables/${after.payableId}/remainingAmount`]=next;writes[`payables/${after.payableId}/paidAmount`]=Financial.money(Number(payable.paidAmount||0)+(isVoid?-value:value));writes[`payables/${after.payableId}/settlements/${id}/status`]=isVoid?"reversed":"posted";writes[`payables/${after.payableId}/settlements/${id}/amount`]=value;writes[`payables/${after.payableId}/settlements/${id}/movementId`]=movementId;writes[`payables/${after.payableId}/settlements/${id}/accountId`]=funding.id;writes[`payablePayments/${id}`]={payableId:after.payableId,amount:value,date:after.date,reference:after.voucherNo,movementId,status:isVoid?"reversed":"posted",ts:now,createdBy:actor.uid};if(payable.discrepancyId){writes[`discrepancies/${payable.discrepancyId}/refundPaidAmount`]=Financial.money(Number(payable.paidAmount||0)+(isVoid?-value:value));writes[`discrepancies/${payable.discrepancyId}/refundRemainingAmount`]=next;writes[`discrepancies/${payable.discrepancyId}/financialStatus`]=next>0?"partially_refunded":"refunded";}}
  else if (isVoid) {
    const correctedLoan = type === "loan_repayment" && before.effectivePosting;
    const originalId = `petty_${id}`;
    let original;
    if (correctedLoan) {
      const effective = await voucherEffectivePosting(db, id, before);
      original = effective.movement;
      assertLoanVoucherPosting(id, before, original, voucherPostedPayment(original, funding));
      reversesMovementId = effective.movementId;
    } else {
      original = (await db.ref(`/financialMovements/${originalId}`).get()).val();
      if (!original || !Array.isArray(original.lines)) throw new HttpsError("failed-precondition", "The original controlled cash payment movement is missing.");
    }
    lines = Financial.reverseMovement(original, posting.movementType + "_void", "Void controlled cash payment").lines;
  } else {
    lines = pettyDebitLines(after,posting,value,booksChart).concat([Financial.line(funding.account,0,value,"Paid from selected funding account")]);
  }
  const reversalOccurredAt=cashVoucherReversalOccurredAt(after);
  if(isVoid&&funding.kind==="undeposited")Object.assign(writes,poolCustodyInflowRecord(movementId,value,isRefund?"Customer refund reversed":"Controlled cash payment reversed",reversalOccurredAt,movementId));
  const movement=Financial.movement(isVoid?(isRefund?"customer_change_refund_reversed":posting.movementType+"_void"):(isRefund?"customer_change_refunded":posting.movementType),"pettyVoucher",id,lines,{occurredAt:isVoid?reversalOccurredAt:cashPaymentOccurredAt(after),actorName:after.approvedBy||actor.role,voucherNo:financeText(after.voucherNo,60),payee:financeText(after.recipient||after.requesterName,160),purpose:financeText(after.purpose,300),fundingAccountId:funding.id||"undeposited",custodyAllocations:custodyOut.allocations});
  if (reversesMovementId) movement.reversesMovementId = reversesMovementId;
  if(funding.kind!=="undeposited")writes[`cfLedger/fm_${movementId}`]=cashLedgerRecord({date:isVoid?financeDateFromTimestamp(reversalOccurredAt):financeText(after.date,10),accountId:funding.id,dir:isVoid?"in":"out",category:isRefund?"Customer refund payable":posting.label,amount:value,party:financeText(after.recipient||after.requesterName,160),ref:financeText(after.voucherNo,60)},movementId,movement,actor);
  await commitFinancial(db,movementId,movement,actor,Object.assign({},writes,funding.kind==="undeposited"?{[`pettyCashVouchers/${id}/cashCustodyStatus`]:isVoid?"restored":"allocated",[`pettyCashVouchers/${id}/cashCustodyAllocations`]:custodyOut.allocations||{}}:{}));return true;
}

exports.onPettyVoucherFinancial = onValueWritten(
  {ref: "/pettyCashVouchers/{voucherId}", region: ORDER_REGION, retry: true},
  async (event) => pettyVoucherFinancialLocked(event),
);
// A cash payment approved from Undeposited Collection takes the custody pool claim (step 0.5);
// a void only creates a returned-cash row and needs none.
async function pettyVoucherFinancialLocked(event) {const before = event.data.before.val() || {}, after = event.data.after.val(); if (after && after.status === "approved" && before.status !== "approved" && advanceFundingAccount(after).kind === "undeposited") return withCustodyPool(getDatabase(), `petty_${event.params.voucherId}`, () => pettyVoucherFinancialEvent(event)); return pettyVoucherFinancialEvent(event);}
async function pettyVoucherFinancialEvent(event) {
  const before = event.data.before.val() || {}, after = event.data.after.val(); if (!after) return;
  const db = getDatabase(), id = event.params.voucherId, value = Financial.money(after.amount), actor = {uid: "server", role: "server"}, isAdvance=after.transactionType==="purchase_advance", posting=revolvingFundPosting(after), funding=advanceFundingAccount(after);
  if (after.status === "approved" && before.status !== "approved" && value > 0 && !after.conversionMovementId) {
    let custodyOut={writes:{},fromCustody:0,shortfall:0,allocations:{}};
    if(funding.kind==="undeposited"){
      custodyOut = await poolCustodyOutflow(db, value);
      if(custodyOut.shortfall>0.009){const blockedAt=Date.now();await db.ref().update({[`pettyCashVouchers/${id}/cashCustodyStatus`]:"blocked_insufficient_custody",[`pettyCashVouchers/${id}/cashCustodyShortfall`]:custodyOut.shortfall,[`pettyCashVouchers/${id}/cashCustodyCheckedAt`]:blockedAt,[`operationalAudit/${blockedAt}_${id}_custody_blocked`]:operationalAuditRecord("block_cash_payment_without_custody","pettyVoucher",id,actor,{amount:value,available:custodyOut.fromCustody,shortfall:custodyOut.shortfall})});return;}
    }
    const movementId=`petty_${id}`,movement = Financial.movement(isAdvance?"revolving_fund_purchase_advance":posting.movementType, "pettyVoucher", id, [Financial.line(isAdvance?`asset:purchase_cash_advance:${id}`:posting.account, value, 0, isAdvance?(after.recipient||"Supplier payment pending allocation"):posting.label), Financial.line(funding.account, 0, value, funding.kind==="undeposited"?"Paid from Undeposited Collection":(funding.kind==="cash_on_hand"?"Paid from Cash on Hand":"Paid from selected cash account"))], {occurredAt:cashPaymentOccurredAt(after),approvedAt:Number(after.approvedAt||Date.now()),actorName:after.approvedBy||"Manager",voucherNo:financeText(after.voucherNo,60),category:financeText(after.category,80),payee:financeText(after.recipient||after.requesterName,160),purpose:financeText(after.purpose,300),custodyAllocations:custodyOut.allocations,fundingAccountId:funding.id||"undeposited"}),writes=Object.assign({},custodyOut.writes,funding.kind==="undeposited"?{[`pettyCashVouchers/${id}/cashCustodyStatus`]:"allocated",[`pettyCashVouchers/${id}/cashCustodyAllocations`]:custodyOut.allocations,[`pettyCashVouchers/${id}/cashCustodyCheckedAt`]:Date.now()}:{[`pettyCashVouchers/${id}/cashCustodyStatus`]:"not_applicable",[`pettyCashVouchers/${id}/cashCustodyCheckedAt`]:Date.now()});
    if(funding.kind!=="undeposited")writes[`cfLedger/fm_${movementId}`]=cashLedgerRecord({date:financeDateFromTimestamp(movement.occurredAt),accountId:funding.id,dir:"out",category:posting.label,amount:value,party:financeText(after.recipient||after.requesterName,160),ref:financeText(after.voucherNo,60)},movementId,movement,actor);
    await commitFinancial(db, movementId, movement, actor, writes);
  }
  if (after.voided === true && before.voided !== true && after.status === "approved" && value > 0) {
    const movementId=`petty_void_${id}`, occurredAt=cashVoucherReversalOccurredAt(after), writes = funding.kind==="undeposited"?poolCustodyInflowRecord(movementId, value, isAdvance?"Supplier payment voided":"Expense voided", occurredAt, movementId):{};
    // A void reverses what Finance Books already holds. Checked before anything else so a retry of an
    // already-posted void stays idempotent. An advance whose original payment is missing would post a
    // credit to 1115 with nothing behind it — the Oct 2026 negative Supplier Advances balance — so it
    // is refused, and a posted void is linked to the original so that payment can never be proved or
    // applied again. Linking is limited to supplier advances: their proof of posting depends on it.
    if((await db.ref(`/financialMovements/${movementId}`).get()).exists())return;
    if(isAdvance){await requireSupplierAdvancePosting(db,id,{voucher:after});writes[`financialMovements/petty_${id}/reversedByMovementId`]=movementId;writes[`financialMovements/petty_${id}/voidedAt`]=Date.now();}
    const movement = Financial.movement(isAdvance?"revolving_fund_purchase_advance_void":posting.movementType+"_void", "pettyVoucher", id, [Financial.line(funding.account, value, 0, funding.kind==="undeposited"?"Returned to Undeposited Collection":"Returned to selected cash account"), Financial.line(isAdvance?`asset:purchase_cash_advance:${id}`:posting.account, 0, value, isAdvance?"Reverse supplier payment":"Reverse "+posting.label)], {occurredAt,actorName:"Manager",voucherNo:financeText(after.voucherNo,60),category:financeText(after.category,80),payee:financeText(after.recipient||after.requesterName,160),purpose:financeText(after.purpose,300),fundingAccountId:funding.id||"undeposited"});
    if(funding.kind!=="undeposited")writes[`cfLedger/fm_${movementId}`]=cashLedgerRecord({date:financeDateFromTimestamp(occurredAt),accountId:funding.id,dir:"in",category:isAdvance?"Supplier payment voided":"Cash voucher void",amount:value,party:financeText(after.recipient||after.requesterName,160),ref:financeText(after.voucherNo,60)},movementId,movement,actor);
    await commitFinancial(db, movementId, movement, actor, writes);
  }
}
exports.onPettyReplenishmentFinancial = onValueWritten(
  {ref: "/pettyCashReplenishments/{replenishmentId}", region: ORDER_REGION, retry: true},
  async (event) => {if (!event.data.after.exists() || event.data.before.exists()) return; const row = event.data.after.val() || {}, value = Financial.money(row.amount); if (!(value > 0)) return; const id = event.params.replenishmentId, source = row.source === "register" ? "asset:register_cash" : "equity:owner_capital", movement = Financial.movement("petty_cash_replenishment", "pettyReplenishment", id, [Financial.line("asset:petty_cash", value, 0, "Revolving Fund replenished"), Financial.line(source, 0, value, row.source || "owner")], {occurredAt: Number(row.ts || Date.now()), actorName: row.by || "Admin"}); await commitFinancial(getDatabase(), `petty_replenish_${id}`, movement, {uid: "server", role: "server"});},
);
async function backfillPettyVoucher(db, id, row) {if (row && row.status === "approved" && !row.conversionMovementId && advanceFundingAccount(row).kind === "undeposited") return withCustodyPool(db, `petty_${id}`, () => backfillPettyVoucherUnlocked(db, id, row)); return backfillPettyVoucherUnlocked(db, id, row);}
async function backfillPettyVoucherUnlocked(db, id, row) {const value = Financial.money(row && row.amount), actor = {uid: "server", role: "server"}, isAdvance=row&&row.transactionType==="purchase_advance", posting=revolvingFundPosting(row), funding=advanceFundingAccount(row); if (!row || row.status !== "approved" || !(value > 0) || row.conversionMovementId) return; let custodyOut={writes:{},fromCustody:0,shortfall:0,allocations:{}};if(funding.kind==="undeposited"){custodyOut=await poolCustodyOutflow(db,value);if(custodyOut.shortfall>0.009)throw new HttpsError("failed-precondition",`Cash payment ${References.text(row.voucherNo)||"(number pending)"} cannot be posted because ${custodyOut.shortfall.toFixed(2)} is no longer available in Undeposited Collection.`);}const detail={occurredAt:cashPaymentOccurredAt(row),approvedAt:Number(row.approvedAt||0),actorName:row.approvedBy||"Manager",voucherNo:financeText(row.voucherNo,60),category:financeText(row.category,80),payee:financeText(row.recipient||row.requesterName,160),purpose:financeText(row.purpose,300),custodyAllocations:custodyOut.allocations,fundingAccountId:funding.id||"undeposited"},expense = Financial.movement(isAdvance?"revolving_fund_purchase_advance":posting.movementType, "pettyVoucher", id, [Financial.line(isAdvance?`asset:purchase_cash_advance:${id}`:posting.account, value, 0, isAdvance?(row.recipient||"Supplier payment pending allocation"):posting.label), Financial.line(funding.account, 0, value, funding.kind==="undeposited"?"Paid from Undeposited Collection":(funding.kind==="cash_on_hand"?"Paid from Cash on Hand":"Paid from selected cash account"))], detail); await commitFinancial(db, `petty_${id}`, expense, actor, Object.assign({},custodyOut.writes,funding.kind==="undeposited"?{[`pettyCashVouchers/${id}/cashCustodyStatus`]:"allocated",[`pettyCashVouchers/${id}/cashCustodyAllocations`]:custodyOut.allocations,[`pettyCashVouchers/${id}/cashCustodyCheckedAt`]:Date.now()}:{[`pettyCashVouchers/${id}/cashCustodyStatus`]:"not_applicable",[`pettyCashVouchers/${id}/cashCustodyCheckedAt`]:Date.now()})); if (row.voided === true) {const inflow=funding.kind==="undeposited"?poolCustodyInflowRecord(`petty_void_${id}`,value,isAdvance?"Supplier payment voided":"Expense voided",Number(row.voidedAt||Date.now()),`petty_void_${id}`):{};const reversal = Financial.movement(isAdvance?"revolving_fund_purchase_advance_void":posting.movementType+"_void", "pettyVoucher", id, [Financial.line(funding.account, value, 0, funding.kind==="undeposited"?"Returned to Undeposited Collection":"Returned to selected cash account"), Financial.line(isAdvance?`asset:purchase_cash_advance:${id}`:posting.account, 0, value, isAdvance?"Reverse supplier payment":"Reverse "+posting.label)], {occurredAt:Number(row.voidedAt||Date.now()),actorName:"Manager",voucherNo:detail.voucherNo,category:detail.category,payee:detail.payee,purpose:detail.purpose}); await commitFinancial(db, `petty_void_${id}`, reversal, actor, inflow);}}
async function backfillPettyReplenishment(db, id, row) {const value = Financial.money(row && row.amount); if (!(value > 0)) return; const source = row.source === "register" ? "asset:register_cash" : "equity:owner_capital", movement = Financial.movement("petty_cash_replenishment", "pettyReplenishment", id, [Financial.line("asset:petty_cash", value, 0, "Revolving Fund replenished"), Financial.line(source, 0, value, row.source || "owner")], {occurredAt: Number(row.ts || Date.now()), actorName: row.by || "Admin"}); await commitFinancial(db, `petty_replenish_${id}`, movement, {uid: "server", role: "server"});}
async function backfillShiftVariance(db, id, shift) {if (!shift || shift.status !== "closed") return; const closeVariance = shiftCloseVariance(shift), value = Financial.money(Math.abs(closeVariance)); if (!(value > 0)) return; const short = closeVariance < 0, lines = short ? [Financial.line("expense:cash_shortage", value, 0, "Cash shortage"), Financial.line("asset:register_cash", 0, value, "Cash shortage")] : [Financial.line("asset:register_cash", value, 0, "Cash overage"), Financial.line("revenue:cash_overage", 0, value, "Cash overage")]; const movement = Financial.movement("shift_cash_variance", "shift", id, lines, {occurredAt: Number(shift.closeAt || Date.now()), actorName: shift.staff || "Register"}); await commitFinancial(db, `shift_variance_${id}`, movement, {uid: "server", role: "server"});}
async function backfillOpeningBalance(db, movementId, sourceType, sourceId, assetAccount, rawAmount, occurredAt, label) {
  const value = Financial.money(rawAmount); if (!value) return {skipped: true}; const absolute = Math.abs(value), lines = value > 0 ? [Financial.line(assetAccount, absolute, 0, label), Financial.line("equity:opening_balance", 0, absolute, label)] : [Financial.line("equity:opening_balance", absolute, 0, label), Financial.line(assetAccount, 0, absolute, label)];
  return commitFinancial(db, movementId, Financial.movement("opening_balance", sourceType, sourceId, lines, {occurredAt: Number(occurredAt || Date.now()), actorName: "3C migration"}), {uid: "server", role: "server"});
}
async function backfillFinancialDocument(db, id, row, isReceivable, accounts) {
  if (!row) return []; const value = Financial.money(row.amount); if (!(value > 0)) return []; const path = isReceivable ? "receivables" : "payables", source = isReceivable ? "receivable" : "payable", type = financeText(row.type || "legacy", 60), party = financeText(row.party || "Legacy balance", 120), occurredAt = Number(row.ts || Date.parse(`${row.date || ""}T00:00:00+08:00`) || Date.now()), movementId = financeText(row.movementId, 160) || `legacy_${isReceivable ? "ar" : "ap"}_${id}`;
  const recognitionLines = isReceivable ? [Financial.line(`asset:receivable:${id}`, value, 0, party), Financial.line(`revenue:${type}`, 0, value, party)] : [Financial.line(`expense_or_inventory:${type}`, value, 0, party), Financial.line(`liability:payable:${id}`, 0, value, party)];
  const results = [await commitFinancial(db, movementId, Financial.movement(`${source}_created`, source, id, recognitionLines, {occurredAt, actorName: "3C migration"}), {uid: "server", role: "server"})];
  const settled = isReceivable ? row.status === "collected" : row.status === "paid"; if (!settled || !row.accountId || !accounts[row.accountId]) return results; const settlementId = financeText(row.settlementMovementId, 160) || `legacy_${isReceivable ? "ar_collect" : "ap_pay"}_${id}`, asset = `asset:cash_account:${row.accountId}`, settlementLines = isReceivable ? [Financial.line(asset, value, 0, "Legacy AR collection"), Financial.line(`asset:receivable:${id}`, 0, value, "Legacy AR collection")] : [Financial.line(`liability:payable:${id}`, value, 0, "Legacy AP payment"), Financial.line(asset, 0, value, "Legacy AP payment")];
  results.push(await commitFinancial(db, settlementId, Financial.movement(isReceivable ? "receivable_collected" : "payable_paid", path, id, settlementLines, {occurredAt: Number(row.collectedAt || row.paidAt || occurredAt), actorName: "3C migration"}), {uid: "server", role: "server"})); return results;
}

// Fixed assets register: acquire, manual straight-line depreciation run, and disposal.
// Posts double-entry movements (bridge maps fixed_asset->1500/1510, accum dep->1590,
// depreciation->6090) and maintains /fixedAssets. Depreciation is idempotent per period.
let manageFixedAssetCommand; // the same handler, callable by savePurchase
exports.manageFixedAsset = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  manageFixedAssetCommand = async (request) => {
    const db = getDatabase(); const data = request.data || {}; const action = financeText(data.action, 40);
    const actor = await requirePortalPermission(db, request, ["cashflow", "purchases"]);
    const commandId = financeKey(data.commandId, "Command ID"); const now = Date.now();
    const M = (v) => Financial.money(v);
    if(action==="register_purchase"){
      const invoiceId=financeKey(data.invoiceId,"Purchase invoice ID"),invoice=(await db.ref(`/purchaseInvoices/${invoiceId}`).get()).val();if(!invoice)throw new HttpsError("not-found","Purchase invoice was not found.");if(invoice.reversed===true)throw new HttpsError("failed-precondition","A reversed purchase cannot create fixed assets.");if(Array.isArray(invoice.fixedAssetIds)&&invoice.fixedAssetIds.length){const existing=await Promise.all(invoice.fixedAssetIds.map((id)=>db.ref(`/fixedAssets/${financeKey(id,"Asset ID")}`).get()));if(existing.every((snap)=>snap.exists()))return{invoiceId,assetIds:invoice.fixedAssetIds,count:invoice.fixedAssetIds.length,duplicate:true};throw new HttpsError("failed-precondition","The purchase asset registration is incomplete. Repair the missing asset card before retrying.");}
      const acquisitionMovementId=financeText(invoice.paymentMovementId||invoice.fundingMovementId||(invoice.payableId?`purchase_ap_${invoiceId}`:""),160);if(!acquisitionMovementId||!(await db.ref(`/financialMovements/${acquisitionMovementId}`).get()).exists())throw new HttpsError("failed-precondition","Post the purchase funding or supplier obligation before registering its fixed assets.");
      const lines=Array.isArray(invoice.lines)?invoice.lines:[],writes={},assetIds=[];for(let lineIndex=0;lineIndex<lines.length;lineIndex++){const line=lines[lineIndex];if(!line||line.lineType!=="fixed_asset")continue;const qty=Math.round(Number(line.qty)||0);if(qty<1||qty>100||qty!==Number(line.qty))throw new HttpsError("invalid-argument","Fixed-asset quantity must be a whole number from 1 to 100.");const total=M(line.total),unitCost=M(total/qty),salvage=Math.max(0,M(line.salvagePerUnit||0)),life=Math.round(Number(line.usefulLifeMonths)||0),category=line.assetCategory==="furniture"?"furniture":"equipment",method=financeText(line.depreciationMethod||"straight-line",30);if(!(unitCost>0)||life<1||salvage>=unitCost||method!=="straight-line")throw new HttpsError("invalid-argument","Fixed-asset cost, salvage, life, or depreciation method is invalid.");const name=financeText(line.itemName,120),location=financeText(line.location,120),custodian=financeText(line.custodian,120),inServiceDate=financeDate(line.inServiceDate||invoice.date);if(!name||!location||!custodian)throw new HttpsError("invalid-argument","Asset name, location, and custodian are required.");for(let unitIndex=0;unitIndex<qty;unitIndex++){const assetId=financeKey(`fa_${invoiceId}_${lineIndex}_${unitIndex+1}`,"Asset ID");assetIds.push(assetId);writes[`fixedAssets/${assetId}`]={name:qty>1?`${name} #${unitIndex+1}`:name,category,cost:unitCost,salvage,usefulLifeMonths:life,method,acquiredDate:financeDate(invoice.date),inServiceDate,reference:financeText(invoice.ref,120),location,custodian,accumulatedDepreciation:0,status:"active",depreciation:{},movementId:acquisitionMovementId,purchaseInvoiceId:invoiceId,purchaseLineIndex:lineIndex,purchaseUnitIndex:unitIndex+1,fundingType:"purchase_invoice",createdBy:actor.uid,ts:now,schemaVersion:2};}}
      if(!assetIds.length)throw new HttpsError("failed-precondition","This purchase has no fixed-asset lines.");writes[`purchaseInvoices/${invoiceId}/fixedAssetIds`]=assetIds;writes[`purchaseInvoices/${invoiceId}/fixedAssetsRegisteredAt`]=now;writes[`purchaseInvoices/${invoiceId}/fixedAssetsRegisteredBy`]=actor.uid;await db.ref().update(writes);return{invoiceId,assetIds,count:assetIds.length,duplicate:false};
    }
    if (action === "create") {
      throw new HttpsError("failed-precondition", "New fixed assets must be acquired through Purchasing to prevent duplicate financial postings.");
      const assetId = financeKey(data.assetId, "Asset ID"), name = financeText(data.name, 120) || "Asset";
      const reference = financeText(data.ref || (data.funding && data.funding.ref), 120); if (!reference) throw new HttpsError("invalid-argument", "Receipt, invoice, or acquisition reference is required.");
      const category = financeText(data.category || "equipment", 40).toLowerCase();
      const cost = M(data.cost); if (!(cost > 0)) throw new HttpsError("invalid-argument", "Cost must be greater than zero.");
      const salvage = Math.max(0, M(data.salvage || 0)); if (salvage >= cost) throw new HttpsError("invalid-argument", "Salvage must be less than cost.");
      const life = Math.max(1, Math.round(Number(data.usefulLifeMonths) || 0));
      const acquiredDate = financeDate(data.acquiredDate); const occurredAt = Date.parse(`${acquiredDate}T00:00:00+08:00`) || now;
      const funding = data.funding || {}; const writes = {}; let creditLine,fundingMeta={fundingType:financeText(funding.type||"cash",20)};
      if (funding.type === "payable") {
        creditLine = Financial.line(`liability:payable:${assetId}`, 0, cost, name);
        writes[`payables/${assetId}`] = {party: financeText(funding.party || name, 120), type: "fixed asset", amount: cost, date: acquiredDate, due: funding.due ? financeDate(funding.due, true) : "", ref: reference, status: "open", movementId: commandId, ts: now, createdBy: actor.uid, schemaVersion: 1};
      } else if (funding.type === "owner_funded") {
        const ownerName=financeText(funding.ownerName,120),treatment=financeText(funding.treatment,20)==="reimburse"?"reimburse":"capital",reimbursementId=`owner_fa_${assetId}`;
        if(!ownerName)throw new HttpsError("invalid-argument","Owner or partner name is required.");
        creditLine=Financial.line(treatment==="reimburse"?`liability:due_to_owner:${reimbursementId}`:"equity:capital_in",0,cost,`Paid personally by ${ownerName}`);
        if(treatment==="reimburse")writes[`payables/${reimbursementId}`]={party:ownerName,type:"owner reimbursement",amount:cost,date:acquiredDate,due:"",ref:reference,status:"open",movementId:commandId,fixedAssetId:assetId,liabilityAccount:`liability:due_to_owner:${reimbursementId}`,ts:now,createdBy:actor.uid,schemaVersion:1};
        fundingMeta={fundingType:"owner_funded",ownerName,ownerTreatment:treatment,ownerReimbursementId:treatment==="reimburse"?reimbursementId:"",fundingOffsetAccount:treatment==="reimburse"?`liability:due_to_owner:${reimbursementId}`:"equity:capital_in"};
      } else {
        const accounts = (await db.ref("/cfAccounts").get()).val() || {}; const accountId = accountIdFor(accounts, funding.accountId);
        creditLine = Financial.line(`asset:cash_account:${accountId}`, 0, cost, name);
      }
      const movement = Financial.movement("fixed_asset_acquired", "fixedAsset", assetId, [Financial.line(`asset:fixed_asset:${category}`, cost, 0, name), creditLine], {occurredAt, actorName: actor.role, reference});
      writes[`fixedAssets/${assetId}`] = Object.assign({name, category, cost, salvage, usefulLifeMonths: life, method: "straight-line", acquiredDate, reference, accumulatedDepreciation: 0, status: "active", depreciation: {}, movementId: commandId, createdBy: actor.uid, ts: now, schemaVersion: 1},fundingMeta);
      const res = await commitFinancial(db, `fa_acq_${assetId}`, movement, actor, writes);
      return {assetId, duplicate: res.duplicate === true};
    }
    if (action === "depreciate") {
      const period = financeText(data.period, 7); if (!/^\d{4}-\d{2}$/.test(period)) throw new HttpsError("invalid-argument", "Period must be YYYY-MM.");
      const assets = /* download-ok: bounded fixed-asset register, monthly depreciation run */(await db.ref("/fixedAssets").get()).val() || {}; const posted = []; const occurredAt = Date.parse(`${period}-28T00:00:00+08:00`) || now;
      for (const id of Object.keys(assets)) {
        const a = assets[id]; if (!a || a.status !== "active") continue;if(period<String(a.inServiceDate||a.acquiredDate||"").slice(0,7))continue;
        if (a.depreciation && a.depreciation[period] != null) continue;
        const depreciable = M(M(a.cost) - M(a.salvage || 0)), already = M(a.accumulatedDepreciation || 0), remaining = M(depreciable - already);
        if (!(remaining > 0)) continue;
        const monthly = M(depreciable / Math.max(1, a.usefulLifeMonths)), amount = M(Math.min(monthly, remaining));
        if (!(amount > 0)) continue;
        const movement = Financial.movement("depreciation", "fixedAsset", id, [Financial.line("expense:depreciation", amount, 0, `${a.name} ${period}`), Financial.line("asset:accumulated_depreciation", 0, amount, `${a.name} ${period}`)], {occurredAt, actorName: actor.role});
        const writes = {[`fixedAssets/${id}/accumulatedDepreciation`]: M(already + amount), [`fixedAssets/${id}/depreciation/${period}`]: amount};
        if (M(already + amount) >= depreciable - 0.005) writes[`fixedAssets/${id}/status`] = "fully_depreciated";
        await commitFinancial(db, `dep_${id}_${period}`, movement, actor, writes); posted.push({assetId: id, amount});
      }
      return {period, count: posted.length, posted};
    }
    if(action==="reverse_acquisition"){
      const assetId=financeKey(data.assetId,"Asset ID"),a=(await db.ref(`/fixedAssets/${assetId}`).get()).val();if(!a)throw new HttpsError("not-found","Asset not found.");if(a.status==="acquisition_reversed")throw new HttpsError("failed-precondition","Asset acquisition is already reversed.");if(a.fundingType!=="owner_funded")throw new HttpsError("failed-precondition","Only personally funded acquisitions use this reversal.");if(M(a.accumulatedDepreciation||0)>0)throw new HttpsError("failed-precondition","Reverse posted depreciation before reversing this acquisition.");const reason=financeText(data.reason,300);if(!reason)throw new HttpsError("invalid-argument","Reversal reason is required.");const reimbursementId=financeText(a.ownerReimbursementId,160),reimbursement=reimbursementId?(await db.ref(`/payables/${reimbursementId}`).get()).val():null;if(reimbursement&&reimbursement.status==="paid")throw new HttpsError("failed-precondition","The owner/partner was already reimbursed. Reverse that payment first.");const cost=M(a.cost),offset=a.fundingOffsetAccount||(a.ownerTreatment==="reimburse"?`liability:due_to_owner:${reimbursementId}`:"equity:capital_in"),writes={[`fixedAssets/${assetId}/status`]:"acquisition_reversed",[`fixedAssets/${assetId}/reversedAt`]:now,[`fixedAssets/${assetId}/reversalReason`]:reason};if(reimbursementId){writes[`payables/${reimbursementId}/status`]="reversed";writes[`payables/${reimbursementId}/reversedAt`]=now;}const movement=Financial.movement("fixed_asset_acquisition_reversed","fixedAsset",assetId,[Financial.line(offset,cost,0,"Reverse personal funding"),Financial.line(`asset:fixed_asset:${a.category}`,0,cost,"Reverse asset acquisition")],{occurredAt:now,actorName:actor.role,reason});const res=await commitFinancial(db,`fa_acq_reverse_${assetId}`,movement,actor,writes);return{assetId,duplicate:res.duplicate===true};
    }
    if (action === "dispose") {
      const assetId = financeKey(data.assetId, "Asset ID"), a = (await db.ref(`/fixedAssets/${assetId}`).get()).val();
      if (!a) throw new HttpsError("not-found", "Asset not found.");
      if (a.status === "disposed") throw new HttpsError("failed-precondition", "Asset already disposed.");
      const proceeds = Math.max(0, M(data.proceeds || 0)), cost = M(a.cost), accum = M(a.accumulatedDepreciation || 0), nbv = M(cost - accum);
      const lines = [Financial.line("asset:accumulated_depreciation", accum, 0, "Remove accumulated depreciation")];
      if (proceeds > 0) { const accounts = (await db.ref("/cfAccounts").get()).val() || {}; const accountId = accountIdFor(accounts, data.accountId); lines.push(Financial.line(`asset:cash_account:${accountId}`, proceeds, 0, "Disposal proceeds")); }
      lines.push(Financial.line(`asset:fixed_asset:${a.category}`, 0, cost, "Remove asset cost"));
      const gainLoss = M(proceeds - nbv);
      if (gainLoss > 0) lines.push(Financial.line("revenue:asset_disposal_gain", 0, gainLoss, "Gain on disposal"));
      else if (gainLoss < 0) lines.push(Financial.line("expense:asset_disposal_loss", M(-gainLoss), 0, "Loss on disposal"));
      const occurredAt = Date.parse(`${financeDate(data.date)}T00:00:00+08:00`) || now;
      const reference=financeText(data.ref,120),movement = Financial.movement("fixed_asset_disposed", "fixedAsset", assetId, lines, {occurredAt, actorName: actor.role, reference});
      await commitFinancial(db, `fa_disp_${assetId}`, movement, actor, {[`fixedAssets/${assetId}/status`]: "disposed", [`fixedAssets/${assetId}/disposedAt`]: now, [`fixedAssets/${assetId}/disposalReference`]:reference, [`fixedAssets/${assetId}/proceeds`]: proceeds, [`fixedAssets/${assetId}/gainLoss`]: gainLoss});
      return {assetId, gainLoss};
    }
    throw new HttpsError("invalid-argument", "Unknown fixed-asset action.");
  },
);
