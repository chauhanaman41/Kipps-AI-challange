import fs from "node:fs";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { loadIntegrationConfig } from "../src/clinic/integrations/config.mjs";
import { createFakeKippsProvider } from "../src/clinic/integrations/fake.mjs";
import {
  acquireSchedulerLock,
  generateClinicSecrets,
  loadClinicStaticAsset,
  startClinicHttpServer
} from "../src/clinic/node-server.mjs";

// Enforce strict offline loopback-only isolation for clinic:demo
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input?.url || "";
  const parsed = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error(`BLOCKED EXTERNAL FETCH IN CLINIC DEMO: ${parsed.origin}`);
  }
  return realFetch(input, init);
};

const clinicDir = path.resolve(process.cwd(), ".local", "clinic");
const dbPath = path.resolve(process.env.CLINIC_DEMO_DB_PATH || path.join(clinicDir, "demo.sqlite"));
const lockPath = path.resolve(process.env.CLINIC_DEMO_LOCK_PATH || path.join(clinicDir, "demo.scheduler.lock"));
const port = Number(process.env.CLINIC_DEMO_PORT || 8792);

fs.mkdirSync(clinicDir, { recursive: true });
const secrets = generateClinicSecrets();
const releaseLock = acquireSchedulerLock(lockPath);

const defaultStartNow = () => istDateTimeToUtcMs("2027-01-04", 9, 0);
let simNow = defaultStartNow();
let handle = openClinicDatabase(dbPath);
let store = new ClinicStoreCore({ sql: handle.sql, secret: secrets.signingSecret, nowFn: () => simNow });
const publicCache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });
const metrics = new ClinicMetrics();
const ragIndex = createPublicRagIndex();
store.getHealth({ now: simNow });

const fakeRecipient = "+919000000101";
const integrationConfig = loadIntegrationConfig(
  {
    CONTACT_SYNC: "1",
    FOLLOWUP_SEND: "1",
    DEMO_ACCELERATED: "1",
    MAX_LIVE_SENDS: "1",
    LIVE_UNTIL_UTC: "2027-12-31T00:00:00Z",
    KIPPS_ORG_ID: "00000000-0000-4000-8000-000000000001",
    KIPPS_TEMPLATE_ID: "sahyog_demo_reminder",
    KIPPS_TEMPLATE_LANG: "en"
  },
  {
    kippsDeveloperKey: "local-demo-only-not-a-real-key",
    kippsTriggerUrl: "https://backend.kipps.ai/campaign/webhook/00000000-0000-4000-8000-000000000002/inbound/",
    clinicTestRecipient: fakeRecipient,
    identitySecret: secrets.identitySecret
  }
);
const fakeProvider = createFakeKippsProvider({
  orgId: integrationConfig.orgId,
  coveredZeroCost: true,
  nowFn: () => simNow
});

const demoHooks = {
  getNow: () => simNow,
  advanceMinutes: (m) => {
    simNow += Math.trunc(m) * 60000;
    return simNow;
  },
  setNow: (ms) => {
    simNow = ms;
    return simNow;
  },
  reset: () => {
    handle.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
    publicCache.clear();
    fakeProvider.contactsById?.clear?.();
    if (Array.isArray(fakeProvider.inbox)) fakeProvider.inbox.length = 0;
    simNow = defaultStartNow();
    handle = openClinicDatabase(dbPath);
    store = new ClinicStoreCore({ sql: handle.sql, secret: secrets.signingSecret, nowFn: () => simNow });
    store.getHealth({ now: simNow });
    return simNow;
  }
};

const handler = createClinicHandler({
  getStore: () => store,
  secrets,
  loadStaticAsset: loadClinicStaticAsset,
  demoMode: true,
  demoHooks,
  publicCache,
  ragIndex,
  metrics,
  integrationConfig,
  integrationProvider: fakeProvider,
  integrationSecrets: {
    identitySecret: secrets.identitySecret,
    clinicTestRecipient: fakeRecipient
  }
});

const srv = await startClinicHttpServer({ handler, port, host: "127.0.0.1" });
const timer = setInterval(() => {
  try {
    store.tick(simNow, { metrics, demoAccelerated: true });
  } catch (err) {
    console.error("Clinic demo tick error:", err.message);
  }
}, 60000);
timer.unref();

console.log(JSON.stringify({ ok: true, mode: "DEMO_SANDBOX", demoMode: true, simulatedIntegrations: true, url: srv.url, port: srv.port, simNow }));

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  await srv.close();
  handle.close();
  releaseLock();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", releaseLock);
