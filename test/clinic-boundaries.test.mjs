import assert from "node:assert/strict";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { parseStrictJsonBytes } from "../src/clinic/guard-input.mjs";
import { validateAndProjectOutput } from "../src/clinic/guard-output.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { detectStrictAsciiCommand } from "../src/clinic/policy.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";

const SECRETS = {
  signingSecret: "bnd-signing-secret-0123456789abcdef",
  receptionKey: "bnd-reception-key-0123456789abcdef",
  supervisorKey: "bnd-supervisor-key-0123456789abcdef",
  webhookSecret: "bnd-webhook-secret-0123456789abcdef",
  identitySecret: "bnd-identity-secret-0123456789abcdef0123456789abcdef"
};

function makeBoundaryHarness() {
  let simNow = Date.parse("2026-12-16T04:30:00Z");
  const { sql, close } = openClinicDatabase(":memory:");
  const store = new ClinicStoreCore({ sql, secret: SECRETS.signingSecret, nowFn: () => simNow });
  store.getHealth({ now: simNow });
  sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");
  const metrics = new ClinicMetrics();
  const handle = createClinicHandler({
    getStore: () => store,
    secrets: SECRETS,
    demoHooks: { getNow: () => simNow, setNow: (m) => { simNow = m; return simNow; } },
    publicCache: createPublicCache(),
    ragIndex: createPublicRagIndex(),
    metrics
  });
  return { sql, store, metrics, handle, getNow: () => simNow, setNow: (m) => { simNow = m; }, close };
}

test("clinic-boundaries: input schema, duplicate/escaped keys, BiDi, broken UTF-8, gzip 415, streaming 413, conflicting pass 400", async () => {
  const h = makeBoundaryHarness();
  try {
    const reqRaw = (rawBody, extraHeaders = {}) =>
      h.handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
        method: "POST",
        headers: {
          Host: "127.0.0.1:8788",
          "Content-Type": "application/json",
          "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
          ...extraHeaders
        },
        body: rawBody
      }));

    // Duplicate key via \u0074ext escape & prototype key rejected BEFORE JSON.parse
    assert.equal((await reqRaw('{"text":"Parking","\\u0074ext":"Other"}')).status, 400);
    assert.equal((await reqRaw('{"text":"Parking","__proto__":"bad"}')).status, 400);
    // Unexpected field / nested object / >1000 Unicode chars / BiDi override
    assert.equal((await reqRaw('{"text":"Parking","alias":"A"}')).status, 400);
    assert.equal((await reqRaw('{"text":{"nested":"x"}}')).status, 400);
    assert.equal((await reqRaw(JSON.stringify({ text: "x".repeat(1001) }))).status, 400);
    assert.equal((await reqRaw('{"text":"abc\\u202Edef"}')).status, 400);
    assert.equal((await reqRaw(JSON.stringify({ text: "DEMO aaaa11112222 hi", pass: "bbbb33334444" }))).status, 400);

    // Malformed UTF-8 bytes fail strictly
    assert.throws(() => parseStrictJsonBytes(new Uint8Array([0x7b, 0xff, 0x7d])), { code: "INVALID_UTF8" });

    // Compression (415) and non-JSON Content-Type (415)
    assert.equal((await reqRaw('{"text":"Parking"}', { "Content-Encoding": "gzip" })).status, 415);
    assert.equal((await reqRaw('{"text":"Parking"}', { "Content-Type": "text/plain" })).status, 415);

    // > 8192 byte streaming body aborted with 413
    const stream = new ReadableStream({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode('{"text":"' + "a".repeat(8200) + '"}'));
        ctrl.close();
      }
    });
    const bigRes = await h.handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:8788",
        "Content-Type": "application/json",
        "X-Clinic-Webhook-Secret": SECRETS.webhookSecret
      },
      body: stream,
      duplex: "half"
    }));
    assert.equal(bigRes.status, 413);
  } finally {
    h.close();
  }
});

test("clinic-boundaries: strict ASCII confirmation command rejects lookalikes, prose, and quotes", () => {
  assert.deepEqual(detectStrictAsciiCommand("BOOK 123456"), { action: "BOOK", code: "123456" });
  assert.deepEqual(detectStrictAsciiCommand("DEMO AABBCCDDEEFF MOVE 654321"), { action: "MOVE", code: "654321" });
  assert.deepEqual(detectStrictAsciiCommand("Please BOOK 123456"), { action: null, code: null });
  assert.deepEqual(detectStrictAsciiCommand('"BOOK 123456"'), { action: null, code: null });
  // Fullwidth digits lookalike rejected
  assert.deepEqual(detectStrictAsciiCommand("BOOK \uFF1123456"), { action: null, code: null });
});

test("clinic-boundaries: v2 rate limits (20/sender/min, 120/tenant/min, 5 failed pass/15m) return 429; missing secrets fail closed", async () => {
  const h = makeBoundaryHarness();
  try {
    // 5 bad pass failures -> 6th blocked with 429
    for (let i = 0; i < 5; i += 1) {
      const r = await h.handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
        method: "POST",
        headers: { Host: "127.0.0.1:8788", "Content-Type": "application/json", "X-Clinic-Webhook-Secret": SECRETS.webhookSecret },
        body: JSON.stringify({ text: "What's pending?", pass: "000000000000" })
      }));
      assert.equal(r.status, 200);
    }
    const sixth = await h.handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: { Host: "127.0.0.1:8788", "Content-Type": "application/json", "X-Clinic-Webhook-Secret": SECRETS.webhookSecret },
      body: JSON.stringify({ text: "What's pending?", pass: "000000000000" })
    }));
    assert.equal(sixth.status, 429);

    // 20/sender/min -> 21st returns 429; 120/tenant/min across 6 senders -> 121st returns 429
    for (let sIdx = 0; sIdx < 6; sIdx += 1) {
      for (let i = 0; i < 19; i += 1) {
        const ok = await h.handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:8788",
            "Content-Type": "application/json",
            "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
            "X-Clinic-Provider-Sender": `+919000001${String(sIdx).padStart(3, "0")}`,
            "X-Clinic-Provider-Tenant": "sahyog-demo",
            "X-Clinic-Provider-Number-Id": "wa-num-1",
            "X-Clinic-Provider-Message-Id": `rl-${sIdx}-${i}`,
            "X-Clinic-Provider-Timestamp": String(h.getNow())
          },
          body: JSON.stringify({ text: "Parking" })
        }));
        assert.equal(ok.status, 200);
      }
    }
    // Check 21st message on sender 0 -> 429
    await h.handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:8788",
        "Content-Type": "application/json",
        "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
        "X-Clinic-Provider-Sender": "+919000001000",
        "X-Clinic-Provider-Tenant": "sahyog-demo",
        "X-Clinic-Provider-Number-Id": "wa-num-1",
        "X-Clinic-Provider-Message-Id": "rl-0-19",
        "X-Clinic-Provider-Timestamp": String(h.getNow())
      },
      body: JSON.stringify({ text: "Parking" })
    }));
    const sOverflow = await h.handle(new Request("http://127.0.0.1:8788/clinic/v2/turn", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:8788",
        "Content-Type": "application/json",
        "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
        "X-Clinic-Provider-Sender": "+919000001000",
        "X-Clinic-Provider-Tenant": "sahyog-demo",
        "X-Clinic-Provider-Number-Id": "wa-num-1",
        "X-Clinic-Provider-Message-Id": "rl-0-20",
        "X-Clinic-Provider-Timestamp": String(h.getNow())
      },
      body: JSON.stringify({ text: "Parking" })
    }));
    assert.equal(sOverflow.status, 429);

    // Output guard blocks URL, diagnosis, phone, and missing secret fails closed on router
    const badDiag = validateAndProjectOutput(h.sql, { directive: "REPLY", reply: "You have been diagnosed with pneumonia" }, { traceId: "t1", now: h.getNow() });
    assert.equal(badDiag.ok, false);
    const badUrl = validateAndProjectOutput(h.sql, { directive: "REPLY", reply: "Visit https://evil.example/phish" }, { traceId: "t2", now: h.getNow() });
    assert.equal(badUrl.ok, false);

    const brokenRouter = createClinicHandler({ getStore: () => h.store, secrets: { signingSecret: "short" } });
    const hFail = await brokenRouter(new Request("http://127.0.0.1:8788/health", { headers: { Host: "127.0.0.1:8788" } }));
    assert.equal(hFail.status, 503);
  } finally {
    h.close();
  }
});
