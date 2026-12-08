// Read only the posted journal entries belonging to one cash voucher or purchase.
exports.getSourceJournal = onCall(
  {region: ORDER_REGION, enforceAppCheck: ENFORCE_APP_CHECK, timeoutSeconds: 30, memory: "256MiB"},
  async (request) => {
    const db = getDatabase(), data = request.data || {};
    const type = String(data.type || "");
    if (!["voucher", "purchase"].includes(type)) throw new HttpsError("invalid-argument", "Choose a voucher or purchase.");
    await requirePortalPermission(db, request, [type === "voucher" ? "petty" : "purchases"]);
    const id = financeKey(data.id, "Document ID");
    const documentPath = type === "voucher" ? "pettyCashVouchers" : "purchaseInvoices";
    const documentSnap = await db.ref(`/${documentPath}/${id}`).get();
    if (!documentSnap.exists()) throw new HttpsError("not-found", "The document was not found.");
    const document = documentSnap.val() || {};
    const sources = [{id, types: [type === "voucher" ? "pettyVoucher" : "purchaseInvoice"]}];
    const extraIds = [], batchIds = new Set();
    let incomplete = false;
    if (type === "purchase" && document.payableId) {
      const payableId = financeKey(document.payableId, "Payable ID");
      const payable = (await db.ref(`/payables/${payableId}`).get()).val() || {};
      if (payable.purchaseInvoiceId === id) {
        sources.push({id: payableId, types: ["payable", "payables"]});
        const settlements = Object.values(payable.settlements || {}).filter((row) => row && row.batchId).slice(0, 101);
        if (settlements.length > 100) incomplete = true;
        const batches = await Promise.all(settlements.slice(0, 100).map(async (row) => {
          const batchId = financeKey(row.batchId, "Batch ID");
          const movement = (await db.ref(`/financialMovements/${batchId}`).get()).val() || {};
          const liability = payable.liabilityAccount || `liability:payable:${payableId}`;
          const linked = movement.sourceType === "payableBatch" && movement.sourceId === batchId &&
            movement.type === "payable_paid_batch" && Array.isArray(movement.lines) &&
            movement.lines.some((line) => line.account === liability && Number(line.debit) === Number(row.amount));
          return linked ? batchId : null;
        }));
        batches.forEach((batchId) => { if (batchId) { extraIds.push(batchId); batchIds.add(batchId); } else incomplete = true; });
      } else incomplete = true;
    }
    if (type === "voucher" && document.conversionMovementId && document.conversionMovementId !== "controlled_pending" && !document.sourceJournalId) incomplete = true;
    if (type === "voucher" && document.conversionMovementId === "controlled_pending") incomplete = true;
    if (type === "voucher" && document.conversionMovementId === "journal_adoption" && document.sourceJournalId) {
      const originalId = financeKey(document.sourceJournalId, "Original journal ID");
      const adoption = (await db.ref(`/staffAdvanceJournalAdoptions/${originalId}`).get()).val() || {};
      if (adoption.voucherId === id && adoption.originalMovementId === originalId) extraIds.push(originalId);
      else incomplete = true;
    }
    if (type === "voucher" && document.conversionMovementId && document.conversionMovementId !== "journal_adoption" && document.sourceJournalId) {
      const originalId = financeKey(document.sourceJournalId, "Original journal ID");
      const conversionId = financeKey(document.conversionMovementId, "Conversion ID");
      const [conversionSnap, movementSnap] = await Promise.all([
        db.ref(`/suspenseAdvanceConversions/${originalId}`).get(),
        db.ref(`/financialMovements/${conversionId}`).get(),
      ]);
      const conversion = conversionSnap.val() || {}, movement = movementSnap.val() || {};
      if (conversion.voucherId === id && conversion.movementId === conversionId &&
          movement.voucherId === id && movement.sourceId === originalId) extraIds.push(originalId, conversionId);
      else incomplete = true;
    }
    const snapshots = await Promise.all(sources.map((source) =>
      db.ref("/financialMovements").orderByChild("sourceId").equalTo(source.id).limitToFirst(101).get()
    ));
    const ids = [...extraIds];
    let truncated = false;
    snapshots.forEach((snapshot, index) => {
      if (snapshot.numChildren() > 100) truncated = true;
      snapshot.forEach((child) => {
        const value = child.val() || {};
        if (sources[index].types.includes(value.sourceType)) ids.push(child.key);
      });
    });
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length > 100) truncated = true;
    const selected = uniqueIds.slice(0, 100);
    const [journals, reviews] = await Promise.all([
      Promise.all(selected.map((key) => db.ref(`/books/journal/${key}`).get())),
      Promise.all(selected.map((key) => db.ref(`/books/reviewQueue/${key}`).get())),
    ]);
    const codes = [...new Set(journals.flatMap((snap) => {
      const entry = snap.val() || {};
      return (Array.isArray(entry.lines) ? entry.lines : []).map((line) => String(line.code || "")).filter((code) => /^[0-9]{1,12}$/.test(code));
    }))];
    const chartSnapshots = await Promise.all(codes.map((code) => db.ref(`/booksChart/${code}`).get()));
    const chart = Object.fromEntries(codes.map((code, index) => [code, chartSnapshots[index].val() || {}]));
    const entries = [], missing = [];
    journals.forEach((snap, index) => {
      const entry = snap.val();
      if (!entry) { missing.push(selected[index]); return; }
      entries.push({
        id: selected[index], date: entry.date || "", ref: entry.ref || "", memo: entry.memo || "",
        needsReview: reviews[index].exists(), batch: batchIds.has(selected[index]),
        reversalOf: entry.reversalOf || "", correctsMovementId: entry.correctsMovementId || "",
        lines: (Array.isArray(entry.lines) ? entry.lines : []).map((line) => ({
          code: String(line.code || ""), name: String((chart[String(line.code || "")] || {}).name || ""),
          debit: Number(line.debit) || 0, credit: Number(line.credit) || 0,
        })),
      });
    });
    return {entries, missing: missing.length, truncated, incomplete};
  },
);
