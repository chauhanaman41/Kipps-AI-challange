import { VALID_EVIDENCE, VALID_FAULT, VALID_INTENTS, VALID_LANGS, VALID_V2_INTENTS } from "./policy.mjs";
import { handleMcpHttpRequest } from "./mcp.mjs";

const MAX_BODY_BYTES = 8192;

const STATIC_ALLOWLIST = new Set([
  "/",
  "/index.html",
  "/desk.mjs",
  "/desk.css"
]);

const FORBIDDEN_QUERY_KEYS = new Set([
  "token",
  "secret",
  "auth",
  "key",
  "authorization",
  "password",
  "bearer",
  "pass",
  "tool_secret",
  "desk_secret",
  "tick_secret",
  "flow_secret",
  "mcp_secret",
  "voice_secret",
  "web_secret",
  "mobile_secret",
  "instagram_secret"
]);

const ALL_SECRET_ROLES = [
  "TOOL_SECRET",
  "DESK_SECRET",
  "TICK_SECRET",
  "FLOW_SECRET",
  "WEB_SECRET",
  "MOBILE_SECRET",
  "INSTAGRAM_SECRET",
  "VOICE_SECRET",
  "MCP_SECRET"
];

const CHANNEL_SECRET_MAP = [
  ["WEB_SECRET", "web"],
  ["MOBILE_SECRET", "mobile"],
  ["INSTAGRAM_SECRET", "instagram"],
  ["VOICE_SECRET", "voice"]
];

const TURN_ALLOWED_KEYS = new Set([
  "pass", "ticket", "order", "lang", "intent", "text", "evidence", "fault"
]);

const OPS_COMMANDS = new Set([
  "takeover", "manual_verified", "claim", "note", "sent", "verify", "close", "restore", "reopen"
]);

const CHANNELS = new Set(["whatsapp", "web", "mobile", "instagram", "voice"]);
const PURPOSES = new Set(["support", "callback", "reminder", "marketing", "staff"]);
const EVIDENCE_KINDS = new Set(["photo", "payment", "voice", "warranty", "damage", "delivery"]);
const EVIDENCE_ORIGINS = new Set(["customer", "staff", "rider", "inbox"]);
const BOOKING_ACTIONS = new Set(["list", "hold", "book", "cancel", "reschedule"]);
const BOOKING_RESOURCES = new Set(["supervisor", "technician", "pickup"]);
const LOCAL_EVENT_KINDS = new Set([
  "shipment_stalled", "refund_failed", "deadline_warning", "incident",
  "conversation_ended", "call_ended", "appointment", "warranty_due",
  "refund_check", "anniversary", "lead"
]);
const LOCAL_EVENT_SOURCES = new Set(["warehouse", "billing", "n8n", "kipps_workflow", "sheet", "call", "simulator", "crm"]);

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const TEXT_CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function errorResponse(status, code) {
  return jsonResponse(status, { error: code });
}

function withSecurityHeaders(res) {
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  );
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

function isNonBlankSecret(val) {
  return typeof val === "string" && val.length > 0 && val.trim() === val;
}

export function areSecretsReady(env) {
  const t = env?.TOOL_SECRET;
  const d = env?.DESK_SECRET;
  const k = env?.TICK_SECRET;
  if (!isNonBlankSecret(t) || !isNonBlankSecret(d) || !isNonBlankSecret(k)) {
    return false;
  }
  if (t === d || t === k || d === k) {
    return false;
  }
  return true;
}

export function isCapabilityConfigured(env, roleName) {
  const val = env?.[roleName];
  if (!isNonBlankSecret(val)) return false;
  for (const other of ALL_SECRET_ROLES) {
    if (other === roleName) continue;
    const otherVal = env?.[other];
    if (isNonBlankSecret(otherVal) && otherVal === val) {
      return false; // fail closed on reused secret!
    }
  }
  return true;
}

/**
 * Compare two strings in constant time using WebCrypto timingSafeEqual when available.
 */
export async function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const aBytes = enc.encode(String(a ?? ""));
  const bBytes = enc.encode(String(b ?? ""));

  if (aBytes.byteLength !== bBytes.byteLength) {
    const [da, db] = await Promise.all([
      crypto.subtle.digest("SHA-256", aBytes),
      crypto.subtle.digest("SHA-256", bBytes)
    ]);
    if (typeof crypto.subtle?.timingSafeEqual === "function") {
      crypto.subtle.timingSafeEqual(da, db);
    }
    return false;
  }

  if (typeof crypto.subtle?.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(aBytes, bBytes);
  }

  let diff = 0;
  for (let i = 0; i < aBytes.byteLength; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

async function authorize(request, env, requiredRole) {
  if (!isCapabilityConfigured(env, requiredRole)) {
    return { ok: false, status: 503, code: "UNAVAILABLE" };
  }
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }
  const token = header.slice(7);
  if (!token) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }

  const results = await Promise.all(
    ALL_SECRET_ROLES.map(async (role) => [
      role,
      isNonBlankSecret(env?.[role]) ? await constantTimeEqual(token, env[role]) : false
    ])
  );
  const matchedRole = results.find(([, matched]) => matched)?.[0] ?? null;

  if (matchedRole === requiredRole) {
    return { ok: true };
  }
  if (matchedRole !== null) {
    return { ok: false, status: 403, code: "FORBIDDEN" };
  }
  return { ok: false, status: 401, code: "UNAUTHORIZED" };
}

async function authorizeChannel(request, env) {
  const anyChannelReady = CHANNEL_SECRET_MAP.some(([secretKey]) => isCapabilityConfigured(env, secretKey));
  if (!anyChannelReady) {
    return { ok: false, status: 503, code: "UNAVAILABLE" };
  }
  const header = request.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }
  const token = header.slice(7);
  if (!token) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }

  const results = await Promise.all(
    ALL_SECRET_ROLES.map(async (role) => [
      role,
      isNonBlankSecret(env?.[role]) ? await constantTimeEqual(token, env[role]) : false
    ])
  );
  const matchedRole = results.find(([, matched]) => matched)?.[0] ?? null;
  if (!matchedRole) {
    return { ok: false, status: 401, code: "UNAUTHORIZED" };
  }
  const channelEntry = CHANNEL_SECRET_MAP.find(([role]) => role === matchedRole);
  if (!channelEntry) {
    return { ok: false, status: 403, code: "FORBIDDEN" };
  }
  if (!isCapabilityConfigured(env, matchedRole)) {
    return { ok: false, status: 503, code: "UNAVAILABLE" };
  }
  return { ok: true, channel: channelEntry[1] };
}

async function readBoundedBytes(request) {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null) {
    const len = Number(contentLength);
    if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
      return { ok: false, status: 413, code: "TOO_LARGE" };
    }
  }
  if (!request.body) {
    return { ok: false, status: 400, code: "BAD_INPUT" };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
      return { ok: false, status: 413, code: "TOO_LARGE" };
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: merged };
}

/**
 * Read and parse a JSON object up to MAX_BODY_BYTES while streaming chunks.
 */
async function readJsonBody(request) {
  const contentType = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, status: 415, code: "JSON_REQUIRED" };
  }
  const raw = await readBoundedBytes(request);
  if (!raw.ok) return raw;

  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw.bytes));
  } catch {
    return { ok: false, status: 400, code: "BAD_INPUT" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, code: "BAD_INPUT" };
  }
  return { ok: true, body: parsed };
}

function validateTurnPayload(body, { allowedKeys = TURN_ALLOWED_KEYS, intentSet = VALID_INTENTS } = {}) {
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) return { ok: false };
    if (typeof body[key] !== "string") return { ok: false };
  }

  if (typeof body.text !== "string" || typeof body.lang !== "string" || typeof body.intent !== "string") {
    return { ok: false };
  }

  const pass = body.pass ?? "";
  const ticket = body.ticket ?? "";
  const order = body.order ?? "";
  const lang = body.lang;
  const intent = body.intent;
  const text = body.text;
  const evidence = body.evidence ?? "";
  const fault = body.fault ?? "";

  if (
    CONTROL_CHARS_RE.test(pass) ||
    CONTROL_CHARS_RE.test(ticket) ||
    CONTROL_CHARS_RE.test(order) ||
    CONTROL_CHARS_RE.test(lang) ||
    CONTROL_CHARS_RE.test(intent) ||
    CONTROL_CHARS_RE.test(evidence) ||
    CONTROL_CHARS_RE.test(fault) ||
    TEXT_CONTROL_CHARS_RE.test(text)
  ) {
    return { ok: false };
  }

  if (pass !== "" && !/^[0-9A-F]{12}$/.test(pass)) return { ok: false };
  if (ticket !== "" && !/^RI-[0-9A-F]{12}$/.test(ticket)) return { ok: false };
  if (order !== "" && !/^NS-[0-9]{3}$/.test(order)) return { ok: false };
  if (!VALID_LANGS.has(lang)) return { ok: false };
  if (!intentSet.has(intent)) return { ok: false };
  if (!VALID_EVIDENCE.has(evidence)) return { ok: false };
  if (!VALID_FAULT.has(fault)) return { ok: false };
  if (text.trim().length < 1 || text.length > 1000) return { ok: false };

  return {
    ok: true,
    value: { pass, ticket, order, lang, intent, text, evidence, fault }
  };
}

function isValidReqId(val) {
  return typeof val === "string" && val.length >= 1 && val.length <= 64 && !CONTROL_CHARS_RE.test(val);
}

function validateOpsCommand(body) {
  const allowed = new Set(["command", "version", "requestId", "detail"]);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) return { ok: false };
  }
  const { command, version, requestId, detail } = body;
  if (!OPS_COMMANDS.has(command)) return { ok: false };
  if (!Number.isInteger(version) || version < 1) return { ok: false };
  if (!isValidReqId(requestId)) return { ok: false };
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return { ok: false };

  const detailKeys = Object.keys(detail);
  const checkStr = (k, maxLen) =>
    typeof detail[k] === "string" &&
    detail[k].trim().length >= 1 &&
    detail[k].length <= maxLen &&
    !TEXT_CONTROL_CHARS_RE.test(detail[k]);

  if (command === "takeover") {
    if (detailKeys.length !== 1 || !checkStr("reason", 100)) return { ok: false };
  } else if (command === "manual_verified" || command === "restore") {
    if (detailKeys.length !== 1 || !checkStr("reference", 100)) return { ok: false };
  } else if (command === "claim") {
    if (detailKeys.length !== 0) return { ok: false };
  } else if (command === "note") {
    if (detailKeys.length !== 2 || (detail.actor !== "customer" && detail.actor !== "operator") || !checkStr("text", 1000)) {
      return { ok: false };
    }
  } else if (command === "sent") {
    if (detailKeys.length !== 2 || !checkStr("text", 1000) || !checkStr("reference", 100)) return { ok: false };
  } else if (command === "verify") {
    if (detailKeys.length !== 2 || !checkStr("reference", 100) || !checkStr("outcome", 1000)) return { ok: false };
  } else if (command === "close" || command === "reopen") {
    if (detailKeys.length !== 1 || !Number.isInteger(detail.customerEventSeq) || detail.customerEventSeq < 1) {
      return { ok: false };
    }
  }

  return { ok: true, value: { command, version, requestId, detail } };
}

function getStoreStub(env) {
  return env.STORE.getByName("northstar-v1");
}

function sendResult(res) {
  return res.error ? errorResponse(res.status, res.error) : jsonResponse(res.status, res.body);
}

/**
 * Main Worker HTTP edge router for v1 and v2 endpoints.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function handleRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  for (const [k] of url.searchParams) {
    if (FORBIDDEN_QUERY_KEYS.has(k.toLowerCase())) {
      return errorResponse(400, "BAD_INPUT");
    }
    if (path !== "/ops/queue" || k !== "page") {
      return errorResponse(400, "BAD_INPUT");
    }
  }

  if (STATIC_ALLOWLIST.has(path)) {
    if (method !== "GET" && method !== "HEAD") return errorResponse(405, "METHOD");
    if (!env.ASSETS) return errorResponse(503, "UNAVAILABLE");
    const assetReq = path === "/index.html" ? new Request(new URL("/", request.url), request) : request;
    return withSecurityHeaders(await env.ASSETS.fetch(assetReq));
  }

  if (!areSecretsReady(env) || !env.STORE) {
    return errorResponse(503, "UNAVAILABLE");
  }

  const store = getStoreStub(env);

  if (path === "/health") {
    if (method !== "GET") return errorResponse(405, "METHOD");
    try {
      const h = await store.getHealth();
      return h?.ok ? jsonResponse(200, { ok: true }) : errorResponse(503, "UNAVAILABLE");
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v1/turn") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "TOOL_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);
    const val = validateTurnPayload(read.body);
    if (!val.ok) return errorResponse(400, "BAD_INPUT");
    try {
      return sendResult(await store.processTurn(val.value, { bypassPaused: false }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/local/scenario") {
    if (env.LOCAL_ONLY !== "1" || typeof env.runScenario !== "function") return errorResponse(404, "NOT_FOUND");
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);
    if (typeof read.body?.id !== "string" || Object.keys(read.body).length !== 1) return errorResponse(400, "BAD_INPUT");
    try {
      const result = await env.runScenario(read.body.id);
      return result ? jsonResponse(200, result) : errorResponse(400, "BAD_INPUT");
    } catch { return errorResponse(503, "UNAVAILABLE"); }
  }

  if (path === "/local/turn") {
    if (env.LOCAL_ONLY !== "1") return errorResponse(404, "NOT_FOUND");
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);
    const val = validateTurnPayload(read.body);
    if (!val.ok) return errorResponse(400, "BAD_INPUT");
    try {
      return sendResult(await store.processTurn(val.value, { bypassPaused: true }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/local/journey/start" || path === "/v2/journey/start") {
    const isLocal = path === "/local/journey/start";
    if (isLocal && env.LOCAL_ONLY !== "1") return errorResponse(404, "NOT_FOUND");
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, isLocal ? "DESK_SECRET" : "TOOL_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowedKeys = new Set([...TURN_ALLOWED_KEYS, "channel", "requestId"]);
    const val = validateTurnPayload(read.body, { allowedKeys, intentSet: VALID_V2_INTENTS });
    if (!val.ok) return errorResponse(400, "BAD_INPUT");
    if (read.body.channel !== "whatsapp") return errorResponse(400, "BAD_INPUT");
    const reqId = read.body.requestId ?? "";
    if (reqId !== "" && !isValidReqId(reqId)) return errorResponse(400, "BAD_INPUT");

    try {
      const startRes = await store.startJourney(val.value, {
        bypassPaused: isLocal,
        channel: "whatsapp",
        requestId: reqId
      });
      if (startRes.fallbackToTurn) {
        return sendResult(await store.processTurn(val.value, { bypassPaused: isLocal }));
      }
      return sendResult(startRes);
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/journey/step" || path === "/v2/flow/step" || path === "/local/journey/step") {
    const isLocal = path === "/local/journey/step";
    const isFlow = path === "/v2/flow/step";
    if (isLocal && env.LOCAL_ONLY !== "1") return errorResponse(404, "NOT_FOUND");
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, isLocal ? "DESK_SECRET" : "FLOW_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const expectedKeys = isFlow ? ["journeyId", "version", "step", "value"] : ["requestId", "journeyId", "version", "step", "value"];
    const keys = Object.keys(read.body);
    if (keys.some((k) => !expectedKeys.includes(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId = "", journeyId, version, step, value } = read.body;
    if (!isFlow && !isValidReqId(requestId)) return errorResponse(400, "BAD_INPUT");
    if (typeof journeyId !== "string" || !/^[0-9A-F]{32}$/.test(journeyId)) return errorResponse(400, "BAD_INPUT");
    const verNum = typeof version === "string" && /^[1-9][0-9]*$/.test(version) ? Number(version) : version;
    if (!Number.isInteger(verNum) || verNum < 1) return errorResponse(400, "BAD_INPUT");
    if (typeof step !== "string" || typeof value !== "string" || value.length > 500 || TEXT_CONTROL_CHARS_RE.test(value)) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(
        await store.stepJourney({
          requestId,
          journeyId,
          version: verNum,
          step,
          value,
          useDerivedRequestId: isFlow,
          bypassPaused: isLocal
        })
      );
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/link/issue") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["requestId", "ticket", "version", "destination"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId, ticket, version, destination } = read.body;
    if (!isValidReqId(requestId) || typeof ticket !== "string" || !/^RI-[0-9A-F]{12}$/.test(ticket)) {
      return errorResponse(400, "BAD_INPUT");
    }
    if (!Number.isInteger(version) || version < 1 || !CHANNELS.has(destination)) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(await store.issueChannelLink({ requestId, ticket, version, destination }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/link/redeem") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorizeChannel(request, env);
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["requestId", "code", "pass"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId, code, pass } = read.body;
    if (!isValidReqId(requestId) || typeof code !== "string" || !/^[0-9A-F]{32}$/.test(code) || typeof pass !== "string" || !/^[0-9A-F]{12}$/.test(pass)) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(await store.redeemChannelLink({ requestId, code, pass, channel: auth.channel }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/channel/turn") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorizeChannel(request, env);
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowedKeys = new Set([...TURN_ALLOWED_KEYS, "session", "requestId"]);
    const val = validateTurnPayload(read.body, { allowedKeys, intentSet: VALID_V2_INTENTS });
    if (!val.ok) return errorResponse(400, "BAD_INPUT");
    const session = read.body.session;
    const reqId = read.body.requestId ?? "";
    if (typeof session !== "string" || !/^[0-9A-F]{32}$/.test(session)) return errorResponse(400, "BAD_INPUT");
    if (reqId !== "" && !isValidReqId(reqId)) return errorResponse(400, "BAD_INPUT");

    try {
      return sendResult(await store.processChannelTurn(val.value, { channel: auth.channel, session, requestId: reqId }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/voice/context") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "VOICE_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["requestId", "session", "ticket", "resource"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId, session, ticket, resource = "" } = read.body;
    if (!isValidReqId(requestId) || typeof session !== "string" || session.length > 128 || CONTROL_CHARS_RE.test(session)) {
      return errorResponse(400, "BAD_INPUT");
    }
    if (typeof ticket !== "string" || !/^RI-[0-9A-F]{12}$/.test(ticket)) return errorResponse(400, "BAD_INPUT");
    if (resource !== "" && !BOOKING_RESOURCES.has(resource)) return errorResponse(400, "BAD_INPUT");

    try {
      return sendResult(await store.getVoiceContext({ requestId, session, ticket, resource }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/mcp") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "MCP_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const contentType = (request.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") return errorResponse(415, "JSON_REQUIRED");
    const raw = await readBoundedBytes(request);
    if (!raw.ok) return errorResponse(raw.status, raw.code);

    try {
      const forwarded = new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body: raw.bytes
      });
      const mcpRes = await handleMcpHttpRequest(forwarded, store);
      const headers = new Headers(mcpRes.headers);
      headers.set("Cache-Control", "no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(mcpRes.body, { status: mcpRes.status, headers });
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/evidence") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["requestId", "ticket", "version", "kind", "origin", "ref"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId, ticket, version, kind, origin, ref } = read.body;
    if (
      !isValidReqId(requestId) ||
      typeof ticket !== "string" || !/^RI-[0-9A-F]{12}$/.test(ticket) ||
      !Number.isInteger(version) || version < 1 ||
      !EVIDENCE_KINDS.has(kind) ||
      !EVIDENCE_ORIGINS.has(origin) ||
      typeof ref !== "string" || ref.length < 3 || ref.length > 64 || CONTROL_CHARS_RE.test(ref)
    ) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(await store.attachEvidence({ requestId, ticket, version, kind, origin, ref }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/booking") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["requestId", "ticket", "version", "action", "resource", "starts", "holdId"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId, ticket, version, action, resource, starts = 0, holdId = "" } = read.body;
    if (
      !isValidReqId(requestId) ||
      typeof ticket !== "string" || !/^RI-[0-9A-F]{12}$/.test(ticket) ||
      !Number.isInteger(version) || version < 1 ||
      !BOOKING_ACTIONS.has(action) ||
      !BOOKING_RESOURCES.has(resource)
    ) {
      return errorResponse(400, "BAD_INPUT");
    }
    if ((action === "hold" || action === "reschedule") && (!Number.isInteger(starts) || starts <= 0)) {
      return errorResponse(400, "BAD_INPUT");
    }
    if ((action === "book" || action === "cancel" || action === "reschedule") && (typeof holdId !== "string" || !holdId || CONTROL_CHARS_RE.test(holdId))) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(await store.manageBooking({ requestId, ticket, version, action, resource, starts, holdId }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/permission") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["requestId", "customer", "channel", "purpose", "granted"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId, customer, channel, purpose, granted } = read.body;
    if (
      !isValidReqId(requestId) ||
      typeof customer !== "string" || !/^[A-E]$/.test(customer) ||
      !CHANNELS.has(channel) ||
      !PURPOSES.has(purpose) ||
      (granted !== 0 && granted !== 1 && typeof granted !== "boolean")
    ) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(await store.setPermission({ requestId, customer, channel, purpose, granted }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/local/event") {
    if (env.LOCAL_ONLY !== "1") return errorResponse(404, "NOT_FOUND");
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["source", "eventId", "kind", "ticket", "occurredAt", "facts"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { source, eventId, kind, ticket = null, occurredAt, facts } = read.body;
    if (
      !LOCAL_EVENT_SOURCES.has(source) ||
      !isValidReqId(eventId) ||
      !LOCAL_EVENT_KINDS.has(kind) ||
      (ticket !== null && ticket !== "" && (typeof ticket !== "string" || !/^RI-[0-9A-F]{12}$/.test(ticket))) ||
      !Number.isInteger(occurredAt) || occurredAt <= 0 ||
      !facts || typeof facts !== "object" || Array.isArray(facts)
    ) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(await store.injectLocalEvent({ source, eventId, kind, ticket: ticket || null, occurredAt, facts }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v2/local/dispatch") {
    if (env.LOCAL_ONLY !== "1") return errorResponse(404, "NOT_FOUND");
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);

    const allowed = new Set(["requestId", "id", "outcome"]);
    if (Object.keys(read.body).some((k) => !allowed.has(k))) return errorResponse(400, "BAD_INPUT");
    const { requestId, id, outcome } = read.body;
    if (!isValidReqId(requestId) || typeof id !== "string" || id.length < 1 || id.length > 128 || CONTROL_CHARS_RE.test(id)) {
      return errorResponse(400, "BAD_INPUT");
    }

    try {
      return sendResult(await store.recordLocalDispatch({ requestId, id, outcome }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/v1/tick") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "TICK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);
    if (Object.keys(read.body).length > 0) return errorResponse(400, "BAD_INPUT");
    try {
      const counts = await store.tick();
      return jsonResponse(200, { warned: counts.warned, overdue: counts.overdue, drafts: counts.drafts });
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/ops/pass") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);
    const keys = Object.keys(read.body);
    if (keys.length !== 1 || typeof read.body.customer !== "string" || !/^[A-E]$/.test(read.body.customer)) {
      return errorResponse(400, "BAD_INPUT");
    }
    try {
      return sendResult(await store.issuePass(read.body.customer));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/ops/mode") {
    if (method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);
    const keys = Object.keys(read.body);
    if (keys.length !== 1 || (read.body.mode !== "PAUSED" && read.body.mode !== "ACTIVE")) {
      return errorResponse(400, "BAD_INPUT");
    }
    try {
      return sendResult(await store.setMode(read.body.mode));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path === "/ops/queue") {
    if (method !== "GET") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);
    const pageParam = url.searchParams.get("page");
    let page = 1;
    if (pageParam !== null) {
      if (!/^[1-9][0-9]{0,5}$/.test(pageParam)) return errorResponse(400, "BAD_INPUT");
      page = Number(pageParam);
    }
    try {
      return sendResult(await store.getQueue({ page }));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  if (path.startsWith("/ops/cases/")) {
    const ticketId = path.slice("/ops/cases/".length);
    if (!ticketId || ticketId.includes("/") || CONTROL_CHARS_RE.test(ticketId) || !/^RI-[0-9A-F]{12}$/.test(ticketId)) {
      return errorResponse(400, "BAD_INPUT");
    }
    if (method !== "GET" && method !== "POST") return errorResponse(405, "METHOD");
    const auth = await authorize(request, env, "DESK_SECRET");
    if (!auth.ok) return errorResponse(auth.status, auth.code);

    if (method === "GET") {
      try {
        return sendResult(await store.getCasePacket(ticketId));
      } catch {
        return errorResponse(503, "UNAVAILABLE");
      }
    }

    const read = await readJsonBody(request);
    if (!read.ok) return errorResponse(read.status, read.code);
    const val = validateOpsCommand(read.body);
    if (!val.ok) return errorResponse(400, "BAD_INPUT");
    try {
      return sendResult(await store.executeOperatorCommand(ticketId, val.value));
    } catch {
      return errorResponse(503, "UNAVAILABLE");
    }
  }

  return errorResponse(404, "NOT_FOUND");
}
