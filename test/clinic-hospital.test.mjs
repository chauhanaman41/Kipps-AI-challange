import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { executeHospitalCapability, HOSPITAL_CAPABILITIES } from "../src/clinic/hospital/registry.mjs";
import {
  CLINIC_SCHEMA_V1,
  CLINIC_SCHEMA_V2,
  CLINIC_SCHEMA_V3,
  CLINIC_SCHEMA_VERSION,
  ensureClinicInitialized
} from "../src/clinic/schema.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";

test("clinic-hospital: forward migrations from v1, v2, and v3 to v4 preserve existing records and reject unknown versions", () => {
  const t0 = Date.parse("2026-12-22T04:00:00Z");
  for (const startVer of [CLINIC_SCHEMA_V1, CLINIC_SCHEMA_V2, CLINIC_SCHEMA_V3]) {
    const db = openClinicDatabase(":memory:");
    try {
      db.sql.transactionSync(() => ensureClinicInitialized(db.sql, t0, { targetVersion: startVer }));
      assert.equal(db.sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value, startVer);
      db.sql.transactionSync(() => ensureClinicInitialized(db.sql, t0 + 1000));
      db.sql.transactionSync(() => ensureClinicInitialized(db.sql, t0 + 2000));
      assert.equal(db.sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value, CLINIC_SCHEMA_VERSION);
      assert.equal(db.sql.exec("SELECT COUNT(*) AS n FROM clinician").one().n, 6);
      assert.equal(db.sql.exec("SELECT COUNT(*) AS n FROM branch").one().n, 2);
      assert.equal(db.sql.exec("SELECT COUNT(*) AS n FROM person").one().n, 5);
    } finally {
      db.close();
    }
  }

  const badDb = openClinicDatabase(":memory:");
  try {
    badDb.sql.transactionSync(() => ensureClinicInitialized(badDb.sql, t0));
    assert.throws(() => ensureClinicInitialized(badDb.sql, t0, { targetVersion: CLINIC_SCHEMA_V2 }), /Cannot downgrade/);
  } finally {
    badDb.close();
  }
});

test("clinic-hospital: registry contains exactly H001-H116 with working handlers and key security/lifecycle checks", async () => {
  assert.equal(Object.keys(HOSPITAL_CAPABILITIES).length, 116);
  for (let i = 1; i <= 116; i += 1) {
    const id = `H${String(i).padStart(3, "0")}`;
    assert.equal(typeof HOSPITAL_CAPABILITIES[id]?.handler, "function", `Missing handler for ${id}`);
  }

  const t0 = Date.parse("2026-12-22T04:00:00Z");
  const db = openClinicDatabase(":memory:");
  try {
    const store = new ClinicStoreCore({ sql: db.sql, secret: "hosp-test-secret-0123456789abcdef", nowFn: () => t0 });
    store.getHealth({ now: t0 });

    // H005 SVG map & H006 holiday vs emergency override
    const map = await executeHospitalCapability({ id: "H005", sql: db.sql, args: { branchId: "BR-MAIN" }, actorRole: "PATIENT", now: t0 });
    assert.ok(map.svg.includes("<svg"));
    const hol = await executeHospitalCapability({ id: "H006", sql: db.sql, args: { branchId: "BR-MAIN", dateStr: "2026-12-25" }, actorRole: "PATIENT", now: t0 });
    assert.equal(hol.open, false);
    const emg = await executeHospitalCapability({ id: "H006", sql: db.sql, args: { branchId: "BR-MAIN", dateStr: "2026-12-25", isEmergency: true }, actorRole: "PATIENT", now: t0 });
    assert.equal(emg.number, "112");

    // H017 + H021 + H028 booking, OPD token, ICS invite
    const held = await executeHospitalCapability({ id: "H017", sql: db.sql, args: { subjectPersonId: "PER-A1", clinicianId: "DR-MEERA", branchId: "BR-MAIN", resourceId: "HR-R1", startAt: t0 + 86400000 }, actorRole: "PATIENT", demoMode: true, now: t0 });
    const conf = await executeHospitalCapability({ id: "H017", sql: db.sql, args: { action: "confirm", visitId: held.visitId, subjectPersonId: "PER-A1" }, actorRole: "PATIENT", demoMode: true, now: t0 });
    assert.equal(conf.status, "BOOKED");
    const tok = await executeHospitalCapability({ id: "H021", sql: db.sql, args: { visitId: held.visitId }, actorRole: "RECEPTION", demoMode: true, now: t0 });
    assert.equal(tok.token.tokenNumber, 1);
    const ics = await executeHospitalCapability({ id: "H028", sql: db.sql, args: { visitId: held.visitId, subjectPersonId: "PER-A1" }, actorRole: "PATIENT", demoMode: true, now: t0 });
    assert.ok(ics.ics.includes("BEGIN:VCALENDAR"));

    // H049 + H050 report release + single-use 5-min PDF grant + wrong-subject denial
    const ord = await import("../src/clinic/hospital/diagnostics.mjs").then((m) => m.createDiagnosticOrder(db.sql, { subjectPersonId: "PER-A1", now: t0 }));
    const rel = await executeHospitalCapability({ id: "H049", sql: db.sql, args: { orderId: ord.orderId }, actorRole: "CLINICIAN", demoMode: true, now: t0 });
    await assert.rejects(
      () => executeHospitalCapability({ id: "H050", sql: db.sql, args: { grantToken: rel.grantToken, subjectPersonId: "PER-A2" }, actorRole: "PATIENT", demoMode: true, now: t0 }),
      { code: "WRONG_SUBJECT" }
    );
    const pdfRes = await executeHospitalCapability({ id: "H050", sql: db.sql, args: { grantToken: rel.grantToken, subjectPersonId: "PER-A1" }, actorRole: "PATIENT", demoMode: true, now: t0 });
    assert.ok(pdfRes.pdf.startsWith("%PDF-1.4"));
    await assert.rejects(
      () => executeHospitalCapability({ id: "H050", sql: db.sql, args: { grantToken: rel.grantToken, subjectPersonId: "PER-A1" }, actorRole: "PATIENT", demoMode: true, now: t0 }),
      { code: "GRANT_REUSED" }
    );

    // H111 public cannot view staff roster
    await assert.rejects(
      () => executeHospitalCapability({ id: "H111", sql: db.sql, args: { department: "RECEPTION" }, actorRole: "PATIENT", demoMode: true, now: t0 }),
      { code: "ROLE_FORBIDDEN" }
    );

    // H116 empty denominators report "No samples"
    const an = await executeHospitalCapability({ id: "H116", sql: db.sql, args: {}, actorRole: "SUPERVISOR", demoMode: true, now: t0 });
    assert.equal(an.metrics.csatMean, "No samples");
  } finally {
    db.close();
  }
});
