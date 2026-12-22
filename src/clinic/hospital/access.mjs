import { sha256HexAsync } from "../identity.mjs";
import { ClinicError } from "../store.mjs";
import { assertSubjectAccess, newHandle, requireRole, writeHospitalAudit } from "./utils.mjs";

const RED_FLAG_RULES = [
  { code: "CHEST_PAIN", re: /\b(?:chest pain|crushing chest|heart attack)\b/i },
  { code: "STROKE_SIGNS", re: /\b(?:face droop|slurred speech|one side weak|stroke)\b/i },
  { code: "SEVERE_DYSPNEA", re: /\b(?:cannot breathe|can't breathe|severe shortness of breath|gasping)\b/i }
];

/**
 * H010: Local whisper.cpp fixture adapter — rejects low confidence, requires editable confirmation, retains zero audio.
 */
export function processVoiceTranscript({ transcript, confidence, confirmed = false }) {
  const conf = Number(confidence);
  if (!Number.isFinite(conf) || conf < 0.75) {
    return { ok: false, simulated: true, reason: "LOW_CONFIDENCE", retainedAudio: false, message: "Transcription confidence too low; please type your request." };
  }
  if (!transcript || String(transcript).trim().length < 2) {
    return { ok: false, simulated: true, reason: "EMPTY_AUDIO", retainedAudio: false };
  }
  return {
    ok: true,
    simulated: true,
    engine: "whisper.cpp-local-fixture",
    editableIntent: String(transcript).trim().slice(0, 200),
    requiresUserConfirmation: !confirmed,
    retainedAudio: false
  };
}

/**
 * H011: Local Tesseract OCR fixture adapter — administrative fields only, discards file, rejects unreadable scans.
 */
export function processOcrSlip({ readabilityScore, fields = {}, fileRetained = false }) {
  if (fileRetained) throw new ClinicError(400, "FILE_RETENTION_FORBIDDEN", "Uploaded slips must be discarded immediately");
  const score = Number(readabilityScore);
  if (!Number.isFinite(score) || score < 0.7) {
    return { ok: false, simulated: true, reason: "UNREADABLE_SLIP", fileDiscarded: true };
  }
  const safeFields = {
    refCode: fields.refCode ? String(fields.refCode).slice(0, 32) : "",
    branchHint: fields.branchHint ? String(fields.branchHint).slice(0, 40) : "",
    dateHint: /^\d{4}-\d{2}-\d{2}$/.test(String(fields.dateHint || "")) ? fields.dateHint : ""
  };
  return {
    ok: true,
    simulated: true,
    engine: "tesseract-local-fixture",
    adminFieldsOnly: safeFields,
    clinicalDiagnosisExtracted: false,
    fileDiscarded: true
  };
}

/**
 * H012: Meta WhatsApp Flow payload validator with replay protection + web-form fallback labeling.
 */
export function submitFlowIntake(sql, { flowToken, alias, branchId, reasonCategory, channel = "META_FLOW", now = Date.now() }) {
  if (!flowToken || !/^[A-Za-z0-9_-]{8,64}$/.test(String(flowToken))) {
    throw new ClinicError(400, "INVALID_FLOW_TOKEN", "Valid flow token required");
  }
  const key = `FLOW:${flowToken}`;
  const seen = sql.exec("SELECT request_id FROM h_idempotency WHERE scope = 'META_FLOW' AND request_id = ?", key).toArray()[0] ?? null;
  if (seen) {
    throw new ClinicError(409, "FLOW_TOKEN_REPLAYED", "Flow submission token already redeemed");
  }
  const branch = sql.exec("SELECT id FROM branch WHERE id = ?", String(branchId || "").toUpperCase()).toArray()[0] ?? null;
  if (!branch) throw new ClinicError(404, "BRANCH_NOT_FOUND", "Invalid branch");
  const allowedReasons = new Set(["GENERAL_CHECK", "FOLLOWUP", "LAB_ADMIN", "ACCESSIBILITY", "BILLING_QUERY"]);
  const cleanReason = String(reasonCategory || "").toUpperCase();
  if (!allowedReasons.has(cleanReason)) throw new ClinicError(400, "INVALID_REASON", "Unsupported reason category");

  const ref = newHandle("FLW", 6);
  const resp = {
    ok: true,
    mode: channel === "WEB_FALLBACK" ? "WEB_FORM_FALLBACK" : "META_FLOW_PROVIDER_FIXTURE",
    intakeRef: ref,
    alias: String(alias || "SYNTHETIC").slice(0, 32),
    branchId: branch.id,
    reasonCategory: cleanReason,
    providerLiveVerified: false
  };
  sql.exec("INSERT INTO h_idempotency (scope, request_id, response_json, created_at) VALUES ('META_FLOW', ?, ?, ?)", key, JSON.stringify(resp), now);
  return resp;
}

/**
 * H013: EMR profile matching (never match solely on phone, DOB, or MRN; block ambiguous matches).
 */
export function matchEmrProfile(sql, { mrnRef = "", dobYear = null, verifiedPersonId = "" }) {
  if (!verifiedPersonId) {
    return { ok: false, matched: false, reason: "VERIFICATION_REQUIRED", message: "Cannot disclose or match EMR profile solely from phone, DOB, or MRN." };
  }
  const rows = sql.exec("SELECT * FROM person WHERE id = ?", String(verifiedPersonId)).toArray();
  if (rows.length !== 1) return { ok: false, matched: false, reason: "AMBIGUOUS_OR_MISSING" };
  const p = rows[0];
  if (mrnRef && p.mrn_ref !== String(mrnRef).toUpperCase()) {
    return { ok: false, matched: false, reason: "MRN_MISMATCH" };
  }
  if (dobYear && Number(p.dob_year) !== Number(dobYear)) {
    return { ok: false, matched: false, reason: "DOB_MISMATCH" };
  }
  const priorVisits = sql.exec("SELECT COUNT(*) AS n FROM h_visit WHERE subject_person_id = ?", p.id).one().n;
  return {
    ok: true,
    matched: true,
    patientType: priorVisits > 0 ? "RETURNING" : "NEW",
    personId: p.id,
    mrnRef: p.mrn_ref,
    displayName: p.display_name
  };
}

/**
 * H014: Switch subject under one phone/adult actor; verifies delegation and clears prior focus.
 */
export function switchFamilySubject(sql, { actorPersonId, targetSubjectId, actorRole = "PATIENT", now = Date.now() }) {
  const access = assertSubjectAccess(sql, { actorPersonId, subjectPersonId: targetSubjectId, requiredScope: "READ", actorRole, now });
  const target = sql.exec("SELECT id, mrn_ref, display_name, is_minor, preferred_lang FROM person WHERE id = ?", targetSubjectId).toArray()[0] ?? null;
  if (!target) throw new ClinicError(404, "PERSON_NOT_FOUND", "Target subject not found");
  writeHospitalAudit(sql, { actorRole, actorId: actorPersonId, subjectId: target.id, scope: "SWITCH_SUBJECT", purpose: "CARE_ACCESS", outcome: "OK", ref: access.mode, now });
  return {
    ok: true,
    activeSubjectId: target.id,
    mrnRef: target.mrn_ref,
    displayName: target.display_name,
    preferredLang: target.preferred_lang,
    accessMode: access.mode,
    priorFocusCleared: true
  };
}

/**
 * H015 & H040: Grant/revoke scoped caregiver or pediatric guardian delegation.
 */
export function manageDelegation(sql, { action, actorPersonId, subjectPersonId, delegationId = "", relation = "CAREGIVER", scopes = "READ", ttlMs = 3600000, now = Date.now() }) {
  if (action === "revoke") {
    sql.exec("UPDATE delegation SET revoked_at = ? WHERE id = ?", now, String(delegationId));
    return { ok: true, action: "REVOKED", delegationId };
  }
  if (action === "verifyMinorGuardian") {
    const minor = sql.exec("SELECT id, is_minor FROM person WHERE id = ?", subjectPersonId).toArray()[0] ?? null;
    if (!minor || minor.is_minor !== 1) throw new ClinicError(400, "NOT_MINOR", "Subject is not flagged as a minor dependent");
    const del = sql
      .exec(
        "SELECT * FROM delegation WHERE actor_person_id = ? AND subject_person_id = ? AND relation = 'GUARDIAN' AND revoked_at IS NULL AND expires_at > ?",
        actorPersonId,
        subjectPersonId,
        now
      )
      .toArray()[0] ?? null;
    if (!del) throw new ClinicError(403, "GUARDIAN_EXPIRED_OR_MISSING", "Active guardian verification required for minor");
    return { ok: true, simulated: true, verified: true, delegationId: del.id, expiresAt: del.expires_at };
  }
  const id = newHandle("DEL", 6);
  const exp = now + Math.max(1000, Number(ttlMs) || 3600000);
  sql.exec(
    "INSERT INTO delegation (id, actor_person_id, subject_person_id, relation, scopes, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
    id, actorPersonId, subjectPersonId, relation, scopes, exp, now
  );
  return { ok: true, action: "GRANTED", delegationId: id, expiresAt: exp, scopes };
}

/**
 * H016: Second-opinion and specialist referral routing (zero diagnosis derivation).
 */
export function createReferral(sql, { subjectPersonId, specialtyId, referrerLabel = "External Clinic (Demo)", now = Date.now() }) {
  const sp = sql.exec("SELECT id FROM specialty WHERE id = ?", String(specialtyId || "").toUpperCase()).toArray()[0] ?? null;
  if (!sp) throw new ClinicError(404, "SPECIALTY_NOT_FOUND", "Unknown specialty");
  const id = newHandle("REF", 6);
  sql.exec(
    "INSERT INTO h_referral (id, subject_person_id, specialty_id, referrer_label, status, created_at) VALUES (?, ?, ?, ?, 'IN_REVIEW', ?)",
    id, subjectPersonId, sp.id, String(referrerLabel).slice(0, 80), now
  );
  return { ok: true, simulated: true, referralId: id, status: "IN_REVIEW", specialtyId: sp.id, diagnosisDerived: false };
}

/**
 * H031: Preference memory (time window, clinician gender) with update & clear.
 */
export function updatePersonPreferences(sql, { subjectPersonId, preferredPeriod = undefined, preferredClinicianGender = undefined, clear = false }) {
  const p = sql.exec("SELECT * FROM person WHERE id = ?", subjectPersonId).toArray()[0] ?? null;
  if (!p) throw new ClinicError(404, "PERSON_NOT_FOUND", "Person not found");
  if (clear) {
    sql.exec("UPDATE person SET preferred_period = NULL, preferred_clinician_gender = NULL, version = version + 1 WHERE id = ?", p.id);
    return { ok: true, cleared: true, preferredPeriod: null, preferredClinicianGender: null };
  }
  const per = preferredPeriod !== undefined ? (["morning", "afternoon", "any"].includes(preferredPeriod) ? preferredPeriod : null) : p.preferred_period;
  const gen = preferredClinicianGender !== undefined ? (["F", "M", "X"].includes(String(preferredClinicianGender).toUpperCase()) ? String(preferredClinicianGender).toUpperCase() : null) : p.preferred_clinician_gender;
  sql.exec("UPDATE person SET preferred_period = ?, preferred_clinician_gender = ?, version = version + 1 WHERE id = ?", per, gen, p.id);
  return { ok: true, preferredPeriod: per, preferredClinicianGender: gen };
}

/**
 * H034: Simulated OTP verification challenge with expiry & attempt limit (reject DOB/MRN alone).
 */
export async function issueOtpChallenge(sql, { personId, otpCode = "482910", ttlMs = 300000, now = Date.now() }) {
  const digest = await sha256HexAsync(`OTP:${personId}:${otpCode}`);
  const id = newHandle("VER", 6);
  sql.exec(
    "INSERT INTO verification (id, person_id, challenge_digest, attempts, max_attempts, expires_at, verified_at, created_at) VALUES (?, ?, ?, 0, 3, ?, NULL, ?)",
    id, personId, digest, now + ttlMs, now
  );
  return { ok: true, simulated: true, challengeId: id, expiresAt: now + ttlMs };
}

export async function verifyOtpChallenge(sql, { challengeId, personId, code = "", dobOnly = false, mrnOnly = false, now = Date.now() }) {
  if (dobOnly || mrnOnly) {
    throw new ClinicError(403, "INSUFFICIENT_VERIFICATION", "DOB or MRN alone cannot expose PHI");
  }
  const row = sql.exec("SELECT * FROM verification WHERE id = ? AND person_id = ?", challengeId, personId).toArray()[0] ?? null;
  if (!row) throw new ClinicError(404, "CHALLENGE_NOT_FOUND", "Verification challenge not found");
  if (row.verified_at !== null) throw new ClinicError(409, "CHALLENGE_USED", "Challenge already verified");
  if (row.expires_at <= now) throw new ClinicError(400, "CHALLENGE_EXPIRED", "OTP expired");
  if (row.attempts >= row.max_attempts) throw new ClinicError(429, "CHALLENGE_LOCKED", "Maximum OTP attempts reached");

  const digest = await sha256HexAsync(`OTP:${personId}:${String(code)}`);
  if (digest !== row.challenge_digest) {
    sql.exec("UPDATE verification SET attempts = attempts + 1 WHERE id = ?", row.id);
    return { ok: false, simulated: true, verified: false, remainingAttempts: row.max_attempts - (row.attempts + 1) };
  }
  sql.exec("UPDATE verification SET verified_at = ?, attempts = attempts + 1 WHERE id = ?", now, row.id);
  return { ok: true, simulated: true, verified: true, personId };
}

/**
 * H035: Pre-visit symptom/allergy/medication fixture options routed to nurse.
 */
export function submitPrevisitForm(sql, { subjectPersonId, visitId = null, optionIds = [], now = Date.now() }) {
  const allowed = new Set(["OPT_NO_ALLERGY", "OPT_ALLERGY_PENICILLIN_FIXTURE", "OPT_CURRENT_MEDS_LIST", "OPT_MILD_FATIGUE", "OPT_NONE"]);
  if (!Array.isArray(optionIds) || optionIds.length === 0 || optionIds.some((o) => !allowed.has(o))) {
    throw new ClinicError(400, "INVALID_FORM_OPTIONS", "Only approved fixture option IDs are accepted");
  }
  const id = newHandle("PVF", 6);
  sql.exec(
    "INSERT INTO h_previsit_form (id, subject_person_id, visit_id, option_ids_json, routed_to_nurse, created_at) VALUES (?, ?, ?, ?, 1, ?)",
    id, subjectPersonId, visitId, JSON.stringify(optionIds), now
  );
  return { ok: true, simulated: true, formId: id, routedToNurse: true, optionCount: optionIds.length };
}

/**
 * H036 & H037: Guided red-flag screening + immediate ER/ambulance India 112 notice (never dispatches).
 */
export function screenRedFlags(sql, { text, subjectPersonId = "ANON", branchId = "BR-MAIN", now = Date.now() }) {
  const matched = RED_FLAG_RULES.filter((r) => r.re.test(String(text || ""))).map((r) => r.code);
  const branch = sql.exec("SELECT name, lat, lng FROM branch WHERE id = ?", branchId).toArray()[0] ?? { name: "Sahyog Demo", lat: "17.4001", lng: "78.4801" };
  if (matched.length > 0) {
    const escId = newHandle("ESC", 6);
    sql.exec(
      `INSERT OR IGNORE INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at)
       VALUES (?, 'NURSING', 'RED_FLAG_SCREEN', ?, ?, 1, 'OPEN', ?, ?)`,
      escId, String(subjectPersonId), `Scripted danger cue: ${matched.join(",")}`, now, now
    );
    return {
      ok: true,
      simulated: true,
      redFlag: true,
      flags: matched,
      emergencyNumber: "112",
      dispatched: false,
      locationPreview: { branch: branch.name, lat: branch.lat, lng: branch.lng, fictional: true },
      message: "Immediate emergency guidance: Call India 112 or go to the nearest ER now. This assistant cannot diagnose or dispatch an ambulance."
    };
  }
  return { ok: true, simulated: true, redFlag: false, flags: [], emergencyNumber: "112", dispatched: false };
}

/**
 * H038: Nurse-triage routing with SLA timer and escalation check on injected clock.
 */
export function createNurseTriage(sql, { subjectPersonId, note = "Priority triage review", slaMin = 15, now = Date.now() }) {
  const id = newHandle("TRI", 6);
  sql.exec(
    `INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at)
     VALUES (?, 'NURSING', 'NURSE_TRIAGE', ?, ?, 1, 'OPEN', ?, ?)`,
    id, String(subjectPersonId), String(note).slice(0, 120), now + slaMin * 60000, now
  );
  return { ok: true, simulated: true, escalationId: id, dueAt: now + slaMin * 60000, state: "OPEN" };
}

/**
 * H039 & H112: Append-only granular consent ledger per purpose and channel.
 */
export function recordConsentEvent(sql, { personId, channel = "WA", purpose, granted, source = "USER", now = Date.now() }) {
  const allowedPurposes = new Set(["TELECONSULT", "RECORDING", "DATA_SHARING", "REMINDER", "REBOOK", "REPORT", "RETEST", "MARKETING", "CARE_PLAN"]);
  const p = String(purpose || "").toUpperCase();
  if (!allowedPurposes.has(p)) throw new ClinicError(400, "INVALID_PURPOSE", `Unsupported consent purpose: ${p}`);
  const prev = sql
    .exec("SELECT MAX(version) AS v FROM consent_event WHERE person_id = ? AND channel = ? AND purpose = ?", personId, channel, p)
    .one().v || 0;
  const id = newHandle("CNS", 6);
  sql.exec(
    "INSERT INTO consent_event (id, person_id, channel, purpose, granted, version, source, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id, personId, String(channel).toUpperCase(), p, granted ? 1 : 0, prev + 1, source, now
  );
  return { ok: true, eventId: id, personId, channel, purpose: p, granted: Boolean(granted), version: prev + 1 };
}

export function getEffectiveConsent(sql, { personId, channel = "WA", purpose }) {
  const row = sql
    .exec(
      "SELECT * FROM consent_event WHERE person_id = ? AND channel = ? AND purpose = ? ORDER BY version DESC LIMIT 1",
      personId, String(channel).toUpperCase(), String(purpose || "").toUpperCase()
    )
    .toArray()[0] ?? null;
  return { granted: Boolean(row && row.granted === 1), version: row?.version || 0, occurredAt: row?.occurred_at || null };
}

/**
 * H041: Accessibility request (wheelchair, interpreter, lift) with arrival deadline.
 */
export function createAccessibilityRequest(sql, { subjectPersonId, visitId = null, kind, arrivalDueAt, now = Date.now() }) {
  const k = String(kind || "").toUpperCase();
  if (!["WHEELCHAIR", "INTERPRETER", "LIFT"].includes(k)) throw new ClinicError(400, "INVALID_ACCESSIBILITY_KIND", "Must be WHEELCHAIR, INTERPRETER, or LIFT");
  const id = newHandle("ACC", 6);
  sql.exec(
    "INSERT INTO h_accessibility (id, subject_person_id, visit_id, kind, status, arrival_due_at, created_at) VALUES (?, ?, ?, ?, 'OPEN', ?, ?)",
    id, subjectPersonId, visitId, k, Number(arrivalDueAt) || (now + 3600000), now
  );
  return { ok: true, requestId: id, kind: k, status: "OPEN" };
}

/**
 * H042: Language-preference lock persisted onto person & downstream tasks.
 */
export function lockPersonLanguage(sql, { subjectPersonId, lang }) {
  const l = String(lang || "").toLowerCase();
  if (!["en", "hi", "te"].includes(l)) throw new ClinicError(400, "INVALID_LANG", "Language must be en, hi, or te");
  sql.exec("UPDATE person SET preferred_lang = ?, language_locked = 1, version = version + 1 WHERE id = ?", l, subjectPersonId);
  return { ok: true, subjectPersonId, preferredLang: l, languageLocked: true };
}

/**
 * H043: Flag duplicate patient identities for Supervisor review (NEVER auto-merge on name alone!).
 */
export function flagDuplicateMerge(sql, { personAId, personBId, reason = "Similar display name", actorRole = "RECEPTION", action = "flag", flagId = "", now = Date.now() }) {
  if (action === "merge") {
    requireRole(actorRole, ["SUPERVISOR"]);
    const f = sql.exec("SELECT * FROM h_merge_flag WHERE id = ?", flagId).toArray()[0] ?? null;
    if (!f) throw new ClinicError(404, "MERGE_FLAG_NOT_FOUND", "Merge flag not found");
    sql.exec("UPDATE h_merge_flag SET status = 'MERGED', reviewed_by = ? WHERE id = ?", actorRole, f.id);
    return { ok: true, status: "MERGED", flagId: f.id };
  }
  if (personAId === personBId) throw new ClinicError(400, "SAME_PERSON", "Cannot flag same person as duplicate");
  const id = newHandle("MRG", 6);
  sql.exec(
    "INSERT INTO h_merge_flag (id, person_a_id, person_b_id, reason, status, reviewed_by, created_at) VALUES (?, ?, ?, ?, 'PENDING_SUPERVISOR', NULL, ?)",
    id, personAId, personBId, String(reason).slice(0, 120), now
  );
  return { ok: true, flagId: id, status: "PENDING_SUPERVISOR", autoMerged: false };
}

/**
 * H044: Exactly one arrival-to-consult handoff alert for nursing station per visit.
 */
export function emitNursingArrivalAlert(sql, { visitId, subjectPersonId, now = Date.now() }) {
  const existing = sql
    .exec("SELECT * FROM escalation WHERE department = 'NURSING' AND kind = 'ARRIVAL_HANDOFF' AND subject_id = ?", visitId)
    .toArray()[0] ?? null;
  if (existing) return { ok: true, duplicate: true, alertId: existing.id };
  const id = newHandle("NRS", 6);
  sql.exec(
    "INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES (?, 'NURSING', 'ARRIVAL_HANDOFF', ?, ?, 2, 'OPEN', ?, ?)",
    id, visitId, `Patient ${subjectPersonId} arrived for consult`, now + 10 * 60000, now
  );
  return { ok: true, duplicate: false, alertId: id };
}
