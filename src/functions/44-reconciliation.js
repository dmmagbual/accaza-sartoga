
exports.ensureFinancialLedger = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 540, memory: "512MiB"},
  async (request) => {
    const db = getDatabase(); const actor = await requirePortalPermission(db, request, ["cashflow", "receivables"]);
    const [ordersSnap, archiveSnap, accountsSnap, ledgerSnap, shiftsSnap, vouchersSnap, replenishmentsSnap, pettySettingsSnap, receivablesSnap, payablesSnap, movementsSnap, payoutsSnap, varianceDefsSnap, taxSettingsSnap] = /* download-ok: manual ledger backfill tool */await Promise.all([db.ref("/orders").get(), db.ref("/archivedOrders").get(), db.ref("/cfAccounts").get(), db.ref("/cfLedger").get(), db.ref("/shifts").get(), db.ref("/pettyCashVouchers").get(), db.ref("/pettyCashReplenishments").get(), db.ref("/pettyCashSettings").get(), db.ref("/receivables").get(), db.ref("/payables").get(), db.ref("/financialMovements").get(), db.ref("/platformPayouts").get(), db.ref("/platformVarAccounts").get(), db.ref("/taxSettings").get()]);
    const accounts = accountsSnap.val() || {}, taxSettings = taxSettingsSnap.val() || {}, legacyLedger = ledgerSnap.val() || {}, all = Object.assign({}, archiveSnap.val() || {}, ordersSnap.val() || {}), originalMovements = movementsSnap.val() || {}; let posted = 0, duplicates = 0, skipped = 0, salesDiscountsReclassified = 0; const serverActor = {uid: "server", role: "server"};
    const ledgerRun = {movements: originalMovements, written: 0};
    return knownFinancialMovements.run(ledgerRun, async () => {
    for (const id of Object.keys(all)) { try {const order = Object.assign({id}, all[id]), saleTax = Financial.effectiveTaxFor(taxSettings, Number(order.completedAt||order.receivedAt||order.timestamp||Date.now())), result = await postOrderFinancial(db, order, accounts, serverActor, taxSettings); if (result.skipped) skipped++; else if (result.duplicate) duplicates++; else posted++;const prepaid=await postPreCompletionCashRefund(db,order,serverActor);if(!prepaid.skipped){if(prepaid.duplicate)duplicates++;else posted++;} const orderStatus=order.status==="Archived"?order.prevStatus:order.status,discountReclass=!order.voided&&["Completed","Received"].includes(orderStatus)&&order.paymentStatus!=="pending"?Financial.platformDiscountReclassification(order,originalMovements[`sale_${id}`]):null;if(discountReclass){const movementId=`sales_discount_reclass_${id}`,now=Date.now(),rr=await commitFinancial(db,movementId,discountReclass,serverActor,{[`operationalAudit/${now}_sales_discount_reclass_${id}`]:{action:"platform_sales_discount_reclassified",sourceType:"order",sourceId:id,movementId,originalMovementId:`sale_${id}`,amount:Financial.money(discountReclass.amount),actorUid:actor.uid,ts:now,schemaVersion:1,accounting:"Reclassify platform-funded discounts from selling expense to contra-revenue; no cash, receivable, inventory, or profit change."}});if(rr.duplicate)duplicates++;else{posted++;salesDiscountsReclassified++;}}const refund = Financial.money(order.refundAmount); if (refund > 0) {const movementId = `refund_${id}_${Math.round(refund * 100)}`, movement = Financial.reversalPosting(order, refund, "refund", accounts, [], saleTax), writes = {}; movement.occurredAt = Number(order.refundedAt || order.timestamp || Date.now()); if (!legacyLedger[`cfrefund_${id}`]) addOrderCashWrites(writes, movement, movementId, order, serverActor); const rr = await commitFinancial(db, movementId, movement, serverActor, writes); rr.duplicate ? duplicates++ : posted++;} if (order.voided) {const remaining = Financial.money(Math.max(0, Financial.money(order.total) - refund)); if (remaining > 0) {const movementId = `void_${id}`, movement = Financial.reversalPosting(order, remaining, "void", accounts, [], saleTax), writes = {}; movement.occurredAt = (order.voidAccountingDate && Date.parse(`${order.voidAccountingDate}T00:00:00+08:00`)) || Number(order.voidedAt || order.timestamp || Date.now()); addOrderCashWrites(writes, movement, movementId, order, serverActor); const vr = await commitFinancial(db, movementId, movement, serverActor, writes); vr.duplicate ? duplicates++ : posted++;}}} catch (error) {logger.error("3C backfill order failed", {id, error: String(error)}); throw new HttpsError("internal", `Backfill stopped at order ${id}. It is safe to retry.`);} }
      let orphanReversed = 0;
      for (const movementId of Object.keys(originalMovements)) {
        const original = originalMovements[movementId] || {}, sourceId = String(original.sourceId || "");
        if (original.type !== "order_sale" || !sourceId || all[sourceId]) continue;
        if (!(original.lines || []).length) continue;
        const reversalId = `orphan_balance_correction_${sourceId}`, reversal = Financial.netMovementCorrection(Object.values(originalMovements), sourceId, "orphan_order_reversal", "Correct orphaned sale balance");
        if (!reversal) continue;
        reversal.actorName = "Automated sales reconciliation"; reversal.controlReason = "Admin order record is authoritative; correct only the remaining source balance";
      const result = await commitFinancial(db, reversalId, reversal, serverActor, {[`operationalAudit/${Date.now()}_orphan_sale_${sourceId}`]: {action: "orphan_sale_reversed", sourceType: "order", sourceId, movementId, reversalId, amount: Financial.money(original.amount), actorUid: actor.uid, ts: Date.now(), schemaVersion: 1}});
      if (result.duplicate) duplicates++; else {posted++; orphanReversed++;}
    }
    const shifts = shiftsSnap.val() || {}; for (const id of Object.keys(shifts)) {await postShiftCashEntries(db, id, shifts[id].payIns || [], "shift_payin", shifts[id]); await postShiftCashEntries(db, id, shifts[id].payOuts || [], "shift_payout", shifts[id]); await backfillShiftVariance(db, id, shifts[id]);}
    const vouchers = vouchersSnap.val() || {}; for (const id of Object.keys(vouchers)) await backfillPettyVoucher(db, id, vouchers[id]);
    const replenishments = replenishmentsSnap.val() || {}; for (const id of Object.keys(replenishments)) await backfillPettyReplenishment(db, id, replenishments[id]);
    for (const id of Object.keys(accounts)) {const account = accounts[id] || {}, occurredAt = Date.parse(`${account.openingDate || ""}T00:00:00+08:00`) || account.ts || Date.now(); await backfillOpeningBalance(db, `opening_cash_${id}`, "cashAccount", id, `asset:cash_account:${id}`, account.opening, occurredAt, `Opening balance — ${financeText(account.name || id, 80)}`);}
    const pettySettings = pettySettingsSnap.val() || {}; await backfillOpeningBalance(db, "opening_petty_cash", "pettyCash", "pettyCash", "asset:petty_cash", pettySettings.openingBalance, pettySettings.updatedAt || Date.now(), "Revolving Fund opening balance");
    const receivables = receivablesSnap.val() || {}; for (const id of Object.keys(receivables)) await backfillFinancialDocument(db, id, receivables[id], true, accounts);
    const payables = payablesSnap.val() || {}; for (const id of Object.keys(payables)) await backfillFinancialDocument(db, id, payables[id], false, accounts);
    const payouts = payoutsSnap.val() || {}, varianceDefs = varianceDefsSnap.val() || {}; let payoutsPosted = 0, payoutDuplicates = 0, settledOrdersLinked = 0; const payoutIssues = [];
    for (const id of Object.keys(payouts).sort()) {
      const payout = Object.assign({id}, payouts[id] || {}), movementId = `payout_${id}`;
      if (!["grabfood", "foodpanda"].includes(String(payout.channel || "").toLowerCase()) || payout.expectedNet == null) {payoutIssues.push({kind:"payout_record_incomplete", payoutId:id});continue;}
      const linkWrites = {};
      if (!payout.reversed) for (const orderId of (Array.isArray(payout.orderIds) ? payout.orderIds : [])) {try {const entry=await findOrder(db,orderId);if ((entry.order.settlementStatus||"unsettled")!=="settled"||entry.order.payoutId!==id){linkWrites[`${entry.node}/${entry.id}/settlementStatus`]="settled";linkWrites[`${entry.node}/${entry.id}/payoutId`]=id;settledOrdersLinked++;}} catch (_) {payoutIssues.push({kind:"payout_order_missing",payoutId:id,orderId});}}
      try {const rebuilt=Financial.platformPayoutPosting(Object.assign({},payout,{reconstructedFromPayoutRecord:true}),varianceDefs), now=Date.now(), auditKey=`operationalAudit/${now}_payout_rebuild_${id}`, result=await commitFinancial(db,movementId,rebuilt,serverActor,Object.assign({},linkWrites,{[auditKey]:{action:"platform_payout_movement_rebuilt",sourceType:"platformPayout",sourceId:id,movementId,channel:payout.channel,expectedNet:Financial.money(payout.expectedNet),actualPayout:Financial.money(payout.actualPayout),orderCount:(payout.orderIds||[]).length,actorUid:actor.uid,ts:now,schemaVersion:1}}));if(result.duplicate){payoutDuplicates++;if(Object.keys(linkWrites).length)await db.ref().update(linkWrites);}else{posted++;payoutsPosted++;}} catch(error){payoutIssues.push({kind:"payout_rebuild_failed",payoutId:id,detail:String(error)});}
    }
    let voidBalancesCorrected=0;
    for (const id of Object.keys(all).sort()) {
      const order=all[id]||{}; if(!order.voided||!["grabfood","foodpanda"].includes(String(order.channel||"").toLowerCase()))continue;
      // netMovementCorrection nets only this order's movements: read exactly those, fresh, through
      // the sourceId index (was a second download of the whole ledger).
      const orderMovements=(await db.ref("/financialMovements").orderByChild("sourceId").equalTo(String(id)).get()).val()||{};
      const correction=Financial.netMovementCorrection(Object.values(orderMovements),id,"void_balance_correction","Bring voided platform order posting chain to zero");if(!correction)continue;
      correction.occurredAt=(order.voidAccountingDate&&Date.parse(`${order.voidAccountingDate}T00:00:00+08:00`))||Number(order.voidedAt||order.timestamp||Date.now());correction.actorName="Automated platform AR reconciliation";correction.controlReason="Admin Sales marks this order void; correct only the remaining source-specific posting balance";
      const movementId=`void_balance_correction_${id}`,now=Date.now();let result;
      // One order whose month is closed must not stop the whole rebuild; it is reported instead.
      try{result=await commitFinancial(db,movementId,correction,serverActor,{[`operationalAudit/${now}_void_balance_${id}`]:{action:"voided_platform_order_balance_corrected",sourceType:"order",sourceId:id,movementId,channel:order.channel,actorUid:actor.uid,ts:now,schemaVersion:1}});}catch(error){payoutIssues.push({kind:"void_balance_not_posted",orderId:id,message:String(error&&error.message||error).slice(0,200)});continue;}
      if(result.duplicate)duplicates++;else{posted++;voidBalancesCorrected++;}
    }
    // The platform AR check needs the ledger as it now stands. If this run wrote no movement,
    // the ledger read at the start is that ledger (as of the start of the run).
    const repairedMovements=ledgerRun.written?(/* download-ok: manual ledger backfill tool */(await db.ref("/financialMovements").get()).val()||{}):originalMovements, adminByChannel={grabfood:0,foodpanda:0}, ledgerByChannel={grabfood:0,foodpanda:0};
    Object.values(all).forEach((o)=>{const channel=String(o&&o.channel||"").toLowerCase();if(!["grabfood","foodpanda"].includes(channel)||o.voided||(o.settlementStatus||"unsettled")==="settled")return;adminByChannel[channel]=Financial.money(adminByChannel[channel]+Financial.money(o.netPlatform!=null?o.netPlatform:Financial.money(o.grossPlatform||o.total)-Financial.money(o.commission)));});
    Object.values(repairedMovements).forEach((m)=>(m&&m.lines||[]).forEach((line)=>{for(const channel of ["grabfood","foodpanda"])if(line.account===`asset:platform_receivable:${channel}`)ledgerByChannel[channel]=Financial.money(ledgerByChannel[channel]+Financial.money(line.debit)-Financial.money(line.credit));}));
    const adminTotal=Financial.money(adminByChannel.grabfood+adminByChannel.foodpanda),ledgerTotal=Financial.money(ledgerByChannel.grabfood+ledgerByChannel.foodpanda),platformAr={adminByChannel,ledgerByChannel,adminTotal,ledgerTotal,difference:Financial.money(ledgerTotal-adminTotal),reconciled:Math.abs(ledgerTotal-adminTotal)<0.01,payoutsChecked:Object.keys(payouts).length,payoutsPosted,payoutDuplicates,settledOrdersLinked,voidBalancesCorrected,issues:payoutIssues.slice(0,200)};
    const scanned = Object.keys(all).length + Object.keys(shifts).length + Object.keys(vouchers).length + Object.keys(replenishments).length + Object.keys(accounts).length + Object.keys(receivables).length + Object.keys(payables).length + Object.keys(payouts).length + 1; await db.ref("/systemMaintenance/financialLedgerInitialized").set({at: Date.now(), by: actor.uid, scanned, posted, duplicates, skipped, orphanReversed, salesDiscountsReclassified, platformAr}); return {scanned, posted, duplicates, skipped, orphanReversed, salesDiscountsReclassified, platformAr};
    });
  },
);

function missingLinkMap(writes) { const out = {}; Object.keys(writes || {}).forEach((path) => { out[path.split("/").pop()] = writes[path]; }); return out; }
exports.manageBooksAccount = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => observeFinancialOperation(request, "manageBooksAccount", async () => {
    const db = getDatabase();
    const actor = await requireBooksChartManager(db, request);
    const data = request.data || {};
    const action = financeText(data.action, 20);
    const chart = await ensureBooksChart(db);
    const [cashAccounts, cashAccountMap] = await Promise.all([db.ref("/cfAccounts").get().then((x) => x.val() || {}), db.ref("/books/config/cashAccountMap").get().then((x) => x.val() || {})]);
    const linkedAccountIds = (code) => BankLedgerLink.accountsForCode(code, cashAccounts, cashAccountMap);
    if (action === "initialize" || action === "list" || !action) {
      const resolvedLinks = BankLedgerLink.resolveCashAccountCodes(cashAccounts, cashAccountMap), missingLinks = {};
      Object.keys(resolvedLinks).forEach((id) => { if (cashAccountMap[id] !== resolvedLinks[id]) missingLinks[`books/config/cashAccountMap/${id}`] = resolvedLinks[id]; });
      if (Object.keys(missingLinks).length) await db.ref().update(missingLinks);
      const meta = await db.ref("/books/monthlyNetMeta").get();
      if (!meta.exists()) await rebuildBooksMonthlyNet(db, (/* download-ok: fallback monthly totals have never been built */await db.ref("/books/journal").get()).val() || {});
      const seeded = await ensureSeededCashAccounts(db, chart, cashAccounts, Object.assign({}, cashAccountMap, missingLinkMap(missingLinks)), actor);
      return {chart: chart, managerEmail: actor.email, cashAccountsCreated: seeded.created, cashAccountsBlocked: seeded.blocked};
    }
    const now = Date.now();
    function cleanAccount(input){const code=financeText(input&&input.code,4);if(!/^\d{4}$/.test(code))throw new HttpsError("invalid-argument","Account code must be exactly four digits.");const name=financeText(input&&input.name,100);const type=financeText(input&&input.type,12);if(!name)throw new HttpsError("invalid-argument","Account name is required.");if(!BOOKS_TYPES.includes(type))throw new HttpsError("invalid-argument","Account type must be one of: "+BOOKS_TYPES.join(", ")+".");return {code:code,name:name,type:type,note:financeText(input&&input.note,160)};}
    if (action === "upsert") {
      const clean = cleanAccount(data);
      const ref = db.ref(`/booksChart/${clean.code}`);
      const old = (await ref.get()).val();
      const linked = linkedAccountIds(clean.code);
      let guard;
      try { guard = BankLedgerLink.chartChangeGuard({action, code: clean.code, existing: old, linkedAccountIds: linked}); }
      catch (error) { if (error instanceof BankLedgerLink.LinkError) throw new HttpsError(error.status, error.message); throw error; }
      const isSystem = !!(old && old.system === true);
      const type = isSystem ? old.type : (guard.forceType || clean.type);
      const record = {code: clean.code, name: clean.name, type: type, note: clean.note, active: data.active === false ? false : (old ? old.active !== false : true), system: isSystem, sensitive: !!(old && old.sensitive === true) || linked.length > 0, createdAt: (old && old.createdAt) || now, createdBy: (old && old.createdBy) || actor.uid, updatedAt: now, updatedBy: actor.uid, updatedByEmail: actor.email, schemaVersion: 1};
      if (old && old.bankAccountId) record.bankAccountId = old.bankAccountId;
      const chartWrites = {[`booksChart/${clean.code}`]: record};
      // A linked bank keeps one name in both places.
      if (guard.syncName && !isSystem && cashAccounts[linked[0]] && cashAccounts[linked[0]].name !== clean.name) {
        const duplicate = Object.keys(cashAccounts).some((key) => key !== linked[0] && String(cashAccounts[key] && cashAccounts[key].name || "").trim().toLowerCase() === clean.name.trim().toLowerCase());
        if (duplicate) throw new HttpsError("already-exists", "Another bank or cash account already uses this name.");
        chartWrites[`cfAccounts/${linked[0]}/name`] = clean.name; chartWrites[`cfAccounts/${linked[0]}/updatedAt`] = now;
      }
      await db.ref().update(chartWrites);
      await db.ref(`/operationalAudit/${now}_booksacct_${old ? "edit" : "add"}_${clean.code}`).set(operationalAuditRecord(old ? "edit_books_account" : "add_books_account", "booksChart", clean.code, actor, {name: record.name, type: record.type, email: actor.email}));
      return {account: record, created: !old};
    }
    if (action === "deactivate" || action === "reactivate") {
      const code = financeText(data && data.code, 4);
      if(!/^\d{4}$/.test(code))throw new HttpsError("invalid-argument","A four-digit account code is required.");
      const ref = db.ref(`/booksChart/${code}`);
      const old = (await ref.get()).val();
      if (!old) throw new HttpsError("not-found", `Books account ${code} was not found.`);
      if (action === "deactivate" && old.system === true) throw new HttpsError("failed-precondition", "System accounts are required by the ledger and can\u2019t be deactivated. Rename it instead if needed.");
      const active = action === "reactivate", linked = linkedAccountIds(code), statusWrites = {[`booksChart/${code}/active`]: active, [`booksChart/${code}/updatedAt`]: now, [`booksChart/${code}/updatedBy`]: actor.uid, [`booksChart/${code}/updatedByEmail`]: actor.email};
      if (linked.length) {
        // A bank account is closed only when its money is gone, so no balance is hidden from payment screens.
        if (!active) {
          const current = await currentCashBalances(db), cents = (current.balances && current.balances.cashAccountCents) || {};
          const open = linked.filter((id) => Math.abs(Number(cents[id] || 0)) >= 1);
          if (open.length) throw new HttpsError("failed-precondition", `Transfer the remaining balance out of ${open.map((id) => cashAccounts[id] && cashAccounts[id].name || id).join(", ")} before deactivating Finance Books ${code}.`);
        }
        linked.forEach((id) => { statusWrites[`cfAccounts/${id}/active`] = active; statusWrites[`cfAccounts/${id}/updatedAt`] = now; });
      }
      await db.ref().update(statusWrites);
      await db.ref(`/operationalAudit/${now}_booksacct_${action}_${code}`).set(operationalAuditRecord(action + "_books_account", "booksChart", code, actor, {email: actor.email}));
      return {account: Object.assign({}, old, {active: active})};
    }
    if (action === "import") {
      const rows = Array.isArray(data.accounts) ? data.accounts.slice(0, 300) : [];
      const results = {added: [], skipped: [], conflicts: []};
      for (const row of rows) {
        let clean;
        try { clean = cleanAccount(row); } catch (e) { results.skipped.push({code: row && row.code, reason: e.message}); continue; }
        if (BankLedgerLink.isBankLedgerCode(clean.code) && !chart[clean.code]) { results.skipped.push({code: clean.code, reason: "Bank and e-wallet codes are added with + Add bank account."}); continue; }
        const existing = (await db.ref(`/booksChart/${clean.code}`).get()).val();
        if (existing) {
          if (existing.name !== clean.name || existing.type !== clean.type) results.conflicts.push({code: clean.code, server: {name: existing.name, type: existing.type}, local: {name: clean.name, type: clean.type}});
          else results.skipped.push({code: clean.code, reason: "already present"});
          continue;
        }
        await db.ref(`/booksChart/${clean.code}`).set({code: clean.code, name: clean.name, type: clean.type, note: clean.note, active: true, system: false, sensitive: false, createdAt: now, createdBy: actor.uid, updatedAt: now, updatedBy: actor.uid, updatedByEmail: actor.email, schemaVersion: 1});
        results.added.push(clean.code);
      }
      if (results.added.length) await db.ref(`/operationalAudit/${now}_booksacct_import`).set(operationalAuditRecord("import_books_accounts", "booksChart", "import", actor, {added: results.added, email: actor.email}));
      return results;
    }
    throw new HttpsError("invalid-argument", "Unknown chart action.");
  }),
);

exports.manageChartAccount = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {const db=getDatabase(), actor=await requirePortalUser(db,request);if(!["owner","superadmin","admin","manager"].includes(actor.role))throw new HttpsError("permission-denied","Privileged access is required.");const data=request.data||{}, action=financeText(data.action,30);await ensureChartAccounts(db);if(action==="initialize")return{initialized:true};const id=financeKey(data.accountId,"Chart account"), ref=db.ref(`/chartOfAccounts/${id}`), old=(await ref.get()).val();if(action==="upsert"){const name=financeText(data.name,100),code=financeText(data.code,20),type=financeText(data.type,20);if(!name||!code||!["asset","liability","equity","revenue","expense"].includes(type))throw new HttpsError("invalid-argument","Code, name, and valid account type are required.");await ref.set({code,name,type,active:data.active!==false,system:old&&old.system===true,createdAt:old&&old.createdAt||Date.now(),updatedAt:Date.now(),updatedBy:actor.uid,schemaVersion:1});return{accountId:id};}if(action==="deactivate"){if(!old)throw new HttpsError("not-found","Chart account not found.");await ref.update({active:false,updatedAt:Date.now(),updatedBy:actor.uid});return{accountId:id};}throw new HttpsError("invalid-argument","Chart action is invalid.");},
);

function cashFinanceDateMismatches(cash, movements) {
  const byMovement = {};
  Object.keys(cash || {}).forEach((id) => {
    const row = cash[id] || {}, mid = row.movementId, mv = mid && movements[mid];
    if (!mv || !row.date || mv.dateRepairSupersededBy) return;
    const currentDate = BooksBridge.businessDate(mv.occurredAt);
    if (currentDate === row.date) return;
    const previous = byMovement[mid];
    if (previous && previous.targetDate !== row.date) { previous.ambiguous = true; return; }
    if (!previous) byMovement[mid] = {movementId: mid, amount: Financial.money(row.amount), currentDate, targetDate: row.date, type: String(mv.type || ""), cfLedgerId: id, ambiguous: false};
  });
  return Object.keys(byMovement).map((id) => byMovement[id]);
}
async function automaticallyRepairFinanceDates(db, cash, movements, trigger) {
  const candidates = cashFinanceDateMismatches(cash, movements), now = Date.now(), actor = {uid:"system", role:"system"}; let repaired = 0, skipped = 0;
  for (const candidate of candidates) {
    const mid = candidate.movementId, mv = Object.assign({id: mid}, movements[mid] || {});
    if (candidate.ambiguous || !Array.isArray(mv.lines) || !mv.lines.length || Math.abs(Financial.totals(mv.lines).debit - Financial.totals(mv.lines).credit) > 0.009 || mv.reversalOf || mv.reversedByMovementId) { skipped++; continue; }
    const reversalId = `finance_datefix_rev_${mid}`, repostId = `finance_datefix_new_${mid}`, reason = "System maintenance: align Finance posting date with its single linked cash-ledger date.";
    try {
      const reversal = Financial.reverseMovement(mv, "finance_date_repair_reversal", "System date alignment"); reversal.occurredAt = Number(mv.occurredAt) || now; reversal.controlReason = reason; reversal.redatedFromMovementId = mid;
      const repost = Financial.movement(mv.type || "finance_date_repair", mv.sourceType || "financeDateRepair", mv.sourceId || mid, mv.lines.map((line) => Financial.line(line.account, line.debit, line.credit, line.label || "Re-dated posting")), {occurredAt: accountingTimestamp(candidate.targetDate, now), actorName:"system", controlReason:reason, redatedFromMovementId:mid, redatedFrom:candidate.currentDate, redatedTo:candidate.targetDate, systemMaintenance:true});
      const reversalResult = await commitFinancial(db, reversalId, reversal, actor, {[`operationalAudit/${now}_automatic_datefix_${mid}`]:operationalAuditRecord("automatic_repair_finance_date", "financeDateRepair", mid, actor, {trigger, from:candidate.currentDate, to:candidate.targetDate, amount:candidate.amount, reversalId, repostId, reason})});
      const repostResult = await commitFinancial(db, repostId, repost, actor);
      await db.ref(`/financialMovements/${mid}`).update({dateRepairSupersededBy:repostId, dateRepairedAt:now, dateRepairType:"automatic_cash_date_alignment", dateRepairTrigger:trigger});
      if (!reversalResult.duplicate || !repostResult.duplicate) repaired++;
    } catch (error) { skipped++; logger.error("automatic finance-date repair skipped", {movementId:mid, error:String(error)}); }
  }
  return {repaired, skipped, examined:candidates.length};
}

exports.autoRepairFinanceDateOnCashLedgerCreate = onValueCreated(
  {ref:"/cfLedger/{ledgerId}", region: ORDER_REGION},
  async (event) => {
    const row = event.data.val() || {}, movementId = String(row.movementId || ""); if (!movementId || !row.date) return;
    const db = getDatabase(), movement = (await db.ref(`/financialMovements/${movementId}`).get()).val(); if (!movement) return;
    await automaticallyRepairFinanceDates(db, {[event.params.ledgerId]:row}, {[movementId]:movement}, "cash_ledger_created");
  },
);

exports.repairFinanceDates = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 120, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(); const data = request.data || {}; const action = financeText(data.action, 20);
    const actor = await requirePortalPermission(db, request, ["cashflow", "receivables", "payables"]);
    const [cashSnap, mvSnap] = /* download-ok: manual finance date repair tool */await Promise.all([db.ref("/cfLedger").get(), db.ref("/financialMovements").get()]);
    const cash = cashSnap.val() || {}, movements = mvSnap.val() || {};
    const byMovement = {};
    Object.keys(cash).forEach((id) => {
      const row = cash[id] || {}, mid = row.movementId, mv = mid && movements[mid];
      if (!mv || !row.date) return;
      if (mv.dateRepairSupersededBy) return;
      const cur = BooksBridge.businessDate(mv.occurredAt);
      if (cur === row.date) return;
      const prev = byMovement[mid];
      if (prev && prev.targetDate !== row.date) { prev.ambiguous = true; return; }
      if (!prev) byMovement[mid] = {movementId: mid, amount: Financial.money(row.amount), currentDate: cur, targetDate: row.date, type: String(mv.type || ""), cfLedgerId: id};
    });
    const mismatches = Object.keys(byMovement).map((k) => Object.assign({basis: "cash_ledger"}, byMovement[k]));
    // A movement is listed once: a cash-ledger re-date wins over a void sale-date re-date.
    mismatches.push(...(await voidSaleDateMismatches(db, movements)).filter((row) => !byMovement[row.movementId]));
    if (action === "preview" || !action) return {mismatches: mismatches.slice(0, 500), count: mismatches.length, ambiguous: mismatches.filter((m) => m.ambiguous).length};
    if (action !== "apply") throw new HttpsError("invalid-argument", "Unknown action.");
    if (actor.role !== "superadmin") throw new HttpsError("permission-denied", "Only a Super Admin can apply date corrections.");
    const reason = financeText(data.reason, 300); if (!reason) throw new HttpsError("invalid-argument", "A correction reason is required.");
    const approved = Array.isArray(data.movementIds) ? new Set(data.movementIds.map(String)) : null;
    const approvedRestock = new Set((Array.isArray(data.restockOrderIds) ? data.restockOrderIds : []).map(String).slice(0, 200));
    const now = Date.now(); let repaired = 0, skipped = 0; const done = [];
    for (const m of mismatches) {
      if (m.ambiguous || m.locked) { skipped++; continue; }
      if (approved && !approved.has(m.movementId)) { skipped++; continue; }
      const mid = m.movementId, mv = Object.assign({id: mid}, movements[mid] || {});
      if (!Array.isArray(mv.lines) || !mv.lines.length) { skipped++; continue; }
      const revId = `finance_datefix_rev_${mid}`, newId = `finance_datefix_new_${mid}`, targetTs = accountingTimestamp(m.targetDate, now);
      const reversal = Financial.reverseMovement(mv, "finance_date_repair_reversal", "Re-date correction"); reversal.occurredAt = Number(mv.occurredAt) || now; reversal.controlReason = reason; reversal.redatedFromMovementId = mid;
      const repost = Financial.movement(mv.type || "finance_date_repair", mv.sourceType || "financeDateRepair", mv.sourceId || mid, mv.lines.map((l) => Financial.line(l.account, l.debit, l.credit, l.label || "Re-dated posting")), {occurredAt: targetTs, actorName: actor.role, controlReason: reason, redatedFromMovementId: mid, redatedFrom: m.currentDate, redatedTo: m.targetDate});
      const rr = await commitFinancial(db, revId, reversal, actor, {[`operationalAudit/${now}_datefix_${mid}`]: operationalAuditRecord("repair_finance_date", "financeDateRepair", mid, actor, {from: m.currentDate, to: m.targetDate, amount: m.amount, reversalId: revId, repostId: newId, reason})});
      const pr = await commitFinancial(db, newId, repost, actor, Object.assign({[`financialMovements/${mid}/dateRepairSupersededBy`]: newId, [`financialMovements/${mid}/dateRepairedAt`]: now}, m.basis === "void_sale_date" ? voidSaleDateOrderWrites(m, approvedRestock, reason, now) : {}));
      if (m.basis === "void_sale_date" && pr.duplicate) await completeVoidSaleDateRepair(db, m, approvedRestock, reason);
      if (rr.duplicate && pr.duplicate) skipped++; else { repaired++; done.push({movementId: mid, from: m.currentDate, to: m.targetDate, amount: m.amount, basis: m.basis}); }
    }
    return {repaired, skipped, done: done.slice(0, 500)};
  },
);

