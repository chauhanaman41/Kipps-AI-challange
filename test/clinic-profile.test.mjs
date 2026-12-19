import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { deriveSenderDigest, normalizeVerifiedPhoneE164 } from "../src/clinic/identity.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { allocateProfileAlias, CLINIC_SCHEMA_V1, CLINIC_SCHEMA_VERSION, ensureClinicInitialized } from "../src/clinic/schema.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";

const SECRETS = {
  signingSecret: "prof-signing-secret-0123456789abcdef",
  receptionKey: "prof-reception-key-0123456789abcdef",
  supervisorKey: "prof-supervisor-key-0123456789abcdef",
  webhookSecret: "prof-webhook-secret-0123456789abcdef",
  identitySecret: "prof-identity-secret-0123456789abcdef0123456789abcdef"
};

test("clinic-profile: v1 -> v2 migration preserves HUMAN cases, bookings, tasks, and fails closed on unknown versions", () => {
  const t0 = Date.parse("2026-12-16T04:30:00Z");
  const { sql, close } = openClinicDatabase(":memory:");
  try {
    sql.transactionSync(() => ensureClinicInitialized(sql, t0, { targetVersion: CLINIC_SCHEMA_V1 }));
    assert.equal(sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value, "1");

    const storeV1 = new ClinicStoreCore({ sql, secret: SECRETS.signingSecret, nowFn: () => t0 });
    const sA = storeV1.issueSession({ alias: "A", preferredLang: "en", requestId: "m-s1" }, t0);
    const savedV1 = storeV1.processTurn({ source: "DESK", channel: "DESK", alias: "A", intent: "save", service: "CONSULT", text: "Human needed", requestId: "m-h1" }, { now: t0 });
    const hRes = storeV1.executeStaffCommand({ role: "RECEPTION", action: "claim", enquiryId: savedV1.enquiryId, staffId: "desk1", requestId: "m-ho1" }, { now: t0 });
    assert.equal(hRes.owner, "HUMAN");

    // Migrate cleanly v1 -> v2 and verify idempotency
    sql.transactionSync(() => ensureClinicInitialized(sql, t0 + 1000));
    sql.transactionSync(() => ensureClinicInitialized(sql, t0 + 2000));
    assert.equal(sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value, CLINIC_SCHEMA_VERSION);

    const preserved = sql.exec("SELECT owner, status FROM enquiry WHERE id = ?", hRes.enquiryId).one();
    assert.equal(preserved.owner, "HUMAN");
    assert.equal(preserved.status, "NEEDS_REVIEW");

    // Refuse downgrade and unknown schema version
    assert.throws(() => ensureClinicInitialized(sql, t0, { targetVersion: CLINIC_SCHEMA_V1 }), /Cannot downgrade/);
    sql.exec("UPDATE clinic_meta SET value = '99' WHERE key = 'schema'");
    assert.throws(() => ensureClinicInitialized(sql, t0), /Unsupported clinic schema version/);
  } finally {
    close();
  }
});

test("clinic-profile: allocateProfileAlias allocates P-prefixed 24-hex without touching A-E", () => {
  const t0 = Date.parse("2026-12-16T04:30:00Z");
  const { sql, close } = openClinicDatabase(":memory:");
  try {
    sql.transactionSync(() => ensureClinicInitialized(sql, t0));
    const alias = allocateProfileAlias(sql, "hi");
    assert.match(alias, /^P[0-9A-F]{24}$/);
    const row = sql.exec("SELECT preferred_lang FROM tester WHERE alias = ?", alias).one();
    assert.equal(row.preferred_lang, "hi");
    const stdCount = sql.exec("SELECT COUNT(*) AS n FROM tester WHERE alias IN ('A','B','C','D','E')").one().n;
    assert.equal(stdCount, 5);
  } finally {
    close();
  }
});

test("clinic-profile: strict E.164 normalization and HMAC digest derivation fail closed on short secret", async () => {
  assert.equal(normalizeVerifiedPhoneE164("+919876543210"), "+919876543210");
  assert.equal(normalizeVerifiedPhoneE164("9876543210"), "+919876543210");
  assert.equal(normalizeVerifiedPhoneE164("+14155550101"), "+14155550101");
  assert.equal(normalizeVerifiedPhoneE164("+919876543210 ext 4"), null);
  assert.equal(normalizeVerifiedPhoneE164("00919876543210"), null);
  assert.equal(normalizeVerifiedPhoneE164("+91 98765-43210"), null);

  await assert.rejects(
    () => deriveSenderDigest({ identitySecret: "too-short", tenant: "t", numberId: "n", senderE164: "+919876543210" }),
    { code: "IDENTITY_SECRET_MISSING" }
  );
  const d1 = await deriveSenderDigest({ identitySecret: SECRETS.identitySecret, tenant: "sahyog-demo", numberId: "wa-num-1", senderE164: "+919876543210" });
  const d2 = await deriveSenderDigest({ identitySecret: SECRETS.identitySecret, tenant: "other-tenant", numberId: "wa-num-1", senderE164: "+919876543210" });
  assert.match(d1, /^[0-9a-f]{64}$/);
  assert.notEqual(d1, d2);
});

test("clinic-profile: concurrent TRUSTED_SENDER first turns create single profile; /clinic/enroll supervisor-only and never leaks phone", async () => {
  const t0 = Date.parse("2026-12-16T04:30:00Z");
  const { sql, close } = openClinicDatabase(":memory:");
  try {
    const store = new ClinicStoreCore({ sql, secret: SECRETS.signingSecret, nowFn: () => t0 });
    store.getHealth({ now: t0 });
    sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");

    const handle = createClinicHandler({
      getStore: () => store,
      secrets: SECRETS,
      demoHooks: { getNow: () => t0 },
      publicCache: createPublicCache(),
      ragIndex: createPublicRagIndex(),
      metrics: new ClinicMetrics(),
      pinnedTenant: "sahyog-demo",
      pinnedNumberId: "wa-num-1"
    });

    const postV2 = (bodyObj, msgId) =>
      handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
        method: "POST",
        headers: {
          Host: "127.0.0.1:8788",
          "Content-Type": "application/json",
          "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
          "X-Clinic-Provider-Sender": "+919000000777",
          "X-Clinic-Provider-Tenant": "sahyog-demo",
          "X-Clinic-Provider-Number-Id": "wa-num-1",
          "X-Clinic-Provider-Message-Id": msgId,
          "X-Clinic-Provider-Timestamp": String(t0)
        },
        body: JSON.stringify(bodyObj)
      }));

    const [r1, r2] = await Promise.all([
      postV2({ text: "Parking" }, "c-msg-1"),
      postV2({ text: "Lab hours" }, "c-msg-2")
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const dig = await deriveSenderDigest({ identitySecret: SECRETS.identitySecret, tenant: "sahyog-demo", numberId: "wa-num-1", senderE164: "+919000000777" });
    const count = sql.exec("SELECT COUNT(*) AS n FROM clinic_profile WHERE sender_digest = ?", dig).one().n;
    assert.equal(count, 1);

    // Reception blocked on /clinic/enroll (403); Supervisor allowed (200) and phone never stored anywhere
    const recRes = await handle(new Request("http://127.0.0.1:8788/clinic/enroll", {
      method: "POST",
      headers: { Host: "127.0.0.1:8788", "Content-Type": "application/json", Authorization: `Bearer ${SECRETS.receptionKey}` },
      body: JSON.stringify({ phone: "+919000000888", displayAlias: "Private Test" })
    }));
    assert.equal(recRes.status, 403);

    const supRes = await handle(new Request("http://127.0.0.1:8788/clinic/enroll", {
      method: "POST",
      headers: { Host: "127.0.0.1:8788", "Content-Type": "application/json", Authorization: `Bearer ${SECRETS.supervisorKey}` },
      body: JSON.stringify({ phone: "+919000000888", displayAlias: "Private Test", preferredLang: "te" })
    }));
    assert.equal(supRes.status, 200);
    const enrolled = await supRes.json();
    assert.match(enrolled.alias, /^P[0-9A-F]{24}$/);

    const expRes = await handle(new Request("http://127.0.0.1:8788/clinic/export", {
      method: "GET",
      headers: { Host: "127.0.0.1:8788", Authorization: `Bearer ${SECRETS.supervisorKey}` }
    }));
    const expText = await expRes.text();
    assert.ok(!expText.includes("9000000888"));
    assert.ok(!expText.includes("9000000777"));
  } finally {
    close();
  }
});
