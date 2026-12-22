import { sha256HexAsync } from "../identity.mjs";
import { ClinicError } from "../store.mjs";
import { newHandle, requireRole } from "./utils.mjs";

/**
 * H085: Admission readiness checklist and expiring bed-hold (one active occupant enforced by uniq_bed_occupant).
 */
export function manageBedHoldOrAdmit(sql, { action = "hold", stayId = "", subjectPersonId = "", bedId = "BED-101", readiness = { idChecked: false, consentSigned: false }, ttlMs = 3600000, now = Date.now() }) {
  sql.exec("UPDATE stay SET status = 'CANCELLED' WHERE status = 'HOLD' AND bed_hold_expires_at <= ?", now);
  if (action === "admit") {
    const st = sql.exec("SELECT * FROM stay WHERE id = ?", stayId).toArray()[0] ?? null;
    if (!st) throw new ClinicError(404, "STAY_NOT_FOUND", "Stay not found");
    if (st.bed_hold_expires_at && st.bed_hold_expires_at <= now) throw new ClinicError(409, "BED_HOLD_EXPIRED", "Bed hold expired");
    try {
      sql.exec("UPDATE stay SET status = 'ADMITTED', admitted_at = ?, bed_hold_expires_at = NULL, version = version + 1 WHERE id = ?", now, st.id);
    } catch {
      throw new ClinicError(409, "BED_OCCUPIED", "Bed already occupied by another stay");
    }
    sql.exec("UPDATE bed SET status = 'OCCUPIED', occupant_stay_id = ?, version = version + 1 WHERE id = ?", st.id, st.bed_id);
    return { ok: true, stayId: st.id, bedId: st.bed_id, status: "ADMITTED" };
  }
  const bed = sql.exec("SELECT * FROM bed WHERE id = ?", bedId).toArray()[0] ?? null;
  if (!bed) throw new ClinicError(404, "BED_NOT_FOUND", "Bed not found");
  if (bed.status !== "READY") throw new ClinicError(409, "BED_UNAVAILABLE", `Bed status is ${bed.status}`);
  const missing = Object.entries(readiness).filter(([, ok]) => !ok).map(([k]) => k);
  const id = newHandle("STY", 6);
  sql.exec(
    "INSERT INTO stay (id, subject_person_id, bed_id, status, readiness_json, bed_hold_expires_at, created_at, version) VALUES (?, ?, ?, 'HOLD', ?, ?, ?, 1)",
    id, subjectPersonId, bed.id, JSON.stringify(readiness), now + ttlMs, now
  );
  return { ok: true, simulated: true, stayId: id, bedId: bed.id, missingRequirements: missing, holdExpiresAt: now + ttlMs };
}

/**
 * H086: Pre-op NPO/fasting & skin-prep checklist recording (zero generated prep directions).
 */
export function recordPreopChecklist(sql, { stayId, npoConfirmed = false, skinPrepConfirmed = false }) {
  const st = sql.exec("SELECT * FROM stay WHERE id = ?", stayId).toArray()[0] ?? null;
  if (!st) throw new ClinicError(404, "STAY_NOT_FOUND", "Stay not found");
  sql.exec("UPDATE stay SET preop_npo_confirmed = ?, preop_skin_confirmed = ?, version = version + 1 WHERE id = ?", npoConfirmed ? 1 : 0, skinPrepConfirmed ? 1 : 0, stayId);
  return { ok: true, simulated: true, stayId, npoConfirmed: Boolean(npoConfirmed), skinPrepConfirmed: Boolean(skinPrepConfirmed), generatedDirections: false };
}

/**
 * H087 & H088: Surgery milestones for family + role-gated daily round notes.
 */
export function recordStayMilestone(sql, { stayId, stage, attendantSummary, clinicalNote = "", actorRole = "CLINICIAN", now = Date.now() }) {
  requireRole(actorRole, ["CLINICIAN", "NURSE", "SUPERVISOR"]);
  const valid = ["PRE_OP", "SURGERY_START", "SURGERY_COMPLETE", "RECOVERY_ROOM", "ROUND_NOTE"];
  const s = String(stage || "").toUpperCase();
  if (!valid.includes(s)) throw new ClinicError(400, "INVALID_MILESTONE", "Unsupported milestone");
  const id = newHandle("MIL", 6);
  sql.exec(
    "INSERT INTO milestone (id, stay_id, stage, attendant_summary, clinical_note, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    id, stayId, s, String(attendantSummary).slice(0, 160), String(clinicalNote).slice(0, 240), now
  );
  return { ok: true, simulated: true, milestoneId: id, stage: s };
}

export function getStayMilestones(sql, { stayId, actorRole = "PATIENT" }) {
  const rows = sql.exec("SELECT id, stage, attendant_summary, clinical_note, created_at FROM milestone WHERE stay_id = ? ORDER BY created_at ASC", stayId).toArray();
  const isClin = ["CLINICIAN", "NURSE", "SUPERVISOR"].includes(String(actorRole || "").toUpperCase());
  return {
    ok: true,
    simulated: true,
    milestones: rows.map((r) => ({
      id: r.id,
      stage: r.stage,
      attendantSummary: r.attendant_summary,
      ...(isClin ? { clinicalNote: r.clinical_note } : {})
    }))
  };
}

/**
 * H089: One-time visitor-pass QR issuance and redemption with timing & occupancy enforcement.
 */
export async function issueVisitorPass(sql, { stayId, visitorLabel, validFrom, validUntil, now = Date.now() }) {
  const activeCount = sql.exec("SELECT COUNT(*) AS n FROM visitor_grant WHERE stay_id = ? AND valid_until > ? AND used_at IS NULL", stayId, now).one().n;
  if (activeCount >= 2) throw new ClinicError(409, "VISITOR_LIMIT_EXCEEDED", "Maximum 2 concurrent visitor passes per stay");
  const token = newHandle("VIS", 10);
  const digest = await sha256HexAsync(token);
  const id = newHandle("VG", 6);
  sql.exec("INSERT INTO visitor_grant (id, stay_id, visitor_label, token_digest, valid_from, valid_until, used_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)", id, stayId, String(visitorLabel).slice(0, 60), digest, validFrom, validUntil, now);
  return { ok: true, passId: id, token, validFrom, validUntil };
}

export async function redeemVisitorPass(sql, { token, now = Date.now() }) {
  const digest = await sha256HexAsync(String(token || ""));
  const vg = sql.exec("SELECT * FROM visitor_grant WHERE token_digest = ?", digest).toArray()[0] ?? null;
  if (!vg) throw new ClinicError(404, "PASS_NOT_FOUND", "Visitor pass not found");
  if (vg.used_at !== null) throw new ClinicError(409, "PASS_REPLAYED", "Visitor pass already used");
  if (now < vg.valid_from || now > vg.valid_until) throw new ClinicError(400, "PASS_OUTSIDE_WINDOW", "Outside permitted visiting interval");
  sql.exec("UPDATE visitor_grant SET used_at = ? WHERE id = ?", now, vg.id);
  return { ok: true, redeemed: true, stayId: vg.stay_id };
}

/**
 * H090: Dietary preference & allergen conflict flagging.
 */
export function recordDietaryPreference(sql, { stayId, dietaryPref, allergenFlags = "", conflictDetected = false, now = Date.now() }) {
  sql.exec(
    "UPDATE stay SET dietary_pref = ?, allergen_flags = ?, allergen_conflict = ?, version = version + 1 WHERE id = ?",
    String(dietaryPref).slice(0, 60), String(allergenFlags).slice(0, 120), conflictDetected ? 1 : 0, stayId
  );
  if (conflictDetected) {
    sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'NURSING', 'ALLERGEN_CONFLICT', ?, 'Dietary/allergen conflict flagged', 1, 'OPEN', ?, ?)", newHandle("ALG", 6), stayId, now + 900000, now);
  }
  return { ok: true, simulated: true, stayId, conflictFlagged: Boolean(conflictDetected) };
}

/**
 * H080, H091, H092: Clinician discharge-meds reconciliation + 3-doc discharge bundle + follow-up booking check.
 */
export function reconcileAndDischarge(sql, { stayId, actorRole = "CLINICIAN", followupAuthorized = false, now = Date.now() }) {
  requireRole(actorRole, ["CLINICIAN", "SUPERVISOR"]);
  const st = sql.exec("SELECT * FROM stay WHERE id = ?", stayId).toArray()[0] ?? null;
  if (!st) throw new ClinicError(404, "STAY_NOT_FOUND", "Stay not found");
  const sumDoc = newHandle("DCS", 6);
  const billDoc = newHandle("DCB", 6);
  const clmDoc = newHandle("DCC", 6);
  for (const [id, title] of [[sumDoc, "Discharge Summary (Demo)"], [billDoc, "Final Bill (Demo)"], [clmDoc, "Claim Packet (Demo)"]]) {
    sql.exec("INSERT INTO h_doc_store (id, subject_person_id, doc_type, title, content_json, created_at) VALUES (?, ?, 'DISCHARGE_BUNDLE', ?, ?, ?)", id, st.subject_person_id, title, JSON.stringify({ lines: [`Stay: ${st.id}`, `Approved by: ${actorRole}`] }), now);
  }
  const discId = newHandle("DSC", 6);
  sql.exec("INSERT OR REPLACE INTO discharge (id, stay_id, approved_by, summary_doc_id, bill_doc_id, claim_doc_id, followup_visit_id, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)", discId, st.id, actorRole, sumDoc, billDoc, clmDoc, now);
  sql.exec("UPDATE stay SET status = 'DISCHARGED', med_reconciled_by = ?, care_brief_released = 1, discharged_at = ?, version = version + 1 WHERE id = ?", actorRole, now, st.id);
  if (st.bed_id) {
    sql.exec("UPDATE bed SET status = 'CLEANING', occupant_stay_id = NULL, version = version + 1 WHERE id = ?", st.bed_id);
  }
  return {
    ok: true,
    simulated: true,
    dischargeId: discId,
    bundleDocIds: [sumDoc, billDoc, clmDoc],
    followupAction: followupAuthorized ? "RESERVED_FOLLOWUP" : "OFFER_HOLD_ONLY"
  };
}

/**
 * H094: Post-discharge feedback once + optional service issue escalation.
 */
export function submitDischargeFeedback(sql, { stayId, subjectPersonId, rating, issueRequested = false, now = Date.now() }) {
  const existing = sql.exec("SELECT * FROM h_feedback WHERE stay_id = ?", stayId).toArray()[0] ?? null;
  if (existing) return { ok: true, duplicate: true, feedbackId: existing.id };
  const r = Math.max(1, Math.min(5, Math.trunc(Number(rating) || 3)));
  const escId = issueRequested ? newHandle("ESC", 6) : null;
  if (escId) {
    sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'RECEPTION', 'DISCHARGE_ISSUE', ?, 'Patient requested service follow-up', 2, 'OPEN', ?, ?)", escId, stayId, now + 7200000, now);
  }
  const id = newHandle("FDB", 6);
  sql.exec("INSERT INTO h_feedback (id, stay_id, subject_person_id, rating, issue_requested, escalation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, stayId, subjectPersonId, r, issueRequested ? 1 : 0, escId, now);
  return { ok: true, duplicate: false, feedbackId: id, escalationId: escId };
}

/**
 * H095, H097, H098, H099: Recalls (24/72h post-op, immunization, chronic logs, screening).
 */
export function scheduleHospitalRecall(sql, { subjectPersonId, kind, label, dueDate, actorRole = "CLINICIAN", consentGranted = true, now = Date.now() }) {
  requireRole(actorRole, ["CLINICIAN", "SUPERVISOR"]);
  const k = String(kind || "").toUpperCase();
  if (!["IMMUNIZATION", "CHRONIC_LOG", "SCREENING", "POSTOP_24H", "POSTOP_72H"].includes(k)) {
    throw new ClinicError(400, "INVALID_RECALL_KIND", "Unsupported recall kind");
  }
  const id = newHandle("HRC", 6);
  sql.exec(
    "INSERT INTO h_recall (id, subject_person_id, kind, label, due_date, approved_by, completed_at, suppressed, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)",
    id, subjectPersonId, k, String(label).slice(0, 80), String(dueDate), actorRole, consentGranted ? 0 : 1, now
  );
  return { ok: true, simulated: true, recallId: id, kind: k, suppressed: !consentGranted };
}

/**
 * H096: Adverse-event / side-effect triage escalation.
 */
export function reportAdverseEvent(sql, { subjectPersonId, severity = "HIGH", fixtureCode = "AE_FIXTURE_1", now = Date.now() }) {
  const sev = String(severity || "HIGH").toUpperCase();
  if (!["LOW", "HIGH", "EMERGENCY"].includes(sev)) throw new ClinicError(400, "INVALID_SEVERITY", "Invalid severity");
  const escId = newHandle("AE", 6);
  sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'CLINICAL', 'ADVERSE_EVENT', ?, ?, 1, 'OPEN', ?, ?)", escId, subjectPersonId, `${sev}:${fixtureCode}`, now, now);
  const id = newHandle("AEV", 6);
  sql.exec("INSERT INTO h_adverse_event (id, subject_person_id, severity, fixture_code, escalation_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, subjectPersonId, sev, fixtureCode, escId, now);
  return {
    ok: true,
    simulated: true,
    eventId: id,
    escalationId: escId,
    emergencyGuidance: sev === "EMERGENCY" ? "Call India 112 immediately; do not wait for review." : ""
  };
}

/**
 * H101: Caregiver burnout & support-group links (reviewed non-clinical resource).
 */
export function getCaregiverSupport({ consentForFollowup = false }) {
  return {
    ok: true,
    simulated: true,
    resourceTitle: "Sahyog Caregiver Support Group (Fictional Directory)",
    schedule: "Saturdays 11:00 AM IST (Ground Floor Hall, Demo)",
    staffFollowupQueued: Boolean(consentForFollowup)
  };
}

/**
 * H108: Bed/OT/cath-lab turnover status pings (notify coordinator once on READY).
 */
export function updateBedTurnover(sql, { bedId, status, actorRole = "COORDINATOR", now = Date.now() }) {
  requireRole(actorRole, ["COORDINATOR", "SUPERVISOR", "NURSE"]);
  const st = String(status || "").toUpperCase();
  if (!["OCCUPIED", "CLEANING", "READY", "UNAVAILABLE"].includes(st)) throw new ClinicError(400, "INVALID_BED_STATUS", "Invalid status");
  sql.exec("UPDATE bed SET status = ?, version = version + 1 WHERE id = ?", st, bedId);
  let pingId = null;
  if (st === "READY") {
    const existing = sql.exec("SELECT id FROM escalation WHERE department = 'COORDINATOR' AND kind = 'BED_READY' AND subject_id = ?", bedId).toArray()[0] ?? null;
    if (!existing) {
      pingId = newHandle("BDY", 6);
      sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'COORDINATOR', 'BED_READY', ?, 'Resource ready for turnover', 2, 'OPEN', ?, ?)", pingId, bedId, now + 900000, now);
    }
  }
  return { ok: true, simulated: true, bedId, status: st, notifiedReady: Boolean(pingId) };
}
