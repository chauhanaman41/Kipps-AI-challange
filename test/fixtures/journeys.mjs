import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { BASE_TIME, createDeterministicHelpers, createNodeSqlAdapter } from "../support/helpers.mjs";
import { StoreCore } from "../../src/store.mjs";
import { listAudienceFixtures, listAvailableSlots, lookupCatalogByModel } from "../../src/adapters/mock.mjs";
import { buildSanitizedWebhookPayload, evaluateWorkflowGraph } from "../../src/outbox.mjs";
import { DAY_MS } from "../../src/policy.mjs";

function createProfileEnv(startTime = BASE_TIME) {
  const raw = new DatabaseSync(":memory:");
  const sql = createNodeSqlAdapter(raw);
  let now = startTime;
  const helpers = createDeterministicHelpers(1);
  const store = new StoreCore(sql, { now: () => now, helpers });
  store.init();
  store.setMode("ACTIVE");
  return {
    raw,
    sql,
    store,
    getNow: () => now,
    setNow: (t) => { now = t; },
    advance: (ms) => { now += ms; },
    restart() {
      return new StoreCore(sql, { now: () => now, helpers: createDeterministicHelpers(77) });
    }
  };
}

const profiles = [
  {
    id: "shop",
    channel: "whatsapp",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const start = await env.store.startJourney({ pass: passA, ticket: "", order: "NS-103", lang: "en", intent: "return", text: "Damaged Dock NS-103", evidence: "", fault: "" });
      assert.equal(start.body.directive, "GUIDED");
      const s1 = await env.store.stepJourney({ requestId: "shop-1", journeyId: start.body.journeyId, version: 1, step: "resume", value: "" });
      const s2 = await env.store.stepJourney({ requestId: "shop-2", journeyId: start.body.journeyId, version: s1.body.version, step: "select", value: "claim" });
      const s3 = await env.store.stepJourney({ requestId: "shop-3", journeyId: start.body.journeyId, version: s2.body.version, step: "collect", value: "PHOTO-01 | damaged port" });
      const s4 = await env.store.stepJourney({ requestId: "shop-4", journeyId: start.body.journeyId, version: s3.body.version, step: "review", value: "CONTINUE" });
      assert.equal(s4.body.result, "HANDOFF");

      // Missing permission holds proactive reminder
      const ev = await env.store.injectLocalEvent({ source: "simulator", eventId: "shop-ev-1", kind: "warranty_due", ticket: start.body.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      const tickNoPerm = env.store.tick();
      assert.ok(tickNoPerm.dispatchHeld >= 1);

      // Repeated event returns duplicate
      const evDup = await env.store.injectLocalEvent({ source: "simulator", eventId: "shop-ev-1", kind: "warranty_due", ticket: start.body.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      assert.equal(evDup.body.duplicate, true);
      assert.equal(ev.body.dispatch.id, evDup.body.dispatch.id);

      // Restart preserves evidence and ticket
      const restarted = env.restart();
      const pkt = restarted.getCasePacket(start.body.ticket).body;
      assert.equal(pkt.evidenceItems[0].ref, "PHOTO-01");
      assert.equal(pkt.evidenceItems[0].review, "UNREVIEWED");
    }
  },
  {
    id: "upi",
    channel: "mobile",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const r = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-110", lang: "en", intent: "billing", text: "Failed UPI debit and locked card", evidence: "", fault: "" });
      assert.equal(r.body.state, "QUEUED");
      assert.equal(r.body.directive, "HANDOFF");
      const pkt = env.store.getCasePacket(r.body.ticket).body;
      assert.equal(pkt.queue, "SUPERVISOR");

      const noPerm = env.store.injectLocalEvent({ source: "billing", eventId: "upi-ev-1", kind: "refund_failed", ticket: r.body.ticket, occurredAt: env.getNow(), facts: { channel: "mobile" } });
      assert.equal((await noPerm).status, 200);
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", r.body.ticket).one().status, "HELD");

      const dup = await env.store.injectLocalEvent({ source: "billing", eventId: "upi-ev-1", kind: "refund_failed", ticket: r.body.ticket, occurredAt: env.getNow(), facts: { channel: "mobile" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(r.body.ticket).body.queue, "SUPERVISOR");
    }
  },
  {
    id: "repair",
    channel: "voice",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const turn = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-103", lang: "te", intent: "unknown", evidence: "voice", text: "మనిషితో మాట్లాడాలి" });
      assert.equal(turn.body.directive, "HANDOFF");
      let pkt = env.store.getCasePacket(turn.body.ticket).body;
      const evRes = env.store.attachEvidence({ requestId: "rep-ev", ticket: pkt.ticket, version: pkt.version, kind: "warranty", origin: "customer", ref: "CARD-01" });
      assert.equal(evRes.status, 200);
      const slots = listAvailableSlots(env.sql, "technician", env.getNow(), 3);
      const hold = env.store.manageBooking({ requestId: "rep-hold", ticket: pkt.ticket, version: evRes.body.version, action: "hold", resource: "technician", starts: slots[0].starts });
      assert.equal(hold.status, 200);
      const book = env.store.manageBooking({ requestId: "rep-book", ticket: pkt.ticket, version: hold.body.version, action: "book", resource: "technician", holdId: hold.body.appointment.id });
      assert.equal(book.body.appointment.state, "BOOKED");

      // Missing reminder permission holds appointment reminder draft
      env.setNow(slots[0].starts - 15 * 60000);
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status, reason FROM dispatch WHERE ticket = ? AND kind = 'appointment'", pkt.ticket).one().status, "HELD");
      assert.equal(env.restart().getCasePacket(pkt.ticket).body.appointments[0].state, "BOOKED");
    }
  },
  {
    id: "courier",
    channel: "whatsapp",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const t = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-101", lang: "en", intent: "track", text: "Track NS-101", evidence: "", fault: "" });
      const pkt = env.store.getCasePacket(t.body.ticket).body;
      const ev = env.store.attachEvidence({ requestId: "cour-1", ticket: pkt.ticket, version: pkt.version, kind: "delivery", origin: "rider", ref: "DOOR-01" });
      assert.equal(ev.status, 200);

      // Customer objection freezes completion into human review
      env.advance(15000);
      const obj = await env.store.processTurn({ pass: passA, ticket: pkt.ticket, order: "NS-101", lang: "en", intent: "unresolved", text: "Package not received!" });
      assert.equal(obj.body.state, "QUEUED");
      assert.equal(obj.body.directive, "HANDOFF");

      const sheetRow = buildSanitizedWebhookPayload({ activeCaseId: pkt.ticket, eventId: "cour-sheet-1", kind: "shipment_stalled", dueIso: obj.body.due });
      assert.equal(sheetRow.phone, "TESTER_ONLY_NO_SEND");
      const dup = await env.store.injectLocalEvent({ source: "sheet", eventId: "cour-sheet-1", kind: "shipment_stalled", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { order: "NS-101" } });
      assert.equal(dup.body.suppressed, true);
      const dup2 = await env.store.injectLocalEvent({ source: "sheet", eventId: "cour-sheet-1", kind: "shipment_stalled", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { order: "NS-101" } });
      assert.equal(dup2.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(pkt.ticket).body.owner, "HUMAN");
    }
  },
  {
    id: "travel",
    channel: "voice",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const urg = await env.store.processTurn({ pass: passA, ticket: "", order: "", lang: "en", intent: "urgent", text: "Flight within 24 hours, carrier cancelled" });
      assert.equal(urg.body.state, "QUEUED");
      const pkt = env.store.getCasePacket(urg.body.ticket).body;
      assert.equal(pkt.queue, "SUPERVISOR");
      const ev = await env.store.injectLocalEvent({ source: "call", eventId: "trv-call-1", kind: "call_ended", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { outcome: "dropped", channel: "whatsapp" } });
      assert.equal(ev.body.rq_result, "callback_claim_draft");
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", pkt.ticket).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "call", eventId: "trv-call-1", kind: "call_ended", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { outcome: "dropped", channel: "whatsapp" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(pkt.ticket).body.queue, "SUPERVISOR");
    }
  },
  {
    id: "family",
    channel: "whatsapp",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const req = await env.store.processTurn({ pass: passA, ticket: "", order: "", lang: "hi", intent: "human", text: "इंसान से बात करनी है" });
      assert.equal(req.body.state, "QUEUED");
      // Missing permission holds family alert
      const ev = await env.store.injectLocalEvent({ source: "kipps_workflow", eventId: "fam-1", kind: "conversation_ended", ticket: req.body.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      assert.equal(ev.body.rq_result, "review_required");
      env.setNow(env.getNow() + DAY_MS + 1000);
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", req.body.ticket).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "kipps_workflow", eventId: "fam-1", kind: "conversation_ended", ticket: req.body.ticket, occurredAt: BASE_TIME, facts: { channel: "whatsapp" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(req.body.ticket).body.owner, "HUMAN");
    }
  },
  {
    id: "local-shop",
    channel: "whatsapp",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      assert.ok(lookupCatalogByModel("Cable"));
      const start = await env.store.startJourney({ pass: passA, ticket: "", order: "NS-102", lang: "en", intent: "booking", text: "Book local pickup", evidence: "", fault: "" });
      assert.equal(start.body.directive, "GUIDED");
      const s1 = await env.store.stepJourney({ requestId: "ls-1", journeyId: start.body.journeyId, version: 1, step: "resume", value: "" });
      assert.equal(s1.body.result, "OK");
      // Missing permission holds dispatch
      const ev = await env.store.injectLocalEvent({ source: "simulator", eventId: "ls-ev-1", kind: "appointment", ticket: start.body.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", start.body.ticket).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "simulator", eventId: "ls-ev-1", kind: "appointment", ticket: start.body.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(start.body.ticket).body.journey.step, "select");
    }
  },
  {
    id: "housing",
    channel: "whatsapp",
    async run(env) {
      const tickets = [];
      for (let i = 0; i < 5; i++) {
        const who = "ABCDE"[i];
        const pass = (await env.store.issuePass(who)).body.pass;
        const r = await env.store.processTurn({ pass, ticket: "", order: `NS-20${i + 1}`, lang: "en", intent: "incident", fault: "OFFLINE", text: "Building water sensor offline" });
        tickets.push(r.body.ticket);
      }
      assert.equal(env.sql.exec("SELECT COUNT(*) AS c FROM incidents WHERE restored IS NULL").one().c, 1);
      // Missing permission holds outbound dispatch on pre-complaint reminder
      await env.store.injectLocalEvent({ source: "simulator", eventId: "house-1", kind: "deadline_warning", ticket: tickets[0], occurredAt: env.getNow(), facts: { severity: "urgent", channel: "whatsapp" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", tickets[0]).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "simulator", eventId: "house-1", kind: "deadline_warning", ticket: tickets[0], occurredAt: env.getNow(), facts: { severity: "urgent", channel: "whatsapp" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(tickets[0]).body.queue, "SUPERVISOR");
    }
  },
  {
    id: "network",
    channel: "web",
    async run(env) {
      let firstTicket = "";
      for (let i = 0; i < 5; i++) {
        const who = "ABCDE"[i];
        const pass = (await env.store.issuePass(who)).body.pass;
        const r = await env.store.processTurn({ pass, ticket: "", order: `NS-20${i + 1}`, lang: "en", intent: "incident", fault: "OFFLINE", text: "ISP site outage" });
        if (i === 0) firstTicket = r.body.ticket;
      }
      // Paid replacement blocked during active incident
      const passA = (await env.store.issuePass("A")).body.pass;
      const rep = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-201", lang: "en", intent: "return", text: "Replace HomeMini" });
      assert.equal(rep.body.state, "QUEUED");
      const dup = await env.store.injectLocalEvent({ source: "simulator", eventId: "net-1", kind: "incident", ticket: firstTicket, occurredAt: env.getNow(), facts: { channel: "web" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", firstTicket).one().status, "HELD");
      const dup2 = await env.store.injectLocalEvent({ source: "simulator", eventId: "net-1", kind: "incident", ticket: firstTicket, occurredAt: env.getNow(), facts: { channel: "web" } });
      assert.equal(dup2.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(firstTicket).body.incident !== null, true);
    }
  },
  {
    id: "college",
    channel: "web",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const fee = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-108", lang: "en", intent: "billing", text: "Fee / billing discrepancy NS-108" });
      assert.equal(fee.body.state, "QUEUED");
      const pkt = env.store.getCasePacket(fee.body.ticket).body;
      const ev = env.store.attachEvidence({ requestId: "col-1", ticket: pkt.ticket, version: pkt.version, kind: "payment", origin: "staff", ref: "STAFF-NOTE-01" });
      assert.equal(ev.status, 200);
      await env.store.injectLocalEvent({ source: "simulator", eventId: "col-ev-1", kind: "conversation_ended", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { channel: "web" } });
      env.setNow(env.getNow() + DAY_MS + 1000);
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", pkt.ticket).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "simulator", eventId: "col-ev-1", kind: "conversation_ended", ticket: pkt.ticket, occurredAt: BASE_TIME, facts: { channel: "web" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(pkt.ticket).body.evidenceItems[0].origin, "staff");
    }
  },
  {
    id: "event",
    channel: "instagram",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const t = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-101", lang: "en", intent: "track", text: "Track NS-101" });
      const pkt = env.store.getCasePacket(t.body.ticket).body;
      const link = await env.store.issueChannelLink({ requestId: "evt-lnk", ticket: pkt.ticket, version: pkt.version, destination: "instagram" });
      const red = await env.store.redeemChannelLink({ requestId: "evt-red", code: link.body.code, pass: passA, channel: "instagram" });
      assert.equal(red.body.directive, "REPLY");
      const ev = await env.store.injectLocalEvent({ source: "simulator", eventId: "evt-1", kind: "appointment", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { channel: "instagram" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", pkt.ticket).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "simulator", eventId: "evt-1", kind: "appointment", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { channel: "instagram" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(pkt.ticket).body.ticket, pkt.ticket);
    }
  },
  {
    id: "personal",
    channel: "whatsapp",
    async run(env) {
      // Deny unknown/bad pass at entry
      const bad = await env.store.processTurn({ pass: "DEADBEEF0000", ticket: "", order: "NS-101", lang: "en", intent: "track", text: "Read my receipt", evidence: "", fault: "" });
      assert.equal(bad.body.state, "NEED_INFO");
      assert.equal(env.store.getCasePacket(bad.body.ticket).body.order, null);

      const passA = (await env.store.issuePass("A")).body.pass;
      const ok = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-102", lang: "en", intent: "track", text: "Track NS-102", evidence: "", fault: "" });
      const pkt = env.store.getCasePacket(ok.body.ticket).body;
      env.store.attachEvidence({ requestId: "pers-1", ticket: pkt.ticket, version: pkt.version, kind: "warranty", origin: "staff", ref: "MEMO-01" });
      await env.store.injectLocalEvent({ source: "simulator", eventId: "pers-ev-1", kind: "warranty_due", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", pkt.ticket).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "simulator", eventId: "pers-ev-1", kind: "warranty_due", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(pkt.ticket).body.evidenceItems[0].ref, "MEMO-01");
    }
  },
  {
    id: "staff",
    channel: "web",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const t1 = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-104", lang: "en", intent: "refund_dispute", evidence: "photo", text: "Third time asking! Partial refund" });
      assert.equal(t1.body.state, "QUEUED");
      const pkt = env.store.getCasePacket(t1.body.ticket).body;
      assert.equal(pkt.owner, "HUMAN");
      const graph = evaluateWorkflowGraph({ kind: "contact_tag", tags: ["needs-review"] });
      assert.equal(graph.rq_result, "review_required");
      await env.store.injectLocalEvent({ source: "simulator", eventId: "stf-1", kind: "deadline_warning", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { severity: "urgent", channel: "web" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE ticket = ?", pkt.ticket).one().status, "HELD");
      const dup = await env.store.injectLocalEvent({ source: "simulator", eventId: "stf-1", kind: "deadline_warning", ticket: pkt.ticket, occurredAt: env.getNow(), facts: { severity: "urgent", channel: "web" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(pkt.ticket).body.owner, "HUMAN");
    }
  },
  {
    id: "retention",
    channel: "whatsapp",
    async run(env) {
      const passA = (await env.store.issuePass("A")).body.pass;
      const t = await env.store.processTurn({ pass: passA, ticket: "", order: "NS-104", lang: "en", intent: "refund_status", text: "Check refund NS-104" });
      const ev = await env.store.injectLocalEvent({ source: "kipps_workflow", eventId: "ret-48h", kind: "refund_check", ticket: t.body.ticket, occurredAt: env.getNow(), facts: { order: "NS-104", ref: "RF-104", channel: "whatsapp" } });
      assert.equal(ev.status, 200);

      // Permission granted -> SIMULATED; then opt-out / missing permission -> HELD
      env.store.setPermission({ requestId: "ret-p1", customer: "A", channel: "whatsapp", purpose: "support", granted: 1 });
      const tickOk = env.store.tick();
      assert.equal(tickOk.dispatchSimulated, 1);

      // Opt-out suppresses marketing / anniversary
      await env.store.processTurn({ pass: passA, ticket: t.body.ticket, order: "", lang: "en", intent: "unknown", text: "STOP" });
      await env.store.injectLocalEvent({ source: "crm", eventId: "ret-bday", kind: "anniversary", ticket: t.body.ticket, occurredAt: env.getNow(), facts: { channel: "whatsapp" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status FROM dispatch WHERE kind = 'anniversary'").one().status, "HELD");

      const dup = await env.store.injectLocalEvent({ source: "kipps_workflow", eventId: "ret-48h", kind: "refund_check", ticket: t.body.ticket, occurredAt: env.getNow(), facts: { order: "NS-104", ref: "RF-104", channel: "whatsapp" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().getCasePacket(t.body.ticket).body.owner, "HUMAN");
    }
  },
  {
    id: "sales",
    channel: "whatsapp",
    async run(env) {
      const aud = listAudienceFixtures();
      assert.equal(aud.length, 4);
      const hotGraph = evaluateWorkflowGraph({ kind: "lead", facts: { segment: "hot" } });
      const warmGraph = evaluateWorkflowGraph({ kind: "lead", facts: { segment: "warm" } });
      const coldGraph = evaluateWorkflowGraph({ kind: "lead", facts: { segment: "cold" } });
      assert.equal(hotGraph.rq_result, "sales_warm_transfer_sim");
      assert.equal(warmGraph.rq_result, "catalog_flow_sim");
      assert.equal(coldGraph.rq_result, "held_unknown_permission");

      // Missing permission holds lead dispatch
      await env.store.injectLocalEvent({ source: "crm", eventId: "sale-1", kind: "lead", ticket: null, occurredAt: env.getNow(), facts: { customer: "B", segment: "hot", channel: "whatsapp" } });
      env.store.tick();
      assert.equal(env.sql.exec("SELECT status, reason FROM dispatch WHERE kind = 'lead'").one().status, "HELD");

      const dup = await env.store.injectLocalEvent({ source: "crm", eventId: "sale-1", kind: "lead", ticket: null, occurredAt: env.getNow(), facts: { customer: "B", segment: "hot", channel: "whatsapp" } });
      assert.equal(dup.body.duplicate, true);
      assert.equal(env.restart().sql.exec("SELECT COUNT(*) AS c FROM dispatch WHERE kind = 'lead'").one().c, 1);
    }
  }
];

// Project only synthetic, non-secret fields from the actual fixture database.
export const SCENARIO_PROFILES = profiles.map(({id,channel,run}) => ({
  id, channel,
  async run() {
    const env = createProfileEnv();
    const query = sql => env.sql.exec(sql).toArray();
    try {
      await run(env);
      return {
        id, channel,
        cases: query("SELECT id, state, owner, queue, intent FROM cases ORDER BY rowid"),
        events: query("SELECT actor,kind FROM events ORDER BY seq"),
        jobs: query("SELECT kind,status,reason FROM dispatch ORDER BY rowid"),
        bookings: query("SELECT resource,state FROM appointments"),
        evidence: query("SELECT kind,review FROM evidence")
      };
    } finally { env.raw.close(); }
  }
}));
