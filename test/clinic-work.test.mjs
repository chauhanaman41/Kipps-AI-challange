import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";
import { computeHmacSha256Hex } from "../src/clinic/identity.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { addStaffMinutesIst, upsertStaffWork } from "../src/clinic/staff-work.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";

const SECRETS = {
  signingSecret: "work-signing-secret-0123456789abcdef",
  receptionKey: "work-reception-key-0123456789abcdef",
  supervisorKey: "work-supervisor-key-0123456789abcdef",
  webhookSecret: "work-webhook-secret-0123456789abcdef",
  identitySecret: "work-identity-secret-0123456789abcdef0123456789abcdef"
};

test("clinic-work: addStaffMinutesIst carries Mon-Sat 08:00-17:00 IST shifts across nights and Sundays", () => {
  // Saturday 2026-12-19 16:45 IST -> +30 staff minutes -> skip Sun Dec 20 -> Monday 2026-12-21 08:15 IST
  const satLate = istDateTimeToUtcMs("2026-12-19", 16, 45);
  const dueSat = addStaffMinutesIst(satLate, 30);
  assert.equal(dueSat, istDateTimeToUtcMs("2026-12-21", 8, 15));

  // Weekday inside window: Wed 10:00 + 15m -> 10:15 IST
  const wed = istDateTimeToUtcMs("2026-12-16", 10, 0);
  assert.equal(addStaffMinutesIst(wed, 15), istDateTimeToUtcMs("2026-12-16", 10, 15));

  // URGENT_REVIEW (0 min) is immediately due even on Sunday
  const sun = istDateTimeToUtcMs("2026-12-20", 11, 0);
  assert.equal(addStaffMinutesIst(sun, 0), sun);
});

test("clinic-work: deduplication, coded outcomes, stale version 409 conflict, Supervisor-only reopen, and AI vs HUMAN ownership", async () => {
  let simNow = istDateTimeToUtcMs("2026-12-16", 10, 0);
  let seq = 0;
  const { sql, close } = openClinicDatabase(":memory:");
  try {
    const store = new ClinicStoreCore({
      sql,
      secret: SECRETS.signingSecret,
      nowFn: () => simNow,
      idFn: (p) => `${p}-${String(++seq).padStart(6, "0")}`
    });
    store.getHealth({ now: simNow });
    sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");

    const handle = createClinicHandler({
      getStore: () => store,
      secrets: SECRETS,
      demoHooks: { getNow: () => simNow },
      publicCache: createPublicCache(),
      ragIndex: createPublicRagIndex(),
      metrics: new ClinicMetrics()
    });

    const callV2 = async (bodyObj, msgId) => {
      const raw = JSON.stringify(bodyObj);
      const res = await handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
        method: "POST",
        headers: {
          Host: "127.0.0.1:8788",
          "Content-Type": "application/json",
          "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
          "X-Clinic-Provider-Sender": "+919000000909",
          "X-Clinic-Provider-Tenant": "sahyog-demo",
          "X-Clinic-Provider-Number-Id": "wa-num-1",
          "X-Clinic-Provider-Message-Id": msgId,
          "X-Clinic-Provider-Timestamp": String(simNow),
          "X-Clinic-Provider-Signature": "sha256=" + (await computeHmacSha256Hex(SECRETS.webhookSecret, raw))
        },
        body: raw
      }));
      return { status: res.status, json: await res.json() };
    };

    const callCmd = async (cmd, key = SECRETS.receptionKey) => {
      const res = await handle(new Request("http://127.0.0.1:8788/clinic/command", {
        method: "POST",
        headers: { Host: "127.0.0.1:8788", "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(cmd)
      }));
      return { status: res.status, json: await res.json() };
    };

    // Clinical question opens CLINICAL_REVIEW without locking AI or flipping owner to HUMAN
    const c1 = await callV2({ text: "Do I need a test for my fever?" }, "wk-1");
    assert.equal(c1.status, 200);
    assert.ok(c1.json.reply.includes("cannot give medical advice"));
    const wId = /\b(SR-[0-9A-Z]+)\b/.exec(c1.json.reply)[1];

    // Repeated same-category clinical question deduplicates & preserves original due_at
    const beforeDue = sql.exec("SELECT due_at, version FROM clinic_work WHERE id = ?", wId).one();
    simNow += 120000;
    await callV2({ text: "Should I take a fasting blood test for fever?" }, "wk-2");
    const afterDedupe = sql.exec("SELECT COUNT(*) AS n, MAX(due_at) AS due, MAX(version) AS ver FROM clinic_work").one();
    assert.equal(afterDedupe.n, 1);
    assert.equal(afterDedupe.due, beforeDue.due_at);
    assert.equal(afterDedupe.ver, beforeDue.version + 1);

    // workStart -> stale expectedVersion 409 -> complete (requires outcome) -> Reception reopen 403 -> Supervisor reopen 200
    const started = await callCmd({ action: "workStart", workId: wId, expectedVersion: afterDedupe.ver, requestId: "ws-1" });
    assert.equal(started.status, 200);
    assert.equal(started.json.work.state, "IN_PROGRESS");

    const stale = await callCmd({ action: "workComplete", workId: wId, expectedVersion: 1, outcome: "RESOLVED_INBOX", requestId: "wc-stale" });
    assert.equal(stale.status, 409);

    const noOutcome = await callCmd({ action: "workComplete", workId: wId, expectedVersion: started.json.work.version, requestId: "wc-bad" });
    assert.equal(noOutcome.status, 400);

    const done = await callCmd({ action: "workComplete", workId: wId, expectedVersion: started.json.work.version, outcome: "RESOLVED_INBOX", requestId: "wc-ok" });
    assert.equal(done.status, 200);
    assert.equal(done.json.work.state, "DONE");

    const recReopen = await callCmd({ action: "workReopen", workId: wId, expectedVersion: done.json.work.version, requestId: "wr-rec" }, SECRETS.receptionKey);
    assert.equal(recReopen.status, 403);

    const supReopen = await callCmd({ action: "workReopen", workId: wId, expectedVersion: done.json.work.version, requestId: "wr-sup" }, SECRETS.supervisorKey);
    assert.equal(supReopen.status, 200);
    assert.equal(supReopen.json.work.state, "REOPENED");

    // Completing work does NOT unlock AI if enquiry owner is HUMAN; takeover flips HUMAN -> SILENT
    await callV2({ text: "I need consultation tomorrow morning" }, "wk-3");
    const prof = sql.exec("SELECT alias FROM clinic_profile LIMIT 1").one();
    const enq = sql.exec("SELECT id FROM enquiry WHERE alias = ? LIMIT 1", prof.alias).one();
    const took = await callCmd({ action: "takeover", enquiryId: enq.id, reason: "Staff takeover test", requestId: "tk-1" });
    assert.equal(took.status, 200);
    assert.equal(took.json.owner, "HUMAN");

    const silenced = await callV2({ text: "Where do I park?" }, "wk-4");
    assert.equal(silenced.json.directive, "SILENT");
    assert.equal(silenced.json.reply, "");

    // Mute ("Stop replying") & Resume lifecycle on fresh sender
    const muteRes = await handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:8788",
        "Content-Type": "application/json",
        "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
        "X-Clinic-Provider-Sender": "+919000000910",
        "X-Clinic-Provider-Tenant": "sahyog-demo",
        "X-Clinic-Provider-Number-Id": "wa-num-1",
        "X-Clinic-Provider-Message-Id": "m-mute-1",
        "X-Clinic-Provider-Timestamp": String(simNow)
      },
      body: JSON.stringify({ text: "Stop replying" })
    }));
    const mj = await muteRes.json();
    assert.equal(mj.directive, "SILENT");

    // Park FAQ while muted stays SILENT; explicit "resume" unmutes
    const mutedFaq = await handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:8788",
        "Content-Type": "application/json",
        "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
        "X-Clinic-Provider-Sender": "+919000000910",
        "X-Clinic-Provider-Tenant": "sahyog-demo",
        "X-Clinic-Provider-Number-Id": "wa-num-1",
        "X-Clinic-Provider-Message-Id": "m-mute-2",
        "X-Clinic-Provider-Timestamp": String(simNow)
      },
      body: JSON.stringify({ text: "Where do I park?" })
    }));
    assert.equal((await mutedFaq.json()).directive, "SILENT");

    const resumed = await handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:8788",
        "Content-Type": "application/json",
        "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
        "X-Clinic-Provider-Sender": "+919000000910",
        "X-Clinic-Provider-Tenant": "sahyog-demo",
        "X-Clinic-Provider-Number-Id": "wa-num-1",
        "X-Clinic-Provider-Message-Id": "m-mute-3",
        "X-Clinic-Provider-Timestamp": String(simNow)
      },
      body: JSON.stringify({ text: "resume" })
    }));
    const rj = await resumed.json();
    assert.equal(rj.directive, "REPLY");
    assert.ok(rj.reply.includes("Sahyog Demo Clinic"));
  } finally {
    close();
  }
});

test("clinic-work: upsertStaffWork supports all 6 categories cleanly", () => {
  const t0 = istDateTimeToUtcMs("2026-12-16", 10, 0);
  const { sql, close } = openClinicDatabase(":memory:");
  try {
    let seq = 0;
    const idFn = (p) => `${p}-${++seq}`;
    const s = new ClinicStoreCore({ sql, secret: SECRETS.signingSecret, nowFn: () => t0 });
    s.getHealth({ now: t0 });
    for (const cat of ["URGENT_REVIEW", "CLINICAL_REVIEW", "IDENTITY_REVIEW", "CONTACT_REQUEST", "BOOKING_REVIEW", "GENERAL_REQUEST"]) {
      const res = upsertStaffWork(sql, { category: cat, safeNote: `Test ${cat}`, topicKey: cat, anonReceiptRef: `anon-${cat}`, idFn, now: t0 });
      assert.equal(res.created, true);
      assert.equal(res.work.category, cat);
    }
  } finally {
    close();
  }
});
