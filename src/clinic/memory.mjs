import { allocateProfileAlias } from "./schema.mjs";
import { formatClinicIST } from "./copy.mjs";

const DAY_MS = 86400000;
const THIRTY_DAYS_MS = 30 * DAY_MS;
const NINETY_DAYS_MS = 90 * DAY_MS;

function shortHex4(src) {
  return String(src ?? "").slice(-4).toUpperCase() || "0000";
}

/**
 * Find or atomically create a minimal clinic profile for a verified sender or alias.
 * Concurrent first messages race cleanly on uniq_clinic_profile_sender and select the winner.
 */
export function resolveOrCreateProfile(sql, {
  tenant = "sahyog-demo",
  numberId = "wa-num-1",
  senderDigest = null,
  alias = null,
  displayAlias = "",
  preferredLang = "en",
  allowCreate = true,
  idFn,
  now
}) {
  if (senderDigest) {
    const existing = sql
      .exec(
        "SELECT * FROM clinic_profile WHERE tenant = ? AND number_id = ? AND sender_digest = ?",
        tenant,
        numberId,
        senderDigest
      )
      .toArray()[0] ?? null;
    if (existing) {
      sql.exec("UPDATE clinic_profile SET last_seen_at = ? WHERE id = ?", now, existing.id);
      return { ...existing, last_seen_at: now, isNew: false };
    }
    if (!allowCreate) return null;

    const assignedAlias = alias || allocateProfileAlias(sql, preferredLang);
    const profId = idFn("CP");
    const safeDisplay = displayAlias || `Visitor-${shortHex4(senderDigest)}`;
    try {
      sql.exec(
        `INSERT INTO clinic_profile (
          id, tenant, number_id, sender_digest, key_version, alias, display_alias,
          lang, period, memory_consent, locked, muted, created_at, last_seen_at, version
        ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, NULL, 0, 0, 0, ?, ?, 1)`,
        profId,
        tenant,
        numberId,
        senderDigest,
        assignedAlias,
        safeDisplay,
        preferredLang,
        now,
        now
      );
      const created = sql.exec("SELECT * FROM clinic_profile WHERE id = ?", profId).one();
      ensureThreadForProfile(sql, { profileId: created.id, idFn, now });
      return { ...created, isNew: true };
    } catch {
      // Concurrent insert loser -> select winner cleanly
      const winner = sql
        .exec(
          "SELECT * FROM clinic_profile WHERE tenant = ? AND number_id = ? AND sender_digest = ?",
          tenant,
          numberId,
          senderDigest
        )
        .one();
      sql.exec("UPDATE clinic_profile SET last_seen_at = ? WHERE id = ?", now, winner.id);
      return { ...winner, last_seen_at: now, isNew: false };
    }
  }

  if (alias) {
    const existing = sql
      .exec("SELECT * FROM clinic_profile WHERE alias = ? LIMIT 1", alias)
      .toArray()[0] ?? null;
    if (existing) {
      sql.exec("UPDATE clinic_profile SET last_seen_at = ? WHERE id = ?", now, existing.id);
      return { ...existing, last_seen_at: now, isNew: false };
    }
    if (!allowCreate) return null;
    const tester = sql.exec("SELECT preferred_lang FROM tester WHERE alias = ?", alias).toArray()[0] ?? null;
    if (!tester) return null;

    const profId = idFn("CP");
    const safeDisplay = displayAlias || (alias.length === 1 ? `Tester ${alias}` : `Visitor-${shortHex4(alias)}`);
    sql.exec(
      `INSERT INTO clinic_profile (
        id, tenant, number_id, sender_digest, key_version, alias, display_alias,
        lang, period, memory_consent, locked, muted, created_at, last_seen_at, version
      ) VALUES (?, ?, ?, NULL, 1, ?, ?, ?, NULL, 0, 0, 0, ?, ?, 1)`,
      profId,
      tenant,
      numberId,
      alias,
      safeDisplay,
      tester.preferred_lang || preferredLang,
      now,
      now
    );
    const created = sql.exec("SELECT * FROM clinic_profile WHERE id = ?", profId).one();
    ensureThreadForProfile(sql, { profileId: created.id, idFn, now });
    return { ...created, isNew: true };
  }

  return null;
}

export function ensureThreadForProfile(sql, { profileId, idFn, now }) {
  const existing = sql.exec("SELECT * FROM clinic_thread WHERE profile_id = ?", profileId).toArray()[0] ?? null;
  if (existing) return existing;
  const threadId = idFn("CT");
  sql.exec(
    `INSERT OR IGNORE INTO clinic_thread (
      id, profile_id, enquiry_id, active_visit_id, pending_question, preferred_date, period, last_offer_id, state_version, updated_at
    ) VALUES (?, ?, NULL, NULL, '', NULL, NULL, NULL, 1, ?)`,
    threadId,
    profileId,
    now
  );
  return sql.exec("SELECT * FROM clinic_thread WHERE profile_id = ?", profileId).one();
}

export function updateThreadFocus(sql, {
  profileId,
  enquiryId = undefined,
  activeVisitId = undefined,
  pendingQuestion = undefined,
  preferredDate = undefined,
  period = undefined,
  lastOfferId = undefined,
  idFn,
  now
}) {
  const thread = ensureThreadForProfile(sql, { profileId, idFn, now });
  sql.exec(
    `UPDATE clinic_thread SET
       enquiry_id = COALESCE(?, enquiry_id),
       active_visit_id = COALESCE(?, active_visit_id),
       pending_question = COALESCE(?, pending_question),
       preferred_date = COALESCE(?, preferred_date),
       period = COALESCE(?, period),
       last_offer_id = COALESCE(?, last_offer_id),
       state_version = state_version + 1,
       updated_at = ?
     WHERE id = ?`,
    enquiryId === undefined ? null : enquiryId,
    activeVisitId === undefined ? null : activeVisitId,
    pendingQuestion === undefined ? null : pendingQuestion,
    preferredDate === undefined ? null : preferredDate,
    period === undefined ? null : period,
    lastOfferId === undefined ? null : lastOfferId,
    now,
    thread.id
  );
  return sql.exec("SELECT * FROM clinic_thread WHERE id = ?", thread.id).one();
}

export function clearThreadOfferAndFocus(sql, { profileId, clearEnquiry = false, clearVisit = false, now }) {
  const thread = sql.exec("SELECT * FROM clinic_thread WHERE profile_id = ?", profileId).toArray()[0] ?? null;
  if (!thread) return;
  sql.exec(
    `UPDATE clinic_thread SET
       enquiry_id = CASE WHEN ? THEN NULL ELSE enquiry_id END,
       active_visit_id = CASE WHEN ? THEN NULL ELSE active_visit_id END,
       pending_question = '',
       last_offer_id = NULL,
       state_version = state_version + 1,
       updated_at = ?
     WHERE id = ?`,
    clearEnquiry ? 1 : 0,
    clearVisit ? 1 : 0,
    now,
    thread.id
  );
}

/**
 * Record bounded safe summary turn ONLY when optional memory_consent === 1 (zero raw transcripts/codes/symptoms).
 */
export function recordSafeTurn(sql, {
  profile,
  threadId,
  role,
  intent = "unknown",
  safeSummary,
  action = "",
  resultRef = null,
  idFn,
  now,
  force = false
}) {
  if (!profile) return null;
  if (!force && profile.memory_consent !== 1) return null;
  const turnId = idFn("TN");
  sql.exec(
    `INSERT INTO clinic_turn (id, profile_id, thread_id, event_time, role, intent, safe_summary, action, result_ref, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    turnId,
    profile.id,
    threadId,
    now,
    role,
    String(intent).slice(0, 32),
    String(safeSummary).slice(0, 240),
    String(action).slice(0, 48),
    resultRef ? String(resultRef).slice(0, 64) : null,
    now + THIRTY_DAYS_MS
  );
  return turnId;
}

/**
 * Load active DB bookings, open staff work, and last 6 safe turns for context recap ("What did we decide?").
 */
export function loadReturningContext(sql, profile) {
  const thread = sql.exec("SELECT * FROM clinic_thread WHERE profile_id = ?", profile.id).toArray()[0] ?? null;
  const activeVisits = sql
    .exec(
      `SELECT v.*, e.service, e.status AS enquiry_status, e.owner
       FROM visit v
       JOIN enquiry e ON e.id = v.enquiry_id
       WHERE e.alias = ? AND v.status IN ('BOOKED','CHECKED_IN','HELD')
       ORDER BY v.start_at ASC LIMIT 5`,
      profile.alias
    )
    .toArray();
  const openWork = sql
    .exec(
      `SELECT id, category, safe_note, state, due_at
       FROM clinic_work
       WHERE profile_id = ? AND state IN ('OPEN','IN_PROGRESS','REOPENED')
       ORDER BY created_at DESC LIMIT 5`,
      profile.id
    )
    .toArray();
  const safeTurns = profile.memory_consent === 1
    ? sql
        .exec(
          `SELECT * FROM clinic_turn
           WHERE profile_id = ? AND (expires_at IS NULL OR expires_at > 0)
           ORDER BY event_time DESC, rowid DESC LIMIT 6`,
          profile.id
        )
        .toArray()
        .reverse()
    : [];

  return { thread, activeVisits, openWork, safeTurns };
}

export function buildContextRecapCopy(profile, ctx, lang = "en") {
  const parts = [];
  const nameUsed = profile.memory_consent === 1 && profile.display_alias && !profile.display_alias.startsWith("Visitor-")
    ? `${profile.display_alias}: `
    : "";

  if (ctx.activeVisits.length > 0) {
    const v = ctx.activeVisits[0];
    if (lang === "hi") {
      parts.push(`${nameUsed}आपकी वर्तमान बुकिंग ${v.id} (${v.service}) ${formatClinicIST(v.start_at)} (${v.resource}) को दर्ज है।`);
    } else if (lang === "te") {
      parts.push(`${nameUsed}మీ ప్రస్తుత బుకింగ్ ${v.id} (${v.service}) ${formatClinicIST(v.start_at)} (${v.resource}) కు ఉంది.`);
    } else {
      parts.push(`${nameUsed}Your current booking is ${v.id} (${v.service}) on ${formatClinicIST(v.start_at)} at ${v.resource}.`);
    }
  } else {
    parts.push("You have no active upcoming visit scheduled right now.");
  }

  if (profile.memory_consent === 1 && ctx.safeTurns.length > 0) {
    const topics = ctx.safeTurns
      .filter((t) => t.role === "USER" && t.safe_summary)
      .slice(-2)
      .map((t) => t.safe_summary)
      .join("; ");
    if (topics) {
      parts.push(`Earlier note: ${topics}.`);
    }
  }

  if (profile.memory_consent === 1 && profile.period) {
    parts.push(`Preferred period: ${profile.period}.`);
  }

  if (ctx.openWork.length > 0) {
    const w = ctx.openWork[0];
    parts.push(`Open reception request: ${w.id} (${w.category}).`);
  }

  return parts.join(" ").trim();
}

export function forgetPreferences(sql, { profile, now }) {
  sql.exec(
    "UPDATE clinic_profile SET lang = 'en', period = NULL, version = version + 1 WHERE id = ?",
    profile.id
  );
  sql.exec("UPDATE tester SET preferred_lang = 'en' WHERE alias = ?", profile.alias);
  sql.exec("UPDATE clinic_thread SET period = NULL, preferred_date = NULL, updated_at = ? WHERE profile_id = ?", now, profile.id);
}

export function forgetHistory(sql, { profile, now }) {
  sql.exec("DELETE FROM clinic_turn WHERE profile_id = ?", profile.id);
  sql.exec("UPDATE clinic_profile SET memory_consent = 0, version = version + 1 WHERE id = ?", profile.id);
  sql.exec(
    "UPDATE clinic_thread SET enquiry_id = NULL, active_visit_id = NULL, pending_question = '', preferred_date = NULL, period = NULL, last_offer_id = NULL, state_version = state_version + 1, updated_at = ? WHERE profile_id = ?",
    now,
    profile.id
  );
  // Cancel pending challenges while keeping booked visits and open work intact
  sql.exec(
    `UPDATE challenge SET used_at = ?
     WHERE used_at IS NULL AND enquiry_id IN (SELECT id FROM enquiry WHERE alias = ?)`,
    now,
    profile.alias
  );
  sql.exec(
    `UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1
     WHERE status = 'HELD' AND enquiry_id IN (SELECT id FROM enquiry WHERE alias = ?)`,
    now,
    profile.alias
  );
}

/**
 * Trigger batched retention pruning (turns >30d, idle preferences >90d, expired inbound >48h).
 */
export function purgeExpiredMemory(sql, now) {
  sql.exec(
    `DELETE FROM clinic_turn WHERE id IN (
       SELECT id FROM clinic_turn WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT 100
     )`,
    now
  );
  sql.exec(
    "UPDATE clinic_profile SET period = NULL, version = version + 1 WHERE period IS NOT NULL AND last_seen_at <= ?",
    now - NINETY_DAYS_MS
  );
  sql.exec(
    "DELETE FROM clinic_inbound WHERE expires_at <= ?",
    now
  );
}
