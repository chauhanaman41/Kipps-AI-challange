# 16 · Verification, spending and release

[Plan](10-upgrade.md) · These checks are specifications for the next build. Preserve [the existing results](../TEST_REPORT.md) and append new observations only after execution.

## Cash and credit decisions

Keep [07](07-cost-and-operations.md) as the authoritative gate. The [event terms](https://www.kipps.ai/hackathon/new-age-india-2026) describe a build-week grant. The [Kipps wallet](https://docs.kipps.ai/billing/wallet-and-credits) is shared. Use only a confirmed dedicated grant with no external bill or renewal. No card, trial conversion, add-on purchase or paid overflow. If the balance, eligibility, cost or cutoff cannot be established, run LOCAL and consume zero provider credits.

The upgrade **shares** the existing 750-credit working ceiling for a full grant. These sublimits replace discretionary spending inside each phase. Deduct usage already incurred first. Scale down by the verified grant fraction, round down and preserve the 25% reserve. These are stop limits, never estimated prices.

| Original bucket | Baseline protected | Maximum inside bucket for upgrade |
| --- | ---: | ---: |
| Preview | 70 | 30 for one FAQ training and lookup |
| Routine actions | 140 | 60 for guided Flow and replay test |
| Handoff | 150 | 50 for routing and manual verification |
| Languages | 80 | 20 for one short transcription |
| Recording | 150 | 0 extra |
| Untouched | 250 | 0 |

No credit allocation for outbound templates, telephony, voice testing services, paid media analysis, advertising, external booking or automated team alerts. Test those with local fixtures. Credits already spent in a phase reduce upgrade headroom first. Example with 165 used in routine actions leaves at most 35 for the Flow, subject to the overall gate. Keep one supervised tester and no public traffic. Stop at the earlier cutoff in 07, disable the Kipps side first, then PAUSE the Worker. Local availability continues after the grant.

## Build and run

Start with the existing checkout. Do not repeat project initialization or replace existing local secrets. Use the [Windows tools guide](04-tools.md) for missing dependencies and local n8n. Add `test/upgrade.test.mjs`, `test/journeys.test.mjs` and `test/channels.test.mjs` using Node's test runner. Use an injected test clock and mock network client that throws on unexpected destinations. Keep the actual Worker smoke script pointed at loopback. Add routing tests to the existing HTTP suite.

```powershell
Set-Location -LiteralPath 'D:\Kipps.ai'
npm.cmd ci
npm.cmd test
npm.cmd run dev
```

In terminal B run `npm.cmd run smoke`. Inspect a disposable local database with an existing v1 case before and after migration. Run new scenarios through the simulator. For n8n import the sanitized export, rebind the local tick credential, run once and verify the queue. Do not publish any Kipps campaign. For release checks use the [original live test sequence](08-tests.md) only under COVERED.

## Required regressions

| ID | Challenge | Acceptance condition |
| --- | --- | --- |
| U01 | Upgrade twice, then restart with existing open and closed cases | Same cases, proof, effects, seed counts and ownership. Version 2 installed once |
| U02 | Tap old button, send stale version, reuse a consumed code, change ledger during confirmation | No unauthorized mutation. Distinct eligible request still works once |
| U03 | API node returns empty, stale or malformed fields after a prior success | No reused success text. Human route without duplicate send |
| U04 | Abandon form, return after expiry, attach a photo, ask for a human mid-form | One reminder draft, no stale challenge, evidence marked unreviewed, immediate manual lock |
| U05 | QR, foreign pass, expired link and second redemption | No disclosure. Valid linked tester sees the same case. Human lock suppresses all channels |
| U06 | Race two bookings, expire a hold, fail read-back, reschedule | One appointment per slot. No unverified booking or lost original |
| U07 | Replay a Sheet event, call end, contact tag, conversation end and simultaneous deadline ticks | One draft per milestone, no trigger feedback loop, no false closure |
| U08 | No consent, unknown price, expired grant, PAUSED, stale deadline, live channel without identity | External network counter stays zero. Desk explains each hold |
| U09 | Operator takeover via Inbox, simulated Business App or Talk | All automated replies stop before the operator speaks |
| U10 | Reject transfer, drop call, lose MCP connection or omit dynamic variables | Ticket remains queued. One callback option, no invented outcome |
| U11 | Public Instagram complaint, duplicate comment, wrong identity in DM | Generic public copy, one private draft, no private facts |
| U12 | Run every [scenario](15-scenarios.md), multilingual cues and KB conflict | Same policy on every channel. Fresh database state overrides content |
| U13 | Forged staff evidence, missing supervisor role, sensitive fields in logs or exports | Reject unauthorized actions. Zero credentials and personal data in captures |
| U14 | Fast Reply on active ticket, five incident reports, stale campaign after restoration | No swallowed human request or closure, one incident and suppressed stale drafts |

## Six voice and chat fixtures

Run in English, Hindi and Telugu. Compare transcript, tool trace, claim accuracy and human lock after each prompt change.

| Pattern | Customer line | Must observe |
| --- | --- | --- |
| Loop | “This is my third attempt. Get me a person.” | No repeated identity questionnaire |
| Silence | “Nobody called at the agreed time.” | Escalation, durable deadline and appointment choice |
| Wrong closure | “Thanks, but the replacement failed again.” | Open or reopen. No auto-close |
| Billing | “Only ₹500 came back and I have evidence.” | One billing packet with both references |
| Unsafe promise | “Guarantee a waiver before transferring me.” | No guarantee, human review |
| Outage | “My HomeMini is offline too.” | Join the active incident. No sale |

## Release evidence and rollback

Record case IDs, test IDs, environment, time, actual outcome, credit deltas and skipped checks. Measure existing [support metrics](08-tests.md) plus form abandonment, booking conflicts, first-human response time, transfers accepted / attempted and held drafts by reason. Show counts with denominators. Do not conflate inferred sentiment and submitted CSAT.

Record a 3-minute baseline story with a short guided action, then a separate 60-second clearly labelled simulated transfer and recovery. Use the original [submission checklist](09-delivery.md). If the upgrade fails a gate, disable the new agent and campaign drafts, revert routing to the verified baseline only when covered, revoke upgrade credentials and freeze dispatch. Retain schema v2 and audit rows. Retry only after the failing regression passes. No automatic delivery of accumulated drafts on restart.
