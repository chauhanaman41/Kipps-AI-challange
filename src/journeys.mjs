import { renderReply, renderSegment } from "./copy.mjs";
import {
  computeDue,
  CONFIRM_WINDOW_MS,
  DAY_MS,
  detectCues,
  HIGH_VALUE_PAISE,
  maxQueue,
  redactText,
  RETURN_WINDOW_MS,
  summarizeLedger
} from "./policy.mjs";
import { listAvailableSlots, lookupCatalogByModel } from "./adapters/mock.mjs";
import { enqueueDispatch } from "./outbox.mjs";

export const JOURNEY_TTL_MS = 10 * 60000;
export const WARRANTY_DAYS_MS = 365 * DAY_MS;

const VALID_STEPS = new Set(["resume", "select", "collect", "review", "confirm", "exit"]);
const SYNTHETIC_EVIDENCE_REF_RE = /^[A-Z]+-[0-9A-Z-]{2,24}$/;
const DISALLOWED_EVIDENCE_DATA_RE = /(https?:\/\/|@|\b\d{10,19}\b|pan|aadhaar|upi|cvv)/i;

/**
 * Derive deterministic UUIDv8 from SHA-256(journeyId, version, expectedStep) for Flow clients
 * unable to generate client-side UUIDs.
 */
export async function deriveFlowRequestId(journeyId, version, step) {
  const input = JSON.stringify([journeyId, Number(version), step]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80; // version 8
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Validate synthetic evidence reference (e.g. PHOTO-01) and forbid raw URLs, UPI handles, or card numbers.
 */
export function validateEvidenceRef(ref) {
  const clean = String(ref ?? "").trim();
  if (!SYNTHETIC_EVIDENCE_REF_RE.test(clean) || DISALLOWED_EVIDENCE_DATA_RE.test(clean)) {
    return null;
  }
  return clean;
}

export function isGuidedIntent(intent) {
  return (
    intent === "cancel" ||
    intent === "return" ||
    intent === "address_edit" ||
    intent === "diagnostic" ||
    intent === "booking" ||
    intent === "refund_dispute"
  );
}

/**
 * Compute permitted branch menu options dynamically from order & ledger state.
 */
export function allowedMenuOptions(order, ledger, returnRow, activeIncident, now) {
  const opts = [];
  if (!order) return ["booking", "human"];
  const sum = summarizeLedger(order, ledger);
  const ledgerOk = !sum.hasMissingCharge && !sum.hasDuplicateCharge && !sum.hasMismatchCharge && sum.refunds.length === 0;

  if ((order.status === "PLACED" || order.status === "PACKED") && order.total <= HIGH_VALUE_PAISE && ledgerOk && !returnRow && !activeIncident) {
    opts.push("cancel");
  }
  if (
    order.status === "DELIVERED" &&
    !returnRow &&
    order.delivered != null &&
    now - order.delivered >= 0 &&
    now - order.delivered <= RETURN_WINDOW_MS &&
    order.total <= HIGH_VALUE_PAISE &&
    ledgerOk &&
    !activeIncident
  ) {
    opts.push("return");
  }
  opts.push("diagnostic");
  opts.push("claim");
  if (order.status === "PLACED" || order.status === "PACKED") {
    opts.push("address_edit");
  }
  opts.push("booking");
  return opts;
}

/**
 * Process one guided Flow / Journey step synchronously inside `StoreCore`'s transaction.
 */
export function applyJourneyStep(sql, { journey, version, step, value, now, helpers, faultFlags = {} }) {
  if (!VALID_STEPS.has(step)) {
    return { status: 400, error: "BAD_INPUT" };
  }

  if (Number(version) !== journey.version) {
    return { status: 409, error: "CONFLICT" };
  }

  if (now >= journey.expires) {
    sql.exec("DELETE FROM journey WHERE id = ?", journey.id);
    return { status: 409, error: "CONFLICT" };
  }

  // Re-read pass row by stored digest (never store or return raw pass)
  const passRow = sql
    .exec("SELECT * FROM passes WHERE digest = ?", journey.pass_digest)
    .toArray()[0] ?? null;
  if (!passRow || passRow.revoked !== 0 || passRow.expires <= now) {
    return { status: 409, error: "CONFLICT" };
  }

  const c = sql.exec("SELECT * FROM cases WHERE id = ?", journey.ticket).toArray()[0] ?? null;
  if (!c || c.customer !== passRow.customer || c.state === "CLOSED") {
    return { status: 409, error: "CONFLICT" };
  }

  // Priority 1: Human ownership lock suppresses guided flow
  if (c.owner === "HUMAN") {
    sql.exec("DELETE FROM journey WHERE id = ?", journey.id);
    return {
      status: 200,
      body: {
        result: "SILENT",
        step: "exit",
        reply: "",
        version: String(journey.version),
        ticket: c.id
      }
    };
  }

  const data = (() => {
    try {
      return JSON.parse(journey.data);
    } catch {
      return {};
    }
  })();

  if (data.caseVersion !== c.version) {
    return { status: 409, error: "CONFLICT" };
  }

  const cleanVal = String(value ?? "").normalize("NFKC").trim();
  const cues = detectCues(cleanVal, "unknown", "", "");

  // Universal HUMAN and STOP escape from every step
  if (cues.human || cleanVal.toLowerCase() === "human") {
    const newDue = computeDue(now, c.queue, c.due);
    const nextCaseVer = c.version + 1;
    sql.exec(
      `UPDATE cases
       SET owner = 'HUMAN',
           state = 'QUEUED',
           challenge = NULL,
           escalated = COALESCE(escalated, ?),
           due = ?,
           updated = ?,
           version = ?
       WHERE id = ?`,
      now,
      newDue,
      now,
      nextCaseVer,
      c.id
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', 'TURN', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ text: redactText(cleanVal || "human"), step, journeyId: journey.id })
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'ai', 'HANDOFF', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ actionsLog: [`Escaped guided flow at step '${step}' to human`] })
    );
    sql.exec(
      "INSERT OR IGNORE INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'HANDOFF', ?, ?, 'OPEN')",
      `${c.id}:${newDue}:HANDOFF`,
      c.id,
      "Customer requested human during guided journey.",
      now
    );
    sql.exec("DELETE FROM journey WHERE id = ?", journey.id);

    return {
      status: 200,
      body: {
        result: "HANDOFF",
        step: "exit",
        reply: renderReply({ lang: c.lang, ticket: c.id, due: newDue, segments: [{ key: "handoff" }] }),
        version: String(journey.version + 1),
        ticket: c.id
      }
    };
  }

  if (cleanVal.toLowerCase() === "stop") {
    const nextCaseVer = c.version + 1;
    sql.exec(
      "UPDATE cases SET state = 'NEED_INFO', need = 'CLARIFY', challenge = NULL, updated = ?, version = ? WHERE id = ?",
      now,
      nextCaseVer,
      c.id
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'system', 'JOURNEY_STOPPED', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ step, journeyId: journey.id, actionsLog: ["Stopped guided journey without closing ticket"] })
    );
    sql.exec("DELETE FROM journey WHERE id = ?", journey.id);

    return {
      status: 200,
      body: {
        result: "OK",
        step: "exit",
        reply: renderReply({
          lang: c.lang,
          ticket: c.id,
          due: c.due,
          segments: [{ key: "journeyStopped", vars: { ticket: c.id } }]
        }),
        version: String(journey.version + 1),
        ticket: c.id
      }
    };
  }

  // Validate expected step sequence
  if (step !== journey.step) {
    return { status: 409, error: "CONFLICT" };
  }

  const order = c.order_id ? sql.exec("SELECT * FROM orders WHERE id = ?", c.order_id).toArray()[0] ?? null : null;
  const ledger = order ? sql.exec("SELECT * FROM ledger WHERE order_id = ? ORDER BY id ASC", order.id).toArray() : [];
  const returnRow = order ? sql.exec("SELECT * FROM returns WHERE order_id = ?", order.id).toArray()[0] ?? null : null;
  const activeIncident = order
    ? sql.exec("SELECT * FROM incidents WHERE signature = ? AND restored IS NULL", `${order.model}:OFFLINE`).toArray()[0] ?? null
    : null;

  if (faultFlags.emptyLookup) {
    return handoffFromJourney(sql, { c, journey, queue: "FULFILMENT", reason: "LOOKUP_FAILED", now, note: "Empty lookup during guided step." });
  }

  const nextJourneyVersion = journey.version + 1;

  // Step 1: resume -> select
  if (step === "resume") {
    const options = allowedMenuOptions(order, ledger, returnRow, activeIncident, now);
    data.options = options;
    const nextCaseVer = c.version + 1;
    data.caseVersion = nextCaseVer;
    sql.exec("UPDATE cases SET updated = ?, version = ? WHERE id = ?", now, nextCaseVer, c.id);
    sql.exec(
      "UPDATE journey SET step = 'select', version = ?, data = ? WHERE id = ?",
      nextJourneyVersion,
      JSON.stringify(data),
      journey.id
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'ai', 'JOURNEY_STEP', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ step: "resume", options })
    );
    return {
      status: 200,
      body: {
        result: "OK",
        step: "select",
        reply: renderReply({
          lang: c.lang,
          ticket: c.id,
          due: c.due,
          segments: [{ key: "journeyMenu", vars: { options: options.join(", ") } }]
        }),
        version: String(nextJourneyVersion),
        ticket: c.id
      }
    };
  }

  // Step 2: select -> collect
  if (step === "select") {
    const branch = cleanVal.toLowerCase();
    const options = Array.isArray(data.options) ? data.options : allowedMenuOptions(order, ledger, returnRow, activeIncident, now);
    if (!options.includes(branch)) {
      return { status: 400, error: "BAD_INPUT" };
    }
    data.branch = branch;

    let replySeg;
    if (branch === "diagnostic") {
      const cat = lookupCatalogByModel(order?.model ?? "Dock") ?? { guide_id: "GUIDE-01", note: "Power cycle and reconnect." };
      data.guideId = cat.guide_id;
      replySeg = { key: "journeyCollectDiag", vars: { guideId: cat.guide_id, guideNote: cat.note } };
    } else if (branch === "address_edit") {
      replySeg = { key: "journeyCollectAddress", vars: {} };
    } else if (branch === "booking") {
      const slots = listAvailableSlots(sql, "technician", now, 3);
      data.slots = slots;
      replySeg = { key: "journeyCollectBooking", vars: { slots: slots.map((s, idx) => `${idx + 1}) ${s.label}`).join(" | ") } };
    } else if (branch === "cancel") {
      replySeg = { key: "cancelPrompt", vars: { order: order.id, amount: helpers.formatINR(order.total) } };
    } else {
      replySeg = { key: "journeyCollectEvidence", vars: {} };
    }

    const nextCaseVer = c.version + 1;
    data.caseVersion = nextCaseVer;
    sql.exec("UPDATE cases SET updated = ?, version = ? WHERE id = ?", now, nextCaseVer, c.id);
    sql.exec(
      "UPDATE journey SET step = 'collect', version = ?, data = ? WHERE id = ?",
      nextJourneyVersion,
      JSON.stringify(data),
      journey.id
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', 'TURN', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ text: `Selected guided branch: ${branch}` })
    );

    return {
      status: 200,
      body: {
        result: "OK",
        step: "collect",
        reply: renderReply({ lang: c.lang, ticket: c.id, due: c.due, segments: [replySeg] }),
        version: String(nextJourneyVersion),
        ticket: c.id
      }
    };
  }

  // Step 3: collect -> review
  if (step === "collect") {
    const branch = data.branch;
    if (!cleanVal) return { status: 400, error: "BAD_INPUT" };

    if (branch === "claim" || branch === "return" || branch === "refund_dispute") {
      if (DISALLOWED_EVIDENCE_DATA_RE.test(cleanVal)) {
        return { status: 400, error: "BAD_INPUT" };
      }
      const refMatch = cleanVal.match(/\b([A-Z]{2,12}-[0-9A-Z-]{2,20})\b/);
      const validRef = refMatch ? validateEvidenceRef(refMatch[1]) : null;
      if (validRef) {
        const evId = "EV-" + helpers.newHex12();
        sql.exec(
          "INSERT OR IGNORE INTO evidence (id, ticket, kind, origin, ref, review, created) VALUES (?, ?, 'photo', 'customer', ?, 'UNREVIEWED', ?)",
          evId,
          c.id,
          validRef,
          now
        );
        data.evidenceRef = validRef;
      }
      data.defectNote = redactText(cleanVal);
    } else if (branch === "diagnostic") {
      data.diagOutcome = cleanVal.toLowerCase();
    } else if (branch === "booking") {
      const idx = Number(cleanVal) - 1;
      const slots = Array.isArray(data.slots) ? data.slots : [];
      if (!Number.isInteger(idx) || idx < 0 || idx >= slots.length) {
        return { status: 400, error: "BAD_INPUT" };
      }
      data.chosenSlot = slots[idx];
    } else if (branch === "address_edit") {
      data.addressNeed = redactText(cleanVal);
    }

    const nextCaseVer = c.version + 1;
    data.caseVersion = nextCaseVer;
    sql.exec("UPDATE cases SET updated = ?, version = ? WHERE id = ?", now, nextCaseVer, c.id);
    sql.exec(
      "UPDATE journey SET step = 'review', version = ?, data = ? WHERE id = ?",
      nextJourneyVersion,
      JSON.stringify(data),
      journey.id
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', 'TURN', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ text: redactText(cleanVal), branch, step: "collect" })
    );

    const summaryText = branch === "cancel"
      ? renderSegment(c.lang, "cancelPrompt", { order: order.id, amount: helpers.formatINR(order.total) })
      : branch === "return"
        ? renderSegment(c.lang, "returnPrompt", { order: order.id })
        : `Review collected details for ${branch}: ${data.evidenceRef || data.chosenSlot?.label || data.diagOutcome || data.addressNeed || "ready"}. Send CONTINUE to submit.`;

    return {
      status: 200,
      body: {
        result: "OK",
        step: "review",
        reply: renderReply({ lang: c.lang, ticket: c.id, due: c.due, segments: [{ key: "clarifyHelp" }] }).replace(
          renderSegment(c.lang, "clarifyHelp"),
          summaryText
        ),
        version: String(nextJourneyVersion),
        ticket: c.id
      }
    };
  }

  // Step 4: review -> confirm (for mutations) OR handoff/verify (for read-only/appeals/booking)
  if (step === "review") {
    const branch = data.branch;

    // Diagnostic resolved -> VERIFY_CUSTOMER with diagnostic proof
    if (branch === "diagnostic" && (data.diagOutcome === "fixed" || cues.thanks)) {
      const nextCaseVer = c.version + 1;
      const evSeq = sql.exec(
        "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'ai', 'PROOF_VERIFIED', ?, NULL) RETURNING seq",
        c.id,
        now,
        JSON.stringify({ guideId: data.guideId || "GUIDE-01", actionsLog: ["Completed self-service guide"] })
      ).one().seq;
      const proof = {
        type: "DIAGNOSTIC",
        sourceIds: [order?.id ?? c.id, data.guideId || "GUIDE-01"],
        orderVersion: order?.version ?? null,
        snapshot: { guideId: data.guideId || "GUIDE-01", outcome: "fixed" },
        verifiedAt: now,
        eventSeq: evSeq
      };
      data.caseVersion = nextCaseVer;
      sql.exec(
        "UPDATE cases SET state = 'VERIFY_CUSTOMER', proof = ?, updated = ?, version = ? WHERE id = ?",
        JSON.stringify(proof),
        now,
        nextCaseVer,
        c.id
      );
      sql.exec(
        "UPDATE journey SET step = 'confirm', version = ?, data = ? WHERE id = ?",
        nextJourneyVersion,
        JSON.stringify(data),
        journey.id
      );
      return {
        status: 200,
        body: {
          result: "OK",
          step: "confirm",
          reply: renderReply({
            lang: c.lang,
            ticket: c.id,
            due: c.due,
            segments: [{ key: "verification", vars: { ticket: c.id } }]
          }),
          version: String(nextJourneyVersion),
          ticket: c.id
        }
      };
    }

    // Read-only / review-only branches skip confirmation challenge and route to human review
    if (branch === "address_edit" || branch === "claim" || branch === "refund_dispute" || branch === "booking" || branch === "diagnostic") {
      const targetQueue = branch === "refund_dispute" || branch === "claim" ? "BILLING" : "FULFILMENT";
      const reason = branch === "address_edit"
        ? "ADDRESS_REVIEW"
        : branch === "booking"
          ? "BOOKING_REQUEST"
          : branch === "diagnostic"
            ? "DIAGNOSTIC_UNRESOLVED"
            : "GUIDED_CLAIM_REVIEW";
      return handoffFromJourney(sql, {
        c,
        journey,
        queue: maxQueue(c.queue, targetQueue),
        reason,
        now,
        note: `Guided ${branch} submitted (${data.evidenceRef || data.chosenSlot?.label || data.diagOutcome || data.addressNeed || ""}).`
      });
    }

    // Mutation branch (cancel or return): recheck eligibility and create 5-minute CONFIRM challenge
    if (!order) {
      return handoffFromJourney(sql, { c, journey, queue: "FULFILMENT", reason: "MISSING_ORDER", now, note: "Order unavailable at review." });
    }
    const ledgerSum = summarizeLedger(order, ledger);
    const eligibleCancel = branch === "cancel" && (order.status === "PLACED" || order.status === "PACKED") && order.total <= HIGH_VALUE_PAISE && !ledgerSum.hasMissingCharge && !ledgerSum.hasDuplicateCharge && !ledgerSum.hasMismatchCharge && ledgerSum.refunds.length === 0;
    const eligibleReturn = branch === "return" && order.status === "DELIVERED" && !returnRow && order.delivered != null && now - order.delivered >= 0 && now - order.delivered <= RETURN_WINDOW_MS && order.total <= HIGH_VALUE_PAISE && !ledgerSum.hasMissingCharge && !ledgerSum.hasDuplicateCharge && !ledgerSum.hasMismatchCharge && ledgerSum.refunds.length === 0;

    if (!eligibleCancel && !eligibleReturn) {
      return handoffFromJourney(sql, {
        c,
        journey,
        queue: ledgerSum.hasDuplicateCharge || ledgerSum.hasMissingCharge ? "BILLING" : "FULFILMENT",
        reason: "INELIGIBLE_AT_REVIEW",
        now,
        note: `Guided ${branch} failed eligibility re-check at review.`
      });
    }

    const nonce = helpers.newNonce();
    const nextCaseVer = c.version + 1;
    const challenge = {
      action: branch,
      order: order.id,
      orderVersion: order.version,
      caseVersion: nextCaseVer,
      passDigest: journey.pass_digest,
      nonce,
      expires: now + CONFIRM_WINDOW_MS
    };
    data.caseVersion = nextCaseVer;
    data.orderVersion = order.version;
    sql.exec(
      "UPDATE cases SET state = 'NEED_CONFIRM', challenge = ?, updated = ?, version = ? WHERE id = ?",
      JSON.stringify(challenge),
      now,
      nextCaseVer,
      c.id
    );
    sql.exec(
      "UPDATE journey SET step = 'confirm', version = ?, data = ? WHERE id = ?",
      nextJourneyVersion,
      JSON.stringify(data),
      journey.id
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'ai', 'CHALLENGE_ISSUED', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ action: branch, order: order.id, actionsLog: [`Issued guided 5-minute ${branch} challenge`] })
    );

    const promptSeg = branch === "cancel"
      ? { key: "cancelPrompt", vars: { order: order.id, amount: helpers.formatINR(order.total) } }
      : { key: "returnPrompt", vars: { order: order.id } };

    return {
      status: 200,
      body: {
        result: "OK",
        step: "confirm",
        reply: renderReply({
          lang: c.lang,
          ticket: c.id,
          due: c.due,
          segments: [promptSeg, { key: "confirmation", vars: { code: nonce } }]
        }),
        version: String(nextJourneyVersion),
        ticket: c.id
      }
    };
  }

  // Step 5: confirm -> exit (requires literal typed CONFIRM <6-digit> or FIXED <ticket>)
  if (step === "confirm") {
    if (c.state === "VERIFY_CUSTOMER" && cues.fixedTicket && cues.fixedTicket === c.id) {
      const proof = c.proof ? JSON.parse(c.proof) : null;
      if (!proof || faultFlags.readbackMismatch) {
        return handoffFromJourney(sql, { c, journey, queue: c.queue, reason: "PROOF_INVALID", now, note: "Proof check failed at guided closure." });
      }
      const nextCaseVer = c.version + 1;
      sql.exec(
        "UPDATE cases SET state = 'CLOSED', closed = ?, due = NULL, overdue = 0, updated = ?, version = ? WHERE id = ?",
        now,
        now,
        nextCaseVer,
        c.id
      );
      sql.exec(
        "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', 'TURN', ?, NULL)",
        c.id,
        now,
        JSON.stringify({ text: cleanVal })
      );
      sql.exec("DELETE FROM journey WHERE id = ?", journey.id);
      return {
        status: 200,
        body: {
          result: "OK",
          step: "exit",
          reply: renderReply({ lang: c.lang, ticket: c.id, due: null, omitDue: true, segments: [{ key: "closed", vars: { ticket: c.id } }] }),
          version: String(nextJourneyVersion),
          ticket: c.id
        }
      };
    }

    const challenge = c.challenge ? JSON.parse(c.challenge) : null;
    if (!challenge) {
      return { status: 409, error: "CONFLICT" };
    }
    if (now >= challenge.expires) {
      sql.exec("UPDATE cases SET state = 'NEED_INFO', need = 'CLARIFY', challenge = NULL, updated = ?, version = version + 1 WHERE id = ?", now, c.id);
      enqueueDispatch(sql, {
        subject: c.id,
        ticket: c.id,
        customer: c.customer,
        kind: "deadline_warning",
        milestone: `journey-exp-${journey.id}`,
        channel: "whatsapp",
        purpose: "reminder",
        due: now,
        draftText: renderSegment(c.lang, "reminderDraft", { ticket: c.id }),
        now
      });
      sql.exec("DELETE FROM journey WHERE id = ?", journey.id);
      return { status: 409, error: "CONFLICT" };
    }

    if (cues.bareYes) {
      return {
        status: 200,
        body: {
          result: "OK",
          step: "confirm",
          reply: renderReply({
            lang: c.lang,
            ticket: c.id,
            due: c.due,
            segments: [{ key: "confirmation", vars: { code: challenge.nonce } }]
          }),
          version: String(journey.version),
          ticket: c.id
        }
      };
    }

    if (!cues.confirmCode || cues.confirmCode !== challenge.nonce) {
      return { status: 409, error: "CONFLICT" };
    }

    // Re-check order version & ledger at commit!
    if (!order || order.version !== challenge.orderVersion || faultFlags.readbackMismatch) {
      return handoffFromJourney(sql, {
        c,
        journey,
        queue: "FULFILMENT",
        reason: "STALE_ORDER_VERSION",
        now,
        note: "Order or ledger changed during guided confirmation."
      });
    }
    const ledgerCheck = summarizeLedger(order, ledger);
    if (ledgerCheck.hasMissingCharge || ledgerCheck.hasDuplicateCharge || ledgerCheck.hasMismatchCharge || ledgerCheck.refunds.length > 0) {
      return handoffFromJourney(sql, {
        c,
        journey,
        queue: "BILLING",
        reason: "LEDGER_CHANGED",
        now,
        note: "Ledger changed before guided confirmation commit."
      });
    }

    const effectKey = `${challenge.action}:${order.id}`;
    const existingEffect = sql.exec("SELECT * FROM effects WHERE key = ?", effectKey).toArray()[0] ?? null;
    if (existingEffect) {
      return { status: 409, error: "CONFLICT" };
    }

    let proof;
    let bodySeg;
    if (challenge.action === "cancel") {
      const updated = sql
        .exec("UPDATE orders SET status = 'CANCELLED', version = version + 1 WHERE id = ? AND version = ? RETURNING *", order.id, challenge.orderVersion)
        .toArray();
      if (updated.length !== 1) {
        return handoffFromJourney(sql, { c, journey, queue: "FULFILMENT", reason: "STALE_ORDER_VERSION", now, note: "Concurrent order write." });
      }
      const refundId = "RF-" + helpers.newHex12();
      sql.exec("INSERT INTO ledger (id, order_id, kind, amount, status, effect_key) VALUES (?, ?, 'REFUND', ?, 'PENDING', ?)", refundId, order.id, order.total, effectKey);
      sql.exec("INSERT INTO effects (key, ticket, action, result, at) VALUES (?, ?, 'CANCEL', ?, ?)", effectKey, c.id, JSON.stringify({ refundId, amount: order.total, nonce: challenge.nonce }), now);
      const checkOrder = sql.exec("SELECT * FROM orders WHERE id = ?", order.id).one();
      const checkRefund = sql.exec("SELECT * FROM ledger WHERE effect_key = ?", effectKey).one();
      proof = {
        type: "CANCEL",
        sourceIds: [order.id, refundId],
        orderVersion: checkOrder.version,
        snapshot: { status: checkOrder.status, refundId, amount: checkRefund.amount },
        verifiedAt: now
      };
      bodySeg = { key: "cancelled", vars: { order: order.id, ref: refundId } };
    } else {
      const retId = "RET-" + helpers.newHex12();
      sql.exec("INSERT INTO returns (id, order_id, status, effect_key) VALUES (?, ?, 'REQUESTED', ?)", retId, order.id, effectKey);
      sql.exec("INSERT INTO effects (key, ticket, action, result, at) VALUES (?, ?, 'RETURN', ?, ?)", effectKey, c.id, JSON.stringify({ returnId: retId, nonce: challenge.nonce }), now);
      const checkRet = sql.exec("SELECT * FROM returns WHERE effect_key = ?", effectKey).one();
      proof = {
        type: "RETURN",
        sourceIds: [order.id, retId],
        orderVersion: order.version,
        snapshot: { returnId: checkRet.id, status: checkRet.status },
        verifiedAt: now
      };
      bodySeg = { key: "returnLogged", vars: { ref: retId } };
    }

    const evSeq = sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'ai', 'PROOF_VERIFIED', ?, NULL) RETURNING seq",
      c.id,
      now,
      JSON.stringify({ action: challenge.action, order: order.id, actionsLog: [`Committed guided ${challenge.action}`] })
    ).one().seq;
    proof.eventSeq = evSeq;

    const nextCaseVer = c.version + 1;
    sql.exec(
      "UPDATE cases SET state = 'VERIFY_CUSTOMER', challenge = NULL, proof = ?, updated = ?, version = ? WHERE id = ?",
      JSON.stringify(proof),
      now,
      nextCaseVer,
      c.id
    );
    sql.exec(
      "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'customer', 'TURN', ?, NULL)",
      c.id,
      now,
      JSON.stringify({ text: cleanVal })
    );
    sql.exec("DELETE FROM journey WHERE id = ?", journey.id);

    return {
      status: 200,
      body: {
        result: "OK",
        step: "exit",
        reply: renderReply({
          lang: c.lang,
          ticket: c.id,
          due: c.due,
          segments: [bodySeg, { key: "verification", vars: { ticket: c.id } }]
        }),
        version: String(nextJourneyVersion),
        ticket: c.id
      }
    };
  }

  return { status: 409, error: "CONFLICT" };
}

function handoffFromJourney(sql, { c, journey, queue, reason, now, note }) {
  const nextDue = computeDue(now, queue, c.due);
  const reasons = (() => {
    try {
      const arr = JSON.parse(c.reasons || "[]");
      return arr.includes(reason) ? arr : [...arr, reason];
    } catch {
      return [reason];
    }
  })();
  sql.exec(
    `UPDATE cases
     SET owner = 'HUMAN',
         state = 'QUEUED',
         queue = ?,
         challenge = NULL,
         escalated = COALESCE(escalated, ?),
         due = ?,
         reasons = ?,
         updated = ?,
         version = version + 1
     WHERE id = ?`,
    queue,
    now,
    nextDue,
    JSON.stringify(reasons),
    now,
    c.id
  );
  sql.exec(
    "INSERT INTO events (ticket, at, actor, kind, detail, unique_key) VALUES (?, ?, 'ai', 'HANDOFF', ?, NULL)",
    c.id,
    now,
    JSON.stringify({ reason, note, actionsLog: [note] })
  );
  sql.exec(
    "INSERT OR IGNORE INTO alerts (key, ticket, kind, draft, at, status) VALUES (?, ?, 'HANDOFF', ?, ?, 'OPEN')",
    `${c.id}:${nextDue}:HANDOFF`,
    c.id,
    note,
    now
  );
  sql.exec("DELETE FROM journey WHERE id = ?", journey.id);
  return {
    status: 200,
    body: {
      result: "HANDOFF",
      step: "exit",
      reply: renderReply({ lang: c.lang, ticket: c.id, due: nextDue, segments: [{ key: "handoff" }] }),
      version: String(journey.version + 1),
      ticket: c.id
    }
  };
}
