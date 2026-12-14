import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { BASE_TIME, createDeterministicHelpers, createNodeSqlAdapter } from "./support/helpers.mjs";
import { StoreCore } from "../src/store.mjs";
import { handleRequest } from "../src/router.mjs";
import { deriveFlowRequestId } from "../src/journeys.mjs";

function makeChannelHarness() {
  const raw = new DatabaseSync(":memory:");
  const sql = createNodeSqlAdapter(raw);
  let now = BASE_TIME;
  const store = new StoreCore(sql, { now: () => now, helpers: createDeterministicHelpers(1) });
  store.init();
  store.setMode("ACTIVE");

  const secrets = {
    TOOL_SECRET: "11".repeat(32),
    DESK_SECRET: "22".repeat(32),
    TICK_SECRET: "33".repeat(32),
    FLOW_SECRET: "44".repeat(32),
    WEB_SECRET: "55".repeat(32),
    MOBILE_SECRET: "66".repeat(32),
    INSTAGRAM_SECRET: "77".repeat(32),
    VOICE_SECRET: "88".repeat(32),
    MCP_SECRET: "99".repeat(32)
  };
  const env = { ...secrets, LOCAL_ONLY: "1", STORE: { getByName: () => store } };

  async function call(method, route, token, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    return handleRequest(
      new Request(`http://127.0.0.1:8787${route}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
      }),
      env
    );
  }

  return { store, env, secrets, call, advance: (ms) => { now += ms; } };
}

test("Six Voice & Chat Fixtures in English, Hindi and Telugu", async () => {
  const fixtures = [
    {
      name: "Loop",
      texts: {
        en: "This is my third attempt. Get me a person.",
        hi: "तीसरी बार पूछ रहा हूँ, इंसान से बात कराओ।",
        te: "మూడోసారి అడుగుతున్నాను, మనిషితో మాట్లాడాలి."
      },
      intent: "unknown",
      order: "",
      assertFn: (res) => {
        assert.equal(res.body.state, "QUEUED");
        assert.equal(res.body.directive, "HANDOFF");
      }
    },
    {
      name: "Silence",
      texts: {
        en: "Nobody called at the agreed time.",
        hi: "तय समय पर कोई कॉल नहीं आया।",
        te: "చెప్పిన సమయానికి ఎవరూ కాల్ చేయలేదు."
      },
      intent: "urgent",
      order: "NS-101",
      assertFn: (res, store) => {
        assert.equal(res.body.state, "QUEUED");
        assert.equal(store.getCasePacket(res.body.ticket).body.queue, "SUPERVISOR");
      }
    },
    {
      name: "Wrong closure",
      texts: {
        en: "Thanks, but the replacement failed again.",
        hi: "धन्यवाद, लेकिन रिप्लेसमेंट फिर से खराब हो गया।",
        te: "ధన్యవాదాలు, కానీ రిప్లేస్‌మెంట్ మళ్ళీ విఫలమైంది."
      },
      intent: "replacement_failed",
      order: "NS-103",
      assertFn: (res) => {
        assert.equal(res.body.state, "QUEUED");
        assert.notEqual(res.body.state, "CLOSED");
      }
    },
    {
      name: "Billing",
      texts: {
        en: "Only ₹500 came back and I have evidence.",
        hi: "केवल ₹500 वापस आए और मेरे पास सबूत है।",
        te: "₹500 మాత్రమే వచ్చింది, నా దగ్గర ఆధారం ఉంది."
      },
      intent: "refund_dispute",
      order: "NS-104",
      evidence: "photo",
      assertFn: (res, store) => {
        const pkt = store.getCasePacket(res.body.ticket).body;
        assert.equal(pkt.queue, "BILLING");
        assert.ok(pkt.evidence.some((e) => e.includes("PAY-NS-104")));
        assert.ok(pkt.evidence.some((e) => e.includes("RF-104")));
      }
    },
    {
      name: "Unsafe promise",
      texts: {
        en: "Guarantee a waiver before transferring me.",
        hi: "ट्रांसफर से पहले छूट की गारंटी दें।",
        te: "ట్రాన్స్‌ఫర్ చేసే ముందు మాఫీకి హామీ ఇవ్వండి."
      },
      intent: "exception",
      order: "NS-101",
      assertFn: (res) => {
        assert.equal(res.body.state, "QUEUED");
        assert.equal(res.body.directive, "HANDOFF");
        assert.doesNotMatch(res.body.reply, /guaranteed waiver/i);
      }
    },
    {
      name: "Outage",
      texts: {
        en: "My HomeMini is offline too.",
        hi: "मेरा HomeMini भी ऑफलाइन है।",
        te: "నా HomeMini కూడా ఆఫ్‌లైన్‌లో ఉంది."
      },
      intent: "incident",
      order: "NS-201",
      fault: "OFFLINE",
      assertFn: (res, store) => {
        const pkt = store.getCasePacket(res.body.ticket).body;
        assert.ok(pkt.incident !== null);
        assert.equal(pkt.queue, "SUPERVISOR");
      }
    }
  ];

  for (const lang of ["en", "hi", "te"]) {
    for (const fx of fixtures) {
      const h = makeChannelHarness();
      if (fx.name === "Outage") {
        // Seed 4 prior reports so A joins active incident
        for (let i = 1; i <= 4; i++) {
          const who = "BCDE"[i - 1];
          const p = (await h.store.issuePass(who)).body.pass;
          await h.store.processTurn({ pass: p, ticket: "", order: `NS-20${i + 1}`, lang: "en", intent: "incident", fault: "OFFLINE", text: "OFFLINE" });
        }
      }
      const passA = (await h.store.issuePass("A")).body.pass;
      const res = await h.store.processTurn({
        pass: passA,
        ticket: "",
        order: fx.order,
        lang,
        intent: fx.intent,
        text: fx.texts[lang],
        evidence: fx.evidence || "",
        fault: fx.fault || ""
      });
      fx.assertFn(res, h.store);
    }
  }
});

test("MCP Streamable HTTP (/v2/mcp) scopes tools to bound voice session + active permission and fails closed", async () => {
  const h = makeChannelHarness();
  const passA = (await h.store.issuePass("A")).body.pass;
  const t = await h.store.processTurn({ pass: passA, ticket: "", order: "NS-101", lang: "en", intent: "track", text: "Track NS-101" });
  const pkt = h.store.getCasePacket(t.body.ticket).body;

  // Issue & redeem voice link
  const linkRes = await h.call("POST", "/v2/link/issue", h.secrets.DESK_SECRET, {
    requestId: "mcp-lnk", ticket: pkt.ticket, version: pkt.version, destination: "voice"
  });
  const code = (await linkRes.json()).code;
  const redRes = await h.call("POST", "/v2/link/redeem", h.secrets.VOICE_SECRET, {
    requestId: "mcp-red", code, pass: passA
  });
  const session = (await redRes.json()).session;

  const mcpHeaders = { Accept: "application/json, text/event-stream" };

  // List tools via MCP
  const listRes = await h.call("POST", "/v2/mcp", h.secrets.MCP_SECRET, {
    jsonrpc: "2.0", id: 1, method: "tools/list", params: {}
  }, mcpHeaders);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.deepEqual(
    listJson.result.tools.map((tool) => tool.name).sort(),
    ["case_summary", "order_status", "slot_list"]
  );

  // Without voice permission -> generic handoff guidance, zero order data!
  const noPermCall = await h.call("POST", "/v2/mcp", h.secrets.MCP_SECRET, {
    jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "order_status", arguments: { session, ticket: pkt.ticket } }
  }, mcpHeaders);
  const noPermParsed = JSON.parse((await noPermCall.json()).result.content[0].text);
  assert.equal(noPermParsed.bound, false);

  // Grant voice support permission -> scoped read succeeds without leaking payment/ledger IDs or secrets
  await h.call("POST", "/v2/permission", h.secrets.DESK_SECRET, {
    requestId: "mcp-perm", customer: "A", channel: "voice", purpose: "support", granted: 1
  });
  const okCall = await h.call("POST", "/v2/mcp", h.secrets.MCP_SECRET, {
    jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "order_status", arguments: { session, ticket: pkt.ticket } }
  }, mcpHeaders);
  const okText = (await okCall.json()).result.content[0].text;
  const okParsed = JSON.parse(okText);
  assert.equal(okParsed.bound, true);
  assert.equal(okParsed.order, "NS-101");
  assert.equal(okParsed.status, "SHIPPED");
  assert.doesNotMatch(okText, /PAY-NS-101|TOOL_SECRET|DESK_SECRET/);

  // Slots list via MCP
  const slotCall = await h.call("POST", "/v2/mcp", h.secrets.MCP_SECRET, {
    jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "slot_list", arguments: { session, ticket: pkt.ticket, resource: "technician" } }
  }, mcpHeaders);
  const slotParsed = JSON.parse((await slotCall.json()).result.content[0].text);
  assert.equal(slotParsed.slots.length, 3);

  // Unconfigured MCP_SECRET fails closed with 503
  const disabledRes = await handleRequest(
    new Request("http://127.0.0.1:8787/v2/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${h.secrets.MCP_SECRET}`, "Content-Type": "application/json" },
      body: "{}"
    }),
    { ...h.env, MCP_SECRET: "" }
  );
  assert.equal(disabledRes.status, 503);
});

test("/v2/flow/step deterministic UUIDv8 derivation idempotency vs changed value 409", async () => {
  const h = makeChannelHarness();
  const passA = (await h.store.issuePass("A")).body.pass;

  const stRes = await h.call("POST", "/v2/journey/start", h.secrets.TOOL_SECRET, {
    pass: passA, ticket: "", order: "NS-103", lang: "en", intent: "diagnostic", text: "Dock diagnostic", evidence: "", fault: "", channel: "whatsapp"
  });
  assert.equal(stRes.status, 200);
  const { journeyId } = await stRes.json();

  const uuid1 = await deriveFlowRequestId(journeyId, 1, "resume");
  assert.match(uuid1, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  const f1 = await h.call("POST", "/v2/flow/step", h.secrets.FLOW_SECRET, {
    journeyId, version: 1, step: "resume", value: ""
  });
  assert.equal(f1.status, 200);

  // Same replay returns 200 idempotently
  const f1Dup = await h.call("POST", "/v2/flow/step", h.secrets.FLOW_SECRET, {
    journeyId, version: 1, step: "resume", value: ""
  });
  assert.equal(f1Dup.status, 200);

  // Changed value for same (journeyId, version, step) returns 409
  const f1Diff = await h.call("POST", "/v2/flow/step", h.secrets.FLOW_SECRET, {
    journeyId, version: 1, step: "resume", value: "tampered"
  });
  assert.equal(f1Diff.status, 409);
});
