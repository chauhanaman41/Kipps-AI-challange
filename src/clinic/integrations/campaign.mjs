import { PINNED_KIPPS_BASE_URL } from "./config.mjs";
import { ClinicError } from "../store.mjs";

const REQUEST_TIMEOUT_MS = 5000;

export const DELIVERY_STATE_RANK = Object.freeze({
  UNKNOWN: 0,
  ACCEPTED: 1,
  SENT: 2,
  DELIVERED: 3,
  READ: 4,
  FAILED: 1
});

/**
 * Compute monotonic delivery state so late/duplicate events never downgrade stronger proof.
 */
export function resolveMonotonicDeliveryState(currentState, incomingState) {
  const cur = String(currentState || "UNKNOWN").toUpperCase();
  const next = String(incomingState || "UNKNOWN").toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(DELIVERY_STATE_RANK, next)) {
    return cur;
  }
  if (cur === "READ") return "READ";
  if (cur === "DELIVERED" && next !== "READ") return "DELIVERED";
  if (cur === "SENT" && (next === "ACCEPTED" || next === "UNKNOWN" || next === "FAILED")) return "SENT";
  if (cur === "FAILED" && (next === "UNKNOWN" || next === "ACCEPTED")) return "FAILED";
  return DELIVERY_STATE_RANK[next] >= DELIVERY_STATE_RANK[cur] ? next : cur;
}

function assertTriggerUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new ClinicError(400, "INVALID_TRIGGER_URL", "Invalid campaign trigger URL");
  }
  if (
    u.origin !== PINNED_KIPPS_BASE_URL ||
    u.protocol !== "https:" ||
    !/^\/campaign\/webhook\/[A-Za-z0-9-]+(?:\/[A-Za-z0-9-]+)?\/inbound\/$/.test(u.pathname)
  ) {
    throw new ClinicError(403, "UNAPPROVED_TRIGGER_URL", "Trigger URL must match documented Kipps webhook path");
  }
  return u;
}

/**
 * Create a Kipps Workflow Campaign trigger adapter.
 * Never constructs URLs from guesses, enforces 5s timeout, no redirects, and classifies uncertainty cleanly.
 */
export function createKippsCampaignClient({
  triggerUrl,
  apiKey = "",
  orgId = "",
  phoneField = "phone_number",
  fetchFn = globalThis.fetch
}) {
  return {
    async triggerReminder({ phoneE164, ref, visitIst, templateId, templateLang, correlationId }) {
      let url;
      try {
        url = assertTriggerUrl(triggerUrl);
      } catch (err) {
        return { ok: false, permanent: true, uncertain: false, reason: err.code || "INVALID_TRIGGER_URL" };
      }

      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json"
      };
      if (apiKey) headers.Authorization = `Api-Key ${apiKey}`;
      if (orgId) headers["X-Organization-ID"] = orgId;

      const payload = {
        [phoneField]: phoneE164,
        ri_ref: String(ref),
        ri_visit_ist: String(visitIst),
        template_id: String(templateId),
        template_lang: String(templateLang || "en"),
        correlation_id: String(correlationId)
      };

      let res;
      try {
        res = await fetchFn(url.toString(), {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
      } catch (err) {
        // Post-dispatch network failure or timeout is UNCERTAIN — never blindly re-send!
        return {
          ok: false,
          permanent: false,
          uncertain: true,
          status: 0,
          state: "UNKNOWN",
          reason: err?.name === "TimeoutError" ? "DISPATCH_TIMEOUT" : "DISPATCH_NETWORK_ERROR"
        };
      }

      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (res.status >= 200 && res.status < 300) {
        return {
          ok: true,
          status: res.status,
          state: "ACCEPTED",
          providerRef: String(data?.id ?? data?.uuid ?? correlationId)
        };
      }
      if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 400 || res.status === 404) {
        return {
          ok: false,
          permanent: true,
          uncertain: false,
          status: res.status,
          state: "FAILED",
          reason: res.status === 402 ? "PAYMENT_REQUIRED" : `HTTP_${res.status}`
        };
      }
      return {
        ok: false,
        permanent: false,
        uncertain: res.status >= 500,
        status: res.status,
        state: res.status >= 500 ? "UNKNOWN" : "FAILED",
        reason: res.status === 429 ? "RATE_LIMITED" : `HTTP_${res.status}`
      };
    },

    async getCampaignStatus(campaignUuid) {
      if (!/^[A-Za-z0-9-]+$/.test(String(campaignUuid ?? ""))) {
        return { ok: false, permanent: true, reason: "INVALID_CAMPAIGN_UUID" };
      }
      const headers = { Accept: "application/json" };
      if (apiKey) headers.Authorization = `Api-Key ${apiKey}`;
      if (orgId) headers["X-Organization-ID"] = orgId;
      try {
        const res = await fetchFn(`${PINNED_KIPPS_BASE_URL}/campaign/whatsapp-status/${encodeURIComponent(campaignUuid)}/`, {
          method: "GET",
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
        if (!res.ok) return { ok: false, status: res.status, reason: `HTTP_${res.status}` };
        const data = await res.json();
        return { ok: true, items: Array.isArray(data) ? data : [] };
      } catch (err) {
        return { ok: false, reason: err?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK_ERROR" };
      }
    }
  };
}
