import { toIstDateStr } from "../copy.mjs";
import { sha256HexAsync } from "../identity.mjs";
import { ClinicError } from "../store.mjs";
import { buildIcsInvite, newHandle, requireRole } from "./utils.mjs";

const MIN_MS = 60000;

function hasOverlap(aStart, aEnd, bStart, bEnd, bufferMin = 0) {
  const buf = bufferMin * MIN_MS;
  return aStart < bEnd + buf && bStart < aEnd + buf;
}

function checkVisitConflicts(sql, { subjectPersonId, clinicianId, resourceId, startAt, endAt, bufferMin = 0, excludeVisitId = null }) {
  const active = sql
    .exec(
      "SELECT * FROM h_visit WHERE status IN ('HELD','BOOKED','CHECKED_IN') AND (? IS NULL OR id != ?)",
      excludeVisitId, excludeVisitId
    )
    .toArray();
  for (const v of active) {
    if (clinicianId && v.clinician_id === clinicianId && hasOverlap(startAt, endAt, v.start_at, v.end_at, Math.max(bufferMin, v.buffer_min || 0))) {
      return `CLINICIAN_CONFLICT:${v.id}`;
    }
    if (resourceId && v.resource_id === resourceId && hasOverlap(startAt, endAt, v.start_at, v.end_at, 0)) {
      return `RESOURCE_CONFLICT:${v.id}`;
    }
    if (subjectPersonId && v.subject_person_id === subjectPersonId && hasOverlap(startAt, endAt, v.start_at, v.end_at, bufferMin)) {
      return `SUBJECT_CONFLICT:${v.id}`;
    }
  }
  return null;
}

/**
 * H017, H030, H046, H093: Hold and confirm slots across IN_PERSON, TELECONSULT, HOME_VISIT, LAB, IMAGING, THERAPY.
 */
export function holdHospitalSlot(sql, {
  subjectPersonId,
  clinicianId = null,
  branchId = "BR-MAIN",
  resourceId = null,
  mode = "IN_PERSON",
  serviceCode = "CONSULT_GEN",
  startAt,
  durationMin = 30,
  bufferMin = 0,
  holdTtlMs = 5 * MIN_MS,
  now = Date.now()
}) {
  // Expire stale holds first
  sql.exec("UPDATE h_visit SET status = 'EXPIRED', updated_at = ? WHERE status = 'HELD' AND hold_expires_at <= ?", now, now);

  // Check equipment outage block (H110)
  if (resourceId) {
    const out = sql.exec("SELECT id, alternate_resource_id FROM outage WHERE equipment_id = ? AND active = 1", resourceId).toArray()[0] ?? null;
    if (out) throw new ClinicError(409, "EQUIPMENT_DOWNTIME", `Resource ${resourceId} offline; alternate: ${out.alternate_resource_id || "none"}`);
  }

  const cleanMode = String(mode || "IN_PERSON").toUpperCase();
  const effectiveBuf = cleanMode === "HOME_VISIT" ? Math.max(30, Number(bufferMin) || 30) : Number(bufferMin) || 0;
  const endAt = Number(startAt) + Number(durationMin) * MIN_MS;

  const conflict = checkVisitConflicts(sql, { subjectPersonId, clinicianId, resourceId, startAt: Number(startAt), endAt, bufferMin: effectiveBuf });
  if (conflict) throw new ClinicError(409, "SLOT_CONFLICT", conflict);

  const feeRow = sql.exec("SELECT base_paise, tax_paise FROM fee_revision WHERE service_code = ? AND mode = ? ORDER BY revision DESC LIMIT 1", serviceCode, cleanMode).toArray()[0] ?? null;
  const feePaise = feeRow ? feeRow.base_paise + feeRow.tax_paise : 50000;

  const id = newHandle("HV", 6);
  sql.exec(
    `INSERT INTO h_visit (
       id, subject_person_id, clinician_id, branch_id, resource_id, mode, service_code,
       start_at, end_at, buffer_min, status, hold_expires_at, fee_paise, sequence, series_id, created_at, updated_at, version
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'HELD', ?, ?, 0, NULL, ?, ?, 1)`,
    id, subjectPersonId, clinicianId, branchId, resourceId, cleanMode, serviceCode,
    Number(startAt), endAt, effectiveBuf, now + holdTtlMs, feePaise, now, now
  );
  return { ok: true, visitId: id, status: "HELD", holdExpiresAt: now + holdTtlMs, feePaise, mode: cleanMode };
}

export function confirmHospitalVisit(sql, { visitId, subjectPersonId, now = Date.now() }) {
  const v = sql.exec("SELECT * FROM h_visit WHERE id = ? AND subject_person_id = ?", visitId, subjectPersonId).toArray()[0] ?? null;
  if (!v) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found for subject");
  if (v.status !== "HELD") throw new ClinicError(409, "INVALID_STATE", `Visit status is ${v.status}`);
  if (v.hold_expires_at && v.hold_expires_at <= now) {
    sql.exec("UPDATE h_visit SET status = 'EXPIRED', updated_at = ? WHERE id = ?", now, v.id);
    throw new ClinicError(409, "HOLD_EXPIRED", "Hold timer expired before confirmation");
  }
  sql.exec("UPDATE h_visit SET status = 'BOOKED', hold_expires_at = NULL, updated_at = ?, version = version + 1 WHERE id = ?", now, v.id);
  return { ok: true, visitId: v.id, status: "BOOKED", startAt: v.start_at, feePaise: v.fee_paise };
}

/**
 * H018: Reschedule with conflict check and fee policy while keeping original booking intact until commit.
 */
export function rescheduleHospitalVisit(sql, { visitId, subjectPersonId, newStartAt, durationMin = 30, previewOnly = false, newFeePaise = null, now = Date.now() }) {
  const v = sql.exec("SELECT * FROM h_visit WHERE id = ? AND subject_person_id = ?", visitId, subjectPersonId).toArray()[0] ?? null;
  if (!v || v.status !== "BOOKED") throw new ClinicError(409, "VISIT_NOT_BOOKED", "Only BOOKED visits can be rescheduled");
  const endAt = Number(newStartAt) + durationMin * MIN_MS;
  const conflict = checkVisitConflicts(sql, { subjectPersonId, clinicianId: v.clinician_id, resourceId: v.resource_id, startAt: Number(newStartAt), endAt, bufferMin: v.buffer_min, excludeVisitId: v.id });
  if (conflict) throw new ClinicError(409, "RESCHEDULE_CONFLICT", conflict);
  const feeDeltaPaise = newFeePaise !== null ? Number(newFeePaise) - v.fee_paise : 0;
  if (previewOnly) {
    return { ok: true, preview: true, visitId: v.id, originalPreserved: true, feeDeltaPaise, policy: "Free reschedule >= 2h prior (demo policy)" };
  }
  sql.exec(
    "UPDATE h_visit SET start_at = ?, end_at = ?, fee_paise = ?, sequence = sequence + 1, updated_at = ?, version = version + 1 WHERE id = ?",
    Number(newStartAt), endAt, v.fee_paise + feeDeltaPaise, now, v.id
  );
  return { ok: true, visitId: v.id, startAt: Number(newStartAt), sequence: v.sequence + 1, feeDeltaPaise };
}

/**
 * H019: Cancel once on exact confirmation and create one simulated refund/credit ledger request.
 */
export function cancelHospitalVisit(sql, { visitId, subjectPersonId, confirmed = false, now = Date.now() }) {
  if (!confirmed) throw new ClinicError(400, "CONFIRM_REQUIRED", "Explicit cancel confirmation required");
  const v = sql.exec("SELECT * FROM h_visit WHERE id = ? AND subject_person_id = ?", visitId, subjectPersonId).toArray()[0] ?? null;
  if (!v) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
  if (v.status === "CANCELLED") return { ok: true, duplicate: true, visitId: v.id, status: "CANCELLED" };
  sql.exec("UPDATE h_visit SET status = 'CANCELLED', sequence = sequence + 1, updated_at = ?, version = version + 1 WHERE id = ?", now, v.id);
  const refId = newHandle("RFD", 6);
  sql.exec(
    "INSERT INTO ledger_entry (id, subject_person_id, entry_type, amount_paise, ref, reverses_id, bank_ref, created_at) VALUES (?, ?, 'REFUND', ?, ?, NULL, 'SIM-PENDING', ?)",
    refId, subjectPersonId, v.fee_paise, `CANCEL:${v.id}`, now
  );
  return { ok: true, duplicate: false, visitId: v.id, status: "CANCELLED", refundEntryId: refId, refundPaise: v.fee_paise };
}

/**
 * H020: Waitlist enrollment and single-lease backfill offer.
 */
export function manageWaitlist(sql, { action, subjectPersonId = "", serviceCode = "CONSULT_GEN", branchId = "BR-MAIN", preferredDate = "2026-12-23", consent = true, slotAt = 0, leaseMs = 5 * MIN_MS, now = Date.now() }) {
  if (action === "offerNext") {
    sql.exec("UPDATE waitlist SET status = 'EXPIRED' WHERE status = 'OFFERED' AND lease_expires_at <= ?", now);
    const next = sql
      .exec(
        "SELECT * FROM waitlist WHERE service_code = ? AND branch_id = ? AND preferred_date = ? AND status = 'WAITING' AND consent = 1 ORDER BY created_at ASC LIMIT 1",
        serviceCode, branchId, preferredDate
      )
      .toArray()[0] ?? null;
    if (!next) return { ok: true, offered: false, reason: "NO_ELIGIBLE_WAITLIST" };
    sql.exec("UPDATE waitlist SET status = 'OFFERED', offered_slot_at = ?, lease_expires_at = ? WHERE id = ?", Number(slotAt) || now + 3600000, now + leaseMs, next.id);
    return { ok: true, offered: true, waitlistId: next.id, subjectPersonId: next.subject_person_id, leaseExpiresAt: now + leaseMs };
  }
  if (!consent) throw new ClinicError(400, "CONSENT_REQUIRED", "Waitlist backfill requires opt-in consent");
  const id = newHandle("WL", 6);
  sql.exec(
    "INSERT INTO waitlist (id, subject_person_id, service_code, branch_id, preferred_date, consent, status, offered_slot_at, lease_expires_at, created_at) VALUES (?, ?, ?, ?, ?, 1, 'WAITING', NULL, NULL, ?)",
    id, subjectPersonId, serviceCode, branchId, preferredDate, now
  );
  return { ok: true, waitlistId: id, status: "WAITING" };
}

/**
 * H021 & H022 & H023: Transactional digital OPD token, live queue ETA, and running-late ETA.
 */
export function issueOpdToken(sql, { visitId, now = Date.now() }) {
  const v = sql.exec("SELECT * FROM h_visit WHERE id = ?", visitId).toArray()[0] ?? null;
  if (!v) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
  const existing = sql.exec("SELECT * FROM h_token WHERE visit_id = ?", v.id).toArray()[0] ?? null;
  if (existing) return { ok: true, duplicate: true, token: existing };

  const svcDate = toIstDateStr(v.start_at);
  const maxNum = sql.exec("SELECT MAX(token_number) AS m FROM h_token WHERE branch_id = ? AND service_date = ?", v.branch_id, svcDate).one().m || 0;
  const id = newHandle("TOK", 6);
  sql.exec(
    "INSERT INTO h_token (id, visit_id, branch_id, service_date, token_number, status, issued_at) VALUES (?, ?, ?, ?, ?, 'WAITING', ?)",
    id, v.id, v.branch_id, svcDate, maxNum + 1, now
  );
  sql.exec("INSERT INTO queue_event (id, token_id, visit_id, event_type, note, at) VALUES (?, ?, ?, 'ISSUED', 'OPD check-in', ?)", newHandle("QE", 6), id, v.id, now);
  return { ok: true, duplicate: false, token: { id, visitId: v.id, branchId: v.branch_id, serviceDate: svcDate, tokenNumber: maxNum + 1, status: "WAITING" } };
}

export function getLiveQueueEta(sql, { tokenId }) {
  const tok = sql.exec("SELECT * FROM h_token WHERE id = ?", tokenId).toArray()[0] ?? null;
  if (!tok) throw new ClinicError(404, "TOKEN_NOT_FOUND", "Token not found");
  const ahead = sql
    .exec(
      "SELECT COUNT(*) AS n FROM h_token WHERE branch_id = ? AND service_date = ? AND status = 'WAITING' AND token_number < ?",
      tok.branch_id, tok.service_date, tok.token_number
    )
    .one().n;
  const durs = sql
    .exec("SELECT service_duration_sec FROM queue_event WHERE service_duration_sec IS NOT NULL ORDER BY at DESC LIMIT 10")
    .toArray();
  if (durs.length === 0) {
    return { ok: true, tokenId: tok.id, tokenNumber: tok.token_number, aheadCount: ahead, estimatedWaitMin: null, status: "UNAVAILABLE_INSUFFICIENT_SAMPLES" };
  }
  const avgSec = durs.reduce((a, b) => a + b.service_duration_sec, 0) / durs.length;
  return { ok: true, tokenId: tok.id, tokenNumber: tok.token_number, aheadCount: ahead, estimatedWaitMin: Math.ceil((ahead * avgSec) / 60), samples: durs.length };
}

export function recordRunningLate(sql, { visitId, etaMin, now = Date.now() }) {
  const existing = sql
    .exec("SELECT * FROM queue_event WHERE visit_id = ? AND event_type = 'RUNNING_LATE' LIMIT 1", visitId)
    .toArray()[0] ?? null;
  if (existing) return { ok: true, duplicate: true, eventId: existing.id, placePreserved: true };
  const id = newHandle("QE", 6);
  sql.exec("INSERT INTO queue_event (id, token_id, visit_id, event_type, note, at) VALUES (?, NULL, ?, 'RUNNING_LATE', ?, ?)", id, visitId, `ETA +${Number(etaMin) || 10}m`, now);
  return { ok: true, duplicate: false, eventId: id, placePreserved: true };
}

/**
 * H024: Doctor delay broadcast preview (never silently shifts confirmed visits).
 */
export function previewDoctorDelay(sql, { clinicianId, shiftMinutes = 30 }) {
  const visits = sql.exec("SELECT id, subject_person_id, start_at FROM h_visit WHERE clinician_id = ? AND status = 'BOOKED'", clinicianId).toArray();
  return {
    ok: true,
    simulated: true,
    clinicianId,
    shiftMinutes,
    affectedCount: visits.length,
    previews: visits.map((v) => ({ visitId: v.id, currentStartAt: v.start_at, proposedStartAt: v.start_at + shiftMinutes * MIN_MS, requiresAcceptance: true })),
    autoMoved: false
  };
}

/**
 * H025: Multi-department same-day itinerary bundling with transfer buffer & atomic commit.
 */
export function bookSameDayItinerary(sql, { subjectPersonId, items = [], transferBufferMin = 15, now = Date.now() }) {
  if (!Array.isArray(items) || items.length < 2) throw new ClinicError(400, "INVALID_ITINERARY", "At least 2 stops required");
  const sorted = [...items].sort((a, b) => a.startAt - b.startAt);
  for (let i = 1; i < sorted.length; i += 1) {
    const prevEnd = sorted[i - 1].startAt + (sorted[i - 1].durationMin || 30) * MIN_MS;
    if (sorted[i].startAt < prevEnd + transferBufferMin * MIN_MS) {
      throw new ClinicError(409, "ITINERARY_TRANSFER_CONFLICT", "Insufficient transfer time between bundled stops");
    }
  }
  const booked = [];
  for (const item of sorted) {
    const h = holdHospitalSlot(sql, {
      subjectPersonId,
      clinicianId: item.clinicianId || null,
      branchId: item.branchId || "BR-MAIN",
      resourceId: item.resourceId || null,
      mode: item.mode || "IN_PERSON",
      serviceCode: item.serviceCode || "CONSULT_GEN",
      startAt: item.startAt,
      durationMin: item.durationMin || 30,
      now
    });
    confirmHospitalVisit(sql, { visitId: h.visitId, subjectPersonId, now });
    booked.push(h.visitId);
  }
  return { ok: true, visitIds: booked, transferBufferMin };
}

/**
 * H026: Recurring therapy/dialysis/chemo series requiring staff authorization; rejects partial collision.
 */
export function createRecurringSeries(sql, { subjectPersonId, clinicianId, branchId = "BR-MAIN", serviceCode = "THERAPY", startTimes = [], consentPartial = false, actorRole = "PATIENT", now = Date.now() }) {
  requireRole(actorRole, ["CLINICIAN", "SUPERVISOR", "RECEPTION"]);
  const collisions = [];
  for (const st of startTimes) {
    const c = checkVisitConflicts(sql, { subjectPersonId, clinicianId, resourceId: "HR-T1", startAt: st, endAt: st + 30 * MIN_MS });
    if (c) collisions.push({ startAt: st, reason: c });
  }
  if (collisions.length > 0 && !consentPartial) {
    throw new ClinicError(409, "SERIES_PARTIAL_COLLISION", `Collisions detected on ${collisions.length} sessions`);
  }
  const seriesId = newHandle("SER", 6);
  sql.exec("INSERT INTO series (id, subject_person_id, clinician_id, branch_id, service_code, authorized_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?)", seriesId, subjectPersonId, clinicianId, branchId, serviceCode, actorRole, now);
  const created = [];
  for (const st of startTimes) {
    if (collisions.some((x) => x.startAt === st)) continue;
    const h = holdHospitalSlot(sql, { subjectPersonId, clinicianId, branchId, resourceId: "HR-T1", mode: "THERAPY", serviceCode, startAt: st, durationMin: 30, now });
    confirmHospitalVisit(sql, { visitId: h.visitId, subjectPersonId, now });
    sql.exec("UPDATE h_visit SET series_id = ? WHERE id = ?", seriesId, h.visitId);
    created.push(h.visitId);
  }
  return { ok: true, simulated: true, seriesId, createdVisits: created, collisions };
}

/**
 * H028: RFC 5545 .ics calendar invite generator.
 */
export function exportVisitIcs(sql, { visitId, subjectPersonId }) {
  const v = sql.exec("SELECT * FROM h_visit WHERE id = ? AND subject_person_id = ?", visitId, subjectPersonId).toArray()[0] ?? null;
  if (!v) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
  const branch = sql.exec("SELECT name, address FROM branch WHERE id = ?", v.branch_id).toArray()[0] ?? { name: "Sahyog", address: "Demo" };
  return {
    ok: true,
    filename: `${v.id}.ics`,
    contentType: "text/calendar; charset=utf-8",
    ics: buildIcsInvite({
      uid: v.id,
      summary: `Sahyog Demo ${v.service_code} (${v.mode})`,
      location: `${branch.name}, ${branch.address}`,
      startAtMs: v.start_at,
      endAtMs: v.end_at,
      sequence: v.sequence
    })
  };
}

/**
 * H029 & H033: Short-lived single-use QR issuance & redemption for walk-in pre-reg and contactless check-in.
 */
export async function issueQrToken(sql, { purpose, targetId, subjectPersonId = null, ttlMs = 300000, now = Date.now() }) {
  if (!["WALKIN", "ARRIVAL", "VISITOR"].includes(purpose)) throw new ClinicError(400, "INVALID_QR_PURPOSE", "Unsupported QR purpose");
  const rawToken = newHandle("QR", 10);
  const digest = await sha256HexAsync(rawToken);
  const id = newHandle("QT", 6);
  sql.exec(
    "INSERT INTO h_qr_token (id, purpose, target_id, subject_person_id, token_digest, max_uses, uses, expires_at, created_at) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)",
    id, purpose, targetId, subjectPersonId, digest, now + ttlMs, now
  );
  return { ok: true, qrId: id, token: rawToken, expiresAt: now + ttlMs, purpose };
}

export async function redeemQrToken(sql, { token, expectedPurpose, expectedTargetId = "", expectedSubjectId = "", now = Date.now() }) {
  const digest = await sha256HexAsync(String(token || ""));
  const row = sql.exec("SELECT * FROM h_qr_token WHERE token_digest = ?", digest).toArray()[0] ?? null;
  if (!row) throw new ClinicError(404, "QR_NOT_FOUND", "Unknown QR token");
  if (row.purpose !== expectedPurpose) throw new ClinicError(403, "QR_PURPOSE_MISMATCH", "Wrong QR purpose");
  if (expectedTargetId && row.target_id !== expectedTargetId) throw new ClinicError(403, "QR_SITE_MISMATCH", "Wrong branch or visit");
  if (expectedSubjectId && row.subject_person_id && row.subject_person_id !== expectedSubjectId) throw new ClinicError(403, "QR_SUBJECT_MISMATCH", "Wrong subject");
  if (row.expires_at <= now) throw new ClinicError(400, "QR_EXPIRED", "QR token expired");
  if (row.uses >= row.max_uses) throw new ClinicError(409, "QR_REPLAYED", "QR token already redeemed");
  sql.exec("UPDATE h_qr_token SET uses = uses + 1 WHERE id = ?", row.id);
  return { ok: true, redeemed: true, purpose: row.purpose, targetId: row.target_id, subjectPersonId: row.subject_person_id };
}

/**
 * H032: Holiday/camp/vaccination drive registration with age-band, capacity, and deduplication.
 */
export function registerCampEvent(sql, { campId, subjectPersonId, referenceYear = 2026, now = Date.now() }) {
  const camp = sql.exec("SELECT * FROM h_camp_event WHERE id = ?", campId).toArray()[0] ?? null;
  if (!camp) throw new ClinicError(404, "CAMP_NOT_FOUND", "Event not found");
  const dup = sql.exec("SELECT id FROM h_camp_reg WHERE camp_id = ? AND subject_person_id = ?", campId, subjectPersonId).toArray()[0] ?? null;
  if (dup) return { ok: true, duplicate: true, registrationId: dup.id };
  const person = sql.exec("SELECT dob_year FROM person WHERE id = ?", subjectPersonId).toArray()[0] ?? null;
  if (!person) throw new ClinicError(404, "PERSON_NOT_FOUND", "Person not found");
  const age = referenceYear - person.dob_year;
  if (age < camp.min_age || age > camp.max_age) throw new ClinicError(400, "AGE_BAND_INELIGIBLE", `Event requires age ${camp.min_age}-${camp.max_age}`);
  if (camp.registered >= camp.capacity) throw new ClinicError(409, "CAMP_FULL", "Event capacity reached");
  const id = newHandle("CRG", 6);
  sql.exec("INSERT INTO h_camp_reg (id, camp_id, subject_person_id, created_at) VALUES (?, ?, ?, ?)", id, campId, subjectPersonId, now);
  sql.exec("UPDATE h_camp_event SET registered = registered + 1 WHERE id = ?", campId);
  return { ok: true, duplicate: false, registrationId: id };
}
