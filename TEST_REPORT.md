# ResolveIQ · Test & Verification Report

## 14 December 2026 · Local release verification

- `npm.cmd test` reported 38 passed, zero failed. Node also discovers fixture and helper modules, so this count is runner entries.
- A fresh Wrangler store on loopback port 18789 passed 30 probes with v2 verified. Final run minimum 14.84 ms, p95 21.61 ms and maximum 23.98 ms. Restored PAUSED and stopped the process.
- `node scripts/check-desk.mjs --capture` passed headless Chrome sign-in, pass issuance, tracking and explicit closure, cancellation confirmation, disputed refund handoff, guided intake, all 15 scenario executions and logout. A second run also verified that changing tester clears the earlier ticket and guided flow. No horizontal overflow on the final scenario view at widths 1440 and 390. The local video uses five timed browser captures. It shows synthetic results only.
- n8n 2.50.9 imported the test workflow. The first CLI run failed because Schedule Trigger is not a CLI starting node. Added a manual start to the disposable copy and verified one authenticated POST to the loopback lab with HTTP 200. The scheduled workflow export is unchanged. A separate run of `node scripts/check-n8n.mjs --schedule` activated the one-minute schedule only in a disposable local n8n database, verified two authenticated HTTP 200 responses 59.912 seconds apart, then stopped the local daemon. Hosted credential binding remains untested.
- No external messages, hosted deployments or paid adapters were activated. Live checks L1–L4, grant eligibility and external provider billing remain unverified.

## Follow-up verification on 13 December 2026

The original suite passed before new regression cases exposed stale closure proof and confirmation eligibility gaps. After corrections, five consecutive `node --test` runs each reported 24 passed and zero failed. Node counts the support module among those 24. Added coverage includes changed payment data, mismatched order, expired return eligibility and stale tracking and refund records. T06 checks the return version increment and subsequent closure. T04 checks one normal reply and one silent duplicate regardless of asynchronous completion order.

The final local Wrangler smoke run on loopback port 18787 used isolated storage. It passed with 30 samples, minimum 13.40 ms, p95 22.39 ms and maximum 25.12 ms. The smoke script restored PAUSED and the local test process stopped. These are local timings only. This review did not independently repeat the process-restart demonstration, browser interaction, hosted deployment, live n8n or Kipps delivery checks.

## Earlier build report

Observed local verification results for the Northstar Electronics ResolveIQ implementation (`node` v24.11.0, `wrangler` 4.173.1).

## 1. Local Automated Unit & Policy Tests (`npm.cmd test`)

- **Command**: `npm.cmd test` (`node --test`)
- **Environment**: Local Node 24 in-memory `node:sqlite`, deterministic UTC clock (`2026-12-13T08:00:00Z`), deterministic test ID/nonce helpers, zero external network requests.
- **Result**: **22 passed, 0 failed** across `test/schema-and-tracking.test.mjs`, `test/acceptance.test.mjs`, and `test/http-and-security.test.mjs`.

| Test IDs | Environment | Scope Verified | Outcome |
| --- | --- | --- | --- |
| Schema & Seed | Local `node:sqlite` | Migration 1 DDL, 5 customers (`A`–`E`), 15 orders (`NS-101`–`NS-110`, `NS-201`–`NS-205`), 16 ledger rows, 0 initial cases/returns/passes, default `PAUSED` mode | PASS |
| `T01`–`T28` | Local `node:sqlite` + `StoreCore` | Deterministic policy evaluation, dynamic ticket/pass/nonce generation, single-use confirmation challenge, bare `YES` non-mutation, atomic cancel/return effects + read-back verification, concurrency & restart replay (`T04`), expired/wrong/foreign/stale version non-mutation (`T05`), 7-day return & reopen boundaries (`T07`, `T17`), ledger/dispute/high-value routing (`T08`–`T10`), indistinguishable foreign/missing order replies (`T11`), immediate priority-2 handoffs (`T12`, `T13`), 10s receipt deduplication & 2-strike loop guard (`T14`), fault injection & `503` outage handling (`T15`), stalled/old/shipped/broken-link escalations (`T16`), proof-gated operator commands (`T18`, `T19`), concurrent deadline ticks & catch-up (`T20`, `T21`), 24h inbound window holds (`T22`), 5-customer `OFFLINE` incident grouping & restore (`T23`, `T24`), prompt injection immunity (`T25`), `en`/`hi`/`te`/voice handling (`T26`), evidence contradiction & failed replacement proof invalidation (`T27`), timer vs in-flight confirmation (`T28`) | PASS |
| `S1`–`S3` (HTTP & Workflow) | Local HTTP router | Fail-closed `503` on missing/blank/reused secrets, `401`/`403` role auth, `405`/`404`/`400`/`413` (>8 KiB streaming abort)/`415`, `LOCAL_ONLY` gate, `12/pass/min` & `12/invalid/min` rate limits, `PAUSED` pass/challenge revocation, `409` version conflicts & idempotent `requestId`, CSP/allowlist, sanitized `workflows/deadlines.json`, loopback guard in `scripts/smoke.mjs` | PASS |

## 2. Local Wrangler Durable Object & HTTP Smoke Tests (`npm.cmd run dev` + `npm.cmd run smoke`)

- **Commands**: `npm.cmd run dev` (`wrangler dev --local --ip 127.0.0.1 --port 8787`) and `npm.cmd run smoke` (`node scripts/smoke.mjs`)
- **Environment**: Local Miniflare/Workerd with embedded Durable Object SQLite (`Store`) and static asset binding (`public/`), `.dev.vars` (`LOCAL_ONLY=1`).
- **Observed Smoke Output** (`2026-12-13T08:54:44.381Z`):
  - `GET /health` -> `200 {"ok":true}`
  - Static assets (`/`, `/index.html`, `/desk.mjs`, `/desk.css`) -> `200` with CSP & `nosniff`; `GET /.dev.vars` -> `404`
  - `S1`–`S4`: Auth/cross-role (`401`/`403`), `405`/`404`/`400`/`413`/`415`, `PAUSED` blocking `/v1/turn` (`503`) while `/local/turn` tracks `NS-101`, foreign pass `B` isolation, HTML-escaped note (`<script>...`), `409` stale version, idempotent `requestId`, `/v1/tick` updating `lastTick`
  - `S6` latency (30 read-only `/v1/turn` probes across `A`–`E`): `minMs: 16.37`, `p95Ms: 20.69`, `maxMs: 22.72` (under 2000 ms target)
  - Mode cleanly restored to `PAUSED`.
- **Observed `S7` Reboot & Cron Check** (`2026-12-13T08:53Z`):
  - Created `QUEUED` case `RI-92D4C393FB4C` via `/local/turn`, triggered `/cdn-cgi/local/scheduled` (`200`), killed and restarted `wrangler dev --local`.
  - Post-reboot: `GET /ops/cases/RI-92D4C393FB4C` retained `QUEUED` state, `GET /ops/queue` retained `lastTick`, replay returned `SILENT`, and customer `C` received an isolated ticket `RI-E8DFB0F08CD6`.

## 3. Skipped / Not Run Checks (Require External Credentials or Grant Coverage)

| Gate | Status | Reason |
| --- | --- | --- |
| Hosted Cloudflare Workers deploy (`wrangler deploy`) | SKIPPED | Local-only verification rule (`AGENTS.md`); no remote deployment performed |
| Live Kipps Dashboard Preview & WhatsApp (`L1`–`L4`) | SKIPPED | Requires verified selected-developer Kipps workspace, grant balance confirmation, and dedicated test number per `docs/07-cost-and-operations.md` |
| External n8n daemon (`n8n@2`) runtime import test | SKIPPED | Sanitized workflow export `workflows/deadlines.json` verified structurally in unit tests; local n8n process not installed/started |

## 4. Upgrade Implementation & Regressions (`U01`–`U14`, 15 Scenarios, Voice/MCP/Channels)

- **Observed Execution**: `2026-12-13T12:21Z` (UTC) / `17:51 IST`
- **Unit & Integration Command**: `npm.cmd test` (`node --test`) — **37 passed, 0 failed** across `test/schema-and-tracking.test.mjs`, `test/acceptance.test.mjs`, `test/http-and-security.test.mjs`, `test/upgrade.test.mjs`, `test/journeys.test.mjs`, and `test/channels.test.mjs`.

| Test Suite | Environment | Scope Verified | Outcome |
| --- | --- | --- | --- |
| `U01`–`U14` (`test/upgrade.test.mjs`) | Local `node:sqlite` + HTTP router | v1->v2 idempotent migration & case preservation (`U01`), stale tap/version/ledger change non-mutation (`U02`), empty lookup & abandoned expiry (`U03`–`U04`), cross-channel link & human lock (`U05`), concurrent slot race/2m hold expiry/conflict-safe reschedule (`U06`), event deduplication & permission/cutoff/PAUSED holds (`U07`–`U08`), takeover silence/voice fallback/forged evidence `403`/`400`/incident restore suppression (`U09`–`U14`) | PASS |
| 15 Scenarios (`test/journeys.test.mjs`, `test/fixtures/journeys.mjs`) | Isolated in-memory `node:sqlite` per profile | `shop`, `upi`, `repair`, `courier`, `travel`, `family`, `local-shop`, `housing`, `network`, `college`, `event`, `personal`, `staff`, `retention`, `sales` (happy path, missing permission hold, repeated event, restart) | PASS |
| Voice/Chat & MCP (`test/channels.test.mjs`) | Local `node:sqlite` + `@modelcontextprotocol/sdk` | All 6 voice/chat fixtures in `en`/`hi`/`te`; `/v2/mcp` Streamable HTTP `tools/list` & `tools/call` (`case_summary`, `order_status`, `slot_list`) scoped to bound voice session + permission; `/v2/flow/step` deterministic UUIDv8 derivation | PASS |
| Wrangler v1->v2 Smoke (`npm.cmd run smoke`) | Local `wrangler dev --local` (`2026-12-13T12:21:20.896Z`) | Live DO SQLite v1->v2 migration preserving existing case `RI-92D4C393FB4C`, `v2Verified: true` (`/v2/journey/start`, `/v2/flow/step`, `/v2/evidence`, `/v2/mcp` in `workerd`), 30 probes (`minMs: 14.39`, `p95Ms: 22.85`, `maxMs: 28.68`), mode restored to `PAUSED` | PASS |
| Live Kipps Flow/Voice/Campaigns/Embeds | Kipps Cloud | Not executed locally; paid/external adapters kept disabled (`LOCAL` profile only) | SKIPPED |

## Hosted verification on 14 December 2026

See [the live deployment record](docs/18-live-status.md). Required secret rotation fixed health to HTTP 200. Auth checks, synthetic tracking and explicit closure, guided intake and Flow resume passed remotely. The automatic scheduled tick advanced. Restored PAUSED. Live Kipps delivery remains unverified.

