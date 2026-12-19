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
