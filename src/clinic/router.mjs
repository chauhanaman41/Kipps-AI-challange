import { guardV2TurnInput, parseStrictJsonBytes, sanitizeGenericBodyKeys } from "./guard-input.mjs";
import { resolveInboundIdentityContext } from "./identity.mjs";
import { ClinicMetrics } from "./metrics.mjs";
import { createPublicCache } from "./public-cache.mjs";
import { createPublicRagIndex } from "./rag.mjs";
import { ClinicError } from "./store.mjs";
import { processClinicV2Turn } from "./v2-turn.mjs";

const MAX_BODY_BYTES = 8192;

const STATIC_MIME = {
  "/": "text/html; charset=utf-8",
  "/desk.mjs": "application/javascript; charset=utf-8",
  "/desk.css": "text/css; charset=utf-8"
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'"
].join("; ");

const BASE_SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY"
};

function constantTimeEqual(a, b) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  let diff = sa.length ^ sb.length;
  const max = Math.max(sa.length, sb.length);
  for (let i = 0; i < max; i += 1) {
    diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function normalizeHost(rawHost) {
  return String(rawHost ?? "").trim().toLowerCase();
}

function isLoopbackHost(hostHeader) {
  const h = normalizeHost(hostHeader).replace(/:\d+$/, "");
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

function isAllowedHost(request, url, allowedHosts = []) {
  const hostHeader = normalizeHost(request.headers.get("host") || url.host);
  if (!hostHeader) return false;
  if (isLoopbackHost(hostHeader)) return true;
  if (Array.isArray(allowedHosts) && allowedHosts.some((h) => normalizeHost(h) === hostHeader || normalizeHost(h) === hostHeader.replace(/:\d+$/, ""))) {
    return true;
  }
  return false;
}

function checkSameOriginPost(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  let originHost = "";
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const reqHost = normalizeHost(request.headers.get("host"));
  return Boolean(reqHost && originHost === reqHost);
}

function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...BASE_SECURITY_HEADERS,
      ...extraHeaders
    }
  });
}

function staticResponse(status, contentType, body) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": contentType,
      "Content-Security-Policy": CSP_HEADER,
      ...BASE_SECURITY_HEADERS
    }
  });
}

/**
 * Stream request body up to MAX_BODY_BYTES, reject compression & wrong media type, and decode UTF-8 strictly.
 */
async function readBoundedBytes(request) {
  const cenc = String(request.headers.get("content-encoding") ?? "").trim().toLowerCase();
  if (cenc && cenc !== "identity") {
    throw new ClinicError(415, "UNSUPPORTED_ENCODING", "Compressed request bodies are rejected");
  }
  const ctype = String(request.headers.get("content-type") ?? "").toLowerCase();
  if (!ctype.startsWith("application/json")) {
    throw new ClinicError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json");
  }
  const declaredLen = request.headers.get("content-length");
  if (declaredLen !== null && Number(declaredLen) > MAX_BODY_BYTES) {
    throw new ClinicError(413, "PAYLOAD_TOO_LARGE", "Payload exceeds 8192 bytes");
  }

  if (request.body) {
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
        throw new ClinicError(413, "PAYLOAD_TOO_LARGE", "Payload exceeds 8192 bytes");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.byteLength;
    }
    return bytes;
  }

  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.byteLength > MAX_BODY_BYTES) {
    throw new ClinicError(413, "PAYLOAD_TOO_LARGE", "Payload exceeds 8192 bytes");
  }
  return buf;
}

async function readBoundedJson(request, { rejectDuplicateKeys = false } = {}) {
  const bytes = await readBoundedBytes(request);
  if (rejectDuplicateKeys) {
    const res = parseStrictJsonBytes(bytes, { maxBytes: MAX_BODY_BYTES });
    return res;
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ClinicError(400, "INVALID_UTF8", "Invalid UTF-8 payload");
  }
  if (!text.trim()) return { parsed: {}, rawBytes: bytes, rawText: "" };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ClinicError(400, "INVALID_JSON_OBJECT", "JSON body must be an object");
    }
    sanitizeGenericBodyKeys(parsed);
    return { parsed, rawBytes: bytes, rawText: text };
  } catch (err) {
    if (err instanceof ClinicError) throw err;
    throw new ClinicError(400, "INVALID_JSON", "Malformed JSON request body");
  }
}

function validateRouterSecrets({ signingSecret, receptionKey, supervisorKey, webhookSecret, identitySecret = "" }) {
  const vals = [signingSecret, receptionKey, supervisorKey, webhookSecret].map((v) => String(v ?? "").trim());
  if (vals.some((v) => v.length < 16)) {
    return { ok: false, reason: "MISSING_OR_SHORT_SECRETS" };
  }
  const unique = new Set(vals);
  if (unique.size !== vals.length) {
    return { ok: false, reason: "REUSED_SECRETS_FORBIDDEN" };
  }
  const cleanIdent = String(identitySecret ?? "").trim();
  if (cleanIdent) {
    if (cleanIdent.length < 32) {
      return { ok: false, reason: "IDENTITY_SECRET_TOO_SHORT" };
    }
    if (unique.has(cleanIdent)) {
      return { ok: false, reason: "REUSED_IDENTITY_SECRET" };
    }
  }
  return { ok: true };
}

function authenticateStaff(request, { receptionKey, supervisorKey }) {
  const auth = String(request.headers.get("authorization") ?? "");
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m) {
    throw new ClinicError(401, "UNAUTHORIZED", "Missing Bearer staff authorization");
  }
  const token = m[1].trim();
  if (constantTimeEqual(token, supervisorKey)) {
    return { role: "SUPERVISOR" };
  }
  if (constantTimeEqual(token, receptionKey)) {
    return { role: "RECEPTION" };
  }
  throw new ClinicError(401, "UNAUTHORIZED", "Invalid staff credentials");
}

function authenticateWebhook(request, { webhookSecret }) {
  const hdr = String(request.headers.get("x-clinic-webhook-secret") ?? "").trim();
  const bearer = /^Bearer\s+(.+)$/i.exec(String(request.headers.get("authorization") ?? "").trim());
  const token = hdr || (bearer ? bearer[1].trim() : "");
  if (!token || !constantTimeEqual(token, webhookSecret)) {
    throw new ClinicError(401, "UNAUTHORIZED", "Invalid clinic webhook secret");
  }
}

/**
 * Create hardened Request handler preserving v1 routes and adding v2 guardrails, RAG, cache, identity, work, and metrics.
 */
export function createClinicHandler(opts) {
  const {
    getStore,
    secrets,
    loadStaticAsset = null,
    demoMode = false,
    demoHooks = null,
    allowedHosts = [],
    allowHttpHosts = false,
    pinnedTenant = "sahyog-demo",
    pinnedNumberId = "wa-num-1",
    requireSignedProvider = false,
    publicCache = createPublicCache(),
    ragIndex = createPublicRagIndex(),
    metrics = new ClinicMetrics(),
    onPlanBuilt = null,
    onOutcome = null
  } = opts;

  return async function handleClinicRequest(request) {
    const traceId = globalThis.crypto.randomUUID();
    const monoStart = typeof performance !== "undefined" ? performance.now() : 0;
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const now = demoHooks?.getNow ? demoHooks.getNow() : Date.now();
    const isV2Route = pathname === "/clinic/v2/turn";

    try {
      // Redirects disabled; enforce Host & HTTPS on non-loopback routes
      if (!isAllowedHost(request, url, allowedHosts)) {
        metrics.recordUnauthReject("FORBIDDEN_HOST", now);
        return jsonResponse(403, isV2Route ? { error: "FORBIDDEN", traceId } : { ok: false, error: "FORBIDDEN_HOST" });
      }
      const hostHeader = normalizeHost(request.headers.get("host") || url.host);
      if (!isLoopbackHost(hostHeader) && !allowHttpHosts && url.protocol !== "https:") {
        metrics.recordUnauthReject("HTTPS_REQUIRED", now);
        return jsonResponse(403, isV2Route ? { error: "FORBIDDEN", traceId } : { ok: false, error: "HTTPS_REQUIRED" });
      }
      if (method === "POST" && !checkSameOriginPost(request)) {
        metrics.recordUnauthReject("FORBIDDEN_ORIGIN", now);
        return jsonResponse(403, isV2Route ? { error: "FORBIDDEN", traceId } : { ok: false, error: "FORBIDDEN_ORIGIN" });
      }

      // Fail closed on missing/weak/reused secrets across ALL API routes including /health
      const secCheck = validateRouterSecrets(secrets ?? {});
      if (!secCheck.ok) {
        metrics.recordUnauthReject(secCheck.reason, now);
        return jsonResponse(503, isV2Route
          ? { error: "UNAVAILABLE", traceId }
          : { ok: false, error: "CLINIC_NOT_CONFIGURED", reason: secCheck.reason });
      }

      // Static asset allowlist (zero arbitrary file access)
      if ((method === "GET" || method === "HEAD") && Object.prototype.hasOwnProperty.call(STATIC_MIME, pathname)) {
        if (!loadStaticAsset) {
          return jsonResponse(404, { ok: false, error: "STATIC_NOT_MOUNTED" });
        }
        const asset = await loadStaticAsset(pathname);
        if (asset === null || asset === undefined) {
          return jsonResponse(404, { ok: false, error: "NOT_FOUND" });
        }
        return staticResponse(200, STATIC_MIME[pathname], method === "HEAD" ? "" : asset);
      }

      const store = getStore();

      // Public aggregate health check (no secrets, no customer counts)
      if (pathname === "/health") {
        if (method !== "GET") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const h = store.getHealth({ now });
        return jsonResponse(200, { ...h, demoMode: Boolean(demoMode) });
      }

      // Demo-only endpoints (404 outside CLINIC_DEMO=1)
      if (pathname.startsWith("/clinic/demo/")) {
        if (!demoMode || !isLoopbackHost(request.headers.get("host") || url.host)) {
          return jsonResponse(404, { ok: false, error: "NOT_FOUND" });
        }
        if (pathname === "/clinic/demo/login" && method === "POST") {
          const { parsed: body } = await readBoundedJson(request);
          const role = String(body.role ?? "").trim().toUpperCase();
          if (role !== "RECEPTION" && role !== "SUPERVISOR") {
            throw new ClinicError(400, "INVALID_ROLE", "role must be RECEPTION or SUPERVISOR");
          }
          return jsonResponse(200, {
            ok: true,
            demoMode: true,
            role,
            token: role === "SUPERVISOR" ? secrets.supervisorKey : secrets.receptionKey
          });
        }
        if (pathname === "/clinic/demo/clock" && method === "POST") {
          authenticateStaff(request, secrets);
          if (!demoHooks) throw new ClinicError(500, "DEMO_CLOCK_UNAVAILABLE", "Demo clock hooks not wired");
          const { parsed: body } = await readBoundedJson(request);
          let nextNow = now;
          if (Number.isFinite(Number(body.advanceMinutes))) {
            nextNow = demoHooks.advanceMinutes(Number(body.advanceMinutes));
          } else if (typeof body.iso === "string" && body.iso.trim()) {
            const parsed = Date.parse(body.iso);
            if (!Number.isFinite(parsed)) throw new ClinicError(400, "INVALID_DATE", "Invalid ISO timestamp");
            nextNow = demoHooks.setNow(parsed);
          }
          const tickRes = store.tick(nextNow, { metrics });
          return jsonResponse(200, { ok: true, now: nextNow, tick: tickRes });
        }
        if (pathname === "/clinic/demo/reset" && method === "POST") {
          authenticateStaff(request, secrets);
          if (!demoHooks?.reset) throw new ClinicError(500, "DEMO_RESET_UNAVAILABLE", "Demo reset hook not wired");
          publicCache.clear();
          const nextNow = demoHooks.reset();
          return jsonResponse(200, { ok: true, reset: true, now: nextNow });
        }
        return jsonResponse(404, { ok: false, error: "NOT_FOUND" });
      }

      // Hardened v2 Kipps WhatsApp / Channel endpoint
      if (pathname === "/clinic/v2/turn") {
        if (method !== "POST") return jsonResponse(405, { error: "METHOD", traceId });
        authenticateWebhook(request, secrets);

        // Enforce PAUSED fail-closed BEFORE reading user turn arguments cleanly
        const health = store.getHealth({ now });
        if (health.mode === "PAUSED" && !demoMode) {
          metrics.recordUnauthReject("PAUSED", now);
          return jsonResponse(503, { error: "UNAVAILABLE", traceId });
        }

        const { parsed, rawBytes } = await readBoundedJson(request, { rejectDuplicateKeys: true });
        const guardedInput = guardV2TurnInput(parsed);
        const identityCtx = await resolveInboundIdentityContext(request, {
          rawBytes,
          parsedBody: parsed,
          identitySecret: secrets.identitySecret || "",
          webhookSecret: secrets.webhookSecret,
          pinnedTenant,
          pinnedNumberId,
          requireSignedProvider,
          now
        });

        const res = processClinicV2Turn(store, {
          input: guardedInput,
          identityCtx,
          traceId,
          now,
          monoStart,
          publicCache,
          ragIndex,
          metrics,
          onPlanBuilt,
          onOutcome
        });

        return jsonResponse(200, {
          directive: res.directive,
          reply: res.reply,
          traceId: res.traceId
        });
      }

      // Legacy v1 WhatsApp webhook endpoint (preserved strictly for backward compatibility)
      if (pathname === "/clinic/v1/turn") {
        if (method !== "POST") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        authenticateWebhook(request, secrets);
        const h = store.getHealth({ now });
        if (h.mode === "PAUSED") {
          return jsonResponse(503, { directive: "SILENT", reply: "", ok: false, error: "CLINIC_PAUSED" });
        }
        const { parsed: body } = await readBoundedJson(request);
        const result = store.processTurn(
          {
            source: "WA",
            channel: "WA",
            requestId: body.requestId || traceId,
            pass: body.pass,
            sessionId: body.sessionId,
            lang: body.lang,
            text: body.text,
            intent: body.intent,
            service: body.service,
            preferredDate: body.preferredDate,
            preferredPeriod: body.preferredPeriod,
            requestCode: body.requestCode,
            enquiryId: body.enquiryId,
            visitId: body.visitId,
            consent: body.consent
          },
          { now }
        );
        const directive = result.aiSuppressed ? "SILENT" : result.action === "HUMAN_HANDOFF" ? "HANDOFF" : "REPLY";
        return jsonResponse(200, { ...result, directive });
      }

      // Supervisor-only Observability Diagnostics
      if (pathname === "/clinic/metrics") {
        if (method !== "GET") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const staff = authenticateStaff(request, secrets);
        if (staff.role !== "SUPERVISOR") {
          throw new ClinicError(403, "SUPERVISOR_REQUIRED", "Diagnostics require SUPERVISOR role");
        }
        const winMin = Math.min(1440, Math.max(1, Number(url.searchParams.get("windowMinutes") || 15)));
        const summary = store.getMetricsSummary({ windowMinutes: winMin, metrics, publicCache, now });
        return jsonResponse(200, summary);
      }

      // Supervisor-only redacted snapshot export for recovery verification
      if (pathname === "/clinic/export") {
        if (method !== "GET") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const staff = authenticateStaff(request, secrets);
        if (staff.role !== "SUPERVISOR") {
          throw new ClinicError(403, "SUPERVISOR_REQUIRED", "Export requires SUPERVISOR role");
        }
        return jsonResponse(200, store.getExportSnapshot({ now }));
      }

      // Supervisor-only private phone enrollment for hosted testing
      if (pathname === "/clinic/enroll") {
        if (method !== "POST") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const staff = authenticateStaff(request, secrets);
        if (staff.role !== "SUPERVISOR") {
          throw new ClinicError(403, "SUPERVISOR_REQUIRED", "Sender enrollment requires SUPERVISOR role");
        }
        const { parsed: body } = await readBoundedJson(request, { rejectDuplicateKeys: true });
        const enrolled = await store.enrollTrustedSender(
          {
            phone: body.phone,
            displayAlias: body.displayAlias || "",
            preferredLang: body.preferredLang || "en",
            identitySecret: secrets.identitySecret || "",
            tenant: pinnedTenant,
            numberId: pinnedNumberId,
            role: staff.role,
            staffId: staff.role,
            requestId: body.requestId || traceId
          },
          now
        );
        return jsonResponse(200, enrolled);
      }

      // Staff read endpoints
      if (pathname === "/clinic/desk") {
        if (method !== "GET") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const staff = authenticateStaff(request, secrets);
        const desk = store.getDesk(
          {
            dateStr: url.searchParams.get("date") || "",
            service: url.searchParams.get("service") || "",
            owner: url.searchParams.get("owner") || "",
            status: url.searchParams.get("status") || ""
          },
          { now }
        );
        return jsonResponse(200, { ...desk, role: staff.role, demoMode: Boolean(demoMode) });
      }

      const enqMatch = /^\/clinic\/enquiries\/([A-Za-z0-9-]+)$/.exec(pathname);
      if (enqMatch) {
        if (method !== "GET") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        authenticateStaff(request, secrets);
        const detail = store.getEnquiryDetail(enqMatch[1], { now });
        return jsonResponse(200, detail);
      }

      // Staff mutating endpoints
      if (pathname === "/clinic/session") {
        if (method !== "POST") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const staff = authenticateStaff(request, secrets);
        const { parsed: body } = await readBoundedJson(request);
        const issued = store.issueSession(
          {
            alias: body.alias,
            preferredLang: body.preferredLang,
            ttlMs: body.ttlMs,
            requestId: body.requestId,
            actor: staff.role
          },
          now
        );
        return jsonResponse(200, issued);
      }

      if (pathname === "/clinic/desk/turn") {
        if (method !== "POST") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const staff = authenticateStaff(request, secrets);
        const { parsed: body } = await readBoundedJson(request);
        const result = store.processTurn(
          {
            source: "DESK",
            channel: "DESK",
            staffId: staff.role,
            requestId: body.requestId,
            alias: body.alias,
            sessionId: body.sessionId,
            lang: body.lang,
            text: body.text,
            intent: body.intent,
            service: body.service,
            preferredDate: body.preferredDate,
            preferredPeriod: body.preferredPeriod,
            requestCode: body.requestCode,
            enquiryId: body.enquiryId,
            visitId: body.visitId,
            consent: body.consent
          },
          { now }
        );
        return jsonResponse(200, result);
      }

      if (pathname === "/clinic/sim/turn") {
        if (!demoMode) return jsonResponse(404, { ok: false, error: "NOT_FOUND" });
        if (method !== "POST") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        authenticateStaff(request, secrets);
        const { parsed: body } = await readBoundedJson(request);
        const result = store.processTurn(
          {
            source: "SIM",
            channel: "WA",
            requestId: body.requestId,
            pass: body.pass,
            sessionId: body.sessionId,
            lang: body.lang,
            text: body.text,
            intent: body.intent,
            service: body.service,
            preferredDate: body.preferredDate,
            preferredPeriod: body.preferredPeriod,
            requestCode: body.requestCode,
            enquiryId: body.enquiryId,
            visitId: body.visitId,
            consent: body.consent
          },
          { now }
        );
        return jsonResponse(200, result);
      }

      if (pathname === "/clinic/command") {
        if (method !== "POST") return jsonResponse(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
        const staff = authenticateStaff(request, secrets);
        const { parsed: body } = await readBoundedJson(request);
        const result = store.executeStaffCommand(
          {
            ...body,
            role: staff.role,
            staffId: body.staffId ? `${staff.role}:${String(body.staffId).slice(0, 24)}` : staff.role
          },
          { now }
        );
        if (body.action === "setMode" || body.action === "withdraw") {
          publicCache.clear();
        }
        return jsonResponse(200, result);
      }

      return jsonResponse(404, isV2Route ? { error: "NOT_FOUND", traceId } : { ok: false, error: "NOT_FOUND" });
    } catch (err) {
      if (err instanceof ClinicError) {
        metrics.recordUnauthReject(err.code, now);
        if (isV2Route) {
          const shortCode = err.status === 413 ? "TOO_LARGE"
            : err.status === 415 ? "JSON_REQUIRED"
              : err.status === 429 ? "THROTTLED"
                : err.status === 401 ? "UNAUTHORIZED"
                  : err.status === 403 ? "FORBIDDEN"
                    : err.status === 409 ? "CONFLICT"
                      : err.status === 503 ? "UNAVAILABLE"
                        : "BAD_INPUT";
          return jsonResponse(err.status, { error: shortCode, traceId });
        }
        return jsonResponse(err.status, { ok: false, error: err.code, message: err.message });
      }
      // Record HTTP 5xx in metrics if possible without crashing error response
      try {
        const s = getStore();
        const elapsed = monoStart > 0 && typeof performance !== "undefined" ? performance.now() - monoStart : 0;
        s.sql.transactionSync(() => {
          metrics.recordOutcome(s.sql, {
            traceId,
            stage: "router",
            outcomeMetric: "http_5xx",
            label: "INTERNAL",
            elapsedMs: elapsed,
            isFailure: true,
            reason: "INTERNAL_ERROR",
            now
          });
        });
      } catch {
        // ignore telemetry errors on 500 path
      }
      return jsonResponse(500, isV2Route ? { error: "UNAVAILABLE", traceId } : { ok: false, error: "INTERNAL_ERROR", message: "Clinic operation failed" });
    }
  };
}
