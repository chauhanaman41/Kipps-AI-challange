# 15 · Daily-life scenario library

[Plan](10-upgrade.md) · Build all scenarios as isolated local fixtures in `test/fixtures/journeys.mjs`. The only public demo brand remains Northstar. This keeps the alternative uses reproducible without connecting extra accounts.

## How to implement a profile

Use a fresh in-memory SQLite database per profile. Wrap the existing test harness with a fixed clock, symbolic customer, channel, fixture records, input event list, expected draft IDs and forbidden actions. Select the profile from a local-only desk dropdown. Render the simulated customer thread on the left and the timeline of decisions, holds and human actions on the right. Reset by opening a new in-memory fixture. Never mutate hosted seed records.

Use the [event processor](11-engine.md), [campaign rules](13-workflows.md) and [voice rehearsal](14-channels.md). For non-store examples replace the fixture source only. No artificial order is necessary for a reminder. Create an unlinked support ticket on a human request. Use a separate profile namespace for customer and event IDs.

| Fixture | Input and tool chain | Required outcome |
| --- | --- | --- |
| `shop` | Missing grocery, expired item or damaged electronics → claim form → photo reference → Compare Dates → mock ledger | Eligible replacement request or human appeal. Never auto-deny proof |
| `upi` | Failed debit, unexpected subscription renewal or locked card → in-app chat → ledger mismatch → specialist transfer | Billing or supervisor packet, zero waiver promises and no payment secrets |
| `repair` | Telugu voice note about an appliance → warranty card reference → review → technician slot | Mock Calendar booking with read-back. Keep manual mobile takeover available |
| `courier` | Allowed rider sends doorstep photo and short voice note → evidence review → synthetic Sheet audit → delivery draft with dispute option | Customer objection freezes completion. A non-staff number cannot write staff evidence |
| `travel` | Carrier cancellation or wrong ticket within 24 hours → urgent event → supervised callback → private synthetic replacement PDF | Escalate once. No unverified boarding document or public details |
| `family` | Fictional routine reminder or clinic schedule change → regional check-in fixture → two unanswered attempts | One family alert draft only with separate recipient permission. No medical advice, real health records or emergency response claims |
| `local-shop` | Tiffin, laundry or trades booking → Coexistence → CSV menu → Flow order → simulated payment sheet | One structured service request. Never infer payment from a message |
| `housing` | PG, hostel or RWA monthly rent reminder, leak photo or five distinct water or power complaints | Rent draft on first day at 10 AM IST, private repair dispatch or one incident. No public arrears list |
| `network` | Five same-site ISP or campus outage reports in ten minutes → outage tag → facilities alert → affected cohort banner | Keep individual tickets, one incident and no paid replacement offer |
| `college` | Fee, syllabus, exam and timetable queries → public knowledge → accounts handoff or staff attendance note | No student records in public FAQ. Staff-only notes, separate grievance ticket |
| `event` | Reel keyword → DM → QR venue help → mock pitch reminder → conversation-end feedback | One private contact per comment, reminder 30 minutes before schedule, feedback after closure |
| `personal` | Private operator sends receipt, card or voice memo → synthetic Notion entry → mock calendar task → renewal reminder | Deny unknown actors at entry. Allowed Numbers on lead capture alone cannot secure a personal assistant |
| `staff` | Morning dashboard → sentiment and unknown FAQ review → reply-origin reconciliation → redacted Sheet summary | Distinct human and AI counts, explicit owner and audit record for every exception |
| `retention` | Warranty at −15 days, refund at +48 hours, birthday or anniversary | One purpose-specific draft each. Opt-out suppresses every affected draft |
| `sales` | Fixture audiences from Meta, Google Ads, LinkedIn and Zoho → qualification → consultation or catalog | Hot transfers to a simulated sales person. Warm opens a catalog. Unknown permission holds both |

## Calendar and audience adapters

Use a single slot interface, `list, hold, book, cancel, readBack`. The default is SQLite. Map the inactive Google Calendar Booking function to supervisor and technician calendars, Cal.com to the renewal appointment event, and Cliniko to the clinic fixture only. Use Asia/Kolkata, ten minutes, no emailed invitations and no external OAuth. Resolve cancellation and rescheduling by reference. Hold the new slot before releasing the old one. On conflict retain the original.

Use a single audience interface returning `fixtureId, purpose, optedIn, segment, milestone`. Load synthetic arrays rather than linking an advertising account. Route to the corresponding campaign type in the mock canvas. Do not purchase ads, enable lead syncing or issue coupons with monetary value.

For each row test the happy path, missing permission and a repeated event. Require the same outcomes after a simulated restart. Include the scenario name and label “local simulation” in screenshots.
