import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const BASE_URL = process.env.SMOKE_URL || "http://127.0.0.1:8787";
const parsedUrl = new URL(BASE_URL);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

if (!LOOPBACK_HOSTS.has(parsedUrl.hostname)) {
  throw new Error(`Refusing non-loopback smoke target: ${parsedUrl.hostname}`);
}

function loadDevVars() {
  const varsPath = path.join(process.cwd(), ".dev.vars");
  if (!fs.existsSync(varsPath)) {
    throw new Error(".dev.vars is required for local smoke checks");
  }
  const vars = Object.create(null);
  const raw = fs.readFileSync(varsPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    vars[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  if (!vars.TOOL_SECRET || !vars.DESK_SECRET || !vars.TICK_SECRET) {
    throw new Error("Missing required secrets in .dev.vars");
  }
  return vars;
}

async function req(method, route, { token = "", headers = {}, body = undefined } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined && !reqHeaders["Content-Type"]) {
    reqHeaders["Content-Type"] = "application/json";
  }
  const res = await fetch(`${BASE_URL.replace(/\/$/, "")}${route}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
    redirect: "manual"
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function main() {
  const secrets = loadDevVars();
  const startedAt = new Date().toISOString();

  // Ensure initial PAUSED mode before starting
  const modeInit = await req("POST", "/ops/mode", {
    token: secrets.DESK_SECRET,
    body: { mode: "PAUSED" }
  });
  assert.equal(modeInit.status, 200);

  // Health and static assets
  const health = await req("GET", "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.json, { ok: true });

  for (const staticPath of ["/", "/index.html", "/desk.mjs", "/desk.css"]) {
    const res = await req("GET", staticPath);
    assert.equal(res.status, 200, `Expected 200 for ${staticPath}`);
    assert.ok(res.headers.get("Content-Security-Policy")?.includes("script-src 'self'"));
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal((await req("GET", "/.dev.vars")).status, 404);

  // S1: Auth, cross-role, methods, types, oversized body
  assert.equal((await req("POST", "/v1/turn", { body: { lang: "en", intent: "track", text: "Hi" } })).status, 401);
  assert.equal((await req("POST", "/v1/turn", { token: "wrong", body: { lang: "en", intent: "track", text: "Hi" } })).status, 401);
  assert.equal((await req("POST", "/v1/turn", { token: secrets.DESK_SECRET, body: { lang: "en", intent: "track", text: "Hi" } })).status, 403);
  assert.equal((await req("GET", "/ops/queue", { token: secrets.TOOL_SECRET })).status, 403);
  assert.equal((await req("POST", "/v1/tick", { token: secrets.DESK_SECRET, body: {} })).status, 403);
  assert.equal((await req("GET", "/v1/turn")).status, 405);
  assert.equal((await req("GET", "/unknown-route")).status, 404);
  assert.equal((await req("GET", "/ops/queue?token=abc", { token: secrets.DESK_SECRET })).status, 400);
  assert.equal(
    (await req("POST", "/v1/turn", { token: secrets.TOOL_SECRET, headers: { "Content-Type": "text/plain" }, body: "{}" })).status,
    415
  );
  assert.equal(
    (await req("POST", "/v1/turn", { token: secrets.TOOL_SECRET, body: "{broken" })).status,
    400
  );
  assert.equal(
    (await req("POST", "/v1/turn", { token: secrets.TOOL_SECRET, body: { lang: "en", intent: "track", text: "x".repeat(8500) } })).status,
    413
  );

  // S2: PAUSED stops /v1/turn while /local/turn works in local dev
  assert.equal(
    (await req("POST", "/v1/turn", { token: secrets.TOOL_SECRET, body: { lang: "en", intent: "track", text: "Track NS-101" } })).status,
    503
  );

  const passARes = await req("POST", "/ops/pass", { token: secrets.DESK_SECRET, body: { customer: "A" } });
  assert.equal(passARes.status, 200);
  const passA = passARes.json.pass;
  assert.match(passA, /^[0-9A-F]{12}$/);

  const simTrack = await req("POST", "/local/turn", {
    token: secrets.DESK_SECRET,
    body: { pass: passA, lang: "en", intent: "track", order: "NS-101", text: "Track NS-101" }
  });
  assert.equal(simTrack.status, 200);
  assert.equal(simTrack.json.state, "VERIFY_CUSTOMER");
  assert.equal(simTrack.json.directive, "REPLY");
  assert.match(simTrack.json.reply, /NS-101/);
  const ticketA = simTrack.json.ticket;

  // Foreign pass B learns nothing about A's ticket
  const passBRes = await req("POST", "/ops/pass", { token: secrets.DESK_SECRET, body: { customer: "B" } });
  const passB = passBRes.json.pass;
  const foreignRead = await req("POST", "/local/turn", {
    token: secrets.DESK_SECRET,
    body: { pass: passB, ticket: ticketA, lang: "en", intent: "track", text: "Check my ticket" }
  });
  assert.equal(foreignRead.status, 200);
  assert.notEqual(foreignRead.json.ticket, ticketA);

  // S3 + S2: Operator note with HTML tags, version conflict 409, idempotent requestId
  const pktRes = await req("GET", `/ops/cases/${ticketA}`, { token: secrets.DESK_SECRET });
  assert.equal(pktRes.status, 200);
  const ver = pktRes.json.version;

  const noteCmd = {
    command: "note",
    version: ver,
    requestId: `smoke-note-${Date.now()}`,
    detail: { actor: "operator", text: "<script>alert('xss')</script> checked" }
  };
  const noteOk = await req("POST", `/ops/cases/${ticketA}`, { token: secrets.DESK_SECRET, body: noteCmd });
  assert.equal(noteOk.status, 200);
  const noteDup = await req("POST", `/ops/cases/${ticketA}`, { token: secrets.DESK_SECRET, body: noteCmd });
  assert.equal(noteDup.status, 200);
  assert.equal(noteDup.json.version, ver + 1);
  const staleConflict = await req("POST", `/ops/cases/${ticketA}`, {
    token: secrets.DESK_SECRET,
    body: { command: "takeover", version: ver, requestId: `smoke-stale-${Date.now()}`, detail: { reason: "Stale test" } }
  });
  assert.equal(staleConflict.status, 409);

  // S4: Tick execution and queue verification
  const tick1 = await req("POST", "/v1/tick", { token: secrets.TICK_SECRET, body: {} });
  assert.equal(tick1.status, 200);
  assert.equal(typeof tick1.json.warned, "number");
  assert.equal(typeof tick1.json.overdue, "number");
  assert.equal(typeof tick1.json.drafts, "number");

  const queueAfterTick = await req("GET", "/ops/queue?page=1", { token: secrets.DESK_SECRET });
  assert.equal(queueAfterTick.status, 200);
  assert.ok(queueAfterTick.json.lastTick !== null);

  // S6: 30 local read-only /v1/turn calls across A..E (6 per pass, under 12/pass and 60/store limits)
  assert.equal((await req("POST", "/ops/mode", { token: secrets.DESK_SECRET, body: { mode: "ACTIVE" } })).status, 200);
  const passes = {};
  const orders = { A: "NS-101", B: "NS-202", C: "NS-203", D: "NS-204", E: "NS-205" };
  for (const who of "ABCDE") {
    const p = await req("POST", "/ops/pass", { token: secrets.DESK_SECRET, body: { customer: who } });
    assert.equal(p.status, 200);
    passes[who] = p.json.pass;
  }

  const durationsMs = [];
  for (let i = 0; i < 30; i++) {
    const who = "ABCDE"[i % 5];
    const t0 = performance.now();
    const res = await req("POST", "/v1/turn", {
      token: secrets.TOOL_SECRET,
      body: {
        pass: passes[who],
        lang: "en",
        intent: "track",
        order: orders[who],
        text: `Track ${orders[who]} probe ${i}`
      }
    });
    const elapsed = performance.now() - t0;
    assert.equal(res.status, 200, `Probe ${i} failed with ${res.status}: ${res.text}`);
    assert.ok(!res.text.includes(secrets.TOOL_SECRET), "Secret reflected in response!");
    assert.ok(!res.text.includes(secrets.DESK_SECRET), "Secret reflected in response!");
    assert.ok(!res.text.includes(secrets.TICK_SECRET), "Secret reflected in response!");
    if (elapsed >= 5000) {
      throw new Error(`Latency threshold exceeded (>=5000ms): ${elapsed.toFixed(1)}ms`);
    }
    durationsMs.push(elapsed);
  }

  // Upgrade v2 smoke checks (if upgrade secrets exist in .dev.vars)
  let v2Verified = false;
  if (secrets.FLOW_SECRET && secrets.VOICE_SECRET && secrets.MCP_SECRET) {
    const startG = await req("POST", "/v2/journey/start", {
      token: secrets.TOOL_SECRET,
      body: {
        pass: passes.A,
        ticket: "",
        order: "NS-103",
        lang: "en",
        intent: "diagnostic",
        text: "Damaged Dock NS-103",
        evidence: "",
        fault: "",
        channel: "whatsapp"
      }
    });
    assert.equal(startG.status, 200, `Expected 200 on /v2/journey/start, got ${startG.status}`);
    assert.equal(startG.json.directive, "GUIDED");

    const flowStep1 = await req("POST", "/v2/flow/step", {
      token: secrets.FLOW_SECRET,
      body: { journeyId: startG.json.journeyId, version: 1, step: "resume", value: "" }
    });
    assert.equal(flowStep1.status, 200);
    assert.equal(flowStep1.json.step, "select");

    const pktG = await req("GET", `/ops/cases/${startG.json.ticket}`, { token: secrets.DESK_SECRET });
    const evAttach = await req("POST", "/v2/evidence", {
      token: secrets.DESK_SECRET,
      body: {
        requestId: `smoke-ev-${Date.now()}`,
        ticket: startG.json.ticket,
        version: pktG.json.version,
        kind: "photo",
        origin: "customer",
        ref: `PHOTO-${Date.now() % 10000}`
      }
    });
    assert.equal(evAttach.status, 200);

    const mcpList = await req("POST", "/v2/mcp", {
      token: secrets.MCP_SECRET,
      headers: { Accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }
    });
    assert.equal(mcpList.status, 200, `MCP tools/list failed: ${mcpList.status} ${mcpList.text}`);
    assert.ok(mcpList.json?.result?.tools?.length === 3);
    v2Verified = true;
  }

  durationsMs.sort((a, b) => a - b);
  const p95Ms = durationsMs[28]; // 29th observation out of 30
  assert.ok(p95Ms < 2000, `Expected p95 < 2000ms, got ${p95Ms.toFixed(2)}ms`);

  // Restore PAUSED mode cleanly at end
  const modeEnd = await req("POST", "/ops/mode", {
    token: secrets.DESK_SECRET,
    body: { mode: "PAUSED" }
  });
  assert.equal(modeEnd.status, 200);

  console.log(
    JSON.stringify({
      ok: true,
      observedAt: startedAt,
      baseUrl: BASE_URL,
      samples: durationsMs.length,
      minMs: Number(durationsMs[0].toFixed(2)),
      p95Ms: Number(p95Ms.toFixed(2)),
      maxMs: Number(durationsMs[durationsMs.length - 1].toFixed(2)),
      v2Verified,
      modeRestored: "PAUSED"
    })
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
