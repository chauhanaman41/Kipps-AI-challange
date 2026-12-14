import { formatIST, renderSegment } from "./copy.mjs";
import { DAY_MS } from "./policy.mjs";
import { computeWindowStatus } from "./timers.mjs";

export const GRANT_CUTOFF_MS = Date.parse("2026-12-20T16:30:00Z"); // 20 Dec 2026 22:00 IST

export const VALID_DISPATCH_OUTCOMES = new Set(["accepted", "rejected", "unknown", "delivered"]);

/**
 * Build deterministic dispatch key `subject|kind|milestone|channel`.
 * Keeps source out so cron, n8n and workflow triggers collide intentionally.
 */
export function makeDispatchId(subject, kind, milestone, channel) {
  return `${subject}|${kind}|${milestone}|${channel}`;
}

/**
 * Pure serializer for sanitized webhook payloads. Never includes amounts, transcripts or proof.
 */
export function buildSanitizedWebhookPayload({ activeCaseId, eventId, kind, severity = "normal", dueIso }) {
  return {
    phone: "TESTER_ONLY_NO_SEND",
    active_case_id: activeCaseId || "",
    rq_event: eventId,
    rq_kind: kind,
    rq_severity: severity,
    rq_due: dueIso
  };
}

/**
 * Pure workflow graph evaluator mirroring RQ-End, RQ-Event, RQ-Warehouse, RQ-Contact, RQ-Call and Router.
 */
export function evaluateWorkflowGraph(event) {
  const { kind, severity = "normal", outcome = "", tags = [] } = event;
  if (kind === "conversation_ended") {
    return {
      rq_result: "review_required",
      action: "queue_reconciliation",
      closesCase: false
    };
  }
  if (kind === "contact_tag" && tags.includes("needs-review")) {
    return {
      rq_result: "review_required",
      action: "staff_review_list",
      closesCase: false
    };
  }
  if (kind === "call_ended") {
    const known = outcome === "missed" || outcome === "dropped" || outcome === "busy" || outcome === "after_hours";
    return {
      rq_result: known ? "callback_claim_draft" : "manual_review",
      action: "prepare_private_invite",
      closesCase: false
    };
  }
  // Router precedence: urgent -> incident -> appointment -> unknown
  if (severity === "urgent") {
    return { rq_result: "supervisor_draft", action: "supervisor_alert", closesCase: false };
  }
  if (kind === "incident") {
    return { rq_result: "affected_cohort_update", action: "incident_cohort", closesCase: false };
  }
  if (kind === "appointment") {
    return { rq_result: "appointment_reminder_draft", action: "reminder_15m", closesCase: false };
  }
  if (kind === "lead") {
    const seg = event.facts?.segment;
    if (seg === "hot") return { rq_result: "sales_warm_transfer_sim", action: "sales_transfer", closesCase: false };
    if (seg === "warm") return { rq_result: "catalog_flow_sim", action: "catalog_flow", closesCase: false };
    return { rq_result: "held_unknown_permission", action: "hold", closesCase: false };
  }
  return { rq_result: "manual_review", action: "operator_check", closesCase: false };
}

/**
 * Check permission row for (customer, channel, purpose) at `now`.
 */
export function hasActivePermission(sql, customer, channel, purpose, now) {
  if (!customer) return { ok: false, reason: "UNKNOWN_CUSTOMER" };
  const row = sql
    .exec(
      "SELECT * FROM permission WHERE customer = ? AND channel = ? AND purpose = ?",
      customer,
      channel,
      purpose
    )
    .toArray()[0] ?? null;
  if (!row || row.granted !== 1) {
    return { ok: false, reason: "NO_PERMISSION" };
  }
  if (row.expires <= now || now > GRANT_CUTOFF_MS) {
    return { ok: false, reason: row.expires <= now ? "PERMISSION_EXPIRED" : "CUTOFF" };
  }
  return { ok: true, reason: null };
}

/**
 * Check whether a customer has any open billing/supervisor dispute suppressing promotional drafts.
 */
function hasOpenDispute(sql, customer) {
  if (!customer) return false;
  const rows = sql
    .exec(
      "SELECT id FROM cases WHERE customer = ? AND state != 'CLOSED' AND (intent = 'refund_dispute' OR queue IN ('BILLING', 'SUPERVISOR')) LIMIT 1",
      customer
    )
    .toArray();
  return rows.length > 0;
}

/**
 * Count simulated/drafted non-baseline outreach for customer/purpose in the same UTC day.
 */
function exceedsDailyPurposeLimit(sql, customer, purpose, now) {
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
  const dayEnd = dayStart + DAY_MS;
  const rows = sql
    .exec(
      "SELECT payload FROM dispatch WHERE updated >= ? AND updated < ? AND status IN ('DRAFT', 'SIMULATED')",
      dayStart,
      dayEnd
    )
    .toArray();
  for (const r of rows) {
    try {
      const p = JSON.parse(r.payload);
      if (p.customer === customer && p.purpose === purpose) {
        return true;
      }
    } catch {
      // ignore malformed
    }
  }
  return false;
}

/**
 * Enqueue a deterministic dispatch item without duplicates.
 */
export function enqueueDispatch(sql, {
  subject,
  ticket = null,
  customer = null,
  kind,
  milestone,
  channel = "whatsapp",
  purpose = "support",
  due,
  draftText,
  meta = {},
  now
}) {
  const id = makeDispatchId(subject, kind, milestone, channel);
  const existing = sql.exec("SELECT * FROM dispatch WHERE id = ?", id).toArray()[0] ?? null;
  if (existing) {
    return { created: false, row: existing };
  }

  let status = "DRAFT";
  let reason = "READY";

  const isPromo = purpose === "marketing" || kind === "anniversary" || kind === "lead";
  if (isPromo && hasOpenDispute(sql, customer)) {
    status = "HELD";
    reason = "OPEN_DISPUTE";
  } else if (kind !== "incident" && kind !== "deadline_warning" && customer && exceedsDailyPurposeLimit(sql, customer, purpose, now)) {
    status = "HELD";
    reason = "DAILY_LIMIT";
  }

  const payload = JSON.stringify({
    customer,
    purpose,
    draftText,
    ...meta
  });

  sql.exec(
    "INSERT INTO dispatch (id, ticket, kind, channel, due, status, reason, payload, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    ticket,
    kind,
    channel,
    due,
    status,
    reason,
    payload,
    now
  );

  return {
    created: true,
    row: sql.exec("SELECT * FROM dispatch WHERE id = ?", id).one()
  };
}

/**
 * Evaluate due dispatch rows during `tick()`, claiming up to 20 ordered by due and id.
 * Transitions `DRAFT -> HELD` when any gate fails or `DRAFT -> SIMULATED` in local fixture mode.
 */
export function processDispatchQueue(sql, now, mode) {
  const dueRows = sql
    .exec(
      "SELECT * FROM dispatch WHERE status = 'DRAFT' AND due <= ? ORDER BY due ASC, id ASC LIMIT 20",
      now
    )
    .toArray();

  let simulated = 0;
  let held = 0;

  for (const row of dueRows) {
    const payload = (() => {
      try {
        return JSON.parse(row.payload);
      } catch {
        return {};
      }
    })();
    const customer = payload.customer ?? null;
    const purpose = payload.purpose ?? "support";

    let nextStatus = "SIMULATED";
    let nextReason = "LOCAL_SIMULATED";

    if (mode === "PAUSED") {
      nextStatus = "HELD";
      nextReason = "PAUSED";
    } else if (now > GRANT_CUTOFF_MS) {
      nextStatus = "HELD";
      nextReason = "CUTOFF";
    } else if (row.ticket) {
      const c = sql.exec("SELECT * FROM cases WHERE id = ?", row.ticket).toArray()[0] ?? null;
      if (c && c.state === "CLOSED" && row.kind !== "refund_check" && row.kind !== "warranty_due" && row.kind !== "anniversary") {
        nextStatus = "HELD";
        nextReason = "CASE_CLOSED";
      } else if ((purpose === "marketing" || row.kind === "anniversary") && hasOpenDispute(sql, customer ?? c?.customer)) {
        nextStatus = "HELD";
        nextReason = "OPEN_DISPUTE";
      } else {
        const perm = hasActivePermission(sql, customer ?? c?.customer, row.channel, purpose, now);
        if (!perm.ok) {
          nextStatus = "HELD";
          nextReason = perm.reason;
        } else if (row.channel === "whatsapp" && row.kind !== "incident" && row.kind !== "deadline_warning") {
          const win = computeWindowStatus(sql, row.ticket, now);
          if (!win.eligible) {
            nextStatus = "HELD";
            nextReason = win.reason;
          }
        }
      }
    } else {
      const perm = hasActivePermission(sql, customer, row.channel, purpose, now);
      if (!perm.ok) {
        nextStatus = "HELD";
        nextReason = perm.reason;
      } else if ((purpose === "marketing" || row.kind === "anniversary" || row.kind === "lead") && hasOpenDispute(sql, customer)) {
        nextStatus = "HELD";
        nextReason = "OPEN_DISPUTE";
      }
    }

    sql.exec(
      "UPDATE dispatch SET status = ?, reason = ?, updated = ? WHERE id = ?",
      nextStatus,
      nextReason,
      now,
      row.id
    );
    if (nextStatus === "SIMULATED") simulated += 1;
    else held += 1;
  }

  return { simulated, held };
}

/**
 * Format localized draft text for proactive events.
 */
export function renderProactiveDraft(lang, kind, { ticket, ref, resource, time, customer }) {
  if (kind === "appointment") {
    return renderSegment(lang, "appointmentReminderDraft", { ticket, resource, time: formatIST(time) });
  }
  if (kind === "warranty_due") {
    return renderSegment(lang, "warrantyDueDraft", { ticket, time: formatIST(time) });
  }
  if (kind === "refund_check") {
    return renderSegment(lang, "refundCheckDraft", { ticket, ref: ref || "REFUND" });
  }
  if (kind === "conversation_ended") {
    return renderSegment(lang, "conversationEndedDraft", { ticket });
  }
  if (kind === "call_ended") {
    return renderSegment(lang, "callEndedDraft", { ticket });
  }
  if (kind === "anniversary") {
    return renderSegment(lang, "anniversaryDraft", { customer: customer || "Tester" });
  }
  return `Update on ${ticket || customer || "Northstar"}. Reply here to continue.`;
}
