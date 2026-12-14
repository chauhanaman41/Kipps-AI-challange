import { formatIST } from "../copy.mjs";

const TEN_MIN_MS = 10 * 60000;
const THIRTY_MIN_MS = 30 * 60000;
const IST_OFFSET_MS = 330 * 60000; // Asia/Kolkata is fixed UTC+05:30

export const VALID_BOOKING_RESOURCES = new Set(["supervisor", "technician", "pickup"]);

export const CALENDAR_PROVIDER_MAP = {
  supervisor: "google_calendar",
  technician: "google_calendar",
  pickup: "cal_com",
  clinic: "cliniko"
};

export const GUIDE_CATALOG = [
  { model: "Dock", warranty_days: 365, guide_id: "GUIDE-01", note: "Check USB-C power cable, unplug for 30s, reconnect to primary port." },
  { model: "Buds", warranty_days: 365, guide_id: "GUIDE-02", note: "Place buds in case, hold reset button 10s until LED blinks white." },
  { model: "HomeMini", warranty_days: 365, guide_id: "GUIDE-03", note: "Power cycle device for 15s and confirm 2.4 GHz Wi-Fi signal." },
  { model: "Cable", warranty_days: 180, guide_id: "GUIDE-04", note: "Inspect connector pins and test with alternate 20W adapter." },
  { model: "Tablet", warranty_days: 365, guide_id: "GUIDE-05", note: "Hold power + volume down for 12s to force restart." },
  { model: "Hub", warranty_days: 365, guide_id: "GUIDE-06", note: "Disconnect downstream HDMI/USB devices and reconnect host uplink." },
  { model: "Mouse", warranty_days: 365, guide_id: "GUIDE-07", note: "Toggle power switch and re-pair receiver on channel 1." },
  { model: "Case", warranty_days: 90, guide_id: "GUIDE-08", note: "Verify latch alignment and inspect hinge." }
];

export function lookupCatalogByModel(model) {
  return GUIDE_CATALOG.find((row) => row.model.toLowerCase() === String(model || "").toLowerCase()) ?? null;
}

/**
 * Compute IST wall-clock components without relying on locale parsing quirks.
 * Asia/Kolkata has no DST and is fixed UTC+05:30.
 */
function toIstParts(utcMs) {
  const ist = new Date(utcMs + IST_OFFSET_MS);
  return {
    dayOfWeek: ist.getUTCDay(), // 0=Sun .. 6=Sat
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes()
  };
}

/**
 * Expire stale HELD appointments before slot availability checks.
 */
export function expireStaleHolds(sql, now) {
  sql.exec(
    "UPDATE appointments SET state = 'EXPIRED' WHERE state = 'HELD' AND expires IS NOT NULL AND expires <= ?",
    now
  );
}

/**
 * Compute the next `count` available aligned 10-minute slots between 10:00 and 18:00 IST Monday-Saturday,
 * at least 30 minutes ahead of `now`.
 */
export function listAvailableSlots(sql, resource, now, count = 3) {
  expireStaleHolds(sql, now);

  const takenRows = sql
    .exec(
      "SELECT starts FROM appointments WHERE resource = ? AND state IN ('HELD', 'BOOKED') AND starts >= ?",
      resource,
      now
    )
    .toArray();
  const taken = new Set(takenRows.map((r) => r.starts));

  const minStart = now + THIRTY_MIN_MS;
  let candidate = Math.ceil(minStart / TEN_MIN_MS) * TEN_MIN_MS;
  const slots = [];
  let safetyCounter = 0;

  while (slots.length < count && safetyCounter < 2000) {
    safetyCounter += 1;
    const { dayOfWeek, hour, minute } = toIstParts(candidate);
    const inWeekday = dayOfWeek >= 1 && dayOfWeek <= 6; // Mon-Sat
    const totalMins = hour * 60 + minute;
    const inWindow = totalMins >= 10 * 60 && totalMins <= 17 * 60 + 50; // last 10m slot starts 17:50 IST

    if (inWeekday && inWindow && !taken.has(candidate)) {
      slots.push({
        starts: candidate,
        iso: new Date(candidate).toISOString(),
        label: formatIST(candidate)
      });
    }
    candidate += TEN_MIN_MS;
  }

  return slots;
}

/**
 * Unified SQLite slot adapter implementing list, hold, book, cancel, reschedule, readBack.
 */
export function createSlotAdapter(sql, helpers) {
  return {
    list(resource, now) {
      return listAvailableSlots(sql, resource, now, 3);
    },

    hold({ ticket, resource, starts, now }) {
      expireStaleHolds(sql, now);
      if (!VALID_BOOKING_RESOURCES.has(resource)) {
        return { ok: false, status: 400, error: "BAD_INPUT" };
      }

      // Check slot validity: >= 30m ahead, aligned 10-min, Mon-Sat 10:00..17:50 IST
      if (!Number.isInteger(starts) || starts < now + THIRTY_MIN_MS || starts % TEN_MIN_MS !== 0) {
        return { ok: false, status: 400, error: "BAD_INPUT", slots: listAvailableSlots(sql, resource, now, 3) };
      }
      const { dayOfWeek, hour, minute } = toIstParts(starts);
      const mins = hour * 60 + minute;
      if (dayOfWeek === 0 || mins < 600 || mins > 1070) {
        return { ok: false, status: 400, error: "BAD_INPUT", slots: listAvailableSlots(sql, resource, now, 3) };
      }

      // Enforce one active hold per ticket
      const existingTicketHold = sql
        .exec("SELECT id FROM appointments WHERE ticket = ? AND state = 'HELD'", ticket)
        .toArray();
      if (existingTicketHold.length > 0) {
        return {
          ok: false,
          status: 409,
          error: "CONFLICT",
          slots: listAvailableSlots(sql, resource, now, 3)
        };
      }

      // Check slot uniqueness
      const occupied = sql
        .exec(
          "SELECT id FROM appointments WHERE resource = ? AND starts = ? AND state IN ('HELD', 'BOOKED')",
          resource,
          starts
        )
        .toArray();
      if (occupied.length > 0) {
        return {
          ok: false,
          status: 409,
          error: "CONFLICT",
          slots: listAvailableSlots(sql, resource, now, 3)
        };
      }

      const id = "APT-" + helpers.newHex12();
      const expires = now + 2 * 60000; // 2-minute hold
      sql.exec(
        "INSERT INTO appointments (id, ticket, resource, starts, state, expires, external_ref) VALUES (?, ?, ?, ?, 'HELD', ?, NULL)",
        id,
        ticket,
        resource,
        starts,
        expires
      );
      const row = sql.exec("SELECT * FROM appointments WHERE id = ?", id).one();
      return { ok: true, appointment: row };
    },

    book({ ticket, holdId, resource, now, faultFlags = {} }) {
      expireStaleHolds(sql, now);
      const row = sql
        .exec("SELECT * FROM appointments WHERE id = ? AND ticket = ? AND resource = ?", holdId, ticket, resource)
        .toArray()[0] ?? null;
      if (!row || row.state !== "HELD" || (row.expires !== null && row.expires <= now)) {
        return {
          ok: false,
          status: 409,
          error: "CONFLICT",
          slots: listAvailableSlots(sql, resource, now, 3)
        };
      }

      const simRef = `SIM-${CALENDAR_PROVIDER_MAP[resource] || "local"}-${helpers.newHex12()}`;
      sql.exec(
        "UPDATE appointments SET state = 'BOOKED', expires = NULL, external_ref = ? WHERE id = ? AND state = 'HELD'",
        simRef,
        holdId
      );

      // Read-back verification before confirmation
      const check = this.readBack(holdId);
      if (faultFlags.readbackMismatch || !check || check.state !== "BOOKED" || check.external_ref !== simRef) {
        throw new Error("BOOKING_READBACK_MISMATCH");
      }
      return { ok: true, appointment: check };
    },

    cancel({ ticket, holdId, now }) {
      expireStaleHolds(sql, now);
      const row = sql
        .exec("SELECT * FROM appointments WHERE id = ? AND ticket = ?", holdId, ticket)
        .toArray()[0] ?? null;
      if (!row || (row.state !== "HELD" && row.state !== "BOOKED")) {
        return { ok: false, status: 409, error: "CONFLICT" };
      }
      sql.exec("UPDATE appointments SET state = 'CANCELLED', expires = NULL WHERE id = ?", holdId);
      return { ok: true, appointment: this.readBack(holdId) };
    },

    reschedule({ ticket, oldHoldId, resource, newStarts, now, faultFlags = {} }) {
      // Hold the new slot BEFORE releasing the old one; on conflict retain original
      expireStaleHolds(sql, now);
      const oldRow = sql
        .exec("SELECT * FROM appointments WHERE id = ? AND ticket = ?", oldHoldId, ticket)
        .toArray()[0] ?? null;
      if (!oldRow || (oldRow.state !== "HELD" && oldRow.state !== "BOOKED")) {
        return {
          ok: false,
          status: 409,
          error: "CONFLICT",
          slots: listAvailableSlots(sql, resource, now, 3)
        };
      }

      if (!Number.isInteger(newStarts) || newStarts < now + THIRTY_MIN_MS || newStarts % TEN_MIN_MS !== 0) {
        return { ok: false, status: 400, error: "BAD_INPUT", slots: listAvailableSlots(sql, resource, now, 3) };
      }
      const occupied = sql
        .exec(
          "SELECT id FROM appointments WHERE resource = ? AND starts = ? AND state IN ('HELD', 'BOOKED')",
          resource,
          newStarts
        )
        .toArray();
      if (occupied.length > 0) {
        return {
          ok: false,
          status: 409,
          error: "CONFLICT",
          slots: listAvailableSlots(sql, resource, now, 3)
        };
      }

      const newId = "APT-" + helpers.newHex12();
      const simRef = `SIM-${CALENDAR_PROVIDER_MAP[resource] || "local"}-${helpers.newHex12()}`;
      sql.exec(
        "INSERT INTO appointments (id, ticket, resource, starts, state, expires, external_ref) VALUES (?, ?, ?, ?, 'BOOKED', NULL, ?)",
        newId,
        ticket,
        resource,
        newStarts,
        simRef
      );
      const readNew = this.readBack(newId);
      if (faultFlags.readbackMismatch || !readNew || readNew.state !== "BOOKED") {
        throw new Error("RESCHEDULE_READBACK_MISMATCH");
      }
      sql.exec("UPDATE appointments SET state = 'CANCELLED', expires = NULL WHERE id = ?", oldHoldId);
      return { ok: true, appointment: readNew, previousId: oldHoldId };
    },

    readBack(id) {
      return sql.exec("SELECT * FROM appointments WHERE id = ?", id).toArray()[0] ?? null;
    }
  };
}

/**
 * Synthetic audience fixtures for local campaign & retention rehearsal (zero external ad calls).
 */
export const SYNTHETIC_AUDIENCE_FIXTURES = [
  { fixtureId: "AUD-META-01", source: "meta", purpose: "marketing", optedIn: true, segment: "hot", milestone: "consultation" },
  { fixtureId: "AUD-GADS-01", source: "google_ads", purpose: "marketing", optedIn: true, segment: "warm", milestone: "catalog" },
  { fixtureId: "AUD-LI-01", source: "linkedin", purpose: "marketing", optedIn: false, segment: "cold", milestone: "hold" },
  { fixtureId: "AUD-ZOHO-01", source: "zoho", purpose: "reminder", optedIn: true, segment: "retention", milestone: "warranty_due" }
];

export function listAudienceFixtures(filter = {}) {
  return SYNTHETIC_AUDIENCE_FIXTURES.filter((item) => {
    if (filter.source && item.source !== filter.source) return false;
    if (filter.purpose && item.purpose !== filter.purpose) return false;
    return true;
  }).map((item) => ({ ...item }));
}

/**
 * Local mock network boundary that refuses any non-local HTTP destination.
 */
export function assertNoExternalNetworkCall(targetUrl) {
  const parsed = new URL(targetUrl);
  const allowed = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  if (!allowed) {
    throw new Error(`External network call blocked in LOCAL/COVERED fixture mode: ${parsed.origin}`);
  }
}
