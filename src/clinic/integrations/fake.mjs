import { buildContactProjection, verifyContactReadback } from "./contacts.mjs";

/**
 * Deterministic in-memory fake Kipps Contacts + Campaign + Inbox provider for local/CI verification.
 * Preserves unrelated custom_fields and supports fault injection without touching the network.
 */
export function createFakeKippsProvider({
  orgId = "00000000-0000-4000-8000-000000000001",
  credits = 994,
  customFields = null,
  faults = {},
  templateQuality = "GREEN",
  serviceWindowRemainingMs = 23 * 3600 * 1000,
  coveredZeroCost = true
} = {}) {
  const defaultFields = customFields || {
    ri_ref: "text",
    ri_service: "text",
    ri_stage: "text",
    ri_visit_ist: "text",
    ri_followup: "text"
  };

  let nextId = 100;
  const contactsById = new Map();
  const idByPhone = new Map();
  const inbox = [];
  const calls = [];
  const state = {
    credits,
    templateQuality,
    serviceWindowRemainingMs,
    coveredZeroCost,
    faults: { ...faults },
    campaignReady: true
  };

  return {
    simulated: true,
    inbox,
    calls,
    contactsById,
    state,

    seedContact({ phoneE164, customFields: extraFields = {}, source = "WHATSAPP" }) {
      const id = String(++nextId);
      const rec = {
        id,
        phone_number: phoneE164,
        source,
        tags: [],
        custom_fields: { ...extraFields }
      };
      contactsById.set(id, rec);
      idByPhone.set(phoneE164, id);
      return rec;
    },

    contacts: {
      async checkOrganization() {
        calls.push({ op: "checkOrganization" });
        if (state.faults.unauthorized) return { ok: false, permanent: true, reason: "AUTH_DENIED" };
        if (state.faults.creditExhausted || state.credits <= 0) {
          return { ok: true, orgId, planName: "Free", availableCredits: 0, whatsappAllowed: "true", whatsappAddon: "false" };
        }
        return {
          ok: true,
          orgId,
          planName: "Free",
          availableCredits: state.credits,
          whatsappAllowed: "true",
          whatsappAddon: "true"
        };
      },

      async verifyCustomFields() {
        calls.push({ op: "verifyCustomFields" });
        if (state.faults.missingFields) {
          return { ok: false, permanent: true, reason: "MISSING_FIELDS:ri_stage" };
        }
        if (state.faults.drift) {
          return { ok: false, permanent: true, reason: "CONTRACT_DRIFT_CUSTOM_FIELDS" };
        }
        return { ok: true, fields: Object.keys(defaultFields) };
      },

      async upsertAndVerifyContact({ phoneE164, projection, existingProviderId = null }) {
        const owned = buildContactProjection(projection);
        calls.push({ op: "upsertAndVerifyContact", stage: owned.ri_stage, ref: owned.ri_ref });

        if (state.faults.unauthorized) {
          return { ok: false, permanent: true, uncertain: false, status: 401, reason: "AUTH_DENIED" };
        }
        if (state.faults.missingFields) {
          return { ok: false, permanent: true, uncertain: false, reason: "MISSING_FIELDS:ri_stage" };
        }
        if (state.faults.timeout) {
          return { ok: false, permanent: false, uncertain: true, status: 0, reason: "TIMEOUT" };
        }
        if (state.faults.conflictOnce) {
          state.faults.conflictOnce = false;
          if (!idByPhone.has(phoneE164)) {
            const id = String(++nextId);
            contactsById.set(id, { id, phone_number: phoneE164, source: "WHATSAPP", tags: [], custom_fields: { ...owned } });
            idByPhone.set(phoneE164, id);
          }
          // Re-lookup on conflict resolves cleanly to existing record
        }

        const existingId = (existingProviderId && contactsById.has(String(existingProviderId)))
          ? String(existingProviderId)
          : idByPhone.get(phoneE164) || null;

        if (existingId) {
          const rec = contactsById.get(existingId);
          if (rec.custom_fields?.ri_ref && String(rec.custom_fields.ri_ref) !== owned.ri_ref) {
            return { ok: false, permanent: true, reason: "UNRELATED_CONTACT_REF_CONFLICT" };
          }
          rec.custom_fields = { ...rec.custom_fields, ...owned };
          const verify = verifyContactReadback(rec, owned);
          if (!verify.ok) return { ok: false, permanent: true, reason: verify.reason, providerId: rec.id };
          return { ok: true, action: "PATCHED", providerId: rec.id, customFields: { ...rec.custom_fields } };
        }

        const id = String(++nextId);
        const rec = {
          id,
          phone_number: phoneE164,
          source: "WHATSAPP",
          tags: [],
          custom_fields: { ...owned }
        };
        contactsById.set(id, rec);
        idByPhone.set(phoneE164, id);
        return { ok: true, action: "CREATED", providerId: id, customFields: { ...rec.custom_fields } };
      }
    },

    campaign: {
      async triggerReminder({ phoneE164, ref, visitIst, templateId, templateLang, correlationId }) {
        calls.push({ op: "triggerReminder", ref, templateId, correlationId });
        if (state.faults.unauthorized) {
          return { ok: false, permanent: true, uncertain: false, status: 401, state: "FAILED", reason: "AUTH_DENIED" };
        }
        if (state.faults.timeout) {
          return { ok: false, permanent: false, uncertain: true, status: 0, state: "UNKNOWN", reason: "DISPATCH_TIMEOUT" };
        }
        if (state.faults.crashAfterAccept) {
          // Record message as accepted in provider inbox, then simulate crash before response returned
          inbox.push({
            id: `SIMMSG-${inbox.length + 1}`,
            correlationId,
            recipientRef: ref,
            templateId,
            templateLang,
            body: `Sahyog demo reminder for ${ref} at ${visitIst} IST. Reply CHANGE to reschedule or STOP to opt out.`,
            state: "ACCEPTED",
            simulated: true
          });
          throw new Error("Simulated worker crash after provider acceptance");
        }
        const msgId = `SIMMSG-${inbox.length + 1}`;
        inbox.push({
          id: msgId,
          correlationId,
          recipientRef: ref,
          templateId,
          templateLang,
          body: `Sahyog demo reminder for ${ref} at ${visitIst} IST. Reply CHANGE to reschedule or STOP to opt out.`,
          state: "ACCEPTED",
          simulated: true
        });
        return { ok: true, status: 200, state: "ACCEPTED", providerRef: msgId };
      },

      getEntitlementSnapshot() {
        return {
          coveredZeroCost: state.coveredZeroCost,
          availableCredits: state.credits,
          templateQuality: state.templateQuality,
          serviceWindowRemainingMs: state.serviceWindowRemainingMs,
          campaignReady: state.campaignReady
        };
      }
    }
  };
}
