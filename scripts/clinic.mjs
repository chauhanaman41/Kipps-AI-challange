import fs from "node:fs";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import {
  acquireSchedulerLock,
  loadClinicSecretsFile,
  loadClinicStaticAsset,
  startClinicHttpServer
} from "../src/clinic/node-server.mjs";

const clinicDir = path.resolve(process.cwd(), ".local", "clinic");
const dbPath = path.resolve(process.env.CLINIC_DB_PATH || path.join(clinicDir, "desk.sqlite"));
const secretsPath = path.resolve(process.env.CLINIC_SECRETS_PATH || path.join(clinicDir, "secrets.json"));
const lockPath = path.resolve(process.env.CLINIC_LOCK_PATH || path.join(clinicDir, "desk.scheduler.lock"));
const port = Number(process.env.CLINIC_PORT || 8791);

if (!fs.existsSync(dbPath)) {
  console.error(`Missing clinic database at ${dbPath}. Run 'npm.cmd run clinic:init' first.`);
  process.exit(1);
}

const secrets = loadClinicSecretsFile(secretsPath);
const releaseLock = acquireSchedulerLock(lockPath);
const handle = openClinicDatabase(dbPath);
const store = new ClinicStoreCore({ sql: handle.sql, secret: secrets.signingSecret });
const publicCache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });
const metrics = new ClinicMetrics();
const ragIndex = createPublicRagIndex();
store.getHealth();
store.tick(Date.now(), { metrics });

const handler = createClinicHandler({
  getStore: () => store,
  secrets,
  loadStaticAsset: loadClinicStaticAsset,
  demoMode: false,
  publicCache,
  ragIndex,
  metrics
});

const srv = await startClinicHttpServer({ handler, port, host: "127.0.0.1" });
const timer = setInterval(() => {
  try {
    store.tick(Date.now(), { metrics });
  } catch (err) {
    console.error("Clinic scheduler tick error:", err.message);
  }
}, 60000);
timer.unref();

console.log(JSON.stringify({ ok: true, mode: "LOCAL_DESK", url: srv.url, port: srv.port, externalDelivery: "DISABLED_LOCAL_ONLY" }));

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
