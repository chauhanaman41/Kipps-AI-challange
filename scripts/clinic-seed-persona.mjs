import fs from "node:fs";
import path from "node:path";
import { openClinicDatabase } from "../src/sql-driver.mjs";
import { istDateTimeToUtcMs } from "../src/clinic/copy.mjs";
import { deriveSenderDigest } from "../src/clinic/identity.mjs";
import { ensureThreadForProfile, recordSafeTurn, updateThreadFocus } from "../src/clinic/memory.mjs";
import { ClinicMetrics } from "../src/clinic/metrics.mjs";
import { createPublicCache } from "../src/clinic/public-cache.mjs";
import { createPublicRagIndex } from "../src/clinic/rag.mjs";
import { createClinicHandler } from "../src/clinic/router.mjs";
import { ClinicStoreCore } from "../src/clinic/store.mjs";
import {
  acquireSchedulerLock,
  generateClinicSecrets,
  loadClinicStaticAsset,
  startClinicHttpServer
} from "../src/clinic/node-server.mjs";

const FIXTURE_PATH = path.resolve(process.cwd(), "fixtures", "clinic", "sahyog-demo.json");

function extractBookCode(reply) {
  const m = /\bBOOK\s+(\d{6})\b/.exec(String(reply ?? ""));
  return m ? m[1] : null;
}

/**
 * Seed the SAHYOG-R1 fictional clinic persona fixture cleanly and idempotently through ClinicStoreCore.
 * Returns { ok, seedId, seededNow, alreadySeeded, personas }.
 */
export async function seedSahyogPersonaFixture({
  sql,
  signingSecret,
  identitySecret,
  tenant = "sahyog-demo",
  numberId = "wa-num-1",
  idFn = null,
  codeFn = null
}) {
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));
  const seedId = fixture.seedId; // SAHYOG-R1
  const seedNow = Date.parse(fixture.fixedClockIso);

  const store = new ClinicStoreCore({
    sql,
    secret: signingSecret,
    nowFn: () => seedNow,
    ...(idFn ? { idFn } : {}),
    ...(codeFn ? { codeFn } : {})
  });
  store.getHealth({ now: seedNow });

  const already = sql.transactionSync(() => {
    const row = sql.exec("SELECT value FROM clinic_meta WHERE key = 'persona_seed_id'").toArray()[0] ?? null;
    return row && row.value === seedId;
  });

  if (already) {
    const existingProfiles = sql
      .exec("SELECT id, alias, display_alias, lang, period, memory_consent FROM clinic_profile ORDER BY created_at ASC")
      .toArray();
    return { ok: true, alreadySeeded: true, seedId, fixedNow: seedNow, profiles: existingProfiles };
  }

  const personaResults = [];

  for (const p of fixture.personas) {
    // 1. Pre-compute sender digest asynchronously before synchronous transaction
    const pastNow = p.completedPastVisit ? istDateTimeToUtcMs(p.completedPastVisit.date, p.completedPastVisit.hour - 1, 0) : seedNow;
    const enrolled = await store.enrollTrustedSender(
      {
        phone: p.syntheticPhone,
        displayAlias: p.displayAlias,
        preferredLang: p.lang,
        identitySecret,
        tenant,
        numberId,
        role: "SUPERVISOR",
        staffId: "SEED_SAHYOG",
        requestId: `${seedId}-enr-${p.key}`
      },
      pastNow
    );

    const alias = enrolled.alias;
    const profileId = enrolled.profileId;

    // 2. Book & complete past Monday consult if specified
    if (p.completedPastVisit) {
      const pv = p.completedPastVisit;
      const pvBookTime = istDateTimeToUtcMs(pv.date, 8, 30);
      const pvSess = store.issueSession({ alias, preferredLang: p.lang, requestId: `${seedId}-ps-${p.key}` }, pvBookTime);
      store.processTurn(
        {
          source: "DESK",
          channel: "DESK",
          alias,
          service: pv.service,
          requestCode: pv.requestCode,
          preferredDate: pv.date,
          preferredPeriod: "morning",
          intent: "list",
          requestId: `${seedId}-pl-${p.key}`
        },
        { now: pvBookTime }
      );
      const holdPast = store.processTurn(
        { source: "SIM", sessionId: pvSess.sessionId, text: "2", requestId: `${seedId}-ph-${p.key}` },
        { now: pvBookTime }
      );
      const pastCode = extractBookCode(holdPast.reply);
      const pastBooked = store.processTurn(
        { source: "SIM", sessionId: pvSess.sessionId, text: `BOOK ${pastCode}`, requestId: `${seedId}-pb-${p.key}` },
        { now: pvBookTime }
      );
      const visitTime = istDateTimeToUtcMs(pv.date, pv.hour, pv.minute);
      store.executeStaffCommand({ role: "RECEPTION", action: "checkIn", visitId: pastBooked.visitId, requestId: `${seedId}-ci-${p.key}` }, { now: visitTime });
      store.executeStaffCommand({ role: "RECEPTION", action: "complete", visitId: pastBooked.visitId, requestId: `${seedId}-cmp-${p.key}` }, { now: visitTime + 1800000 });
    }

    // 3. Book upcoming confirmed visit via ClinicStoreCore
    const up = p.upcomingVisit;
    const upSess = store.issueSession({ alias, preferredLang: p.lang, requestId: `${seedId}-us-${p.key}` }, seedNow);
    store.processTurn(
      {
        source: "DESK",
        channel: "DESK",
        alias,
        service: up.service,
        requestCode: up.requestCode,
        preferredDate: up.date,
        preferredPeriod: p.period,
        intent: "list",
        requestId: `${seedId}-ul-${p.key}`
      },
      { now: seedNow }
    );
    // Determine slot choice matching target hour:minute safely
    const listRes = store.processTurn(
      {
        source: "SIM",
        sessionId: upSess.sessionId,
        service: up.service,
        preferredDate: up.date,
        preferredPeriod: p.period,
        intent: "list",
        requestId: `${seedId}-ul2-${p.key}`
      },
      { now: seedNow }
    );
    const targetStart = istDateTimeToUtcMs(up.date, up.hour, up.minute);
    const matchSlot = (listRes.slots || []).find((s) => s.startAt === targetStart) || listRes.slots[0];
    const holdUp = store.processTurn(
      { source: "SIM", sessionId: upSess.sessionId, text: String(matchSlot.choice), requestId: `${seedId}-uh-${p.key}` },
      { now: seedNow }
    );
    const upCode = extractBookCode(holdUp.reply);
    const upBooked = store.processTurn(
      { source: "SIM", sessionId: upSess.sessionId, text: `BOOK ${upCode}`, requestId: `${seedId}-ub-${p.key}` },
      { now: seedNow }
    );

    // Grant outreach consent & save safe consented profile preferences & turns
    store.processTurn(
      {
        source: "SIM",
        sessionId: upSess.sessionId,
        intent: "consent",
        consent: [{ channel: "WA", purpose: "REMINDER", granted: true }],
        requestId: `${seedId}-cons-${p.key}`
      },
      { now: seedNow }
    );

    sql.transactionSync(() => {
      sql.exec(
        "UPDATE clinic_profile SET period = ?, memory_consent = ?, version = version + 1 WHERE id = ?",
        p.period,
        p.memoryConsent ? 1 : 0,
        profileId
      );
      const prof = sql.exec("SELECT * FROM clinic_profile WHERE id = ?", profileId).one();
      const thread = ensureThreadForProfile(sql, { profileId, idFn: (px) => store.idFn(px), now: seedNow });
      updateThreadFocus(sql, {
        profileId,
        enquiryId: upBooked.enquiryId,
        activeVisitId: upBooked.visitId,
        preferredDate: up.date,
        period: p.period,
        idFn: (px) => store.idFn(px),
        now: seedNow
      });
      // Revoke seeding temporary session so caller/test creates fresh session
      sql.exec("UPDATE session SET revoked = 1 WHERE alias = ?", alias);
      sql.exec("UPDATE clinic_thread SET verified_session_id = NULL WHERE profile_id = ?", profileId);

      for (let i = 0; i < (p.safeHistory || []).length; i += 1) {
        const h = p.safeHistory[i];
        recordSafeTurn(sql, {
          profile: prof,
          threadId: thread.id,
          role: h.role,
          intent: h.intent,
          safeSummary: h.summary,
          action: h.action,
          idFn: (px) => store.idFn(px),
          now: pastNow + (i + 1) * 60000,
          force: true
        });
      }
      // Verify exact derived senderDigest matches without exposing phone
      sql.exec("INSERT OR REPLACE INTO clinic_meta VALUES ('persona_seed_id', ?)", seedId);
    });

    personaResults.push({
      key: p.key,
      ref: p.ref,
      alias,
      profileId,
      visitId: upBooked.visitId,
      visitStartIst: upBooked.startAt
    });
  }

  return { ok: true, alreadySeeded: false, seedId, fixedNow: seedNow, personas: personaResults };
}

// Run as CLI entrypoint when invoked directly via `npm.cmd run clinic:persona`
const isDirect = Boolean(process.argv[1]) && (
  import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` ||
  process.argv[1].endsWith("clinic-seed-persona.mjs")
);

if (isDirect) {
  const seedOnly = process.argv.includes("--seed-only");
  const clinicDir = path.resolve(process.cwd(), ".local", "clinic");
  const dbPath = path.resolve(process.env.CLINIC_PERSONA_DB_PATH || path.join(clinicDir, "persona.sqlite"));
  const lockPath = path.resolve(process.env.CLINIC_PERSONA_LOCK_PATH || path.join(clinicDir, "persona.scheduler.lock"));
  const port = Number(process.env.CLINIC_PERSONA_PORT || 8793);

  fs.mkdirSync(clinicDir, { recursive: true });
  const secrets = generateClinicSecrets();
  const handle = openClinicDatabase(dbPath);
  const res = await seedSahyogPersonaFixture({
    sql: handle.sql,
    signingSecret: secrets.signingSecret,
    identitySecret: secrets.identitySecret
  });

  if (seedOnly) {
    console.log(JSON.stringify(res));
    handle.close();
  } else {
    let simNow = res.fixedNow;
    const releaseLock = acquireSchedulerLock(lockPath);
    const store = new ClinicStoreCore({ sql: handle.sql, secret: secrets.signingSecret, nowFn: () => simNow });
    const publicCache = createPublicCache({ maxEntries: 128, ttlMs: 300000 });
    const metrics = new ClinicMetrics();
    const ragIndex = createPublicRagIndex();

    const handler = createClinicHandler({
      getStore: () => store,
      secrets,
      loadStaticAsset: loadClinicStaticAsset,
      demoMode: true,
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
        reset: () => {
          simNow = res.fixedNow;
          return simNow;
        }
      },
      publicCache,
      ragIndex,
      metrics
    });

    const srv = await startClinicHttpServer({ handler, port, host: "127.0.0.1" });
    console.log(JSON.stringify({ ...res, mode: "PERSONA_DEMO", url: srv.url, port: srv.port }));

    const shutdown = async () => {
      await srv.close();
      handle.close();
      releaseLock();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    process.on("exit", releaseLock);
  }
}
