import {
  formatClinicIST,
  formatTimeOnlyIST,
  getApprovedPrepNote,
  istDateTimeToUtcMs,
  renderClinicCopy,
  toIstDateStr
} from "./copy.mjs";
import { ensureClinicInitialized } from "./schema.mjs";
import {
  CLINIC_ACTIVE_ENQUIRY_STATES,
  CLINIC_VALID_INTENTS,
  CLINIC_VALID_LANGS,
  CLINIC_VALID_PERIODS,
  CLINIC_VALID_PURPOSES,
  CLINIC_VALID_SERVICES,
  detectClinicCues,
  normalizeClinicText,
  redactClinicText
} from "./policy.mjs";
import { deriveSenderDigest, normalizeVerifiedPhoneE164 } from "./identity.mjs";
import { transitionStaffWork } from "./staff-work.mjs";
import {
  expireOldHolds,
  findNextOpenDate,
  getDaySchedule,
  isDateWithinHorizon,
  listEligibleSlots,
  validateSlotForCommit
} from "./calendar.mjs";
import {
  checkClinicPermission,
  evaluateTaskGate,
  insertTaskIdempotent,
  OUTREACH_TASK_KINDS,
  scheduleDayBeforeTask,
  tickClinicTasks
} from "./tasks.mjs";

const MIN_MS = 60000;
const DAY_MS = 86400000;
const OFFER_TTL_MS = 10 * MIN_MS;
const HOLD_TTL_MS = 5 * MIN_MS;
const DEFAULT_CONSENT_TTL_MS = 30 * DAY_MS;
const RECEIPT_DEDUPE_WINDOW_MS = 10000;
const SUPERVISOR_ONLY_COMMANDS = new Set([
  "block",
  "unblock",
  "correctAttendance",
  "withdrawReport",
  "revokeRecall",
  "setMode",
  "workReopen",
  "resolveIdentityReview"
]);
const VALID_STAFF_COMMANDS = new Set([
  "claim",
  "verifyManual",
  "resolve",
  "withdraw",
  "releaseHold",
  "checkIn",
  "complete",
  "markNoShow",
  "verifyReport",
  "approveRecall",
  "disposition",
  "waitlist",
  "note",
  "takeover",
  "workStart",
  "workComplete",
  ...SUPERVISOR_ONLY_COMMANDS
]);
const VALID_DISPOSITIONS = new Set(["SENT_SIMULATED", "CALLED", "NO_ANSWER", "DECLINED", "DONE", "SKIPPED"]);
const VALID_SOURCES = new Set(["DESK", "SIM", "WA"]);
const VALID_CHANNELS = new Set(["WA", "DESK", "SIM"]);
const SUPERVISOR_ROLES = new Set(["SUPERVISOR"]);
const STAFF_ROLES = new Set(["RECEPTION", "SUPERVISOR"]);

/**
 * Domain error carrying an explicit HTTP status and stable machine code.
 */
export class ClinicError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = "ClinicError";
    this.status = status;
    this.code = code;
  }
}

// --- Synchronous Web-standard SHA-256 + HMAC-SHA256 (works inside transactionSync in Node & Workers) ---

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);
const H256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);
const UTF8_ENCODER = new TextEncoder();

function sha256Bytes(data) {
  const len = data.length;
  const bitLen = len * 8;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(data, 0);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const hash = new Uint32Array(H256_INIT);
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, hash[i], false);
  return out;
}

function bytesToHex(bytes) {
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function sha256Hex(str) {
  return bytesToHex(sha256Bytes(UTF8_ENCODER.encode(String(str ?? ""))));
}

function hmacSha256Hex(secret, message) {
  let keyBytes = UTF8_ENCODER.encode(String(secret));
  if (keyBytes.length > 64) {
    keyBytes = sha256Bytes(keyBytes);
  }
  const oPad = new Uint8Array(64);
  const iPad = new Uint8Array(64);
  oPad.fill(0x5c);
  iPad.fill(0x36);
  for (let i = 0; i < keyBytes.length; i += 1) {
    oPad[i] ^= keyBytes[i];
    iPad[i] ^= keyBytes[i];
  }
  const msgBytes = UTF8_ENCODER.encode(String(message));
  const inner = new Uint8Array(64 + msgBytes.length);
  inner.set(iPad, 0);
  inner.set(msgBytes, 64);
  const innerHash = sha256Bytes(inner);
  const outer = new Uint8Array(64 + 32);
  outer.set(oPad, 0);
  outer.set(innerHash, 64);
  return bytesToHex(sha256Bytes(outer));
}

function timingSafeHexEqual(a, b) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  let diff = sa.length ^ sb.length;
  const max = Math.max(sa.length, sb.length);
  for (let i = 0; i < max; i += 1) {
    diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function randomHexBytes(count) {
  const arr = new Uint8Array(count);
  globalThis.crypto.getRandomValues(arr);
  return bytesToHex(arr).toUpperCase();
}

function defaultSixDigitCode() {
  const arr = new Uint32Array(1);
  // Rejection sampling to avoid modulo bias over 2^32
  const limit = Math.floor(0x100000000 / 1000000) * 1000000;
  let val;
  do {
    globalThis.crypto.getRandomValues(arr);
    val = arr[0];
  } while (val >= limit);
  return String(val % 1000000).padStart(6, "0");
}

function defaultIdFn(prefix = "") {
  const raw = globalThis.crypto.randomUUID().replace(/-/g, "").toUpperCase();
  return prefix ? `${prefix}-${raw}` : raw;
}

function inferServiceFromText(normText, explicitService, cues) {
  if (explicitService && CLINIC_VALID_SERVICES.has(explicitService) && explicitService !== "UNKNOWN") {
    return explicitService;
  }
  if (cues.clinicalOrUrgent) return "";
  if (/\b(consult|consultation|doctor|checkup|opd|physician|परामर्श|डॉक्टर|కన్సల్టేషన్|డాక్టర్)\b/i.test(normText)) {
    return "CONSULT";
  }
  if (/\b(test|lab|blood|scan|x-ray|xray|ecg|sample|pathology|जांच|टेस्ट|लैब|టెస్ట్|ల్యాబ్|పరీక్ష)\b/i.test(normText)) {
    return "TEST";
  }
  return "";
}

function extractDemoPass(rawText, explicitPass = "") {
  const cleanExplicit = String(explicitPass ?? "").trim();
  if (/^[0-9A-Fa-f]{12}$/.test(cleanExplicit)) {
    return cleanExplicit.toUpperCase();
  }
  const m = /\bDEMO\s+([0-9A-Fa-f]{12})\b/i.exec(String(rawText ?? ""));
  return m ? m[1].toUpperCase() : "";
}

/**
 * Redact confirmation codes before persisting any turn payload in receipt or audit.
 */
function stripChallengeSecretsForReceipt(payload, rawCode = "") {
  if (!payload || typeof payload !== "object") return payload;
  const copy = { ...payload };
  if (rawCode && typeof copy.reply === "string") {
    const escaped = rawCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    copy.reply = copy.reply.replace(new RegExp(`\\b${escaped}\\b`, "g"), "[CODE_WITHHELD]");
  }
  if (copy.challengeId) {
    copy.reply = "Sahyog Demo Clinic · Confirmation code was already issued in the initial reply and is withheld on retry; request a fresh slot or command to issue a new code.";
    copy.codeWithheld = true;
    copy.requiresNewChallenge = true;
  }
  delete copy.confirmationCode;
  return copy;
}

/**
 * Transactional clinic CRM engine shared across local desk, demo, and Cloudflare Worker DO.
 */
export class ClinicStoreCore {
  /**
   * @param {{
   *   sql: { exec: (q: string, ...args: unknown[]) => any, transactionSync: <T>(fn: () => T) => T },
   *   secret: string,
   *   nowFn?: () => number,
   *   idFn?: (prefix?: string) => string,
   *   codeFn?: () => string
   * }} opts
   */
  constructor({ sql, secret, nowFn = () => Date.now(), idFn = defaultIdFn, codeFn = defaultSixDigitCode }) {
    if (!sql || typeof sql.exec !== "function" || typeof sql.transactionSync !== "function") {
      throw new ClinicError(500, "SQL_ADAPTER_INVALID", "Clinic SQL adapter is required");
    }
    if (typeof secret !== "string" || secret.length < 16) {
      throw new ClinicError(500, "CLINIC_SECRET_MISSING", "Clinic signing secret (>= 16 chars) is required");
    }
    this.sql = sql;
    this.secret = secret;
    this.nowFn = nowFn;
    this.idFn = idFn;
    this.codeFn = codeFn;
    this.sessionRates = new Map();
    this.storeRateTimestamps = [];
    this.v2SenderRates = new Map();
    this.v2TenantTimestamps = [];
    this.v2PassFailRates = new Map();
  }

  _checkV2RateLimit(senderKey, now) {
    const winStart = now - MIN_MS;
    this.v2TenantTimestamps = this.v2TenantTimestamps.filter((ts) => ts > winStart);
    if (this.v2TenantTimestamps.length >= 120) {
      throw new ClinicError(429, "THROTTLED", "Tenant rate limit exceeded (120/min)");
    }
    const existing = (this.v2SenderRates.get(senderKey) ?? []).filter((ts) => ts > winStart);
    if (existing.length >= 20) {
      this.v2SenderRates.set(senderKey, existing);
      throw new ClinicError(429, "THROTTLED", "Sender rate limit exceeded (20/min)");
    }
    existing.push(now);
    this.v2SenderRates.set(senderKey, existing);
    this.v2TenantTimestamps.push(now);
  }

  _checkV2PassFailLimit(bucketKey, now) {
    const winStart = now - 15 * MIN_MS;
    const list = (this.v2PassFailRates.get(bucketKey) ?? []).filter((ts) => ts > winStart);
    this.v2PassFailRates.set(bucketKey, list);
    if (list.length >= 5) {
      throw new ClinicError(429, "THROTTLED", "Too many failed pass attempts in 15 minutes");
    }
  }

  _recordV2PassFailure(bucketKey, now) {
    const winStart = now - 15 * MIN_MS;
    const list = (this.v2PassFailRates.get(bucketKey) ?? []).filter((ts) => ts > winStart);
    list.push(now);
    this.v2PassFailRates.set(bucketKey, list);
  }

  _digestPass(rawPass) {
    return hmacSha256Hex(this.secret, `PASS:${String(rawPass).toUpperCase()}`);
  }

  _digestChallengeCode(challengeId, code) {
    return hmacSha256Hex(this.secret, `CHAL:${challengeId}:${String(code).trim()}`);
  }

  _checkRateLimit(rateKey, now) {
    const windowStart = now - MIN_MS;
    this.storeRateTimestamps = this.storeRateTimestamps.filter((ts) => ts > windowStart);
    if (this.storeRateTimestamps.length >= 60) {
      throw new ClinicError(429, "STORE_RATE_LIMITED", "Clinic store rate limit exceeded (60/min)");
    }

    const existing = (this.sessionRates.get(rateKey) ?? []).filter((ts) => ts > windowStart);
    if (existing.length >= 12) {
      this.sessionRates.set(rateKey, existing);
      throw new ClinicError(429, "SESSION_RATE_LIMITED", "Session rate limit exceeded (12/min)");
    }
    existing.push(now);
    this.sessionRates.set(rateKey, existing);
    this.storeRateTimestamps.push(now);
  }

  _writeAudit({ actor, sessionId = "", requestId, entityType, entityId, event, oldState = null, newState = null, detail = {}, now }) {
    const cleanDetail = { ...detail };
    if (typeof cleanDetail.note === "string") {
      cleanDetail.note = redactClinicText(cleanDetail.note);
    }
    this.sql.exec(
      `INSERT INTO audit (actor, session_id, request_id, entity_type, entity_id, event, old_state, new_state, detail_json, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      actor,
      sessionId,
      requestId,
      entityType,
      entityId,
      event,
      oldState,
      newState,
      JSON.stringify(cleanDetail),
      now
    );
  }

  _findReceipt(scopeKey, requestId, inputDigest) {
    const row = this.sql
      .exec("SELECT * FROM receipt WHERE scope_key = ? AND request_id = ?", scopeKey, requestId)
      .toArray()[0] ?? null;
    if (!row) return null;
    if (!timingSafeHexEqual(row.input_digest, inputDigest)) {
      throw new ClinicError(409, "REQUEST_ID_CONFLICT", "requestId was already used with different inputs");
    }
    return row;
  }

  _findRecentDedupeReceipt(scopeKey, inputDigest, now) {
    const cutoff = now - RECEIPT_DEDUPE_WINDOW_MS;
    const latest = this.sql
      .exec(
        "SELECT * FROM receipt WHERE scope_key = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        scopeKey
      )
      .toArray()[0] ?? null;
    if (!latest || latest.created_at < cutoff) return null;
    return timingSafeHexEqual(latest.input_digest, inputDigest) ? latest : null;
  }

  _saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef, responseObj, rawCode = "", now }) {
    const safeObj = stripChallengeSecretsForReceipt(responseObj, rawCode);
    this.sql.exec(
      `INSERT OR IGNORE INTO receipt (scope_key, request_id, input_digest, outcome_ref, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      scopeKey,
      requestId,
      inputDigest,
      outcomeRef,
      JSON.stringify(safeObj),
      now
    );
  }

  /**
   * Initialize schema and return service health without exposing secrets.
   */
  getHealth({ now = this.nowFn() } = {}) {
    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      const schema = this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value;
      const mode = this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").one().value;
      const tickRow = this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'last_tick'").toArray()[0] ?? null;
      const resources = this.sql.exec("SELECT id, service, duration_min FROM resource ORDER BY id ASC").toArray();
      return {
        ok: true,
        service: "sahyog-demo-clinic",
        schema,
        mode,
        externalDelivery: "DISABLED_LOCAL_ONLY",
        lastTick: tickRow ? Number(tickRow.value) : null,
        resources
      };
    });
  }

  /**
   * Issue a single-use / scoped session token (DEMO <12-hex>) for synthetic tester A-E.
   */
  issueSession({ alias, preferredLang, ttlMs = 1800000, requestId = null, actor = "STAFF" }, now = this.nowFn()) {
    const cleanAlias = String(alias ?? "").trim().toUpperCase();
    if (!/^(?:[A-E]|P[0-9A-F]{24})$/.test(cleanAlias)) {
      throw new ClinicError(400, "INVALID_ALIAS", "Tester alias must be A-E or verified profile P...");
    }
    const cleanLang = preferredLang ? String(preferredLang).trim().toLowerCase() : null;
    if (cleanLang && !CLINIC_VALID_LANGS.has(cleanLang)) {
      throw new ClinicError(400, "INVALID_LANG", "preferredLang must be en, hi, or te");
    }

    const reqId = requestId || this.idFn("REQ");
    const rawPass = randomHexBytes(6); // 12 hex characters
    const digest = this._digestPass(rawPass);
    const sessionId = this.idFn("CS");
    const expires = now + Math.min(1800000, Math.max(60000, Number(ttlMs) || 1800000));

    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      const scopeKey = `SESSION:${cleanAlias}`;
      const inputDigest = sha256Hex(JSON.stringify({ alias: cleanAlias, cleanLang }));
      const existing = this._findReceipt(scopeKey, reqId, inputDigest);
      if (existing) {
        return { ...JSON.parse(existing.response_json), replayed: true };
      }

      if (cleanLang) {
        this.sql.exec("UPDATE tester SET preferred_lang = ? WHERE alias = ?", cleanLang, cleanAlias);
      }
      const tester = this.sql.exec("SELECT * FROM tester WHERE alias = ?", cleanAlias).one();
      this.sql.exec("UPDATE session SET revoked=1 WHERE alias=? AND revoked=0", cleanAlias);
      for (const row of this.sql.exec("SELECT id FROM enquiry WHERE alias=?", cleanAlias).toArray()) {
        this._expireHeldVisitsForEnquiry(row.id, now);
        this._revokeUnusedChallengesForEnquiry(row.id, now);
      }
      this.sql.exec(
        "INSERT INTO session (id, alias, pass_digest, expires, revoked, created) VALUES (?, ?, ?, ?, 0, ?)",
        sessionId,
        cleanAlias,
        digest,
        expires,
        now
      );
      this._writeAudit({
        actor,
        sessionId,
        requestId: reqId,
        entityType: "session",
        entityId: sessionId,
        event: "SESSION_ISSUED",
        oldState: null,
        newState: cleanAlias,
        detail: { alias: cleanAlias, expires },
        now
      });
      const resp = {
        ok: true,
        sessionId,
        alias: cleanAlias,
        preferredLang: tester.preferred_lang,
        pass: rawPass,
        commandToken: `DEMO ${rawPass}`,
        expires
      };
      // Store redacted copy in receipt (never persist raw pass!)
      this._saveReceipt({
        scopeKey,
        requestId: reqId,
        inputDigest,
        outcomeRef: sessionId,
        responseObj: {
          ok: true,
          sessionId,
          alias: cleanAlias,
          preferredLang: tester.preferred_lang,
          passWithheldOnReplay: true,
          expires
        },
        now
      });
      return resp;
    });
  }

  /**
   * Run periodic hold expiration, retention pruning & durable clinic task scheduling.
   */
  tick(now = this.nowFn(), { metrics = null, demoAccelerated = false } = {}) {
    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      return tickClinicTasks(this.sql, now, { metrics, demoAccelerated });
    });
  }

  /**
   * Enroll a verified synthetic phone number for hosted sender matching (Supervisor only).
   * Raw phone is hashed with CLINIC_IDENTITY_SECRET asynchronously and discarded immediately.
   */
  async enrollTrustedSender({
    phone,
    displayAlias = "",
    preferredLang = "en",
    identitySecret,
    tenant = "sahyog-demo",
    numberId = "wa-num-1",
    role = "",
    staffId = "SUPERVISOR",
    requestId = null
  }, now = this.nowFn()) {
    if (role !== "SUPERVISOR") {
      throw new ClinicError(403, "SUPERVISOR_REQUIRED", "Only SUPERVISOR may enroll trusted sender numbers");
    }
    const cleanLang = String(preferredLang || "en").trim().toLowerCase();
    if (!CLINIC_VALID_LANGS.has(cleanLang)) {
      throw new ClinicError(400, "INVALID_LANG", "preferredLang must be en, hi, or te");
    }
    const normalizedE164 = normalizeVerifiedPhoneE164(phone, { allowIndianNational: true });
    if (!normalizedE164) {
      throw new ClinicError(400, "INVALID_PHONE", "Enter a valid E.164 phone number or 10-digit Indian mobile");
    }
    const senderDigest = await deriveSenderDigest({
      identitySecret,
      keyVersion: 1,
      tenant,
      numberId,
      senderE164: normalizedE164
    });
    const reqId = requestId || this.idFn("ENR");

    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      const existing = this.sql
        .exec("SELECT * FROM clinic_profile WHERE tenant = ? AND number_id = ? AND sender_digest = ?", tenant, numberId, senderDigest)
        .toArray()[0] ?? null;
      if (existing) {
        if (displayAlias) {
          this.sql.exec("UPDATE clinic_profile SET display_alias = ?, lang = ?, version = version + 1 WHERE id = ?", displayAlias.slice(0, 64), cleanLang, existing.id);
        }
        return { ok: true, idempotent: true, profileId: existing.id, alias: existing.alias, displayAlias: displayAlias || existing.display_alias };
      }
      const bytes = new Uint8Array(12);
      globalThis.crypto.getRandomValues(bytes);
      const alias = "P" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
      this.sql.exec("INSERT INTO tester (alias, preferred_lang) VALUES (?, ?)", alias, cleanLang);
      const profileId = this.idFn("CP");
      const safeName = String(displayAlias || `Visitor-${alias.slice(1, 5)}`).trim().slice(0, 64);
      this.sql.exec(
        `INSERT INTO clinic_profile (
          id, tenant, number_id, sender_digest, key_version, alias, display_alias, lang, period,
          memory_consent, locked, muted, created_at, last_seen_at, version
        ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, NULL, 1, 0, 0, ?, ?, 1)`,
        profileId,
        tenant,
        numberId,
        senderDigest,
        alias,
        safeName,
        cleanLang,
        now,
        now
      );
      this._writeAudit({
        actor: staffId,
        requestId: reqId,
        entityType: "clinic_profile",
        entityId: profileId,
        event: "SENDER_ENROLLED",
        oldState: null,
        newState: alias,
        detail: { tenant, numberId, lang: cleanLang },
        now
      });
      return { ok: true, profileId, alias, displayAlias: safeName, lang: cleanLang };
    });
  }

  /**
   * Read supervisor observability summary.
   */
  getMetricsSummary({ windowMinutes = 15, metrics, publicCache = null, now = this.nowFn() }) {
    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      return metrics.getSummary(this.sql, {
        windowMinutes,
        now,
        publicCacheStats: publicCache ? publicCache.stats() : null
      });
    });
  }

  /**
   * Redacted backup snapshot export (Supervisor-only, excludes all digests/codes/passwords).
   */
  getExportSnapshot({ now = this.nowFn() } = {}) {
    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      return {
        ok: true,
        exportedAt: now,
        schema: this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value,
        mode: this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").one().value,
        testers: this.sql.exec("SELECT alias, preferred_lang FROM tester ORDER BY alias ASC").toArray(),
        profiles: this.sql.exec("SELECT id, tenant, number_id, key_version, alias, display_alias, lang, period, memory_consent, locked, muted, created_at, last_seen_at, version FROM clinic_profile ORDER BY created_at ASC").toArray(),
        enquiries: this.sql.exec("SELECT * FROM enquiry ORDER BY created ASC").toArray(),
        visits: this.sql.exec("SELECT * FROM visit ORDER BY created ASC").toArray(),
        blocks: this.sql.exec("SELECT * FROM block ORDER BY created_at ASC").toArray(),
        tasks: this.sql.exec("SELECT * FROM task ORDER BY due_at ASC").toArray(),
        workItems: this.sql.exec("SELECT * FROM clinic_work ORDER BY created_at ASC").toArray(),
        permissions: this.sql.exec("SELECT alias, channel, purpose, granted, grant_time, expires, revoked_at, source FROM permission").toArray(),
        recalls: this.sql.exec("SELECT * FROM recall ORDER BY created ASC").toArray(),
        results: this.sql.exec("SELECT * FROM result_event ORDER BY created ASC").toArray()
      };
    });
  }

  /**
   * Revoke active sessions & switch clinic_meta mode to PAUSED (used during backup restore checks).
   */
  pauseAndRevokeSessions(now = this.nowFn()) {
    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      this.sql.exec("UPDATE session SET revoked = 1 WHERE revoked = 0");
      this.sql.exec("INSERT OR REPLACE INTO clinic_meta VALUES ('mode', 'PAUSED')");
      return { ok: true, mode: "PAUSED" };
    });
  }

  /**
   * Authenticate a session pass or sessionId inside an active transaction.
   */
  _resolveSession(pass, sessionId, now) {
    if (pass) {
      const digest = this._digestPass(pass);
      const row = this.sql
        .exec("SELECT * FROM session WHERE pass_digest = ?", digest)
        .toArray()[0] ?? null;
      if (!row || row.revoked !== 0 || row.expires <= now) {
        return { provided: true, valid: false, session: null };
      }
      return { provided: true, valid: true, session: row };
    }
    if (sessionId) {
      const row = this.sql
        .exec("SELECT * FROM session WHERE id = ?", sessionId)
        .toArray()[0] ?? null;
      if (!row || row.revoked !== 0 || row.expires <= now) {
        return { provided: true, valid: false, session: null };
      }
      return { provided: true, valid: true, session: row };
    }
    return { provided: false, valid: false, session: null };
  }

  _revokeUnusedChallengesForEnquiry(enquiryId, now) {
    if (!enquiryId) return;
    this.sql.exec(
      "UPDATE challenge SET used_at = ? WHERE enquiry_id = ? AND used_at IS NULL",
      now,
      enquiryId
    );
  }

  _expireHeldVisitsForEnquiry(enquiryId, now) {
    if (!enquiryId) return;
    this.sql.exec(
      "UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE enquiry_id = ? AND status = 'HELD'",
      now,
      enquiryId
    );
  }

  _holdOutreachTasksForHuman(enquiryId, now) {
    this.sql.exec(
      `UPDATE task SET state = 'HELD', reason = 'HUMAN_OWNED', updated_at = ?
       WHERE enquiry_id = ? AND kind IN ('DAY_BEFORE','NO_SHOW_REBOOK','REPORT_READY','RETEST') AND state IN ('SCHEDULED','DUE','CLAIMED')`,
      now,
      enquiryId
    );
  }

  _formatSlotSummary(slots) {
    return slots.map((s) => `${s.choice}) ${s.label}`).join(", ");
  }

  _findEnquiryForTurn({ alias, explicitEnquiryId, resolvedService }) {
    if (explicitEnquiryId) {
      const row = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", explicitEnquiryId).toArray()[0] ?? null;
      if (!row) return null;
      if (alias && row.alias !== alias) return null;
      return row;
    }
    if (!alias) return null;
    if (resolvedService && resolvedService !== "UNKNOWN") {
      const match = this.sql
        .exec(
          `SELECT * FROM enquiry
           WHERE alias = ? AND service = ? AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED')
           ORDER BY updated DESC, rowid DESC LIMIT 1`,
          alias,
          resolvedService
        )
        .toArray()[0] ?? null;
      if (match) return match;
    }
    const activeList = this.sql
      .exec(
        `SELECT * FROM enquiry
         WHERE alias = ? AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED')
         ORDER BY updated DESC, rowid DESC LIMIT 2`,
        alias
      )
      .toArray();
    if (activeList.length === 1) return activeList[0];
    if (activeList.length > 1) return activeList[0];

    // Fall back to latest enquiry if a NO_SHOW / COMPLETED recall/rebook is pending
    return (
      this.sql
        .exec("SELECT * FROM enquiry WHERE alias = ? ORDER BY updated DESC, rowid DESC LIMIT 1", alias)
        .toArray()[0] ?? null
    );
  }

  _applyConsentUpdates({ alias, source, consentList, intent, text, now }) {
    const norm = normalizeClinicText(text);
    let updates = Array.isArray(consentList) ? consentList : [];

    if (updates.length === 0 && intent === "consent") {
      const granted = !/\b(revoke|off|disable|opt out|stop)\b/i.test(norm);
      const purposes = [...CLINIC_VALID_PURPOSES].filter((p) => norm.includes(p.toLowerCase()));
      const selectedPurposes = purposes.length > 0 ? purposes : ["REMINDER", "REBOOK", "REPORT", "RETEST"];
      const ch = source === "SIM" ? "WA" : (VALID_CHANNELS.has(source) ? source : "WA");
      updates = selectedPurposes.map((purpose) => ({ channel: ch, purpose, granted }));
    }

    const summaryParts = [];
    for (const item of updates) {
      const channel = String(item.channel ?? "WA").toUpperCase();
      const purpose = String(item.purpose ?? "").toUpperCase();
      if (!VALID_CHANNELS.has(channel) || !CLINIC_VALID_PURPOSES.has(purpose)) {
        throw new ClinicError(400, "INVALID_CONSENT", "Invalid consent channel or purpose");
      }
      const granted = Boolean(item.granted);
      const expires = item.expiresAt ? Number(item.expiresAt) : now + DEFAULT_CONSENT_TTL_MS;
      this.sql.exec(
        `INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(alias, channel, purpose) DO UPDATE SET
           granted = excluded.granted,
           grant_time = excluded.grant_time,
           expires = excluded.expires,
           revoked_at = excluded.revoked_at,
           source = excluded.source`,
        alias,
        channel,
        purpose,
        granted ? 1 : 0,
        now,
        expires,
        granted ? null : now,
        source
      );
      if (!granted) {
        const affectedKinds = [...OUTREACH_TASK_KINDS].filter((k) => {
          if (purpose === "REMINDER") return k === "DAY_BEFORE";
          if (purpose === "REBOOK") return k === "NO_SHOW_REBOOK";
          if (purpose === "REPORT") return k === "REPORT_READY";
          if (purpose === "RETEST") return k === "RETEST";
          return false;
        });
        for (const kind of affectedKinds) {
          this.sql.exec(
            "UPDATE task SET state = 'HELD', reason = 'PERMISSION_REVOKED', updated_at = ? WHERE alias = ? AND kind = ? AND state IN ('SCHEDULED','DUE')",
            now,
            alias,
            kind
          );
        }
      } else {
        // Re-evaluate HELD outreach tasks blocked solely by missing/revoked permission
        const heldTasks = this.sql
          .exec(
            "SELECT * FROM task WHERE alias = ? AND state = 'HELD' AND reason IN ('NO_PERMISSION','PERMISSION_REVOKED') AND due_at <= ?",
            alias,
            now
          )
          .toArray();
        for (const ht of heldTasks) {
          const gate = evaluateTaskGate(this.sql, ht, now);
          if (gate.nextState !== "HELD") {
            this.sql.exec(
              "UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?",
              gate.nextState,
              gate.reason,
              now,
              ht.id
            );
          }
        }
      }
      summaryParts.push(`${purpose}:${granted ? "ON" : "OFF"}`);
    }
    return summaryParts.join(", ") || "updated";
  }

  _handleReceiptReplayIfAny({ scopeKey, requestId, inputDigest, now }) {
    const exact = this._findReceipt(scopeKey, requestId, inputDigest);
    if (exact) {
      if (String(exact.outcome_ref).startsWith("CHALLENGE:")) {
        const challengeId = String(exact.outcome_ref).slice("CHALLENGE:".length);
        const ch = this.sql.exec("SELECT * FROM challenge WHERE id = ?", challengeId).toArray()[0] ?? null;
        if (ch && ch.used_at === null) {
          this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, ch.id);
          if (ch.action === "BOOK" || ch.action === "MOVE") {
            this.sql.exec(
              "UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE id = ? AND status = 'HELD'",
              now,
              ch.target_id
            );
          }
        }
      }
      const parsed = JSON.parse(exact.response_json);
      return { ...parsed, replayed: true };
    }
    return null;
  }

  /**
   * Process a client turn from DESK (staff intake), SIM (WhatsApp simulator), or WA (Kipps webhook).
   * Deterministic server policy controls state, holds, confirmation codes, and human lock.
   */
  processTurn(input, { now = this.nowFn(), faults = null, _trustedAliasOverride = "" } = {}) {
    const source = String(input?.source ?? "WA").toUpperCase();
    const channel = String(input?.channel ?? (source === "DESK" ? "DESK" : "WA")).toUpperCase();
    if (!VALID_SOURCES.has(source)) {
      throw new ClinicError(400, "INVALID_SOURCE", "source must be DESK, SIM, or WA");
    }
    const requestId = String(input?.requestId ?? "").trim();
    if (!requestId || requestId.length > 120) {
      throw new ClinicError(400, "MISSING_REQUEST_ID", "requestId is required");
    }
    const rawText = String(input?.text ?? "");
    const intent = CLINIC_VALID_INTENTS.has(String(input?.intent ?? "unknown").toLowerCase())
      ? String(input?.intent ?? "unknown").toLowerCase()
      : "unknown";
    const reqLang = String(input?.lang ?? "").trim().toLowerCase();
    if (reqLang && !CLINIC_VALID_LANGS.has(reqLang)) {
      throw new ClinicError(400, "INVALID_LANG", "lang must be en, hi, or te");
    }
    const explicitService = String(input?.service ?? "").trim().toUpperCase();
    if (explicitService && !CLINIC_VALID_SERVICES.has(explicitService)) {
      throw new ClinicError(400, "INVALID_SERVICE", "service must be CONSULT, TEST, or UNKNOWN");
    }
    const preferredPeriod = String(input?.preferredPeriod ?? "").trim().toLowerCase();
    if (preferredPeriod && !CLINIC_VALID_PERIODS.has(preferredPeriod)) {
      throw new ClinicError(400, "INVALID_PERIOD", "preferredPeriod must be morning, afternoon, or any");
    }

    const pass = extractDemoPass(rawText, input?.pass);
    const cues = detectClinicCues(rawText, intent);
    const rateKey = input?.sessionId || (pass ? `PASS:${sha256Hex(pass).slice(0, 16)}` : `${source}:${input?.alias || "ANON"}`);
    this._checkRateLimit(rateKey, now);

    const normalizedForDigest = {
      source,
      channel,
      alias: source === "DESK" ? String(input?.alias ?? "").toUpperCase() : "",
      sessionId: String(input?.sessionId ?? ""),
      passDigest: pass ? this._digestPass(pass) : "",
      reqLang,
      normText: cues.norm,
      intent,
      explicitService,
      preferredDate: String(input?.preferredDate ?? ""),
      preferredPeriod,
      requestCode: String(input?.requestCode ?? "").trim(),
      enquiryId: String(input?.enquiryId ?? "").trim(),
      visitId: String(input?.visitId ?? "").trim(),
      consent: input?.consent ?? null
    };
    const inputDigest = sha256Hex(JSON.stringify(normalizedForDigest));

    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      expireOldHolds(this.sql, now);

      const auth = this._resolveSession(pass, String(input?.sessionId ?? ""), now);
      const resolvedOverrideAlias = _trustedAliasOverride ? String(_trustedAliasOverride).trim().toUpperCase() : "";
      const effectiveAuthAlias = auth.session?.alias || resolvedOverrideAlias;
      const scopeKey = `TURN:${source}:${auth.session?.id || (source === "DESK" ? String(input?.alias ?? "DESK") : (resolvedOverrideAlias || "ANON"))}`;

      // Reject spoofed/expired/revoked passes cleanly
      if (source !== "DESK" && auth.provided && !auth.valid && !resolvedOverrideAlias) {
        const lang = reqLang || "en";
        const resp = {
          ok: true,
          authenticated: false,
          action: "NEED_IDENTITY",
          reply: renderClinicCopy(lang, "needIdentity")
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: "NEED_IDENTITY", responseObj: resp, now });
        return resp;
      }

      const locked = source !== "DESK" && effectiveAuthAlias
        ? this.sql.exec("SELECT id,status FROM enquiry WHERE alias=? AND owner='HUMAN' AND status NOT IN ('COMPLETE','WITHDRAWN') LIMIT 1", effectiveAuthAlias).toArray()[0]
        : null;
      if (locked && !cues.stop) {
        return { ok: true, authenticated: true, action: "HUMAN_LOCKED", aiSuppressed: true,
          owner: "HUMAN", enquiryId: locked.id, status: locked.status, reply: "" };
      }
      if (!cues.stop) {
        const replay = this._handleReceiptReplayIfAny({ scopeKey, requestId, inputDigest, now });
        if (replay) return replay;
      }
      let alias = null;
      if (source === "DESK") {
        const reqAlias = String(input?.alias ?? "").trim().toUpperCase();
        if (reqAlias && !/^(?:[A-E]|P[0-9A-F]{24})$/.test(reqAlias)) {
          throw new ClinicError(400, "INVALID_ALIAS", "alias must be A-E or verified profile P...");
        }
        alias = reqAlias || effectiveAuthAlias || null;
      } else {
        // WA and SIM NEVER accept raw alias without valid session pass (or server-verified _trustedAliasOverride)
        alias = effectiveAuthAlias || null;
      }

      const testerRow = alias
        ? this.sql.exec("SELECT * FROM tester WHERE alias = ?", alias).toArray()[0] ?? null
        : null;
      const lang = reqLang || testerRow?.preferred_lang || "en";
      if (testerRow && reqLang && testerRow.preferred_lang !== reqLang) {
        this.sql.exec("UPDATE tester SET preferred_lang = ? WHERE alias = ?", reqLang, alias);
      }

      const actor = source === "DESK" ? (String(input?.staffId ?? "RECEPTION")) : (alias ? `TESTER_${alias}` : "ANON");
      const sessionId = auth.session?.id || "";

      // Check 10-second dedupe window for duplicate clicks/retries WITHOUT reusing same requestId
      // Note: Do not swallow challenge confirmation retries via 10s dedupe if user sends a fresh BOOK/MOVE/CANCEL code
      const isCodeAttempt = Boolean(cues.bookCode || cues.moveCode || cues.cancelCode || cues.decline || cues.choice);
      if (!isCodeAttempt && !cues.stop) {
        const recent = this._findRecentDedupeReceipt(scopeKey, inputDigest, now);
        if (recent) {
          return { ...JSON.parse(recent.response_json), deduped: true };
        }
      }

      // 1. STOP always works for any authenticated alias (even if human-owned)
      if (cues.stop) {
        const previous = this._handleReceiptReplayIfAny({ scopeKey, requestId, inputDigest, now });
        if (previous) return locked ? { ...previous, aiSuppressed: true, reply: "" } : previous;
        if (!alias) {
          const resp = { ok: true, authenticated: false, action: "NEED_IDENTITY", reply: renderClinicCopy(lang, "needIdentity") };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: "NEED_IDENTITY", responseObj: resp, now });
          return resp;
        }
        for (const ch of VALID_CHANNELS) {
          for (const purpose of CLINIC_VALID_PURPOSES) {
            this.sql.exec(
              `INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source)
               VALUES (?, ?, ?, 0, ?, ?, ?, ?)
               ON CONFLICT(alias, channel, purpose) DO UPDATE SET
                 granted = 0,
                 revoked_at = excluded.revoked_at,
                 source = excluded.source`,
              alias,
              ch,
              purpose,
              now,
              now,
              now,
              source
            );
          }
        }
        this.sql.exec(
          "UPDATE task SET state = 'HELD', reason = 'PERMISSION_REVOKED', updated_at = ? WHERE alias = ? AND kind IN ('DAY_BEFORE','NO_SHOW_REBOOK','REPORT_READY','RETEST') AND state IN ('SCHEDULED','DUE','CLAIMED')",
          now,
          alias
        );
        this._writeAudit({
          actor,
          sessionId,
          requestId,
          entityType: "permission",
          entityId: alias,
          event: "OUTREACH_STOPPED",
          oldState: null,
          newState: "REVOKED",
          detail: { alias, source },
          now
        });
        const resp = { ok: true, authenticated: true, alias, action: "STOP", aiSuppressed: Boolean(locked), reply: locked ? "" : renderClinicCopy(lang, "stopped") };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `STOP:${alias}`, responseObj: resp, now });
        return resp;
      }

      // 2. Unauthenticated non-DESK clinical/human handoff or identity prompt
      if (!alias && source !== "DESK") {
        if (cues.clinicalOrUrgent || cues.human) {
          const enqId = this.idFn("CE");
          this.sql.exec(
            `INSERT INTO enquiry (
              id, alias, service, request_code, preferred_date, preferred_period, source, status, owner,
              assignee, manual_verified_at, parent_enquiry_id, recall_id, linked_enquiry_id, waitlisted_at, created, updated, version
            ) VALUES (?, NULL, 'UNKNOWN', NULL, NULL, NULL, ?, 'NEEDS_REVIEW', 'HUMAN', NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, 1)`,
            enqId,
            source,
            now,
            now
          );
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "enquiry",
            entityId: enqId,
            event: "ANON_HUMAN_HANDOFF",
            oldState: null,
            newState: "NEEDS_REVIEW",
            detail: { reason: cues.clinicalOrUrgent ? "CLINICAL_QUERY" : "REQUESTED_HUMAN" },
            now
          });
          const resp = {
            ok: true,
            authenticated: false,
            action: "HUMAN_HANDOFF",
            enquiryId: enqId,
            owner: "HUMAN",
            status: "NEEDS_REVIEW",
            reply: renderClinicCopy(lang, "handoff", { enquiry: enqId })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enqId, responseObj: resp, now });
          return resp;
        }
        const resp = {
          ok: true,
          authenticated: false,
          action: "NEED_IDENTITY",
          reply: renderClinicCopy(lang, "needIdentity")
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: "NEED_IDENTITY", responseObj: resp, now });
        return resp;
      }

      // Resolve service, target enquiry, and allow regulatory consent updates before AI lock
      if (alias && (input?.consent || intent === "consent")) {
        const summary = this._applyConsentUpdates({
          alias,
          source,
          consentList: input?.consent,
          intent,
          text: rawText,
          now
        });
        this._writeAudit({
          actor,
          sessionId,
          requestId,
          entityType: "permission",
          entityId: alias,
          event: "CONSENT_UPDATED",
          oldState: null,
          newState: summary,
          detail: { alias, source },
          now
        });
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "CONSENT",
          reply: renderClinicCopy(lang, "consentUpdated", { summary })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `CONSENT:${alias}`, responseObj: resp, now });
        return resp;
      }

      const inferredService = inferServiceFromText(cues.norm, explicitService, cues);
      const explicitEnqId = String(input?.enquiryId ?? cues.extractedEnquiry ?? "").trim().toUpperCase();
      let enq = this._findEnquiryForTurn({ alias, explicitEnquiryId: explicitEnqId, resolvedService: inferredService });

      // 3. Enforce human ownership lock on WA/SIM automated turns
      if (source !== "DESK" && enq && enq.owner === "HUMAN" && CLINIC_ACTIVE_ENQUIRY_STATES.has(enq.status)) {
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "HUMAN_LOCKED",
          aiSuppressed: true,
          enquiryId: enq.id,
          owner: "HUMAN",
          status: enq.status,
          reply: renderClinicCopy(lang, "handoff", { enquiry: enq.id })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `LOCKED:${enq.id}`, responseObj: resp, now });
        return resp;
      }

      // 4. Explicit clinical advice / symptom / emergency / human handoff
      if (cues.clinicalOrUrgent || cues.human) {
        if (!enq || !CLINIC_ACTIVE_ENQUIRY_STATES.has(enq.status)) {
          const enqId = this.idFn("CE");
          const svc = inferredService || "UNKNOWN";
          this.sql.exec(
            `INSERT INTO enquiry (
              id, alias, service, request_code, preferred_date, preferred_period, source, status, owner,
              assignee, manual_verified_at, parent_enquiry_id, recall_id, linked_enquiry_id, waitlisted_at, created, updated, version
            ) VALUES (?, ?, ?, NULL, NULL, NULL, ?, 'NEEDS_REVIEW', 'HUMAN', NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, 1)`,
            enqId,
            alias,
            svc,
            source,
            now,
            now
          );
          enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", enqId).one();
        } else {
          const nextStatus = enq.status === "SCHEDULED" ? "SCHEDULED" : "NEEDS_REVIEW";
          this.sql.exec(
            "UPDATE enquiry SET owner = 'HUMAN', status = ?, updated = ?, version = version + 1 WHERE id = ?",
            nextStatus,
            now,
            enq.id
          );
          this._revokeUnusedChallengesForEnquiry(enq.id, now);
          this._expireHeldVisitsForEnquiry(enq.id, now);
          this._holdOutreachTasksForHuman(enq.id, now);
          enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", enq.id).one();
        }
        this._writeAudit({
          actor,
          sessionId,
          requestId,
          entityType: "enquiry",
          entityId: enq.id,
          event: "HUMAN_HANDOFF",
          oldState: null,
          newState: "HUMAN",
          detail: { reason: cues.clinicalOrUrgent ? "CLINICAL_QUERY" : "REQUESTED_HUMAN", service: enq.service },
          now
        });
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "HUMAN_HANDOFF",
          enquiryId: enq.id,
          owner: "HUMAN",
          status: enq.status,
          reply: renderClinicCopy(lang, "handoff", { enquiry: enq.id })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enq.id, responseObj: resp, now });
        return resp;
      }

      if (input?.consent || intent === "consent") {
        throw new ClinicError(400, "ALIAS_REQUIRED", "Tester alias or session is required for consent updates");
      }

      // 6. Active challenge confirmation (BOOK <code>, MOVE <code>, CANCEL <code>) or Decline (NO)
      if (cues.decline && enq) {
        const activeChal = this.sql
          .exec(
            "SELECT * FROM challenge WHERE enquiry_id = ? AND used_at IS NULL ORDER BY expires DESC, rowid DESC LIMIT 1",
            enq.id
          )
          .toArray()[0] ?? null;
        if (activeChal) {
          this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, activeChal.id);
          if (activeChal.action === "BOOK" || activeChal.action === "MOVE") {
            this.sql.exec(
              "UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE id = ? AND status = 'HELD'",
              now,
              activeChal.target_id
            );
          }
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "challenge",
            entityId: activeChal.id,
            event: "CHALLENGE_DECLINED",
            oldState: activeChal.action,
            newState: "DECLINED",
            detail: { enquiryId: enq.id },
            now
          });
        }
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "DECLINED",
          enquiryId: enq.id,
          confirmed: false,
          reply: renderClinicCopy(lang, "declined")
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `DECLINED:${enq.id}`, responseObj: resp, now });
        return resp;
      }

      if (cues.bookCode || cues.moveCode || cues.cancelCode) {
        const actionWanted = cues.bookCode ? "BOOK" : cues.moveCode ? "MOVE" : "CANCEL";
        const submittedCode = cues.bookCode || cues.moveCode || cues.cancelCode;
        if (!enq) {
          return { ok: true, authenticated: Boolean(alias), action: "HOLD_EXPIRED", confirmed: false, reply: renderClinicCopy(lang, "holdReleased") };
        }
        const unusedChal = this.sql
          .exec(
            "SELECT * FROM challenge WHERE enquiry_id = ? AND action = ? AND used_at IS NULL AND expires > ? ORDER BY expires DESC, rowid DESC LIMIT 1",
            enq.id,
            actionWanted,
            now
          )
          .toArray()[0] ?? null;

        if (!unusedChal) {
          // Idempotency beyond 10s receipt window: check if the same code already completed this action
          const recentUsed = this.sql
            .exec(
              "SELECT * FROM challenge WHERE enquiry_id = ? AND action = ? AND used_at IS NOT NULL ORDER BY used_at DESC LIMIT 3",
              enq.id,
              actionWanted
            )
            .toArray();
          const alreadyDone = recentUsed.find((c) => timingSafeHexEqual(c.code_digest, this._digestChallengeCode(c.id, submittedCode)));
          if (alreadyDone) {
            const v = this.sql.exec("SELECT * FROM visit WHERE id = ?", alreadyDone.target_id).toArray()[0] ?? null;
            if (actionWanted === "CANCEL" && v && v.status === "CANCELLED") {
              const resp = {
                ok: true,
                authenticated: true,
                alias,
                action: "CANCEL_CONFIRMED",
                confirmed: true,
                idempotent: true,
                enquiryId: enq.id,
                visitId: v.id,
                reply: renderClinicCopy(lang, "cancelledConfirmed", { visit: v.id })
              };
              this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: v.id, responseObj: resp, now });
              return resp;
            }
            if ((actionWanted === "BOOK" || actionWanted === "MOVE") && v && v.status === "BOOKED") {
              const prep = getApprovedPrepNote(enq.service, v.prep_version);
              const resp = {
                ok: true,
                authenticated: true,
                alias,
                action: `${actionWanted}_CONFIRMED`,
                confirmed: true,
                idempotent: true,
                enquiryId: enq.id,
                visitId: v.id,
                reply: renderClinicCopy(lang, actionWanted === "MOVE" ? "movedConfirmed" : "bookedConfirmed", {
                  visit: v.id,
                  service: enq.service,
                  time: formatClinicIST(v.start_at),
                  resource: v.resource,
                  prep
                })
              };
              this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: v.id, responseObj: resp, now });
              return resp;
            }
          }
          // Release any stale held visit just in case
          this._expireHeldVisitsForEnquiry(enq.id, now);
          const resp = { ok: true, authenticated: true, alias, action: "HOLD_EXPIRED", confirmed: false, enquiryId: enq.id, reply: renderClinicCopy(lang, "holdReleased") };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `EXPIRED:${enq.id}`, responseObj: resp, now });
          return resp;
        }

        if (unusedChal.session_id && sessionId && unusedChal.session_id !== sessionId) {
          throw new ClinicError(403, "SESSION_MISMATCH", "Challenge belongs to a different session");
        }

        const expectedDigest = this._digestChallengeCode(unusedChal.id, submittedCode);
        if (!timingSafeHexEqual(unusedChal.code_digest, expectedDigest)) {
          const attempts = unusedChal.failed_attempts + 1;
          const lockedOut = attempts >= 3;
          this.sql.exec(
            "UPDATE challenge SET failed_attempts = ?, used_at = ? WHERE id = ?",
            attempts,
            lockedOut ? now : null,
            unusedChal.id
          );
          if (lockedOut && (unusedChal.action === "BOOK" || unusedChal.action === "MOVE")) {
            this.sql.exec(
              "UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE id = ? AND status = 'HELD'",
              now,
              unusedChal.target_id
            );
          }
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "challenge",
            entityId: unusedChal.id,
            event: lockedOut ? "CHALLENGE_LOCKED_OUT" : "CHALLENGE_MISMATCH",
            oldState: String(unusedChal.failed_attempts),
            newState: String(attempts),
            detail: { action: unusedChal.action, lockedOut },
            now
          });
          if (lockedOut) {
            const resp = {
              ok: true,
              authenticated: true,
              alias,
              action: "HOLD_RELEASED",
              confirmed: false,
              attempts,
              enquiryId: enq.id,
              reply: renderClinicCopy(lang, "holdReleased")
            };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `LOCKOUT:${unusedChal.id}`, responseObj: resp, now });
            return resp;
          }
          // Intentionally omit secret code in wrongCode retry prompt
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "WRONG_CODE",
            confirmed: false,
            remainingAttempts: 3 - attempts,
            enquiryId: enq.id,
            reply: renderClinicCopy(lang, "wrongCode", {
              action: unusedChal.action,
              code: "6-digit code",
              remaining: 3 - attempts
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `MISMATCH:${unusedChal.id}:${attempts}`, responseObj: resp, now });
          return resp;
        }

        // Exact code matched -> execute BOOK, MOVE, or CANCEL inside transaction with readback
        if (enq.version !== unusedChal.expected_version) {
          this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
          this._expireHeldVisitsForEnquiry(enq.id, now);
          const resp = { ok: true, authenticated: true, alias, action: "VERSION_CHANGED", confirmed: false, enquiryId: enq.id, reply: renderClinicCopy(lang, "holdReleased") };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `STALE:${enq.id}`, responseObj: resp, now });
          return resp;
        }

        if (faults?.failAfterWrite) {
          throw new Error("Injected fault before commit");
        }

        if (unusedChal.action === "BOOK") {
          const heldVisit = this.sql.exec("SELECT * FROM visit WHERE id = ?", unusedChal.target_id).toArray()[0] ?? null;
          if (!heldVisit || heldVisit.status !== "HELD" || (heldVisit.hold_expires !== null && heldVisit.hold_expires <= now)) {
            this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
            const resp = { ok: true, authenticated: true, alias, action: "HOLD_EXPIRED", confirmed: false, enquiryId: enq.id, reply: renderClinicCopy(lang, "holdReleased") };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `EXPIRED:${enq.id}`, responseObj: resp, now });
            return resp;
          }
          const check = validateSlotForCommit(this.sql, {
            resource: heldVisit.resource,
            service: enq.service,
            alias,
            startAt: heldVisit.start_at,
            endAt: heldVisit.end_at,
            excludeVisitId: heldVisit.id,
            now
          });
          if (!check.ok) {
            this.sql.exec("UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE id = ?", now, heldVisit.id);
            this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
            const resp = { ok: true, authenticated: true, alias, action: "SLOT_UNAVAILABLE", reason: check.reason, confirmed: false, enquiryId: enq.id, reply: renderClinicCopy(lang, "holdReleased") };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `CONFLICT:${heldVisit.id}`, responseObj: resp, now });
            return resp;
          }

          this.sql.exec(
            "UPDATE visit SET status = 'BOOKED', hold_expires = NULL, updated = ?, version = version + 1 WHERE id = ?",
            now,
            heldVisit.id
          );
          this.sql.exec(
            "UPDATE enquiry SET status = 'SCHEDULED', preferred_date = ?, updated = ?, version = version + 1 WHERE id = ?",
            toIstDateStr(heldVisit.start_at),
            now,
            enq.id
          );
          this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'VISIT_BOOKED', updated_at = ? WHERE enquiry_id = ? AND kind IN ('UNBOOKED_REVIEW','NO_SHOW_REBOOK') AND state IN ('SCHEDULED','DUE','CLAIMED','HELD','REVIEW')",
            now,
            enq.id
          );

          const updatedVisit = this.sql.exec("SELECT * FROM visit WHERE id = ?", heldVisit.id).one();
          const updatedEnq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", enq.id).one();
          scheduleDayBeforeTask(this.sql, { visit: updatedVisit, enquiry: updatedEnq, now });

          // Post-write readback invariant verification
          if (faults?.readbackMismatch || updatedVisit.status !== "BOOKED" || updatedEnq.status !== "SCHEDULED") {
            throw new ClinicError(500, "READBACK_MISMATCH", "Booking readback verification failed");
          }
          if (faults?.failAfterCommit) {
            throw new Error("Injected fault after write before commit");
          }

          const prep = getApprovedPrepNote(updatedEnq.service, updatedVisit.prep_version);
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "visit",
            entityId: updatedVisit.id,
            event: "VISIT_BOOKED",
            oldState: "HELD",
            newState: "BOOKED",
            detail: { enquiryId: enq.id, resource: updatedVisit.resource, startAt: updatedVisit.start_at },
            now
          });
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "BOOK_CONFIRMED",
            confirmed: true,
            enquiryId: updatedEnq.id,
            visitId: updatedVisit.id,
            resource: updatedVisit.resource,
            service: updatedEnq.service,
            startAt: updatedVisit.start_at,
            endAt: updatedVisit.end_at,
            prep,
            reply: renderClinicCopy(lang, "bookedConfirmed", {
              visit: updatedVisit.id,
              service: updatedEnq.service,
              time: formatClinicIST(updatedVisit.start_at),
              resource: updatedVisit.resource,
              prep
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: updatedVisit.id, responseObj: resp, now });
          return resp;
        }

        if (unusedChal.action === "MOVE") {
          const newHeld = this.sql.exec("SELECT * FROM visit WHERE id = ?", unusedChal.target_id).toArray()[0] ?? null;
          const oldBooked = newHeld?.replaces_visit_id
            ? this.sql.exec("SELECT * FROM visit WHERE id = ?", newHeld.replaces_visit_id).toArray()[0] ?? null
            : null;
          if (!newHeld || newHeld.status !== "HELD" || !oldBooked || oldBooked.status !== "BOOKED") {
            this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
            this._expireHeldVisitsForEnquiry(enq.id, now);
            const resp = { ok: true, authenticated: true, alias, action: "MOVE_FAILED", confirmed: false, enquiryId: enq.id, reply: renderClinicCopy(lang, "holdReleased") };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `MOVE_EXPIRED:${enq.id}`, responseObj: resp, now });
            return resp;
          }

          if (faults?.failMove) {
            throw new ClinicError(409, "INJECTED_MOVE_FAILURE", "Injected move failure preserves original visit");
          }

          const check = validateSlotForCommit(this.sql, {
            resource: newHeld.resource,
            service: enq.service,
            alias,
            startAt: newHeld.start_at,
            endAt: newHeld.end_at,
            excludeVisitId: oldBooked.id,
            now
          });
          // Note: check above checks id != excludeVisitId, so ignore newHeld itself! Let's check resource conflict ignoring BOTH oldBooked & newHeld
          const heldConflict = this.sql
            .exec(
              "SELECT id FROM visit WHERE resource = ? AND start_at = ? AND status IN ('HELD','BOOKED','CHECKED_IN') AND id NOT IN (?, ?)",
              newHeld.resource,
              newHeld.start_at,
              newHeld.id,
              oldBooked.id
            )
            .toArray();
          const aliasConflict = this.sql
            .exec(
              `SELECT v.id FROM visit v JOIN enquiry e ON e.id = v.enquiry_id
               WHERE e.alias = ? AND v.status IN ('HELD','BOOKED','CHECKED_IN') AND v.id NOT IN (?, ?) AND v.start_at < ? AND v.end_at > ?`,
              alias,
              newHeld.id,
              oldBooked.id,
              newHeld.end_at,
              newHeld.start_at
            )
            .toArray();
          const blockConflict = this.sql
            .exec(
              "SELECT id FROM block WHERE resource = ? AND active = 1 AND start_at < ? AND end_at > ?",
              newHeld.resource,
              newHeld.end_at,
              newHeld.start_at
            )
            .toArray();
          const canMove = (check.ok || check.reason === "SLOT_TAKEN" || check.reason === "ALIAS_OVERLAP")
            && heldConflict.length === 0
            && aliasConflict.length === 0
            && blockConflict.length === 0
            && isDateWithinHorizon(toIstDateStr(newHeld.start_at), now)
            && newHeld.start_at >= now + 30 * MIN_MS;

          if (!canMove) {
            this.sql.exec("UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE id = ?", now, newHeld.id);
            this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
            const resp = { ok: true, authenticated: true, alias, action: "MOVE_FAILED", confirmed: false, enquiryId: enq.id, preservedVisitId: oldBooked.id, reply: renderClinicCopy(lang, "holdReleased") };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `MOVE_CONFLICT:${oldBooked.id}`, responseObj: resp, now });
            return resp;
          }

          // IMPORTANT: Vacate oldBooked BEFORE setting newHeld to BOOKED so uniq_visit_enquiry holds
          this.sql.exec(
            "UPDATE visit SET status = 'MOVED', updated = ?, version = version + 1 WHERE id = ?",
            now,
            oldBooked.id
          );
          this.sql.exec(
            "UPDATE visit SET status = 'BOOKED', hold_expires = NULL, updated = ?, version = version + 1 WHERE id = ?",
            now,
            newHeld.id
          );
          this.sql.exec(
            "UPDATE enquiry SET status = 'SCHEDULED', preferred_date = ?, updated = ?, version = version + 1 WHERE id = ?",
            toIstDateStr(newHeld.start_at),
            now,
            enq.id
          );
          this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'VISIT_MOVED', updated_at = ? WHERE visit_id = ? AND kind IN ('DAY_BEFORE','ATTENDANCE_REVIEW') AND state IN ('SCHEDULED','DUE','CLAIMED','HELD')",
            now,
            oldBooked.id
          );

          const updatedOld = this.sql.exec("SELECT * FROM visit WHERE id = ?", oldBooked.id).one();
          const updatedNew = this.sql.exec("SELECT * FROM visit WHERE id = ?", newHeld.id).one();
          const updatedEnq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", enq.id).one();
          scheduleDayBeforeTask(this.sql, { visit: updatedNew, enquiry: updatedEnq, now });

          if (faults?.readbackMismatch || updatedOld.status !== "MOVED" || updatedNew.status !== "BOOKED") {
            throw new ClinicError(500, "READBACK_MISMATCH", "Move readback verification failed");
          }

          const prep = getApprovedPrepNote(updatedEnq.service, updatedNew.prep_version);
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "visit",
            entityId: updatedNew.id,
            event: "VISIT_MOVED",
            oldState: oldBooked.id,
            newState: updatedNew.id,
            detail: { enquiryId: enq.id, oldVisitId: oldBooked.id, newStartAt: updatedNew.start_at },
            now
          });
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "MOVE_CONFIRMED",
            confirmed: true,
            enquiryId: updatedEnq.id,
            visitId: updatedNew.id,
            replacedVisitId: oldBooked.id,
            resource: updatedNew.resource,
            service: updatedEnq.service,
            startAt: updatedNew.start_at,
            endAt: updatedNew.end_at,
            prep,
            reply: renderClinicCopy(lang, "movedConfirmed", {
              visit: updatedNew.id,
              service: updatedEnq.service,
              time: formatClinicIST(updatedNew.start_at),
              resource: updatedNew.resource,
              prep
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: updatedNew.id, responseObj: resp, now });
          return resp;
        }

        if (unusedChal.action === "CANCEL") {
          const targetVisit = this.sql.exec("SELECT * FROM visit WHERE id = ?", unusedChal.target_id).toArray()[0] ?? null;
          if (!targetVisit || targetVisit.status !== "BOOKED") {
            this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
            const resp = { ok: true, authenticated: true, alias, action: "CANCEL_EXPIRED", confirmed: false, enquiryId: enq.id, reply: renderClinicCopy(lang, "holdReleased") };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `CANCEL_STALE:${enq.id}`, responseObj: resp, now });
            return resp;
          }
          this.sql.exec(
            "UPDATE visit SET status = 'CANCELLED', cancelled_at = ?, updated = ?, version = version + 1 WHERE id = ?",
            now,
            now,
            targetVisit.id
          );
          this.sql.exec(
            "UPDATE enquiry SET status = 'WITHDRAWN', updated = ?, version = version + 1 WHERE id = ?",
            now,
            enq.id
          );
          this.sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, unusedChal.id);
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'VISIT_CANCELLED', updated_at = ? WHERE (visit_id = ? OR enquiry_id = ?) AND state IN ('SCHEDULED','DUE','CLAIMED','HELD','REVIEW')",
            now,
            targetVisit.id,
            enq.id
          );

          const checkVisit = this.sql.exec("SELECT status FROM visit WHERE id = ?", targetVisit.id).one();
          if (faults?.readbackMismatch || checkVisit.status !== "CANCELLED") {
            throw new ClinicError(500, "READBACK_MISMATCH", "Cancel readback verification failed");
          }
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "visit",
            entityId: targetVisit.id,
            event: "VISIT_CANCELLED",
            oldState: "BOOKED",
            newState: "CANCELLED",
            detail: { enquiryId: enq.id },
            now
          });
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "CANCEL_CONFIRMED",
            confirmed: true,
            enquiryId: enq.id,
            visitId: targetVisit.id,
            reply: renderClinicCopy(lang, "cancelledConfirmed", { visit: targetVisit.id })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: targetVisit.id, responseObj: resp, now });
          return resp;
        }
      }

      // 7. Reject bare yes / thank you when challenge is pending without code (NEVER confirm on bare yes!)
      if (cues.bareYes && enq) {
        const pendingChal = this.sql
          .exec(
            "SELECT * FROM challenge WHERE enquiry_id = ? AND used_at IS NULL AND expires > ? ORDER BY expires DESC, rowid DESC LIMIT 1",
            enq.id,
            now
          )
          .toArray()[0] ?? null;
        if (pendingChal) {
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "CODE_REQUIRED",
            confirmed: false,
            enquiryId: enq.id,
            reply: renderClinicCopy(lang, "wrongCode", {
              action: pendingChal.action,
              code: "6-digit code",
              remaining: 3 - pendingChal.failed_attempts
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `NEED_CODE:${pendingChal.id}`, responseObj: resp, now });
          return resp;
        }
      }

      // 8. BOOK AGAIN (starts recall enquiry from approved un-revoked TEST recall)
      if (cues.bookAgain) {
        const recall = this.sql
          .exec(
            `SELECT r.* FROM recall r
             JOIN enquiry e ON e.id = r.enquiry_id
             WHERE e.alias = ? AND r.revoked_at IS NULL
             ORDER BY r.created DESC LIMIT 1`,
            alias
          )
          .toArray()[0] ?? null;
        if (!recall) {
          const resp = { ok: true, authenticated: true, alias, action: "NO_ACTIVE_RECALL", reply: renderClinicCopy(lang, "greeting") };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `NO_RECALL:${alias}`, responseObj: resp, now });
          return resp;
        }
        if (recall.linked_enquiry_id) {
          const linkedEnq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", recall.linked_enquiry_id).one();
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "RECALL_STARTED",
            idempotent: true,
            enquiryId: linkedEnq.id,
            service: linkedEnq.service,
            reply: renderClinicCopy(lang, "recallStarted", { enquiry: linkedEnq.id, service: linkedEnq.service })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: linkedEnq.id, responseObj: resp, now });
          return resp;
        }
        // Check if an active TEST enquiry already exists (respect uniq_active_enquiry)
        const activeTest = this.sql
          .exec(
            "SELECT * FROM enquiry WHERE alias = ? AND service = 'TEST' AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED') LIMIT 1",
            alias
          )
          .toArray()[0] ?? null;
        if (activeTest) {
          const v = this.sql.exec("SELECT * FROM visit WHERE enquiry_id = ? AND status IN ('BOOKED','CHECKED_IN') LIMIT 1", activeTest.id).toArray()[0] ?? null;
          const resp = v
            ? {
                ok: true,
                authenticated: true,
                alias,
                action: "EXISTING_BOOKING",
                enquiryId: activeTest.id,
                visitId: v.id,
                reply: renderClinicCopy(lang, "existingBooking", {
                  enquiry: activeTest.id,
                  visit: v.id,
                  service: activeTest.service,
                  time: formatClinicIST(v.start_at),
                  resource: v.resource,
                  status: v.status
                })
              }
            : {
                ok: true,
                authenticated: true,
                alias,
                action: "RECALL_STARTED",
                enquiryId: activeTest.id,
                service: "TEST",
                reply: renderClinicCopy(lang, "recallStarted", { enquiry: activeTest.id, service: "TEST" })
              };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: activeTest.id, responseObj: resp, now });
          return resp;
        }

        const newEnqId = this.idFn("CE");
        this.sql.exec(
          `INSERT INTO enquiry (
            id, alias, service, request_code, preferred_date, preferred_period, source, status, owner,
            assignee, manual_verified_at, parent_enquiry_id, recall_id, linked_enquiry_id, waitlisted_at, created, updated, version
          ) VALUES (?, ?, 'TEST', NULL, NULL, NULL, ?, 'OPEN', 'AI', NULL, NULL, ?, ?, NULL, NULL, ?, ?, 1)`,
          newEnqId,
          alias,
          source,
          recall.enquiry_id,
          recall.id,
          now,
          now
        );
        this.sql.exec("UPDATE recall SET linked_enquiry_id = ? WHERE id = ?", newEnqId, recall.id);
        this.sql.exec(
          "UPDATE task SET state = 'SUPERSEDED', reason = 'RETEST_ACCEPTED', disposition = 'BOOKED_AGAIN', updated_at = ? WHERE visit_id = ? AND kind = 'RETEST' AND state IN ('SCHEDULED','DUE','CLAIMED','HELD','REVIEW')",
          now,
          recall.visit_id
        );
        this._writeAudit({
          actor,
          sessionId,
          requestId,
          entityType: "enquiry",
          entityId: newEnqId,
          event: "RECALL_BOOK_AGAIN",
          oldState: recall.id,
          newState: "OPEN",
          detail: { parentEnquiryId: recall.enquiry_id },
          now
        });
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "RECALL_STARTED",
          enquiryId: newEnqId,
          recallId: recall.id,
          service: "TEST",
          reply: renderClinicCopy(lang, "recallStarted", { enquiry: newEnqId, service: "TEST" })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: newEnqId, responseObj: resp, now });
        return resp;
      }

      // 9. REBOOK after NO_SHOW
      if (cues.rebookKeyword) {
        const noShowRow = this.sql
          .exec(
            `SELECT e.*, v.id AS no_show_visit_id FROM enquiry e
             JOIN visit v ON v.enquiry_id = e.id
             WHERE e.alias = ? AND v.status = 'NO_SHOW'
             ORDER BY v.no_show_at DESC LIMIT 1`,
            alias
          )
          .toArray()[0] ?? null;
        if (noShowRow) {
          const newer = this.sql
            .exec(
              "SELECT * FROM visit WHERE enquiry_id = ? AND replaces_visit_id = ? AND status IN ('BOOKED','CHECKED_IN') LIMIT 1",
              noShowRow.id,
              noShowRow.no_show_visit_id
            )
            .toArray()[0] ?? null;
          if (newer) {
            const resp = {
              ok: true,
              authenticated: true,
              alias,
              action: "EXISTING_BOOKING",
              idempotent: true,
              enquiryId: noShowRow.id,
              visitId: newer.id,
              reply: renderClinicCopy(lang, "existingBooking", {
                enquiry: noShowRow.id,
                visit: newer.id,
                service: noShowRow.service,
                time: formatClinicIST(newer.start_at),
                resource: newer.resource,
                status: newer.status
              })
            };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: newer.id, responseObj: resp, now });
            return resp;
          }
          // Re-open this enquiry if COMPLETE / closed so caller can select replacement slot (no duplicate enquiry!)
          if (!CLINIC_ACTIVE_ENQUIRY_STATES.has(noShowRow.status) && noShowRow.status !== "WITHDRAWN") {
            this.sql.exec(
              "UPDATE enquiry SET status = 'OPEN', owner = 'AI', preferred_date = NULL, preferred_period = NULL, updated = ?, version = version + 1 WHERE id = ?",
              now,
              noShowRow.id
            );
          }
          enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", noShowRow.id).one();
          if (!input?.preferredDate && !cues.extractedDate) {
            const resp = {
              ok: true,
              authenticated: true,
              alias,
              action: "ASK_DATE_PERIOD",
              enquiryId: enq.id,
              service: enq.service,
              reply: renderClinicCopy(lang, "askDatePeriod", { enquiry: enq.id })
            };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enq.id, responseObj: resp, now });
            return resp;
          }
        }
      }

      // 10. Initiate CANCEL or CHANGE without code on an existing BOOKED visit
      if (enq && (cues.cancelKeyword || cues.changeKeyword)) {
        const bookedVisit = this.sql
          .exec(
            "SELECT * FROM visit WHERE enquiry_id = ? AND status = 'BOOKED' ORDER BY start_at ASC LIMIT 1",
            enq.id
          )
          .toArray()[0] ?? null;

        if (!bookedVisit) {
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "ASK_DATE_PERIOD",
            enquiryId: enq.id,
            reply: renderClinicCopy(lang, "askDatePeriod", { enquiry: enq.id })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enq.id, responseObj: resp, now });
          return resp;
        }

        if (cues.cancelKeyword) {
          this._revokeUnusedChallengesForEnquiry(enq.id, now);
          const challengeId = this.idFn("CH");
          const rawCode = this.codeFn();
          const codeDigest = this._digestChallengeCode(challengeId, rawCode);
          const expires = now + HOLD_TTL_MS;
          this.sql.exec(
            `INSERT INTO challenge (id, action, target_id, enquiry_id, expected_version, session_id, code_digest, failed_attempts, expires, used_at)
             VALUES (?, 'CANCEL', ?, ?, ?, ?, ?, 0, ?, NULL)`,
            challengeId,
            bookedVisit.id,
            enq.id,
            enq.version,
            sessionId || null,
            codeDigest,
            expires
          );
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "challenge",
            entityId: challengeId,
            event: "CANCEL_CHALLENGE_ISSUED",
            oldState: "BOOKED",
            newState: "PENDING_CANCEL",
            detail: { visitId: bookedVisit.id, enquiryId: enq.id },
            now
          });
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "CANCEL_CHALLENGE",
            challengeId,
            enquiryId: enq.id,
            visitId: bookedVisit.id,
            expires,
            reply: renderClinicCopy(lang, "holdPrompt", {
              enquiry: enq.id,
              service: enq.service,
              time: formatClinicIST(bookedVisit.start_at),
              resource: bookedVisit.resource,
              expires: formatClinicIST(expires),
              action: "CANCEL",
              code: rawCode
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `CHALLENGE:${challengeId}`, responseObj: resp, rawCode, now });
          return resp;
        }

        // CHANGE without date yet -> ask date/period (clear preferred_date to signal move flow while preserving bookedVisit!)
        const wantedDate = String(input?.preferredDate || cues.extractedDate || "").trim();
        if (!wantedDate) {
          this.sql.exec(
            "UPDATE enquiry SET preferred_date = NULL, updated = ?, version = version + 1 WHERE id = ?",
            now,
            enq.id
          );
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "ASK_DATE_PERIOD",
            enquiryId: enq.id,
            visitId: bookedVisit.id,
            reply: renderClinicCopy(lang, "askDatePeriod", { enquiry: enq.id })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enq.id, responseObj: resp, now });
          return resp;
        }
        // Otherwise fall through to date/slot offer below with wantedDate!
      }

      // 11. Selecting slot choice 1 / 2 / 3 from latest valid offer -> creates HELD visit + challenge
      if (cues.choice && enq) {
        const offer = this.sql
          .exec(
            "SELECT * FROM offer WHERE enquiry_id = ? AND expires > ? ORDER BY created DESC, rowid DESC LIMIT 1",
            enq.id,
            now
          )
          .toArray()[0] ?? null;

        if (!offer) {
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "OFFER_EXPIRED",
            enquiryId: enq.id,
            reply: renderClinicCopy(lang, "holdReleased")
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `OFFER_EXPIRED:${enq.id}`, responseObj: resp, now });
          return resp;
        }

        const parsedOffer = JSON.parse(offer.slots_json);
        const slots = Array.isArray(parsedOffer) ? parsedOffer : parsedOffer.slots ?? [];
        const picked = slots.find((s) => s.choice === cues.choice) ?? null;
        if (!picked) {
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "INVALID_CHOICE",
            enquiryId: enq.id,
            reply: renderClinicCopy(lang, "offerSlots", {
              enquiry: enq.id,
              service: enq.service,
              slots: this._formatSlotSummary(slots)
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `BAD_CHOICE:${enq.id}`, responseObj: resp, now });
          return resp;
        }

        const currentBooked = this.sql
          .exec("SELECT * FROM visit WHERE enquiry_id = ? AND status = 'BOOKED' LIMIT 1", enq.id)
          .toArray()[0] ?? null;
        const noShowVisit = this.sql
          .exec("SELECT * FROM visit WHERE enquiry_id = ? AND status = 'NO_SHOW' ORDER BY no_show_at DESC LIMIT 1", enq.id)
          .toArray()[0] ?? null;

        // Revoke any previous unconfirmed challenge/hold on THIS enquiry before creating the new hold
        this._revokeUnusedChallengesForEnquiry(enq.id, now);
        this._expireHeldVisitsForEnquiry(enq.id, now);

        // Re-validate availability right before inserting HELD (exclude same booked visit ONLY when not colliding on same slot!)
        const sameSlotAsBooked = Boolean(
          currentBooked &&
          currentBooked.resource === picked.resource &&
          currentBooked.start_at === picked.startAt
        );
        const val = validateSlotForCommit(this.sql, {
          resource: picked.resource,
          service: enq.service,
          alias,
          startAt: picked.startAt,
          endAt: picked.endAt,
          excludeVisitId: sameSlotAsBooked ? null : (currentBooked?.id ?? null),
          now
        });
        if (!val.ok) {
          const fresh = listEligibleSlots(this.sql, {
            service: enq.service,
            alias,
            dateStr: toIstDateStr(picked.startAt),
            period: enq.preferred_period || "any",
            now,
            offset: 0,
            limit: 3,
            excludeVisitId: currentBooked?.id ?? null
          });
          if (fresh.slots.length > 0) {
            const freshOfferId = this.idFn("OF");
            this.sql.exec(
              "INSERT INTO offer (id, enquiry_id, session_id, service, resource, slots_json, expires, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
              freshOfferId,
              enq.id,
              sessionId || null,
              enq.service,
              fresh.resource,
              JSON.stringify({ offset: 0, slots: fresh.slots }),
              now + OFFER_TTL_MS,
              now
            );
            const resp = {
              ok: true,
              authenticated: true,
              alias,
              action: "SLOT_TAKEN_REFRESHED",
              reason: val.reason,
              enquiryId: enq.id,
              offerId: freshOfferId,
              slots: fresh.slots,
              reply: renderClinicCopy(lang, "offerSlots", {
                enquiry: enq.id,
                service: enq.service,
                slots: this._formatSlotSummary(fresh.slots)
              })
            };
            this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: freshOfferId, responseObj: resp, now });
            return resp;
          }
          const nextDate = findNextOpenDate(this.sql, {
            service: enq.service,
            alias,
            afterDateStr: toIstDateStr(picked.startAt),
            period: enq.preferred_period || "any",
            now
          }) || "none within 14 days";
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "NO_SLOTS",
            reason: val.reason,
            enquiryId: enq.id,
            nextDate,
            reply: renderClinicCopy(lang, "noSlots", {
              enquiry: enq.id,
              date: toIstDateStr(picked.startAt),
              nextDate
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `NO_SLOTS:${enq.id}`, responseObj: resp, now });
          return resp;
        }

        const heldId = this.idFn("CV");
        const holdExpires = now + HOLD_TTL_MS;
        const actionType = currentBooked ? "MOVE" : "BOOK";
        const replacesId = currentBooked ? currentBooked.id : (noShowVisit ? noShowVisit.id : null);

        this.sql.exec(
          `INSERT INTO visit (
            id, enquiry_id, resource, start_at, end_at, status, hold_expires, prep_version, replaces_visit_id,
            checked_in_at, completed_at, cancelled_at, no_show_at, created, updated, version
          ) VALUES (?, ?, ?, ?, ?, 'HELD', ?, 1, ?, NULL, NULL, NULL, NULL, ?, ?, 1)`,
          heldId,
          enq.id,
          picked.resource,
          picked.startAt,
          picked.endAt,
          holdExpires,
          replacesId,
          now,
          now
        );

        const challengeId = this.idFn("CH");
        const rawCode = this.codeFn();
        const codeDigest = this._digestChallengeCode(challengeId, rawCode);
        this.sql.exec(
          `INSERT INTO challenge (id, action, target_id, enquiry_id, expected_version, session_id, code_digest, failed_attempts, expires, used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
          challengeId,
          actionType,
          heldId,
          enq.id,
          enq.version,
          sessionId || null,
          codeDigest,
          holdExpires
        );

        const verifyHold = this.sql.exec("SELECT status FROM visit WHERE id = ?", heldId).one();
        if (faults?.readbackMismatch || verifyHold.status !== "HELD") {
          throw new ClinicError(500, "READBACK_MISMATCH", "Hold readback verification failed");
        }

        this._writeAudit({
          actor,
          sessionId,
          requestId,
          entityType: "visit",
          entityId: heldId,
          event: "VISIT_HELD",
          oldState: null,
          newState: "HELD",
          detail: { enquiryId: enq.id, action: actionType, resource: picked.resource, startAt: picked.startAt },
          now
        });
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: `${actionType}_HELD`,
          enquiryId: enq.id,
          visitId: heldId,
          challengeId,
          resource: picked.resource,
          startAt: picked.startAt,
          endAt: picked.endAt,
          holdExpires,
          reply: renderClinicCopy(lang, "holdPrompt", {
            enquiry: enq.id,
            service: enq.service,
            time: formatClinicIST(picked.startAt),
            resource: picked.resource,
            expires: formatClinicIST(holdExpires),
            action: actionType,
            code: rawCode
          })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `CHALLENGE:${challengeId}`, responseObj: resp, rawCode, now });
        return resp;
      }

      // 12. Waitlist request
      if (cues.waitlist && enq) {
        if (enq.status === "OPEN") {
          this.sql.exec(
            "UPDATE enquiry SET status = 'WAITLISTED', waitlisted_at = ?, updated = ?, version = version + 1 WHERE id = ?",
            now,
            now,
            enq.id
          );
          this._writeAudit({
            actor,
            sessionId,
            requestId,
            entityType: "enquiry",
            entityId: enq.id,
            event: "ENQUIRY_WAITLISTED",
            oldState: enq.status,
            newState: "WAITLISTED",
            detail: { service: enq.service },
            now
          });
        }
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "WAITLISTED",
          enquiryId: enq.id,
          reply: `Sahyog Demo Clinic · ${enq.id} added to waitlist for ${enq.service}.`
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enq.id, responseObj: resp, now });
        return resp;
      }

      // 13. Change date prompt
      if (cues.changeDate && enq) {
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "ASK_DATE_PERIOD",
          enquiryId: enq.id,
          reply: renderClinicCopy(lang, "askDatePeriod", { enquiry: enq.id })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enq.id, responseObj: resp, now });
        return resp;
      }

      // 14. Save / Find enquiry + Offer slots if date or More times provided
      const wantedDate = String(input?.preferredDate || cues.extractedDate || "").trim();
      const wantedPeriod = preferredPeriod || cues.extractedPeriod || "";
      const effectiveService = inferredService || (enq?.service && enq.service !== "UNKNOWN" ? enq.service : "");

      if (!effectiveService) {
        if (intent === "save") {
          throw new ClinicError(400, "SERVICE_REQUIRED", "Specify CONSULT or TEST to save an enquiry");
        }
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "GREETING",
          reply: renderClinicCopy(lang, "greeting")
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `GREET:${alias}`, responseObj: resp, now });
        return resp;
      }

      // Check existing active enquiry for (alias, effectiveService) to avoid duplicate active rows
      if (!enq || enq.service !== effectiveService || !CLINIC_ACTIVE_ENQUIRY_STATES.has(enq.status)) {
        const existingActive = this.sql
          .exec(
            `SELECT * FROM enquiry
             WHERE alias = ? AND service = ? AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED')
             LIMIT 1`,
            alias,
            effectiveService
          )
          .toArray()[0] ?? null;
        if (existingActive) {
          enq = existingActive;
        }
      }

      const reqCodeClean = String(input?.requestCode ?? "").trim().slice(0, 32) || null;
      if (!enq || enq.service !== effectiveService || !CLINIC_ACTIVE_ENQUIRY_STATES.has(enq.status)) {
        const newEnqId = this.idFn("CE");
        this.sql.exec(
          `INSERT INTO enquiry (
            id, alias, service, request_code, preferred_date, preferred_period, source, status, owner,
            assignee, manual_verified_at, parent_enquiry_id, recall_id, linked_enquiry_id, waitlisted_at, created, updated, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', 'AI', NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, 1)`,
          newEnqId,
          alias,
          effectiveService,
          reqCodeClean,
          wantedDate || null,
          wantedPeriod || null,
          source,
          now,
          now
        );
        enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", newEnqId).one();
        this._writeAudit({
          actor,
          sessionId,
          requestId,
          entityType: "enquiry",
          entityId: enq.id,
          event: "ENQUIRY_SAVED",
          oldState: null,
          newState: "OPEN",
          detail: { service: effectiveService, source },
          now
        });
      }

      // Check existing BOOKED visit unless caller explicitly gave date/moreTimes for MOVE or status check
      const bookedVisit = this.sql
        .exec("SELECT * FROM visit WHERE enquiry_id = ? AND status IN ('BOOKED','CHECKED_IN') LIMIT 1", enq.id)
        .toArray()[0] ?? null;
      const isChangingSlot = Boolean(
        bookedVisit &&
        (cues.changeKeyword ||
          cues.moreTimes ||
          (intent === "move" && wantedDate) ||
          (enq.preferred_date === null && Boolean(wantedDate)))
      );

      if (bookedVisit && !isChangingSlot) {
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "EXISTING_BOOKING",
          enquiryId: enq.id,
          visitId: bookedVisit.id,
          service: enq.service,
          resource: bookedVisit.resource,
          startAt: bookedVisit.start_at,
          status: bookedVisit.status,
          reply: renderClinicCopy(lang, "existingBooking", {
            enquiry: enq.id,
            visit: bookedVisit.id,
            service: enq.service,
            time: formatClinicIST(bookedVisit.start_at),
            resource: bookedVisit.resource,
            status: bookedVisit.status
          })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: bookedVisit.id, responseObj: resp, now });
        return resp;
      }

      // Update date/period preference if supplied
      const activeDate = wantedDate || (cues.moreTimes ? enq.preferred_date : "") || "";
      const activePeriod = wantedPeriod || enq.preferred_period || "any";
      if (wantedDate || wantedPeriod) {
        this.sql.exec(
          "UPDATE enquiry SET preferred_date = ?, preferred_period = ?, updated = ?, version = version + 1 WHERE id = ?",
          activeDate || enq.preferred_date,
          activePeriod,
          now,
          enq.id
        );
        enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", enq.id).one();
      }

      if (activeDate && (intent === "list" || intent === "move" || intent === "change" || cues.extractedDate || cues.moreTimes || input?.preferredDate)) {
        let offset = 0;
        if (cues.moreTimes) {
          const prevOffer = this.sql
            .exec("SELECT * FROM offer WHERE enquiry_id = ? ORDER BY created DESC, rowid DESC LIMIT 1", enq.id)
            .toArray()[0] ?? null;
          if (prevOffer) {
            const parsedPrev = JSON.parse(prevOffer.slots_json);
            offset = (parsedPrev.offset ?? 0) + (parsedPrev.slots?.length ?? 0);
          }
        }
        const avail = listEligibleSlots(this.sql, {
          service: enq.service,
          alias,
          dateStr: activeDate,
          period: activePeriod,
          now,
          offset,
          limit: 3,
          excludeVisitId: bookedVisit?.id ?? null
        });

        if (!avail.validDate || avail.slots.length === 0) {
          const nextDate = findNextOpenDate(this.sql, {
            service: enq.service,
            alias,
            afterDateStr: avail.validDate ? activeDate : toIstDateStr(now),
            period: activePeriod,
            now
          }) || "none within 14 days";
          const resp = {
            ok: true,
            authenticated: true,
            alias,
            action: "NO_SLOTS",
            enquiryId: enq.id,
            service: enq.service,
            date: activeDate,
            nextDate,
            slots: [],
            reply: renderClinicCopy(lang, "noSlots", {
              enquiry: enq.id,
              date: activeDate,
              nextDate
            })
          };
          this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: `NO_SLOTS:${enq.id}`, responseObj: resp, now });
          return resp;
        }

        // Expire older unchosen offers for this enquiry when presenting new slots
        this.sql.exec("UPDATE offer SET expires = ? WHERE enquiry_id = ? AND expires > ?", now, enq.id, now);
        const offerId = this.idFn("OF");
        this.sql.exec(
          "INSERT INTO offer (id, enquiry_id, session_id, service, resource, slots_json, expires, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          offerId,
          enq.id,
          sessionId || null,
          enq.service,
          avail.resource,
          JSON.stringify({ offset, slots: avail.slots }),
          now + OFFER_TTL_MS,
          now
        );
        const resp = {
          ok: true,
          authenticated: true,
          alias,
          action: "OFFER_SLOTS",
          enquiryId: enq.id,
          offerId,
          service: enq.service,
          date: activeDate,
          period: activePeriod,
          slots: avail.slots,
          hasMore: avail.hasMore,
          reply: renderClinicCopy(lang, "offerSlots", {
            enquiry: enq.id,
            service: enq.service,
            slots: this._formatSlotSummary(avail.slots)
          })
        };
        this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: offerId, responseObj: resp, now });
        return resp;
      }

      const resp = {
        ok: true,
        authenticated: true,
        alias,
        action: "SAVED_ENQUIRY",
        enquiryId: enq.id,
        service: enq.service,
        status: enq.status,
        reply: renderClinicCopy(lang, "savedEnquiry", {
          enquiry: enq.id,
          service: enq.service
        })
      };
      this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: enq.id, responseObj: resp, now });
      return resp;
    });
  }

  /**
   * Execute an authenticated Reception or Supervisor staff command.
   */
  executeStaffCommand(cmd, { now = this.nowFn(), faults = null } = {}) {
    const role = String(cmd?.role ?? "").trim().toUpperCase();
    if (!STAFF_ROLES.has(role)) {
      throw new ClinicError(401, "STAFF_AUTH_REQUIRED", "Valid staff role (RECEPTION or SUPERVISOR) required");
    }
    const staffId = String(cmd?.staffId ?? role).trim().slice(0, 64) || role;
    const action = String(cmd?.action ?? "").trim();
    if (!VALID_STAFF_COMMANDS.has(action)) {
      throw new ClinicError(400, "INVALID_STAFF_COMMAND", `Unknown command: ${action}`);
    }
    if (SUPERVISOR_ONLY_COMMANDS.has(action) && !SUPERVISOR_ROLES.has(role)) {
      throw new ClinicError(403, "SUPERVISOR_REQUIRED", `Action '${action}' requires SUPERVISOR role`);
    }
    const requestId = String(cmd?.requestId ?? "").trim();
    if (!requestId || requestId.length > 120) {
      throw new ClinicError(400, "MISSING_REQUEST_ID", "requestId is required for staff commands");
    }

    const scopeKey = `STAFF:${role}:${action}`;
    const digestPayload = { ...cmd, role, action };
    delete digestPayload.requestId;
    const inputDigest = sha256Hex(JSON.stringify(digestPayload));

    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      expireOldHolds(this.sql, now);

      const existing = this._findReceipt(scopeKey, requestId, inputDigest);
      if (existing) {
        return { ...JSON.parse(existing.response_json), replayed: true };
      }

      let result;
      switch (action) {
        case "claim": {
          if (cmd.taskId) {
            const task = this.sql.exec("SELECT * FROM task WHERE id = ?", cmd.taskId).toArray()[0] ?? null;
            if (!task) throw new ClinicError(404, "TASK_NOT_FOUND", "Task not found");
            const gate = evaluateTaskGate(this.sql, task, now);
            if (gate.nextState !== "DUE") {
              this.sql.exec(
                "UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?",
                gate.nextState,
                gate.reason,
                now,
                task.id
              );
              throw new ClinicError(409, "TASK_NOT_CLAIMABLE", `Task cannot be claimed (${gate.nextState}: ${gate.reason})`);
            }
            if (task.state === "CLAIMED" && task.assigned_operator && task.assigned_operator !== staffId) {
              throw new ClinicError(409, "TASK_ALREADY_CLAIMED", `Task already claimed by ${task.assigned_operator}`);
            }
            this.sql.exec(
              "UPDATE task SET state = 'CLAIMED', reason = 'CLAIMED', assigned_operator = ?, claimed_at = ?, updated_at = ? WHERE id = ?",
              staffId,
              now,
              now,
              task.id
            );
            this._writeAudit({
              actor: staffId,
              requestId,
              entityType: "task",
              entityId: task.id,
              event: "TASK_CLAIMED",
              oldState: task.state,
              newState: "CLAIMED",
              detail: { role },
              now
            });
            result = { ok: true, action, taskId: task.id, state: "CLAIMED", assignedOperator: staffId };
          } else if (cmd.enquiryId) {
            const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cmd.enquiryId).toArray()[0] ?? null;
            if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
            const nextStatus = enq.status === "OPEN" ? "NEEDS_REVIEW" : enq.status;
            this.sql.exec(
              "UPDATE enquiry SET owner = 'HUMAN', assignee = ?, status = ?, updated = ?, version = version + 1 WHERE id = ?",
              staffId,
              nextStatus,
              now,
              enq.id
            );
            this._holdOutreachTasksForHuman(enq.id, now);
            this._writeAudit({
              actor: staffId,
              requestId,
              entityType: "enquiry",
              entityId: enq.id,
              event: "ENQUIRY_CLAIMED",
              oldState: enq.owner,
              newState: "HUMAN",
              detail: { assignee: staffId },
              now
            });
            result = { ok: true, action, enquiryId: enq.id, owner: "HUMAN", assignee: staffId, status: nextStatus };
          } else {
            throw new ClinicError(400, "TARGET_REQUIRED", "taskId or enquiryId required");
          }
          break;
        }

        case "verifyManual": {
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cmd.enquiryId || "").toArray()[0] ?? null;
          if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
          this.sql.exec(
            "UPDATE enquiry SET owner = 'HUMAN', assignee = COALESCE(assignee, ?), manual_verified_at = ?, updated = ?, version = version + 1 WHERE id = ?",
            staffId,
            now,
            now,
            enq.id
          );
          this._holdOutreachTasksForHuman(enq.id, now);
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "enquiry",
            entityId: enq.id,
            event: "MANUAL_VERIFIED",
            oldState: enq.status,
            newState: enq.status,
            detail: { manualVerifiedAt: now },
            now
          });
          result = { ok: true, action, enquiryId: enq.id, manualVerifiedAt: now };
          break;
        }

        case "resolve": {
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cmd.enquiryId || "").toArray()[0] ?? null;
          if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
          const returnToAi = Boolean(cmd.returnToAi);
          const hasBooked = this.sql
            .exec("SELECT id FROM visit WHERE enquiry_id = ? AND status IN ('BOOKED','CHECKED_IN') LIMIT 1", enq.id)
            .toArray().length > 0;
          const nextOwner = returnToAi ? "AI" : "HUMAN";
          const nextStatus = returnToAi ? (hasBooked ? "SCHEDULED" : "OPEN") : "COMPLETE";
          this.sql.exec(
            "UPDATE enquiry SET owner = ?, status = ?, updated = ?, version = version + 1 WHERE id = ?",
            nextOwner,
            nextStatus,
            now,
            enq.id
          );
          if (returnToAi) {
            const held = this.sql
              .exec("SELECT * FROM task WHERE enquiry_id = ? AND state = 'HELD' AND reason = 'HUMAN_OWNED'", enq.id)
              .toArray();
            for (const ht of held) {
              if (now >= ht.due_at) {
                const gate = evaluateTaskGate(this.sql, ht, now);
                this.sql.exec("UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?", gate.nextState, gate.reason, now, ht.id);
              } else {
                this.sql.exec("UPDATE task SET state = 'SCHEDULED', reason = 'PENDING_SCHEDULE', updated_at = ? WHERE id = ?", now, ht.id);
              }
            }
          }
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "enquiry",
            entityId: enq.id,
            event: "ENQUIRY_RESOLVED",
            oldState: `${enq.owner}:${enq.status}`,
            newState: `${nextOwner}:${nextStatus}`,
            detail: { note: cmd.note || "" },
            now
          });
          result = { ok: true, action, enquiryId: enq.id, owner: nextOwner, status: nextStatus };
          break;
        }

        case "withdraw": {
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cmd.enquiryId || "").toArray()[0] ?? null;
          if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
          this.sql.exec(
            "UPDATE enquiry SET status = 'WITHDRAWN', updated = ?, version = version + 1 WHERE id = ?",
            now,
            enq.id
          );
          this._revokeUnusedChallengesForEnquiry(enq.id, now);
          this._expireHeldVisitsForEnquiry(enq.id, now);
          this.sql.exec(
            "UPDATE visit SET status = 'CANCELLED', cancelled_at = ?, updated = ?, version = version + 1 WHERE enquiry_id = ? AND status = 'BOOKED'",
            now,
            now,
            enq.id
          );
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'ENQUIRY_WITHDRAWN', updated_at = ? WHERE enquiry_id = ? AND state IN ('SCHEDULED','DUE','CLAIMED','HELD','REVIEW')",
            now,
            enq.id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "enquiry",
            entityId: enq.id,
            event: "ENQUIRY_WITHDRAWN",
            oldState: enq.status,
            newState: "WITHDRAWN",
            detail: { note: cmd.reason || "" },
            now
          });
          result = { ok: true, action, enquiryId: enq.id, status: "WITHDRAWN" };
          break;
        }

        case "releaseHold": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          if (visit.status !== "HELD") throw new ClinicError(409, "NOT_HELD", "Only HELD visits can be released");
          this.sql.exec("UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE id = ?", now, visit.id);
          this.sql.exec("UPDATE challenge SET used_at = ? WHERE target_id = ? AND used_at IS NULL", now, visit.id);
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "visit",
            entityId: visit.id,
            event: "HOLD_RELEASED_BY_STAFF",
            oldState: "HELD",
            newState: "EXPIRED",
            detail: {},
            now
          });
          result = { ok: true, action, visitId: visit.id, status: "EXPIRED" };
          break;
        }

        case "checkIn": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          if (visit.status !== "BOOKED") throw new ClinicError(409, "INVALID_VISIT_STATE", "Only BOOKED visits can be checked in");
          this.sql.exec(
            "UPDATE visit SET status = 'CHECKED_IN', checked_in_at = ?, updated = ?, version = version + 1 WHERE id = ?",
            now,
            now,
            visit.id
          );
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'CHECKED_IN', updated_at = ? WHERE visit_id = ? AND kind IN ('DAY_BEFORE','ATTENDANCE_REVIEW') AND state IN ('SCHEDULED','DUE','CLAIMED','HELD','REVIEW')",
            now,
            visit.id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "visit",
            entityId: visit.id,
            event: "VISIT_CHECKED_IN",
            oldState: "BOOKED",
            newState: "CHECKED_IN",
            detail: {},
            now
          });
          result = { ok: true, action, visitId: visit.id, status: "CHECKED_IN" };
          break;
        }

        case "complete": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          if (visit.status !== "CHECKED_IN") throw new ClinicError(409, "INVALID_VISIT_STATE", "Only CHECKED_IN visits can be completed");
          this.sql.exec(
            "UPDATE visit SET status = 'COMPLETED', completed_at = ?, updated = ?, version = version + 1 WHERE id = ?",
            now,
            now,
            visit.id
          );
          this.sql.exec(
            "UPDATE enquiry SET status = 'COMPLETE', updated = ?, version = version + 1 WHERE id = ?",
            now,
            visit.enquiry_id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "visit",
            entityId: visit.id,
            event: "VISIT_COMPLETED",
            oldState: "CHECKED_IN",
            newState: "COMPLETED",
            detail: {},
            now
          });
          result = { ok: true, action, visitId: visit.id, status: "COMPLETED" };
          break;
        }

        case "markNoShow": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          if (visit.status !== "BOOKED") throw new ClinicError(409, "INVALID_VISIT_STATE", "Only BOOKED visits can be marked NO_SHOW");
          if (now < visit.start_at + 15 * MIN_MS) {
            throw new ClinicError(409, "TOO_EARLY_FOR_NO_SHOW", "NO_SHOW requires at least 15 minutes past scheduled start");
          }
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", visit.enquiry_id).one();
          this.sql.exec(
            "UPDATE visit SET status = 'NO_SHOW', no_show_at = ?, updated = ?, version = version + 1 WHERE id = ?",
            now,
            now,
            visit.id
          );
          this.sql.exec(
            "UPDATE task SET state = 'DONE', disposition = 'NO_SHOW', updated_at = ? WHERE visit_id = ? AND kind = 'ATTENDANCE_REVIEW' AND state IN ('DUE','CLAIMED','REVIEW')",
            now,
            visit.id
          );
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'VISIT_NO_SHOW', updated_at = ? WHERE visit_id = ? AND kind = 'DAY_BEFORE' AND state IN ('SCHEDULED','DUE','HELD')",
            now,
            visit.id
          );

          const draft = renderClinicCopy(enq.preferred_lang || "en", "noShowDraft");
          const createdTask = insertTaskIdempotent(this.sql, {
            visitId: visit.id,
            enquiryId: enq.id,
            alias: enq.alias,
            kind: "NO_SHOW_REBOOK",
            milestone: `noshow-${visit.id}`,
            dueAt: now,
            expiresAt: now + 2 * DAY_MS,
            state: "SCHEDULED",
            reason: "PENDING_GATE",
            draft,
            now
          });
          const gate = evaluateTaskGate(this.sql, createdTask, now);
          this.sql.exec(
            "UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?",
            gate.nextState,
            gate.reason,
            now,
            createdTask.id
          );

          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "visit",
            entityId: visit.id,
            event: "VISIT_NO_SHOW",
            oldState: "BOOKED",
            newState: "NO_SHOW",
            detail: { taskId: createdTask.id, taskState: gate.nextState },
            now
          });
          result = { ok: true, action, visitId: visit.id, status: "NO_SHOW", taskId: createdTask.id, taskState: gate.nextState };
          break;
        }

        case "verifyReport": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", visit.enquiry_id).one();
          if (enq.service !== "TEST") {
            throw new ClinicError(400, "INVALID_SERVICE_FOR_REPORT", "Only TEST visits support verified report readiness");
          }
          if (visit.status !== "COMPLETED") {
            throw new ClinicError(409, "VISIT_NOT_COMPLETED", "Visit must be COMPLETED before report verification");
          }
          const verifiedRef = String(cmd.verifiedRef ?? "").trim();
          if (!verifiedRef) {
            throw new ClinicError(400, "VERIFIED_REF_REQUIRED", "verifiedRef is required");
          }
          const existingEv = this.sql.exec("SELECT * FROM result_event WHERE visit_id = ?", visit.id).toArray()[0] ?? null;
          if (existingEv) {
            if (existingEv.verified_ref === verifiedRef && existingEv.withdrawn_at === null) {
              const t = this.sql.exec("SELECT * FROM task WHERE visit_id = ? AND kind = 'REPORT_READY'", visit.id).one();
              result = { ok: true, action, idempotent: true, resultEventId: existingEv.id, taskId: t.id, taskState: t.state };
              break;
            }
            throw new ClinicError(409, "REPORT_ALREADY_EXISTS", "Result event already exists for this visit");
          }

          const readyAt = cmd.readyAt ? Number(cmd.readyAt) : now;
          const resId = this.idFn("RE");
          this.sql.exec(
            `INSERT INTO result_event (id, visit_id, staff_id, verified_ref, ready_at, withdrawn_at, withdraw_reason, created)
             VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
            resId,
            visit.id,
            staffId,
            verifiedRef,
            readyAt,
            now
          );
          const draft = renderClinicCopy(enq.preferred_lang || "en", "reportReadyDraft");
          const task = insertTaskIdempotent(this.sql, {
            visitId: visit.id,
            enquiryId: enq.id,
            alias: enq.alias,
            kind: "REPORT_READY",
            milestone: `report-${visit.id}`,
            dueAt: readyAt,
            expiresAt: readyAt + 14 * DAY_MS,
            state: "SCHEDULED",
            reason: "PENDING_GATE",
            draft,
            now
          });
          const gate = evaluateTaskGate(this.sql, task, now);
          const nextState = readyAt > now ? "SCHEDULED" : gate.nextState;
          this.sql.exec(
            "UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?",
            nextState,
            readyAt > now ? "PENDING_SCHEDULE" : gate.reason,
            now,
            task.id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "result_event",
            entityId: resId,
            event: "REPORT_VERIFIED",
            oldState: null,
            newState: nextState,
            detail: { visitId: visit.id, taskId: task.id },
            now
          });
          result = { ok: true, action, resultEventId: resId, taskId: task.id, taskState: nextState };
          break;
        }

        case "approveRecall": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", visit.enquiry_id).one();
          if (enq.service !== "TEST") {
            throw new ClinicError(400, "INVALID_SERVICE_FOR_RECALL", "Only TEST visits support recall scheduling");
          }
          if (visit.status !== "COMPLETED") {
            throw new ClinicError(409, "VISIT_NOT_COMPLETED", "Visit must be COMPLETED before recall approval");
          }
          const approvalRef = String(cmd.approvalRef ?? "").trim();
          const dueDate = String(cmd.dueDate ?? "").trim();
          if (!approvalRef || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
            throw new ClinicError(400, "RECALL_FIELDS_REQUIRED", "approvalRef and dueDate (YYYY-MM-DD) are required");
          }
          const dueAt = istDateTimeToUtcMs(dueDate, 10, 0);
          if (dueAt <= now) {
            throw new ClinicError(400, "RECALL_MUST_BE_FUTURE", "Recall dueDate must be in the future");
          }
          const recallId = this.idFn("RC");
          this.sql.exec(
            `INSERT INTO recall (id, visit_id, enquiry_id, staff_id, approval_ref, due_date, due_at, linked_enquiry_id, revoked_at, revoke_reason, created)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
            recallId,
            visit.id,
            enq.id,
            staffId,
            approvalRef,
            dueDate,
            dueAt,
            now
          );
          const draft = renderClinicCopy(enq.preferred_lang || "en", "retestDraft");
          const task = insertTaskIdempotent(this.sql, {
            visitId: visit.id,
            enquiryId: enq.id,
            alias: enq.alias,
            kind: "RETEST",
            milestone: `recall-${recallId}`,
            dueAt,
            expiresAt: dueAt + 7 * DAY_MS,
            state: "SCHEDULED",
            reason: "PENDING_SCHEDULE",
            draft,
            now
          });
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "recall",
            entityId: recallId,
            event: "RECALL_APPROVED",
            oldState: null,
            newState: "SCHEDULED",
            detail: { visitId: visit.id, dueDate, taskId: task.id },
            now
          });
          result = { ok: true, action, recallId, dueDate, dueAt, taskId: task.id, taskState: task.state };
          break;
        }

        case "disposition": {
          const task = this.sql.exec("SELECT * FROM task WHERE id = ?", cmd.taskId || "").toArray()[0] ?? null;
          if (!task) throw new ClinicError(404, "TASK_NOT_FOUND", "Task not found");
          const disp = String(cmd.disposition ?? "").trim().toUpperCase();
          if (!VALID_DISPOSITIONS.has(disp)) {
            throw new ClinicError(400, "INVALID_DISPOSITION", "Unsupported disposition value");
          }
          if (disp === "SENT_SIMULATED") {
            const gate = evaluateTaskGate(this.sql, task, now);
            if (gate.nextState !== "DUE") {
              this.sql.exec(
                "UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?",
                gate.nextState,
                gate.reason,
                now,
                task.id
              );
              throw new ClinicError(409, "OUTREACH_GATE_BLOCKED", `Cannot mark outreach sent (${gate.nextState}: ${gate.reason})`);
            }
          }
          this.sql.exec(
            "UPDATE task SET state = 'DONE', disposition = ?, reason = COALESCE(NULLIF(?, ''), reason), updated_at = ? WHERE id = ?",
            disp,
            String(cmd.reason ?? ""),
            now,
            task.id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "task",
            entityId: task.id,
            event: "TASK_DISPOSITIONED",
            oldState: task.state,
            newState: "DONE",
            detail: { disposition: disp },
            now
          });
          result = { ok: true, action, taskId: task.id, state: "DONE", disposition: disp };
          break;
        }

        case "waitlist": {
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cmd.enquiryId || "").toArray()[0] ?? null;
          if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
          this.sql.exec(
            "UPDATE enquiry SET status = 'WAITLISTED', waitlisted_at = ?, updated = ?, version = version + 1 WHERE id = ?",
            now,
            now,
            enq.id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "enquiry",
            entityId: enq.id,
            event: "STAFF_WAITLISTED",
            oldState: enq.status,
            newState: "WAITLISTED",
            detail: {},
            now
          });
          result = { ok: true, action, enquiryId: enq.id, status: "WAITLISTED" };
          break;
        }

        case "note": {
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cmd.enquiryId || "").toArray()[0] ?? null;
          if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
          const safeNote = redactClinicText(String(cmd.note ?? "")).slice(0, 300);
          if (!safeNote) throw new ClinicError(400, "EMPTY_NOTE", "note cannot be empty");
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "enquiry",
            entityId: enq.id,
            event: "STAFF_NOTE",
            oldState: enq.status,
            newState: enq.status,
            detail: { note: safeNote },
            now
          });
          result = { ok: true, action, enquiryId: enq.id, note: safeNote };
          break;
        }

        // --- Supervisor-only actions ---
        case "block": {
          const resource = String(cmd.resource ?? "").toUpperCase();
          const startAt = Number(cmd.startAt);
          const endAt = Number(cmd.endAt);
          const reason = String(cmd.reason ?? "Blocked by supervisor").trim().slice(0, 120);
          const resRow = this.sql.exec("SELECT id FROM resource WHERE id = ?", resource).toArray()[0] ?? null;
          if (!resRow) throw new ClinicError(400, "INVALID_RESOURCE", "resource must be ROOM1 or LAB1");
          if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt) {
            throw new ClinicError(400, "INVALID_BLOCK_RANGE", "Valid startAt < endAt required");
          }
          const conflicts = this.sql
            .exec(
              "SELECT id, status FROM visit WHERE resource = ? AND status IN ('HELD','BOOKED','CHECKED_IN') AND start_at < ? AND end_at > ?",
              resource,
              endAt,
              startAt
            )
            .toArray();
          if (conflicts.length > 0) {
            throw new ClinicError(409, "BLOCK_OCCUPIED_CONFLICT", `Cannot block time containing active visits (${conflicts[0].id})`);
          }
          const blockId = this.idFn("BK");
          this.sql.exec(
            `INSERT INTO block (id, resource, start_at, end_at, reason, created_by, created_at, active)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
            blockId,
            resource,
            startAt,
            endAt,
            reason,
            staffId,
            now
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "block",
            entityId: blockId,
            event: "RESOURCE_BLOCKED",
            oldState: null,
            newState: "ACTIVE",
            detail: { resource, startAt, endAt },
            now
          });
          result = { ok: true, action, blockId, resource, startAt, endAt };
          break;
        }

        case "unblock": {
          const blk = this.sql.exec("SELECT * FROM block WHERE id = ?", cmd.blockId || "").toArray()[0] ?? null;
          if (!blk) throw new ClinicError(404, "BLOCK_NOT_FOUND", "Block not found");
          this.sql.exec("UPDATE block SET active = 0 WHERE id = ?", blk.id);
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "block",
            entityId: blk.id,
            event: "RESOURCE_UNBLOCKED",
            oldState: "ACTIVE",
            newState: "INACTIVE",
            detail: { resource: blk.resource },
            now
          });
          result = { ok: true, action, blockId: blk.id, active: false };
          break;
        }

        case "correctAttendance": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          const targetStatus = String(cmd.newStatus ?? "CHECKED_IN").toUpperCase();
          if (!["BOOKED", "CHECKED_IN", "COMPLETED"].includes(targetStatus)) {
            throw new ClinicError(400, "INVALID_STATUS", "newStatus must be BOOKED, CHECKED_IN, or COMPLETED");
          }
          this.sql.exec(
            `UPDATE visit SET
               status = ?,
               no_show_at = NULL,
               checked_in_at = COALESCE(checked_in_at, CASE WHEN ? IN ('CHECKED_IN','COMPLETED') THEN ? ELSE NULL END),
               completed_at = COALESCE(completed_at, CASE WHEN ? = 'COMPLETED' THEN ? ELSE NULL END),
               updated = ?,
               version = version + 1
             WHERE id = ?`,
            targetStatus,
            targetStatus,
            now,
            targetStatus,
            now,
            now,
            visit.id
          );
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'ATTENDANCE_CORRECTED', updated_at = ? WHERE visit_id = ? AND kind IN ('NO_SHOW_REBOOK','ATTENDANCE_REVIEW') AND state IN ('SCHEDULED','DUE','CLAIMED','HELD','REVIEW')",
            now,
            visit.id
          );
          if (targetStatus === "COMPLETED") {
            this.sql.exec("UPDATE enquiry SET status = 'COMPLETE', updated = ?, version = version + 1 WHERE id = ?", now, visit.enquiry_id);
          } else {
            this.sql.exec("UPDATE enquiry SET status = 'SCHEDULED', updated = ?, version = version + 1 WHERE id = ?", now, visit.enquiry_id);
          }
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "visit",
            entityId: visit.id,
            event: "ATTENDANCE_CORRECTED",
            oldState: visit.status,
            newState: targetStatus,
            detail: { note: cmd.reason || "" },
            now
          });
          result = { ok: true, action, visitId: visit.id, status: targetStatus };
          break;
        }

        case "withdrawReport": {
          const visit = this.sql.exec("SELECT * FROM visit WHERE id = ?", cmd.visitId || "").toArray()[0] ?? null;
          if (!visit) throw new ClinicError(404, "VISIT_NOT_FOUND", "Visit not found");
          const ev = this.sql.exec("SELECT * FROM result_event WHERE visit_id = ?", visit.id).toArray()[0] ?? null;
          if (!ev) throw new ClinicError(404, "REPORT_NOT_FOUND", "No verified report found for visit");
          const reason = String(cmd.reason ?? "Withdrawn by supervisor").trim();
          this.sql.exec("UPDATE result_event SET withdrawn_at = ?, withdraw_reason = ? WHERE id = ?", now, reason, ev.id);

          const repTask = this.sql.exec("SELECT * FROM task WHERE visit_id = ? AND kind = 'REPORT_READY'", visit.id).toArray()[0] ?? null;
          const hadAlreadySurfaced = repTask && ["DUE", "CLAIMED", "DONE", "REVIEW"].includes(repTask.state);
          if (repTask) {
            this.sql.exec(
              "UPDATE task SET state = 'SUPERSEDED', reason = 'REPORT_WITHDRAWN', updated_at = ? WHERE id = ?",
              now,
              repTask.id
            );
          }
          let reviewTaskId = null;
          if (hadAlreadySurfaced) {
            const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", visit.enquiry_id).one();
            const rt = insertTaskIdempotent(this.sql, {
              visitId: visit.id,
              enquiryId: enq.id,
              alias: enq.alias,
              kind: "REPORT_WITHDRAWAL_REVIEW",
              milestone: `withdraw-${ev.id}`,
              dueAt: now,
              state: "REVIEW",
              reason: "REPORT_WITHDRAWN_AFTER_READY",
              draft: "Report withdrawn after readiness surfaced; supervisor/reception review required.",
              now
            });
            reviewTaskId = rt.id;
          }
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "result_event",
            entityId: ev.id,
            event: "REPORT_WITHDRAWN",
            oldState: "READY",
            newState: "WITHDRAWN",
            detail: { note: reason, reviewTaskId },
            now
          });
          result = { ok: true, action, resultEventId: ev.id, withdrawn: true, reviewTaskId };
          break;
        }

        case "revokeRecall": {
          const rec = this.sql.exec("SELECT * FROM recall WHERE id = ?", cmd.recallId || "").toArray()[0] ?? null;
          if (!rec) throw new ClinicError(404, "RECALL_NOT_FOUND", "Recall not found");
          const reason = String(cmd.reason ?? "Revoked by supervisor").trim();
          this.sql.exec("UPDATE recall SET revoked_at = ?, revoke_reason = ? WHERE id = ?", now, reason, rec.id);
          this.sql.exec(
            "UPDATE task SET state = 'SUPERSEDED', reason = 'RECALL_REVOKED', updated_at = ? WHERE visit_id = ? AND kind = 'RETEST' AND state IN ('SCHEDULED','DUE','CLAIMED','HELD','REVIEW')",
            now,
            rec.visit_id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "recall",
            entityId: rec.id,
            event: "RECALL_REVOKED",
            oldState: "ACTIVE",
            newState: "REVOKED",
            detail: { note: reason },
            now
          });
          result = { ok: true, action, recallId: rec.id, revoked: true };
          break;
        }

        case "setMode": {
          const nextMode = String(cmd.mode ?? "").trim().toUpperCase();
          if (nextMode !== "PAUSED" && nextMode !== "ACTIVE") {
            throw new ClinicError(400, "INVALID_MODE", "mode must be PAUSED or ACTIVE");
          }
          const prev = this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").one().value;
          this.sql.exec("INSERT OR REPLACE INTO clinic_meta VALUES ('mode', ?)", nextMode);
          if (nextMode === "PAUSED") {
            this.sql.exec("UPDATE session SET revoked=1 WHERE revoked=0");
            this.sql.exec("UPDATE challenge SET used_at=? WHERE used_at IS NULL", now);
            this.sql.exec("UPDATE visit SET status='EXPIRED', updated=?, version=version+1 WHERE status='HELD'", now);
          }
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "clinic_meta",
            entityId: "mode",
            event: "MODE_CHANGED",
            oldState: prev,
            newState: nextMode,
            detail: {},
            now
          });
          result = { ok: true, action, mode: nextMode };
          break;
        }

        case "takeover": {
          const enq = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cmd.enquiryId || "").toArray()[0] ?? null;
          if (!enq) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");
          const nextStatus = enq.status === "SCHEDULED" ? "SCHEDULED" : "NEEDS_REVIEW";
          this.sql.exec(
            "UPDATE enquiry SET owner = 'HUMAN', assignee = ?, status = ?, updated = ?, version = version + 1 WHERE id = ?",
            staffId,
            nextStatus,
            now,
            enq.id
          );
          this._revokeUnusedChallengesForEnquiry(enq.id, now);
          this._expireHeldVisitsForEnquiry(enq.id, now);
          this._holdOutreachTasksForHuman(enq.id, now);
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "enquiry",
            entityId: enq.id,
            event: "EXPLICIT_STAFF_TAKEOVER",
            oldState: enq.owner,
            newState: "HUMAN",
            detail: { note: cmd.reason || "Desk takeover" },
            now
          });
          result = { ok: true, action, enquiryId: enq.id, owner: "HUMAN", assignee: staffId, status: nextStatus };
          break;
        }

        case "workStart":
        case "workComplete":
        case "workReopen": {
          const work = transitionStaffWork(this.sql, {
            action,
            workId: cmd.workId || "",
            expectedVersion: cmd.expectedVersion,
            outcome: cmd.outcome,
            staffId,
            role,
            now
          });
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "clinic_work",
            entityId: work.id,
            event: action.toUpperCase(),
            oldState: String(work.version - 1),
            newState: `${work.state}:${work.version}`,
            detail: { category: work.category, outcome: work.outcome || "" },
            now
          });
          result = { ok: true, action, work };
          break;
        }

        case "resolveIdentityReview": {
          const prof = this.sql.exec("SELECT * FROM clinic_profile WHERE id = ?", cmd.profileId || "").toArray()[0] ?? null;
          if (!prof) throw new ClinicError(404, "PROFILE_NOT_FOUND", "Profile not found");
          const unlock = cmd.unlock !== false;
          const unmute = Boolean(cmd.unmute);
          this.sql.exec(
            `UPDATE clinic_profile SET
               locked = CASE WHEN ? THEN 0 ELSE locked END,
               muted = CASE WHEN ? THEN 0 ELSE muted END,
               version = version + 1
             WHERE id = ?`,
            unlock ? 1 : 0,
            unmute ? 1 : 0,
            prof.id
          );
          this._writeAudit({
            actor: staffId,
            requestId,
            entityType: "clinic_profile",
            entityId: prof.id,
            event: "IDENTITY_REVIEW_RESOLVED",
            oldState: String(prof.locked),
            newState: unlock ? "0" : String(prof.locked),
            detail: { unmute },
            now
          });
          result = { ok: true, action, profileId: prof.id, locked: unlock ? 0 : prof.locked, muted: unmute ? 0 : prof.muted };
          break;
        }
      }

      if (faults?.failAfterWrite) {
        throw new Error("Injected staff command failure before commit");
      }

      this._saveReceipt({ scopeKey, requestId, inputDigest, outcomeRef: cmd.visitId || cmd.enquiryId || cmd.taskId || cmd.blockId || cmd.recallId || action, responseObj: result, now });
      return result;
    });
  }

  /**
   * Build the redacted operational desk state for Today, Calendar, Follow-ups, and Human queue.
   */
  getDesk({ dateStr = "", service = "", owner = "", status = "" } = {}, { now = this.nowFn() } = {}) {
    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      expireOldHolds(this.sql, now);

      const todayIst = toIstDateStr(now);
      const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : todayIst;
      const todayStart = istDateTimeToUtcMs(todayIst, 0, 0);
      const todayEnd = todayStart + DAY_MS;

      const mode = this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").one().value;
      const tickRow = this.sql.exec("SELECT value FROM clinic_meta WHERE key = 'last_tick'").toArray()[0] ?? null;
      const lastTick = tickRow ? Number(tickRow.value) : null;

      const todayVisits = this.sql
        .exec(
          `SELECT v.*, e.alias, e.service, e.status AS enquiry_status, e.owner AS enquiry_owner
           FROM visit v JOIN enquiry e ON e.id = v.enquiry_id
           WHERE v.start_at >= ? AND v.start_at < ?
           ORDER BY v.start_at ASC`,
          todayStart,
          todayEnd
        )
        .toArray();

      const summary = {
        booked: todayVisits.filter((v) => v.status === "BOOKED").length,
        checkedIn: todayVisits.filter((v) => v.status === "CHECKED_IN").length,
        completed: todayVisits.filter((v) => v.status === "COMPLETED").length,
        noShow: todayVisits.filter((v) => v.status === "NO_SHOW").length,
        held: todayVisits.filter((v) => v.status === "HELD").length,
        humanOwned: 0,
        dueTasks: 0,
        reviewTasks: 0
      };

      const whereParts = [];
      const params = [];
      if (service && CLINIC_VALID_SERVICES.has(service.toUpperCase())) {
        whereParts.push("e.service = ?");
        params.push(service.toUpperCase());
      }
      if (owner && ["AI", "HUMAN"].includes(owner.toUpperCase())) {
        whereParts.push("e.owner = ?");
        params.push(owner.toUpperCase());
      }
      if (status) {
        whereParts.push("e.status = ?");
        params.push(status.toUpperCase());
      }
      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";

      const enquiries = this.sql
        .exec(
          `SELECT e.*,
             (SELECT v.id FROM visit v WHERE v.enquiry_id = e.id ORDER BY v.updated DESC, v.rowid DESC LIMIT 1) AS latest_visit_id,
             (SELECT v.status FROM visit v WHERE v.enquiry_id = e.id ORDER BY v.updated DESC, v.rowid DESC LIMIT 1) AS latest_visit_status,
             (SELECT v.start_at FROM visit v WHERE v.enquiry_id = e.id ORDER BY v.updated DESC, v.rowid DESC LIMIT 1) AS latest_visit_start_at,
             (SELECT v.resource FROM visit v WHERE v.enquiry_id = e.id ORDER BY v.updated DESC, v.rowid DESC LIMIT 1) AS latest_visit_resource
           FROM enquiry e
           ${whereSql}
           ORDER BY e.updated DESC, e.rowid DESC LIMIT 100`,
          ...params
        )
        .toArray();

      const humanQueue = this.sql
        .exec(
          `SELECT e.*,
             (SELECT v.id FROM visit v WHERE v.enquiry_id = e.id AND v.status IN ('BOOKED','CHECKED_IN','HELD') LIMIT 1) AS active_visit_id,
             (SELECT v.start_at FROM visit v WHERE v.enquiry_id = e.id AND v.status IN ('BOOKED','CHECKED_IN','HELD') LIMIT 1) AS active_visit_start_at
           FROM enquiry e
           WHERE e.owner = 'HUMAN' AND e.status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED')
           ORDER BY e.updated DESC`
        )
        .toArray();
      summary.humanOwned = humanQueue.length;

      const tasks = this.sql
        .exec(
          `SELECT t.*, e.service, e.owner AS enquiry_owner, e.status AS enquiry_status
           FROM task t
           LEFT JOIN enquiry e ON e.id = t.enquiry_id
           ORDER BY CASE t.state
             WHEN 'REVIEW' THEN 1
             WHEN 'DUE' THEN 2
             WHEN 'CLAIMED' THEN 3
             WHEN 'HELD' THEN 4
             WHEN 'SCHEDULED' THEN 5
             ELSE 6 END, t.due_at ASC LIMIT 200`
        )
        .toArray();

      summary.dueTasks = tasks.filter((t) => t.state === "DUE" || t.state === "CLAIMED").length;
      summary.reviewTasks = tasks.filter((t) => t.state === "REVIEW").length;

      const calendar = getDaySchedule(this.sql, selectedDate, now);
      const consultAvail = listEligibleSlots(this.sql, { service: "CONSULT", dateStr: selectedDate, period: "any", now, offset: 0, limit: 20 });
      const testAvail = listEligibleSlots(this.sql, { service: "TEST", dateStr: selectedDate, period: "any", now, offset: 0, limit: 20 });

      const testers = this.sql.exec("SELECT alias, preferred_lang FROM tester ORDER BY alias ASC").toArray();
      const permissions = this.sql.exec("SELECT alias, channel, purpose, granted, expires, revoked_at, source FROM permission ORDER BY alias ASC, channel ASC, purpose ASC").toArray();
      const recalls = this.sql.exec("SELECT * FROM recall WHERE revoked_at IS NULL ORDER BY due_at ASC").toArray();
      const profiles = this.sql
        .exec(
          `SELECT p.id, p.tenant, p.number_id, p.key_version, p.alias, p.display_alias, p.lang, p.period,
                  p.memory_consent, p.locked, p.muted, p.created_at, p.last_seen_at, p.version,
                  t.enquiry_id AS thread_enquiry_id, t.active_visit_id AS thread_visit_id,
                  t.pending_question AS thread_pending_question, t.preferred_date AS thread_preferred_date, t.period AS thread_period
           FROM clinic_profile p
           LEFT JOIN clinic_thread t ON t.profile_id = p.id
           ORDER BY p.last_seen_at DESC LIMIT 200`
        )
        .toArray();
      const workItems = this.sql
        .exec(
          `SELECT w.*, p.display_alias, p.alias AS profile_alias
           FROM clinic_work w
           LEFT JOIN clinic_profile p ON p.id = w.profile_id
           ORDER BY CASE w.state WHEN 'OPEN' THEN 1 WHEN 'IN_PROGRESS' THEN 2 WHEN 'REOPENED' THEN 3 ELSE 4 END,
                    w.priority ASC, w.due_at ASC LIMIT 200`
        )
        .toArray();
      const recentTurns = this.sql
        .exec(
          `SELECT ct.*, p.display_alias, p.alias
           FROM clinic_turn ct
           JOIN clinic_profile p ON p.id = ct.profile_id
           ORDER BY ct.event_time DESC, ct.rowid DESC LIMIT 100`
        )
        .toArray();
      summary.overdueWork = workItems.filter((w) => ["OPEN", "IN_PROGRESS", "REOPENED"].includes(w.state) && w.due_at <= now).length;

      return {
        ok: true,
        now,
        todayIst,
        selectedDate,
        mode,
        externalDelivery: "DISABLED_LOCAL_ONLY",
        lastTick,
        summary,
        nextVisits: todayVisits.filter((v) => v.status === "BOOKED" || v.status === "CHECKED_IN"),
        missedCandidates: todayVisits.filter((v) => v.status === "BOOKED" && v.start_at + 15 * MIN_MS <= now),
        overdueTasks: tasks.filter((t) => t.state === "DUE" || t.state === "REVIEW"),
        tasks,
        enquiries,
        humanQueue,
        calendar: {
          ...calendar,
          openSlots: {
            CONSULT: consultAvail.slots,
            TEST: testAvail.slots
          }
        },
        testers,
        permissions,
        recalls,
        profiles,
        workItems,
        recentTurns
      };
    });
  }

  /**
   * Fetch redacted single enquiry detail including visits, tasks, recalls, result events, and audit timeline.
   */
  getEnquiryDetail(enquiryId, { now = this.nowFn() } = {}) {
    const cleanId = String(enquiryId ?? "").trim().toUpperCase();
    return this.sql.transactionSync(() => {
      ensureClinicInitialized(this.sql, now);
      expireOldHolds(this.sql, now);

      const enquiry = this.sql.exec("SELECT * FROM enquiry WHERE id = ?", cleanId).toArray()[0] ?? null;
      if (!enquiry) throw new ClinicError(404, "ENQUIRY_NOT_FOUND", "Enquiry not found");

      const visits = this.sql.exec("SELECT * FROM visit WHERE enquiry_id = ? ORDER BY created DESC, rowid DESC", cleanId).toArray();
      const tasks = this.sql.exec("SELECT * FROM task WHERE enquiry_id = ? ORDER BY due_at ASC, rowid ASC", cleanId).toArray();
      const recalls = this.sql.exec("SELECT * FROM recall WHERE enquiry_id = ? ORDER BY created DESC, rowid DESC", cleanId).toArray();
      const results = this.sql
        .exec(
          `SELECT r.* FROM result_event r JOIN visit v ON v.id = r.visit_id WHERE v.enquiry_id = ? ORDER BY r.created DESC, r.rowid DESC`,
          cleanId
        )
        .toArray();
      const permissions = enquiry.alias
        ? this.sql.exec("SELECT * FROM permission WHERE alias = ? ORDER BY channel ASC, purpose ASC", enquiry.alias).toArray()
        : [];
      const visitIds = visits.map((v) => v.id);
      const audit = this.sql
        .exec(
          `SELECT seq, actor, entity_type, entity_id, event, old_state, new_state, detail_json, at
           FROM audit
           WHERE entity_id = ? OR entity_id IN (${visitIds.length ? visitIds.map(() => "?").join(",") : "''"})
           ORDER BY seq DESC LIMIT 50`,
          cleanId,
          ...visitIds
        )
        .toArray();

      return {
        ok: true,
        enquiry,
        visits,
        tasks,
        recalls,
        results,
        permissions,
        audit
      };
    });
  }
}
