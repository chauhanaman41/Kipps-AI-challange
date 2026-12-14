# 11 · Worker changes and integration contracts

[Plan](10-upgrade.md) · All routes and tables below are proposed ResolveIQ additions. None are Kipps REST paths. Preserve the [v1 contract](03-contracts.md).

## Implementation sequence

1. In `src/schema.mjs` append migration 2 to `ensureInitialized` after existing setup. Read `meta.schema` inside the existing synchronous transaction. Apply once for version 1, reject unknown versions and never rerun seed on upgrade. Keep the same Durable Object class, namespace and Wrangler migration tag. The following SQL is for the embedded database.
2. In `src/store.mjs` expose one method per route through `src/index.mjs`. Put validation and role checks in `src/router.mjs`. Factor a synchronous internal turn application out of `processTurn` so both paths use the same policy and write transaction. Compute digests before entering it. Reuse the existing event stream and receipt keys for v1.
3. Add `src/journeys.mjs` for state transitions, `src/outbox.mjs` for deterministic drafts and `src/adapters/mock.mjs` for fixture results. Extend `src/timers.mjs` to evaluate scheduled jobs on the existing tick. Never perform network work inside SQLite transactions.
4. Extend `public/desk.mjs` with tabs for Journey, Evidence, Schedule and Dispatch. Show channel, case version, original source, consent scope, last inbound, booked slot, handoff state and why a job was held. All actions use the existing version and UUID pattern. Never expose tokens in queue responses.

```sql
CREATE TABLE journey (
 id TEXT PRIMARY KEY, ticket TEXT NOT NULL REFERENCES cases(id),
 channel TEXT NOT NULL, step TEXT NOT NULL, version INTEGER NOT NULL,
 pass_digest TEXT NOT NULL, expires INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE TABLE channel_link (
 digest TEXT PRIMARY KEY, ticket TEXT NOT NULL REFERENCES cases(id),
 customer TEXT NOT NULL REFERENCES customers(id), destination TEXT NOT NULL,
 expires INTEGER NOT NULL, used INTEGER
);
CREATE TABLE evidence (
 id TEXT PRIMARY KEY, ticket TEXT NOT NULL REFERENCES cases(id),
 kind TEXT NOT NULL, origin TEXT NOT NULL, ref TEXT NOT NULL,
 review TEXT NOT NULL, created INTEGER NOT NULL,
 UNIQUE(ticket,origin,ref)
);
CREATE TABLE appointments (
 id TEXT PRIMARY KEY, ticket TEXT NOT NULL REFERENCES cases(id),
 resource TEXT NOT NULL, starts INTEGER NOT NULL, state TEXT NOT NULL,
 expires INTEGER, external_ref TEXT
);
CREATE UNIQUE INDEX one_slot ON appointments(resource,starts)
 WHERE state IN ('HELD','BOOKED');
CREATE TABLE permission (
 customer TEXT NOT NULL REFERENCES customers(id), channel TEXT NOT NULL,
 purpose TEXT NOT NULL, granted INTEGER NOT NULL CHECK(granted IN (0,1)),
 recorded INTEGER NOT NULL, expires INTEGER NOT NULL,
 PRIMARY KEY(customer,channel,purpose)
);
CREATE TABLE dispatch (
 id TEXT PRIMARY KEY, ticket TEXT REFERENCES cases(id), kind TEXT NOT NULL,
 channel TEXT NOT NULL, due INTEGER NOT NULL, status TEXT NOT NULL,
 reason TEXT NOT NULL, payload TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE INDEX dispatch_due ON dispatch(status,due);
CREATE TABLE ingress (
 source TEXT NOT NULL, event_id TEXT NOT NULL, digest TEXT NOT NULL,
 ticket TEXT REFERENCES cases(id), result TEXT NOT NULL, at INTEGER NOT NULL,
 PRIMARY KEY(source,event_id)
);
UPDATE meta SET value='2' WHERE key='schema';
```

## Routes

Prefix all new routes with `/v2`. Accept POST JSON using the same 8 KiB limit, no redirects, no caching and strict rejection of unknown fields. All changing requests carry `requestId` as UUID, except fixture events which use `eventId`. Use the existing 400, 401, 403, 404, 409, 429 and 503 handling. Credentials are distinct random 32-byte bearer secrets. Generate them like [04](04-tools.md) and add only the required ones to ignored local variables or Wrangler secrets. Unconfigured adapters stay disabled.

| Path and caller | Required fields beyond requestId | Behavior |
| --- | --- | --- |
| `/journey/start` · TOOL_SECRET | Current v1 turn plus `channel` fixed by adapter | Resolve identity through v1. Human requests bypass the form. For eligible guided actions issue random 128-bit uppercase hex `journeyId`, 10-minute expiry, first step, ticket and version. Do not execute a change |
| `/journey/step` · FLOW_SECRET | `journeyId, version, step, value` | Validate active pass digest, expiry, case and journey versions, customer and ownership. Consume one expected step and advance version. Reject stale taps. Return `result, step, reply, version, ticket` as strings |
| `/link/issue` · DESK_SECRET | `ticket, version, destination` | Operator checks tester and creates a one-use 128-bit opaque link code for the target channel, valid five minutes. Return once, store digest only |
| `/link/redeem` · channel-specific secret | `code, pass` | Require same customer, active pass, correct destination and unused code. Atomically consume. Return scoped ticket and safe summary or SILENT for human owner |
| `/evidence` · DESK_SECRET | `ticket, version, kind, origin, ref` | Only synthetic references such as `PHOTO-01`. Save UNREVIEWED and append event. No raw uploads, media URLs, ID cards, card numbers or UPI handles |
| `/booking` · DESK_SECRET | `ticket, version, action, resource, starts` | `hold`, `book` or `cancel` using UTC epoch milliseconds. For book/cancel require the hold ID as well. Return recorded state and reference |
| `/permission` · DESK_SECRET | `customer, channel, purpose, granted` | Log documented tester choice. Default denied. Expire at session end or grant cutoff, whichever comes first. Revocation holds all affected drafts immediately |
| `/local/event` · DESK_SECRET + LOCAL_ONLY | `source, eventId, kind, ticket, occurredAt, facts` | Synthetic trigger injection only. Validate known scenario schema. Reject remote requests. No public callback accepting arbitrary provider data |
| `/local/dispatch` · same local guard | `id, outcome` | Inject mock accepted, rejected, unknown or delivered result. No channel send. Return journal status |

Use `whatsapp, web, mobile, instagram, voice` as channel IDs. Purpose is `support, callback, reminder, marketing` or `staff`. Derive the calling channel from a separate secret per external adapter. Never trust a model's channel, sender ID, role or verification claim. The existing WhatsApp tool uses its own secret. Store no phone in the application. A local fixture maps symbolic recipients to mock sinks. The single covered tester is selected manually in Kipps.

Example local fixture for a case created by the test harness. Substitute the actual ticket.

```json
{
  "source": "warehouse",
  "eventId": "scan-101-48h",
  "kind": "shipment_stalled",
  "ticket": "RI-1A2B3C4D5E6F",
  "occurredAt": 1797148800000,
  "facts": {"order":"NS-101"}
}
```

Use the fixture clock, authenticate the operator, and re-read the actual order before triggering. Accept only facts explicitly needed by [the workflow table](13-workflows.md). Each event must match the existing ticket's order. A pre-complaint event without a case uses a separate internal scheduler lookup by verified customer and order. Create a draft with a null ticket until the customer engages. Never fabricate customer consent or mark an unsolicited ticket resolved.

## Consistency and safety

### Adapter details

For `/journey/start` allow the v1 intent list plus `address_edit`, `diagnostic` and `booking`. Resolve pass and order through the existing checks before interpreting the new intents. Direct stops return v1 REPLY, HANDOFF or SILENT. Otherwise return `directive=GUIDED` with `journeyId`, `version="1"`, `ticket` and private `reply` containing the resume instruction. A new guided ticket begins OPEN. A linked ticket retains its existing deadline. Never store the raw pass in journey data.

For the dashboard API Function only, allow a missing requestId on start. Use the v1 ten-second receipt algorithm and return the saved journey on retry after scope checks. The [Flow adapter](12-whatsapp.md) derives its own step key. Reject invalid versions and stale journeys with 409. On successful step responses use result OK, HANDOFF or SILENT. Steps are `resume → select → collect → review → confirm → exit`. Skip confirmation for read-only paths. Allow `human` or `stop` from every state. Stop invalidates the journey without closing the ticket. For a change, only the server creates a five-minute challenge after review and only the literal typed command proceeds. Re-read the pass row by stored digest and reconstruct the verified scope internally. Never send a pass digest to the model. Write the resulting case version into the journey in the same transaction.

For new channel clients create `POST /v2/channel/turn` with a channel-specific bearer and the v1 turn fields plus a session reference. On successful link redemption return a new random 128-bit session reference. Store its digest as a channel_link row with destination prefixed by `session-` and expiry no later than five minutes or pass expiry. Validate the session against the bound customer and ticket on every read. Single-use redemption accepts only unprefixed destinations. Allow private intake and status only. Hand off all change requests to the guided WhatsApp path. Public social comments never invoke this route. For `/v2/voice/context` use the same binding and return only the safe fields in [14](14-channels.md). Voice and MCP never accept direct business actions.

For consent and booking simulations calculate time from the injected clock. The local session lasts 30 minutes from pass issuance. Local permission expires with that session and never requires a real grant. Operator review writes a redacted event and advances the case version. A held booking is accessible only by its original ticket and resource.

### Replay and retention

- Deduplicate by source and event ID with a canonical SHA-256 body digest. Same ID and changed content returns 409. Same digest returns the previous safe result after rechecking scope. The dispatch ID is `subject|kind|milestone|channel`, where subject is ticket, incident plus customer, or order plus customer. Keep source out of this key so cron and n8n collide intentionally.
- For each transaction write case, evidence, event, ingress receipt and required dispatch rows together. Tick claims up to 20 due drafts in order. `DRAFT → HELD` for any missing gate. `DRAFT → SIMULATED` for local success. Unknown delivery becomes `REVIEW`, never an automatic retry. A human-verified send is logged with the existing `sent` operation. Campaign acceptance never means delivery.
- New case takeover invalidates all journey tokens, link codes and pending challenges for that case. Read the human lock before each channel response. Revoke all outstanding capabilities on PAUSED. Scope passes to the synthetic tester. Signed-in operator review is required for every new channel binding.
- For appointments offer the next three available aligned 10-minute slots between 10:00 and 18:00 IST Monday–Saturday, at least 30 minutes ahead. Resource is `supervisor`, `technician` or `pickup`. Expire holds after two minutes before checking uniqueness. One hold per ticket. A second claimant receives 409 and refreshed slots. Confirm only after a matching booking read-back. Mark local bookings “simulated”. A failed booking leaves the ticket due time unchanged.
- Retain redacted upgrade rows only for the [baseline retention period](07-cost-and-operations.md). Purge dependent rows before cases. Preserve existing case records on feature rollback. Never downgrade by dropping tables.
