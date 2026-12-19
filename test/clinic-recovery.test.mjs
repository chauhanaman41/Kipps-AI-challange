import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";
import { acquireSchedulerLock } from "../src/clinic/node-server.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";

const TEST_SECRET = "sahyog-recovery-test-secret-01234";

test("Recovery: single-scheduler PID lock blocks duplicate live PID and cleans stale dead PID lock", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-lock-"));
  const lockPath = path.join(dir, "desk.scheduler.lock");
  try {
    const release = acquireSchedulerLock(lockPath);
    assert.equal(fs.existsSync(lockPath), true);
    // Second acquire while SAME/live PID? Wait: simulate another active PID or self
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, startedAt: Date.now() }));
    // Dead PID 99999999 should be reclaimed safely
    const release2 = acquireSchedulerLock(lockPath);
    assert.equal(JSON.parse(fs.readFileSync(lockPath, "utf8")).pid, process.pid);
    release2();
    release();

    // Live PID (e.g. parent PID or self mocked via existing live PID -> spawn a tiny sleeping node child or use process.ppid if >1)
    if (process.ppid > 1) {
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, startedAt: Date.now() }));
      assert.throws(() => acquireSchedulerLock(lockPath), /Scheduler lock already held by active PID/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Recovery: backup snapshot + isolated restore revokes sessions, pauses mode, and preserves original DB", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-recov-"));
  const dbPath = path.join(dir, "desk.sqlite");
  const backupDir = path.join(dir, "backups");
  try {
    const now = istDateTimeToUtcMs("2027-01-04", 9, 0);
    const h = openClinicDatabase(dbPath);
    const store = new ClinicStoreCore({ sql: h.sql, secret: TEST_SECRET, nowFn: () => now });
    const sess = store.issueSession({ alias: "A", requestId: "rec-s1" });
    store.executeStaffCommand({ role: "SUPERVISOR", action: "setMode", mode: "ACTIVE", requestId: "rec-mode" });
    store.processTurn({ source: "SIM", sessionId: sess.sessionId, service: "CONSULT", preferredDate: "2027-01-05", preferredPeriod: "morning", requestId: "rec-l1" });
    const hold = store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: "1", requestId: "rec-h1" });
    const code = /\bBOOK\s+(\d{6})\b/.exec(hold.reply)[1];
    store.processTurn({ source: "SIM", sessionId: sess.sessionId, text: `BOOK ${code}`, requestId: "rec-b1" });
    h.close();

    // Run clinic-backup.mjs against temporary DB & backup dir
    const bkpOut = execFileSync(process.execPath, ["scripts/clinic-backup.mjs"], {
      cwd: process.cwd(),
      env: { ...process.env, CLINIC_DB_PATH: dbPath, CLINIC_BACKUP_DIR: backupDir },
      encoding: "utf8"
    });
    const bkp = JSON.parse(bkpOut);
    assert.equal(bkp.ok, true);
    assert.equal(bkp.counts.visit, 1);

    // Run clinic-restore-check.mjs (verifies integrity, revokes sessions, sets mode PAUSED inside temp copy)
    const rstOut = execFileSync(process.execPath, ["scripts/clinic-restore-check.mjs"], {
      cwd: process.cwd(),
      env: { ...process.env, CLINIC_BACKUP_DIR: backupDir },
      encoding: "utf8"
    });
    const rst = JSON.parse(rstOut);
    assert.equal(rst.ok, true);
    assert.equal(rst.modeAfterRestore, "PAUSED");
    assert.equal(rst.activeSessionsAfterRestore, 0);

    // Verify original live DB was NEVER mutated by restore-check!
    const hCheck = openClinicDatabase(dbPath);
    try {
      assert.equal(hCheck.sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").one().value, "ACTIVE");
      assert.equal(hCheck.sql.exec("SELECT COUNT(*) AS n FROM session WHERE revoked = 0").one().n, 1);
      assert.equal(hCheck.sql.exec("SELECT status FROM visit").one().status, "BOOKED");
    } finally {
      hCheck.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
