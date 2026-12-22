import { formatClinicIST, formatTimeOnlyIST, istDateTimeToUtcMs, renderClinicCopy, toIstDateStr } from "./copy.mjs";
import { expireOldHolds } from "./calendar.mjs";
import { purgeExpiredMemory } from "./memory.mjs";
import { enqueueIntegrationJob } from "./integrations/dispatcher.mjs";

const MIN_MS = 60000;
const HOUR_MS = 3600000;
const DAY_MS = 86400000;

export const OUTREACH_TASK_KINDS = new Set(["DAY_BEFORE", "NO_SHOW_REBOOK", "REPORT_READY", "RETEST"]);

const TASK_PURPOSE_MAP = {
  DAY_BEFORE: "REMINDER",
  NO_SHOW_REBOOK: "REBOOK",
  REPORT_READY: "REPORT",
  RETEST: "RETEST"
};

/**
 * Compute DAY_BEFORE due_at (17:00 IST previous calendar day, or immediate if booked later on previous day)
 * and expires_at (midnight IST before visit day). Returns null for same-day bookings.
 */
export function computeDayBeforeSchedule(visitStartAt, now) {
  const visitDate = toIstDateStr(visitStartAt);
  const todayDate = toIstDateStr(now);
  if (visitDate <= todayDate) {
    return null; // Same-day bookings skip DAY_BEFORE
  }

  const prevDate = toIstDateStr(visitStartAt - DAY_MS);
  const target1700 = istDateTimeToUtcMs(prevDate, 17, 0);
  const expiresAt = istDateTimeToUtcMs(visitDate, 0, 0);

  if (now >= expiresAt) return null;
  const dueAt = now >= target1700 ? now : target1700;
  return { dueAt, expiresAt };
}

/**
 * Insert a durable clinic task idempotently inside an active transaction.
 */
export function insertTaskIdempotent(sql, {
  visitId = null,
  enquiryId = null,
  alias = null,
  kind,
  milestone,
  dueAt,
  expiresAt = null,
  state = "SCHEDULED",
  reason = "",
  draft = "",
  now
}) {
  const subject = visitId || enquiryId || alias || "CLINIC";
  const id = `${subject}|${kind}|${milestone}`;
  sql.exec(
    `INSERT OR IGNORE INTO task (
      id, visit_id, enquiry_id, alias, kind, milestone, due_at, expires_at,
      state, reason, draft, assigned_operator, claimed_at, disposition, replacement_visit_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
    id,
    visitId,
    enquiryId,
    alias,
    kind,
    milestone,
    dueAt,
    expiresAt,
    state,
    reason,
    draft,
    now
  );
  return sql.exec("SELECT * FROM task WHERE id = ?", id).one();
}

/**
 * Check permission for (alias, channel, purpose) at `now`.
 */
export function checkClinicPermission(sql, alias, channel, purpose, now) {
  if (!alias) return { ok: false, reason: "UNKNOWN_ALIAS" };
  const row = sql
    .exec(
      "SELECT * FROM permission WHERE alias = ? AND channel = ? AND purpose = ?",
      alias,
      channel,
      purpose
    )
    .toArray()[0] ?? null;

  if (!row) return { ok: false, reason: "NO_PERMISSION" };
  if (row.revoked_at !== null || row.granted !== 1) return { ok: false, reason: "PERMISSION_REVOKED" };
  if (row.expires <= now) return { ok: false, reason: "PERMISSION_EXPIRED" };
  return { ok: true, reason: null };
}

/**
 * Re-evaluate whether a task is still relevant, un-expired, and permitted at claim/reveal/tick time.
 */
export function evaluateTaskGate(sql, task, now) {
  if (task.expires_at !== null && now >= task.expires_at) {
    return { nextState: "EXPIRED", reason: "TASK_EXPIRED" };
  }

  const enq = task.enquiry_id
    ? sql.exec("SELECT * FROM enquiry WHERE id = ?", task.enquiry_id).toArray()[0] ?? null
    : null;
  const visit = task.visit_id
    ? sql.exec("SELECT * FROM visit WHERE id = ?", task.visit_id).toArray()[0] ?? null
    : null;

  if (enq && enq.status === "WITHDRAWN") {
    return { nextState: "SUPERSEDED", reason: "ENQUIRY_WITHDRAWN" };
  }

  if (task.kind === "DAY_BEFORE") {
    if (!visit || visit.status !== "BOOKED") {
      return { nextState: "SUPERSEDED", reason: `VISIT_${visit?.status || "MISSING"}` };
    }
    const visitMidnight = istDateTimeToUtcMs(toIstDateStr(visit.start_at), 0, 0);
    if (now >= visitMidnight) {
      return { nextState: "EXPIRED", reason: "VISIT_DAY_REACHED" };
    }
  } else if (task.kind === "NO_SHOW_REBOOK") {
    if (!visit || visit.status !== "NO_SHOW") {
      return { nextState: "SUPERSEDED", reason: "ATTENDANCE_CORRECTED" };
    }
    if (enq) {
      const newerVisit = sql
        .exec("SELECT id FROM visit WHERE enquiry_id = ? AND replaces_visit_id = ? AND status IN ('BOOKED','CHECKED_IN','COMPLETED') LIMIT 1", enq.id, visit.id)
        .toArray();
      if (newerVisit.length > 0) {
        return { nextState: "SUPERSEDED", reason: "REBOOKED" };
      }
    }
  } else if (task.kind === "REPORT_READY") {
    if (!visit || visit.status !== "COMPLETED") {
      return { nextState: "SUPERSEDED", reason: "VISIT_NOT_COMPLETED" };
    }
    const resEv = sql.exec("SELECT * FROM result_event WHERE visit_id = ?", visit.id).toArray()[0] ?? null;
    if (!resEv || resEv.withdrawn_at !== null) {
      return { nextState: "SUPERSEDED", reason: "REPORT_WITHDRAWN" };
    }
  } else if (task.kind === "RETEST") {
    const rec = sql
      .exec("SELECT * FROM recall WHERE visit_id = ? ORDER BY created DESC, rowid DESC LIMIT 1", task.visit_id)
      .toArray()[0] ?? null;
    if (!rec || rec.revoked_at !== null || rec.linked_enquiry_id !== null) {
      return { nextState: "SUPERSEDED", reason: rec?.linked_enquiry_id ? "RETEST_ACCEPTED" : "RECALL_REVOKED" };
    }
  } else if (task.kind === "ATTENDANCE_REVIEW") {
    if (!visit || visit.status !== "BOOKED") {
      return { nextState: "SUPERSEDED", reason: "ATTENDANCE_RECORDED" };
    }
  } else if (task.kind === "UNBOOKED_REVIEW") {
    if (!enq || enq.status === "SCHEDULED" || enq.status === "COMPLETE" || enq.status === "WITHDRAWN") {
      return { nextState: "SUPERSEDED", reason: "ENQUIRY_UPDATED" };
    }
  }

  // Outreach tasks check alias permission and HUMAN lock; internal staff review tasks stay DUE
  const purpose = TASK_PURPOSE_MAP[task.kind];
  if (purpose) {
    if (enq && enq.owner === "HUMAN") {
      return { nextState: "HELD", reason: "HUMAN_OWNED" };
    }
    const perm = checkClinicPermission(sql, task.alias || enq?.alias, "WA", purpose, now);
    if (!perm.ok) {
      return { nextState: "HELD", reason: perm.reason };
    }
  }

  return { nextState: "DUE", reason: "READY" };
}

/**
 * Process all due clinic tasks in batches of 50 ordered by due_at and ID.
 * Never performs external network calls.
 */
export function tickClinicTasks(sql, now, { metrics = null, demoAccelerated = false } = {}) {
  expireOldHolds(sql, now);
  try {
    purgeExpiredMemory(sql, now);
    if (metrics) metrics.purgeOldMetrics(sql, now);
  } catch {
    // Keep tick resilient during pre-v2 tests
  }

  let transitionedToDue = 0;
  let held = 0;
  let expired = 0;
  let reviewed = 0;
  let superseded = 0;
  let batches = 0;

  // 1. Surface unbooked OPEN/NEEDS_REVIEW enquiries after 30 minutes for staff review (no auto-message)
  const unbooked = sql
    .exec(
      `SELECT e.* FROM enquiry e
       WHERE e.status IN ('OPEN', 'NEEDS_REVIEW')
         AND e.created + ? <= ?
         AND NOT EXISTS (
           SELECT 1 FROM visit v WHERE v.enquiry_id = e.id AND v.status IN ('HELD','BOOKED','CHECKED_IN','COMPLETED')
         )`,
      30 * MIN_MS,
      now
    )
    .toArray();
  for (const e of unbooked) {
    insertTaskIdempotent(sql, {
      visitId: null,
      enquiryId: e.id,
      alias: e.alias,
      kind: "UNBOOKED_REVIEW",
      milestone: "30m",
      dueAt: e.created + 30 * MIN_MS,
      state: "DUE",
      reason: "UNBOOKED_30M",
      draft: "Unbooked enquiry >30m old; reception review required.",
      now
    });
  }

  // 2. Surface BOOKED visits at start + 15m for attendance review (never auto-mark NO_SHOW!)
  const missedCheck = sql
    .exec(
      `SELECT v.*, e.alias FROM visit v
       JOIN enquiry e ON e.id = v.enquiry_id
       WHERE v.status = 'BOOKED' AND v.start_at + ? <= ?`,
      15 * MIN_MS,
      now
    )
    .toArray();
  for (const v of missedCheck) {
    insertTaskIdempotent(sql, {
      visitId: v.id,
      enquiryId: v.enquiry_id,
      alias: v.alias,
      kind: "ATTENDANCE_REVIEW",
      milestone: "15m",
      dueAt: v.start_at + 15 * MIN_MS,
      state: "DUE",
      reason: "CHECK_REGISTER",
      draft: "Visit past start + 15m without check-in; verify physical register before marking NO_SHOW.",
      now
    });
  }

  // 3. Move idle CLAIMED tasks (>= 10 minutes) to REVIEW
  const idleClaims = sql
    .exec(
      "SELECT id FROM task WHERE state = 'CLAIMED' AND claimed_at IS NOT NULL AND ? - claimed_at >= ?",
      now,
      10 * MIN_MS
    )
    .toArray();
  for (const row of idleClaims) {
    sql.exec(
      "UPDATE task SET state = 'REVIEW', reason = 'CLAIM_IDLE_10M', updated_at = ? WHERE id = ?",
      now,
      row.id
    );
    reviewed += 1;
  }

  // 4. Escalate unacknowledged REPORT_READY tasks after 48 hours
  const unackReports = sql
    .exec(
      `SELECT t.id FROM task t
       JOIN result_event r ON r.visit_id = t.visit_id
       WHERE t.kind = 'REPORT_READY'
         AND t.state IN ('DUE', 'HELD', 'SCHEDULED')
         AND r.withdrawn_at IS NULL
         AND r.ready_at + ? <= ?`,
      48 * HOUR_MS,
      now
    )
    .toArray();
  for (const row of unackReports) {
    sql.exec(
      "UPDATE task SET state = 'REVIEW', reason = 'UNACKNOWLEDGED_48H', updated_at = ? WHERE id = ?",
      now,
      row.id
    );
    reviewed += 1;
  }

  // 5. Expire DUE/HELD tasks that passed expires_at
  const expTasks = sql
    .exec(
      "SELECT id FROM task WHERE state IN ('SCHEDULED','DUE','HELD') AND expires_at IS NOT NULL AND ? >= expires_at",
      now
    )
    .toArray();
  for (const row of expTasks) {
    sql.exec("UPDATE task SET state = 'EXPIRED', reason = 'TASK_EXPIRED', updated_at = ? WHERE id = ?", now, row.id);
    expired += 1;
  }

  // 6. Re-evaluate HELD tasks held only for NO_PERMISSION (in case permission was later granted)
  const heldPerms = sql
    .exec(
      "SELECT * FROM task WHERE state = 'HELD' AND reason = 'NO_PERMISSION' AND due_at <= ? ORDER BY due_at ASC, id ASC LIMIT 50",
      now
    )
    .toArray();
  for (const t of heldPerms) {
    const gate = evaluateTaskGate(sql, t, now);
    if (gate.nextState !== "HELD") {
      sql.exec(
        "UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?",
        gate.nextState,
        gate.reason,
        now,
        t.id
      );
      if (gate.nextState === "DUE") transitionedToDue += 1;
      else if (gate.nextState === "EXPIRED") expired += 1;
      else if (gate.nextState === "SUPERSEDED") superseded += 1;
    }
  }

  // 7. Drain due SCHEDULED tasks in batches of 50 ordered by due_at ASC, id ASC
  while (true) {
    const batch = sql
      .exec(
        "SELECT * FROM task WHERE state = 'SCHEDULED' AND due_at <= ? ORDER BY due_at ASC, id ASC LIMIT 50",
        now
      )
      .toArray();
    if (batch.length === 0) break;
    batches += 1;

    for (const t of batch) {
      const gate = evaluateTaskGate(sql, t, now);
      sql.exec(
        "UPDATE task SET state = ?, reason = ?, updated_at = ? WHERE id = ?",
        gate.nextState,
        gate.reason,
        now,
        t.id
      );
      if (gate.nextState === "DUE") transitionedToDue += 1;
      else if (gate.nextState === "HELD") held += 1;
      else if (gate.nextState === "EXPIRED") expired += 1;
      else if (gate.nextState === "SUPERSEDED") superseded += 1;
    }

    if (batch.length < 50) break;
  }

  // 8. Re-check pending/held FOLLOWUP_SEND integration jobs against HUMAN lock, withdrawal, and consent (zero network calls)
  try {
    const fJobs = sql
      .exec("SELECT * FROM integration_job WHERE kind = 'FOLLOWUP_SEND' AND status IN ('PENDING','RETRY') AND due_at <= ? ORDER BY due_at ASC, id ASC LIMIT 50", now)
      .toArray();
    for (const fj of fJobs) {
      let payload = {};
      try { payload = JSON.parse(fj.payload_json || "{}"); } catch { payload = {}; }
      const visit = payload.visitId ? sql.exec("SELECT * FROM visit WHERE id = ?", payload.visitId).toArray()[0] ?? null : null;
      const enq = visit ? sql.exec("SELECT * FROM enquiry WHERE id = ?", visit.enquiry_id).toArray()[0] ?? null : null;
      if (!visit || visit.status !== "BOOKED" || !enq || enq.status === "WITHDRAWN") {
        sql.exec("UPDATE integration_job SET status = 'SUPERSEDED', reason = 'VISIT_CHANGED', updated_at = ? WHERE id = ?", now, fj.id);
        superseded += 1;
      } else if (enq.owner === "HUMAN") {
        sql.exec("UPDATE integration_job SET status = 'HELD', reason = 'HUMAN_OWNED', updated_at = ? WHERE id = ?", now, fj.id);
        held += 1;
      } else {
        const perm = checkClinicPermission(sql, enq.alias, "WA", "REMINDER", now);
        if (!perm.ok) {
          sql.exec("UPDATE integration_job SET status = 'HELD', reason = ?, updated_at = ? WHERE id = ?", perm.reason, now, fj.id);
          held += 1;
        }
      }
    }
  } catch {
    // Keep tick resilient on pre-v3 DBs
  }

  sql.exec("INSERT OR REPLACE INTO clinic_meta VALUES ('last_tick', ?)", String(now));
  return { batches, transitionedToDue, held, expired, reviewed, superseded };
}

/**
 * Enqueue a distinct consented DEMO_REMINDER due 2 minutes after confirmation for judging when DEMO_ACCELERATED is enabled.
 * Uses integration_job (FOLLOWUP_SEND) with zero ALTER TABLE risk and preserves DAY_BEFORE on normal schedules.
 */
export function scheduleDemoReminderJob(sql, { visit, enquiry, profile, contactVersion = 1, now, demoAccelerated = false, idFn }) {
  if (!demoAccelerated || !visit || !enquiry || !profile) return null;
  const visitIst = formatClinicIST(visit.start_at);
  return enqueueIntegrationJob(sql, {
    kind: "FOLLOWUP_SEND",
    subjectId: visit.id,
    eventVersion: visit.version || 1,
    dueAt: now + 2 * MIN_MS,
    correlationId: `DEMO_REMINDER:${visit.id}:v${visit.version || 1}`,
    payload: {
      milestone: "DEMO_REMINDER",
      isDemo: true,
      visitId: visit.id,
      expectedVisitVersion: visit.version || 1,
      enquiryId: enquiry.id,
      profileId: profile.id,
      ri_ref: enquiry.request_code || enquiry.id,
      ri_service: enquiry.service || "CONSULT",
      ri_visit_ist: visitIst,
      contactVersion
    },
    idFn,
    now
  });
}

/**
 * Helper to create a DAY_BEFORE task for a newly booked/moved visit if not same-day.
 */
export function scheduleDayBeforeTask(sql, { visit, enquiry, now }) {
  const sched = computeDayBeforeSchedule(visit.start_at, now);
  if (!sched) return null;
  const draft = renderClinicCopy(enquiry.preferred_lang || "en", "dayBeforeDraft", {
    time: formatTimeOnlyIST(visit.start_at)
  });
  return insertTaskIdempotent(sql, {
    visitId: visit.id,
    enquiryId: enquiry.id,
    alias: enquiry.alias,
    kind: "DAY_BEFORE",
    milestone: `visit-${visit.id}`,
    dueAt: sched.dueAt,
    expiresAt: sched.expiresAt,
    state: "SCHEDULED",
    reason: "PENDING_SCHEDULE",
    draft,
    now
  });
}
