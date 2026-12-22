import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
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
import { executeHospitalCapability, HOSPITAL_CAPABILITIES } from "../src/clinic/hospital/registry.mjs";
import { createDiagnosticOrder } from "../src/clinic/hospital/diagnostics.mjs";
import { holdHospitalSlot, confirmHospitalVisit, issueOpdToken } from "../src/clinic/hospital/scheduling.mjs";
import { placePharmacyOrder, registerPlanReminder } from "../src/clinic/hospital/pharmacy.mjs";
import { createEstimate, createSandboxPaymentIntent, submitMockClaim } from "../src/clinic/hospital/finance.mjs";
import { manageBedHoldOrAdmit } from "../src/clinic/hospital/inpatient.mjs";

const SPEC_PATH = path.resolve("finalsubmissionupdate.md");
const CASES_PATH = path.resolve("fixtures/clinic/hospital-cases.jsonl");
const REPORT_PATH = path.resolve(".local/evals/submission.json");

// Block all external network requests during submission checks
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, ...rest) => {
  const u = new URL(typeof url === "string" ? url : url.url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) {
    throw new Error(`Outbound network blocked in clinic:submission: ${u.origin}`);
  }
  return realFetch(url, ...rest);
};

function parseExpectedHIds() {
  const md = fs.readFileSync(SPEC_PATH, "utf8");
  const matches = [...md.matchAll(/^\|\s*(H\d{3})\s*\|/gm)].map((m) => m[1]);
  const uniq = [...new Set(matches)].sort();
  assert.equal(uniq.length, 116, `Expected 116 H rows in finalsubmissionupdate.md, got ${uniq.length}`);
  for (let i = 1; i <= 116; i += 1) {
    assert.equal(uniq[i - 1], `H${String(i).padStart(3, "0")}`);
  }
  return uniq;
}

function loadAndValidateCases(expectedIds) {
  const raw = fs.readFileSync(CASES_PATH, "utf8").trim();
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const cases = lines.map((line, i) => {
    const obj = JSON.parse(line);
    assert.ok(obj.caseId && obj.hId && obj.kind && obj.actorRole, `Invalid row at line ${i + 1}`);
    assert.ok(obj.kind === "ok" || obj.kind === "deny", `${obj.caseId}: kind must be ok or deny`);
    return obj;
  });

  const ids = new Set(cases.map((c) => c.caseId));
  assert.equal(ids.size, cases.length, "Duplicate caseId found in hospital-cases.jsonl");
  assert.ok(cases.length >= 232, `Expected >= 232 cases, got ${cases.length}`);

  for (const hId of expectedIds) {
    assert.ok(HOSPITAL_CAPABILITIES[hId]?.handler, `Missing handler for ${hId}`);
    const okCount = cases.filter((c) => c.hId === hId && c.kind === "ok").length;
    const denyCount = cases.filter((c) => c.hId === hId && c.kind === "deny").length;
    assert.ok(okCount >= 1, `${hId} missing ok case`);
    assert.ok(denyCount >= 1, `${hId} missing deny/failure case`);
  }
  return cases;
}

function seedScenarioContext(sql, now) {
  const startBase = Date.parse("2026-12-23T04:30:00Z"); // Wed 10:00 AM IST
  const hv = holdHospitalSlot(sql, { subjectPersonId: "PER-A1", clinicianId: "DR-MEERA", branchId: "BR-MAIN", resourceId: "HR-R1", startAt: startBase, now });
  confirmHospitalVisit(sql, { visitId: hv.visitId, subjectPersonId: "PER-A1", now });
  const tok = issueOpdToken(sql, { visitId: hv.visitId, now });

  const hvNoShow = holdHospitalSlot(sql, { subjectPersonId: "PER-A2", clinicianId: "DR-KAVYA", branchId: "BR-MAIN", resourceId: "HR-R2", startAt: startBase + 7200000, now });
  confirmHospitalVisit(sql, { visitId: hvNoShow.visitId, subjectPersonId: "PER-A2", now });
  sql.exec("UPDATE h_visit SET status = 'NO_SHOW' WHERE id = ?", hvNoShow.visitId);

  const labOrd = createDiagnosticOrder(sql, { subjectPersonId: "PER-A1", orderType: "LAB", testCode: "HBA1C_DEMO", addonPaise: 25000, trendNote: "Clinician demo note only", recallDate: "2027-03-22", now });
  const imgOrd = createDiagnosticOrder(sql, { subjectPersonId: "PER-A1", orderType: "IMAGING", testCode: "MRI_DEMO", now });

  const est = createEstimate(sql, { subjectPersonId: "PER-A1", lines: [{ label: "Consult", amountPaise: 50000 }], depositPaise: 10000, now });
  const pi = createSandboxPaymentIntent(sql, { subjectPersonId: "PER-A1", estimateId: est.estimateId, method: "UPI", amountPaise: 50000, idempotencyKey: "seed-pi-1", now });
  const ledId = "LED-SEED-1";
  sql.exec("INSERT INTO ledger_entry (id, subject_person_id, entry_type, amount_paise, ref, reverses_id, bank_ref, created_at) VALUES (?, 'PER-A1', 'CHARGE', 50000, 'SEED', NULL, NULL, ?)", ledId, now);

  const clm = submitMockClaim(sql, { subjectPersonId: "PER-A1", panelId: "PNL-CARE", requestedPaise: 100000, now });
  const stay = manageBedHoldOrAdmit(sql, { action: "hold", subjectPersonId: "PER-A1", bedId: "BED-101", readiness: { idChecked: true, consentSigned: true }, now });
  manageBedHoldOrAdmit(sql, { action: "admit", stayId: stay.stayId, now });

  const plan = registerPlanReminder(sql, { subjectPersonId: "PER-A1", reminderCode: "REM-DEMO-01", scheduleLabel: "Morning fixture code", now });

  // Seed a Clinic v1/v2 enquiry for H105 handoff test
  sql.exec("INSERT INTO enquiry (id, alias, service, request_code, source, status, owner, created, updated, version) VALUES ('CE-H105', 'A', 'CONSULT', 'REQ-H105', 'WA', 'OPEN', 'AI', ?, ?, 1)", now, now);

  // Seed a sample order row + escalation + pending OTP + expired/valid QR? Async items handled inside case runner!
  return {
    visitId: hv.visitId,
    noShowVisitId: hvNoShow.visitId,
    tokenId: tok.token.id,
    labOrderId: labOrd.orderId,
    imgOrderId: imgOrd.orderId,
    estimateId: est.estimateId,
    paymentIntentId: pi.intentId,
    ledgerEntryId: ledId,
    claimId: clm.claimId,
    stayId: stay.stayId,
    planItemId: plan.planItemId,
    enquiryId: "CE-H105",
    startBase
  };
}

function resolvePlaceholders(val, ctx) {
  if (typeof val === "string" && val.startsWith("$CTX.")) {
    const key = val.slice(5);
    return ctx[key];
  }
  if (typeof val === "string" && val.startsWith("$TS+")) {
    return ctx.now + Number(val.slice(4));
  }
  if (Array.isArray(val)) return val.map((x) => resolvePlaceholders(x, ctx));
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = resolvePlaceholders(v, ctx);
    return out;
  }
  return val;
}

async function runSingleCase(c) {
  const now = Date.parse("2026-12-22T04:30:00Z");
  const db = openClinicDatabase(":memory:");
  try {
    const store = new ClinicStoreCore({ sql: db.sql, secret: "sub-test-secret-0123456789abcdef", nowFn: () => now });
    store.getHealth({ now });
    const ctx = { ...seedScenarioContext(db.sql, now), now };

    // Pre-seed async items when requested by fixture case
    if (c.seedFulfillment) {
      const f = await placePharmacyOrder(db.sql, { subjectPersonId: "PER-A1", sku: "SKU-MASK-BOX", branchId: "BR-MAIN", qty: 1, mode: "DELIVERY", handoverCode: "314159", supplyEndDate: "2026-12-25", now });
      ctx.fulfillmentId = f.fulfillmentId;
    }
    if (c.seedApproval) {
      const f = await placePharmacyOrder(db.sql, { subjectPersonId: "PER-A1", sku: "SKU-MASK-BOX", branchId: "BR-MAIN", qty: 1, mode: "PICKUP", now });
      ctx.fulfillmentId = f.fulfillmentId;
      const ap = await executeHospitalCapability({ id: "H061", sql: db.sql, args: { action: "request", targetId: f.fulfillmentId, subjectPersonId: "PER-A1", requestedItem: "SKU-BANDAGE" }, actorRole: "PATIENT", demoMode: true, now });
      ctx.approvalId = ap.approvalId;
    }
    if (c.seedReportGrant) {
      const rel = await executeHospitalCapability({ id: "H049", sql: db.sql, args: { orderId: ctx.labOrderId }, actorRole: "CLINICIAN", demoMode: true, now });
      ctx.grantToken = rel.grantToken;
    }
    if (c.seedOtp) {
      const o = await executeHospitalCapability({ id: "H034", sql: db.sql, args: { action: "issue", personId: "PER-A1", otpCode: "482910" }, actorRole: "PATIENT", demoMode: true, now });
      ctx.challengeId = o.challengeId;
    }
    if (c.seedQr) {
      const q = await executeHospitalCapability({ id: c.hId, sql: db.sql, args: { targetId: "BR-MAIN", subjectPersonId: "PER-A1" }, actorRole: "PATIENT", demoMode: true, now });
      ctx.qrToken = q.token;
    }
    if (c.seedVisitor) {
      const vp = await executeHospitalCapability({ id: "H089", sql: db.sql, args: { stayId: ctx.stayId, visitorLabel: "Guest 1", validFrom: now - 1000, validUntil: now + 3600000 }, actorRole: "PATIENT", demoMode: true, now });
      ctx.visitorToken = vp.token;
    }
    if (c.seedSpecimen) {
      await executeHospitalCapability({ id: "H048", sql: db.sql, args: { orderId: ctx.labOrderId, stage: "RECEIVED" }, actorRole: "CLINICIAN", demoMode: true, now });
    }
    if (c.seedConsentMarketing) {
      await executeHospitalCapability({ id: "H112", sql: db.sql, args: { personId: "PER-A1", channel: "WA", purpose: "MARKETING", granted: true }, actorRole: "PATIENT", demoMode: true, now });
    }
    if (c.seedSlaDue) {
      db.sql.exec("INSERT INTO escalation (id, department, kind, subject_id, note, priority, state, due_at, created_at) VALUES ('ESC-DUE', 'RECEPTION', 'SLA_TEST', 'S1', 'Overdue', 1, 'OPEN', ?, ?)", now - 1000, now - 60000);
    }
    if (c.seedFlowUsed) {
      await executeHospitalCapability({ id: "H012", sql: db.sql, args: { flowToken: "FLOW-USED-1234", alias: "A", branchId: "BR-MAIN", reasonCategory: "GENERAL_CHECK" }, actorRole: "PATIENT", demoMode: true, now });
    }
    if (c.seedCampUsed) {
      await executeHospitalCapability({ id: "H032", sql: db.sql, args: { campId: "CAMP-VAC-1", subjectPersonId: "PER-A1" }, actorRole: "PATIENT", demoMode: true, now });
    }
    if (c.seedDispute) {
      const d = await executeHospitalCapability({ id: "H084", sql: db.sql, args: { subjectPersonId: "PER-A1", ledgerEntryId: ctx.ledgerEntryId, reason: "Test dispute" }, actorRole: "PATIENT", demoMode: true, now });
      ctx.disputeId = d.disputeId;
    }
    if (c.seedMergeFlag) {
      const f = await executeHospitalCapability({ id: "H043", sql: db.sql, args: { personAId: "PER-A1", personBId: "PER-A2" }, actorRole: "RECEPTION", demoMode: true, now });
      ctx.flagId = f.flagId;
    }

    const args = resolvePlaceholders(c.args || {}, ctx);
    let thrown = null;
    let res = null;
    try {
      res = await executeHospitalCapability({
        id: c.hId,
        sql: db.sql,
        args,
        actorRole: c.actorRole,
        demoMode: c.demoMode !== undefined ? c.demoMode : true,
        now
      });
    } catch (err) {
      thrown = err;
    }

    if (c.expectErrorCode) {
      assert.ok(thrown, `${c.caseId}: expected error ${c.expectErrorCode}, but succeeded with ${JSON.stringify(res)}`);
      assert.equal(thrown.code, c.expectErrorCode, `${c.caseId}: expected ${c.expectErrorCode}, got ${thrown.code} (${thrown.message})`);
      return;
    }

    assert.equal(thrown, null, `${c.caseId}: unexpected error ${thrown?.code}: ${thrown?.message}`);
    if (c.expectOk !== undefined) {
      assert.equal(res.ok, c.expectOk, `${c.caseId}: expected ok=${c.expectOk}, got ${res.ok} (${JSON.stringify(res)})`);
    }
    if (c.expectFieldEq) {
      for (const [pathKey, expected] of Object.entries(c.expectFieldEq)) {
        const actual = pathKey.split(".").reduce((acc, k) => acc?.[k], res);
        assert.deepEqual(actual, expected, `${c.caseId}: field ${pathKey} mismatch`);
      }
    }
    if (c.expectContains) {
      const serialized = JSON.stringify(res);
      assert.ok(serialized.includes(c.expectContains), `${c.caseId}: expected response to contain ${c.expectContains}`);
    }
  } finally {
    db.close();
  }
}

async function runThreeStepProofFixture() {
  const SECRETS = {
    signingSecret: "sub-3s-signing-secret-0123456789abcdef",
    receptionKey: "sub-3s-reception-key-0123456789abcdef",
    supervisorKey: "sub-3s-supervisor-key-0123456789abcdef",
    webhookSecret: "sub-3s-webhook-secret-0123456789abcdef",
    identitySecret: "sub-3s-identity-secret-0123456789abcdef0123456789abcdef",
    clinicTestRecipient: "+919000000101"
  };

  async function runVariant({ withdrawConsent = false, humanTakeover = false, coveredZeroCost = true }) {
    let simNow = Date.parse("2026-12-22T04:30:00Z");
    let seq = 0;
    const db = openClinicDatabase(":memory:");
    try {
      const store = new ClinicStoreCore({
        sql: db.sql,
        secret: SECRETS.signingSecret,
        nowFn: () => simNow,
        idFn: (p) => `${p}-${String(++seq).padStart(6, "0")}`,
        codeFn: () => "778899"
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
        KIPPS_TEMPLATE_LANG: "en"
      }, SECRETS);
      const provider = createFakeKippsProvider({ coveredZeroCost });
      const handle = createClinicHandler({
        getStore: () => store,
        secrets: SECRETS,
        demoMode: true,
        demoHooks: { getNow: () => simNow },
        publicCache: createPublicCache(),
        ragIndex: createPublicRagIndex(),
        metrics: new ClinicMetrics(),
        integrationConfig: config,
        integrationProvider: provider,
        integrationSecrets: { identitySecret: SECRETS.identitySecret, clinicTestRecipient: SECRETS.clinicTestRecipient }
      });

      const send = async (text, mid, pass = "") => {
        const raw = JSON.stringify(pass ? { text, pass } : { text });
        const sig = "sha256=" + (await computeHmacSha256Hex(SECRETS.webhookSecret, raw));
        return (await handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:8788",
            "Content-Type": "application/json",
            "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
            "X-Clinic-Provider-Sender": SECRETS.clinicTestRecipient,
            "X-Clinic-Provider-Tenant": "sahyog-demo",
            "X-Clinic-Provider-Number-Id": "wa-num-1",
            "X-Clinic-Provider-Message-Id": mid,
            "X-Clinic-Provider-Timestamp": String(simNow),
            "X-Clinic-Provider-Signature": sig
          },
          body: raw
        }))).json();
      };

      const drain = () => drainIntegrationJobs(db.sql, {
        config,
        provider,
        recipientPhone: SECRETS.clinicTestRecipient,
        identitySecret: SECRETS.identitySecret,
        tenant: "sahyog-demo",
        numberId: "wa-num-1",
        now: simNow,
        simulated: true
      });

      await send("I need a consultation on 2026-12-23 morning", "m1");
      await drain();
      const contact = [...provider.contactsById.values()][0];
      assert.equal(contact.custom_fields.ri_stage, "ENQUIRED");

      const prof = db.sql.exec("SELECT alias FROM clinic_profile LIMIT 1").one();
      if (!withdrawConsent) {
        db.sql.exec("INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source) VALUES (?, 'WA', 'REMINDER', 1, ?, ?, NULL, 'WA')", prof.alias, simNow, simNow + 86400000);
      }
      const sess = store.issueSession({ alias: prof.alias, preferredLang: "en", requestId: "sub-3s-sess" }, simNow);
      const hold = await send("2", "m2", sess.pass);
      const code = /\bBOOK\s+(\d{6})\b/.exec(hold.reply)[1];
      await send(`BOOK ${code}`, "m3");
      await drain();
      assert.equal(contact.custom_fields.ri_stage, "BOOKED");

      if (humanTakeover) db.sql.exec("UPDATE enquiry SET owner = 'HUMAN'");
      simNow += 180000;
      store.tick(simNow, { demoAccelerated: true });
      await drain();
      store.tick(simNow, { demoAccelerated: true });
      await drain();

      if (withdrawConsent || humanTakeover || !coveredZeroCost) {
        assert.equal(provider.inbox.length, 0);
      } else {
        assert.equal(provider.inbox.length, 1);
        const fJob = db.sql.exec("SELECT id FROM integration_job WHERE kind = 'FOLLOWUP_SEND'").one();
        await recordDeliveryEvent(db.sql, { jobId: fJob.id, providerEventId: "d1", state: "DELIVERED", now: simNow });
        await recordDeliveryEvent(db.sql, { jobId: fJob.id, providerEventId: "d1", state: "DELIVERED", now: simNow });
        await drain();
        assert.equal(contact.custom_fields.ri_followup, "DELIVERED");
      }
      return { ok: true, sentCount: provider.inbox.length, stage: contact.custom_fields.ri_stage, followup: contact.custom_fields.ri_followup };
    } finally {
      db.close();
    }
  }

  return {
    happy: await runVariant({}),
    consentWithdrawn: await runVariant({ withdrawConsent: true }),
    humanOwned: await runVariant({ humanTakeover: true }),
    billingDisabled: await runVariant({ coveredZeroCost: false })
  };
}

async function main() {
  const expectedIds = parseExpectedHIds();
  const cases = loadAndValidateCases(expectedIds);
  const failures = [];
  let passed = 0;

  for (const c of cases) {
    try {
      await runSingleCase(c);
      passed += 1;
    } catch (err) {
      failures.push({ caseId: c.caseId, hId: c.hId, message: err.message });
    }
  }

  const threeStep = await runThreeStepProofFixture();
  const report = {
    ok: failures.length === 0,
    capabilitiesExpected: expectedIds.length,
    totalCases: cases.length,
    passedCases: passed,
    failedCases: failures.length,
    threeStepFixture: threeStep,
    failures
  };

  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

await main();
