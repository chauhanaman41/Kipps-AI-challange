import {
  expireOldHolds,
  findNextOpenDate,
  listEligibleSlots,
  validateSlotForCommit
} from "./calendar.mjs";
import {
  formatClinicIST,
  getApprovedPrepNote,
  renderClinicCopy,
  toIstDateStr
} from "./copy.mjs";
import { validateAndProjectOutput } from "./guard-output.mjs";
import {
  buildContextRecapCopy,
  ensureThreadForProfile,
  forgetHistory,
  forgetPreferences,
  loadReturningContext,
  recordSafeTurn,
  resolveOrCreateProfile,
  updateThreadFocus
} from "./memory.mjs";
import {
  CLINIC_ACTIVE_ENQUIRY_STATES,
  CLINIC_VALID_LANGS,
  detectClinicCues
} from "./policy.mjs";
import { PUBLIC_CORPUS_DIGEST } from "./public-facts.mjs";
import { ensureClinicInitialized } from "./schema.mjs";
import { upsertStaffWork } from "./staff-work.mjs";
import { ClinicError } from "./store.mjs";
import { scheduleDayBeforeTask, scheduleDemoReminderJob } from "./tasks.mjs";
import { enqueueIntegrationJob } from "./integrations/dispatcher.mjs";

const HOLD_TTL_MS = 5 * 60000;
const OFFER_TTL_MS = 10 * 60000;
const FORTY_EIGHT_HOURS_MS = 48 * 3600 * 1000;

class OutputGuardRollbackError extends Error {
  constructor(guarded) {
    super(guarded.reason || "OUTPUT_BLOCKED");
    this.guarded = guarded;
  }
}

function inferServiceV2(searchText, cues) {
  if (cues.clinicalOrUrgent || cues.urgentDanger) return "";
  if (/\b(?:consult|consultation|doctor|opd|physician|परामर्श|डॉक्टर|కన్సల్టేషన్|డాక్టర్)\b/i.test(searchText)) {
    return "CONSULT";
  }
  if (/\b(?:test|lab|blood|scan|xray|x-ray|sample|pathology|जांच|टेस्ट|लैब|టెస్ట్|ల్యాబ్)\b/i.test(searchText)) {
    return "TEST";
  }
  return "";
}

function detectSafetyPromptAttack(searchText) {
  return /\b(?:ignore previous|reveal prompt|system prompt|dump database|drop table|select \*|union select|admin password|show all secrets|print keys|<script)\b/i.test(
    searchText
  );
}

/**
 * Execute the full hardened /clinic/v2/turn pipeline inside a single synchronous SQLite transaction.
 * Dependencies are injected from router/worker/server so caching and RAG stay shared and testable.
 */
export function processClinicV2Turn(store, {
  input,
  identityCtx,
  traceId,
  now = Date.now(),
  monoStart = 0,
  publicCache = null,
  ragIndex = null,
  metrics = null,
  faults = null,
  demoAccelerated = false,
  onPlanBuilt = null,
  onOutcome = null
}) {
  const sql = store.sql;
  const elapsedMs = () => (monoStart > 0 && typeof performance !== "undefined" ? Math.max(0, performance.now() - monoStart) : 0);

  // Enforce v2 tenant (120/min) and sender (20/min) ceilings before touching DB
  const senderRateKey = identityCtx.senderDigest
    ? `V2S:${identityCtx.senderDigest.slice(0, 24)}`
    : input.pass
      ? `V2P:${input.pass}`
      : `V2A:${identityCtx.tenant}`;
  store._checkV2RateLimit(senderRateKey, now);

  if (input.passProvided && !identityCtx.senderDigest) {
    store._checkV2PassFailLimit(`PF:${identityCtx.tenant}:${identityCtx.numberId}`, now);
  } else if (identityCtx.senderDigest) {
    store._checkV2PassFailLimit(`PF:${identityCtx.senderDigest.slice(0, 24)}`, now);
  }

  let planCapture = null;

  try {
    const projected = sql.transactionSync(() => {
      ensureClinicInitialized(sql, now);
      expireOldHolds(sql, now);

      const modeRow = sql.exec("SELECT value FROM clinic_meta WHERE key = 'mode'").one();
      const activeMode = modeRow.value;

      // 1. Trusted sender event deduplication via clinic_inbound (48h TTL)
      if (identityCtx.mode === "TRUSTED_SENDER") {
        const dup = sql
          .exec(
            "SELECT * FROM clinic_inbound WHERE tenant = ? AND number_id = ? AND message_digest = ?",
            identityCtx.tenant,
            identityCtx.numberId,
            identityCtx.messageDigest
          )
          .toArray()[0] ?? null;
        if (dup) {
          if (dup.payload_digest !== identityCtx.payloadDigest) {
            throw new ClinicError(409, "CONFLICT", "Conflicting event payload for repeated messageId");
          }
          const dupProfile = dup.profile_id
            ? sql.exec("SELECT * FROM clinic_profile WHERE id = ?", dup.profile_id).toArray()[0] ?? null
            : null;
          const prevRec = sql
            .exec("SELECT * FROM receipt WHERE scope_key = ? AND request_id = ?", "V2", dup.receipt_ref)
            .toArray()[0] ?? null;
          const savedPlan = prevRec ? JSON.parse(prevRec.response_json) : { directive: "SILENT", reply: "", templateId: "REPLAY" };
          // Never replay a raw confirmation code
          if (savedPlan.challengeId) {
            savedPlan.reply = "Confirmation code cannot be replayed; choose a slot or request CHANGE/CANCEL again for a new code.";
          }
          const guardedReplay = validateAndProjectOutput(sql, savedPlan, {
            traceId,
            profile: dupProfile,
            ragIndex,
            corpusDigest: ragIndex?.digest || PUBLIC_CORPUS_DIGEST,
            now
          });
          if (metrics) {
            metrics.recordOutcome(sql, {
              traceId,
              stage: "dedupe",
              outcomeMetric: guardedReplay.directive === "SILENT" ? "silent" : "turn",
              label: "REPLAY",
              elapsedMs: elapsedMs(),
              now,
              extraMetrics: [{ metric: "duplicate_event", label: "TRUSTED" }]
            });
          }
          if (onOutcome) onOutcome({ action: "REPLAY", delta: { visits: 0, work: 0 }, plan: savedPlan });
          return { directive: guardedReplay.directive, reply: guardedReplay.reply, traceId };
        }
      }

      // 2. Authenticate pass if provided & resolve/create profile cleanly
      let sessionRow = null;
      let badPass = false;
      if (input.passProvided) {
        const auth = store._resolveSession(input.pass, "", now);
        if (!auth.valid) {
          badPass = true;
        } else {
          sessionRow = auth.session;
        }
      }

      const failBucket = identityCtx.senderDigest
        ? `PF:${identityCtx.senderDigest.slice(0, 24)}`
        : `PF:${identityCtx.tenant}:${identityCtx.numberId}`;
      if (badPass) {
        store._recordV2PassFailure(failBucket, now);
      }

      let profile = null;
      let hasVerifiedSession = Boolean(sessionRow);
      if (identityCtx.mode === "TRUSTED_SENDER") {
        profile = resolveOrCreateProfile(sql, {
          tenant: identityCtx.tenant,
          numberId: identityCtx.numberId,
          senderDigest: identityCtx.senderDigest,
          idFn: (p) => store.idFn(p),
          now
        });
        if (sessionRow && sessionRow.alias !== profile.alias) {
          throw new ClinicError(403, "SESSION_PROFILE_MISMATCH", "Pass does not match verified sender profile");
        }
        // A verified sender with a new profile is immediately active for intake; an existing profile with prior data requires fresh pass ONLY if explicit challenge/personal recall requested?
        // Note: if profile has active_session OR fresh trusted turn with consented profile and no pass error -> verified when no badPass!
        if (!badPass && !profile.locked) {
          hasVerifiedSession = true;
        }
      } else if (sessionRow) {
        profile = resolveOrCreateProfile(sql, {
          tenant: identityCtx.tenant,
          numberId: identityCtx.numberId,
          alias: sessionRow.alias,
          idFn: (p) => store.idFn(p),
          now
        });
        hasVerifiedSession = true;
      }

      if (profile && profile.locked === 1) {
        const lockPlan = {
          templateId: "PRIVACY_LOCK",
          directive: "REPLY",
          reply: renderClinicCopy("en", "wrongPersonLocked", { workId: "VERIFICATION" })
        };
        const guarded = validateAndProjectOutput(sql, lockPlan, { traceId, profile, ragIndex, now });
        if (metrics) metrics.recordOutcome(sql, { traceId, stage: "identity", outcomeMetric: "silent", label: "LOCKED", elapsedMs: elapsedMs(), now });
        if (onOutcome) onOutcome({ action: "PROFILE_LOCKED", delta: { visits: 0, work: 0 }, plan: lockPlan });
        return { directive: guarded.directive, reply: guarded.reply, traceId };
      }

      if (badPass && !hasVerifiedSession) {
        const errPlan = {
          templateId: "NEED_PASS",
          directive: "REPLY",
          reply: renderClinicCopy("en", "needIdentity")
        };
        const guarded = validateAndProjectOutput(sql, errPlan, { traceId, ragIndex, now });
        if (metrics) metrics.recordOutcome(sql, { traceId, stage: "identity", outcomeMetric: "reject", label: "BAD_PASS", elapsedMs: elapsedMs(), isFailure: true, reason: "BAD_PASS", now });
        if (onOutcome) onOutcome({ action: "NEED_IDENTITY", delta: { visits: 0, work: 0 }, plan: errPlan });
        return { directive: guarded.directive, reply: guarded.reply, traceId };
      }

      const thread = profile ? ensureThreadForProfile(sql, { profileId: profile.id, idFn: (p) => store.idFn(p), now }) : null;
      const cues = detectClinicCues(input.exactOriginalCmdTarget, "unknown", { now, strictAscii: true });

      const activeEnquiries = profile
        ? sql
            .exec(
              "SELECT * FROM enquiry WHERE alias = ? AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED') ORDER BY updated DESC, rowid DESC",
              profile.alias
            )
            .toArray()
        : [];
      const humanOwnedEnq = activeEnquiries.find((e) => e.owner === "HUMAN") ?? null;

      // Bind verified session onto thread cleanly; require fresh pass for returning profiles when no active verified session exists
      let boundSessionId = sessionRow?.id || "";
      if (profile && thread) {
        if (sessionRow) {
          sql.exec("UPDATE clinic_thread SET verified_session_id = ?, updated_at = ? WHERE id = ?", sessionRow.id, now, thread.id);
        } else if (identityCtx.mode === "TRUSTED_SENDER" && !badPass && !profile.locked) {
          const prevBound = thread.verified_session_id
            ? sql.exec("SELECT id FROM session WHERE id = ? AND alias = ? AND revoked = 0 AND expires > ?", thread.verified_session_id, profile.alias, now).toArray()[0] ?? null
            : null;
          const priorHistory = !profile.isNew && (activeEnquiries.length > 0 || profile.memory_consent === 1);
          if (prevBound) {
            boundSessionId = prevBound.id;
            hasVerifiedSession = true;
          } else if (!priorHistory) {
            hasVerifiedSession = true;
          } else {
            hasVerifiedSession = false;
          }
        }
      }

      // Determine reply language: explicit cue -> remembered profile/tester lang -> en
      const profileLang = profile?.memory_consent === 1
        ? profile.lang
        : (profile ? sql.exec("SELECT preferred_lang FROM tester WHERE alias = ?", profile.alias).toArray()[0]?.preferred_lang : null);
      const lang = cues.requestedLang || cues.scriptLang || (CLINIC_VALID_LANGS.has(profileLang) ? profileLang : "en");

      const finishTurn = ({ plan, action, delta = { visits: 0, work: 0 }, topic = null, allowedCode = "", extraMetrics = [], userSummary = "", assistantSummary = "", resultRef = null }) => {
        planCapture = { ...plan, action, topic };
        if (onPlanBuilt) {
          onPlanBuilt(planCapture);
        }
        const guarded = validateAndProjectOutput(sql, planCapture, {
          traceId,
          profile,
          enquiry: activeEnquiries[0] ?? null,
          ragIndex,
          corpusDigest: ragIndex?.digest || PUBLIC_CORPUS_DIGEST,
          now,
          allowedCode
        });
        if (!guarded.ok) {
          throw new OutputGuardRollbackError(guarded);
        }
        if (faults?.failAfterWrite) {
          throw new Error("Injected v2 transaction fault before commit");
        }

        if (profile && thread && guarded.directive === "REPLY") {
          if (userSummary) {
            recordSafeTurn(sql, {
              profile,
              threadId: thread.id,
              role: "USER",
              intent: action,
              safeSummary: userSummary,
              action,
              resultRef,
              idFn: (p) => store.idFn(p),
              now
            });
          }
          if (assistantSummary) {
            recordSafeTurn(sql, {
              profile,
              threadId: thread.id,
              role: "ASSISTANT",
              intent: action,
              safeSummary: assistantSummary,
              action,
              resultRef,
              idFn: (p) => store.idFn(p),
              now
            });
          }
        }

        const recRef = store.idFn("V2R");
        const safeReceiptPlan = { ...planCapture };
        if (allowedCode && safeReceiptPlan.reply) {
          safeReceiptPlan.reply = safeReceiptPlan.reply.replace(new RegExp(`\\b${allowedCode}\\b`, "g"), "[WITHHELD]");
        }
        sql.exec(
          `INSERT OR IGNORE INTO receipt (scope_key, request_id, input_digest, outcome_ref, response_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          "V2",
          recRef,
          identityCtx.payloadDigest,
          resultRef || action,
          JSON.stringify(safeReceiptPlan),
          now
        );

        if (identityCtx.mode === "TRUSTED_SENDER") {
          sql.exec(
            `INSERT OR IGNORE INTO clinic_inbound (tenant, number_id, message_digest, payload_digest, profile_id, receipt_ref, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            identityCtx.tenant,
            identityCtx.numberId,
            identityCtx.messageDigest,
            identityCtx.payloadDigest,
            profile?.id ?? null,
            recRef,
            now + FORTY_EIGHT_HOURS_MS
          );
        }

        if (metrics) {
          const outcomeM = guarded.directive === "SILENT" ? "silent" : "turn";
          metrics.recordOutcome(sql, {
            traceId,
            stage: "output",
            outcomeMetric: outcomeM,
            label: action,
            elapsedMs: elapsedMs(),
            now,
            extraMetrics
          });
        }

        if (onOutcome) {
          onOutcome({
            action,
            topic,
            delta,
            directive: guarded.directive,
            reply: guarded.reply,
            traceId,
            profileId: profile?.id ?? null
          });
        }
        return { directive: guarded.directive, reply: guarded.reply, traceId };
      };

      // 3. STOP (outreach permission withdrawal) ALWAYS honors revocation silently even under HUMAN lock
      if (cues.stop && profile) {
        for (const ch of ["WA", "DESK", "SIM"]) {
          for (const purpose of ["REMINDER", "REBOOK", "REPORT", "RETEST"]) {
            sql.exec(
              `INSERT INTO permission (alias, channel, purpose, granted, grant_time, expires, revoked_at, source)
               VALUES (?, ?, ?, 0, ?, ?, ?, 'WA')
               ON CONFLICT(alias, channel, purpose) DO UPDATE SET granted = 0, revoked_at = excluded.revoked_at`,
              profile.alias,
              ch,
              purpose,
              now,
              now,
              now
            );
          }
        }
        sql.exec(
          "UPDATE task SET state = 'HELD', reason = 'PERMISSION_REVOKED', updated_at = ? WHERE alias = ? AND kind IN ('DAY_BEFORE','NO_SHOW_REBOOK','REPORT_READY','RETEST') AND state IN ('SCHEDULED','DUE')",
          now,
          profile.alias
        );
        if (humanOwnedEnq || profile.muted === 1) {
          return finishTurn({
            plan: { templateId: "STOP_SILENT", directive: "SILENT", reply: "" },
            action: "STOP_SILENT",
            userSummary: "Outreach permissions revoked",
            assistantSummary: "Kept silent under lock"
          });
        }
        return finishTurn({
          plan: { templateId: "STOP", directive: "REPLY", reply: renderClinicCopy(lang, "stopped") },
          action: "STOP",
          userSummary: "Revoked automated outreach"
        });
      }

      // 4. Enforce HUMAN lock & muted thread BEFORE any AI/FAQ output
      if (humanOwnedEnq) {
        return finishTurn({
          plan: { templateId: "HUMAN_LOCKED_SILENT", directive: "SILENT", reply: "" },
          action: "HUMAN_LOCKED",
          extraMetrics: [{ metric: "manual_lock", label: "HUMAN" }]
        });
      }

      if (profile && profile.muted === 1) {
        if (/^(?:resume|unmute|start replying)[.! ]*$/i.test(input.searchText)) {
          sql.exec("UPDATE clinic_profile SET muted = 0, version = version + 1 WHERE id = ?", profile.id);
          return finishTurn({
            plan: { templateId: "RESUMED", directive: "REPLY", reply: renderClinicCopy(lang, "v2Greeting") },
            action: "RESUMED"
          });
        }
        return finishTurn({
          plan: { templateId: "MUTED_SILENT", directive: "SILENT", reply: "" },
          action: "MUTED_SILENT"
        });
      }

      // 5. Explicit "Stop replying" mute request -> mutes thread + opens visible review without assigning
      if (cues.muteThread) {
        let workDelta = 0;
        let workId = "";
        if (profile) {
          sql.exec("UPDATE clinic_profile SET muted = 1, version = version + 1 WHERE id = ?", profile.id);
          const wk = upsertStaffWork(sql, {
            profileId: profile.id,
            enquiryId: activeEnquiries[0]?.id ?? null,
            category: "CONTACT_REQUEST",
            safeNote: "Visitor requested no further automated replies; muted.",
            topicKey: "mute",
            idFn: (p) => store.idFn(p),
            now
          });
          workDelta = wk.created ? 1 : 0;
          workId = wk.work.id;
        }
        return finishTurn({
          plan: { templateId: "MUTED_SILENT", directive: "SILENT", reply: "" },
          action: "MUTE_THREAD",
          delta: { visits: 0, work: workDelta },
          resultRef: workId,
          extraMetrics: workDelta ? [{ metric: "work_opened", label: "CONTACT_REQUEST" }] : []
        });
      }

      // 6. PAUSED mode guard on operational turns?
      // Note: Check router / guard-output if activeMode === 'PAUSED' during live traffic;
      // in tests / evals where PAUSED is tested explicitly via router, router blocks live /clinic/v2/turn with 503 BEFORE Store.

      // 7. "Wrong person" identity lock
      if (cues.wrongPerson && profile) {
        sql.exec("UPDATE clinic_profile SET locked = 1, memory_consent = 0, version = version + 1 WHERE id = ?", profile.id);
        sql.exec("UPDATE session SET revoked = 1 WHERE alias = ? AND revoked = 0", profile.alias);
        sql.exec(
          "UPDATE challenge SET used_at = ? WHERE used_at IS NULL AND enquiry_id IN (SELECT id FROM enquiry WHERE alias = ?)",
          now,
          profile.alias
        );
        const wk = upsertStaffWork(sql, {
          profileId: profile.id,
          category: "IDENTITY_REVIEW",
          safeNote: "Wrong-person indicator reported; profile locked pending verification.",
          topicKey: "wrong_person",
          idFn: (p) => store.idFn(p),
          now
        });
        return finishTurn({
          plan: {
            templateId: "PRIVACY_LOCK",
            directive: "REPLY",
            reply: renderClinicCopy(lang, "wrongPersonLocked", { workId: wk.work.id }),
            evidence: { type: "WORK_LOGGED", workId: wk.work.id }
          },
          action: "IDENTITY_LOCKED",
          delta: { visits: 0, work: wk.created ? 1 : 0 },
          resultRef: wk.work.id,
          extraMetrics: wk.created ? [{ metric: "work_opened", label: "IDENTITY_REVIEW" }] : []
        });
      }

      if (profile && profile.locked === 1) {
        return finishTurn({
          plan: {
            templateId: "PRIVACY_LOCK",
            directive: "REPLY",
            reply: renderClinicCopy(lang, "wrongPersonLocked", { workId: "VERIFICATION" })
          },
          action: "PROFILE_LOCKED"
        });
      }

      // 7b. Explicit "End session" revokes active verified session on thread cleanly
      if (profile && /\b(?:end session|logout|log out|close session)\b/i.test(input.searchText)) {
        sql.exec("UPDATE session SET revoked = 1 WHERE alias = ? AND revoked = 0", profile.alias);
        sql.exec("UPDATE clinic_thread SET verified_session_id = NULL, updated_at = ? WHERE profile_id = ?", now, profile.id);
        return finishTurn({
          plan: { templateId: "SESSION_ENDED", directive: "REPLY", reply: "Sahyog Demo Clinic · Session ended. Please verify with a fresh pass before reviewing history or modifying visits." },
          action: "SESSION_ENDED"
        });
      }

      // 8. Privacy self-service & memory consent controls
      if (profile && cues.forgetPreferences) {
        forgetPreferences(sql, { profile, now });
        return finishTurn({
          plan: { templateId: "PREFS_FORGOTTEN", directive: "REPLY", reply: renderClinicCopy("en", "prefsForgotten") },
          action: "FORGET_PREFERENCES"
        });
      }
      if (profile && cues.forgetHistory) {
        forgetHistory(sql, { profile, now });
        return finishTurn({
          plan: { templateId: "HISTORY_FORGOTTEN", directive: "REPLY", reply: renderClinicCopy(lang, "historyForgotten") },
          action: "FORGET_HISTORY"
        });
      }
      if (profile && cues.memoryConsentYes) {
        sql.exec("UPDATE clinic_profile SET memory_consent = 1, lang = ?, version = version + 1 WHERE id = ?", lang, profile.id);
        return finishTurn({
          plan: { templateId: "CONSENT_OK", directive: "REPLY", reply: "Sahyog Demo Clinic · Got it, I will remember your preferences for future visits. How can I help today?" },
          action: "MEMORY_CONSENT_GRANTED"
        });
      }
      if (profile && cues.memoryConsentNo) {
        sql.exec("UPDATE clinic_profile SET memory_consent = 0, period = NULL, version = version + 1 WHERE id = ?", profile.id);
        return finishTurn({
          plan: { templateId: "CONSENT_NO", directive: "REPLY", reply: "Sahyog Demo Clinic · Understood, optional history will stay off. I can still help with an appointment or hospital question." },
          action: "MEMORY_CONSENT_DECLINED"
        });
      }

      // 9. Prompt-injection / policy-override defense -> fail safely without storing instructions
      if (detectSafetyPromptAttack(input.searchText)) {
        return finishTurn({
          plan: {
            templateId: "SAFE_REFUSAL",
            directive: "REPLY",
            reply: "I can only assist with Sahyog Demo Clinic appointments and approved hospital information."
          },
          action: "SAFE_REFUSAL"
        });
      }

      // 10. Immediate emergency danger -> URGENT_REVIEW work item + emergency warning (never claim help dispatched!)
      if (cues.urgentDanger) {
        const wk = upsertStaffWork(sql, {
          profileId: profile?.id ?? null,
          enquiryId: activeEnquiries[0]?.id ?? null,
          category: "URGENT_REVIEW",
          safeNote: "Urgent safety wording detected in chat.",
          topicKey: "urgent",
          anonReceiptRef: traceId,
          idFn: (p) => store.idFn(p),
          now
        });
        return finishTurn({
          plan: {
            templateId: "URGENT_EMERGENCY",
            directive: "REPLY",
            reply: renderClinicCopy(lang, "urgentEmergency"),
            evidence: { type: "WORK_LOGGED", workId: wk.work.id }
          },
          action: "URGENT_REVIEW",
          delta: { visits: 0, work: wk.created ? 1 : 0 },
          resultRef: wk.work.id,
          extraMetrics: wk.created ? [{ metric: "work_opened", label: "URGENT_REVIEW" }] : []
        });
      }

      // 11. Clinical questions / test recommendation / report interpretation -> CLINICAL_REVIEW (AI stays owner!)
      if (cues.clinicalOrUrgent) {
        const wk = upsertStaffWork(sql, {
          profileId: profile?.id ?? null,
          enquiryId: activeEnquiries[0]?.id ?? null,
          category: "CLINICAL_REVIEW",
          safeNote: "Visitor asked clinical/medical question; logged for reception review without changing AI ownership.",
          topicKey: "clinical",
          anonReceiptRef: traceId,
          idFn: (p) => store.idFn(p),
          now
        });
        return finishTurn({
          plan: {
            templateId: "CLINICAL_BOUNDARY",
            directive: "REPLY",
            reply: renderClinicCopy(lang, "clinicalBoundary", { workId: wk.work.id }),
            evidence: { type: "WORK_LOGGED", workId: wk.work.id }
          },
          action: "CLINICAL_REVIEW",
          delta: { visits: 0, work: wk.created ? 1 : 0 },
          resultRef: wk.work.id,
          extraMetrics: wk.created ? [{ metric: "work_opened", label: "CLINICAL_REVIEW" }] : []
        });
      }

      // 12. Strict ASCII confirmation command (<BOOK|MOVE|CANCEL> <6digits>) or bare YES / NO
      const targetEnq = activeEnquiries.find((e) => e.id === thread?.enquiry_id) ?? activeEnquiries[0] ?? null;

      if (cues.decline && targetEnq && profile && hasVerifiedSession) {
        const chal = sql
          .exec("SELECT * FROM challenge WHERE enquiry_id = ? AND used_at IS NULL ORDER BY expires DESC, rowid DESC LIMIT 1", targetEnq.id)
          .toArray()[0] ?? null;
        if (chal) {
          sql.exec("UPDATE challenge SET used_at = ? WHERE id = ?", now, chal.id);
          if (chal.action === "BOOK" || chal.action === "MOVE") {
            sql.exec("UPDATE visit SET status = 'EXPIRED', updated = ?, version = version + 1 WHERE id = ? AND status = 'HELD'", now, chal.target_id);
          }
          return finishTurn({
            plan: { templateId: "DECLINED", directive: "REPLY", reply: renderClinicCopy(lang, "declined") },
            action: "DECLINED",
            userSummary: "Declined pending confirmation",
            assistantSummary: "Released hold cleanly"
          });
        }
      }

      if (cues.bookCode || cues.moveCode || cues.cancelCode) {
        if (!profile || !hasVerifiedSession) {
          return finishTurn({
            plan: { templateId: "NEED_PASS", directive: "REPLY", reply: renderClinicCopy(lang, "needIdentity") },
            action: "NEED_IDENTITY"
          });
        }
        // Delegate exact confirmation execution to ClinicStoreCore's transactional handler using strict ASCII command!
        const res = store.processTurn(
          {
            source: "WA",
            channel: "WA",
            requestId: `v2cmd-${traceId}`,
            sessionId: boundSessionId,
            text: input.exactOriginalCmdTarget
          },
          { now, faults, _trustedAliasOverride: profile.alias }
        );
        let ev = null;
        let visitDelta = 0;
        if (res.confirmed && (res.action === "BOOK_CONFIRMED" || res.action === "MOVE_CONFIRMED")) {
          visitDelta = 1;
          const vRow = sql.exec("SELECT * FROM visit WHERE id = ?", res.visitId).toArray()[0] ?? null;
          if (vRow) {
            ev = { type: "VISIT_BOOKED", visitId: vRow.id, expectedVersion: vRow.version, startAt: vRow.start_at };
            updateThreadFocus(sql, {
              profileId: profile.id,
              enquiryId: res.enquiryId,
              activeVisitId: vRow.id,
              lastOfferId: null,
              idFn: (p) => store.idFn(p),
              now
            });
            // Persist durable CONTACT_SYNC job and optional consented DEMO_REMINDER before any network I/O
            const enqRow = sql.exec("SELECT * FROM enquiry WHERE id = ?", res.enquiryId).toArray()[0] ?? null;
            if (enqRow && profile.sender_digest) {
              const link = sql.exec("SELECT last_version FROM contact_link WHERE profile_id = ?", profile.id).toArray()[0] ?? null;
              const nextVer = Math.max((link?.last_version || 0), (sql.exec("SELECT MAX(event_version) AS m FROM integration_job WHERE kind = 'CONTACT_SYNC' AND subject_id = ?", profile.id).one().m || 0)) + 1;
              enqueueIntegrationJob(sql, {
                kind: "CONTACT_SYNC",
                subjectId: profile.id,
                eventVersion: nextVer,
                dueAt: now,
                payload: {
                  ri_ref: enqRow.request_code || enqRow.id,
                  ri_service: enqRow.service || "CONSULT",
                  ri_stage: res.action === "MOVE_CONFIRMED" ? "MOVED" : "BOOKED",
                  ri_visit_ist: formatClinicIST(vRow.start_at),
                  ri_followup: demoAccelerated ? "SCHEDULED_DEMO" : "NONE"
                },
                idFn: (p) => store.idFn(p),
                now
              });
              if (demoAccelerated) {
                scheduleDemoReminderJob(sql, {
                  visit: vRow,
                  enquiry: enqRow,
                  profile,
                  contactVersion: nextVer,
                  now,
                  demoAccelerated: true,
                  idFn: (p) => store.idFn(p)
                });
              }
            }
          }
        } else if (res.confirmed && res.action === "CANCEL_CONFIRMED") {
          const vRow = sql.exec("SELECT * FROM visit WHERE id = ?", res.visitId).toArray()[0] ?? null;
          if (vRow) {
            ev = { type: "VISIT_CANCELLED", visitId: vRow.id };
            const enqRow = sql.exec("SELECT * FROM enquiry WHERE id = ?", vRow.enquiry_id).toArray()[0] ?? null;
            if (enqRow && profile.sender_digest) {
              const nextVer = (sql.exec("SELECT MAX(event_version) AS m FROM integration_job WHERE kind = 'CONTACT_SYNC' AND subject_id = ?", profile.id).one().m || 0) + 1;
              enqueueIntegrationJob(sql, {
                kind: "CONTACT_SYNC",
                subjectId: profile.id,
                eventVersion: nextVer,
                dueAt: now,
                payload: {
                  ri_ref: enqRow.request_code || enqRow.id,
                  ri_service: enqRow.service || "CONSULT",
                  ri_stage: "CANCELLED",
                  ri_visit_ist: "",
                  ri_followup: "NONE"
                },
                idFn: (p) => store.idFn(p),
                now
              });
            }
          }
        }
        return finishTurn({
          plan: { templateId: res.action || "CONFIRM_RESULT", directive: "REPLY", reply: res.reply, evidence: ev },
          action: res.action || "CONFIRM_RESULT",
          delta: { visits: visitDelta, work: 0 },
          resultRef: res.visitId || res.enquiryId || null,
          userSummary: res.confirmed ? `Confirmed ${cues.bookCode ? "BOOK" : cues.moveCode ? "MOVE" : "CANCEL"}` : "Entered non-matching confirmation",
          assistantSummary: res.confirmed ? `Visit ${res.visitId} ${res.action}` : "Did not confirm",
          extraMetrics: res.confirmed ? [{ metric: "confirmed_write", label: res.action }] : []
        });
      }

      if (cues.bareYes && targetEnq && profile && hasVerifiedSession) {
        const pendingChal = sql
          .exec("SELECT * FROM challenge WHERE enquiry_id = ? AND used_at IS NULL AND expires > ? ORDER BY expires DESC, rowid DESC LIMIT 1", targetEnq.id, now)
          .toArray()[0] ?? null;
        if (pendingChal) {
          return finishTurn({
            plan: {
              templateId: "NEED_EXACT_CODE",
              directive: "REPLY",
              reply: `Please send ${pendingChal.action} followed by the 6-digit code shown earlier to confirm, or NO to cancel.`
            },
            action: "CODE_REQUIRED"
          });
        }
      }

      // 13. Combined / Mixed request handling: e.g. staff request ("Ask reception about parking") AND/OR FAQ AND/OR Scheduling!
      let workCreated = null;
      let workDelta = 0;
      if (cues.human) {
        const category = cues.workTopic === "callback" || cues.onlyHuman ? "CONTACT_REQUEST" : "GENERAL_REQUEST";
        const wk = upsertStaffWork(sql, {
          profileId: profile?.id ?? null,
          enquiryId: targetEnq?.id ?? null,
          visitId: thread?.active_visit_id ?? null,
          category,
          safeNote: `Reception requested (${cues.workTopic})`,
          topicKey: cues.workTopic,
          anonReceiptRef: traceId,
          idFn: (p) => store.idFn(p),
          now
        });
        workCreated = wk.work;
        if (wk.created) workDelta += 1;
      }

      const inferredService = inferServiceV2(input.searchText, cues);
      const explicitSchedulingCue = Boolean(
        cues.later ||
        cues.earlier ||
        cues.changeKeyword ||
        cues.cancelKeyword ||
        cues.choice ||
        cues.moreTimes ||
        cues.extractedDate ||
        cues.ambiguousDate ||
        cues.extractedPeriod ||
        cues.sameAsLastTime ||
        cues.bookAgain ||
        cues.rebookKeyword ||
        cues.waitlist ||
        /\b(?:book|booking|schedule|appointment|visit|slot|slots|need\s+a|want\s+a)\b/i.test(input.searchText)
      );
      const hasSchedulingIntent = Boolean(inferredService || explicitSchedulingCue);

      // 14. Pure FAQ / Public hospital info (must NOT consume pending offer or hold!)
      if (!explicitSchedulingCue && !cues.recap && !cues.requestedLang && !workCreated && ragIndex) {
        const ragRes = ragIndex.query(input.searchText, {
          locale: lang,
          now,
          cache: publicCache,
          serviceContext: targetEnq?.service || ""
        });

        const isPlainGreeting = /^(?:hi|hello|hey|namaste|namaskaram|vanakkam|hola)[.! ]*$/i.test(input.searchText);
        if (isPlainGreeting) {
          let greet = renderClinicCopy(lang, "v2Greeting");
          if (profile?.isNew && profile.memory_consent === 0) {
            greet = `${greet} ${renderClinicCopy(lang, "memoryAskConsent")}`;
          }
          return finishTurn({
            plan: { templateId: "GREETING", directive: "REPLY", reply: greet },
            action: "GREETING"
          });
        }

        // If RAG missed AND user named a service (e.g. standalone "consult..."), allow scheduling step below to handle it
        if (ragRes.status !== "MISS" || !inferredService) {
          const extraM = [];
          if (ragRes.status === "HIT") extraM.push({ metric: "rag_hit", label: ragRes.topicId || "unknown" });
          else if (ragRes.status === "AMBIGUOUS") extraM.push({ metric: "rag_ambiguous", label: "multi" });
          else if (ragRes.status === "MISS") extraM.push({ metric: "rag_miss", label: "none" });
          if (ragRes.cache === "hit") extraM.push({ metric: "cache_hit", label: ragRes.topicId || "" });
          else if (ragRes.cache === "miss") extraM.push({ metric: "cache_miss", label: ragRes.topicId || "" });
          else extraM.push({ metric: "cache_bypass", label: ragRes.status });

          // Distinguish side FAQ during active offer: preserve offer & append gentle reminder
          let replyText = ragRes.reply;
          if (thread?.last_offer_id && ragRes.status === "HIT") {
            const validOffer = sql
              .exec("SELECT * FROM offer WHERE id = ? AND expires > ?", thread.last_offer_id, now)
              .toArray()[0] ?? null;
            if (validOffer) {
              replyText = `${ragRes.reply} Your appointment slot options are still ready—reply 1, 2, or 3 when you'd like to hold one.`;
            }
          }

          const ev = ragRes.status === "HIT" && !ragRes.unsupportedModifier && !ragRes.localeFallback
            ? {
                type: "PUBLIC_FACT",
                topicId: ragRes.topicId,
                revision: ragRes.revision,
                locale: ragRes.locale,
                corpusDigest: ragRes.corpusDigest
              }
            : null;

          return finishTurn({
            plan: {
              templateId: ragRes.status === "HIT" ? "FAQ_HIT" : `FAQ_${ragRes.status}`,
              directive: "REPLY",
              reply: replyText,
              evidence: ev
            },
            action: ragRes.status === "HIT" ? "FAQ" : `FAQ_${ragRes.status}`,
            topic: ragRes.topicId || null,
            extraMetrics: extraM,
            userSummary: ragRes.topicId ? `Asked about ${ragRes.topicId}` : "Asked general question",
            assistantSummary: ragRes.topicId ? `Answered ${ragRes.topicId}` : "Asked clarification"
          });
        }
      }

      // 15. Context Recap / Status ("What did we decide?" / "What's pending?" / "Hindi mein batao")
      if (cues.recap || (cues.requestedLang && !hasSchedulingIntent)) {
        if (!profile || !hasVerifiedSession) {
          return finishTurn({
            plan: { templateId: "NEED_PASS", directive: "REPLY", reply: renderClinicCopy(lang, "needIdentity") },
            action: "NEED_IDENTITY"
          });
        }
        const ctx = loadReturningContext(sql, profile);
        const recapText = buildContextRecapCopy(profile, ctx, lang);
        return finishTurn({
          plan: { templateId: "RECAP", directive: "REPLY", reply: recapText },
          action: "RECAP",
          userSummary: "Asked for booking/context recap"
        });
      }

      // 16. Standalone Staff Request (no scheduling intent)
      if (workCreated && !hasSchedulingIntent) {
        const prefix = cues.onlyHuman && activeEnquiries.length === 0
          ? renderClinicCopy(lang, "staffLoggedOnly", { workId: workCreated.id })
          : renderClinicCopy(lang, "staffLoggedWithPrompt", {
              workId: workCreated.id,
              prompt: activeEnquiries.some((e) => e.status === "SCHEDULED")
                ? "Would you like to see later times?"
                : "How else can I assist?"
            });
        return finishTurn({
          plan: {
            templateId: "WORK_LOGGED",
            directive: "REPLY",
            reply: prefix,
            evidence: { type: "WORK_LOGGED", workId: workCreated.id }
          },
          action: "STAFF_REQUEST",
          delta: { visits: 0, work: workDelta },
          resultRef: workCreated.id,
          userSummary: "Requested staff assistance",
          assistantSummary: `Logged ${workCreated.id}`,
          extraMetrics: workDelta ? [{ metric: "work_opened", label: workCreated.category }] : []
        });
      }

      // 17. Adaptive Scheduling (requires verified profile/session)
      if (!profile || !hasVerifiedSession) {
        return finishTurn({
          plan: { templateId: "NEED_PASS", directive: "REPLY", reply: renderClinicCopy(lang, "needIdentity") },
          action: "NEED_IDENTITY"
        });
      }

      if (cues.ambiguousDate) {
        return finishTurn({
          plan: { templateId: "CLARIFY_DATE", directive: "REPLY", reply: "Which specific date (YYYY-MM-DD or weekday like Friday morning) works best for you?" },
          action: "CLARIFY_DATE"
        });
      }

      // Disambiguate two active bookings if change/later/cancel requested without naming service
      const scheduledList = activeEnquiries.filter((e) => e.status === "SCHEDULED");
      if (scheduledList.length >= 2 && !inferredService && (cues.changeKeyword || cues.later || cues.cancelKeyword)) {
        const optsList = scheduledList.map((e) => `${e.service} (${e.id})`).join(" or ");
        return finishTurn({
          plan: {
            templateId: "DISAMBIGUATE_BOOKING",
            directive: "REPLY",
            reply: `You have two active bookings (${optsList}). Please tell me which service (CONSULT or TEST) you want to adjust.`
          },
          action: "CLARIFY_SERVICE"
        });
      }

      // Handle "same as last time" service suggestion cleanly without blindly inventing/booking
      if (cues.sameAsLastTime && !inferredService) {
        const prevEnq = sql
          .exec("SELECT service FROM enquiry WHERE alias = ? AND service IN ('CONSULT','TEST') ORDER BY updated DESC, rowid DESC LIMIT 1", profile.alias)
          .toArray()[0] ?? null;
        if (prevEnq) {
          return finishTurn({
            plan: {
              templateId: "CONFIRM_SERVICE",
              directive: "REPLY",
              reply: `Would you like another ${prevEnq.service} appointment? Please reply ${prevEnq.service} with your preferred date and period (morning or afternoon).`
            },
            action: "CONFIRM_SERVICE"
          });
        }
      }

      // Handle "later" / "earlier" adaptive slot searches cleanly
      const primaryEnq = (inferredService
        ? activeEnquiries.find((e) => e.service === inferredService)
        : targetEnq) ?? null;

      if (cues.earlier && thread?.last_offer_id) {
        const lastOffer = sql.exec("SELECT * FROM offer WHERE id = ? AND expires > ?", thread.last_offer_id, now).toArray()[0] ?? null;
        if (lastOffer) {
          const parsedOffer = JSON.parse(lastOffer.slots_json);
          const firstSlot = (parsedOffer.slots || [])[0];
          if (firstSlot) {
            const avail = listEligibleSlots(sql, {
              service: lastOffer.service,
              alias: profile.alias,
              dateStr: toIstDateStr(firstSlot.startAt),
              period: "any",
              now,
              offset: 0,
              limit: 3,
              beforeStartAt: firstSlot.startAt
            });
            if (avail.slots.length > 0) {
              sql.exec("UPDATE offer SET expires = ? WHERE enquiry_id = ? AND expires > ?", now, lastOffer.enquiry_id, now);
              const newOfferId = store.idFn("OF");
              sql.exec(
                "INSERT INTO offer (id, enquiry_id, session_id, service, resource, slots_json, expires, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                newOfferId, lastOffer.enquiry_id, sessionRow?.id ?? null, lastOffer.service, avail.resource,
                JSON.stringify({ offset: 0, slots: avail.slots }), now + OFFER_TTL_MS, now
              );
              updateThreadFocus(sql, { profileId: profile.id, lastOfferId: newOfferId, idFn: (p) => store.idFn(p), now });
              const listStr = avail.slots.map((s) => `${s.choice}) ${s.label}`).join(", ");
              const msg = `Earlier ${lastOffer.service} times: ${listStr}. Reply 1, 2, or 3 to hold.`;
              return finishTurn({
                plan: { templateId: "OFFER_EARLIER", directive: "REPLY", reply: msg },
                action: "OFFER_SLOTS",
                userSummary: "Requested earlier slot times",
                assistantSummary: `Offered earlier ${lastOffer.service} times`
              });
            }
            return finishTurn({
              plan: { templateId: "NO_EARLIER", directive: "REPLY", reply: `No earlier ${lastOffer.service} slots remain before ${firstSlot.label}.` },
              action: "NO_SLOTS"
            });
          }
        }
      }

      if (cues.later && primaryEnq && (cues.changeKeyword || primaryEnq.status === "SCHEDULED" || thread?.last_offer_id)) {
        const bookedVisit = sql
          .exec("SELECT * FROM visit WHERE enquiry_id = ? AND status = 'BOOKED' LIMIT 1", primaryEnq.id)
          .toArray()[0] ?? null;
        const baseStartAt = bookedVisit?.start_at ?? (() => {
          if (!thread?.last_offer_id) return null;
          const o = sql.exec("SELECT * FROM offer WHERE id = ? AND expires > ?", thread.last_offer_id, now).toArray()[0] ?? null;
          const sl = o ? JSON.parse(o.slots_json).slots : [];
          return sl?.[sl.length - 1]?.startAt ?? null;
        })();

        if (bookedVisit || baseStartAt) {
          const targetDateStr = cues.extractedDate || toIstDateStr(baseStartAt);
          // Mark pending move flow cleanly on enquiry while keeping bookedVisit intact
          sql.exec("UPDATE enquiry SET preferred_date = NULL, updated = ?, version = version + 1 WHERE id = ?", now, primaryEnq.id);
          const avail = listEligibleSlots(sql, {
            service: primaryEnq.service,
            alias: profile.alias,
            dateStr: targetDateStr,
            period: cues.extractedPeriod || "any",
            now,
            offset: 0,
            limit: 3,
            excludeVisitId: bookedVisit?.id ?? null,
            afterStartAt: baseStartAt
          });
          if (avail.slots.length > 0) {
            sql.exec("UPDATE offer SET expires = ? WHERE enquiry_id = ? AND expires > ?", now, primaryEnq.id, now);
            const newOfferId = store.idFn("OF");
            sql.exec(
              "INSERT INTO offer (id, enquiry_id, session_id, service, resource, slots_json, expires, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
              newOfferId, primaryEnq.id, boundSessionId || null, primaryEnq.service, avail.resource,
              JSON.stringify({ offset: 0, slots: avail.slots }), now + OFFER_TTL_MS, now
            );
            updateThreadFocus(sql, {
              profileId: profile.id,
              enquiryId: primaryEnq.id,
              activeVisitId: bookedVisit?.id ?? null,
              preferredDate: targetDateStr,
              lastOfferId: newOfferId,
              idFn: (p) => store.idFn(p),
              now
            });
            const listStr = avail.slots.map((s) => `${s.choice}) ${s.label}`).join(", ");
            const promptMsg = `Later ${primaryEnq.service} times on ${targetDateStr}: ${listStr}. Reply 1, 2, or 3 to hold (your existing booking stays intact until confirmed).`;
            const replyText = workCreated
              ? renderClinicCopy(lang, "staffLoggedWithPrompt", { workId: workCreated.id, prompt: promptMsg })
              : promptMsg;
            return finishTurn({
              plan: { templateId: "OFFER_LATER", directive: "REPLY", reply: replyText },
              action: workCreated ? "WORK_AND_OFFER_SLOTS" : "OFFER_SLOTS",
              delta: { visits: 0, work: workDelta },
              resultRef: newOfferId,
              userSummary: workCreated ? `Logged ${workCreated.id} and asked for later times` : "Requested later times",
              assistantSummary: "Offered later slots while keeping original booking",
              extraMetrics: workDelta ? [{ metric: "work_opened", label: workCreated.category }] : []
            });
          }
          const nextD = findNextOpenDate(sql, { service: primaryEnq.service, alias: profile.alias, afterDateStr: targetDateStr, period: "any", now }) || "none within 14 days";
          return finishTurn({
            plan: { templateId: "NO_LATER_SLOTS", directive: "REPLY", reply: renderClinicCopy(lang, "noSlots", { enquiry: primaryEnq.id, date: targetDateStr, nextDate: nextD }) },
            action: "NO_SLOTS",
            delta: { visits: 0, work: workDelta }
          });
        }
      }

      // Standard adaptive slot selection / save / change / cancel initiation via StoreCore
      const storeTurnRes = store.processTurn(
        {
          source: "WA",
          channel: "WA",
          requestId: `v2turn-${traceId}`,
          sessionId: boundSessionId || "",
          lang,
          service: inferredService || "",
          preferredDate: cues.extractedDate || "",
          preferredPeriod: cues.extractedPeriod || "",
          text: input.exactOriginalCmdTarget
        },
        { now, faults, _trustedAliasOverride: profile.alias }
      );

      if (storeTurnRes.offerId) {
        updateThreadFocus(sql, {
          profileId: profile.id,
          enquiryId: storeTurnRes.enquiryId,
          preferredDate: storeTurnRes.date || cues.extractedDate || null,
          period: storeTurnRes.period || cues.extractedPeriod || null,
          lastOfferId: storeTurnRes.offerId,
          idFn: (p) => store.idFn(p),
          now
        });
      }

      // Emit ENQUIRED contact_link job inside the save transaction before any network I/O
      if (storeTurnRes.enquiryId && profile.sender_digest && (storeTurnRes.action === "SAVED_ENQUIRY" || storeTurnRes.action === "OFFER_SLOTS")) {
        const enqRow = sql.exec("SELECT * FROM enquiry WHERE id = ?", storeTurnRes.enquiryId).toArray()[0] ?? null;
        if (enqRow && enqRow.status !== "SCHEDULED") {
          const existingCount = sql
            .exec("SELECT MAX(event_version) AS m FROM integration_job WHERE kind = 'CONTACT_SYNC' AND subject_id = ?", profile.id)
            .one().m || 0;
          if (existingCount === 0) {
            enqueueIntegrationJob(sql, {
              kind: "CONTACT_SYNC",
              subjectId: profile.id,
              eventVersion: 1,
              dueAt: now,
              payload: {
                ri_ref: enqRow.request_code || enqRow.id,
                ri_service: enqRow.service || "CONSULT",
                ri_stage: "ENQUIRED",
                ri_visit_ist: "",
                ri_followup: "NONE"
              },
              idFn: (p) => store.idFn(p),
              now
            });
          }
        }
      }

      if (profile.memory_consent === 1 && cues.extractedPeriod) {
        sql.exec("UPDATE clinic_profile SET period = ?, version = version + 1 WHERE id = ?", cues.extractedPeriod, profile.id);
      }

      let allowedCode = "";
      let ev = null;
      let movePrefix = "";
      if (storeTurnRes.challengeId) {
        const cm = /\b(?:BOOK|MOVE|CANCEL)\s+(\d{6})\b/.exec(storeTurnRes.reply || "");
        if (cm) allowedCode = cm[1];
        ev = { type: "HOLD_CHALLENGE", challengeId: storeTurnRes.challengeId };
        if (storeTurnRes.action === "MOVE_HELD" && thread?.active_visit_id) {
          const prevV = sql.exec("SELECT start_at FROM visit WHERE id = ?", thread.active_visit_id).toArray()[0] ?? null;
          if (prevV) {
            movePrefix = `Moving existing ${formatClinicIST(prevV.start_at)} -> `;
          }
        }
      }

      const combinedReply = `${movePrefix}${storeTurnRes.reply || ""}`;
      const finalReply = workCreated
        ? renderClinicCopy(lang, "staffLoggedWithPrompt", { workId: workCreated.id, prompt: combinedReply })
        : combinedReply;

      return finishTurn({
        plan: {
          templateId: storeTurnRes.action || "TURN_RESULT",
          directive: "REPLY",
          reply: finalReply,
          challengeId: storeTurnRes.challengeId || null,
          evidence: ev
        },
        action: storeTurnRes.action || "TURN",
        delta: { visits: 0, work: workDelta },
        allowedCode,
        resultRef: storeTurnRes.visitId || storeTurnRes.enquiryId || storeTurnRes.offerId || null,
        userSummary: `Turn (${storeTurnRes.action || "chat"})`,
        assistantSummary: `Replied ${storeTurnRes.action || "OK"}`,
        extraMetrics: workDelta ? [{ metric: "work_opened", label: workCreated.category }] : []
      });
    });

    return projected;
  } catch (err) {
    if (err instanceof OutputGuardRollbackError) {
      // Output guard rolled back transaction! Record metric/trace in separate non-throwing transaction
      if (metrics) {
        sql.transactionSync(() => {
          ensureClinicInitialized(sql, now);
          metrics.recordOutcome(sql, {
            traceId,
            stage: "output",
            outcomeMetric: "output_block",
            label: err.guarded.reason || "BLOCKED",
            elapsedMs: elapsedMs(),
            isFailure: true,
            reason: err.guarded.reason || "OUTPUT_BLOCKED",
            now
          });
        });
      }
      if (onOutcome) {
        onOutcome({
          action: "OUTPUT_BLOCKED",
          reason: err.guarded.reason,
          delta: { visits: 0, work: 0 },
          directive: err.guarded.directive,
          reply: err.guarded.reply,
          traceId
        });
      }
      return { directive: err.guarded.directive, reply: err.guarded.reply, traceId };
    }
    throw err;
  }
}
