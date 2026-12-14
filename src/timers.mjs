import { formatIST, renderSegment } from "./copy.mjs";
import { computeDue, DAY_MS } from "./policy.mjs";
import { processDispatchQueue } from "./outbox.mjs";

const WARN_LEAD_MS = 5 * 60000;
const ESCALATION_SLA_MS = 15 * 60000;
const INCIDENT_WINDOW_MS = 10 * 60000;

function parseReasons(raw) {
  try {
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function addReason(raw, code) {
  const arr = parseReasons(raw);
  if (!arr.includes(code)) arr.push(code);
  return JSON.stringify(arr);
}

/**
 * Evaluate whether a case is within the 24-hour customer-initiated WhatsApp window.
 * A timer or operator note never opens or extends the window.
 * @param {{ exec: Function }} sql
 * @param {string} ticket
 * @param {number} now
 */
export function computeWindowStatus(sql, ticket, now) {
  const optOut = sql
    .exec(
      "SELECT seq FROM events WHERE ticket = ? AND kind = 'OPT_OUT' ORDER BY seq DESC LIMIT 1",
      ticket
    )
    .toArray();
  if (optOut.length > 0) {
    return { eligible: false, reason: "OPT_OUT", lastInboundAt: null };
  }

  const blocked = sql
    .exec(
      "SELECT seq FROM events WHERE ticket = ? AND kind = 'INBOX_BLOCKED' ORDER BY seq DESC LIMIT 1",
      ticket
    )
    .toArray();
  if (blocked.length > 0) {
    return { eligible: false, reason: "INBOX_BLOCKED", lastInboundAt: null };
  }

  const inbound = sql
    .exec(
      "SELECT at FROM events WHERE ticket = ? AND actor = 'customer' AND kind IN ('TURN', 'CUSTOMER_INBOUND') ORDER BY seq DESC LIMIT 1",
      ticket
    )
    .toArray();

  if (inbound.length === 0) {
    return { eligible: false, reason: "UNKNOWN_WINDOW", lastInboundAt: null };
  }

  const lastInboundAt = inbound[0].at;
  if (now - lastInboundAt >= DAY_MS) {
    return { eligible: false, reason: "OUTSIDE_24H_WINDOW", lastInboundAt };
  }
  return { eligible: true, reason: null, lastInboundAt };
}

/**
 * Evaluate due deadlines deterministically inside an active transaction.
 * Scans at most 20 due rows ordered by due time and ticket ID.
 * Executes only the most advanced applicable stage per row.
 */
export function runTick(sql, now, helpers) {
  let warned = 0;
  let overdue = 0;
  let drafts = 0;

  const dueRows = sql
    .exec(
      `SELECT c.* FROM cases c
       WHERE c.due IS NOT NULL
         AND c.state != 'CLOSED'
         AND c.overdue < 2
         AND (
           c.due <= ?
           OR (
             c.due <= ?
             AND c.overdue = 0
             AND NOT EXISTS (
               SELECT 1 FROM alerts a
               WHERE a.key = (c.id || ':' || c.due || ':WARN_T5')
             )
           )
         )
       ORDER BY c.due ASC, c.id ASC
       LIMIT 20`,
      now,
      now + WARN_LEAD_MS
    )
    .toArray();

  for (const c of dueRows) {
    if (c.due <= now && c.overdue === 1) {
      // Stage 3: Persistent overdue after revised supervisor target; clear active due field
      const key = `${c.id}:${c.due}:PERSISTENT_OVERDUE`;
      const existing = sql.exec("SELECT key FROM alerts WHERE key = ?", key).toArray();
      if (existing.length > 0) continue;

      const nextReasons = addReason(c.reasons, "PERSISTENT_OVERDUE");
      sql.exec(
        "UPDATE cases SET overdue = 2, due = NULL, reasons = ?, updated = ?, version = version + 1 WHERE id = ?",
        nextReasons,
        now,
        c.id
      );
      sql.exec(
        "INSERT INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'PERSISTENT_OVERDUE', ?, ?, 'OPEN')",
        key,
        c.id,
        `Persistent overdue alert for ${c.id}. Immediate supervisor attention required (no repeated customer message generated).`,
        now
      );
      sql.exec(
        "INSERT OR IGNORE INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'PERSISTENT_OVERDUE', ?, ?)",
        c.id,
        now,
        JSON.stringify({ clearedDue: c.due }),
        key
      );
      overdue += 1;
      continue;
    }

    if (c.due <= now && c.overdue === 0) {
      // Stage 2: First overdue -> route to supervisor with revised 15m target and apology draft
      const origDue = c.due;
      const key = `${c.id}:${origDue}:OVERDUE_SUPERVISOR`;
      const existing = sql.exec("SELECT key FROM alerts WHERE key = ?", key).toArray();
      if (existing.length > 0) continue;

      const newDue = now + ESCALATION_SLA_MS;
      const nextReasons = addReason(c.reasons, "OVERDUE");
      const escalatedAt = c.escalated ?? now;
      sql.exec(
        `UPDATE cases
         SET overdue = 1,
             queue = 'SUPERVISOR',
             owner = 'HUMAN',
             state = 'QUEUED',
             challenge = NULL,
             claimed = NULL,
             escalated = ?,
             due = ?,
             reasons = ?,
             updated = ?,
             version = version + 1
         WHERE id = ?`,
        escalatedAt,
        newDue,
        nextReasons,
        now,
        c.id
      );

      const win = computeWindowStatus(sql, c.id, now);
      const alertStatus = win.eligible ? "OPEN" : "HELD";
      const draft = renderSegment(c.lang, "missedDeadlineDraft", {
        ticket: c.id,
        time: formatIST(newDue)
      });
      sql.exec(
        "INSERT INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'APOLOGY_DRAFT', ?, ?, ?)",
        key,
        c.id,
        draft,
        now,
        alertStatus
      );
      sql.exec(
        "INSERT OR IGNORE INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'OVERDUE_ESCALATED', ?, ?)",
        c.id,
        now,
        JSON.stringify({ origDue, newDue, alertStatus, holdReason: win.reason }),
        key
      );
      overdue += 1;
      drafts += 1;
      continue;
    }

    if (c.due > now && c.due <= now + WARN_LEAD_MS && c.overdue === 0) {
      // Stage 1: T-5m warning
      const key = `${c.id}:${c.due}:WARN_T5`;
      const existing = sql.exec("SELECT key FROM alerts WHERE key = ?", key).toArray();
      if (existing.length > 0) continue;

      const awaitingCustomer =
        c.owner === "AI" &&
        (c.state === "NEED_INFO" || c.state === "NEED_CONFIRM" || c.state === "VERIFY_CUSTOMER");

      if (awaitingCustomer) {
        const win = computeWindowStatus(sql, c.id, now);
        const alertStatus = win.eligible ? "OPEN" : "HELD";
        const draft = renderSegment(c.lang, "reminderDraft", { ticket: c.id });
        sql.exec(
          "INSERT INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'REMINDER_DRAFT', ?, ?, ?)",
          key,
          c.id,
          draft,
          now,
          alertStatus
        );
        sql.exec(
          "INSERT OR IGNORE INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'WARN_T5', ?, ?)",
          c.id,
          now,
          JSON.stringify({ kind: "REMINDER_DRAFT", alertStatus, holdReason: win.reason }),
          key
        );
        warned += 1;
        drafts += 1;
      } else {
        if (c.owner === "AI" && c.state === "OPEN") {
          const nextReasons = addReason(c.reasons, "DUE_SOON");
          sql.exec(
            `UPDATE cases
             SET owner = 'HUMAN',
                 state = 'QUEUED',
                 escalated = COALESCE(escalated, ?),
                 reasons = ?,
                 updated = ?,
                 version = version + 1
             WHERE id = ?`,
            now,
            nextReasons,
            now,
            c.id
          );
        }
        sql.exec(
          "INSERT INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'DUE_WARNING', ?, ?, 'OPEN')",
          key,
          c.id,
          `Update due within 5 minutes for ${c.id} (${formatIST(c.due)}).`,
          now
        );
        sql.exec(
          "INSERT OR IGNORE INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'WARN_T5', ?, ?)",
          c.id,
          now,
          JSON.stringify({ kind: "DUE_WARNING" }),
          key
        );
        warned += 1;
      }
    }
  }

  const modeRow = sql.exec("SELECT value FROM meta WHERE key = 'mode'").toArray()[0] ?? null;
  const mode = modeRow ? modeRow.value : "PAUSED";
  const dispatchStats = processDispatchQueue(sql, now, mode);

  sql.exec("INSERT OR REPLACE INTO meta VALUES ('lastTick', ?)", String(now));
  // Clean stale rate-limit buckets older than 5 minutes
  const staleBucketCutoff = Math.floor((now - 300000) / 60000);
  const metaRows = sql.exec("SELECT key FROM meta WHERE key LIKE 'ratelimit:%'").toArray();
  for (const row of metaRows) {
    const parts = row.key.split(":");
    const bucketMin = Number(parts[parts.length - 1]);
    if (Number.isFinite(bucketMin) && bucketMin < staleBucketCutoff) {
      sql.exec("DELETE FROM meta WHERE key = ?", row.key);
    }
  }

  return { warned, overdue, drafts, dispatchSimulated: dispatchStats.simulated, dispatchHeld: dispatchStats.held };
}

/**
 * Record a verified customer's fault report and open/attach incident at 5 distinct reports in 10 minutes.
 */
export function processIncidentReport(sql, { signature, model, fault, customer, ticket, now, helpers }) {
  sql.exec(
    `INSERT INTO reports (signature, customer, ticket, at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(signature, customer) DO UPDATE SET
       ticket = CASE WHEN excluded.at - reports.at > ? THEN excluded.ticket ELSE reports.ticket END,
       at = CASE WHEN excluded.at - reports.at > ? THEN excluded.at ELSE reports.at END`,
    signature,
    customer,
    ticket,
    now,
    INCIDENT_WINDOW_MS,
    INCIDENT_WINDOW_MS
  );

  const active = sql
    .exec("SELECT * FROM incidents WHERE signature = ? AND restored IS NULL", signature)
    .toArray()[0] ?? null;

  if (active) {
    attachTicketToIncident(sql, active, { ticket, model, fault, now, phase: "ATTACHED" });
    return active;
  }

  const recent = sql
    .exec(
      "SELECT * FROM reports WHERE signature = ? AND at >= ? AND at <= ?",
      signature,
      now - INCIDENT_WINDOW_MS,
      now
    )
    .toArray();

  if (recent.length < 5) {
    return null;
  }

  let incId;
  while (true) {
    incId = "INC-" + helpers.newHex12();
    const dup = sql.exec("SELECT id FROM incidents WHERE id = ?", incId).toArray();
    if (dup.length === 0) break;
  }
  sql.exec(
    "INSERT INTO incidents (id, signature, opened, restored, reference) VALUES (?, ?, ?, NULL, NULL)",
    incId,
    signature,
    now
  );
  const incident = sql.exec("SELECT * FROM incidents WHERE id = ?", incId).one();

  const seenTickets = new Set();
  for (const r of recent) {
    seenTickets.add(r.ticket);
  }
  seenTickets.add(ticket);

  for (const tId of seenTickets) {
    attachTicketToIncident(sql, incident, { ticket: tId, model, fault, now, phase: "OPENED" });
  }
  return incident;
}

function attachTicketToIncident(sql, incident, { ticket, model, fault, now, phase }) {
  const c = sql.exec("SELECT * FROM cases WHERE id = ?", ticket).toArray()[0] ?? null;
  if (!c || c.state === "CLOSED") return;

  const newDue = computeDue(now, "SUPERVISOR", c.due);
  const nextReasons = addReason(c.reasons, "ACTIVE_INCIDENT");
  const isNewEscalation = c.incident !== incident.id || c.queue !== "SUPERVISOR" || c.owner !== "HUMAN";

  if (isNewEscalation) {
    sql.exec(
      `UPDATE cases
       SET incident = ?,
           owner = 'HUMAN',
           state = 'QUEUED',
           queue = 'SUPERVISOR',
           due = ?,
           escalated = COALESCE(escalated, ?),
           challenge = NULL,
           reasons = ?,
           updated = ?,
           version = version + 1
       WHERE id = ?`,
      incident.id,
      newDue,
      now,
      nextReasons,
      now,
      ticket
    );
  }

  const alertKey = `${incident.id}:${ticket}:${phase}`;
  const existingAlert = sql.exec("SELECT key FROM alerts WHERE key = ?", alertKey).toArray();
  if (existingAlert.length === 0) {
    const win = computeWindowStatus(sql, ticket, now);
    const draft = renderSegment(c.lang, "incidentDraft", {
      model,
      fault,
      ticket,
      time: formatIST(newDue)
    });
    sql.exec(
      "INSERT INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'INCIDENT_UPDATE', ?, ?, ?)",
      alertKey,
      ticket,
      draft,
      now,
      win.eligible ? "OPEN" : "HELD"
    );
    sql.exec(
      "INSERT OR IGNORE INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'INCIDENT_ATTACHED', ?, ?)",
      ticket,
      now,
      JSON.stringify({ incident: incident.id, signature: incident.signature, due: newDue }),
      alertKey
    );
  }
}
