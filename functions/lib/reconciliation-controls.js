"use strict";

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

const LEGACY_DISCREPANCY_CUTOFF = "2026-08-30";

// Account behavior belongs in one shared registry. A non-zero balance is only
// exceptional for accounts explicitly configured as clearing accounts; normal
// asset, liability, equity, income, expense and COGS balances are not guessed at.
const DEFAULT_ACCOUNT_RULES = Object.freeze({
  "1900": {code: "1900", name: "Suspense - unmapped POS accounts", mode: "clearing", expectedBalance: 0, cutoverDate: "2026-08-30", maxAgeDays: 0},
  "1290": {code: "1290", name: "Inventory Receiving Clearing", mode: "clearing", expectedBalance: 0, maxAgeDays: 30},
  "5090": {code: "5090", name: "Unposted COGS Clearing", mode: "clearing", expectedBalance: 0, maxAgeDays: 0},
  "2090": {code: "2090", name: "Unrecorded Payables Clearing", mode: "clearing", expectedBalance: 0, maxAgeDays: 30},
  "1190": {code: "1190", name: "Cash Shortage Under Review", mode: "clearing", expectedBalance: 0, cutoverDate: "2026-08-29", maxAgeDays: 30},
  "2100": {code: "2100", name: "Cash Overage Under Review", mode: "clearing", expectedBalance: 0, cutoverDate: "2026-08-29", maxAgeDays: 30},
});

function accountRules(configured) {
  const result = {};
  Object.keys(DEFAULT_ACCOUNT_RULES).forEach((code) => {result[code] = Object.assign({}, configured && configured[code] || {}, DEFAULT_ACCOUNT_RULES[code]);});
  Object.keys(configured || {}).forEach((code) => {if (!result[code]) result[code] = Object.assign({}, configured[code]);});
  return result;
}

// Business dates are Manila dates (UTC+8). These fallbacks used UTC+10, so a record without a date
// written after 10 PM in Manila was reported on the next day (31 Dec 2026).
function manilaDay(at) { return new Date(at + 8 * 60 * 60 * 1000).toISOString().slice(0, 10); }

function entryDate(entry) {
  const raw = String(entry && entry.date || "").slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const at = Number(entry && (entry.occurredAt || entry.postedAt || entry.createdAt));
  return at > 0 ? manilaDay(at) : "";
}

function lineBalance(entry, code) {
  if (entry && entry.net && Object.prototype.hasOwnProperty.call(entry.net, code)) return money(entry.net[code]);
  return money((Array.isArray(entry && entry.lines) ? entry.lines : []).reduce((sum, line) => {
    return String(line && line.code || "") === String(code) ? sum + (Number(line.debit) || 0) - (Number(line.credit) || 0) : sum;
  }, 0));
}

function journalBalances(journal) {
  const balances = {};
  Object.keys(journal || {}).forEach((id) => {
    const entry = journal[id] || {};
    if (entry.net && typeof entry.net === "object") Object.keys(entry.net).forEach((code) => {balances[code] = money((balances[code] || 0) + Number(entry.net[code] || 0));});
    else (Array.isArray(entry.lines) ? entry.lines : []).forEach((line) => {const code=String(line && line.code || "");if(code)balances[code]=money((balances[code]||0)+(Number(line.debit)||0)-(Number(line.credit)||0));});
  });
  return balances;
}

function accountActivity(journal, code, rule) {
  const rows = [];
  Object.keys(journal || {}).forEach((id) => {
    const entry = journal[id] || {}, date = entryDate(entry);
    if (rule.cutoverDate && date && date <= rule.cutoverDate) return;
    const amount = lineBalance(entry, code);
    if (Math.abs(amount) >= 0.005) rows.push({id, date, amount, sourceType: String(entry.sourceType || entry.source || "")});
  });
  return rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.id.localeCompare(b.id));
}

function controlAccountIssues(journal, rules) {
  rules = accountRules(rules);
  return Object.keys(rules).map((code) => {
    const rule = rules[code] || {};
    if (rule.mode !== "clearing") return null;
    const rows = accountActivity(journal, code, rule), balance = money(rows.reduce((sum, row) => sum + row.amount, 0) - Number(rule.expectedBalance || 0));
    if (Math.abs(balance) < 0.5) return null;
    const oldest = rows.find((row) => row.date), newest = [...rows].reverse().find((row) => row.date);
    return {code, balance, outstandingAmount: money(Math.abs(balance)), balanceSide: balance > 0 ? "debit" : "credit", count: rows.length, oldestDate: oldest && oldest.date || "", newestDate: newest && newest.date || "", rule};
  }).filter(Boolean);
}

function discrepancyDate(row) {
  const raw = String(row && row.date || "").slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const at = Number(row && (row.closedAt || row.ts || row.createdAt));
  return at > 0 ? manilaDay(at) : "";
}

function retainedLegacyDiscrepancy(row) {
  return discrepancyDate(row) === LEGACY_DISCREPANCY_CUTOFF && row && row.kind === "cash" && Number(row.variance) < 0 && Math.abs(Math.abs(Number(row.variance)) - 120) < 0.005;
}

function operationalDiscrepancy(row) {
  if (!row || ["reviewed", "legacy_closed"].includes(String(row.status || ""))) return false;
  const date = discrepancyDate(row);
  return (retainedLegacyDiscrepancy(row) || !date || date > LEGACY_DISCREPANCY_CUTOFF) && discrepancyOutstandingAmount(row) > 0.009;
}

function discrepancyOutstandingAmount(row) {
  const original = Math.abs(Number(row && (row.value != null ? row.value : row.variance) || 0));
  if (row && row.remainingAmount != null) return money(Math.max(0, Number(row.remainingAmount) || 0));
  return money(Math.max(0, original - (Number(row && row.resolvedAmount) || 0)));
}

// Converted vouchers represent an existing Finance journal rather than a second cash payment.
// Only recognize the conversion where its immutable links prove the original posting remains.
function voucherPostingEvidence(id, voucher, movements) {
  const standard = movements && movements[`petty_${id}`];
  if (standard) return {kind: "voucher_movement", movementId: `petty_${id}`};
  const conversionId = String(voucher && voucher.conversionMovementId || ""), sourceId = String(voucher && voucher.sourceJournalId || "");
  const active = (movement) => !!movement && !movement.reversalOf && !movement.reversedByMovementId;
  if (conversionId === "journal_adoption") {
    const source = sourceId && movements && movements[sourceId];
    return active(source) && String(source.staffAdvanceConversionId || "") === String(id) ? {kind: "journal_adoption", movementId: sourceId} : null;
  }
  if (!conversionId || conversionId === "controlled_pending") return null;
  const source = sourceId && movements && movements[sourceId], conversion = movements && movements[conversionId];
  return active(source) && active(conversion) && String(source.supplierAdvanceConversionId || "") === conversionId && String(conversion.voucherId || "") === String(id) ? {kind: "journal_conversion", movementId: conversionId} : null;
}

module.exports = {DEFAULT_ACCOUNT_RULES, LEGACY_DISCREPANCY_CUTOFF, accountRules, entryDate, lineBalance, journalBalances, accountActivity, controlAccountIssues, discrepancyDate, retainedLegacyDiscrepancy, operationalDiscrepancy, discrepancyOutstandingAmount, voucherPostingEvidence};
