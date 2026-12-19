import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { ClinicError, ClinicStoreCore } from "../src/clinic/store.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";

const TEST_SECRET = "sahyog-tasks-test-secret-012345678";

function setupEnv(nowStart = istDateTimeToUtcMs("2027-01-04", 9, 0)) {
  const handle = openClinicDatabase(":memory:");
  let now = nowStart;
  let seq = 0;
  const store = new ClinicStoreCore({
    sql: handle.sql,
    secret: TEST_SECRET,
    nowFn: () => now,
    idFn: (prefix) => `${prefix}-K${String(++seq).padStart(6, "0")}`
  });
  return {
    handle,
    store,
    getNow: () => now,
    setNow: (v) => {
      now = v;
    },
    advanceMin: (m) => {
      now += m * 60000;
    }
  };
}

function extractCode(reply, action = "BOOK") {
  const m = new RegExp(`\\b${action}\\s+(\\d{6})\\b`).exec(String(reply ?? ""));
  return m ? m[1] : null;
}

function bookVisit({ store, sessionId, service, dateStr, period, reqPrefix }) {
  store.processTurn({
    source: "SIM",
    sessionId,
    service,
    preferredDate: dateStr,
    preferredPeriod: period,
    intent: "list",
    requestId: `${reqPrefix}-list`
  });
  const hold = store.processTurn({ source: "SIM", sessionId, text: "1", requestId: `${reqPrefix}-hold` });
  const code = extractCode(hold.reply, "BOOK");
  return store.processTurn({ source: "SIM", sessionId, text: `BOOK ${code}`, requestId: `${reqPrefix}-book` });
}

test("Stage C: same-day skips DAY_BEFORE, future booking triggers DAY_BEFORE at 17:00 IST, gated by consent & STOP", () => {
  const { handle, store, setNow } = setupEnv(istDateTimeToUtcMs("2027-01-04", 9, 0));
  try {
    const sessA = store.issueSession({ alias: "A", requestId: "sa" });
    // Same-day booking -> NO DAY_BEFORE task
    const sameDay = bookVisit({ store, sessionId: sessA.sessionId, service: "CONSULT", dateStr: "2027-01-04", period: "morning", reqPrefix: "sd" });
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM task WHERE visit_id = ? AND kind = 'DAY_BEFORE'", sameDay.visitId).one().n, 0);

    // Future-day booking for alias B on 2027-01-06 -> DAY_BEFORE scheduled for 2027-01-05 17:00 IST
    let sessB = store.issueSession({ alias: "B", requestId: "sb" });
    const future = bookVisit({ store, sessionId: sessB.sessionId, service: "TEST", dateStr: "2027-01-06", period: "morning", reqPrefix: "fb" });
    const dayBefore = handle.sql.exec("SELECT * FROM task WHERE visit_id = ? AND kind = 'DAY_BEFORE'", future.visitId).one();
    assert.equal(dayBefore.state, "SCHEDULED");
    assert.equal(dayBefore.due_at, istDateTimeToUtcMs("2027-01-05", 17, 0));

    // At 2027-01-05 17:05 IST without permission -> tick moves task to HELD (NO_PERMISSION)
    setNow(istDateTimeToUtcMs("2027-01-05", 17, 5));
    sessB = store.issueSession({alias:"B",requestId:"fresh-b"});
    store.tick();
    assert.equal(handle.sql.exec("SELECT state, reason FROM task WHERE id = ?", dayBefore.id).one().state, "HELD");

    // Attempting disposition SENT_SIMULATED while HELD fails closed with 409!
    assert.throws(
      () => store.executeStaffCommand({ role: "RECEPTION", action: "disposition", taskId: dayBefore.id, disposition: "SENT_SIMULATED", requestId: "d-blocked" }),
      (err) => err instanceof ClinicError && err.status === 409 && err.code === "OUTREACH_GATE_BLOCKED"
    );

    // Grant REMINDER consent -> next tick re-evaluates to DUE! (and consent repeat stays idempotent)
    store.processTurn({
      source: "SIM",
      sessionId: sessB.sessionId,
      intent: "consent",
      consent: [{ channel: "WA", purpose: "REMINDER", granted: true }],
      requestId: "consent-b1"
    });
    store.processTurn({
      source: "SIM",
      sessionId: sessB.sessionId,
      intent: "consent",
      consent: [{ channel: "WA", purpose: "REMINDER", granted: true }],
      requestId: "consent-b2"
    });
    assert.equal(handle.sql.exec("SELECT state FROM task WHERE id = ?", dayBefore.id).one().state, "DUE");

    // STOP revokes everything immediately and moves DUE task back to HELD
    store.processTurn({ source: "SIM", sessionId: sessB.sessionId, text: "STOP", requestId: "stop-b" });
    assert.equal(handle.sql.exec("SELECT state, reason FROM task WHERE id = ?", dayBefore.id).one().reason, "PERMISSION_REVOKED");
  } finally {
    handle.close();
  }
});

test("Stage C: clinical query hands off to HUMAN and locks AI automation, STOP still works", () => {
  const { handle, store } = setupEnv();
  try {
    const sess = store.issueSession({ alias: "C", requestId: "sc" });
    const clin = store.processTurn({
      source: "WA",
      sessionId: sess.sessionId,
      text: "Which blood test should I take for chest fever?",
      requestId: "clin-1"
    });
    assert.equal(clin.action, "HUMAN_HANDOFF");
    assert.equal(clin.owner, "HUMAN");
    assert.equal(clin.status, "NEEDS_REVIEW");

    // Raw clinical symptom text must NOT appear in audit
    const auditText = JSON.stringify(handle.sql.exec("SELECT * FROM audit").toArray());
    assert.equal(auditText.includes("chest fever"), false);

    // Further WA booking attempt on human-owned enquiry produces NO AI offers
    const locked = store.processTurn({
      source: "WA",
      sessionId: sess.sessionId,
      service: "TEST",
      preferredDate: "2027-01-05",
      intent: "list",
      requestId: "locked-list"
    });
    assert.equal(locked.action, "HUMAN_LOCKED");
    assert.equal(locked.aiSuppressed, true);
    assert.equal(locked.slots, undefined);

    // STOP still works on human-owned tester account
    const stopped = store.processTurn({ source: "WA", sessionId: sess.sessionId, text: "STOP", requestId: "stop-c" });
    assert.equal(stopped.action, "STOP");

    // Reception verifyManual + resolve returns or completes enquiry
    const verified = store.executeStaffCommand({ role: "RECEPTION", action: "verifyManual", enquiryId: clin.enquiryId, requestId: "ver-c" });
    assert.ok(verified.manualVerifiedAt);
    const resolved = store.executeStaffCommand({ role: "RECEPTION", action: "resolve", enquiryId: clin.enquiryId, returnToAi: false, requestId: "res-c" });
    assert.equal(resolved.status, "COMPLETE");
  } finally {
    handle.close();
  }
});

test("Stage C: NO_SHOW gate (<15m blocked, >=15m creates NO_SHOW_REBOOK), REBOOK, and supervisor attendance correction", () => {
  const { handle, store, setNow } = setupEnv(istDateTimeToUtcMs("2027-01-04", 9, 0));
  try {
    const sessD = store.issueSession({ alias: "D", requestId: "sd" });
    store.processTurn({
      source: "SIM",
      sessionId: sessD.sessionId,
      consent: [{ channel: "WA", purpose: "REBOOK", granted: true }],
      requestId: "consent-d"
    });
    const booked = bookVisit({ store, sessionId: sessD.sessionId, service: "CONSULT", dateStr: "2027-01-05", period: "morning", reqPrefix: "d" });

    // 10m after start -> ATTENDANCE_REVIEW NOT triggered and markNoShow rejected 409!
    setNow(booked.startAt + 10 * 60000);
    store.tick();
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM task WHERE kind = 'ATTENDANCE_REVIEW' AND visit_id = ?", booked.visitId).one().n, 0);
    assert.throws(
      () => store.executeStaffCommand({ role: "RECEPTION", action: "markNoShow", visitId: booked.visitId, requestId: "ns-early" }),
      (err) => err instanceof ClinicError && err.status === 409 && err.code === "TOO_EARLY_FOR_NO_SHOW"
    );

    // At +15m -> tick surfaces ATTENDANCE_REVIEW ONLY (never auto NO_SHOW!)
    setNow(booked.startAt + 15 * 60000);
    store.tick();
    assert.equal(handle.sql.exec("SELECT status FROM visit WHERE id = ?", booked.visitId).one().status, "BOOKED");
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM task WHERE kind = 'ATTENDANCE_REVIEW' AND visit_id = ?", booked.visitId).one().n, 1);

    // Reception explicitly marks NO_SHOW -> NO_SHOW_REBOOK task becomes DUE
    const ns = store.executeStaffCommand({ role: "RECEPTION", action: "markNoShow", visitId: booked.visitId, requestId: "ns-ok" });
    assert.equal(ns.status, "NO_SHOW");
    assert.equal(ns.taskState, "DUE");

    // Supervisor can correct mistaken NO_SHOW back to CHECKED_IN and supersede NO_SHOW_REBOOK
    const corr = store.executeStaffCommand({ role: "SUPERVISOR", action: "correctAttendance", visitId: booked.visitId, newStatus: "CHECKED_IN", reason: "Signed register", requestId: "corr-1" });
    assert.equal(corr.status, "CHECKED_IN");
    assert.equal(handle.sql.exec("SELECT state, reason FROM task WHERE id = ?", ns.taskId).one().reason, "ATTENDANCE_CORRECTED");

    // On another visit for E, test REBOOK flow after real NO_SHOW
    let sessE = store.issueSession({ alias: "E", requestId: "se" });
    const bookedE = bookVisit({ store, sessionId: sessE.sessionId, service: "CONSULT", dateStr: "2027-01-06", period: "morning", reqPrefix: "e" });
    setNow(bookedE.startAt + 20 * 60000);
    store.executeStaffCommand({ role: "RECEPTION", action: "markNoShow", visitId: bookedE.visitId, requestId: "ns-e" });
    sessE = store.issueSession({alias:"E",requestId:"fresh-e"});
    const reb = store.processTurn({ source: "SIM", sessionId: sessE.sessionId, text: "REBOOK", requestId: "rebook-e" });
    assert.equal(reb.action, "ASK_DATE_PERIOD");
    const listE = store.processTurn({ source: "SIM", sessionId: sessE.sessionId, text: "2027-01-07 morning", requestId: "rebook-e-date" });
    assert.equal(listE.action, "OFFER_SLOTS");
  } finally {
    handle.close();
  }
});

test("Stage C: REPORT_READY, 48h escalation, withdrawal review, RETEST recall, idle claim REVIEW, and >50 batch tick", () => {
  const { handle, store, setNow, advanceMin } = setupEnv(istDateTimeToUtcMs("2027-01-04", 8, 0));
  try {
    const sess = store.issueSession({ alias: "A", requestId: "s-rep" });
    store.processTurn({
      source: "SIM",
      sessionId: sess.sessionId,
      consent: [
        { channel: "WA", purpose: "REPORT", granted: true },
        { channel: "WA", purpose: "RETEST", granted: true }
      ],
      requestId: "cons-rep"
    });
    const bookedTest = bookVisit({ store, sessionId: sess.sessionId, service: "TEST", dateStr: "2027-01-04", period: "morning", reqPrefix: "rep" });

    // Cannot verify report before COMPLETED
    assert.throws(
      () => store.executeStaffCommand({ role: "RECEPTION", action: "verifyReport", visitId: bookedTest.visitId, verifiedRef: "LAB-99", requestId: "vr-early" }),
      (err) => err instanceof ClinicError && err.status === 409
    );

    store.executeStaffCommand({ role: "RECEPTION", action: "checkIn", visitId: bookedTest.visitId, requestId: "ci-1" });
    store.executeStaffCommand({ role: "RECEPTION", action: "complete", visitId: bookedTest.visitId, requestId: "cmp-1" });

    // Unbooked enquiry review after 30m check (using B)
    const unbookedEnq = store.processTurn({ source: "DESK", alias: "B", service: "CONSULT", intent: "save", requestId: "unb-b" });
    advanceMin(31);
    store.tick();
    assert.equal(
      handle.sql.exec("SELECT state FROM task WHERE enquiry_id = ? AND kind = 'UNBOOKED_REVIEW'", unbookedEnq.enquiryId).one().state,
      "DUE"
    );

    // Verify report + schedule future RETEST recall
    const rep = store.executeStaffCommand({
      role: "RECEPTION",
      action: "verifyReport",
      visitId: bookedTest.visitId,
      verifiedRef: "LAB-2027-01",
      requestId: "vr-ok"
    });
    assert.equal(rep.taskState, "DUE");

    // Claim task then leave idle 10m -> REVIEW!
    store.executeStaffCommand({ role: "RECEPTION", staffId: "REC-1", action: "claim", taskId: rep.taskId, requestId: "clm-1" });
    advanceMin(11);
    store.tick();
    assert.equal(handle.sql.exec("SELECT state, reason FROM task WHERE id = ?", rep.taskId).one().state, "REVIEW");

    // Supervisor withdrawReport after readiness surfaced -> creates REPORT_WITHDRAWAL_REVIEW
    const wd = store.executeStaffCommand({
      role: "SUPERVISOR",
      action: "withdrawReport",
      visitId: bookedTest.visitId,
      reason: "Lab sample re-run",
      requestId: "wd-rep"
    });
    assert.ok(wd.reviewTaskId);
    assert.equal(handle.sql.exec("SELECT state FROM task WHERE id = ?", wd.reviewTaskId).one().state, "REVIEW");

    // Future recall -> ticks DUE when dueDate reached -> tester replies BOOK AGAIN
    const recall = store.executeStaffCommand({
      role: "RECEPTION",
      action: "approveRecall",
      visitId: bookedTest.visitId,
      approvalRef: "DR-REC-1",
      dueDate: "2027-01-12",
      requestId: "rc-1"
    });
    assert.equal(recall.taskState, "SCHEDULED");
    setNow(istDateTimeToUtcMs("2027-01-12", 10, 5));
    store.tick();
    assert.equal(handle.sql.exec("SELECT state FROM task WHERE id = ?", recall.taskId).one().state, "DUE");

    const bookAgain = store.processTurn({ source: "WA", sessionId: store.issueSession({alias:"A",requestId:"fresh-a"}).sessionId, text: "BOOK AGAIN", requestId: "ba-1" });
    assert.equal(bookAgain.action, "RECALL_STARTED");
    assert.equal(bookAgain.service, "TEST");

    // 48h unacknowledged REPORT_READY escalates to REVIEW; supervisor revokeRecall supersedes RETEST
    const sessD48 = store.issueSession({ alias: "D", requestId: "sd-48" });
    store.processTurn({
      source: "SIM",
      sessionId: sessD48.sessionId,
      consent: [
        { channel: "WA", purpose: "REPORT", granted: true },
        { channel: "WA", purpose: "RETEST", granted: true }
      ],
      requestId: "cons-d48"
    });
    const bookedTest2 = bookVisit({ store, sessionId: sessD48.sessionId, service: "TEST", dateStr: "2027-01-13", period: "morning", reqPrefix: "rep2" });
    store.executeStaffCommand({ role: "RECEPTION", action: "checkIn", visitId: bookedTest2.visitId, requestId: "ci-2" });
    store.executeStaffCommand({ role: "RECEPTION", action: "complete", visitId: bookedTest2.visitId, requestId: "cmp-2" });
    const rep2 = store.executeStaffCommand({ role: "RECEPTION", action: "verifyReport", visitId: bookedTest2.visitId, verifiedRef: "LAB-48H", requestId: "vr-48h" });
    advanceMin(49 * 60);
    store.tick();
    assert.equal(handle.sql.exec("SELECT state, reason FROM task WHERE id = ?", rep2.taskId).one().reason, "UNACKNOWLEDGED_48H");

    const rec2 = store.executeStaffCommand({ role: "RECEPTION", action: "approveRecall", visitId: bookedTest2.visitId, approvalRef: "DR-REV-1", dueDate: "2027-01-20", requestId: "rc-2" });
    store.executeStaffCommand({ role: "SUPERVISOR", action: "revokeRecall", recallId: rec2.recallId, reason: "Duplicate test order", requestId: "rev-rc-2" });
    assert.equal(handle.sql.exec("SELECT state, reason FROM task WHERE id = ?", rec2.taskId).one().reason, "RECALL_REVOKED");

    // Verify >50 batch tick processing drains cleanly across batches
    for (let i = 0; i < 65; i += 1) {
      handle.sql.exec(
        `INSERT INTO task (id, visit_id, enquiry_id, alias, kind, milestone, due_at, expires_at, state, reason, draft, updated_at)
         VALUES (?, ?, ?, 'A', 'REPORT_READY', ?, ?, ?, 'SCHEDULED', '', 'Update ready', ?)`,
        `BATCH-${i}`,
        bookedTest.visitId,
        bookedTest.enquiryId,
        `m-${i}`,
        istDateTimeToUtcMs("2027-01-12", 9, 0),
        istDateTimeToUtcMs("2027-01-15", 0, 0),
        istDateTimeToUtcMs("2027-01-12", 10, 5)
      );
    }
    const tickRes = store.tick(istDateTimeToUtcMs("2027-01-12", 10, 5));
    assert.equal(tickRes.batches >= 2, true);
  } finally {
    handle.close();
  }
});
