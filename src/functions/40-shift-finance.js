async function postShiftCashEntries(db, shiftId, entries, kind, knownShift) {
  const actor = {uid: "server", role: "server"}, shift=knownShift||(await db.ref(`/shifts/${shiftId}`).get()).val()||{}, shiftReference=durableShiftReference(shift,shiftId);
  for (let index = 0; index < (entries || []).length; index++) { const entry = entries[index] || {}, value = Financial.money(entry.amount); if (!(value > 0)) continue; const token = `${Number(entry.ts || 0)}_${index}`, movementId = `${kind}_${shiftId}_${token}`, isIn = kind === "shift_payin"; if (!isIn && (entry.type === "revolving_fund_replenishment" || /^petty cash replenish/i.test(String(entry.reason || "")))) continue; const isPurchaseAdvance = !isIn && entry.type === "purchase_advance" && entry.id; const lines = isIn ? [Financial.line("asset:register_cash", value, 0, entry.reason || "Cash in"), Financial.line(`offset:cash_in:${financeText(entry.reason || "other", 60)}`, 0, value, entry.reason || "Cash in")] : isPurchaseAdvance ? [Financial.line(`asset:purchase_cash_advance:${financeKey(entry.id, "Purchase advance ID")}`, value, 0, entry.reason || "Purchase cash advance"), Financial.line("asset:register_cash", 0, value, entry.reason || "Purchase cash advance")] : [Financial.line(`expense:cash_out:${financeText(entry.reason || "other", 60)}`, value, 0, entry.reason || "Cash out"), Financial.line("asset:register_cash", 0, value, entry.reason || "Cash out")]; const movement = Financial.movement(isPurchaseAdvance ? "purchase_cash_advance" : kind, "shift", shiftId, lines, {occurredAt: Number(entry.ts || Date.now()), actorName: entry.by || "Register", shiftReference, reference:financeText(entry.reference,120)||shiftReference, advanceId: entry.id || "", recipient: financeText(entry.recipient || "", 120)}); await commitFinancial(db, movementId, movement, actor); }
}
exports.onShiftPayInsFinancial = onValueWritten({ref: "/shifts/{shiftId}/payIns", region: ORDER_REGION, retry: true}, async (event) => {if (!event.data.after.exists()) return; await postShiftCashEntries(getDatabase(), event.params.shiftId, event.data.after.val() || [], "shift_payin");});
exports.onShiftPayOutsFinancial = onValueWritten({ref: "/shifts/{shiftId}/payOuts", region: ORDER_REGION, retry: true}, async (event) => {
  /* Undeposited Collection pool model: the register drawer never funds payments — cash out is drawn from Undeposited Collection via approved vouchers. Historical drawer pay-outs already posted (idempotent) and are unaffected.
     The only work left is the supplier-advance shift index (see supplierAdvanceShiftPayOuts). */
  const has = hasPurchaseAdvancePayOut(event.data.after.exists() ? event.data.after.val() : null);
  await getDatabase().ref(`/supplierAdvanceShifts/${event.params.shiftId}`).set(has ? true : null);
});
exports.onShiftOpenFinancial = onValueWritten({ref: "/shifts/{shiftId}", region: ORDER_REGION, retry: true}, async (event) => { /* Undeposited Collection pool model: the opening float stays in the drawer between shifts — no financial entry, no custody draw. */ return; });
function shiftReferencePerson(value) { const text = financeText(value, 120).replace(/[^A-Za-z0-9 ]/g, " ").trim(); if (!text) return ""; const words = text.split(/\s+/).filter(Boolean), initials = words.length > 1 ? words.map((word) => word.slice(0, 1)).join("") : words[0]; return initials.toUpperCase().slice(0, 4); }
function shiftReferenceToken(id) { const token = financeKey(id, "Shift ID").replace(/[^A-Za-z0-9]/g, "").toUpperCase(); return token.slice(-4).padStart(4, "0"); }
// Shift references are permanent: they anchor cashCustody, the Z-report snapshot and every
// Finance Books movement label back to one shift, and ensureShiftReferenceRecord refuses to
// relink one. New shifts are issued `SH-<initials>-<token>` when the shift opens, so the
// -LEGACY- form now marks only shifts that predate this format and must keep their reference.
function durableShiftReference(shift,id) {
  const existing = financeText(shift && shift.shiftReference, 80);
  if (existing) return existing;
  return `SH-${shiftReferencePerson(shift && shift.staff) || "REG"}-${shiftReferenceToken(id)}`;
}
async function ensureShiftReferenceRecord(db,id,shift) { const shiftReference=durableShiftReference(shift,id),refKey=financeKey(shiftReference,"Shift reference"),indexRef=db.ref(`/shiftReferenceIndex/${refKey}`),claim=await indexRef.transaction((current)=>{if(current&&current.shiftId!==id)return;return current||{shiftId:id,shiftReference,openedAt:Number(shift.openAt||0),closedAt:Number(shift.closeAt||0)||null};},undefined,false);if(!claim.committed)throw new HttpsError("already-exists",`Shift reference ${shiftReference} is already linked to another shift.`);const custody=(await db.ref(`/cashCustody/${id}`).get()).val()||null,writes={[`shifts/${id}/shiftReference`]:shiftReference,[`shifts/${id}/zReport/shiftReference`]:shiftReference};if(custody)Object.assign(writes,{[`cashCustody/${id}/shiftReference`]:shiftReference,[`cashCustody/${id}/reference`]:shiftReference});await db.ref().update(writes);return shiftReference; }
exports.ensureShiftReference = onCall({region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"}, async (request) => {const db=getDatabase(),actor=await requirePortalPermission(db,request,["registerOps"]),id=financeKey((request.data||{}).shiftId,"Shift ID"),shift=(await db.ref(`/shifts/${id}`).get()).val();if(!shift)throw new HttpsError("not-found","Shift not found.");const shiftReference=await ensureShiftReferenceRecord(db,id,shift);return{shiftId:id,shiftReference,updatedBy:actor.uid};});
// Tips the cashier declared in the POS (change kept as a tip) are counted in the Z report's
// expected cash and leave the drawer with the closed-shift turnover. Owner rule (Sep 2026):
// tips declared in the Z report belong to the business. Recognize them once per shift, at the
// shift's closing time, as Other Income; the drawer debit makes Cash in Register agree with
// the physical count that funded the custody handover.
function shiftDeclaredTips(shift) {
  shift = shift || {};
  const z = shift.zReport || {};
  return Financial.money(Math.max(0, Number(shift.tips != null ? shift.tips : z.tips) || 0));
}
function shiftTipsMovement(shift, shiftId, shiftReference, extra) {
  const tips = shiftDeclaredTips(shift);
  if (!(tips > 0)) return null;
  const label = `${shiftReference || shiftId} · customer tips declared in Z report`;
  return Financial.movement("shift_tips_declared", "shift", shiftId, [Financial.line("asset:register_cash", tips, 0, label), Financial.line("revenue:pos_tips", 0, tips, label)], Object.assign({occurredAt: Number(shift.closeAt || Date.now()), actorName: shift.staff || "Register", shiftReference: shiftReference || ""}, extra || {}));
}
async function postShiftDeclaredTips(db, shiftId, shift, actor, shiftReference) {
  const movement = shiftTipsMovement(shift, shiftId, shiftReference);
  if (!movement) return {skipped: true};
  return commitFinancial(db, `shift_tips_${shiftId}`, movement, actor);
}
// The difference a shift closed with. A later void changes shift.variance, so the entry posted at close
// (and any backfill of it) always uses this figure and never posts the voided cash a second time.
function shiftCloseVariance(shift) { return Number(shift && (shift.closeVariance != null ? shift.closeVariance : shift.variance)) || 0; }
exports.onShiftCloseFinancial = onValueWritten({ref: "/shifts/{shiftId}/status", region: ORDER_REGION, retry: true}, async (event) => {if (!["closed","handover_pending"].includes(event.data.after.val()) || event.data.before.val() === "closed") return; const db = getDatabase(), id=event.params.shiftId, shift = (await db.ref(`/shifts/${id}`).get()).val() || {}, actor={uid:"server",role:"server"}, occurredAt=Number(shift.closeAt||Date.now()), shiftReference=await ensureShiftReferenceRecord(db,id,shift); const remittable=Financial.money(Math.max(0,Number(shift.cashToSettle)||0)); if (remittable>0) {const label=`${shiftReference} · closed shift cash to settle`,custody=Financial.movement("shift_cash_to_custody","shift",id,[Financial.line("asset:cash_awaiting_deposit",remittable,0,label),Financial.line("asset:register_cash",0,remittable,label)],{occurredAt,actorName:shift.staff||"Register",shiftReference,retainedFloat:Financial.money(shift.actualFloatRetained!=null?shift.actualFloatRetained:shift.retainedFloat)}); await commitFinancial(db,`shift_custody_${id}`,custody,actor,{[`cashCustody/${id}`]:{shiftId:id,shiftReference,...(shift.registerId?{eventName:financeText(shift.eventName,80),registerName:financeText(shift.registerName,80)}:{}),staff:financeText(shift.staff,100),amount:remittable,depositedAmount:0,remaining:remittable,retainedFloat:Financial.money(shift.actualFloatRetained!=null?shift.actualFloatRetained:shift.retainedFloat),floatShortfall:Financial.money(shift.floatShortfall),status:"awaiting_deposit",closedAt:occurredAt,movementId:`shift_custody_${id}`,reference:shiftReference,schemaVersion:4}});} if(shift.status==="handover_pending")return; await postShiftDeclaredTips(db,id,shift,actor,shiftReference); const closeVariance = shiftCloseVariance(shift), value = Financial.money(Math.abs(closeVariance)); if (!(value > 0)) return; const short = closeVariance < 0, label=`${shiftReference} · ${short?"Cash shortage pending manager reconciliation":"Cash overage pending manager reconciliation"}`, lines = short ? [Financial.line("asset:cash_shortage_pending", value, 0, label), Financial.line("asset:register_cash", 0, value, label)] : [Financial.line("asset:register_cash", value, 0, label), Financial.line("liability:cash_overage_pending", 0, value, label)]; const movement = Financial.movement("shift_cash_variance_pending", "shift", id, lines, {occurredAt,actorName:shift.staff||"Register",shiftReference,status:"pending_manager_reconciliation"}); await commitFinancial(db,`shift_variance_${id}`,movement,actor);});
