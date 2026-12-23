// ---------------------------------------------------------------------------
// Bank reconciliation (Dec 2026). The bookkeeper uploads a statement CSV, matches it against the
// account's Finance movements and finishes the month herself; a Super Admin reviews and flags.
// Rules live in lib/bank-reconciliation.js. This file never posts, edits or blocks a financial
// record: it only reads the ledger and writes the four bankReconciliation* / bankStatements nodes.
// ---------------------------------------------------------------------------
const BANK_RECON_POSTING_ROLES = new Set(["owner", "superadmin", "admin", "manager"]);
const BANK_RECON_REVIEW_ROLES = new Set(["owner", "superadmin"]);

function bankReconRule(run) {
  try { return run(); } catch (error) { if (error instanceof BankReconciliation.BankReconciliationError) throw new HttpsError("failed-precondition", error.message); throw error; }
}
async function bankReconAccounts(db) {
  const [accounts, configured] = await Promise.all([db.ref("/cfAccounts").get().then((snap) => snap.val() || {}), db.ref("/books/config/cashAccountMap").get().then((snap) => snap.val() || {})]);
  const codes = BankLedgerLink.resolveCashAccountCodes(accounts, configured), out = {};
  Object.keys(accounts).forEach((id) => { if (accounts[id] && BankLedgerLink.isBankLedgerCode(codes[id])) out[id] = {id, name: financeText(accounts[id].name || id, 100), code: codes[id], active: accounts[id].active !== false}; });
  return out;
}
// Small maintained indexes; the journal and the full movement history are never read here.
async function bankReconBalances(db) {
  const [monthlyNet, cashMonthly, openings, meta] = await Promise.all([
    /* download-ok: bounded one row of account totals a month */ db.ref("/books/monthlyNet").get(),
    /* download-ok: bounded one row of cash totals a month */ db.ref("/cashFlowMonthly").get(),
    /* download-ok: bounded opening balances, a few per bank account */ db.ref("/cashFlowOpenings").get(),
    db.ref("/cashFlowIndexMeta").get(),
  ]).then((snaps) => snaps.map((snap) => snap.val()));
  return {monthlyNet, cashMonthly: cashMonthly || {}, openings: openings || {}, indexReady: !!(meta && meta.complete === true)};
}
async function bankReconMovements(db, month) {
  const range = BankReconciliation.monthRange(month);
  return (await db.ref("/financialMovements").orderByChild("occurredAt").startAt(range.startAt).endAt(range.endAt).get()).val() || {};
}
async function bankReconState(db, account, month, shared = {}) {
  const previousMonth = BankReconciliation.shiftMonth(month, -1), base = `/bankReconciliations/${account.id}`;
  const [statement, record, monthMovements, balances, ...prior] = await Promise.all([
    db.ref(`/bankStatements/${account.id}/${month}`).get().then((snap) => snap.val()),
    db.ref(`${base}/${month}`).get().then((snap) => snap.val() || {}),
    shared.movements || bankReconMovements(db, month),
    shared.balances || bankReconBalances(db),
    ...["status", "timing", "openLines", "proof"].map((key) => db.ref(`${base}/${previousMonth}/${key}`).get().then((snap) => snap.val())),
  ]);
  const previous = prior[0] ? {status: prior[0], timing: prior[1] || {}, openLines: prior[2] || {}, proof: prior[3] || null} : null;
  const carriedIds = Object.keys(previous && BankReconciliation.carriesForward(previous.status) ? previous.timing : record.openingItems || {}), carriedMovements = {};
  await Promise.all(carriedIds.map(async (id) => { carriedMovements[id] = monthMovements[id] || (await db.ref(`/financialMovements/${financeKey(id, "Transaction ID")}`).get()).val(); }));
  if (!balances.monthlyNet) throw new HttpsError("unavailable", "Finance Books totals are still being prepared. Open the Balance Sheet once, wait a moment, and try again.");
  const ledger = BankReconciliation.ledgerThrough(balances.monthlyNet, account.code, month);
  const today = financeDateFromTimestamp(Date.now()), monthEnd = financeDateFromTimestamp(BankReconciliation.monthRange(month).endAt), asOf = today < monthEnd ? today : monthEnd;
  const state = BankReconciliation.compute({accountId: account.id, month, statement, record, previous, monthMovements, carriedMovements, ledger, asOf});
  const postingGap = balances.indexReady ? ledger - BankReconciliation.movementsThrough(balances.cashMonthly, balances.openings, account.id, month) : 0;
  return {statement, record, state, ledger, postingGap, monthMovements};
}
function bankReconIsClosed(status) { return BankReconciliation.FINISHED.has(status) || status === "needs_recheck"; }
function bankReconStatusRow(status, extra) { return Object.assign({status, updatedAt: Date.now()}, extra); }

// A finished month is compared with the ledger every time it is opened or its period is closed.
async function bankReconRecheck(db, account, month, loaded) {
  const {record, state} = loaded; if (!bankReconIsClosed(record.status)) return {status: record.status || "not_started", changes: []};
  const changes = BankReconciliation.changesSinceFinish(record, state).slice(0, 50), next = changes.length ? "needs_recheck" : record.finishedStatus;
  if (next !== record.status || JSON.stringify(changes) !== JSON.stringify(record.changes || [])) {
    // Only move a month that is still finished: a colleague may have reopened it a moment ago.
    const moved = await db.ref(`/bankReconciliations/${account.id}/${month}/status`).transaction((current) => bankReconIsClosed(current) ? next : current, undefined, false);
    if (moved.snapshot.val() !== next) return {status: moved.snapshot.val() || "in_progress", changes: []};
    await db.ref().update({[`bankReconciliations/${account.id}/${month}/changes`]: changes.length ? changes : null, [`bankReconciliationStatus/${month}/${account.id}/status`]: next, [`bankReconciliationStatus/${month}/${account.id}/updatedAt`]: Date.now()});
  }
  return {status: next, changes};
}
// Two open tabs cannot overwrite each other: the revision is claimed first, with a token because a
// transaction can hand back someone else's equal number.
async function bankReconClaim(db, accountId, month, expected) {
  const token = crypto.randomBytes(12).toString("hex");
  const claim = await db.ref(`/bankReconciliations/${accountId}/${month}/rev`).transaction((current) => (Number(current && current.n) || 0) === expected ? {n: expected + 1, token} : current, undefined, false);
  const value = claim.snapshot.val();
  if (!claim.committed || !value || value.token !== token) throw new HttpsError("aborted", "This reconciliation was changed in another window. It has been refreshed; repeat your last step.");
}
// Unfinished accounts for a month. Cheap: status records and balances only.
async function bankReconUnfinished(db, month, statuses, accounts, balances) {
  if (month < BankReconciliation.START_MONTH) return [];
  const label = {not_started: "not started", in_progress: "in progress", finished_with_difference: "finished with a difference", needs_recheck: "changed after it was finished"};
  return Object.values(accounts).filter((account) => account.active).sort((a, b) => a.code < b.code ? -1 : 1).map((account) => {
    const row = statuses[account.id] || {}, status = row.status || "not_started"; if (status === "reconciled") return null;
    const ledger = BankReconciliation.ledgerThrough(balances.monthlyNet || {}, account.code, month), delta = (balances.cashMonthly[month] && balances.cashMonthly[month].cashAccountCents || {})[account.id];
    if (status === "not_started" && !ledger && !delta) return null; // unused account
    return {accountId: account.id, name: account.name, code: account.code, status, label: label[status] || status, difference: row.difference == null ? null : Number(row.difference)};
  }).filter(Boolean);
}
// Finished accounts are compared with the ledger again first, from one shared read of the month.
async function bankReconCheckMonth(db, month, accounts, balances, statuses) {
  const finished = Object.values(accounts).filter((account) => account.active && statuses[account.id] && bankReconIsClosed(statuses[account.id].status)), current = Object.assign({}, statuses);
  const movements = finished.length ? await bankReconMovements(db, month) : {};
  for (const account of finished) { const checked = await bankReconRecheck(db, account, month, await bankReconState(db, account, month, {movements, balances})); current[account.id] = Object.assign({}, current[account.id], {status: checked.status}); }
  return bankReconUnfinished(db, month, current, accounts, balances);
}
// Called after a month has closed. An error or a slow read must never disturb the close (owner decision: warn only).
async function bankReconCloseWarnings(db, month) {
  if (month < BankReconciliation.START_MONTH) return [];
  let timer = null;
  const check = async () => {
    const [accounts, balances, statuses] = await Promise.all([bankReconAccounts(db), bankReconBalances(db), db.ref(`/bankReconciliationStatus/${month}`).get().then((snap) => snap.val() || {})]);
    return bankReconCheckMonth(db, month, accounts, balances, statuses);
  };
  try { return await Promise.race([check(), new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error("timed out")), 8000); })]); }
  catch (error) { console.error("bank_reconciliation_close_warning_failed", JSON.stringify({month, error: String(error && error.message || error)})); return []; }
  finally { if (timer) clearTimeout(timer); }
}

exports.manageBankReconciliation = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 60, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), actor = await requirePortalPermission(db, request, ["cashflow"]), data = request.data || {}, action = financeText(data.action, 30);
    if ((await db.ref("/config/featureFlags/bankReconciliation").get()).val() === false) throw new HttpsError("failed-precondition", "Bank reconciliation is switched off.");
    const month = bankReconRule(() => BankReconciliation.monthKey(data.month)), accounts = await bankReconAccounts(db), now = Date.now();
    if (month < BankReconciliation.START_MONTH) throw new HttpsError("failed-precondition", `Bank reconciliation starts with ${BankReconciliation.START_MONTH}.`);
    if (month > financeDateFromTimestamp(now).slice(0, 7)) throw new HttpsError("failed-precondition", "That month has not started.");

    if (action === "list" || action === "close_check") {
      const [balances, history] = await Promise.all([bankReconBalances(db), db.ref("/bankReconciliationStatus").orderByKey().limitToLast(24).get().then((snap) => snap.val() || {})]);
      const statuses = Object.assign({}, history[month] || (await db.ref(`/bankReconciliationStatus/${month}`).get()).val() || {});
      if (action === "close_check") return {month, warnings: await bankReconCheckMonth(db, month, accounts, balances, statuses)};
      const rows = Object.values(accounts).filter((account) => account.active || statuses[account.id]).sort((a, b) => a.code < b.code ? -1 : 1).map((account) => {
        const last = Object.keys(history).sort().reverse().find((key) => history[key][account.id] && history[key][account.id].status === "reconciled") || "", row = statuses[account.id] || {}, ledger = BankReconciliation.ledgerThrough(balances.monthlyNet || {}, account.code, month);
        // The balance at finishing is kept, so a later change shows here without reading the month again.
        const moved = BankReconciliation.FINISHED.has(row.status) && row.ledger != null && Number(row.ledger) !== ledger;
        return {accountId: account.id, name: account.name, code: account.code, ledger, status: moved ? "needs_recheck" : row.status || "not_started", difference: row.difference == null ? null : Number(row.difference), closing: row.closing == null ? null : Number(row.closing), openFlags: Number(row.openFlags) || 0, reviewed: !!row.reviewedAt, lastReconciled: last};
      });
      return {month, startMonth: BankReconciliation.START_MONTH, accounts: rows, canReview: BANK_RECON_REVIEW_ROLES.has(actor.role)};
    }

    const accountId = financeKey(data.accountId, "Account ID"), account = accounts[accountId];
    if (!account) throw new HttpsError("not-found", "That bank or e-wallet account was not found in Finance Books.");
    const root = `bankReconciliations/${accountId}/${month}`, statusPath = `bankReconciliationStatus/${month}/${accountId}`, sourceId = `${accountId}_${month}`;
    const audit = (name, details) => ({[`operationalAudit/${now}_bank_recon_${name}_${crypto.randomBytes(4).toString("hex")}`]: operationalAuditRecord(`bank_reconciliation_${name}`, "bankReconciliation", sourceId, actor, Object.assign({month, account: account.name}, details || {}))});

    if (action === "opening_candidates") {
      const previousMonth = BankReconciliation.shiftMonth(month, -1), record = (await db.ref(`/${root}/openingItems`).get()).val() || {};
      const items = Object.values(BankReconciliation.itemsFromMovements(await bankReconMovements(db, previousMonth), accountId)).sort((a, b) => a.date < b.date ? 1 : -1);
      return {month, fromMonth: previousMonth, items, selected: Object.keys(record)};
    }

    const loaded = await bankReconState(db, account, month), {record, state} = loaded, checked = await bankReconRecheck(db, account, month, loaded);
    const view = async () => {
      const fresh = action === "open" ? loaded : await bankReconState(db, account, month), current = fresh.state, status = action === "open" ? checked.status : fresh.record.status || "not_started";
      const editable = !bankReconIsClosed(status), settings = (await db.ref(`/bankStatements/${accountId}/settings`).get()).val() || {};
      const lines = Object.values(current.lines).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.seq || 0) - (b.seq || 0)).map((line) => Object.assign({}, line, {postId: BankReconciliation.nextPostId(accountId, line.id, fresh.monthMovements)}));
      const items = Object.values(current.items).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1).map((item) => Object.assign({}, item, {late: BankReconciliation.isLate(item, current.asOf)}));
      const period = (await db.ref(`/accountingPeriods/${month}`).get()).val();
      return {
        account, month, status, revision: Number(fresh.record.rev && fresh.record.rev.n) || 0, editable,
        statement: fresh.statement ? {opening: fresh.statement.opening, closing: fresh.statement.closing, files: Object.values(fresh.statement.files || {}).map((file) => ({name: file.name, added: file.added, skipped: file.skipped, at: file.at}))} : null,
        lines, items, matches: Object.keys(current.matches).map((id) => ({id, lines: Object.keys(current.matches[id].lines || {}), items: Object.keys(current.matches[id].items || {}), kind: current.matches[id].kind || ""})),
        suggestions: editable ? BankReconciliation.suggest(current.openLines, current.openItems, accountId) : [],
        proof: current.proof, savedProof: fresh.record.proof || null, ledger: fresh.ledger, postingGap: fresh.postingGap, notes: current.notes, changes: action === "open" ? checked.changes : fresh.record.changes || [],
        previousFinished: current.previousFinished, openingItems: Object.keys(fresh.record.openingItems || {}).length, note: fresh.record.note || "", finishedAt: fresh.record.finishedAt || 0, finishedByName: fresh.record.finishedByName || "",
        review: fresh.record.review || null, flags: Object.keys(fresh.record.flags || {}).map((id) => Object.assign({id}, fresh.record.flags[id])).sort((a, b) => b.at - a.at),
        columns: settings.columns || null, periodClosed: AccountingPeriods.isClosed(period), canReview: BANK_RECON_REVIEW_ROLES.has(actor.role), canPost: BANK_RECON_POSTING_ROLES.has(actor.role),
      };
    };
    if (action === "open") return view();

    // Review and flags do not change the reconciliation, so they work in any status.
    if (action === "review" || action === "flag") {
      if (!BANK_RECON_REVIEW_ROLES.has(actor.role)) throw new HttpsError("permission-denied", "Only a Super Admin can review or flag a reconciliation.");
      if (!record.status) throw new HttpsError("failed-precondition", "This month has not been started.");
      if (action === "review") {
        if (!bankReconIsClosed(record.status)) throw new HttpsError("failed-precondition", "Only a finished month can be marked reviewed.");
        await db.ref().update(Object.assign({[`${root}/review`]: {at: now, by: actor.uid, name: actor.name}, [`${statusPath}/reviewedAt`]: now}, audit("reviewed")));
        return view();
      }
      const comment = financeText(data.comment, 500), targetId = data.targetId ? financeKey(data.targetId, "Line") : ""; if (!comment) throw new HttpsError("invalid-argument", "Write what needs to be corrected.");
      const target = targetId && (state.lines[targetId] || state.items[targetId]); if (targetId && !target) throw new HttpsError("not-found", "That line is no longer in this month. Refresh and try again.");
      const flagId = `flag_${now}_${crypto.randomBytes(3).toString("hex")}`, openFlags = Object.values(record.flags || {}).filter((flag) => flag && !flag.doneAt).length + 1;
      await db.ref().update(Object.assign({[`${root}/flags/${flagId}`]: {comment, targetId, target: target ? financeText(`${target.date} ${target.reference || target.description || ""} ${(target.amount / 100).toFixed(2)}`, 200) : "", at: now, by: actor.uid, name: actor.name}, [`${statusPath}/openFlags`]: openFlags}, audit("flagged", {comment})));
      return view();
    }
    if (action === "flag_done") {
      const flagId = financeKey(data.flagId, "Flag"), flag = record.flags && record.flags[flagId]; if (!flag) throw new HttpsError("not-found", "That flag was not found.");
      if (!flag.doneAt) await db.ref().update(Object.assign({[`${root}/flags/${flagId}/doneAt`]: now, [`${root}/flags/${flagId}/doneByName`]: actor.name, [`${root}/flags/${flagId}/reply`]: financeText(data.reply, 500), [`${statusPath}/openFlags`]: Object.keys(record.flags).filter((id) => id !== flagId && !record.flags[id].doneAt).length}, audit("flag_corrected", {comment: flag.comment})));
      return view();
    }

    const expected = Number(data.revision); if (!Number.isInteger(expected) || expected < 0) throw new HttpsError("invalid-argument", "Refresh the page and try again.");
    const writes = {}, save = async (name, details) => { await bankReconClaim(db, accountId, month, expected); await db.ref().update(Object.assign(writes, audit(name, details))); return view(); };

    if (action === "reopen") {
      if (!bankReconIsClosed(checked.status)) throw new HttpsError("failed-precondition", "This month is already open.");
      const reason = financeText(data.reason, 300); if (!reason) throw new HttpsError("invalid-argument", "Write why this month is being reopened.");
      const kept = Object.assign({}, record), matches = Object.assign({}, state.parked, state.matches); delete kept.rev; delete kept.flags;
      Object.assign(writes, {[`bankReconciliationHistory/${accountId}/${month}/${expected}`]: Object.assign(kept, {reopenedAt: now, reopenedBy: actor.uid, reopenedByName: actor.name, reopenReason: reason}),
        [`${root}/status`]: "in_progress", [`${root}/matches`]: Object.keys(matches).length ? matches : null, [`${statusPath}`]: bankReconStatusRow("in_progress", {openFlags: Object.values(record.flags || {}).filter((flag) => flag && !flag.doneAt).length})});
      ["finishedStatus", "finishedAt", "finishedBy", "finishedByName", "note", "proof", "timing", "openLines", "usedPrevious", "changes", "review"].forEach((key) => { writes[`${root}/${key}`] = null; });
      // Later months started from this month's open items, so they are shown for a recheck now.
      const later = (await db.ref("/bankReconciliationStatus").orderByKey().startAt(BankReconciliation.shiftMonth(month, 1)).get()).val() || {};
      const next = BankReconciliation.shiftMonth(month, 1), nextRow = later[next] && later[next][accountId];
      if (nextRow && BankReconciliation.FINISHED.has(nextRow.status)) { writes[`bankReconciliationStatus/${next}/${accountId}/status`] = "needs_recheck"; writes[`bankReconciliations/${accountId}/${next}/status`] = "needs_recheck"; writes[`bankReconciliations/${accountId}/${next}/changes`] = ["The month before this one was reopened."]; }
      return save("reopened", {reason});
    }
    if (bankReconIsClosed(checked.status)) throw new HttpsError("failed-precondition", "This month is finished. Reopen it with a reason before changing it.");
    const inProgress = (closing) => { writes[`${root}/status`] = "in_progress"; writes[`${statusPath}/status`] = "in_progress"; writes[`${statusPath}/updatedAt`] = now; if (closing != null) writes[`${statusPath}/closing`] = closing; };
    // Matches parked on a reopened earlier month stay saved, unless one of their lines is used or removed now.
    const keepValid = (matches, gone = new Set()) => {
      const used = new Set(gone), all = Object.assign({}, matches), ids = (match) => Object.keys(match.lines || {}).concat(Object.keys(match.items || {}));
      Object.values(matches).forEach((match) => ids(match).forEach((id) => used.add(id)));
      Object.keys(state.parked).forEach((id) => { if (!ids(state.parked[id]).some((key) => used.has(key))) all[id] = state.parked[id]; });
      writes[`${root}/matches`] = Object.keys(all).length ? all : null;
    };

    if (action === "upload") {
      const opening = BankReconciliation.centsOrNull(data.opening), closing = BankReconciliation.centsOrNull(data.closing);
      if (opening == null || closing == null) throw new HttpsError("invalid-argument", "Enter the opening and closing balances shown on the statement.");
      const result = bankReconRule(() => BankReconciliation.addLines(loaded.statement && loaded.statement.lines, BankReconciliation.normalizeRows(data.rows || [], month)));
      const fileId = `file_${now}`, path = `bankStatements/${accountId}/${month}`;
      Object.assign(writes, {[`${path}/opening`]: opening, [`${path}/closing`]: closing, [`${path}/lines`]: Object.keys(result.lines).length ? result.lines : null, [`${path}/updatedAt`]: now,
        [`${path}/files/${fileId}`]: {name: financeText(data.fileName, 120) || "Balances only", hash: financeText(data.fileHash, 80), added: result.added, skipped: result.skipped, at: now, by: actor.uid, name_by: actor.name}});
      if (data.columns && typeof data.columns === "object") {
        const columns = {}; ["date", "description", "reference", "moneyIn", "moneyOut", "amount", "type", "dateFormat"].forEach((key) => { const value = financeText(data.columns[key], 80); if (value) columns[key] = value; });
        if (Object.keys(columns).length) writes[`bankStatements/${accountId}/settings/columns`] = columns;
      }
      inProgress(closing); return save("statement_saved", {added: result.added, skipped: result.skipped, opening: opening / 100, closing: closing / 100});
    }
    if (!loaded.statement && action !== "opening_items") throw new HttpsError("failed-precondition", "Upload the statement first.");
    if (action === "remove_line" || action === "clear_statement") {
      const own = loaded.statement.lines || {}, ids = action === "clear_statement" ? Object.keys(own) : [financeKey(data.lineId, "Line")]; if (!ids.length || ids.some((id) => !own[id])) throw new HttpsError("not-found", "That statement line is not in this month's upload.");
      const gone = new Set(ids), kept = {}; ids.forEach((id) => { writes[`bankStatements/${accountId}/${month}/lines/${id}`] = null; });
      Object.keys(state.matches).forEach((id) => { if (!Object.keys(state.matches[id].lines || {}).some((line) => gone.has(line))) kept[id] = state.matches[id]; });
      keepValid(kept, gone); inProgress(); return save(action, {lines: ids.length, sample: ids.slice(0, 5).map((id) => `${own[id].date} ${(own[id].amount / 100).toFixed(2)}`).join("; ")});
    }
    if (action === "opening_items") {
      if (state.previousFinished) throw new HttpsError("failed-precondition", "Items waiting from the month before are carried over automatically.");
      const ids = [...new Set(Array.isArray(data.items) ? data.items : [])].map((id) => financeKey(id, "Transaction")); if (ids.length > 200) throw new HttpsError("invalid-argument", "Select up to 200 items.");
      const available = BankReconciliation.itemsFromMovements(await bankReconMovements(db, BankReconciliation.shiftMonth(month, -1)), accountId), chosen = {};
      ids.forEach((id) => { if (!available[id]) throw new HttpsError("not-found", "A selected transaction is no longer available. Refresh and try again."); chosen[id] = BankReconciliation.itemSnapshot(available[id]); });
      writes[`${root}/openingItems`] = ids.length ? chosen : null; keepValid(state.matches); inProgress(); return save("opening_items", {items: ids.length});
    }
    if (action === "match") {
      const batch = crypto.randomBytes(3).toString("hex"), groups = Array.isArray(data.groups) ? data.groups.slice(0, 500) : [], matches = Object.assign({}, state.matches), usedLines = new Set(), usedItems = new Set();
      if (!groups.length) throw new HttpsError("invalid-argument", "Select the lines to match.");
      Object.values(matches).forEach((match) => { Object.keys(match.lines || {}).forEach((id) => usedLines.add(id)); Object.keys(match.items || {}).forEach((id) => usedItems.add(id)); });
      groups.forEach((group, index) => {
        const match = bankReconRule(() => BankReconciliation.buildMatch(group && group.lines, group && group.items, state.lines, state.items));
        if (Object.keys(match.lines).some((id) => usedLines.has(id)) || Object.keys(match.items).some((id) => usedItems.has(id))) throw new HttpsError("failed-precondition", "One of these lines is already matched. Refresh and try again.");
        Object.keys(match.lines).forEach((id) => usedLines.add(id)); Object.keys(match.items).forEach((id) => usedItems.add(id));
        matches[`m_${now}_${batch}_${index}`] = Object.assign(match, {kind: financeText(group.kind, 20), at: now, by: actor.uid});
      });
      keepValid(matches); inProgress(); return save("matched", {matches: groups.length});
    }
    if (action === "unmatch") {
      const ids = (Array.isArray(data.matchIds) ? data.matchIds : [data.matchId]).map((id) => financeKey(id, "Match")), matches = Object.assign({}, state.matches);
      ids.forEach((id) => { delete matches[id]; }); keepValid(matches); inProgress(); return save("unmatched", {matches: ids.length});
    }
    if (action === "finish") {
      const note = financeText(data.note, 500), clean = !!(state.proof && state.proof.clean); if (!clean && !note) throw new HttpsError("failed-precondition", "Something is still open: a difference, an unrecorded bank line or a reversed entry. Write a note to finish.");
      const parts = BankReconciliation.finishedParts(state), status = clean ? "reconciled" : "finished_with_difference";
      keepValid(parts.matches);
      Object.assign(writes, {[`${root}/status`]: status, [`${root}/finishedStatus`]: status, [`${root}/finishedAt`]: now, [`${root}/finishedBy`]: actor.uid, [`${root}/finishedByName`]: actor.name, [`${root}/note`]: note || null, [`${root}/proof`]: parts.proof, [`${root}/timing`]: Object.keys(parts.timing).length ? parts.timing : null, [`${root}/openLines`]: Object.keys(parts.openLines).length ? parts.openLines : null, [`${root}/usedPrevious`]: state.previousFinished, [`${root}/changes`]: null, [`${root}/review`]: null,
        [statusPath]: bankReconStatusRow(status, {difference: parts.proof.difference, closing: parts.proof.closing, ledger: parts.proof.ledger, finishedAt: now, openFlags: Object.values(record.flags || {}).filter((flag) => flag && !flag.doneAt).length})});
      return save("finished", {status, difference: parts.proof.difference / 100, unrecordedLines: parts.proof.unrecordedCount, note});
    }
    throw new HttpsError("invalid-argument", "Bank reconciliation action is not valid.");
  },
);
