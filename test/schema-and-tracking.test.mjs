import test from "node:test";
import assert from "node:assert/strict";
import { BASE_TIME, createDeterministicHelpers, createTestDb } from "./support/helpers.mjs";
import { decideTurn } from "../src/policy.mjs";

test("Schema and seed load 5 customers, 15 orders, 16 ledger rows, and 0 cases", () => {
  const { sql } = createTestDb(BASE_TIME);
  const customers = sql.exec("SELECT COUNT(*) AS c FROM customers").one().c;
  const orders = sql.exec("SELECT COUNT(*) AS c FROM orders").one().c;
  const ledger = sql.exec("SELECT COUNT(*) AS c FROM ledger").one().c;
  const cases = sql.exec("SELECT COUNT(*) AS c FROM cases").one().c;
  const returns = sql.exec("SELECT COUNT(*) AS c FROM returns").one().c;
  const passes = sql.exec("SELECT COUNT(*) AS c FROM passes").one().c;
  const mode = sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;

  assert.equal(customers, 5);
  assert.equal(orders, 15);
  assert.equal(ledger, 16);
  assert.equal(cases, 0);
  assert.equal(returns, 0);
  assert.equal(passes, 0);
  assert.equal(mode, "PAUSED");
});

test("T01 pure policy decision: A tracks NS-101 -> VERIFY_CUSTOMER with scan and ETA", () => {
  const { sql } = createTestDb(BASE_TIME);
  const helpers = createDeterministicHelpers();
  const order = sql.exec("SELECT * FROM orders WHERE id = 'NS-101' AND customer = 'A'").one();
  const ledger = sql.exec("SELECT * FROM ledger WHERE order_id = 'NS-101'").toArray();

  const decision = decideTurn({
    now: BASE_TIME,
    input: { pass: "A1B2C3D4E5F6", ticket: "", order: "NS-101", lang: "en", intent: "track", text: "Track NS-101", evidence: "", fault: "" },
    auth: { hasPass: true, validPass: true, customer: "A", passDigest: "digest-a" },
    currentCase: null,
    snapshot: { order, ledger, returnRow: null, activeIncident: null, faultFlags: {} },
    helpers
  });

  assert.equal(decision.nextState, "VERIFY_CUSTOMER");
  assert.equal(decision.owner, "AI");
  assert.equal(decision.queue, "FULFILMENT");
  assert.equal(decision.directive, "REPLY");
  assert.equal(decision.proof.type, "TRACK");
  assert.equal(decision.proof.orderVersion, 1);
  assert.equal(decision.proof.snapshot.status, "SHIPPED");
  assert.ok(decision.due > BASE_TIME);
});

test("T11 pure policy decision: foreign NS-202 and unknown NS-999 yield indistinguishable miss replies and escalate on 2nd miss", () => {
  const { sql } = createTestDb(BASE_TIME);
  const helpers = createDeterministicHelpers();

  const foreignOrder = sql.exec("SELECT * FROM orders WHERE id = 'NS-202' AND customer = 'A'").toArray()[0] ?? null;
  const missingOrder = sql.exec("SELECT * FROM orders WHERE id = 'NS-999' AND customer = 'A'").toArray()[0] ?? null;
  assert.equal(foreignOrder, null);
  assert.equal(missingOrder, null);

  const d1Foreign = decideTurn({
    now: BASE_TIME,
    input: { pass: "A1B2C3D4E5F6", ticket: "", order: "NS-202", lang: "en", intent: "track", text: "Track NS-202", evidence: "", fault: "" },
    auth: { hasPass: true, validPass: true, customer: "A", passDigest: "digest-a" },
    currentCase: null,
    snapshot: { order: foreignOrder, ledger: [], returnRow: null, activeIncident: null, faultFlags: {} },
    helpers
  });

  const d1Missing = decideTurn({
    now: BASE_TIME,
    input: { pass: "A1B2C3D4E5F6", ticket: "", order: "NS-999", lang: "en", intent: "track", text: "Track NS-999", evidence: "", fault: "" },
    auth: { hasPass: true, validPass: true, customer: "A", passDigest: "digest-a" },
    currentCase: null,
    snapshot: { order: missingOrder, ledger: [], returnRow: null, activeIncident: null, faultFlags: {} },
    helpers
  });

  assert.equal(d1Foreign.nextState, "NEED_INFO");
  assert.equal(d1Missing.nextState, "NEED_INFO");
  assert.equal(d1Foreign.attempts, 1);
  assert.equal(d1Missing.attempts, 1);
  assert.deepEqual(d1Foreign.segments, d1Missing.segments);
  assert.equal(d1Foreign.directive, "REPLY");

  const d2 = decideTurn({
    now: BASE_TIME + 15000,
    input: { pass: "A1B2C3D4E5F6", ticket: "RI-000000000001", order: "NS-999", lang: "en", intent: "track", text: "Track NS-999", evidence: "", fault: "" },
    auth: { hasPass: true, validPass: true, customer: "A", passDigest: "digest-a" },
    currentCase: {
      id: "RI-000000000001",
      customer: "A",
      order_id: null,
      intent: "track",
      lang: "en",
      issue: "Order verification pending.",
      state: "NEED_INFO",
      owner: "AI",
      queue: "SUPPORT",
      attempts: 1,
      need: "ORDER",
      reasons: "[]",
      due: d1Foreign.due,
      reopen_count: 0
    },
    snapshot: { order: missingOrder, ledger: [], returnRow: null, activeIncident: null, faultFlags: {} },
    helpers
  });

  assert.equal(d2.nextState, "QUEUED");
  assert.equal(d2.owner, "HUMAN");
  assert.equal(d2.queue, "SUPPORT");
  assert.equal(d2.directive, "HANDOFF");
});
