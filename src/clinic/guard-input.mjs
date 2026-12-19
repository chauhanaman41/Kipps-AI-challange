import { z } from "zod";
import { ClinicError } from "./store.mjs";

const BIDI_OR_DANGEROUS_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\u200E\u200F]/u;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/;
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Scan raw JSON text for duplicate decoded object keys (including unicode-escaped duplicates)
 * BEFORE native JSON.parse runs so conflicting keys are rejected fail-closed.
 */
export function assertNoDuplicateOrDangerousJsonKeys(rawText) {
  const src = String(rawText ?? "");
  let i = 0;
  const len = src.length;

  function skipWs() {
    while (i < len && /\s/.test(src[i])) i += 1;
  }

  function readJsonString() {
    if (src[i] !== '"') throw new ClinicError(400, "BAD_INPUT", "Invalid JSON string token");
    const start = i;
    i += 1;
    let closed = false;
    while (i < len) {
      const ch = src[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        closed = true;
        break;
      }
      i += 1;
    }
    if (!closed) throw new ClinicError(400, "BAD_INPUT", "Unterminated JSON string");
    try {
      return JSON.parse(src.slice(start, i));
    } catch {
      throw new ClinicError(400, "BAD_INPUT", "Malformed JSON escape sequence");
    }
  }

  function scanValue(depth = 0) {
    if (depth > 8) throw new ClinicError(400, "BAD_INPUT", "JSON nesting depth exceeded");
    skipWs();
    if (i >= len) throw new ClinicError(400, "BAD_INPUT", "Unexpected end of JSON");
    const ch = src[i];
    if (ch === "{") {
      i += 1;
      skipWs();
      const seen = new Set();
      if (src[i] === "}") {
        i += 1;
        return;
      }
      while (i < len) {
        skipWs();
        if (src[i] !== '"') throw new ClinicError(400, "BAD_INPUT", "Expected object key string");
        const decodedKey = readJsonString();
        if (PROTOTYPE_KEYS.has(decodedKey)) {
          throw new ClinicError(400, "BAD_INPUT", "Forbidden JSON key");
        }
        if (seen.has(decodedKey)) {
          throw new ClinicError(400, "DUPLICATE_JSON_KEY", "Duplicate JSON keys are rejected");
        }
        seen.add(decodedKey);
        skipWs();
        if (src[i] !== ":") throw new ClinicError(400, "BAD_INPUT", "Expected colon in JSON object");
        i += 1;
        scanValue(depth + 1);
        skipWs();
        if (src[i] === ",") {
          i += 1;
          continue;
        }
        if (src[i] === "}") {
          i += 1;
          return;
        }
        throw new ClinicError(400, "BAD_INPUT", "Malformed JSON object syntax");
      }
      throw new ClinicError(400, "BAD_INPUT", "Unterminated JSON object");
    }
    if (ch === "[") {
      i += 1;
      skipWs();
      if (src[i] === "]") {
        i += 1;
        return;
      }
      while (i < len) {
        scanValue(depth + 1);
        skipWs();
        if (src[i] === ",") {
          i += 1;
          continue;
        }
        if (src[i] === "]") {
          i += 1;
          return;
        }
        throw new ClinicError(400, "BAD_INPUT", "Malformed JSON array syntax");
      }
      throw new ClinicError(400, "BAD_INPUT", "Unterminated JSON array");
    }
    if (ch === '"') {
      readJsonString();
      return;
    }
    const primMatch = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(src.slice(i));
    if (!primMatch) throw new ClinicError(400, "BAD_INPUT", "Invalid JSON token");
    i += primMatch[0].length;
  }

  scanValue(0);
  skipWs();
  if (i !== len) throw new ClinicError(400, "BAD_INPUT", "Trailing non-JSON characters");
}

/**
 * Validate raw UTF-8 bytes strictly (no broken surrogates/invalid sequences) and parse JSON safely.
 */
export function parseStrictJsonBytes(bytes, { maxBytes = 8192 } = {}) {
  if (!(bytes instanceof Uint8Array)) {
    throw new ClinicError(400, "BAD_INPUT", "Expected binary buffer");
  }
  if (bytes.byteLength > maxBytes) {
    throw new ClinicError(413, "TOO_LARGE", `Payload exceeds ${maxBytes} bytes`);
  }
  let rawText;
  try {
    rawText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ClinicError(400, "INVALID_UTF8", "Malformed UTF-8 byte sequence");
  }
  if (!rawText.trim()) {
    throw new ClinicError(400, "BAD_INPUT", "Empty JSON body");
  }
  assertNoDuplicateOrDangerousJsonKeys(rawText);
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ClinicError(400, "BAD_INPUT", "Malformed JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ClinicError(400, "BAD_INPUT", "JSON root must be a plain object");
  }
  return { parsed, rawBytes: bytes, rawText };
}

const V2_TURN_SCHEMA = z
  .object({
    text: z.string(),
    pass: z.string().optional()
  })
  .strict();

function assertCleanTextField(rawVal, { minPoints = 1, maxPoints = 1000, fieldName = "text" } = {}) {
  if (typeof rawVal !== "string") {
    throw new ClinicError(400, "BAD_INPUT", `${fieldName} must be a string`);
  }
  if (LONE_SURROGATE_RE.test(rawVal) || BIDI_OR_DANGEROUS_CONTROL_RE.test(rawVal)) {
    throw new ClinicError(400, "BAD_INPUT", `Disallowed control or invisible directional character in ${fieldName}`);
  }
  const trimmed = rawVal.trim();
  const points = [...trimmed].length;
  if (points < minPoints || points > maxPoints) {
    throw new ClinicError(400, "BAD_INPUT", `${fieldName} must be ${minPoints}–${maxPoints} Unicode characters`);
  }
  return trimmed;
}

/**
 * Strictly validate and sanitize /clinic/v2/turn arguments.
 * Keeps original text intact (for ASCII command checks) and builds a separate search copy preserving Indic marks.
 */
export function guardV2TurnInput(parsed) {
  // Check top-level keys are strings only (reject null, nested objects, arrays, numbers, booleans)
  for (const [k, v] of Object.entries(parsed)) {
    if (PROTOTYPE_KEYS.has(k)) {
      throw new ClinicError(400, "BAD_INPUT", "Forbidden key");
    }
    if (typeof v !== "string") {
      throw new ClinicError(400, "BAD_INPUT", "V2 turn body must contain string fields only");
    }
  }

  const check = V2_TURN_SCHEMA.safeParse(parsed);
  if (!check.success) {
    throw new ClinicError(400, "BAD_INPUT", "Invalid or unexpected fields in v2 turn payload");
  }

  const originalText = assertCleanTextField(check.data.text, { minPoints: 1, maxPoints: 1000, fieldName: "text" });
  const explicitPass = check.data.pass === undefined ? "" : check.data.pass.trim();
  if (check.data.pass !== undefined && !/^[0-9A-Fa-f]{12}$/.test(explicitPass)) {
    throw new ClinicError(400, "BAD_INPUT", "pass must be exactly 12 ASCII hex characters");
  }

  // Extract embedded DEMO <12-hex> from text ONLY if whole token matches strictly
  const embeddedMatch = originalText.match(/\bDEMO\s+([0-9A-Fa-f]{12})\b/gi);
  let embeddedPass = "";
  if (embeddedMatch && embeddedMatch.length > 0) {
    const first = /\bDEMO\s+([0-9A-Fa-f]{12})\b/i.exec(embeddedMatch[0]);
    embeddedPass = first ? first[1].toUpperCase() : "";
    for (const m of embeddedMatch) {
      const next = /\bDEMO\s+([0-9A-Fa-f]{12})\b/i.exec(m)[1].toUpperCase();
      if (next !== embeddedPass) {
        throw new ClinicError(400, "CONFLICTING_PASS", "Multiple differing DEMO passes in text");
      }
    }
  }
  if (explicitPass && embeddedPass && explicitPass.toUpperCase() !== embeddedPass) {
    throw new ClinicError(400, "CONFLICTING_PASS", "Explicit pass does not match pass embedded in text");
  }

  const resolvedPass = (explicitPass || embeddedPass).toUpperCase();

  // Separate NFKC-folded search string preserving Indic marks and stripping the verified DEMO prefix
  const withoutDemo = originalText.replace(/\bDEMO\s+[0-9A-Fa-f]{12}\b/gi, " ").trim();
  const searchText = withoutDemo
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

  // Pure ASCII exact original command text (reject Unicode lookalikes & leading/trailing junk)
  const exactOriginalCmdTarget = withoutDemo.trim();

  return {
    originalText,
    exactOriginalCmdTarget,
    searchText,
    pass: resolvedPass,
    passProvided: Boolean(check.data.pass !== undefined || embeddedPass)
  };
}

/**
 * Guard flat staff/v1 JSON object payloads against nested prototype pollution or control overrides.
 */
export function sanitizeGenericBodyKeys(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
  for (const k of Object.keys(obj)) {
    if (PROTOTYPE_KEYS.has(k)) {
      throw new ClinicError(400, "BAD_INPUT", "Forbidden key");
    }
  }
  return obj;
}
