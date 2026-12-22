import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadIntegrationConfig, OWNED_CONTACT_FIELDS } from "../src/clinic/integrations/config.mjs";
import { buildContactProjection, createKippsContactsClient } from "../src/clinic/integrations/contacts.mjs";

test("clinic-contacts: config fails closed on unknown flags, unapproved base URL, and missing secrets", () => {
  assert.throws(() => loadIntegrationConfig({ UNKNOWN_FLAG: "1" }, {}), { code: "UNKNOWN_INTEGRATION_FLAG" });
  assert.throws(() => loadIntegrationConfig({ PINNED_BASE_URL: "https://evil.example" }, {}), { code: "UNAPPROVED_PROVIDER_HOST" });

  const cfg = loadIntegrationConfig({ CONTACT_SYNC: "1", FOLLOWUP_SEND: "1" }, {});
  assert.equal(cfg.contactSyncEnabled, false);
  assert.equal(cfg.followupSendEnabled, false);
  assert.equal(cfg.maxLiveSends, 1);
});

test("clinic-contacts: contract fixture matches pinned OpenAPI paths and owned custom field rules", () => {
  const contract = JSON.parse(fs.readFileSync(path.resolve("fixtures/clinic/kipps-contract.json"), "utf8"));
  for (const reqPath of [
    "/tenant/organizations/",
    "/api/v1/contacts/custom-fields/",
    "/api/v1/contacts/view-details/{phone_number}/",
    "/api/v1/contacts/contacts/",
    "/api/v1/contacts/contacts/{id}/"
  ]) {
    assert.ok(contract.paths[reqPath], `Missing OpenAPI path ${reqPath}`);
  }
  assert.deepEqual(OWNED_CONTACT_FIELDS, ["ri_ref", "ri_service", "ri_stage", "ri_visit_ist", "ri_followup"]);

  assert.throws(() => buildContactProjection({ ref: "bad ref with spaces", stage: "ENQUIRED" }), { code: "INVALID_CONTACT_REF" });
  assert.throws(() => buildContactProjection({ ref: "DEMO-R1", stage: "DIAGNOSED" }), { code: "INVALID_CONTACT_STAGE" });
});

test("clinic-contacts: create, lookup, preserve unrelated custom_fields, conflict re-lookup, readback, and refuse on auth/timeout", async () => {
  const store = new Map();
  let nextId = 500;
  let forceMode = "ok";
  const recorded = [];

  const mockFetch = async (url, init = {}) => {
    const u = new URL(url);
    recorded.push({ method: init.method || "GET", pathname: u.pathname });
    assert.equal(u.origin, "https://backend.kipps.ai");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Api-Key test-key-123");

    if (forceMode === "timeout") {
      const e = new Error("timed out");
      e.name = "TimeoutError";
      throw e;
    }
    if (forceMode === "401") return new Response("{}", { status: 401 });

    if (u.pathname === "/tenant/organizations/") {
      return new Response(JSON.stringify([{ id: "org-1", available_credits: "994", plan_name: "Free", whatsapp_integration_allowed: "true", whatsapp_addon: "true" }]), { status: 200 });
    }
    if (u.pathname === "/api/v1/contacts/custom-fields/") {
      return new Response(JSON.stringify(
        forceMode === "missingField"
          ? [{ id: "1", name: "ri_ref", type: "text" }]
          : OWNED_CONTACT_FIELDS.map((name, i) => ({ id: String(i), name, type: "text" }))
      ), { status: 200 });
    }
    if (u.pathname.startsWith("/api/v1/contacts/view-details/")) {
      const phone = decodeURIComponent(u.pathname.split("/").slice(5, -1).join("/"));
      const found = [...store.values()].find((c) => c.phone_number === phone);
      return found ? new Response(JSON.stringify(found), { status: 200 }) : new Response("{}", { status: 404 });
    }
    if (u.pathname === "/api/v1/contacts/contacts/" && init.method === "POST") {
      const body = JSON.parse(init.body);
      if (forceMode === "conflictOnce") {
        forceMode = "ok";
        const id = String(++nextId);
        store.set(id, { id, phone_number: body.phone_number, source: "WHATSAPP", custom_fields: { ...body.custom_fields, unrelated_crm_note: "KEEP_ME" } });
        return new Response("{}", { status: 409 });
      }
      const id = String(++nextId);
      const rec = { id, phone_number: body.phone_number, source: body.source, custom_fields: { ...body.custom_fields } };
      store.set(id, rec);
      return new Response(JSON.stringify(rec), { status: 201 });
    }
    const idMatch = /^\/api\/v1\/contacts\/contacts\/([^/]+)\/$/.exec(u.pathname);
    if (idMatch) {
      const id = decodeURIComponent(idMatch[1]);
      const rec = store.get(id);
      if (!rec) return new Response("{}", { status: 404 });
      if (init.method === "GET") return new Response(JSON.stringify(rec), { status: 200 });
      if (init.method === "PATCH") {
        const body = JSON.parse(init.body);
        rec.custom_fields = { ...body.custom_fields };
        return new Response(JSON.stringify(rec), { status: 200 });
      }
    }
    return new Response("{}", { status: 404 });
  };

  const client = createKippsContactsClient({ apiKey: "test-key-123", orgId: "org-1", fetchFn: mockFetch });
  const org = await client.checkOrganization();
  assert.equal(org.ok, true);
  assert.equal(org.availableCredits, 994);

  // Create new contact on confirmed 404
  const c1 = await client.upsertAndVerifyContact({
    phoneE164: "+919000000111",
    projection: { ref: "DEMO-R1", service: "CONSULT", stage: "ENQUIRED", visitIst: "", followup: "NONE" }
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.action, "CREATED");

  // Preserve unrelated custom field on PATCH
  store.get(c1.providerId).custom_fields.unrelated_crm_note = "DO_NOT_WIPE";
  const c2 = await client.upsertAndVerifyContact({
    phoneE164: "+919000000111",
    existingProviderId: c1.providerId,
    projection: { ref: "DEMO-R1", service: "CONSULT", stage: "BOOKED", visitIst: "23 Dec 2026, 9:30 AM IST", followup: "NONE" }
  });
  assert.equal(c2.ok, true);
  assert.equal(c2.action, "PATCHED");
  assert.equal(store.get(c1.providerId).custom_fields.unrelated_crm_note, "DO_NOT_WIPE");

  // Refuse overwriting an unrelated contact ref
  const badRef = await client.upsertAndVerifyContact({
    phoneE164: "+919000000111",
    existingProviderId: c1.providerId,
    projection: { ref: "OTHER-999", service: "CONSULT", stage: "BOOKED" }
  });
  assert.equal(badRef.ok, false);
  assert.equal(badRef.reason, "UNRELATED_CONTACT_REF_CONFLICT");

  // Conflict 409 re-lookup path
  forceMode = "conflictOnce";
  const cConf = await client.upsertAndVerifyContact({
    phoneE164: "+919000000222",
    projection: { ref: "DEMO-C2", service: "TEST", stage: "ENQUIRED" }
  });
  assert.equal(cConf.ok, true);
  assert.equal(cConf.action, "PATCHED");

  // Missing custom field fails closed
  forceMode = "missingField";
  const miss = await client.upsertAndVerifyContact({
    phoneE164: "+919000000333",
    projection: { ref: "DEMO-M3", service: "TEST", stage: "ENQUIRED" }
  });
  assert.equal(miss.ok, false);
  assert.match(miss.reason, /MISSING_FIELDS/);

  // Auth 401 never creates
  const countBefore = store.size;
  forceMode = "401";
  const unauth = await client.upsertAndVerifyContact({
    phoneE164: "+919000000444",
    projection: { ref: "DEMO-U4", service: "TEST", stage: "ENQUIRED" }
  });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.permanent, true);
  assert.equal(store.size, countBefore);

  // Timeout never creates blindly
  forceMode = "timeout";
  const to = await client.upsertAndVerifyContact({
    phoneE164: "+919000000555",
    projection: { ref: "DEMO-T5", service: "TEST", stage: "ENQUIRED" }
  });
  assert.equal(to.ok, false);
  assert.equal(store.size, countBefore);
});
