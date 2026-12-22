import { ClinicError } from "../store.mjs";

export const PINNED_KIPPS_BASE_URL = "https://backend.kipps.ai";

const ALLOWED_FLAG_KEYS = new Set([
  "CONTACT_SYNC",
  "FOLLOWUP_SEND",
  "DEMO_ACCELERATED",
  "LIVE_UNTIL_UTC",
  "MAX_LIVE_SENDS",
  "KIPPS_ORG_ID",
  "KIPPS_AGENT_ID",
  "KIPPS_TEMPLATE_ID",
  "KIPPS_TEMPLATE_LANG",
  "KIPPS_TRIGGER_PHONE_FIELD",
  "PINNED_BASE_URL"
]);

const OWNED_CONTACT_FIELDS = Object.freeze([
  "ri_ref",
  "ri_service",
  "ri_stage",
  "ri_visit_ist",
  "ri_followup"
]);

export { OWNED_CONTACT_FIELDS };

function isTruthyFlag(val) {
  const s = String(val ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

/**
 * Validate disabled-by-default integration flags and secrets.
 * Rejects unknown flag keys and disables capabilities cleanly when secrets are missing.
 */
export function loadIntegrationConfig(rawFlags = {}, rawSecrets = {}) {
  for (const k of Object.keys(rawFlags || {})) {
    if (!ALLOWED_FLAG_KEYS.has(k)) {
      throw new ClinicError(400, "UNKNOWN_INTEGRATION_FLAG", `Unknown integration flag: ${k}`);
    }
  }

  const baseUrl = String(rawFlags.PINNED_BASE_URL || PINNED_KIPPS_BASE_URL).trim().replace(/\/+$/, "");
  if (baseUrl !== PINNED_KIPPS_BASE_URL) {
    throw new ClinicError(403, "UNAPPROVED_PROVIDER_HOST", "Provider base URL must equal https://backend.kipps.ai");
  }

  const developerKey = String(rawSecrets.kippsDeveloperKey ?? "").trim();
  const triggerUrl = String(rawSecrets.kippsTriggerUrl ?? "").trim();
  const testRecipient = String(rawSecrets.clinicTestRecipient ?? "").trim();
  const identitySecret = String(rawSecrets.identitySecret ?? "").trim();

  const maxRaw = rawFlags.MAX_LIVE_SENDS;
  const maxLiveSends = maxRaw === undefined || maxRaw === ""
    ? 1
    : Number.isInteger(Number(maxRaw)) && Number(maxRaw) >= 0 && Number(maxRaw) <= 10
      ? Number(maxRaw)
      : 0;

  const liveUntilRaw = String(rawFlags.LIVE_UNTIL_UTC ?? "").trim();
  const liveUntilMs = liveUntilRaw ? Date.parse(liveUntilRaw) : 0;

  const contactSyncFlag = isTruthyFlag(rawFlags.CONTACT_SYNC);
  const followupSendFlag = isTruthyFlag(rawFlags.FOLLOWUP_SEND);
  const demoAccelerated = isTruthyFlag(rawFlags.DEMO_ACCELERATED);

  const orgId = String(rawFlags.KIPPS_ORG_ID ?? "").trim();
  const agentId = String(rawFlags.KIPPS_AGENT_ID ?? "").trim();
  const templateId = String(rawFlags.KIPPS_TEMPLATE_ID ?? "").trim();
  const templateLang = String(rawFlags.KIPPS_TEMPLATE_LANG ?? "en").trim().toLowerCase();
  const triggerPhoneField = String(rawFlags.KIPPS_TRIGGER_PHONE_FIELD ?? "phone_number").trim();

  const hasValidTriggerUrl = triggerUrl
    ? /^https:\/\/backend\.kipps\.ai\/campaign\/webhook\/[A-Za-z0-9-]+(?:\/[A-Za-z0-9-]+)?\/inbound\/$/.test(triggerUrl)
    : false;

  const contactSyncReady = Boolean(contactSyncFlag && developerKey && orgId);
  const followupSendReady = Boolean(
    followupSendFlag &&
    hasValidTriggerUrl &&
    testRecipient &&
    identitySecret.length >= 32 &&
    templateId &&
    maxLiveSends > 0 &&
    Number.isFinite(liveUntilMs) &&
    liveUntilMs > 0
  );

  return {
    baseUrl,
    orgId,
    agentId,
    templateId,
    templateLang: ["en", "hi", "te"].includes(templateLang) ? templateLang : "en",
    triggerPhoneField: /^[a-z_][a-z0-9_]{0,39}$/i.test(triggerPhoneField) ? triggerPhoneField : "phone_number",
    contactSyncRequested: contactSyncFlag,
    contactSyncEnabled: contactSyncReady,
    followupSendRequested: followupSendFlag,
    followupSendEnabled: followupSendReady,
    demoAccelerated,
    liveUntilUtc: liveUntilRaw || "",
    liveUntilMs: Number.isFinite(liveUntilMs) ? liveUntilMs : 0,
    maxLiveSends,
    hasDeveloperKey: Boolean(developerKey),
    hasTriggerUrl: hasValidTriggerUrl,
    hasTestRecipient: Boolean(testRecipient),
    hasIdentitySecret: identitySecret.length >= 32
  };
}
