# 02 · Architecture, state and data

> For the planned upgrade, see [11 · engine](11-engine.md). This guide describes the baseline.

[Guide index](../README.md) · [Policy](01-product.md) · [Contracts](03-contracts.md)

```mermaid
flowchart LR
  C[WhatsApp tester] --> K[Kipps WhatsApp AI Agent]
  K -->|resolve_support| W[Worker]
  W --> D[Store Durable Object]
  D --> S[(Embedded SQLite)]
  D -->|approved reply and route| W
  W --> K
  K -->|Assign to Human Agent| I[Kipps Inbox]
  N[Local n8n schedule] -->|tick| W
  T[Worker cron] -->|catch up| D
  H[Operator desk] -->|packets and commands| W
  O[Operator] --> H
  O -->|manual reply| I
```

**One store, one writer.** Route every request to `env.STORE.getByName("northstar-v1")`. Export `Store` extending `DurableObject` from `cloudflare:workers`. Give it a typed-by-convention method per operation. The public Worker dispatches through an explicit path table. Never pass arbitrary method names, SQL or URLs through. Use `ctx.storage.sql.exec` with bound parameters and `ctx.storage.transactionSync` for read/decide/write. Do all asynchronous hashing before entering the transaction. No external network call inside it. See [Cloudflare SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) and [Free SQLite migrations](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/).

## Target repository layout

```text
src/index.mjs          HTTP edge, auth, scheduled handler, Store export
src/store.mjs          migrations, storage, transactional commands, packet projection
src/schema.mjs         ordered SQL migrations and fixture loader
src/policy.mjs         pure decision function and routing
src/copy.mjs           English, Hindi and Telugu templates
src/timers.mjs         tick, incident grouping and deduplication
public/index.html      operator login, queue, detail panel, local simulator
public/desk.mjs        fetch wrapper and rendering, no secrets in source
public/desk.css        responsive and print-safe styles
test/*.test.mjs        Node test runner with deterministic clock and SQLite
scripts/smoke.mjs      local HTTP tests, reject all non-loopback origins
workflows/deadlines.json   sanitized n8n export
wrangler.jsonc         bindings, cron and assets
```

## Case state

State and ownership are separate. `AI` may act only on its own cases. `HUMAN` covers queueing and claimed work. Assignment, claim and actual first human response have distinct timestamps. Closing retains the last owner for audit.

| From | Event | To | Side effect |
| --- | --- | --- | --- |
| New | Valid intake or human request | `OPEN` | Create ID, issue, queue, due time and audit row |
| `OPEN` | Missing information | `NEED_INFO` | Store exactly one outstanding question |
| `OPEN` or `NEED_INFO` | Enough information | `OPEN` | Run decision during same call |
| `OPEN` | Eligible mutation | `NEED_CONFIRM` | Issue single-use challenge, expire in five minutes |
| `NEED_CONFIRM` | Correct action confirmation | `OPEN` | Recheck eligibility and versions, commit mock effect once |
| `NEED_CONFIRM` | Decline or expiry | `NEED_INFO` | Invalidate challenge, no change. Ask what help is needed |
| `OPEN` | Read-back matches requested outcome | `VERIFY_CUSTOMER` | Save proof and request explicit resolution feedback |
| Any open state | Stop rule, stale write, failed verification or dispute | `QUEUED` | Set `HUMAN`, cancel challenge, create packet and alert |
| `QUEUED` | Human claims | `WORKING` | Record claim once, retain due time |
| `WORKING` | Human records verifiable result | `VERIFY_CUSTOMER` | Retain human owner. Operator asks for confirmation |
| `VERIFY_CUSTOMER` | Matching fresh proof and explicit subsequent customer confirmation | `CLOSED` | Store confirmation event, close time, clear deadline |
| `CLOSED` | Same issue recurs within seven days | `QUEUED` | Reopen, retain history, clear stale proof, new deadline |

When ownership is already human, queue changes preserve a current claim unless supervisor escalation requeues it. Human-mode messages arrive in Inbox. The operator transcribes the minimal redacted new turns into the desk. No background process scrapes Inbox. A stale confirmation can never close a reopened case.

## Migration 1

Run this SQL once on initialization, guarded by a migration version stored in `meta`. Split into complete statements for the storage driver. Tests use `node:sqlite` in memory. JSON columns store serialized values, never executable instructions. IDs are strings. Use cryptographic random 12-hex suffixes, `RI-` for tickets, and retry primary-key collisions.

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE customers (id TEXT PRIMARY KEY, alias TEXT NOT NULL);
CREATE TABLE passes (
  digest TEXT PRIMARY KEY, customer TEXT NOT NULL REFERENCES customers(id),
  expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE orders (
  id TEXT PRIMARY KEY, customer TEXT NOT NULL REFERENCES customers(id),
  model TEXT NOT NULL, total INTEGER NOT NULL CHECK(total>0),
  status TEXT NOT NULL, scan INTEGER, eta INTEGER, delivered INTEGER,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE ledger (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK(kind IN ('CHARGE','REFUND')),
  amount INTEGER NOT NULL CHECK(amount>0), status TEXT NOT NULL,
  effect_key TEXT UNIQUE
);
CREATE INDEX ledger_order ON ledger(order_id);
CREATE TABLE returns (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  status TEXT NOT NULL, effect_key TEXT NOT NULL UNIQUE
);
CREATE TABLE incidents (
  id TEXT PRIMARY KEY, signature TEXT NOT NULL, opened INTEGER NOT NULL,
  restored INTEGER, reference TEXT
);
CREATE UNIQUE INDEX one_incident ON incidents(signature) WHERE restored IS NULL;
CREATE TABLE cases (
  id TEXT PRIMARY KEY, customer TEXT REFERENCES customers(id),
  order_id TEXT REFERENCES orders(id), related TEXT REFERENCES cases(id),
  intent TEXT NOT NULL, lang TEXT NOT NULL, issue TEXT NOT NULL,
  state TEXT NOT NULL, owner TEXT NOT NULL CHECK(owner IN ('AI','HUMAN')),
  queue TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  need TEXT, reasons TEXT NOT NULL DEFAULT '[]', proof TEXT, challenge TEXT,
  incident TEXT REFERENCES incidents(id), version INTEGER NOT NULL DEFAULT 1,
  created INTEGER NOT NULL, updated INTEGER NOT NULL, due INTEGER,
  overdue INTEGER NOT NULL DEFAULT 0, escalated INTEGER, claimed INTEGER,
  first_reply INTEGER, closed INTEGER, reopen_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX case_due ON cases(due) WHERE due IS NOT NULL;
CREATE INDEX case_owner ON cases(customer,order_id,intent,state);
CREATE TABLE events (
  seq INTEGER PRIMARY KEY, ticket TEXT NOT NULL REFERENCES cases(id),
  at INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL,
  detail TEXT NOT NULL, unique_key TEXT UNIQUE
);
CREATE INDEX case_history ON events(ticket,seq);
CREATE TABLE effects (
  key TEXT PRIMARY KEY, ticket TEXT NOT NULL REFERENCES cases(id),
  action TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE receipts (
  key TEXT PRIMARY KEY, ticket TEXT REFERENCES cases(id), at INTEGER NOT NULL,
  version INTEGER, response TEXT NOT NULL
);
CREATE INDEX receipt_time ON receipts(at);
CREATE TABLE reports (
  signature TEXT NOT NULL, customer TEXT NOT NULL REFERENCES customers(id),
  ticket TEXT NOT NULL REFERENCES cases(id), at INTEGER NOT NULL,
  PRIMARY KEY(signature,customer)
);
CREATE INDEX recent_reports ON reports(signature,at);
CREATE TABLE alerts (
  key TEXT PRIMARY KEY, ticket TEXT NOT NULL REFERENCES cases(id),
  kind TEXT NOT NULL, draft TEXT NOT NULL, at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN'
);
INSERT INTO meta VALUES ('schema','1');
```

## Seed specification

Load once when `meta.seeded` is absent, atomically with the marker. Anchor all timestamps to first run `T`. Tests fix `T = 2026-12-13T08:00:00Z`. Customer aliases are `Tester A` through `Tester E` with IDs `A` through `E`. For every order except NS-108 insert a `SETTLED` charge of its full total, ID `PAY-<order>`. Leave unspecified timestamps null. No initial cases, returns or passes.

| Order | Customer | Model | Paise | State | Extra records or times |
| --- | --- | --- | ---: | --- | --- |
| NS-101 | A | Buds | 249900 | SHIPPED | scan T−2h, ETA T+48h |
| NS-102 | A | Cable | 79900 | PACKED | Cancellation happy path |
| NS-103 | A | Dock | 199900 | DELIVERED | delivered T−2d |
| NS-104 | A | Buds | 249900 | DELIVERED | delivered T−3d, SETTLED REFUND RF-104 for 50000 |
| NS-105 | A | Tablet | 500100 | PLACED | High value |
| NS-106 | A | Hub | 500000 | PLACED | Exact limit |
| NS-107 | A | Mouse | 99900 | SHIPPED | scan T−49h |
| NS-108 | A | Case | 49900 | PACKED | Missing charge |
| NS-109 | A | Dock | 199900 | DELIVERED | delivered T−8d |
| NS-110 | A | Cable | 79900 | PACKED | Second SETTLED CHARGE PAY-DUP for 79900 |
| NS-201…205 | A…E respectively | HomeMini | 299900 | DELIVERED | delivered T−1d, use fault `OFFLINE` |

Use the following loader in `src/schema.mjs`. Call it inside a synchronous transaction. Pass `(sql, ...args) => ctx.storage.sql.exec(sql, ...args)` and the store initialization time. The version marker check belongs inside the same transaction.

```js
export function seed(run, t) {
  const hour = 3600000, day = 24 * hour;
  for (const id of "ABCDE") {
    run("INSERT INTO customers VALUES (?, ?)", id, "Tester " + id);
  }
  const data = [
    [101, "Buds",   249900, "SHIPPED",   t-2*hour, t+48*hour],
    [102, "Cable",   79900, "PACKED"],
    [103, "Dock",   199900, "DELIVERED", null, null, t-2*day],
    [104, "Buds",   249900, "DELIVERED", null, null, t-3*day],
    [105, "Tablet", 500100, "PLACED"],
    [106, "Hub",    500000, "PLACED"],
    [107, "Mouse",   99900, "SHIPPED",   t-49*hour],
    [108, "Case",    49900, "PACKED"],
    [109, "Dock",   199900, "DELIVERED", null, null, t-8*day],
    [110, "Cable",   79900, "PACKED"],
    ...Array.from("ABCDE", (who, i) =>
      [201+i, "HomeMini", 299900, "DELIVERED", null, null, t-day, who])
  ];
  for (const [n, model, total, status, scan=null, eta=null, delivered=null, who="A"] of data) {
    const id = "NS-" + n;
    run("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,1)",
        id, who, model, total, status, scan, eta, delivered);
    if (n !== 108) {
      run("INSERT INTO ledger VALUES (?,?,'CHARGE',?,'SETTLED',NULL)",
          "PAY-" + id, id, total);
    }
  }
  run("INSERT INTO ledger VALUES ('RF-104','NS-104','REFUND',50000,'SETTLED',NULL)");
  run("INSERT INTO ledger VALUES ('PAY-DUP','NS-110','CHARGE',79900,'SETTLED',NULL)");
  run("INSERT INTO meta VALUES ('seeded',?)", String(t));
}
```

Use a fresh isolated deployment for recording if the rehearsal changed an order or the test records have aged. Change the Worker name, provision new secrets and update both endpoint configurations as in [04](04-tools.md). Pause the previous deployment first. Never rewind the permanent clock or reseed on each request.

## Transaction and replay rules

1. Validate input and authority, derive pass digest and normalize text using NFKC, whitespace collapse and case folding. Strip the pass and unrelated personal data before recording a turn. Find a ticket only within the verified customer's scope. With no pass create an unlinked ticket for a direct human request. For a first missing pass use a short-lived unlinked intake ID, allow attachment only before any order data is read, then bind once.
2. Compute a SHA-256 receipt key over the JSON array of scope (pass digest or unverified intake ID), normalized latest message, supplied ticket, intent and language. For an unlinked first turn use a short-lived anonymous scope and never return private details. Suppress identical retries for 10 seconds. Use a verified upstream message ID instead if one becomes available. Without one, two identical quick messages can be indistinguishable. A rephrase or later repeat counts. Never use that heuristic alone for a mutation.
3. For a receipt hit, recheck ownership and current case version. Return a safe duplicate result with no new effects. Human ownership takes precedence. Keep action uniqueness permanently for the life of the fixture. Challenges hold `action, order, orderVersion, caseVersion, passDigest, nonce, expires`. Display the random six-digit nonce to the tester. Only a later literal `CONFIRM nnnnnn` for that challenge, ticket and pass is eligible. Invalidate on any scope, business intent, version or owner change. A bare YES gets the same prompt without changing the case version or extending the expiry. A confirmation continues the original business intent.
4. Use effect key `cancel:<order>` or `return:<order>`. In a single transaction check the version, record the effect, update the order version, write the ledger or return row, consume challenge and append audit events. No external side effect. A duplicate gets the prior result after scope checks. A stale order, expired or incorrect code never writes. Re-read the records from SQL before constructing proof. A deliberate read-back mismatch preserves the audit trail and routes to a person. On SQL failure roll back, then attempt a separate handoff transaction. If storage is unavailable return 503 and use Inbox recovery.
5. Proof contains `type, sourceIds, orderVersion, snapshot, verifiedAt, eventSeq`. Compare the stored facts with a fresh projection before closure. For reviewed exceptions require a supervisor or assigned operator's evidence reference and decision in the event log. Require a later customer event explicitly naming the ticket. Save the redacted turn, decision, response, receipt and case version together. Stored tool replies mean *prepared*, never *delivered*.
6. Scan at most 20 due rows per tick using the due index and deterministic ordering by due time and ID. Use unique alert keys `ticket:due:kind` and `incident:ticket:phase`. Once the final overdue alert is persistent, clear the active due field until a human update. Exclude rows already warned for the same deadline from warning scans. A late tick executes only the most advanced applicable stage. Store `lastTick`. Multiple schedulers must converge.

Keep the event log append-only within the retention period. Derive the current handoff packet from the case, events and verified records inside the same store. No queue broker or cross-database commit is required.
