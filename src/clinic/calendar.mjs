import { formatClinicIST, istDateTimeToUtcMs, toIstDateStr } from "./copy.mjs";

const MIN_MS = 60000;
const DAY_MS = 86400000;
const LEAD_TIME_MS = 30 * MIN_MS;
const MAX_HORIZON_DAYS = 13;
const IST_OFFSET_MS = 330 * MIN_MS;

function istDayOfWeek(dateStr) {
  const utcMid = istDateTimeToUtcMs(dateStr, 12, 0);
  return new Date(utcMid + IST_OFFSET_MS).getUTCDay(); // 0=Sun..6=Sat
}

function addDaysToIstDate(dateStr, days) {
  const mid = istDateTimeToUtcMs(dateStr, 12, 0);
  return toIstDateStr(mid + days * DAY_MS);
}

/**
 * Expire all HELD visits whose hold_expires <= now.
 */
export function expireOldHolds(sql, now) {
  sql.exec(
    "UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE status = 'HELD' AND hold_expires IS NOT NULL AND hold_expires <= ?",
    now,
    now
  );
}

/**
 * Check if `dateStr` (YYYY-MM-DD in IST) is within [today, today + 13] inclusive.
 */
export function isDateWithinHorizon(dateStr, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr ?? ""))) return false;
  const today = toIstDateStr(now);
  const maxDate = addDaysToIstDate(today, MAX_HORIZON_DAYS);
  return dateStr >= today && dateStr <= maxDate;
}

/**
 * Generate eligible slots for a service/date/period without reserving any rows.
 */
export function listEligibleSlots(sql, {
  service,
  alias = null,
  dateStr,
  period = "any",
  now,
  offset = 0,
  limit = 3,
  excludeVisitId = null,
  afterStartAt = null,
  beforeStartAt = null
}) {
  expireOldHolds(sql, now);

  if (!isDateWithinHorizon(dateStr, now)) {
    return { validDate: false, slots: [], hasMore: false, totalCount: 0 };
  }

  if (istDayOfWeek(dateStr) === 0) {
    return { validDate: true, slots: [], hasMore: false, totalCount: 0 };
  }

  const resRow = sql.exec("SELECT * FROM resource WHERE service = ?", service).toArray()[0] ?? null;
  if (!resRow) {
    return { validDate: false, slots: [], hasMore: false, totalCount: 0 };
  }

  const durationMs = resRow.duration_min * MIN_MS;
  const intervals = JSON.parse(resRow.hours_json);
  const minStart = now + LEAD_TIME_MS;

  const dayStartUtc = istDateTimeToUtcMs(dateStr, 0, 0);
  const dayEndUtc = dayStartUtc + DAY_MS;

  const blocks = sql
    .exec(
      "SELECT start_at, end_at FROM block WHERE resource = ? AND active = 1 AND start_at < ? AND end_at > ?",
      resRow.id,
      dayEndUtc,
      dayStartUtc
    )
    .toArray();

  const resVisits = sql
    .exec(
      "SELECT id, start_at, end_at FROM visit WHERE resource = ? AND status IN ('HELD','BOOKED','CHECKED_IN') AND start_at < ? AND end_at > ?",
      resRow.id,
      dayEndUtc,
      dayStartUtc
    )
    .toArray();

  const aliasVisits = alias
    ? sql
        .exec(
          `SELECT v.id, v.start_at, v.end_at
           FROM visit v
           JOIN enquiry e ON e.id = v.enquiry_id
           WHERE e.alias = ? AND v.status IN ('HELD','BOOKED','CHECKED_IN') AND v.start_at < ? AND v.end_at > ?`,
          alias,
          dayEndUtc,
          dayStartUtc
        )
        .toArray()
    : [];

  const allSlots = [];
  for (const iv of intervals) {
    for (let m = iv.startMin; m + resRow.duration_min <= iv.endMin; m += resRow.duration_min) {
      if (period === "morning" && m >= 12 * 60) continue;
      if (period === "afternoon" && m < 12 * 60) continue;

      const hour = Math.floor(m / 60);
      const minute = m % 60;
      const startAt = istDateTimeToUtcMs(dateStr, hour, minute);
      const endAt = startAt + durationMs;

      if (startAt < minStart) continue;
      if (afterStartAt !== null && startAt <= afterStartAt) continue;
      if (beforeStartAt !== null && startAt >= beforeStartAt) continue;
      if (blocks.some((b) => startAt < b.end_at && endAt > b.start_at)) continue;
      if (resVisits.some((v) => v.id !== excludeVisitId && v.start_at === startAt)) continue;
      if (aliasVisits.some((v) => v.id !== excludeVisitId && v.start_at < endAt && v.end_at > startAt)) continue;

      allSlots.push({
        resource: resRow.id,
        service,
        startAt,
        endAt,
        label: formatClinicIST(startAt)
      });
    }
  }

  const sliced = allSlots.slice(offset, offset + limit).map((s, idx) => ({
    choice: idx + 1,
    ...s
  }));

  return {
    validDate: true,
    resource: resRow.id,
    slots: sliced,
    hasMore: offset + limit < allSlots.length,
    totalCount: allSlots.length
  };
}

/**
 * Find the next open IST date (within horizon) having at least one eligible slot.
 */
export function findNextOpenDate(sql, { service, alias, afterDateStr, period = "any", now }) {
  const today = toIstDateStr(now);
  const startFrom = afterDateStr && afterDateStr >= today ? addDaysToIstDate(afterDateStr, 1) : today;
  const maxDate = addDaysToIstDate(today, MAX_HORIZON_DAYS);
  let cursor = startFrom;
  while (cursor <= maxDate) {
    const res = listEligibleSlots(sql, { service, alias, dateStr: cursor, period, now, offset: 0, limit: 1 });
    if (res.slots.length > 0) {
      return cursor;
    }
    cursor = addDaysToIstDate(cursor, 1);
  }
  return null;
}

/**
 * Validate at confirmation time that a held slot still satisfies hours, blocks, lead time, and conflicts.
 */
export function validateSlotForCommit(sql, { resource, service, alias, startAt, endAt, excludeVisitId = null, now }) {
  const dateStr = toIstDateStr(startAt);
  if (!isDateWithinHorizon(dateStr, now)) return { ok: false, reason: "OUT_OF_HORIZON" };
  if (startAt < now + LEAD_TIME_MS) return { ok: false, reason: "LEAD_TIME_VIOLATION" };
  if (istDayOfWeek(dateStr) === 0) return { ok: false, reason: "SUNDAY_CLOSED" };

  const resRow = sql.exec("SELECT * FROM resource WHERE id = ? AND service = ?", resource, service).toArray()[0] ?? null;
  if (!resRow) return { ok: false, reason: "INVALID_RESOURCE" };
  if (endAt - startAt !== resRow.duration_min * MIN_MS) return { ok: false, reason: "INVALID_DURATION" };

  // Check exact grid alignment within an open interval
  const startIstMs = startAt + IST_OFFSET_MS;
  const startDate = new Date(startIstMs);
  const startMin = startDate.getUTCHours() * 60 + startDate.getUTCMinutes();
  const endMin = startMin + resRow.duration_min;
  const intervals = JSON.parse(resRow.hours_json);
  const fitsInterval = intervals.some(
    (iv) => startMin >= iv.startMin && endMin <= iv.endMin && (startMin - iv.startMin) % resRow.duration_min === 0
  );
  if (!fitsInterval) return { ok: false, reason: "OUTSIDE_HOURS" };

  const blocks = sql
    .exec(
      "SELECT id FROM block WHERE resource = ? AND active = 1 AND start_at < ? AND end_at > ?",
      resource,
      endAt,
      startAt
    )
    .toArray();
  if (blocks.length > 0) return { ok: false, reason: "BLOCKED" };

  const resConflict = sql
    .exec(
      "SELECT id FROM visit WHERE resource = ? AND start_at = ? AND status IN ('HELD','BOOKED','CHECKED_IN') AND id != ?",
      resource,
      startAt,
      excludeVisitId ?? ""
    )
    .toArray();
  if (resConflict.length > 0) return { ok: false, reason: "SLOT_TAKEN" };

  if (alias) {
    const aliasConflict = sql
      .exec(
        `SELECT v.id FROM visit v
         JOIN enquiry e ON e.id = v.enquiry_id
         WHERE e.alias = ? AND v.status IN ('HELD','BOOKED','CHECKED_IN')
           AND v.id != ? AND v.start_at < ? AND v.end_at > ?`,
        alias,
        excludeVisitId ?? "",
        endAt,
        startAt
      )
      .toArray();
    if (aliasConflict.length > 0) return { ok: false, reason: "ALIAS_OVERLAP" };
  }

  return { ok: true };
}

/**
 * List all visits and active blocks for a resource on an IST date (for calendar view).
 */
export function getDaySchedule(sql, dateStr, now) {
  expireOldHolds(sql, now);
  const dayStart = istDateTimeToUtcMs(dateStr, 0, 0);
  const dayEnd = dayStart + DAY_MS;

  const visits = sql
    .exec(
      `SELECT v.*, e.alias, e.service, e.status AS enquiry_status, e.owner AS enquiry_owner
       FROM visit v
       JOIN enquiry e ON e.id = v.enquiry_id
       WHERE v.start_at >= ? AND v.start_at < ?
       ORDER BY v.start_at ASC, v.resource ASC`,
      dayStart,
      dayEnd
    )
    .toArray();

  const blocks = sql
    .exec(
      "SELECT * FROM block WHERE active = 1 AND start_at < ? AND end_at > ? ORDER BY start_at ASC",
      dayEnd,
      dayStart
    )
    .toArray();

  const resources = sql.exec("SELECT * FROM resource ORDER BY id ASC").toArray();
  return { resources, visits, blocks };
}
