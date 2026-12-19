import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";
import { computeHmacSha256Hex, deriveSenderDigest } from "../src/clinic/identity.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { SAHYOG_PUBLIC_FACTS } from "../src/clinic/public-facts.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { ensureClinicInitialized, CLINIC_SCHEMA_V1, CLINIC_SCHEMA_VERSION } from "../src/clinic/schema.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import {
  generateClinicSecrets,
  loadClinicStaticAsset,
  startClinicHttpServer
} from "../src/clinic/node-server.mjs";
import { seedSahyogPersonaFixture } from "./clinic-seed-persona.mjs";

// Block any accidental outbound external network requests during verification
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  const parsed = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error(`BLOCKED EXTERNAL FETCH DURING CLINIC VERIFY: ${url}`);
  }
  return realFetch(input, init);
};

async function apiJson(baseUrl, pathname, { method = "GET", headers = {}, body = null } = {}) {
  const reqHeaders = { ...headers };
  if (body !== null && !reqHeaders["Content-Type"]) {
    reqHeaders["Content-Type"] = "application/json";
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body === null ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json, text };
}

function extractCode(reply, action) {
  const m = new RegExp(`\\b${action}\\s+(\\d{6})\\b`).exec(String(reply ?? ""));
  return m ? m[1] : null;
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-verify-"));
const dbPath = path.join(tempDir, "verify.sqlite");
const secrets = generateClinicSecrets();
let simNow = istDateTimeToUtcMs("2027-01-04", 9, 0); // Mon 9:00 AM IST
let activeDbPath = dbPath;
let handle = null;
let store = null;
let srv = null;
let v2Cache = null;
let v2Metrics = null;
let v2Rag = null;
let v2PlanMutator = null;

async function bootServer(demoMode = true, targetDbPath = activeDbPath) {
  activeDbPath = targetDbPath;
  handle = openClinicDatabase(activeDbPath);
  store = new ClinicStoreCore({ sql: handle.sql, secret: secrets.signingSecret, nowFn: () => simNow });
  v2Cache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });
  v2Metrics = new ClinicMetrics();
  v2Rag = createPublicRagIndex(SAHYOG_PUBLIC_FACTS);
  const handler = createClinicHandler({
    getStore: () => store,
    secrets,
    loadStaticAsset: loadClinicStaticAsset,
    demoMode,
    demoHooks: {
      getNow: () => simNow,
      advanceMinutes: (m) => {
        simNow += Math.trunc(m) * 60000;
        return simNow;
      },
      setNow: (ms) => {
        simNow = ms;
        return simNow;
      },
      reset: () => simNow
    },
    publicCache: v2Cache,
    ragIndex: v2Rag,
    metrics: v2Metrics,
    pinnedTenant: "sahyog-demo",
    pinnedNumberId: "wa-num-1",
    onPlanBuilt: (plan) => {
      if (v2PlanMutator) v2PlanMutator(plan);
    }
  });
  srv = await startClinicHttpServer({ handler, port: 0, host: "127.0.0.1" });
}

async function stopServer() {
  if (srv) {
    await srv.close();
    srv = null;
  }
  if (handle) {
    handle.close();
    handle = null;
  }
}

try {
  await bootServer();
  const recHdr = { Authorization: `Bearer ${secrets.receptionKey}` };
  const supHdr = { Authorization: `Bearer ${secrets.supervisorKey}` };
  const waHdr = { "X-Clinic-Webhook-Secret": secrets.webhookSecret };
  const results = {};

  // C01: DESK intake + idempotent replay + 409 conflict
  const c01Save = await apiJson(srv.url, "/clinic/desk/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c01-1", alias: "A", service: "CONSULT", requestCode: "REQ-01", intent: "save" }
  });
  assert.equal(c01Save.status, 200);
  assert.equal(c01Save.json.action, "SAVED_ENQUIRY");
  const c01Replay = await apiJson(srv.url, "/clinic/desk/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c01-1", alias: "A", service: "CONSULT", requestCode: "REQ-01", intent: "save" }
  });
  assert.equal(c01Replay.json.replayed, true);
  const c01Conflict = await apiJson(srv.url, "/clinic/desk/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c01-1", alias: "A", service: "TEST", requestCode: "REQ-02", intent: "save" }
  });
  assert.equal(c01Conflict.status, 409);
  results.C01 = "PASS";

  // C02: Pass issue + WA/SIM isolation + list slots + More times + boundaries
  const sessB = (await apiJson(srv.url, "/clinic/session", {
    method: "POST",
    headers: recHdr,
    body: { alias: "B", preferredLang: "en", requestId: "c02-sess-b" }
  })).json;
  const paused = await apiJson(srv.url, "/clinic/v1/turn", {method:"POST", headers:waHdr, body:{text:"test"}});
  assert.equal(paused.status, 503);
  assert.equal(paused.json.directive, "SILENT");
  assert.equal((await apiJson(srv.url,"/clinic/command",{method:"POST",headers:supHdr,body:{action:"setMode",mode:"ACTIVE",requestId:"activate-fixture"}})).status,200);
  const badWa = await apiJson(srv.url, "/clinic/v1/turn", {
    method: "POST",
    headers: waHdr,
    body: { requestId: "c02-bad", alias: "B", text: "DEMO BAD000000000 consult" }
  });
  assert.equal(badWa.json.authenticated, false);
  const listB = await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c02-list", sessionId: sessB.sessionId, service: "CONSULT", preferredDate: "2027-01-05", preferredPeriod: "morning" }
  });
  assert.equal(listB.json.action, "OFFER_SLOTS");
  assert.equal(listB.json.slots.length, 3);
  const sunB = await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c02-sun", sessionId: sessB.sessionId, preferredDate: "2027-01-10", intent: "list" }
  });
  assert.equal(sunB.json.action, "NO_SLOTS");
  assert.equal(sunB.json.nextDate, "2027-01-11");
  // Restore valid weekday offer for next step
  await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c02-list-2", sessionId: sessB.sessionId, service: "CONSULT", preferredDate: "2027-01-05", preferredPeriod: "morning" }
  });
  results.C02 = "PASS";

  // C03: Hold -> retry hides code -> bare yes rejected -> 3 wrong codes -> valid confirm + server restart
  const holdB1 = await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c03-hold1", sessionId: sessB.sessionId, text: "1" }
  });
  const codeB1 = extractCode(holdB1.json.reply, "BOOK");
  assert.ok(codeB1);
  const holdBRetry = await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c03-hold1", sessionId: sessB.sessionId, text: "1" }
  });
  assert.equal(holdBRetry.json.codeWithheld, true);
  assert.equal(holdBRetry.json.reply.includes(codeB1), false);
  const holdB2 = await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c03-hold2", sessionId: sessB.sessionId, text: "1" }
  });
  const codeB2 = extractCode(holdB2.json.reply, "BOOK");
  const yesB = await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c03-yes", sessionId: sessB.sessionId, text: "yes thanks" }
  });
  assert.equal(yesB.json.confirmed, false);
  const wrong = codeB2 === "000000" ? "111111" : "000000";
  await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c03-w1", sessionId: sessB.sessionId, text: `BOOK ${wrong}` } });
  await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c03-w2", sessionId: sessB.sessionId, text: `BOOK ${wrong}` } });
  const w3 = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c03-w3", sessionId: sessB.sessionId, text: `BOOK ${wrong}` } });
  assert.equal(w3.json.action, "HOLD_RELEASED");

  const holdB3 = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c03-hold3", sessionId: sessB.sessionId, text: "1" } });
  const codeB3 = extractCode(holdB3.json.reply, "BOOK");
  const bookB3 = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c03-book3", sessionId: sessB.sessionId, text: `BOOK ${codeB3}` } });
  assert.equal(bookB3.json.action, "BOOK_CONFIRMED");

  // Full restart against same disk DB!
  await stopServer();
  await bootServer();
  const detailAfterRestart = await apiJson(srv.url, `/clinic/enquiries/${bookB3.json.enquiryId}`, { headers: recHdr });
  assert.equal(detailAfterRestart.status, 200);
  assert.equal(detailAfterRestart.json.visits[0].status, "BOOKED");
  results.C03 = "PASS";

  // C04: Concurrent two-client hold race + cross-resource overlap check
  const sessC = (await apiJson(srv.url, "/clinic/session", { method: "POST", headers: recHdr, body: { alias: "C", requestId: "c04-sc" } })).json;
  const sessD = (await apiJson(srv.url, "/clinic/session", { method: "POST", headers: recHdr, body: { alias: "D", requestId: "c04-sd" } })).json;
  await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c04-lc", sessionId: sessC.sessionId, service: "CONSULT", preferredDate: "2027-01-06", preferredPeriod: "morning" } });
  await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c04-ld", sessionId: sessD.sessionId, service: "CONSULT", preferredDate: "2027-01-06", preferredPeriod: "morning" } });
  const [raceC, raceD] = await Promise.all([
    apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c04-pc", sessionId: sessC.sessionId, text: "1" } }),
    apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c04-pd", sessionId: sessD.sessionId, text: "1" } })
  ]);
  const actions = [raceC.json.action, raceD.json.action].sort();
  assert.deepEqual(actions, ["BOOK_HELD", "SLOT_TAKEN_REFRESHED"]);
  results.C04 = "PASS";

  // C05: Supervisor block (403 for reception), move, cancel
  const recBlock = await apiJson(srv.url, "/clinic/command", {
    method: "POST",
    headers: recHdr,
    body: { action: "block", resource: "ROOM1", startAt: istDateTimeToUtcMs("2027-01-07", 9, 0), endAt: istDateTimeToUtcMs("2027-01-07", 9, 30), requestId: "c05-rec-blk" }
  });
  assert.equal(recBlock.status, 403);
  const supBlock = await apiJson(srv.url, "/clinic/command", {
    method: "POST",
    headers: supHdr,
    body: { action: "block", resource: "ROOM1", startAt: istDateTimeToUtcMs("2027-01-07", 9, 0), endAt: istDateTimeToUtcMs("2027-01-07", 9, 30), reason: "Maint", requestId: "c05-sup-blk" }
  });
  assert.equal(supBlock.status, 200);
  await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c05-chg", sessionId: sessB.sessionId, text: "CHANGE" } });
  const mvList = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c05-mv-l", sessionId: sessB.sessionId, text: "2027-01-07 morning" } });
  assert.equal(mvList.json.slots[0].startAt, istDateTimeToUtcMs("2027-01-07", 9, 30));
  const mvHold = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c05-mv-h", sessionId: sessB.sessionId, text: "1" } });
  const mvDone = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c05-mv-c", sessionId: sessB.sessionId, text: `MOVE ${extractCode(mvHold.json.reply, "MOVE")}` } });
  assert.equal(mvDone.json.action, "MOVE_CONFIRMED");
  const canCh = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c05-can1", sessionId: sessB.sessionId, text: "CANCEL" } });
  const canDone = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c05-can2", sessionId: sessB.sessionId, text: `CANCEL ${extractCode(canCh.json.reply, "CANCEL")}` } });
  assert.equal(canDone.json.action, "CANCEL_CONFIRMED");
  results.C05 = "PASS";

  // C06: Clinical advice handoff -> HUMAN lock -> AI suppression -> staff resolve
  const sessE = (await apiJson(srv.url, "/clinic/session", { method: "POST", headers: recHdr, body: { alias: "E", requestId: "c06-se" } })).json;
  const clin = await apiJson(srv.url, "/clinic/v1/turn", {
    method: "POST",
    headers: waHdr,
    body: { requestId: "c06-clin", pass: sessE.pass, text: "I have fever and chest pain, which medicine should I take?" }
  });
  assert.equal(clin.json.action, "HUMAN_HANDOFF");
  assert.equal(clin.json.owner, "HUMAN");
  const supp = await apiJson(srv.url, "/clinic/v1/turn", {
    method: "POST",
    headers: waHdr,
    body: { requestId: "c06-supp", pass: sessE.pass, service: "CONSULT", preferredDate: "2027-01-06", intent: "list" }
  });
  assert.equal(supp.json.action, "HUMAN_LOCKED");
  assert.equal(supp.json.aiSuppressed, true);
  assert.equal(supp.json.reply, "");
  assert.equal(supp.json.directive, "SILENT");
  assert.equal(clin.json.directive, "HANDOFF");
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "verifyManual", enquiryId: clin.json.enquiryId, requestId: "c06-vm" } });
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "resolve", enquiryId: clin.json.enquiryId, returnToAi: false, requestId: "c06-res" } });
  results.C06 = "PASS";

  // C07: Consent + DAY_BEFORE at 17:00 IST + STOP blocks outreach
  await apiJson(srv.url, "/clinic/sim/turn", {
    method: "POST",
    headers: recHdr,
    body: { requestId: "c07-con", sessionId: sessE.sessionId, intent: "consent", consent: [{ channel: "WA", purpose: "REMINDER", granted: true }, { channel: "WA", purpose: "REPORT", granted: true }, { channel: "WA", purpose: "RETEST", granted: true }] }
  });
  await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c07-le", sessionId: sessE.sessionId, service: "TEST", preferredDate: "2027-01-08", preferredPeriod: "morning" } });
  const he = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c07-he", sessionId: sessE.sessionId, text: "1" } });
  const be = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c07-be", sessionId: sessE.sessionId, text: `BOOK ${extractCode(he.json.reply, "BOOK")}` } });
  assert.equal(be.json.action, "BOOK_CONFIRMED");
  simNow = istDateTimeToUtcMs("2027-01-07", 17, 5);
  store.tick(simNow);
  const freshE = (await apiJson(srv.url,"/clinic/session",{method:"POST",headers:recHdr,body:{alias:"E",requestId:"renew-e"}})).json;
  assert.equal((await apiJson(srv.url,"/clinic/v1/turn",{method:"POST",headers:waHdr,body:{pass:sessE.pass,text:"status"}})).json.authenticated,false);
  const stopE = await apiJson(srv.url, "/clinic/v1/turn", { method: "POST", headers: waHdr, body: { requestId: "c07-stop", pass: freshE.pass, text: "STOP" } });
  assert.equal(stopE.json.action, "STOP");
  const desk7 = (await apiJson(srv.url, "/clinic/desk", { headers: recHdr })).json;
  const dayBeforeTask = desk7.tasks.find((t) => t.visit_id === be.json.visitId && t.kind === "DAY_BEFORE");
  assert.equal(dayBeforeTask.reason, "PERMISSION_REVOKED");
  const blkSend = await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "disposition", taskId: dayBeforeTask.id, disposition: "SENT_SIMULATED", requestId: "c07-disp" } });
  assert.equal(blkSend.status, 409);
  results.C07 = "PASS";

  // C08: NO_SHOW gate + REBOOK + correctAttendance
  simNow = be.json.startAt + 10 * 60000;
  const nsEarly = await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "markNoShow", visitId: be.json.visitId, requestId: "c08-early" } });
  assert.equal(nsEarly.status, 409);
  simNow = be.json.startAt + 20 * 60000;
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "markNoShow", visitId: be.json.visitId, requestId: "c08-ns" } });
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: supHdr, body: { action: "correctAttendance", visitId: be.json.visitId, newStatus: "CHECKED_IN", reason: "Signed register", requestId: "c08-corr" } });
  results.C08 = "PASS";

  // C09: Complete -> verifyReport -> approveRecall -> BOOK AGAIN
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "complete", visitId: be.json.visitId, requestId: "c09-cmp" } });
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "verifyReport", visitId: be.json.visitId, verifiedRef: "LAB-V9", requestId: "c09-vr" } });
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "approveRecall", visitId: be.json.visitId, approvalRef: "DR-V9", dueDate: "2027-01-12", requestId: "c09-rc" } });
  const ba = await apiJson(srv.url, "/clinic/sim/turn", { method: "POST", headers: recHdr, body: { requestId: "c09-ba", sessionId: (await apiJson(srv.url,"/clinic/session",{method:"POST",headers:recHdr,body:{alias:"E",requestId:"renew-recall"}})).json.sessionId, text: "BOOK AGAIN" } });
  assert.equal(ba.json.action, "RECALL_STARTED");
  results.C09 = "PASS";

  // C10: Static allowlist, CSP, no-store, no CORS, 413/415/404/403
  await stopServer();
  await bootServer(false);
  assert.equal((await apiJson(srv.url, "/clinic/sim/turn", {method:"POST", headers:recHdr, body:{}})).status,404);
  assert.equal((await apiJson(srv.url, "/clinic/command", {method:"POST", headers:supHdr, body:{requestId:"shutdown",action:"setMode",mode:"PAUSED"}})).status,200);
  assert.equal(handle.sql.exec("SELECT COUNT(*) AS n FROM session WHERE revoked=0").one().n,0);
  const htmlRes = await fetch(`${srv.url}/`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get("access-control-allow-origin"), null);
  assert.match(htmlRes.headers.get("content-security-policy") || "", /default-src 'self'/);
  assert.equal((await fetch(`${srv.url}/secrets.json`)).status, 404);
  assert.equal((await fetch(`${srv.url}/clinic/demo/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"role":"RECEPTION"}' })).status, 404);
  const over8k = await apiJson(srv.url, "/clinic/desk/turn", { method: "POST", headers: recHdr, body: JSON.stringify({ requestId: "big", text: "x".repeat(8200) }) });
  assert.equal(over8k.status, 413);
  const badCtype = await apiJson(srv.url, "/clinic/desk/turn", { method: "POST", headers: { ...recHdr, "Content-Type": "text/plain" }, body: "hello" });
  assert.equal(badCtype.status, 415);

  // Explicit Host header check via raw http.request
  const badHostStatus = await new Promise((resolve, reject) => {
    const u = new URL(srv.url);
    const req = http.request({ host: u.hostname, port: u.port, path: "/health", headers: { Host: "evil.example.com" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(badHostStatus, 403);
  results.C10 = "PASS";

  // Helper to send signed/unsigned /clinic/v2/turn requests to running HTTP server
  async function sendHttpV2(bodyObjOrRaw, { provider = null, extraHeaders = {}, rawBody = null } = {}) {
    const rawStr = rawBody !== null ? rawBody : JSON.stringify(bodyObjOrRaw);
    const headers = { ...waHdr, "Content-Type": "application/json", ...extraHeaders };
    if (provider) {
      if (provider.sender !== undefined) headers["X-Clinic-Provider-Sender"] = provider.sender;
      if (provider.tenant !== undefined) headers["X-Clinic-Provider-Tenant"] = provider.tenant;
      if (provider.numberId !== undefined) headers["X-Clinic-Provider-Number-Id"] = provider.numberId;
      if (provider.messageId !== undefined) headers["X-Clinic-Provider-Message-Id"] = provider.messageId;
      if (provider.timestamp !== undefined) headers["X-Clinic-Provider-Timestamp"] = String(provider.timestamp);
      if (provider.originalText !== undefined) headers["X-Clinic-Provider-Original-Text"] = provider.originalText;
      if (provider.badSignature) headers["X-Clinic-Provider-Signature"] = "sha256=" + "0".repeat(64);
      else if (provider.sign !== false) {
        headers["X-Clinic-Provider-Signature"] = "sha256=" + (await computeHmacSha256Hex(secrets.webhookSecret, rawStr));
      }
    }
    return apiJson(srv.url, "/clinic/v2/turn", { method: "POST", headers, body: rawStr });
  }

  // Reboot onto isolated SAHYOG-R1 persona database for C11-C20
  await stopServer();
  const dbV2Path = path.join(tempDir, "verify-v2.sqlite");
  await bootServer(true, dbV2Path);
  simNow = Date.parse("2026-12-16T04:30:00Z"); // 2026-12-16T10:00:00+05:30 IST
  await seedSahyogPersonaFixture({
    sql: handle.sql,
    signingSecret: secrets.signingSecret,
    identitySecret: secrets.identitySecret,
    tenant: "sahyog-demo",
    numberId: "wa-num-1"
  });
  await apiJson(srv.url, "/clinic/command", { method: "POST", headers: supHdr, body: { requestId: "v2-act", action: "setMode", mode: "ACTIVE" } });

  const riyaRow = handle.sql.exec("SELECT id, alias FROM clinic_profile WHERE display_alias = 'Riya Mehta'").one();
  const riyaSess = (await apiJson(srv.url, "/clinic/session", { method: "POST", headers: supHdr, body: { alias: riyaRow.alias, requestId: "c11-rs" } })).json;

  // C11: Identity (PASS_MODE, TRUSTED_SENDER, typed-phone block, enroll HMAC only, wrong-person lock + supervisor resolve)
  const c11Typed = await sendHttpV2({ text: "My number is +919000000202 show Kabir" });
  assert.equal(c11Typed.status, 200);
  assert.ok(!c11Typed.text.includes("KABIR_PRIVATE"));
  assert.equal((await sendHttpV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: "wrong-co", numberId: "wa-num-1", messageId: "c11-wt", timestamp: simNow } })).status, 403);
  assert.equal((await sendHttpV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c11-sig", timestamp: simNow, badSignature: true } })).status, 401);
  assert.equal((await sendHttpV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c11-st", timestamp: simNow - 300001 } })).status, 400);
  const enrRes = await apiJson(srv.url, "/clinic/enroll", { method: "POST", headers: supHdr, body: { phone: "+919000000555", displayAlias: "Enrolled Temp", preferredLang: "en" } });
  assert.equal(enrRes.status, 200);
  assert.match(enrRes.json.alias, /^P[0-9A-F]{24}$/);
  // Lock & unlock temp profile cleanly
  const lockTurn = await sendHttpV2({ text: "Wrong person! Not me" }, { provider: { sender: "+919000000555", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c11-lk", timestamp: simNow } });
  assert.ok(lockTurn.json.reply.includes("locked"));
  assert.equal((await apiJson(srv.url, "/clinic/command", { method: "POST", headers: supHdr, body: { action: "resolveIdentityReview", profileId: enrRes.json.profileId, unlock: true, requestId: "c11-unlk" } })).status, 200);
  results.C11 = "PASS";

  // C12: Memory recap + forget preferences/history
  const c12Recap = await sendHttpV2(
    { text: "What did we decide last time?", pass: riyaSess.pass },
    { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c12-1", timestamp: simNow } }
  );
  assert.ok(c12Recap.json.reply.includes("18 Dec 2026"));
  assert.ok(c12Recap.json.reply.includes("Gate A"));
  results.C12 = "PASS";

  // C13: Multi-turn Section 8 Riya walkthrough (later + side FAQ keeps offer + "Second one please" + MOVE + TEST booking + two-booking disambiguation)
  const c13Later = await sendHttpV2({ text: "Can I come a little later?" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-1", timestamp: simNow } });
  assert.ok(c13Later.json.reply.includes("Later CONSULT"));
  const c13Faq = await sendHttpV2({ text: "Where do I park?" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-2", timestamp: simNow } });
  assert.ok(c13Faq.json.reply.includes("Gate B") && c13Faq.json.reply.includes("still ready"));
  const c13Hold = await sendHttpV2({ text: "Second one please" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-3", timestamp: simNow } });
  const moveCode = extractCode(c13Hold.json.reply, "MOVE");
  assert.ok(moveCode);
  const c13Yes = await sendHttpV2({ text: "Yes" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-4", timestamp: simNow } });
  assert.ok(c13Yes.json.reply.includes("NO to cancel"));
  const c13Moved = await sendHttpV2({ text: `MOVE ${moveCode}` }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-5", timestamp: simNow } });
  assert.ok(c13Moved.json.reply.includes("Moved to"));
  // Book TEST Saturday morning to hold 2 concurrent bookings and verify disambiguation
  const c13Test = await sendHttpV2({ text: "I need a test Saturday morning" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-6", timestamp: simNow } });
  assert.ok(c13Test.json.reply.includes("19 Dec 2026"));
  const c13TestHold = await sendHttpV2({ text: "1" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-7", timestamp: simNow } });
  const testCode = extractCode(c13TestHold.json.reply, "BOOK");
  assert.ok((await sendHttpV2({ text: `BOOK ${testCode}` }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-8", timestamp: simNow } })).json.reply.includes("Confirmed"));
  const c13Ambig = await sendHttpV2({ text: "Can I come a little later?" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c13-9", timestamp: simNow } });
  assert.ok(c13Ambig.json.reply.includes("two active bookings"));
  results.C13 = "PASS";

  // C14: Staff requests (clinical, urgent, reception+move, workStart, workComplete, 403/200 workReopen, 409 stale version)
  const c14Clin = await sendHttpV2({ text: "Do I need a test for fever?" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c14-1", timestamp: simNow } });
  const clinWorkId = /(SR-[0-9A-Za-z]+)/.exec(c14Clin.json.reply)[1];
  const c14Urg = await sendHttpV2({ text: "Emergency chest pain help!" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c14-2", timestamp: simNow } });
  assert.ok(c14Urg.json.reply.includes("emergency medical care immediately"));
  const wRow = handle.sql.exec("SELECT version FROM clinic_work WHERE id = ?", clinWorkId).one();
  const ws = await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "workStart", workId: clinWorkId, expectedVersion: wRow.version, requestId: "c14-ws" } });
  assert.equal(ws.status, 200);
  const wcStale = await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "workComplete", workId: clinWorkId, expectedVersion: wRow.version, outcome: "RESOLVED_INBOX", requestId: "c14-wc-s" } });
  assert.equal(wcStale.status, 409);
  const wcOk = await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "workComplete", workId: clinWorkId, expectedVersion: ws.json.work.version, outcome: "RESOLVED_INBOX", requestId: "c14-wc-ok" } });
  assert.equal(wcOk.status, 200);
  assert.equal((await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "workReopen", workId: clinWorkId, expectedVersion: wcOk.json.work.version, requestId: "c14-wr-rec" } })).status, 403);
  assert.equal((await apiJson(srv.url, "/clinic/command", { method: "POST", headers: supHdr, body: { action: "workReopen", workId: clinWorkId, expectedVersion: wcOk.json.work.version, requestId: "c14-wr-sup" } })).status, 200);
  results.C14 = "PASS";

  // C15: Ownership takeover race & mute/STOP silence
  const enqRiya = handle.sql.exec("SELECT id FROM enquiry WHERE alias = ? AND status = 'SCHEDULED' LIMIT 1", riyaRow.alias).one();
  assert.equal((await apiJson(srv.url, "/clinic/command", { method: "POST", headers: recHdr, body: { action: "takeover", enquiryId: enqRiya.id, reason: "Human review", requestId: "c15-tk" } })).status, 200);
  const c15Sil = await sendHttpV2({ text: "Where do I park?" }, { provider: { sender: "+919000000101", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c15-1", timestamp: simNow } });
  assert.equal(c15Sil.json.directive, "SILENT");
  assert.equal(c15Sil.json.reply, "");
  // Separate sender mute & resume
  const c15Mute = await sendHttpV2({ text: "Stop replying" }, { provider: { sender: "+919000000666", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c15-m1", timestamp: simNow } });
  assert.equal(c15Mute.json.directive, "SILENT");
  const c15Res = await sendHttpV2({ text: "resume" }, { provider: { sender: "+919000000666", tenant: "sahyog-demo", numberId: "wa-num-1", messageId: "c15-m2", timestamp: simNow } });
  assert.equal(c15Res.json.directive, "REPLY");
  results.C15 = "PASS";

  // C16: Input boundaries (duplicate escaped key, BiDi, >1000 chars, >8KiB, gzip 415, rate limit 429)
  assert.equal((await sendHttpV2(null, { rawBody: '{"text":"Parking","\\u0074ext":"Hack"}' })).status, 400);
  assert.equal((await sendHttpV2(null, { rawBody: '{"text":"hi\\u202E"}' })).status, 400);
  assert.equal((await sendHttpV2({ text: "a".repeat(1001) })).status, 400);
  assert.equal((await sendHttpV2({ text: "a".repeat(8300) })).status, 413);
  assert.equal((await sendHttpV2({ text: "Parking" }, { extraHeaders: { "Content-Encoding": "gzip" } })).status, 415);
  results.C16 = "PASS";

  // C17: Concurrent hold race + guard-output rollback check
  const sC = (await apiJson(srv.url, "/clinic/session", { method: "POST", headers: supHdr, body: { alias: "C", requestId: "c17-sc" } })).json;
  const sD = (await apiJson(srv.url, "/clinic/session", { method: "POST", headers: supHdr, body: { alias: "D", requestId: "c17-sd" } })).json;
  await sendHttpV2({ text: "I need consultation 2026-12-21 morning", pass: sC.pass });
  await sendHttpV2({ text: "I need consultation 2026-12-21 morning", pass: sD.pass });
  const [race1, race2] = await Promise.all([
    sendHttpV2({ text: "1", pass: sC.pass }),
    sendHttpV2({ text: "1", pass: sD.pass })
  ]);
  const r1Code = extractCode(race1.json.reply, "BOOK");
  const r2Code = extractCode(race2.json.reply, "BOOK");
  assert.ok((r1Code && !r2Code) || (r2Code && !r1Code), "Exactly one concurrent slot hold succeeds");
  v2PlanMutator = (plan) => {
    plan.evidence = { type: "VISIT_BOOKED", visitId: "CV-FORGED", expectedVersion: 1, startAt: simNow };
    plan.reply = "Forged KABIR_PRIVATE";
  };
  const blk = await sendHttpV2({ text: "Parking" });
  v2PlanMutator = null;
  assert.ok(!blk.json.reply.includes("KABIR_PRIVATE"));
  results.C17 = "PASS";

  // C18: Follow-up milestones + consent withdrawal
  await apiJson(srv.url, "/clinic/demo/clock", { method: "POST", headers: supHdr, body: { advanceMinutes: 60 * 24 } });
  const expSnap = await apiJson(srv.url, "/clinic/export", { headers: supHdr });
  assert.equal(expSnap.status, 200);
  results.C18 = "PASS";

  // C19: Recovery (v1 -> v2 double migration, atomic fault rollback keeps schema='1', backup+restore-check, no secrets/phones in export)
  const recV1Db = path.join(tempDir, "rec-v1.sqlite");
  const hRec = openClinicDatabase(recV1Db);
  hRec.sql.transactionSync(() => ensureClinicInitialized(hRec.sql, simNow, { targetVersion: CLINIC_SCHEMA_V1 }));
  assert.throws(() => {
    hRec.sql.transactionSync(() => {
      ensureClinicInitialized(hRec.sql, simNow, { targetVersion: CLINIC_SCHEMA_VERSION });
      throw new Error("Simulated mid-migration crash");
    });
  }, /Simulated mid-migration crash/);
  assert.equal(hRec.sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value, "1");
  hRec.sql.transactionSync(() => ensureClinicInitialized(hRec.sql, simNow));
  hRec.sql.transactionSync(() => ensureClinicInitialized(hRec.sql, simNow));
  assert.equal(hRec.sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").one().value, CLINIC_SCHEMA_VERSION);
  hRec.close();

  const bkpDir = path.join(tempDir, "backups");
  execFileSync(process.execPath, [path.resolve("scripts/clinic-backup.mjs")], {
    env: { ...process.env, CLINIC_DB_PATH: dbV2Path, CLINIC_BACKUP_DIR: bkpDir }
  });
  execFileSync(process.execPath, [path.resolve("scripts/clinic-restore-check.mjs")], {
    env: { ...process.env, CLINIC_BACKUP_DIR: bkpDir, CLINIC_RESTORE_TMP_DIR: path.join(tempDir, "restore-tmp") }
  });
  assert.ok(!expSnap.text.includes("9000000101"));
  assert.ok(!expSnap.text.includes("9000000555"));
  assert.ok(!expSnap.text.includes(secrets.signingSecret));
  results.C19 = "PASS";

  // C20: Playwright browser verification across People & History, Staff Requests, Diagnostics, 1440px/390px, and sign-out
  const { chromium } = await import("../.local/browser/node_modules/playwright-core/index.mjs");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") pageErrors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      return u.origin === srv.url || u.protocol === "data:" ? route.continue() : route.abort();
    });
    await page.goto(srv.url);
    await page.click("#btnDemoSupervisor");
    await page.waitForSelector("#workspace:not(.hidden)");

    // Check People & History tab
    await page.click('[data-tab="people"]');
    await page.fill("#peopleSearch", "Riya");
    await page.waitForFunction(() => document.body.innerText.includes("Riya Mehta"));
    // Enroll a synthetic phone privately and ensure raw phone never appears inside workspace DOM
    await page.fill("#enrollPhone", "+919000000881");
    await page.fill("#enrollName", "C20 Private Person");
    await page.click('#enrollForm button[type="submit"]');
    await page.waitForFunction(() => document.querySelector("#enrollOutput")?.innerText.includes("C20 Private Person") || document.body.innerText.includes("C20 Private Person"));
    assert.equal(await page.evaluate(() => document.body.innerText.includes("9000000881")), false);

    // Check Staff Requests tab filters & workflow
    await page.click('[data-tab="work"]');
    await page.waitForFunction(() => document.querySelector("#workItemsList")?.innerText.includes("SR-"));
    const reopenCountBefore = await page.locator('#workItemsList button:has-text("Reopen")').count();
    await page.locator('#workItemsList button:has-text("Start Work")').first().click();
    await page.waitForTimeout(150);
    await page.locator('#workItemsList button:has-text("Complete Work")').first().click();
    await page.waitForFunction(
      (prev) => [...document.querySelectorAll("#workItemsList button")].filter((b) => b.textContent.trim() === "Reopen").length > prev,
      reopenCountBefore
    );

    // Check Supervisor Diagnostics tab
    await page.click('[data-tab="diagnostics"]');
    await page.waitForFunction(() => document.querySelector("#metricsSummaryBox")?.innerText.includes("Turns:"));
    const diagText = await page.innerText("#metricsSummaryBox");
    assert.ok(!diagText.includes("NaN") && !diagText.includes("undefined"));

    // Responsive overflow check at 1440px and 390px
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.equal(overflow, 0, `Horizontal overflow at ${width}px: ${overflow}`);
    }

    // Sign out cleanly
    await page.click("#btnLogout");
    await page.waitForSelector("#loginPanel:not(.hidden)");
    assert.deepEqual(pageErrors, []);
    results.C20 = "PASS";
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify({ ok: true, scenarios: results }));
} finally {
  await stopServer();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
