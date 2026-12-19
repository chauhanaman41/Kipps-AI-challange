import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { toIstDateStr } from "../src/clinic/copy.mjs";

const clinicDir = path.resolve(process.cwd(), ".local", "clinic");
const sourceDb = path.resolve(process.env.CLINIC_DB_PATH || path.join(clinicDir, "desk.sqlite"));
const backupDir = path.resolve(process.env.CLINIC_BACKUP_DIR || path.join(process.cwd(), ".local", "backups"));
const maxKeep = Number(process.env.CLINIC_BACKUP_KEEP || 7);

if (!fs.existsSync(sourceDb)) {
  console.error(`Cannot backup: missing clinic DB at ${sourceDb}`);
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true });
const now = Date.now();
const datePart = toIstDateStr(now);
const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
const snapName = `clinic-${datePart}-${stamp}.sqlite`;
const snapPath = path.join(backupDir, snapName);
const manifestPath = path.join(backupDir, `${snapName}.manifest.json`);

const src = openClinicDatabase(sourceDb);
try {
  const escaped = snapPath.replace(/'/g, "''");
  src.db.exec(`VACUUM INTO '${escaped}'`);
} finally {
  src.close();
}

const snapHandle = openClinicDatabase(snapPath);
let manifest;
try {
  const integrity = snapHandle.sql.exec("PRAGMA integrity_check").one().integrity_check;
  if (integrity !== "ok") {
    throw new Error(`Backup integrity check failed: ${integrity}`);
  }
  const tables = ["tester", "resource", "enquiry", "visit", "task", "block", "recall", "result_event", "permission"];
  const counts = {};
  for (const t of tables) {
    counts[t] = snapHandle.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n;
  }
  manifest = {
    ok: true,
    createdAt: new Date(now).toISOString(),
    dateIst: datePart,
    file: snapName,
    sha256: crypto.createHash("sha256").update(fs.readFileSync(snapPath)).digest("hex"),
    integrity,
    counts
  };
} finally {
  snapHandle.close();
}

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

// Prune keeping newest `maxKeep` backups (by filename sorted ascending)
const allSnaps = fs
  .readdirSync(backupDir)
  .filter((f) => f.startsWith("clinic-") && f.endsWith(".sqlite"))
  .sort();
while (allSnaps.length > maxKeep) {
  const old = allSnaps.shift();
  for (const f of [old, `${old}.manifest.json`, `${old}-wal`, `${old}-shm`]) {
    fs.rmSync(path.join(backupDir, f), { force: true });
  }
}

console.log(JSON.stringify({ ...manifest, snapPath, manifestPath, retained: allSnaps.length }));
