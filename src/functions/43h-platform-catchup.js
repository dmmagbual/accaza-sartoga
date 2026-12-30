
// Re-key a missed Grab/FoodPanda order from the Payout Reconciliation screen.
// Books revenue + commission + the platform receivable, dated on the real order date.
// Since 29 Sep 2026 the items sold are required: an amount-only entry left the stock it used
// out of the inventory ledger and its cost out of COGS (GF-LATE-* review, 28 Sep 2026). The
// items are stored as the order's line items, so the standard order finalization deducts
// stock and records COGS exactly as for a till sale.
// Since 30 Dec 2026 it also takes the platform discounts, and records withholding tax and VAT on the
// platform's service at the POS Settings rates. Both are worked out here with the till's rules; the
// browser's figures are only a preview. Before this, FoodPanda re-keys overstated the receivable.
// Duplicate-safe via platformRefIndex and the per-platform payout lock. The Platform Payouts tick is
// the authority (platformPayoutAuthority); no manager sign-in is needed.
exports.recordPlatformCatchup = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase();
    const actor = await requirePortalPermission(db, request, ["payouts", "receivables"]);
    const data = request.data || {};
    const channel = financeText(data.channel, 20).toLowerCase();
    if (channel !== "grabfood" && channel !== "foodpanda") throw new HttpsError("invalid-argument", "Channel must be grabfood or foodpanda.");
    const prefix = channel === "grabfood" ? "GF-" : "FP-";
    let ref = financeText(data.platformRef, 60).trim();
    if (!ref) throw new HttpsError("invalid-argument", "Platform order number is required.");
    if (!new RegExp("^" + prefix, "i").test(ref)) ref = prefix + ref;
    const gross = Financial.money(data.gross);
    if (!(gross > 0)) throw new HttpsError("invalid-argument", "Gross amount must be greater than zero.");
    const commission = Financial.money(data.commission);
    if (commission < 0 || commission > gross + 0.009) throw new HttpsError("invalid-argument", "Commission must be between 0 and the gross amount.");
    const dateStr = financeText(data.date, 10);
    const parsedTs = Date.parse(dateStr + "T12:00:00+08:00");
    if (!parsedTs) throw new HttpsError("invalid-argument", "A valid order date (YYYY-MM-DD) is required.");
    if (parsedTs > Date.now() + 86400000) throw new HttpsError("invalid-argument", "Order date cannot be in the future.");
    const reference = financeText(data.reference, 200);
    // download-ok: bounded two platform rows (rate, withholding tax, VAT), under 1 KB, once per re-keyed order.
    const channelSettings = (await db.ref("/posSettings/channels").get()).val();
    let deductions;
    try { deductions = PlatformChannels.deductions(channel, gross, data.discounts, channelSettings, commission); }
    catch (error) { throw new HttpsError("invalid-argument", error.message); }
    // This release sends the items as orderLines, so a server without the discounts refuses the entry
    // instead of dropping them. A page opened before it still sends lineItems.
    const lineItems = await platformEntryLines(db, data.orderLines || data.lineItems);
    const key = platformRefKey(ref);
    return withPlatformPayoutLock(db, channel, actor, async () => {
    const historical = await existingPlatformOrder(db, channel, ref);
    if (historical) throw new HttpsError("already-exists", `${ref} was already recorded (order ${historical.id}). A platform reference can only be used once.`);
    const idxSnap = await db.ref(`/platformRefIndex/${channel}/${key}`).get();
    if (idxSnap.exists()) { const ex = idxSnap.val() || {}; throw new HttpsError("already-exists", `${ref} was already recorded (order ${ex.orderId || "unknown"}). A platform reference can only be used once.`); }
    const approval = await platformPayoutAuthority(db, data, actor, "rekey_platform_order", ref, gross, `rekey_${ref}`, reference);
    const now = Date.now(), net = deductions.net;
    const oid = prefix + "LATE-" + crypto.randomBytes(4).toString("hex").toUpperCase();
    const d = new Date(parsedTs), label = channel === "grabfood" ? "GrabFood" : "FoodPanda";
    const order = {
      id: oid, source: "pos", channel, platformRef: ref,
      name: label + " (late entry)", type: label, payment: label,
      grossPlatform: gross, subtotal: gross, discount: deductions.discount, commission, commissionRate: deductions.commissionRate,
      platformDiscountPct: deductions.discountPct, platformDiscount: deductions.discount, platformDiscountLines: deductions.lines,
      platformMerchantPromo: deductions.merchantPromo, platformDeliveryFeeDiscount: deductions.deliveryFeeDiscount,
      platformWht: deductions.wht, platformWhtRate: deductions.whtRate, platformVat: deductions.vat, platformVatRate: deductions.vatRate,
      // As at the till: the total is the sale after discounts.
      netSalesPlatform: deductions.netSales, netPlatform: net, total: deductions.netSales,
      settlementStatus: "unsettled", payoutId: "",
      status: "Completed", paymentStatus: "confirmed", receivedByCustomer: true,
      lateEntry: true, catchup: true, enteredVia: "payout-rekey", lineItems, items: platformItemText(lineItems),
      reference, catchupBy: actor.uid, catchupByRole: actor.role, catchupApprovalId: approval.id,
      staff: actor.email || actor.role, onDuty: actor.email || actor.role,
      date: d.toLocaleDateString("en-PH", {year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Manila"}),
      time: d.toLocaleTimeString("en-PH", {hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila"}),
      timestamp: parsedTs, completedAt: parsedTs, schemaVersion: 2,
    };
    const accounts = (await db.ref("/cfAccounts").get()).val() || {}, taxSettings = (await db.ref("/taxSettings").get()).val() || {};
    const writes = Object.assign({}, approval.usedWrites, {
      [`orders/${oid}`]: order,
      // Binds the approval to the order it created, so it cannot vouch for any other order.
      [`financialApprovals/${approval.id}/usedForOrderId`]: oid,
      [`operationalAudit/${now}_rekey_${oid}`]: {action: "rekey_platform_order", sourceType: "order", sourceId: oid, platformRef: ref, channel, amount: gross, commission, discounts: deductions.lines, wht: deductions.wht, vat: deductions.vat, net, actorUid: actor.uid, actorRole: actor.role, approvalId: approval.id, reference, orderDate: dateStr, ts: now, schemaVersion: 1},
    });
    await db.ref().update(writes);
    const posted = await postOrderFinancial(db, order, accounts, {uid: actor.uid, role: actor.role}, taxSettings);
    return {orderId: oid, platformRef: ref, gross, discount: deductions.discount, commission, wht: deductions.wht, vat: deductions.vat, net, financialPosted: !posted.skipped, duplicate: posted.duplicate === true};
    });
  },
);
