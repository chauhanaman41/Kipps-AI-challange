# Sahyog submission verification

Node 24.11.0 on Windows. Local execution with the existing dependency installation (`₹0` spend, live adapters disabled by default). See [submission-evidence.md](docs/submission-evidence.md) for the complete `H001`–`H116` capability matrix and gate verdicts.

## 22 December 2026 · Final submission build (`schema: "4"`, `H001`–`H116`, Kipps Contacts & Campaign adapters)

| Command or check | Observed |
| --- | --- |
| `npm.cmd test` | **77 passed, 0 failed, 0 skipped** (`duration_ms 1604.4115`) |
| `npm.cmd run clinic:verify` | **`C01`–`C20` all `PASS`** |
| `npm.cmd run clinic:eval` | **122/122 Cold + 122/122 Warm** (`warmCacheHitsObserved: 29`; `devanagari: 5/5`, `telugu: 5/5`, `latinOnly: 37/37`) |
| `npm.cmd run clinic:submission` | **`ok: true`**, `capabilitiesExpected: 116`, **`232/232` paired `ok`/`deny` cases passed**, `0` failed; `threeStepFixture`: `happy` (`sentCount: 1, stage: "BOOKED", followup: "DELIVERED"`), `consentWithdrawn` (`sentCount: 0`), `humanOwned` (`sentCount: 0`), `billingDisabled` (`sentCount: 0`) |
| Local `workerd` v4 boot check | `{"ok":true,"schema":"4","capabilities":116,"clinicians":6}` |
| `wrangler deploy --dry-run --config wrangler.clinic.jsonc` | Exit 0; `1370.74 KiB / gzip: 253.28 KiB`, 3 static assets from `public/clinic` |
| Playwright Clinic v4 Desk UI (`1440×960` & `390×844`) | `capabilities: 116` (`core: 38`, `sim: 72`, `provider: 6`), `0` horizontal overflow, `0` console/page/request errors; subject switcher, Integrations drain, Diagnostics keyboard nav, Reception RBAC hiding, logout |
| `node scripts/check-desk.mjs` (Northstar regression) | `Width 1440 overflow 0`, `Width 390 overflow 0`; passed login, pass, tracking, confirmation, guided start, 15 scenarios, logout |
| Isolated v4 backup/restore rehearsal (`VACUUM INTO`) | `PRAGMA integrity_check = ok`, `schema = "4"`, `enquiry.owner = "HUMAN"`, `clinic_work.state = "OPEN"`, `integration_job.status = "HELD" (VISIT_MISSING)`, `delivery_event.state = "DELIVERED"` preserved |

### Live Hosted `v4` Deployment & Kipps Prep (22 December 2026, `₹0` spend)

- **Pre-migration backup:** `.local/pre-v4-backup/clinic-export-v2-20261222T041403Z.json` (`6182` bytes, SHA-256 `24440C011E64D9B574A8EBC90F498684640FC5742C69EA672836BDC8D0A2C2B9`, `schema: "2"`).
- **Kipps API prep (zero credits):** `/test/` HTTP `200`; all 5 Contacts custom fields created & verified (`ri_ref`, `ri_service`, `ri_stage`, `ri_visit_ist`, `ri_followup`, `type: "text"`); `available_credits: 988.0` before and `988.0` after.
- **Secrets uploaded:** `KIPPS_DEVELOPER_KEY`, `KIPPS_ORG_ID` via encrypted stdin (`KIPPS_TRIGGER_URL` and `CLINIC_TEST_RECIPIENT` still pending).
- **Worker deployed:** `resolveiq-sahyog-clinic` Version `9900018c-34bb-4226-8960-a3d2896cd0d4` with `CONTACT_SYNC=0`, `FOLLOWUP_SEND=0`, `DEMO_ACCELERATED=0`, `MAX_LIVE_SENDS=0`.
- **Observed live checks:** `/health` HTTP `200` (`schema: "4"`, `mode: "PAUSED"`, `externalDelivery: "DISABLED_LOCAL_ONLY"`, `demoMode: false`); row counts matched pre-migration backup (`enquiries: 4, visits: 2, tasks: 6, profiles: 1, testers: 6`); anonymous `GET` `/clinic/desk`, `/clinic/hospital/view`, `/clinic/hospital/capabilities`, `/clinic/integrations/status` → `401`; unauthenticated webhooks → `401`; authenticated paused webhooks → `503`; `capabilitiesCount: 116`; `contactSyncEnabled: false`, `followupSendEnabled: false`, `demoAccelerated: false`, `maxLiveSends: 0`.

### Offline `clinic:demo` Wiring & Network-Isolated Verification (22 December 2026, `₹0` spend)

- **Change:** Updated [`scripts/clinic-demo.mjs`](scripts/clinic-demo.mjs) with a loopback-only `globalThis.fetch` guard, in-memory `createFakeKippsProvider` (`coveredZeroCost: true`), ephemeral simulated `CONTACT_SYNC`/`FOLLOWUP_SEND`/`DEMO_ACCELERATED` flags (zero real credentials, zero external calls), and `demoAccelerated: true` on its 60s tick so the interactive Desk can run the offline `SIMULATED` 3-step flow. Production `wrangler.clinic.jsonc` and hosted Worker were **not** modified.
- **Observed network-isolated runs (synthetic fixtures only, not live WhatsApp):**
  - `node --check scripts/clinic-demo.mjs`: Exit 0.
  - `node --test test/clinic-contacts.test.mjs test/clinic-dispatch.test.mjs test/clinic-hospital.test.mjs`: **7 passed, 0 failed, 0 skipped** (`duration_ms 341.9022`).
  - `npm.cmd run clinic:verify`: **`C01`–`C20` all `PASS`**.
  - `npm.cmd run clinic:eval`: **122/122 Cold + 122/122 Warm** (`warmCacheHitsObserved: 29`; `devanagari: 5/5`, `telugu: 5/5`, `latinOnly: 37/37`).
  - `npm.cmd run clinic:submission`: **`ok: true`**, `capabilitiesExpected: 116`, **`232/232` paired `ok`/`deny` cases passed**, `0` failed; `threeStepFixture`: `happy` (`sentCount: 1, stage: "BOOKED", followup: "DELIVERED"`), `consentWithdrawn` (`sentCount: 0`), `humanOwned` (`sentCount: 0`), `billingDisabled` (`sentCount: 0`).
- **Live checks still blocked (production left `PAUSED`):** Template `sahyog_demo_reminder` is `In review`; Auto Reply is `OFF`; Agent 1 retains `resolve_support` and `assign_to_human_agent`; Agent 2 has no `GeminiKey`; Meta shows `"Missing valid payment method"`; raw template language code (`en` vs `en_US`) awaits post-approval check.

Live `SAVE` / `ACTION` / `FOLLOW-UP` supervised 2nd-phone delivery (`KIPPS_TRIGGER_URL`, `CLINIC_TEST_RECIPIENT`, approved utility template, Campaign trigger, active 24h window) and blurred demo video remain pending.

## Previous v2 baseline

| Command or check | Observed |
| --- | --- |
| npm test | 70 passed, zero skipped |
| npm run clinic:verify | C01 through C20 passed |
| npm run clinic:eval | 122 cold and 122 warm passed, 29 warm hits |
| Public FAQ subset by input script | Devanagari 5/5, Telugu 5/5, Latin 37/37 on both runs |
| Isolated clinic demo root | HTTP 200 |
| Local Wrangler and npm run smoke on loopback | 30 samples, p95 14.42 ms, v2 verified, PAUSED restored |

Warm results now count only after parity assertions. Script categories describe fixture inputs. They cannot measure translation quality or live language handling. The smoke latency belongs to the legacy Worker. Windows initially locked disposable cache metadata during cleanup after the smoke assertions.

Live Kipps, phone, billing, hosted migration and operator delivery remain unverified. [Submission checklist](docs/submission.md)

## Previous reports

# ResolveIQ · Test & Verification Report

## 16 December 2026 · Sahyog hosted deployment

57/57 Node tests passed, zero skips. clinic:verify passed C01–C10. Hosted checks passed for root, health, anonymous desk rejection, absent demo login, paused webhook rejection, slot offer, hold, confirmed synthetic booking, handoff and subsequent empty SILENT reply. A later health read included a scheduler tick. A two-field consult request returned OFFER_SLOTS. Kipps retained the prompt after reload and the function editor showed POST, the correct URL, populated custom header and text/pass schema. Free balance was 994 before and after configuration. Auto Reply disabled and Worker PAUSED. No end-to-end WhatsApp message, manual takeover in Inbox, Meta billing reconciliation or outbound delivery verified. See [operator instructions](docs/19-clinic-live.md).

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

# Credential handoff recheck — 15 December 2026

- `npm.cmd test`: 38 passed, zero failed, zero skipped.
- Remote `/health`: HTTP 200. Initial sandbox DNS lookup failed; the authorized network retry succeeded.
- `scripts/kipps-key.ps1`: PowerShell parser check passed. Credential destination is Git-ignored.
- Not run: authenticated Kipps credential check, live agent configuration, WhatsApp delivery, grant coverage verification. No supplied developer key was used, and no paid service or messaging action was initiated.


---

## Sahyog Demo Clinic Appointment CRM · Observed Verification (2026-12-16)

All baseline Northstar tests plus isolated clinic unit, HTTP, ownership, and recovery checks run locally with `mode = PAUSED`, external network calls disabled/blocked (`₹0` spend), and synthetic tester aliases `A–E`.

- `npm.cmd test`: **57 passed, 0 failed, 0 skipped** (`duration_ms 1032.3966`)
  - Baseline Northstar v1 & v2 suites: 38 tests passed (untouched routes & contracts)
  - Clinic suites (`clinic-save.test.mjs`, `clinic-booking.test.mjs`, `clinic-tasks.test.mjs`, `clinic-http.test.mjs`, `clinic-ownership.test.mjs`, `clinic-recovery.test.mjs`): 19 tests passed covering Stage A–C workflows, concurrency races, RBAC `403`, rate limiting `429`, 8 KiB body cap `413`, CSP/`no-store`/no-CORS headers, multilingual clinical handoff & `HUMAN` lock, PID scheduler lock, and isolated backup/restore.
- `npm.cmd run clinic:verify`: **Exit 0**, scenarios **C01–C10: PASS** (`desk` intake, idempotency, pass isolation, hold/challenge/code redaction, concurrent race, restart persistence, supervisor block & move/cancel, human handoff lock, `DAY_BEFORE`/consent/`STOP`, `NO_SHOW` 15m gate + correction, `verifyReport`/`approveRecall`/`BOOK AGAIN`, and HTTP hardening).
- `npm.cmd run clinic:init`: Exit 0, initialized `.local/clinic/desk.sqlite` (`schema: "1"`, `mode: "PAUSED"`) and protected `.local/clinic/secrets.json`.
- `npm.cmd run clinic:backup`: Exit 0, `integrity: "ok"`, SHA-256 manifest recorded in `.local/backups`.
- `npm.cmd run clinic:restore-check`: Exit 0, `integrity: "ok"`, `modeAfterRestore: "PAUSED"`, `activeSessionsAfterRestore: 0`, `openSlotsTodayConsult: 11` (original DB untouched).
- `npx.cmd --no-install wrangler deploy --dry-run --config wrangler.clinic.jsonc`: Exit 0, `3` static files bundled from `public/clinic`, `195.26 KiB / gzip: 38.59 KiB` (`env.CLINIC_STORE`, `env.ASSETS`).
- Local Wrangler Durable Object runtime test (`wrangler dev --local --config wrangler.clinic.jsonc` against temp state): `GET /health` HTTP 200 (`mode: "PAUSED"`), `GET /` HTTP 200, `POST /clinic/session` & `GET /clinic/desk` OK.
- Headless Chrome UI check against `clinic:demo` (`1440x900` & `390x844`): **0 console errors, 0 page errors, 0 horizontal overflow** across demo login, simulator booking flow, supervisor schedule block, fake clock `+1d`, detail drawer/close, keyboard tabbing, and sign-out.
- Original Northstar sanity check (`wrangler dev --local` clean state + `npm.cmd run smoke`): `ok: true`, `30` samples (`min 19.49ms, p95 29.15ms, max 32.27ms`), `v2Verified: true`, `modeRestored: "PAUSED"`.
- **Skipped / Live-Only Items (Not Run Here)**: Live `wrangler deploy`, live Kipps WhatsApp Cloud API / Flow / Voice / Campaign / KB wiring (`₹0` policy & account gate).

## Clinic follow-up review · 16 December 2026

57 Node tests passed without skips. The clinic verifier passed C01–C10 after separating simulator scenarios from the normal desk restart. The original verifier expected demo login to return 404 even when running with demo access enabled. The final check restarts in normal mode and verifies both demo login and simulator exclusion. Authenticated paused webhook requests return 503 with SILENT. Handoff and subsequent empty replies were exercised with local HTTP. New passes expire within 30 minutes. Multi-day scenarios renew identity.

The clinic Wrangler dry run bundled three assets and the Durable Object. Existing snapshot integrity passed with no visits or enquiries, restored PAUSED and zero active sessions. Client JavaScript syntax passed. No fresh visual walkthrough, remote clinic deployment, real WhatsApp delivery or patient data validation in this review. The numbered automated scenarios differ from the manual walkthrough. Follow-ups are local tasks.

---

## Sahyog Clinic v2 Upgrade · 6 Components, 122 Evals & C01–C20 Verification (16 December 2026)

Implemented the hardened 6-component v2 clinic pipeline (`guard-input`, `public-cache`, `public-facts`/`rag`, `guard-output`, `metrics`, `fixtures/clinic/evals.jsonl` + `scripts/clinic-eval.mjs`), schema migration `v1 -> v2` (`clinic_profile`, `clinic_thread`, `clinic_turn`, `clinic_work`, `clinic_inbound`, `clinic_metric`, `clinic_trace`), `SAHYOG-R1` persona fixture (`clinic:persona`), updated Clinic Desk tabs (**People & History**, **Staff Requests**, **Diagnostics**), and 4 new `node:test` suites with external network delivery disabled (`₹0` spend).

### Observed Local Verification Results

- `npm.cmd test`: **70 passed, 0 failed, 0 skipped** across all Northstar v1/v2 suites and Clinic suites (`clinic-save`, `clinic-booking`, `clinic-tasks`, `clinic-http`, `clinic-ownership`, `clinic-recovery`, `clinic-profile`, `clinic-context`, `clinic-work`, `clinic-boundaries`).
- `npm.cmd run clinic:eval`: **122/122 passed Cold + 122/122 passed Warm** (`warmCacheHitsObserved: 29`, Cold vs Warm semantic & DB parity verified across `public` 47, `continuity` 15, `identity` 25, `output_validation` 15, `cache` 10, and `observability` 10).
- `npm.cmd run clinic:verify`: **Exit 0, Scenarios C01–C20: PASS**, including v2 identity/HMAC enrollment, Section 8 Riya walkthrough & two-booking disambiguation, deduplicated `clinic_work` lifecycle & `409` version conflicts, `HUMAN` takeover silence & mute/resume, streaming `413` / compression `415` / duplicate-escaped-key `400` boundaries, concurrent hold race & `guard-output` rollback, isolated `v1 -> v2` double migration & fault rollback (`schema` kept at `'1'`), automated `clinic-backup` + `clinic-restore-check`, and headless Chromium checks (`1440x960` and `390x844`: 0 overflow, 0 console/page errors, private phone exclusion, and sign-out).
- `npm.cmd run clinic:persona -- --seed-only`: Seeded `SAHYOG-R1` (Riya Mehta & Kabir Rao) with deterministic synthetic slots and consented history cleanly.
- `node scripts/clinic-rag-demo.mjs "Where do I park?" "Parking" "wheelchair entrance" "lab hours" "parking and entrance" "cafeteria"`: Exact 6-line `miss` -> `hit` -> `access` -> `lab` -> `bypass` -> `bypass` parity.
- `node scripts/check-desk.mjs`: Passed Northstar Desk regression suite (`0` overflow at `1440` and `390`).
- `npx.cmd --no-install wrangler deploy --dry-run --config wrangler.clinic.jsonc`: Bundled `1134.86 KiB / gzip: 197.04 KiB` and 3 static assets (`public/clinic`) cleanly.
- Local `wrangler dev --local --config wrangler.clinic.jsonc` DO integration check (isolated temp persist dir & local env file): Verified `GET /health` (`schema: "2"`, `mode: "PAUSED"`), `503` on paused `/clinic/v2/turn`, FAQ cache `miss` + `hit` (`cacheHits: 1, cacheMisses: 1`), Supervisor `/clinic/metrics` (`200` vs Reception `403`), `/clinic/enroll` (`200`), redacted `/clinic/export`, static asset CSP headers, and clean restore to `PAUSED`.

### Skipped / Pending Live Hosted Actions (Blocked Safely Before Unbacked Migration)

- **Hosted `wrangler deploy --config wrangler.clinic.jsonc` & Schema v1 -> v2 Live DO Migration**: Not executed automatically because read-only inspection of `resolveiq-sahyog-clinic` confirmed the live Worker is at `schema: "1"`, `mode: "PAUSED"` without `CLINIC_IDENTITY_SECRET` provisioned (`wrangler secret list` shows only `CLINIC_RECEPTION_KEY`, `CLINIC_SIGNING_SECRET`, `CLINIC_SUPERVISOR_KEY`, `CLINIC_WEBHOOK_SECRET`). Per operator safety rules (`AGENTS.md` and `docs/19-clinic-live.md`), take a pre-migration recovery export using the local Supervisor key, run `npx.cmd --no-install wrangler secret put CLINIC_IDENTITY_SECRET --config wrangler.clinic.jsonc` interactively, and then deploy while kept `PAUSED`.
- **Hosted Kipps `clinic_support` v2 Switch & Supervised WhatsApp Test**: Pending hosted Worker update and owner dashboard configuration (update tool endpoint to `/clinic/v2/turn`, keep `Default Instructions` bounded, detach automatic `Assign to Human Agent`/`resolve_support` tools, keep `Auto Reply` off until single supervised test).
