import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { computeHmacSha256Hex } from "../src/clinic/identity.mjs";
import { loadIntegrationConfig } from "../src/clinic/integrations/config.mjs";
import { drainIntegrationJobs, recordDeliveryEvent } from "../src/clinic/integrations/dispatcher.mjs";
import { createFakeKippsProvider } from "../src/clinic/integrations/fake.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";

const SECRETS = {
  signingSecret: "dsp-signing-secret-0123456789abcdef",
  receptionKey: "dsp-reception-key-0123456789abcdef",
  supervisorKey: "dsp-supervisor-key-0123456789abcdef",
  webhookSecret: "dsp-webhook-secret-0123456789abcdef",
  identitySecret: "dsp-identity-secret-0123456789abcdef0123456789abcdef",
  clinicTestRecipient: "+919000000101"
};

function makeThreeStepHarness({ flags = {}, faults = {}, coveredZeroCost = true, serviceWindowRemainingMs = 23 * 3600 * 1000 } = {}) {
  let simNow = Date.parse("2026-12-22T04:30:00Z"); // 10:00 AM IST
  let seq = 0;
  const db = openClinicDatabase(":memory:");
  const store = new ClinicStoreCore({
    sql: db.sql,
    secret: SECRETS.signingSecret,
    nowFn: () => simNow,
    idFn: (p) => `${p}-${String(++seq).padStart(6, "0")}`,
    codeFn: () => "554433"
  });
  store.getHealth({ now: simNow });
  db.sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");

  const config = loadIntegrationConfig({
    CONTACT_SYNC: "1",
    FOLLOWUP_SEND: "1",
    DEMO_ACCELERATED: "1",
    LIVE_UNTIL_UTC: "2026-12-23T00:00:00Z",
    MAX_LIVE_SENDS: "1",
    KIPPS_ORG_ID: "00000000-0000-4000-8000-000000000001",
    KIPPS_TEMPLATE_ID: "sahyog_demo_reminder",
    KIPPS_TEMPLATE_LANG: "en",
    ...flags
  }, SECRETS);

  const provider = createFakeKippsProvider({ faults, coveredZeroCost, serviceWindowRemainingMs });
  const handle = createClinicHandler({
    getStore: () => store,
    secrets: SECRETS,
    demoMode: true,
    demoHooks: { getNow: () => simNow, setNow: (ms) => { simNow = ms; return simNow; } },
    publicCache: createPublicCache(),
    ragIndex: createPublicRagIndex(),
    metrics: new ClinicMetrics(),
    integrationConfig: config,
    integrationProvider: provider,
    integrationSecrets: { identitySecret: SECRETS.identitySecret, clinicTestRecipient: SECRETS.clinicTestRecipient }
  });

  async function sendTurn(text, msgId, pass = "") {
    const bodyObj = pass ? { text, pass } : { text };
    const raw = JSON.stringify(bodyObj);
    const sig = "sha256=" + (await computeHmacSha256Hex(SECRETS.webhookSecret, raw));
    const res = await handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:8788",
        "Content-Type": "application/json",
        "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
        "X-Clinic-Provider-Sender": SECRETS.clinicTestRecipient,
        "X-Clinic-Provider-Tenant": "sahyog-demo",
        "X-Clinic-Provider-Number-Id": "wa-num-1",
        "X-Clinic-Provider-Message-Id": msgId,
        "X-Clinic-Provider-Timestamp": String(simNow),
        "X-Clinic-Provider-Signature": sig
      },
      body: raw
    }));
    return { status: res.status, json: await res.json() };
  }

  return {
    sql: db.sql,
    store,
    config,
    provider,
    handle,
    sendTurn,
    getNow: () => simNow,
    setNow: (ms) => { simNow = ms; },
    drain: () => drainIntegrationJobs(db.sql, {
      config,
      provider,
      recipientPhone: SECRETS.clinicTestRecipient,
      identitySecret: SECRETS.identitySecret,
      tenant: "sahyog-demo",
      numberId: "wa-num-1",
      now: simNow,
      simulated: true
    }),
    close: () => db.close()
  };
}

test("clinic-dispatch: automated three-step fixture (SAVE -> ACTION -> FOLLOW-UP) with duplicate tick & delivery event safety", async () => {
  const h = makeThreeStepHarness();
  try {
    // T0: Request consultation -> saved enquiry + ENQUIRED contact job
    const r1 = await h.sendTurn("I need a consultation on 2026-12-23 morning", "ts-1");
    assert.equal(r1.status, 200);
    assert.ok(r1.json.reply.includes("23 Dec 2026"));

    await h.drain();
    assert.equal(h.provider.contactsById.size, 1);
    const contact0 = [...h.provider.contactsById.values()][0];
    assert.equal(contact0.custom_fields.ri_stage, "ENQUIRED");

    // Grant WA REMINDER permission & issue verified session pass before confirming slot hold/booking
    const prof = h.sql.exec("SELECT alias FROM clinic_profile LIMIT 1").one();
    h.sql.exec(
      "INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source) VALUES (?, 'WA', 'REMINDER', 1, ?, ?, NULL, 'WA')",
      prof.alias, h.getNow(), h.getNow() + 86400000
    );
    const sess = h.store.issueSession({ alias: prof.alias, preferredLang: "en", requestId: "ts-sess" }, h.getNow());

    // Select 2nd slot & confirm with exact BOOK code
    const hold = await h.sendTurn("2", "ts-2", sess.pass);
    const bookCode = /\bBOOK\s+(\d{6})\b/.exec(hold.json.reply)?.[1];
    assert.ok(bookCode);
    const booked = await h.sendTurn(`BOOK ${bookCode}`, "ts-3");
    assert.ok(booked.json.reply.includes("Confirmed"));

    // Duplicate confirmation creates zero extra visits
    await h.sendTurn(`BOOK ${bookCode}`, "ts-4");
    assert.equal(h.sql.exec("SELECT COUNT(*) AS n FROM visit WHERE status = 'BOOKED'").one().n, 1);

    await h.drain();
    assert.equal(contact0.custom_fields.ri_stage, "BOOKED");

    // Advance injected clock past DEMO_REMINDER (+2m) and run tick + drain TWICE
    h.setNow(h.getNow() + 180000);
    h.store.tick(h.getNow(), { demoAccelerated: true });
    await h.drain();
    h.store.tick(h.getNow(), { demoAccelerated: true });
    await h.drain();

    // Exactly ONE message sent despite repeated ticks!
    assert.equal(h.provider.inbox.length, 1);
    assert.equal(h.sql.exec("SELECT COUNT(*) AS n FROM demo_inbox").one().n, 1);

    // Record DELIVERED event twice -> deduplicated, monotonic state preserved even if late ACCEPTED arrives
    const fJob = h.sql.exec("SELECT id FROM integration_job WHERE kind = 'FOLLOWUP_SEND'").one();
    const ev1 = await recordDeliveryEvent(h.sql, { jobId: fJob.id, providerEventId: "pev-1", state: "DELIVERED", now: h.getNow() });
    const evDup = await recordDeliveryEvent(h.sql, { jobId: fJob.id, providerEventId: "pev-1", state: "DELIVERED", now: h.getNow() });
    const evLate = await recordDeliveryEvent(h.sql, { jobId: fJob.id, providerEventId: "pev-2", state: "ACCEPTED", now: h.getNow() });
    assert.equal(ev1.state, "DELIVERED");
    assert.equal(evDup.duplicate, true);
    assert.equal(evLate.state, "DELIVERED");

    await h.drain();
    assert.equal(contact0.custom_fields.ri_followup, "DELIVERED");
  } finally {
    h.close();
  }
});

test("clinic-dispatch: negative gates (consent withdrawn, HUMAN lock, billing disabled, closed window, crash after accept)", async () => {
  // 1. Consent withdrawn -> 0 sends
  const h1 = makeThreeStepHarness();
  try {
    await h1.sendTurn("I need a consultation on 2026-12-23 morning", "n1-1");
    const p1 = h1.sql.exec("SELECT alias FROM clinic_profile LIMIT 1").one();
    const s1 = h1.store.issueSession({ alias: p1.alias, preferredLang: "en", requestId: "n1-s" }, h1.getNow());
    const hold = await h1.sendTurn("1", "n1-2", s1.pass);
    const code = /\bBOOK\s+(\d{6})\b/.exec(hold.json.reply)[1];
    await h1.sendTurn(`BOOK ${code}`, "n1-3");
    await h1.drain();
    h1.setNow(h1.getNow() + 180000);
    await h1.drain();
    assert.equal(h1.provider.inbox.length, 0);
    assert.equal(h1.sql.exec("SELECT status FROM integration_job WHERE kind = 'FOLLOWUP_SEND'").one().status, "HELD");
  } finally {
    h1.close();
  }

  // 2. HUMAN lock -> 0 sends
  const h2 = makeThreeStepHarness();
  try {
    await h2.sendTurn("I need a consultation on 2026-12-23 morning", "n2-1");
    const prof = h2.sql.exec("SELECT alias FROM clinic_profile LIMIT 1").one();
    h2.sql.exec("INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source) VALUES (?, 'WA', 'REMINDER', 1, ?, ?, NULL, 'WA')", prof.alias, h2.getNow(), h2.getNow() + 86400000);
    const s2 = h2.store.issueSession({ alias: prof.alias, preferredLang: "en", requestId: "n2-s" }, h2.getNow());
    const hold = await h2.sendTurn("1", "n2-2", s2.pass);
    const code = /\bBOOK\s+(\d{6})\b/.exec(hold.json.reply)[1];
    await h2.sendTurn(`BOOK ${code}`, "n2-3");
    h2.sql.exec("UPDATE enquiry SET owner = 'HUMAN'");
    await h2.drain();
    h2.setNow(h2.getNow() + 180000);
    await h2.drain();
    assert.equal(h2.provider.inbox.length, 0);
  } finally {
    h2.close();
  }

  // 3. Billing/zero-cost gate closed & closed service window -> 0 sends
  const h3 = makeThreeStepHarness({ coveredZeroCost: false });
  try {
    await h3.sendTurn("I need a consultation on 2026-12-23 morning", "n3-1");
    const prof = h3.sql.exec("SELECT alias FROM clinic_profile LIMIT 1").one();
    h3.sql.exec("INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source) VALUES (?, 'WA', 'REMINDER', 1, ?, ?, NULL, 'WA')", prof.alias, h3.getNow(), h3.getNow() + 86400000);
    const s3 = h3.store.issueSession({ alias: prof.alias, preferredLang: "en", requestId: "n3-s" }, h3.getNow());
    const hold = await h3.sendTurn("1", "n3-2", s3.pass);
    const code = /\bBOOK\s+(\d{6})\b/.exec(hold.json.reply)[1];
    await h3.sendTurn(`BOOK ${code}`, "n3-3");
    h3.setNow(h3.getNow() + 180000);
    await h3.drain();
    assert.equal(h3.provider.inbox.length, 0);
    assert.equal(h3.sql.exec("SELECT reason FROM integration_job WHERE kind = 'FOLLOWUP_SEND'").one().reason, "ZERO_COST_GATE_CLOSED");
  } finally {
    h3.close();
  }

  // 4. Crash after provider acceptance -> status UNKNOWN, never duplicates send on retry
  const h4 = makeThreeStepHarness({ faults: { crashAfterAccept: true } });
  try {
    await h4.sendTurn("I need a consultation on 2026-12-23 morning", "n4-1");
    const prof = h4.sql.exec("SELECT alias FROM clinic_profile LIMIT 1").one();
    h4.sql.exec("INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source) VALUES (?, 'WA', 'REMINDER', 1, ?, ?, NULL, 'WA')", prof.alias, h4.getNow(), h4.getNow() + 86400000);
    const s4 = h4.store.issueSession({ alias: prof.alias, preferredLang: "en", requestId: "n4-s" }, h4.getNow());
    const hold = await h4.sendTurn("1", "n4-2", s4.pass);
    const code = /\bBOOK\s+(\d{6})\b/.exec(hold.json.reply)[1];
    await h4.sendTurn(`BOOK ${code}`, "n4-3");
    h4.setNow(h4.getNow() + 180000);
    await h4.drain();
    assert.equal(h4.provider.inbox.length, 1);
    assert.equal(h4.sql.exec("SELECT status FROM integration_job WHERE kind = 'FOLLOWUP_SEND'").one().status, "UNKNOWN");
    // Re-draining MUST NOT re-send
    await h4.drain();
    assert.equal(h4.provider.inbox.length, 1);
  } finally {
    h4.close();
  }
});
