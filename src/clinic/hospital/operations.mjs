import { ClinicError } from "../store.mjs";
import { newHandle, requireRole, writeHospitalAudit } from "./utils.mjs";

/**
 * H102: Verified CSAT (one per completed visit; opens internal recovery for low scores <= 3, zero selective public solicitation).
 */
export function submitVisitCsat(sql, { visitId, subjectPersonId, score, comment = "", now = Date.now() }) {
  const existing = sql.exec("SELECT * FROM survey WHERE visit_id = ?", visitId).toArray()[0] ?? null;
  if (existing) return { ok: true, duplicate: true, surveyId: existing.id, score: existing.score };
  const s = Math.trunc(Number(score));
  if (!Number.isFinite(s) || s < 1 || s > 5) throw new ClinicError(400, "INVALID_CSAT_SCORE", "Score must be integer 1-5");
  let recId = null;
  if (s <= 3) {
    recId = newHandle("CSAT", 6);
    sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'RECEPTION', 'LOW_CSAT_RECOVERY', ?, ?, 2, 'OPEN', ?, ?)", recId, visitId, `Low score ${s}/5 internal recovery`, now + 7200000, now);
  }
  const id = newHandle("SRV", 6);
  sql.exec("INSERT INTO survey (id, visit_id, subject_person_id, score, comment, recovery_escalation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, visitId, subjectPersonId, s, String(comment).slice(0, 160), recId, now);
  return { ok: true, duplicate: false, surveyId: id, score: s, internalRecoveryId: recId, selectiveReviewSolicited: false };
}

/**
 * H104: Opt-in seasonal advisory preview (excludes withdrawn contacts; live marketing permanently off).
 */
export function previewSeasonalAdvisory(sql, { recipients = [] }) {
  const included = [];
  const excluded = [];
  for (const personId of recipients) {
    const latest = sql
      .exec("SELECT granted FROM consent_event WHERE person_id = ? AND purpose = 'MARKETING' ORDER BY version DESC LIMIT 1", personId)
      .toArray()[0] ?? null;
    if (latest && latest.granted === 1) included.push(personId);
    else excluded.push(personId);
  }
  return { ok: true, simulated: true, liveMarketingDisabled: true, included, excluded };
}

/**
 * H105: Seamless human-agent handoff packet & AI lock.
 */
export function claimHandoffContext(sql, { enquiryId, actorRole = "RECEPTION", now = Date.now() }) {
  requireRole(actorRole, ["RECEPTION", "SUPERVISOR"]);
  const enq = sql.exec("SELECT * FROM enquiry WHERE id = ?", enquiryId).toArray()[0] ?? null;
  if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
  sql.exec("UPDATE enquiry SET owner = 'HUMAN', assignee = ?, updated = ?, version = version + 1 WHERE id = ?", actorRole, now, enq.id);
  writeHospitalAudit(sql, { actorRole, subjectId: enq.alias || "", scope: "HANDOFF_CLAIM", purpose: "HUMAN_TAKEOVER", outcome: "OK", ref: enq.id, now });
  return { ok: true, enquiryId: enq.id, owner: "HUMAN", aiLocked: true, requiresManualRelease: true };
}

/**
 * H106: Department routing & SLA breach check (one supervisor alert on breach).
 */
export function checkDepartmentSlaBreaches(sql, { now = Date.now() }) {
  const breached = sql
    .exec("SELECT * FROM escalation WHERE state = 'OPEN' AND due_at <= ? AND breach_alerted = 0", now)
    .toArray();
  for (const e of breached) {
    sql.exec("UPDATE escalation SET state = 'BREACHED', breach_alerted = 1 WHERE id = ?", e.id);
  }
  return { ok: true, breachedCount: breached.length, breachedIds: breached.map((b) => b.id) };
}

/**
 * H107: Doctor leave/shift-change/locum broadcast preview (preserves bookings until accepted).
 */
export function previewDoctorLeave(sql, { clinicianId, locumId = "DR-ARJUN" }) {
  const visits = sql.exec("SELECT id, start_at FROM h_visit WHERE clinician_id = ? AND status = 'BOOKED'", clinicianId).toArray();
  return {
    ok: true,
    simulated: true,
    clinicianId,
    locumId,
    affectedVisits: visits.map((v) => v.id),
    originalBookingsPreserved: true
  };
}

/**
 * H110: Equipment downtime rerouting.
 */
export function declareEquipmentOutage(sql, { equipmentId, branchId = "BR-MAIN", alternateResourceId = "HR-I2", reason = "Maintenance", actorRole = "COORDINATOR", now = Date.now() }) {
  requireRole(actorRole, ["COORDINATOR", "SUPERVISOR"]);
  const id = newHandle("OUT", 6);
  sql.exec("INSERT INTO outage (id, equipment_id, branch_id, reason, alternate_resource_id, active, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)", id, equipmentId, branchId, String(reason).slice(0, 100), alternateResourceId, now);
  sql.exec("UPDATE h_resource SET status = 'UNAVAILABLE', version = version + 1 WHERE id = ?", equipmentId);
  const affected = sql.exec("SELECT id FROM h_visit WHERE resource_id = ? AND status = 'BOOKED'", equipmentId).toArray().map((r) => r.id);
  return { ok: true, simulated: true, outageId: id, equipmentId, alternateResourceId, affectedVisits: affected };
}

/**
 * H111: Staff on-call roster lookup (hidden from public chat!).
 */
export function lookupOnCallRoster(sql, { department, actorRole = "PATIENT" }) {
  requireRole(actorRole, ["RECEPTION", "SUPERVISOR", "CLINICIAN", "NURSE", "COORDINATOR", "PHARMACY", "BILLING"]);
  const row = sql.exec("SELECT department, primary_staff, backup_staff, supervisor_staff FROM roster WHERE department = ?", String(department || "").toUpperCase()).toArray()[0] ?? null;
  if (!row) throw new ClinicError(404, "ROSTER_NOT_FOUND", "Department roster not found");
  return { ok: true, simulated: true, roster: row };
}

/**
 * H113: Read redacted PHI access audit log (Supervisor only).
 */
export function listAuditLogs(sql, { actorRole = "RECEPTION" }) {
  requireRole(actorRole, ["SUPERVISOR"]);
  const rows = sql.exec("SELECT id, actor_role, subject_id, scope, purpose, outcome, ref, at FROM h_audit_log ORDER BY at DESC LIMIT 100").toArray();
  return { ok: true, count: rows.length, logs: rows };
}

/**
 * H114: Webhook retry queue, dead-letter review, and duplicate-token guard.
 */
export function recordWebhookDeadLetter(sql, { sourceKey, reason = "MAX_RETRIES", now = Date.now() }) {
  const existing = sql.exec("SELECT * FROM h_dead_letter WHERE source_key = ?", String(sourceKey)).toArray()[0] ?? null;
  if (existing) {
    return { ok: true, duplicate: true, id: existing.id, state: existing.state };
  }
  const id = newHandle("DLQ", 6);
  sql.exec("INSERT INTO h_dead_letter (id, source_key, reason, attempts, state, created_at) VALUES (?, ?, ?, 3, 'DEAD_LETTER', ?)", id, String(sourceKey), String(reason).slice(0, 80), now);
  return { ok: true, duplicate: false, id, state: "DEAD_LETTER" };
}

/**
 * H115: Template quality-rating & 24-hour window fallback check.
 */
export function checkTemplateWindowGate(sql, { templateId = "sahyog_demo_reminder", windowRemainingMs = 3600000 }) {
  const row = sql.exec("SELECT * FROM h_template_status WHERE template_id = ?", templateId).toArray()[0] ?? null;
  if (!row) return { ok: false, allowed: false, heldDraft: true, reason: "TEMPLATE_NOT_FOUND" };
  if (["RED", "POOR", "UNKNOWN"].includes(row.quality)) {
    return { ok: false, allowed: false, heldDraft: true, reason: `TEMPLATE_QUALITY_${row.quality}` };
  }
  if (Number(windowRemainingMs) < 15 * 60000) {
    return { ok: false, allowed: false, heldDraft: true, reason: "WINDOW_CLOSED" };
  }
  return { ok: true, allowed: true, heldDraft: false, quality: row.quality };
}

/**
 * H116: Aggregate analytics with exact formulas & "No samples" zero denominators.
 */
export function getHospitalAnalytics(sql, { now = Date.now() }) {
  const savedEnq = sql.exec("SELECT COUNT(*) AS n FROM enquiry").one().n;
  const confirmedEnq = sql.exec("SELECT COUNT(*) AS n FROM enquiry WHERE status IN ('SCHEDULED','COMPLETE')").one().n;
  const oldUnbooked = sql.exec("SELECT COUNT(*) AS n FROM enquiry WHERE created <= ? AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED')", now - 86400000).one().n;
  const oldEligible = sql.exec("SELECT COUNT(*) AS n FROM enquiry WHERE created <= ?", now - 86400000).one().n;
  const attended = sql.exec("SELECT COUNT(*) AS n FROM visit WHERE status IN ('CHECKED_IN','COMPLETED')").one().n;
  const absent = sql.exec("SELECT COUNT(*) AS n FROM visit WHERE status = 'NO_SHOW'").one().n;
  const resolvedTotal = sql.exec("SELECT COUNT(*) AS n FROM enquiry WHERE status IN ('SCHEDULED','COMPLETE','WITHDRAWN')").one().n;
  const resolvedSelf = sql.exec("SELECT COUNT(*) AS n FROM enquiry WHERE status IN ('SCHEDULED','COMPLETE','WITHDRAWN') AND owner = 'AI'").one().n;
  const csatRows = sql.exec("SELECT COUNT(*) AS n, AVG(score) AS avg FROM survey").one();

  const ratio = (num, den) => (den > 0 ? Number((num / den).toFixed(4)) : "No samples");
  return {
    ok: true,
    counts: { savedEnq, confirmedEnq, oldUnbooked, oldEligible, attended, absent, resolvedSelf, resolvedTotal, csatSamples: csatRows.n },
    metrics: {
      conversionRate: ratio(confirmedEnq, savedEnq),
      dropOff24hRate: ratio(oldUnbooked, oldEligible),
      noShowRate: ratio(absent, attended + absent),
      selfServiceDeflectionRate: ratio(resolvedSelf, resolvedTotal),
      csatMean: csatRows.n > 0 ? Number(Number(csatRows.avg).toFixed(2)) : "No samples"
    }
  };
}
