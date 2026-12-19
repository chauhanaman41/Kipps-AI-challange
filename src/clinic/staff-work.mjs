import { istDateTimeToUtcMs, toIstDateStr } from "./copy.mjs";
import { ClinicError } from "./store.mjs";

const MIN_MS = 60000;
const DAY_MS = 86400000;
const IST_OFFSET_MS = 330 * MIN_MS;

export const WORK_CATEGORIES = new Map([
  ["URGENT_REVIEW", { minutes: 0, priority: 1 }],
  ["CLINICAL_REVIEW", { minutes: 15, priority: 1 }],
  ["IDENTITY_REVIEW", { minutes: 15, priority: 1 }],
  ["CONTACT_REQUEST", { minutes: 30, priority: 2 }],
  ["BOOKING_REVIEW", { minutes: 30, priority: 2 }],
  ["GENERAL_REQUEST", { minutes: 60, priority: 3 }]
]);

export const VALID_WORK_OUTCOMES = new Set([
  "RESOLVED_CALL",
  "RESOLVED_INBOX",
  "ASSISTED_AT_DESK",
  "DUPLICATE",
  "NO_ACTION_NEEDED",
  "ESCALATED_SUPERVISOR"
]);

function istDayOfWeek(dateStr) {
  return new Date(istDateTimeToUtcMs(dateStr, 12, 0) + IST_OFFSET_MS).getUTCDay();
}

function nextIstDate(dateStr) {
  return toIstDateStr(istDateTimeToUtcMs(dateStr, 12, 0) + DAY_MS);
}

/**
 * Add `staffMinutes` during Mon–Sat 08:00–17:00 IST shifts, carrying unused minutes across nights & Sundays.
 */
export function addStaffMinutesIst(startMs, staffMinutes) {
  if (!staffMinutes || staffMinutes <= 0) return startMs;
  let remainingMs = staffMinutes * MIN_MS;
  let cursorMs = startMs;
  let dateStr = toIstDateStr(cursorMs);

  for (let guard = 0; guard < 30; guard += 1) {
    if (istDayOfWeek(dateStr) === 0) {
      dateStr = nextIstDate(dateStr);
      cursorMs = istDateTimeToUtcMs(dateStr, 8, 0);
      continue;
    }
    const shiftStart = istDateTimeToUtcMs(dateStr, 8, 0);
    const shiftEnd = istDateTimeToUtcMs(dateStr, 17, 0);
    if (cursorMs < shiftStart) cursorMs = shiftStart;
    if (cursorMs >= shiftEnd) {
      dateStr = nextIstDate(dateStr);
      cursorMs = istDateTimeToUtcMs(dateStr, 8, 0);
      continue;
    }
    const availMs = shiftEnd - cursorMs;
    if (remainingMs <= availMs) {
      return cursorMs + remainingMs;
    }
    remainingMs -= availMs;
    dateStr = nextIstDate(dateStr);
    cursorMs = istDateTimeToUtcMs(dateStr, 8, 0);
  }
  return cursorMs + remainingMs;
}

/**
 * Insert or deduplicate an open/in-progress clinic_work request cleanly without mutating owner.
 * Repeats update updated_at and tighten priority without resetting the original due_at deadline.
 */
export function upsertStaffWork(sql, {
  profileId = null,
  enquiryId = null,
  visitId = null,
  category,
  safeNote,
  topicKey = "general",
  anonReceiptRef = null,
  idFn,
  now
}) {
  const cfg = WORK_CATEGORIES.get(category);
  if (!cfg) {
    throw new ClinicError(400, "INVALID_WORK_CATEGORY", `Unknown work category: ${category}`);
  }
  const subjectKey = profileId || `ANON:${anonReceiptRef || idFn("AN")}`;
  const objectKey = visitId || enquiryId || "NONE";
  const cleanTopic = String(topicKey || "general").toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 40);
  const dedupeKey = `${subjectKey}|${category}|${objectKey}|${cleanTopic}`;

  const existing = sql
    .exec(
      "SELECT * FROM clinic_work WHERE dedupe_key = ? AND state IN ('OPEN','IN_PROGRESS')",
      dedupeKey
    )
    .toArray()[0] ?? null;

  if (existing) {
    const newPriority = Math.min(existing.priority, cfg.priority);
    sql.exec(
      `UPDATE clinic_work SET
         safe_note = ?,
         priority = ?,
         updated_at = ?,
         version = version + 1
       WHERE id = ?`,
      String(safeNote).slice(0, 240),
      newPriority,
      now,
      existing.id
    );
    const updated = sql.exec("SELECT * FROM clinic_work WHERE id = ?", existing.id).one();
    return { work: updated, created: false };
  }

  const workId = idFn("SR");
  const dueAt = addStaffMinutesIst(now, cfg.minutes);
  sql.exec(
    `INSERT INTO clinic_work (
       id, profile_id, enquiry_id, visit_id, category, safe_note, priority, due_at,
       state, assignee, outcome, created_at, updated_at, version, dedupe_key
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', NULL, NULL, ?, ?, 1, ?)`,
    workId,
    profileId,
    enquiryId,
    visitId,
    category,
    String(safeNote).slice(0, 240),
    cfg.priority,
    dueAt,
    now,
    now,
    dedupeKey
  );
  const created = sql.exec("SELECT * FROM clinic_work WHERE id = ?", workId).one();
  return { work: created, created: true };
}

export function transitionStaffWork(sql, {
  action,
  workId,
  expectedVersion,
  outcome = null,
  staffId,
  role,
  now
}) {
  const row = sql.exec("SELECT * FROM clinic_work WHERE id = ?", workId).toArray()[0] ?? null;
  if (!row) {
    throw new ClinicError(404, "WORK_NOT_FOUND", "Staff work item not found");
  }
  if (expectedVersion !== undefined && expectedVersion !== null && Number(expectedVersion) !== row.version) {
    throw new ClinicError(409, "VERSION_CONFLICT", `Stale work version: expected ${row.version}`);
  }

  if (action === "workStart") {
    if (row.state !== "OPEN" && row.state !== "REOPENED") {
      throw new ClinicError(409, "INVALID_WORK_TRANSITION", `Cannot start work in state ${row.state}`);
    }
    sql.exec(
      "UPDATE clinic_work SET state = 'IN_PROGRESS', assignee = ?, updated_at = ?, version = version + 1 WHERE id = ?",
      staffId,
      now,
      row.id
    );
  } else if (action === "workComplete") {
    if (row.state !== "OPEN" && row.state !== "IN_PROGRESS" && row.state !== "REOPENED") {
      throw new ClinicError(409, "INVALID_WORK_TRANSITION", `Cannot complete work in state ${row.state}`);
    }
    const cleanOutcome = String(outcome ?? "").trim().toUpperCase();
    if (!VALID_WORK_OUTCOMES.has(cleanOutcome)) {
      throw new ClinicError(400, "WORK_OUTCOME_REQUIRED", "Valid coded outcome required to complete work");
    }
    sql.exec(
      "UPDATE clinic_work SET state = 'DONE', assignee = COALESCE(assignee, ?), outcome = ?, updated_at = ?, version = version + 1 WHERE id = ?",
      staffId,
      cleanOutcome,
      now,
      row.id
    );
  } else if (action === "workReopen") {
    if (role !== "SUPERVISOR") {
      throw new ClinicError(403, "SUPERVISOR_REQUIRED", "Only SUPERVISOR may reopen completed work");
    }
    if (row.state !== "DONE") {
      throw new ClinicError(409, "INVALID_WORK_TRANSITION", "Only DONE work can be reopened");
    }
    sql.exec(
      "UPDATE clinic_work SET state = 'REOPENED', outcome = NULL, updated_at = ?, version = version + 1 WHERE id = ?",
      now,
      row.id
    );
  } else {
    throw new ClinicError(400, "INVALID_WORK_ACTION", `Unsupported work command: ${action}`);
  }

  return sql.exec("SELECT * FROM clinic_work WHERE id = ?", row.id).one();
}
