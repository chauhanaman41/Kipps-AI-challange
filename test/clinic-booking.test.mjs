import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { ClinicError, ClinicStoreCore } from "../src/clinic/store.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";

const TEST_SECRET = "sahyog-booking-test-secret-0123456";

function setupStore(nowStart = istDateTimeToUtcMs("2027-01-04", 9, 0)) {
  const handle = openClinicDatabase(":memory:");
  let now = nowStart;
  let seq = 0;
  const store = new ClinicStoreCore({
    sql: handle.sql,
    secret: TEST_SECRET,
    nowFn: () => now,
    idFn: (prefix) => `${prefix}-B${String(++seq).padStart(6, "0")}`
  });
  return {
    handle,
    store,
    getNow: () => now,
    setNow: (v) => {
      now = v;
    }
  };
}

function extractCode(reply, action = "BOOK") {
  const m = new RegExp(`\\b${action}\\s+(\\d{6})\\b`).exec(String(reply ?? ""));
  return m ? m[1] : null;
}

test("Stage B: enforces 30m lead time, Sunday closed, lunch excluded, morning/afternoon, horizon, and More times", () => {
  const { handle, store } = setupStore(istDateTimeToUtcMs("2027-01-04", 9, 0)); // Mon 9:00 AM IST
  try {
    const sess = store.issueSession({ alias: "A", requestId: "s-a1" });
    // Today morning at 09:00 AM IST -> 09:00 excluded (<30m lead); 09:30, 10:00, 10:30 offered
    const r1 = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      service: "CONSULT",
      preferredDate: "2027-01-04",
      preferredPeriod: "morning",
      intent: "list",
      requestId: "list-today-morn"
    });
    assert.equal(r1.action, "OFFER_SLOTS");
    assert.equal(r1.slots.length, 3);
    assert.equal(r1.slots[0].startAt, istDateTimeToUtcMs("2027-01-04", 9, 30));
    assert.equal(r1.hasMore, true);

    // More times -> advances to 11:00, 11:30
    const rMore = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: "More times",
      requestId: "list-more-morn"
    });
    assert.equal(rMore.action, "OFFER_SLOTS");
    assert.deepEqual(
      rMore.slots.map((s) => s.startAt),
      [istDateTimeToUtcMs("2027-01-04", 11, 0), istDateTimeToUtcMs("2027-01-04", 11, 30)]
    );

    // No HELD visits were created while simply browsing offers
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM visit").one().n, 0);

    // Afternoon slots start at 12:00 PM and skip 13:00-14:00 lunch break -> 12:00, 12:30, 14:00
    const rAft = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      preferredDate: "2027-01-04",
      preferredPeriod: "afternoon",
      intent: "list",
      requestId: "list-aft"
    });
    assert.deepEqual(
      rAft.slots.map((s) => s.startAt),
      [
        istDateTimeToUtcMs("2027-01-04", 12, 0),
        istDateTimeToUtcMs("2027-01-04", 12, 30),
        istDateTimeToUtcMs("2027-01-04", 14, 0)
      ]
    );

    // Sunday 2027-01-10 -> no slots, suggests Monday 2027-01-11
    const rSun = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      preferredDate: "2027-01-10",
      preferredPeriod: "any",
      intent: "list",
      requestId: "list-sun"
    });
    assert.equal(rSun.action, "NO_SLOTS");
    assert.equal(rSun.nextDate, "2027-01-11");

    // Beyond 13-day horizon (2027-01-18 is today+14) -> NO_SLOTS
    const rFar = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      preferredDate: "2027-01-18",
      intent: "list",
      requestId: "list-far"
    });
    assert.equal(rFar.action, "NO_SLOTS");

    // TEST service has 08:00-12:00 only -> afternoon on Mon 2027-01-05 returns NO_SLOTS
    const sessB = store.issueSession({ alias: "B", requestId: "s-b1" });
    const rTestAft = store.processTurn({
      source: "SIM",
      sessionId: sessB.sessionId,
      service: "TEST",
      preferredDate: "2027-01-05",
      preferredPeriod: "afternoon",
      intent: "list",
      requestId: "list-test-aft"
    });
    assert.equal(rTestAft.action, "NO_SLOTS");
  } finally {
    handle.close();
  }
});

test("Stage B: hold -> code withheld from storage/retry -> bare yes ignored -> 3 wrong codes release -> valid BOOK confirms", () => {
  const { handle, store, getNow, setNow } = setupStore(istDateTimeToUtcMs("2027-01-04", 9, 0));
  try {
    const sess = store.issueSession({ alias: "A", requestId: "sess-a" });
    store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      service: "CONSULT",
      preferredDate: "2027-01-05",
      preferredPeriod: "morning",
      intent: "list",
      requestId: "list-1"
    });

    // Hold choice 1
    const hold1 = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: "1",
      requestId: "hold-req-1"
    });
    assert.equal(hold1.action, "BOOK_HELD");
    const code1 = extractCode(hold1.reply, "BOOK");
    assert.ok(code1);
    assert.match(hold1.reply, /\b2027\b.*\bIST\b/);

    // Code NEVER persisted in DB tables!
    for (const table of ["receipt", "audit", "challenge"]) {
      const dump = JSON.stringify(handle.sql.exec(`SELECT * FROM ${table}`).toArray());
      assert.equal(dump.includes(code1), false, `${table} must not contain raw code`);
    }

    // Retry SAME requestId loses code and revokes prior challenge + hold
    const holdRetry = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: "1",
      requestId: "hold-req-1"
    });
    assert.equal(holdRetry.replayed, true);
    assert.equal(holdRetry.codeWithheld, true);
    assert.equal(holdRetry.reply.includes(code1), false);

    // Old code MUST fail now because retry revoked it
    const tryRevoked = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: `BOOK ${code1}`,
      requestId: "try-revoked-code"
    });
    assert.equal(tryRevoked.confirmed, false);

    // Re-pick slot 1 with new requestId for a fresh challenge
    const hold2 = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: "1",
      requestId: "hold-req-2"
    });
    const code2 = extractCode(hold2.reply, "BOOK");
    assert.ok(code2);

    // Bare YES / thank you must NOT confirm
    const bareYes = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: "yes thanks",
      requestId: "bare-yes-1"
    });
    assert.equal(bareYes.confirmed, false);
    assert.equal(bareYes.reply.includes(code2), false);

    // Wrong code attempt 1 & 2 keep attempt count persisted; wrong code 3 releases hold
    const wrongCode = code2 === "000000" ? "111111" : "000000";
    const w1 = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: `BOOK ${wrongCode}`, requestId: "w1" });
    assert.equal(w1.remainingAttempts, 2);
    assert.equal(w1.reply.includes(code2), false);
    const w2 = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: `BOOK ${wrongCode}`, requestId: "w2" });
    assert.equal(w2.remainingAttempts, 1);
    const w3 = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: `BOOK ${wrongCode}`, requestId: "w3" });
    assert.equal(w3.action, "HOLD_RELEASED");
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", hold2.visitId).one().status, "EXPIRED");

    // Re-hold, decline with NO releases immediately
    const hold3 = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: "1", requestId: "hold-req-3" });
    const declined = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: "NO", requestId: "decline-1" });
    assert.equal(declined.action, "DECLINED");
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", hold3.visitId).one().status, "EXPIRED");

    // Advance past 1-minute sliding rate window after rapid retries, then test readback failure & confirmation
    setNow(getNow() + 65000);
    // Re-hold slot 1, readback failure aborts cleanly, then clean BOOK confirms
    const hold4 = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: "1", requestId: "hold-req-4" });
    const code4 = extractCode(hold4.reply, "BOOK");
    assert.throws(
      () => store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: `BOOK ${code4}`, requestId: "book-fault" }, { faults: { readbackMismatch: true } }),
      (err) => err instanceof ClinicError && err.code === "READBACK_MISMATCH"
    );
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", hold4.visitId).one().status, "HELD");

    const booked = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: `BOOK ${code4}`,
      requestId: "book-ok"
    });
    assert.equal(booked.action, "BOOK_CONFIRMED");
    assert.equal(booked.confirmed, true);
    assert.match(booked.reply, /\bIST\b/);
    assert.match(booked.reply, /10 minutes early/);

    // Repeated BOOK <code> beyond 10s receipt window stays idempotent (zero double booking!)
    setNow(getNow() + 20000);
    const repeatBook = store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      text: `BOOK ${code4}`,
      requestId: "book-repeat-after-10s"
    });
    assert.equal(repeatBook.confirmed, true);
    assert.equal(repeatBook.visitId, booked.visitId);
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM visit WHERE status = 'BOOKED'").one().n, 1);
  } finally {
    handle.close();
  }
});

test("Stage B: concurrent race on disk SQLite prevents double hold and cross-resource alias overlap", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-race-"));
  const dbPath = path.join(dir, "race.sqlite");
  const now = istDateTimeToUtcMs("2027-01-05", 8, 0);
  const h1 = openClinicDatabase(dbPath);
  const h2 = openClinicDatabase(dbPath);
  try {
    const s1 = new ClinicStoreCore({ sql: h1.sql, secret: TEST_SECRET, nowFn: () => now });
    const s2 = new ClinicStoreCore({ sql: h2.sql, secret: TEST_SECRET, nowFn: () => now });
    const sessA = s1.issueSession({ alias: "A", requestId: "race-a" });
    const sessB = s2.issueSession({ alias: "B", requestId: "race-b" });

    s1.processTurn({ source: "SIM", sessionId: sessA.sessionId, service: "CONSULT", preferredDate: "2027-01-06", preferredPeriod: "morning", requestId: "l-a" });
    s2.processTurn({ source: "SIM", sessionId: sessB.sessionId, service: "CONSULT", preferredDate: "2027-01-06", preferredPeriod: "morning", requestId: "l-b" });

    // First caller wins slot 1 (09:00)
    const holdA = s1.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: "1", requestId: "pick-a" });
    assert.equal(holdA.action, "BOOK_HELD");
    const codeA = extractCode(holdA.reply, "BOOK");

    // Second caller also picks choice 1 from stale offer -> gracefully refreshed without crashing!
    const holdB = s2.processTurn({ source: "SIM", sessionId: sessB.sessionId, text: "1", requestId: "pick-b" });
    assert.equal(holdB.action, "SLOT_TAKEN_REFRESHED");
    assert.equal(holdB.slots.some((sl) => sl.startAt === holdA.startAt), false);

    // Alias A confirms 09:00-09:30 CONSULT, then asks for TEST on 2027-01-06 -> 09:00 & 09:15 LAB1 excluded!
    s1.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: `BOOK ${codeA}`, requestId: "book-a" });
    const testSlotsA = s1.processTurn({
      source: "SIM",
      sessionId: sessA.sessionId,
      service: "TEST",
      preferredDate: "2027-01-06",
      preferredPeriod: "morning",
      requestId: "test-a-list"
    });
    assert.equal(
      testSlotsA.slots.some((sl) => sl.startAt < holdA.endAt && sl.endAt > holdA.startAt),
      false
    );
  } finally {
    h1.close();
    h2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Stage B: supervisor block/unblock, RBAC, failed move preserves original, successful move & cancel", () => {
  const { handle, store } = setupStore(istDateTimeToUtcMs("2027-01-04", 8, 0));
  try {
    const sessA = store.issueSession({ alias: "A", requestId: "s-a" });
    store.processTurn({ source: "SIM", sessionId: sessA.sessionId, service: "CONSULT", preferredDate: "2027-01-05", preferredPeriod: "morning", requestId: "l1" });
    const h1 = store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: "1", requestId: "h1" });
    const b1 = store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: `BOOK ${extractCode(h1.reply, "BOOK")}`, requestId: "c1" });

    // Reception cannot block (403); Supervisor cannot block occupied slot (409); Supervisor can block open slot
    assert.throws(
      () => store.executeStaffCommand({ role: "RECEPTION", action: "block", resource: "ROOM1", startAt: h1.startAt + 3600000, endAt: h1.startAt + 5400000, requestId: "blk-rec" }),
      (err) => err instanceof ClinicError && err.status === 403
    );
    assert.throws(
      () => store.executeStaffCommand({ role: "SUPERVISOR", action: "block", resource: "ROOM1", startAt: h1.startAt, endAt: h1.endAt, requestId: "blk-occ" }),
      (err) => err instanceof ClinicError && err.status === 409 && err.code === "BLOCK_OCCUPIED_CONFLICT"
    );
    const blk = store.executeStaffCommand({
      role: "SUPERVISOR",
      action: "block",
      resource: "ROOM1",
      startAt: istDateTimeToUtcMs("2027-01-06", 9, 0),
      endAt: istDateTimeToUtcMs("2027-01-06", 9, 30),
      reason: "Maintenance",
      requestId: "blk-ok"
    });
    assert.equal(blk.ok, true);

    // Move flow: CHANGE -> date (blocked 09:00 excluded) -> pick choice 1 (09:30)
    const askDate = store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: "CHANGE", requestId: "chg-1" });
    assert.equal(askDate.action, "ASK_DATE_PERIOD");

    const moveList = store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: "2027-01-06 morning", requestId: "chg-date" });
    assert.equal(moveList.action, "OFFER_SLOTS");
    assert.equal(moveList.slots[0].startAt, istDateTimeToUtcMs("2027-01-06", 9, 30));

    const holdMove = store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: "1", requestId: "hold-move" });
    assert.equal(holdMove.action, "MOVE_HELD");
    const moveCode = extractCode(holdMove.reply, "MOVE");

    // Failed move keeps original BOOKED visit completely intact
    assert.throws(
      () => store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: `MOVE ${moveCode}`, requestId: "move-fail" }, { faults: { failMove: true } }),
      (err) => err instanceof ClinicError && err.code === "INJECTED_MOVE_FAILURE"
    );
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", b1.visitId).one().status, "BOOKED");

    // Successful MOVE transitions old -> MOVED and new -> BOOKED
    const moved = store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: `MOVE ${moveCode}`, requestId: "move-ok" });
    assert.equal(moved.action, "MOVE_CONFIRMED");
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", b1.visitId).one().status, "MOVED");
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", moved.visitId).one().status, "BOOKED");

    // Cancel flow frees slot & sets enquiry WITHDRAWN
    const cancelPrompt = store.processTurn({ source: "SIM", sessionId: sessA.sessionId, text: "CANCEL", requestId: "can-1" });
    assert.equal(cancelPrompt.action, "CANCEL_CHALLENGE");
    const cancelDone = store.processTurn({
      source: "SIM",
      sessionId: sessA.sessionId,
      text: `CANCEL ${extractCode(cancelPrompt.reply, "CANCEL")}`,
      requestId: "can-2"
    });
    assert.equal(cancelDone.action, "CANCEL_CONFIRMED");
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", moved.visitId).one().status, "CANCELLED");
    assert.equal(handle.sql.exec("SELECT status FROM enquiry WHERE id = ?", moved.enquiryId).one().status, "WITHDRAWN");
  } finally {
    handle.close();
  }
});
