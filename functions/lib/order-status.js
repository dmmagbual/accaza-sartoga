"use strict";

const {REJECTION_OUTCOMES, MANAGER_ROLES} = require("./order-service");

const MUTABLE = new Set(["Pending", "Confirmed", "Preparing", "Ready", "Rejected"]);
const TARGETS = new Set([...MUTABLE, "Completed"]);
const TERMINAL = new Set(["Completed", "Received"]);

function cleanKey(value, label) {
  const key = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{1,160}$/.test(key)) throw Object.assign(new Error(`${label} is invalid.`), {code: "invalid-argument"});
  return key;
}

function normalizeStatus(value) {
  const status = String(value || "").trim();
  return TARGETS.has(status) ? status : "";
}

function canTransition(from, to) {
  if (from === to) return true;
  if (TERMINAL.has(from)) return false;
  return MUTABLE.has(from) && TARGETS.has(to);
}

function raise(options, code, message) {
  if (options && typeof options.error === "function") throw options.error(code, message);
  throw Object.assign(new Error(message), {code});
}

async function updateOrderStatusCommand(options) {
  const {db, actor, data, activeOrderProjection, shouldProjectOrder} = options;
  let orderId, requestId;
  try {
    orderId = cleanKey(data && data.orderId, "Order ID");
    requestId = cleanKey(data && data.requestId, "Request ID");
  } catch (error) {
    raise(options, error.code || "invalid-argument", error.message);
  }
  const targetStatus = normalizeStatus(data && data.status);
  if (!targetStatus) raise(options, "invalid-argument", "Order status is invalid.");
  const expectedStatus = String(data && data.expectedStatus || "").trim();
  const rejectionOutcome = String(data && data.rejectionOutcome || "").trim();
  const now = Date.now(), commandRef = db.ref(`/orderStatusCommands/${requestId}`);
  let commandConflict = false, commandAlreadyApplied = false;
  await commandRef.transaction((current) => {
    if (current) {
      if (current.orderId !== orderId || current.targetStatus !== targetStatus || current.actorUid !== actor.uid) commandConflict = true;
      else if (current.status === "applied") commandAlreadyApplied = true;
      return current;
    }
    return {requestId, orderId, targetStatus, actorUid: actor.uid, actorRole: actor.role, status: "processing", createdAt: now, schemaVersion: 1};
  }, undefined, false);
  if (commandConflict) raise(options, "already-exists", "That status request ID was already used for another command.");
  if (commandAlreadyApplied) return {orderId, status: targetStatus, duplicate: true};

  const orderRef = db.ref(`/orders/${orderId}`);
  let result = null, updatedOrder = null;
  try {
    // Read-modify-write instead of a transaction. The Admin SDK can invoke a
    // transaction's update function with null on its first pass even when the
    // order exists (cold instance / uncached read); returning undefined there
    // aborts the whole transaction and false-negatives as "Order not found".
    // Reading once with get() and committing via an atomic multi-path update()
    // avoids that footgun. Idempotency is still guaranteed by the
    // orderStatusCommands/{requestId} claim taken above, and expectedStatus
    // rejects stale transitions.
    const snap = await orderRef.get();
    if (!snap.exists()) raise(options, "not-found", "Order not found.");
    const current = snap.val() || {};
    const from = String(current.status || "Pending");
    const websiteOrder = current.source === "online" || current.channel === "online";
    // A website order rejected before outcomes existed may have one recorded now (Rejected -> Rejected).
    const recordingOutcome = from === "Rejected" && targetStatus === "Rejected" && websiteOrder && !current.rejection && !!rejectionOutcome;
    if (from === targetStatus && !recordingOutcome) {
      result = {orderId, fromStatus: from, status: targetStatus, duplicate: true};
      updatedOrder = current;
    } else {
      if (expectedStatus && expectedStatus !== from) raise(options, "aborted", `Order changed from ${expectedStatus} to ${from}. Refresh and try again.`);
      if (!canTransition(from, targetStatus)) raise(options, "failed-precondition", `Order cannot move from ${from} to ${targetStatus}.`);
      const requiresShiftCapture = ["Preparing", "Ready", "Completed"].includes(targetStatus);
      if (websiteOrder && requiresShiftCapture && (!current.shiftId || current.posCaptured !== true || !["cashier_verified", "manager_validated", "confirmed"].includes(current.paymentStatus))) {
        raise(options, "failed-precondition", "Cashier verification and POS shift acceptance are required before preparing or completing this website order.");
      }
      // Rejecting a website order records what happens to the customer's money; reopening one
      // clears that choice, unless its refund was already recorded as paid.
      let rejection;
      if (websiteOrder && targetStatus === "Rejected") {
        if (!REJECTION_OUTCOMES.has(rejectionOutcome)) raise(options, "invalid-argument", "Choose what happens to the customer's payment: payment not found, or refund due.");
        // A payment someone already confirmed was received cannot be written off as not found.
        if (rejectionOutcome === "payment_not_found" && ["cashier_verified", "manager_validated", "confirmed"].includes(current.paymentStatus)) raise(options, "failed-precondition", "This payment was already verified as received, so the customer is owed a refund. Choose refund due.");
        rejection = {outcome: rejectionOutcome, at: now, byUid: actor.uid, byRole: actor.role, schemaVersion: 1};
        if (rejectionOutcome === "refund_due") Object.assign(rejection, {refundStatus: "owed", refundAmount: Math.round((Number(current.total) || 0) * 100) / 100});
      } else if (from === "Rejected" && current.rejection) {
        if (current.rejection.refundStatus === "paid") raise(options, "failed-precondition", "This order's refund is already recorded as paid, so it cannot be reopened.");
        if (current.rejection.outcome === "refund_due" && !MANAGER_ROLES.has(actor.role)) raise(options, "permission-denied", "A refund is owed on this order. Only a manager can reopen it.");
        rejection = null;
      }
      updatedOrder = Object.assign({}, current, {
        status: targetStatus,
        statusUpdatedAt: now,
        statusUpdatedBy: actor.uid,
        statusUpdatedRole: actor.role,
        statusCommandId: requestId,
      });
      if (rejection) updatedOrder.rejection = rejection;
      else if (rejection === null) delete updatedOrder.rejection;
      const history = Object.assign({}, current.statusHistory || {});
      history[requestId] = Object.assign({from, to: targetStatus, at: now, actorUid: actor.uid, actorRole: actor.role}, rejection ? {rejectionOutcome: rejection.outcome} : {});
      updatedOrder.statusHistory = history;
      result = {orderId, fromStatus: from, status: targetStatus, duplicate: false};
    }

    const writes = {
      [`orderStatusCommands/${requestId}/status`]: "applied",
      [`orderStatusCommands/${requestId}/appliedAt`]: Date.now(),
      [`orderStatusCommands/${requestId}/duplicate`]: result.duplicate,
      [`orderStatusCommands/${requestId}/fromStatus`]: result.fromStatus,
    };
    if (!result.duplicate) {
      const path = `orders/${orderId}`;
      if (updatedOrder.paymentPostingMode === require("./payment-verification").RECEIVING_ACCOUNT) {
        ["status", "statusUpdatedAt", "statusUpdatedBy", "statusUpdatedRole", "statusCommandId"].forEach((field) => { writes[`${path}/${field}`] = updatedOrder[field]; });
        writes[`${path}/statusHistory/${requestId}`] = updatedOrder.statusHistory[requestId];
        if (targetStatus === "Rejected" || result.fromStatus === "Rejected") writes[`${path}/rejection`] = updatedOrder.rejection || null;
      } else writes[`orders/${orderId}`] = updatedOrder;
    }
    if (typeof shouldProjectOrder === "function" && typeof activeOrderProjection === "function") {
      const activeShift = (await db.ref(require("./event-register").activePath(updatedOrder.shiftId)).get()).val() || null;
      writes[`activeOrders/${orderId}`] = shouldProjectOrder(updatedOrder, activeShift) ? activeOrderProjection(updatedOrder) : null;
    }
    if (updatedOrder.ownerUid) writes[`customerOrders/${updatedOrder.ownerUid}/${orderId}/status`] = targetStatus;
    if (!result.duplicate) writes[`operationalAudit/${now}_${requestId}`] = {
      action: "update_order_status", sourceType: "order", sourceId: orderId,
      actorUid: actor.uid, actorRole: actor.role, previousStatus: result.fromStatus,
      status: targetStatus, requestId, ts: now, schemaVersion: 1,
      ...(updatedOrder.rejection && result.status === "Rejected" ? {rejectionOutcome: updatedOrder.rejection.outcome} : {}),
    };
    await db.ref().update(writes);
    return result;
  } catch (error) {
    try { await commandRef.update({status: "failed", failedAt: Date.now(), errorCode: String(error && error.code || "internal").slice(0, 80)}); } catch (_ignored) {}
    throw error;
  }
}

module.exports = {MUTABLE, TARGETS, TERMINAL, normalizeStatus, canTransition, updateOrderStatusCommand};
