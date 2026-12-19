# 03 · ResolveIQ HTTP contracts and desk

> For the planned upgrade, see [11 · engine](11-engine.md). This guide describes the baseline.

[Guide index](../README.md) · These routes belong to **your Worker**. Configure only `POST /v1/turn` in Kipps. The [Kipps API inventory](05-kipps.md) is separate.

## Access and limits

| Route | Credential | Result |
| --- | --- | --- |
| `GET /` and static assets | Public | Empty desk shell, no data |
| `GET /health` | Public | `{"ok":true}` if process and required config are ready, otherwise 503 |
| `POST /v1/turn` | `TOOL_SECRET` | Process one customer turn |
| `POST /v1/tick` | `TICK_SECRET` | Body `{}`. Evaluate deadlines using server time. Return counts only |
| `POST /ops/pass` | `DESK_SECRET` | `{"customer":"A"}` returns generated `pass` and `expires`. Revoke older passes for A |
| `GET /ops/queue` | `DESK_SECRET` | Last tick, operating mode, active incidents, due alerts and cases, 20 per page, `?page=1` |
| `GET /ops/cases/{id}` | `DESK_SECRET` | Complete packet, latest version and ordered events |
| `POST /ops/cases/{id}` | `DESK_SECRET` | Apply one versioned operator command |
| `POST /ops/mode` | `DESK_SECRET` | `{"mode":"PAUSED"}` or `{"mode":"ACTIVE"}`. Default PAUSED on first start. An explicit PAUSED command also revokes all passes and clears outstanding challenges |
| `POST /local/scenario` | `DESK_SECRET` and local Node lab only | Body `{"id":"shop"}` runs a fresh fixture. Returns projected cases, events, jobs, evidence and bookings. Worker returns 404 |
| `POST /local/turn` | `DESK_SECRET` and `LOCAL_ONLY=1` | Simulator, same code as turn. Register only on local development, bypass PAUSED for simulation only |

Use `Authorization: Bearer <secret>` on the protected routes. Compare equal-length secret bytes in constant time with the runtime's timing-safe primitive. Reject missing, reused or blank configured secrets. Generate a demo pass from six random bytes as uppercase hex. Store only its SHA-256 digest, valid 30 minutes. Never send the desk token to the agent, the tick credential to the browser or a Kipps developer key to the Worker.

Check method, path and auth before processing. Accept only JSON objects up to 8 KiB. Enforce the byte limit while reading. Reject unknown properties, control characters in IDs and invalid enums. No credentials in query strings. No CORS. Use `Cache-Control: no-store` on all API replies, escape output as text, disallow inline scripts and framing, and never log request bodies, headers or raw provider results. Limit authenticated tool traffic to 12 requests per pass per minute and 60 total per minute per store, with a global bucket for invalid passes. Count attempts before accessing orders.

## Agent tool

All fields below are strings to keep setup simple. Require `text`, `lang` and `intent`. Omitted optional fields default to the empty string. The tool must strip the demo pass from text and send it separately. The server redacts it again.

```json
{
  "pass": "A7B9C2D4E6F8",
  "ticket": "",
  "order": "NS-102",
  "lang": "en",
  "intent": "cancel",
  "text": "Cancel NS-102",
  "evidence": "",
  "fault": ""
}
```

- `pass` is 12 uppercase hex characters. `ticket` matches `^RI-[0-9A-F]{12}$`. `order` matches `^NS-[0-9]{3}$`. Each can be blank for intake. Never use an invalid supplied pass to read a previously linked case.
- `lang` is `en`, `hi` or `te`. `text` contains 1–1000 characters of the latest message or transcript, excluding the demo pass. For a pass alone use `DEMO`. `evidence` is blank, `photo`, `payment` or `voice`. `fault` is blank or `OFFLINE`.
- `intent` is `track`, `cancel`, `return`, `refund_status`, `refund_dispute`, `billing`, `human`, `account_lock`, `legal`, `urgent`, `incident`, `replacement_failed`, `broken_link`, `exception`, `confirm`, `decline`, `fixed`, `unresolved` or `unknown`.
- Intent is advisory. Independently match explicit escalation cues in [the language table](06-agent.md). Require exact action and closure syntax in the passed text. Never accept amount, owner, proof status, clock, role, backend URL or approval from the agent.

Example success at a fixed clock, with an illustrative generated code and ticket.

```json
{
  "ticket": "RI-1A2B3C4D5E6F",
  "state": "NEED_CONFIRM",
  "directive": "REPLY",
  "due": "2026-12-13T09:00:00Z",
  "reply": "Northstar AI · RI-1A2B3C4D5E6F · Next update by 13 Dec, 2:30 PM IST. Cancel NS-102 for ₹799? Reply CONFIRM 482631 within 5 minutes or NO.",
  "duplicate": false
}
```

The next request includes the same pass, ticket, order, `intent=confirm` and `text=CONFIRM 482631`. A successful read-back returns `VERIFY_CUSTOMER` with the cancelled state, **pending** reversal and `FIXED RI-1A2B3C4D5E6F` instruction. A subsequent exact `fixed` turn can return `CLOSED` with `due=null`. The prompt cannot guarantee verbatim text or genuine customer consent. This contract is only for mock records.

```json
{
  "ticket": "RI-7A2B3C4D5E6F",
  "state": "QUEUED",
  "directive": "HANDOFF",
  "due": "2026-12-13T08:30:00Z",
  "reply": "Northstar AI · RI-7A2B3C4D5E6F · Your refund needs a billing review. Next update by 13 Dec, 2:00 PM IST. You do not need to repeat the details.",
  "duplicate": false
}
```

`REPLY` sends only the prepared text. `HANDOFF` requests assignment after the ticket notice. `SILENT` always carries an empty reply, used for retries and human-owned cases. If a duplicate arrives before assignment has been verified, keep the manual takeover pending on the desk. An assignment tool call is not evidence that the Inbox is manual. Escalations without identity may contain only the new intake's ID, target and generic message.

| HTTP result | Handling |
| --- | --- |
| 200 | Business outcome including clarification, refusal to mutate, handoff or duplicate |
| 400 / 413 / 415 | Invalid fields, oversized body or wrong media type. No writes |
| 401 / 403 | Missing or wrong credential, or forbidden mode. No data |
| 404 / 405 | Unknown route or unsupported method. Order misses use the generic 200 clarification |
| 409 | Desk version conflict or invalid transition. Refresh before acting |
| 429 | Throttled. Stop tool calls and use manual fallback |
| 503 | Paused, unavailable or misconfigured. Never announce success. Check Inbox and stored actions before resuming |

Return errors as `{"error":"UNAVAILABLE"}` with a stable uppercase code derived from the row, no stack traces. Use `BAD_INPUT`, `TOO_LARGE`, `JSON_REQUIRED`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `METHOD`, `CONFLICT`, `THROTTLED` and `UNAVAILABLE` respectively. Do not retry an uncertain mutation from the agent.

## Operator desk

Serve a plain responsive page with a password field for the desk bearer. Keep it only in memory. On login fetch the queue. Refresh every 30 seconds only while visible. Show last refresh, last tick, PAUSED/ACTIVE, overdue count and a prominent stale banner after 150 seconds without a tick. Never show a green healthy status while offline. Logout clears the token and visible data.

Sort overdue first, then earliest due. The left panel lists ticket, language, queue, owner and countdown. Selecting a row opens a packet with the evidence above action buttons. Highlight any handoff without a `manual_verified` event. Use words alongside colours. The local simulator displays both sides, the returned directive and reason codes. Use the same confirmation input as a real chat.

Example packet projection, with a shortened event list for readability.

```json
{
  "ticket": "RI-7A2B3C4D5E6F",
  "version": 3,
  "customer": "Tester A",
  "lang": "en",
  "order": "NS-104",
  "issue": "Only ₹500 of a ₹2,499 payment was refunded. Customer disputes the balance.",
  "queue": "BILLING",
  "owner": "HUMAN",
  "state": "QUEUED",
  "reasons": ["PARTIAL_DISPUTE", "PROOF_PRESENT"],
  "due": "2026-12-13T08:30:00Z",
  "evidence": ["PAY-NS-104 SETTLED 249900", "RF-104 SETTLED 50000", "photo in Inbox, unreviewed"],
  "actions": ["Read order", "Compared ledger", "Queued billing review"],
  "events": [{"seq": 1, "actor": "customer", "text": "Only ₹500 came back. I have proof."}],
  "next": "Inspect the supplied proof and compare both references before deciding. No new refund issued."
}
```

Generate the packet from stored facts, including timestamps, failed actions, the full redacted tool-turn history and any manually recorded replies. Mark missing turns explicitly. The authoritative WhatsApp transcript and original attachments stay in Inbox. Link by visible ticket and time. Never imply an API Function provides a full raw transcript.

## Operator commands

Each command body uses `{"command":"claim","version":3,"requestId":"<uuid>","detail":{}}`. Generate a UUID per click, disable buttons while pending and reuse that UUID for a retry. Store a unique event key `ops:<requestId>`. Return the updated packet. Check duplicates before version conflicts. No free-form SQL or state setters.

| Command | Required detail and effect |
| --- | --- |
| `takeover` | `reason`. Immediately queue an open AI case if Inbox needs manual intervention |
| `manual_verified` | `reference`. Operator observed MANUAL in Inbox or local simulator. Timestamp and record the environment |
| `claim` | Empty detail. Only after manual verification. Start working, preserve due time |
| `note` | `actor` of customer or operator and redacted `text`. Log a received message or review note |
| `sent` | Actual manually sent `text` and `reference`. Set first reply once, record update, acknowledge associated alert and advance deadline |
| `verify` | `reference` and `outcome`. Read the referenced record or documented operator review event. Save fresh proof only after validation |
| `close` | `customerEventSeq` pointing to a later explicit `FIXED <ticket>` customer note. Recheck proof and ownership |
| `restore` | `reference` on a supervisor-owned incident ticket. Close the incident only, prepare case updates |
| `reopen` | `customerEventSeq` for an eligible same-issue recurrence. Clear old verification and route to human |

Limit note and outcome text to 1000 characters, references to 100, never store tokens or raw files. Keep the operator's identity fixed to `demo-operator`. The secret permits all demo roles. It provides no production role separation.

## Sahyog Clinic v2 Contracts (`/clinic/*`)

Hardened clinic endpoints preserve v1 routes (`/clinic/v1/turn`, `/clinic/sim/turn`, `/clinic/desk/*`, `/clinic/session`, `/clinic/command`, `/health`) while adding strict schema validation, memory profiles, deduplicated staff work, RAG/LRU caching, and observability:

| Method & Path | Auth | Request / Query | Response & Guarantees |
| --- | --- | --- | --- |
| `POST /clinic/v2/turn` | `X-Clinic-Webhook-Secret` + optional signed `X-Clinic-Provider-*` headers | Strict flat JSON `{ "text": string (1–1000 chars), "pass"?: 12-hex }` (`<= 8192` bytes, no duplicate/escaped keys, no BiDi controls) | Returns `{"directive":"REPLY"\|"SILENT","reply":string,"traceId":uuid}`. Returns `503 {"error":"UNAVAILABLE","traceId"}` when `PAUSED`; `429` over 20/sender/min, 120/tenant/min, or 5 bad passes/15m; `413`/`415`/`400`/`401`/`403` on boundary violations |
| `GET /clinic/metrics` | `Authorization: Bearer <SUPERVISOR>` | `?windowMinutes=15` (`1–1440`) | Returns aggregate KPI counts (`turns`, `rejects`, `writesConfirmed`, `outputBlocks`), zero-safe ratios (`"No samples"`), `workerLatency.p95Bucket`, `staleAfter5m`, `overdueWork`, and max 100 redacted 24h failure traces. Returns `403` for Reception |
| `GET /clinic/export` | `Authorization: Bearer <SUPERVISOR>` | None | Redacted JSON snapshot of profiles, visits, staff work, metrics, and audits. Excludes raw phone numbers, passes, and secrets (`403` for Reception) |
| `POST /clinic/enroll` | `Authorization: Bearer <SUPERVISOR>` | `{ "phone": E.164 or 10-digit IN, "displayAlias": string, "preferredLang"?: "en"\|"hi"\|"te" }` | Derives non-reversible HMAC-SHA256 `sender_digest` via 32+ char `CLINIC_IDENTITY_SECRET`, creates `P...` alias, discards raw phone immediately |

### Clinic v2 Desk Commands (`POST /clinic/command`)

- `takeover`: Reception or Supervisor explicitly flips an enquiry owner from `AI` to `HUMAN`, revokes pending challenges/holds, and silences future `/clinic/v2/turn` replies for that sender.
- `workStart`: Transitions `clinic_work` from `OPEN`/`REOPENED` to `IN_PROGRESS` checking `expectedVersion` (`409` on stale version).
- `workComplete`: Transitions `clinic_work` to `DONE` requiring a coded `outcome` (`RESOLVED_INBOX`, `RESOLVED_CALL`, `ASSISTED_AT_DESK`, `DUPLICATE`, `NO_ACTION_NEEDED`, `ESCALATED_SUPERVISOR`). Does not unlock `HUMAN` AI suppression.
- `workReopen`: Supervisor-only (`403` for Reception) transition from `DONE` to `REOPENED`.
- `resolveIdentityReview`: Supervisor-only (`403` for Reception) unlock (`unlock`) or unmute (`unmute`) for `clinic_profile` flagged by `"Wrong person"` or `"Stop replying"`.
