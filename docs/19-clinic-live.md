# Sahyog clinic supervised demo

The [hosted desk](https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/) is separate from Northstar. The existing WhatsApp Agent 1 now uses clinic_support. The old resolve_support function remains for rollback. Keep Northstar paused. Use fictional records only. Never enter patient details.

1. Check the first-number waiver is still active, the Gemini key remains covered and Meta shows no charge. Stop if uncertain, if credits run out or by 20 December 2026 at 22:00 IST, whichever is earlier. This is a manual cutoff. Use the local demo outside the window.
2. On the deploying Windows account run the following from D:\Kipps.ai. Paste into Staff Sign-In, then run the second command. Use Reception in place of Supervisor for routine access. Keep clipboard history and sync off. Never share the encrypted .local files.

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/clinic-production.ps1 Supervisor
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/clinic-production.ps1 Clear
   ```

3. With the owner present, use Toggle Mode to select ACTIVE. Issue a fresh pass for unused tester D in Test Pass Issuer. In Kipps Inbox open the gear beside Conversations and enable Automatic response for the existing number. Use a fresh AI-owned chat from your own second phone.
4. Send `DEMO <pass> consult <YYYY-MM-DD> morning` using a future open date. Check Inbox shows clinic_support and the desk shows the enquiry. Reply with an offered number, then the exact BOOK command received. Check one confirmed visit and the prep note. Send human, check owner assignment, then send more times and verify no AI reply. Stop on any mismatch. Do not use a real patient chat.
5. Disable Automatic response first, then return the clinic to PAUSED. Check credit and Meta balances. Follow-up tasks remain staff drafts. There is no automatic outbound WhatsApp delivery.

If the function returns 503 check mode first. For 401 restore only the Webhook role value as raw X-Clinic-Webhook-Secret in clinic_support using the same helper, then Clear. POST JSON to https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/clinic/v1/turn with required exact text and optional pass. The authenticated Worker accepts the DEMO prefix. Never put a staff credential in Kipps.

The 22 December submission update does not extend spending authorization.

## v2 Operator Workflow & Pre-Deploy Checklist

- **New Desk Tabs**:
  - **People & History**: Search synthetic aliases, inspect consented safe conversation turn summaries, issue fresh `DEMO <pass>` tokens, or enroll private synthetic numbers (`POST /clinic/enroll`, Supervisor only — raw phone discarded immediately after HMAC hashing).
  - **Staff Requests**: Filter open/in-progress/done `clinic_work` requests by category, status, assignee, or overdue badge; run `Start Work` and `Complete Work` with coded outcomes; Supervisors can `Reopen` (`409` protects concurrent tabs).
  - **Diagnostics (Supervisor Only)**: Monitor live 15-minute `turn`, `reject`, `output_block`, p95 worker latency bucket, cache hit/miss ratios, scheduler staleness (`>5m`), and latest 100 redacted failure traces.
  - **Explicit Takeover**: Use **Take Over Conversation** in the enquiry detail pane to move an enquiry to `HUMAN` ownership (silences `/clinic/v2/turn` until resumed at the desk).
- **Mandatory Pre-Migration Sequence Before Updating Hosted `resolveiq-sahyog-clinic`**:
  1. Export a live Durable Object snapshot using your local Supervisor key (`GET https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/clinic/export` saved locally outside git) before deploying schema v2 onto the live DO. Never reset or delete the Durable Object namespace.
  2. Provision the 32+ char identity HMAC secret directly via interactive Cloudflare prompt (`npx.cmd --no-install wrangler secret put CLINIC_IDENTITY_SECRET --config wrangler.clinic.jsonc` — pasted hidden from your password manager; never stored in git, scripts, or logs).
  3. Deploy Worker v2 while `mode = PAUSED` (`npm.cmd run clinic:deploy` / `wrangler deploy --config wrangler.clinic.jsonc`), verify `GET /health` returns `"schema": "2"` cleanly without losing existing rows, and switch `clinic_support` in Kipps to `/clinic/v2/turn` with `Assign to Human Agent` detached.

## v4 Final Submission Upgrade (`schema: "4"`, Hospital Modules A–H, Disabled-by-Default Integrations)

Current live inspection of `https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/health` (Version `9900018c-34bb-4226-8960-a3d2896cd0d4`, deployed 2026-12-22 after pre-migration backup `.local/pre-v4-backup/clinic-export-v2-20261222T041403Z.json`) shows `schema: "4"`, `mode: "PAUSED"`, `externalDelivery: "DISABLED_LOCAL_ONLY"`, `demoMode: false`, with all live flags pinned to `"0"` in `wrangler.clinic.jsonc`. Secrets configured: `CLINIC_IDENTITY_SECRET`, `CLINIC_RECEPTION_KEY`, `CLINIC_SIGNING_SECRET`, `CLINIC_SUPERVISOR_KEY`, `CLINIC_WEBHOOK_SECRET`, `KIPPS_DEVELOPER_KEY`, and `KIPPS_ORG_ID`. All 5 Kipps Contacts custom fields (`ri_ref`, `ri_service`, `ri_stage`, `ri_visit_ist`, `ri_followup`) are created (`type: "text"`). Only `KIPPS_TRIGGER_URL`, `CLINIC_TEST_RECIPIENT`, and Campaign/template config remain pending.

- **New Desk Views:**
  - **Active Subject Banner:** Displays and switches synthetic subject scope (`PER-A1`–`PER-DEL1`) alongside `LOCAL / SIMULATED` vs `HOSTED (EXTERNAL OFF)` badges.
  - **Hospital Hub:** Shows branches, visits, tokens, diagnostic orders, ledger/claims, ward beds/stock/escalations, Supervisor-only H116 analytics, and filterable `H001`–`H116` capability registry (`Core`: 38, `Sim`: 72, `Provider`: 6).
  - **Integrations:** Shows provider mode (`SIMULATED` vs `LIVE ADAPTER`), flag status (`CONTACT_SYNC`, `FOLLOWUP_SEND`, `DEMO_ACCELERATED`, `MAX_LIVE_SENDS`), contact links, durable `integration_job` queue, `demo_inbox`, and Supervisor-only `Drain Queue` button (`POST /clinic/integrations/drain`).
- **Mandatory Pre-Migration Sequence Before Deploying `v4` (`schema: "2" -> "4"`):**
  1. Confirm zero-cost Kipps/Meta entitlements and get written organizer confirmation on the CMS criterion before enabling any live flag.
  2. Export a full live Durable Object backup (`GET /clinic/export` with your local Supervisor key) stored outside git. Never reset or delete the Durable Object namespace.
  3. Deploy Worker `v4` with all live integration flags **OFF** (`CONTACT_SYNC=0`, `FOLLOWUP_SEND=0`, `DEMO_ACCELERATED=0`, `MAX_LIVE_SENDS=0`) while `mode = PAUSED`, and confirm `GET /health` reports `"schema": "4"` with all existing rows intact.
  4. Only after creating Kipps Contacts custom fields (`ri_ref`, `ri_service`, `ri_stage`, `ri_visit_ist`, `ri_followup`), configuring the Campaign webhook trigger and approved utility template, and interactively provisioning `KIPPS_DEVELOPER_KEY`, `KIPPS_TRIGGER_URL`, and `CLINIC_TEST_RECIPIENT` via `wrangler secret put --config wrangler.clinic.jsonc`, run a single supervised 2nd-phone 3-step test (`SAVE` -> `ACTION` -> `FOLLOW-UP`) with `MAX_LIVE_SENDS=1` and bounded `LIVE_UNTIL_UTC`.
  5. **Shutdown & Reconciliation:** Disable Auto Reply in Kipps Inbox, turn `FOLLOWUP_SEND=0` / `CONTACT_SYNC=0` / `DEMO_ACCELERATED=0`, stop the Campaign trigger, return the Worker to `PAUSED`, revoke test passes, drain/inspect remaining jobs, and recheck Kipps, Meta, Gemini, and Cloudflare balances (`₹0` spend). Never revert incompatible v2 code onto a `schema: "4"` Durable Object.

## Pre-Live Gate Checklist (Current Blockers as of 22 December 2026)

Do **not** enable `Auto Reply` or flip live flags from `"0"` until every item below is explicitly resolved:

- [ ] **Template approved & quality verified:** `sahyog_demo_reminder` is currently **`In review`** in Meta WhatsApp Manager. Wait for `Approved` and verify healthy quality rating.
- [ ] **Raw language code confirmed:** Meta shows `"English"` (`en`) while Kipps lists `"English (US)"`. Verify the raw synced `language` field after approval; note `src/clinic/integrations/config.mjs` currently coerces values outside `["en","hi","te"]` to `"en"`.
- [ ] **Meta billing / `₹0` path resolved in writing:** WhatsApp Manager warns **"Missing valid payment method"** (`131042` risk). Since Meta's Oct 1, 2026 pricing update, utility templates inside a 24h customer-service window are billed per message. Meta's current Pricing page FEP section specifies **Click-to-WhatsApp (CTWA) ads** (do **not** assume a Page CTA qualifies). Confirm in writing with Meta/Kipps whether zero-cost delivery is possible on this WABA without adding a payment method or running an ad.
- [ ] **Agent tool isolation decided:** **Auto Reply** is **`OFF`**. **Agent 1** retains `resolve_support` and `assign_to_human_agent` (user declined deletion), and **Agent 2** has no `GeminiKey` (user declined attaching it). Resolve tool isolation before enabling Auto Reply.
- [ ] **Remaining secrets & campaign configured:** Create Workflow Campaign (Inbound Webhook trigger → approved template), then interactively set `KIPPS_TRIGGER_URL` and `CLINIC_TEST_RECIPIENT` via `wrangler secret put --config wrangler.clinic.jsonc`.
- [ ] **Production safety posture maintained:** `resolveiq-sahyog-clinic` remains `PAUSED` with `CONTACT_SYNC=0`, `FOLLOWUP_SEND=0`, `DEMO_ACCELERATED=0`, `MAX_LIVE_SENDS=0`.
