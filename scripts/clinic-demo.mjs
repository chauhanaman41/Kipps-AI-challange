import fs from "node:fs";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import {
  acquireSchedulerLock,
  generateClinicSecrets,
  loadClinicStaticAsset,
  startClinicHttpServer
} from "../src/clinic/node-server.mjs";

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
  metrics
});

const srv = await startClinicHttpServer({ handler, port, host: "127.0.0.1" });
const timer = setInterval(() => {
  try {
    store.tick(simNow, { metrics });
  } catch (err) {
    console.error("Clinic demo tick error:", err.message);
  }
}, 60000);
timer.unref();

console.log(JSON.stringify({ ok: true, mode: "DEMO_SANDBOX", demoMode: true, url: srv.url, port: srv.port, simNow }));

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
