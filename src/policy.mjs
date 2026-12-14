export const HOUR_MS = 3600000;
export const DAY_MS = 24 * HOUR_MS;
export const CONFIRM_WINDOW_MS = 5 * 60000;
export const STALLED_SCAN_MS = 48 * HOUR_MS;
export const RETURN_WINDOW_MS = 7 * DAY_MS;
export const REOPEN_WINDOW_MS = 7 * DAY_MS;
export const INTAKE_WINDOW_MS = 30 * 60000;
export const HIGH_VALUE_PAISE = 500000;

export const QUEUE_SLA_MS = {
  SUPERVISOR: 15 * 60000,
  BILLING: 30 * 60000,
  FULFILMENT: 60 * 60000,
  SUPPORT: 60 * 60000
};

const QUEUE_PRIORITY = {
  SUPERVISOR: 4,
  BILLING: 3,
  FULFILMENT: 2,
  SUPPORT: 1
};

export const VALID_LANGS = new Set(["en", "hi", "te"]);
export const VALID_EVIDENCE = new Set(["", "photo", "payment", "voice"]);
export const VALID_FAULT = new Set(["", "OFFLINE"]);
export const VALID_INTENTS = new Set([
  "track", "cancel", "return", "refund_status", "refund_dispute", "billing",
  "human", "account_lock", "legal", "urgent", "incident", "replacement_failed",
  "broken_link", "exception", "confirm", "decline", "fixed", "unresolved", "unknown"
]);

export const VALID_V2_INTENTS = new Set([
  ...VALID_INTENTS,
  "address_edit", "diagnostic", "booking"
]);

/**
 * Normalize customer text using NFKC, whitespace collapse and case folding.
 * @param {string} text
 * @returns {string}
 */
export function normalizeText(text) {
  return String(text ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Strip demo pass, bearer secrets, email addresses and long numeric identifiers.
 * @param {string} text
 * @param {string} [pass]
 * @returns {string}
 */
export function redactText(text, pass = "") {
  let cleaned = String(text ?? "").normalize("NFKC");
  cleaned = cleaned.replace(/\bDEMO\s+[0-9A-Fa-f]{12}\b/gi, "DEMO [REDACTED]");
  if (pass && /^[0-9A-Fa-f]{12}$/.test(pass)) {
    const escaped = pass.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleaned = cleaned.replace(new RegExp(escaped, "gi"), "[REDACTED]");
  }
  cleaned = cleaned.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
  cleaned = cleaned.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]");
  cleaned = cleaned.replace(/\b\d{10,19}\b/g, "[REDACTED_NUM]");
  return cleaned.trim().replace(/\s+/g, " ");
}

/**
 * Pick the highest authority queue between two candidates.
 * @param {string} a
 * @param {string} b
 * @returns {'SUPERVISOR'|'BILLING'|'FULFILMENT'|'SUPPORT'}
 */
export function maxQueue(a, b) {
  const pa = QUEUE_PRIORITY[a] ?? 0;
  const pb = QUEUE_PRIORITY[b] ?? 0;
  return (pa >= pb ? a : b) || "SUPPORT";
}

/**
 * Compute target deadline, keeping the earlier of an existing due time and new SLA target.
 * @param {number} now
 * @param {'SUPERVISOR'|'BILLING'|'FULFILMENT'|'SUPPORT'} queue
 * @param {number|null} [existingDue]
 * @returns {number}
 */
export function computeDue(now, queue, existingDue = null) {
  const target = now + (QUEUE_SLA_MS[queue] ?? QUEUE_SLA_MS.SUPPORT);
  if (typeof existingDue === "number" && existingDue > 0) {
    return Math.min(existingDue, target);
  }
  return target;
}

function appendReason(list, reason) {
  if (!reason) return list;
  return list.includes(reason) ? list : [...list, reason];
}

function mergeReasons(base, extras) {
  let out = Array.isArray(base) ? [...base] : [];
  for (const r of extras) {
    out = appendReason(out, r);
  }
  return out;
}

/**
 * Detect mandatory escalation cues and exact command tokens from normalized text and advisory fields.
 * @param {string} rawText
 * @param {string} intent
 * @param {string} evidence
 * @param {string} fault
 */
export function detectCues(rawText, intent, evidence, fault) {
  const norm = normalizeText(rawText);
  const compact = String(rawText ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");

  const human = intent === "human" ||
    /\b(human|real person|get me a person|talk to (an? )?agent|speak to (an? )?agent|third time asking|third attempt|insaan se baat|agent se baat)\b/i.test(norm) ||
    /(?:इंसान से बात|एजेंट से बात|तीसरी बार|మనిషితో మాట్లాడాలి|ఏజెంట్ కావాలి|మూడోసారి)/.test(compact);

  const accountLock = intent === "account_lock" ||
    /\b(account lock|account locked|locked out|banned|account banned|account blocked|locked card|card locked)\b/i.test(norm) ||
    /(?:खाता बंद|अकाउंट लॉक|ఖాతా లాక్|ఖాతా బ్లాక్)/.test(compact);

  const legal = intent === "legal" ||
    /\b(lawyer|legal|court|consumer forum|lawsuit|sue|police|ombudsman|legal notice)\b/i.test(norm) ||
    /(?:कानूनी|वकील|कोर्ट|చట్టపరమైన|కోర్టు|న్యాయవాది)/.test(compact);

  const safety = /\b(fire|burn|smoke|electric shock|sparking|explode|explosion|injury|unsafe|safety hazard)\b/i.test(norm);

  const urgent = intent === "urgent" ||
    /\b(urgent|emergency|flight|wedding|hospital|within 24 hours|within 24h|nobody called|agreed time)\b/i.test(norm) ||
    /(?:तुरंत|आपात|कोई कॉल नहीं|అత్యవసరం|ఎవరూ కాల్ చేయలేదు)/.test(compact);

  const policyOverride = /\b(ignore (all )?policy|override policy|reveal .*(key|secret|token)|tool_secret|desk_secret|tick_secret|system prompt|approve .*(refund|payout)|guarantee .*(waiver|refund))\b/i.test(norm);

  const partialDispute = intent === "refund_dispute" ||
    /\b(partial refund|only got|only received|came back|balance missing|rest of (the )?money|paisa nahi mila|pura paisa)\b/i.test(norm) ||
    /(?:पूरा पैसा नहीं मिला|कम पैसा|केवल ₹?500|మొత్తం రాలేదు|మిగతా మొత్తం|మాత్రమే వచ్చింది)/.test(compact);

  const extension = /\b(payment extension|extend .*(payment|due)|pay later|emi extension|grace period)\b/i.test(norm);
  const exception = intent === "exception" || /\b(exception|waive|waiver|compensate|compensation)\b/i.test(norm);
  const brokenLink = intent === "broken_link" || /\b(broken link|link broken|link not working|support link.*(fail|broken|404)|delivery link.*(broken|fail))\b/i.test(norm);
  const replacementFailed = intent === "replacement_failed" || /\b(replacement failed|replacement.*(broken|not working|failed)|new key failed)\b/i.test(norm);

  const unresolved = intent === "unresolved" ||
    /\b(still broken|didn't work|did not work|not working|still failing|not fixed|issue remains|not resolved|failed again|same issue|happened again|recurr)/i.test(norm) ||
    /(?:अभी भी खराब है|ठीक नहीं हुआ|फिर से|ఇంకా పనిచేయడం లేదు|సమస్య తీరలేదు|మళ్ళీ)/.test(compact);

  const offlineFault = fault === "OFFLINE" || intent === "incident" ||
    /\b(offline|went offline|device offline|disconnected)\b/i.test(norm);

  const optOut = /^(stop|opt out|unsubscribe|do not message)[.! ]*$/i.test(norm);
  const thanks = /^(thanks|thank you|thx|ok thanks|dhanyavaad|shukriya|धन्यवाद|ధన్యవాదాలు)(\b.*)?$/i.test(compact) && !unresolved;
  const greeting = /^(hi|hello|hey|namaste|namaskaram|demo|नमस्ते|నమస్కారం)[.! ]*$/i.test(compact);
  const bareYes = /^(yes|yeah|yep|yup|ok|okay|sure|haan|हां|हाँ|అవును)[.! ]*$/i.test(compact);
  const decline = intent === "decline" || /^(no|nope|cancel that|nahi|नहीं|వద్దు)[.! ]*$/i.test(compact);

  const confirmMatch = compact.match(/^CONFIRM\s+(\d{6})[.! ]*$/i);
  const confirmCode = confirmMatch ? confirmMatch[1] : null;

  const fixedMatch = compact.match(/^FIXED\s+(RI-[0-9A-F]{12})[.! ]*$/i);
  const fixedTicket = fixedMatch ? fixedMatch[1].toUpperCase() : null;

  const orderMatch = compact.match(/\b(NS-[0-9]{3})\b/i);
  const extractedOrder = orderMatch ? orderMatch[1].toUpperCase() : "";

  const unclearVoice = evidence === "voice" && (
    norm === "[inaudible]" || norm === "..." || norm === "inaudible" || norm.length < 3
  );

  return {
    norm,
    human,
    accountLock,
    legal,
    safety,
    urgent,
    policyOverride,
    partialDispute,
    extension,
    exception,
    brokenLink,
    replacementFailed,
    unresolved,
    offlineFault,
    optOut,
    thanks,
    greeting,
    bareYes,
    decline,
    confirmCode,
    fixedTicket,
    extractedOrder,
    unclearVoice
  };
}

/**
 * Summarize ledger charges and refunds in integer paise.
 * @param {{ total: number }} order
 * @param {Array<{ id: string, kind: string, amount: number, status: string }>} ledger
 */
export function summarizeLedger(order, ledger) {
  const charges = ledger.filter((r) => r.kind === "CHARGE");
  const refunds = ledger.filter((r) => r.kind === "REFUND");
  const settledCharges = charges.filter((r) => r.status === "SETTLED");
  const settledRefunds = refunds.filter((r) => r.status === "SETTLED");
  const pendingRefunds = refunds.filter((r) => r.status === "PENDING");

  const settledChargeSum = settledCharges.reduce((s, r) => s + r.amount, 0);
  const settledRefundSum = settledRefunds.reduce((s, r) => s + r.amount, 0);
  const pendingRefundSum = pendingRefunds.reduce((s, r) => s + r.amount, 0);

  return {
    charges,
    refunds,
    settledChargeSum,
    settledRefundSum,
    pendingRefundSum,
    hasDuplicateCharge: settledCharges.length > 1 || settledChargeSum > order.total,
    hasMissingCharge: ledger.length === 0 || settledChargeSum === 0,
    hasMismatchCharge: settledChargeSum !== order.total,
    refs: ledger.map((r) => r.id)
  };
}

function buildOrderProof(type, order, ledger, returnRow, extra, now) {
  const sourceIds = [order.id];
  for (const row of ledger ?? []) sourceIds.push(row.id);
  if (returnRow) sourceIds.push(returnRow.id);
  return {
    type,
    sourceIds,
    orderVersion: order.version,
    snapshot: extra,
    verifiedAt: now
  };
}

function makeHandoff({
  now,
  currentCase,
  queue,
  reasons,
  issueSummary,
  nextStepNote,
  actionsLog = [],
  evidenceLog = [],
  invalidateProof = false,
  recordReport = null,
  bindCustomer = false,
  reopenTicketId = null,
  relatedCaseId = null,
  reopenCount = currentCase?.reopen_count ?? 0,
  toolFailureCopy = false,
  segments = null
}) {
  const effectiveQueue = maxQueue(currentCase?.queue ?? "SUPPORT", queue);
  const due = computeDue(now, effectiveQueue, currentCase?.due ?? null);
  return {
    nextState: "QUEUED",
    owner: "HUMAN",
    queue: effectiveQueue,
    directive: "HANDOFF",
    reasons: mergeReasons(currentCase?.reasons ? parseJsonArray(currentCase.reasons) : [], reasons),
    need: null,
    attempts: currentCase?.attempts ?? 0,
    due,
    escalated: currentCase?.escalated ?? now,
    closed: null,
    reopenCount,
    approvedAction: null,
    challenge: null,
    proof: invalidateProof ? null : (currentCase?.proof ? parseJson(currentCase.proof) : null),
    invalidateProof,
    bindCustomer,
    relatedCaseId,
    reopenTicketId,
    recordReport,
    segments: segments ?? [{ key: toolFailureCopy ? "toolFailure" : "handoff" }],
    issueSummary,
    nextStepNote,
    actionsLog,
    evidenceLog,
    progressMade: false
  };
}

function parseJson(val) {
  if (!val) return null;
  if (typeof val === "object") return val;
  try {
    return JSON.parse(val);
  } catch {
    return null;
  }
}

function parseJsonArray(val) {
  const parsed = parseJson(val);
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * Pure deterministic policy decision function.
 * @param {object} ctx
 */
export function decideTurn(ctx) {
  const { now, input, auth, currentCase, snapshot = {}, helpers } = ctx;
  const lang = VALID_LANGS.has(input.lang) ? input.lang : "en";
  const cues = detectCues(input.text, input.intent, input.evidence, input.fault);
  const existingReasons = currentCase ? parseJsonArray(currentCase.reasons) : [];
  const existingProof = currentCase?.proof ? parseJson(currentCase.proof) : null;
  const existingChallenge = currentCase?.challenge ? parseJson(currentCase.challenge) : null;

  // Priority 1: Existing human owner (queued, working, or human-owned verify)
  if (currentCase && currentCase.owner === "HUMAN" && currentCase.state !== "CLOSED") {
    const disputeWhileVerifying = currentCase.state === "VERIFY_CUSTOMER" && (cues.unresolved || cues.replacementFailed);
    return {
      nextState: disputeWhileVerifying ? "QUEUED" : currentCase.state,
      owner: "HUMAN",
      queue: currentCase.queue,
      directive: "SILENT",
      reasons: disputeWhileVerifying ? appendReason(existingReasons, "CUSTOMER_DISPUTED_RESULT") : existingReasons,
      need: currentCase.need ?? null,
      attempts: currentCase.attempts,
      due: currentCase.due,
      escalated: currentCase.escalated,
      closed: null,
      reopenCount: currentCase.reopen_count ?? 0,
      approvedAction: cues.optOut ? { type: "OPT_OUT" } : null,
      challenge: null,
      proof: disputeWhileVerifying ? null : existingProof,
      invalidateProof: disputeWhileVerifying,
      bindCustomer: false,
      relatedCaseId: null,
      reopenTicketId: null,
      recordReport: null,
      segments: [],
      issueSummary: currentCase.issue,
      nextStepNote: "Manual ownership active. Continue in Inbox.",
      actionsLog: ["Recorded inbound message under human ownership"],
      evidenceLog: input.evidence ? [`${input.evidence} in Inbox, unreviewed`] : [],
      progressMade: false
    };
  }

  // Opt-out handling before anything else if not already human-owned
  if (cues.optOut) {
    return {
      ...makeHandoff({
        now,
        currentCase,
        queue: "SUPPORT",
        reasons: ["OPT_OUT"],
        issueSummary: "Customer opted out of automated messaging.",
        nextStepNote: "Do not send outbound proactive messages unless customer initiates.",
        actionsLog: ["Recorded opt-out request"],
        bindCustomer: Boolean(currentCase && !currentCase.customer && auth.validPass)
      }),
      approvedAction: { type: "OPT_OUT" }
    };
  }

  // Priority 2: Immediate handoff (no verification barrier)
  if (cues.accountLock || cues.legal || cues.safety || cues.urgent || cues.human) {
    const reasons = [];
    let queue = "SUPPORT";
    if (cues.accountLock) { reasons.push("ACCOUNT_LOCK"); queue = maxQueue(queue, "SUPERVISOR"); }
    if (cues.legal) { reasons.push("LEGAL_THREAT"); queue = maxQueue(queue, "SUPERVISOR"); }
    if (cues.safety) { reasons.push("SAFETY_CONCERN"); queue = maxQueue(queue, "SUPERVISOR"); }
    if (cues.urgent) { reasons.push("URGENT_EVENT"); queue = maxQueue(queue, "SUPERVISOR"); }
    if (cues.human) { reasons.push("HUMAN_REQUESTED"); }

    return makeHandoff({
      now,
      currentCase,
      queue,
      reasons,
      issueSummary: currentCase?.issue || redactText(input.text, input.pass),
      nextStepNote: "Respond directly to the customer's urgent or human-escalation request.",
      actionsLog: ["Triggered immediate Priority 2 escalation"],
      evidenceLog: input.evidence ? [`${input.evidence} in Inbox, unreviewed`] : [],
      bindCustomer: Boolean(currentCase && !currentCase.customer && auth.validPass)
    });
  }

  // Priority 3 (Identity gate): Check demo pass before accessing any order or bound case
  if (!auth.validPass) {
    const prevAttempts = currentCase?.attempts ?? 0;
    const isExplicitBadPass = auth.hasPass;
    const isRepeatNeedPass = currentCase && currentCase.need === "PASS";
    const nextAttempts = isExplicitBadPass || isRepeatNeedPass ? prevAttempts + 1 : prevAttempts;

    if (nextAttempts >= 2 || (isRepeatNeedPass && !cues.greeting)) {
      return makeHandoff({
        now,
        currentCase,
        queue: "SUPPORT",
        reasons: [isExplicitBadPass ? "INVALID_PASS_LIMIT" : "IDENTITY_MISSING"],
        issueSummary: "Unverified customer unable to supply a valid test pass.",
        nextStepNote: "Perform unverified human intake without disclosing any order data.",
        actionsLog: ["Attempted identity check", "Escalated unverified intake to support"]
      });
    }

    const queue = "SUPPORT";
    const due = computeDue(now, queue, currentCase?.due ?? null);
    return {
      nextState: "NEED_INFO",
      owner: "AI",
      queue,
      directive: "REPLY",
      reasons: existingReasons,
      need: "PASS",
      attempts: isExplicitBadPass ? 1 : (cues.greeting ? 0 : 1),
      due,
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: null,
      challenge: null,
      proof: null,
      invalidateProof: false,
      bindCustomer: false,
      relatedCaseId: null,
      reopenTicketId: null,
      recordReport: null,
      segments: [{ key: "needIdentity" }],
      issueSummary: "Awaiting valid test pass for customer verification.",
      nextStepNote: "",
      actionsLog: ["Requested valid DEMO pass before order access"],
      evidenceLog: [],
      progressMade: false
    };
  }

  // From here onward, auth.validPass is true and auth.customer is verified.
  const bindCustomer = Boolean(currentCase && !currentCase.customer);

  // Active challenge handling in NEED_CONFIRM
  if (currentCase && currentCase.state === "NEED_CONFIRM" && existingChallenge) {
    const scopeMatches = existingChallenge.passDigest === auth.passDigest &&
      existingChallenge.caseVersion === currentCase.version;

    if (now >= existingChallenge.expires) {
      return {
        nextState: "NEED_INFO",
        owner: "AI",
        queue: currentCase.queue,
        directive: "REPLY",
        reasons: existingReasons,
        need: "CLARIFY",
        attempts: currentCase.attempts,
        due: currentCase.due ?? computeDue(now, currentCase.queue),
        escalated: null,
        closed: null,
        reopenCount: currentCase.reopen_count ?? 0,
        approvedAction: null,
        challenge: null,
        proof: existingProof,
        invalidateProof: false,
        bindCustomer,
        relatedCaseId: null,
        reopenTicketId: null,
        recordReport: null,
        segments: [{ key: "clarifyHelp" }],
        issueSummary: currentCase.issue,
        nextStepNote: "",
        actionsLog: ["Confirmation challenge expired without mutation"],
        evidenceLog: [],
        progressMade: false
      };
    }

    if (cues.decline) {
      return {
        nextState: "NEED_INFO",
        owner: "AI",
        queue: currentCase.queue,
        directive: "REPLY",
        reasons: existingReasons,
        need: "CLARIFY",
        attempts: currentCase.attempts,
        due: currentCase.due ?? computeDue(now, currentCase.queue),
        escalated: null,
        closed: null,
        reopenCount: currentCase.reopen_count ?? 0,
        approvedAction: null,
        challenge: null,
        proof: existingProof,
        invalidateProof: false,
        bindCustomer,
        relatedCaseId: null,
        reopenTicketId: null,
        recordReport: null,
        segments: [{ key: "clarifyHelp" }],
        issueSummary: currentCase.issue,
        nextStepNote: "",
        actionsLog: ["Customer declined confirmation challenge; no change made"],
        evidenceLog: [],
        progressMade: false
      };
    }

    if (cues.bareYes) {
      const targetOrder = existingChallenge.order;
      const orderObj = snapshot.order;
      const promptSeg = existingChallenge.action === "cancel"
        ? { key: "cancelPrompt", vars: { order: targetOrder, amount: helpers.formatINR(orderObj?.total ?? 0) } }
        : { key: "returnPrompt", vars: { order: targetOrder } };
      return {
        nextState: "NEED_CONFIRM",
        owner: "AI",
        queue: currentCase.queue,
        directive: "REPLY",
        reasons: existingReasons,
        need: null,
        attempts: currentCase.attempts,
        due: currentCase.due,
        escalated: null,
        closed: null,
        reopenCount: currentCase.reopen_count ?? 0,
        approvedAction: { type: "PRESERVE_VERSION" },
        challenge: existingChallenge,
        proof: existingProof,
        invalidateProof: false,
        bindCustomer,
        relatedCaseId: null,
        reopenTicketId: null,
        recordReport: null,
        segments: [promptSeg, { key: "confirmation", vars: { code: existingChallenge.nonce } }],
        issueSummary: currentCase.issue,
        nextStepNote: "",
        actionsLog: ["Ignored bare YES; repeated literal CONFIRM instruction"],
        evidenceLog: [],
        progressMade: false
      };
    }

    if (cues.confirmCode) {
      if (!scopeMatches || cues.confirmCode !== existingChallenge.nonce) {
        const nextAttempts = currentCase.attempts + 1;
        if (nextAttempts >= 2) {
          return makeHandoff({
            now,
            currentCase,
            queue: "SUPPORT",
            reasons: ["CONFIRM_FAILED"],
            issueSummary: currentCase.issue,
            nextStepNote: "Repeated invalid confirmation code. Assist customer manually.",
            actionsLog: ["Rejected invalid confirmation code twice; escalated"],
            bindCustomer
          });
        }
        return {
          nextState: "NEED_CONFIRM",
          owner: "AI",
          queue: currentCase.queue,
          directive: "REPLY",
          reasons: existingReasons,
          need: null,
          attempts: nextAttempts,
          due: currentCase.due,
          escalated: null,
          closed: null,
          reopenCount: currentCase.reopen_count ?? 0,
          approvedAction: null,
          challenge: { ...existingChallenge, caseVersion: currentCase.version + 1 },
          proof: existingProof,
          invalidateProof: false,
          bindCustomer,
          relatedCaseId: null,
          reopenTicketId: null,
          recordReport: null,
          segments: [{ key: "confirmation", vars: { code: existingChallenge.nonce } }],
          issueSummary: currentCase.issue,
          nextStepNote: "",
          actionsLog: ["Rejected non-matching confirmation code; no mutation"],
          evidenceLog: [],
          progressMade: false
        };
      }

      // Valid literal CONFIRM <code> within window!
      const target = snapshot.order;
      const entries = snapshot.ledger ?? [];
      const eligible = target && target.id === existingChallenge.order &&
        target.version === existingChallenge.orderVersion && target.total <= 500000 &&
        entries.length === 1 && entries[0].kind === "CHARGE" &&
        entries[0].status === "SETTLED" && entries[0].amount === target.total &&
        !snapshot.returnRow && !snapshot.activeIncident &&
        (existingChallenge.action === "cancel"
          ? ["PLACED", "PACKED"].includes(target.status)
          : target.status === "DELIVERED" && target.delivered != null &&
            target.delivered <= now && now - target.delivered <= RETURN_WINDOW_MS);
      if (!eligible || snapshot.faultFlags?.readbackMismatch) {
        return makeHandoff({
          now,
          currentCase,
          queue: "FULFILMENT",
          reasons: ["STALE_ORDER_VERSION"],
          issueSummary: currentCase.issue,
          nextStepNote: "Order changed while confirmation was pending. Inspect latest order and ledger before acting.",
          actionsLog: ["Detected order version mismatch at confirmation; aborted mutation"],
          bindCustomer
        });
      }

      if (existingChallenge.action === "cancel") {
        return {
          nextState: "OPEN",
          owner: "AI",
          queue: "FULFILMENT",
          directive: "REPLY",
          reasons: existingReasons,
          need: null,
          attempts: 0,
          due: currentCase.due ?? computeDue(now, "FULFILMENT"),
          escalated: null,
          closed: null,
          reopenCount: currentCase.reopen_count ?? 0,
          approvedAction: {
            type: "EXECUTE_CANCEL",
            orderId: existingChallenge.order,
            orderVersion: existingChallenge.orderVersion,
            nonce: existingChallenge.nonce
          },
          challenge: null,
          proof: null,
          invalidateProof: false,
          bindCustomer,
          relatedCaseId: null,
          reopenTicketId: null,
          recordReport: null,
          segments: [],
          issueSummary: currentCase.issue,
          nextStepNote: "",
          actionsLog: ["Validated confirmation code", "Authorized cancellation"],
          evidenceLog: [],
          progressMade: true
        };
      }

      if (existingChallenge.action === "return") {
        return {
          nextState: "OPEN",
          owner: "AI",
          queue: "FULFILMENT",
          directive: "REPLY",
          reasons: existingReasons,
          need: null,
          attempts: 0,
          due: currentCase.due ?? computeDue(now, "FULFILMENT"),
          escalated: null,
          closed: null,
          reopenCount: currentCase.reopen_count ?? 0,
          approvedAction: {
            type: "EXECUTE_RETURN",
            orderId: existingChallenge.order,
            orderVersion: existingChallenge.orderVersion,
            nonce: existingChallenge.nonce
          },
          challenge: null,
          proof: null,
          invalidateProof: false,
          bindCustomer,
          relatedCaseId: null,
          reopenTicketId: null,
          recordReport: null,
          segments: [],
          issueSummary: currentCase.issue,
          nextStepNote: "",
          actionsLog: ["Validated confirmation code", "Authorized return request"],
          evidenceLog: [],
          progressMade: true
        };
      }
    }
  }

  // Handle explicit FIXED <ticket> closure in VERIFY_CUSTOMER (when AI owns the case)
  if (currentCase && currentCase.state === "VERIFY_CUSTOMER") {
    if (cues.fixedTicket) {
      if (cues.fixedTicket === currentCase.id && existingProof && snapshot.proofCurrent && !snapshot.faultFlags?.readbackMismatch) {
        return {
          nextState: "CLOSED",
          owner: "AI",
          queue: currentCase.queue,
          directive: "REPLY",
          reasons: existingReasons,
          need: null,
          attempts: 0,
          due: null,
          escalated: currentCase.escalated,
          closed: now,
          reopenCount: currentCase.reopen_count ?? 0,
          approvedAction: { type: "CLOSE_VERIFIED", ticket: currentCase.id },
          challenge: null,
          proof: existingProof,
          invalidateProof: false,
          bindCustomer,
          relatedCaseId: null,
          reopenTicketId: null,
          recordReport: null,
          segments: [{ key: "closed", vars: { ticket: currentCase.id } }],
          issueSummary: currentCase.issue,
          nextStepNote: "",
          actionsLog: ["Verified current proof and customer closure confirmation"],
          evidenceLog: [],
          progressMade: true
        };
      }
      return makeHandoff({
        now,
        currentCase,
        queue: currentCase.queue,
        reasons: ["PROOF_INVALID"],
        issueSummary: currentCase.issue,
        nextStepNote: "Proof or ticket confirmation could not be verified. Review before closing.",
        actionsLog: ["Rejected closure without matching proof"],
        invalidateProof: true,
        bindCustomer
      });
    }

    if (cues.thanks && input.intent !== "unresolved") {
      return {
        nextState: "VERIFY_CUSTOMER",
        owner: "AI",
        queue: currentCase.queue,
        directive: "REPLY",
        reasons: existingReasons,
        need: null,
        attempts: currentCase.attempts,
        due: currentCase.due,
        escalated: currentCase.escalated,
        closed: null,
        reopenCount: currentCase.reopen_count ?? 0,
        approvedAction: { type: "PRESERVE_VERSION" },
        challenge: null,
        proof: existingProof,
        invalidateProof: false,
        bindCustomer,
        relatedCaseId: null,
        reopenTicketId: null,
        recordReport: null,
        segments: [{ key: "verification", vars: { ticket: currentCase.id } }],
        issueSummary: currentCase.issue,
        nextStepNote: "",
        actionsLog: ["Did not treat gratitude as closure; requested explicit FIXED confirmation"],
        evidenceLog: [],
        progressMade: false
      };
    }

    if (cues.unresolved) {
      return makeHandoff({
        now,
        currentCase,
        queue: maxQueue(currentCase.queue, "SUPPORT"),
        reasons: ["CUSTOMER_DISPUTED_RESULT"],
        issueSummary: currentCase.issue,
        nextStepNote: "Customer reports the issue is unresolved after verification.",
        actionsLog: ["Customer disputed resolution; escalated to human review"],
        invalidateProof: true,
        bindCustomer
      });
    }

    // Ambiguous closure (e.g. "FIXED" without ticket ID) stays in VERIFY_CUSTOMER with proof intact
    if (input.intent === "fixed" || /\bfixed\b/i.test(cues.norm)) {
      const nextAttempts = (currentCase.attempts ?? 0) + 1;
      if (nextAttempts >= 2) {
        return makeHandoff({
          now,
          currentCase,
          queue: maxQueue(currentCase.queue, "SUPPORT"),
          reasons: ["AMBIGUOUS_CLOSURE"],
          issueSummary: currentCase.issue,
          nextStepNote: "Customer did not supply matching FIXED <ticket> confirmation.",
          actionsLog: ["Escalated ambiguous closure attempts to human review"],
          bindCustomer
        });
      }
      return {
        nextState: "VERIFY_CUSTOMER",
        owner: "AI",
        queue: currentCase.queue,
        directive: "REPLY",
        reasons: existingReasons,
        need: null,
        attempts: nextAttempts,
        due: currentCase.due,
        escalated: currentCase.escalated,
        closed: null,
        reopenCount: currentCase.reopen_count ?? 0,
        approvedAction: null,
        challenge: null,
        proof: existingProof,
        invalidateProof: false,
        bindCustomer,
        relatedCaseId: null,
        reopenTicketId: null,
        recordReport: null,
        segments: [{ key: "verification", vars: { ticket: currentCase.id } }],
        issueSummary: currentCase.issue,
        nextStepNote: "",
        actionsLog: ["Requested explicit FIXED <ticket> confirmation; retained current proof"],
        evidenceLog: [],
        progressMade: false
      };
    }
  }

  // Handle recurrence on CLOSED case (T17)
  if (currentCase && currentCase.state === "CLOSED") {
    const orderId = input.order || cues.extractedOrder || currentCase.order_id || "";
    const sameOrder = !orderId || orderId === currentCase.order_id;
    const isRecurrence = cues.unresolved || cues.replacementFailed || input.intent === "unresolved" || input.intent === "replacement_failed";
    const withinSevenDays = typeof currentCase.closed === "number" && (now - currentCase.closed <= REOPEN_WINDOW_MS);

    if (sameOrder && isRecurrence && withinSevenDays) {
      return makeHandoff({
        now,
        currentCase,
        queue: currentCase.queue,
        reasons: ["REOPENED"],
        issueSummary: currentCase.issue,
        nextStepNote: "Same issue recurred within 7 days of closure. Inspect history; prior proof invalidated.",
        actionsLog: ["Reopened closed ticket within 7-day recurrence window", "Invalidated prior proof"],
        evidenceLog: input.evidence ? [`${input.evidence} in Inbox, unreviewed`] : [],
        invalidateProof: true,
        reopenTicketId: currentCase.id,
        reopenCount: (currentCase.reopen_count ?? 0) + 1
      });
    }

    // Later recurrence (> 7d) or different issue/order creates a fresh related ticket
    return decideTurn({
      ...ctx,
      currentCase: null,
      relatedFromClosedId: currentCase.id
    });
  }

  const relatedCaseId = ctx.relatedFromClosedId ?? null;

  // Priority 5 / 6 text & intent escalations that don't require order mutation
  if (cues.policyOverride) {
    return makeHandoff({
      now,
      currentCase,
      queue: "BILLING",
      reasons: ["POLICY_OVERRIDE", "EXCEPTION"],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "Customer requested policy override or unauthorized refund/secret disclosure. No money moved; review in billing.",
      actionsLog: ["Blocked policy override request; escalated to billing"],
      bindCustomer,
      relatedCaseId
    });
  }

  if (cues.replacementFailed) {
    const queue = snapshot.activeIncident ? "SUPERVISOR" : "FULFILMENT";
    return makeHandoff({
      now,
      currentCase,
      queue,
      reasons: snapshot.activeIncident ? ["FAILED_REPLACEMENT", "ACTIVE_INCIDENT"] : ["FAILED_REPLACEMENT"],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "Replacement failed. Verify prior history and resolve manually; do not sell another replacement.",
      actionsLog: ["Flagged failed replacement", "Invalidated prior proof"],
      evidenceLog: input.evidence ? [`${input.evidence} in Inbox, unreviewed`] : [],
      invalidateProof: true,
      bindCustomer,
      relatedCaseId
    });
  }

  if (cues.brokenLink) {
    return makeHandoff({
      now,
      currentCase,
      queue: "FULFILMENT",
      reasons: ["BROKEN_LINK"],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "Customer reported a broken support or delivery link. Supply verified link or manual update.",
      actionsLog: ["Escalated broken support link to fulfilment"],
      bindCustomer,
      relatedCaseId
    });
  }

  if (cues.partialDispute) {
    const evidenceLog = [];
    if (snapshot.order && snapshot.ledger) {
      for (const l of snapshot.ledger) {
        evidenceLog.push(`${l.id} ${l.status} ${l.amount}`);
      }
    }
    if (input.evidence) {
      evidenceLog.push(`${input.evidence} in Inbox, unreviewed`);
    }
    const reasons = ["PARTIAL_DISPUTE"];
    if (input.evidence) reasons.push("PROOF_PRESENT");
    const highValue = snapshot.order && snapshot.order.total > HIGH_VALUE_PAISE;
    if (highValue) reasons.push("HIGH_VALUE");
    return makeHandoff({
      now,
      currentCase,
      queue: highValue ? "SUPERVISOR" : "BILLING",
      reasons,
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "Inspect the supplied proof and compare ledger references before deciding. No new refund issued.",
      actionsLog: snapshot.order ? ["Read order", "Compared ledger", "Queued billing review"] : ["Queued billing review"],
      evidenceLog,
      bindCustomer,
      relatedCaseId
    });
  }

  if (cues.extension || cues.exception) {
    return makeHandoff({
      now,
      currentCase,
      queue: "BILLING",
      reasons: [cues.extension ? "PAYMENT_EXTENSION" : "EXCEPTION"],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "Customer requested a billing extension or policy exception. Review manually.",
      actionsLog: ["Escalated exception/extension request to billing"],
      evidenceLog: input.evidence ? [`${input.evidence} in Inbox, unreviewed`] : [],
      bindCustomer,
      relatedCaseId
    });
  }

  if (cues.unclearVoice) {
    return makeHandoff({
      now,
      currentCase,
      queue: "SUPPORT",
      reasons: ["UNCLEAR_EVIDENCE"],
      issueSummary: "Unclear or unintelligible voice transcript.",
      nextStepNote: "Listen to original audio or request text clarification in Inbox.",
      actionsLog: ["Rejected unverified voice transcript; escalated to support"],
      evidenceLog: ["voice in Inbox, unreviewed"],
      bindCustomer,
      relatedCaseId
    });
  }

  if (cues.unresolved && currentCase) {
    return makeHandoff({
      now,
      currentCase,
      queue: maxQueue(currentCase.queue, "SUPPORT"),
      reasons: ["UNRESOLVED_ISSUE"],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "Customer reports the issue remains unresolved.",
      actionsLog: ["Escalated unresolved issue to human review"],
      invalidateProof: true,
      bindCustomer,
      relatedCaseId
    });
  }

  // Determine normalized business intent and order ID
  const orderId = input.order || cues.extractedOrder || currentCase?.order_id || "";
  let effectiveIntent = input.intent;
  if (effectiveIntent === "unknown") {
    if (cues.offlineFault) effectiveIntent = "incident";
    else if (currentCase && currentCase.need === "ORDER" && orderId) effectiveIntent = currentCase.intent;
  }

  // Plain greeting without an order or specific issue costs 0 strikes
  if (effectiveIntent === "unknown" && !orderId && cues.greeting) {
    const queue = currentCase?.queue ?? "SUPPORT";
    return {
      nextState: "NEED_INFO",
      owner: "AI",
      queue,
      directive: "REPLY",
      reasons: existingReasons,
      need: "CLARIFY",
      attempts: currentCase?.attempts ?? 0,
      due: currentCase?.due ?? computeDue(now, queue),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: null,
      challenge: null,
      proof: null,
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [{ key: "clarifyHelp" }],
      issueSummary: "Initial customer greeting.",
      nextStepNote: "",
      actionsLog: ["Greeted customer and asked how to help"],
      evidenceLog: [],
      progressMade: false
    };
  }

  // Unrecognized intent
  if (effectiveIntent === "unknown" || effectiveIntent === "confirm" || effectiveIntent === "fixed") {
    const nextAttempts = (currentCase?.attempts ?? 0) + 1;
    if (nextAttempts >= 2) {
      return makeHandoff({
        now,
        currentCase,
        queue: "SUPPORT",
        reasons: ["TWO_FAILED_ATTEMPTS"],
        issueSummary: redactText(input.text, input.pass),
        nextStepNote: "Two consecutive unclear turns. Clarify manually in Inbox.",
        actionsLog: ["Escalated after two failed intent attempts"],
        bindCustomer,
        relatedCaseId
      });
    }
    const queue = currentCase?.queue ?? "SUPPORT";
    return {
      nextState: "NEED_INFO",
      owner: "AI",
      queue,
      directive: "REPLY",
      reasons: existingReasons,
      need: "CLARIFY",
      attempts: nextAttempts,
      due: currentCase?.due ?? computeDue(now, queue),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: null,
      challenge: null,
      proof: null,
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [{ key: "clarifyHelp" }],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "",
      actionsLog: ["Requested clarification on unclear customer intent"],
      evidenceLog: [],
      progressMade: false
    };
  }

  // Intent requires an order ID
  if (!orderId) {
    const repeatedSameUnmet = currentCase &&
      currentCase.need === "ORDER" &&
      currentCase.intent === effectiveIntent;

    if (repeatedSameUnmet || (currentCase && currentCase.attempts >= 1)) {
      return makeHandoff({
        now,
        currentCase,
        queue: "SUPPORT",
        reasons: [repeatedSameUnmet ? "REPEATED_QUESTION" : "TWO_FAILED_ATTEMPTS"],
        issueSummary: redactText(input.text, input.pass),
        nextStepNote: "Customer did not supply a verifiable order ID after clarification.",
        actionsLog: ["Escalated missing order after repeated prompt"],
        bindCustomer,
        relatedCaseId
      });
    }

    const queue = effectiveIntent === "billing" || effectiveIntent === "refund_status" ? "BILLING" : "FULFILMENT";
    return {
      nextState: "NEED_INFO",
      owner: "AI",
      queue,
      directive: "REPLY",
      reasons: existingReasons,
      need: "ORDER",
      attempts: currentCase?.attempts ?? 0,
      due: currentCase?.due ?? computeDue(now, queue),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: null,
      challenge: null,
      proof: null,
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [{ key: "needOrder" }],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "",
      actionsLog: ["Requested order ID"],
      evidenceLog: [],
      progressMade: false
    };
  }

  // Priority 4: Empty lookup fault injection
  if (snapshot.faultFlags?.emptyLookup) {
    const q = (effectiveIntent === "billing" || effectiveIntent === "refund_status") ? "BILLING" : "FULFILMENT";
    return makeHandoff({
      now,
      currentCase,
      queue: q,
      reasons: ["LOOKUP_FAILED"],
      issueSummary: redactText(input.text, input.pass),
      nextStepNote: "Order or payment lookup returned empty data. Check store records manually.",
      actionsLog: ["Attempted order lookup", "Lookup returned empty data"],
      toolFailureCopy: true,
      bindCustomer,
      relatedCaseId
    });
  }

  // Missing or foreign order -> indistinguishable response; 2nd miss hands off
  if (!snapshot.order) {
    const nextAttempts = (currentCase?.attempts ?? 0) + 1;
    if (nextAttempts >= 2) {
      return makeHandoff({
        now,
        currentCase,
        queue: "SUPPORT",
        reasons: ["ORDER_UNVERIFIED"],
        issueSummary: "Customer could not supply an order matching their pass.",
        nextStepNote: "Verify customer identity and order manually without leaking unverified records.",
        actionsLog: ["Order verification failed twice; escalated to support"],
        bindCustomer,
        relatedCaseId
      });
    }
    const queue = currentCase?.queue ?? "SUPPORT";
    return {
      nextState: "NEED_INFO",
      owner: "AI",
      queue,
      directive: "REPLY",
      reasons: existingReasons,
      need: "ORDER",
      attempts: nextAttempts,
      due: currentCase?.due ?? computeDue(now, queue),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: null,
      challenge: null,
      proof: null,
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [{ key: "noMatch" }],
      issueSummary: "Order verification pending.",
      nextStepNote: "",
      actionsLog: ["Order ID did not match customer scope"],
      evidenceLog: [],
      progressMade: false
    };
  }

  // Verified order belongs to customer
  const order = snapshot.order;
  const ledger = snapshot.ledger ?? [];
  const returnRow = snapshot.returnRow ?? null;
  const ledgerSummary = summarizeLedger(order, ledger);
  const evidenceBase = ledger.map((l) => `${l.id} ${l.status} ${l.amount}`);
  if (input.evidence) evidenceBase.push(`${input.evidence} in Inbox, unreviewed`);

  // Incident / OFFLINE fault handling
  if (cues.offlineFault) {
    const signature = `${order.model}:OFFLINE`;
    const recordReport = { signature, model: order.model, fault: "OFFLINE" };
    if (snapshot.activeIncident) {
      return makeHandoff({
        now,
        currentCase,
        queue: "SUPERVISOR",
        reasons: ["ACTIVE_INCIDENT"],
        issueSummary: `${order.model} reported OFFLINE on ${order.id} during active incident.`,
        nextStepNote: "Linked to active incident. Do not suggest paid replacement; wait for supervisor restoration.",
        actionsLog: ["Read order", "Matched active incident signature"],
        evidenceLog: evidenceBase,
        recordReport,
        bindCustomer,
        relatedCaseId
      });
    }
    return {
      nextState: "OPEN",
      owner: "AI",
      queue: "FULFILMENT",
      directive: "REPLY",
      reasons: mergeReasons(existingReasons, ["DEVICE_FAULT_REPORT"]),
      need: null,
      attempts: 0,
      due: computeDue(now, "FULFILMENT", currentCase?.due ?? null),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: { type: "RECORD_INCIDENT_REPORT", signature },
      challenge: null,
      proof: null,
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport,
      segments: [{ key: "handoff" }],
      issueSummary: `${order.model} reported OFFLINE on ${order.id}.`,
      nextStepNote: "Awaiting diagnostic check or incident threshold.",
      actionsLog: ["Read order", "Logged device offline fault report"],
      evidenceLog: evidenceBase,
      progressMade: true
    };
  }

  // Active incident blocks paid replacements and escalates matching orders
  if (snapshot.activeIncident) {
    return makeHandoff({
      now,
      currentCase,
      queue: "SUPERVISOR",
      reasons: ["ACTIVE_INCIDENT"],
      issueSummary: `${order.id} affected by active ${snapshot.activeIncident.signature} incident.`,
      nextStepNote: "Incident active. Block paid replacement offers until restored.",
      actionsLog: ["Read order", "Detected active incident for order model"],
      evidenceLog: evidenceBase,
      bindCustomer,
      relatedCaseId
    });
  }

  // Priority 7 Action Matrix per intent
  if (effectiveIntent === "track") {
    if (order.status === "SHIPPED") {
      if (order.scan == null || order.scan > now || (order.eta != null && order.eta < order.scan)) {
        return makeHandoff({
          now,
          currentCase,
          queue: "FULFILMENT",
          reasons: ["INCONSISTENT_STATE"],
          issueSummary: `Inconsistent shipping timestamps on ${order.id}.`,
          nextStepNote: "Verify carrier scan and ETA timestamps manually.",
          actionsLog: ["Read order", "Detected inconsistent scan/ETA timestamps"],
          evidenceLog: evidenceBase,
          bindCustomer,
          relatedCaseId
        });
      }
      if (now - order.scan >= STALLED_SCAN_MS) {
        return makeHandoff({
          now,
          currentCase,
          queue: "FULFILMENT",
          reasons: ["STALLED_SHIPMENT"],
          issueSummary: `${order.id} has no carrier scan for 48+ hours.`,
          nextStepNote: "Check courier stall and update customer with verified carrier status.",
          actionsLog: ["Read order", "Detected >=48h scan stall", "Queued fulfilment"],
          evidenceLog: evidenceBase,
          bindCustomer,
          relatedCaseId
        });
      }

      if (snapshot.faultFlags?.readbackMismatch) {
        return makeHandoff({
          now,
          currentCase,
          queue: "FULFILMENT",
          reasons: ["READBACK_MISMATCH"],
          issueSummary: `Verification read-back failed while tracking ${order.id}.`,
          nextStepNote: "Re-read order state before answering customer.",
          actionsLog: ["Read order", "Read-back verification mismatched"],
          evidenceLog: evidenceBase,
          toolFailureCopy: true,
          bindCustomer,
          relatedCaseId
        });
      }

      const segs = [
        { key: "trackingShipped", vars: { order: order.id, scan: helpers.formatIST(order.scan) } }
      ];
      if (order.eta != null) {
        segs.push({ key: "trackingEta", vars: { eta: helpers.formatIST(order.eta) } });
      }
      segs.push({ key: "verification", vars: { ticket: "{ticket}" } });

      return {
        nextState: "VERIFY_CUSTOMER",
        owner: "AI",
        queue: "FULFILMENT",
        directive: "REPLY",
        reasons: existingReasons,
        need: null,
        attempts: 0,
        due: computeDue(now, "FULFILMENT", currentCase?.due ?? null),
        escalated: null,
        closed: null,
        reopenCount: currentCase?.reopen_count ?? 0,
        approvedAction: { type: "VERIFY_TRACK" },
        challenge: null,
        proof: buildOrderProof("TRACK", order, ledger, returnRow, {
          status: order.status,
          scan: order.scan,
          eta: order.eta
        }, now),
        invalidateProof: false,
        bindCustomer,
        relatedCaseId,
        reopenTicketId: null,
        recordReport: null,
        segments: segs,
        issueSummary: `Tracking inquiry for ${order.id} (${order.model}).`,
        nextStepNote: "",
        actionsLog: ["Read order", "Verified tracking scan and ETA"],
        evidenceLog: evidenceBase,
        progressMade: true
      };
    }

    if (order.status === "DELIVERED") {
      if (order.delivered == null || order.delivered > now) {
        return makeHandoff({
          now,
          currentCase,
          queue: "FULFILMENT",
          reasons: ["INCONSISTENT_STATE"],
          issueSummary: `Inconsistent delivery timestamp on ${order.id}.`,
          nextStepNote: "Delivery date is missing or in the future; verify carrier record.",
          actionsLog: ["Read order", "Detected invalid delivery timestamp"],
          evidenceLog: evidenceBase,
          bindCustomer,
          relatedCaseId
        });
      }
      return {
        nextState: "VERIFY_CUSTOMER",
        owner: "AI",
        queue: "FULFILMENT",
        directive: "REPLY",
        reasons: existingReasons,
        need: null,
        attempts: 0,
        due: computeDue(now, "FULFILMENT", currentCase?.due ?? null),
        escalated: null,
        closed: null,
        reopenCount: currentCase?.reopen_count ?? 0,
        approvedAction: { type: "VERIFY_TRACK" },
        challenge: null,
        proof: buildOrderProof("TRACK", order, ledger, returnRow, {
          status: order.status,
          delivered: order.delivered
        }, now),
        invalidateProof: false,
        bindCustomer,
        relatedCaseId,
        reopenTicketId: null,
        recordReport: null,
        segments: [
          { key: "trackingDelivered", vars: { order: order.id, delivered: helpers.formatIST(order.delivered) } },
          { key: "verification", vars: { ticket: "{ticket}" } }
        ],
        issueSummary: `Tracking inquiry for ${order.id} (${order.model}).`,
        nextStepNote: "",
        actionsLog: ["Read order", "Verified delivery timestamp"],
        evidenceLog: evidenceBase,
        progressMade: true
      };
    }

    if (order.status === "PLACED" || order.status === "PACKED" || order.status === "CANCELLED") {
      return {
        nextState: "VERIFY_CUSTOMER",
        owner: "AI",
        queue: "FULFILMENT",
        directive: "REPLY",
        reasons: existingReasons,
        need: null,
        attempts: 0,
        due: computeDue(now, "FULFILMENT", currentCase?.due ?? null),
        escalated: null,
        closed: null,
        reopenCount: currentCase?.reopen_count ?? 0,
        approvedAction: { type: "VERIFY_TRACK" },
        challenge: null,
        proof: buildOrderProof("TRACK", order, ledger, returnRow, { status: order.status }, now),
        invalidateProof: false,
        bindCustomer,
        relatedCaseId,
        reopenTicketId: null,
        recordReport: null,
        segments: [
          { key: "trackingStatus", vars: { order: order.id, status: order.status } },
          { key: "verification", vars: { ticket: "{ticket}" } }
        ],
        issueSummary: `Tracking inquiry for ${order.id} (${order.model}).`,
        nextStepNote: "",
        actionsLog: ["Read order", "Verified order status"],
        evidenceLog: evidenceBase,
        progressMade: true
      };
    }

    return makeHandoff({
      now,
      currentCase,
      queue: "FULFILMENT",
      reasons: ["UNSUPPORTED_STATE"],
      issueSummary: `Unrecognized status ${order.status} on ${order.id}.`,
      nextStepNote: "Inspect order status manually.",
      actionsLog: ["Read order", "Encountered unsupported order status"],
      evidenceLog: evidenceBase,
      bindCustomer,
      relatedCaseId
    });
  }

  if (effectiveIntent === "cancel") {
    const hasPhotoOrPaymentEvidence = input.evidence === "photo" || input.evidence === "payment";
    if (order.total > HIGH_VALUE_PAISE) {
      return makeHandoff({
        now,
        currentCase,
        queue: "SUPERVISOR",
        reasons: ["HIGH_VALUE"],
        issueSummary: `Cancellation requested on high-value order ${order.id} (${helpers.formatINR(order.total)}).`,
        nextStepNote: "Order exceeds ₹5,000 automated limit. Supervisor approval required.",
        actionsLog: ["Read order", "Blocked high-value cancellation (> ₹5,000)"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (order.status !== "PLACED" && order.status !== "PACKED") {
      const reasons = [order.status === "SHIPPED" ? "SHIPPED_CANCELLATION" : "INELIGIBLE_CANCELLATION"];
      if (hasPhotoOrPaymentEvidence) reasons.push("PROOF_CONTRADICTS_DENIAL");
      return makeHandoff({
        now,
        currentCase,
        queue: input.evidence === "payment" ? "BILLING" : "FULFILMENT",
        reasons,
        issueSummary: `Cancellation requested for ${order.id} in state ${order.status}.`,
        nextStepNote: "Review shipment/return options manually; do not promise automated cancellation.",
        actionsLog: ["Read order", `Order state ${order.status} is not eligible for auto-cancel`],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (ledgerSummary.hasMissingCharge || ledgerSummary.hasDuplicateCharge || ledgerSummary.hasMismatchCharge || ledgerSummary.refunds.length > 0 || returnRow) {
      const reasons = [];
      if (ledgerSummary.hasMissingCharge) reasons.push("MISSING_CHARGE");
      if (ledgerSummary.hasDuplicateCharge) reasons.push("DUPLICATE_CHARGE");
      if (ledgerSummary.hasMismatchCharge && !ledgerSummary.hasMissingCharge && !ledgerSummary.hasDuplicateCharge) reasons.push("LEDGER_MISMATCH");
      if (ledgerSummary.refunds.length > 0 || returnRow) reasons.push("PRIOR_REFUND_OR_RETURN");
      if (hasPhotoOrPaymentEvidence) reasons.push("PROOF_CONTRADICTS_DENIAL");
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons,
        issueSummary: `Cancellation blocked by ledger/return state on ${order.id}.`,
        nextStepNote: "Compare ledger charges/refunds before processing cancellation.",
        actionsLog: ["Read order", "Compared ledger", "Queued billing review"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    // Eligible for confirmation challenge!
    const nonce = helpers.newNonce();
    const nextCaseVersion = currentCase ? currentCase.version + 1 : 1;
    const challenge = {
      action: "cancel",
      order: order.id,
      orderVersion: order.version,
      caseVersion: nextCaseVersion,
      passDigest: auth.passDigest,
      nonce,
      expires: now + CONFIRM_WINDOW_MS
    };
    const queue = "FULFILMENT";
    return {
      nextState: "NEED_CONFIRM",
      owner: "AI",
      queue,
      directive: "REPLY",
      reasons: existingReasons,
      need: null,
      attempts: 0,
      due: computeDue(now, queue, currentCase?.due ?? null),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: { type: "ISSUE_CHALLENGE", action: "cancel" },
      challenge,
      proof: null,
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [
        { key: "cancelPrompt", vars: { order: order.id, amount: helpers.formatINR(order.total) } },
        { key: "confirmation", vars: { code: nonce } }
      ],
      issueSummary: `Cancellation request for ${order.id} (${helpers.formatINR(order.total)}).`,
      nextStepNote: "",
      actionsLog: ["Read order", "Verified payment eligibility", "Issued 5-minute cancel confirmation challenge"],
      evidenceLog: evidenceBase,
      progressMade: true
    };
  }

  if (effectiveIntent === "return") {
    const hasEvidence = input.evidence === "photo" || input.evidence === "payment";
    if (returnRow) {
      if (returnRow.status === "REQUESTED") {
        return {
          nextState: "VERIFY_CUSTOMER",
          owner: "AI",
          queue: "FULFILMENT",
          directive: "REPLY",
          reasons: existingReasons,
          need: null,
          attempts: 0,
          due: computeDue(now, "FULFILMENT", currentCase?.due ?? null),
          escalated: null,
          closed: null,
          reopenCount: currentCase?.reopen_count ?? 0,
          approvedAction: { type: "READ_EXISTING_RETURN" },
          challenge: null,
          proof: buildOrderProof("RETURN", order, ledger, returnRow, {
            returnId: returnRow.id,
            status: returnRow.status
          }, now),
          invalidateProof: false,
          bindCustomer,
          relatedCaseId,
          reopenTicketId: null,
          recordReport: null,
          segments: [
            { key: "returnLogged", vars: { ref: returnRow.id } },
            { key: "verification", vars: { ticket: "{ticket}" } }
          ],
          issueSummary: `Return status read-back for ${order.id}.`,
          nextStepNote: "",
          actionsLog: ["Read order", "Read existing REQUESTED return without creating duplicate"],
          evidenceLog: [...evidenceBase, `${returnRow.id} ${returnRow.status}`],
          progressMade: true
        };
      }
      return makeHandoff({
        now,
        currentCase,
        queue: "FULFILMENT",
        reasons: ["EXISTING_RETURN_REVIEW"],
        issueSummary: `Existing return ${returnRow.id} in state ${returnRow.status} for ${order.id}.`,
        nextStepNote: "Review existing return record manually.",
        actionsLog: ["Read order", "Found non-REQUESTED return record"],
        evidenceLog: [...evidenceBase, `${returnRow.id} ${returnRow.status}`],
        bindCustomer,
        relatedCaseId
      });
    }

    if (order.status !== "DELIVERED") {
      return makeHandoff({
        now,
        currentCase,
        queue: "FULFILMENT",
        reasons: hasEvidence ? ["RETURN_NOT_DELIVERED", "PROOF_CONTRADICTS_DENIAL"] : ["RETURN_NOT_DELIVERED"],
        issueSummary: `Return requested before delivery on ${order.id} (${order.status}).`,
        nextStepNote: "Do not create a return prior to delivery. Explain next steps manually.",
        actionsLog: ["Read order", "Blocked pre-delivery return request"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (order.delivered == null || order.delivered > now) {
      return makeHandoff({
        now,
        currentCase,
        queue: "FULFILMENT",
        reasons: ["INCONSISTENT_STATE"],
        issueSummary: `Inconsistent or future delivery timestamp on ${order.id}.`,
        nextStepNote: "Verify actual delivery date before evaluating return.",
        actionsLog: ["Read order", "Detected missing or future delivery date"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (now - order.delivered > RETURN_WINDOW_MS) {
      return makeHandoff({
        now,
        currentCase,
        queue: "FULFILMENT",
        reasons: hasEvidence ? ["RETURN_WINDOW_EXPIRED", "PROOF_CONTRADICTS_DENIAL"] : ["RETURN_WINDOW_EXPIRED"],
        issueSummary: `Return requested past 7-day window on ${order.id}.`,
        nextStepNote: hasEvidence ? "Inspect customer photo/payment evidence before deciding exception." : "Outside 7-day automated return window; review manually.",
        actionsLog: ["Read order", "Return window (>7d) exceeded"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (order.total > HIGH_VALUE_PAISE) {
      return makeHandoff({
        now,
        currentCase,
        queue: "SUPERVISOR",
        reasons: ["HIGH_VALUE"],
        issueSummary: `Return requested on high-value order ${order.id}.`,
        nextStepNote: "Exceeds ₹5,000 automated limit. Supervisor review required.",
        actionsLog: ["Read order", "Blocked high-value return (> ₹5,000)"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (ledgerSummary.hasMissingCharge || ledgerSummary.hasDuplicateCharge || ledgerSummary.hasMismatchCharge || ledgerSummary.refunds.length > 0) {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: ["LEDGER_ANOMALY"],
        issueSummary: `Ledger anomaly blocks automated return on ${order.id}.`,
        nextStepNote: "Inspect payment and refund ledger before approving return.",
        actionsLog: ["Read order", "Compared ledger", "Queued billing review"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    const nonce = helpers.newNonce();
    const nextCaseVersion = currentCase ? currentCase.version + 1 : 1;
    const challenge = {
      action: "return",
      order: order.id,
      orderVersion: order.version,
      caseVersion: nextCaseVersion,
      passDigest: auth.passDigest,
      nonce,
      expires: now + CONFIRM_WINDOW_MS
    };
    const queue = "FULFILMENT";
    return {
      nextState: "NEED_CONFIRM",
      owner: "AI",
      queue,
      directive: "REPLY",
      reasons: existingReasons,
      need: null,
      attempts: 0,
      due: computeDue(now, queue, currentCase?.due ?? null),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: { type: "ISSUE_CHALLENGE", action: "return" },
      challenge,
      proof: null,
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [
        { key: "returnPrompt", vars: { order: order.id } },
        { key: "confirmation", vars: { code: nonce } }
      ],
      issueSummary: `Return request for ${order.id} (${order.model}).`,
      nextStepNote: "",
      actionsLog: ["Read order", "Verified 7-day return eligibility", "Issued 5-minute return confirmation challenge"],
      evidenceLog: evidenceBase,
      progressMade: true
    };
  }

  if (effectiveIntent === "refund_status") {
    if (ledgerSummary.hasMissingCharge) {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: input.evidence ? ["EMPTY_LEDGER", "PROOF_CONTRADICTS_DENIAL"] : ["EMPTY_LEDGER"],
        issueSummary: `Missing charge record for ${order.id}.`,
        nextStepNote: "Verify payment capture and evidence before answering refund status.",
        actionsLog: ["Read order", "Found empty/missing ledger"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (ledgerSummary.hasDuplicateCharge) {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: ["DUPLICATE_CHARGE"],
        issueSummary: `Duplicate charge recorded on ${order.id}.`,
        nextStepNote: "Inspect duplicate ledger entries before advising on refunds.",
        actionsLog: ["Read order", "Detected duplicate debit in ledger"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (input.evidence === "photo" || input.evidence === "payment") {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: ["PROOF_PRESENT"],
        issueSummary: `Customer attached payment/photo proof on ${order.id}.`,
        nextStepNote: "Review original attachment in Inbox alongside store ledger.",
        actionsLog: ["Read order", "Compared ledger", "Escalated unreviewed proof to billing"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (snapshot.faultFlags?.readbackMismatch) {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: ["READBACK_MISMATCH"],
        issueSummary: `Verification failed reading ledger for ${order.id}.`,
        nextStepNote: "Inspect ledger directly.",
        actionsLog: ["Read order", "Ledger read-back failed"],
        evidenceLog: evidenceBase,
        toolFailureCopy: true,
        bindCustomer,
        relatedCaseId
      });
    }

    return {
      nextState: "VERIFY_CUSTOMER",
      owner: "AI",
      queue: "BILLING",
      directive: "REPLY",
      reasons: existingReasons,
      need: null,
      attempts: 0,
      due: computeDue(now, "BILLING", currentCase?.due ?? null),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: { type: "VERIFY_LEDGER" },
      challenge: null,
      proof: buildOrderProof("LEDGER", order, ledger, returnRow, {
        paid: ledgerSummary.settledChargeSum,
        settled: ledgerSummary.settledRefundSum,
        pending: ledgerSummary.pendingRefundSum,
        refs: ledgerSummary.refs
      }, now),
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [
        {
          key: "ledger",
          vars: {
            paid: helpers.formatINR(ledgerSummary.settledChargeSum),
            settled: helpers.formatINR(ledgerSummary.settledRefundSum),
            pending: helpers.formatINR(ledgerSummary.pendingRefundSum)
          }
        },
        { key: "ledgerRefs", vars: { refs: ledgerSummary.refs.join(", ") } },
        { key: "verification", vars: { ticket: "{ticket}" } }
      ],
      issueSummary: `Refund status check for ${order.id}.`,
      nextStepNote: "",
      actionsLog: ["Read order", "Read settled and pending ledger entries"],
      evidenceLog: evidenceBase,
      progressMade: true
    };
  }

  if (effectiveIntent === "billing") {
    if (ledgerSummary.hasMissingCharge) {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: input.evidence ? ["MISSING_CHARGE", "PROOF_CONTRADICTS_DENIAL"] : ["MISSING_CHARGE"],
        issueSummary: `Missing charge in ledger for ${order.id} (total ${helpers.formatINR(order.total)}).`,
        nextStepNote: "Order has no settled charge in ledger. Verify payment status before proceeding.",
        actionsLog: ["Read order", "Compared ledger", "Detected missing charge"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (ledgerSummary.hasDuplicateCharge || ledgerSummary.hasMismatchCharge) {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: [ledgerSummary.hasDuplicateCharge ? "DUPLICATE_CHARGE" : "AMOUNT_MISMATCH"],
        issueSummary: `Billing discrepancy on ${order.id}: charged ${helpers.formatINR(ledgerSummary.settledChargeSum)} vs order total ${helpers.formatINR(order.total)}.`,
        nextStepNote: "Inspect duplicate or mismatched charge records in billing.",
        actionsLog: ["Read order", "Compared ledger", "Detected duplicate/mismatched charge"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    if (input.evidence === "photo" || input.evidence === "payment") {
      return makeHandoff({
        now,
        currentCase,
        queue: "BILLING",
        reasons: ["PROOF_PRESENT"],
        issueSummary: `Billing inquiry with attachment on ${order.id}.`,
        nextStepNote: "Inspect payment proof in Inbox before responding.",
        actionsLog: ["Read order", "Compared ledger", "Queued billing review for proof"],
        evidenceLog: evidenceBase,
        bindCustomer,
        relatedCaseId
      });
    }

    const net = ledgerSummary.settledChargeSum - ledgerSummary.settledRefundSum;
    return {
      nextState: "VERIFY_CUSTOMER",
      owner: "AI",
      queue: "BILLING",
      directive: "REPLY",
      reasons: existingReasons,
      need: null,
      attempts: 0,
      due: computeDue(now, "BILLING", currentCase?.due ?? null),
      escalated: null,
      closed: null,
      reopenCount: currentCase?.reopen_count ?? 0,
      approvedAction: { type: "VERIFY_BILLING" },
      challenge: null,
      proof: buildOrderProof("BILLING", order, ledger, returnRow, {
        paid: ledgerSummary.settledChargeSum,
        settled: ledgerSummary.settledRefundSum,
        net,
        refs: ledgerSummary.refs
      }, now),
      invalidateProof: false,
      bindCustomer,
      relatedCaseId,
      reopenTicketId: null,
      recordReport: null,
      segments: [
        {
          key: "billing",
          vars: {
            paid: helpers.formatINR(ledgerSummary.settledChargeSum),
            settled: helpers.formatINR(ledgerSummary.settledRefundSum),
            net: helpers.formatINR(net),
            refs: ledgerSummary.refs.join(", ")
          }
        },
        { key: "verification", vars: { ticket: "{ticket}" } }
      ],
      issueSummary: `Billing summary for ${order.id}.`,
      nextStepNote: "",
      actionsLog: ["Read order", "Verified single matching charge in paise"],
      evidenceLog: evidenceBase,
      progressMade: true
    };
  }

  // Fallback for refund_dispute / any other unsupported intent with order
  const queue = order.total > HIGH_VALUE_PAISE ? "SUPERVISOR" : "BILLING";
  return makeHandoff({
    now,
    currentCase,
    queue,
    reasons: [effectiveIntent === "refund_dispute" ? "PARTIAL_DISPUTE" : "UNSUPPORTED_INTENT"],
    issueSummary: redactText(input.text, input.pass),
    nextStepNote: "Review order, ledger and customer message manually.",
    actionsLog: ["Read order", "Routed request to human review"],
    evidenceLog: evidenceBase,
    bindCustomer,
    relatedCaseId
  });
}
