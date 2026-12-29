"use strict";

// Single source of truth for the double-entry balance tolerance (centavo precision).
// A balanced movement of r2 peso amounts always differs by exactly 0; any real
// imbalance is >= 0.01, so this rejects nothing a 0.009 check accepted.
const BALANCE_EPSILON = 0.005;

function money(value) { return Math.round((Number(value) || 0) * 100) / 100; }
function safe(value) { return String(value == null ? "" : value).trim().slice(0, 160); }
function line(account, debit, credit, label) {
  return {account: safe(account), debit: money(debit), credit: money(credit), label: safe(label)};
}
function totals(lines) {
  return (lines || []).reduce((out, item) => {
    out.debit = money(out.debit + money(item.debit));
    out.credit = money(out.credit + money(item.credit));
    return out;
  }, {debit: 0, credit: 0});
}
function assertBalanced(lines) {
  const sum = totals(lines);
  if (Math.abs(sum.debit - sum.credit) > BALANCE_EPSILON) throw new Error(`Unbalanced financial movement: debit ${sum.debit}, credit ${sum.credit}`);
  return sum;
}
function paymentRows(order) {
  const rows = Array.isArray(order && order.payments) && order.payments.length ? order.payments : [{method: order && order.payment, amount: order && order.total}];
  return rows.map((row) => ({method: safe(row.method || "Unknown"), paymentMethod:safe(row.paymentMethod||row.method||"Unknown"),receivingAccountId:safe(row.receivingAccountId),receivingAccountName:safe(row.receivingAccountName), amount: money(row.amount)})).filter((row) => row.amount > 0);
}
/* Labels are not identity. GCash, G-Cash, Gcash and "G-Cash " are one wallet, so a method name and a
   feed claim are compared with their case, spacing and punctuation removed. The account - and the
   ledger account it is linked to - is what decides where the money lands, never the spelling. */
function methodKey(value) {return safe(value).toLowerCase().replace(/[^a-z0-9]/g, "");}
function accountForMethod(method, accounts) {
  const wanted = methodKey(method); let match = "";
  if (!wanted) return "";
  Object.keys(accounts || {}).forEach((id) => {
    const methods = Array.isArray(accounts[id] && accounts[id].feedMethods) ? accounts[id].feedMethods : [];
    const accountName=safe(accounts[id]&&accounts[id].name).toLowerCase();
    if (methods.some((name) => methodKey(name) === wanted)||(accountName&&wanted.endsWith(` · ${accountName}`))) match = id;
  });
  return match;
}
function accountForPayment(payment,accounts){
  /* A stamped account is the account the money was actually sent to. If that account no longer
     exists the payment is left unmapped - and reported by unmappedOrderPayments - instead of
     silently falling back to whichever account claims the method by feed methods, which would
     attribute money already in one bank to a different one. */
  payment=payment||{};const selected=safe(payment.receivingAccountId);
  if(selected)return accounts&&accounts[selected]?selected:"";
  return accountForMethod(payment.paymentMethod||payment.method,accounts);
}

function activeReceivingAccount(payment, accounts) {
  const id = accountForPayment(payment, accounts);
  const account = id && accounts[id];
  return account && account.active !== false && safe(account.type).toLowerCase() !== "cash" ? id : "";
}

/* Payment routing for an order nobody tenders by hand.

   An online order has no cashier to choose a receiving account, so the customer chooses the bank or
   wallet at checkout. /payment carries one linked Finance account per customer-facing row (bdo, ub,
   bank3, bank4, gcash, maya): the choice is a stable row key resolved here - never a name match,
   never a client-supplied account id - and the row must belong to the payment method the order was
   placed with. The account must exist and still be active, so a crafted request cannot post money
   to an account the shop does not hold, and a row that was switched off after the page loaded is
   refused rather than accepted from a stale browser. The till's own account list is deliberately
   not required: an account the shop links for online customers is the shop's decision, and refusing
   the customer's payment over a till setting would cost a sale. The routing guard reports that
   difference instead. */
const CUSTOMER_PAYMENT_ROWS = ["bdo", "ub", "bank3", "bank4", "gcash", "maya"];
const METHOD_FOR_CUSTOMER_ROW = {bdo: "Bank Transfer", ub: "Bank Transfer", bank3: "Bank Transfer", bank4: "Bank Transfer", gcash: "GCash", maya: "PayMaya"};
function customerPaymentRow(key) {const wanted = safe(key).toLowerCase(); return CUSTOMER_PAYMENT_ROWS.includes(wanted) ? wanted : "";}

/* An account number is the straight identity of a receiving account: GCash, G-Cash and G-cash are
   the same wallet, and only the digits say which account the money reached. Numbers are compared by
   their digits, so spacing, dashes and how a name was typed can never decide where money posts. */
function accountNumber(value) {return String(value == null ? "" : value).replace(/\D/g, "");}
function accountForNumber(rowNumber, accounts) {
  const wanted = accountNumber(rowNumber);
  if (!wanted) return "";
  let match = "";
  Object.keys(accounts || {}).forEach((id) => {if (accountNumber((accounts[id] || {}).number) === wanted) match = id;});
  return match;
}
/* The Finance account a customer-facing payment row pays into: the account linked to the row, or the
   account whose recorded number is the number shown on the row. A link that points at a missing or
   deactivated account is reported as {missing:id} so the caller can tell "nothing is linked" apart
   from "the linked account is gone". */
function receivingAccountForRow(key, paymentSettings, accounts) {
  const row = customerPaymentRow(key), settings = paymentSettings || {}, map = accounts || {};
  if (!row) return null;
  const linked = safe(settings[`${row}AccountId`]);
  if (linked) {
    if (map[linked] && map[linked].active !== false) return {id: linked, name: safe(map[linked].name) || linked};
    return {missing: linked};
  }
  const byNumber = accountForNumber(settings[`${row}Num`], map);
  return byNumber && map[byNumber].active !== false ? {id: byNumber, name: safe(map[byNumber].name) || byNumber} : null;
}
function receivingAccountForCustomerChoice(method, rowKey, paymentSettings, accounts) {
  const row = customerPaymentRow(rowKey), gone = "That payment option is no longer available. Choose another method, or contact us and we will help.";
  if (!row) return {error: "Choose the account you sent the payment to."};
  const settings = paymentSettings || {}, wanted = methodKey(method);
  if (wanted && wanted !== methodKey(METHOD_FOR_CUSTOMER_ROW[row])) return {error: gone};
  if (settings[`${row}Enabled`] === false) return {error: gone};
  const account = receivingAccountForRow(row, settings, accounts);
  if (!account || account.missing) return {error: gone};
  return {id: account.id, name: account.name, method: safe(method)};
}

/* An older cached customer bundle sends no row at all. Its order resolves from the customer-facing
   rows for that method - linked, or identified by the number printed on them - that the till also
   offers. Exactly one account is a decision; none or several cannot be decided here, so nothing is
   stamped and the guard reports it instead of the ledger guessing a bank. */
function receivingAccountForMethodFallback(method, paymentSettings, payMethods, accounts) {
  const wanted = methodKey(method), settings = paymentSettings || {}, map = accounts || {};
  if (!wanted) return null;
  const methodRow = (Array.isArray(payMethods) ? payMethods : []).find((m) => m && m.cash !== true && methodKey(m.name) === wanted);
  if (!methodRow || methodRow.active === false) return null;
  const assigned = Array.isArray(methodRow.accountIds) ? methodRow.accountIds : [], candidates = [];
  CUSTOMER_PAYMENT_ROWS.filter((row) => methodKey(METHOD_FOR_CUSTOMER_ROW[row]) === wanted && settings[`${row}Enabled`] !== false).forEach((row) => {
    const account = receivingAccountForRow(row, settings, map);
    if (!account || account.missing) return;
    if (assigned.length && assigned.indexOf(account.id) < 0) return;
    if (candidates.indexOf(account.id) < 0) candidates.push(account.id);
  });
  if (candidates.length !== 1) return null;
  return {id: candidates[0], name: safe(map[candidates[0]].name) || candidates[0]};
}

function unmappedOrderPayments(order, accounts) {
  order = order || {};
  const status = order.status === "Archived" ? order.prevStatus : order.status;
  const channel = safe(order.channel).toLowerCase();
  if (order.voided || !["Completed", "Received"].includes(status) || (paymentAwaitingVerification(order) && !usesReceivingAccountForReview(order)) || ["grabfood", "foodpanda"].includes(channel)) return [];
  const resolve = paymentAwaitingVerification(order) ? activeReceivingAccount : accountForPayment;
  return paymentRows(order).filter((payment) => payment.method.toLowerCase() !== "cash" && !resolve(payment, accounts || {}));
}
// BIR tax split. The server derives the effective tax from /taxSettings with an
// effective-date wall (sales completed before effectiveAt keep their original
// treatment). Inclusive (default): prices contain the tax — VAT revenue is credited
// net with the VAT portion to liability:output_vat, percentage tax books a balanced
// expense/liability pair. Exclusive: tax is added on top — the menu subtotal is the
// net sale and the collected add-on goes straight to the payable. Refunds reverse the
// same split so the orderNetSales === sourceNetSales audit identity holds on both legs.
function effectiveTaxFor(taxSettings, occurredAt) {
  taxSettings = taxSettings || {};
  if (taxSettings.mode !== "vat" && taxSettings.mode !== "percentage") return null;
  if (Number(taxSettings.effectiveAt || 0) > Number(occurredAt) || Number(occurredAt || 0) <= 0) return null;
  const fallback = taxSettings.mode === "vat" ? 12 : 3;
  const rate = Number(taxSettings.mode === "vat" ? taxSettings.vatRate : taxSettings.percentageRate);
  return {mode: taxSettings.mode, rate: Number.isFinite(rate) && rate > 0 && rate <= 100 ? rate : fallback, inclusive: taxSettings.inclusive !== false};
}
function taxSplit(base, tax) {
  base = money(base);
  const mode = tax && tax.mode;
  if ((mode !== "vat" && mode !== "percentage") || !(base > 0)) return {mode: "", base, rate: 0, taxAmount: 0, net: base, inclusive: true};
  const rate = Number(tax.rate) > 0 ? Number(tax.rate) : (mode === "vat" ? 12 : 3);
  // base is always the amount actually charged. VAT extraction is the same formula
  // whether the tax sat inside the price or was added on top. Percentage tax differs:
  // inclusive carves rate% of the charged amount (the shelf price is the gross sale);
  // exclusive takes rate/(100+rate) because the add-on inflated the collection.
  if (mode === "vat") {const taxAmount = money(base - base / (1 + rate / 100)); return {mode, base, rate, taxAmount, net: money(base - taxAmount), inclusive: tax.inclusive !== false};}
  const inclusive = tax.inclusive !== false;
  const taxAmount = inclusive ? money(base * rate / 100) : money(base * rate / (100 + rate));
  return {mode, base, rate, taxAmount, net: inclusive ? base : money(base - taxAmount), inclusive};
}
// Tax base = the amount actually collected for the sale: customer payment total
// in-store, gross platform sale online (platforms report and remit on gross).
function orderTaxBase(order) {
  order = order || {};
  const channel = safe(order.channel).toLowerCase(), platform = channel === "grabfood" || channel === "foodpanda";
  return money(platform ? (order.grossPlatform != null ? order.grossPlatform : (order.subtotal != null ? order.subtotal : order.total)) : order.total);
}
// VAT-exempt statutory sales (RMC 72-2014): senior/PWD/national-athlete portions
// of the order are exempt from output VAT. The order carries vatExemptSales (the
// exempt charged amount); orders that predate the field derive it from persisted
// statutory discountLines rows — exempt charged = basis × (1 − rate). Merchant
// promos are never exempt, and percentage tax has no exempt concept.
function orderExemptSales(order, tax) {
  if (!tax || tax.mode !== "vat") return 0;
  const base = orderTaxBase(order);
  let exempt = money(order && order.vatExemptSales);
  if (!(exempt > 0) && Array.isArray(order && order.discountLines)) {
    exempt = order.discountLines.reduce((carry, row) => {
      const type = safe(row && row.type).toLowerCase();
      if (type !== "senior" && type !== "pwd" && type !== "athlete") return carry;
      return money(carry + money(money(row && row.basis) * (1 - Number(row && row.rate || 0))));
    }, 0);
  }
  return money(Math.max(0, Math.min(exempt, base)));
}
// VAT relief reversed on a refund leg: the refund's exempt portion carries no VAT,
// mirroring the sale's exempt-aware split so both legs stay cent-exact.
function exemptRefundVat(order, value, tax) {
  if (!tax || tax.mode !== "vat") return 0;
  const base = orderTaxBase(order), exempt = orderExemptSales(order, tax), amount = money(value);
  if (!(exempt > 0) || !(base > 0) || !(amount > 0)) return taxSplit(amount, tax).taxAmount;
  const exemptPart = Math.min(amount, money(amount * exempt / base));
  return taxSplit(money(Math.max(0, amount - exemptPart)), tax).taxAmount;
}
// Output VAT currently attributable to the order after refunds: full VAT less
// the VAT already reversed on refunds. Mirrors the movement math exactly
// (same money() rounding steps) so close/reconciliation never drifts a cent.
function orderOutputVat(order, tax) {
  if (!tax || tax.mode !== "vat") return 0;
  const base = orderTaxBase(order), exempt = orderExemptSales(order, tax), refund = money(order && order.refundAmount);
  const saleVat = taxSplit(money(Math.max(0, base - exempt)), tax).taxAmount;
  return money(Math.max(0, money(saleVat - exemptRefundVat(order, refund, tax))));
}
const PAYMENT_VERIFICATION_ACCOUNT = "asset:payment_verification";
const UNPAID_SALES_LOSS_ACCOUNT = "expense:unpaid_sales_loss";
const CASH_ACCOUNT_PREFIX = "asset:cash_account:";
// Moves only the difference between how a sale was first recorded as paid and how it was really paid.
// Returns null when no account changes (for example only a reference or the notes received).
function paymentSplitCorrection(order, before, after) {
  const net = {}, add = (rows, sign) => (rows || []).forEach((row) => {const account = safe(row.account); net[account] = money((net[account] || 0) + sign * money(row.amount));});
  add(before, -1); add(after, 1);
  const lines = Object.keys(net).sort().filter((account) => Math.abs(net[account]) > 0.009).map((account) => line(account, net[account] > 0 ? net[account] : 0, net[account] < 0 ? -net[account] : 0, "Payment correction"));
  if (!lines.length) return null;
  assertBalanced(lines);
  return {type: "payment_split_correction", sourceType: "order", sourceId: safe(order.id), channel: safe(order.channel || "instore"), amount: totals(lines).debit, lines, cashEntries: cashEntriesForAccountLines(lines, "Payment correction")};
}
function usesReceivingAccountForReview(order) {
  return !!order && order.paymentPostingMode === require("./payment-verification").RECEIVING_ACCOUNT;
}

function cashEntriesForAccountLines(lines, category) {
  return lines.filter((entry) => entry.account.startsWith(CASH_ACCOUNT_PREFIX)).map((entry) => ({
    accountId: entry.account.slice(CASH_ACCOUNT_PREFIX.length), dir: entry.debit > 0 ? "in" : "out",
    amount: money(entry.debit || entry.credit), category, method: entry.label,
  }));
}

function receivingAccountCorrection(order, receipts, accountId) {
  const destination = `${CASH_ACCOUNT_PREFIX}${accountId}`;
  const receipt = receipts[0];
  if (!receipt || receipt.account === destination) return null;
  const lines = [line(destination, receipt.amount, 0, receipt.method), line(receipt.account, 0, receipt.amount, receipt.method)];
  return {type: "payment_receiving_account_correction", sourceType: "order", sourceId: safe(order.id), channel: safe(order.channel || "instore"), amount: receipt.amount, lines, cashEntries: cashEntriesForAccountLines(lines, "Payment receiving account correction")};
}
function paymentAwaitingVerification(order) {
  if (!order) return false;
  if (order.paymentStatus === "pending") return true;
  // A cashier check is evidence for the manager, not final receipt authority. Existing archived
  // cashier-verified sales were accepted as received by owner decision (31 Oct 2026), so only a
  // current/live sale stays in clearing while manager review is outstanding.
  return order.paymentStatus === "cashier_verified" && order.status !== "Archived";
}
// Recognized sale: completed or received and not voided, whatever the payment status (Danilo,
// 29 Oct 2026). Payment verification decides where the money sits, never whether the sale exists.
function recognizedSale(order) {
  const status = order && order.status === "Archived" ? order.prevStatus : order && order.status;
  return !!order && order.voided !== true && ["Completed", "Received"].includes(String(status || ""));
}
// Amount of a sale (in charged-total terms) reversed because its payment was never received.
function unpaidAmount(order) { return money(order && order.unpaidSale && order.unpaidSale.amount); }
function verificationClearing(movementRecord) {
  return money(((movementRecord && movementRecord.lines) || []).reduce((sum, entry) => sum + (safe(entry.account) === PAYMENT_VERIFICATION_ACCOUNT ? money(entry.debit) - money(entry.credit) : 0), 0));
}
// 1060 balance for one source: the net of every movement posted for it (sale, review
// reclassification, cashier/manager deposit, not-received, void). Ledger-derived, never a flag.
function verificationBalance(movements) {
  return money((movements || []).reduce((sum, item) => sum + verificationClearing(item), 0));
}
// Verification (QuickBooks "Bank Deposit" from Undeposited Funds): Dr the receiving bank, Cr 1060,
// for the recorded amount. Like a Xero/QuickBooks deposit, the verifier may choose the account the
// money actually landed in (options.accountId); otherwise the payment's mapped account is used.
// Any small difference is an ordinary Cash Over/Short entry, not posting logic.
function verificationPosting(order, accounts, options) {
  order = order || {}; options = options || {}; const id = safe(order.id); if (!id) throw new Error("Order ID is required.");
  const clearing = money(options.clearing); if (!(clearing > 0)) throw new Error("This sale has no payment awaiting verification.");
  const lines = [], cashEntries = [], warnings = [];
  paymentRows(order).filter((row) => row.method.toLowerCase() !== "cash").forEach((payment, index) => {
    const chosen = safe(options.accountId), accountId = chosen && accounts && accounts[chosen] ? chosen : accountForPayment(payment, accounts || {});
    lines.push(line(accountId ? `asset:cash_account:${accountId}` : `asset:unmapped_payment:${payment.method.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, money(payment.amount), 0, `${payment.method} verified${payment.ref ? ` · ${safe(payment.ref)}` : ""}`));
    if (accountId) {const slug = payment.method.replace(/[^A-Za-z0-9]/g, "") || String(index); cashEntries.push({id: `cfver_${id}_${slug}`, accountId, dir: "in", amount: money(payment.amount), category: `Sale · ${payment.method} (verified)`, method: payment.method});}
    else warnings.push(`No cash-flow account mapping for ${payment.method}.`);
  });
  lines.push(line(PAYMENT_VERIFICATION_ACCOUNT, 0, clearing, "Payment verified"));
  assertBalanced(lines);
  return {type: "payment_verification", sourceType: "order", sourceId: id, channel: safe(order.channel || "instore").toLowerCase(), amount: clearing, lines, cashEntries, warnings};
}
// Move a current cashier-verified sale that was posted straight to a bank back into 1060. The
// original sale remains immutable; final manager verification reverses this classification.
function paymentReviewPosting(order, saleMovement) {
  order = order || {}; saleMovement = saleMovement || {}; const id = safe(order.id); if (!id) throw new Error("Order ID is required.");
  const lines = [], cashEntries = [];
  (saleMovement.lines || []).forEach((entry, index) => {
    const account = safe(entry && entry.account), value = money(money(entry && entry.debit) - money(entry && entry.credit));
    const cashAccount = account.indexOf("asset:cash_account:") === 0;
    const unmappedPayment = account.indexOf("asset:unmapped_payment:") === 0 && account !== "asset:unmapped_payment:balance";
    if (!(value > 0) || (!cashAccount && !unmappedPayment)) return;
    lines.push(line(PAYMENT_VERIFICATION_ACCOUNT, value, 0, "Payment awaiting manager verification"));
    lines.push(line(account, 0, value, "Remove cashier-only verification from receiving account"));
    if (cashAccount) cashEntries.push({id: `cfreview_${id}_${index}`, accountId: account.slice("asset:cash_account:".length), dir: "out", amount: value, category: "Payment moved to manager review", method: "Payment review"});
  });
  const amount = lines.filter((entry) => entry.account === PAYMENT_VERIFICATION_ACCOUNT).reduce((sum, entry) => money(sum + entry.debit), 0);
  if (!(amount > 0)) throw new Error("This sale has no electronic receipt to move into manager review.");
  assertBalanced(lines);
  return {type: "payment_review_reclassification", sourceType: "order", sourceId: id, channel: safe(order.channel || "instore").toLowerCase(), amount, lines, cashEntries, warnings: []};
}
// Payment not received (QuickBooks/Xero credit note + stock write-off): reverse the sale's revenue and
// tax exactly like a refund, credit 1060 instead of cash, and move the sale's cost from COGS to
// 6120 Unpaid Sales Loss (the goods left; stock stays deducted). On a split cash + e-payment sale only
// the unpaid share is reversed, matching Admin's recognized share.
function unpaidSalePosting(order, amount, tax, cogsLines, receipts) {
  order = order || {}; const value = money(amount); if (!(value > 0)) throw new Error("Unpaid amount must be positive.");
  const base = reversalPosting(order, value, "refund", {}, [{method: "Cash", amount: value}], tax);
  const credits = receipts ? receipts.map((receipt) => line(receipt.account, 0, receipt.amount, receipt.method)) : [line(PAYMENT_VERIFICATION_ACCOUNT, 0, value, "Payment not received")];
  const lines = base.lines.filter((entry) => entry.account !== "asset:register_cash").map((entry) => Object.assign({}, entry, {label: String(entry.label || "").replace(/Sales refund/g, "Unpaid sale")})).concat(credits);
  const share = money(order.total) > 0 ? Math.min(1, value / money(order.total)) : 1;
  let cost = 0;
  (cogsLines || []).forEach((entry) => {const debit = money(money(entry && entry.debit) * share), account = safe(entry && entry.account); if (debit > 0 && (/^coa:5\d{3}$/.test(account) || /^cogs:[a-z_]+$/.test(account))) {lines.push(line(account, 0, debit, "Unpaid sale cost moved to loss")); cost = money(cost + debit);}});
  if (cost > 0) lines.push(line(UNPAID_SALES_LOSS_ACCOUNT, cost, 0, "Cost of goods given without payment"));
  assertBalanced(lines);
  return {type: "order_unpaid", sourceType: "order", sourceId: safe(order.id), channel: base.channel, amount: totals(lines).debit, lines, cashEntries: cashEntriesForAccountLines(credits, "Payment not received"), warnings: base.warnings || [], tax: base.tax, unpaidAmount: value, costMovedToLoss: cost};
}
function orderPosting(order, accounts, tax) {
  order = order || {}; const id = safe(order.id); if (!id) throw new Error("Order ID is required.");
  const channel = safe(order.channel || "instore").toLowerCase();
  const platform = channel === "grabfood" || channel === "foodpanda";
  const lines = [], cashEntries = [], warnings = [], paymentReviewReceipts = [];
  let taxStamp = null;
  if (platform) {
    const gross = money(order.grossPlatform != null ? order.grossPlatform : (order.subtotal != null ? order.subtotal : order.total));
    const commission = money(order.commission), discount = money(order.platformDiscount), wht = money(order.platformWht), vat = money(order.platformVat), adsMarketing=money(order.platformAdsMarketing), marketingFee=money(order.platformMarketingFee);
    const hasMappedDiscounts = order.platformMerchantPromo != null || order.platformDeliveryFeeDiscount != null;
    const merchantPromo = hasMappedDiscounts ? money(order.platformMerchantPromo) : 0;
    const deliveryFeeDiscount = hasMappedDiscounts ? money(order.platformDeliveryFeeDiscount) : 0;
    const unmappedDiscount = money(discount - merchantPromo - deliveryFeeDiscount);
    const net = money(order.netPlatform != null ? order.netPlatform : gross - commission - discount - wht - vat - adsMarketing - marketingFee);
    lines.push(line(`asset:platform_receivable:${channel}`, net, 0, "Platform receivable"));
    if (commission) lines.push(line("expense:platform_commission", commission, 0, "Platform commission"));
    if (merchantPromo) lines.push(line("revenue:platform_discount", merchantPromo, 0, "Merchant-funded promo"));
    if (deliveryFeeDiscount) lines.push(line("revenue:platform_discount", deliveryFeeDiscount, 0, "Delivery fee discount"));
    if (unmappedDiscount) lines.push(line("expense:platform_discount", unmappedDiscount, 0, "Legacy/unclassified platform discount"));
    if (adsMarketing) lines.push(line("expense:platform_variance:va_ads", adsMarketing, 0, "Platform marketing / advertisements"));
    if (marketingFee) lines.push(line("expense:platform_variance:va_marketing_success", marketingFee, 0, "Platform marketing fee"));
    if (wht) lines.push(line("asset:withholding_tax", wht, 0, "Withholding tax receivable"));
    if (vat) lines.push(line("expense:platform_service_vat", vat, 0, "Platform service VAT"));
    const debits = totals(lines).debit;
    if (Math.abs(debits - gross) > 0.009) lines.push(line(debits < gross ? "expense:platform_estimate_variance" : "revenue:platform_estimate_variance", debits < gross ? money(gross - debits) : 0, debits > gross ? money(debits - gross) : 0, "Platform estimate rounding/variance"));
    // Platforms set the final price, so platform sales are always tax-inclusive:
    // the reported gross already contains the tax — an exclusive add-on never happens there.
    const split = taxSplit(gross, Object.assign({}, tax, {inclusive: true}));
    if (split.mode === "vat" && split.taxAmount > 0) {
      lines.push(line("revenue:sales", 0, split.net, "Platform net sales (VAT-exclusive)"));
      lines.push(line("liability:output_vat", 0, split.taxAmount, "Output VAT"));
      taxStamp = {mode: split.mode, rate: split.rate, base: split.base, amount: split.taxAmount, inclusive: true};
    } else {
      lines.push(line("revenue:sales", 0, gross, "Platform gross sales"));
      if (split.mode === "percentage" && split.taxAmount > 0) {
        lines.push(line("expense:percentage_tax", split.taxAmount, 0, "Percentage tax"));
        lines.push(line("liability:percentage_tax", 0, split.taxAmount, "Percentage tax payable"));
        taxStamp = {mode: split.mode, rate: split.rate, base: split.base, amount: split.taxAmount, inclusive: true};
      }
    }
  } else {
    const payments = paymentRows(order), total = money(order.total), discount = money(order.discount), loyaltyDiscount = money(order.loyaltyDiscount), prepaidRefund = money(order.preCompletionCashRefund && order.preCompletionCashRefund.amount);
    const gross = money(order.subtotal != null ? order.subtotal : total + discount + loyaltyDiscount);
    const unverified = paymentAwaitingVerification(order);
    const directReview = unverified && usesReceivingAccountForReview(order);
    payments.forEach((payment, index) => {
      const isCash = payment.method.toLowerCase() === "cash";
      if (!isCash && unverified && !directReview) { lines.push(line(PAYMENT_VERIFICATION_ACCOUNT, payment.amount, 0, `${payment.method} awaiting verification`)); return; }
      const accountId = isCash ? "" : directReview ? activeReceivingAccount(payment, accounts) : accountForPayment(payment, accounts);
      const asset = isCash ? "asset:register_cash" : (accountId ? `asset:cash_account:${accountId}` : `asset:unmapped_payment:${payment.method.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`);
      lines.push(line(asset, payment.amount, 0, payment.method));
      if (!isCash && directReview) paymentReviewReceipts.push({method: payment.method, account: asset, amount: payment.amount});
      if (!isCash && accountId) {const slug = payment.method.replace(/[^A-Za-z0-9]/g, "") || String(index); cashEntries.push({id: `cfauto_${id}_${slug}${directReview ? `_${index}` : ""}`, accountId, dir: "in", amount: payment.amount, category: `Sale · ${payment.method}`, method: payment.method});}
      if (!isCash && !accountId) warnings.push(`No cash-flow account mapping for ${payment.method}.`);
    });
    const paid = totals(lines).debit;
    if (prepaidRefund > 0) {
      if (Math.abs(paid - total - prepaidRefund) > 0.009) throw new Error("Confirmed payment, corrected sale, and pre-completion cash refund do not reconcile.");
      lines.push(line(`liability:customer_change_refund:${id}`, 0, prepaidRefund, "Confirmed overpayment due back to customer"));
    } else if (Math.abs(paid - total) > 0.009) lines.push(line(paid < total ? "asset:unmapped_payment:balance" : "revenue:payment_overage", paid < total ? money(total - paid) : 0, paid > total ? money(paid - total) : 0, "Payment allocation difference"));
    if (discount) lines.push(line("expense:customer_discount", discount, 0, "Customer discount"));
    if (loyaltyDiscount) lines.push(line("expense:loyalty_discount", loyaltyDiscount, 0, order.loyaltyRewardId ? `Loyalty reward · ${safe(order.loyaltyRewardId)}` : "Loyalty reward discount"));
    // VAT-exempt statutory portions carry no output VAT: the split runs on the
    // taxable charged amount only, so a fully exempt sale books zero VAT.
    const exempt = tax && tax.mode === "vat" ? orderExemptSales(order, tax) : 0;
    const split = taxSplit(exempt > 0 ? money(Math.max(0, total - exempt)) : total, tax);
    if (split.mode === "vat" && split.taxAmount > 0) {
      // Exclusive: the menu subtotal is already the net sale, so revenue is credited
      // in full and only the collected add-on goes to output VAT.
      lines.push(line("revenue:sales", 0, split.inclusive === false ? gross : money(gross - split.taxAmount), channel === "online" ? "Online net sales (VAT-exclusive)" : "In-store net sales (VAT-exclusive)"));
      lines.push(line("liability:output_vat", 0, split.taxAmount, split.inclusive === false ? "Output VAT (added on top)" : "Output VAT"));
      taxStamp = {mode: split.mode, rate: split.rate, base: split.base, amount: split.taxAmount, inclusive: split.inclusive, exempt};
    } else {
      lines.push(line("revenue:sales", 0, gross, channel === "online" ? "Online order gross sales" : "In-store gross sales"));
      if (split.mode === "percentage" && split.taxAmount > 0) {
        if (split.inclusive === false) {
          // Exclusive: the customer paid this tax on top, so it is a pure payable —
          // no expense pair; revenue stays at the menu subtotal.
          lines.push(line("liability:percentage_tax", 0, split.taxAmount, "Percentage tax payable (added on top)"));
        } else {
          lines.push(line("expense:percentage_tax", split.taxAmount, 0, "Percentage tax"));
          lines.push(line("liability:percentage_tax", 0, split.taxAmount, "Percentage tax payable"));
        }
        taxStamp = {mode: split.mode, rate: split.rate, base: split.base, amount: split.taxAmount, inclusive: split.inclusive};
      }
    }
  }
  const sum = assertBalanced(lines);
  return {type: "order_sale", sourceType: "order", sourceId: id, channel, amount: sum.credit, lines, cashEntries, warnings, tax: taxStamp, ...(paymentReviewReceipts.length ? {paymentReviewReceipts} : {})};
}
function reversalPosting(order, amount, kind, accounts, settlementPayments, tax) {
  order = order || {}; const value = money(amount); if (!(value > 0)) throw new Error("Reversal amount must be positive.");
  const channel = safe(order.channel || "instore").toLowerCase(); const platform = channel === "grabfood" || channel === "foodpanda"; const lines = [], cashEntries = [], warnings = [];
  // Refunds reverse the same tax split as the original sale: the VAT portion
  // comes off output VAT payable (not sales reversal) so sourceNetSales still
  // equals orderNetSales; percentage tax reverses its own pair. Platform sales
  // are always tax-inclusive (the platform set the final price), and exclusive
  // percentage tax reverses only the payable because no expense was ever booked.
  const exempt = !platform && tax && tax.mode === "vat" ? orderExemptSales(order, tax) : 0;
  const exemptPart = exempt > 0 && orderTaxBase(order) > 0 ? Math.min(value, money(value * exempt / orderTaxBase(order))) : 0;
  const split = taxSplit(money(Math.max(0, value - exemptPart)), platform ? Object.assign({}, tax, {inclusive: true}) : tax);
  let taxStamp = null;
  if (split.mode === "vat" && split.taxAmount > 0) {
    lines.push(line("revenue:sales_reversal", money(value - split.taxAmount), 0, kind === "void" ? "Voided sale (net of VAT)" : "Sales refund (net of VAT)"));
    lines.push(line("liability:output_vat", split.taxAmount, 0, "Reverse output VAT"));
    taxStamp = {mode: split.mode, rate: split.rate, base: split.base, amount: split.taxAmount, inclusive: split.inclusive};
  } else if (split.mode === "percentage" && split.inclusive === false && split.taxAmount > 0) {
    lines.push(line("revenue:sales_reversal", split.net, 0, kind === "void" ? "Voided sale (net of added tax)" : "Sales refund (net of added tax)"));
    lines.push(line("liability:percentage_tax", split.taxAmount, 0, "Reverse percentage tax"));
    taxStamp = {mode: split.mode, rate: split.rate, base: split.base, amount: split.taxAmount, inclusive: split.inclusive};
  } else {
    lines.push(line("revenue:sales_reversal", value, 0, kind === "void" ? "Voided sale" : "Sales refund"));
    if (split.mode === "percentage" && split.taxAmount > 0) {
      lines.push(line("liability:percentage_tax", split.taxAmount, 0, "Reverse percentage tax"));
      lines.push(line("expense:percentage_tax", 0, split.taxAmount, "Reverse percentage tax"));
      taxStamp = {mode: split.mode, rate: split.rate, base: split.base, amount: split.taxAmount, inclusive: split.inclusive};
    }
  }
  if (platform) lines.push(line(`asset:platform_receivable:${channel}`, 0, value, "Reduce platform receivable"));
  else {
    let settlements = Array.isArray(settlementPayments) ? settlementPayments.map((row) => ({method: safe(row.method), paymentMethod: safe(row.paymentMethod), receivingAccountId: safe(row.receivingAccountId), receivingAccountName: safe(row.receivingAccountName), amount: money(row.amount)})).filter((row) => row.method && row.amount > 0) : [];
    /* A refund or void must credit the account the money came from. A tender that names only a
       method inherits the account the order itself was paid into; without that, the reversal
       resolves by feed methods and can leave a different bank than the one that received it. */
    const originalPayments = paymentRows(order);
    const withOriginalAccount = (row) => {
      if (safe(row.receivingAccountId)) return row;
      const wanted = safe(row.paymentMethod || row.method).toLowerCase();
      const source = originalPayments.find((p) => safe(p.paymentMethod || p.method).toLowerCase() === wanted) || originalPayments.find((p) => p.method.toLowerCase() === safe(row.method).toLowerCase());
      return source && safe(source.receivingAccountId) ? Object.assign({}, row, {receivingAccountId: source.receivingAccountId, receivingAccountName: source.receivingAccountName}) : row;
    };
    settlements = settlements.map(withOriginalAccount);
    if (!settlements.length) {const payments = originalPayments, cash = payments.find((row) => row.method.toLowerCase() === "cash"), chosen = cash || payments[0] || {method: "Cash"}; settlements = [{method: chosen.method,paymentMethod:chosen.paymentMethod,receivingAccountId:chosen.receivingAccountId,receivingAccountName:chosen.receivingAccountName, amount: value}];}
    if (Math.abs(settlements.reduce((sum, row) => money(sum + row.amount), 0) - value) > 0.009) throw new Error("Refund/void tender allocations must equal the reversal amount.");
    settlements.forEach((chosen) => {if (chosen.method.toLowerCase() === "cash") lines.push(line("asset:register_cash", 0, chosen.amount, "Refund/void settlement")); else { const accountId = accountForPayment(chosen, accounts || {}); lines.push(line(accountId ? `asset:cash_account:${accountId}` : `asset:unmapped_payment:${chosen.method.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, 0, chosen.amount, "Refund/void settlement")); if (accountId) cashEntries.push({id: "", accountId, dir: "out", amount: chosen.amount, category: kind === "void" ? "Void reversal" : "Refund", method: chosen.method}); else warnings.push(`No cash-flow account mapping for ${chosen.method}.`); }});
  }
  assertBalanced(lines);
  return {type: kind === "void" ? "order_void" : "order_refund", sourceType: "order", sourceId: safe(order.id), channel, amount: value, lines, cashEntries, warnings, tax: taxStamp, settlementPayments: Array.isArray(settlementPayments) ? settlementPayments : []};
}
// Website order rejected with "refund due" (Danilo, 3 Nov 2026: keep it Xero-simple). No sale
// exists, but the customer's money is in the shop's bank or wallet, so it is recorded there and
// owed back through 2030 Customer Change / Refund Payable. Paying the refund clears 2030 from the
// same account the money came in to; a manager can still pay it from another account through
// Cash Payments against the same payable.
function rejectionRefundSources(order, amount, accounts) {
  amount = money(amount);
  const rows = paymentRows(order).filter((row) => row.method.toLowerCase() !== "cash" && row.amount > 0);
  const paid = money(rows.reduce((sum, row) => sum + row.amount, 0));
  const use = rows.length && Math.abs(paid - amount) <= .009 ? rows : [Object.assign({}, rows[0] || {method: safe(order && order.payment) || "Unknown"}, {amount})];
  return use.map((row) => {
    const accountId = accountForPayment(row, accounts || {});
    return {accountId, account: accountId ? `asset:cash_account:${accountId}` : `asset:unmapped_payment:${safe(row.method).toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, amount: money(row.amount), method: safe(row.method)};
  });
}
function rejectionRefundDuePosting(order, payableId, amount, accounts) {
  amount = money(amount); if (!(amount > 0)) throw new Error("A refund due must be more than zero.");
  const sources = rejectionRefundSources(order, amount, accounts), liability = `liability:customer_change_refund:${safe(payableId)}`;
  const lines = sources.map((row) => line(row.account, row.amount, 0, `Payment received for rejected order · ${row.method}`)).concat([line(liability, 0, amount, "Refund due to customer for rejected order")]);
  assertBalanced(lines);
  return {lines, sources, liability, amount};
}
function rejectionRefundPaidPosting(due, label) {
  const lines = [line(due.liability, due.amount, 0, "Customer refund paid")].concat(due.sources.map((row) => line(row.account, 0, row.amount, label || `Refund sent · ${row.method}`)));
  assertBalanced(lines);
  return lines;
}
function movement(type, sourceType, sourceId, lines, extra) {
  assertBalanced(lines); return Object.assign({type: safe(type), sourceType: safe(sourceType), sourceId: safe(sourceId), amount: totals(lines).debit, lines, warnings: []}, extra || {});
}

function reverseMovement(original, type, label) {
  original = original || {};
  const lines = (original.lines || []).map((item) => line(item.account, item.credit, item.debit, `${safe(label || "Reverse")} · ${safe(item.label || original.sourceId)}`));
  return movement(type || "movement_reversal", original.sourceType || "unknown", original.sourceId || "", lines, {occurredAt: Number(original.occurredAt || original.postedAt || Date.now()), channel: original.channel || "", reversesMovementId: original.id || ""});
}

function netMovementCorrection(movements, sourceId, type, label) {
  const balances = {};
  // A later cost posting (Dr Cost of Sales / Cr Inventory) follows the stock, not the sale: its own
  // reversal posts when the stock is returned, so netting it here too would cancel it twice.
  (movements || []).filter((item) => item && String(item.sourceId || "") === String(sourceId || "") && item.sourceType !== "orderCostCorrection").forEach((item) => {
    (item.lines || []).forEach((entry) => {const account = safe(entry.account);if (!account) return;balances[account] = money((balances[account] || 0) + money(entry.debit) - money(entry.credit));});
  });
  const lines = Object.keys(balances).sort().filter((account) => Math.abs(balances[account]) > 0.009).map((account) => {
    const balance = balances[account];
    return line(account, balance < 0 ? Math.abs(balance) : 0, balance > 0 ? balance : 0, `${safe(label || "Correct net balance")} · ${account}`);
  });
  if (!lines.length) return null;
  return movement(type || "net_balance_correction", "order", sourceId, lines, {occurredAt: Date.now(), controlReason: "Reverse only the remaining net balance across all source movements"});
}

function postingDifference(before, after, type, sourceId, label) {
  const balances = {};
  [{movement: before, sign: -1}, {movement: after, sign: 1}].forEach((part) => {
    (part.movement && part.movement.lines || []).forEach((entry) => {
      const account = safe(entry.account); if (!account) return;
      balances[account] = money((balances[account] || 0) + part.sign * (money(entry.debit) - money(entry.credit)));
    });
  });
  const lines = Object.keys(balances).sort().filter((account) => Math.abs(balances[account]) > 0.009).map((account) => {
    const delta = balances[account];
    return line(account, delta > 0 ? delta : 0, delta < 0 ? Math.abs(delta) : 0, `${safe(label || "Correct posting")} · ${account}`);
  });
  if (!lines.length) return null;
  return movement(type || "posting_correction", "order", sourceId, lines, {channel: after && after.channel || before && before.channel || ""});
}

function orderNetSales(order, tax) {
  order = order || {};
  const channel=safe(order.channel).toLowerCase(),platform=channel==="grabfood"||channel==="foodpanda";
  const gross = money(platform&&order.grossPlatform!=null?order.grossPlatform:(order.subtotal != null ? order.subtotal : order.total));
  const discount=platform?(order.netSalesPlatform!=null?money(Math.max(0,gross-money(order.netSalesPlatform))):money(order.platformDiscount)):money(money(order.discount)+money(order.loyaltyDiscount));
  const refund = money(money(order.refundAmount) + unpaidAmount(order));
  let net = money(gross - discount - refund);
  if (tax && tax.mode === "vat") {
    // Inclusive: revenue is credited net of VAT, so net sales exclude the remaining
    // output VAT. Exclusive: the menu subtotal is already net, and only the VAT
    // inside a refund left the payable (not revenue), so that VAT is added back.
    net = money(tax.inclusive === false ? net + exemptRefundVat(order, refund, tax) : net - orderOutputVat(order, tax));
  } else if (tax && tax.mode === "percentage" && tax.inclusive === false) {
    // Exclusive percentage tax books revenue at the menu subtotal and refunds
    // reverse it net of the collected add-on, so the tax inside a refund is
    // added back exactly like exclusive VAT.
    net = money(net + money(taxSplit(refund, tax).taxAmount));
  }
  return money(Math.max(0, net));
}

function sourceNetSales(movements, sourceId) {
  let gross = 0, discounts = 0, reversals = 0;
  (movements || []).filter((item) => item && String(item.sourceId || "") === String(sourceId || "")).forEach((item) => {
    (item.lines || []).forEach((entry) => {
      const account = safe(entry.account), debit = money(entry.debit), credit = money(entry.credit);
      if (account === "revenue:sales") gross = money(gross + credit - debit);
      else if (["expense:customer_discount", "expense:platform_discount", "revenue:platform_discount", "expense:loyalty_discount"].includes(account)) discounts = money(discounts + debit - credit);
      else if (account === "revenue:sales_reversal") reversals = money(reversals + debit - credit);
    });
  });
  return money(gross - discounts - reversals);
}

function platformDiscountReclassification(order, originalMovement) {
  order = order || {}; originalMovement = originalMovement || {};
  const legacyAccounts = new Set(["expense:platform_merchant_funded_promo", "expense:platform_delivery_fee_discount"]), credits = [], labels = [];
  (originalMovement.lines || []).forEach((entry) => {
    const account = safe(entry.account), amount = money(money(entry.debit) - money(entry.credit));
    if (!legacyAccounts.has(account) || !(amount > 0)) return;
    credits.push(line(account, 0, amount, `Reclassify ${safe(entry.label || account)} to contra-revenue`));
    labels.push(safe(entry.label || account));
  });
  const total = money(credits.reduce((sum, entry) => sum + entry.credit, 0));
  if (!(total > 0)) return null;
  return movement("sales_discount_reclassification", "order", safe(order.id || originalMovement.sourceId), [line("revenue:platform_discount", total, 0, `Platform sales discounts · ${labels.join(" + ")}`), ...credits], {channel: safe(order.channel || originalMovement.channel), occurredAt: Number(originalMovement.occurredAt || order.timestamp || Date.now()), originalMovementId: safe(originalMovement.id || `sale_${order.id}`), controlReason: "Align platform discounts with Admin net sales without changing cash, receivables, or profit"});
}

/* Rebuild a stored platform payout from its durable payout record. The same
   deterministic payout_<id> movement is used by live settlement and repair. */
function platformPayoutPosting(payout, definitions) {
  payout = payout || {}; definitions = definitions || {};
  const channel = safe(payout.channel).toLowerCase();
  if (channel !== "grabfood" && channel !== "foodpanda") throw new Error("Platform payout channel is invalid.");
  const expected = money(payout.expectedNet), actual = money(payout.actualPayout), allocations = payout.allocations || {}, meta = payout.allocationMeta || {}, refs = payout.allocationRefs || {};
  const loanRepayment = payout.loanRepayment || null;
  const owingApplied = money(payout.owingApplied), owingCreated = money(payout.owing != null ? payout.owing : (actual < 0 ? -actual : 0));
  const lines = [];
  if (actual < 0) lines.push(line(`liability:platform_owing:${channel}`, 0, owingCreated, "Owing to platform (penalties exceeded payout)"));
  else {lines.push(line(`asset:platform_clearing:${channel}`, actual, 0, "Actual payout clearing"));if (owingApplied > 0) lines.push(line(`liability:platform_owing:${channel}`, owingApplied, 0, "Recover prior owing to platform"));}
  Object.keys(allocations).sort().forEach((id) => {const value=money(allocations[id]);if (!(value>0)) return;const def=meta[id]||definitions[id]||{},sourceRef=safe(def.sourceRef||refs[id]),name=safe(def.name||id),label=`${name}${sourceRef?` · ${sourceRef}`:""}`;if(def.type==="revenue")lines.push(line(`revenue:platform_variance:${id}`,0,value,label));else lines.push(line(`expense:platform_variance:${id}`,value,0,label));});
  if (loanRepayment) {const amount=money(loanRepayment.amount),accountCode=safe(loanRepayment.accountCode);if(channel!=="grabfood"||!(amount>0)||!/^23\d{2}$/.test(accountCode))throw new Error("Stored platform loan repayment is invalid.");lines.push(line(`coa:${accountCode}`, amount, 0, `GrabFood loan principal repayment · ${accountCode} ${safe(loanRepayment.accountName)}`));}
  lines.push(line(`asset:platform_receivable:${channel}`, 0, expected, "Settle platform receivable"));
  return movement("platform_payout_settlement", "platformPayout", safe(payout.id), lines, {occurredAt:Number(payout.accountingOccurredAt||payout.settledAt||Date.now()),approvalId:safe(payout.approvalId),approvedBy:safe(payout.approvedBy),reconstructedFromPayoutRecord:payout.reconstructedFromPayoutRecord===true});
}

// Quarterly BIR return figures (2550Q VAT / 2551Q percentage tax) from stored
// financial-close summaries — no order re-reads, so preparation costs nothing
// beyond the close index it already walks. vatPayable = output VAT less the
// input VAT claimed on purchases for the quarter.
function quarterlyTaxFigures(closes, inputVat) {
  const out = {grossSales: 0, vatExemptSales: 0, outputVat: 0, percentageTax: 0, inputVat: money(inputVat), vatPayable: 0, closeCount: 0};
  (Array.isArray(closes) ? closes : []).forEach((close) => {
    out.grossSales = money(out.grossSales + money(close && close.grossSales));
    out.vatExemptSales = money(out.vatExemptSales + money(close && close.vatExemptSales));
    out.outputVat = money(out.outputVat + money(close && close.outputVat));
    out.percentageTax = money(out.percentageTax + money(close && close.percentageTax));
    out.closeCount += 1;
  });
  out.vatPayable = money(Math.max(0, out.outputVat - out.inputVat));
  return out;
}
// A quarter can only be prepared for BIR filing when every close in it is
// reconciled (timing items are fine — they are documented and carried).
// CERTIFIED is the strongest reconciled state, so certified closes pass too.
function quarterCloseGate(closes) {
  const rows = (Array.isArray(closes) ? closes : []).filter(Boolean);
  if (!rows.length) return {ok: false, reason: "NO_RECONCILED_CLOSES"};
  const blocked = rows.filter((row) => !["RECONCILED", "RECONCILED_WITH_TIMING_ITEMS", "CERTIFIED"].includes(safe(row.status)));
  return blocked.length ? {ok: false, reason: "CLOSES_NOT_RECONCILED", blocked: blocked.map((row) => safe(row.closeId || row.id))} : {ok: true};
}

/* Money already paid, credited or otherwise settled against a payable (AP Integrity
   Remediation Plan, step 0.1). paidAmount, the live settlement records and the gap between
   amount and remainingAmount are all checked, so a legacy bill with only one of them set still
   counts. A bill reversed as a whole carries remainingAmount 0 without being paid, so for it
   only paidAmount and live settlements count. */
function payableSettledAmount(row) {
  if (!row) return 0;
  const live = Object.values(row.settlements || {}).reduce((sum, entry) => (entry && entry.status !== "reversed" ? money(sum + money(entry.amount)) : sum), 0);
  const gap = row.status === "reversed" ? 0 : money(money(row.amount) - money(row.remainingAmount != null ? row.remainingAmount : row.amount));
  return money(Math.max(0, money(row.paidAmount), live, gap));
}
function payableHasSettlement(row) { return !!row && (row.status === "paid" || payableSettledAmount(row) > 0.009); }

module.exports = {rejectionRefundSources, rejectionRefundDuePosting, rejectionRefundPaidPosting, PAYMENT_VERIFICATION_ACCOUNT, UNPAID_SALES_LOSS_ACCOUNT, paymentAwaitingVerification, usesReceivingAccountForReview, paymentSplitCorrection, cashEntriesForAccountLines, receivingAccountCorrection, recognizedSale, unpaidAmount, verificationClearing, verificationBalance, verificationPosting, paymentReviewPosting, unpaidSalePosting, payableSettledAmount, payableHasSettlement, BALANCE_EPSILON, money, safe, methodKey, line, totals, assertBalanced, accountForMethod,accountForPayment,receivingAccountForMethodFallback,receivingAccountForCustomerChoice,receivingAccountForRow,accountNumber,accountForNumber,customerPaymentRow,CUSTOMER_PAYMENT_ROWS,METHOD_FOR_CUSTOMER_ROW,unmappedOrderPayments, effectiveTaxFor, taxSplit, orderTaxBase, orderExemptSales, orderOutputVat, orderPosting, reversalPosting, movement, reverseMovement, netMovementCorrection, postingDifference, orderNetSales, sourceNetSales, platformDiscountReclassification, platformPayoutPosting, quarterlyTaxFigures, quarterCloseGate};
