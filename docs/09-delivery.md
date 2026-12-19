# 09 · Build week, demonstration and submission

> For the planned upgrade, see [10 · upgrade](10-upgrade.md). This guide describes the baseline.

[Guide index](../README.md) · Solo developer · All dates December 2026, IST. The participant reports an updated submission window of **22 December 2026**. Verify the closing hour in the participant portal. Earlier dates below describe the original schedule. Use the selected participant's official instructions for the submission destination. Registration is already past. The project does not assume selection or grant receipt.

## Build sequence

| Date | Implement in order | Exit check |
| --- | --- | --- |
| 13 | Check covered access and expiry, send the [office-hours request](05-kipps.md) through the event channel if needed, scaffold, migrate and seed, implement temporary pass and tracking | End-to-end local NS-101 reply with proof and a stored ticket |
| 14 | Add case transitions, explicit confirmation, scoped lookups, API auth, operator queue and simulator | Wrong customer learns nothing. Repeated input creates no duplicate case. Valid FIXED closes |
| 15 | Implement cancellation, return and ledger reads. Add fault injection in tests only | T03–T10 and T15 pass, including restart and duplicate effects |
| 16 | Implement packet, queue routing, manual lock, operator commands and verified closure | T11–T19 and T27–T28 pass. Desk shows actions and proof before operator responds |
| 17 | Publish local n8n deadline workflow, add cron fallback, incidents, alert deduplication and recovery | T20–T24 and scheduler tests pass with simulated time |
| 18 | Finalize languages, complete local security checks, deploy Free Worker if eligible, connect Kipps tool and assignment | Local suite green. One controlled WhatsApp session validates the real path or clearly records an access blocker |
| 19 | Rehearse on fresh fixtures, audit spend, record final WhatsApp and desk proof. Run bonus voice only if covered | Redacted video plays, claims match observed results, operator takeover visible |
| 20 | Reproduce from clean checkout, finish write-up and evidence, stop live routing, verify costs, submit by 10 PM IST | Open all links from a clean browser and retain submission receipt before the official deadline |

If behind, remove the voice bonus and visual flourishes first. Preserve the WhatsApp path, backend verification, human takeover and zero-cash limit. If live access fails, finish the runnable local build, demonstrate covered preview if available and disclose the gap. A local-only demo does not establish the WhatsApp requirement.

## First build session

1. Follow [04](04-tools.md) through local secrets. Create the [SQL schema](02-architecture.md), fixture loader and in-memory test database. Assert 5 customers, 15 orders, 16 ledger rows and no tickets.
2. Write T01 and T11 before the policy. Pass the clock, current case, input and order snapshot into a pure decision function returning the next state, reason, approved action and template ID.
3. Implement the Worker router, Store class, health check, desk login, pass issue and local turn. Render the actual ticket and proof. Add T02 before allowing closure. Commit this vertical slice locally after checking staged files.
4. Build the other intents against the same transaction and replay mechanism. Keep the live switch off until the local gates pass.

## Three-minute capture

Use a dedicated tester and dummy data. On Windows 11 open Snipping Tool → Record → New, select the WhatsApp and desk windows only, start, then stop and save the MP4 privately. Hide account identifiers, pass entry, phone numbers, billing details, email, notifications and credentials before recording. If a secret enters the capture, rotate it and retake the segment. Avoid uploading raw video to an editing service.

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:20 | Fictional store and live WhatsApp Agent, no secret fields | “A customer should never have to start over with a human. We’ll follow the same ticket from the first question to verified closure.” |
| 0:20–0:50 | A asks `मेरा ऑर्डर NS-101 कहाँ है?` after demo login. Show scan time, proof and FIXED reply | “The order record supplies the answer. The customer confirms the fix.” |
| 0:50–1:30 | Ask to cancel NS-102. Show PACKED before confirmation, then CANCELLED, one pending reversal and one action ID | “The system distinguishes a cancelled order from a settled refund.” |
| 1:30–2:15 | On NS-104 say `నాకు ₹500 మాత్రమే వచ్చింది. మిగతా మొత్తం రాలేదు.` Show payment evidence, ticket, target, billing packet and MANUAL badge | “This is a disputed partial refund. Billing has both references and the earlier conversation.” |
| 2:15–2:40 | Send one more inbound question. Show AI silence, then the operator's contextual reply | “The person taking over already knows what happened.” |
| 2:40–3:00 | Label a separate local clock test clearly. Show one overdue alert. Finish on measured results and ₹0 spend if verified | “The timer catches missed updates. Here are the cases we tested, what reopened and what the run cost.” |

Do not replay a cancellation on the same fixture as if it were new. Use a fresh isolated deployment for a retake or show the duplicate protection honestly. Keep the recording for judging on 21–22 December. Do not depend on continued credits.

## Repository and submission checklist

- [ ] Include implementation, locked dependencies, sanitized Worker config, workflow export, fixture source, tests and these guides. Update README status and exact startup commands to match the delivered application.
- [ ] Include the test report with local, preview and actual WhatsApp results separated. Note whether each handoff was automatic or recovered manually.
- [ ] Check `git status --short`, `git diff --cached --stat` and `git diff --cached`. Exclude keys, credentials, personal data, raw exports, databases and recordings. Inspect the committed history before sharing.
- [ ] Verify a clean checkout using `npm.cmd ci`, new local secrets, `npm.cmd test`, `npm.cmd run dev` and `npm.cmd run smoke`. Import the workflow with a fresh local credential.
- [ ] Provide the repository, short write-up and redacted demo video. Verify evaluator access to each item. Use the official submission channel and retain its receipt.
- [ ] Complete [teardown](07-cost-and-operations.md) and verify there is no active recurring charge.

## Write-up structure

Lead with the customer problem and one measured outcome. Explain the WhatsApp interaction, tool call, scoped store read, policy decision, mock action, verification and human transition. Include the architecture diagram, case packet, failure tests, actual credit usage and any steps recovered manually. End with the synthetic-data boundary, operator-reviewed follow-ups, scope of grant coverage and the difference between a supervised demo and real customer authentication. Only use claims supported by the recorded run.
