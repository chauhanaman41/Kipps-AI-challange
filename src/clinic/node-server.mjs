import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";

const PUBLIC_CLINIC_DIR = path.resolve(process.cwd(), "public", "clinic");
const ASSET_FILES = {
  "/": "index.html",
  "/desk.mjs": "desk.mjs",
  "/desk.css": "desk.css"
};

/**
 * Load ONLY explicit allowlisted static assets for the Sahyog Clinic desk UI.
 */
export async function loadClinicStaticAsset(pathname) {
  const fileName = ASSET_FILES[pathname];
  if (!fileName) return null;
  const fullPath = path.join(PUBLIC_CLINIC_DIR, fileName);
  return fs.promises.readFile(fullPath, "utf8");
}

/**
 * Validate and load clinic secrets from JSON file. Fails closed on missing or reused secrets.
 */
export function loadClinicSecretsFile(secretsPath) {
  if (!fs.existsSync(secretsPath)) {
    throw new Error(`Clinic secrets missing at ${secretsPath}. Run 'npm.cmd run clinic:init' first.`);
  }
  const raw = JSON.parse(fs.readFileSync(secretsPath, "utf8"));
  const keys = ["signingSecret", "receptionKey", "supervisorKey", "webhookSecret"];
  const seen = new Set();
  for (const k of keys) {
    const val = String(raw[k] ?? "").trim();
    if (val.length < 16) {
      throw new Error(`Clinic secret '${k}' in ${secretsPath} is missing or too short.`);
    }
    if (seen.has(val)) {
      throw new Error(`Clinic secret '${k}' duplicates another secret; all keys must be distinct.`);
    }
    seen.add(val);
  }
  const identitySecret = String(raw.identitySecret ?? "").trim();
  if (identitySecret) {
    if (identitySecret.length < 32 || seen.has(identitySecret)) {
      throw new Error(`Clinic secret 'identitySecret' must be >= 32 chars and distinct from all other secrets.`);
    }
  }
  return {
    signingSecret: raw.signingSecret.trim(),
    receptionKey: raw.receptionKey.trim(),
    supervisorKey: raw.supervisorKey.trim(),
    webhookSecret: raw.webhookSecret.trim(),
    identitySecret
  };
}

/**
 * Create distinct random hex secrets (including 32-byte identitySecret) for local clinic or ephemeral test runs.
 */
export function generateClinicSecrets() {
  return {
    signingSecret: crypto.randomBytes(24).toString("hex"),
    receptionKey: `rec_${crypto.randomBytes(16).toString("hex")}`,
    supervisorKey: `sup_${crypto.randomBytes(16).toString("hex")}`,
    webhookSecret: `whk_${crypto.randomBytes(16).toString("hex")}`,
    identitySecret: crypto.randomBytes(32).toString("hex")
  };
}

/**
 * Acquire an exclusive PID lock file to prevent two schedulers running against the same SQLite DB.
 */
export function acquireSchedulerLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const tryCreate = () => {
    const fd = fs.openSync(lockPath, "wx");
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
    fs.closeSync(fd);
  };

  try {
    tryCreate();
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    let existingPid = null;
    try {
      const meta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      existingPid = Number(meta.pid);
    } catch {
      existingPid = null;
    }
    let alive = false;
    if (Number.isInteger(existingPid) && existingPid > 0 && existingPid !== process.pid) {
      try {
        process.kill(existingPid, 0);
        alive = true;
      } catch {
        alive = false;
      }
    }
    if (alive) {
      throw new Error(`Scheduler lock already held by active PID ${existingPid} (${lockPath})`);
    }
    fs.rmSync(lockPath, { force: true });
    tryCreate();
  }

  return () => {
    try {
      const meta = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (meta.pid === process.pid) fs.rmSync(lockPath, { force: true });
    } catch {
      // ignore cleanup failures
    }
  };
}

/**
 * Bridge Web Request handler (`createClinicHandler`) onto a local Node HTTP server on 127.0.0.1.
 */
export async function startClinicHttpServer({ handler, port = 0, host = "127.0.0.1" }) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = `http://${req.headers.host || `${host}:${port}`}${req.url || "/"}`;
      const method = (req.method || "GET").toUpperCase();
      const hasBody = method !== "GET" && method !== "HEAD";
      const init = {
        method,
        headers: req.headers
      };
      if (hasBody) {
        init.body = Readable.toWeb(req);
        init.duplex = "half";
      }
      const webReq = new Request(url, init);
      const webRes = await handler(webReq);

      res.statusCode = webRes.status;
      for (const [k, v] of webRes.headers.entries()) {
        res.setHeader(k, v);
      }
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.end(buf);
    } catch {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: "INTERNAL_ERROR" }));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    server,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      })
  };
}
