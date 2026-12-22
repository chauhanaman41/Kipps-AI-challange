import { OWNED_CONTACT_FIELDS, PINNED_KIPPS_BASE_URL } from "./config.mjs";
import { ClinicError } from "../store.mjs";

const REQUEST_TIMEOUT_MS = 5000;

const EXPECTED_CUSTOM_FIELD_TYPES = Object.freeze({
  ri_ref: "text",
  ri_service: "text",
  ri_stage: "text",
  ri_visit_ist: "text",
  ri_followup: "text"
});

function safeFetchOpts({ method = "GET", apiKey, orgId = "", body = undefined, timeoutMs = REQUEST_TIMEOUT_MS }) {
  const headers = {
    Authorization: `Api-Key ${apiKey}`,
    Accept: "application/json"
  };
  if (orgId) headers["X-Organization-ID"] = orgId;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs)
  };
}

function assertPinnedUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new ClinicError(400, "INVALID_PROVIDER_URL", "Invalid provider URL");
  }
  if (u.origin !== PINNED_KIPPS_BASE_URL || u.protocol !== "https:") {
    throw new ClinicError(403, "UNAPPROVED_PROVIDER_HOST", "Blocked unapproved provider destination");
  }
  return u;
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const num = Number(headerVal);
  if (Number.isFinite(num) && num >= 0) return Math.min(3600000, Math.round(num * 1000));
  const dt = Date.parse(headerVal);
  if (Number.isFinite(dt)) return Math.min(3600000, Math.max(0, dt - Date.now()));
  return null;
}

/**
 * Strip any accidental forbidden keys before projecting to Kipps Contacts.
 * Only allows opaque references and synthetic status categories.
 */
export function buildContactProjection({ ref, service = "", stage, visitIst = "", followup = "NONE" }) {
  const cleanRef = String(ref ?? "").trim();
  const cleanStage = String(stage ?? "").trim().toUpperCase();
  const cleanService = String(service ?? "").trim().toUpperCase();
  const cleanVisit = String(visitIst ?? "").trim();
  const cleanFollowup = String(followup ?? "NONE").trim().toUpperCase();

  if (!/^[A-Z0-9-]{3,40}$/.test(cleanRef)) {
    throw new ClinicError(400, "INVALID_CONTACT_REF", "ri_ref must be an opaque alphanumeric reference");
  }
  if (!["ENQUIRED", "BOOKED", "CANCELLED", "MOVED", "NO_SHOW", "COMPLETE", "REVIEW"].includes(cleanStage)) {
    throw new ClinicError(400, "INVALID_CONTACT_STAGE", `Unsupported ri_stage: ${cleanStage}`);
  }
  if (cleanService && !["CONSULT", "TEST", "UNKNOWN"].includes(cleanService)) {
    throw new ClinicError(400, "INVALID_CONTACT_SERVICE", `Unsupported ri_service: ${cleanService}`);
  }

  return {
    ri_ref: cleanRef,
    ri_service: cleanService === "UNKNOWN" ? "" : cleanService,
    ri_stage: cleanStage,
    ri_visit_ist: cleanVisit.slice(0, 48),
    ri_followup: cleanFollowup.slice(0, 32)
  };
}

/**
 * Verify every owned custom field returned on read-back matches exactly.
 */
export function verifyContactReadback(actualRecord, expectedFields) {
  if (!actualRecord || typeof actualRecord !== "object") {
    return { ok: false, reason: "MISSING_READBACK_RECORD" };
  }
  const actualCustom = actualRecord.custom_fields && typeof actualRecord.custom_fields === "object"
    ? actualRecord.custom_fields
    : {};
  for (const key of OWNED_CONTACT_FIELDS) {
    if (String(actualCustom[key] ?? "") !== String(expectedFields[key] ?? "")) {
      return { ok: false, reason: `FIELD_MISMATCH:${key}` };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Create a Kipps Contacts API adapter with strict host pinning, zero URL/phone logging,
 * custom-field discovery, merge preservation, read-back verification, and conflict re-lookup.
 */
export function createKippsContactsClient({
  apiKey,
  orgId,
  baseUrl = PINNED_KIPPS_BASE_URL,
  fetchFn = globalThis.fetch
}) {
  assertPinnedUrl(baseUrl);

  async function requestJson(pathname, { method = "GET", body = undefined, acceptStatuses = [200] } = {}) {
    const targetUrl = `${baseUrl}${pathname}`;
    assertPinnedUrl(targetUrl);
    if (!apiKey) {
      return { ok: false, permanent: true, uncertain: false, status: 503, reason: "MISSING_API_KEY" };
    }
    let res;
    try {
      res = await fetchFn(targetUrl, safeFetchOpts({ method, apiKey, orgId, body }));
    } catch (err) {
      const isWrite = method !== "GET";
      return {
        ok: false,
        permanent: false,
        uncertain: isWrite,
        status: 0,
        reason: err?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR"
      };
    }

    const retryAfterMs = parseRetryAfterMs(res.headers?.get?.("retry-after"));
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (acceptStatuses.includes(res.status)) {
      return { ok: true, status: res.status, data, retryAfterMs };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, permanent: true, uncertain: false, status: res.status, reason: "AUTH_DENIED", retryAfterMs };
    }
    if (res.status === 402) {
      return { ok: false, permanent: true, uncertain: false, status: 402, reason: "PAYMENT_REQUIRED", retryAfterMs };
    }
    if (res.status === 404) {
      return { ok: false, notFound: true, permanent: false, uncertain: false, status: 404, reason: "NOT_FOUND", retryAfterMs };
    }
    if (res.status === 409) {
      return { ok: false, conflict: true, permanent: false, uncertain: false, status: 409, reason: "CONFLICT", data, retryAfterMs };
    }
    if (res.status === 429 || res.status >= 500) {
      return {
        ok: false,
        permanent: false,
        uncertain: method !== "GET" && res.status >= 500,
        status: res.status,
        reason: res.status === 429 ? "RATE_LIMITED" : `HTTP_${res.status}`,
        retryAfterMs
      };
    }
    return { ok: false, permanent: true, uncertain: false, status: res.status, reason: `HTTP_${res.status}`, retryAfterMs };
  }

  return {
    /**
     * Check selected organization entitlement and numeric balance (`GET /tenant/organizations/`).
     */
    async checkOrganization() {
      const res = await requestJson("/tenant/organizations/", { method: "GET", acceptStatuses: [200] });
      if (!res.ok) return res;
      if (!Array.isArray(res.data)) {
        return { ok: false, permanent: true, reason: "CONTRACT_DRIFT_ORGS" };
      }
      const matches = res.data.filter((o) => String(o?.id ?? "") === String(orgId));
      if (matches.length !== 1) {
        return { ok: false, permanent: true, reason: "ORG_MISMATCH_OR_AMBIGUOUS" };
      }
      const org = matches[0];
      const credits = Number(org.available_credits);
      if (!Number.isFinite(credits)) {
        return { ok: false, permanent: true, reason: "INVALID_CREDIT_BALANCE" };
      }
      return {
        ok: true,
        orgId: String(org.id),
        planName: String(org.plan_name ?? ""),
        availableCredits: credits,
        whatsappAllowed: String(org.whatsapp_integration_allowed ?? ""),
        whatsappAddon: String(org.whatsapp_addon ?? "")
      };
    },

    /**
     * Discover and validate required text custom fields (`GET /api/v1/contacts/custom-fields/`).
     */
    async verifyCustomFields() {
      const res = await requestJson("/api/v1/contacts/custom-fields/", { method: "GET", acceptStatuses: [200] });
      if (!res.ok) return res;
      if (!Array.isArray(res.data)) {
        return { ok: false, permanent: true, reason: "CONTRACT_DRIFT_CUSTOM_FIELDS" };
      }
      const byName = new Map();
      for (const f of res.data) {
        if (f && typeof f.name === "string") byName.set(f.name, String(f.type ?? ""));
      }
      const missing = [];
      const wrongType = [];
      for (const [field, expectedType] of Object.entries(EXPECTED_CUSTOM_FIELD_TYPES)) {
        if (!byName.has(field)) missing.push(field);
        else if (byName.get(field) !== expectedType) wrongType.push(`${field}:${byName.get(field)}`);
      }
      if (missing.length || wrongType.length) {
        return {
          ok: false,
          permanent: true,
          reason: missing.length ? `MISSING_FIELDS:${missing.join(",")}` : `WRONG_FIELD_TYPE:${wrongType.join(",")}`
        };
      }
      return { ok: true, fields: Object.keys(EXPECTED_CUSTOM_FIELD_TYPES) };
    },

    /**
     * Scoped lookup by E.164 phone number (`GET /api/v1/contacts/view-details/{phone_number}/`).
     * Encodes phone as a single path segment; never logs URL or phone.
     */
    async lookupByPhone(phoneE164) {
      const encoded = encodeURIComponent(String(phoneE164 ?? "").trim());
      if (!encoded) return { ok: false, permanent: true, reason: "EMPTY_PHONE" };
      const res = await requestJson(`/api/v1/contacts/view-details/${encoded}/`, {
        method: "GET",
        acceptStatuses: [200]
      });
      if (res.notFound) return { ok: true, found: false, contact: null };
      if (!res.ok) return res;
      if (!res.data || res.data.id === undefined || res.data.id === null) {
        return { ok: false, permanent: true, reason: "CONTRACT_DRIFT_VIEW_DETAILS" };
      }
      // Reject ambiguous array shapes or mismatched object
      if (Array.isArray(res.data)) {
        return { ok: false, permanent: true, reason: "AMBIGUOUS_CONTACT_MATCH" };
      }
      return {
        ok: true,
        found: true,
        contact: {
          id: String(res.data.id),
          source: String(res.data.source ?? ""),
          tags: Array.isArray(res.data.tags) ? res.data.tags : [],
          custom_fields: res.data.custom_fields && typeof res.data.custom_fields === "object" ? res.data.custom_fields : {}
        }
      };
    },

    /**
     * Retrieve single contact by provider ID (`GET /api/v1/contacts/contacts/{id}/`).
     */
    async getContactById(providerId) {
      const safeId = encodeURIComponent(String(providerId ?? "").trim());
      const res = await requestJson(`/api/v1/contacts/contacts/${safeId}/`, {
        method: "GET",
        acceptStatuses: [200]
      });
      if (!res.ok) return res;
      if (!res.data || res.data.id === undefined) {
        return { ok: false, permanent: true, reason: "CONTRACT_DRIFT_CONTACT_GET" };
      }
      return { ok: true, contact: res.data };
    },

    /**
     * Upsert owned Sahyog contact projection while preserving unrelated custom_fields,
     * handling create conflicts via re-lookup, never creating on timeout/auth errors,
     * and reading back to verify every owned field.
     */
    async upsertAndVerifyContact({ phoneE164, projection, existingProviderId = null }) {
      const owned = buildContactProjection(projection);
      const cfCheck = await this.verifyCustomFields();
      if (!cfCheck.ok) return cfCheck;

      // 1. Lookup existing record (by known providerId or exact E.164 phone)
      let target = null;
      if (existingProviderId) {
        const g = await this.getContactById(existingProviderId);
        if (g.ok) target = { ...g.contact, id: String(g.contact.id) };
        else if (!g.notFound) return g;
      }

      if (!target) {
        const l = await this.lookupByPhone(phoneE164);
        if (!l.ok) return l;
        if (l.found) target = l.contact;
      }

      // 2. Refuse to overwrite unrelated contact that already holds a different non-Sahyog reference
      if (target) {
        const existingRef = target.custom_fields?.ri_ref;
        if (existingRef && String(existingRef) !== owned.ri_ref) {
          return { ok: false, permanent: true, reason: "UNRELATED_CONTACT_REF_CONFLICT" };
        }
        const mergedCustom = { ...(target.custom_fields || {}), ...owned };
        const patchRes = await requestJson(`/api/v1/contacts/contacts/${encodeURIComponent(target.id)}/`, {
          method: "PATCH",
          body: { custom_fields: mergedCustom },
          acceptStatuses: [200]
        });
        if (!patchRes.ok) return patchRes;

        const readback = await this.getContactById(target.id);
        if (!readback.ok) {
          return { ok: false, uncertain: true, permanent: false, reason: `READBACK_FAILED:${readback.reason}`, providerId: target.id };
        }
        const verify = verifyContactReadback(readback.contact, owned);
        if (!verify.ok) {
          return { ok: false, permanent: true, reason: verify.reason, providerId: target.id };
        }
        return {
          ok: true,
          action: "PATCHED",
          providerId: String(readback.contact.id),
          customFields: readback.contact.custom_fields
        };
      }

      // 3. Create new WHATSAPP contact only after confirmed 404 absence
      const createRes = await requestJson("/api/v1/contacts/contacts/", {
        method: "POST",
        body: {
          phone_number: phoneE164,
          source: "WHATSAPP",
          custom_fields: owned
        },
        acceptStatuses: [200, 201]
      });

      if (createRes.conflict) {
        // Re-lookup on 409 conflict before deciding
        const relookup = await this.lookupByPhone(phoneE164);
        if (!relookup.ok) return relookup;
        if (!relookup.found) return { ok: false, permanent: false, uncertain: true, reason: "CONFLICT_WITHOUT_RECORD" };
        return this.upsertAndVerifyContact({
          phoneE164,
          projection: {
            ref: owned.ri_ref,
            service: owned.ri_service,
            stage: owned.ri_stage,
            visitIst: owned.ri_visit_ist,
            followup: owned.ri_followup
          },
          existingProviderId: relookup.contact.id
        });
      }

      if (!createRes.ok) {
        // Timeout/5xx on POST is uncertain; auth/4xx is permanent without blind creation retry
        return createRes;
      }

      let createdId = createRes.data?.id !== undefined && createRes.data?.id !== null
        ? String(createRes.data.id)
        : "";
      if (!createdId) {
        const afterCreate = await this.lookupByPhone(phoneE164);
        if (!afterCreate.ok || !afterCreate.found) {
          return { ok: false, uncertain: true, permanent: false, reason: "CREATED_ID_MISSING_AND_UNFOUND" };
        }
        createdId = afterCreate.contact.id;
      }

      const readback = await this.getContactById(createdId);
      if (!readback.ok) {
        return { ok: false, uncertain: true, permanent: false, reason: `READBACK_FAILED:${readback.reason}`, providerId: createdId };
      }
      const verify = verifyContactReadback(readback.contact, owned);
      if (!verify.ok) {
        return { ok: false, permanent: true, reason: verify.reason, providerId: createdId };
      }
      return {
        ok: true,
        action: "CREATED",
        providerId: String(readback.contact.id),
        customFields: readback.contact.custom_fields
      };
    }
  };
}
