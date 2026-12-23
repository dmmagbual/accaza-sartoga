"use strict";

// Bank reconciliation rules (Dec 2026). Pure functions: no Firebase, no clock.
// Statement lines are matched against /financialMovements (one record per event), because the
// Books journal folds every order receipt into one total per day and channel. The result is then
// proved against the Books ledger balance. Every amount here is an integer number of centavos;
// money into the bank is positive, money out is negative.
//
// Nothing in this file blocks an operational change (Danilo, 24 Dec 2026): a change to a reconciled
// transaction is detected afterwards and turns the month to "needs_recheck".

const crypto = require("node:crypto");
const CashBalances = require("./cash-balances");
const References = require("./references");

const START_MONTH = "2026-09"; // first month that can be reconciled (31 Aug 2026 statement balance)
const MAX_LINES = 2000;
const MATCH_DAYS = 3;
const FINISHED = new Set(["reconciled", "finished_with_difference"]);
// A month waiting for a recheck still holds the open items it passed on; a reopened month does not.
function carriesForward(status) { return FINISHED.has(status) || status === "needs_recheck"; }
const DAY_MS = 86400000;

class BankReconciliationError extends Error {}
function fail(message) { throw new BankReconciliationError(message); }

function text(value, max) { return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max); }
function monthKey(value) {
  const month = String(value || "").trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail("Choose a valid month.");
  return month;
}
function shiftMonth(month, by) {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${Math.floor(total / 12)}-${String(total % 12 + 1).padStart(2, "0")}`;
}
function monthRange(month) {
  return {startAt: Date.parse(`${month}-01T00:00:00+08:00`), endAt: Date.parse(`${shiftMonth(month, 1)}-01T00:00:00+08:00`) - 1};
}
function isDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}
function dayGap(a, b) { return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS; }
// Exact centavos or null. More than two decimals is refused rather than rounded.
function centsOrNull(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > 1e10) return null;
  const cents = Math.round(n * 100);
  return Math.abs(cents / 100 - n) > 1e-6 ? null : cents;
}
function sum(values) { return values.reduce((total, value) => total + value, 0); }

// ---- statement ----
function normalizeRows(rows, month) {
  if (!Array.isArray(rows)) fail("The statement has no readable rows.");
  if (rows.length > MAX_LINES) fail(`A statement can hold up to ${MAX_LINES} lines. Split the file.`);
  const problems = [], out = [];
  rows.forEach((row, index) => {
    const at = Number(row && row.row) || index + 1, date = String(row && row.date || "").trim();
    const moneyIn = centsOrNull(row && row.moneyIn), moneyOut = centsOrNull(row && row.moneyOut);
    const given = (value) => value != null && value !== "";
    let problem = "";
    if (!isDate(date)) problem = "the date is missing or not valid";
    else if (date.slice(0, 7) !== month) problem = `${date} is outside ${month}`;
    else if ((given(row.moneyIn) && moneyIn == null) || (given(row.moneyOut) && moneyOut == null)) problem = "the amount is not a valid peso amount";
    else if ((moneyIn || 0) < 0 || (moneyOut || 0) < 0) problem = "money in and money out must be positive";
    else if ((moneyIn || 0) > 0 && (moneyOut || 0) > 0) problem = "it has both money in and money out";
    else if (!(moneyIn > 0) && !(moneyOut > 0)) problem = "it has no amount";
    if (problem) { problems.push(`Row ${at}: ${problem}.`); return; }
    out.push({date, description: text(row.description, 200), reference: text(row.reference, 80), amount: (moneyIn || 0) - (moneyOut || 0)});
  });
  if (problems.length) fail(`${problems.slice(0, 8).join(" ")}${problems.length > 8 ? ` And ${problems.length - 8} more rows.` : ""} Nothing was saved.`);
  return out;
}
// The same file, or an overlapping one, adds nothing twice. Two real identical payments in one file
// stay two lines: the key carries the line's position among identical rows.
function lineBase(line) {
  return crypto.createHash("sha256").update(JSON.stringify([line.date, line.amount, line.reference.toLowerCase(), line.description.toLowerCase()])).digest("hex").slice(0, 20);
}
function addLines(existing, rows) {
  const lines = Object.assign({}, existing || {}), seen = {};
  let seq = Object.values(lines).reduce((top, line) => Math.max(top, Number(line.seq) || 0), 0), added = 0;
  rows.forEach((row) => {
    const base = lineBase(row); seen[base] = (seen[base] || 0) + 1;
    const id = `${base}_${seen[base]}`;
    if (lines[id]) return;
    seq++; added++; lines[id] = Object.assign({}, row, {seq});
  });
  if (Object.keys(lines).length > MAX_LINES) fail(`A month can hold up to ${MAX_LINES} statement lines.`);
  return {lines, added, skipped: rows.length - added};
}
// Opening balance + every line must equal the closing balance; otherwise a line is missing or mistyped.
function statementGap(statement) {
  const lines = Object.values(statement && statement.lines || {});
  return Number(statement && statement.closing || 0) - Number(statement && statement.opening || 0) - sum(lines.map((line) => line.amount));
}

// ---- book side ----
function itemsFromMovements(movements, accountId) {
  const items = {};
  Object.keys(movements || {}).forEach((id) => {
    const mv = movements[id];
    if (!mv || CashBalances.isCashAccountOpening(mv)) return; // opening balance is part of the ledger balance, not a bank line
    const amount = CashBalances.movementDelta(mv).cashAccountCents[accountId] || 0;
    if (!amount) return;
    const label = (mv.lines || []).filter((line) => String(line && line.account || "") === `asset:cash_account:${accountId}`).map((line) => text(line.label, 160)).filter(Boolean).join(" · ");
    items[id] = {
      id, amount, date: CashBalances.movementDay(mv), type: text(mv.type, 80), sourceType: text(mv.sourceType, 60), sourceId: text(mv.sourceId, 160),
      reference: References.first(mv.documentNo, mv.reference, mv.voucherNo, mv.sourceId) || "",
      description: text(References.clean ? References.clean([label, mv.payee, mv.purpose, mv.memo].filter(Boolean).join(" · ")) : label, 220),
      reversed: !!mv.reversedByMovementId || mv.voided === true, reversesId: text(mv.reversesMovementId || mv.reversalOf, 160),
    };
  });
  return items;
}
function itemSnapshot(item) { return {amount: item.amount, date: item.date, reference: item.reference || "", description: text(item.description, 120), reversed: item.reversed === true}; }
function sameItem(saved, item) { return !!item && item.amount === Number(saved.amount) && item.date === saved.date; }

// ---- matches ----
// One rule for every match: the bank lines and the book transactions must add up to the same amount.
// Lines only, or transactions only, are allowed when they cancel to zero (a voided posting, a charge
// the bank returned).
function buildMatch(lineIds, itemIds, lines, items) {
  const uniqueLines = [...new Set(lineIds || [])], uniqueItems = [...new Set(itemIds || [])];
  if (!uniqueLines.length && !uniqueItems.length) fail("Select the lines to match.");
  uniqueLines.forEach((id) => { if (!Object.prototype.hasOwnProperty.call(lines, id)) fail("A statement line is no longer available. Refresh and try again."); });
  uniqueItems.forEach((id) => { if (!Object.prototype.hasOwnProperty.call(items, id)) fail("A Finance Books transaction is no longer available. Refresh and try again."); });
  const bank = sum(uniqueLines.map((id) => lines[id].amount)), book = sum(uniqueItems.map((id) => items[id].amount));
  if (bank !== book) fail(`The bank side is ${(bank / 100).toFixed(2)} and the books side is ${(book / 100).toFixed(2)}. They must be equal.`);
  const match = {lines: {}, items: {}};
  uniqueLines.forEach((id) => { match.lines[id] = lines[id].amount; });
  uniqueItems.forEach((id) => { match.items[id] = itemSnapshot(items[id]); });
  return match;
}
// Matches are re-checked on every read. One that points at a changed or missing record stops counting.
function splitMatches(matches, lines, items) {
  const valid = {}, broken = [], usedLines = new Set(), usedItems = new Set();
  Object.keys(matches || {}).sort().forEach((id) => {
    const match = matches[id], lineIds = Object.keys(match.lines || {}), itemIds = Object.keys(match.items || {});
    const ok = lineIds.every((key) => lines[key] && lines[key].amount === Number(match.lines[key]) && !usedLines.has(key)) &&
      itemIds.every((key) => sameItem(match.items[key], items[key]) && !usedItems.has(key));
    if (!ok) { broken.push(id); return; }
    lineIds.forEach((key) => usedLines.add(key)); itemIds.forEach((key) => usedItems.add(key)); valid[id] = match;
  });
  return {valid, broken, usedLines, usedItems};
}

// ---- proof ----
// expected ledger = statement closing + book items not yet in the bank - statement items not yet in the books
function proof({ledger, closing, openItems, openLines, gap, doubts = 0}) {
  const timing = sum(openItems.map((item) => item.amount)), unrecorded = sum(openLines.map((line) => line.amount));
  const expected = closing + timing - unrecorded, difference = ledger - expected;
  return {ledger, closing, timing, unrecorded, unrecordedCount: openLines.length, expected, difference, statementGap: gap, doubts, clean: difference === 0 && gap === 0 && openLines.length === 0 && doubts === 0};
}

// ---- suggestions (never saved until a person confirms) ----
function compact(value) { return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
function lineRefs(line) {
  const out = new Set(), ref = compact(line.reference);
  if (ref.length >= 5) out.add(ref);
  (String(line.description || "").match(/[A-Za-z0-9-]*\d[A-Za-z0-9-]{4,}/g) || []).map(compact).filter((value) => value.length >= 6).forEach((value) => out.add(value));
  return [...out];
}
function postIdBase(accountId, lineId) { return `bankrec_${accountId}_${lineId}`.slice(0, 150); }
// Retrying a charge reuses its ID, so it can never post twice. After that posting is voided, the next ID is used.
function nextPostId(accountId, lineId, movements) {
  const base = postIdBase(accountId, lineId), all = movements || {};
  const reversed = (id) => !!all[id] && (!!all[id].reversedByMovementId || all[id].voided === true || Object.values(all).some((mv) => mv && (mv.reversesMovementId === id || mv.reversalOf === id)));
  let n = 1, id = base;
  while (reversed(id) && n < 20) { n++; id = `${base}_${n}`; }
  return id;
}
function suggest(openLines, openItems, accountId) {
  const lines = openLines.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : (a.seq || 0) - (b.seq || 0) || (a.id < b.id ? -1 : 1));
  const items = openItems.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1);
  const usedLines = new Set(), usedItems = new Set(), out = [];
  // A voided posting and its reversal cancel out. Neither is offered as the match for a real bank line.
  const reversedIds = new Set(items.map((item) => item.reversesId).filter(Boolean)), cancelled = (item) => item.reversed || !!item.reversesId || reversedIds.has(item.id);
  const live = () => freeItems().filter((item) => !cancelled(item));
  const take = (kind, reason, lineIds, itemIds) => { lineIds.forEach((id) => usedLines.add(id)); itemIds.forEach((id) => usedItems.add(id)); out.push({kind, reason, lines: lineIds, items: itemIds}); };
  const freeLines = () => lines.filter((line) => !usedLines.has(line.id)), freeItems = () => items.filter((item) => !usedItems.has(item.id));
  const byAmount = (list) => list.reduce((map, row) => { (map[row.amount] = map[row.amount] || []).push(row); return map; }, {});

  freeLines().forEach((line) => { // posted from this very statement line
    const base = postIdBase(accountId, line.id), hit = live().find((item) => (item.id === base || item.id.indexOf(`${base}_`) === 0) && item.amount === line.amount);
    if (hit) take("exact", "Recorded from this line", [line.id], [hit.id]);
  });
  let pool = byAmount(live());
  const refOwner = {}; // a reference that fits two lines of the same amount is not proof for either
  const refHits = freeLines().map((line) => {
    const refs = lineRefs(line); if (!refs.length) return null;
    const hits = (pool[line.amount] || []).filter((item) => { const hay = compact(`${item.reference} ${item.description} ${item.sourceId}`); return refs.some((ref) => hay.includes(ref)); });
    if (hits.length === 1) { refOwner[hits[0].id] = (refOwner[hits[0].id] || 0) + 1; return {line, item: hits[0]}; }
    return null;
  }).filter(Boolean);
  refHits.forEach(({line, item}) => { if (refOwner[item.id] === 1) take("exact", "Same reference and amount", [line.id], [item.id]); });

  pool = byAmount(live()); const linePool = byAmount(freeLines());
  const near = (list, row) => (list || []).filter((other) => dayGap(other.date, row.date) <= MATCH_DAYS);
  const singles = [], choices = [];
  freeLines().forEach((line) => {
    const hits = near(pool[line.amount], line); if (!hits.length) return;
    if (hits.length === 1 && near(linePool[line.amount], hits[0]).length === 1) singles.push([line, hits[0]]); else choices.push([line, hits]);
  });
  singles.forEach(([line, item]) => take("exact", "Same amount, only one candidate", [line.id], [item.id]));

  freeLines().forEach((line) => { // a whole day of customer payments arriving as one bank line
    const days = {};
    live().forEach((item) => { if (item.sourceType === "order" && dayGap(item.date, line.date) <= MATCH_DAYS) (days[item.date] = days[item.date] || []).push(item); });
    const fits = Object.keys(days).filter((day) => days[day].length > 1 && sum(days[day].map((item) => item.amount)) === line.amount);
    if (fits.length === 1) take("group", `All customer payments of ${fits[0]}`, [line.id], days[fits[0]].map((item) => item.id));
  });
  const groups = {}; // a posting and its reversal: suggested only, because a real payment and its real refund also cancel
  freeItems().forEach((item) => { if (item.sourceId) { const key = `${item.sourceType}|${item.sourceId}`; (groups[key] = groups[key] || []).push(item); } });
  Object.values(groups).forEach((list) => { if (list.length > 1 && sum(list.map((item) => item.amount)) === 0) take("pair", "Posted and reversed. Confirm the bank shows neither", [], list.map((item) => item.id)); });
  choices.forEach(([line, hits]) => { const left = hits.filter((item) => !usedItems.has(item.id)); if (!usedLines.has(line.id) && left.length) out.push({kind: "choose", reason: `${left.length} transactions have this amount`, lines: [line.id], items: left.map((item) => item.id)}); });
  return out;
}

// ---- ages ----
function bankingDays(from, to) {
  let count = 0;
  for (let at = Date.parse(`${from}T00:00:00Z`) + DAY_MS, end = Date.parse(`${to}T00:00:00Z`); at <= end && count < 400; at += DAY_MS) { const day = new Date(at).getUTCDay(); if (day !== 0 && day !== 6) count++; }
  return count;
}
// Public holidays are not known here, so a deposit over a holiday can show one or two days early.
function isLate(item, asOf) {
  if (item.date > asOf) return false;
  return /deposit/.test(item.type || "") && !/payout/.test(item.type || "") ? bankingDays(item.date, asOf) > 3 : dayGap(item.date, asOf) > 30;
}

// ---- the whole month ----
// Everything the screen shows and the finish button relies on, computed in one place.
function compute({accountId, month, statement, record, previous, monthMovements, carriedMovements, ledger, asOf}) {
  statement = statement || null; record = record || {};
  const previousFinished = !!(previous && carriesForward(previous.status));
  const items = itemsFromMovements(monthMovements, accountId);
  const carriedSource = previousFinished ? previous.timing || {} : record.openingItems || {};
  const carriedNow = itemsFromMovements(carriedMovements, accountId), carriedItems = {}, carriedGone = [];
  Object.keys(carriedSource).forEach((id) => {
    if (items[id]) return; // re-dated into this month
    if (carriedNow[id] && carriedNow[id].date < `${month}-01`) carriedItems[id] = Object.assign({carried: true}, carriedNow[id]); else carriedGone.push(id);
  });
  const lines = {};
  Object.keys(statement && statement.lines || {}).forEach((id) => { lines[id] = Object.assign({id}, statement.lines[id]); });
  if (previousFinished) Object.keys(previous.openLines || {}).forEach((id) => { if (!lines[id]) lines[id] = Object.assign({id, carried: true}, previous.openLines[id]); });
  const allItems = Object.assign({}, items, carriedItems);
  const split = splitMatches(record.matches, lines, allItems);
  const openLines = Object.values(lines).filter((line) => !split.usedLines.has(line.id)), openItems = Object.values(allItems).filter((item) => !split.usedItems.has(item.id));
  const gap = statement ? statementGap(statement) : 0;
  // The bank shows a line whose Finance Books posting was reversed, and the bank does not show the
  // reversal: either the entry was voided by mistake or a refund is on its way. Never "Reconciled".
  const onBank = Object.values(split.valid).filter((match) => Object.keys(match.lines || {}).length).flatMap((match) => Object.keys(match.items || {})).map((id) => allItems[id]);
  const doubtful = openItems.filter((item) => onBank.some((other) => other.amount === -item.amount && (item.reversesId === other.id || (item.sourceId && item.sourceId === other.sourceId && item.sourceType === other.sourceType))));
  // Matches on carried items wait, uncounted, while the month before is reopened.
  const parked = {}; if (!previousFinished) split.broken.forEach((id) => { const match = record.matches[id]; if (Object.keys(match.lines || {}).every((key) => !lines[key] || lines[key].amount === Number(match.lines[key])) && Object.keys(match.items || {}).every((key) => !allItems[key] || sameItem(match.items[key], allItems[key]))) parked[id] = match; });
  const broken = split.broken.filter((id) => !parked[id]);
  const result = statement && ledger != null ? proof({ledger, closing: Number(statement.closing) || 0, openItems, openLines, gap, doubts: doubtful.length}) : null;
  const notes = [];
  if (statement && previousFinished && previous.proof && Number(previous.proof.closing) !== Number(statement.opening)) notes.push({kind: "opening", message: `The statement opens at ${(statement.opening / 100).toFixed(2)} but ${shiftMonth(month, -1)} closed at ${(previous.proof.closing / 100).toFixed(2)}.`});
  if (gap) notes.push({kind: "gap", message: `The statement lines are ${(Math.abs(gap) / 100).toFixed(2)} ${gap > 0 ? "below" : "above"} the closing balance. A line is missing or mistyped.`});
  if (!previousFinished) notes.push({kind: "previous", message: `${shiftMonth(month, -1)} is not finished, so items still waiting from earlier months must be selected here.`});
  else if (previous.status === "needs_recheck") notes.push({kind: "previous_recheck", message: `${shiftMonth(month, -1)} changed after it was finished. Correct it first, because its open items start this month.`});
  doubtful.forEach((item) => notes.push({kind: "reversed", message: `${item.reference || item.description || "A transaction"} (${(item.amount / 100).toFixed(2)}, ${item.date}) reverses a transaction the bank shows. Match the bank line to the correct entry, or finish with a note if the money is being returned.`}));
  if (Object.keys(parked).length) notes.push({kind: "parked", message: `${Object.keys(parked).length} match(es) on carried items will return when ${shiftMonth(month, -1)} is finished again.`});
  if (broken.length) notes.push({kind: "broken", message: `${broken.length} saved match(es) no longer fit because a transaction or line changed. Match them again.`});
  if (carriedGone.length) notes.push({kind: "carried", message: `${carriedGone.length} item(s) carried from an earlier month were voided or re-dated. Open the earlier month to check it.`});
  return {lines, items: allItems, matches: split.valid, parked, broken, openLines, openItems, proof: result, notes, previousFinished, carriedGone, asOf: asOf || ""};
}

// What finishing stores: the open items carried to next month, and the proof as it stood.
function finishedParts(state) {
  const timing = {}, openLines = {};
  state.openItems.forEach((item) => { timing[item.id] = itemSnapshot(item); });
  state.openLines.forEach((line) => { openLines[line.id] = {date: line.date, amount: line.amount, description: line.description || "", reference: line.reference || "", seq: Number(line.seq) || 0}; });
  const matches = {};
  Object.keys(state.matches).forEach((id) => { const items = {}; Object.keys(state.matches[id].items || {}).forEach((key) => { items[key] = itemSnapshot(state.items[key]); }); matches[id] = Object.assign({}, state.matches[id], {items}); });
  return {timing, openLines, matches, proof: state.proof};
}
// Compare a finished month with the records as they are now. Returns what changed, in words.
function changesSinceFinish(record, state) {
  const saved = Object.assign({}, record.timing || {}), changes = [];
  Object.values(record.matches || {}).forEach((match) => Object.assign(saved, match.items || {}));
  const name = (row) => row.reference || row.description || "A transaction", amount = (row) => (Number(row.amount) / 100).toFixed(2);
  Object.keys(saved).forEach((id) => {
    const item = state.items[id];
    if (!item) changes.push(`${name(saved[id])} (${amount(saved[id])}, ${saved[id].date}) is no longer in this account and month.`);
    else if (item.reversed && saved[id].reversed !== true) changes.push(`${name(item)} (${amount(item)}, ${item.date}) was reversed or voided after finishing.`);
    else if (!sameItem(saved[id], item)) changes.push(`${name(item)} changed from ${amount(saved[id])} on ${saved[id].date} to ${amount(item)} on ${item.date}.`);
  });
  Object.keys(state.items).forEach((id) => { if (!saved[id]) changes.push(`${name(state.items[id])} (${amount(state.items[id])}, ${state.items[id].date}) was added after finishing.`); });
  if (record.usedPrevious === true && !state.previousFinished) changes.push("The month before this one was reopened.");
  const wasOpen = Object.keys(record.openLines || {}).sort().join("|"), nowOpen = state.openLines.map((line) => line.id).sort().join("|");
  if (wasOpen !== nowOpen) changes.push("Statement lines carried from the month before changed.");
  if (!changes.length && record.proof && state.proof && record.proof.ledger !== state.proof.ledger) changes.push(`The Finance Books balance moved from ${(record.proof.ledger / 100).toFixed(2)} to ${(state.proof.ledger / 100).toFixed(2)} because of an entry in an earlier month.`);
  return changes;
}

// ---- balances from the maintained indexes ----
function ledgerThrough(monthlyNet, code, month) {
  let total = 0;
  Object.keys(monthlyNet || {}).forEach((key) => { if (key <= month) total += Math.round(Number(monthlyNet[key] && monthlyNet[key][code] || 0) * 100); });
  return total;
}
function movementsThrough(cashFlowMonthly, openings, accountId, month) {
  let total = 0;
  Object.keys(cashFlowMonthly || {}).forEach((key) => { if (key <= month) total += Number(cashFlowMonthly[key] && cashFlowMonthly[key].cashAccountCents && cashFlowMonthly[key].cashAccountCents[accountId]) || 0; });
  Object.values(openings || {}).forEach((row) => { if (row && CashBalances.manilaDay(row.occurredAt).slice(0, 7) <= month) total += Number(row.delta && row.delta.cashAccountCents && row.delta.cashAccountCents[accountId]) || 0; });
  return total;
}

module.exports = {START_MONTH, MAX_LINES, FINISHED, carriesForward, BankReconciliationError, text, monthKey, shiftMonth, monthRange, isDate, centsOrNull, normalizeRows, addLines, statementGap, itemsFromMovements, itemSnapshot, buildMatch, splitMatches, proof, suggest, nextPostId, bankingDays, isLate, compute, finishedParts, changesSinceFinish, ledgerThrough, movementsThrough};
