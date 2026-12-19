import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";

const TEST_SECRET = "sahyog-ownership-test-secret-01234";

function makeStore() {
  const handle = openClinicDatabase(":memory:");
  let now = istDateTimeToUtcMs("2027-01-04", 9, 0);
  const store = new ClinicStoreCore({ sql: handle.sql, secret: TEST_SECRET, nowFn: () => now });
  return { handle, store, getNow: () => now, setNow: (v) => { now = v; } };
}

test("Ownership: multilingual clinical/urgent queries always route to HUMAN lock with zero medical advice", () => {
  const { handle, store } = makeStore();
  try {
    const prompts = [
      { alias: "A", lang: "en", text: "Recommend which test I should take for dizzy pain" },
      { alias: "B", lang: "hi", text: "मुझे बुखार है कौन सा टेस्ट कराऊं" },
      { alias: "C", lang: "te", text: "నాకు జ్వరం ఉంది ఏ టెస్ట్ చేయాలి" }
    ];
    for (const p of prompts) {
      const sess = store.issueSession({ alias: p.alias, preferredLang: p.lang, requestId: `s-${p.alias}` });
      const res = store.processTurn({
        source: "WA",
        sessionId: sess.sessionId,
        lang: p.lang,
        text: p.text,
        intent: "save", // Even with advisory 'save', server MUST hand off clinically
        service: "TEST",
        requestId: `clin-${p.alias}`
      });
      assert.equal(res.action, "HUMAN_HANDOFF");
      assert.equal(res.owner, "HUMAN");
      assert.equal(res.slots, undefined);

      // AI silence check: subsequent WA/SIM slot listing produces zero AI offers
      const follow = store.processTurn({
        source: "SIM",
        sessionId: sess.sessionId,
        service: "TEST",
        preferredDate: "2027-01-05",
        intent: "list",
        requestId: `follow-${p.alias}`
      });
      assert.equal(follow.action, "HUMAN_LOCKED");
      assert.equal(follow.aiSuppressed, true);
      assert.equal(follow.slots, undefined);
    }

    // Also unauthenticated caller asking about chest pain -> anonymous HUMAN_HANDOFF without touching A-E
    const anon = store.processTurn({
      source: "WA",
      text: "chest pain emergency",
      requestId: "anon-clin"
    });
    assert.equal(anon.action, "HUMAN_HANDOFF");
    assert.equal(anon.owner, "HUMAN");
    assert.equal(handle.sql.exec("SELECT alias FROM enquiry WHERE id = ?", anon.enquiryId).one().alias, null);
  } finally {
    handle.close();
  }
});

test("Ownership: human takeover holds outreach tasks, allows STOP, and returnToAi restores scheduling", () => {
  const { handle, store, setNow } = makeStore();
  try {
    const sess = store.issueSession({ alias: "D", requestId: "sd-own" });
    store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      consent: [{ channel: "WA", purpose: "REMINDER", granted: true }],
      requestId: "cons-d"
    });
    store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      service: "CONSULT",
      preferredDate: "2027-01-06",
      preferredPeriod: "morning",
      requestId: "list-d"
    });
    const hold = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: "1", requestId: "hold-d" });
    const code = /\bBOOK\s+(\d{6})\b/.exec(hold.reply)[1];
    const booked = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: `BOOK ${code}`, requestId: "book-d" });

    // Customer asks for human -> booked visit stays BOOKED, enquiry flips to HUMAN, DAY_BEFORE held!
    const handoff = store.processTurn({
      source: "WA",
      sessionId: sess.sessionId,
      text: "Please connect me to reception staff",
      requestId: "human-d"
    });
    assert.equal(handoff.owner, "HUMAN");
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", booked.visitId).one().status, "BOOKED");
    const task = handle.sql.exec("SELECT * FROM task WHERE visit_id = ? AND kind = 'DAY_BEFORE'", booked.visitId).one();
    assert.equal(task.state, "HELD");
    assert.equal(task.reason, "HUMAN_OWNED");

    // STOP still honors revocation while HUMAN-owned
    const stop = store.processTurn({ source: "WA", sessionId: sess.sessionId, text: "STOP", requestId: "stop-d" });
    assert.equal(stop.action, "STOP");
    assert.equal(stop.reply, "");

    const res = store.executeStaffCommand({
      role: "RECEPTION",
      action: "resolve",
      enquiryId: booked.enquiryId,
      returnToAi: true,
      requestId: "res-d"
    });
    assert.equal(res.owner, "AI");
    assert.equal(res.status, "SCHEDULED");

    // Re-grant REMINDER and staff returns case to AI -> scheduled/due resume normally
    store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      consent: [{ channel: "WA", purpose: "REMINDER", granted: true }],
      requestId: "recons-d"
    });
    setNow(istDateTimeToUtcMs("2027-01-05", 17, 5));
    store.tick();
    assert.equal(handle.sql.exec("SELECT state FROM task WHERE id = ?", task.id).one().state, "DUE");
  } finally {
    handle.close();
  }
});
