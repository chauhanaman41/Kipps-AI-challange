import { formatClinicIST } from "../copy.mjs";
import { deriveSenderDigest, normalizeVerifiedPhoneE164, sha256HexAsync } from "../identity.mjs";
import { checkClinicPermission } from "../tasks.mjs";
import { resolveMonotonicDeliveryState } from "./campaign.mjs";

const LEASE_MS = 60000;
const RETRY_DELAYS_MS = [60000, 5 * 60000, 15 * 60000];
const MIN_SERVICE_WINDOW_MS = 15 * 60000;

/**
 * Enqueue a durable integration_job inside an active SQLite transaction.
 * Unique by (kind, subject_id, event_version) so replays never duplicate work.
 */
export function enqueueIntegrationJob(sql, {
  kind,
  subjectId,
  eventVersion,
  dueAt,
  payload = {},
  correlationId = null,
  idFn,
  now
}) {
  const cleanKind = String(kind);
  const cleanSubject = String(subjectId);
  const cleanVer = Number(eventVersion) || 1;
  const existing = sql
    .exec(
      "SELECT * FROM integration_job WHERE kind = ? AND subject_id = ? AND event_version = ?",
      cleanKind,
      cleanSubject,
      cleanVer
    )
    .toArray()[0] ?? null;
  if (existing) return existing;

  const jobId = idFn ? idFn("IJ") : `IJ-${globalThis.crypto.randomUUID().replace(/-/g, "").toUpperCase()}`;
  const corr = correlationId || `${cleanKind}:${cleanSubject}:v${cleanVer}`;
  sql.exec(
    `INSERT OR IGNORE INTO integration_job (
       id, kind, subject_id, event_version, due_at, status, attempts, lease_until,
       correlation_id, reason, payload_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'PENDING', 0, NULL, ?, '', ?, ?, ?)`,
    jobId,
    cleanKind,
    cleanSubject,
    cleanVer,
    dueAt,
    corr,
    JSON.stringify(payload),
    now,
    now
  );
  return sql
    .exec("SELECT * FROM integration_job WHERE kind = ? AND subject_id = ? AND event_version = ?", cleanKind, cleanSubject, cleanVer)
    .one();
}

/**
 * Atomically claim due integration jobs with a 60-second lease so concurrent drains cannot double-dispatch.
 */
export function claimIntegrationJobs(sql, now, { limit = 10 } = {}) {
  return sql.transactionSync(() => {
    // Move expired leased FOLLOWUP_SEND jobs to UNKNOWN (never auto-resend uncertain outbound!)
    sql.exec(
      `UPDATE integration_job SET status = 'UNKNOWN', reason = 'LEASE_EXPIRED_AFTER_CLAIM', lease_until = NULL, updated_at = ?
       WHERE status = 'CLAIMED' AND lease_until IS NOT NULL AND lease_until <= ? AND kind = 'FOLLOWUP_SEND'`,
      now,
      now
    );
    // Safe read/upsert CONTACT_SYNC jobs whose lease expired return to PENDING
    sql.exec(
      `UPDATE integration_job SET status = 'PENDING', reason = 'LEASE_EXPIRED_RETRY', lease_until = NULL, updated_at = ?
       WHERE status = 'CLAIMED' AND lease_until IS NOT NULL AND lease_until <= ? AND kind = 'CONTACT_SYNC'`,
      now,
      now
    );

    const rows = sql
      .exec(
        `SELECT * FROM integration_job
         WHERE status IN ('PENDING', 'RETRY') AND due_at <= ?
         ORDER BY event_version ASC, due_at ASC, id ASC
         LIMIT ?`,
        now,
        limit
      )
      .toArray();

    const claimed = [];
    for (const row of rows) {
      sql.exec(
        `UPDATE integration_job SET status = 'CLAIMED', attempts = attempts + 1, lease_until = ?, updated_at = ?
         WHERE id = ? AND status IN ('PENDING', 'RETRY')`,
        now + LEASE_MS,
        now,
        row.id
      );
      const fresh = sql.exec("SELECT * FROM integration_job WHERE id = ?", row.id).toArray()[0] ?? null;
      if (fresh && fresh.status === "CLAIMED") claimed.push(fresh);
    }
    return claimed;
  });
}

function nextRetryDue(attempts, now, retryAfterMs = null) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) return now + retryAfterMs;
  const idx = Math.min(RETRY_DELAYS_MS.length - 1, Math.max(0, attempts - 1));
  return now + RETRY_DELAYS_MS[idx];
}

/**
 * Drain claimed CONTACT_SYNC and FOLLOWUP_SEND jobs strictly OUTSIDE SQLite transactions during network I/O.
 */
export async function drainIntegrationJobs(sql, {
  config,
  provider,
  recipientPhone = "",
  identitySecret = "",
  tenant = "sahyog-demo",
  numberId = "wa-num-1",
  runId = "default-run",
  now = Date.now(),
  simulated = true
} = {}) {
  const claimed = claimIntegrationJobs(sql, now, { limit: 10 });
  const results = [];

  for (const job of claimed) {
    let payload = {};
    try {
      payload = JSON.parse(job.payload_json || "{}");
    } catch {
      payload = {};
    }

    if (job.kind === "CONTACT_SYNC") {
      if (!config.contactSyncEnabled && !simulated) {
        sql.transactionSync(() => {
          sql.exec(
            "UPDATE integration_job SET status = 'HELD', reason = 'CONTACT_SYNC_DISABLED', lease_until = NULL, updated_at = ? WHERE id = ?",
            now,
            job.id
          );
        });
        results.push({ jobId: job.id, kind: job.kind, status: "HELD", reason: "CONTACT_SYNC_DISABLED" });
        continue;
      }

      // Enforce monotonic version order against contact_link
      const linkRow = sql.transactionSync(() =>
        sql
          .exec("SELECT * FROM contact_link WHERE tenant = ? AND profile_id = ?", tenant, job.subject_id)
          .toArray()[0] ?? null
      );
      if (linkRow && job.event_version < linkRow.last_version) {
        sql.transactionSync(() => {
          sql.exec(
            "UPDATE integration_job SET status = 'SUPERSEDED', reason = 'OLDER_VERSION', lease_until = NULL, updated_at = ? WHERE id = ?",
            now,
            job.id
          );
        });
        results.push({ jobId: job.id, kind: job.kind, status: "SUPERSEDED" });
        continue;
      }

      // Resolve recipient only from server-configured test recipient whose keyed digest matches verified profile
      const profile = sql.transactionSync(() =>
        sql.exec("SELECT * FROM clinic_profile WHERE id = ?", job.subject_id).toArray()[0] ?? null
      );
      const normalizedRecipient = normalizeVerifiedPhoneE164(recipientPhone);
      let phoneAuthorized = false;
      if (profile && normalizedRecipient && identitySecret.length >= 32 && profile.sender_digest) {
        const expectedDigest = await deriveSenderDigest({
          identitySecret,
          keyVersion: profile.key_version || 1,
          tenant,
          numberId,
          senderE164: normalizedRecipient
        });
        phoneAuthorized = expectedDigest === profile.sender_digest;
      }
      if (!profile || !normalizedRecipient || !phoneAuthorized) {
        sql.transactionSync(() => {
          sql.exec(
            "UPDATE integration_job SET status = 'HELD', reason = 'UNVERIFIED_TEST_RECIPIENT', lease_until = NULL, updated_at = ? WHERE id = ?",
            now,
            job.id
          );
        });
        results.push({ jobId: job.id, kind: job.kind, status: "HELD", reason: "UNVERIFIED_TEST_RECIPIENT" });
        continue;
      }

      // Execute external Contacts API outside SQLite transaction
      const syncRes = await provider.contacts.upsertAndVerifyContact({
        phoneE164: normalizedRecipient,
        projection: {
          ref: payload.ri_ref || profile.alias.slice(0, 12),
          service: payload.ri_service || "",
          stage: payload.ri_stage || "ENQUIRED",
          visitIst: payload.ri_visit_ist || "",
          followup: payload.ri_followup || "NONE"
        },
        existingProviderId: linkRow?.provider_id || null
      });

      sql.transactionSync(() => {
        if (syncRes.ok) {
          sql.exec(
            `INSERT INTO contact_link (profile_id, tenant, provider_id, last_version, verified_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(tenant, profile_id) DO UPDATE SET
               provider_id = excluded.provider_id,
               last_version = MAX(contact_link.last_version, excluded.last_version),
               verified_at = excluded.verified_at,
               updated_at = excluded.updated_at`,
            profile.id,
            tenant,
            syncRes.providerId,
            job.event_version,
            now,
            now
          );
          sql.exec(
            "UPDATE integration_job SET status = 'DONE', reason = ?, lease_until = NULL, updated_at = ? WHERE id = ?",
            syncRes.action || "SYNCED",
            now,
            job.id
          );
        } else if (syncRes.uncertain) {
          sql.exec(
            "UPDATE integration_job SET status = 'UNKNOWN', reason = ?, lease_until = NULL, updated_at = ? WHERE id = ?",
            syncRes.reason || "UNCERTAIN_WRITE",
            now,
            job.id
          );
        } else if (syncRes.permanent || job.attempts >= 3) {
          sql.exec(
            "UPDATE integration_job SET status = 'REVIEW', reason = ?, lease_until = NULL, updated_at = ? WHERE id = ?",
            syncRes.reason || "SYNC_FAILED",
            now,
            job.id
          );
        } else {
          sql.exec(
            "UPDATE integration_job SET status = 'RETRY', due_at = ?, reason = ?, lease_until = NULL, updated_at = ? WHERE id = ?",
            nextRetryDue(job.attempts, now, syncRes.retryAfterMs),
            syncRes.reason || "TRANSIENT_ERROR",
            now,
            job.id
          );
        }
      });

      results.push({
        jobId: job.id,
        kind: job.kind,
        status: syncRes.ok ? "DONE" : syncRes.uncertain ? "UNKNOWN" : syncRes.permanent || job.attempts >= 3 ? "REVIEW" : "RETRY",
        reason: syncRes.reason || syncRes.action || ""
      });
      continue;
    }

    if (job.kind === "FOLLOWUP_SEND") {
      // Pre-dispatch safety & zero-cash gate re-read immediately before dispatch!
      const gate = await evaluateFollowupDispatchGate(sql, {
        job,
        payload,
        config,
        provider,
        recipientPhone,
        identitySecret,
        tenant,
        numberId,
        runId,
        now,
        simulated
      });

      if (!gate.ok) {
        sql.transactionSync(() => {
          sql.exec(
            "UPDATE integration_job SET status = 'HELD', reason = ?, lease_until = NULL, updated_at = ? WHERE id = ?",
            gate.reason,
            now,
            job.id
          );
          // Keep visible local draft / task record with hold reason
          if (payload.taskId) {
            sql.exec(
              "UPDATE task SET state = 'HELD', reason = ?, updated_at = ? WHERE id = ? AND state IN ('SCHEDULED','DUE')",
              gate.reason,
              now,
              payload.taskId
            );
          }
        });
        results.push({ jobId: job.id, kind: job.kind, status: "HELD", reason: gate.reason });
        continue;
      }

      // Atomically reserve 1 send allowance before calling external network
      const reserved = sql.transactionSync(() => {
        sql.exec(
          `INSERT OR IGNORE INTO send_allowance (run_id, sends_used, max_sends, updated_at)
           VALUES (?, 0, ?, ?)`,
          runId,
          config.maxLiveSends,
          now
        );
        const row = sql.exec("SELECT * FROM send_allowance WHERE run_id = ?", runId).one();
        if (row.sends_used >= row.max_sends) return false;
        sql.exec(
          "UPDATE send_allowance SET sends_used = sends_used + 1, updated_at = ? WHERE run_id = ?",
          now,
          runId
        );
        return true;
      });

      if (!reserved) {
        sql.transactionSync(() => {
          sql.exec(
            "UPDATE integration_job SET status = 'HELD', reason = 'MAX_LIVE_SENDS_EXHAUSTED', lease_until = NULL, updated_at = ? WHERE id = ?",
            now,
            job.id
          );
        });
        results.push({ jobId: job.id, kind: job.kind, status: "HELD", reason: "MAX_LIVE_SENDS_EXHAUSTED" });
        continue;
      }

      // Execute external campaign trigger OUTSIDE SQLite transaction
      let sendRes;
      try {
        sendRes = await provider.campaign.triggerReminder({
          phoneE164: gate.phoneE164,
          ref: payload.ri_ref || "DEMO-REF",
          visitIst: payload.ri_visit_ist || "",
          templateId: config.templateId || "sahyog_demo_reminder",
          templateLang: config.templateLang || "en",
          correlationId: job.correlation_id
        });
      } catch {
        // Crash after dispatch -> UNKNOWN pending manual/API reconciliation, NEVER blind retry!
        sendRes = { ok: false, uncertain: true, state: "UNKNOWN", reason: "CRASH_AFTER_DISPATCH" };
      }

      const evDigest = await sha256HexAsync(`${job.id}|${sendRes.state || "UNKNOWN"}|${sendRes.providerRef || job.correlation_id}`);
      sql.transactionSync(() => {
        const finalStatus = sendRes.ok ? "DONE" : sendRes.uncertain ? "UNKNOWN" : "REVIEW";
        sql.exec(
          "UPDATE integration_job SET status = ?, reason = ?, lease_until = NULL, updated_at = ? WHERE id = ?",
          finalStatus,
          sendRes.reason || sendRes.state || "ACCEPTED",
          now,
          job.id
        );
        sql.exec(
          `INSERT OR IGNORE INTO delivery_event (id, job_id, provider_event_digest, state, occurred_at)
           VALUES (?, ?, ?, ?, ?)`,
          `DE-${evDigest.slice(0, 16).toUpperCase()}`,
          job.id,
          evDigest,
          sendRes.ok ? "ACCEPTED" : (sendRes.state || "UNKNOWN"),
          now
        );
        if (simulated) {
          sql.exec(
            `INSERT INTO demo_inbox (id, job_id, recipient_ref, template_id, lang, body_preview, state, simulated, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            `DI-${job.id}`,
            job.id,
            payload.ri_ref || "DEMO-REF",
            config.templateId || "sahyog_demo_reminder",
            config.templateLang || "en",
            `[SIMULATED] Sahyog demo reminder for ${payload.ri_ref || "DEMO-REF"} at ${payload.ri_visit_ist || ""} IST. Reply CHANGE to reschedule or STOP to opt out.`,
            sendRes.ok ? "ACCEPTED" : (sendRes.state || "UNKNOWN"),
            now
          );
        }
        if (sendRes.ok && payload.profileId && payload.ri_ref) {
          // Queue contact ri_followup update without mutating visit
          enqueueIntegrationJob(sql, {
            kind: "CONTACT_SYNC",
            subjectId: payload.profileId,
            eventVersion: (Number(payload.contactVersion) || 1) + 1,
            dueAt: now,
            payload: {
              ri_ref: payload.ri_ref,
              ri_service: payload.ri_service || "CONSULT",
              ri_stage: "BOOKED",
              ri_visit_ist: payload.ri_visit_ist || "",
              ri_followup: "ACCEPTED"
            },
            now
          });
        }
        if (sendRes.ok && payload.taskId) {
          sql.exec(
            "UPDATE task SET state = 'DONE', disposition = ?, reason = 'DISPATCHED', updated_at = ? WHERE id = ?",
            simulated ? "SENT_SIMULATED" : "DONE",
            now,
            payload.taskId
          );
        }
      });

      results.push({
        jobId: job.id,
        kind: job.kind,
        status: sendRes.ok ? "DONE" : sendRes.uncertain ? "UNKNOWN" : "REVIEW",
        state: sendRes.ok ? "ACCEPTED" : (sendRes.state || "UNKNOWN"),
        reason: sendRes.reason || ""
      });
    }
  }

  return { ok: true, claimedCount: claimed.length, results };
}

async function evaluateFollowupDispatchGate(sql, {
  job,
  payload,
  config,
  provider,
  recipientPhone,
  identitySecret,
  tenant,
  numberId,
  runId,
  now,
  simulated
}) {
  if (!simulated && !config.followupSendEnabled) return { ok: false, reason: "FOLLOWUP_SEND_DISABLED" };
  if (simulated && !config.followupSendRequested) return { ok: false, reason: "FOLLOWUP_SEND_DISABLED" };
  if (config.liveUntilMs > 0 && now >= config.liveUntilMs) return { ok: false, reason: "LIVE_WINDOW_EXPIRED" };
  if (config.maxLiveSends <= 0) return { ok: false, reason: "ZERO_SEND_ALLOWANCE" };

  const mode = sql.transactionSync(() =>
    sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").toArray()[0]?.value || "PAUSED"
  );
  if (mode !== "ACTIVE") return { ok: false, reason: "CLINIC_PAUSED" };

  const normalizedPhone = normalizeVerifiedPhoneE164(recipientPhone);
  if (!normalizedPhone || identitySecret.length < 32) return { ok: false, reason: "RECIPIENT_SECRET_MISSING" };

  const stateCheck = sql.transactionSync(() => {
    const visit = payload.visitId
      ? sql.exec("SELECT * FROM visit WHERE id = ?", payload.visitId).toArray()[0] ?? null
      : null;
    if (!visit || visit.status !== "BOOKED") return { ok: false, reason: `VISIT_${visit?.status || "MISSING"}` };
    if (payload.expectedVisitVersion && visit.version !== Number(payload.expectedVisitVersion)) {
      return { ok: false, reason: "VISIT_VERSION_CHANGED" };
    }
    const enq = sql.exec("SELECT * FROM enquiry WHERE id = ?", visit.enquiry_id).toArray()[0] ?? null;
    if (!enq || enq.status === "WITHDRAWN") return { ok: false, reason: "ENQUIRY_WITHDRAWN" };
    if (enq.owner === "HUMAN") return { ok: false, reason: "HUMAN_OWNED" };

    const profile = payload.profileId
      ? sql.exec("SELECT * FROM clinic_profile WHERE id = ?", payload.profileId).toArray()[0] ?? null
      : null;
    if (!profile || profile.locked === 1 || profile.muted === 1) return { ok: false, reason: "PROFILE_LOCKED_OR_MUTED" };

    const perm = checkClinicPermission(sql, enq.alias, "WA", "REMINDER", now);
    if (!perm.ok) return { ok: false, reason: perm.reason };

    const allowance = sql.exec("SELECT * FROM send_allowance WHERE run_id = ?", runId).toArray()[0] ?? null;
    if (allowance && allowance.sends_used >= allowance.max_sends) {
      return { ok: false, reason: "MAX_LIVE_SENDS_EXHAUSTED" };
    }

    return { ok: true, profile, visitIst: formatClinicIST(visit.start_at) };
  });

  if (!stateCheck.ok) return stateCheck;

  const expectedDigest = await deriveSenderDigest({
    identitySecret,
    keyVersion: stateCheck.profile.key_version || 1,
    tenant,
    numberId,
    senderE164: normalizedPhone
  });
  if (stateCheck.profile.sender_digest !== expectedDigest) {
    return { ok: false, reason: "RECIPIENT_DIGEST_MISMATCH" };
  }

  // Zero-cash entitlement, template quality, campaign readiness, and 24h service window >= 15m remaining
  const ent = provider.campaign?.getEntitlementSnapshot?.() ?? null;
  if (ent) {
    if (!ent.coveredZeroCost) return { ok: false, reason: "ZERO_COST_GATE_CLOSED" };
    if (!Number.isFinite(ent.availableCredits) || ent.availableCredits <= 0) return { ok: false, reason: "CREDITS_EXHAUSTED" };
    if (!ent.campaignReady) return { ok: false, reason: "CAMPAIGN_NOT_READY" };
    if (["RED", "POOR", "UNKNOWN", "FLAGGED"].includes(String(ent.templateQuality || "UNKNOWN").toUpperCase())) {
      return { ok: false, reason: "TEMPLATE_QUALITY_BLOCKED" };
    }
    if (!Number.isFinite(ent.serviceWindowRemainingMs) || ent.serviceWindowRemainingMs < MIN_SERVICE_WINDOW_MS) {
      return { ok: false, reason: "SERVICE_WINDOW_CLOSED" };
    }
  } else if (!simulated) {
    return { ok: false, reason: "ENTITLEMENT_UNVERIFIED" };
  }

  return { ok: true, phoneE164: normalizedPhone };
}

/**
 * Record an authenticated provider delivery event monotonically with deduplication.
 * Updates demo_inbox and queues ri_followup contact projection when stronger state observed.
 */
export async function recordDeliveryEvent(sql, {
  jobId,
  providerEventId,
  state,
  occurredAt = Date.now(),
  now = Date.now()
}) {
  const cleanState = String(state ?? "").trim().toUpperCase();
  if (!["ACCEPTED", "SENT", "DELIVERED", "READ", "FAILED", "UNKNOWN"].includes(cleanState)) {
    return { ok: false, error: "INVALID_DELIVERY_STATE" };
  }
  const eventDigest = await sha256HexAsync(`${jobId}|${providerEventId}|${cleanState}`);

  return sql.transactionSync(() => {
    const job = sql.exec("SELECT * FROM integration_job WHERE id = ?", jobId).toArray()[0] ?? null;
    if (!job) return { ok: false, error: "JOB_NOT_FOUND" };

    const dup = sql
      .exec("SELECT * FROM delivery_event WHERE provider_event_digest = ?", eventDigest)
      .toArray()[0] ?? null;
    if (dup) {
      return { ok: true, duplicate: true, state: dup.state, jobId };
    }

    const existingEvents = sql
      .exec("SELECT state FROM delivery_event WHERE job_id = ?", jobId)
      .toArray();
    let best = "UNKNOWN";
    for (const ev of existingEvents) {
      best = resolveMonotonicDeliveryState(best, ev.state);
    }
    const nextBest = resolveMonotonicDeliveryState(best, cleanState);

    sql.exec(
      `INSERT INTO delivery_event (id, job_id, provider_event_digest, state, occurred_at)
       VALUES (?, ?, ?, ?, ?)`,
      `DE-${eventDigest.slice(0, 16).toUpperCase()}`,
      jobId,
      eventDigest,
      cleanState,
      occurredAt
    );

    sql.exec(
      "UPDATE demo_inbox SET state = ? WHERE job_id = ?",
      nextBest,
      jobId
    );

    let payload = {};
    try {
      payload = JSON.parse(job.payload_json || "{}");
    } catch {
      payload = {};
    }

    if (nextBest !== best && payload.profileId && payload.ri_ref) {
      const link = sql.exec("SELECT last_version FROM contact_link WHERE profile_id = ?", payload.profileId).toArray()[0] ?? null;
      const nextVer = (link?.last_version || Number(payload.contactVersion) || 1) + 1;
      enqueueIntegrationJob(sql, {
        kind: "CONTACT_SYNC",
        subjectId: payload.profileId,
        eventVersion: nextVer,
        dueAt: now,
        payload: {
          ri_ref: payload.ri_ref,
          ri_service: payload.ri_service || "CONSULT",
          ri_stage: "BOOKED",
          ri_visit_ist: payload.ri_visit_ist || "",
          ri_followup: nextBest
        },
        now
      });
    }

    return { ok: true, duplicate: false, previousBest: best, state: nextBest, jobId };
  });
}
