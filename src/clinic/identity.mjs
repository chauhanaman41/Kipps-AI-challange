import { ClinicError } from "./store.mjs";

const FIVE_MIN_MS = 5 * 60 * 1000;
const SIXTY_SEC_MS = 60 * 1000;
const UTF8 = new TextEncoder();

function bytesToHex(buf) {
  const arr = new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < arr.length; i += 1) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

function timingSafeHex(a, b) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  let diff = sa.length ^ sb.length;
  const max = Math.max(sa.length, sb.length);
  for (let i = 0; i < max; i += 1) {
    diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * Strict E.164 normalizer.
 * Accepts explicit international E.164 (`+[1-9][0-9]{6,14}`), or exactly 10 Indian digits `[6-9]\d{9}` when Indian +91 default is active.
 * Rejects extensions, punctuation tricks, spaces inside prefixes, leading zeros, and ambiguous countries.
 */
export function normalizeVerifiedPhoneE164(rawPhone, { allowIndianNational = true } = {}) {
  const str = String(rawPhone ?? "").trim();
  if (!str) return null;
  if (/[a-zA-Z;#*,()]/.test(str)) return null; // Reject extensions (`ext`, `x123`, punctuation tricks)
  if (/^\+[1-9][0-9]{6,14}$/.test(str)) {
    return str;
  }
  if (allowIndianNational && /^[6-9]\d{9}$/.test(str)) {
    return `+91${str}`;
  }
  if (allowIndianNational && /^91[6-9]\d{9}$/.test(str)) {
    return `+${str}`;
  }
  return null;
}

/**
 * Compute HMAC-SHA256 using Web Crypto cleanly BEFORE entering synchronous SQLite transactions.
 */
export async function computeHmacSha256Hex(secret, message) {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    UTF8.encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await globalThis.crypto.subtle.sign("HMAC", key, UTF8.encode(String(message)));
  return bytesToHex(sig);
}

export async function sha256HexAsync(input) {
  const bytes = typeof input === "string" ? UTF8.encode(input) : input;
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(hash);
}

/**
 * Derive non-reversible HMAC-SHA256 sender digest over canonical `[version, tenant, numberId, normalizedSender]`.
 */
export async function deriveSenderDigest({ identitySecret, keyVersion = 1, tenant, numberId, senderE164 }) {
  if (!identitySecret || String(identitySecret).trim().length < 32) {
    throw new ClinicError(503, "IDENTITY_SECRET_MISSING", "32+ char CLINIC_IDENTITY_SECRET required");
  }
  const canonical = JSON.stringify([`v${keyVersion}`, tenant, numberId, senderE164]);
  return computeHmacSha256Hex(identitySecret, canonical);
}

/**
 * Verify optional provider HMAC signature header over raw request body bytes.
 */
export async function verifyProviderSignature({ rawBytes, signatureHeader, webhookSecret }) {
  const sig = String(signatureHeader ?? "").trim();
  if (!sig) return false;
  const cleanHex = sig.replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanHex)) return false;

  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    UTF8.encode(String(webhookSecret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await globalThis.crypto.subtle.sign("HMAC", key, rawBytes);
  const expected = bytesToHex(mac);
  return timingSafeHex(cleanHex, expected);
}

/**
 * Inspect provider-controlled transport headers (`X-Clinic-Provider-*`) when trusted sender mode is configured,
 * OR cleanly fall back to verified pass mode (`mode: "PASS_MODE"`) when Kipps sends only `{ text, pass }`.
 * Never trusts typed phone numbers inside model prose.
 */
export async function resolveInboundIdentityContext(request, {
  rawBytes,
  parsedBody,
  identitySecret = "",
  webhookSecret = "",
  pinnedTenant = "sahyog-demo",
  pinnedNumberId = "wa-num-1",
  requireSignedProvider = false,
  now = Date.now()
}) {
  const hdrSender = request.headers.get("x-clinic-provider-sender");
  const hdrTenant = request.headers.get("x-clinic-provider-tenant");
  const hdrNumberId = request.headers.get("x-clinic-provider-number-id");
  const hdrMsgId = request.headers.get("x-clinic-provider-message-id");
  const hdrTs = request.headers.get("x-clinic-provider-timestamp");
  const hdrSig = request.headers.get("x-clinic-provider-signature");
  const hdrOriginalText = request.headers.get("x-clinic-provider-original-text");

  const hasAnyProviderHeader = Boolean(hdrSender || hdrTenant || hdrNumberId || hdrMsgId || hdrTs || hdrSig);

  if (!hasAnyProviderHeader) {
    // Verified pass mode (when Kipps API Function supplies only text + pass)
    const msgHash = await sha256HexAsync(rawBytes);
    return {
      mode: "PASS_MODE",
      tenant: pinnedTenant,
      numberId: pinnedNumberId,
      senderDigest: null,
      messageDigest: msgHash,
      payloadDigest: msgHash,
      originalText: parsedBody.text,
      receivedAt: now
    };
  }

  // Trusted sender path requires complete immutable envelope & configuration pinning
  if (!hdrSender || !hdrMsgId || !hdrTs) {
    throw new ClinicError(400, "INCOMPLETE_PROVIDER_ENVELOPE", "Missing required provider metadata");
  }
  if (hdrTenant && hdrTenant !== pinnedTenant) {
    throw new ClinicError(403, "TENANT_MISMATCH", "Provider tenant does not match pinned workspace");
  }
  if (hdrNumberId && hdrNumberId !== pinnedNumberId) {
    throw new ClinicError(403, "NUMBER_MISMATCH", "Provider business number ID does not match pinned number");
  }

  if (requireSignedProvider || hdrSig) {
    const validSig = await verifyProviderSignature({ rawBytes, signatureHeader: hdrSig, webhookSecret });
    if (!validSig) {
      throw new ClinicError(401, "INVALID_PROVIDER_SIGNATURE", "Provider HMAC signature mismatch");
    }
  }

  const receivedAt = Number(hdrTs);
  if (!Number.isFinite(receivedAt)) {
    throw new ClinicError(400, "INVALID_PROVIDER_TIMESTAMP", "Provider timestamp invalid");
  }
  if (now - receivedAt > FIVE_MIN_MS) {
    throw new ClinicError(400, "STALE_PROVIDER_EVENT", "Trusted event timestamp outside 5-minute replay window");
  }
  if (receivedAt - now > SIXTY_SEC_MS) {
    throw new ClinicError(400, "FUTURE_PROVIDER_EVENT", "Trusted event timestamp exceeds +60s clock skew allowance");
  }

  const normalizedPhone = normalizeVerifiedPhoneE164(hdrSender, { allowIndianNational: true });
  if (!normalizedPhone) {
    throw new ClinicError(400, "INVALID_PROVIDER_SENDER", "Sender is not a valid E.164 phone number");
  }

  // Compare verified provider originalText against body text if provider header carries it
  if (hdrOriginalText !== null && hdrOriginalText !== undefined) {
    const cleanHdrText = String(hdrOriginalText).trim();
    const cleanBodyText = String(parsedBody.text).trim();
    // Allow model stripping only `DEMO <pass>`, reject altered confirmation or core text
    const strippedBody = cleanBodyText.replace(/\bDEMO\s+[0-9A-Fa-f]{12}\b/gi, "").trim();
    const strippedHdr = cleanHdrText.replace(/\bDEMO\s+[0-9A-Fa-f]{12}\b/gi, "").trim();
    if (cleanHdrText !== cleanBodyText && strippedHdr !== strippedBody) {
      throw new ClinicError(403, "TAMPERED_TEXT", "Model text altered verified original message");
    }
  }

  const senderDigest = await deriveSenderDigest({
    identitySecret,
    keyVersion: 1,
    tenant: pinnedTenant,
    numberId: pinnedNumberId,
    senderE164: normalizedPhone
  });
  const messageDigest = await sha256HexAsync(`${pinnedTenant}|${pinnedNumberId}|${String(hdrMsgId).trim()}`);
  const payloadDigest = await sha256HexAsync(JSON.stringify({
    tenant: pinnedTenant,
    numberId: pinnedNumberId,
    senderDigest,
    originalText: hdrOriginalText ? String(hdrOriginalText).trim() : String(parsedBody.text).trim()
  }));

  return {
    mode: "TRUSTED_SENDER",
    tenant: pinnedTenant,
    numberId: pinnedNumberId,
    senderDigest,
    messageDigest,
    payloadDigest,
    originalText: hdrOriginalText ? String(hdrOriginalText).trim() : String(parsedBody.text).trim(),
    receivedAt
  };
}
