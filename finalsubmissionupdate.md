# ResolveIQ · Sahyog Hospital final submission update

This is a build order and evidence checklist. The target is a working synthetic hospital demonstrator. Do not report a task as live merely because a fixture, UI control or test exists. Use the two organizer rules supplied by the owner as release gates. Preserve [AGENTS.md](AGENTS.md), [the clinic behavior guide](practical%20approach.md) and [cost rules](docs/07-cost-and-operations.md). This document supersedes the earlier draft-only follow-up design for the single covered demo lane below.

## 1. What must be shown to judges

**CMS assumption.** Implement Kipps Contacts as the contact management system. I found no authoritative organizer definition of “CMS”. Save the organizer's definition or written acceptance in the evidence folder before claiming eligibility. If they mean campaign management, the design also uses a Kipps Workflow Campaign. If they name another product, prove that named product before claiming compliance. Uploading an FAQ alone does not demonstrate a saved contact.

| Gate | Automated operation | Required proof from one connected run |
| --- | --- | --- |
| SAVE | A WhatsApp enquiry creates or updates one Kipps Contact and a local enquiry. | Masked Contacts record shows a unique synthetic reference and ENQUIRED. Read it back using the API. |
| ACTION | The WhatsApp Agent invokes clinic_support. The server holds a real fixture slot, checks explicit confirmation, commits once, returns approved prep and updates Contacts to BOOKED. | Same reference on the phone, Contacts and desk. A duplicate confirmation creates no extra visit. |
| FOLLOW-UP | The scheduler independently starts a Kipps workflow for a consented reminder. The tester receives a separate WhatsApp message without typing again. | Timestamped booking, later scheduler event, campaign result, receipt on the test phone and updated contact stage. One reminder despite repeated ticks. |

Choose direct API plus the built-in campaign canvas. No n8n, Zapier, paid database, new number or additional LLM. Use the same one controlled account, same synthetic contact and same phone throughout. A scheduled draft, a manual send, a response to another incoming message or an HTTP 200 alone fails the delivery gate. Maintain separate verdicts for local functionality, live proof and organizer acceptance.

## 2. Establish the baseline before changes

The working tree already contains schema version 2, v2-turn.mjs, identity, memory, staff-work, both guards, RAG, public cache, metrics, persona and eval scripts. Inspect these before adding modules. Their presence does not establish production parity. The older owner report covered a booking and a manually reconciled handoff. It did not establish Contacts writes or an automatic reminder. Preserve original Northstar routes, clinic v1, human locks and existing visits. Never restore the older default transfer on “human”.

~~~powershell
Set-Location -LiteralPath 'D:\Kipps.ai'
git status --short
node --version
npm.cmd ci
npm.cmd test
npm.cmd run clinic:verify
npm.cmd run clinic:eval
~~~

Require Node 24. Save failures, skips and the actual checked-out revision. Inspect the current Worker deployment, dashboard version and active function target before assuming v2 is live. Use the original SQLite adapter and local Worker bindings during development. Read docs/09-delivery.md and docs/10-upgrade.md through docs/16-release.md in order. Keep credentials in ignored local storage or Worker secrets. Rotate any exposed credential still active. Never paste secrets into a prompt or report.

## 3. Implement the qualifying route first

### 3.1 Prove the provider contracts

Use the [live OpenAPI schema](https://backend.kipps.ai/api/schema/), [Swagger interface](https://backend.kipps.ai/api/docs/), [developer key guide](https://docs.kipps.ai/developer-api) and [Contacts setup](https://docs.kipps.ai/contacts/bulk-upload). The schema inspected for this plan exposes the operations below. Recheck request and response schemas before enabling writes. Save a sanitized contract fixture of paths, field types, required headers and status codes. Fail closed on drift.

- Base https://backend.kipps.ai with Authorization header using Api-Key and a server-only developer key. Keep trailing slashes. Pin the test organization and agent. Reject redirects and unapproved hosts. Add organization headers where documented. No developer key in the desk or Kipps model instructions.
- GET /tenant/organizations/ checks the selected organization, plan and numeric balance. Missing or ambiguous entitlement blocks live dispatch. Available credits alone cannot prove free delivery.
- GET /api/v1/contacts/custom-fields/ discovers the organization's exact field keys. Have the workspace admin create text fields ri_ref, ri_service, ri_stage, ri_visit_ist and ri_followup in Contacts first. Verify the actual mapping with one synthetic round trip. Avoid overwriting an existing unrelated record.
- GET /api/v1/contacts/view-details/{phone_number}/ is a scoped lookup only. Encode the E.164 number as one path segment and suppress URL logging. Match exactly. On a documented absence POST /api/v1/contacts/contacts/ with phone_number, source WHATSAPP and custom_fields. On a match PATCH /api/v1/contacts/contacts/{id}/. Read GET /api/v1/contacts/contacts/{id}/ back and compare every owned value. Test whether custom_fields merges or replaces, preserve unrelated fields, and block ambiguous matches. On create conflict look up again. Never create on timeout or permission failure.

~~~json
{"phone_number":"<verified test sender>","source":"WHATSAPP","custom_fields":{"ri_ref":"DEMO-R1","ri_service":"CONSULT","ri_stage":"ENQUIRED","ri_visit_ist":"","ri_followup":"NONE"}}
~~~

This is a proposed payload with placeholder values. Use opaque unique references and synthetic categories only. Never upload transcripts, patient history, medical details, family links, keys, codes or private notes. Contacts is a projection of the current demo journey. SQLite owns visit history and permissions. Reconcile the last version per contact to prevent an older callback overwriting a newer booking.

### 3.2 Identity and configuration

Follow [Kipps API Functions](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/function-call/api-function) and sections 3 and 9 of the clinic guide. Bind clinic_support to POST /clinic/v2/turn on the clinic host using the existing webhook header. Confirm the active provider can supply immutable sender, event ID, timestamp and original text. A model argument cannot identify the caller. Require current verified session, correct subject, matching tenant and an approved test recipient for external effects.

Use a single supervised tester for this release. Store its normalized number only as a separate Worker secret for the adapter. Match its keyed digest against the verified profile. Never reverse a digest or infer a recipient from the latest conversation. If sender metadata is missing, use staff-verified pass mode for private local work. Test the API integration with fixtures. Leave unattended live routing blocked until the trusted binding is demonstrated. Do not auto-link the previous human-owned case.

Add disabled-by-default configuration for CONTACT_SYNC, FOLLOWUP_SEND, DEMO_ACCELERATED, LIVE_UNTIL_UTC, MAX_LIVE_SENDS (one), and the approved template ID and language. Secrets include KIPPS_DEVELOPER_KEY, KIPPS_TRIGGER_URL, CLINIC_TEST_RECIPIENT and existing role/signing/identity secrets. Pass only the needed values to adapters in worker.mjs and node-server.mjs. Reject unknown flags. A missing secret disables that capability. Use fake adapters locally even if the shell has production credentials.

### 3.3 Durable work and failure handling

In schema.mjs implement a transactional v2 to v3 migration with fresh install and repeat-open coverage. Run the old migration first for v1. Snapshot an isolated database, restore and compare counts. Confirm hosted recovery before migration. Never reset the production Durable Object.

- Add contact_link(profile_id, tenant, provider_id, last_version, verified_at), unique by tenant and profile and by tenant and provider ID. Add integration_job(id, kind, subject_id, event_version, due_at, status, attempts, lease_until, correlation_id, reason, updated_at), unique by kind, subject and event version. Index status and due_at. Add delivery_event(job_id, provider_event_digest, state, occurred_at) with a unique event digest. Store no raw recipient or provider body.
- In the shared store transaction create an ENQUIRED job on save, BOOKED on confirmed booking and replacement jobs for moves or cancellation. Persist receipts before any network I/O. Drain in version order immediately after commit and on the existing scheduled tick. Require the correct contact version before dispatch. On failure show “sync pending” in the desk. Never undo a valid appointment because an external write failed.
- In src/clinic/integrations/ add contacts.mjs, campaign.mjs, dispatcher.mjs and fake.mjs. Claim jobs atomically for 60 seconds, then perform external work outside SQL. Use a five-second timeout. Retry safe reads with 1, 5 and 15 minute delays respecting Retry-After. Reconcile uncertain writes by read-back. Permanent failures enter REVIEW. Alert the supervisor after exhaustion. Never automatically repeat a possibly accepted message. A crash after dispatch enters UNKNOWN pending reconciliation.
- In tasks.mjs keep DAY_BEFORE at the existing due time, NO_SHOW_REBOOK only after recorded absence, REPORT_READY only after verified release and RETEST only with an authorized date. Use a distinct consented DEMO_REMINDER due two minutes after confirmation for judging. Label it a demo in the UI and message. Normal scheduling still uses real times. Suppress other sends for that run. The next scheduler tick may add delay. No time manipulation in production.

### 3.4 Set up the actual follow-up

1. Open the [WhatsApp Agent guide](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/introduction). Preserve the existing number. With responses disabled, review agent instructions and remove bypass transfers from the demo agent. Keep only clinic_support for administrative routing. A staff request creates work while AI continues. An explicit staff takeover suppresses all AI including replay and follow-ups.
2. In Campaigns create a new inactive workflow restricted to the supervised test. Add the [API / Webhook trigger](https://docs.kipps.ai/workflow-campaign/nodes/api-or-webhook-trigger-node). Copy the exact node URL and generated authenticated sample into secure configuration. Do not construct a URL from guesses. The schema has campaign and node-specific inbound variants. Use the sample's phone field and map only approved values. The trigger matches contacts by phone and can update them. Verify it preserves the existing reference and other fields.
3. Connect Received to the [WhatsApp template node](https://docs.kipps.ai/workflow-campaign/nodes/whatsapp-template-node). Select the existing number and an approved utility template in the tester's language. Suggested approval copy — “Sahyog demo reminder for {{1}} at {{2}} IST. Reply CHANGE to reschedule or STOP to opt out.” Use an opaque reference and date/time. Confirm template classification and variable mapping. Set no additional delay. Schedule in the Worker to allow late cancellation. No fallback calls, cross-selling or marketing.
4. Route trigger errors and unsuccessful node outcomes to review. Use only documented outcome names and [available workflow nodes](https://docs.kipps.ai/workflow-campaign/nodes). If authenticated callbacks with correlation are supported, verify origin, event freshness and deduplication. Otherwise reconcile from campaign status and Inbox with the operator. Never fabricate a delivery callback. Keep ACCEPTED, SENT, DELIVERED, READ, FAILED and UNKNOWN distinct. Update Contacts ri_followup only with observed state. Preserve stronger evidence on late or duplicate events.
5. Immediately before dispatch re-read switch, clock, remaining allowance, verified recipient, current visit version, purpose consent, opt-out, manual ownership, agent status, campaign readiness, template language and billing gate. Reserve one send atomically per run. On any failure set HELD with reason and keep a local staff draft. Once accepted, a remote message may already be in flight. Never promise recall.
6. **Zero cash rule.** Check [Meta pricing](https://business.whatsapp.com/products/platform-pricing), the actual service window from trusted last inbound time, current template category, Kipps wallet and campaign entitlement, external model billing, number waiver and renewal status. Restrict this demonstration to covered utility delivery inside the open 24-hour service window with at least 15 minutes remaining. Require evidence of zero incremental cash for every provider. No top-ups, renewals, cards, paid add-ons or out-of-window fallback. The historical 992 credits, 20 December 2026 project cutoff and 14 January 2027 trial end are not current entitlements. Respect the earlier cutoff and fail closed when dates are uncertain or expired. Stop the campaign and automatic replies at shutdown. A Worker pause alone cannot stop upstream charges.
7. If covered delivery is unavailable, show the fake provider run with a SIMULATED label, retain drafts and mark the live follow-up gate blocked. Do not substitute a second chatbot turn for a proactive reminder. Do not send to anyone else. No WhatsApp send as part of CI.

## 4. Build the hospital modules

Work in the following order after the three-step route works locally. Use src/clinic/hospital/ with a service per group, shared repositories, prepared statements, UTC timestamps, integer paise, explicit state transitions, optimistic versions and audit receipts. Wire every operation through the same policy for WhatsApp and desk. Keep current subject and actor distinct. Add a capability registry keyed H001–H116 with intent, allowed roles, verification, parser, service, evidence type, response template, follow-up and tests. An entry with no working handler fails coverage.

| Phase | Files and tables | Delivery requirement |
| --- | --- | --- |
| A | directory.mjs, branch, clinician, specialty, shift, fee_revision, panel, holiday | Seed two clearly fictional branches, six clinicians across three specialties, two languages per clinician, one holiday, one absent clinician, three modes and conflicting times. Display current fee revision before commitment. |
| B | access.mjs, person, delegation, consent_event, verification, document_grant | Seed two independent adults, one synthetic dependent, one guardian and one expiring delegate. Require explicit subject selection per session. Deny by default. No identity solely from a phone, DOB or MRN. |
| C | scheduling.mjs, resource, visit, series, waitlist, queue_event, token | Extend existing calendar. Enforce overlap by clinician, room, subject and travel buffer. Offer changes with explicit confirmation. Allocate tokens transactionally. Show estimate and last update. |
| D | diagnostics.mjs, order_record, specimen_event, report_release, clinical_work | Use fictional accession IDs, approved administrative documents and timestamped state events. Clinical staff decisions come from signed-in simulated roles. No interpretation. |
| E | pharmacy.mjs, stock_event, fulfillment, approval, plan_item | Synthetic non-drug SKUs only. Track reservations separately from inventory, staff authorization and simulated fulfillment. |
| F | finance.mjs, estimate, ledger_entry, claim, dispute | Immutable mock ledger with reversing entries. No real money, banking details, payment URLs, insurance decisions or tax invoices. |
| G | inpatient.mjs, stay, bed, milestone, visitor_grant, discharge, recall | Enforce one active occupant per bed. Restrict family visibility by scope. Require staff approval for release. |
| H | operations.mjs, roster, outage, escalation, survey, delivery_event | Add department queues, escalations, availability changes and aggregate funnel reports. No contact lists or message text in analytics. |

Use v3 for the integration tables, then numbered forward migrations for the modules. Test upgrade from every supported snapshot. Keep location maps as local SVG diagrams. Use signed short-lived single-use QR tokens containing random handles only. For document simulation use watermarked PDFs generated from fictional fields, private storage and a same-origin authenticated download with a five-minute grant. Never put grants in logs or query strings. Use local licensed dependencies pinned in package-lock for QR, PDF, ICS and offline media processing only where needed. Keep heavy media work out of the Worker.

Build the screens in public/clinic/ using the existing style. Add People, Appointments, Queue, Orders, Billing, Ward, Staff work and Diagnostics navigation. Use a persistent verified subject banner, masked references and a visible Live / Local / Simulated badge per action. Provide loading, stale, empty, refused and retry states. Use keyboard navigation and test widths 390 and 1440. Staff-only services require actual server-side role checks. Add mock roles to the isolated simulator only. Hide unavailable actions in hosted mode and reject direct API attempts.

## 5. Complete all 116 requested behaviors

Each row is a required acceptance case. Implement the interaction and its backing state, then assert the listed result. Add a paired denial or failure case. **Core** runs through the app and desk using fictional data. **Sim** requires a functional isolated provider or clinical fixture with changeable state and visible results. **Provider** needs both a local adapter and separate provider evidence to call it live. All records in every mode are synthetic. A real hospital deployment is outside this submission.

| ID | Requested behavior | Mode | Implement and demonstrate |
| --- | --- | --- | --- |
| H001 | Specialty-to-doctor search and filtering | Core | Filter by specialty, branch, mode, language and next available date. Empty results suggest clearing a filter. |
| H002 | Doctor bio, qualifications, languages, and consultation mode lookup | Core | Show approved profile, credential labels, languages and current modes from the selected doctor ID. |
| H003 | Real-time fee, package, and deposit transparency | Core | Resolve the effective tariff and show itemized ₹ total, inclusions, deposit and revision before booking. |
| H004 | Insurance, corporate panel, and TPA eligibility checks | Sim | Match mock payer, employer and TPA rules. Return provisional match or review, never a coverage guarantee. |
| H005 | Pinned clinic/hospital branch maps and parking directions | Core | Open the selected branch pin on the labeled map and show gate and step-free parking route. |
| H006 | Operating hours, holiday notices, and emergency desk routing | Core | Apply holiday overrides before hours. Route emergency requests to immediate help even when closed. |
| H007 | Pre-visit preparation instructions (fasting, hydration, medication holds) | Sim | Retrieve only the exact staff-approved order sheet. Missing fasting, hydration or medication instructions create clinical review. |
| H008 | Required document and ID checklists | Core | Return the visit-specific checklist and mark documents pending without receiving real ID. |
| H009 | Multilingual chat with automatic language detection | Core | Detect English, Hindi, Telugu and mixed wording. Explicit user language overrides detection. |
| H010 | Voice-note transcription and intent extraction | Sim | Transcribe a licensed synthetic audio clip locally with whisper.cpp. Confirm editable intent and reject low confidence. No hosted audio retention. |
| H011 | OCR/photo intake for prior prescriptions, referrals, and lab slips | Sim | OCR a generated slip locally with Tesseract. Confirm administrative fields only. Reject unreadable pages and discard files. |
| H012 | Native WhatsApp Flows intake forms (demographics, reason for visit) | Provider | Build a native Meta Flow with fictional alias, branch and reason category. Validate submitted token and replay. Label web-form fallback separately. |
| H013 | New-patient vs. returning-patient EMR profile matching | Core | Resolve verified patient mapping, distinguish new and return visits and block ambiguous matches. |
| H014 | Family/dependent profile switching under one phone number | Core | Switch to a permitted dependent, clear prior focus and prevent sibling history leakage. |
| H015 | Caregiver/attendant delegation with scoped permissions | Core | Enforce delegated read or schedule rights, expiry and immediate revocation. |
| H016 | Second-opinion and specialist referral routing | Sim | Route a supplied specialty referral to a review queue. Never derive a diagnosis. |
| H017 | Slot booking (in-person, teleconsult, home visit) | Core | Hold and confirm each mode with room, virtual capacity or travel availability. |
| H018 | Rescheduling with conflict checks and fee-policy rules | Core | Display policy and fee difference, preserve original booking until replacement commits. |
| H019 | Cancellation and refund/credit triggers | Core | Cancel once on exact confirmation and create one simulated refund or credit request. |
| H020 | Waitlist enrollment and automated slot-backfill offers | Provider | Offer the released slot to the earliest eligible consenting waitlist entry. Expire lease before offering to the next. |
| H021 | Digital OPD token generation | Core | Issue one unique token per visit and service day on check-in. |
| H022 | Live queue-position and estimated wait-time updates | Core | Compute ahead count from active tokens and estimate from recent simulated service times. Show unavailable when insufficient. |
| H023 | "Running late / on my way" check-in nudges | Core | Record late ETA, preserve place per policy and avoid duplicate nudges. |
| H024 | Doctor delay broadcasts and automatic slot shifts | Sim | Preview affected visits, shift tentative availability and request acceptance before moving confirmed visits. Simulate notice fan-out. |
| H025 | Multi-department same-day itinerary bundling | Core | Offer a conflict-free itinerary with transfer time and atomic confirmation. |
| H026 | Recurring therapy/dialysis/chemo schedule booking | Sim | Generate a staff-authorized series, show exceptions and reject partial collision without consent. |
| H027 | No-show follow-up and rebooking prompts | Provider | Trigger once after staff mark absence. Rebook only after explicit selection. |
| H028 | Calendar (.ics) invite and reminder delivery | Core | Generate valid ICS with stable UID, IST time and incremented sequence on move. Deliver to authenticated demo inbox. |
| H029 | Walk-in pre-registration via QR code scan | Core | Scan a short-lived branch QR and create one provisional walk-in registration. |
| H030 | Slot-hold timers during payment/approval checkout | Core | Show server countdown and expire hold without capturing payment or losing a prior visit. |
| H031 | Preference memory (preferred time windows, female/male clinician) | Core | Persist opted-in time and clinician preferences and permit correction or deletion. |
| H032 | Holiday/camp/vaccination drive registration | Core | Apply event age-band fixture and capacity rules. Deduplicate registrations. |
| H033 | Contactless QR/WhatsApp arrival check-in | Core | Redeem an arrival token once against the right site, subject and visit. |
| H034 | OTP, DOB, or MRN verification before exposing PHI | Sim | Use a simulated one-time challenge with expiry and attempt limit. Reject DOB or record number alone. |
| H035 | Pre-visit symptom, allergy, and current-med questionnaires | Sim | Collect only fixture option IDs in a private mock form, record completion and route to nurse. |
| H036 | Guided red-flag screening (chest pain, stroke signs, severe dyspnea) | Sim | Use clinician-reviewed scripted danger scenarios. Immediately show emergency guidance without a diagnostic interview. |
| H037 | Immediate ER/ambulance escalation with location sharing | Sim | Display India 112 and an explicit share-location preview using a fictional pin. Never dispatch or imply dispatch. |
| H038 | Nurse-triage routing with SLA timers | Sim | Create priority nursing work and escalate missed acknowledgement on the injected clock. |
| H039 | Consent capture for teleconsult, recording, and data sharing | Sim | Record separate, revocable mock consent receipts with purpose, version and time. |
| H040 | Minor/pediatric guardian verification | Sim | Verify a seeded guardian relationship and deny access after expiration. |
| H041 | Accessibility requests (wheelchair, interpreter, lift assistance) | Core | Create a wheelchair, interpreter or lift task with arrival deadline and visible status. |
| H042 | Language-preference lock for downstream staff notes | Core | Persist language lock on the case and carry it into every staff task. |
| H043 | Duplicate-patient merge flags for front-desk review | Core | Flag likely duplicate identities and require supervisor review. Never merge on name alone. |
| H044 | Arrival-to-consult handoff alerts for nursing stations | Core | Create exactly one nursing station alert on verified arrival. |
| H045 | Waiting-room educational micro-cards | Core | Show an approved administrative card in the selected language. No clinical recommendations. |
| H046 | Lab test and imaging slot booking | Core | Book lab and imaging resources with distinct durations, staff order and downtime checks. |
| H047 | Home-sample collection scheduling and phlebotomist tracking | Sim | Reserve a service zone and collection window. Advance a synthetic collector through assigned, en route and arrived. |
| H048 | Sample-collected and transit status updates | Sim | Append collected, in transit and received scans. Reject out-of-order events. |
| H049 | "Report ready" notifications | Provider | On verified release create one generic opt-in notice. Suppress after withdrawal. |
| H050 | Auth-gated PDF report delivery or expiring portal links | Sim | Verify scope again on download. Reject expired or reused grants and wrong subjects. |
| H051 | Critical/panic-value escalation straight to ordering doctor + nurse | Sim | Consume a staff-set critical flag. Open parallel doctor and nurse alerts, require acknowledgement and escalate overdue. |
| H052 | Repeat-test and trend-comparison alerts (e.g., HbA1c, TSH) | Sim | Show only a clinician-authored trend note and authorized recall date. No calculated clinical advice. |
| H053 | Radiology CD/PACS viewer link sharing | Sim | Open an expiring fixture viewer for the authorized imaging order. Reject a foreign study. |
| H054 | Rescheduling for missed fasting/prep compliance | Sim | Use a staff-marked preparation issue to offer new slots. No independent fasting advice. |
| H055 | Sample-rejection and re-draw coordination | Sim | A rejection event creates one redraw request linked to the original accession. |
| H056 | Add-on test approval links before processing | Sim | Present staff-approved add-on cost and require explicit approval before simulated processing. |
| H057 | Lab invoice and GST/tax receipt dispatch | Sim | Render a watermarked mock invoice with line totals and fixture tax amounts. |
| H058 | Package-eligibility checks (annual health checks) | Sim | Evaluate mock package dates, remaining entitlements and exclusions. |
| H059 | Post-consult e-prescription summary delivery | Sim | Release only a signed fictional visit summary after role and subject checks. |
| H060 | Pharmacy order placement (pickup or home delivery) | Sim | Create a simulated pickup or delivery reservation for a non-drug SKU. No purchase. |
| H061 | Generic/substitute approval requests (clinician-governed) | Sim | Queue a substitution request. Change the simulated item only on authorized approval. |
| H062 | Out-of-stock alerts and alternative-branch routing | Sim | Check branch stock and reserve an alternative only after acceptance. |
| H063 | Delivery rider tracking and OTP handover confirmation | Sim | Show synthetic courier stages and consume a single-use handover code. |
| H064 | Refill requests with doctor-approval workflow | Sim | Record refill request and require a mock doctor decision before any fulfillment. |
| H065 | Dose, timing, and food-interaction reminders | Sim | Render only approved reminder identifiers and schedule. Never invent medication details. |
| H066 | Refill-runway alerts before supply runs out | Sim | Use a fixture supply-end date to create one advance review task. |
| H067 | Cold-chain/vaccine storage advisories | Sim | Show approved storage-policy reference and route exceptions to staff. |
| H068 | Pill-pack / adherence check-ins | Sim | Record opted-in check-in responses without adjusting care. |
| H069 | Unused-medicine return/disposal guidance | Sim | Retrieve fictional return-desk policy and queue disposal questions for pharmacy. |
| H070 | Pharmacy receipt and warranty/batch lookup | Sim | Retrieve scoped mock batch, receipt and warranty status without exposing another buyer. |
| H071 | Itemized estimate generation and patient sign-off | Sim | Calculate paise totals and bind simulated acceptance to the estimate version. |
| H072 | Payment link generation (UPI, cards, wallets, netbanking) | Sim | Offer UPI, card, wallet and netbanking in a local sandbox screen with no external payment destination. |
| H073 | Instant payment receipts and ledger updates | Sim | Apply a signed fixture success event exactly once and issue a watermarked receipt. |
| H074 | Advance/deposit reminders for IPD admission or procedures | Sim | Schedule deposit tasks only while the synthetic balance is outstanding. |
| H075 | Partial payment, EMI, or scholarship/aid routing | Sim | Record a partial amount and route financial assistance requests for review. No lending decision. |
| H076 | Insurance pre-authorization submission & status alerts | Sim | Submit a synthetic claim to the fake payer and show pending, approved or denied events. |
| H077 | Deficiency/query document requests from TPA/insurer | Sim | List missing document categories and acknowledge simulated submissions. |
| H078 | Cashless approval vs. co-pay breakdown notifications | Sim | Show payer-approved amount, copay and uncovered remainder with balanced totals. |
| H079 | Interim IPD bill summaries for attendants | Sim | Provide authorized attendants a dated stay subtotal with scope-limited line items. |
| H080 | Discharge summary, final bill, and claim-packet delivery | Sim | Release a scoped three-document discharge bundle after staff sign-off. |
| H081 | Refund status updates and bank-reference tracking | Sim | Track a reversed ledger entry and synthetic reference through settlement. |
| H082 | Failed-payment retry nudges with idempotency | Sim | Reuse the payment intent, reconcile ambiguous results and suppress retry after success. |
| H083 | Corporate/employer billing verification | Sim | Match the fictional employer contract and route mismatches for verification. |
| H084 | Billing-dispute escalation to revenue desk | Sim | Link disputed invoice lines to revenue work and record a resolution. |
| H085 | Admission readiness checklists and bed-hold updates | Sim | Display missing admission requirements and expire an unconfirmed bed reservation. |
| H086 | Pre-op NPO/fasting and skin-prep confirmations | Sim | Record checklist completion against an approved order. No generated preparation directions. |
| H087 | Surgery start, completion, and recovery-room updates for family | Sim | Advance staff-entered milestones and notify only authorized family fixtures. |
| H088 | Daily doctor-round notes / attendant briefings (role-gated) | Sim | Show the released attendant summary only. Restrict clinical notes to the mock clinical role. |
| H089 | Visitor-pass QR issuance and timing rules | Core | Issue a one-time visitor QR for a permitted interval and reject replay or excessive visitors. |
| H090 | Dietary preference and allergen confirmation | Sim | Record fixture preferences and flag conflicting allergen selections for staff review. |
| H091 | Discharge-meds reconciliation and home-care brief | Sim | Require a clinician reconciliation sign-off before releasing the fictional care brief. |
| H092 | Follow-up appointment auto-booking at discharge | Sim | With recorded appointment authorization reserve the approved follow-up at discharge, otherwise offer a hold. |
| H093 | Physiotherapy / wound-dressing home-visit scheduling | Sim | Schedule an authorized home service with staff and travel constraints. |
| H094 | Post-discharge feedback and escalation capture | Core | Capture feedback once and open a linked service issue when requested. |
| H095 | 24/72-hour post-op and post-discharge check-ins | Sim | Schedule distinct 24-hour and 72-hour check-ins, suppressing revoked consent. |
| H096 | Adverse-event / side-effect triage escalation | Sim | Flag supplied adverse-event fixture for immediate clinical review and emergency help when indicated. |
| H097 | Immunization schedules and due-date recalls | Sim | Use only staff-approved vaccine due dates and close recalls on recorded completion. |
| H098 | Chronic-disease nudges (BP/glucose logs, eye/foot exams) | Sim | Trigger consented care-plan tasks using fixture dates. Never interpret readings. |
| H099 | Screening reminders (mammography, dental, lipid panels) | Sim | Schedule only explicit clinician-approved screening dates. |
| H100 | Doctor-approved care-plan FAQs | Sim | Restrict retrieval to the current person's released plan revision and abstain on missing support. |
| H101 | Caregiver burnout and support-group links | Sim | Offer reviewed caregiver support resources and consented staff follow-up. |
| H102 | Verified review/CSAT routing (internal recovery for low scores) | Core | Collect one score per completed visit. Open recovery work for low scores without selective public review requests. |
| H103 | Referral tracking and thank-you/status updates | Core | Track referral status and send only a synthetic acknowledgement with no third-party visit details. |
| H104 | Seasonal advisory broadcasts (opt-in marketing only) | Sim | Preview segmented opt-in notices in the simulator. Exclude withdrawn contacts and disable real marketing. |
| H105 | Seamless human-agent handoff with full context & EMR summary | Provider | On explicit staff claim lock AI, show the authorized context packet, confirm manual ownership and require staff release. |
| H106 | Department-based inbox routing and SLA breach alerts | Core | Assign work by department with timers, dedupe and one supervisor alert on breach. |
| H107 | Doctor leave, shift-change, and locum broadcast tools | Sim | Preview leave or locum changes and simulated notices. Preserve original bookings until accepted. |
| H108 | Bed/OT/cath-lab turnover status pings for coordinators | Sim | Track occupied, cleaning, ready and unavailable states. Notify the coordinator once on readiness. |
| H109 | Critical reagent, blood-bank, or pharmacy stock-low alerts | Sim | Raise a threshold-crossing stock alert and reset after replenishment. No clinical allocation. |
| H110 | Equipment downtime rerouting (e.g., MRI/CT offline) | Sim | Block affected slots, enumerate visits and offer an available alternate resource. |
| H111 | Staff on-call roster lookup and escalation chains | Sim | Resolve the active mock shift, then backup and supervisor. Hide staff details from public chat. |
| H112 | Granular opt-in/opt-out consent ledger per message category | Core | Write append-only grants and withdrawals by purpose and channel. Recheck before every send. |
| H113 | Audit-ready PHI access, export, and redaction logs | Core | Record actor, scope, purpose, outcome and time for access and export. Verify redaction without recording content. |
| H114 | Webhook retry queues, dead-letter alerts, and duplicate-token guards | Core | Exercise replay, timeout, dead-letter review and stale leases. Never duplicate a token or send. |
| H115 | Template quality-rating & 24-hour window fallback handling | Provider | Block unknown or poor template status and closed windows. Keep a held draft with reason. |
| H116 | Analytics: drop-off funnels, no-show rates, deflection, CSAT | Core | Show scoped counts and denominators for conversion, abandonment, absence, self-service and satisfaction. |

## 6. Safety, retrieval and diagnostics

Apply [sections 7.1–7.6](practical%20approach.md) to all new modules. Audit actual code against the guide. Enforce strict request schemas, request-size limits, duplicate-key rejection, scoped object access, tenant isolation and per-sender rate limits. Keep raw commands separate from normalized search strings. Reject model-supplied role, sender, approval and payment state. Pin provider destinations, redact exceptions and use textContent for output. Disable arbitrary tools. Test adversarial user messages, poisoned facts, staff notes and forged callbacks. Treat model text as untrusted. No guarantee of perfect injection prevention.

Use approved public facts for stable information, SQL for mutable facts and authenticated records for private questions. Every document carries language, topic, owner, approval, version, expiry and source. Cache public fragments only for five minutes, 128 entries maximum. Validate source revision on hit. Never cache private replies. Validate each reply against the resource, subject, consent, current state and language. Suppress AI after takeover. For urgent scenarios show a reviewed India-specific emergency direction referencing [112](https://112.gov.in/). Never delay emergency directions while gathering details. The assistant cannot dispatch help.

Report trace IDs, job state, latency, cache counts, scheduler heartbeat and redacted error reasons. No phone, text or file content. Define funnel by unique enquiry and event time. Conversion is confirmed enquiries divided by saved enquiries. Drop-off is unbooked enquiries after 24 hours divided by enquiries old enough to observe. No-show rate is recorded absences divided by attended plus absent visits. Self-service is resolved cases without staff action divided by resolved cases. CSAT is mean submitted score with sample count. Empty denominators show no samples.

## 7. Verification and submission package

1. Add test/clinic-contacts.test.mjs, clinic-dispatch.test.mjs and clinic-hospital.test.mjs with isolated SQLite, fake clock, deterministic IDs and injectable transports. Deny real network in tests. Validate contact creation, repeat enquiry, unrelated field retention, version order, provider rejection, opt-out between ticks, moved and cancelled visits, manual lock, duplicate events, expired entitlement and unknown delivery. Simulate restart after provider acceptance. Require no duplicate send.
2. Create fixtures/clinic/hospital-cases.jsonl and scripts/clinic-submission.mjs. Register npm script clinic:submission. Parse the H rows in this file and require exactly H001 through H116. For each run at least one success and one denied or failure scenario against actual handler and stored state. Reject duplicate IDs, placeholder assertions, missing cases, skipped checks and unexpected network calls. Require at least 232 checks beyond the existing evals. Keep existing C01–C20 and 120-case evaluation expectations. Confirm actual counts. Never use the response template itself as the expected answer.
3. Add an automated three-step fixture. At T0 request a consultation with a verified fictional sender. Assert a saved enquiry and one contact. Confirm the second offered slot using a fresh exact BOOK command. Assert the visit, prep and contact projection. Advance the injected clock past the reminder, run the tick twice and simulate a verified delivery event twice. Assert one send and one final stage. Repeat with consent withdrawn, staff ownership and billing disabled. Expect zero sends. Use a visible fake inbox and a simulated clock label.
4. Run the commands below after adding the new script. Use separate terminals for long-lived processes. Run the original smoke and desk checks per [08](docs/08-tests.md). Exercise the clinic through local Wrangler using isolated storage, including unauthorized API access and privacy checks. Restore a backup in a clean fixture. Compare locks, work and delivery receipts.

~~~powershell
npm.cmd test
npm.cmd run clinic:verify
npm.cmd run clinic:eval
npm.cmd run clinic:submission
npx.cmd --no-install wrangler dev --local --config wrangler.clinic.jsonc --port 8792
~~~

5. Deploy only the clinic configuration in a separate authorized release after all local checks and a recovery rehearsal. Start with sends disabled. Verify /health, desk authorization, paused webhook and migrations. Use [the operator guide](docs/19-clinic-live.md) for role access. Confirm live provider credentials and the current covered window before enabling the one-recipient run. Activate workflow, then Worker, then Inbox replies. Use the owner's second phone. Request a future available date, grant reminder consent, select and confirm. Show the contact before and after booking. Stop typing and wait for the separate message. Record delivery evidence before marking the gate passed.
6. Disable automatic replies, disable sending, stop the campaign, pause the Worker, revoke passes and reconcile remaining jobs. Recheck Meta, Kipps, Gemini and hosting balances. On a failure preserve evidence and recovery state. Never revert incompatible code onto a newer database.
7. Update README.md, TEST_REPORT.md, docs/05-kipps.md, docs/19-clinic-live.md and add docs/submission-evidence.md. Include revision, run time, each gate verdict, masked correlation reference, before/after counts, redacted evidence links, cost delta, fallback behavior and unanswered provider conditions. Record a short demo in order from enquiry through delivery. Blur numbers, IDs, headers and credentials. Mark each H row LOCAL PASS, LIVE PASS, FAILED or BLOCKED with test IDs. No submission claim until both organizer gates have evidence. A simulated medical workflow never becomes a clinical deployment by passing a fixture.

## 8. Resource register

Use these as research references. Reimplement the patterns in the current Node stack. Review licenses and attribution before copying any content. Keep external datasets out of production. No repository below is an execution dependency.

- [mahmoud-mohsen97/Hospital_Chatbot](https://github.com/mahmoud-mohsen97/Hospital_Chatbot) — Model FAQ and topic routing. Author new fictional facts.
- [nourhan-ali-ml/Healthcare-RAG-Assistant](https://github.com/nourhan-ali-ml/Healthcare-RAG-Assistant) — Use document metadata and retrieval evaluations. Exclude clinical manuals.
- [Abhisheksuwalka/healthcare-knowledge-assistant](https://github.com/Abhisheksuwalka/healthcare-knowledge-assistant) — Study role-specific refusals and context boundaries.
- [tewhatuora/security-response-SOP](https://github.com/tewhatuora/security-response-SOP) — Use SOP format only. No foreign hospital policy transfer.
- [MD-IRFAN-RAJ/Hospital-ERP-AI](https://github.com/MD-IRFAN-RAJ/Hospital-ERP-AI) — Proposed ERP reference. Direct page unavailable in this review. Do not depend on it.
- [sachinsharma3191/hospital-ai-mcp](https://github.com/sachinsharma3191/hospital-ai-mcp) — Proposed operations reference. Direct page unavailable in this review. Use the local event model.
- [NHA-ABDM](https://github.com/NHA-ABDM) — Review official reference repositories for identifier separation. No live ABDM enrollment.
- [PSMRI/AMRIT-Docs](https://github.com/PSMRI/AMRIT-Docs/blob/main/architecture/integrations/abdm-fhir-developer-intro/README.md) — Review consent and health information exchange vocabulary.
- [prabhatKumar65/PMJAY-Chatbot-POC](https://github.com/prabhatKumar65/PMJAY-Chatbot-POC) — Use as a conversational example only. No authoritative benefit checks.
- [abachaa/MedQuAD](https://github.com/abachaa/MedQuAD) — Study the question taxonomy for out-of-scope evaluations. Do not generate clinical answers.
- [abachaa/Existing-Medical-QA-Datasets](https://github.com/abachaa/Existing-Medical-QA-Datasets) — Dataset discovery only. Check each license.
- [synthetichealth/synthea](https://github.com/synthetichealth/synthea) — Use synthetic encounter relationships as a model.
- [synthetichealth/synthea-sample-data](https://github.com/synthetichealth/synthea-sample-data) — Inspect file shapes and author a minimal original fixture.
- [rearc-data/hospitals-hifld](https://github.com/rearc-data/hospitals-hifld) — Study facility field structure only. Do not import US locations as Indian branches.

Additional implementation references include [Meta Flows](https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/changelog/), [whisper.cpp](https://github.com/ggml-org/whisper.cpp), [Tesseract](https://github.com/tesseract-ocr/tesseract), [iCalendar RFC 5545](https://www.rfc-editor.org/rfc/rfc5545), [OWASP prompt injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) and [Cloudflare Durable Object recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). Verify compatibility and entitlement at implementation time.
