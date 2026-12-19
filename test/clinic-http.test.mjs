import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { generateClinicSecrets, loadClinicStaticAsset, startClinicHttpServer } from "../src/clinic/node-server.mjs";

function makeHandler(opts = {}) {
  const handle = openClinicDatabase(":memory:");
  const secrets = opts.secrets ?? generateClinicSecrets();
  let now = opts.nowStart ?? istDateTimeToUtcMs("2027-01-04", 9, 0);
  const store = new ClinicStoreCore({
    sql: handle.sql,
    secret: secrets.signingSecret || "fallback-only-for-test-inner",
    nowFn: () => now
  });
  const handler = createClinicHandler({
    getStore: () => store,
    secrets,
    loadStaticAsset: loadClinicStaticAsset,
    demoMode: Boolean(opts.demoMode),
    demoHooks: {
      getNow: () => now,
      advanceMinutes: (m) => {
        now += m * 60000;
        return now;
      },
      setNow: (ms) => {
        now = ms;
        return now;
      },
      reset: () => now
    }
  });
  return { handle, secrets, store, handler, getNow: () => now, setNow: (v) => { now = v; } };
}

test("HTTP S1: fail closed on missing/short/reused secrets, auth rejection, and RBAC 403", async () => {
  // Missing secrets -> 503
  const missing = makeHandler({
    secrets: { signingSecret: "", receptionKey: "", supervisorKey: "", webhookSecret: "" }
  });
  try {
    const r = await missing.handler(new Request("http://127.0.0.1/health"));
    assert.equal(r.status, 503);
  } finally {
    missing.handle.close();
  }

  // Reused secrets across roles -> 503
  const sameKey = "reused-secret-key-0123456789";
  const reused = makeHandler({
    secrets: { signingSecret: "sig-secret-key-0123456789", receptionKey: sameKey, supervisorKey: sameKey, webhookSecret: "whk-secret-key-0123456789" }
  });
  try {
    const r = await reused.handler(new Request("http://127.0.0.1/health"));
    assert.equal(r.status, 503);
  } finally {
    reused.handle.close();
  }

  // Valid secrets over loopback HTTP
  const ctx = makeHandler({ demoMode: false });
  const srv = await startClinicHttpServer({ handler: ctx.handler });
  try {
    assert.equal((await fetch(`${srv.url}/clinic/desk`)).status, 401);
    assert.equal((await fetch(srv.url + "/clinic/sim/turn", {method:"POST"})).status, 404);
    assert.equal((await fetch(`${srv.url}/clinic/v1/turn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 401);
    assert.equal((await fetch(`${srv.url}/clinic/demo/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"role":"RECEPTION"}' })).status, 404);

    // Reception blocked from supervisor-only actions (403)
    for (const action of ["block", "unblock", "correctAttendance", "withdrawReport", "revokeRecall", "setMode"]) {
      const res = await fetch(`${srv.url}/clinic/command`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ctx.secrets.receptionKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action, requestId: `rbac-${action}`, mode: "ACTIVE" })
      });
      assert.equal(res.status, 403, `Reception must receive 403 on ${action}`);
    }

    // Supervisor allowed on setMode
    const supOk = await fetch(`${srv.url}/clinic/command`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.secrets.supervisorKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "setMode", mode: "ACTIVE", requestId: "sup-mode-1" })
    });
    assert.equal(supOk.status, 200);
    assert.equal((await supOk.json()).mode, "ACTIVE");
  } finally {
    await srv.close();
    ctx.handle.close();
  }
});

test("HTTP S2 & S3: static allowlist, CSP, host/origin guards, 8 KiB body cap, rate limit 429, and demo routes", async () => {
  const ctx = makeHandler({ demoMode: true });
  const srv = await startClinicHttpServer({ handler: ctx.handler });
  try {
    // Allowlisted assets have CSP & no CORS
    for (const p of ["/", "/desk.mjs", "/desk.css"]) {
      const r = await fetch(`${srv.url}${p}`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("access-control-allow-origin"), null);
      assert.equal(r.headers.get("cache-control"), "private, no-store");
      assert.match(r.headers.get("content-security-policy") || "", /default-src 'self'/);
    }
    assert.equal((await fetch(`${srv.url}/../package.json`)).status, 404);
    assert.equal((await fetch(`${srv.url}/secrets.json`)).status, 404);

    // Demo login works on localhost when demoMode: true
    const login = await fetch(`${srv.url}/clinic/demo/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "SUPERVISOR" })
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();

    // Cross-origin POST rejected 403
    const crossOrigin = await fetch(`${srv.url}/clinic/command`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Origin: "https://attacker.example", "Content-Type": "application/json" },
      body: JSON.stringify({ action: "setMode", mode: "PAUSED", requestId: "csrf-1" })
    });
    assert.equal(crossOrigin.status, 403);

    // Non-loopback Host rejected 403
    const badHost = await new Promise((resolve, reject) => {
      const u = new URL(srv.url);
      const req = http.request({ host: u.hostname, port: u.port, path: "/health", headers: { Host: "bad-host.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(badHost, 403);

    // 415 Media type & 413 Payload > 8 KiB
    const badType = await fetch(`${srv.url}/clinic/desk/turn`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain" },
      body: "text"
    });
    assert.equal(badType.status, 415);

    const tooBig = await fetch(`${srv.url}/clinic/desk/turn`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "big-1", text: "a".repeat(8300) })
    });
    assert.equal(tooBig.status, 413);

    // Rate limit 429 on > 12 turns/min on a session
    const sess = await (await fetch(`${srv.url}/clinic/session`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ alias: "A", requestId: "rl-sess" })
    })).json();
    let hit429 = false;
    for (let i = 0; i < 14; i += 1) {
      const res = await fetch(`${srv.url}/clinic/sim/turn`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: `rl-${i}`, sessionId: sess.sessionId, text: `hi ${i}` })
      });
      if (res.status === 429) hit429 = true;
    }
    assert.equal(hit429, true);

    await fetch(srv.url + "/clinic/command", {method:"POST",headers:{Authorization:"Bearer "+ctx.secrets.supervisorKey,"Content-Type":"application/json"},body:JSON.stringify({action:"setMode",mode:"ACTIVE",requestId:"enable-test"})});
    // WA webhook ignores raw alias
    const waBypassAttempt = await (await fetch(`${srv.url}/clinic/v1/turn`, {
      method: "POST",
      headers: { "X-Clinic-Webhook-Secret": ctx.secrets.webhookSecret, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "wa-bypass", alias: "A", source: "DESK", service: "CONSULT", intent: "save" })
    })).json();
    assert.equal(waBypassAttempt.authenticated, false);
    assert.equal(waBypassAttempt.action, "NEED_IDENTITY");
  } finally {
    await srv.close();
    ctx.handle.close();
  }
});
