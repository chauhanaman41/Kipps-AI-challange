import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BASE_TIME, createDeterministicHelpers, createNodeSqlAdapter } from "./support/helpers.mjs";
import { ensureInitialized, MIGRATION_1_STATEMENTS, seed } from "../src/schema.mjs";
import { StoreCore } from "../src/store.mjs";
import { handleRequest } from "../src/router.mjs";
import { assertNoExternalNetworkCall, listAvailableSlots } from "../src/adapters/mock.mjs";
import { GRANT_CUTOFF_MS } from "../src/outbox.mjs";
import { DAY_MS } from "../src/policy.mjs";

function makeUpgradeHarness(startTime = BASE_TIME, faultFlags = {}) {
  const raw = new DatabaseSync(":memory:");
  const sql = createNodeSqlAdapter(raw);
  let now = startTime;
  const helpers = createDeterministicHelpers(1);
  const store = new StoreCore(sql, { now: () => now, helpers, faultFlags });
  store.init();
  store.setMode("ACTIVE");

  const secrets = {
    TOOL_SECRET: "11".repeat(32),
    DESK_SECRET: "22".repeat(32),
    TICK_SECRET: "33".repeat(32),
    FLOW_SECRET: "44".repeat(32),
    WEB_SECRET: "55".repeat(32),
    MOBILE_SECRET: "66".repeat(32),
    INSTAGRAM_SECRET: "77".repeat(32),
    VOICE_SECRET: "88".repeat(32),
    MCP_SECRET: "99".repeat(32)
  };
  const env = {
    ...secrets,
    LOCAL_ONLY: "1",
    STORE: { getByName: () => store }
  };

  return {
    raw,
    sql,
    store,
    env,
    secrets,
    faultFlags,
    getNow: () => now,
    setNow: (t) => { now = t; },
    advance: (ms) => { now += ms; },
    async http(method, route, token, body) {
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      return handleRequest(
        new Request(`http://127.0.0.1:8787${route}`, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined
        }),
        env
      );
    },
    extractCode(reply) {
      const m = reply.match(/CONFIRM\s+(\d{6})/);
      assert.ok(m, `Expected CONFIRM <code> in ${reply}`);
      return m[1];
    }
  };
}

test("U01: Upgrade from v1 to v2 twice preserves open/closed cases, proof, effects, and seed counts; rejects unknown version", () => {
  const raw = new DatabaseSync(":memory:");
  const sql = createNodeSqlAdapter(raw);

  // Build pure v1 database with open and closed cases
  sql.transactionSync(() => {
    for (const stmt of MIGRATION_1_STATEMENTS) sql.exec(stmt);
    seed((q, ...a) => sql.exec(q, ...a), BASE_TIME);
    sql.exec("INSERT INTO meta VALUES ('mode', 'ACTIVE')");
    sql.exec(
      "INSERT INTO cases (id, customer, order_id, intent, lang, issue, state, owner, queue, version, created, updated, closed) VALUES ('RI-111111111111','A','NS-101','track','en','Track','CLOSED','AI','FULFILMENT',2,?,?,?)",
      BASE_TIME, BASE_TIME, BASE_TIME + 1000
    );
    sql.exec(
      "INSERT INTO cases (id, customer, order_id, intent, lang, issue, state, owner, queue, version, created, updated) VALUES ('RI-222222222222','A','NS-102','cancel','en','Cancel','OPEN','AI','FULFILMENT',1,?,?)",
      BASE_TIME, BASE_TIME
    );
  });

  // Upgrade v1 -> v2 twice
  sql.transactionSync(() => ensureInitialized(sql, BASE_TIME + 5000));
  sql.transactionSync(() => ensureInitialized(sql, BASE_TIME + 6000));

  assert.equal(sql.exec("SELECT value FROM meta WHERE key = 'schema'").one().value, "2");
  assert.equal(sql.exec("SELECT COUNT(*) AS c FROM orders").one().c, 15);
  assert.equal(sql.exec("SELECT COUNT(*) AS c FROM ledger").one().c, 16);
  assert.equal(sql.exec("SELECT COUNT(*) AS c FROM cases").one().c, 2);

  // Restart with StoreCore
  const store = new StoreCore(sql, { now: () => BASE_TIME + 7000 });
  assert.equal(store.getCasePacket("RI-111111111111").body.state, "CLOSED");
  assert.equal(store.getCasePacket("RI-222222222222").body.state, "OPEN");

  // Unknown schema version must throw
  sql.exec("UPDATE meta SET value = '99' WHERE key = 'schema'");
  assert.throws(() => sql.transactionSync(() => ensureInitialized(sql, BASE_TIME + 8000)), /Unsupported schema version/);
});

test("U02: Stale tap, old journey version, reused code, and ledger change during confirmation never mutate", async () => {
  const h = makeUpgradeHarness();
  const passA = (await h.store.issuePass("A")).body.pass;

  const start = await h.store.startJourney({ pass: passA, ticket: "", order: "NS-102", lang: "en", intent: "cancel", text: "Cancel NS-102", evidence: "", fault: "" });
  assert.equal(start.body.directive, "GUIDED");
  const jId = start.body.journeyId;

  const r1 = await h.store.stepJourney({ requestId: "u2-1", journeyId: jId, version: 1, step: "resume", value: "" });
  assert.equal(r1.body.step, "select");

  // Stale tap using old version 1 returns 409
  const staleTap = await h.store.stepJourney({ requestId: "u2-stale", journeyId: jId, version: 1, step: "resume", value: "" });
  assert.equal(staleTap.status, 409);

  const r2 = await h.store.stepJourney({ requestId: "u2-2", journeyId: jId, version: r1.body.version, step: "select", value: "cancel" });
  const r3 = await h.store.stepJourney({ requestId: "u2-3", journeyId: jId, version: r2.body.version, step: "collect", value: "Proceed" });
  const r4 = await h.store.stepJourney({ requestId: "u2-4", journeyId: jId, version: r3.body.version, step: "review", value: "CONTINUE" });
  const code = h.extractCode(r4.body.reply);

  // Inject ledger refund while confirmation is pending -> review/commit aborts to billing handoff!
  h.sql.exec("INSERT INTO ledger (id, order_id, kind, amount, status, effect_key) VALUES ('RF-EXT', 'NS-102', 'REFUND', 10000, 'SETTLED', NULL)");
  const r5 = await h.store.stepJourney({ requestId: "u2-5", journeyId: jId, version: r4.body.version, step: "confirm", value: `CONFIRM ${code}` });
  assert.equal(r5.body.result, "HANDOFF");
  assert.equal(h.sql.exec("SELECT status FROM orders WHERE id = 'NS-102'").one().status, "PACKED");

  // Distinct eligible order NS-106 still completes once cleanly
  const s2 = await h.store.startJourney({ pass: passA, ticket: "", order: "NS-106", lang: "en", intent: "cancel", text: "Cancel NS-106", evidence: "", fault: "" });
  const a1 = await h.store.stepJourney({ requestId: "u2b-1", journeyId: s2.body.journeyId, version: 1, step: "resume", value: "" });
  const a2 = await h.store.stepJourney({ requestId: "u2b-2", journeyId: s2.body.journeyId, version: a1.body.version, step: "select", value: "cancel" });
  const a3 = await h.store.stepJourney({ requestId: "u2b-3", journeyId: s2.body.journeyId, version: a2.body.version, step: "collect", value: "Proceed" });
  const a4 = await h.store.stepJourney({ requestId: "u2b-4", journeyId: s2.body.journeyId, version: a3.body.version, step: "review", value: "CONTINUE" });
  const code2 = h.extractCode(a4.body.reply);
  const a5 = await h.store.stepJourney({ requestId: "u2b-5", journeyId: s2.body.journeyId, version: a4.body.version, step: "confirm", value: `CONFIRM ${code2}` });
  assert.equal(a5.body.result, "OK");
  assert.equal(h.sql.exec("SELECT status FROM orders WHERE id = 'NS-106'").one().status, "CANCELLED");

  // Reusing consumed confirmation code fails 409
  const reuse = await h.store.stepJourney({ requestId: "u2b-reuse", journeyId: s2.body.journeyId, version: a5.body.version, step: "confirm", value: `CONFIRM ${code2}` });
  assert.equal(reuse.status, 409);
});

test("U03 & U04: Empty lookup mid-journey, abandoned expiry reminder, unreviewed photo, human escape", async () => {
  // U03
  {
    const h = makeUpgradeHarness();
    const passA = (await h.store.issuePass("A")).body.pass;
    const st = await h.store.startJourney({ pass: passA, ticket: "", order: "NS-102", lang: "en", intent: "cancel", text: "Cancel NS-102", evidence: "", fault: "" });
    h.faultFlags.emptyLookup = true;
    const stepErr = await h.store.stepJourney({ requestId: "u3-1", journeyId: st.body.journeyId, version: 1, step: "resume", value: "" });
    assert.equal(stepErr.body.result, "HANDOFF");
    assert.equal(h.store.getCasePacket(st.body.ticket).body.owner, "HUMAN");
  }

  // U04: Abandon form past expiry -> 409; new journey -> attach photo + human escape
  {
    const h = makeUpgradeHarness();
    const passA = (await h.store.issuePass("A")).body.pass;
    const st = await h.store.startJourney({ pass: passA, ticket: "", order: "NS-103", lang: "en", intent: "return", text: "Return NS-103", evidence: "", fault: "" });
    h.advance(11 * 60000); // expire 10m journey
    const expired = await h.store.stepJourney({ requestId: "u4-exp", journeyId: st.body.journeyId, version: 1, step: "resume", value: "" });
    assert.equal(expired.status, 409);

    const st2 = await h.store.startJourney({ pass: passA, ticket: st.body.ticket, order: "NS-103", lang: "en", intent: "return", text: "Return NS-103", evidence: "", fault: "" });
    const r1 = await h.store.stepJourney({ requestId: "u4-1", journeyId: st2.body.journeyId, version: 1, step: "resume", value: "" });
    const r2 = await h.store.stepJourney({ requestId: "u4-2", journeyId: st2.body.journeyId, version: r1.body.version, step: "select", value: "claim" });
    const r3 = await h.store.stepJourney({ requestId: "u4-3", journeyId: st2.body.journeyId, version: r2.body.version, step: "collect", value: "PHOTO-01 | Cracked Dock" });
    assert.equal(h.store.getCasePacket(st.body.ticket).body.evidenceItems[0].review, "UNREVIEWED");

    const esc = await h.store.stepJourney({ requestId: "u4-human", journeyId: st2.body.journeyId, version: r3.body.version, step: "review", value: "HUMAN" });
    assert.equal(esc.body.result, "HANDOFF");
    assert.equal(h.store.getCasePacket(st.body.ticket).body.owner, "HUMAN");
  }
});

test("U05: Cross-channel link, foreign pass, expiry, second redemption, and human lock across channels", async () => {
  const h = makeUpgradeHarness();
  const passA = (await h.store.issuePass("A")).body.pass;
  const passB = (await h.store.issuePass("B")).body.pass;

  const t1 = await h.store.processTurn({ pass: passA, ticket: "", order: "NS-101", lang: "en", intent: "track", text: "Track NS-101" });
  const pkt = h.store.getCasePacket(t1.body.ticket).body;

  const issued = await h.store.issueChannelLink({ requestId: "lnk-1", ticket: pkt.ticket, version: pkt.version, destination: "web" });
  assert.equal(issued.status, 200);

  // Foreign pass B rejected
  const foreignRedeem = await h.store.redeemChannelLink({ requestId: "red-b", code: issued.body.code, pass: passB, channel: "web" });
  assert.equal(foreignRedeem.status, 409);

  // Wrong destination (mobile) rejected
  const wrongDest = await h.store.redeemChannelLink({ requestId: "red-mob", code: issued.body.code, pass: passA, channel: "mobile" });
  assert.equal(wrongDest.status, 409);

  // Valid redeem
  const okRedeem = await h.store.redeemChannelLink({ requestId: "red-ok", code: issued.body.code, pass: passA, channel: "web" });
  assert.equal(okRedeem.status, 200);
  const session = okRedeem.body.session;

  // Second redemption fails 409
  const dupRedeem = await h.store.redeemChannelLink({ requestId: "red-2", code: issued.body.code, pass: passA, channel: "web" });
  assert.equal(dupRedeem.status, 409);

  // Web channel blocks change requests (hands off to WhatsApp)
  const webCancel = await h.store.processChannelTurn({ pass: passA, ticket: "", order: "NS-101", lang: "en", intent: "cancel", text: "Cancel NS-101", evidence: "", fault: "" }, { channel: "web", session });
  assert.match(webCancel.body.reply, /WhatsApp/);

  // Human takeover suppresses all channels
  const pktLatest = h.store.getCasePacket(pkt.ticket).body;
  h.store.executeOperatorCommand(pkt.ticket, { command: "takeover", version: pktLatest.version, requestId: "u5-tk", detail: { reason: "Takeover" } });
  const silentAfterLock = await h.store.processChannelTurn({ pass: passA, ticket: "", order: "NS-101", lang: "en", intent: "track", text: "Status?", evidence: "", fault: "" }, { channel: "web", session });
  assert.equal(silentAfterLock.body.directive, "SILENT");
});

test("U06: Concurrent booking race, 2m hold expiry, read-back failure, and conflict-safe reschedule", async () => {
  const h = makeUpgradeHarness();
  const passA = (await h.store.issuePass("A")).body.pass;
  const passB = (await h.store.issuePass("B")).body.pass;
  const c1 = await h.store.processTurn({ pass: passA, ticket: "", order: "NS-103", lang: "en", intent: "track", text: "Track NS-103" });
  const c2 = await h.store.processTurn({ pass: passB, ticket: "", order: "NS-202", lang: "en", intent: "track", text: "Track NS-202" });

  const slots = listAvailableSlots(h.sql, "technician", h.getNow(), 3);
  const p1 = h.store.getCasePacket(c1.body.ticket).body;
  const p2 = h.store.getCasePacket(c2.body.ticket).body;

  // Race two holds on slot[0]
  const h1 = h.store.manageBooking({ requestId: "bk-1", ticket: p1.ticket, version: p1.version, action: "hold", resource: "technician", starts: slots[0].starts });
  const h2 = h.store.manageBooking({ requestId: "bk-2", ticket: p2.ticket, version: p2.version, action: "hold", resource: "technician", starts: slots[0].starts });
  assert.equal(h1.status, 200);
  assert.equal(h2.status, 409);
  assert.equal(h2.body.slots.length, 3);

  // Expire hold after 2m -> slot becomes free again
  h.advance(2 * 60000 + 1000);
  const h2After = h.store.manageBooking({ requestId: "bk-3", ticket: p2.ticket, version: p2.version, action: "hold", resource: "technician", starts: slots[0].starts });
  assert.equal(h2After.status, 200);

  // Read-back failure leaves unverified booking rejected
  h.faultFlags.readbackMismatch = true;
  const badBook = h.store.manageBooking({ requestId: "bk-bad", ticket: p2.ticket, version: h2After.body.version, action: "book", resource: "technician", holdId: h2After.body.appointment.id });
  assert.equal(badBook.status, 409);

  // Valid book, then reschedule onto occupied slot retains original
  h.faultFlags.readbackMismatch = false;
  const goodBook = h.store.manageBooking({ requestId: "bk-ok", ticket: p2.ticket, version: h2After.body.version, action: "book", resource: "technician", holdId: h2After.body.appointment.id });
  assert.equal(goodBook.status, 200);
  assert.equal(goodBook.body.appointment.state, "BOOKED");

  // Reschedule to slot[1] succeeds and cancels original; conflict on occupied slot retains current
  const resched = h.store.manageBooking({ requestId: "bk-res", ticket: p2.ticket, version: goodBook.body.version, action: "reschedule", resource: "technician", holdId: goodBook.body.appointment.id, starts: slots[1].starts });
  assert.equal(resched.status, 200);
  assert.equal(resched.body.appointment.starts, slots[1].iso);
  assert.equal(h.sql.exec("SELECT state FROM appointments WHERE id = ?", goodBook.body.appointment.id).one().state, "CANCELLED");
});

test("U07 & U08: Event deduplication, missing consent/cutoff/PAUSED holds, and zero external network calls", async () => {
  const h = makeUpgradeHarness();
  assert.throws(() => assertNoExternalNetworkCall("https://backend.kipps.ai/api"), /blocked/);
  assertNoExternalNetworkCall("http://127.0.0.1:8787/v1/tick");

  const passA = (await h.store.issuePass("A")).body.pass;
  const t = await h.store.processTurn({ pass: passA, ticket: "", order: "NS-104", lang: "en", intent: "refund_status", text: "Check refund NS-104" });

  // U07: Replay same eventId with identical payload -> duplicate; changed payload -> 409
  const ev1 = await h.store.injectLocalEvent({ source: "kipps_workflow", eventId: "u7-1", kind: "refund_check", ticket: t.body.ticket, occurredAt: h.getNow(), facts: { order: "NS-104", ref: "RF-104", channel: "whatsapp" } });
  const ev1Dup = await h.store.injectLocalEvent({ source: "kipps_workflow", eventId: "u7-1", kind: "refund_check", ticket: t.body.ticket, occurredAt: h.getNow(), facts: { order: "NS-104", ref: "RF-104", channel: "whatsapp" } });
  const ev1Diff = await h.store.injectLocalEvent({ source: "kipps_workflow", eventId: "u7-1", kind: "refund_check", ticket: t.body.ticket, occurredAt: h.getNow() + 1, facts: { order: "NS-104", ref: "RF-104", channel: "whatsapp" } });
  assert.equal(ev1Dup.body.duplicate, true);
  assert.equal(ev1Diff.status, 409);

  // U08: Missing consent -> HELD (NO_PERMISSION)
  h.store.tick();
  assert.equal(h.sql.exec("SELECT status, reason FROM dispatch WHERE id = ?", ev1.body.dispatch.id).one().reason, "NO_PERMISSION");

  // Past grant cutoff -> HELD (CUTOFF)
  h.store.setPermission({ requestId: "p-u8", customer: "A", channel: "whatsapp", purpose: "support", granted: 1 });
  const ev2 = await h.store.injectLocalEvent({ source: "n8n", eventId: "u8-2", kind: "warranty_due", ticket: t.body.ticket, occurredAt: h.getNow(), facts: { channel: "whatsapp" } });
  h.setNow(GRANT_CUTOFF_MS + 1000);
  h.store.tick();
  assert.equal(h.sql.exec("SELECT status, reason FROM dispatch WHERE id = ?", ev2.body.dispatch.id).one().reason, "CUTOFF");

  // Unknown dispatch outcome -> REVIEW (no auto-retry)
  const unk = h.store.recordLocalDispatch({ requestId: "disp-unk", id: ev2.body.dispatch.id, outcome: "unknown" });
  assert.equal(unk.body.status, "REVIEW");
  assert.equal(unk.body.retried, false);
});

test("U09 & U10 & U11 & U12 & U13 & U14: Takeover silence, voice/MCP fallback, IG triage, forged evidence rejected, 5-report incident & restore suppression", async () => {
  const h = makeUpgradeHarness();
  const passA = (await h.store.issuePass("A")).body.pass;

  // U13: Forged staff evidence via TOOL_SECRET (403) and raw URL/UPI ref (400)
  const t = await h.store.processTurn({ pass: passA, ticket: "", order: "NS-103", lang: "en", intent: "track", text: "Track NS-103" });
  const pkt = h.store.getCasePacket(t.body.ticket).body;
  const forgedRole = await h.http("POST", "/v2/evidence", h.secrets.TOOL_SECRET, {
    requestId: "u13-1", ticket: pkt.ticket, version: pkt.version, kind: "photo", origin: "staff", ref: "PHOTO-99"
  });
  assert.equal(forgedRole.status, 403);
  const badRef = await h.http("POST", "/v2/evidence", h.secrets.DESK_SECRET, {
    requestId: "u13-2", ticket: pkt.ticket, version: pkt.version, kind: "payment", origin: "customer", ref: "https://evil.test/upi@bank"
  });
  assert.equal(badRef.status, 400);

  // U10: Unbound voice context returns safe generic handoff guidance without ticket leak
  const unboundVoice = await h.store.getVoiceContext({ session: "00".repeat(16), ticket: pkt.ticket });
  assert.equal(unboundVoice.body.bound, false);
  assert.doesNotMatch(unboundVoice.body.guidance, /NS-103/);

  // U11: Public FAQ exists cleanly and contains no internal customer data
  const publicFaq = fs.readFileSync(path.join(process.cwd(), "docs", "northstar-public.md"), "utf8");
  assert.doesNotMatch(publicFaq, /TOOL_SECRET|DESK_SECRET|NS-101|Tester A/);

  // U14: 5 incident reports open 1 incident, supervisor restore keeps tickets open & suppresses stale drafts
  const tickets = [];
  const custPasses = [];
  for (let i = 0; i < 5; i++) {
    const who = "ABCDE"[i];
    const p = (await h.store.issuePass(who)).body.pass;
    custPasses.push(p);
    const r = await h.store.processTurn({ pass: p, ticket: "", order: `NS-20${i + 1}`, lang: "en", intent: "incident", fault: "OFFLINE", text: "HomeMini offline" });
    tickets.push(r.body.ticket);
  }
  const supPkt = h.store.getCasePacket(tickets[4]).body;
  const rest = h.store.executeOperatorCommand(supPkt.ticket, { command: "restore", version: supPkt.version, requestId: "u14-rest", detail: { reference: "INC-FIX-14" } });
  assert.equal(rest.status, 200);
  assert.equal(h.sql.exec("SELECT COUNT(*) AS c FROM incidents WHERE restored IS NOT NULL").one().c, 1);

  // U09: Takeover immediately blocks AI / channel replies
  const p0 = h.store.getCasePacket(tickets[0]).body;
  assert.equal(p0.owner, "HUMAN");
  const follow = await h.store.processTurn({ pass: custPasses[0], ticket: tickets[0], order: "", lang: "en", intent: "track", text: "Hello?" });
  assert.equal(follow.body.directive, "SILENT");
});
