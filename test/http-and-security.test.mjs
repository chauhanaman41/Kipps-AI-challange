import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BASE_TIME, createDeterministicHelpers, createNodeSqlAdapter } from "./support/helpers.mjs";
import { StoreCore } from "../src/store.mjs";
import { handleRequest } from "../src/router.mjs";

function makeHttpHarness({ localOnly = "1", overrides = {} } = {}) {
  const raw = new DatabaseSync(":memory:");
  const sql = createNodeSqlAdapter(raw);
  let now = BASE_TIME;
  const helpers = createDeterministicHelpers(1);
  const store = new StoreCore(sql, { now: () => now, helpers });
  store.init();

  const secrets = {
    TOOL_SECRET: "11".repeat(32),
    DESK_SECRET: "22".repeat(32),
    TICK_SECRET: "33".repeat(32)
  };

  const env = {
    ...secrets,
    LOCAL_ONLY: localOnly,
    STORE: {
      getByName(name) {
        assert.equal(name, "northstar-v1");
        return store;
      }
    },
    ASSETS: {
      async fetch(req) {
        const p = new URL(req.url).pathname;
        const file = p === "/" ? "index.html" : p.slice(1);
        const fullPath = path.join(process.cwd(), "public", file);
        const content = fs.readFileSync(fullPath);
        const ct = file.endsWith(".mjs")
          ? "text/javascript; charset=utf-8"
          : file.endsWith(".css")
            ? "text/css; charset=utf-8"
            : "text/html; charset=utf-8";
        return new Response(content, { status: 200, headers: { "Content-Type": ct } });
      }
    },
    ...overrides
  };

  async function call(method, pathAndQuery, { token = "", headers = {}, body = undefined } = {}) {
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    if (body !== undefined && !reqHeaders["Content-Type"]) {
      reqHeaders["Content-Type"] = "application/json";
    }
    const init = {
      method,
      headers: reqHeaders
    };
    if (body !== undefined) {
      init.body = typeof body === "string" ? body : JSON.stringify(body);
    }
    const req = new Request(`http://127.0.0.1:8787${pathAndQuery}`, init);
    return handleRequest(req, env);
  }

  return {
    env,
    store,
    secrets,
    call,
    advance: (ms) => { now += ms; }
  };
}

test("S1: Health, secret fail-closed checks (missing, blank, reused), auth, 404/405/400/413/415, and LOCAL_ONLY gate", async () => {
  const h = makeHttpHarness({ localOnly: "1" });

  // Healthy
  const okHealth = await h.call("GET", "/health");
  assert.equal(okHealth.status, 200);
  assert.deepEqual(await okHealth.json(), { ok: true });

  // Fail closed on missing, blank, or reused secrets
  for (const badEnv of [
    { TOOL_SECRET: "" },
    { DESK_SECRET: "   " },
    { TOOL_SECRET: h.secrets.DESK_SECRET },
    { TICK_SECRET: h.secrets.TOOL_SECRET }
  ]) {
    const hBad = makeHttpHarness({ overrides: badEnv });
    const r = await hBad.call("GET", "/health");
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: "UNAVAILABLE" });
  }

  // Missing, wrong, and cross-role credentials
  const routes = [
    ["POST", "/v1/turn", "TOOL_SECRET"],
    ["POST", "/v1/tick", "TICK_SECRET"],
    ["POST", "/ops/pass", "DESK_SECRET"],
    ["POST", "/ops/mode", "DESK_SECRET"],
    ["GET", "/ops/queue", "DESK_SECRET"],
    ["GET", "/ops/cases/RI-000000000001", "DESK_SECRET"],
    ["POST", "/ops/cases/RI-000000000001", "DESK_SECRET"],
    ["POST", "/local/turn", "DESK_SECRET"]
  ];

  for (const [method, route, role] of routes) {
    const missing = await h.call(method, route, { body: method === "POST" ? {} : undefined });
    assert.equal(missing.status, 401);

    const wrong = await h.call(method, route, { token: "deadbeef", body: method === "POST" ? {} : undefined });
    assert.equal(wrong.status, 401);

    const crossRole = role === "TOOL_SECRET" ? h.secrets.DESK_SECRET : h.secrets.TOOL_SECRET;
    const forbidden = await h.call(method, route, { token: crossRole, body: method === "POST" ? {} : undefined });
    assert.equal(forbidden.status, 403);
  }

  // Wrong methods 405, unknown path 404, query credential rejected 400
  assert.equal((await h.call("GET", "/v1/turn")).status, 405);
  assert.equal((await h.call("POST", "/health")).status, 405);
  assert.equal((await h.call("GET", "/unknown", { token: h.secrets.DESK_SECRET })).status, 404);
  assert.equal((await h.call("GET", "/ops/queue?token=abc", { token: h.secrets.DESK_SECRET })).status, 400);

  // Wrong content-type 415, malformed JSON 400, unknown fields 400, oversized body 413
  assert.equal(
    (await h.call("POST", "/v1/turn", {
      token: h.secrets.TOOL_SECRET,
      headers: { "Content-Type": "text/plain" },
      body: "{}"
    })).status,
    415
  );
  assert.equal(
    (await h.call("POST", "/v1/turn", {
      token: h.secrets.TOOL_SECRET,
      body: "{bad json"
    })).status,
    400
  );
  assert.equal(
    (await h.call("POST", "/v1/turn", {
      token: h.secrets.TOOL_SECRET,
      body: { lang: "en", intent: "track", text: "Hi", extraField: "bad" }
    })).status,
    400
  );
  assert.equal(
    (await h.call("POST", "/v1/turn", {
      token: h.secrets.TOOL_SECRET,
      body: { lang: "en", intent: "track", text: "x".repeat(9000) }
    })).status,
    413
  );

  // Deployed config (LOCAL_ONLY absent) hides /local/turn with 404
  const hProd = makeHttpHarness({ localOnly: "0" });
  assert.equal(
    (await hProd.call("POST", "/local/turn", {
      token: hProd.secrets.DESK_SECRET,
      body: { lang: "en", intent: "track", text: "Track NS-101" }
    })).status,
    404
  );
});

test("S1 & S2: Rate limits (12/pass/min, invalid bucket, 60/store/min), PAUSED mode revocation, and 409/idempotency", async () => {
  const h = makeHttpHarness();

  // Default PAUSED blocks /v1/turn with 503
  const pausedRes = await h.call("POST", "/v1/turn", {
    token: h.secrets.TOOL_SECRET,
    body: { lang: "en", intent: "track", text: "Track NS-101" }
  });
  assert.equal(pausedRes.status, 503);

  // Activate mode and issue pass
  assert.equal((await h.call("POST", "/ops/mode", { token: h.secrets.DESK_SECRET, body: { mode: "ACTIVE" } })).status, 200);
  const pRes = await h.call("POST", "/ops/pass", { token: h.secrets.DESK_SECRET, body: { customer: "A" } });
  const passA = (await pRes.json()).pass;

  // 12 requests per pass per minute allowed, 13th throttled with 429
  for (let i = 0; i < 12; i++) {
    const r = await h.call("POST", "/v1/turn", {
      token: h.secrets.TOOL_SECRET,
      body: { pass: passA, lang: "en", intent: "track", order: "NS-101", text: `Track NS-101 #${i}` }
    });
    assert.equal(r.status, 200);
  }
  const throttled = await h.call("POST", "/v1/turn", {
    token: h.secrets.TOOL_SECRET,
    body: { pass: passA, lang: "en", intent: "track", order: "NS-101", text: "Track NS-101 #13" }
  });
  assert.equal(throttled.status, 429);
  assert.deepEqual(await throttled.json(), { error: "THROTTLED" });

  // Invalid pass bucket throttling
  h.advance(61000);
  for (let i = 0; i < 12; i++) {
    const r = await h.call("POST", "/v1/turn", {
      token: h.secrets.TOOL_SECRET,
      body: { pass: "FFFFFFFFFFFF", lang: "en", intent: "track", text: `Try ${i}` }
    });
    assert.equal(r.status, 200);
  }
  assert.equal(
    (await h.call("POST", "/v1/turn", {
      token: h.secrets.TOOL_SECRET,
      body: { pass: "FFFFFFFFFFFF", lang: "en", intent: "track", text: "Try 13" }
    })).status,
    429
  );

  // Explicit PAUSED revokes active passes and clears challenges
  h.advance(61000);
  const cancelRes = await h.call("POST", "/v1/turn", {
    token: h.secrets.TOOL_SECRET,
    body: { pass: passA, lang: "en", intent: "cancel", order: "NS-102", text: "Cancel NS-102" }
  });
  const cancelTicket = (await cancelRes.json()).ticket;

  assert.equal((await h.call("POST", "/ops/mode", { token: h.secrets.DESK_SECRET, body: { mode: "PAUSED" } })).status, 200);
  assert.equal((await h.call("POST", "/ops/mode", { token: h.secrets.DESK_SECRET, body: { mode: "ACTIVE" } })).status, 200);

  // Old passA must be revoked!
  const revokedTry = await h.call("POST", "/v1/turn", {
    token: h.secrets.TOOL_SECRET,
    body: { pass: passA, ticket: cancelTicket, lang: "en", intent: "track", order: "NS-101", text: "Track NS-101" }
  });
  assert.notEqual((await revokedTry.json()).ticket, cancelTicket);

  // Operator version conflict (409) and duplicate requestId idempotency
  const pkt1 = await (await h.call("GET", `/ops/cases/${cancelTicket}`, { token: h.secrets.DESK_SECRET })).json();
  const cmdBody = { command: "takeover", version: pkt1.version, requestId: "uuid-op-1", detail: { reason: "Review" } };
  const op1 = await h.call("POST", `/ops/cases/${cancelTicket}`, { token: h.secrets.DESK_SECRET, body: cmdBody });
  assert.equal(op1.status, 200);
  // Duplicate requestId returns 200 with same packet even though version incremented
  const op1Dup = await h.call("POST", `/ops/cases/${cancelTicket}`, { token: h.secrets.DESK_SECRET, body: cmdBody });
  assert.equal(op1Dup.status, 200);
  assert.equal((await op1Dup.json()).version, pkt1.version + 1);
  // Different requestId with stale version returns 409
  const stale = await h.call("POST", `/ops/cases/${cancelTicket}`, {
    token: h.secrets.DESK_SECRET,
    body: { command: "manual_verified", version: pkt1.version, requestId: "uuid-op-2", detail: { reference: "M1" } }
  });
  assert.equal(stale.status, 409);
});

test("S3: Static assets allowlist, CSP headers, and no secrets in public/ or workflows/", async () => {
  const h = makeHttpHarness();
  for (const p of ["/", "/index.html", "/desk.mjs", "/desk.css"]) {
    const res = await h.call("GET", p);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("Content-Security-Policy").includes("script-src 'self'"));
    assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  }
  assert.equal((await h.call("GET", "/../.dev.vars")).status, 404);

  // Public files must never use innerHTML or browser storage
  const deskSrc = fs.readFileSync(path.join(process.cwd(), "public", "desk.mjs"), "utf8");
  assert.doesNotMatch(deskSrc, /innerHTML|localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(deskSrc, /TOOL_SECRET|TICK_SECRET/);

  // Workflow export must be sanitized, loopback-only, Asia/Kolkata, timeout 4000, no credentials/secrets
  const wfRaw = fs.readFileSync(path.join(process.cwd(), "workflows", "deadlines.json"), "utf8");
  const wf = JSON.parse(wfRaw);
  assert.equal(wf.name, "ResolveIQ deadlines");
  assert.equal(wf.settings.timezone, "Asia/Kolkata");
  assert.equal(wf.settings.saveDataSuccessExecution, "none");
  assert.equal(wf.settings.saveExecutionProgress, false);
  const httpNode = wf.nodes.find((n) => n.name === "Check deadlines");
  assert.ok(httpNode);
  assert.equal(httpNode.parameters.method, "POST");
  assert.equal(httpNode.parameters.url, "http://127.0.0.1:8787/v1/tick");
  assert.equal(httpNode.parameters.options.timeout, 4000);
  assert.equal(httpNode.retryOnFail, false);
  assert.equal(httpNode.credentials, undefined);
  assert.doesNotMatch(wfRaw, /Bearer\s+[0-9A-Fa-f]{16,}/);
});

test("S1: Smoke script refuses non-loopback SMOKE_URL", async () => {
  const { execFileSync } = await import("node:child_process");
  assert.throws(() => {
    execFileSync(process.execPath, ["scripts/smoke.mjs"], {
      env: { ...process.env, SMOKE_URL: "https://example.com" },
      stdio: "pipe"
    });
  }, /Refusing non-loopback smoke target/);
});

test("S1 & U13: v2 route auth, LOCAL_ONLY hiding, and fail-closed on missing/reused adapter secrets", async () => {
  const h = makeHttpHarness({
    localOnly: "1",
    overrides: {
      FLOW_SECRET: "44".repeat(32),
      WEB_SECRET: "55".repeat(32),
      MOBILE_SECRET: "66".repeat(32),
      INSTAGRAM_SECRET: "77".repeat(32),
      VOICE_SECRET: "88".repeat(32),
      MCP_SECRET: "99".repeat(32)
    }
  });

  // Cross-role rejections on v2 routes
  assert.equal(
    (await h.call("POST", "/v2/journey/step", { token: h.secrets.TOOL_SECRET, body: {} })).status,
    403
  );
  assert.equal(
    (await h.call("POST", "/v2/voice/context", { token: h.env.WEB_SECRET, body: {} })).status,
    403
  );
  assert.equal(
    (await h.call("POST", "/v2/permission", { token: h.secrets.TOOL_SECRET, body: {} })).status,
    403
  );

  // Fail closed (503) when adapter secret is missing or reused
  const hMissingFlow = makeHttpHarness({ overrides: { FLOW_SECRET: "" } });
  assert.equal(
    (await hMissingFlow.call("POST", "/v2/flow/step", { token: "44".repeat(32), body: {} })).status,
    503
  );
  const hReusedFlow = makeHttpHarness({ overrides: { FLOW_SECRET: h.secrets.TOOL_SECRET } });
  assert.equal(
    (await hReusedFlow.call("POST", "/v2/journey/step", { token: h.secrets.TOOL_SECRET, body: {} })).status,
    503
  );

  // LOCAL_ONLY=0 hides /v2/local/* and /local/journey/* with 404
  const hRemote = makeHttpHarness({ localOnly: "0" });
  for (const r of ["/v2/local/event", "/v2/local/dispatch", "/local/journey/start", "/local/journey/step"]) {
    assert.equal(
      (await hRemote.call("POST", r, { token: hRemote.secrets.DESK_SECRET, body: {} })).status,
      404
    );
  }
});
