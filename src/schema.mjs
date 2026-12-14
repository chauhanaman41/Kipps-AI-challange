/**
 * Ordered SQL migration statements for ResolveIQ store initialization.
 */
export const MIGRATION_1_STATEMENTS = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE customers (id TEXT PRIMARY KEY, alias TEXT NOT NULL)`,
  `CREATE TABLE passes (
    digest TEXT PRIMARY KEY,
    customer TEXT NOT NULL REFERENCES customers(id),
    expires INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    customer TEXT NOT NULL REFERENCES customers(id),
    model TEXT NOT NULL,
    total INTEGER NOT NULL CHECK(total>0),
    status TEXT NOT NULL,
    scan INTEGER,
    eta INTEGER,
    delivered INTEGER,
    version INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE ledger (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id),
    kind TEXT NOT NULL CHECK(kind IN ('CHARGE','REFUND')),
    amount INTEGER NOT NULL CHECK(amount>0),
    status TEXT NOT NULL,
    effect_key TEXT UNIQUE
  )`,
  `CREATE INDEX ledger_order ON ledger(order_id)`,
  `CREATE TABLE returns (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
    status TEXT NOT NULL,
    effect_key TEXT NOT NULL UNIQUE
  )`,
  `CREATE TABLE incidents (
    id TEXT PRIMARY KEY,
    signature TEXT NOT NULL,
    opened INTEGER NOT NULL,
    restored INTEGER,
    reference TEXT
  )`,
  `CREATE UNIQUE INDEX one_incident ON incidents(signature) WHERE restored IS NULL`,
  `CREATE TABLE cases (
    id TEXT PRIMARY KEY,
    customer TEXT REFERENCES customers(id),
    order_id TEXT REFERENCES orders(id),
    related TEXT REFERENCES cases(id),
    intent TEXT NOT NULL,
    lang TEXT NOT NULL,
    issue TEXT NOT NULL,
    state TEXT NOT NULL,
    owner TEXT NOT NULL CHECK(owner IN ('AI','HUMAN')),
    queue TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    need TEXT,
    reasons TEXT NOT NULL DEFAULT '[]',
    proof TEXT,
    challenge TEXT,
    incident TEXT REFERENCES incidents(id),
    version INTEGER NOT NULL DEFAULT 1,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    due INTEGER,
    overdue INTEGER NOT NULL DEFAULT 0,
    escalated INTEGER,
    claimed INTEGER,
    first_reply INTEGER,
    closed INTEGER,
    reopen_count INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX case_due ON cases(due) WHERE due IS NOT NULL`,
  `CREATE INDEX case_owner ON cases(customer,order_id,intent,state)`,
  `CREATE TABLE events (
    seq INTEGER PRIMARY KEY,
    ticket TEXT NOT NULL REFERENCES cases(id),
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL,
    unique_key TEXT UNIQUE
  )`,
  `CREATE INDEX case_history ON events(ticket,seq)`,
  `CREATE TABLE effects (
    key TEXT PRIMARY KEY,
    ticket TEXT NOT NULL REFERENCES cases(id),
    action TEXT NOT NULL,
    result TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE TABLE receipts (
    key TEXT PRIMARY KEY,
    ticket TEXT REFERENCES cases(id),
    at INTEGER NOT NULL,
    version INTEGER,
    response TEXT NOT NULL
  )`,
  `CREATE INDEX receipt_time ON receipts(at)`,
  `CREATE TABLE reports (
    signature TEXT NOT NULL,
    customer TEXT NOT NULL REFERENCES customers(id),
    ticket TEXT NOT NULL REFERENCES cases(id),
    at INTEGER NOT NULL,
    PRIMARY KEY(signature,customer)
  )`,
  `CREATE INDEX recent_reports ON reports(signature,at)`,
  `CREATE TABLE alerts (
    key TEXT PRIMARY KEY,
    ticket TEXT NOT NULL REFERENCES cases(id),
    kind TEXT NOT NULL,
    draft TEXT NOT NULL,
    at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN'
  )`,
  `INSERT INTO meta VALUES ('schema','1')`
];

/**
 * Ordered SQL migration 2 statements for ResolveIQ upgrade tables.
 */
export const MIGRATION_2_STATEMENTS = [
  `CREATE TABLE journey (
    id TEXT PRIMARY KEY,
    ticket TEXT NOT NULL REFERENCES cases(id),
    channel TEXT NOT NULL,
    step TEXT NOT NULL,
    version INTEGER NOT NULL,
    pass_digest TEXT NOT NULL,
    expires INTEGER NOT NULL,
    data TEXT NOT NULL
  )`,
  `CREATE TABLE channel_link (
    digest TEXT PRIMARY KEY,
    ticket TEXT NOT NULL REFERENCES cases(id),
    customer TEXT NOT NULL REFERENCES customers(id),
    destination TEXT NOT NULL,
    expires INTEGER NOT NULL,
    used INTEGER
  )`,
  `CREATE TABLE evidence (
    id TEXT PRIMARY KEY,
    ticket TEXT NOT NULL REFERENCES cases(id),
    kind TEXT NOT NULL,
    origin TEXT NOT NULL,
    ref TEXT NOT NULL,
    review TEXT NOT NULL,
    created INTEGER NOT NULL,
    UNIQUE(ticket,origin,ref)
  )`,
  `CREATE TABLE appointments (
    id TEXT PRIMARY KEY,
    ticket TEXT NOT NULL REFERENCES cases(id),
    resource TEXT NOT NULL,
    starts INTEGER NOT NULL,
    state TEXT NOT NULL,
    expires INTEGER,
    external_ref TEXT
  )`,
  `CREATE UNIQUE INDEX one_slot ON appointments(resource,starts) WHERE state IN ('HELD','BOOKED')`,
  `CREATE TABLE permission (
    customer TEXT NOT NULL REFERENCES customers(id),
    channel TEXT NOT NULL,
    purpose TEXT NOT NULL,
    granted INTEGER NOT NULL CHECK(granted IN (0,1)),
    recorded INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    PRIMARY KEY(customer,channel,purpose)
  )`,
  `CREATE TABLE dispatch (
    id TEXT PRIMARY KEY,
    ticket TEXT REFERENCES cases(id),
    kind TEXT NOT NULL,
    channel TEXT NOT NULL,
    due INTEGER NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    payload TEXT NOT NULL,
    updated INTEGER NOT NULL
  )`,
  `CREATE INDEX dispatch_due ON dispatch(status,due)`,
  `CREATE TABLE ingress (
    source TEXT NOT NULL,
    event_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    ticket TEXT REFERENCES cases(id),
    result TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY(source,event_id)
  )`,
  `UPDATE meta SET value='2' WHERE key='schema'`
];

/**
 * Populate synthetic store fixtures once atomically with the seeded marker.
 * @param {(sql: string, ...args: unknown[]) => unknown} run
 * @param {number} t Base epoch timestamp in milliseconds
 */
export function seed(run, t) {
  const hour = 3600000;
  const day = 24 * hour;
  for (const id of "ABCDE") {
    run("INSERT INTO customers VALUES (?, ?)", id, "Tester " + id);
  }
  const data = [
    [101, "Buds",   249900, "SHIPPED",   t - 2 * hour, t + 48 * hour],
    [102, "Cable",   79900, "PACKED"],
    [103, "Dock",   199900, "DELIVERED", null, null, t - 2 * day],
    [104, "Buds",   249900, "DELIVERED", null, null, t - 3 * day],
    [105, "Tablet", 500100, "PLACED"],
    [106, "Hub",    500000, "PLACED"],
    [107, "Mouse",   99900, "SHIPPED",   t - 49 * hour],
    [108, "Case",    49900, "PACKED"],
    [109, "Dock",   199900, "DELIVERED", null, null, t - 8 * day],
    [110, "Cable",   79900, "PACKED"],
    ...Array.from("ABCDE", (who, i) => [
      201 + i, "HomeMini", 299900, "DELIVERED", null, null, t - day, who
    ])
  ];
  for (const [n, model, total, status, scan = null, eta = null, delivered = null, who = "A"] of data) {
    const id = "NS-" + n;
    run(
      "INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,1)",
      id, who, model, total, status, scan, eta, delivered
    );
    if (n !== 108) {
      run(
        "INSERT INTO ledger VALUES (?,?,'CHARGE',?,'SETTLED',NULL)",
        "PAY-" + id, id, total
      );
    }
  }
  run("INSERT INTO ledger VALUES ('RF-104','NS-104','REFUND',50000,'SETTLED',NULL)");
  run("INSERT INTO ledger VALUES ('PAY-DUP','NS-110','CHARGE',79900,'SETTLED',NULL)");
  run("INSERT INTO meta VALUES ('seeded',?)", String(t));
}

/**
 * Initialize schema and apply ordered migrations inside an atomic transaction.
 * Rejects unknown schema versions and never reruns seed on upgrade.
 * @param {{ exec: (sql: string, ...args: unknown[]) => { toArray(): unknown[], one(): any } }} sql
 * @param {number} now
 */
export function ensureInitialized(sql, now) {
  const existing = sql
    .exec("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'")
    .toArray();
  if (existing.length === 0) {
    for (const stmt of MIGRATION_1_STATEMENTS) {
      sql.exec(stmt);
    }
  }
  const seeded = sql
    .exec("SELECT value FROM meta WHERE key = 'seeded'")
    .toArray();
  if (seeded.length === 0) {
    seed((q, ...args) => sql.exec(q, ...args), now);
  }
  sql.exec("INSERT OR IGNORE INTO meta VALUES ('mode', 'PAUSED')");

  const schemaRow = sql.exec("SELECT value FROM meta WHERE key = 'schema'").toArray()[0] ?? null;
  const schemaVersion = schemaRow ? schemaRow.value : "";
  if (schemaVersion === "1") {
    for (const stmt of MIGRATION_2_STATEMENTS) {
      sql.exec(stmt);
    }
  } else if (schemaVersion !== "2") {
    throw new Error(`Unsupported schema version: ${schemaVersion}`);
  }
}
