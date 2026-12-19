import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import { generateClinicSecrets } from "../src/clinic/node-server.mjs";

const backupDir = path.resolve(process.env.CLINIC_BACKUP_DIR || path.join(process.cwd(), ".local", "backups"));

if (!fs.existsSync(backupDir)) {
  console.error(`No backup directory at ${backupDir}. Run 'npm.cmd run clinic:backup' first.`);
  process.exit(1);
}

const snaps = fs
  .readdirSync(backupDir)
  .filter((f) => f.startsWith("clinic-") && f.endsWith(".sqlite"))
  .sort();
if (snaps.length === 0) {
  console.error(`No backup snapshots in ${backupDir}.`);
  process.exit(1);
}

const latest = snaps[snaps.length - 1];
const snapPath = path.join(backupDir, latest);
const manifestPath = `${snapPath}.manifest.json`;
if (!fs.existsSync(manifestPath)) {
  console.error(`Missing manifest file ${manifestPath}`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const actualSha = crypto.createHash("sha256").update(fs.readFileSync(snapPath)).digest("hex");
if (actualSha !== manifest.sha256) {
  throw new Error(`Checksum mismatch on ${snapPath}`);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-restore-"));
const restoredPath = path.join(tempDir, "restored.sqlite");
try {
  fs.copyFileSync(snapPath, restoredPath);
  const handle = openClinicDatabase(restoredPath);
  try {
    const integrity = handle.sql.exec("PRAGMA integrity_check").one().integrity_check;
    if (integrity !== "ok") {
      throw new Error(`Restored integrity check failed: ${integrity}`);
    }
    for (const [table, expectedCount] of Object.entries(manifest.counts)) {
      const actualCount = handle.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n;
      if (actualCount !== expectedCount) {
        throw new Error(`Restored row count mismatch in '${table}': expected ${expectedCount}, got ${actualCount}`);
      }
    }

    const secrets = generateClinicSecrets();
    const store = new ClinicStoreCore({ sql: handle.sql, secret: secrets.signingSecret });
    store.pauseAndRevokeSessions();
    const health = store.getHealth();
    const activeSessions = handle.sql.exec("SELECT COUNT(*) AS n FROM session WHERE revoked = 0").one().n;
    if (health.mode !== "PAUSED" || activeSessions !== 0) {
      throw new Error(`Restore safety check failed: mode=${health.mode}, activeSessions=${activeSessions}`);
    }
    const desk = store.getDesk();
    console.log(
      JSON.stringify({
        ok: true,
        verifiedBackup: latest,
        integrity,
        modeAfterRestore: health.mode,
        activeSessionsAfterRestore: activeSessions,
        counts: manifest.counts,
        openSlotsTodayConsult: desk.calendar.openSlots.CONSULT.length
      })
    );
  } finally {
    handle.close();
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
