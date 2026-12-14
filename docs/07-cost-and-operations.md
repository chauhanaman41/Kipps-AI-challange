# 07 · ₹0 budget and operations

> For the planned upgrade, see [16 · release](16-release.md). This guide describes the baseline.

[Guide index](../README.md) · **Cash ceiling ₹0. No paid overrun, upgrades, add-ons, subscriptions, external provider keys or card-backed trials.** Existing computer, internet and power are assumed. The proposed credit allocation is a project limit, not a pricing quote or evidence of a grant.

## What is free and what stops

| Component | Allowed use | Stop condition |
| --- | --- | --- |
| Local Node, SQLite, tests, demo UI and n8n | Existing PC, synthetic data, internal use | No hosted n8n or paid connector |
| [Cloudflare Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) | Free workers.dev hostname, 100,000 Worker requests/day and 10 ms CPU per invocation at review | Free plan only. Pause demo on quota or CPU errors. Never enable paid fallback |
| [SQLite Durable Objects Free](https://developers.cloudflare.com/durable-objects/platform/pricing/) | Separate limits including 100,000 requests/day, 100,000 rows written/day and 5 GB total SQL storage at review | Quotas include index work and other account activity. Excess can fail. No upgrade |
| [Kipps build-week grant](https://www.kipps.ai/hackathon/new-age-india-2026) | Up to 1,000 platform credits for selected participants. Only confirmed covered usage during 13–20 Dec 2026 | No coverage, expiry, external charge or uncertain balance means stop live activity |
| [Kipps WhatsApp number](https://docs.kipps.ai/billing/plans) | Existing dedicated number with written assurance of no charge or renewal liability | Standard docs list first number free for one month, then 999 credits per number per month. Do not activate that offer for this project |
| Notifications and speech | Desk alerts, built-in assignment and text replies. One covered voice-note check only after text passes | No campaigns, outbound phone calls, TTS, template reminders, paid team alerts or external transcription |
| Store services | SQLite fixtures for orders, payments and tickets | No production stores, bank transactions, personal data or real refunds |

At one tick per minute plus the two-minute backup there are 2,160 scheduled checks in 24 hours. One visible desk at 30-second refresh adds at most 2,880 regular queue reads/day. Count extra actions and SQL row work separately. Keep one desk and at most 100 synthetic cases per run. Check Cloudflare usage before and after each session. Pause at 50% of any free daily quota. Disable the hosted schedule after recording. Cloudflare free limits protect infrastructure spend only.

## Live gate

Before *each* supervised run all of these must be true.

1. The intended organization has the selected-developer grant, no chargeable overage, no payment method or auto-renewing add-on for this project, a known cutoff and a dedicated approved test number. Confirm whether any Meta/provider invoice can occur outside the grant. If unclear, use [the office-hours request](05-kipps.md).
2. In **Billing → Wallet** record available credits, plan and grant-only amount. In **Usage** confirm the agent, function and model are covered. Stop on a shared or ambiguous balance. Background processing and retries can also use credits per [Kipps Usage](https://docs.kipps.ai/usage). The [wallet](https://docs.kipps.ai/billing/wallet-and-credits) is organization-wide. It cannot attribute usage to ResolveIQ alone.
3. Record `cutoff = earlier of confirmed expiry and 20 Dec 2026 22:00 IST`. Never assume credits continue through judging. Only the approved tester can initiate a run. Keep the operator at the desk with Inbox open. Start in manual or inactive mode and enable the test path only for the session.
4. The Worker, scheduler, queue and manual takeover have passed local tests. PAUSED stops the backend tool. **It cannot stop Kipps billing.** If a reliable way to stop the agent or isolate incoming traffic is unavailable, stay local.

A missing requirement selects the local simulator automatically. If a grant-only dashboard test is covered but a number is unavailable, use the WhatsApp Agent preview for integration evidence and label it preview. Never present it as delivered WhatsApp traffic or assume the judges accept it.

## Credit ledger

Let `G = min(1000, confirmed grant remaining at first run)`. Round each bucket down separately. Leave any rounding remainder unused. For a full grant the limits are as follows.

| Phase | Share | Credit cap |
| --- | ---: | ---: |
| Preview, auth and first measured turn | 10% | 100 |
| Tracking, cancellation and return | 20% | 200 |
| Dispute, human handoff and failure handling | 20% | 200 |
| Languages and one short voice note | 10% | 100 |
| Dress rehearsal and final capture | 15% | 150 |
| Untouched reserve | 25% | 250 |
| **Total** | **100%** | **1,000** |

No rollover between buckets. Track one exchange at a time until its usage has settled. The first calibration is one short text inquiry under confirmed prepaid-only coverage. If no authoritative maximum is shown, a phase budget is a manual stop rule, never a guaranteed hard per-call limit. Do not infer one credit per message.

- Record starting wallet `B0`, current balance `B`, cumulative attributable debits `D` and remaining grant lifetime. Use `spent = max(0, B0 − B, D)`. Do not let a credit increase reset spend. Stop on a discrepancy, concurrent usage or delayed reporting.
- After calibration estimate the next exchange as twice the largest observed comparable debit, rounded up, minimum 1. Before sending, require both the phase balance and `floor(0.75 × G) − spent` to cover it. Stop before the reserve. A larger unknown action is skipped unless a covered upper bound is known.
- Example only. From 1,000 to 994 after one preview means 6 spent, 94 preview credits left and 744 usable overall. Estimate at least 12 for the next comparable test. An unmeasured action cannot inherit the text price.
- [Kipps AI settings](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/ai) list 1 credit per started 30 seconds for AI-model transcription and 1 per analyzed image. Other agent costs may apply. After the required text run, enable only AI-model transcription for one synthetic note under 15 seconds if grant coverage is explicit. Keep voice replies off, verify a text result, then switch transcription off. If unavailable, ask for text or route manually. Leave vision off and review proof in Inbox.

Keep the actual ledger in a private ignored folder. Copy this header for each run. Never include names, chat text, phone numbers or credentials.

```text
date_ist,phase,agent_alias,wallet_before,wallet_after,usage_debit,cumulative_spent,phase_left,usable_left,expires_ist,result
```

## Human procedure and customer follow-up

1. Open MANUAL in Inbox and the matching desk packet. Verify assignment, ticket and evidence. Mark `manual_verified` and `claim`. Use the customer's language and reference the problem without requesting their story again.
2. Review the original proof in Inbox. Log a redacted note. Make no change to a real account. Verify the mock record or record a reviewed decision with supporting reference. The operator sends a reply only in a permitted open window and records `sent` after observing the sent text.
3. The scheduler creates alerts and drafts as specified in [01](01-product.md). During manual ownership only the human speaks. When an AI case needs a proactive update, first take over in Inbox and the desk. Send at most one draft per deadline and no more than one proactive update per ticket per 15 minutes. Acknowledge duplicates locally.
4. Treat 24 hours from the last actual inbound customer message as the outer limit. At or after that limit, if timing is unknown, if the tester opts out or if Inbox blocks free text, **hold the draft**. No template sends. Wait for a fresh inbound before resuming. A timer or note never reopens the window. See [Kipps Inbox](https://docs.kipps.ai/whatsapp-inbox).
5. Record the explicit customer response and run closure verification. Preserve the ticket if the response is missing. For repeated faults follow the incident rule, with one reviewed, permitted update per affected chat. Never bulk-message customers.

## Failure and shutdown runbook

| Signal | Immediate response | Resume only when |
| --- | --- | --- |
| 402, unexpected debit, low reserve or grant cutoff | Disable the dedicated agent's live routing, ensure manual mode for active chats, PAUSE the Worker and stop tests | Confirmed covered balance and eligibility. After expiry, local mode only |
| Tool timeout, 5xx, wrong amount or invented result | Take over in Inbox, inspect packet and effect history, correct the customer record manually | Fresh lookup matches and duplicate-action test passes |
| Missed ticks | Check n8n publication, credentials, last tick and Worker cron. Run one tick manually | Alert keys show no duplicate and backlog is clear |
| Wrong mode, leaked secret or unexpected tester | Stop agent routing and PAUSE. Rotate affected secret, replace its bound credential, revoke test passes and review redacted logs | Old key fails and isolation is restored |
| Quota or service outage | Stop live traffic. Keep the queue in manual review, never claim an unavailable state | Local replay and hosted health succeed within free limits |

After each session stop live routing at Kipps, verify automation is off, set PAUSED to revoke passes, unpublish the n8n workflow and stop the process. For final teardown, remove the demo function credential, verify no recurring number/add-on obligation, and revoke only dedicated developer keys created for this exercise. Set the Worker cron list to `[]` and redeploy to remove triggers. Retain a redacted recording and aggregate results. Remove the isolated demo Worker and its storage after verification, within seven days of the last demo. Never delete a shared resource. Clean only test conversations where the platform permits. Do not promise deletion from provider-managed backups.

**After the grant** run Node, the desk, the simulator and n8n locally. The project makes no commitment to continuous live WhatsApp operation at zero cost.
