# Live deployment status

Verified 14 December 2026.

The application is deployed at https://resolveiq-northstar.chauhanaman41.workers.dev. Replacing the required secrets corrected the HTTP 503 failure. Four distinct credentials are stored in Cloudflare and encrypted locally for the current Windows user in the ignored .local directory.

Observed checks passed for health (200), desk access (200), missing authorization (401), wrong credential role (403), excluded local route (404), invalid agent input (400), deadline tick (200), live synthetic tracking and explicit closure, guided intake and Flow resume. The scheduled lastTick advanced independently. Two synthetic cases were created by verification. Mode was restored to PAUSED, revoking the test pass.

The Cloudflare subscription query returned no paid subscriptions. No Kipps calls, messages, model runs, purchases or credit usage were initiated. Live WhatsApp delivery remains unverified.

## Remaining account setup

A signed-in Kipps browser was unavailable to the assistant. Open the existing WhatsApp Agent in a controllable browser to continue. Use [06](06-agent.md) for baseline instructions and [05](05-kipps.md) for its API function.

Set the agent name to ResolveIQ – Northstar Support and temperature to 0.2. Keep voice notes, image understanding, web search, automatic agent handover and AI follow-up off. The screenshot has no provider selected and shows a model ID. Confirm a platform-funded model before running inference. Do not add an external provider key.

Create resolve_support as POST to the deployed origin followed by /v1/turn with the schema from [03](03-contracts.md). Configure its static bearer header privately. The local command below copies only that header to the clipboard. Never paste it into chat or screenshots.

```powershell
Set-Location -LiteralPath 'D:\Kipps.ai'
.\.local\resolveiq-keys.ps1 AgentHeader
```

Use Desk instead of AgentHeader to copy the operator login token, FlowHeader for the Flow adapter, and Clear to empty the clipboard afterwards. These commands depend on the encrypted local file and the same Windows user. The file is excluded from source archives.

Add Assign to Human Agent with the designated Inbox operator. Keep the Worker PAUSED until the agent configuration and covered test number are ready. The offered WhatsApp plan includes a recurring fee after its trial. No subscription was activated by the assistant. Live activation must remain within the user's zero-cash constraint.
