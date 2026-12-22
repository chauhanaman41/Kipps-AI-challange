import {
  CLINIC_MIGRATION_3_STATEMENTS,
  CLINIC_MIGRATION_4_STATEMENTS,
  seedHospitalFixtures
} from "./hospital/schema.mjs";

export const CLINIC_SCHEMA_V1 = "1";
export const CLINIC_SCHEMA_V2 = "2";
export const CLINIC_SCHEMA_V3 = "3";
export const CLINIC_SCHEMA_VERSION = "4";

export const CLINIC_MIGRATION_1_STATEMENTS = [
  `CREATE TABLE clinic_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE resource (
    id TEXT PRIMARY KEY,
    service TEXT NOT NULL UNIQUE,
    duration_min INTEGER NOT NULL CHECK(duration_min > 0),
    hours_json TEXT NOT NULL
  )`,
  `CREATE TABLE block (
    id TEXT PRIMARY KEY,
    resource TEXT NOT NULL REFERENCES resource(id),
    start_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL CHECK(end_at > start_at),
    reason TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
  )`,
  `CREATE INDEX block_res_time ON block(resource, active, start_at, end_at)`,
  `CREATE TABLE tester (
    alias TEXT PRIMARY KEY,
    preferred_lang TEXT NOT NULL DEFAULT 'en' CHECK(preferred_lang IN ('en','hi','te'))
  )`,
  `CREATE TABLE session (
    id TEXT PRIMARY KEY,
    alias TEXT NOT NULL REFERENCES tester(alias),
    pass_digest TEXT NOT NULL UNIQUE,
    expires INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
    created INTEGER NOT NULL
  )`,
  `CREATE INDEX session_alias ON session(alias, revoked, expires)`,
  `CREATE TABLE enquiry (
    id TEXT PRIMARY KEY,
    alias TEXT REFERENCES tester(alias),
    service TEXT NOT NULL CHECK(service IN ('CONSULT','TEST','UNKNOWN')),
    request_code TEXT,
    preferred_date TEXT,
    preferred_period TEXT CHECK(preferred_period IS NULL OR preferred_period IN ('morning','afternoon','any')),
    source TEXT NOT NULL CHECK(source IN ('DESK','SIM','WA')),
    status TEXT NOT NULL CHECK(status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED','FOLLOW_UP','COMPLETE','WITHDRAWN')),
    owner TEXT NOT NULL CHECK(owner IN ('AI','HUMAN')),
    assignee TEXT,
    manual_verified_at INTEGER,
    parent_enquiry_id TEXT REFERENCES enquiry(id),
    recall_id TEXT,
    linked_enquiry_id TEXT REFERENCES enquiry(id),
    waitlisted_at INTEGER,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE UNIQUE INDEX uniq_active_enquiry
    ON enquiry(alias, service)
    WHERE alias IS NOT NULL AND service != 'UNKNOWN' AND status IN ('OPEN','NEEDS_REVIEW','WAITLISTED','SCHEDULED')`,
  `CREATE INDEX enquiry_status_idx ON enquiry(status, owner, updated)`,
  `CREATE TABLE offer (
    id TEXT PRIMARY KEY,
    enquiry_id TEXT NOT NULL REFERENCES enquiry(id),
    session_id TEXT,
    service TEXT NOT NULL,
    resource TEXT NOT NULL REFERENCES resource(id),
    slots_json TEXT NOT NULL,
    expires INTEGER NOT NULL,
    created INTEGER NOT NULL
  )`,
  `CREATE TABLE challenge (
    id TEXT PRIMARY KEY,
    action TEXT NOT NULL CHECK(action IN ('BOOK','MOVE','CANCEL')),
    target_id TEXT NOT NULL,
    enquiry_id TEXT NOT NULL REFERENCES enquiry(id),
    expected_version INTEGER NOT NULL,
    session_id TEXT,
    code_digest TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    expires INTEGER NOT NULL,
    used_at INTEGER
  )`,
  `CREATE TABLE visit (
    id TEXT PRIMARY KEY,
    enquiry_id TEXT NOT NULL REFERENCES enquiry(id),
    resource TEXT NOT NULL REFERENCES resource(id),
    start_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL CHECK(end_at > start_at),
    status TEXT NOT NULL CHECK(status IN ('HELD','BOOKED','CHECKED_IN','COMPLETED','EXPIRED','CANCELLED','MOVED','NO_SHOW')),
    hold_expires INTEGER,
    prep_version INTEGER NOT NULL DEFAULT 1,
    replaces_visit_id TEXT REFERENCES visit(id),
    checked_in_at INTEGER,
    completed_at INTEGER,
    cancelled_at INTEGER,
    no_show_at INTEGER,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE UNIQUE INDEX uniq_visit_slot
    ON visit(resource, start_at)
    WHERE status IN ('HELD','BOOKED','CHECKED_IN')`,
  `CREATE UNIQUE INDEX uniq_visit_enquiry
    ON visit(enquiry_id)
    WHERE status IN ('BOOKED','CHECKED_IN')`,
  `CREATE INDEX visit_start_idx ON visit(start_at, status)`,
  `CREATE TABLE permission (
    alias TEXT NOT NULL REFERENCES tester(alias),
    channel TEXT NOT NULL CHECK(channel IN ('WA','DESK','SIM')),
    purpose TEXT NOT NULL CHECK(purpose IN ('REMINDER','REBOOK','REPORT','RETEST')),
    granted INTEGER NOT NULL DEFAULT 0 CHECK(granted IN (0,1)),
    grant_time INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    revoked_at INTEGER,
    source TEXT NOT NULL,
    PRIMARY KEY(alias, channel, purpose)
  )`,
  `CREATE TABLE result_event (
    id TEXT PRIMARY KEY,
    visit_id TEXT NOT NULL UNIQUE REFERENCES visit(id),
    staff_id TEXT NOT NULL,
    verified_ref TEXT NOT NULL,
    ready_at INTEGER NOT NULL,
    withdrawn_at INTEGER,
    withdraw_reason TEXT,
    created INTEGER NOT NULL
  )`,
  `CREATE TABLE recall (
    id TEXT PRIMARY KEY,
    visit_id TEXT NOT NULL REFERENCES visit(id),
    enquiry_id TEXT NOT NULL REFERENCES enquiry(id),
    staff_id TEXT NOT NULL,
    approval_ref TEXT NOT NULL,
    due_date TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    linked_enquiry_id TEXT REFERENCES enquiry(id),
    revoked_at INTEGER,
    revoke_reason TEXT,
    created INTEGER NOT NULL
  )`,
  `CREATE TABLE task (
    id TEXT PRIMARY KEY,
    visit_id TEXT REFERENCES visit(id),
    enquiry_id TEXT REFERENCES enquiry(id),
    alias TEXT REFERENCES tester(alias),
    kind TEXT NOT NULL CHECK(kind IN ('DAY_BEFORE','NO_SHOW_REBOOK','REPORT_READY','RETEST','UNBOOKED_REVIEW','WAITLIST_OFFER','ATTENDANCE_REVIEW','REPORT_WITHDRAWAL_REVIEW')),
    milestone TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    expires_at INTEGER,
    state TEXT NOT NULL CHECK(state IN ('SCHEDULED','DUE','CLAIMED','DONE','HELD','EXPIRED','SUPERSEDED','REVIEW')),
    reason TEXT NOT NULL DEFAULT '',
    draft TEXT NOT NULL DEFAULT '',
    assigned_operator TEXT,
    claimed_at INTEGER,
    disposition TEXT,
    replacement_visit_id TEXT REFERENCES visit(id),
    updated_at INTEGER NOT NULL,
    UNIQUE(visit_id, kind, milestone)
  )`,
  `CREATE INDEX task_state_due ON task(state, due_at)`,
  `CREATE TABLE receipt (
    scope_key TEXT NOT NULL,
    request_id TEXT NOT NULL,
    input_digest TEXT NOT NULL,
    outcome_ref TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(scope_key, request_id)
  )`,
  `CREATE INDEX receipt_dedupe_idx ON receipt(scope_key, input_digest, created_at)`,
  `CREATE TABLE audit (
    seq INTEGER PRIMARY KEY,
    actor TEXT NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    event TEXT NOT NULL,
    old_state TEXT,
    new_state TEXT,
    detail_json TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL,
    UNIQUE(actor, session_id, request_id)
  )`,
  `INSERT INTO clinic_meta VALUES ('schema', '1')`,
  `INSERT INTO clinic_meta VALUES ('mode', 'PAUSED')`
];

export const CLINIC_MIGRATION_2_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS clinic_profile (
    id TEXT PRIMARY KEY,
    tenant TEXT NOT NULL,
    number_id TEXT NOT NULL,
    sender_digest TEXT,
    key_version INTEGER NOT NULL DEFAULT 1,
    alias TEXT NOT NULL UNIQUE REFERENCES tester(alias),
    display_alias TEXT NOT NULL,
    lang TEXT NOT NULL DEFAULT 'en' CHECK(lang IN ('en','hi','te')),
    period TEXT CHECK(period IS NULL OR period IN ('morning','afternoon','any')),
    memory_consent INTEGER NOT NULL DEFAULT 0 CHECK(memory_consent IN (0,1)),
    locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1)),
    muted INTEGER NOT NULL DEFAULT 0 CHECK(muted IN (0,1)),
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uniq_clinic_profile_sender
    ON clinic_profile(tenant, number_id, sender_digest)
    WHERE sender_digest IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS clinic_thread (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL UNIQUE REFERENCES clinic_profile(id),
    enquiry_id TEXT REFERENCES enquiry(id),
    active_visit_id TEXT REFERENCES visit(id),
    verified_session_id TEXT,
    pending_question TEXT NOT NULL DEFAULT '',
    preferred_date TEXT,
    period TEXT CHECK(period IS NULL OR period IN ('morning','afternoon','any')),
    last_offer_id TEXT,
    state_version INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS clinic_turn (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES clinic_profile(id),
    thread_id TEXT NOT NULL REFERENCES clinic_thread(id),
    event_time INTEGER NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('USER','ASSISTANT')),
    intent TEXT NOT NULL DEFAULT 'unknown',
    safe_summary TEXT NOT NULL,
    action TEXT NOT NULL DEFAULT '',
    result_ref TEXT,
    expires_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS clinic_turn_hist_idx
    ON clinic_turn(profile_id, event_time, id)`,
  `CREATE TABLE IF NOT EXISTS clinic_work (
    id TEXT PRIMARY KEY,
    profile_id TEXT REFERENCES clinic_profile(id),
    enquiry_id TEXT REFERENCES enquiry(id),
    visit_id TEXT REFERENCES visit(id),
    category TEXT NOT NULL CHECK(category IN ('URGENT_REVIEW','CLINICAL_REVIEW','CONTACT_REQUEST','IDENTITY_REVIEW','BOOKING_REVIEW','GENERAL_REQUEST')),
    safe_note TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 3,
    due_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('OPEN','IN_PROGRESS','DONE','REOPENED')),
    assignee TEXT,
    outcome TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    dedupe_key TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uniq_clinic_work_open
    ON clinic_work(dedupe_key)
    WHERE state IN ('OPEN','IN_PROGRESS')`,
  `CREATE TABLE IF NOT EXISTS clinic_inbound (
    tenant TEXT NOT NULL,
    number_id TEXT NOT NULL,
    message_digest TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    profile_id TEXT,
    receipt_ref TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY(tenant, number_id, message_digest)
  )`,
  `CREATE INDEX IF NOT EXISTS clinic_inbound_exp_idx ON clinic_inbound(expires_at)`,
  `CREATE TABLE IF NOT EXISTS clinic_metric (
    bucket_min INTEGER NOT NULL,
    metric TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(bucket_min, metric, label)
  )`,
  `CREATE TABLE IF NOT EXISTS clinic_trace (
    trace_id TEXT PRIMARY KEY,
    minute_bucket INTEGER NOT NULL,
    stage TEXT NOT NULL,
    reason TEXT NOT NULL,
    latency_bucket TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS clinic_trace_at_idx ON clinic_trace(at)`
];

/**
 * Seed Sahyog Demo Clinic resources and synthetic tester aliases A-E once.
 * Never touches Northstar tables.
 * @param {(sql: string, ...args: unknown[]) => unknown} run
 * @param {number} t
 */
export function seedClinic(run, t) {
  for (const alias of "ABCDE") {
    run("INSERT OR IGNORE INTO tester (alias, preferred_lang) VALUES (?, 'en')", alias);
  }
  const room1Hours = JSON.stringify([
    { startMin: 9 * 60, endMin: 13 * 60 },
    { startMin: 14 * 60, endMin: 17 * 60 }
  ]);
  const lab1Hours = JSON.stringify([
    { startMin: 8 * 60, endMin: 12 * 60 }
  ]);
  run("INSERT OR IGNORE INTO resource (id, service, duration_min, hours_json) VALUES ('ROOM1', 'CONSULT', 30, ?)", room1Hours);
  run("INSERT OR IGNORE INTO resource (id, service, duration_min, hours_json) VALUES ('LAB1', 'TEST', 15, ?)", lab1Hours);
  run("INSERT OR IGNORE INTO clinic_meta VALUES ('clinic_seeded', ?)", String(t));
}

function randomHex24() {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out.toUpperCase();
}

/**
 * Allocate a fresh P-prefixed 24-hex tester alias for a verified profile without recycling A-E.
 */
export function allocateProfileAlias(sql, preferredLang = "en") {
  const alias = `P${randomHex24()}`;
  sql.exec("INSERT INTO tester (alias, preferred_lang) VALUES (?, ?)", alias, preferredLang);
  return alias;
}

/**
 * Initialize clinic schema atomically at v4 or migrate cleanly v1 -> v2 -> v3 -> v4 preserving all data.
 * Sets version last per step; refuses unknown schema versions and downgrades.
 */
export function ensureClinicInitialized(sql, now, { targetVersion = CLINIC_SCHEMA_VERSION } = {}) {
  const existing = sql
    .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='clinic_meta'")
    .toArray();
  if (existing.length === 0) {
    for (const stmt of CLINIC_MIGRATION_1_STATEMENTS) {
      sql.exec(stmt);
    }
  }
  const supported = new Set([CLINIC_SCHEMA_V1, CLINIC_SCHEMA_V2, CLINIC_SCHEMA_V3, CLINIC_SCHEMA_VERSION]);
  let schemaVer = (sql.exec("SELECT value FROM clinic_meta WHERE key = 'schema'").toArray()[0] ?? null)?.value || "";

  if (!supported.has(schemaVer)) {
    throw new Error(`Unsupported clinic schema version: ${schemaVer}`);
  }
  if (!supported.has(targetVersion)) {
    throw new Error(`Unsupported target clinic schema version: ${targetVersion}`);
  }

  const seeded = sql.exec("SELECT value FROM clinic_meta WHERE key = 'clinic_seeded'").toArray();
  if (seeded.length === 0) {
    seedClinic((q, ...args) => sql.exec(q, ...args), now);
  }
  sql.exec("INSERT OR IGNORE INTO clinic_meta VALUES ('mode', 'PAUSED')");

  const curNum = Number(schemaVer);
  const tgtNum = Number(targetVersion);
  if (curNum > tgtNum) {
    throw new Error(`Cannot downgrade clinic schema version ${schemaVer} to ${targetVersion}`);
  }

  if (curNum < 2 && tgtNum >= 2) {
    for (const stmt of CLINIC_MIGRATION_2_STATEMENTS) {
      sql.exec(stmt);
    }
    sql.exec("INSERT OR REPLACE INTO clinic_meta VALUES ('schema', ?)", CLINIC_SCHEMA_V2);
    schemaVer = CLINIC_SCHEMA_V2;
  }

  if (Number(schemaVer) < 3 && tgtNum >= 3) {
    for (const stmt of CLINIC_MIGRATION_3_STATEMENTS) {
      sql.exec(stmt);
    }
    sql.exec("INSERT OR REPLACE INTO clinic_meta VALUES ('schema', ?)", CLINIC_SCHEMA_V3);
    schemaVer = CLINIC_SCHEMA_V3;
  }

  if (Number(schemaVer) < 4 && tgtNum >= 4) {
    for (const stmt of CLINIC_MIGRATION_4_STATEMENTS) {
      sql.exec(stmt);
    }
    seedHospitalFixtures(sql, now);
    sql.exec("INSERT OR REPLACE INTO clinic_meta VALUES ('schema', ?)", CLINIC_SCHEMA_VERSION);
  }
}
