import { sha256HexAsync } from "../identity.mjs";
import { ClinicError } from "../store.mjs";
import { newHandle, requireRole } from "./utils.mjs";

/**
 * H060 & H062: Simulated non-drug SKU pickup/delivery reservation + out-of-stock alternative branch routing.
 */
export async function placePharmacyOrder(sql, { subjectPersonId, sku, branchId = "BR-MAIN", qty = 1, mode = "PICKUP", acceptAlternate = false, handoverCode = "314159", supplyEndDate = null, now = Date.now() }) {
  const cleanSku = String(sku || "").toUpperCase();
  const cleanBranch = String(branchId || "BR-MAIN").toUpperCase();
  const cleanQty = Math.max(1, Math.trunc(Number(qty) || 1));

  let item = sql.exec("SELECT * FROM h_stock_item WHERE sku = ? AND branch_id = ?", cleanSku, cleanBranch).toArray()[0] ?? null;
  if (!item) throw new ClinicError(404, "SKU_NOT_FOUND", "Synthetic non-drug SKU not found");
  const avail = item.qty_on_hand - item.qty_reserved;

  if (avail < cleanQty) {
    const alt = sql
      .exec("SELECT * FROM h_stock_item WHERE sku = ? AND branch_id != ? AND (qty_on_hand - qty_reserved) >= ? LIMIT 1", cleanSku, cleanBranch, cleanQty)
      .toArray()[0] ?? null;
    if (!alt) throw new ClinicError(409, "OUT_OF_STOCK", "SKU out of stock at all branches");
    if (!acceptAlternate) {
      return {
        ok: false,
        simulated: true,
        reason: "OUT_OF_STOCK_AT_BRANCH",
        alternateBranchId: alt.branch_id,
        alternateAvailable: alt.qty_on_hand - alt.qty_reserved,
        reserved: false
      };
    }
    item = alt;
  }

  sql.exec("UPDATE h_stock_item SET qty_reserved = qty_reserved + ? WHERE sku = ? AND branch_id = ?", cleanQty, item.sku, item.branch_id);
  const id = newHandle("FUL", 6);
  const otpDigest = await sha256HexAsync(`HANDOVER:${id}:${handoverCode}`);
  const batch = `BATCH-DEMO-${item.sku.slice(-4)}`;
  sql.exec(
    `INSERT INTO fulfillment (
       id, subject_person_id, sku, branch_id, mode, qty, status, courier_stage, otp_digest, otp_used_at, batch_code, warranty_until, supply_end_date, created_at, version
     ) VALUES (?, ?, ?, ?, ?, ?, 'RESERVED', ?, ?, NULL, ?, '2027-12-31', ?, ?, 1)`,
    id, subjectPersonId, item.sku, item.branch_id, String(mode).toUpperCase(), cleanQty,
    mode === "DELIVERY" ? "PACKED" : null, otpDigest, batch, supplyEndDate, now
  );
  sql.exec("INSERT INTO stock_event (id, sku, branch_id, delta, reason, at) VALUES (?, ?, ?, ?, 'RESERVE', ?)", newHandle("SE", 6), item.sku, item.branch_id, -cleanQty, now);

  // Check stock-low alert (H109)
  const postAvail = item.qty_on_hand - (item.qty_reserved + cleanQty);
  let lowStockAlertId = null;
  if (postAvail <= item.low_threshold) {
    lowStockAlertId = newHandle("STK", 6);
    sql.exec(
      "INSERT OR IGNORE INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'PHARMACY', 'LOW_STOCK', ?, ?, 1, 'OPEN', ?, ?)",
      lowStockAlertId, `${item.sku}:${item.branch_id}`, `Remaining ${postAvail} <= ${item.low_threshold}`, now + 30 * 60000, now
    );
  }
  return { ok: true, simulated: true, fulfillmentId: id, branchId: item.branch_id, sku: item.sku, status: "RESERVED", batchCode: batch, lowStockAlertId, purchaseExecuted: false };
}

/**
 * H061 & H064: Clinician-governed substitution or refill approval workflow.
 */
export function requestPharmacyApproval(sql, { action = "request", kind = "SUBSTITUTION", targetId, subjectPersonId, requestedItem = "", approvalId = "", decision = "APPROVED", actorRole = "PATIENT", now = Date.now() }) {
  if (action === "decide") {
    requireRole(actorRole, ["CLINICIAN", "SUPERVISOR"]);
    const row = sql.exec("SELECT * FROM approval WHERE id = ?", approvalId).toArray()[0] ?? null;
    if (!row) throw new ClinicError(404, "APPROVAL_NOT_FOUND", "Approval request not found");
    const st = decision === "APPROVED" ? "APPROVED" : "REJECTED";
    sql.exec("UPDATE approval SET status = ?, approved_by = ?, updated_at = ? WHERE id = ?", st, actorRole, now, row.id);
    if (st === "APPROVED" && row.kind === "SUBSTITUTION" && row.requested_item) {
      sql.exec("UPDATE fulfillment SET sku = ?, version = version + 1 WHERE id = ?", row.requested_item, row.target_id);
    }
    return { ok: true, simulated: true, approvalId: row.id, status: st, approvedBy: actorRole };
  }
  const id = newHandle("APR", 6);
  sql.exec(
    "INSERT INTO approval (id, kind, target_id, subject_person_id, status, requested_item, approved_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'PENDING', ?, NULL, ?, ?)",
    id, String(kind).toUpperCase(), String(targetId), subjectPersonId, requestedItem || null, now, now
  );
  return { ok: true, simulated: true, approvalId: id, status: "PENDING" };
}

/**
 * H063: Courier tracking and single-use OTP handover confirmation.
 */
export async function updateDeliveryOrHandover(sql, { fulfillmentId, action = "stage", stage = "EN_ROUTE", otpCode = "", now = Date.now() }) {
  const row = sql.exec("SELECT * FROM fulfillment WHERE id = ?", fulfillmentId).toArray()[0] ?? null;
  if (!row) throw new ClinicError(404, "FULFILLMENT_NOT_FOUND", "Fulfillment order not found");
  if (action === "handover") {
    if (row.otp_used_at !== null) throw new ClinicError(409, "OTP_ALREADY_USED", "Handover OTP already redeemed");
    const digest = await sha256HexAsync(`HANDOVER:${row.id}:${String(otpCode)}`);
    if (digest !== row.otp_digest) throw new ClinicError(403, "INVALID_HANDOVER_OTP", "Handover OTP mismatch");
    sql.exec("UPDATE fulfillment SET otp_used_at = ?, courier_stage = 'DELIVERED', status = 'FULFILLED', version = version + 1 WHERE id = ?", now, row.id);
    return { ok: true, simulated: true, fulfillmentId: row.id, status: "FULFILLED" };
  }
  sql.exec("UPDATE fulfillment SET courier_stage = ?, version = version + 1 WHERE id = ?", String(stage).toUpperCase(), row.id);
  return { ok: true, simulated: true, fulfillmentId: row.id, courierStage: String(stage).toUpperCase() };
}

/**
 * H065, H066, H067, H068, H069, H070, H109
 */
export function registerPlanReminder(sql, { subjectPersonId, reminderCode, scheduleLabel, now = Date.now() }) {
  if (!/^REM-[A-Z0-9-]+$/.test(String(reminderCode || ""))) {
    throw new ClinicError(400, "INVALID_REMINDER_CODE", "Only approved REM-* identifiers allowed; no invented dosing");
  }
  const id = newHandle("PI", 6);
  sql.exec("INSERT INTO plan_item (id, subject_person_id, reminder_code, schedule_label, active, created_at) VALUES (?, ?, ?, ?, 1, ?)", id, subjectPersonId, reminderCode, String(scheduleLabel).slice(0, 60), now);
  return { ok: true, simulated: true, planItemId: id, reminderCode, inventedMedicationDetails: false };
}

export function checkRefillRunway(sql, { fulfillmentId, asOfDate = "2026-12-22", now = Date.now() }) {
  const f = sql.exec("SELECT * FROM fulfillment WHERE id = ?", fulfillmentId).toArray()[0] ?? null;
  if (!f || !f.supply_end_date) return { ok: true, simulated: true, alertCreated: false, reason: "NO_SUPPLY_END_DATE" };
  const daysLeft = Math.round((Date.parse(f.supply_end_date) - Date.parse(asOfDate)) / 86400000);
  if (daysLeft <= 7) {
    const id = newHandle("RFL", 6);
    sql.exec("INSERT OR IGNORE INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'PHARMACY', 'REFILL_RUNWAY', ?, ?, 2, 'OPEN', ?, ?)", id, f.id, `Supply ends in ${daysLeft}d`, now + 3600000, now);
    return { ok: true, simulated: true, alertCreated: true, alertId: id, daysLeft };
  }
  return { ok: true, simulated: true, alertCreated: false, daysLeft };
}

export function getColdChainAdvisory(sql, { sku, branchId = "BR-MAIN", exception = false, now = Date.now() }) {
  const item = sql.exec("SELECT cold_chain_ref FROM h_stock_item WHERE sku = ? AND branch_id = ?", String(sku).toUpperCase(), branchId).toArray()[0] ?? null;
  if (!item) throw new ClinicError(404, "SKU_NOT_FOUND", "SKU not found");
  let excId = null;
  if (exception) {
    excId = newHandle("CLD", 6);
    sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'PHARMACY', 'COLD_CHAIN_EXCEPTION', ?, 'Storage exception queued', 1, 'OPEN', ?, ?)", excId, `${sku}:${branchId}`, now + 900000, now);
  }
  return { ok: true, simulated: true, storageRef: item.cold_chain_ref || "STORE-ROOM-TEMP", exceptionQueued: Boolean(excId), escalationId: excId };
}

export function recordAdherenceCheckin(sql, { subjectPersonId, planItemId, response = "ACKED", optedIn = false, now = Date.now() }) {
  if (!optedIn) throw new ClinicError(403, "CONSENT_REQUIRED", "Adherence check-in requires opt-in consent");
  const id = newHandle("ADH", 6);
  sql.exec("INSERT INTO h_adherence (id, subject_person_id, plan_item_id, response, at) VALUES (?, ?, ?, ?, ?)", id, subjectPersonId, planItemId, String(response).slice(0, 40), now);
  return { ok: true, simulated: true, checkinId: id, careAdjusted: false };
}

export function queueDisposalGuidance(sql, { subjectPersonId = "ANON", now = Date.now() }) {
  const id = newHandle("DSP", 6);
  sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'PHARMACY', 'DISPOSAL_QUERY', ?, 'Return unused supplies to Counter P2', 3, 'OPEN', ?, ?)", id, subjectPersonId, now + 3600000, now);
  return { ok: true, simulated: true, policy: "Bring unused items to Pharmacy Return Desk (Counter P2, fictional policy).", escalationId: id };
}

export function lookupPharmacyReceipt(sql, { fulfillmentId, subjectPersonId }) {
  const f = sql.exec("SELECT id, subject_person_id, sku, branch_id, batch_code, warranty_until, status FROM fulfillment WHERE id = ?", fulfillmentId).toArray()[0] ?? null;
  if (!f) throw new ClinicError(404, "FULFILLMENT_NOT_FOUND", "Receipt not found");
  if (f.subject_person_id !== subjectPersonId) throw new ClinicError(403, "ACCESS_DENIED", "Receipt belongs to another buyer");
  return { ok: true, simulated: true, receipt: f };
}

export function replenishStock(sql, { sku, branchId = "BR-MAIN", qtyAdd = 10, actorRole = "PHARMACY", now = Date.now() }) {
  requireRole(actorRole, ["PHARMACY", "SUPERVISOR"]);
  sql.exec("UPDATE h_stock_item SET qty_on_hand = qty_on_hand + ? WHERE sku = ? AND branch_id = ?", Math.max(1, Number(qtyAdd) || 10), sku, branchId);
  sql.exec("UPDATE escalation SET state = 'CLOSED' WHERE department = 'PHARMACY' AND kind = 'LOW_STOCK' AND subject_id = ?", `${sku}:${branchId}`);
  sql.exec("INSERT INTO stock_event (id, sku, branch_id, delta, reason, at) VALUES (?, ?, ?, ?, 'REPLENISH', ?)", newHandle("SE", 6), sku, branchId, Number(qtyAdd), now);
  const updated = sql.exec("SELECT * FROM h_stock_item WHERE sku = ? AND branch_id = ?", sku, branchId).one();
  return { ok: true, simulated: true, sku, branchId, qtyOnHand: updated.qty_on_hand, alertReset: true };
}
