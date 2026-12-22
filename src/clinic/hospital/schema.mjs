/**
 * Migration 3 (durable Kipps integrations) and Migration 4 (Sahyog Hospital modules A-H).
 * All records are synthetic demo fixtures; zero real patient data, drug dosing, or payment gateways.
 */

export const CLINIC_MIGRATION_3_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS contact_link (
    profile_id TEXT NOT NULL REFERENCES clinic_profile(id),
    tenant TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    last_version INTEGER NOT NULL DEFAULT 1,
    verified_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(tenant, profile_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uniq_contact_link_provider
    ON contact_link(tenant, provider_id)`,
  `CREATE TABLE IF NOT EXISTS integration_job (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('CONTACT_SYNC','FOLLOWUP_SEND')),
    subject_id TEXT NOT NULL,
    event_version INTEGER NOT NULL DEFAULT 1,
    due_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING','CLAIMED','RETRY','DONE','HELD','REVIEW','UNKNOWN','SUPERSEDED')),
    attempts INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER,
    correlation_id TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(kind, subject_id, event_version)
  )`,
  `CREATE INDEX IF NOT EXISTS integration_job_due_idx
    ON integration_job(status, due_at)`,
  `CREATE TABLE IF NOT EXISTS delivery_event (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES integration_job(id),
    provider_event_digest TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK(state IN ('UNKNOWN','ACCEPTED','SENT','DELIVERED','READ','FAILED')),
    occurred_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS delivery_event_job_idx
    ON delivery_event(job_id, occurred_at)`,
  `CREATE TABLE IF NOT EXISTS send_allowance (
    run_id TEXT PRIMARY KEY,
    sends_used INTEGER NOT NULL DEFAULT 0,
    max_sends INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS demo_inbox (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    recipient_ref TEXT NOT NULL,
    template_id TEXT NOT NULL,
    lang TEXT NOT NULL,
    body_preview TEXT NOT NULL,
    state TEXT NOT NULL,
    simulated INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`
];

export const CLINIC_MIGRATION_4_STATEMENTS = [
  // Phase A: Directory
  `CREATE TABLE IF NOT EXISTS branch (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    entry_gate TEXT NOT NULL,
    parking_gate TEXT NOT NULL,
    lat TEXT NOT NULL,
    lng TEXT NOT NULL,
    hours_json TEXT NOT NULL,
    er_phone TEXT NOT NULL DEFAULT '112'
  )`,
  `CREATE TABLE IF NOT EXISTS specialty (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS clinician (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    credentials TEXT NOT NULL,
    specialty_id TEXT NOT NULL REFERENCES specialty(id),
    branch_id TEXT NOT NULL REFERENCES branch(id),
    languages_json TEXT NOT NULL,
    modes_json TEXT NOT NULL,
    gender TEXT NOT NULL CHECK(gender IN ('F','M','X')),
    absent INTEGER NOT NULL DEFAULT 0 CHECK(absent IN (0,1)),
    bio TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS shift (
    id TEXT PRIMARY KEY,
    clinician_id TEXT NOT NULL REFERENCES clinician(id),
    branch_id TEXT NOT NULL REFERENCES branch(id),
    date_str TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ACTIVE'
  )`,
  `CREATE TABLE IF NOT EXISTS fee_revision (
    id TEXT PRIMARY KEY,
    service_code TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    revision INTEGER NOT NULL,
    base_paise INTEGER NOT NULL,
    deposit_paise INTEGER NOT NULL,
    tax_paise INTEGER NOT NULL,
    inclusions TEXT NOT NULL,
    effective_from TEXT NOT NULL,
    effective_until TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS panel (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    payer_type TEXT NOT NULL CHECK(payer_type IN ('INSURANCE','CORPORATE','TPA')),
    rules_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS holiday (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    date_str TEXT NOT NULL,
    label TEXT NOT NULL,
    closed INTEGER NOT NULL DEFAULT 1
  )`,

  // Phase B: Access, Subject, Delegation, Consent & Verification
  `CREATE TABLE IF NOT EXISTS person (
    id TEXT PRIMARY KEY,
    profile_id TEXT,
    mrn_ref TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role_type TEXT NOT NULL CHECK(role_type IN ('ADULT','DEPENDENT','GUARDIAN','DELEGATE')),
    is_minor INTEGER NOT NULL DEFAULT 0 CHECK(is_minor IN (0,1)),
    dob_year INTEGER NOT NULL,
    preferred_lang TEXT NOT NULL DEFAULT 'en',
    preferred_period TEXT,
    preferred_clinician_gender TEXT,
    language_locked INTEGER NOT NULL DEFAULT 0 CHECK(language_locked IN (0,1)),
    created_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS delegation (
    id TEXT PRIMARY KEY,
    actor_person_id TEXT NOT NULL REFERENCES person(id),
    subject_person_id TEXT NOT NULL REFERENCES person(id),
    relation TEXT NOT NULL,
    scopes TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS consent_event (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    purpose TEXT NOT NULL,
    granted INTEGER NOT NULL CHECK(granted IN (0,1)),
    version INTEGER NOT NULL,
    source TEXT NOT NULL,
    occurred_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS verification (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    challenge_digest TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    expires_at INTEGER NOT NULL,
    verified_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS document_grant (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL,
    subject_person_id TEXT NOT NULL,
    grant_digest TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_doc_store (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    doc_type TEXT NOT NULL,
    title TEXT NOT NULL,
    content_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,

  // Phase C: Scheduling, Queue, Tokens, Series, Waitlist
  `CREATE TABLE IF NOT EXISTS h_resource (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('ROOM','VIRTUAL','HOME_TEAM','LAB','IMAGING','THERAPY','OT','CATH_LAB')),
    label TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'READY' CHECK(status IN ('READY','OCCUPIED','CLEANING','UNAVAILABLE')),
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS h_visit (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL REFERENCES person(id),
    clinician_id TEXT,
    branch_id TEXT NOT NULL,
    resource_id TEXT,
    mode TEXT NOT NULL CHECK(mode IN ('IN_PERSON','TELECONSULT','HOME_VISIT','LAB','IMAGING','THERAPY')),
    service_code TEXT NOT NULL,
    start_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL,
    buffer_min INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK(status IN ('HELD','BOOKED','CHECKED_IN','COMPLETED','CANCELLED','NO_SHOW','EXPIRED')),
    hold_expires_at INTEGER,
    fee_paise INTEGER NOT NULL DEFAULT 0,
    sequence INTEGER NOT NULL DEFAULT 0,
    series_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS series (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    clinician_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    service_code TEXT NOT NULL,
    authorized_by TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS waitlist (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    service_code TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    preferred_date TEXT NOT NULL,
    consent INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL CHECK(status IN ('WAITING','OFFERED','BOOKED','EXPIRED','CANCELLED')),
    offered_slot_at INTEGER,
    lease_expires_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_token (
    id TEXT PRIMARY KEY,
    visit_id TEXT NOT NULL UNIQUE,
    branch_id TEXT NOT NULL,
    service_date TEXT NOT NULL,
    token_number INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('WAITING','IN_SERVICE','DONE','SKIPPED')),
    issued_at INTEGER NOT NULL,
    UNIQUE(branch_id, service_date, token_number)
  )`,
  `CREATE TABLE IF NOT EXISTS queue_event (
    id TEXT PRIMARY KEY,
    token_id TEXT,
    visit_id TEXT,
    event_type TEXT NOT NULL,
    service_duration_sec INTEGER,
    note TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_qr_token (
    id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL CHECK(purpose IN ('WALKIN','ARRIVAL','VISITOR')),
    target_id TEXT NOT NULL,
    subject_person_id TEXT,
    token_digest TEXT NOT NULL UNIQUE,
    max_uses INTEGER NOT NULL DEFAULT 1,
    uses INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_camp_event (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    min_age INTEGER NOT NULL,
    max_age INTEGER NOT NULL,
    capacity INTEGER NOT NULL,
    registered INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS h_camp_reg (
    id TEXT PRIMARY KEY,
    camp_id TEXT NOT NULL REFERENCES h_camp_event(id),
    subject_person_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(camp_id, subject_person_id)
  )`,

  // Phase D: Diagnostics
  `CREATE TABLE IF NOT EXISTS order_record (
    id TEXT PRIMARY KEY,
    accession_id TEXT NOT NULL UNIQUE,
    subject_person_id TEXT NOT NULL,
    ordered_by TEXT NOT NULL,
    order_type TEXT NOT NULL CHECK(order_type IN ('LAB','IMAGING','ADDON')),
    test_code TEXT NOT NULL,
    status TEXT NOT NULL,
    prep_sheet_id TEXT,
    critical_flag INTEGER NOT NULL DEFAULT 0,
    prep_issue TEXT,
    trend_note TEXT,
    recall_date TEXT,
    addon_approved INTEGER NOT NULL DEFAULT 0,
    addon_paise INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS specimen_event (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES order_record(id),
    stage TEXT NOT NULL CHECK(stage IN ('COLLECTED','IN_TRANSIT','RECEIVED','REJECTED','REDRAW_ORDERED')),
    note TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS report_release (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL UNIQUE REFERENCES order_record(id),
    doc_id TEXT NOT NULL,
    released_by TEXT NOT NULL,
    released_at INTEGER NOT NULL,
    withdrawn_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS h_home_sample (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    subject_person_id TEXT NOT NULL,
    zone TEXT NOT NULL,
    window_label TEXT NOT NULL,
    collector_stage TEXT NOT NULL CHECK(collector_stage IN ('ASSIGNED','EN_ROUTE','ARRIVED','COLLECTED')),
    updated_at INTEGER NOT NULL
  )`,

  // Phase E: Pharmacy (synthetic non-drug SKUs only)
  `CREATE TABLE IF NOT EXISTS h_stock_item (
    sku TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    label TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'NON_DRUG_SUPPLY',
    qty_on_hand INTEGER NOT NULL DEFAULT 0,
    qty_reserved INTEGER NOT NULL DEFAULT 0,
    low_threshold INTEGER NOT NULL DEFAULT 5,
    cold_chain_ref TEXT,
    unit_paise INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(sku, branch_id)
  )`,
  `CREATE TABLE IF NOT EXISTS stock_event (
    id TEXT PRIMARY KEY,
    sku TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    delta INTEGER NOT NULL,
    reason TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fulfillment (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    sku TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('PICKUP','DELIVERY')),
    qty INTEGER NOT NULL,
    status TEXT NOT NULL,
    courier_stage TEXT,
    otp_digest TEXT,
    otp_used_at INTEGER,
    batch_code TEXT,
    warranty_until TEXT,
    supply_end_date TEXT,
    created_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS approval (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('SUBSTITUTION','REFILL','ADDON','DISCHARGE_MEDS')),
    target_id TEXT NOT NULL,
    subject_person_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING','APPROVED','REJECTED')),
    requested_item TEXT,
    approved_by TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS plan_item (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    reminder_code TEXT NOT NULL,
    schedule_label TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_adherence (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    plan_item_id TEXT NOT NULL,
    response TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,

  // Phase F: Finance (immutable mock ledger in integer paise)
  `CREATE TABLE IF NOT EXISTS estimate (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    lines_json TEXT NOT NULL,
    total_paise INTEGER NOT NULL,
    deposit_paise INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('DRAFT','SIGNED')),
    signed_version INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ledger_entry (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    entry_type TEXT NOT NULL CHECK(entry_type IN ('CHARGE','PAYMENT','REFUND','REVERSAL','DEPOSIT','ADJUSTMENT')),
    amount_paise INTEGER NOT NULL,
    ref TEXT NOT NULL,
    reverses_id TEXT,
    bank_ref TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_payment_intent (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    estimate_id TEXT,
    method TEXT NOT NULL CHECK(method IN ('UPI','CARD','WALLET','NETBANKING')),
    amount_paise INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('CREATED','FAILED','SETTLED')),
    attempts INTEGER NOT NULL DEFAULT 0,
    receipt_doc_id TEXT,
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS claim (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    panel_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING','QUERY','APPROVED','DENIED')),
    requested_paise INTEGER NOT NULL,
    approved_paise INTEGER NOT NULL DEFAULT 0,
    copay_paise INTEGER NOT NULL DEFAULT 0,
    uncovered_paise INTEGER NOT NULL DEFAULT 0,
    missing_docs_json TEXT NOT NULL DEFAULT '[]',
    submitted_docs_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS dispute (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    ledger_entry_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('OPEN','RESOLVED')),
    resolution TEXT,
    created_at INTEGER NOT NULL
  )`,

  // Phase G: Inpatient, Beds, Milestones, Discharge, Recalls
  `CREATE TABLE IF NOT EXISTS bed (
    id TEXT PRIMARY KEY,
    branch_id TEXT NOT NULL,
    ward TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'BED' CHECK(kind IN ('BED','OT','CATH_LAB')),
    status TEXT NOT NULL CHECK(status IN ('READY','OCCUPIED','CLEANING','UNAVAILABLE')),
    occupant_stay_id TEXT,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS stay (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    bed_id TEXT REFERENCES bed(id),
    status TEXT NOT NULL CHECK(status IN ('HOLD','ADMITTED','DISCHARGED','CANCELLED')),
    readiness_json TEXT NOT NULL DEFAULT '{}',
    preop_npo_confirmed INTEGER NOT NULL DEFAULT 0,
    preop_skin_confirmed INTEGER NOT NULL DEFAULT 0,
    dietary_pref TEXT,
    allergen_flags TEXT,
    allergen_conflict INTEGER NOT NULL DEFAULT 0,
    bed_hold_expires_at INTEGER,
    med_reconciled_by TEXT,
    care_brief_released INTEGER NOT NULL DEFAULT 0,
    discharge_bundle_doc_ids TEXT,
    admitted_at INTEGER,
    discharged_at INTEGER,
    created_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uniq_bed_occupant
    ON stay(bed_id)
    WHERE bed_id IS NOT NULL AND status = 'ADMITTED'`,
  `CREATE TABLE IF NOT EXISTS milestone (
    id TEXT PRIMARY KEY,
    stay_id TEXT NOT NULL REFERENCES stay(id),
    stage TEXT NOT NULL CHECK(stage IN ('PRE_OP','SURGERY_START','SURGERY_COMPLETE','RECOVERY_ROOM','ROUND_NOTE')),
    attendant_summary TEXT NOT NULL,
    clinical_note TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS visitor_grant (
    id TEXT PRIMARY KEY,
    stay_id TEXT NOT NULL REFERENCES stay(id),
    visitor_label TEXT NOT NULL,
    token_digest TEXT NOT NULL UNIQUE,
    valid_from INTEGER NOT NULL,
    valid_until INTEGER NOT NULL,
    used_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS discharge (
    id TEXT PRIMARY KEY,
    stay_id TEXT NOT NULL UNIQUE REFERENCES stay(id),
    approved_by TEXT NOT NULL,
    summary_doc_id TEXT NOT NULL,
    bill_doc_id TEXT NOT NULL,
    claim_doc_id TEXT NOT NULL,
    followup_visit_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_recall (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('IMMUNIZATION','CHRONIC_LOG','SCREENING','POSTOP_24H','POSTOP_72H')),
    label TEXT NOT NULL,
    due_date TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    completed_at INTEGER,
    suppressed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,

  // Phase H: Operations, Roster, Outages, Escalations, Surveys, Analytics, Audit
  `CREATE TABLE IF NOT EXISTS roster (
    id TEXT PRIMARY KEY,
    department TEXT NOT NULL,
    primary_staff TEXT NOT NULL,
    backup_staff TEXT NOT NULL,
    supervisor_staff TEXT NOT NULL,
    active_shift INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS outage (
    id TEXT PRIMARY KEY,
    equipment_id TEXT NOT NULL,
    branch_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    alternate_resource_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS escalation (
    id TEXT PRIMARY KEY,
    department TEXT NOT NULL,
    kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    note TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 2,
    state TEXT NOT NULL CHECK(state IN ('OPEN','ACKED','BREACHED','CLOSED')),
    due_at INTEGER NOT NULL,
    acked_by TEXT,
    breach_alerted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE(department, kind, subject_id)
  )`,
  `CREATE TABLE IF NOT EXISTS survey (
    id TEXT PRIMARY KEY,
    visit_id TEXT NOT NULL UNIQUE,
    subject_person_id TEXT NOT NULL,
    score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5),
    comment TEXT NOT NULL DEFAULT '',
    recovery_escalation_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_referral (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    specialty_id TEXT NOT NULL,
    referrer_label TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('RECEIVED','IN_REVIEW','SCHEDULED','CLOSED')),
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_feedback (
    id TEXT PRIMARY KEY,
    stay_id TEXT NOT NULL UNIQUE,
    subject_person_id TEXT NOT NULL,
    rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
    issue_requested INTEGER NOT NULL DEFAULT 0,
    escalation_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_adverse_event (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    severity TEXT NOT NULL CHECK(severity IN ('LOW','HIGH','EMERGENCY')),
    fixture_code TEXT NOT NULL,
    escalation_id TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_previsit_form (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    visit_id TEXT,
    option_ids_json TEXT NOT NULL,
    routed_to_nurse INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_accessibility (
    id TEXT PRIMARY KEY,
    subject_person_id TEXT NOT NULL,
    visit_id TEXT,
    kind TEXT NOT NULL CHECK(kind IN ('WHEELCHAIR','INTERPRETER','LIFT')),
    status TEXT NOT NULL CHECK(status IN ('OPEN','ASSIGNED','DONE')),
    arrival_due_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_merge_flag (
    id TEXT PRIMARY KEY,
    person_a_id TEXT NOT NULL,
    person_b_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING_SUPERVISOR','MERGED','DISMISSED')),
    reviewed_by TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_template_status (
    template_id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    quality TEXT NOT NULL CHECK(quality IN ('GREEN','YELLOW','RED','POOR','UNKNOWN')),
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_dead_letter (
    id TEXT PRIMARY KEY,
    source_key TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL CHECK(state IN ('RETRY','DEAD_LETTER','RESOLVED')),
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_audit_log (
    id TEXT PRIMARY KEY,
    actor_role TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    purpose TEXT NOT NULL,
    outcome TEXT NOT NULL,
    ref TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS h_idempotency (
    scope TEXT NOT NULL,
    request_id TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(scope, request_id)
  )`
];

/**
 * Idempotently seed synthetic Sahyog Hospital fixtures for Modules A-H.
 */
export function seedHospitalFixtures(sql, now = Date.parse("2026-12-22T04:00:00Z")) {
  // Phase A: 2 branches, 3 specialties, 6 clinicians (2 languages each, 1 absent), holiday, fee revisions, panels
  sql.exec(
    `INSERT OR IGNORE INTO branch VALUES
      ('BR-MAIN', 'Sahyog Community Hospital (Main)', '12 Example Avenue, Demo Nagar, Hyderabad', 'Gate A (Step-free)', 'Gate B (Visitor Parking)', '17.4001', '78.4801', '{"mon_sat":"08:00-20:00","sun":"CLOSED"}', '112'),
      ('BR-WEST', 'Sahyog Demo Annex (West)', '88 Sample Parkway, West Demo, Hyderabad', 'Gate W1 (Ramp)', 'Gate W2 (Basement)', '17.4412', '78.3812', '{"mon_sat":"09:00-18:00","sun":"CLOSED"}', '112')`
  );
  sql.exec(
    `INSERT OR IGNORE INTO specialty VALUES
      ('GEN', 'General Medicine', 'Routine adult outpatient consultations'),
      ('CARD', 'Cardiology', 'Heart and blood-pressure specialty review'),
      ('PED', 'Pediatrics', 'Child and adolescent outpatient care')`
  );
  sql.exec(
    `INSERT OR IGNORE INTO clinician VALUES
      ('DR-MEERA', 'Dr. Meera Nair', 'MBBS, MD (Gen Med)', 'GEN', 'BR-MAIN', '["en","hi"]', '["IN_PERSON","TELECONSULT"]', 'F', 0, 'Fictional General Physician at Main branch.'),
      ('DR-ARJUN', 'Dr. Arjun Reddy', 'MBBS, MD (Gen Med)', 'GEN', 'BR-WEST', '["en","te"]', '["IN_PERSON","HOME_VISIT"]', 'M', 0, 'Fictional Family Physician supporting home visits.'),
      ('DR-KAVYA', 'Dr. Kavya Rao', 'MBBS, DM (Cardiology)', 'CARD', 'BR-MAIN', '["en","te"]', '["IN_PERSON","TELECONSULT"]', 'F', 0, 'Fictional Cardiologist at Main branch.'),
      ('DR-ROHIT', 'Dr. Rohit Sharma', 'MBBS, DNB (Cardiology)', 'CARD', 'BR-WEST', '["en","hi"]', '["IN_PERSON"]', 'M', 1, 'Fictional Cardiologist (currently marked absent).'),
      ('DR-ANANYA', 'Dr. Ananya Sen', 'MBBS, MD (Pediatrics)', 'PED', 'BR-MAIN', '["en","hi"]', '["IN_PERSON","TELECONSULT"]', 'F', 0, 'Fictional Pediatrician at Main branch.'),
      ('DR-VIKRAM', 'Dr. Vikram Das', 'MBBS, DCH (Pediatrics)', 'PED', 'BR-WEST', '["en","te"]', '["IN_PERSON","HOME_VISIT"]', 'M', 0, 'Fictional Pediatrician covering West Annex.')`
  );
  // Seed shifts including an intentional conflict check pair for DR-MEERA
  sql.exec(
    `INSERT OR IGNORE INTO shift VALUES
      ('SH-1', 'DR-MEERA', 'BR-MAIN', '2026-12-23', 540, 780, 'IN_PERSON', 'ACTIVE'),
      ('SH-2', 'DR-MEERA', 'BR-WEST', '2026-12-23', 720, 840, 'TELECONSULT', 'CONFLICT'),
      ('SH-3', 'DR-KAVYA', 'BR-MAIN', '2026-12-23', 540, 780, 'IN_PERSON', 'ACTIVE'),
      ('SH-4', 'DR-ANANYA', 'BR-MAIN', '2026-12-23', 600, 840, 'IN_PERSON', 'ACTIVE'),
      ('SH-5', 'DR-ARJUN', 'BR-WEST', '2026-12-23', 540, 780, 'HOME_VISIT', 'ACTIVE'),
      ('SH-6', 'DR-VIKRAM', 'BR-WEST', '2026-12-23', 540, 780, 'IN_PERSON', 'ACTIVE')`
  );
  sql.exec(
    `INSERT OR IGNORE INTO fee_revision VALUES
      ('FR-GEN-1', 'CONSULT_GEN', 'BR-MAIN', 'IN_PERSON', 1, 50000, 10000, 0, 'Outpatient consultation (fictional tariff)', '2026-01-01', '2028-12-31'),
      ('FR-GEN-T', 'CONSULT_GEN', 'BR-MAIN', 'TELECONSULT', 1, 40000, 10000, 0, 'Video consultation (fictional tariff)', '2026-01-01', '2028-12-31'),
      ('FR-CARD-1', 'CONSULT_CARD', 'BR-MAIN', 'IN_PERSON', 2, 90000, 20000, 0, 'Cardiology consult + admin check', '2026-06-01', '2028-12-31'),
      ('FR-HOME-1', 'CONSULT_HOME', 'BR-WEST', 'HOME_VISIT', 1, 120000, 30000, 0, 'Home visit + travel buffer', '2026-01-01', '2028-12-31'),
      ('FR-LAB-1', 'LAB_PANEL', 'BR-MAIN', 'LAB', 1, 60000, 0, 10800, 'Synthetic lab panel + mock GST', '2026-01-01', '2028-12-31'),
      ('FR-IMG-1', 'IMG_SCAN', 'BR-MAIN', 'IMAGING', 1, 250000, 50000, 45000, 'Synthetic imaging study + mock GST', '2026-01-01', '2028-12-31'),
      ('FR-PKG-1', 'ANNUAL_PKG', 'BR-MAIN', 'IN_PERSON', 1, 350000, 50000, 0, 'Annual wellness check fixture', '2026-01-01', '2028-12-31')`
  );
  sql.exec(
    `INSERT OR IGNORE INTO panel VALUES
      ('PNL-ACME', 'Acme Demo Corp TPA', 'CORPORATE', '{"copayPct":10,"coveredServices":["CONSULT_GEN","LAB_PANEL"],"employer":"ACME-DEMO"}'),
      ('PNL-CARE', 'SampleCare Mock Insurance', 'INSURANCE', '{"copayPct":20,"coveredServices":["CONSULT_GEN","CONSULT_CARD","IMG_SCAN"],"employer":"ANY"}'),
      ('PNL-STAR', 'DemoShield TPA', 'TPA', '{"copayPct":15,"coveredServices":["ANNUAL_PKG","LAB_PANEL"],"employer":"SHIELD-DEMO"}')`
  );
  sql.exec(
    `INSERT OR IGNORE INTO holiday VALUES
      ('HOL-1', 'BR-MAIN', '2026-12-25', 'Demo Public Holiday (Routine OPD Closed)', 1),
      ('HOL-2', 'BR-WEST', '2026-12-25', 'Demo Public Holiday (Routine OPD Closed)', 1)`
  );

  // Phase B: 2 independent adults, 1 dependent minor, 1 guardian, 1 expiring delegate
  sql.exec(
    `INSERT OR IGNORE INTO person VALUES
      ('PER-A1', NULL, 'MRN-DEMO-101', 'Riya Mehta (Demo Adult 1)', 'ADULT', 0, 1994, 'en', 'morning', 'F', 0, ?, 1),
      ('PER-A2', NULL, 'MRN-DEMO-202', 'Kabir Rao (Demo Adult 2)', 'ADULT', 0, 1990, 'en', 'afternoon', NULL, 0, ?, 1),
      ('PER-DEP1', NULL, 'MRN-DEMO-303', 'Aarav Mehta (Demo Dependent)', 'DEPENDENT', 1, 2018, 'en', 'morning', 'F', 0, ?, 1),
      ('PER-GRD1', NULL, 'MRN-DEMO-404', 'Neha Mehta (Demo Guardian)', 'GUARDIAN', 0, 1988, 'hi', 'morning', NULL, 0, ?, 1),
      ('PER-DEL1', NULL, 'MRN-DEMO-505', 'Suresh Iyer (Demo Delegate)', 'DELEGATE', 0, 1985, 'te', 'afternoon', NULL, 0, ?, 1)`,
    now, now, now, now, now
  );
  sql.exec(
    `INSERT OR IGNORE INTO delegation VALUES
      ('DEL-GRD-1', 'PER-GRD1', 'PER-DEP1', 'GUARDIAN', 'READ,SCHEDULE,CONSENT', ?, NULL, ?),
      ('DEL-A1-DEP', 'PER-A1', 'PER-DEP1', 'PARENT', 'READ,SCHEDULE', ?, NULL, ?),
      ('DEL-EXP-1', 'PER-DEL1', 'PER-A1', 'CAREGIVER', 'READ', ?, NULL, ?)`,
    now + 365 * 86400000, now,
    now + 365 * 86400000, now,
    now + 7 * 86400000, now
  );

  // Phase C resources & camp event
  sql.exec(
    `INSERT OR IGNORE INTO h_resource VALUES
      ('HR-R1', 'BR-MAIN', 'ROOM', 'OPD Room 1', 'READY', 1),
      ('HR-R2', 'BR-MAIN', 'ROOM', 'OPD Room 2', 'READY', 1),
      ('HR-V1', 'BR-MAIN', 'VIRTUAL', 'Teleconsult Room V1', 'READY', 1),
      ('HR-H1', 'BR-WEST', 'HOME_TEAM', 'Home Visit Van 1', 'READY', 1),
      ('HR-L1', 'BR-MAIN', 'LAB', 'Collection Desk 1', 'READY', 1),
      ('HR-I1', 'BR-MAIN', 'IMAGING', 'MRI Scanner Demo 1', 'READY', 1),
      ('HR-I2', 'BR-WEST', 'IMAGING', 'CT Scanner Demo 2', 'READY', 1),
      ('HR-T1', 'BR-MAIN', 'THERAPY', 'Therapy Bay 1', 'READY', 1)`
  );
  sql.exec(
    `INSERT OR IGNORE INTO h_camp_event VALUES
      ('CAMP-VAC-1', 'Demo Seasonal Wellness Camp', 'BR-MAIN', 18, 65, 2, 0)`
  );

  // Phase E non-drug synthetic SKUs
  sql.exec(
    `INSERT OR IGNORE INTO h_stock_item VALUES
      ('SKU-MASK-BOX', 'BR-MAIN', 'Demo Surgical Mask Box (50ct)', 'NON_DRUG_SUPPLY', 10, 0, 5, 'STORE-ROOM-TEMP', 25000),
      ('SKU-THERMO', 'BR-MAIN', 'Demo Digital Thermometer', 'NON_DRUG_SUPPLY', 0, 0, 3, 'STORE-ROOM-TEMP', 45000),
      ('SKU-THERMO', 'BR-WEST', 'Demo Digital Thermometer', 'NON_DRUG_SUPPLY', 8, 0, 3, 'STORE-ROOM-TEMP', 45000),
      ('SKU-BANDAGE', 'BR-MAIN', 'Demo Sterile Gauze Pack', 'NON_DRUG_SUPPLY', 20, 0, 5, 'COLD-CHAIN-REF-2C-8C', 15000)`
  );

  // Phase G beds & OT/cath-lab
  sql.exec(
    `INSERT OR IGNORE INTO bed VALUES
      ('BED-101', 'BR-MAIN', 'Ward-A', 'BED', 'READY', NULL, 1),
      ('BED-102', 'BR-MAIN', 'Ward-A', 'BED', 'CLEANING', NULL, 1),
      ('BED-103', 'BR-MAIN', 'Ward-A', 'BED', 'READY', NULL, 1),
      ('OT-1', 'BR-MAIN', 'Surgery', 'OT', 'READY', NULL, 1),
      ('CATH-1', 'BR-MAIN', 'Cardiac', 'CATH_LAB', 'UNAVAILABLE', NULL, 1)`
  );

  // Phase H roster & template status
  sql.exec(
    `INSERT OR IGNORE INTO roster VALUES
      ('ROS-RECEP', 'RECEPTION', 'Staff-R1 (Mock)', 'Staff-R2 (Mock)', 'Sup-Lead (Mock)', 1),
      ('ROS-NURSE', 'NURSING', 'Nurse-N1 (Mock)', 'Nurse-N2 (Mock)', 'Sup-Lead (Mock)', 1),
      ('ROS-PHARM', 'PHARMACY', 'Pharm-P1 (Mock)', 'Pharm-P2 (Mock)', 'Sup-Lead (Mock)', 1),
      ('ROS-REV', 'REVENUE', 'Rev-F1 (Mock)', 'Rev-F2 (Mock)', 'Sup-Lead (Mock)', 1),
      ('ROS-CLIN', 'CLINICAL', 'Dr-OnCall-1 (Mock)', 'Dr-OnCall-2 (Mock)', 'Sup-Lead (Mock)', 1)`
  );
  sql.exec(
    `INSERT OR IGNORE INTO h_template_status VALUES
      ('sahyog_demo_reminder', 'UTILITY', 'GREEN', ?),
      ('sahyog_poor_tpl', 'UTILITY', 'POOR', ?),
      ('sahyog_unknown_tpl', 'UTILITY', 'UNKNOWN', ?)`,
    now, now, now
  );
}
