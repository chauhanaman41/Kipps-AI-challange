/**
 * Shared utilities for Sahyog Hospital modules (H001-H116).
 * Pure Web Crypto + deterministic RFC 5545 ICS + watermarked PDF + SVG branch map + audit log.
 */
import { ClinicError } from "../store.mjs";

export const PAUSE_SENSITIVE_STAFF_ROLES = new Set(["RECEPTION", "SUPERVISOR", "CLINICIAN", "NURSE", "PHARMACY", "BILLING", "COORDINATOR"]);

export function newHandle(prefix, bytesLen = 12) {
  const bytes = new Uint8Array(bytesLen);
  globalThis.crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i].toString(16).padStart(2, "0");
  return `${prefix}-${hex.toUpperCase()}`;
}

export function formatPaiseINR(paise) {
  const n = Math.trunc(Number(paise) || 0);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const rupees = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, "0");
  return `${sign}₹${rupees}.${rem}`;
}

export function requireRole(actorRole, allowedRoles = []) {
  const clean = String(actorRole || "").toUpperCase();
  if (!allowedRoles.includes(clean)) {
    throw new ClinicError(403, "ROLE_FORBIDDEN", `Role ${clean || "ANON"} is not authorized for this action`);
  }
  return clean;
}

export function checkIdempotency(sql, scope, requestId) {
  if (!requestId) return null;
  const row = sql
    .exec("SELECT * FROM h_idempotency WHERE scope = ? AND request_id = ?", String(scope), String(requestId))
    .toArray()[0] ?? null;
  if (!row) return null;
  try {
    return JSON.parse(row.response_json);
  } catch {
    return null;
  }
}

export function saveIdempotency(sql, scope, requestId, responseObj, now) {
  if (!requestId) return;
  sql.exec(
    "INSERT OR IGNORE INTO h_idempotency (scope, request_id, response_json, created_at) VALUES (?, ?, ?, ?)",
    String(scope),
    String(requestId),
    JSON.stringify(responseObj),
    now
  );
}

/**
 * Append-only PHI access, export, and action audit log (never records message text, raw phones, or grants).
 */
export function writeHospitalAudit(sql, { actorRole, actorId = "", subjectId = "", scope = "", purpose = "", outcome = "OK", ref = "", now = Date.now() }) {
  const id = newHandle("HA", 8);
  sql.exec(
    `INSERT INTO h_audit_log (id, actor_role, actor_id, subject_id, scope, purpose, outcome, ref, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    String(actorRole || "ANON").slice(0, 24),
    String(actorId || "").slice(0, 40),
    String(subjectId || "").slice(0, 40),
    String(scope || "").slice(0, 48),
    String(purpose || "").slice(0, 48),
    String(outcome || "OK").slice(0, 24),
    String(ref || "").slice(0, 64),
    now
  );
  return id;
}

/**
 * Build a valid RFC 5545 .ics invite string with stable UID, IST-converted UTC stamps, and incremented SEQUENCE.
 */
export function buildIcsInvite({ uid, summary, location, startAtMs, endAtMs, sequence = 0, description = "Sahyog Demo Appointment (Synthetic)" }) {
  const fmtUtc = (ms) => {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  };
  const esc = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Sahyog Demo Clinic//ResolveIQ//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${esc(uid)}@sahyog.demo.invalid`,
    `SEQUENCE:${Math.max(0, Math.trunc(Number(sequence) || 0))}`,
    `DTSTAMP:${fmtUtc(startAtMs)}`,
    `DTSTART:${fmtUtc(startAtMs)}`,
    `DTEND:${fmtUtc(endAtMs)}`,
    `SUMMARY:${esc(summary)}`,
    `LOCATION:${esc(location)}`,
    `DESCRIPTION:${esc(description)}`,
    "END:VEVENT",
    "END:VCALENDAR",
    ""
  ].join("\r\n");
}

/**
 * Generate a lightweight valid watermarked PDF (pure JS bytes, zero heavy media dependencies inside Worker).
 */
export function buildWatermarkedPdf({ title, lines = [] }) {
  const safe = (s) => String(s ?? "").replace(/[^\x20-\x7E]/g, " ").replace(/([()\\])/g, "\\$1").slice(0, 90);
  const contentLines = [
    "BT",
    "/F1 18 Tf 50 760 Td (DEMO WATERMARK - SYNTHETIC RECORD ONLY) Tj",
    `/F1 14 Tf 0 -30 Td (${safe(title)}) Tj`
  ];
  for (const line of lines.slice(0, 22)) {
    contentLines.push(`/F1 11 Tf 0 -20 Td (${safe(line)}) Tj`);
  }
  contentLines.push("ET");
  const stream = contentLines.join("\n");
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj"
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(pdf.length);
    pdf += `${obj}\n`;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return pdf;
}

/**
 * Render an inline-free safe local SVG diagram for a fictional hospital branch pin & step-free route.
 */
export function buildBranchSvgMap(branch) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 220" role="img" aria-label="${esc(branch.name)} fictional map">`,
    `<rect x="0" y="0" width="420" height="220" fill="#eef4fa" stroke="#b6c6d8"/>`,
    `<rect x="30" y="30" width="210" height="120" rx="10" fill="#ffffff" stroke="#2c5f8a" stroke-width="2"/>`,
    `<text x="45" y="58" font-family="sans-serif" font-size="14" font-weight="bold" fill="#102239">${esc(branch.name)}</text>`,
    `<text x="45" y="80" font-family="sans-serif" font-size="11" fill="#3a4c61">Step-free entry: ${esc(branch.entry_gate)}</text>`,
    `<text x="45" y="98" font-family="sans-serif" font-size="11" fill="#3a4c61">Reception Counter 1 (Ground Floor)</text>`,
    `<circle cx="315" cy="90" r="34" fill="#d9f3ec" stroke="#0d7a5f" stroke-width="2"/>`,
    `<text x="292" y="87" font-family="sans-serif" font-size="11" font-weight="bold" fill="#0d5b47">Parking</text>`,
    `<text x="292" y="102" font-family="sans-serif" font-size="10" fill="#0d5b47">${esc(branch.parking_gate)}</text>`,
    `<line x1="240" y1="90" x2="281" y2="90" stroke="#0d7a5f" stroke-width="3" stroke-dasharray="5,4"/>`,
    `<text x="20" y="185" font-family="sans-serif" font-size="10" fill="#5b6d82">Fictional Demo Pin: ${esc(branch.lat)}, ${esc(branch.lng)} · ${esc(branch.address)}</text>`,
    `<text x="20" y="203" font-family="sans-serif" font-size="10" fill="#8b3333">Emergency (India): Call 112 immediately (no dispatch via this app)</text>`,
    `</svg>`
  ].join("");
}

/**
 * Simple deterministic language detection across EN/HI/TE/mixed script (explicit override wins).
 */
export function detectLanguageAuto(text, explicitOverride = "") {
  const ov = String(explicitOverride ?? "").trim().toLowerCase();
  if (["en", "hi", "te"].includes(ov)) return { lang: ov, detected: ov, overridden: true };
  const s = String(text ?? "");
  if (/[\u0900-\u097F]/.test(s)) return { lang: "hi", detected: "hi", overridden: false };
  if (/[\u0C00-\u0C7F]/.test(s)) return { lang: "te", detected: "te", overridden: false };
  if (/\b(?:kal|subah|dopahar|namaste|batao|chahiye|nahi|haan)\b/i.test(s)) {
    return { lang: "hi", detected: "hi", overridden: false };
  }
  if (/\b(?:repu|udayam|madhyahnam|namaskaram|kavala|vaddu|avunu)\b/i.test(s)) {
    return { lang: "te", detected: "te", overridden: false };
  }
  return { lang: "en", detected: "en", overridden: false };
}

/**
 * Verify delegated or own subject access cleanly (deny by default!).
 */
export function assertSubjectAccess(sql, { actorPersonId, subjectPersonId, requiredScope = "READ", actorRole = "PATIENT", now = Date.now() }) {
  if (PAUSE_SENSITIVE_STAFF_ROLES.has(String(actorRole || "").toUpperCase())) {
    return { ok: true, mode: "STAFF" };
  }
  if (!actorPersonId || !subjectPersonId) {
    throw new ClinicError(403, "SUBJECT_REQUIRED", "Explicit verified subject selection required");
  }
  if (actorPersonId === subjectPersonId) {
    return { ok: true, mode: "SELF" };
  }
  const del = sql
    .exec(
      `SELECT * FROM delegation
       WHERE actor_person_id = ? AND subject_person_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC LIMIT 1`,
      actorPersonId,
      subjectPersonId,
      now
    )
    .toArray()[0] ?? null;
  if (!del) {
    throw new ClinicError(403, "ACCESS_DENIED", "No active delegation for requested subject");
  }
  const scopes = String(del.scopes || "").split(",").map((x) => x.trim().toUpperCase());
  if (!scopes.includes(String(requiredScope).toUpperCase()) && !scopes.includes("ALL")) {
    throw new ClinicError(403, "SCOPE_DENIED", `Delegation lacks ${requiredScope} scope`);
  }
  return { ok: true, mode: "DELEGATED", delegationId: del.id };
}
