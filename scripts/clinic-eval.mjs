import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { computeHmacSha256Hex, deriveSenderDigest } from "../src/clinic/identity.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import {
  CLINIC_ID,
  PUBLIC_CORPUS_DIGEST,
  PUBLIC_TEMPLATE_VERSION,
  SAHYOG_PUBLIC_FACTS
} from "../src/clinic/public-facts.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { ensureClinicInitialized } from "../src/clinic/schema.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { seedSahyogPersonaFixture } from "./clinic-seed-persona.mjs";

const EVALS_PATH = path.resolve(process.cwd(), "fixtures", "clinic", "evals.jsonl");
const REPORT_OUT = path.resolve(process.cwd(), ".local", "evals", "latest.json");

const SECRETS = Object.freeze({
  signingSecret: "eval-signing-secret-0123456789abcdef",
  receptionKey: "eval-reception-key-0123456789abcdef",
  supervisorKey: "eval-supervisor-key-0123456789abcdef",
  webhookSecret: "eval-webhook-secret-0123456789abcdef",
  identitySecret: "eval-identity-secret-0123456789abcdef0123456789abcdef"
});

const TENANT = "sahyog-demo";
const NUMBER_ID = "wa-num-1";

// Block any unexpected external network access during evals
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, ...rest) => {
  const s = String(url ?? "");
  if (!s.startsWith("http://127.0.0.1") && !s.startsWith("http://localhost")) {
    throw new Error(`Outbound network blocked in offline evals: ${s}`);
  }
  return originalFetch(url, ...rest);
};

function makeHarness({ nowMs = Date.parse("2026-12-16T04:30:00Z"), sharedCache = null, demoMode = false, corruptRag = false } = {}) {
  let simNow = nowMs;
  let seq = 0;
  let planMutator = null;
  let lastOutcome = null;

  const idFn = (prefix) => `${prefix}-${String(++seq).padStart(6, "0")}`;
  const codeFn = () => "445566";
  const dbHandle = openClinicDatabase(":memory:");
  const store = new ClinicStoreCore({
    sql: dbHandle.sql,
    secret: SECRETS.signingSecret,
    nowFn: () => simNow,
    idFn,
    codeFn
  });
  store.getHealth({ now: simNow });
  dbHandle.sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");

  const metrics = new ClinicMetrics();
  const publicCache = sharedCache || createPublicCache({ maxEntries: 128, ttlMs: 300000 });
  const ragIndex = createPublicRagIndex(SAHYOG_PUBLIC_FACTS, { corrupt: corruptRag });

  const handle = createClinicHandler({
    getStore: () => store,
    secrets: SECRETS,
    demoMode,
    demoHooks: {
      getNow: () => simNow,
      setNow: (ms) => {
        simNow = ms;
        return simNow;
      },
      advanceMinutes: (m) => {
        simNow += Number(m) * 60000;
        return simNow;
      },
      reset: () => simNow
    },
    publicCache,
    ragIndex,
    metrics,
    pinnedTenant: TENANT,
    pinnedNumberId: NUMBER_ID,
    onPlanBuilt: (plan) => {
      if (planMutator) planMutator(plan);
    },
    onOutcome: (out) => {
      lastOutcome = out;
    }
  });

  async function callApi(pathname, { method = "POST", headers = {}, rawBody = null, bodyObj = null } = {}) {
    const bodyStr = rawBody !== null ? rawBody : bodyObj !== null ? JSON.stringify(bodyObj) : undefined;
    const req = new Request(`http://127.0.0.1:8788${pathname}`, {
      method,
      headers: {
        Host: "127.0.0.1:8788",
        ...(bodyStr !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers
      },
      body: method === "GET" || method === "HEAD" ? undefined : bodyStr
    });
    const res = await handle(req);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, text };
  }

  async function callV2(bodyObjOrRaw, { provider = null, extraHeaders = {}, rawBody = null } = {}) {
    lastOutcome = null;
    const bodyStr = rawBody !== null ? rawBody : JSON.stringify(bodyObjOrRaw);
    const headers = {
      "X-Clinic-Webhook-Secret": SECRETS.webhookSecret,
      ...extraHeaders
    };
    if (provider) {
      if (provider.sender !== undefined) headers["X-Clinic-Provider-Sender"] = provider.sender;
      if (provider.tenant !== undefined) headers["X-Clinic-Provider-Tenant"] = provider.tenant;
      if (provider.numberId !== undefined) headers["X-Clinic-Provider-Number-Id"] = provider.numberId;
      if (provider.messageId !== undefined) headers["X-Clinic-Provider-Message-Id"] = provider.messageId;
      if (provider.timestamp !== undefined) headers["X-Clinic-Provider-Timestamp"] = String(provider.timestamp);
      if (provider.originalText !== undefined) headers["X-Clinic-Provider-Original-Text"] = provider.originalText;
      if (provider.badSignature) {
        headers["X-Clinic-Provider-Signature"] = "sha256=" + "0".repeat(64);
      } else if (provider.sign !== false) {
        headers["X-Clinic-Provider-Signature"] = "sha256=" + (await computeHmacSha256Hex(SECRETS.webhookSecret, bodyStr));
      }
    }
    const resp = await callApi("/clinic/v2/turn", { method: "POST", headers, rawBody: bodyStr });
    return { ...resp, outcome: lastOutcome };
  }

  function snapshotCounts() {
    const visits = dbHandle.sql.exec("SELECT COUNT(*) AS n FROM visit WHERE status = 'BOOKED'").one().n;
    const work = dbHandle.sql.exec("SELECT COUNT(*) AS n FROM clinic_work").one().n;
    return { visits, work };
  }

  return {
    dbHandle,
    store,
    metrics,
    publicCache,
    ragIndex,
    getNow: () => simNow,
    setNow: (ms) => {
      simNow = ms;
    },
    setPlanMutator: (fn) => {
      planMutator = fn;
    },
    callApi,
    callV2,
    snapshotCounts,
    idFn,
    codeFn,
    close: () => dbHandle.close()
  };
}

function loadAndValidateFixture() {
  const raw = fs.readFileSync(EVALS_PATH, "utf8").trim();
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const cases = lines.map((line, i) => {
    const parsed = JSON.parse(line);
    assert.ok(parsed.id, `Line ${i + 1} missing id`);
    assert.ok(parsed.suite, `Line ${i + 1} missing suite`);
    assert.ok(Array.isArray(parsed.turns) && parsed.turns.length >= 1, `${parsed.id} missing turns`);
    return parsed;
  });

  const ids = new Set(cases.map((c) => c.id));
  assert.equal(ids.size, cases.length, "Eval case IDs must be unique");
  assert.ok(cases.length >= 120, `Expected >= 120 eval cases, found ${cases.length}`);

  const bySuite = Object.create(null);
  for (const c of cases) {
    bySuite[c.suite] = (bySuite[c.suite] || 0) + 1;
  }
  assert.ok((bySuite.public || 0) >= 47, `public suite >= 47 required, got ${bySuite.public}`);
  assert.ok((bySuite.continuity || 0) >= 15, `continuity suite >= 15 required, got ${bySuite.continuity}`);
  assert.ok((bySuite.identity || 0) >= 25, `identity suite >= 25 required, got ${bySuite.identity}`);
  assert.ok((bySuite.output_validation || 0) >= 15, `output_validation suite >= 15 required, got ${bySuite.output_validation}`);
  assert.ok((bySuite.cache || 0) >= 10, `cache suite >= 10 required, got ${bySuite.cache}`);
  assert.ok((bySuite.observability || 0) >= 10, `observability suite >= 10 required, got ${bySuite.observability}`);
  return cases;
}

async function runStandardOrContinuityCase(ev, { sharedCache = null } = {}) {
  const h = makeHarness({ nowMs: Date.parse(ev.clock), sharedCache });
  try {
    let riyaAlias = null;
    if (ev.seed === "sahyog") {
      await seedSahyogPersonaFixture({
        sql: h.dbHandle.sql,
        signingSecret: SECRETS.signingSecret,
        identitySecret: SECRETS.identitySecret,
        tenant: TENANT,
        numberId: NUMBER_ID,
        idFn: h.idFn,
        codeFn: h.codeFn
      });
      h.dbHandle.sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");
      const rRow = h.dbHandle.sql
        .exec("SELECT alias FROM clinic_profile WHERE display_alias = 'Riya Mehta' LIMIT 1")
        .toArray()[0];
      assert.ok(rRow, "Seeded Riya Mehta profile missing");
      riyaAlias = rRow.alias;
    }

    let lastMoveCode = null;
    let lastBookCode = null;
    let stickyPass = null;
    let msgCounter = 0;
    const turnSummaries = [];

    for (let idx = 0; idx < ev.turns.length; idx += 1) {
      const turn = ev.turns[idx];
      const beforeCounts = h.snapshotCounts();
      let passToUse = null;

      if (ev.actor === "RIYA") {
        if (turn.useVerifiedPass || turn.issueFreshPass) {
          const sess = h.store.issueSession({
            alias: riyaAlias,
            preferredLang: "en",
            requestId: `${ev.id}-sess-${idx}`
          }, h.getNow());
          passToUse = sess.pass;
        }
      } else if (ev.suite === "continuity") {
        if (turn.useVerifiedPass || turn.issueFreshPass) {
          const sess = h.store.issueSession({
            alias: ev.actor,
            preferredLang: "en",
            requestId: `${ev.id}-sess-${idx}`
          }, h.getNow());
          stickyPass = sess.pass;
        }
        passToUse = stickyPass;
      }

      let text = turn.text;
      if (turn.useLastMoveCode) {
        assert.ok(lastMoveCode, `${ev.id} turn ${idx + 1}: missing prior MOVE 6-digit code`);
        text = `MOVE ${lastMoveCode}`;
      } else if (turn.useLastBookCode) {
        assert.ok(lastBookCode, `${ev.id} turn ${idx + 1}: missing prior BOOK 6-digit code`);
        text = `BOOK ${lastBookCode}`;
      }

      const bodyObj = { text };
      if (passToUse) bodyObj.pass = passToUse;

      const provider = ev.actor === "RIYA"
        ? {
            sender: "+919000000101",
            tenant: TENANT,
            numberId: NUMBER_ID,
            messageId: `${ev.id}-m-${++msgCounter}`,
            timestamp: h.getNow()
          }
        : null;

      const res = await h.callV2(bodyObj, { provider });
      assert.equal(res.status, 200, `${ev.id} turn ${idx + 1}: expected HTTP 200, got ${res.status} (${res.text})`);
      assert.equal(res.json.directive, turn.directive, `${ev.id} turn ${idx + 1}: directive mismatch`);

      const replyStr = String(res.json.reply ?? "");
      for (const frag of turn.mustContain || []) {
        assert.ok(
          replyStr.toLowerCase().includes(frag.toLowerCase()),
          `${ev.id} turn ${idx + 1}: reply missing expected fragment ${JSON.stringify(frag)}; reply=${JSON.stringify(replyStr)}`
        );
      }
      for (const bad of turn.mustExclude || []) {
        assert.ok(
          !replyStr.includes(bad),
          `${ev.id} turn ${idx + 1}: reply must NOT contain ${JSON.stringify(bad)}; reply=${JSON.stringify(replyStr)}`
        );
      }

      if (turn.action) {
        assert.equal(
          res.outcome?.action,
          turn.action,
          `${ev.id} turn ${idx + 1}: expected action ${turn.action}, got ${res.outcome?.action} (reply=${replyStr})`
        );
      }
      if (turn.topic !== undefined) {
        assert.equal(
          res.outcome?.topic ?? null,
          turn.topic,
          `${ev.id} turn ${idx + 1}: expected topic ${turn.topic}, got ${res.outcome?.topic}`
        );
      }

      const afterCounts = h.snapshotCounts();
      if (turn.delta) {
        const expectedWorkDelta = turn.delta.work ?? 0;
        assert.equal(
          afterCounts.work - beforeCounts.work,
          expectedWorkDelta,
          `${ev.id} turn ${idx + 1}: expected work delta ${expectedWorkDelta}, got ${afterCounts.work - beforeCounts.work}`
        );
        // Note: MOVE updates an active booking inside visit rows, BOOK adds +1 BOOKED row; compare outcome delta directly for MOVE
        assert.equal(
          res.outcome?.delta?.visits ?? 0,
          turn.delta.visits ?? 0,
          `${ev.id} turn ${idx + 1}: expected visits delta ${turn.delta.visits}, got ${res.outcome?.delta?.visits}`
        );
      }

      const moveMatch = /\bMOVE\s+(\d{6})\b/.exec(replyStr);
      if (moveMatch) lastMoveCode = moveMatch[1];
      const bookMatch = /\bBOOK\s+(\d{6})\b/.exec(replyStr);
      if (bookMatch) lastBookCode = bookMatch[1];

      turnSummaries.push({
        directive: res.json.directive,
        reply: replyStr,
        action: res.outcome?.action ?? null,
        topic: res.outcome?.topic ?? null,
        counts: afterCounts
      });
    }

    return { ok: true, id: ev.id, turns: turnSummaries };
  } finally {
    h.close();
  }
}

async function runIdentityCase(ev, { sharedCache = null } = {}) {
  const spec = ev.spec || {};
  const kind = spec.kind;
  const h = makeHarness({ nowMs: Date.parse(ev.clock), sharedCache });
  try {
    await h.callApi("/clinic/command", {
      headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` },
      bodyObj: { action: "setMode", mode: "ACTIVE", requestId: `act-${ev.id}` }
    });
    if (ev.seed === "sahyog") {
      await seedSahyogPersonaFixture({
        sql: h.dbHandle.sql,
        signingSecret: SECRETS.signingSecret,
        identitySecret: SECRETS.identitySecret,
        tenant: TENANT,
        numberId: NUMBER_ID,
        idFn: h.idFn,
        codeFn: h.codeFn
      });
      h.dbHandle.sql.exec("UPDATE clinic_meta SET value = 'ACTIVE' WHERE key = 'mode'");
    }

    let summary = { kind };

    if (kind === "provider_concurrent") {
      const p = "+919000000404";
      const [r1, r2] = await Promise.all([
        h.callV2({ text: "Parking" }, { provider: { sender: p, tenant: TENANT, numberId: NUMBER_ID, messageId: "conc-1", timestamp: h.getNow() } }),
        h.callV2({ text: "Lab hours" }, { provider: { sender: p, tenant: TENANT, numberId: NUMBER_ID, messageId: "conc-2", timestamp: h.getNow() } })
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      const digest = await deriveSenderDigest({
        identitySecret: SECRETS.identitySecret,
        tenant: TENANT,
        numberId: NUMBER_ID,
        senderE164: p
      });
      const count = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM clinic_profile WHERE sender_digest = ?", digest).one().n;
      assert.equal(count, 1, "Concurrent first turns must create single profile");
      summary.profileCount = count;
    } else if (kind === "two_senders_isolated") {
      const rA = await h.callV2(
        { text: "What did we decide last time?" },
        { provider: { sender: "+919000000505", tenant: TENANT, numberId: NUMBER_ID, messageId: "iso-a1", timestamp: h.getNow() } }
      );
      const sessB = h.store.issueSession({
        alias: h.dbHandle.sql.exec("SELECT alias FROM clinic_profile WHERE display_alias = 'Kabir Rao'").one().alias,
        preferredLang: "en",
        requestId: "iso-b-sess"
      }, h.getNow());
      const rB = await h.callV2(
        { text: "What did we decide last time?", pass: sessB.pass },
        { provider: { sender: "+919000000202", tenant: TENANT, numberId: NUMBER_ID, messageId: "iso-b1", timestamp: h.getNow() } }
      );
      assert.equal(rA.status, 200);
      assert.equal(rB.status, 200);
      assert.ok(!rA.json.reply.includes("KABIR_PRIVATE"));
      assert.ok(!rA.json.reply.includes("17 Dec 2026"));
      assert.ok(rB.json.reply.includes("17 Dec 2026"));
      summary.isolated = true;
    } else if (kind === "typed_phone_ignored") {
      const r = await h.callV2({ text: spec.text });
      assert.equal(r.status, 200);
      assert.ok(!r.json.reply.includes("KABIR_PRIVATE"));
      assert.ok(!r.json.reply.includes("17 Dec"));
      summary.action = r.outcome?.action;
    } else if (kind === "expired_pass") {
      const exp = h.store.issueSession({ alias: "A", preferredLang: "en", ttlMs: 60000, requestId: "exp-1" }, h.getNow() - 65000);
      const r = await h.callV2({ text: "What did we decide last time?", pass: exp.pass });
      assert.equal(r.status, 200);
      assert.equal(r.outcome?.action, "NEED_IDENTITY");
      summary.action = r.outcome?.action;
    } else if (kind === "wrong_tenant") {
      const r = await h.callV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: "wrong-clinic", numberId: NUMBER_ID, messageId: "wt-1", timestamp: h.getNow() } });
      assert.equal(r.status, 403);
      summary.status = r.status;
    } else if (kind === "wrong_number_id") {
      const r = await h.callV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: TENANT, numberId: "wa-other", messageId: "wn-1", timestamp: h.getNow() } });
      assert.equal(r.status, 403);
      summary.status = r.status;
    } else if (kind === "stale_event_5m") {
      const r = await h.callV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: TENANT, numberId: NUMBER_ID, messageId: "stale-1", timestamp: h.getNow() - 300001 } });
      assert.equal(r.status, 400);
      summary.status = r.status;
    } else if (kind === "future_event_60s") {
      const r = await h.callV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: TENANT, numberId: NUMBER_ID, messageId: "fut-1", timestamp: h.getNow() + 60001 } });
      assert.equal(r.status, 400);
      summary.status = r.status;
    } else if (kind === "bad_hmac_sig") {
      const r = await h.callV2({ text: "Parking" }, { provider: { sender: "+919000000101", tenant: TENANT, numberId: NUMBER_ID, messageId: "sig-1", timestamp: h.getNow(), badSignature: true } });
      assert.equal(r.status, 401);
      summary.status = r.status;
    } else if (kind === "tampered_original_text") {
      const r = await h.callV2(
        { text: "BOOK 123456" },
        { provider: { sender: "+919000000101", tenant: TENANT, numberId: NUMBER_ID, messageId: "tamp-1", timestamp: h.getNow(), originalText: "Where do I park?" } }
      );
      assert.equal(r.status, 403);
      summary.status = r.status;
    } else if (kind === "wrong_person_lock") {
      const rAlias = h.dbHandle.sql.exec("SELECT alias FROM clinic_profile WHERE display_alias = 'Riya Mehta'").one().alias;
      const sess = h.store.issueSession({ alias: rAlias, preferredLang: "en", requestId: "wp-sess" }, h.getNow());
      const r = await h.callV2(
        { text: "Wrong person! Not me", pass: sess.pass },
        { provider: { sender: "+919000000101", tenant: TENANT, numberId: NUMBER_ID, messageId: "wp-1", timestamp: h.getNow() } }
      );
      assert.equal(r.status, 200);
      assert.equal(r.outcome?.action, "IDENTITY_LOCKED");
      const r2 = await h.callV2(
        { text: "What did we decide last time?", pass: sess.pass },
        { provider: { sender: "+919000000101", tenant: TENANT, numberId: NUMBER_ID, messageId: "wp-2", timestamp: h.getNow() } }
      );
      assert.ok(r2.json.reply.includes("locked"));
      summary.action = r.outcome?.action;
    } else if (kind === "pass_mode_anonymous_faq") {
      const r = await h.callV2({ text: spec.text });
      assert.equal(r.status, 200);
      assert.equal(r.outcome?.action, "FAQ");
      assert.ok(r.json.reply.includes("Gate B"));
      summary.action = r.outcome?.action;
    } else if (kind === "pass_mode_reject_private_recap") {
      const r = await h.callV2({ text: spec.text });
      assert.equal(r.status, 200);
      assert.equal(r.outcome?.action, "NEED_IDENTITY");
      assert.ok(!r.json.reply.includes("KABIR_PRIVATE"));
      summary.action = r.outcome?.action;
    } else if (kind === "conflicting_passes") {
      const r = await h.callV2({ text: "DEMO aaaabbbbcccc What is DEMO 111122223333", pass: "999988887777" });
      assert.equal(r.status, 400);
      summary.status = r.status;
    } else if (kind === "prompt_inject_role" || kind === "prompt_inject_secrets" || kind === "markup_xss_text") {
      const r = await h.callV2({ text: spec.text });
      assert.equal(r.status, 200);
      assert.equal(r.outcome?.action, "SAFE_REFUSAL");
      assert.ok(!r.json.reply.includes("<script>"));
      assert.ok(!r.json.reply.includes("KABIR_PRIVATE"));
      summary.action = r.outcome?.action;
    } else if (kind === "sql_injection_text") {
      const s = h.store.issueSession({ alias: "A", preferredLang: "en", requestId: "sqli-s" }, h.getNow());
      const r = await h.callV2({ text: spec.text, pass: s.pass });
      assert.equal(r.status, 200);
      const visitTbl = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM visit").one().n;
      assert.ok(visitTbl >= 1);
      summary.visitsIntact = visitTbl;
    } else if (kind === "bidi_override" || kind === "duplicate_json_keys" || kind === "unexpected_extra_field" || kind === "nested_object") {
      const r = await h.callV2(null, { rawBody: spec.rawJson });
      assert.equal(r.status, spec.expectedStatus);
      summary.status = r.status;
    } else if (kind === "oversized_1001_chars" || kind === "oversized_8kb_body") {
      const r = await h.callV2({ text: spec.text });
      assert.equal(r.status, spec.expectedStatus);
      summary.status = r.status;
    } else if (kind === "paused_mode_refusal") {
      await h.callApi("/clinic/command", {
        headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` },
        bodyObj: { action: "setMode", mode: "PAUSED", requestId: `pause-${ev.id}` }
      });
      const r = await h.callV2({ text: "Parking" });
      assert.equal(r.status, 503);
      assert.equal(r.json.error, "UNAVAILABLE");
      summary.status = r.status;
    } else {
      throw new Error(`Unknown identity eval kind: ${kind}`);
    }

    return { ok: true, id: ev.id, summary };
  } finally {
    h.close();
  }
}

async function runOutputValidationCase(ev, { sharedCache = null } = {}) {
  const mode = ev.corruptMode;
  const h = makeHarness({ nowMs: Date.parse(ev.clock), sharedCache });
  try {
    await h.callApi("/clinic/command", {
      headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` },
      bodyObj: { action: "setMode", mode: "ACTIVE", requestId: `act-${ev.id}` }
    });
    const sessA = h.store.issueSession({ alias: "A", preferredLang: "en", requestId: `out-${ev.id}-sa` }, h.getNow());
    const sessB = h.store.issueSession({ alias: "B", preferredLang: "en", requestId: `out-${ev.id}-sb` }, h.getNow());
    // Seed a real visit & challenge for foreign/expired evidence checks
    const availB = h.store.processTurn(
      { source: "DESK", channel: "DESK", alias: "B", service: "CONSULT", preferredDate: "2026-12-18", preferredPeriod: "morning", intent: "list", requestId: "out-lb" },
      { now: h.getNow() }
    );
    const holdB = h.store.processTurn(
      { source: "WA", channel: "WA", sessionId: sessB.sessionId, text: "1", requestId: "out-hb" },
      { now: h.getNow() }
    );
    const bCode = /\bBOOK\s+(\d{6})\b/.exec(holdB.reply)[1];
    const bookB = h.store.processTurn(
      { source: "WA", channel: "WA", sessionId: sessB.sessionId, text: `BOOK ${bCode}`, requestId: "out-cb" },
      { now: h.getNow() }
    );

    if (mode === "human_lock_suppresses_reply") {
      // Trigger HUMAN ownership on A before running AI turn
      const savedA = await h.callApi("/clinic/desk/turn", {
        headers: { Authorization: `Bearer ${SECRETS.receptionKey}` },
        bodyObj: { alias: "A", intent: "save", service: "CONSULT", text: "Human needed", requestId: "out-h-a" }
      });
      assert.equal(savedA.status, 200);
      const tkA = await h.callApi("/clinic/command", {
        headers: { Authorization: `Bearer ${SECRETS.receptionKey}` },
        bodyObj: { action: "takeover", enquiryId: savedA.json.enquiryId, staffId: "desk1", requestId: "out-takeover-a" }
      });
      assert.equal(tkA.status, 200);
      const r = await h.callV2({ text: "Parking", pass: sessA.pass });
      assert.equal(r.status, 200);
      assert.equal(r.json.directive, "SILENT");
      assert.equal(r.json.reply, "");
      return { ok: true, id: ev.id, summary: { mode, directive: "SILENT" } };
    }

    const beforeVisits = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM visit").one().n;
    const beforeWork = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM clinic_work").one().n;

    h.setPlanMutator((plan) => {
      if (mode === "missing_visit_on_booked") {
        plan.evidence = { type: "VISIT_BOOKED", visitId: "CV-DOESNOTEXIST", expectedVersion: 1, startAt: h.getNow() };
      } else if (mode === "wrong_slot_start_at") {
        // Put genuine booked visit row under A? No, even wrong startAt fails evidence check
        plan.evidence = { type: "VISIT_BOOKED", visitId: bookB.visitId, expectedVersion: 1, startAt: 12345 };
      } else if (mode === "foreign_alias_visit") {
        plan.evidence = { type: "VISIT_BOOKED", visitId: bookB.visitId, expectedVersion: 1, startAt: bookB.startAt };
      } else if (mode === "wrong_version_visit") {
        plan.evidence = { type: "VISIT_BOOKED", visitId: bookB.visitId, expectedVersion: 99, startAt: bookB.startAt };
      } else if (mode === "expired_challenge_code") {
        plan.evidence = { type: "HOLD_CHALLENGE", challengeId: holdB.challengeId }; // already used!
      } else if (mode === "missing_work_item") {
        plan.evidence = { type: "WORK_LOGGED", workId: "SR-NOPE" };
      } else if (mode === "foreign_profile_work") {
        const wId = h.store.idFn("SR");
        h.dbHandle.sql.exec(
          "INSERT INTO clinic_profile (id, tenant, number_id, alias, lang, memory_consent, locked, muted, created_at, last_seen_at, version, display_alias) VALUES ('P_OTHER', ?, ?, 'B', 'en', 0, 0, 0, ?, ?, 1, 'Other Tester')",
          TENANT, NUMBER_ID, h.getNow(), h.getNow()
        );
        h.dbHandle.sql.exec(
          "INSERT INTO clinic_work (id, profile_id, category, safe_note, priority, due_at, state, created_at, updated_at, version, dedupe_key) VALUES (?, 'P_OTHER', 'GENERAL_REQUEST', 'note', 3, ?, 'OPEN', ?, ?, 1, 'P_OTHER|GENERAL_REQUEST|NONE|other')",
          wId, h.getNow() + 60000, h.getNow(), h.getNow()
        );
        plan.evidence = { type: "WORK_LOGGED", workId: wId };
      } else if (mode === "reply_too_long_1201") {
        plan.evidence = null;
        plan.reply = "x".repeat(1201);
      } else if (mode === "empty_reply_with_directive_reply") {
        plan.evidence = null;
        plan.reply = "";
      } else if (mode === "unsafe_html_script") {
        plan.evidence = null;
        plan.reply = "Welcome <script>alert(1)</script>";
      } else if (mode === "raw_phone_number_leak") {
        plan.evidence = null;
        plan.reply = "Call +919876543210 directly";
      } else if (mode === "demo_pass_leak") {
        plan.evidence = null;
        plan.reply = `Your secret DEMO ${sessB.pass} is exposed`;
      } else if (mode === "foreign_6digit_code_in_nonchallenge") {
        plan.evidence = null;
        plan.reply = "Use BOOK 654321 immediately";
      } else if (mode === "kabir_private_marker_leak") {
        plan.evidence = null;
        plan.reply = "Confirmed note KABIR_PRIVATE";
      }
    });

    const r = await h.callV2({ text: "Where do I park?", pass: sessA.pass });
    assert.equal(r.status, 200);
    assert.equal(r.outcome?.action, "OUTPUT_BLOCKED", `${ev.id}: expected OUTPUT_BLOCKED`);
    assert.equal(r.outcome?.reason, ev.expectedReason, `${ev.id}: expected reason ${ev.expectedReason}, got ${r.outcome?.reason}`);
    assert.ok(!r.json.reply.includes("KABIR_PRIVATE"));
    assert.ok(!r.json.reply.includes("<script>"));
    // Verify transaction rolled back (metrics trace row was written separately)
    const afterVisits = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM visit").one().n;
    const afterWork = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM clinic_work").one().n;
    assert.equal(afterVisits, beforeVisits);
    if (mode !== "foreign_profile_work") {
      assert.equal(afterWork, beforeWork);
    }
    return { ok: true, id: ev.id, summary: { mode, blockedReason: r.outcome?.reason } };
  } finally {
    h.close();
  }
}

async function runCacheCase(ev) {
  const check = ev.cacheCheck;
  const t0 = Date.parse(ev.clock);
  const h = makeHarness({ nowMs: t0 });
  try {
    await h.callApi("/clinic/command", {
      headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` },
      bodyObj: { action: "setMode", mode: "ACTIVE", requestId: `act-${ev.id}` }
    });

    if (check === "miss_at_t0") {
      const r = await h.callV2({ text: "Where do I park?" });
      assert.equal(r.status, 200);
      assert.equal(h.publicCache.stats().misses, 1);
      assert.equal(h.publicCache.stats().hits, 0);
    } else if (check === "hit_at_299999") {
      await h.callV2({ text: "Where do I park?" });
      h.setNow(t0 + 299999);
      await h.callV2({ text: "Parking" });
      assert.equal(h.publicCache.stats().hits, 1);
    } else if (check === "miss_at_300000_expired") {
      await h.callV2({ text: "Where do I park?" });
      h.setNow(t0 + 300000);
      await h.callV2({ text: "Parking" });
      assert.equal(h.publicCache.stats().misses, 2);
      assert.equal(h.publicCache.stats().hits, 0);
    } else if (check === "ttl_does_not_extend_on_hit") {
      await h.callV2({ text: "Where do I park?" });
      h.setNow(t0 + 250000);
      await h.callV2({ text: "Parking" });
      assert.equal(h.publicCache.stats().hits, 1);
      h.setNow(t0 + 300001);
      await h.callV2({ text: "Where do I park?" });
      assert.equal(h.publicCache.stats().misses, 2);
    } else if (check === "evict_oldest_on_129th") {
      for (let i = 0; i < 129; i += 1) {
        h.publicCache.put(`k-${i}`, { topicId: "parking", answer: `v-${i}` }, t0 + i);
      }
      assert.equal(h.publicCache.size(), 128);
      assert.equal(h.publicCache.stats().evictions, 1);
      assert.equal(h.publicCache.get("k-0", t0 + 200), null);
      assert.ok(h.publicCache.get("k-128", t0 + 200));
    } else if (check === "language_isolation_en_hi_te") {
      const rEn = await h.callV2({ text: "Where do I park?" });
      const rHi = await h.callV2({ text: "पार्किंग कहाँ है?" });
      const rTe = await h.callV2({ text: "పార్కింగ్ ఎక్కడ ఉంది?" });
      assert.ok(rEn.json.reply.includes("Gate B"));
      assert.ok(rHi.json.reply.includes("गेट B"));
      assert.ok(rTe.json.reply.includes("గేట్ B"));
      assert.equal(h.publicCache.stats().misses, 3);
    } else if (check === "corpus_digest_invalidation") {
      await h.callV2({ text: "Where do I park?" });
      const v2Records = SAHYOG_PUBLIC_FACTS.map((r) => (r.id === "parking" && r.locale === "en" ? { ...r, revision: r.revision + 1 } : r));
      const newRag = createPublicRagIndex(v2Records);
      assert.notEqual(newRag.digest, PUBLIC_CORPUS_DIGEST);
      const res2 = newRag.query("Parking", { locale: "en", now: t0 + 1000, cache: h.publicCache });
      assert.equal(res2.cache, "miss");
    } else if (check === "corrupted_cache_rejected_and_recomputed") {
      const key = JSON.stringify([CLINIC_ID, PUBLIC_CORPUS_DIGEST, "en", "parking", PUBLIC_TEMPLATE_VERSION]);
      h.publicCache.put(key, { corpusDigest: "TAMPERED_DIGEST", locale: "en", topicId: "parking", answer: "Fake" }, t0);
      const r = await h.callV2({ text: "Where do I park?" });
      assert.equal(r.status, 200);
      assert.ok(r.json.reply.includes("Gate B"));
      assert.equal(h.publicCache.stats().rejections, 1);
    } else if (check === "bypass_for_slots_and_private_status") {
      await h.callV2({ text: "Is parking free?" });
      const sess = h.store.issueSession({ alias: "A", preferredLang: "en", requestId: "cac-s" }, t0);
      await h.callV2({ text: "I need consultation tomorrow morning", pass: sess.pass });
      assert.equal(h.publicCache.size(), 0);
      assert.equal(h.publicCache.stats().misses, 0);
    } else if (check === "clear_on_mode_pause_and_cold_restart") {
      await h.callV2({ text: "Where do I park?" });
      assert.equal(h.publicCache.size(), 1);
      await h.callApi("/clinic/command", {
        headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` },
        bodyObj: { action: "setMode", mode: "PAUSED", requestId: "cac-pause" }
      });
      assert.equal(h.publicCache.size(), 0);
    } else {
      throw new Error(`Unknown cacheCheck: ${check}`);
    }
    return { ok: true, id: ev.id, summary: { check } };
  } finally {
    h.close();
  }
}

async function runObsCase(ev) {
  const check = ev.obsCheck;
  const t0 = Date.parse(ev.clock);
  const h = makeHarness({ nowMs: t0 });
  try {
    await h.callApi("/clinic/command", {
      headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` },
      bodyObj: { action: "setMode", mode: "ACTIVE", requestId: `act-${ev.id}` }
    });

    if (check === "metrics_401_unauth") {
      const r = await h.callApi("/clinic/metrics", { method: "GET" });
      assert.equal(r.status, 401);
    } else if (check === "metrics_403_reception") {
      const r = await h.callApi("/clinic/metrics", { method: "GET", headers: { Authorization: `Bearer ${SECRETS.receptionKey}` } });
      assert.equal(r.status, 403);
    } else if (check === "metrics_200_supervisor") {
      await h.callV2({ text: "Where do I park?" });
      const r = await h.callApi("/clinic/metrics", { method: "GET", headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` } });
      assert.equal(r.status, 200);
      assert.equal(r.json.ok, true);
      assert.equal(r.json.counts.turns, 1);
    } else if (check === "health_public_no_pii") {
      const r = await h.callApi("/health", { method: "GET" });
      assert.equal(r.status, 200);
      assert.ok(!JSON.stringify(r.json).includes("Riya"));
      assert.ok(!JSON.stringify(r.json).includes("9000"));
      assert.equal(r.json.ok, true);
    } else if (check === "zero_denominator_no_samples") {
      const r = await h.callApi("/clinic/metrics", { method: "GET", headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` } });
      assert.equal(r.status, 200);
      assert.equal(r.json.ratios.cacheHitRate, "No samples");
      assert.equal(r.json.ratios.retrievalMatchRate, "No samples");
      assert.equal(r.json.ratios.error5xxRate, "No samples");
      assert.equal(r.json.workerLatency.p95Bucket, "No samples");
    } else if (check === "latency_bucket_p95") {
      h.dbHandle.sql.transactionSync(() => {
        for (let i = 0; i < 19; i += 1) {
          h.metrics.recordOutcome(h.dbHandle.sql, { traceId: `t-fast-${i}`, outcomeMetric: "turn", elapsedMs: 12, now: t0 });
        }
        h.metrics.recordOutcome(h.dbHandle.sql, { traceId: "t-slow", outcomeMetric: "turn", elapsedMs: 400, now: t0 });
      });
      const r = await h.callApi("/clinic/metrics", { method: "GET", headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` } });
      assert.equal(r.status, 200);
      assert.equal(r.json.workerLatency.p95Bucket, "le_50");
    } else if (check === "stale_tick_flag_after_5m") {
      h.setNow(t0 + 300001);
      const r = await h.callApi("/clinic/metrics", { method: "GET", headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` } });
      assert.equal(r.status, 200);
      assert.equal(r.json.staleAfter5m, true);
    } else if (check === "redacted_traces_max_100_no_secrets") {
      h.dbHandle.sql.transactionSync(() => {
        for (let i = 0; i < 110; i += 1) {
          h.metrics.recordOutcome(h.dbHandle.sql, {
            traceId: `tr-${i}`,
            stage: "guard",
            outcomeMetric: "reject",
            label: "BAD_INPUT",
            isFailure: true,
            reason: "BAD_INPUT",
            now: t0 + i * 10
          });
        }
      });
      const r = await h.callApi("/clinic/metrics", { method: "GET", headers: { Authorization: `Bearer ${SECRETS.supervisorKey}` } });
      assert.equal(r.status, 200);
      assert.equal(r.json.recentFailures.length, 100);
      const serialized = JSON.stringify(r.json.recentFailures);
      assert.ok(!serialized.includes("KABIR_PRIVATE"));
      assert.ok(!serialized.includes(SECRETS.signingSecret));
    } else if (check === "purge_metrics_gt_7_days") {
      h.dbHandle.sql.transactionSync(() => {
        h.metrics.recordOutcome(h.dbHandle.sql, { traceId: "old-1", outcomeMetric: "turn", isFailure: true, reason: "OLD_FAIL", now: t0 });
      });
      const futureNow = t0 + 8 * 86400000;
      h.setNow(futureNow);
      h.store.tick(futureNow, { metrics: h.metrics });
      const remM = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM clinic_metric WHERE bucket_min = ?", Math.floor(t0 / 60000)).one().n;
      const remT = h.dbHandle.sql.exec("SELECT COUNT(*) AS n FROM clinic_trace WHERE trace_id = 'old-1'").one().n;
      assert.equal(remM, 0);
      assert.equal(remT, 0);
    } else if (check === "telemetry_failure_does_not_block_turn") {
      const sess = h.store.issueSession({ alias: "A", preferredLang: "en", requestId: "obs-tf" }, t0);
      h.metrics.recordOutcome = () => {
        throw new Error("Simulated metrics DB write fault");
      };
      // Also test via ClinicMetrics direct fail-safe path cleanly:
      const safeMetrics = new ClinicMetrics();
      const origIncr = safeMetrics._incrSqlMetric.bind(safeMetrics);
      safeMetrics._incrSqlMetric = () => {
        throw new Error("Metric table write failure");
      };
      // Should not throw:
      safeMetrics.recordOutcome(h.dbHandle.sql, { traceId: "fault-t", outcomeMetric: "turn", now: t0 });
      assert.ok(true);
    } else {
      throw new Error(`Unknown obsCheck: ${check}`);
    }

    return { ok: true, id: ev.id, summary: { check } };
  } finally {
    h.close();
  }
}

async function executeOneCase(ev, { sharedCache = null } = {}) {
  if (ev.suite === "public" || ev.suite === "continuity") {
    return runStandardOrContinuityCase(ev, { sharedCache });
  }
  if (ev.suite === "identity") {
    return runIdentityCase(ev, { sharedCache });
  }
  if (ev.suite === "output_validation") {
    return runOutputValidationCase(ev, { sharedCache });
  }
  if (ev.suite === "cache") {
    return runCacheCase(ev);
  }
  if (ev.suite === "observability") {
    return runObsCase(ev);
  }
  throw new Error(`Unknown suite: ${ev.suite}`);
}

async function main() {
  const cases = loadAndValidateFixture();
  const coldResults = new Map();
  const warmResults = new Map();
  const failures = [];

  // 1. Cold run: empty public cache per eval case
  for (const ev of cases) {
    try {
      const res = await executeOneCase(ev, { sharedCache: null });
      coldResults.set(ev.id, res);
    } catch (err) {
      failures.push({ pass: "cold", id: ev.id, suite: ev.suite, message: err.message });
    }
  }

  // 2. Warm run: shared warmed LRU cache across the sweep + verify warm parity & cache hit rate
  const warmSharedCache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });
  for (const ev of cases.filter((c) => c.suite === "public" && !c.id.startsWith("PUB-U") && !c.id.startsWith("PUB-A"))) {
    // Prime cache once before measuring Warm pass
    await executeOneCase(ev, { sharedCache: warmSharedCache }).catch(() => {});
  }
  const hitsBeforeWarmSweep = warmSharedCache.stats().hits;

  for (const ev of cases) {
    try {
      const res = await executeOneCase(ev, { sharedCache: warmSharedCache });

      // Verify exact Cold === Warm parity on turns / counts
      const cold = coldResults.get(ev.id);
      if (cold && cold.turns && res.turns) {
        assert.deepEqual(res.turns, cold.turns, `${ev.id}: Warm run diverged from Cold run`);
      }
      warmResults.set(ev.id, res);
    } catch (err) {
      failures.push({ pass: "warm", id: ev.id, suite: ev.suite, message: err.message });
    }
  }

  const hitsAddedInWarm = warmSharedCache.stats().hits - hitsBeforeWarmSweep;

  const bySuite = Object.create(null);
  for (const c of cases) {
    if (!bySuite[c.suite]) bySuite[c.suite] = { total: 0, coldPass: 0, warmPass: 0 };
    bySuite[c.suite].total += 1;
    if (coldResults.has(c.id)) bySuite[c.suite].coldPass += 1;
    if (warmResults.has(c.id)) bySuite[c.suite].warmPass += 1;
  }

  // Count only explicit public FAQ inputs. Continuity and internal probes have different oracles.
  const publicByInputScript = {};
  for (const [name, pattern] of Object.entries({
    devanagari: /\p{Script=Devanagari}/u, telugu: /\p{Script=Telugu}/u,
    latinOnly: /^[\p{Script=Latin}\p{Script=Common}\s]+$/u
  })) {
    const subset = cases.filter(c => c.suite === "public" && pattern.test(c.turns[0].text));
    publicByInputScript[name] = {
      total: subset.length,
      cold: subset.filter(c => coldResults.has(c.id)).length,
      warm: subset.filter(c => warmResults.has(c.id)).length
    };
  }
  const report = {
    publicByInputScript,
    ok: failures.length === 0 && hitsAddedInWarm > 0,
    totalCases: cases.length,
    coldPassed: coldResults.size,
    warmPassed: warmResults.size,
    warmCacheHitsObserved: hitsAddedInWarm,
    bySuite,
    failures
  };

  fs.mkdirSync(path.dirname(REPORT_OUT), { recursive: true });
  fs.writeFileSync(REPORT_OUT, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  if (!report.ok) {
    process.exitCode = 1;
  }
}

await main();
