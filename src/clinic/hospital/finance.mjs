import { ClinicError } from "../store.mjs";
import { buildWatermarkedPdf, formatPaiseINR, newHandle, requireRole } from "./utils.mjs";

/**
 * H071: Itemized estimate in integer paise with version-bound simulated sign-off.
 */
export function createEstimate(sql, { subjectPersonId, lines = [], depositPaise = 10000, now = Date.now() }) {
  if (!Array.isArray(lines) || lines.length === 0) throw new ClinicError(400, "EMPTY_ESTIMATE", "At least one line item required");
  let totalPaise = 0;
  for (const l of lines) {
    const amt = Math.trunc(Number(l.amountPaise));
    if (!Number.isFinite(amt) || amt < 0) throw new ClinicError(400, "INVALID_AMOUNT", "Line amounts must be non-negative integer paise");
    totalPaise += amt;
  }
  const id = newHandle("EST", 6);
  sql.exec(
    "INSERT INTO estimate (id, subject_person_id, lines_json, total_paise, deposit_paise, status, signed_version, version, created_at) VALUES (?, ?, ?, ?, ?, 'DRAFT', NULL, 1, ?)",
    id, subjectPersonId, JSON.stringify(lines), totalPaise, Math.trunc(Number(depositPaise) || 0), now
  );
  return { ok: true, simulated: true, estimateId: id, totalPaise, totalFormatted: formatPaiseINR(totalPaise), version: 1, status: "DRAFT" };
}

export function signEstimate(sql, { estimateId, subjectPersonId, expectedVersion }) {
  const est = sql.exec("SELECT * FROM estimate WHERE id = ? AND subject_person_id = ?", estimateId, subjectPersonId).toArray()[0] ?? null;
  if (!est) throw new ClinicError(404, "ESTIMATE_NOT_FOUND", "Estimate not found");
  if (Number(expectedVersion) !== est.version) throw new ClinicError(409, "VERSION_CONFLICT", "Estimate version changed; review again before signing");
  sql.exec("UPDATE estimate SET status = 'SIGNED', signed_version = ?, version = version + 1 WHERE id = ?", est.version, est.id);
  return { ok: true, simulated: true, estimateId: est.id, status: "SIGNED", signedVersion: est.version };
}

/**
 * H072, H073, H082: Local sandbox payment intent (NO external payment URL), idempotent settlement & retry suppression.
 */
export function createSandboxPaymentIntent(sql, { subjectPersonId, estimateId = null, method = "UPI", amountPaise, idempotencyKey, now = Date.now() }) {
  const m = String(method || "UPI").toUpperCase();
  if (!["UPI", "CARD", "WALLET", "NETBANKING"].includes(m)) throw new ClinicError(400, "INVALID_PAYMENT_METHOD", "Unsupported sandbox method");
  const existing = sql.exec("SELECT * FROM h_payment_intent WHERE idempotency_key = ?", String(idempotencyKey)).toArray()[0] ?? null;
  if (existing) {
    if (existing.status === "SETTLED") return { ok: true, simulated: true, duplicate: true, suppressedRetry: true, intent: existing };
    return { ok: true, simulated: true, duplicate: true, suppressedRetry: false, intent: existing };
  }
  const id = newHandle("PI", 6);
  const amt = Math.max(0, Math.trunc(Number(amountPaise) || 0));
  sql.exec(
    "INSERT INTO h_payment_intent (id, subject_person_id, estimate_id, method, amount_paise, status, attempts, receipt_doc_id, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, 'CREATED', 0, NULL, ?, ?)",
    id, subjectPersonId, estimateId, m, amt, String(idempotencyKey), now
  );
  return { ok: true, simulated: true, duplicate: false, externalUrl: null, sandboxOnly: true, intentId: id, method: m, amountPaise: amt };
}

export function settleSandboxPayment(sql, { intentId, outcome = "SETTLED", now = Date.now() }) {
  const pi = sql.exec("SELECT * FROM h_payment_intent WHERE id = ?", intentId).toArray()[0] ?? null;
  if (!pi) throw new ClinicError(404, "INTENT_NOT_FOUND", "Payment intent not found");
  if (pi.status === "SETTLED") return { ok: true, simulated: true, duplicate: true, intentId: pi.id, status: "SETTLED", receiptDocId: pi.receipt_doc_id };
  if (outcome === "FAILED") {
    sql.exec("UPDATE h_payment_intent SET status = 'FAILED', attempts = attempts + 1 WHERE id = ?", pi.id);
    return { ok: true, simulated: true, intentId: pi.id, status: "FAILED", retryAllowed: true };
  }
  const docId = newHandle("RCP", 6);
  sql.exec("INSERT INTO h_doc_store (id, subject_person_id, doc_type, title, content_json, created_at) VALUES (?, ?, 'SANDBOX_RECEIPT', ?, ?, ?)", docId, pi.subject_person_id, `Sandbox Receipt ${pi.id}`, JSON.stringify({ lines: [`Amount: ${formatPaiseINR(pi.amount_paise)}`, `Method: ${pi.method}`, "NO REAL MONEY COLLECTED"] }), now);
  sql.exec("UPDATE h_payment_intent SET status = 'SETTLED', attempts = attempts + 1, receipt_doc_id = ? WHERE id = ?", docId, pi.id);
  sql.exec("INSERT INTO ledger_entry (id, subject_person_id, entry_type, amount_paise, ref, reverses_id, bank_ref, created_at) VALUES (?, ?, 'PAYMENT', ?, ?, NULL, ?, ?)", newHandle("LED", 6), pi.subject_person_id, -pi.amount_paise, pi.id, `SIMBANK-${pi.id}`, now);
  return { ok: true, simulated: true, duplicate: false, intentId: pi.id, status: "SETTLED", receiptDocId: docId, realMoneyMoved: false };
}

/**
 * H074 & H075: Deposit balance reminder + partial/EMI/aid routing (no lending decisions).
 */
export function checkDepositReminder({ chargedPaise, paidPaise }) {
  const bal = Math.max(0, Math.trunc(Number(chargedPaise) || 0) - Math.trunc(Number(paidPaise) || 0));
  return { ok: true, simulated: true, balancePaise: bal, reminderNeeded: bal > 0 };
}

export function routeFinancialAid(sql, { subjectPersonId, partialPaise = 0, reason = "EMI_REVIEW", now = Date.now() }) {
  const id = newHandle("AID", 6);
  sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'REVENUE', 'FIN_AID_REVIEW', ?, ?, 2, 'OPEN', ?, ?)", id, subjectPersonId, `${reason}: partial=${formatPaiseINR(partialPaise)}`, now + 86400000, now);
  return { ok: true, simulated: true, reviewId: id, lendingDecisionMade: false };
}

/**
 * H076, H077, H078, H083: Mock insurance pre-auth, TPA deficiency query, cashless/copay balanced breakdown, corporate check.
 */
export function submitMockClaim(sql, { subjectPersonId, panelId = "PNL-CARE", requestedPaise = 100000, now = Date.now() }) {
  const id = newHandle("CLM", 6);
  sql.exec(
    "INSERT INTO claim (id, subject_person_id, panel_id, status, requested_paise, approved_paise, copay_paise, uncovered_paise, missing_docs_json, submitted_docs_json, created_at, updated_at) VALUES (?, ?, ?, 'PENDING', ?, 0, 0, 0, '[]', '[]', ?, ?)",
    id, subjectPersonId, panelId, Math.trunc(Number(requestedPaise) || 0), now, now
  );
  return { ok: true, simulated: true, claimId: id, status: "PENDING" };
}

export function updateMockClaim(sql, { claimId, status, missingDocs = [], submittedDoc = "", copayPaise = 0, approvedPaise = 0, now = Date.now() }) {
  const c = sql.exec("SELECT * FROM claim WHERE id = ?", claimId).toArray()[0] ?? null;
  if (!c) throw new ClinicError(404, "CLAIM_NOT_FOUND", "Claim not found");
  const cleanSt = String(status || c.status).toUpperCase();
  if (!["PENDING", "QUERY", "APPROVED", "DENIED"].includes(cleanSt)) throw new ClinicError(400, "INVALID_CLAIM_STATUS", "Unsupported claim status");
  const missing = missingDocs.length ? missingDocs : JSON.parse(c.missing_docs_json || "[]");
  const submitted = JSON.parse(c.submitted_docs_json || "[]");
  if (submittedDoc) submitted.push(String(submittedDoc));
  const app = cleanSt === "APPROVED" ? Math.trunc(Number(approvedPaise) || 0) : c.approved_paise;
  const cop = cleanSt === "APPROVED" ? Math.trunc(Number(copayPaise) || 0) : c.copay_paise;
  const uncov = cleanSt === "APPROVED" ? Math.max(0, c.requested_paise - app - cop) : c.uncovered_paise;
  sql.exec(
    "UPDATE claim SET status = ?, approved_paise = ?, copay_paise = ?, uncovered_paise = ?, missing_docs_json = ?, submitted_docs_json = ?, updated_at = ? WHERE id = ?",
    cleanSt, app, cop, uncov, JSON.stringify(missing), JSON.stringify(submitted), now, c.id
  );
  return { ok: true, simulated: true, claimId: c.id, status: cleanSt, requestedPaise: c.requested_paise, approvedPaise: app, copayPaise: cop, uncoveredPaise: uncov, balanced: app + cop + uncov === c.requested_paise };
}

/**
 * H079, H080, H081, H084: Interim IPD bill, 3-doc discharge bundle, refund reversal tracking, billing disputes.
 */
export function getInterimIpdBill(sql, { subjectPersonId }) {
  const rows = sql.exec("SELECT id, entry_type, amount_paise, ref, created_at FROM ledger_entry WHERE subject_person_id = ? ORDER BY created_at ASC", subjectPersonId).toArray();
  const netPaise = rows.reduce((a, r) => a + r.amount_paise, 0);
  return { ok: true, simulated: true, itemCount: rows.length, netPaise, netFormatted: formatPaiseINR(netPaise), lines: rows };
}

export function trackRefundReversal(sql, { subjectPersonId, originalEntryId, bankRef = "SIM-NEFT-001", now = Date.now() }) {
  const orig = sql.exec("SELECT * FROM ledger_entry WHERE id = ? AND subject_person_id = ?", originalEntryId, subjectPersonId).toArray()[0] ?? null;
  if (!orig) throw new ClinicError(404, "LEDGER_ENTRY_NOT_FOUND", "Original entry not found");
  const existing = sql.exec("SELECT * FROM ledger_entry WHERE reverses_id = ?", orig.id).toArray()[0] ?? null;
  if (existing) return { ok: true, simulated: true, duplicate: true, reversalId: existing.id, bankRef: existing.bank_ref };
  const id = newHandle("REV", 6);
  sql.exec(
    "INSERT INTO ledger_entry (id, subject_person_id, entry_type, amount_paise, ref, reverses_id, bank_ref, created_at) VALUES (?, ?, 'REVERSAL', ?, ?, ?, ?, ?)",
    id, subjectPersonId, -orig.amount_paise, `REV:${orig.id}`, orig.id, String(bankRef), now
  );
  return { ok: true, simulated: true, duplicate: false, reversalId: id, bankRef };
}

export function openBillingDispute(sql, { subjectPersonId, ledgerEntryId, reason, action = "open", disputeId = "", resolution = "", actorRole = "PATIENT", now = Date.now() }) {
  if (action === "resolve") {
    requireRole(actorRole, ["BILLING", "SUPERVISOR"]);
    sql.exec("UPDATE dispute SET status = 'RESOLVED', resolution = ? WHERE id = ?", String(resolution || "Reviewed").slice(0, 200), disputeId);
    return { ok: true, simulated: true, disputeId, status: "RESOLVED" };
  }
  const id = newHandle("DSP", 6);
  sql.exec("INSERT INTO dispute (id, subject_person_id, ledger_entry_id, reason, status, resolution, created_at) VALUES (?, ?, ?, ?, 'OPEN', NULL, ?)", id, subjectPersonId, ledgerEntryId, String(reason).slice(0, 200), now);
  sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'REVENUE', 'BILLING_DISPUTE', ?, ?, 2, 'OPEN', ?, ?)", newHandle("ESC", 6), id, String(reason).slice(0, 100), now + 7200000, now);
  return { ok: true, simulated: true, disputeId: id, status: "OPEN" };
}

export function verifyCorporateBilling(sql, { employerCode, panelId = "PNL-ACME" }) {
  const p = sql.exec("SELECT * FROM panel WHERE id = ? AND payer_type = 'CORPORATE'", panelId).toArray()[0] ?? null;
  if (!p) throw new ClinicError(404, "PANEL_NOT_FOUND", "Corporate panel not found");
  const rules = JSON.parse(p.rules_json || "{}");
  const ok = rules.employer === String(employerCode || "").toUpperCase();
  return { ok: true, simulated: true, matched: ok, verificationRequired: !ok };
}
