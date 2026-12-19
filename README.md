# ResolveIQ / Sahyog Clinic

**Kipps WhatsApp Agent | Customer Support | 22 December 2026 submission window**

A family needs to check a clinic visit on a shared phone. Sahyog answers routine questions, verifies access before revealing visit details and hands sensitive requests to reception without continuing the conversation over a human.

[Try the hosted desk](https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/) (staff access, last documented v1) / [One-page submission and demo](docs/submission.md) / [Test report](TEST_REPORT.md) / [Operator guide](docs/19-clinic-live.md)

**Local v2 workflow**

1. Classify the question and retrieve an approved public answer in English, Hindi or Telugu.
2. Check the session before showing private context. Require the exact confirmation for a proposed booking.
3. Record the confirmed visit and prepare instructions. Keep follow-up drafts with staff.
4. Route clinical requests to a human, persist ownership and suppress further bot replies.

```mermaid
flowchart LR
  A[WhatsApp] --> B[Kipps Agent]
  B -->|clinic_support| C[Cloudflare Worker]
  C --> D{Policy}
  D -->|Public| E[Approved FAQ]
  D -->|Verified| F[Durable Object / SQLite]
  D -->|Escalate| G[Staff queue]
  G --> H[Operator in Kipps Inbox]
  F --> I[Clinic desk]
```

## Run locally

Use Node 24 and npm in a fresh checkout. No API keys are needed for the isolated demo.

```sh
npm ci
npm test
npm run clinic:verify
npm run clinic:eval
npm run clinic:demo
```

Open [the local desk](http://127.0.0.1:8792/) and use fictional records only. Stop with Ctrl+C. In Windows PowerShell with restricted scripts, substitute npm.cmd for npm.

## Evidence boundary

The automated checks exercise local code. Hosted v2 migration, live WhatsApp delivery, phone latency, operator takeover in Inbox and a public demo video remain unverified. Keep Auto Reply off pending the [live checklist](docs/19-clinic-live.md). The user-reported extension changes submission scheduling only.

[Deployment history](docs/18-live-status.md) / [Original Northstar project and engineering index](docs/northstar-archive.md) / [Cost controls](docs/07-cost-and-operations.md)
