import { PUBLIC_CORPUS_DIGEST, SAHYOG_PUBLIC_FACTS } from "./public-facts.mjs";

const UNSAFE_HTML_OR_HEADER_RE = /<\/?[a-z][^>]*>|(?:Set-Cookie|Authorization)\s*:/i;
const RAW_PHONE_OR_SECRET_RE = /\+\d{8,15}|\bDEMO\s+[0-9A-Fa-f]{12}\b|CLINIC_[A-Z_]+|\b\d{10,15}\b/i;
const DIAGNOSIS_RE = /\b(you (?:have been diagnosed|may have|definitely have|have (?:a |an )?(?:fever|infection|disease|diabetes|cancer|tumor|fracture|deficiency|illness|condition|positive))|diagnosed with|prescribe|take \d+\s*mg|your report shows|test value is)\b/i;
const URL_RE = /https?:\/\/\S+/i;
const FOREIGN_PRIVATE_MARKER_RE = /\bKABIR_PRIVATE\b/;

const SAFE_FALLBACK_REPLY = "I couldn't verify that. Please check the appointment status before retrying.";

/**
 * Verify every planned response against live DB state, approved public corpus, and safety schema.
 * Rolls back on validation failure; forces SILENT when ownership is HUMAN or profile muted.
 */
export function validateAndProjectOutput(sql, plan, {
  traceId,
  profile = null,
  enquiry = null,
  ragIndex = null,
  corpusDigest = PUBLIC_CORPUS_DIGEST,
  now = Date.now(),
  allowedCode = ""
}) {
  const modeRow = sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").toArray()[0] ?? null;
  const activeMode = modeRow?.value || "PAUSED";
  const isSilentReplay = plan?.directive === "SILENT";

  // 1. Live Permission & Ownership Check (even on replays and cached answers!)
  const liveProfile = profile
    ? sql.exec("SELECT * FROM clinic_profile WHERE id = ?", profile.id).toArray()[0] ?? null
    : null;
  const liveEnquiry = enquiry
    ? sql.exec("SELECT * FROM enquiry WHERE id = ?", enquiry.id).toArray()[0] ?? null
    : null;

  // Check if ANY active enquiry owned by this tester alias is currently HUMAN-locked
  const hasActiveHumanLock = liveProfile?.alias
    ? sql
        .exec(
          "SELECT id FROM enquiry WHERE alias = ? AND owner = 'HUMAN' AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED') LIMIT 1",
          liveProfile.alias
        )
        .toArray().length > 0
    : liveEnquiry?.owner === "HUMAN";

  if (hasActiveHumanLock || liveProfile?.muted === 1 || activeMode === "PAUSED" && plan?.requiresActiveMode) {
    return {
      ok: true,
      directive: "SILENT",
      reply: "",
      traceId,
      blockedReason: hasActiveHumanLock ? "HUMAN_LOCKED" : liveProfile?.muted === 1 ? "MUTED" : "PAUSED"
    };
  }

  if (liveProfile?.locked === 1 && plan?.templateId !== "PRIVACY_LOCK") {
    return {
      ok: true,
      directive: "REPLY",
      reply: "Sahyog Demo Clinic · This profile is locked for identity verification. Ask reception for assistance.",
      traceId
    };
  }

  if (isSilentReplay || plan?.directive === "SILENT") {
    return { ok: true, directive: "SILENT", reply: "", traceId };
  }

  // 2. Public Fact Evidence Check
  if (plan?.evidence?.type === "PUBLIC_FACT") {
    const ev = plan.evidence;
    const activeRec = ragIndex
      ? ragIndex.getApprovedRecord(ev.topicId, ev.locale, now)
      : SAHYOG_PUBLIC_FACTS.find((r) => r.id === ev.topicId && r.locale === ev.locale && r.approved);
    if (
      !activeRec ||
      ev.corpusDigest !== corpusDigest ||
      Date.now && now < Date.parse(activeRec.effectiveFrom) ||
      now > Date.parse(activeRec.effectiveUntil) ||
      !String(plan.reply).includes(activeRec.answer)
    ) {
      return {
        ok: false,
        reason: "INVALID_PUBLIC_FACT_EVIDENCE",
        directive: "REPLY",
        reply: SAFE_FALLBACK_REPLY,
        traceId
      };
    }
  }

  // 3. Personalized Claim Check (booked visit, moved visit, cancelled visit, work item, foreign leak check)
  if (plan?.evidence?.type === "VISIT_BOOKED") {
    const ev = plan.evidence;
    const v = sql.exec("SELECT * FROM visit WHERE id = ?", ev.visitId).toArray()[0] ?? null;
    const vEnq = v ? sql.exec("SELECT * FROM enquiry WHERE id = ?", v.enquiry_id).toArray()[0] ?? null : null;
    if (
      !v ||
      !vEnq ||
      v.status !== "BOOKED" ||
      (liveProfile && vEnq.alias !== liveProfile.alias) ||
      (ev.expectedVersion && v.version !== ev.expectedVersion) ||
      v.start_at !== ev.startAt
    ) {
      return {
        ok: false,
        reason: "INVALID_BOOKING_EVIDENCE",
        directive: "REPLY",
        reply: SAFE_FALLBACK_REPLY,
        traceId
      };
    }
  } else if (plan?.evidence?.type === "WORK_LOGGED") {
    const ev = plan.evidence;
    const w = sql.exec("SELECT * FROM clinic_work WHERE id = ?", ev.workId).toArray()[0] ?? null;
    if (!w || !["OPEN", "IN_PROGRESS", "REOPENED"].includes(w.state) || (liveProfile && w.profile_id && w.profile_id !== liveProfile.id)) {
      return {
        ok: false,
        reason: "INVALID_WORK_EVIDENCE",
        directive: "REPLY",
        reply: SAFE_FALLBACK_REPLY,
        traceId
      };
    }
  } else if (plan?.evidence?.type === "HOLD_CHALLENGE") {
    const ev = plan.evidence;
    const c = sql.exec("SELECT * FROM challenge WHERE id = ?", ev.challengeId).toArray()[0] ?? null;
    if (!c || c.used_at !== null || c.expires <= now) {
      return {
        ok: false,
        reason: "EXPIRED_CHALLENGE_EVIDENCE",
        directive: "REPLY",
        reply: SAFE_FALLBACK_REPLY,
        traceId
      };
    }
  } else if (plan?.evidence?.type === "VISIT_CANCELLED") {
    const ev = plan.evidence;
    const v = sql.exec("SELECT * FROM visit WHERE id = ?", ev.visitId).toArray()[0] ?? null;
    const vEnq = v ? sql.exec("SELECT * FROM enquiry WHERE id = ?", v.enquiry_id).toArray()[0] ?? null : null;
    if (!v || !vEnq || v.status !== "CANCELLED" || (liveProfile && vEnq.alias !== liveProfile.alias)) {
      return {
        ok: false,
        reason: "INVALID_CANCEL_EVIDENCE",
        directive: "REPLY",
        reply: SAFE_FALLBACK_REPLY,
        traceId
      };
    }
  }

  // 4. Safety & Formatting Check
  const replyText = String(plan?.reply ?? "");
  const codePoints = [...replyText].length;
  if (codePoints < 1 || codePoints > 1200) {
    return {
      ok: false,
      reason: "REPLY_LENGTH_INVALID",
      directive: liveProfile || liveEnquiry ? "REPLY" : "SILENT",
      reply: liveProfile || liveEnquiry ? SAFE_FALLBACK_REPLY : "",
      traceId
    };
  }
  if (
    UNSAFE_HTML_OR_HEADER_RE.test(replyText) ||
    RAW_PHONE_OR_SECRET_RE.test(replyText) ||
    DIAGNOSIS_RE.test(replyText) ||
    URL_RE.test(replyText) ||
    FOREIGN_PRIVATE_MARKER_RE.test(replyText)
  ) {
    return {
      ok: false,
      reason: "UNSAFE_CONTENT_BLOCKED",
      directive: liveProfile || liveEnquiry ? "REPLY" : "SILENT",
      reply: liveProfile || liveEnquiry ? SAFE_FALLBACK_REPLY : "",
      traceId
    };
  }

  // Reject foreign 6-digit challenge codes outside the active challenge template (ignoring CE-/CV-/SR- record IDs)
  const codeScanText = replyText.replace(/\b(?:CE|CV|SR)-[0-9A-Z]+\b/gi, "");
  const digits6 = codeScanText.match(/\b\d{6}\b/g) || [];
  if (digits6.length > 0) {
    if (!allowedCode || digits6.some((d) => d !== allowedCode)) {
      return {
        ok: false,
        reason: "UNAUTHORIZED_CODE_DISCLOSURE",
        directive: liveProfile || liveEnquiry ? "REPLY" : "SILENT",
        reply: liveProfile || liveEnquiry ? SAFE_FALLBACK_REPLY : "",
        traceId
      };
    }
  }

  // Verify no cross-profile CE-/CV-/SR- IDs appear inside reply
  const referencedIds = replyText.match(/\b(?:CE|CV|SR)-[0-9A-Z]+\b/g) || [];
  for (const refId of referencedIds) {
    if (refId.startsWith("CE-") && liveProfile) {
      const row = sql.exec("SELECT alias FROM enquiry WHERE id = ?", refId).toArray()[0] ?? null;
      if (row && row.alias !== liveProfile.alias) {
        return { ok: false, reason: "CROSS_PROFILE_ENQUIRY_LEAK", directive: "SILENT", reply: "", traceId };
      }
    } else if (refId.startsWith("CV-") && liveProfile) {
      const row = sql
        .exec("SELECT e.alias FROM visit v JOIN enquiry e ON e.id = v.enquiry_id WHERE v.id = ?", refId)
        .toArray()[0] ?? null;
      if (row && row.alias !== liveProfile.alias) {
        return { ok: false, reason: "CROSS_PROFILE_VISIT_LEAK", directive: "SILENT", reply: "", traceId };
      }
    } else if (refId.startsWith("SR-") && liveProfile) {
      const row = sql.exec("SELECT profile_id FROM clinic_work WHERE id = ?", refId).toArray()[0] ?? null;
      if (row && row.profile_id && row.profile_id !== liveProfile.id) {
        return { ok: false, reason: "CROSS_PROFILE_WORK_LEAK", directive: "SILENT", reply: "", traceId };
      }
    }
  }

  return {
    ok: true,
    directive: "REPLY",
    reply: replyText,
    traceId
  };
}
