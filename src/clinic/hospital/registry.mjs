import * as dir from "./directory.mjs";
import * as acc from "./access.mjs";
import * as sch from "./scheduling.mjs";
import * as diag from "./diagnostics.mjs";
import * as phm from "./pharmacy.mjs";
import * as fin from "./finance.mjs";
import * as inp from "./inpatient.mjs";
import * as ops from "./operations.mjs";
import { ClinicError } from "../store.mjs";
import { requireRole } from "./utils.mjs";

const ALL_ROLES = ["PATIENT", "RECEPTION", "SUPERVISOR", "CLINICIAN", "NURSE", "PHARMACY", "BILLING", "COORDINATOR"];
const STAFF_ROLES = ["RECEPTION", "SUPERVISOR", "CLINICIAN", "NURSE", "PHARMACY", "BILLING", "COORDINATOR"];

function entry(id, title, mode, phase, intent, service, evidenceType, handler, opts = {}) {
  return Object.freeze({
    id,
    title,
    mode,
    phase,
    intent,
    allowedRoles: opts.allowedRoles || ALL_ROLES,
    requiresVerification: Boolean(opts.requiresVerification),
    parser: opts.parser || "strict_json",
    service,
    evidenceType,
    responseTemplate: opts.responseTemplate || `${id}_RESULT`,
    followUp: opts.followUp || "NONE",
    tests: opts.tests || [`${id}-OK`, `${id}-DENY`],
    handler
  });
}

const RAW_ENTRIES = [
  // --- Phase A (H001-H009) ---
  entry("H001", "Specialty-to-doctor search and filtering", "Core", "A", "search_clinicians", "directory", "CLINICIAN_LIST", ({ sql, args }) => dir.searchClinicians(sql, args)),
  entry("H002", "Doctor bio, qualifications, languages, and consultation mode lookup", "Core", "A", "clinician_profile", "directory", "CLINICIAN_PROFILE", ({ sql, args }) => dir.getClinicianProfile(sql, args)),
  entry("H003", "Real-time fee, package, and deposit transparency", "Core", "A", "fee_transparency", "directory", "FEE_REVISION", ({ sql, args }) => dir.getFeeTransparency(sql, args)),
  entry("H004", "Insurance, corporate panel, and TPA eligibility checks", "Sim", "A", "panel_eligibility", "directory", "PANEL_CHECK", ({ sql, args }) => dir.checkPanelEligibility(sql, args)),
  entry("H005", "Pinned clinic/hospital branch maps and parking directions", "Core", "A", "branch_map", "directory", "BRANCH_SVG", ({ sql, args }) => dir.getBranchMap(sql, args)),
  entry("H006", "Operating hours, holiday notices, and emergency desk routing", "Core", "A", "hours_or_emergency", "directory", "HOURS_STATUS", ({ sql, args }) => dir.getOperatingHoursOrEmergency(sql, args)),
  entry("H007", "Pre-visit preparation instructions (fasting, hydration, medication holds)", "Sim", "A", "prep_instructions", "directory", "PREP_SHEET", ({ sql, args, now }) => dir.getPrepInstructions(sql, { ...args, now })),
  entry("H008", "Required document and ID checklists", "Core", "A", "doc_checklist", "directory", "DOC_CHECKLIST", ({ args }) => dir.getDocumentChecklist(args)),
  entry("H009", "Multilingual chat with automatic language detection", "Core", "A", "detect_language", "directory", "LANG_DETECT", ({ args }) => dir.detectChatLanguage(args)),

  // --- Phase B (H010-H016) ---
  entry("H010", "Voice-note transcription and intent extraction", "Sim", "B", "voice_intake", "access", "VOICE_INTENT", ({ args }) => acc.processVoiceTranscript(args)),
  entry("H011", "OCR/photo intake for prior prescriptions, referrals, and lab slips", "Sim", "B", "ocr_intake", "access", "OCR_ADMIN_FIELDS", ({ args }) => acc.processOcrSlip(args)),
  entry("H012", "Native WhatsApp Flows intake forms (demographics, reason for visit)", "Provider", "B", "flow_intake", "access", "FLOW_RECEIPT", ({ sql, args, now }) => acc.submitFlowIntake(sql, { ...args, now })),
  entry("H013", "New-patient vs. returning-patient EMR profile matching", "Core", "B", "emr_match", "access", "EMR_MATCH", ({ sql, args }) => acc.matchEmrProfile(sql, args), { requiresVerification: true }),
  entry("H014", "Family/dependent profile switching under one phone number", "Core", "B", "switch_subject", "access", "SUBJECT_SWITCH", ({ sql, args, actorRole, now }) => acc.switchFamilySubject(sql, { ...args, actorRole, now }), { requiresVerification: true }),
  entry("H015", "Caregiver/attendant delegation with scoped permissions", "Core", "B", "manage_delegation", "access", "DELEGATION", ({ sql, args, now }) => acc.manageDelegation(sql, { ...args, now }), { requiresVerification: true }),
  entry("H016", "Second-opinion and specialist referral routing", "Sim", "B", "create_referral", "access", "REFERRAL_RECORD", ({ sql, args, now }) => acc.createReferral(sql, { ...args, now })),

  // --- Phase C (H017-H033) ---
  entry("H017", "Slot booking (in-person, teleconsult, home visit)", "Core", "C", "book_slot", "scheduling", "H_VISIT", ({ sql, args, now }) => args.action === "confirm" ? sch.confirmHospitalVisit(sql, { ...args, now }) : sch.holdHospitalSlot(sql, { ...args, now }), { requiresVerification: true }),
  entry("H018", "Rescheduling with conflict checks and fee-policy rules", "Core", "C", "reschedule_visit", "scheduling", "H_VISIT", ({ sql, args, now }) => sch.rescheduleHospitalVisit(sql, { ...args, now }), { requiresVerification: true }),
  entry("H019", "Cancellation and refund/credit triggers", "Core", "C", "cancel_visit", "scheduling", "REFUND_ENTRY", ({ sql, args, now }) => sch.cancelHospitalVisit(sql, { ...args, now }), { requiresVerification: true }),
  entry("H020", "Waitlist enrollment and automated slot-backfill offers", "Provider", "C", "waitlist", "scheduling", "WAITLIST_ENTRY", ({ sql, args, now }) => sch.manageWaitlist(sql, { ...args, now })),
  entry("H021", "Digital OPD token generation", "Core", "C", "issue_token", "scheduling", "OPD_TOKEN", ({ sql, args, now }) => sch.issueOpdToken(sql, { ...args, now })),
  entry("H022", "Live queue-position and estimated wait-time updates", "Core", "C", "queue_eta", "scheduling", "QUEUE_ETA", ({ sql, args }) => sch.getLiveQueueEta(sql, args)),
  entry("H023", "\"Running late / on my way\" check-in nudges", "Core", "C", "running_late", "scheduling", "LATE_ETA", ({ sql, args, now }) => sch.recordRunningLate(sql, { ...args, now })),
  entry("H024", "Doctor delay broadcasts and automatic slot shifts", "Sim", "C", "doctor_delay", "scheduling", "DELAY_PREVIEW", ({ sql, args }) => sch.previewDoctorDelay(sql, args), { allowedRoles: STAFF_ROLES }),
  entry("H025", "Multi-department same-day itinerary bundling", "Core", "C", "itinerary_bundle", "scheduling", "ITINERARY", ({ sql, args, now }) => sch.bookSameDayItinerary(sql, { ...args, now }), { requiresVerification: true }),
  entry("H026", "Recurring therapy/dialysis/chemo schedule booking", "Sim", "C", "recurring_series", "scheduling", "SERIES", ({ sql, args, actorRole, now }) => sch.createRecurringSeries(sql, { ...args, actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR", "RECEPTION"] }),
  entry("H027", "No-show follow-up and rebooking prompts", "Provider", "C", "noshow_prompt", "scheduling", "TASK_GATE", ({ sql, args, now }) => {
    const visit = sql.exec("SELECT * FROM h_visit WHERE id = ?", args.visitId || "").toArray()[0] ?? null;
    if (!visit || visit.status !== "NO_SHOW") return { ok: false, reason: "VISIT_NOT_MARKED_NO_SHOW", prompted: false };
    return { ok: true, visitId: visit.id, prompted: true, requiresExplicitSelection: true, at: now };
  }),
  entry("H028", "Calendar (.ics) invite and reminder delivery", "Core", "C", "export_ics", "scheduling", "ICS_FILE", ({ sql, args }) => sch.exportVisitIcs(sql, args), { requiresVerification: true }),
  entry("H029", "Walk-in pre-registration via QR code scan", "Core", "C", "walkin_qr", "scheduling", "QR_TOKEN", async ({ sql, args, now }) => args.action === "redeem" ? sch.redeemQrToken(sql, { ...args, expectedPurpose: "WALKIN", now }) : sch.issueQrToken(sql, { ...args, purpose: "WALKIN", now })),
  entry("H030", "Slot-hold timers during payment/approval checkout", "Core", "C", "hold_timer", "scheduling", "H_VISIT", ({ sql, args, now }) => sch.confirmHospitalVisit(sql, { ...args, now })),
  entry("H031", "Preference memory (preferred time windows, female/male clinician)", "Core", "B", "preferences", "access", "PERSON_PREFS", ({ sql, args }) => acc.updatePersonPreferences(sql, args), { requiresVerification: true }),
  entry("H032", "Holiday/camp/vaccination drive registration", "Core", "C", "camp_register", "scheduling", "CAMP_REG", ({ sql, args, now }) => sch.registerCampEvent(sql, { ...args, now })),
  entry("H033", "Contactless QR/WhatsApp arrival check-in", "Core", "C", "arrival_qr", "scheduling", "QR_TOKEN", async ({ sql, args, now }) => args.action === "redeem" ? sch.redeemQrToken(sql, { ...args, expectedPurpose: "ARRIVAL", now }) : sch.issueQrToken(sql, { ...args, purpose: "ARRIVAL", now })),

  // --- Phase B/Clinical Screening (H034-H045) ---
  entry("H034", "OTP, DOB, or MRN verification before exposing PHI", "Sim", "B", "otp_verify", "access", "OTP_CHALLENGE", async ({ sql, args, now }) => args.action === "issue" ? acc.issueOtpChallenge(sql, { ...args, now }) : acc.verifyOtpChallenge(sql, { ...args, now })),
  entry("H035", "Pre-visit symptom, allergy, and current-med questionnaires", "Sim", "B", "previsit_form", "access", "PREVISIT_FORM", ({ sql, args, now }) => acc.submitPrevisitForm(sql, { ...args, now })),
  entry("H036", "Guided red-flag screening (chest pain, stroke signs, severe dyspnea)", "Sim", "B", "red_flag_screen", "access", "EMERGENCY_NOTICE", ({ sql, args, now }) => acc.screenRedFlags(sql, { ...args, now })),
  entry("H037", "Immediate ER/ambulance escalation with location sharing", "Sim", "B", "er_location_preview", "access", "EMERGENCY_PIN", ({ sql, args, now }) => acc.screenRedFlags(sql, { ...args, text: args.text || "chest pain", now })),
  entry("H038", "Nurse-triage routing with SLA timers", "Sim", "B", "nurse_triage", "access", "ESCALATION", ({ sql, args, now }) => acc.createNurseTriage(sql, { ...args, now })),
  entry("H039", "Consent capture for teleconsult, recording, and data sharing", "Sim", "B", "consent_capture", "access", "CONSENT_EVENT", ({ sql, args, now }) => acc.recordConsentEvent(sql, { ...args, now })),
  entry("H040", "Minor/pediatric guardian verification", "Sim", "B", "guardian_verify", "access", "DELEGATION", ({ sql, args, now }) => acc.manageDelegation(sql, { ...args, action: "verifyMinorGuardian", now })),
  entry("H041", "Accessibility requests (wheelchair, interpreter, lift assistance)", "Core", "B", "accessibility_req", "access", "ACCESSIBILITY", ({ sql, args, now }) => acc.createAccessibilityRequest(sql, { ...args, now })),
  entry("H042", "Language-preference lock for downstream staff notes", "Core", "B", "language_lock", "access", "PERSON_PREFS", ({ sql, args }) => acc.lockPersonLanguage(sql, args)),
  entry("H043", "Duplicate-patient merge flags for front-desk review", "Core", "B", "merge_flag", "access", "MERGE_FLAG", ({ sql, args, actorRole, now }) => acc.flagDuplicateMerge(sql, { ...args, actorRole, now }), { allowedRoles: STAFF_ROLES }),
  entry("H044", "Arrival-to-consult handoff alerts for nursing stations", "Core", "B", "nursing_arrival", "access", "ESCALATION", ({ sql, args, now }) => acc.emitNursingArrivalAlert(sql, { ...args, now })),
  entry("H045", "Waiting-room educational micro-cards", "Core", "A", "micro_card", "directory", "MICRO_CARD", ({ args }) => dir.getMicroCard(args)),

  // --- Phase D Diagnostics (H046-H059) ---
  entry("H046", "Lab test and imaging slot booking", "Core", "D", "book_diagnostic", "scheduling", "H_VISIT", ({ sql, args, now }) => sch.holdHospitalSlot(sql, { ...args, mode: args.mode || "LAB", serviceCode: args.serviceCode || "LAB_PANEL", resourceId: args.resourceId || "HR-L1", now })),
  entry("H047", "Home-sample collection scheduling and phlebotomist tracking", "Sim", "D", "home_sample", "diagnostics", "HOME_SAMPLE", ({ sql, args, now }) => diag.manageHomeSample(sql, { ...args, now })),
  entry("H048", "Sample-collected and transit status updates", "Sim", "D", "specimen_event", "diagnostics", "SPECIMEN_EVENT", ({ sql, args, now }) => diag.appendSpecimenEvent(sql, { ...args, now })),
  entry("H049", "\"Report ready\" notifications", "Provider", "D", "report_ready", "diagnostics", "REPORT_RELEASE", async ({ sql, args, actorRole, now }) => {
    if (args.consentWithdrawn) return { ok: true, suppressed: true, reason: "CONSENT_WITHDRAWN" };
    return diag.releaseReportAndGrant(sql, { ...args, actorRole, now });
  }, { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H050", "Auth-gated PDF report delivery or expiring portal links", "Sim", "D", "report_download", "diagnostics", "PDF_GRANT", async ({ sql, args, actorRole, now }) => diag.downloadGrantedDocument(sql, { ...args, actorRole, now }), { requiresVerification: true }),
  entry("H051", "Critical/panic-value escalation straight to ordering doctor + nurse", "Sim", "D", "critical_alert", "diagnostics", "ESCALATION", ({ sql, args, actorRole, now }) => diag.raiseCriticalValueAlert(sql, { ...args, actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H052", "Repeat-test and trend-comparison alerts (e.g., HbA1c, TSH)", "Sim", "D", "trend_note", "diagnostics", "ORDER_RECORD", ({ sql, args, now }) => diag.getTrendNoteOrPacs(sql, { ...args, kind: "TREND", now })),
  entry("H053", "Radiology CD/PACS viewer link sharing", "Sim", "D", "pacs_viewer", "diagnostics", "PACS_HANDLE", ({ sql, args, now }) => diag.getTrendNoteOrPacs(sql, { ...args, kind: "PACS", now })),
  entry("H054", "Rescheduling for missed fasting/prep compliance", "Sim", "D", "prep_issue", "diagnostics", "ORDER_RECORD", ({ sql, args, actorRole }) => diag.markPrepIssue(sql, { ...args, actorRole }), { allowedRoles: STAFF_ROLES }),
  entry("H055", "Sample-rejection and re-draw coordination", "Sim", "D", "sample_redraw", "diagnostics", "SPECIMEN_EVENT", ({ sql, args, now }) => diag.appendSpecimenEvent(sql, { ...args, stage: "REJECTED", now })),
  entry("H056", "Add-on test approval links before processing", "Sim", "D", "addon_approval", "diagnostics", "ORDER_RECORD", ({ sql, args, actorRole }) => diag.approveAddonTest(sql, { ...args, actorRole })),
  entry("H057", "Lab invoice and GST/tax receipt dispatch", "Sim", "D", "lab_invoice", "diagnostics", "PDF_INVOICE", ({ sql, args }) => diag.renderLabInvoice(sql, args)),
  entry("H058", "Package-eligibility checks (annual health checks)", "Sim", "D", "package_check", "diagnostics", "PACKAGE_CHECK", ({ args }) => diag.checkAnnualPackage(args)),
  entry("H059", "Post-consult e-prescription summary delivery", "Sim", "D", "visit_summary", "diagnostics", "DOC_STORE", ({ sql, args, actorRole, now }) => diag.releaseVisitSummary(sql, { ...args, actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),

  // --- Phase E Pharmacy (H060-H070) ---
  entry("H060", "Pharmacy order placement (pickup or home delivery)", "Sim", "E", "pharmacy_order", "pharmacy", "FULFILLMENT", async ({ sql, args, now }) => phm.placePharmacyOrder(sql, { ...args, now })),
  entry("H061", "Generic/substitute approval requests (clinician-governed)", "Sim", "E", "substitution_approval", "pharmacy", "APPROVAL", ({ sql, args, actorRole, now }) => phm.requestPharmacyApproval(sql, { ...args, kind: "SUBSTITUTION", actorRole, now })),
  entry("H062", "Out-of-stock alerts and alternative-branch routing", "Sim", "E", "stock_alternate", "pharmacy", "FULFILLMENT", async ({ sql, args, now }) => phm.placePharmacyOrder(sql, { ...args, now })),
  entry("H063", "Delivery rider tracking and OTP handover confirmation", "Sim", "E", "delivery_handover", "pharmacy", "FULFILLMENT", async ({ sql, args, now }) => phm.updateDeliveryOrHandover(sql, { ...args, now })),
  entry("H064", "Refill requests with doctor-approval workflow", "Sim", "E", "refill_approval", "pharmacy", "APPROVAL", ({ sql, args, actorRole, now }) => phm.requestPharmacyApproval(sql, { ...args, kind: "REFILL", actorRole, now })),
  entry("H065", "Dose, timing, and food-interaction reminders", "Sim", "E", "plan_reminder", "pharmacy", "PLAN_ITEM", ({ sql, args, now }) => phm.registerPlanReminder(sql, { ...args, now })),
  entry("H066", "Refill-runway alerts before supply runs out", "Sim", "E", "refill_runway", "pharmacy", "ESCALATION", ({ sql, args, now }) => phm.checkRefillRunway(sql, { ...args, now })),
  entry("H067", "Cold-chain/vaccine storage advisories", "Sim", "E", "cold_chain", "pharmacy", "STOCK_ITEM", ({ sql, args, now }) => phm.getColdChainAdvisory(sql, { ...args, now })),
  entry("H068", "Pill-pack / adherence check-ins", "Sim", "E", "adherence_checkin", "pharmacy", "ADHERENCE", ({ sql, args, now }) => phm.recordAdherenceCheckin(sql, { ...args, now })),
  entry("H069", "Unused-medicine return/disposal guidance", "Sim", "E", "disposal_guidance", "pharmacy", "ESCALATION", ({ sql, args, now }) => phm.queueDisposalGuidance(sql, { ...args, now })),
  entry("H070", "Pharmacy receipt and warranty/batch lookup", "Sim", "E", "pharmacy_receipt", "pharmacy", "FULFILLMENT", ({ sql, args }) => phm.lookupPharmacyReceipt(sql, args), { requiresVerification: true }),

  // --- Phase F Finance (H071-H084) ---
  entry("H071", "Itemized estimate generation and patient sign-off", "Sim", "F", "estimate", "finance", "ESTIMATE", ({ sql, args, now }) => args.action === "sign" ? fin.signEstimate(sql, args) : fin.createEstimate(sql, { ...args, now })),
  entry("H072", "Payment link generation (UPI, cards, wallets, netbanking)", "Sim", "F", "payment_intent", "finance", "PAYMENT_INTENT", ({ sql, args, now }) => fin.createSandboxPaymentIntent(sql, { ...args, now })),
  entry("H073", "Instant payment receipts and ledger updates", "Sim", "F", "payment_settle", "finance", "LEDGER_ENTRY", ({ sql, args, now }) => fin.settleSandboxPayment(sql, { ...args, now })),
  entry("H074", "Advance/deposit reminders for IPD admission or procedures", "Sim", "F", "deposit_reminder", "finance", "BALANCE_CHECK", ({ args }) => fin.checkDepositReminder(args)),
  entry("H075", "Partial payment, EMI, or scholarship/aid routing", "Sim", "F", "financial_aid", "finance", "ESCALATION", ({ sql, args, now }) => fin.routeFinancialAid(sql, { ...args, now })),
  entry("H076", "Insurance pre-authorization submission & status alerts", "Sim", "F", "claim_submit", "finance", "CLAIM", ({ sql, args, now }) => args.action === "update" ? fin.updateMockClaim(sql, { ...args, now }) : fin.submitMockClaim(sql, { ...args, now })),
  entry("H077", "Deficiency/query document requests from TPA/insurer", "Sim", "F", "claim_query", "finance", "CLAIM", ({ sql, args, now }) => fin.updateMockClaim(sql, { ...args, status: "QUERY", now })),
  entry("H078", "Cashless approval vs. co-pay breakdown notifications", "Sim", "F", "claim_approval", "finance", "CLAIM", ({ sql, args, now }) => fin.updateMockClaim(sql, { ...args, status: "APPROVED", now })),
  entry("H079", "Interim IPD bill summaries for attendants", "Sim", "F", "interim_bill", "finance", "LEDGER_SUMMARY", ({ sql, args }) => fin.getInterimIpdBill(sql, args), { requiresVerification: true }),
  entry("H080", "Discharge summary, final bill, and claim-packet delivery", "Sim", "F", "discharge_bundle", "inpatient", "DISCHARGE", ({ sql, args, actorRole, now }) => inp.reconcileAndDischarge(sql, { ...args, actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H081", "Refund status updates and bank-reference tracking", "Sim", "F", "refund_track", "finance", "LEDGER_REVERSAL", ({ sql, args, now }) => fin.trackRefundReversal(sql, { ...args, now })),
  entry("H082", "Failed-payment retry nudges with idempotency", "Sim", "F", "payment_retry", "finance", "PAYMENT_INTENT", ({ sql, args, now }) => fin.createSandboxPaymentIntent(sql, { ...args, now })),
  entry("H083", "Corporate/employer billing verification", "Sim", "F", "corporate_verify", "finance", "PANEL_CHECK", ({ sql, args }) => fin.verifyCorporateBilling(sql, args)),
  entry("H084", "Billing-dispute escalation to revenue desk", "Sim", "F", "billing_dispute", "finance", "DISPUTE", ({ sql, args, actorRole, now }) => fin.openBillingDispute(sql, { ...args, actorRole, now })),

  // --- Phase G Inpatient & Care Recalls (H085-H101) ---
  entry("H085", "Admission readiness checklists and bed-hold updates", "Sim", "G", "bed_hold", "inpatient", "STAY", ({ sql, args, now }) => inp.manageBedHoldOrAdmit(sql, { ...args, now })),
  entry("H086", "Pre-op NPO/fasting and skin-prep confirmations", "Sim", "G", "preop_checklist", "inpatient", "STAY", ({ sql, args }) => inp.recordPreopChecklist(sql, args)),
  entry("H087", "Surgery start, completion, and recovery-room updates for family", "Sim", "G", "surgery_milestone", "inpatient", "MILESTONE", ({ sql, args, actorRole, now }) => args.action === "get" ? inp.getStayMilestones(sql, { ...args, actorRole }) : inp.recordStayMilestone(sql, { ...args, actorRole, now })),
  entry("H088", "Daily doctor-round notes / attendant briefings (role-gated)", "Sim", "G", "round_notes", "inpatient", "MILESTONE", ({ sql, args, actorRole, now }) => args.action === "record" ? inp.recordStayMilestone(sql, { ...args, stage: "ROUND_NOTE", actorRole, now }) : inp.getStayMilestones(sql, { ...args, actorRole })),
  entry("H089", "Visitor-pass QR issuance and timing rules", "Core", "G", "visitor_qr", "inpatient", "VISITOR_PASS", async ({ sql, args, now }) => args.action === "redeem" ? inp.redeemVisitorPass(sql, { ...args, now }) : inp.issueVisitorPass(sql, { ...args, now })),
  entry("H090", "Dietary preference and allergen confirmation", "Sim", "G", "dietary_pref", "inpatient", "STAY", ({ sql, args, now }) => inp.recordDietaryPreference(sql, { ...args, now })),
  entry("H091", "Discharge-meds reconciliation and home-care brief", "Sim", "G", "discharge_reconcile", "inpatient", "DISCHARGE", ({ sql, args, actorRole, now }) => inp.reconcileAndDischarge(sql, { ...args, actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H092", "Follow-up appointment auto-booking at discharge", "Sim", "G", "discharge_followup", "inpatient", "DISCHARGE", ({ sql, args, actorRole, now }) => inp.reconcileAndDischarge(sql, { ...args, actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H093", "Physiotherapy / wound-dressing home-visit scheduling", "Sim", "C", "physio_home_visit", "scheduling", "H_VISIT", ({ sql, args, now }) => sch.holdHospitalSlot(sql, { ...args, mode: "HOME_VISIT", serviceCode: "CONSULT_HOME", resourceId: "HR-H1", now })),
  entry("H094", "Post-discharge feedback and escalation capture", "Core", "G", "discharge_feedback", "inpatient", "FEEDBACK", ({ sql, args, now }) => inp.submitDischargeFeedback(sql, { ...args, now })),
  entry("H095", "24/72-hour post-op and post-discharge check-ins", "Sim", "G", "postop_checkins", "inpatient", "H_RECALL", ({ sql, args, actorRole, now }) => inp.scheduleHospitalRecall(sql, { ...args, kind: args.kind || "POSTOP_24H", actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H096", "Adverse-event / side-effect triage escalation", "Sim", "G", "adverse_event", "inpatient", "ESCALATION", ({ sql, args, now }) => inp.reportAdverseEvent(sql, { ...args, now })),
  entry("H097", "Immunization schedules and due-date recalls", "Sim", "G", "immunization_recall", "inpatient", "H_RECALL", ({ sql, args, actorRole, now }) => inp.scheduleHospitalRecall(sql, { ...args, kind: "IMMUNIZATION", actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H098", "Chronic-disease nudges (BP/glucose logs, eye/foot exams)", "Sim", "G", "chronic_nudge", "inpatient", "H_RECALL", ({ sql, args, actorRole, now }) => inp.scheduleHospitalRecall(sql, { ...args, kind: "CHRONIC_LOG", actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H099", "Screening reminders (mammography, dental, lipid panels)", "Sim", "G", "screening_recall", "inpatient", "H_RECALL", ({ sql, args, actorRole, now }) => inp.scheduleHospitalRecall(sql, { ...args, kind: "SCREENING", actorRole, now }), { allowedRoles: ["CLINICIAN", "SUPERVISOR"] }),
  entry("H100", "Doctor-approved care-plan FAQs", "Sim", "A", "care_plan_faq", "directory", "CARE_PLAN_FAQ", ({ sql, args, actorRole, now }) => dir.getCarePlanFaq(sql, { ...args, actorRole, now })),
  entry("H101", "Caregiver burnout and support-group links", "Sim", "G", "caregiver_support", "inpatient", "SUPPORT_LINK", ({ args }) => inp.getCaregiverSupport(args)),

  // --- Phase H Operations (H102-H116) ---
  entry("H102", "Verified review/CSAT routing (internal recovery for low scores)", "Core", "H", "visit_csat", "operations", "SURVEY", ({ sql, args, now }) => ops.submitVisitCsat(sql, { ...args, now })),
  entry("H103", "Referral tracking and thank-you/status updates", "Core", "H", "referral_track", "access", "REFERRAL_RECORD", ({ sql, args, now }) => acc.createReferral(sql, { ...args, now })),
  entry("H104", "Seasonal advisory broadcasts (opt-in marketing only)", "Sim", "H", "seasonal_advisory", "operations", "ADVISORY_PREVIEW", ({ sql, args }) => ops.previewSeasonalAdvisory(sql, args), { allowedRoles: STAFF_ROLES }),
  entry("H105", "Seamless human-agent handoff with full context & EMR summary", "Provider", "H", "human_handoff", "operations", "HANDOFF_LOCK", ({ sql, args, actorRole, now }) => ops.claimHandoffContext(sql, { ...args, actorRole, now }), { allowedRoles: ["RECEPTION", "SUPERVISOR"] }),
  entry("H106", "Department-based inbox routing and SLA breach alerts", "Core", "H", "dept_sla_check", "operations", "ESCALATION", ({ sql, now }) => ops.checkDepartmentSlaBreaches(sql, { now }), { allowedRoles: STAFF_ROLES }),
  entry("H107", "Doctor leave, shift-change, and locum broadcast tools", "Sim", "H", "doctor_leave", "operations", "LEAVE_PREVIEW", ({ sql, args }) => ops.previewDoctorLeave(sql, args), { allowedRoles: STAFF_ROLES }),
  entry("H108", "Bed/OT/cath-lab turnover status pings for coordinators", "Sim", "H", "bed_turnover", "inpatient", "BED", ({ sql, args, actorRole, now }) => inp.updateBedTurnover(sql, { ...args, actorRole, now }), { allowedRoles: ["COORDINATOR", "SUPERVISOR", "NURSE"] }),
  entry("H109", "Critical reagent, blood-bank, or pharmacy stock-low alerts", "Sim", "E", "stock_low_alert", "pharmacy", "STOCK_EVENT", ({ sql, args, actorRole, now }) => args.action === "replenish" ? phm.replenishStock(sql, { ...args, actorRole, now }) : phm.placePharmacyOrder(sql, { ...args, now }), { allowedRoles: STAFF_ROLES }),
  entry("H110", "Equipment downtime rerouting (e.g., MRI/CT offline)", "Sim", "H", "equipment_outage", "operations", "OUTAGE", ({ sql, args, actorRole, now }) => ops.declareEquipmentOutage(sql, { ...args, actorRole, now }), { allowedRoles: ["COORDINATOR", "SUPERVISOR"] }),
  entry("H111", "Staff on-call roster lookup and escalation chains", "Sim", "H", "oncall_roster", "operations", "ROSTER", ({ sql, args, actorRole }) => ops.lookupOnCallRoster(sql, { ...args, actorRole }), { allowedRoles: STAFF_ROLES }),
  entry("H112", "Granular opt-in/opt-out consent ledger per message category", "Core", "H", "consent_ledger", "access", "CONSENT_EVENT", ({ sql, args, now }) => args.action === "get" ? acc.getEffectiveConsent(sql, args) : acc.recordConsentEvent(sql, { ...args, now })),
  entry("H113", "Audit-ready PHI access, export, and redaction logs", "Core", "H", "audit_logs", "operations", "AUDIT_LOG", ({ sql, actorRole }) => ops.listAuditLogs(sql, { actorRole }), { allowedRoles: ["SUPERVISOR"] }),
  entry("H114", "Webhook retry queues, dead-letter alerts, and duplicate-token guards", "Core", "H", "webhook_dlq", "operations", "DEAD_LETTER", ({ sql, args, now }) => ops.recordWebhookDeadLetter(sql, { ...args, now }), { allowedRoles: STAFF_ROLES }),
  entry("H115", "Template quality-rating & 24-hour window fallback handling", "Provider", "H", "template_gate", "operations", "TEMPLATE_GATE", ({ sql, args }) => ops.checkTemplateWindowGate(sql, args)),
  entry("H116", "Analytics: drop-off funnels, no-show rates, deflection, CSAT", "Core", "H", "hospital_analytics", "operations", "ANALYTICS", ({ sql, now }) => ops.getHospitalAnalytics(sql, { now }), { allowedRoles: ["SUPERVISOR"] })
];

export const HOSPITAL_CAPABILITIES = Object.freeze(
  Object.fromEntries(RAW_ENTRIES.map((e) => [e.id, e]))
);

if (Object.keys(HOSPITAL_CAPABILITIES).length !== 116) {
  throw new Error(`Expected exactly 116 hospital capabilities, found ${Object.keys(HOSPITAL_CAPABILITIES).length}`);
}

export function listCapabilityMetadata() {
  return Object.values(HOSPITAL_CAPABILITIES).map(({ handler, ...meta }) => meta);
}

/**
 * Execute any registered capability H001-H116 with strict server-side role and mode enforcement.
 */
export async function executeHospitalCapability({ id, sql, args = {}, actorRole = "PATIENT", demoMode = false, now = Date.now() }) {
  const cap = HOSPITAL_CAPABILITIES[String(id || "").toUpperCase()];
  if (!cap || typeof cap.handler !== "function") {
    throw new ClinicError(404, "CAPABILITY_NOT_FOUND", `Unknown hospital capability: ${id}`);
  }
  requireRole(actorRole, cap.allowedRoles);
  if (cap.mode === "Sim" && !demoMode && args?._mockRoleOverride) {
    throw new ClinicError(403, "MOCK_ROLE_FORBIDDEN_HOSTED", "Mock clinical roles are allowed only in isolated demo mode");
  }
  const result = await cap.handler({ sql, args, actorRole, demoMode, now });
  return {
    capabilityId: cap.id,
    mode: cap.mode,
    phase: cap.phase,
    simulated: cap.mode === "Sim" || Boolean(result?.simulated),
    ...result
  };
}
