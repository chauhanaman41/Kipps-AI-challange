# ResolveIQ · Sahyog Clinic Submission Evidence

**Generated:** 2026-12-22 (IST / UTC `2026-12-22T04:08Z`)  
**Git Base Revision:** `734ac78` (+ uncommitted local v3/v4 final-submission changes — commit before final URL submission)  
**Target Environment:** Local Node `v24.11.0`, `wrangler 4.173.1`, isolated SQLite / Miniflare Durable Object  
**Production Spend Delta:** **₹0 (user-reported, not a current balance check)** — all live external adapters and paid services remain disabled by default; current Kipps, Meta, Gemini, and Cloudflare balances have not been re-verified.

> [!IMPORTANT]
> **Organizer Gate, Honest Submission & Clinical Boundary:** Automated local fixtures do **not** prove live WhatsApp delivery, template approval, quality rating, organizer acceptance, or clinical readiness. All 116 capabilities (`H001`–`H116`) run strictly on fictional records.
>
> **Can an honest submission be made now?**
> - **Conditional only (not confirmed to qualify):** A clearly labeled local/hybrid package (hosted `v4` Worker infrastructure at `schema: "4"`, `PAUSED`, flags `"0"` + offline verified `SAVE`/`ACTION`/`FOLLOW-UP` fake-provider proofs + `232/232` synthetic `H001`–`H116` cases + transparent blocker disclosure) can be submitted **only if the organizer explicitly accepts simulated/local evidence**. We do **not** know or claim that simulated evidence qualifies.
> - **No — NOT as a live end-to-end WhatsApp delivery claim:** live `SAVE`/`ACTION`/`FOLLOW-UP` on a real phone remains **`BLOCKED`** pending the items in Section 3 below. Current provider balances and live delivery are **not** claimed as verified.

## 1. Gate Verdicts

| Gate | Scope | Local Fixture Status | Live Hosted Status | Notes |
| --- | --- | --- | --- | --- |
| **SAVE** | Enquiry persisted + Kipps Contact projection (`ri_ref`, `ri_service`, `ri_stage`, `ri_visit_ist`, `ri_followup`) | **LOCAL PASS** (`test/clinic-contacts.test.mjs`, `threeStepFixture`) | **BLOCKED (Ready to test)** | Hosted `v4` deployed (`PAUSED`, `CONTACT_SYNC=0`), all 5 custom fields created, `KIPPS_DEVELOPER_KEY` & `KIPPS_ORG_ID` uploaded. Awaits `CONTACT_SYNC=1` + 2nd-phone run. |
| **ACTION** | Exact `BOOK <code>` confirmation -> single visit + prep + updated Contact stage (`BOOKED`) | **LOCAL PASS** (`C01`–`C20`, `threeStepFixture`) | **BLOCKED (Ready to test)** | Hosted `v4` deployed (`9900018c-34bb-4226-8960-a3d2896cd0d4`) with full `v2 -> v4` row parity. Awaits supervised 2nd-phone run. |
| **FOLLOW-UP** | Separate delayed reminder (`DEMO_REMINDER` +2m behind `DEMO_ACCELERATED`) -> single send + monotonic `DELIVERED` receipt; zero sends on consent withdrawn, `HUMAN` lock, or billing disabled | **LOCAL PASS** (`test/clinic-dispatch.test.mjs`, `threeStepFixture`) | **BLOCKED** | `KIPPS_TRIGGER_URL`, `CLINIC_TEST_RECIPIENT`, approved utility template (`KIPPS_TEMPLATE_ID`), active 24h window, and supervised 2nd-phone run still pending. |
| **CMS Assumption** | Whether Kipps Contacts custom fields + Workflow Campaign satisfy the organizer's "CMS" criterion | **User-reported (written proof not yet archived)** | **UNVERIFIED (user-reported)** | User reported CMS & coverage confirmation on 2026-12-22; written organizer proof is **not yet archived** and was not independently verified here. |

## 2. Observed Verification Results (Post-Edit Sweep)

| Command / Check | Observed Result |
| --- | --- |
| `npm.cmd test` | **77 passed, 0 failed, 0 skipped** (`duration_ms 1604.4115`) |
| `npm.cmd run clinic:verify` | **`C01`–`C20` all `PASS`** |
| `npm.cmd run clinic:eval` | **122/122 Cold + 122/122 Warm** (`warmCacheHitsObserved: 29`; `devanagari: 5/5`, `telugu: 5/5`, `latinOnly: 37/37`) |
| `npm.cmd run clinic:submission` | **`ok: true`**, `capabilitiesExpected: 116`, **`232/232`** paired `ok`/`deny` cases passed, `0` failed |
| `threeStepFixture.happy` | `sentCount: 1`, `stage: "BOOKED"`, `followup: "DELIVERED"` |
| `threeStepFixture.consentWithdrawn` | `sentCount: 0`, `stage: "BOOKED"` |
| `threeStepFixture.humanOwned` | `sentCount: 0`, `stage: "BOOKED"` |
| `threeStepFixture.billingDisabled` | `sentCount: 0`, `stage: "BOOKED"` |
| Local `workerd` v4 boot check | `{"ok":true,"schema":"4","capabilities":116,"clinicians":6}` |
| `wrangler deploy --dry-run --config wrangler.clinic.jsonc` | Exit 0; `1370.74 KiB / gzip: 253.28 KiB`; 3 assets from `public/clinic` |
| Playwright Clinic v4 Desk UI (`1440×960` & `390×844`) | `capabilities: 116` (`core: 38`, `sim: 72`, `provider: 6`); `0` overflow, `0` console/page/request errors; subject switcher, Integrations drain, keyboard Diagnostics nav, Reception RBAC hiding, logout |
| `node scripts/check-desk.mjs` (Northstar regression) | `Width 1440 overflow 0`, `Width 390 overflow 0`; passed login, pass, tracking, confirmation, guided start, 15 scenarios, logout |
| Isolated v4 backup/restore rehearsal (`VACUUM INTO`) | `PRAGMA integrity_check = ok`, `schema = "4"`, `enquiry.owner = "HUMAN"`, `clinic_work.state = "OPEN"`, `integration_job.status = "HELD" (VISIT_MISSING)`, `delivery_event.state = "DELIVERED"` preserved |

## 3. Live Hosted `v4` Deployment & Remaining Pending Items

- **Pre-Migration Backup (git-ignored):** `.local/pre-v4-backup/clinic-export-v2-20261222T041403Z.json` (`6182` bytes, SHA-256 `24440C011E64D9B574A8EBC90F498684640FC5742C69EA672836BDC8D0A2C2B9`, `schema: "2"`, `enquiries: 4`, `visits: 2`, `tasks: 6`, `profiles: 1`, `testers: 6`).
- **Hosted Worker (`https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/`):** Deployed Version `9900018c-34bb-4226-8960-a3d2896cd0d4` (`schedule: */2 * * * *`, startup `26 ms`, upload `1370.74 KiB / gzip: 253.28 KiB`).
- **Live `/health`:** HTTP `200`, `schema: "4"`, `mode: "PAUSED"`, `externalDelivery: "DISABLED_LOCAL_ONLY"`, `demoMode: false`.
- **Live Migration Parity:** `enquiries: 4`, `visits: 2`, `tasks: 6`, `profiles: 1`, `testers: 6`, `blocks: 0`, `permissions: 0`, `workItems: 0` (exact match to pre-migration backup).
- **Live Security & Capability Checks:** Anonymous `GET` `/clinic/desk`, `/clinic/hospital/view`, `/clinic/hospital/capabilities`, `/clinic/integrations/status` → `401`; unauthenticated `POST` `/clinic/v1/turn`, `/clinic/v2/turn` → `401`; authenticated `POST` `/clinic/v1/turn`, `/clinic/v2/turn` while `PAUSED` → `503`; Supervisor `capabilitiesCount: 116`; `contactSyncEnabled: false`, `followupSendEnabled: false`, `demoAccelerated: false`, `maxLiveSends: 0`.
- **Kipps Workspace Prep (Point-in-Time Historical Check, Not Current Balance):** Earlier on 2026-12-22 (before template submission), `/test/` returned HTTP `200`, 1 `Free` org (`4802b910-****-****-****-********bbf8`, `whatsapp_integration_allowed: true`, trial end `2027-01-14T08:42:42.992422`) had `available_credits: 988.0` before and after creating the 5 custom fields (`ri_ref`, `ri_service`, `ri_stage`, `ri_visit_ist`, `ri_followup`, `type: "text"`). **Current** Kipps, Meta, Gemini, and Cloudflare balances have **not** been re-verified.
- **Hosted Secrets Present:** `CLINIC_IDENTITY_SECRET`, `CLINIC_RECEPTION_KEY`, `CLINIC_SIGNING_SECRET`, `CLINIC_SUPERVISOR_KEY`, `CLINIC_WEBHOOK_SECRET`, `KIPPS_DEVELOPER_KEY`, `KIPPS_ORG_ID`.
- **Hosted Secrets Still Missing:** `KIPPS_TRIGGER_URL`, `CLINIC_TEST_RECIPIENT`.
- **Fallback Behavior:** Missing credentials, disabled flags (`CONTACT_SYNC`, `FOLLOWUP_SEND`), expired `LIVE_UNTIL_UTC`, exhausted `MAX_LIVE_SENDS`, unverified template quality, closed 24h window, withdrawn consent, or `HUMAN` ownership fail closed without outbound sends and keep durable jobs in `PENDING`/`HELD`/`REVIEW`/`UNKNOWN` state or route to the local `demo_inbox` when simulated.
- **Live Blocker Register (Do Not Bypass):**
  1. **Meta template review:** `sahyog_demo_reminder` (`Utility`, Meta label `"English"`) is currently **`In review`** — not approved, quality rating unobserved.
  2. **Meta `"Missing valid payment method"` warning (error `131042` risk):** Under Meta's Oct 1, 2026 pricing update, utility templates sent inside an open 24h customer-service window are billed per message (1,000/month free tier covers non-template service messages only). Meta's current Pricing page FEP section specifies **Click-to-WhatsApp (CTWA) ads** (do **not** assume a Facebook Page CTA qualifies); the user has a 2nd test phone, not a confirmed existing ad. No authoritative Meta guarantee proves FEP bypasses `"Missing valid payment method"`.
  3. **Template language code mismatch risk:** Meta shows `"English"` (maps to `en` in Meta's Cloud API table), while Kipps lists `"English (US)"`. [`config.mjs`](../src/clinic/integrations/config.mjs#L72-L96) coerces `KIPPS_TEMPLATE_LANG` outside `["en","hi","te"]` back to `"en"`. Confirm raw synced `language` via Kipps API once approved.
  4. **Agent tool isolation:** Kipps **Auto Reply** is **`OFF`**. **Agent 1** retains `resolve_support` and `assign_to_human_agent` (user declined deletion), and **Agent 2** has no `GeminiKey` (user declined attaching it). Kipps docs provide no reversible per-function detach toggle and no guarantee that `Duplicate` omits credentials/headers.
  5. **Pending secrets & config:** `KIPPS_TRIGGER_URL`, `CLINIC_TEST_RECIPIENT`, and Workflow Campaign inbound webhook trigger are not yet configured. Production Worker stays **`PAUSED`** with `CONTACT_SYNC=0`, `FOLLOWUP_SEND=0`, `DEMO_ACCELERATED=0`, `MAX_LIVE_SENDS=0`.
- **Offline `clinic:demo` Wiring & Verified Smoke Test (Simulated Only):** [`scripts/clinic-demo.mjs`](../scripts/clinic-demo.mjs) enforces a loopback-only `globalThis.fetch` guard, uses the in-memory `createFakeKippsProvider` (`coveredZeroCost: true`), ephemeral simulated `CONTACT_SYNC`/`FOLLOWUP_SEND`/`DEMO_ACCELERATED` config (zero real credentials, zero external calls), and `demoAccelerated: true` ticks. A demo-only hook in [`src/clinic/router.mjs`](../src/clinic/router.mjs) inside `/clinic/sim/turn` (unreachable in production where `!demoMode` returns `404`) now enqueues simulated `CONTACT_SYNC` and `DEMO_REMINDER` jobs. **Observed smoke test (fresh isolated DB/lock on `127.0.0.1:18801`, fictional alias `A`, `WA` `REMINDER` consent granted, simulated only):** `SAVE` (`OFFER_SLOTS` → `CONTACT_SYNC v1 DONE/CREATED`, `linksAfterSave: 1`) → `ACTION` (`BOOK_CONFIRMED` → `CONTACT_SYNC v4 DONE/PATCHED`) → clock `+15m` & 2 drains (`FOLLOWUP_SEND v2 DONE/ACCEPTED`, `CONTACT_SYNC v5 DONE/PATCHED` on 2nd drain, **`demoInboxCount: 1`**, `demoInboxSimulated: true` — **zero duplicate sends**). Note: `SIGTERM` on Windows does not run the JS lock-cleanup handler (stale PID locks are reclaimed on next launch); demo-only sender digest binds to fictional alias `A` only.
- **Correlation / Redaction:** Synthetic masked test references only (`PER-A1`..`PER-DEL1`, `CE-...`, `IJ-...`, `MRN-DEMO-...`). Zero raw phone numbers, API keys, webhook secrets, full org UUIDs, or real patient records committed.

## 4. Complete `H001`–`H116` Capability Matrix

Each row maps to an executable handler in [`src/clinic/hospital/registry.mjs`](../src/clinic/hospital/registry.mjs) and paired `ok` + `deny` cases in [`fixtures/clinic/hospital-cases.jsonl`](../fixtures/clinic/hospital-cases.jsonl).

| ID | Requested Behavior | Mode | Phase | Test Case IDs | Local Verdict | Status & Boundary Note |
| --- | --- | --- | --- | --- | --- | --- |
| H001 | Specialty-to-doctor search and filtering | Core | Phase A | `H001-OK, H001-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H002 | Doctor bio, qualifications, languages, and consultation mode lookup | Core | Phase A | `H002-OK, H002-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H003 | Real-time fee, package, and deposit transparency | Core | Phase A | `H003-OK, H003-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H004 | Insurance, corporate panel, and TPA eligibility checks | Sim | Phase A | `H004-OK, H004-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H005 | Pinned clinic/hospital branch maps and parking directions | Core | Phase A | `H005-OK, H005-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H006 | Operating hours, holiday notices, and emergency desk routing | Core | Phase A | `H006-OK, H006-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H007 | Pre-visit preparation instructions (fasting, hydration, medication holds) | Sim | Phase A | `H007-OK, H007-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H008 | Required document and ID checklists | Core | Phase A | `H008-OK, H008-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H009 | Multilingual chat with automatic language detection | Core | Phase A | `H009-OK, H009-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H010 | Voice-note transcription and intent extraction | Sim | Phase B | `H010-OK, H010-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H011 | OCR/photo intake for prior prescriptions, referrals, and lab slips | Sim | Phase B | `H011-OK, H011-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H012 | Native WhatsApp Flows intake forms (demographics, reason for visit) | Provider | Phase B | `H012-OK, H012-DENY` | **LOCAL PASS** | Local adapter `LOCAL PASS`; live provider check `BLOCKED` (awaiting credentials/entitlement) |
| H013 | New-patient vs. returning-patient EMR profile matching | Core | Phase B | `H013-OK, H013-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H014 | Family/dependent profile switching under one phone number | Core | Phase B | `H014-OK, H014-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H015 | Caregiver/attendant delegation with scoped permissions | Core | Phase B | `H015-OK, H015-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H016 | Second-opinion and specialist referral routing | Sim | Phase B | `H016-OK, H016-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H017 | Slot booking (in-person, teleconsult, home visit) | Core | Phase C | `H017-OK, H017-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H018 | Rescheduling with conflict checks and fee-policy rules | Core | Phase C | `H018-OK, H018-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H019 | Cancellation and refund/credit triggers | Core | Phase C | `H019-OK, H019-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H020 | Waitlist enrollment and automated slot-backfill offers | Provider | Phase C | `H020-OK, H020-DENY` | **LOCAL PASS** | Local adapter `LOCAL PASS`; live provider check `BLOCKED` (awaiting credentials/entitlement) |
| H021 | Digital OPD token generation | Core | Phase C | `H021-OK, H021-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H022 | Live queue-position and estimated wait-time updates | Core | Phase C | `H022-OK, H022-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H023 | "Running late / on my way" check-in nudges | Core | Phase C | `H023-OK, H023-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H024 | Doctor delay broadcasts and automatic slot shifts | Sim | Phase C | `H024-OK, H024-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H025 | Multi-department same-day itinerary bundling | Core | Phase C | `H025-OK, H025-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H026 | Recurring therapy/dialysis/chemo schedule booking | Sim | Phase C | `H026-OK, H026-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H027 | No-show follow-up and rebooking prompts | Provider | Phase C | `H027-OK, H027-DENY` | **LOCAL PASS** | Local adapter `LOCAL PASS`; live provider check `BLOCKED` (awaiting credentials/entitlement) |
| H028 | Calendar (.ics) invite and reminder delivery | Core | Phase C | `H028-OK, H028-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H029 | Walk-in pre-registration via QR code scan | Core | Phase C | `H029-OK, H029-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H030 | Slot-hold timers during payment/approval checkout | Core | Phase C | `H030-OK, H030-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H031 | Preference memory (preferred time windows, female/male clinician) | Core | Phase B | `H031-OK, H031-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H032 | Holiday/camp/vaccination drive registration | Core | Phase C | `H032-OK, H032-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H033 | Contactless QR/WhatsApp arrival check-in | Core | Phase C | `H033-OK, H033-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H034 | OTP, DOB, or MRN verification before exposing PHI | Sim | Phase B | `H034-OK, H034-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H035 | Pre-visit symptom, allergy, and current-med questionnaires | Sim | Phase B | `H035-OK, H035-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H036 | Guided red-flag screening (chest pain, stroke signs, severe dyspnea) | Sim | Phase B | `H036-OK, H036-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H037 | Immediate ER/ambulance escalation with location sharing | Sim | Phase B | `H037-OK, H037-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H038 | Nurse-triage routing with SLA timers | Sim | Phase B | `H038-OK, H038-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H039 | Consent capture for teleconsult, recording, and data sharing | Sim | Phase B | `H039-OK, H039-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H040 | Minor/pediatric guardian verification | Sim | Phase B | `H040-OK, H040-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H041 | Accessibility requests (wheelchair, interpreter, lift assistance) | Core | Phase B | `H041-OK, H041-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H042 | Language-preference lock for downstream staff notes | Core | Phase B | `H042-OK, H042-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H043 | Duplicate-patient merge flags for front-desk review | Core | Phase B | `H043-OK, H043-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H044 | Arrival-to-consult handoff alerts for nursing stations | Core | Phase B | `H044-OK, H044-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H045 | Waiting-room educational micro-cards | Core | Phase A | `H045-OK, H045-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H046 | Lab test and imaging slot booking | Core | Phase D | `H046-OK, H046-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H047 | Home-sample collection scheduling and phlebotomist tracking | Sim | Phase D | `H047-OK, H047-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H048 | Sample-collected and transit status updates | Sim | Phase D | `H048-OK, H048-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H049 | "Report ready" notifications | Provider | Phase D | `H049-OK, H049-DENY` | **LOCAL PASS** | Local adapter `LOCAL PASS`; live provider check `BLOCKED` (awaiting credentials/entitlement) |
| H050 | Auth-gated PDF report delivery or expiring portal links | Sim | Phase D | `H050-OK, H050-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H051 | Critical/panic-value escalation straight to ordering doctor + nurse | Sim | Phase D | `H051-OK, H051-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H052 | Repeat-test and trend-comparison alerts (e.g., HbA1c, TSH) | Sim | Phase D | `H052-OK, H052-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H053 | Radiology CD/PACS viewer link sharing | Sim | Phase D | `H053-OK, H053-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H054 | Rescheduling for missed fasting/prep compliance | Sim | Phase D | `H054-OK, H054-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H055 | Sample-rejection and re-draw coordination | Sim | Phase D | `H055-OK, H055-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H056 | Add-on test approval links before processing | Sim | Phase D | `H056-OK, H056-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H057 | Lab invoice and GST/tax receipt dispatch | Sim | Phase D | `H057-OK, H057-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H058 | Package-eligibility checks (annual health checks) | Sim | Phase D | `H058-OK, H058-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H059 | Post-consult e-prescription summary delivery | Sim | Phase D | `H059-OK, H059-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H060 | Pharmacy order placement (pickup or home delivery) | Sim | Phase E | `H060-OK, H060-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H061 | Generic/substitute approval requests (clinician-governed) | Sim | Phase E | `H061-OK, H061-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H062 | Out-of-stock alerts and alternative-branch routing | Sim | Phase E | `H062-OK, H062-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H063 | Delivery rider tracking and OTP handover confirmation | Sim | Phase E | `H063-OK, H063-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H064 | Refill requests with doctor-approval workflow | Sim | Phase E | `H064-OK, H064-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H065 | Dose, timing, and food-interaction reminders | Sim | Phase E | `H065-OK, H065-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H066 | Refill-runway alerts before supply runs out | Sim | Phase E | `H066-OK, H066-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H067 | Cold-chain/vaccine storage advisories | Sim | Phase E | `H067-OK, H067-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H068 | Pill-pack / adherence check-ins | Sim | Phase E | `H068-OK, H068-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H069 | Unused-medicine return/disposal guidance | Sim | Phase E | `H069-OK, H069-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H070 | Pharmacy receipt and warranty/batch lookup | Sim | Phase E | `H070-OK, H070-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H071 | Itemized estimate generation and patient sign-off | Sim | Phase F | `H071-OK, H071-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H072 | Payment link generation (UPI, cards, wallets, netbanking) | Sim | Phase F | `H072-OK, H072-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H073 | Instant payment receipts and ledger updates | Sim | Phase F | `H073-OK, H073-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H074 | Advance/deposit reminders for IPD admission or procedures | Sim | Phase F | `H074-OK, H074-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H075 | Partial payment, EMI, or scholarship/aid routing | Sim | Phase F | `H075-OK, H075-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H076 | Insurance pre-authorization submission & status alerts | Sim | Phase F | `H076-OK, H076-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H077 | Deficiency/query document requests from TPA/insurer | Sim | Phase F | `H077-OK, H077-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H078 | Cashless approval vs. co-pay breakdown notifications | Sim | Phase F | `H078-OK, H078-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H079 | Interim IPD bill summaries for attendants | Sim | Phase F | `H079-OK, H079-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H080 | Discharge summary, final bill, and claim-packet delivery | Sim | Phase F | `H080-OK, H080-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H081 | Refund status updates and bank-reference tracking | Sim | Phase F | `H081-OK, H081-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H082 | Failed-payment retry nudges with idempotency | Sim | Phase F | `H082-OK, H082-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H083 | Corporate/employer billing verification | Sim | Phase F | `H083-OK, H083-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H084 | Billing-dispute escalation to revenue desk | Sim | Phase F | `H084-OK, H084-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H085 | Admission readiness checklists and bed-hold updates | Sim | Phase G | `H085-OK, H085-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H086 | Pre-op NPO/fasting and skin-prep confirmations | Sim | Phase G | `H086-OK, H086-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H087 | Surgery start, completion, and recovery-room updates for family | Sim | Phase G | `H087-OK, H087-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H088 | Daily doctor-round notes / attendant briefings (role-gated) | Sim | Phase G | `H088-OK, H088-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H089 | Visitor-pass QR issuance and timing rules | Core | Phase G | `H089-OK, H089-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H090 | Dietary preference and allergen confirmation | Sim | Phase G | `H090-OK, H090-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H091 | Discharge-meds reconciliation and home-care brief | Sim | Phase G | `H091-OK, H091-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H092 | Follow-up appointment auto-booking at discharge | Sim | Phase G | `H092-OK, H092-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H093 | Physiotherapy / wound-dressing home-visit scheduling | Sim | Phase C | `H093-OK, H093-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H094 | Post-discharge feedback and escalation capture | Core | Phase G | `H094-OK, H094-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H095 | 24/72-hour post-op and post-discharge check-ins | Sim | Phase G | `H095-OK, H095-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H096 | Adverse-event / side-effect triage escalation | Sim | Phase G | `H096-OK, H096-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H097 | Immunization schedules and due-date recalls | Sim | Phase G | `H097-OK, H097-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H098 | Chronic-disease nudges (BP/glucose logs, eye/foot exams) | Sim | Phase G | `H098-OK, H098-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H099 | Screening reminders (mammography, dental, lipid panels) | Sim | Phase G | `H099-OK, H099-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H100 | Doctor-approved care-plan FAQs | Sim | Phase A | `H100-OK, H100-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H101 | Caregiver burnout and support-group links | Sim | Phase G | `H101-OK, H101-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H102 | Verified review/CSAT routing (internal recovery for low scores) | Core | Phase H | `H102-OK, H102-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H103 | Referral tracking and thank-you/status updates | Core | Phase H | `H103-OK, H103-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H104 | Seasonal advisory broadcasts (opt-in marketing only) | Sim | Phase H | `H104-OK, H104-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H105 | Seamless human-agent handoff with full context & EMR summary | Provider | Phase H | `H105-OK, H105-DENY` | **LOCAL PASS** | Local adapter `LOCAL PASS`; live provider check `BLOCKED` (awaiting credentials/entitlement) |
| H106 | Department-based inbox routing and SLA breach alerts | Core | Phase H | `H106-OK, H106-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H107 | Doctor leave, shift-change, and locum broadcast tools | Sim | Phase H | `H107-OK, H107-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H108 | Bed/OT/cath-lab turnover status pings for coordinators | Sim | Phase H | `H108-OK, H108-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H109 | Critical reagent, blood-bank, or pharmacy stock-low alerts | Sim | Phase E | `H109-OK, H109-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H110 | Equipment downtime rerouting (e.g., MRI/CT offline) | Sim | Phase H | `H110-OK, H110-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H111 | Staff on-call roster lookup and escalation chains | Sim | Phase H | `H111-OK, H111-DENY` | **LOCAL PASS** | Isolated synthetic fixture `LOCAL PASS`; real clinical/external service excluded |
| H112 | Granular opt-in/opt-out consent ledger per message category | Core | Phase H | `H112-OK, H112-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H113 | Audit-ready PHI access, export, and redaction logs | Core | Phase H | `H113-OK, H113-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H114 | Webhook retry queues, dead-letter alerts, and duplicate-token guards | Core | Phase H | `H114-OK, H114-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
| H115 | Template quality-rating & 24-hour window fallback handling | Provider | Phase H | `H115-OK, H115-DENY` | **LOCAL PASS** | Local adapter `LOCAL PASS`; live provider check `BLOCKED` (awaiting credentials/entitlement) |
| H116 | Analytics: drop-off funnels, no-show rates, deflection, CSAT | Core | Phase H | `H116-OK, H116-DENY` | **LOCAL PASS** | Isolated local Core handler `LOCAL PASS` |
