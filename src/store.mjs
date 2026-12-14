import { formatINR, formatIST, renderReply, renderSegment } from "./copy.mjs";
import {
  computeDue,
  DAY_MS,
  decideTurn,
  detectCues,
  HIGH_VALUE_PAISE,
  INTAKE_WINDOW_MS,
  normalizeText,
  QUEUE_SLA_MS,
  redactText,
  REOPEN_WINDOW_MS,
  summarizeLedger
} from "./policy.mjs";
import { ensureInitialized } from "./schema.mjs";
import { computeWindowStatus, processIncidentReport, runTick } from "./timers.mjs";
import { createSlotAdapter, listAvailableSlots, VALID_BOOKING_RESOURCES } from "./adapters/mock.mjs";
import {
  applyJourneyStep,
  deriveFlowRequestId,
  isGuidedIntent,
  JOURNEY_TTL_MS,
  validateEvidenceRef
} from "./journeys.mjs";
import {
  enqueueDispatch,
  evaluateWorkflowGraph,
  GRANT_CUTOFF_MS,
  hasActivePermission,
  renderProactiveDraft,
  VALID_DISPATCH_OUTCOMES
} from "./outbox.mjs";

const RECEIPT_SUPPRESS_MS = 10000;
const PASS_TTL_MS = 30 * 60000;
const PASS_RATE_LIMIT = 12;
const STORE_RATE_LIMIT = 60;
const INVALID_PASS_RATE_LIMIT = 12;
const ANON_RATE_LIMIT = 20;

class ReadbackMismatchError extends Error {
  constructor(message) {
    super(message);
    this.name = "ReadbackMismatchError";
  }
}

export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createCryptoHelpers() {
  return {
    formatINR,
    formatIST,
    newHex12() {
      const bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    },
    newHex32() {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    },
    newNonce() {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return String(100000 + (buf[0] % 900000));
    }
  };
}

function parseJson(raw, fallback = null) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function isoOrNull(ms) {
  return typeof ms === "number" ? new Date(ms).toISOString() : null;
}

function addReason(raw, code) {
  const arr = parseJson(raw, []);
  if (!arr.includes(code)) arr.push(code);
  return JSON.stringify(arr);
}

/**
 * Check rate-limit counters in SQLite meta table inside a transaction.
 */
function checkAndIncrementRateLimit(sql, key, limit, minuteBucket) {
  const metaKey = `ratelimit:${key}:${minuteBucket}`;
  const existing = sql.exec("SELECT value FROM meta WHERE key = ?", metaKey).toArray();
  const count = existing.length > 0 ? Number(existing[0].value) : 0;
  if (count >= limit) {
    return false;
  }
  sql.exec("INSERT OR REPLACE INTO meta VALUES (?, ?)", metaKey, String(count + 1));
  return true;
}

/**
 * Re-verify stored proof against current SQLite records and event log.
 */
export function compareProofWithFreshRead(sql, caseRow, proof) {
  if (!proof || typeof proof !== "object") return false;
  if (caseRow.order_id) {
    const order = sql.exec("SELECT * FROM orders WHERE id = ?", caseRow.order_id).toArray()[0] ?? null;
    if (!order || order.customer !== caseRow.customer) return false;
    if (proof.orderVersion != null && order.version !== proof.orderVersion) return false;

    if (proof.type === "TRACK") {
      if (["status", "scan", "eta"].some(k => Object.hasOwn(proof.snapshot, k) && order[k] !== proof.snapshot[k])) return false;
    } else if (proof.type === "CANCEL") {
      if (order.status !== "CANCELLED") return false;
      const refund = sql
        .exec("SELECT * FROM ledger WHERE id = ? AND order_id = ?", proof.snapshot?.refundId ?? "", order.id)
        .toArray()[0] ?? null;
      if (!refund || refund.kind !== "REFUND" || refund.amount !== proof.snapshot.amount || refund.status !== "PENDING") return false;
    } else if (proof.type === "RETURN") {
      const ret = sql
        .exec("SELECT * FROM returns WHERE order_id = ? AND id = ?", order.id, proof.snapshot?.returnId ?? "")
        .toArray()[0] ?? null;
      if (!ret || ret.status !== proof.snapshot?.status) return false;
    } else if (proof.type === "LEDGER" || proof.type === "BILLING") {
      const ledger = sql.exec("SELECT * FROM ledger WHERE order_id = ? ORDER BY id ASC", order.id).toArray();
      const summary = summarizeLedger(order, ledger);
      if (summary.settledChargeSum !== proof.snapshot?.paid || summary.settledRefundSum !== proof.snapshot?.settled ||
          summary.pendingRefundSum !== (proof.snapshot?.pending ?? 0) ||
          JSON.stringify(summary.refs) !== JSON.stringify(proof.snapshot?.refs)) {
        return false;
      }
    }
  }

  if (typeof proof.eventSeq === "number") {
    const invalidations = sql
      .exec(
        "SELECT seq FROM events WHERE ticket = ? AND seq >= ? AND kind IN ('REOPENED', 'PROOF_INVALIDATED', 'FAILED_REPLACEMENT')",
        caseRow.id,
        proof.eventSeq
      )
      .toArray();
    if (invalidations.length > 0) return false;
  }

  return true;
}

function buildPacket(sql, ticketId) {
  const c = sql.exec("SELECT * FROM cases WHERE id = ?", ticketId).toArray()[0] ?? null;
  if (!c) return null;

  let customerAlias = "Unverified";
  if (c.customer) {
    const cust = sql.exec("SELECT alias FROM customers WHERE id = ?", c.customer).toArray()[0] ?? null;
    if (cust) customerAlias = cust.alias;
  }

  const order = c.order_id
    ? sql.exec("SELECT * FROM orders WHERE id = ?", c.order_id).toArray()[0] ?? null
    : null;
  const ledger = c.order_id
    ? sql.exec("SELECT * FROM ledger WHERE order_id = ? ORDER BY id ASC", c.order_id).toArray()
    : [];
  const returnRow = c.order_id
    ? sql.exec("SELECT * FROM returns WHERE order_id = ?", c.order_id).toArray()[0] ?? null
    : null;
  const incident = c.incident
    ? sql.exec("SELECT * FROM incidents WHERE id = ?", c.incident).toArray()[0] ?? null
    : null;

  const events = sql
    .exec("SELECT * FROM events WHERE ticket = ? ORDER BY seq ASC", c.id)
    .toArray();
  const alerts = sql
    .exec("SELECT * FROM alerts WHERE ticket = ? ORDER BY at DESC", c.id)
    .toArray();
  const evidenceItems = sql
    .exec("SELECT * FROM evidence WHERE ticket = ? ORDER BY created ASC", c.id)
    .toArray();
  const appointments = sql
    .exec("SELECT * FROM appointments WHERE ticket = ? ORDER BY starts ASC", c.id)
    .toArray();
  const activeJourney = sql
    .exec("SELECT id, channel, step, version, expires FROM journey WHERE ticket = ? ORDER BY expires DESC LIMIT 1", c.id)
    .toArray()[0] ?? null;
  const permissions = c.customer
    ? sql.exec("SELECT channel, purpose, granted, recorded, expires FROM permission WHERE customer = ?", c.customer).toArray()
    : [];
  const dispatchRows = sql
    .exec("SELECT id, ticket, kind, channel, due, status, reason, updated FROM dispatch WHERE ticket = ? ORDER BY updated DESC", c.id)
    .toArray();

  const lastInboundEvent = sql
    .exec("SELECT at FROM events WHERE ticket = ? AND actor = 'customer' AND kind IN ('TURN', 'CUSTOMER_INBOUND') ORDER BY seq DESC LIMIT 1", c.id)
    .toArray()[0] ?? null;
  let channel = activeJourney?.channel || "whatsapp";
  let source = "whatsapp";
  for (const ev of events) {
    const d = parseJson(ev.detail, {});
    if (d?.channel) channel = d.channel;
    if (d?.source) source = d.source;
  }

  const evidence = [];
  if (order) {
    evidence.push(`Order ${order.id} (${order.model}) ${order.status} ${order.total}`);
  }
  for (const row of ledger) {
    evidence.push(`${row.id} ${row.status} ${row.amount}`);
  }
  if (returnRow) {
    evidence.push(`${returnRow.id} ${returnRow.status}`);
  }
  for (const ev of events) {
    const d = parseJson(ev.detail, {});
    if (d && d.evidence) {
      const marker = `${d.evidence} in Inbox, unreviewed`;
      if (!evidence.includes(marker)) evidence.push(marker);
    }
  }

  const actions = [];
  const formattedEvents = [];
  let manualVerified = false;
  let manualVerifiedAt = null;
  let manualVerifiedRef = null;

  for (const ev of events) {
    const d = parseJson(ev.detail, {});
    if (ev.kind === "MANUAL_VERIFIED") {
      manualVerified = true;
      manualVerifiedAt = isoOrNull(ev.at);
      manualVerifiedRef = d?.reference ?? null;
    }
    if (Array.isArray(d?.actionsLog)) {
      for (const act of d.actionsLog) {
        if (!actions.includes(act)) actions.push(act);
      }
    } else if (ev.kind !== "TURN" && ev.kind !== "NOTE") {
      actions.push(`${ev.kind}`);
    }
    formattedEvents.push({
      seq: ev.seq,
      at: new Date(ev.at).toISOString(),
      actor: ev.actor,
      kind: ev.kind,
      text: d?.text ?? d?.outcome ?? d?.summary ?? ev.kind,
      detail: d
    });
  }

  let next = "Review case details before taking action.";
  if (c.state === "CLOSED") {
    next = "Case is closed with verified proof and explicit customer confirmation.";
  } else if (c.owner === "HUMAN" && !manualVerified) {
    next = "Verify MANUAL mode in Inbox or simulator, then claim the case before replying.";
  } else if (c.state === "QUEUED" && manualVerified) {
    next = "Claim the ticket to begin working and preserve the current deadline.";
  } else if (c.state === "WORKING") {
    next = "Inspect evidence, send an update in Inbox if needed, and record a verified result before asking for FIXED confirmation.";
  } else if (c.state === "VERIFY_CUSTOMER") {
    next = `Await explicit customer reply FIXED ${c.id} after current proof before closing.`;
  }

  return {
    ticket: c.id,
    version: c.version,
    customer: customerAlias,
    lang: c.lang,
    order: c.order_id,
    related: c.related,
    issue: c.issue,
    queue: c.queue,
    owner: c.owner,
    state: c.state,
    reasons: parseJson(c.reasons, []),
    due: isoOrNull(c.due),
    overdue: c.overdue,
    incident: incident
      ? {
          id: incident.id,
          signature: incident.signature,
          opened: isoOrNull(incident.opened),
          restored: isoOrNull(incident.restored),
          reference: incident.reference
        }
      : null,
    proof: parseJson(c.proof, null),
    manualVerified,
    manualVerifiedAt,
    manualVerifiedRef,
    timestamps: {
      created: isoOrNull(c.created),
      updated: isoOrNull(c.updated),
      escalated: isoOrNull(c.escalated),
      claimed: isoOrNull(c.claimed),
      firstReply: isoOrNull(c.first_reply),
      closed: isoOrNull(c.closed)
    },
    evidence,
    actions,
    events: formattedEvents,
    alerts: alerts.map((a) => ({
      key: a.key,
      kind: a.kind,
      draft: a.draft,
      at: new Date(a.at).toISOString(),
      status: a.status
    })),
    channel,
    source,
    lastInbound: lastInboundEvent ? new Date(lastInboundEvent.at).toISOString() : null,
    evidenceItems: evidenceItems.map((e) => ({
      id: e.id,
      kind: e.kind,
      origin: e.origin,
      ref: e.ref,
      review: e.review,
      created: new Date(e.created).toISOString()
    })),
    appointments: appointments.map((a) => ({
      id: a.id,
      resource: a.resource,
      starts: new Date(a.starts).toISOString(),
      label: formatIST(a.starts),
      state: a.state,
      expires: isoOrNull(a.expires),
      externalRef: a.external_ref
    })),
    journey: activeJourney
      ? {
          id: activeJourney.id,
          channel: activeJourney.channel,
          step: activeJourney.step,
          version: activeJourney.version,
          expires: new Date(activeJourney.expires).toISOString()
        }
      : null,
    permissions: permissions.map((p) => ({
      channel: p.channel,
      purpose: p.purpose,
      granted: Boolean(p.granted),
      recorded: new Date(p.recorded).toISOString(),
      expires: new Date(p.expires).toISOString()
    })),
    dispatch: dispatchRows.map((d) => ({
      id: d.id,
      kind: d.kind,
      channel: d.channel,
      due: new Date(d.due).toISOString(),
      status: d.status,
      reason: d.reason,
      updated: new Date(d.updated).toISOString()
    })),
    transcriptNote: "Authoritative WhatsApp transcripts and original media remain in Inbox; missing turns are not inferred.",
    next
  };
}

export class StoreCore {
  constructor(sql, options = {}) {
    this.sql = sql;
    this.now = options.now ?? (() => Date.now());
    this.helpers = options.helpers ?? createCryptoHelpers();
    this.faultFlags = options.faultFlags ?? {};
  }

  init() {
    const tNow = this.now();
    this.sql.transactionSync(() => ensureInitialized(this.sql, tNow));
  }

  getHealth() {
    if (this.faultFlags.dbThrow) {
      throw new Error("Simulated storage outage");
    }
    const tNow = this.now();
    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const mode = this.sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;
      return { ok: true, mode };
    });
  }

  async issuePass(customer) {
    if (!/^[A-E]$/.test(customer)) {
      return { status: 400, error: "BAD_INPUT" };
    }
    const pass = this.helpers.newHex12();
    const digest = await sha256Hex(pass);
    const tNow = this.now();
    const expires = tNow + PASS_TTL_MS;

    this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      this.sql.exec("UPDATE passes SET revoked = 1 WHERE customer = ? AND revoked = 0", customer);
      this.sql.exec(
        "INSERT INTO passes (digest, customer, expires, revoked) VALUES (?, ?, ?, 0)",
        digest,
        customer,
        expires
      );
    });

    return {
      status: 200,
      body: {
        pass,
        expires: new Date(expires).toISOString()
      }
    };
  }

  setMode(mode) {
    if (mode !== "PAUSED" && mode !== "ACTIVE") {
      return { status: 400, error: "BAD_INPUT" };
    }
    const tNow = this.now();
    this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      this.sql.exec("INSERT OR REPLACE INTO meta VALUES ('mode', ?)", mode);
      if (mode === "PAUSED") {
        this.sql.exec("UPDATE passes SET revoked = 1 WHERE revoked = 0");
        this.sql.exec("DELETE FROM journey");
        this.sql.exec("UPDATE channel_link SET used = COALESCE(used, ?) WHERE used IS NULL", tNow);
        this.sql.exec(
          "UPDATE dispatch SET status = 'HELD', reason = 'PAUSED', updated = ? WHERE status = 'DRAFT'",
          tNow
        );
        this.sql.exec(
          `UPDATE cases
           SET challenge = NULL,
               state = CASE WHEN state = 'NEED_CONFIRM' THEN 'NEED_INFO' ELSE state END,
               need = CASE WHEN state = 'NEED_CONFIRM' THEN 'CLARIFY' ELSE need END,
               updated = ?,
               version = version + 1
           WHERE challenge IS NOT NULL OR state = 'NEED_CONFIRM'`,
          tNow
        );
      }
    });
    return { status: 200, body: { mode } };
  }

  tick() {
    if (this.faultFlags.dbThrow) {
      throw new Error("Simulated storage outage");
    }
    const tNow = this.now();
    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      return runTick(this.sql, tNow, this.helpers);
    });
  }

  getQueue({ page = 1 } = {}) {
    const p = Number.isInteger(page) && page >= 1 ? page : 1;
    const offset = (p - 1) * 20;
    const tNow = this.now();

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const mode = this.sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;
      const lastTickRow = this.sql.exec("SELECT value FROM meta WHERE key = 'lastTick'").toArray()[0] ?? null;
      const overdueCount = this.sql
        .exec("SELECT COUNT(*) AS c FROM cases WHERE state != 'CLOSED' AND overdue > 0")
        .one().c;
      const totalCases = this.sql.exec("SELECT COUNT(*) AS c FROM cases").one().c;

      const cases = this.sql
        .exec(
          `SELECT c.*,
             EXISTS(SELECT 1 FROM events e WHERE e.ticket = c.id AND e.kind = 'MANUAL_VERIFIED') AS manual_verified
           FROM cases c
           ORDER BY
             (CASE WHEN c.state != 'CLOSED' AND c.overdue > 0 THEN 0 ELSE 1 END) ASC,
             (CASE WHEN c.state = 'CLOSED' THEN 1 ELSE 0 END) ASC,
             (CASE WHEN c.due IS NULL THEN 1 ELSE 0 END) ASC,
             c.due ASC,
             c.created ASC,
             c.id ASC
           LIMIT 20 OFFSET ?`,
          offset
        )
        .toArray()
        .map((c) => ({
          ticket: c.id,
          customer: c.customer ? `Tester ${c.customer}` : "Unverified",
          order: c.order_id,
          lang: c.lang,
          intent: c.intent,
          queue: c.queue,
          owner: c.owner,
          state: c.state,
          overdue: c.overdue,
          due: isoOrNull(c.due),
          manualVerified: Boolean(c.manual_verified),
          incident: c.incident,
          reopenCount: c.reopen_count,
          created: isoOrNull(c.created),
          updated: isoOrNull(c.updated)
        }));

      const incidents = this.sql
        .exec("SELECT * FROM incidents WHERE restored IS NULL ORDER BY opened DESC")
        .toArray()
        .map((inc) => ({
          id: inc.id,
          signature: inc.signature,
          opened: isoOrNull(inc.opened)
        }));

      const alerts = this.sql
        .exec("SELECT * FROM alerts WHERE status IN ('OPEN', 'HELD') ORDER BY at DESC LIMIT 50")
        .toArray()
        .map((a) => ({
          key: a.key,
          ticket: a.ticket,
          kind: a.kind,
          draft: a.draft,
          at: isoOrNull(a.at),
          status: a.status
        }));

      const dispatch = this.sql
        .exec("SELECT id, ticket, kind, channel, due, status, reason, updated FROM dispatch ORDER BY updated DESC LIMIT 50")
        .toArray()
        .map((d) => ({
          id: d.id,
          ticket: d.ticket,
          kind: d.kind,
          channel: d.channel,
          due: new Date(d.due).toISOString(),
          status: d.status,
          reason: d.reason,
          updated: new Date(d.updated).toISOString()
        }));

      const appointments = this.sql
        .exec("SELECT id, ticket, resource, starts, state, expires, external_ref FROM appointments ORDER BY starts ASC LIMIT 50")
        .toArray()
        .map((a) => ({
          id: a.id,
          ticket: a.ticket,
          resource: a.resource,
          starts: new Date(a.starts).toISOString(),
          label: formatIST(a.starts),
          state: a.state,
          expires: isoOrNull(a.expires),
          externalRef: a.external_ref
        }));

      const permissions = this.sql
        .exec("SELECT customer, channel, purpose, granted, recorded, expires FROM permission ORDER BY recorded DESC LIMIT 50")
        .toArray()
        .map((perm) => ({
          customer: perm.customer,
          channel: perm.channel,
          purpose: perm.purpose,
          granted: Boolean(perm.granted),
          recorded: new Date(perm.recorded).toISOString(),
          expires: new Date(perm.expires).toISOString()
        }));

      return {
        status: 200,
        body: {
          mode,
          lastTick: lastTickRow ? isoOrNull(Number(lastTickRow.value)) : null,
          now: new Date(tNow).toISOString(),
          overdueCount,
          totalCases,
          page: p,
          pageSize: 20,
          incidents,
          alerts,
          cases,
          dispatch,
          appointments,
          permissions
        }
      };
    });
  }

  getCasePacket(ticketId) {
    const tNow = this.now();
    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const packet = buildPacket(this.sql, ticketId);
      if (!packet) return { status: 404, error: "NOT_FOUND" };
      return { status: 200, body: packet };
    });
  }

  executeOperatorCommand(ticketId, { command, version, requestId, detail = {} }) {
    const tNow = this.now();
    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const uniqueKey = `ops:${requestId}`;
      const existingOp = this.sql
        .exec("SELECT * FROM events WHERE unique_key = ?", uniqueKey)
        .toArray()[0] ?? null;

      if (existingOp) {
        const d = parseJson(existingOp.detail, {});
        if (existingOp.ticket !== ticketId || d?.command !== command) {
          return { status: 409, error: "CONFLICT" };
        }
        const packet = buildPacket(this.sql, ticketId);
        return packet ? { status: 200, body: packet } : { status: 404, error: "NOT_FOUND" };
      }

      const c = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticketId).toArray()[0] ?? null;
      if (!c) return { status: 404, error: "NOT_FOUND" };
      if (c.version !== version) return { status: 409, error: "CONFLICT" };

      if (command === "takeover") {
        const reason = typeof detail.reason === "string" ? detail.reason.trim() : "";
        if (!reason || reason.length > 100) return { status: 400, error: "BAD_INPUT" };
        if (c.state === "CLOSED") return { status: 409, error: "CONFLICT" };

        const newDue = computeDue(tNow, c.queue, c.due);
        const nextReasons = addReason(c.reasons, "OPERATOR_TAKEOVER");
        this.sql.exec(
          `UPDATE cases
           SET owner = 'HUMAN',
               state = 'QUEUED',
               challenge = NULL,
               escalated = COALESCE(escalated, ?),
               due = ?,
               reasons = ?,
               updated = ?,
               version = version + 1
           WHERE id = ?`,
          tNow,
          newDue,
          nextReasons,
          tNow,
          c.id
        );
        this.sql.exec("DELETE FROM journey WHERE ticket = ?", c.id);
        this.sql.exec(
          "UPDATE channel_link SET used = COALESCE(used, ?) WHERE ticket = ? AND destination NOT LIKE 'session-%'",
          tNow,
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'OPERATOR_TAKEOVER', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({ command, reason: redactText(reason), actionsLog: ["Operator took over case"] }),
          uniqueKey
        );
      } else if (command === "manual_verified") {
        const reference = typeof detail.reference === "string" ? detail.reference.trim() : "";
        if (!reference || reference.length > 100) return { status: 400, error: "BAD_INPUT" };
        if (c.owner !== "HUMAN" || c.state === "CLOSED") return { status: 409, error: "CONFLICT" };

        this.sql.exec(
          "UPDATE cases SET updated = ?, version = version + 1 WHERE id = ?",
          tNow,
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'MANUAL_VERIFIED', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({ command, reference, actionsLog: [`Verified MANUAL mode (${reference})`] }),
          uniqueKey
        );
      } else if (command === "claim") {
        if (Object.keys(detail).length > 0) return { status: 400, error: "BAD_INPUT" };
        if (c.owner !== "HUMAN" || c.state !== "QUEUED") return { status: 409, error: "CONFLICT" };
        const verified = this.sql
          .exec("SELECT seq FROM events WHERE ticket = ? AND kind = 'MANUAL_VERIFIED' LIMIT 1", c.id)
          .toArray();
        if (verified.length === 0) return { status: 409, error: "CONFLICT" };

        this.sql.exec(
          "UPDATE cases SET state = 'WORKING', claimed = COALESCE(claimed, ?), updated = ?, version = version + 1 WHERE id = ?",
          tNow,
          tNow,
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'CLAIMED', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({ command, actionsLog: ["Claimed case in desk"] }),
          uniqueKey
        );
      } else if (command === "note") {
        const actor = detail.actor;
        const text = typeof detail.text === "string" ? detail.text.trim() : "";
        if ((actor !== "customer" && actor !== "operator") || !text || text.length > 1000) {
          return { status: 400, error: "BAD_INPUT" };
        }
        const storedActor = actor === "customer" ? "customer" : "demo-operator";
        this.sql.exec(
          "UPDATE cases SET updated = ?, version = version + 1 WHERE id = ?",
          tNow,
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, ?, 'NOTE', ?, ?)",
          c.id,
          tNow,
          storedActor,
          JSON.stringify({ command, text: redactText(text), source: "operator_note" }),
          uniqueKey
        );
      } else if (command === "sent") {
        const text = typeof detail.text === "string" ? detail.text.trim() : "";
        const reference = typeof detail.reference === "string" ? detail.reference.trim() : "";
        if (!text || text.length > 1000 || !reference || reference.length > 100) {
          return { status: 400, error: "BAD_INPUT" };
        }
        if (c.owner !== "HUMAN" || c.state === "CLOSED") return { status: 409, error: "CONFLICT" };

        const nextDue = tNow + (QUEUE_SLA_MS[c.queue] ?? QUEUE_SLA_MS.SUPPORT);
        this.sql.exec(
          `UPDATE cases
           SET first_reply = COALESCE(first_reply, ?),
               overdue = 0,
               due = ?,
               updated = ?,
               version = version + 1
           WHERE id = ?`,
          tNow,
          nextDue,
          tNow,
          c.id
        );
        this.sql.exec(
          "UPDATE alerts SET status = 'ACK' WHERE ticket = ? AND status IN ('OPEN', 'HELD')",
          c.id
        );
        this.sql.exec(
          "UPDATE dispatch SET status = 'SENT_MANUAL', reason = 'OPERATOR_SENT', updated = ? WHERE ticket = ? AND status IN ('DRAFT', 'HELD', 'SIMULATED', 'REVIEW')",
          tNow,
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'OPERATOR_SENT', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({
            command,
            text: redactText(text),
            reference,
            actionsLog: [`Sent manual reply (${reference})`]
          }),
          uniqueKey
        );
      } else if (command === "verify") {
        const reference = typeof detail.reference === "string" ? detail.reference.trim() : "";
        const outcome = typeof detail.outcome === "string" ? detail.outcome.trim() : "";
        if (!reference || reference.length > 100 || !outcome || outcome.length > 1000) {
          return { status: 400, error: "BAD_INPUT" };
        }
        if (c.owner !== "HUMAN" || c.state !== "WORKING") return { status: 409, error: "CONFLICT" };
        if (this.faultFlags.readbackMismatch) return { status: 409, error: "CONFLICT" };

        const order = c.order_id
          ? this.sql.exec("SELECT * FROM orders WHERE id = ?", c.order_id).toArray()[0] ?? null
          : null;
        const ledger = c.order_id
          ? this.sql.exec("SELECT * FROM ledger WHERE order_id = ? ORDER BY id ASC", c.order_id).toArray()
          : [];
        const returnRow = c.order_id
          ? this.sql.exec("SELECT * FROM returns WHERE order_id = ?", c.order_id).toArray()[0] ?? null
          : null;

        const sourceIds = [reference];
        if (order) sourceIds.push(order.id);
        for (const l of ledger) sourceIds.push(l.id);
        if (returnRow) sourceIds.push(returnRow.id);

        const evSeq = this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'PROOF_VERIFIED', ?, ?) RETURNING seq",
          c.id,
          tNow,
          JSON.stringify({
            command,
            reference,
            outcome: redactText(outcome),
            actionsLog: [`Verified outcome (${reference})`]
          }),
          uniqueKey
        ).one().seq;
        const proof = {
          type: "OPERATOR_VERIFIED",
          sourceIds,
          orderVersion: order?.version ?? null,
          reference,
          outcome: redactText(outcome),
          verifiedBy: "demo-operator",
          verifiedAt: tNow,
          eventSeq: evSeq
        };
        this.sql.exec(
          "UPDATE cases SET state = 'VERIFY_CUSTOMER', proof = ?, updated = ?, version = version + 1 WHERE id = ?",
          JSON.stringify(proof),
          tNow,
          c.id
        );
      } else if (command === "close") {
        const seq = detail.customerEventSeq;
        if (!Number.isInteger(seq) || seq < 1) return { status: 400, error: "BAD_INPUT" };
        if (c.state !== "VERIFY_CUSTOMER") return { status: 409, error: "CONFLICT" };

        const proof = parseJson(c.proof, null);
        if (!proof || this.faultFlags.readbackMismatch || !compareProofWithFreshRead(this.sql, c, proof)) {
          return { status: 409, error: "CONFLICT" };
        }

        const custEvent = this.sql
          .exec("SELECT * FROM events WHERE ticket = ? AND seq = ?", c.id, seq)
          .toArray()[0] ?? null;
        if (!custEvent || custEvent.actor !== "customer" || custEvent.seq <= (proof.eventSeq ?? 0)) {
          return { status: 409, error: "CONFLICT" };
        }
        const evDetail = parseJson(custEvent.detail, {});
        const evText = String(evDetail?.text ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");
        const fixedMatch = evText.match(/^FIXED\s+(RI-[0-9A-F]{12})[.! ]*$/i);
        if (!fixedMatch || fixedMatch[1].toUpperCase() !== c.id) {
          return { status: 409, error: "CONFLICT" };
        }

        this.sql.exec(
          "UPDATE cases SET state = 'CLOSED', closed = ?, due = NULL, overdue = 0, updated = ?, version = version + 1 WHERE id = ?",
          tNow,
          tNow,
          c.id
        );
        this.sql.exec(
          "UPDATE alerts SET status = 'DISMISSED' WHERE ticket = ? AND status IN ('OPEN', 'HELD')",
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'CLOSED', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({ command, customerEventSeq: seq, actionsLog: ["Closed case after verified proof and FIXED confirmation"] }),
          uniqueKey
        );
      } else if (command === "restore") {
        const reference = typeof detail.reference === "string" ? detail.reference.trim() : "";
        if (!reference || reference.length > 100) return { status: 400, error: "BAD_INPUT" };
        if (c.queue !== "SUPERVISOR" || c.owner !== "HUMAN" || !c.incident) {
          return { status: 409, error: "CONFLICT" };
        }
        const inc = this.sql.exec("SELECT * FROM incidents WHERE id = ?", c.incident).toArray()[0] ?? null;
        if (!inc || inc.restored !== null) return { status: 409, error: "CONFLICT" };

        this.sql.exec(
          "UPDATE incidents SET restored = ?, reference = ? WHERE id = ?",
          tNow,
          reference,
          inc.id
        );

        const [model, fault] = inc.signature.split(":");
        const affected = this.sql
          .exec("SELECT * FROM cases WHERE incident = ? AND state != 'CLOSED'", inc.id)
          .toArray();
        for (const a of affected) {
          const alertKey = `${inc.id}:${a.id}:RESTORED`;
          const win = computeWindowStatus(this.sql, a.id, tNow);
          const draft = renderSegment(a.lang, "incidentRestoredDraft", {
            model: model || "Device",
            fault: fault || "FAULT",
            ticket: a.id,
            ref: reference
          });
          this.sql.exec(
            "INSERT OR IGNORE INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'INCIDENT_RESTORED', ?, ?, ?)",
            alertKey,
            a.id,
            draft,
            tNow,
            win.eligible ? "OPEN" : "HELD"
          );
        }

        this.sql.exec(
          "UPDATE cases SET updated = ?, version = version + 1 WHERE id = ?",
          tNow,
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'INCIDENT_RESTORED', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({ command, incident: inc.id, reference, actionsLog: [`Restored incident ${inc.id} (${reference})`] }),
          uniqueKey
        );
      } else if (command === "reopen") {
        const seq = detail.customerEventSeq;
        if (!Number.isInteger(seq) || seq < 1) return { status: 400, error: "BAD_INPUT" };
        if (c.state !== "CLOSED" || c.closed == null) return { status: 409, error: "CONFLICT" };

        const custEvent = this.sql
          .exec("SELECT * FROM events WHERE ticket = ? AND seq = ?", c.id, seq)
          .toArray()[0] ?? null;
        if (!custEvent || custEvent.actor !== "customer" || custEvent.at < c.closed) {
          return { status: 409, error: "CONFLICT" };
        }
        if (custEvent.at - c.closed > REOPEN_WINDOW_MS) {
          return { status: 409, error: "CONFLICT" };
        }

        const newDue = computeDue(tNow, c.queue);
        const nextReasons = addReason(c.reasons, "REOPENED");
        this.sql.exec(
          `UPDATE cases
           SET state = 'QUEUED',
               owner = 'HUMAN',
               proof = NULL,
               challenge = NULL,
               closed = NULL,
               reopen_count = reopen_count + 1,
               due = ?,
               escalated = COALESCE(escalated, ?),
               reasons = ?,
               updated = ?,
               version = version + 1
           WHERE id = ?`,
          newDue,
          tNow,
          nextReasons,
          tNow,
          c.id
        );
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'REOPENED', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({ command, customerEventSeq: seq, actionsLog: ["Reopened closed case within 7-day window"] }),
          uniqueKey
        );
      } else {
        return { status: 400, error: "BAD_INPUT" };
      }

      const packet = buildPacket(this.sql, ticketId);
      return { status: 200, body: packet };
    });
  }

  async processTurn(input, { bypassPaused = false } = {}) {
    if (this.faultFlags.dbThrow) {
      return { status: 503, error: "UNAVAILABLE" };
    }

    const tNow = this.now();
    const passDigest = input.pass ? await sha256Hex(input.pass) : "";
    const normText = normalizeText(input.text);
    const redactedText = redactText(input.text, input.pass);
    const scope = passDigest || (input.ticket ? `intake:${input.ticket}` : "anon");
    const receiptKey = await sha256Hex(
      JSON.stringify([
        scope,
        normText,
        input.ticket,
        input.intent,
        input.lang,
        input.order,
        input.evidence,
        input.fault
      ])
    );

    try {
      return this.sql.transactionSync(() => {
        ensureInitialized(this.sql, tNow);

        if (!bypassPaused) {
          const mode = this.sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;
          if (mode === "PAUSED") {
            return { status: 503, error: "UNAVAILABLE" };
          }
        }

        const minuteBucket = Math.floor(tNow / 60000);
        if (!checkAndIncrementRateLimit(this.sql, "store", STORE_RATE_LIMIT, minuteBucket)) {
          return { status: 429, error: "THROTTLED" };
        }

        const passRow = passDigest
          ? this.sql.exec("SELECT * FROM passes WHERE digest = ?", passDigest).toArray()[0] ?? null
          : null;
        const validPass = Boolean(passRow && passRow.revoked === 0 && passRow.expires > tNow);
        const customer = validPass ? passRow.customer : null;

        if (input.pass && !validPass) {
          if (!checkAndIncrementRateLimit(this.sql, "invalid", INVALID_PASS_RATE_LIMIT, minuteBucket)) {
            return { status: 429, error: "THROTTLED" };
          }
        } else if (validPass) {
          if (!checkAndIncrementRateLimit(this.sql, `pass:${passDigest}`, PASS_RATE_LIMIT, minuteBucket)) {
            return { status: 429, error: "THROTTLED" };
          }
        } else {
          if (!checkAndIncrementRateLimit(this.sql, "anon", ANON_RATE_LIMIT, minuteBucket)) {
            return { status: 429, error: "THROTTLED" };
          }
        }

        // 10-second receipt deduplication
        const existingReceipt = this.sql
          .exec("SELECT * FROM receipts WHERE key = ?", receiptKey)
          .toArray()[0] ?? null;

        if (existingReceipt && tNow - existingReceipt.at <= RECEIPT_SUPPRESS_MS) {
          const recCase = existingReceipt.ticket
            ? this.sql.exec("SELECT * FROM cases WHERE id = ?", existingReceipt.ticket).toArray()[0] ?? null
            : null;
          const scopeMatches = !recCase || recCase.customer === null || recCase.customer === customer;
          if (scopeMatches) {
            return {
              status: 200,
              body: {
                ticket: recCase?.id ?? "",
                state: recCase?.state ?? "OPEN",
                directive: "SILENT",
                due: recCase ? isoOrNull(recCase.due) : null,
                reply: "",
                duplicate: true
              }
            };
          }
        }

        const cues = detectCues(input.text, input.intent, input.evidence, input.fault);
        let currentCase = this.#findScopedCase({
          customer,
          validPass,
          input,
          cues,
          tNow
        });

        const explicitOrder = input.order || cues.extractedOrder;
        if (currentCase?.owner === "AI" && currentCase.order_id && explicitOrder &&
            currentCase.order_id !== explicitOrder && !cues.confirmCode && !cues.fixedTicket) {
          // An unrelated order must never replace the ticket's original subject.
          currentCase = null;
        }

        // Replay protection after challenge consumption / restart (T04)
        if (
          validPass &&
          currentCase &&
          currentCase.owner === "AI" &&
          currentCase.challenge === null &&
          cues.confirmCode
        ) {
          const ord = input.order || cues.extractedOrder || currentCase.order_id || "";
          if (ord) {
            const existingEffect = this.sql
              .exec(
                "SELECT * FROM effects WHERE ticket = ? AND key IN (?, ?)",
                currentCase.id,
                `cancel:${ord}`,
                `return:${ord}`
              )
              .toArray()[0] ?? null;
            if (existingEffect) {
              const effRes = parseJson(existingEffect.result, {});
              if (effRes?.nonce === cues.confirmCode) {
                const segs = existingEffect.action === "CANCEL"
                  ? [
                      { key: "cancelled", vars: { order: ord, ref: effRes.refundId } },
                      { key: "verification", vars: { ticket: currentCase.id } }
                    ]
                  : [
                      { key: "returnLogged", vars: { ref: effRes.returnId } },
                      { key: "verification", vars: { ticket: currentCase.id } }
                    ];
                const body = {
                  ticket: currentCase.id,
                  state: currentCase.state,
                  directive: "REPLY",
                  due: isoOrNull(currentCase.due),
                  reply: renderReply({
                    lang: currentCase.lang,
                    ticket: currentCase.id,
                    due: currentCase.due,
                    omitDue: currentCase.state === "CLOSED",
                    segments: segs
                  }),
                  duplicate: true
                };
                return { status: 200, body };
              }
            }
          }
        }

        // Only read order/ledger if pass is verified
        const resolvedOrderId = validPass
          ? (input.order || cues.extractedOrder || currentCase?.order_id || "")
          : "";
        let order = null;
        let ledger = [];
        let returnRow = null;
        let activeIncident = null;

        if (validPass && resolvedOrderId) {
          order = this.sql
            .exec("SELECT * FROM orders WHERE id = ? AND customer = ?", resolvedOrderId, customer)
            .toArray()[0] ?? null;
          if (order) {
            ledger = this.sql
              .exec("SELECT * FROM ledger WHERE order_id = ? ORDER BY id ASC", order.id)
              .toArray();
            returnRow = this.sql
              .exec("SELECT * FROM returns WHERE order_id = ?", order.id)
              .toArray()[0] ?? null;
            activeIncident = this.sql
              .exec("SELECT * FROM incidents WHERE signature = ? AND restored IS NULL", `${order.model}:OFFLINE`)
              .toArray()[0] ?? null;
          }
        }

        const decision = decideTurn({
          now: tNow,
          input,
          auth: { hasPass: Boolean(input.pass), validPass, customer, passDigest },
          currentCase,
          snapshot: {
            order,
            ledger,
            returnRow,
            activeIncident,
            proofCurrent: Boolean(cues.fixedTicket && currentCase &&
              (!currentCase.order_id || currentCase.order_id === order?.id) &&
              compareProofWithFreshRead(this.sql, currentCase, parseJson(currentCase.proof, null))),
            faultFlags: this.faultFlags
          },
          helpers: this.helpers
        });

        let ticketId = decision.reopenTicketId ?? (currentCase && !decision.relatedCaseId ? currentCase.id : null);
        if (!ticketId) {
          while (true) {
            const candidate = "RI-" + this.helpers.newHex12();
            const exists = this.sql.exec("SELECT id FROM cases WHERE id = ?", candidate).toArray();
            if (exists.length === 0) {
              ticketId = candidate;
              break;
            }
          }
        }

        // Execute approved mutations inside the same transaction
        let finalState = decision.nextState;
        let finalProof = decision.proof;
        let finalSegments = decision.segments;
        let isDuplicateEffect = false;
        let extraEffectAction = null;

        if (decision.approvedAction?.type === "EXECUTE_CANCEL") {
          const { orderId, orderVersion, nonce } = decision.approvedAction;
          const effectKey = `cancel:${orderId}`;
          const existingEffect = this.sql
            .exec("SELECT * FROM effects WHERE key = ?", effectKey)
            .toArray()[0] ?? null;

          if (existingEffect) {
            const effData = parseJson(existingEffect.result, {});
            isDuplicateEffect = true;
            finalState = "VERIFY_CUSTOMER";
            finalSegments = [
              { key: "cancelled", vars: { order: orderId, ref: effData.refundId } },
              { key: "verification", vars: { ticket: ticketId } }
            ];
            const freshOrder = this.sql.exec("SELECT * FROM orders WHERE id = ?", orderId).one();
            const freshLedger = this.sql.exec("SELECT * FROM ledger WHERE order_id = ? ORDER BY id ASC", orderId).toArray();
            finalProof = {
              type: "CANCEL",
              sourceIds: [orderId, effData.refundId],
              orderVersion: freshOrder.version,
              snapshot: { status: freshOrder.status, refundId: effData.refundId, amount: effData.amount },
              verifiedAt: tNow
            };
          } else {
            const updatedOrder = this.sql
              .exec(
                "UPDATE orders SET status = 'CANCELLED', version = version + 1 WHERE id = ? AND version = ? RETURNING *",
                orderId,
                orderVersion
              )
              .toArray();
            if (updatedOrder.length !== 1) {
              throw new ReadbackMismatchError("Order version changed during cancel mutation");
            }
            const refundId = "RF-" + this.helpers.newHex12();
            this.sql.exec(
              "INSERT INTO ledger (id, order_id, kind, amount, status, effect_key) VALUES (?, ?, 'REFUND', ?, 'PENDING', ?)",
              refundId,
              orderId,
              order.total,
              effectKey
            );
            this.sql.exec(
              "INSERT INTO effects (key, ticket, action, result, at) VALUES (?, ?, 'CANCEL', ?, ?)",
              effectKey,
              ticketId,
              JSON.stringify({ refundId, amount: order.total, nonce }),
              tNow
            );

            // Mandatory fresh SQL read-back before constructing proof
            const checkOrder = this.sql.exec("SELECT * FROM orders WHERE id = ?", orderId).toArray()[0] ?? null;
            const checkRefund = this.sql
              .exec("SELECT * FROM ledger WHERE effect_key = ?", effectKey)
              .toArray()[0] ?? null;
            if (
              this.faultFlags.readbackMismatch ||
              !checkOrder ||
              checkOrder.status !== "CANCELLED" ||
              checkOrder.version !== orderVersion + 1 ||
              !checkRefund ||
              checkRefund.status !== "PENDING" ||
              checkRefund.amount !== order.total
            ) {
              throw new ReadbackMismatchError("Read-back verification failed after cancellation");
            }

            finalState = "VERIFY_CUSTOMER";
            finalSegments = [
              { key: "cancelled", vars: { order: orderId, ref: refundId } },
              { key: "verification", vars: { ticket: ticketId } }
            ];
            finalProof = {
              type: "CANCEL",
              sourceIds: [orderId, refundId],
              orderVersion: checkOrder.version,
              snapshot: { status: checkOrder.status, refundId, amount: checkRefund.amount },
              verifiedAt: tNow
            };
            extraEffectAction = `Cancelled ${orderId}; pending reversal ${refundId}`;
          }
        } else if (decision.approvedAction?.type === "EXECUTE_RETURN") {
          const { orderId, orderVersion, nonce } = decision.approvedAction;
          const effectKey = `return:${orderId}`;
          const existingEffect = this.sql
            .exec("SELECT * FROM effects WHERE key = ?", effectKey)
            .toArray()[0] ?? null;

          if (existingEffect) {
            const effData = parseJson(existingEffect.result, {});
            isDuplicateEffect = true;
            finalState = "VERIFY_CUSTOMER";
            finalSegments = [
              { key: "returnLogged", vars: { ref: effData.returnId } },
              { key: "verification", vars: { ticket: ticketId } }
            ];
            const checkRet = this.sql.exec("SELECT * FROM returns WHERE order_id = ?", orderId).one();
            finalProof = {
              type: "RETURN",
              sourceIds: [orderId, effData.returnId],
              orderVersion,
              snapshot: { returnId: checkRet.id, status: checkRet.status },
              verifiedAt: tNow
            };
          } else {
            const checkOrder = this.sql.exec(
              "UPDATE orders SET version = version + 1 WHERE id = ? AND version = ? RETURNING *",
              orderId, orderVersion
            ).toArray()[0] ?? null;
            if (!checkOrder || checkOrder.version !== orderVersion + 1) {
              throw new ReadbackMismatchError("Order version changed during return creation");
            }
            const retId = "RET-" + this.helpers.newHex12();
            this.sql.exec(
              "INSERT INTO returns (id, order_id, status, effect_key) VALUES (?, ?, 'REQUESTED', ?)",
              retId,
              orderId,
              effectKey
            );
            this.sql.exec(
              "INSERT INTO effects (key, ticket, action, result, at) VALUES (?, ?, 'RETURN', ?, ?)",
              effectKey,
              ticketId,
              JSON.stringify({ returnId: retId, nonce }),
              tNow
            );

            const readBackRet = this.sql.exec("SELECT * FROM returns WHERE effect_key = ?", effectKey).toArray()[0] ?? null;
            if (this.faultFlags.readbackMismatch || !readBackRet || readBackRet.id !== retId || readBackRet.status !== "REQUESTED") {
              throw new ReadbackMismatchError("Read-back verification failed after return creation");
            }

            finalState = "VERIFY_CUSTOMER";
            finalSegments = [
              { key: "returnLogged", vars: { ref: retId } },
              { key: "verification", vars: { ticket: ticketId } }
            ];
            finalProof = {
              type: "RETURN",
              sourceIds: [orderId, retId],
              orderVersion: checkOrder.version,
              snapshot: { returnId: retId, status: readBackRet.status },
              verifiedAt: tNow
            };
            extraEffectAction = `Created return request ${retId} for ${orderId}`;
          }
        }

        // Write or update case row
        const isExistingRow = Boolean(currentCase && (!decision.relatedCaseId || decision.reopenTicketId));
        const preserveVersion = decision.approvedAction?.type === "PRESERVE_VERSION";
        const newVersion = isExistingRow
          ? (preserveVersion ? currentCase.version : currentCase.version + 1)
          : 1;
        const verifiedOrderForRow = isExistingRow && currentCase.order_id
          ? currentCase.order_id : order?.id ?? null;
        const ownerCustomer = validPass ? customer : (isExistingRow ? currentCase.customer : null);
        const storedIntent = isExistingRow && (input.intent === "confirm" || input.intent === "decline" || input.intent === "fixed" || input.intent === "unknown")
          ? currentCase.intent
          : (input.intent === "unknown" && decision.approvedAction ? currentCase?.intent ?? input.intent : input.intent);

        if (!isExistingRow) {
          this.sql.exec(
            `INSERT INTO cases (
              id, customer, order_id, related, intent, lang, issue, state, owner, queue,
              attempts, need, reasons, proof, challenge, incident, version,
              created, updated, due, overdue, escalated, claimed, first_reply, closed, reopen_count
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,NULL,NULL,?,?)`,
            ticketId,
            ownerCustomer,
            verifiedOrderForRow,
            decision.relatedCaseId,
            storedIntent,
            input.lang,
            decision.issueSummary,
            finalState,
            decision.owner,
            decision.queue,
            decision.attempts,
            decision.need,
            JSON.stringify(decision.reasons),
            finalProof ? JSON.stringify(finalProof) : null,
            decision.challenge ? JSON.stringify(decision.challenge) : null,
            activeIncident?.id ?? null,
            1,
            tNow,
            tNow,
            decision.due,
            decision.escalated,
            decision.closed,
            decision.reopenCount
          );
        } else {
          this.sql.exec(
            `UPDATE cases
             SET customer = ?,
                 order_id = ?,
                 lang = ?,
                 issue = ?,
                 state = ?,
                 owner = ?,
                 queue = ?,
                 attempts = ?,
                 need = ?,
                 reasons = ?,
                 proof = ?,
                 challenge = ?,
                 version = ?,
                 updated = ?,
                 due = ?,
                 escalated = ?,
                 closed = ?,
                 reopen_count = ?
             WHERE id = ?`,
            ownerCustomer,
            verifiedOrderForRow,
            input.lang,
            decision.issueSummary,
            finalState,
            decision.owner,
            decision.queue,
            decision.attempts,
            decision.need,
            JSON.stringify(decision.reasons),
            finalProof ? JSON.stringify(finalProof) : null,
            decision.challenge ? JSON.stringify(decision.challenge) : null,
            newVersion,
            tNow,
            decision.due,
            decision.escalated,
            decision.closed,
            decision.reopenCount,
            ticketId
          );
        }

        // Append customer turn event
        const turnKind = decision.approvedAction?.type === "OPT_OUT" ? "OPT_OUT" : "TURN";
        const turnDetail = {
          text: redactedText,
          intent: input.intent,
          lang: input.lang
        };
        if (input.evidence) turnDetail.evidence = input.evidence;
        if (input.fault) turnDetail.fault = input.fault;

        const turnSeq = this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', ?, ?, NULL) RETURNING seq",
          ticketId,
          tNow,
          turnKind,
          JSON.stringify(turnDetail)
        ).one().seq;

        if (decision.invalidateProof) {
          this.sql.exec(
            "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'PROOF_INVALIDATED', ?, NULL)",
            ticketId,
            tNow,
            JSON.stringify({ reason: decision.reasons[decision.reasons.length - 1] ?? "INVALIDATED" })
          );
        }

        // Resolve segment placeholders with actual ticket ID
        const renderedSegments = finalSegments.map((s) => ({
          key: s.key,
          vars: s.vars
            ? Object.fromEntries(
                Object.entries(s.vars).map(([k, v]) => [k, v === "{ticket}" ? ticketId : v])
              )
            : {}
        }));

        // Build response first for non-silent turns (re-checked after incident attachment)
        let finalRow = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticketId).one();
        let finalDirective = decision.directive;

        const actionsLog = [...decision.actionsLog];
        if (extraEffectAction) actionsLog.push(extraEffectAction);

        const isNewProof = Boolean(finalProof && finalProof.eventSeq == null);
        const aiKind = isNewProof
          ? "PROOF_VERIFIED"
          : (decision.reopenTicketId ? "REOPENED" : (decision.owner === "HUMAN" ? "HANDOFF" : "AI_TURN"));

        if (actionsLog.length > 0 || isNewProof || decision.owner === "HUMAN") {
          const aiSeq = this.sql.exec(
            "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'ai', ?, ?, NULL) RETURNING seq",
            ticketId,
            tNow,
            aiKind,
            JSON.stringify({
              state: finalState,
              directive: finalDirective,
              actionsLog,
              turnSeq
            })
          ).one().seq;
          if (isNewProof) {
            finalProof.eventSeq = aiSeq;
            this.sql.exec(
              "UPDATE cases SET proof = ? WHERE id = ?",
              JSON.stringify(finalProof),
              ticketId
            );
          }
        }

        if (finalState === "CLOSED") {
          this.sql.exec(
            "UPDATE alerts SET status = 'DISMISSED' WHERE ticket = ? AND status IN ('OPEN', 'HELD')",
            ticketId
          );
        }

        if (decision.owner === "HUMAN" && (!isExistingRow || currentCase.owner !== "HUMAN")) {
          this.sql.exec("DELETE FROM journey WHERE ticket = ?", ticketId);
          this.sql.exec(
            "UPDATE channel_link SET used = COALESCE(used, ?) WHERE ticket = ? AND destination NOT LIKE 'session-%'",
            tNow,
            ticketId
          );
          const handoffKey = `${ticketId}:${finalRow.due ?? tNow}:HANDOFF`;
          this.sql.exec(
            "INSERT OR IGNORE INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'HANDOFF', ?, ?, 'OPEN')",
            handoffKey,
            ticketId,
            decision.nextStepNote || "Human takeover queued.",
            tNow
          );
        }

        if (decision.recordReport && validPass) {
          const inc = processIncidentReport(this.sql, {
            ...decision.recordReport,
            customer,
            ticket: ticketId,
            now: tNow,
            helpers: this.helpers
          });
          if (inc) {
            finalRow = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticketId).one();
            finalDirective = "HANDOFF";
          }
        }

        const reply = finalDirective === "SILENT"
          ? ""
          : renderReply({
              lang: input.lang,
              ticket: ticketId,
              due: finalRow.due,
              omitDue: finalRow.state === "CLOSED",
              segments: renderedSegments
            });

        const responseBody = {
          ticket: ticketId,
          state: finalRow.state,
          directive: finalDirective,
          due: isoOrNull(finalRow.due),
          reply,
          duplicate: isDuplicateEffect
        };

        this.sql.exec(
          "INSERT OR REPLACE INTO receipts (key, ticket, at, version, response) VALUES (?, ?, ?, ?, ?)",
          receiptKey,
          ticketId,
          tNow,
          finalRow.version,
          JSON.stringify(responseBody)
        );

        return { status: 200, body: responseBody };
      });
    } catch (err) {
      if (err instanceof ReadbackMismatchError) {
        try {
          return this.sql.transactionSync(() => {
            ensureInitialized(this.sql, tNow);
            let fallbackId = input.ticket;
            const existing = fallbackId
              ? this.sql.exec("SELECT * FROM cases WHERE id = ?", fallbackId).toArray()[0] ?? null
              : null;
            const due = computeDue(tNow, "FULFILMENT", existing?.due ?? null);
            if (existing) {
              this.sql.exec(
                `UPDATE cases
                 SET owner = 'HUMAN',
                     state = 'QUEUED',
                     queue = 'FULFILMENT',
                     challenge = NULL,
                     proof = NULL,
                     due = ?,
                     escalated = COALESCE(escalated, ?),
                     reasons = ?,
                     updated = ?,
                     version = version + 1
                 WHERE id = ?`,
                due,
                tNow,
                addReason(existing.reasons, "READBACK_MISMATCH"),
                tNow,
                existing.id
              );
              fallbackId = existing.id;
            } else {
              fallbackId = "RI-" + this.helpers.newHex12();
              this.sql.exec(
                `INSERT INTO cases (
                  id, customer, order_id, related, intent, lang, issue, state, owner, queue,
                  attempts, need, reasons, proof, challenge, incident, version,
                  created, updated, due, overdue, escalated
                ) VALUES (?,NULL,NULL,NULL,?,?,?,?, 'HUMAN', 'FULFILMENT', 0, NULL, ?, NULL, NULL, NULL, 1, ?, ?, ?, 0, ?)`,
                fallbackId,
                input.intent,
                input.lang,
                "Verification read-back failed.",
                "QUEUED",
                JSON.stringify(["READBACK_MISMATCH"]),
                tNow,
                tNow,
                due,
                tNow
              );
            }
            this.sql.exec(
              "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'READBACK_MISMATCH', ?, NULL)",
              fallbackId,
              tNow,
              JSON.stringify({ message: err.message, actionsLog: ["Rolled back mutation after read-back mismatch", "Queued human recovery"] })
            );
            this.sql.exec(
              "INSERT OR IGNORE INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'HANDOFF', ?, ?, 'OPEN')",
              `${fallbackId}:${tNow}:READBACK`,
              fallbackId,
              "Read-back mismatch caused rollback; inspect order and ledger manually.",
              tNow
            );
            return {
              status: 200,
              body: {
                ticket: fallbackId,
                state: "QUEUED",
                directive: "HANDOFF",
                due: isoOrNull(due),
                reply: renderReply({
                  lang: input.lang,
                  ticket: fallbackId,
                  due,
                  segments: [{ key: "toolFailure" }]
                }),
                duplicate: false
              }
            };
          });
        } catch {
          return { status: 503, error: "UNAVAILABLE" };
        }
      }
      return { status: 503, error: "UNAVAILABLE" };
    }
  }

  #findScopedCase({ customer, validPass, input, cues, tNow }) {
    if (input.ticket) {
      const byId = this.sql.exec("SELECT * FROM cases WHERE id = ?", input.ticket).toArray()[0] ?? null;
      if (!byId) return null;
      if (byId.customer !== null) {
        return validPass && byId.customer === customer ? byId : null;
      }
      // Unlinked intake case
      if (byId.owner === "AI" && byId.need === "PASS" && byId.order_id === null && tNow - byId.created <= INTAKE_WINDOW_MS) {
        return byId;
      }
      if (byId.owner === "HUMAN" && !validPass) {
        return byId;
      }
      return validPass ? byId : null;
    }

    if (!validPass) return null;

    if (cues.fixedTicket) {
      const byFixed = this.sql
        .exec("SELECT * FROM cases WHERE id = ? AND customer = ?", cues.fixedTicket, customer)
        .toArray()[0] ?? null;
      if (byFixed) return byFixed;
    }

    if (cues.confirmCode || cues.bareYes || cues.decline) {
      const needConfirm = this.sql
        .exec(
          "SELECT * FROM cases WHERE customer = ? AND state = 'NEED_CONFIRM' ORDER BY updated DESC LIMIT 1",
          customer
        )
        .toArray()[0] ?? null;
      if (needConfirm) return needConfirm;
      if (cues.confirmCode) {
        const ord = input.order || cues.extractedOrder || "";
        const effMatch = ord
          ? this.sql
              .exec(
                `SELECT c.* FROM cases c
                 JOIN effects e ON e.ticket = c.id
                 WHERE c.customer = ? AND c.order_id = ?
                 ORDER BY e.at DESC LIMIT 1`,
                customer,
                ord
              )
              .toArray()[0] ?? null
          : this.sql
              .exec(
                `SELECT c.* FROM cases c
                 JOIN effects e ON e.ticket = c.id
                 WHERE c.customer = ?
                 ORDER BY e.at DESC LIMIT 1`,
                customer
              )
              .toArray()[0] ?? null;
        if (effMatch) return effMatch;
      }
    }

    const orderId = input.order || cues.extractedOrder || "";

    // Priority 1 continuity: active human-owned case matching order or unlinked
    if (orderId) {
      const humanOrderCase = this.sql
        .exec(
          "SELECT * FROM cases WHERE customer = ? AND order_id = ? AND owner = 'HUMAN' AND state != 'CLOSED' ORDER BY updated DESC LIMIT 1",
          customer,
          orderId
        )
        .toArray()[0] ?? null;
      if (humanOrderCase) return humanOrderCase;
    } else {
      const humanLatest = this.sql
        .exec(
          "SELECT * FROM cases WHERE customer = ? AND owner = 'HUMAN' AND state != 'CLOSED' ORDER BY updated DESC LIMIT 1",
          customer
        )
        .toArray()[0] ?? null;
      if (humanLatest) return humanLatest;
    }

    // Active NEED_INFO waiting for order or clarification
    const needInfo = this.sql
      .exec(
        "SELECT * FROM cases WHERE customer = ? AND owner = 'AI' AND state = 'NEED_INFO' ORDER BY updated DESC LIMIT 1",
        customer
      )
      .toArray()[0] ?? null;
    if (needInfo) return needInfo;

    // Open VERIFY_CUSTOMER matching gratitude, unresolved, or same order+intent
    if (cues.thanks || cues.unresolved) {
      const verifyCase = this.sql
        .exec(
          "SELECT * FROM cases WHERE customer = ? AND state = 'VERIFY_CUSTOMER' ORDER BY updated DESC LIMIT 1",
          customer
        )
        .toArray()[0] ?? null;
      if (verifyCase) return verifyCase;
    }

    if (orderId) {
      const openSame = this.sql
        .exec(
          "SELECT * FROM cases WHERE customer = ? AND order_id = ? AND state != 'CLOSED' AND intent = ? ORDER BY updated DESC LIMIT 1",
          customer,
          orderId,
          input.intent
        )
        .toArray()[0] ?? null;
      if (openSame) return openSame;

      if (input.intent === "refund_dispute") {
        const openRefund = this.sql
          .exec(
            "SELECT * FROM cases WHERE customer = ? AND order_id = ? AND state != 'CLOSED' AND intent IN ('refund_status', 'billing') ORDER BY updated DESC LIMIT 1",
            customer,
            orderId
          )
          .toArray()[0] ?? null;
        if (openRefund) return openRefund;
      }

      if (cues.unresolved || cues.replacementFailed || input.intent !== "unknown") {
        const closedSame = this.sql
          .exec(
            "SELECT * FROM cases WHERE customer = ? AND order_id = ? AND state = 'CLOSED' ORDER BY closed DESC LIMIT 1",
            customer,
            orderId
          )
          .toArray()[0] ?? null;
        if (closedSame) return closedSame;
      }
    }

    return null;
  }

  #newHex32() {
    if (typeof this.helpers.newHex32 === "function") {
      return this.helpers.newHex32();
    }
    return (this.helpers.newHex12() + this.helpers.newHex12() + this.helpers.newHex12()).slice(0, 32);
  }

  async startJourney(input, { bypassPaused = false, channel = "whatsapp", requestId = "" } = {}) {
    if (this.faultFlags.dbThrow) {
      return { status: 503, error: "UNAVAILABLE" };
    }
    const tNow = this.now();
    const passDigest = input.pass ? await sha256Hex(input.pass) : "";
    const normText = normalizeText(input.text);
    const redactedText = redactText(input.text, input.pass);
    const scope = passDigest || (input.ticket ? `intake:${input.ticket}` : "anon");
    const receiptKey = await sha256Hex(
      JSON.stringify(["journey_start", scope, normText, input.ticket, input.intent, input.lang, input.order, channel])
    );

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      if (!bypassPaused) {
        const mode = this.sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;
        if (mode === "PAUSED") return { status: 503, error: "UNAVAILABLE" };
      }

      if (requestId) {
        const existingIng = this.sql
          .exec("SELECT * FROM ingress WHERE source = 'journey_start' AND event_id = ?", requestId)
          .toArray()[0] ?? null;
        if (existingIng) {
          if (existingIng.digest !== receiptKey) return { status: 409, error: "CONFLICT" };
          return { status: 200, body: JSON.parse(existingIng.result) };
        }
      }

      const existingRec = this.sql
        .exec("SELECT * FROM receipts WHERE key = ?", receiptKey)
        .toArray()[0] ?? null;
      if (existingRec && tNow - existingRec.at <= RECEIPT_SUPPRESS_MS) {
        const saved = JSON.parse(existingRec.response);
        if (saved.journeyId) {
          const j = this.sql.exec("SELECT * FROM journey WHERE id = ?", saved.journeyId).toArray()[0] ?? null;
          if (j) return { status: 200, body: { ...saved, duplicate: true } };
        }
      }

      const passRow = passDigest
        ? this.sql.exec("SELECT * FROM passes WHERE digest = ?", passDigest).toArray()[0] ?? null
        : null;
      const validPass = Boolean(passRow && passRow.revoked === 0 && passRow.expires > tNow);
      const customer = validPass ? passRow.customer : null;

      const cues = detectCues(input.text, input.intent, input.evidence, input.fault);
      const currentCase = this.#findScopedCase({ customer, validPass, input, cues, tNow });

      // Priority 1, 2, identity gate, or non-guided intents fall back to standard turn processing!
      if (
        !validPass ||
        (currentCase && currentCase.owner === "HUMAN") ||
        cues.human || cues.accountLock || cues.legal || cues.safety || cues.urgent || cues.policyOverride ||
        !isGuidedIntent(input.intent) ||
        (input.intent === "refund_dispute" && input.evidence)
      ) {
        return { fallbackToTurn: true };
      }

      const orderId = input.order || cues.extractedOrder || currentCase?.order_id || "";
      const order = orderId
        ? this.sql.exec("SELECT * FROM orders WHERE id = ? AND customer = ?", orderId, customer).toArray()[0] ?? null
        : null;
      if (!order && input.intent !== "booking") {
        return { fallbackToTurn: true };
      }

      const ledger = order ? this.sql.exec("SELECT * FROM ledger WHERE order_id = ? ORDER BY id ASC", order.id).toArray() : [];
      const returnRow = order ? this.sql.exec("SELECT * FROM returns WHERE order_id = ?", order.id).toArray()[0] ?? null : null;
      const activeIncident = order
        ? this.sql.exec("SELECT * FROM incidents WHERE signature = ? AND restored IS NULL", `${order.model}:OFFLINE`).toArray()[0] ?? null
        : null;

      // Stop conditions route via v1 turn handoff
      const sum = order ? summarizeLedger(order, ledger) : null;
      if (
        activeIncident ||
        (order && order.total > HIGH_VALUE_PAISE && (input.intent === "cancel" || input.intent === "return")) ||
        (input.intent === "cancel" && order && order.status !== "PLACED" && order.status !== "PACKED") ||
        (input.intent === "return" && order && (returnRow || order.status !== "DELIVERED" || order.delivered == null || order.delivered > tNow || tNow - order.delivered > 7 * DAY_MS)) ||
        ((input.intent === "cancel" || input.intent === "return") && sum && (sum.hasMissingCharge || sum.hasDuplicateCharge || sum.hasMismatchCharge || sum.refunds.length > 0))
      ) {
        return { fallbackToTurn: true };
      }

      let ticketId = currentCase ? currentCase.id : null;
      let caseVersion = currentCase ? currentCase.version + 1 : 1;
      let due = currentCase ? currentCase.due : computeDue(tNow, input.intent === "refund_dispute" ? "BILLING" : "FULFILMENT");

      if (!ticketId) {
        while (true) {
          const cand = "RI-" + this.helpers.newHex12();
          if (this.sql.exec("SELECT id FROM cases WHERE id = ?", cand).toArray().length === 0) {
            ticketId = cand;
            break;
          }
        }
        this.sql.exec(
          `INSERT INTO cases (
            id, customer, order_id, related, intent, lang, issue, state, owner, queue,
            attempts, need, reasons, proof, challenge, incident, version,
            created, updated, due, overdue
          ) VALUES (?,?,?,NULL,?,?,?,?, 'AI', ?, 0, NULL, '[]', NULL, NULL, NULL, 1, ?, ?, ?, 0)`,
          ticketId,
          customer,
          order ? order.id : null,
          input.intent,
          input.lang,
          redactText(input.text, input.pass),
          "OPEN",
          input.intent === "refund_dispute" ? "BILLING" : "FULFILMENT",
          tNow,
          tNow,
          due
        );
      } else {
        this.sql.exec(
          "UPDATE cases SET updated = ?, version = ? WHERE id = ?",
          tNow,
          caseVersion,
          ticketId
        );
      }

      this.sql.exec(
        "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', 'TURN', ?, NULL)",
        ticketId,
        tNow,
        JSON.stringify({ text: redactedText, intent: input.intent, lang: input.lang, channel })
      );

      let journeyId;
      while (true) {
        const cand = this.#newHex32();
        if (this.sql.exec("SELECT id FROM journey WHERE id = ?", cand).toArray().length === 0) {
          journeyId = cand;
          break;
        }
      }

      const jData = {
        intent: input.intent,
        orderId: order ? order.id : null,
        caseVersion
      };
      this.sql.exec(
        "INSERT INTO journey (id, ticket, channel, step, version, pass_digest, expires, data) VALUES (?, ?, ?, 'resume', 1, ?, ?, ?)",
        journeyId,
        ticketId,
        channel,
        passDigest,
        tNow + JOURNEY_TTL_MS,
        JSON.stringify(jData)
      );

      const reply = renderReply({
        lang: input.lang,
        ticket: ticketId,
        due,
        segments: [{ key: "guidedResume", vars: { journeyId, version: "1" } }]
      });

      const body = {
        directive: "GUIDED",
        journeyId,
        version: "1",
        ticket: ticketId,
        state: currentCase ? currentCase.state : "OPEN",
        due: isoOrNull(due),
        reply,
        duplicate: false
      };

      this.sql.exec(
        "INSERT OR REPLACE INTO receipts (key, ticket, at, version, response) VALUES (?, ?, ?, ?, ?)",
        receiptKey,
        ticketId,
        tNow,
        caseVersion,
        JSON.stringify(body)
      );
      if (requestId) {
        this.sql.exec(
          "INSERT INTO ingress (source, event_id, digest, ticket, result, at) VALUES ('journey_start', ?, ?, ?, ?, ?)",
          requestId,
          receiptKey,
          ticketId,
          JSON.stringify(body),
          tNow
        );
      }

      return { status: 200, body };
    });
  }

  async stepJourney({ requestId = "", journeyId, version, step, value, useDerivedRequestId = false, bypassPaused = false }) {
    if (this.faultFlags.dbThrow) {
      return { status: 503, error: "UNAVAILABLE" };
    }
    const tNow = this.now();
    const effectiveReqId = useDerivedRequestId
      ? await deriveFlowRequestId(journeyId, version, step)
      : requestId;
    if (!effectiveReqId) {
      return { status: 400, error: "BAD_INPUT" };
    }
    const stepDigest = await sha256Hex(JSON.stringify([journeyId, Number(version), step, String(value ?? "")]));

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      if (!bypassPaused) {
        const mode = this.sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;
        if (mode === "PAUSED") return { status: 503, error: "UNAVAILABLE" };
      }

      const existing = this.sql
        .exec("SELECT * FROM ingress WHERE source = 'journey_step' AND event_id = ?", effectiveReqId)
        .toArray()[0] ?? null;
      if (existing) {
        if (existing.digest !== stepDigest) {
          return { status: 409, error: "CONFLICT" };
        }
        return { status: 200, body: JSON.parse(existing.result) };
      }

      const journey = this.sql.exec("SELECT * FROM journey WHERE id = ?", journeyId).toArray()[0] ?? null;
      if (!journey) {
        return { status: 409, error: "CONFLICT" };
      }

      const res = applyJourneyStep(this.sql, {
        journey,
        version,
        step,
        value,
        now: tNow,
        helpers: this.helpers,
        faultFlags: this.faultFlags
      });

      if (res.status === 200) {
        this.sql.exec(
          "INSERT INTO ingress (source, event_id, digest, ticket, result, at) VALUES ('journey_step', ?, ?, ?, ?, ?)",
          effectiveReqId,
          stepDigest,
          res.body.ticket,
          JSON.stringify(res.body),
          tNow
        );
      }
      return res;
    });
  }

  async issueChannelLink({ requestId, ticket, version, destination }) {
    const tNow = this.now();
    const code = this.#newHex32();
    const codeDigest = await sha256Hex(code);

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const uniqueKey = `ops:${requestId}`;
      const dup = this.sql.exec("SELECT * FROM events WHERE unique_key = ?", uniqueKey).toArray()[0] ?? null;
      if (dup) {
        return { status: 409, error: "CONFLICT" };
      }

      const c = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticket).toArray()[0] ?? null;
      if (!c) return { status: 404, error: "NOT_FOUND" };
      if (c.version !== version || !c.customer || c.state === "CLOSED") {
        return { status: 409, error: "CONFLICT" };
      }

      const expires = tNow + 5 * 60000;
      this.sql.exec(
        "INSERT INTO channel_link (digest, ticket, customer, destination, expires, used) VALUES (?, ?, ?, ?, ?, NULL)",
        codeDigest,
        c.id,
        c.customer,
        destination,
        expires
      );
      this.sql.exec("UPDATE cases SET updated = ?, version = version + 1 WHERE id = ?", tNow, c.id);
      this.sql.exec(
        "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'LINK_ISSUED', ?, ?)",
        c.id,
        tNow,
        JSON.stringify({ destination, expires }),
        uniqueKey
      );

      return {
        status: 200,
        body: {
          code,
          ticket: c.id,
          destination,
          expires: new Date(expires).toISOString(),
          version: c.version + 1
        }
      };
    });
  }

  async redeemChannelLink({ requestId, code, pass, channel }) {
    const tNow = this.now();
    const codeDigest = await sha256Hex(code);
    const passDigest = await sha256Hex(pass);
    const sessionCode = this.#newHex32();
    const sessionDigest = await sha256Hex(sessionCode);

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const mode = this.sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;
      if (mode === "PAUSED") return { status: 503, error: "UNAVAILABLE" };

      const passRow = this.sql.exec("SELECT * FROM passes WHERE digest = ?", passDigest).toArray()[0] ?? null;
      if (!passRow || passRow.revoked !== 0 || passRow.expires <= tNow) {
        return { status: 403, error: "FORBIDDEN" };
      }

      const link = this.sql.exec("SELECT * FROM channel_link WHERE digest = ?", codeDigest).toArray()[0] ?? null;
      // Single-use redemption accepts only unprefixed matching destination
      if (
        !link ||
        link.used !== null ||
        link.expires <= tNow ||
        link.customer !== passRow.customer ||
        link.destination !== channel ||
        link.destination.startsWith("session-")
      ) {
        return { status: 409, error: "CONFLICT" };
      }

      const c = this.sql.exec("SELECT * FROM cases WHERE id = ?", link.ticket).toArray()[0] ?? null;
      if (!c) return { status: 404, error: "NOT_FOUND" };

      this.sql.exec("UPDATE channel_link SET used = ? WHERE digest = ? AND used IS NULL", tNow, codeDigest);

      const sessionExpires = Math.min(tNow + 5 * 60000, passRow.expires);
      this.sql.exec(
        "INSERT INTO channel_link (digest, ticket, customer, destination, expires, used) VALUES (?, ?, ?, ?, ?, NULL)",
        sessionDigest,
        c.id,
        c.customer,
        `session-${channel}`,
        sessionExpires
      );
      this.sql.exec(
        "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'LINK_REDEEMED', ?, NULL)",
        c.id,
        tNow,
        JSON.stringify({ channel, requestId })
      );

      if (c.owner === "HUMAN") {
        return {
          status: 200,
          body: {
            directive: "SILENT",
            ticket: c.id,
            state: c.state,
            summary: "",
            session: sessionCode,
            expires: new Date(sessionExpires).toISOString()
          }
        };
      }

      return {
        status: 200,
        body: {
          directive: "REPLY",
          ticket: c.id,
          state: c.state,
          summary: `${c.id} · ${c.state} · ${c.issue}`,
          session: sessionCode,
          expires: new Date(sessionExpires).toISOString()
        }
      };
    });
  }

  async processChannelTurn(input, { channel, session, requestId = "" }) {
    if (this.faultFlags.dbThrow) {
      return { status: 503, error: "UNAVAILABLE" };
    }
    const tNow = this.now();
    const sessionDigest = await sha256Hex(session);
    const passDigest = input.pass ? await sha256Hex(input.pass) : "";

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const mode = this.sql.exec("SELECT value FROM meta WHERE key = 'mode'").one().value;
      if (mode === "PAUSED") return { status: 503, error: "UNAVAILABLE" };

      const sess = this.sql.exec("SELECT * FROM channel_link WHERE digest = ?", sessionDigest).toArray()[0] ?? null;
      const passRow = passDigest
        ? this.sql.exec("SELECT * FROM passes WHERE digest = ?", passDigest).toArray()[0] ?? null
        : null;

      if (
        !sess ||
        sess.used !== null ||
        sess.expires <= tNow ||
        sess.destination !== `session-${channel}` ||
        !passRow ||
        passRow.revoked !== 0 ||
        passRow.expires <= tNow ||
        passRow.customer !== sess.customer
      ) {
        return { status: 403, error: "FORBIDDEN" };
      }

      const c = this.sql.exec("SELECT * FROM cases WHERE id = ?", sess.ticket).toArray()[0] ?? null;
      if (!c) return { status: 404, error: "NOT_FOUND" };

      // Record channel turn
      const redacted = redactText(input.text, input.pass);
      this.sql.exec(
        "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', 'TURN', ?, NULL)",
        c.id,
        tNow,
        JSON.stringify({ text: redacted, intent: input.intent, lang: input.lang, channel, requestId })
      );

      // Human lock suppresses all channels!
      if (c.owner === "HUMAN" && c.state !== "CLOSED") {
        return {
          status: 200,
          body: {
            ticket: c.id,
            state: c.state,
            directive: "SILENT",
            due: isoOrNull(c.due),
            reply: "",
            duplicate: false
          }
        };
      }

      // Non-WhatsApp channels allow private status/intake only; hand off change requests to WhatsApp
      const changeIntents = new Set(["cancel", "return", "address_edit", "diagnostic", "booking", "confirm"]);
      if (channel !== "whatsapp" && changeIntents.has(input.intent)) {
        return {
          status: 200,
          body: {
            ticket: c.id,
            state: c.state,
            directive: "REPLY",
            due: isoOrNull(c.due),
            reply: renderReply({
              lang: input.lang,
              ticket: c.id,
              due: c.due,
              segments: [{ key: "channelWhatsAppOnly", vars: { ticket: c.id } }]
            }),
            duplicate: false
          }
        };
      }

      const cues = detectCues(input.text, input.intent, input.evidence, input.fault);
      if (cues.human || cues.accountLock || cues.legal || cues.safety || cues.urgent) {
        const nextDue = computeDue(tNow, c.queue, c.due);
        this.sql.exec(
          "UPDATE cases SET owner = 'HUMAN', state = 'QUEUED', escalated = COALESCE(escalated, ?), due = ?, updated = ?, version = version + 1 WHERE id = ?",
          tNow,
          nextDue,
          tNow,
          c.id
        );
        return {
          status: 200,
          body: {
            ticket: c.id,
            state: "QUEUED",
            directive: "HANDOFF",
            due: isoOrNull(nextDue),
            reply: renderReply({ lang: input.lang, ticket: c.id, due: nextDue, segments: [{ key: "handoff" }] }),
            duplicate: false
          }
        };
      }

      const order = c.order_id
        ? this.sql.exec("SELECT * FROM orders WHERE id = ? AND customer = ?", c.order_id, passRow.customer).toArray()[0] ?? null
        : null;
      const summaryReply = order
        ? renderReply({
            lang: input.lang,
            ticket: c.id,
            due: c.due,
            segments: [{ key: "trackingStatus", vars: { order: order.id, status: order.status } }]
          })
        : renderReply({
            lang: input.lang,
            ticket: c.id,
            due: c.due,
            segments: [{ key: "clarifyHelp" }]
          });

      return {
        status: 200,
        body: {
          ticket: c.id,
          state: c.state,
          directive: "REPLY",
          due: isoOrNull(c.due),
          reply: summaryReply,
          duplicate: false
        }
      };
    });
  }

  async #readScopedVoicePayload({ session, ticket, resource = "", mode = "case_summary" }) {
    const tNow = this.now();
    const sessionDigest = session ? await sha256Hex(session) : "";

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const sess = sessionDigest
        ? this.sql.exec("SELECT * FROM channel_link WHERE digest = ?", sessionDigest).toArray()[0] ?? null
        : null;

      if (!sess || sess.used !== null || sess.expires <= tNow || sess.destination !== "session-voice" || sess.ticket !== ticket) {
        return {
          bound: false,
          guidance: "No bound voice session for this ticket. Transfer to a human operator without sharing account details."
        };
      }

      const permSupport = hasActivePermission(this.sql, sess.customer, "voice", "support", tNow);
      const permCallback = hasActivePermission(this.sql, sess.customer, "voice", "callback", tNow);
      if (!permSupport.ok && !permCallback.ok) {
        return {
          bound: false,
          guidance: "Voice permission is missing or expired. Request permission or hand off to an operator."
        };
      }

      const c = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticket).toArray()[0] ?? null;
      if (!c) {
        return {
          bound: false,
          guidance: "Ticket unavailable. Route to human support."
        };
      }

      if (mode === "order_status") {
        const ord = c.order_id
          ? this.sql.exec("SELECT id, model, status, scan, eta, delivered FROM orders WHERE id = ?", c.order_id).toArray()[0] ?? null
          : null;
        return {
          bound: true,
          humanLocked: c.owner === "HUMAN",
          ticket: c.id,
          order: ord ? ord.id : null,
          status: ord ? ord.status : "NONE",
          scan: isoOrNull(ord?.scan),
          eta: isoOrNull(ord?.eta),
          delivered: isoOrNull(ord?.delivered)
        };
      }

      if (mode === "slot_list") {
        const resName = VALID_BOOKING_RESOURCES.has(resource) ? resource : "technician";
        return {
          bound: true,
          humanLocked: c.owner === "HUMAN",
          ticket: c.id,
          resource: resName,
          slots: listAvailableSlots(this.sql, resName, tNow, 3)
        };
      }

      // case_summary or combined voice/context
      const out = {
        bound: true,
        humanLocked: c.owner === "HUMAN",
        ticket: c.id,
        state: c.state,
        queue: c.queue,
        due: isoOrNull(c.due),
        summary: c.issue
      };
      if (resource && VALID_BOOKING_RESOURCES.has(resource)) {
        out.slots = listAvailableSlots(this.sql, resource, tNow, 3);
      }
      return out;
    });
  }

  async getVoiceContext({ session, ticket, resource = "" }) {
    const data = await this.#readScopedVoicePayload({ session, ticket, resource, mode: "case_summary" });
    return { status: 200, body: data };
  }

  async runMcpTool(toolName, args) {
    if (toolName === "case_summary") {
      return this.#readScopedVoicePayload({ session: args.session, ticket: args.ticket, mode: "case_summary" });
    }
    if (toolName === "order_status") {
      return this.#readScopedVoicePayload({ session: args.session, ticket: args.ticket, mode: "order_status" });
    }
    if (toolName === "slot_list") {
      return this.#readScopedVoicePayload({ session: args.session, ticket: args.ticket, resource: args.resource, mode: "slot_list" });
    }
    return { error: "UNKNOWN_TOOL" };
  }

  attachEvidence({ requestId, ticket, version, kind, origin, ref }) {
    const cleanRef = validateEvidenceRef(ref);
    if (!cleanRef) return { status: 400, error: "BAD_INPUT" };
    const tNow = this.now();

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const uniqueKey = `ops:${requestId}`;
      const dup = this.sql.exec("SELECT * FROM events WHERE unique_key = ?", uniqueKey).toArray()[0] ?? null;
      if (dup) {
        const packet = buildPacket(this.sql, ticket);
        return dup.ticket === ticket && packet ? { status: 200, body: packet } : { status: 409, error: "CONFLICT" };
      }

      const c = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticket).toArray()[0] ?? null;
      if (!c) return { status: 404, error: "NOT_FOUND" };
      if (c.version !== version) return { status: 409, error: "CONFLICT" };

      const existsSame = this.sql
        .exec("SELECT id FROM evidence WHERE ticket = ? AND origin = ? AND ref = ?", ticket, origin, cleanRef)
        .toArray();
      if (existsSame.length > 0) return { status: 409, error: "CONFLICT" };

      const evId = "EV-" + this.helpers.newHex12();
      this.sql.exec(
        "INSERT INTO evidence (id, ticket, kind, origin, ref, review, created) VALUES (?, ?, ?, ?, ?, 'UNREVIEWED', ?)",
        evId,
        ticket,
        kind,
        origin,
        cleanRef,
        tNow
      );
      this.sql.exec("UPDATE cases SET updated = ?, version = version + 1 WHERE id = ?", tNow, ticket);
      this.sql.exec(
        "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'EVIDENCE_ATTACHED', ?, ?)",
        ticket,
        tNow,
        JSON.stringify({ id: evId, kind, origin, ref: cleanRef, review: "UNREVIEWED", actionsLog: [`Attached ${kind} evidence ${cleanRef}`] }),
        uniqueKey
      );
      return { status: 200, body: buildPacket(this.sql, ticket) };
    });
  }

  manageBooking({ requestId, ticket, version, action, resource, starts = 0, holdId = "" }) {
    const tNow = this.now();
    try {
      return this.sql.transactionSync(() => {
        ensureInitialized(this.sql, tNow);
        const uniqueKey = `ops:${requestId}`;
        const dup = this.sql.exec("SELECT * FROM events WHERE unique_key = ?", uniqueKey).toArray()[0] ?? null;
        if (dup) {
          const d = parseJson(dup.detail, {});
          if (dup.ticket === ticket && d?.action === action) {
            return { status: 200, body: d.response };
          }
          return { status: 409, error: "CONFLICT" };
        }

        const c = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticket).toArray()[0] ?? null;
        if (!c) return { status: 404, error: "NOT_FOUND" };
        if (c.version !== version) return { status: 409, error: "CONFLICT" };

        const adapter = createSlotAdapter(this.sql, this.helpers);

        if (action === "list") {
          return {
            status: 200,
            body: { ticket: c.id, resource, slots: adapter.list(resource, tNow) }
          };
        }

        let outcome;
        if (action === "hold") {
          outcome = adapter.hold({ ticket: c.id, resource, starts, now: tNow });
        } else if (action === "book") {
          outcome = adapter.book({ ticket: c.id, holdId, resource, now: tNow, faultFlags: this.faultFlags });
        } else if (action === "cancel") {
          outcome = adapter.cancel({ ticket: c.id, holdId, now: tNow });
        } else if (action === "reschedule") {
          outcome = adapter.reschedule({ ticket: c.id, oldHoldId: holdId, resource, newStarts: starts, now: tNow, faultFlags: this.faultFlags });
        } else {
          return { status: 400, error: "BAD_INPUT" };
        }

        if (!outcome.ok) {
          return {
            status: outcome.status,
            error: outcome.error,
            body: outcome.slots ? { error: outcome.error, slots: outcome.slots } : undefined
          };
        }

        const apt = outcome.appointment;
        if (apt.state === "BOOKED" && apt.starts - 15 * 60000 > tNow) {
          enqueueDispatch(this.sql, {
            subject: c.id,
            ticket: c.id,
            customer: c.customer,
            kind: "appointment",
            milestone: `15m-${apt.id}`,
            channel: "whatsapp",
            purpose: "reminder",
            due: apt.starts - 15 * 60000,
            draftText: renderProactiveDraft(c.lang, "appointment", {
              ticket: c.id,
              resource: apt.resource,
              time: apt.starts
            }),
            now: tNow
          });
        }
        if (apt.state === "CANCELLED") {
          this.sql.exec(
            "UPDATE dispatch SET status = 'CANCELLED', reason = 'BOOKING_CANCELLED', updated = ? WHERE ticket = ? AND kind = 'appointment' AND id LIKE ?",
            tNow,
            c.id,
            `%${apt.id}%`
          );
        }

        this.sql.exec("UPDATE cases SET updated = ?, version = version + 1 WHERE id = ?", tNow, c.id);
        const respBody = {
          ticket: c.id,
          version: c.version + 1,
          simulated: true,
          appointment: {
            id: apt.id,
            resource: apt.resource,
            starts: new Date(apt.starts).toISOString(),
            label: formatIST(apt.starts),
            state: apt.state,
            expires: isoOrNull(apt.expires),
            externalRef: apt.external_ref
          }
        };
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'demo-operator', 'BOOKING', ?, ?)",
          c.id,
          tNow,
          JSON.stringify({ action, response: respBody, actionsLog: [`Simulated booking ${action}: ${apt.state} (${apt.id})`] }),
          uniqueKey
        );
        return { status: 200, body: respBody };
      });
    } catch {
      return { status: 409, error: "CONFLICT" };
    }
  }

  setPermission({ requestId, customer, channel, purpose, granted }) {
    const tNow = this.now();
    const grantedInt = granted ? 1 : 0;

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const uniqueKey = `perm:${requestId}`;
      const existing = this.sql
        .exec("SELECT * FROM ingress WHERE source = 'permission' AND event_id = ?", uniqueKey)
        .toArray()[0] ?? null;
      if (existing) {
        return { status: 200, body: JSON.parse(existing.result) };
      }

      const passRow = this.sql
        .exec("SELECT expires FROM passes WHERE customer = ? AND revoked = 0 ORDER BY expires DESC LIMIT 1", customer)
        .toArray()[0] ?? null;
      const sessionExpiry = passRow ? passRow.expires : tNow + PASS_TTL_MS;
      const expires = Math.min(sessionExpiry, GRANT_CUTOFF_MS);

      this.sql.exec(
        "INSERT OR REPLACE INTO permission (customer, channel, purpose, granted, recorded, expires) VALUES (?, ?, ?, ?, ?, ?)",
        customer,
        channel,
        purpose,
        grantedInt,
        tNow,
        expires
      );

      if (grantedInt === 0) {
        const rows = this.sql
          .exec("SELECT id, payload FROM dispatch WHERE channel = ? AND status = 'DRAFT'", channel)
          .toArray();
        for (const r of rows) {
          const p = parseJson(r.payload, {});
          if (p.customer === customer && p.purpose === purpose) {
            this.sql.exec(
              "UPDATE dispatch SET status = 'HELD', reason = 'PERMISSION_REVOKED', updated = ? WHERE id = ?",
              tNow,
              r.id
            );
          }
        }
      }

      const body = {
        customer,
        channel,
        purpose,
        granted: Boolean(grantedInt),
        recorded: new Date(tNow).toISOString(),
        expires: new Date(expires).toISOString()
      };
      this.sql.exec(
        "INSERT INTO ingress (source, event_id, digest, ticket, result, at) VALUES ('permission', ?, ?, NULL, ?, ?)",
        uniqueKey,
        `${customer}:${channel}:${purpose}:${grantedInt}`,
        JSON.stringify(body),
        tNow
      );
      return { status: 200, body };
    });
  }

  async injectLocalEvent({ source, eventId, kind, ticket = null, occurredAt, facts = {} }) {
    const tNow = this.now();
    const digest = await sha256Hex(JSON.stringify({ source, kind, ticket, occurredAt, facts }));

    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const existing = this.sql
        .exec("SELECT * FROM ingress WHERE source = ? AND event_id = ?", source, eventId)
        .toArray()[0] ?? null;
      if (existing) {
        if (existing.digest !== digest) {
          return { status: 409, error: "CONFLICT" };
        }
        return { status: 200, body: { ...JSON.parse(existing.result), duplicate: true } };
      }

      let c = null;
      if (ticket) {
        c = this.sql.exec("SELECT * FROM cases WHERE id = ?", ticket).toArray()[0] ?? null;
        if (!c) return { status: 404, error: "NOT_FOUND" };
        if (facts.order && c.order_id && facts.order !== c.order_id) {
          return { status: 400, error: "BAD_INPUT" };
        }
      }

      const orderId = facts.order || c?.order_id || null;
      const order = orderId
        ? this.sql.exec("SELECT * FROM orders WHERE id = ?", orderId).toArray()[0] ?? null
        : null;
      if (facts.order && !order) {
        return { status: 404, error: "NOT_FOUND" };
      }
      const customer = c?.customer || order?.customer || facts.customer || null;

      // Re-read order / state before deciding suppression
      let suppressed = false;
      let suppressReason = "";
      if (kind === "shipment_stalled" && order) {
        if (order.status !== "SHIPPED" || (order.scan != null && occurredAt - order.scan < 48 * 3600000)) {
          suppressed = true;
          suppressReason = "NEWER_SCAN_EXISTS";
        }
      }
      if (kind === "refund_check" && order) {
        const refRow = this.sql
          .exec("SELECT * FROM ledger WHERE order_id = ? AND kind = 'REFUND' AND status = 'SETTLED' LIMIT 1", order.id)
          .toArray()[0] ?? null;
        if (!refRow) {
          suppressed = true;
          suppressReason = "NO_SETTLED_REFUND";
        } else {
          // Merge 24h & 48h check-ins: supersede any pending 24h check-in
          this.sql.exec(
            "UPDATE dispatch SET status = 'HELD', reason = 'MERGED_INTO_48H', updated = ? WHERE ticket = ? AND kind = 'refund_check' AND id LIKE '%|24h|%'",
            tNow,
            ticket
          );
        }
      }

      const graphEval = evaluateWorkflowGraph({
        kind,
        severity: facts.severity || "normal",
        outcome: facts.outcome || "",
        tags: facts.tags || [],
        facts
      });

      let dispatchRow = null;
      if (!suppressed) {
        const subject = ticket || (order ? `${order.id}|${customer}` : `cust:${customer || "anon"}`);
        const milestone = kind === "refund_check" ? "48h" : (facts.milestone || eventId);
        const purpose = kind === "anniversary" || kind === "lead" ? "marketing" : (kind === "appointment" || kind === "warranty_due" ? "reminder" : "support");
        const due = kind === "conversation_ended" ? occurredAt + DAY_MS : tNow;
        const lang = c?.lang || "en";
        const draftText = renderProactiveDraft(lang, kind, {
          ticket: ticket || orderId || "",
          ref: facts.ref || "",
          resource: facts.resource || "technician",
          time: facts.dueAt || tNow,
          customer
        });

        const enq = enqueueDispatch(this.sql, {
          subject,
          ticket,
          customer,
          kind,
          milestone,
          channel: facts.channel || "whatsapp",
          purpose,
          due,
          draftText,
          meta: { source, eventId, rq_result: graphEval.rq_result },
          now: tNow
        });
        dispatchRow = enq.row;
      }

      if (ticket) {
        this.sql.exec(
          "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'LOCAL_EVENT', ?, NULL)",
          ticket,
          tNow,
          JSON.stringify({ source, eventId, kind, suppressed, suppressReason, rq_result: graphEval.rq_result })
        );
      }

      const body = {
        accepted: true,
        duplicate: false,
        suppressed,
        suppressReason: suppressReason || null,
        rq_result: graphEval.rq_result,
        dispatch: dispatchRow
          ? {
              id: dispatchRow.id,
              ticket: dispatchRow.ticket,
              kind: dispatchRow.kind,
              status: dispatchRow.status,
              reason: dispatchRow.reason
            }
          : null
      };

      this.sql.exec(
        "INSERT INTO ingress (source, event_id, digest, ticket, result, at) VALUES (?, ?, ?, ?, ?, ?)",
        source,
        eventId,
        digest,
        ticket,
        JSON.stringify(body),
        tNow
      );

      return { status: 200, body };
    });
  }

  recordLocalDispatch({ requestId, id, outcome }) {
    if (!VALID_DISPATCH_OUTCOMES.has(outcome)) {
      return { status: 400, error: "BAD_INPUT" };
    }
    const tNow = this.now();
    return this.sql.transactionSync(() => {
      ensureInitialized(this.sql, tNow);
      const existing = this.sql
        .exec("SELECT * FROM ingress WHERE source = 'local_dispatch' AND event_id = ?", requestId)
        .toArray()[0] ?? null;
      if (existing) {
        return { status: 200, body: JSON.parse(existing.result) };
      }

      const row = this.sql.exec("SELECT * FROM dispatch WHERE id = ?", id).toArray()[0] ?? null;
      if (!row) return { status: 404, error: "NOT_FOUND" };

      const statusMap = {
        accepted: "SIMULATED",
        delivered: "SIMULATED",
        rejected: "HELD",
        unknown: "REVIEW"
      };
      const nextStatus = statusMap[outcome];
      const nextReason = `MOCK_${outcome.toUpperCase()}`;

      this.sql.exec(
        "UPDATE dispatch SET status = ?, reason = ?, updated = ? WHERE id = ?",
        nextStatus,
        nextReason,
        tNow,
        id
      );

      const body = {
        id,
        status: nextStatus,
        reason: nextReason,
        retried: false,
        updated: new Date(tNow).toISOString()
      };
      this.sql.exec(
        "INSERT INTO ingress (source, event_id, digest, ticket, result, at) VALUES ('local_dispatch', ?, ?, ?, ?, ?)",
        requestId,
        outcome,
        row.ticket,
        JSON.stringify(body),
        tNow
      );
      return { status: 200, body };
    });
  }
}
