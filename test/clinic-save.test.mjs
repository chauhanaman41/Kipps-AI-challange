import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { CLINIC_SCHEMA_VERSION } from "../src/clinic/schema.mjs";
import { ClinicError, ClinicStoreCore } from "../src/clinic/store.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";

const TEST_SECRET = "sahyog-test-secret-key-0123456789";

function createTestStore(nowStart = istDateTimeToUtcMs("2027-01-04", 8, 0)) {
  const handle = openClinicDatabase(":memory:");
  let now = nowStart;
  let seq = 0;
  const store = new ClinicStoreCore({
    sql: handle.sql,
    secret: TEST_SECRET,
    nowFn: () => now,
    idFn: (prefix) => `${prefix}-T${String(++seq).padStart(6, "0")}`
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

test("Stage A: initializes clinic schema with testers A-E, ROOM1/LAB1, and PAUSED mode", () => {
  const { handle, store } = createTestStore();
  try {
    const h1 = store.getHealth();
    assert.equal(h1.ok, true);
    assert.equal(h1.schema, CLINIC_SCHEMA_VERSION);
    assert.equal(h1.mode, "PAUSED");
    assert.equal(h1.externalDelivery, "DISABLED_LOCAL_ONLY");
    assert.deepEqual(
      h1.resources.map((r) => [r.id, r.service, r.duration_min]),
      [
        ["LAB1", "TEST", 15],
        ["ROOM1", "CONSULT", 30]
      ]
    );
    const testers = handle.sql.exec("SELECT alias FROM tester ORDER BY alias ASC").toArray();
    assert.deepEqual(
      testers.map((t) => t.alias),
      ["A", "B", "C", "D", "E"]
    );
    // Restart/re-init idempotently keeps rows intact
    const h2 = store.getHealth();
    assert.equal(h2.schema, CLINIC_SCHEMA_VERSION);
  } finally {
    handle.close();
  }
});

test("Stage A: rejects non-v1 clinic schema fail-closed", () => {
  const handle = openClinicDatabase(":memory:");
  try {
    handle.sql.exec("CREATE TABLE clinic_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    handle.sql.exec("INSERT INTO clinic_meta VALUES ('schema', '99')");
    const store = new ClinicStoreCore({ sql: handle.sql, secret: TEST_SECRET });
    assert.throws(() => store.getHealth(), /Unsupported clinic schema version: 99/);
  } finally {
    handle.close();
  }
});

test("Stage A: saves enquiry from DESK, replays requestId idempotently, and rejects conflicting reuse", () => {
  const { handle, store } = createTestStore();
  try {
    const res1 = store.processTurn({
      source: "DESK",
      channel: "DESK",
      alias: "A",
      service: "CONSULT",
      requestCode: "REQ-101",
      intent: "save",
      requestId: "desk-save-1",
      staffId: "REC1"
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.action, "SAVED_ENQUIRY");
    assert.match(res1.enquiryId, /^CE-/);

    const replay = store.processTurn({
      source: "DESK",
      channel: "DESK",
      alias: "A",
      service: "CONSULT",
      requestCode: "REQ-101",
      intent: "save",
      requestId: "desk-save-1",
      staffId: "REC1"
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.enquiryId, res1.enquiryId);

    // Same requestId with different payload must fail with 409
    assert.throws(
      () =>
        store.processTurn({
          source: "DESK",
          channel: "DESK",
          alias: "A",
          service: "TEST",
          requestCode: "REQ-999",
          intent: "save",
          requestId: "desk-save-1",
          staffId: "REC1"
        }),
      (err) => err instanceof ClinicError && err.status === 409 && err.code === "REQUEST_ID_CONFLICT"
    );

    const enquiries = handle.sql.exec("SELECT * FROM enquiry").toArray();
    assert.equal(enquiries.length, 1);
  } finally {
    handle.close();
  }
});

test("Stage A: session pass auth isolates aliases, never stores raw pass, and rejects foreign/revoked passes", () => {
  const { handle, store, getNow, setNow } = createTestStore();
  try {
    const issued = store.issueSession({ alias: "B", preferredLang: "hi", requestId: "sess-b-1" });
    assert.equal(issued.alias, "B");
    assert.match(issued.pass, /^[0-9A-F]{12}$/);

    // Verify DB never stores raw pass plaintext
    const sessRow = handle.sql.exec("SELECT * FROM session WHERE id = ?", issued.sessionId).one();
    assert.notEqual(sessRow.pass_digest, issued.pass);
    assert.equal(JSON.stringify(sessRow).includes(issued.pass), false);

    // Foreign/wrong pass does NOT authenticate or create an enquiry
    const bad = store.processTurn({
      source: "WA",
      channel: "WA",
      text: "DEMO FFFFFFFFFFFF consult",
      alias: "B", // Must be ignored for WA without valid pass!
      requestId: "wa-bad-pass"
    });
    assert.equal(bad.authenticated, false);
    assert.equal(bad.action, "NEED_IDENTITY");
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM enquiry").one().n, 0);

    // Valid pass works without trusting caller-supplied alias
    const good = store.processTurn({
      source: "WA",
      channel: "WA",
      text: `${issued.commandToken} consultation`,
      requestId: "wa-good-pass"
    });
    assert.equal(good.authenticated, true);
    assert.equal(good.alias, "B");
    assert.equal(good.action, "SAVED_ENQUIRY");

    // Repeated save beyond 10s receipt window still keeps only 1 active enquiry for (B, CONSULT)
    setNow(getNow() + 25000);
    const repeat = store.processTurn({
      source: "WA",
      channel: "WA",
      sessionId: issued.sessionId,
      intent: "save",
      service: "CONSULT",
      requestId: "wa-repeat-beyond-10s"
    });
    assert.equal(repeat.enquiryId, good.enquiryId);
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM enquiry WHERE alias = 'B'").one().n, 1);

    // Audit & receipt must NEVER store raw pass
    const auditDump = JSON.stringify(handle.sql.exec("SELECT * FROM audit").toArray());
    const receiptDump = JSON.stringify(handle.sql.exec("SELECT * FROM receipt").toArray());
    assert.equal(auditDump.includes(issued.pass), false);
    assert.equal(receiptDump.includes(issued.pass), false);

    // Short-TTL session expires deterministically
    const shortSess = store.issueSession({ alias: "D", ttlMs: 60000, requestId: "sess-d-short" });
    setNow(getNow() + 61000);
    const expiredRes = store.processTurn({
      source: "WA",
      channel: "WA",
      text: `${shortSess.commandToken} consult`,
      requestId: "wa-expired-pass"
    });
    assert.equal(expiredRes.authenticated, false);
    assert.equal(expiredRes.action, "NEED_IDENTITY");

    // Revoke session cleanly blocks subsequent access
    store.pauseAndRevokeSessions(getNow());
    const afterRevoke = store.processTurn({
      source: "WA",
      channel: "WA",
      text: `${issued.commandToken} test`,
      requestId: "wa-after-revoke"
    });
    assert.equal(afterRevoke.authenticated, false);
    assert.equal(afterRevoke.action, "NEED_IDENTITY");
  } finally {
    handle.close();
  }
});

test("Stage A: injected transaction fault rolls back cleanly without orphan state", () => {
  const { handle, store } = createTestStore();
  try {
    assert.throws(
      () =>
        store.executeStaffCommand(
          {
            role: "RECEPTION",
            staffId: "REC1",
            action: "note",
            enquiryId: "NON_EXISTENT",
            note: "test",
            requestId: "cmd-fail-1"
          }
        ),
      /Enquiry not found/
    );
    const enq = store.processTurn({
      source: "DESK",
      alias: "C",
      service: "TEST",
      intent: "save",
      requestId: "c-save-1"
    });
    assert.throws(
      () =>
        store.executeStaffCommand(
          { role: "RECEPTION", staffId: "REC1", action: "waitlist", enquiryId: enq.enquiryId, requestId: "c-wl-fault" },
          { faults: { failAfterWrite: true } }
        ),
      /Injected staff command failure/
    );
    // Enquiry must still be OPEN, not WAITLISTED, and no receipt written for failed command
    assert.equal(handle.sql.exec("SELECT status FROM enquiry WHERE id = ?", enq.enquiryId).one().status, "OPEN");
    assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM receipt WHERE request_id = 'c-wl-fault'").one().n, 0);
  } finally {
    handle.close();
  }
});
