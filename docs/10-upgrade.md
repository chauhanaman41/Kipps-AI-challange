# 10 · ResolveIQ upgrade plan

[Home](../README.md) · Planned work as of 13 December 2026. The current local application and [earlier test results](../TEST_REPORT.md) cover the baseline only. This plan incorporates both feature proposals. It does not assume a platform utilization percentage, an account entitlement or any live result.

## Build this first

Use Northstar Electronics for the full demonstration. Start with a damaged Dock on NS-103. The customer scans the package code, opens a guided claim, provides a synthetic proof reference, tries one safe setup guide, then reserves a technician slot. The operator sees the same ticket, evidence and prior attempts. The next demonstration uses NS-104 to show a disputed partial refund, a failed call transfer and a human takeover without repeating the story.

| Order | Implementation | Exit condition |
| --- | --- | --- |
| 1 · Dec 13–14 | [11 · Extend the Worker](11-engine.md). Add migration, scoped entry, event journal, dispatch simulation, booking and a desk activity view | Existing cases survive. Replayed events create one job. No external traffic |
| 2 · Dec 15 | [12 · Guided WhatsApp](12-whatsapp.md). Build the local flow emulator first, then configure a separate inactive Flow Agent and AI Agent if covered | One fresh confirmation, zero stale actions, clear evidence review and human escape |
| 3 · Dec 16 | [13 · Workflows](13-workflows.md). Add CRM projections, end-of-chat recovery, logistics triggers, reminders and campaign routing | The same deadline seen by cron, n8n and workflow produces one follow-up draft |
| 4 · Dec 17 | [14 · Voice and channels](14-channels.md). Add scoped voice tools, transfer rehearsal, cross-channel resume, Instagram triage and web entry | Unknown identity gets no facts. A human lock survives channel changes |
| 5 · Dec 18 | [15 · Reusable scenarios](15-scenarios.md). Add scenario fixtures and run all profiles locally | Each profile executes the specified path without changing Northstar data |
| 6 · Dec 19–20 | [16 · Verification and release](16-release.md). Run regression, inspect billing, record the covered path, disable live integrations | Label every clip by environment. Retain the original submission cutoff in [09](09-delivery.md) |

## How the guides fit together

- Keep the existing Worker, SQLite Durable Object, desk and `/v1/turn`. The Worker alone decides identity, ownership, dates, thresholds, actions and resolution. Kipps provides the interaction surfaces and routing. An AI agent cannot directly set case state.
- Add one-way projections into Contacts, Sheets and analytics. They cannot override the ledger. n8n still ticks once per minute and Worker cron every two minutes. Native workflows add independent recovery signals. Never give two systems permission to deliver the same update.
- Preserve [store rules](01-product.md), [baseline HTTP behavior](03-contracts.md) and [the ₹0 controls](07-cost-and-operations.md). Guides 10–16 define extensions for the new build. Keep the old agent configuration available for rollback. Do not paste both prompts into one agent.
- The only deployed profile permitted here is a supervised, covered demonstration. Every feature has an executable local target. Features requiring money, external recipients or unverified permissions stop at a local draft, recorded fixture or disabled configuration. There is no conversion to a paid plan.
- The [Kipps introduction](https://docs.kipps.ai/quick-start/introduction) is the dashboard navigation reference. Use [Swagger](https://backend.kipps.ai/api/docs/) and [its schema](https://backend.kipps.ai/api/schema/) for developer operations. The dashboard offers functions without equivalent documented REST operations. [05](05-kipps.md) remains the API inventory.

## Operating profiles

| Profile | Allowed | Always blocked |
| --- | --- | --- |
| LOCAL, default | Loopback Worker, test SQLite, local browser and n8n, mock channels, prerecorded text transcripts, manual time in tests | Kipps, provider SDK calls, public embeds, external writes, real phone numbers |
| COVERED | One isolated free Worker and supervised Kipps WhatsApp tester during confirmed grant coverage, including approved Flow tests | Campaign starts, bulk messages, phone calls, paid templates, new phone subscriptions, external appointments and live customer data |
| PAUSED | Operator review, read-only audit and internal deadline checks | New channel actions, booking confirmations and all outbound dispatch |

Use the existing PAUSED switch as the highest priority. Use `LOCAL_ONLY=1` solely on loopback. A missing upgrade flag leaves baseline behavior intact. The upgraded simulator is local only. Neither PROFILE nor a browser toggle grants access to a paid feature. After grant expiry use LOCAL. A free indefinitely hosted WhatsApp, telephony and third-party integration stack cannot be promised.
