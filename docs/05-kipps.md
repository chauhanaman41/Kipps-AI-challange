# 05 · Connect the Kipps WhatsApp Agent

> For the planned upgrade, see [12 · whatsapp](12-whatsapp.md). This guide describes the baseline.

[Guide index](../README.md) · [Copy-ready settings](06-agent.md) · [Spend gate](07-cost-and-operations.md)

## What the supplied API actually exposes

Reviewed 13 December 2026. The supplied [Swagger UI](https://backend.kipps.ai/api/docs/) loads [OpenAPI schema](https://backend.kipps.ai/api/schema/) version `1.0.0 (v1)`, OpenAPI 3.0.3, with 58 paths at review. Base URL for these paths is `https://backend.kipps.ai`. Preserve trailing slashes. The schema names the `Authorization` header. The Swagger UI and [developer guide](https://docs.kipps.ai/developer-api) use `Authorization: Api-Key <developer-key>`.

| Documented operation | Verified shape and use |
| --- | --- |
| `GET /tenant/organizations/` | Array. Select the exact organization UUID. `available_credits`, `plan_name`, `whatsapp_integration_allowed` and `whatsapp_addon` are **strings**. The balance includes other usage. Do not infer grant expiry, price per turn or permission from a truthy string |
| `GET /tenant/user-profile/` | Requires header `X-Organization-ID` with a UUID. No need to fetch personal profile data for the demo |
| `GET /integrations/whatsapp-user/` | Array with `uuid`, `status`, `whatsapp_agent` and `manual_reply_enabled`. The schema also permits access tokens and webhook secrets. Avoid this endpoint in the build. Check the dashboard instead |
| `GET /integrations/whatsapp-conversation-by-number/` | Filters `agent` and `campaign` accept UUID or `all`. Also `search`, `has_user_replied`, `page` and `page_size` up to 100. Response is an open object. No guaranteed transcript, event ID or webhook delivery contract |
| `GET /api/v1/contacts/view-details/{phone_number}/` | Contact metadata only. Never an authorization check for an order |
| `GET /kipps/chatbot/` and `GET /kipps/chatbot/{id}/` | Chatbot list and configuration. A chatbot ID need not be a WhatsApp agent ID |
| `GET` and `POST /kipps/chatbot/{chatbot_id}/session/` | Agent initialization, handshake and persistence. Do not treat these as a WhatsApp send API |
| `POST /campaign/webhook/{campaign_uuid}/inbound/` and the variant with `{node_id}/inbound/` | Inbound campaign triggers. Do not register them as callbacks for every customer turn |
| `GET /campaign/whatsapp-status/{campaign_uuid}/` | Campaign lead status. It cannot prove resolution or a manual chat takeover |

The reviewed schema does not specify a general session reply, agent pause, Inbox assignment or arbitrary inbound chat webhook for this workflow. The supported integration runs in the opposite direction. **Kipps calls ResolveIQ** through its [WhatsApp API Function](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/function-call/api-function). The agent sends the session reply and invokes [Assign to Human Agent](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/function-call/built-in-functions). The app therefore requires no Kipps developer key at runtime.

## Live connection sequence

1. **Check entitlements first.** Use the dedicated selected-developer workspace, confirm Wallet, Usage, number, allowed tester and expiry per [07](07-cost-and-operations.md). Complete local tests. Never connect a personal number, reassign another bot's number or start a recurring add-on.
2. **Create the agent.** In Kipps open WhatsApp Agents → WhatsApp AI Agent. Name it `ResolveIQ | Northstar Demo`. In [AI settings](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/ai) keep the grant-covered default model and platform processing. Set temperature 0.2 where available. Paste the [default instructions](06-agent.md). Leave external keys, knowledge-base training, image understanding, web search, voice and TTS off. Turn **Automatic Agent Handover on Inactivity off**. Save.
3. **Configure the tool.** Functions → Add Function → API Function. Name `resolve_support`, method POST, URL the deployed HTTPS origin followed by `/v1/turn`. Set static headers `Content-Type: application/json` and `Authorization: Bearer <deployed TOOL_SECRET>`. Use the attributes in [06](06-agent.md) as the JSON body, without a wrapper. Keep auth out of model parameters. Do not enable additional sends. Keep responses under five seconds, with a project target under two seconds.
4. **Configure the handoff.** Functions → Add Function → Assign to Human Agent → Specific Person → the solo operator with Inbox access. Paste the handoff description from [06](06-agent.md). Save. The built-in action sets manual mode, assigns the chat and provides its own customer notice and assignee email. It does not provide a documented slot for our entire packet. The desk supplies the packet.
5. **Run a controlled preview.** With the budget gate open, sign into the deployed desk, select ACTIVE, issue a fresh A pass and test tracking in the agent's dashboard simulator if available. Compare the ticket, amounts and dates with the desk. Preview can consume credits. If there is no preview, proceed only to the covered number test. A local test is sufficient while coverage is unverified.
6. **Link one covered test number.** In [WhatsApp Settings](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/whatsapp-settings) select the existing dedicated, authorized number, set inactivity to 1440 minutes and save. Use the [WhatsApp integration guide](https://docs.kipps.ai/integration/whatsapp) to recognize the connection screen. If the number is absent, do not provision a paid line. Use the office-hours request below. Reject any unexpected number-switch prompt.
7. **Test WhatsApp.** The Settings Test button opens a real WhatsApp chat. Use only the designated tester. Start with `DEMO <pass> Track NS-101`. Observe one tool call, corresponding case and exact reply. Send the requested `FIXED` response. Then test a human request last. Watch [Inbox](https://docs.kipps.ai/whatsapp-inbox) for the MANUAL badge and the assignee. Send another inbound turn and confirm zero AI responses. Verify the packet and the first human reply. Record the wallet delta; pause the agent after the run.

## Handoff recovery

The agent may invoke assignment before a final custom message, or may omit a tool. This is a test condition, not a documented guarantee of ordering. Keep Inbox and the desk open side by side. Match the ticket ID. If the notice is missing, use the unique active tester and timestamp, verify MANUAL, and send the prepared ticket and deadline as the first human text. Never send the packet to the customer. If assignment fails, enable manual reply in Inbox immediately, mark the desk takeover and record the failure. If no ticket exists, use manual Inbox support, note the reference privately and recreate the case with a fresh supervised intake after recovery. Never fabricate a stored ticket.

Manual mode suppresses automation in that chat. Keep it active while any related case has a human owner. Only disable it after explicit closure and a controlled new test. An inactivity timeout in Kipps cannot close a ResolveIQ case.

## Optional read-only balance cross-check

The default is Billing → Wallet and Usage. Skip this block unless the dedicated workspace permits API reads and a cross-check is needed. In Developer → Access Developer Tools, use a dedicated authorized key. Do not replace an existing shared key. The [developer guide](https://docs.kipps.ai/developer-api) currently documents the no-credit credential test endpoint `https://backend.kipps.ai/test/` (checked 15 December 2026). The organization path below uses the supplied Swagger host. No key was tested during documentation.

```powershell
$orgId = [guid](Read-Host 'Dedicated organization UUID')
$key = Read-Host 'Kipps developer key' -AsSecureString
try {
  $headers = @{ Authorization = 'Api-Key ' + ([Net.NetworkCredential]::new('', $key).Password) }
  $orgs = Invoke-RestMethod -Method Get -Uri 'https://backend.kipps.ai/tenant/organizations/' -Headers $headers -MaximumRedirection 0 -ErrorAction Stop
  $match = @($orgs | Where-Object { $_.id -eq $orgId.ToString() })
  if ($match.Count -ne 1) { throw 'Organization mismatch. Stop live tests.' }
  $match | Select-Object id,available_credits,plan_name
} finally {
  Remove-Variable -Name key,headers,orgs,match -ErrorAction SilentlyContinue
}
```

Never print full organization, user, integration or contact objects. Do not use a key in the browser desk. A 401/403, ambiguous balance or tenant mismatch closes the live gate until resolved. A 402 means stop, not retry.

## Exact office-hours request if access is missing

> I am building ResolveIQ for the support track. Can you enable a dedicated WhatsApp test number and Inbox assignment for my selected workspace with no card, external Meta invoice or recurring charge? Please confirm the grant expiry in IST, the covered default model, API Function and preview charges, and whether the test chat can show a ticket notice before Assign to Human Agent. If a number is unavailable, can you confirm in writing which agent preview evidence is accepted?

Continue local implementation while waiting. Only actual observed capabilities belong in the submission.

## Clinic Support v2 Integration (`clinic_support`)

For the isolated Sahyog Demo Clinic intake agent (`clinic_support`), configure Kipps without changing live spend limits (`₹0`, `Auto Reply` off until supervised test):

1. Keep the intake prompt inside **Default Instructions** so Kipps executes API Function calls on every customer turn, forwarding `{ "text": "<exact user message>", "pass": "<optional 12-hex pass>" }`.
2. Configure **one API Function** (`POST`) targeting `/clinic/v2/turn` with `X-Clinic-Webhook-Secret` header and strict string parameters `text` (required) and `pass` (optional). Never place staff tokens (`CLINIC_RECEPTION_KEY`, `CLINIC_SUPERVISOR_KEY`) or `CLINIC_IDENTITY_SECRET` in prompts or Kipps tool schemas.
3. Detach automatic `Assign to Human Agent` and `resolve_support` tool triggers from `clinic_support`; the Worker handles clinical boundaries (`CLINICAL_REVIEW` / `URGENT_REVIEW`), explicit staff requests (`clinic_work` `SR-...`), and human-owned silence (`directive: "SILENT"`) server-side while human takeover stays on the Clinic Desk and Kipps Inbox.
4. Upload only public approved clinic notices ([public facts](file:///d:/Kipps.ai/src/clinic/public-facts.mjs) / [northstar-public.md](file:///d:/Kipps.ai/docs/northstar-public.md)) when testing static KB; dynamic slot offers, holds, confirmations, and personal recaps remain server-authoritative in the Worker.

## Kipps Contacts & Workflow Campaign Adapters (Disabled by Default, `₹0`)

The sanitized OpenAPI `3.0.3` contract snapshot for the 8 Kipps paths used by ResolveIQ is stored in [kipps-contract.json](file:///d:/Kipps.ai/fixtures/clinic/kipps-contract.json) (captured from `https://backend.kipps.ai/api/schema/?format=json`):

- **Contacts API paths:** `/api/v1/contacts/contacts/`, `/api/v1/contacts/contacts/{id}/`, `/api/v1/contacts/custom-fields/`, `/api/v1/contacts/view-details/{phone_number}/`, `/tenant/organizations/` (`Authorization: Api-Key <KIPPS_DEVELOPER_KEY>`, `X-Organization-ID: <KIPPS_ORG_ID>`, trailing slashes preserved, `redirect: "error"`, 5s timeout).
- **Owned custom fields** (merged onto existing `custom_fields` before `PATCH` and re-read to verify; unrelated fields retained): `ri_ref`, `ri_service`, `ri_stage`, `ri_visit_ist`, `ri_followup`.
- **OpenAPI drift guard:** `/api/v1/contacts/view-details/{phone_number}/` documents integer `id` while `/api/v1/contacts/contacts/{id}/` documents string `id`; [contacts.mjs](file:///d:/Kipps.ai/src/clinic/integrations/contacts.mjs) normalizes `String(id)` across lookups, conflict re-lookups (`409`), and reads. Never creates on timeout, `401`, or `403`.
- **Campaign webhook & status paths:** `/campaign/webhook/{campaign_uuid}/inbound/`, `/campaign/webhook/{campaign_uuid}/{node_id}/inbound/`, `/campaign/whatsapp-status/{campaign_uuid}/`. [dispatcher.mjs](file:///d:/Kipps.ai/src/clinic/integrations/dispatcher.mjs) enforces monotonic delivery transitions (`UNKNOWN`/`ACCEPTED`/`SENT`/`DELIVERED`/`READ`/`FAILED`), `1m`/`5m`/`15m` retries, atomic 60s leases, `MAX_LIVE_SENDS`, `LIVE_UNTIL_UTC`, consent/HUMAN/window checks, and `DEMO_REMINDER` (+2m behind `DEMO_ACCELERATED`) without altering `task` table `CHECK` constraints.
- **Safety flags (all OFF by default):** `CONTACT_SYNC`, `FOLLOWUP_SEND`, `DEMO_ACCELERATED`, `LIVE_UNTIL_UTC`, `MAX_LIVE_SENDS`, `KIPPS_ORG_ID`, `KIPPS_AGENT_ID`, `KIPPS_TEMPLATE_ID`, `KIPPS_TEMPLATE_LANG`, `KIPPS_TRIGGER_PHONE_FIELD`. Secrets (`KIPPS_DEVELOPER_KEY`, `KIPPS_TRIGGER_URL`, `CLINIC_TEST_RECIPIENT`) belong solely in interactive Worker secret storage, never in git, prompts, logs, or tool schemas.
