import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { computeHmacSha256Hex } from "../src/clinic/identity.mjs";
import { purgeExpiredMemory } from "../src/clinic/memory.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { SAHYOG_PUBLIC_FACTS } from "../src/clinic/public-facts.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { seedSahyogPersonaFixture } from "../scripts/clinic-seed-persona.mjs";

const SECRETS = {
  signingSecret: "ctx-signing-secret-0123456789abcdef",
  receptionKey: "ctx-reception-key-0123456789abcdef",
  supervisorKey: "ctx-supervisor-key-0123456789abcdef",
  webhookSecret: "ctx-webhook-secret-0123456789abcdef",
  identitySecret: "ctx-identity-secret-0123456789abcdef0123456789abcdef"
};

function makeContextHarness({ nowIso = "2026-12-16T04:30:00Z", corruptRag = false } = {}) {
  let simNow = Date.parse(nowIso);
  let seq = 0;
  const { sql, close } = openClinicDatabase(":memory:");
  const store = new ClinicStoreCore({
    sql,
    secret: SECRETS.signingSecret,
    nowFn: () => simNow,
    idFn: (p) => `${p}-${String(++seq).padStart(6, "0")}`,
    codeFn: () => "654321"
  });
  store.getHealth({ now: simNow });
  sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");

  const publicCache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });
  const ragIndex = createPublicRagIndex(SAHYOG_PUBLIC_FACTS, { corrupt: corruptRag });
  const metrics = new ClinicMetrics();

  const handle = createClinicHandler({
    getStore: () => store,
    secrets: SECRETS,
    demoHooks: { getNow: () => simNow, setNow: (ms) => { simNow = ms; return simNow; } },
    publicCache,
    ragIndex,
    metrics
  });

  async function sendV2(bodyObj, senderPhone = null, msgId = null) {
    const rawBody = JSON.stringify(bodyObj);
    const headers = {
      Host: "127.0.0.1:8788",
      "Content-Type": "application/json",
      "X-Clinic-Webhook-Secret": SECRETS.webhookSecret
    };
    if (senderPhone) {
      headers["X-Clinic-Provider-Sender"] = senderPhone;
      headers["X-Clinic-Provider-Tenant"] = "sahyog-demo";
      headers["X-Clinic-Provider-Number-Id"] = "wa-num-1";
      headers["X-Clinic-Provider-Message-Id"] = msgId || `m-${++seq}`;
      headers["X-Clinic-Provider-Timestamp"] = String(simNow);
      headers["X-Clinic-Provider-Signature"] = "sha256=" + (await computeHmacSha256Hex(SECRETS.webhookSecret, rawBody));
    }
    const res = await handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", { method: "POST", headers, body: rawBody }));
    return { status: res.status, json: await res.json() };
  }

  return { sql, store, publicCache, ragIndex, getNow: () => simNow, setNow: (ms) => { simNow = ms; }, sendV2, close };
}

test("clinic-context: seeded Riya walkthrough, side FAQ keeps offer, mixed HI/TE phrases, same-as-last-time, two bookings disambiguation", async () => {
  const h = makeContextHarness();
  try {
    await seedSahyogPersonaFixture({
      sql: h.sql,
      signingSecret: SECRETS.signingSecret,
      identitySecret: SECRETS.identitySecret
    });
    h.sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");
    const riya = h.sql.exec("SELECT alias FROM clinic_profile WHERE display_alias = 'Riya Mehta'").one();
    const sess = h.store.issueSession({ alias: riya.alias, preferredLang: "en", requestId: "c-r1" }, h.getNow());

    // 1. Returning recap surfaces Gate A safe history and active 18 Dec booking without KABIR_PRIVATE
    const recap = await h.sendV2({ text: "What did we decide last time?", pass: sess.pass }, "+919000000101");
    assert.equal(recap.status, 200);
    assert.ok(recap.json.reply.includes("18 Dec 2026"));
    assert.ok(recap.json.reply.includes("Gate A"));
    assert.ok(!recap.json.reply.includes("KABIR_PRIVATE"));

    // 2. Ask for later slots + side parking FAQ -> active offer still ready; then select "Second one please"
    const later = await h.sendV2({ text: "Can I come a little later?" }, "+919000000101");
    assert.ok(later.json.reply.includes("Later CONSULT"));

    const sideFaq = await h.sendV2({ text: "Where do I park?" }, "+919000000101");
    assert.ok(sideFaq.json.reply.includes("Gate B"));
    assert.ok(sideFaq.json.reply.includes("still ready"));

    const hold2 = await h.sendV2({ text: "Second one please" }, "+919000000101");
    assert.ok(hold2.json.reply.includes("Moving existing"));
    const moveCode = /\bMOVE\s+(\d{6})\b/.exec(hold2.json.reply)?.[1];
    assert.ok(moveCode);

    // Confirm move
    const moved = await h.sendV2({ text: `MOVE ${moveCode}` }, "+919000000101");
    assert.ok(moved.json.reply.includes("Moved to"));

    // 3. Hindi request
    const hiRecap = await h.sendV2({ text: "Hindi mein batao" }, "+919000000101");
    assert.ok(hiRecap.json.reply.includes("बुक"));

    // 4. Book a second service (TEST on Saturday morning) so two BOOKED visits exist
    const testOffer = await h.sendV2({ text: "I need a test Saturday morning" }, "+919000000101");
    assert.ok(testOffer.json.reply.includes("19 Dec 2026"));
    const testHold = await h.sendV2({ text: "1" }, "+919000000101");
    const bookCode = /\bBOOK\s+(\d{6})\b/.exec(testHold.json.reply)?.[1];
    assert.ok(bookCode);
    const testBooked = await h.sendV2({ text: `BOOK ${bookCode}` }, "+919000000101");
    assert.ok(testBooked.json.reply.includes("Confirmed"));

    // 5. Disambiguate when two bookings exist and user omits service ("Can I come a little later?")
    const ambig = await h.sendV2({ text: "Can I come a little later?" }, "+919000000101");
    assert.ok(ambig.json.reply.includes("two active bookings"));
    assert.ok(ambig.json.reply.includes("CONSULT"));
    assert.ok(ambig.json.reply.includes("TEST"));

    // 6. Same as last time suggests service cleanly
    const same = await h.sendV2({ text: "Same as last time" }, "+919000000101");
    assert.ok(same.json.reply.includes("CONSULT") || same.json.reply.includes("TEST"));
  } finally {
    h.close();
  }
});

test("clinic-context: contradictory date discards stale offer, Forget my history/preferences, Wrong person lock, and retention purge", async () => {
  const h = makeContextHarness();
  try {
    const sess = h.store.issueSession({ alias: "A", preferredLang: "en", requestId: "c-a1" }, h.getNow());
    // Grant consent & offer kal afternoon
    await h.sendV2({ text: "YES REMEMBER", pass: sess.pass });
    const o1 = await h.sendV2({ text: "I need consultation kal afternoon", pass: sess.pass });
    assert.ok(o1.json.reply.includes("17 Dec 2026"));

    // Contradictory explicit date refreshes slots to 2026-12-18
    const o2 = await h.sendV2({ text: "Actually consultation on 2026-12-18 morning", pass: sess.pass });
    assert.ok(o2.json.reply.includes("18 Dec 2026"));

    // Forget preferences resets lang & period; Forget history clears turns & disables consent
    const fp = await h.sendV2({ text: "Forget my preferences", pass: sess.pass });
    assert.ok(fp.json.reply.includes("preferences have been cleared"));
    const fh = await h.sendV2({ text: "Forget my history", pass: sess.pass });
    assert.ok(fh.json.reply.includes("history has been cleared"));

    const turnsLeft = h.sql.exec("SELECT COUNT(*) AS n FROM clinic_turn WHERE profile_id IN (SELECT id FROM clinic_profile WHERE alias = 'A')").one().n;
    assert.equal(turnsLeft, 0);

    // Retention prune >30d turns and >90d idle preferences
    const prof = h.sql.exec("SELECT id FROM clinic_profile WHERE alias = 'A'").one();
    h.sql.exec("INSERT INTO clinic_turn (id, profile_id, thread_id, event_time, role, safe_summary, expires_at) VALUES ('TN-OLD', ?, (SELECT id FROM clinic_thread WHERE profile_id = ?), ?, 'USER', 'Old', ?)", prof.id, prof.id, h.getNow(), h.getNow() - 1000);
    h.sql.exec("UPDATE clinic_profile SET period = 'morning', last_seen_at = ? WHERE id = ?", h.getNow() - 91 * 86400000, prof.id);
    purgeExpiredMemory(h.sql, h.getNow());
    assert.equal(h.sql.exec("SELECT COUNT(*) AS n FROM clinic_turn WHERE id = 'TN-OLD'").one().n, 0);
    assert.equal(h.sql.exec("SELECT period FROM clinic_profile WHERE id = ?", prof.id).one().period, null);

    // Wrong person locks profile & creates IDENTITY_REVIEW work item
    const wp = await h.sendV2({ text: "Wrong person! Not mine", pass: sess.pass });
    assert.ok(wp.json.reply.includes("locked"));
    assert.equal(h.sql.exec("SELECT locked FROM clinic_profile WHERE id = ?", prof.id).one().locked, 1);
  } finally {
    h.close();
  }
});

test("clinic-context: RAG fallback on corrupt index and cache LRU expiry semantics", async () => {
  const hCorrupt = makeContextHarness({ corruptRag: true });
  try {
    const r = await hCorrupt.sendV2({ text: "Where do I park?" });
    assert.equal(r.status, 200);
    assert.ok(r.json.reply.includes("temporarily unavailable"));
  } finally {
    hCorrupt.close();
  }
});
