import { ClinicError } from "../store.mjs";
import { buildBranchSvgMap, detectLanguageAuto, formatPaiseINR, writeHospitalAudit } from "./utils.mjs";

const APPROVED_PREP_SHEETS = Object.freeze({
  LAB_FASTING_STD: {
    id: "LAB_FASTING_STD",
    title: "Staff-Approved Routine Lab Preparation (Administrative)",
    fasting: "Refer to your clinician's written fasting instruction; bring your existing test request.",
    hydration: "Plain water policy per ordering clinician sheet only.",
    medicationHold: "Do not stop any medicine unless explicitly instructed by your clinician.",
    approvedBy: "Sahyog Lab Admin (Fixture Rev 1)"
  },
  CONSULT_STD: {
    id: "CONSULT_STD",
    title: "Consultation Arrival Sheet",
    fasting: "No special fasting instruction on file.",
    hydration: "Normal intake.",
    medicationHold: "Bring current medication list for clinician review.",
    approvedBy: "Sahyog OPD Admin (Fixture Rev 1)"
  }
});

const DOC_CHECKLISTS = Object.freeze({
  IN_PERSON: ["Booking reference", "Hospital card or synthetic alias", "Prior paper notes (optional — never upload real IDs in chat)"],
  TELECONSULT: ["Booking reference", "Stable internet connection", "Consent receipt confirmed"],
  HOME_VISIT: ["Booking reference", "Service-zone address pin", "Adult attendant present"],
  LAB: ["Booking reference", "Existing test request sheet"],
  IMAGING: ["Booking reference", "Clinician imaging order"]
});

const MICRO_CARDS = Object.freeze({
  en: {
    CHECKIN: "Arrive 10 minutes early at Reception Counter 1 via step-free Gate A. No clinical advice is shown on waiting-room cards.",
    PARKING: "Visitor parking is at Gate B (availability unconfirmed). Ask reception for accessibility support."
  },
  hi: {
    CHECKIN: "स्टेप-फ़्री गेट A से 10 मिनट पहले रिसेप्शन काउंटर 1 पर आएं। प्रतीक्षा कार्ड पर कोई चिकित्सीय सलाह नहीं दी जाती।",
    PARKING: "आगंतुक पार्किंग गेट B पर है (उपलब्धता सुनिश्चित नहीं है)।"
  },
  te: {
    CHECKIN: "స్టెప్-ఫ్రీ గేట్ A ద్వారా 10 నిమిషాలు ముందుగా రిసెప్షన్ కౌంటర్ 1 వద్దకు రండి. ఇక్కడ వైద్య సలహా చూపబడదు.",
    PARKING: "సందర్శకుల పార్కింగ్ గేట్ B వద్ద ఉంది (ఖాళీ స్థలం నిర్ధారించబడలేదు)."
  }
});

export function searchClinicians(sql, { specialtyId = "", branchId = "", mode = "", lang = "", includeAbsent = false } = {}) {
  const rows = sql.exec("SELECT * FROM clinician ORDER BY name ASC").toArray();
  const filtered = rows.filter((c) => {
    if (!includeAbsent && c.absent === 1) return false;
    if (specialtyId && c.specialty_id !== String(specialtyId).toUpperCase()) return false;
    if (branchId && c.branch_id !== String(branchId).toUpperCase()) return false;
    const modes = JSON.parse(c.modes_json || "[]");
    const langs = JSON.parse(c.languages_json || "[]");
    if (mode && !modes.includes(String(mode).toUpperCase())) return false;
    if (lang && !langs.includes(String(lang).toLowerCase())) return false;
    return true;
  });
  return {
    ok: true,
    count: filtered.length,
    suggestion: filtered.length === 0 ? "No matching clinicians. Try clearing a filter (branch, language, or mode)." : "",
    clinicians: filtered.map((c) => ({
      id: c.id,
      name: c.name,
      credentials: c.credentials,
      specialtyId: c.specialty_id,
      branchId: c.branch_id,
      languages: JSON.parse(c.languages_json || "[]"),
      modes: JSON.parse(c.modes_json || "[]"),
      gender: c.gender,
      absent: Boolean(c.absent)
    }))
  };
}

export function getClinicianProfile(sql, { clinicianId }) {
  const c = sql.exec("SELECT * FROM clinician WHERE id = ?", String(clinicianId || "").toUpperCase()).toArray()[0] ?? null;
  if (!c) throw new ClinicError(404, "CLINICIAN_NOT_FOUND", "Clinician ID not found");
  const shifts = sql.exec("SELECT id, branch_id, date_str, start_min, end_min, mode, status FROM shift WHERE clinician_id = ?", c.id).toArray();
  return {
    ok: true,
    clinician: {
      id: c.id,
      name: c.name,
      credentials: c.credentials,
      specialtyId: c.specialty_id,
      branchId: c.branch_id,
      languages: JSON.parse(c.languages_json || "[]"),
      modes: JSON.parse(c.modes_json || "[]"),
      gender: c.gender,
      absent: Boolean(c.absent),
      bio: c.bio
    },
    shifts,
    hasConflict: shifts.some((s) => s.status === "CONFLICT")
  };
}

export function getFeeTransparency(sql, { serviceCode, branchId = "BR-MAIN", mode = "IN_PERSON", asOfDate = "2026-12-22" }) {
  const row = sql
    .exec(
      `SELECT * FROM fee_revision
       WHERE service_code = ? AND branch_id = ? AND mode = ? AND effective_from <= ? AND effective_until >= ?
       ORDER BY revision DESC LIMIT 1`,
      String(serviceCode || "").toUpperCase(),
      String(branchId || "BR-MAIN").toUpperCase(),
      String(mode || "IN_PERSON").toUpperCase(),
      asOfDate,
      asOfDate
    )
    .toArray()[0] ?? null;
  if (!row) throw new ClinicError(404, "TARIFF_NOT_FOUND", "No effective tariff found for requested service/branch/mode");
  const totalPaise = row.base_paise + row.tax_paise;
  return {
    ok: true,
    serviceCode: row.service_code,
    branchId: row.branch_id,
    mode: row.mode,
    revision: row.revision,
    basePaise: row.base_paise,
    taxPaise: row.tax_paise,
    depositPaise: row.deposit_paise,
    totalPaise,
    totalFormatted: formatPaiseINR(totalPaise),
    depositFormatted: formatPaiseINR(row.deposit_paise),
    inclusions: row.inclusions,
    disclaimer: "Simulated tariff revision; no real payment collected."
  };
}

export function checkPanelEligibility(sql, { panelId, serviceCode, employerCode = "" }) {
  const panel = sql.exec("SELECT * FROM panel WHERE id = ?", String(panelId || "").toUpperCase()).toArray()[0] ?? null;
  if (!panel) throw new ClinicError(404, "PANEL_NOT_FOUND", "Unknown insurance/corporate/TPA panel");
  const rules = JSON.parse(panel.rules_json || "{}");
  const cleanSvc = String(serviceCode || "").toUpperCase();
  const empMatch = rules.employer === "ANY" || String(employerCode || "").toUpperCase() === rules.employer;
  const svcCovered = Array.isArray(rules.coveredServices) && rules.coveredServices.includes(cleanSvc);
  if (!empMatch || !svcCovered) {
    return {
      ok: true,
      simulated: true,
      status: "REVIEW_REQUIRED",
      coverageGuaranteed: false,
      reason: !empMatch ? "EMPLOYER_CODE_MISMATCH" : "SERVICE_NOT_IN_PANEL",
      panelName: panel.name
    };
  }
  return {
    ok: true,
    simulated: true,
    status: "PROVISIONAL_MATCH",
    coverageGuaranteed: false,
    copayPct: Number(rules.copayPct || 0),
    panelName: panel.name,
    payerType: panel.payer_type
  };
}

export function getBranchMap(sql, { branchId = "BR-MAIN" }) {
  const branch = sql.exec("SELECT * FROM branch WHERE id = ?", String(branchId || "").toUpperCase()).toArray()[0] ?? null;
  if (!branch) throw new ClinicError(404, "BRANCH_NOT_FOUND", "Unknown branch ID");
  return {
    ok: true,
    branch: {
      id: branch.id,
      name: branch.name,
      address: branch.address,
      entryGate: branch.entry_gate,
      parkingGate: branch.parking_gate,
      lat: branch.lat,
      lng: branch.lng,
      erPhone: branch.er_phone
    },
    svg: buildBranchSvgMap(branch)
  };
}

export function getOperatingHoursOrEmergency(sql, { branchId = "BR-MAIN", dateStr = "2026-12-22", isEmergency = false }) {
  if (isEmergency) {
    return {
      ok: true,
      emergency: true,
      closedOverride: false,
      number: "112",
      message: "Emergency (India): Call 112 or proceed to the nearest ER immediately. This app cannot dispatch an ambulance."
    };
  }
  const branch = sql.exec("SELECT * FROM branch WHERE id = ?", String(branchId || "").toUpperCase()).toArray()[0] ?? null;
  if (!branch) throw new ClinicError(404, "BRANCH_NOT_FOUND", "Unknown branch ID");
  const hol = sql
    .exec("SELECT * FROM holiday WHERE branch_id = ? AND date_str = ? LIMIT 1", branch.id, String(dateStr))
    .toArray()[0] ?? null;
  if (hol && hol.closed === 1) {
    return {
      ok: true,
      emergency: false,
      open: false,
      holiday: hol.label,
      emergencyNumber: "112",
      hours: JSON.parse(branch.hours_json || "{}")
    };
  }
  return {
    ok: true,
    emergency: false,
    open: true,
    holiday: null,
    emergencyNumber: "112",
    hours: JSON.parse(branch.hours_json || "{}")
  };
}

export function getPrepInstructions(sql, { sheetId, now = Date.now() }) {
  const sheet = APPROVED_PREP_SHEETS[String(sheetId || "").toUpperCase()] ?? null;
  if (!sheet) {
    const revId = `REV-${globalThis.crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    sql.exec(
      `INSERT OR IGNORE INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at)
       VALUES (?, 'CLINICAL', 'MISSING_PREP_SHEET', ?, 'Missing approved prep/fasting/medication-hold sheet', 1, 'OPEN', ?, ?)`,
      revId,
      String(sheetId || "UNKNOWN").slice(0, 32),
      now + 15 * 60000,
      now
    );
    return {
      ok: true,
      simulated: true,
      found: false,
      reviewQueued: true,
      escalationId: revId,
      message: "No staff-approved preparation sheet found; clinical review queued. No fasting or medication advice generated."
    };
  }
  return { ok: true, simulated: true, found: true, sheet };
}

export function getDocumentChecklist({ mode = "IN_PERSON" }) {
  const cleanMode = String(mode || "IN_PERSON").toUpperCase();
  const items = DOC_CHECKLISTS[cleanMode];
  if (!items) throw new ClinicError(400, "INVALID_MODE", `Unsupported visit mode: ${cleanMode}`);
  return {
    ok: true,
    mode: cleanMode,
    checklist: items.map((label, idx) => ({ id: `DOC-${idx + 1}`, label, status: "PENDING" })),
    realIdAcceptedInChat: false
  };
}

export function detectChatLanguage({ text, explicitLang = "" }) {
  return { ok: true, ...detectLanguageAuto(text, explicitLang) };
}

export function getMicroCard({ topic = "CHECKIN", lang = "en" }) {
  const l = ["en", "hi", "te"].includes(String(lang).toLowerCase()) ? String(lang).toLowerCase() : "en";
  const t = String(topic || "CHECKIN").toUpperCase();
  const text = MICRO_CARDS[l]?.[t] ?? null;
  if (!text) throw new ClinicError(404, "CARD_NOT_FOUND", "Approved waiting-room micro-card not found");
  return { ok: true, topic: t, lang: l, text, clinicalAdvice: false };
}

export function getCarePlanFaq(sql, { subjectPersonId, planItemId, question = "", actorRole = "PATIENT", now = Date.now() }) {
  const item = sql
    .exec("SELECT * FROM plan_item WHERE id = ? AND subject_person_id = ? AND active = 1", String(planItemId || ""), String(subjectPersonId || ""))
    .toArray()[0] ?? null;
  if (!item) {
    return {
      ok: true,
      simulated: true,
      supported: false,
      message: "No released care-plan revision found for this person; abstaining cleanly."
    };
  }
  writeHospitalAudit(sql, { actorRole, subjectId: subjectPersonId, scope: "CARE_PLAN_FAQ", purpose: "READ", outcome: "OK", ref: item.id, now });
  const q = String(question || "").toLowerCase();
  if (q && !q.includes("schedule") && !q.includes("when") && !q.includes("code") && !q.includes("plan")) {
    return {
      ok: true,
      simulated: true,
      supported: false,
      message: "Question outside released care-plan administrative schedule; abstaining."
    };
  }
  return {
    ok: true,
    simulated: true,
    supported: true,
    reminderCode: item.reminder_code,
    scheduleLabel: item.schedule_label
  };
}
