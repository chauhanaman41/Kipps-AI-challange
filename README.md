# ResolveIQ | WhatsApp support for Northstar Electronics

**Clinic deployment, 16 December 2026** — [Hosted Sahyog desk](https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/) and [operator instructions](docs/19-clinic-live.md). The shared WhatsApp agent now routes to Sahyog. Auto Reply is off and the clinic is paused pending a supervised phone test. This supersedes earlier local-only status.

A customer asks to cancel an order. ResolveIQ checks who owns it, checks whether it has shipped, asks for confirmation, changes the mock order **once** and reads it back. A customer who disputes a partial refund goes straight to a human with the payment record and the conversation. Both get a case number. Neither case closes on silence.

**Status on 16 December 2026** · Baseline Northstar v1/v2 and the upgraded **Sahyog Demo Clinic Appointment CRM** (`src/clinic/*`, `public/clinic/*`, `wrangler.clinic.jsonc`, `clinic:eval` 122-case cold/warm harness, `C01–C20` verification, `SAHYOG-R1` persona fixture, RAG + LRU public cache, memory profiles, deduplicated `clinic_work`, input/output guardrails, and Supervisor diagnostics) are implemented and verified locally with zero runtime spend (`mode = PAUSED`, external delivery disabled). Hosted `resolveiq-sahyog-clinic` remains on `v1` pending live DO backup snapshot, interactive `CLINIC_IDENTITY_SECRET` provisioning, and supervised Kipps `/clinic/v2/turn` activation. See [live status](docs/18-live-status.md), [practical approach](practical%20approach.md), and [test report](TEST_REPORT.md).

[Local demo, verification commands and live handoff](docs/17-handoff.md) · Run `npm.cmd run lab` for Northstar (port 8790), `npm.cmd run clinic:init` then `npm.cmd run clinic` for Sahyog Clinic desk (port 8791), `npm.cmd run clinic:demo` for the isolated demo sandbox (port 8792), `npm.cmd run clinic:persona` for the `SAHYOG-R1` Riya/Kabir walkthrough (port 8793), or `npm.cmd run clinic:eval` for the offline 122-case eval suite.

## Upgrade implementation

Follow [10 · Roadmap and operating profiles](docs/10-upgrade.md) through [16 · Release checklist](docs/16-release.md). Local implementation, migration 2, `/v2/*` endpoints, MCP server, 15 scenario fixtures, and upgraded desk UI are complete for the `LOCAL` profile; paid/external Kipps adapters remain disabled unless explicitly configured.

| Build area | Guide |
| --- | --- |
| Schema migration, API contracts, consent and bookings | [11 · Worker extensions](docs/11-engine.md) |
| WhatsApp Flow, CRM, evidence and handoff | [12 · Guided support](docs/12-whatsapp.md) |
| Campaigns, triggers, proactive support and loyalty | [13 · Workflow recipes](docs/13-workflows.md) |
| Voice, MCP, Instagram, browser and mobile | [14 · Channel setup](docs/14-channels.md) and [public FAQ](docs/northstar-public.md) |
| Reusable daily-life examples | [15 · Scenario library](docs/15-scenarios.md) |
| Regression gates, rollout and ₹0 budget | [16 · Release checklist](docs/16-release.md) |

## Quick start (local development)

```powershell
npm.cmd ci
# Generate local secrets in .dev.vars (gitignored) per docs/04-tools.md
npm.cmd test
npm.cmd run dev    # Terminal A: http://127.0.0.1:8787
npm.cmd run smoke  # Terminal B: loopback HTTP & latency verification
```

See [TEST_REPORT.md](TEST_REPORT.md) for observed local test results and skipped live checks.

## Start here

1. Read the [spending limits](docs/07-cost-and-operations.md) before opening a live agent. Check that the grant, number and model belong to a dedicated, covered workspace.
2. Follow the [Windows setup](docs/04-tools.md) and [build order](docs/09-delivery.md). Complete the first local tracking conversation before spending any credits.
3. Connect the [Kipps WhatsApp Agent](docs/05-kipps.md), paste the [instructions](docs/06-agent.md) and run the [acceptance cases](docs/08-tests.md). Record the successful live path during build week.

| Build question | Authoritative guide |
| --- | --- |
| What can the bot do, and when must it stop? | [01 · Product and store policy](docs/01-product.md) |
| Where does state live? How do retries, evidence and deadlines work? | [02 · Architecture, SQL and seed data](docs/02-architecture.md) |
| Which requests should the server accept? What does the operator see? | [03 · HTTP contracts and desk](docs/03-contracts.md) |
| How do I install, run, deploy and connect n8n? | [04 · Tools and deployment](docs/04-tools.md) |
| Which Kipps features and API paths are documented? | [05 · Kipps integration](docs/05-kipps.md) |
| What do I paste into the agent? | [06 · Prompt, tool fields and reply copy](docs/06-agent.md) |
| How do I keep cash spend at ₹0, recover and shut down? | [07 · Budget and operations](docs/07-cost-and-operations.md) |
| How do I prove that it works? | [08 · Acceptance tests and measurements](docs/08-tests.md) |
| What should I build each day and submit? | [09 · Delivery and demo](docs/09-delivery.md) |

## Current implementation

- **Channel** · Kipps WhatsApp AI Agent calls one API Function. Kipps Inbox handles manual replies. English, Hindi and Telugu text ship first. One short voice-note test is gated by coverage.
- **Backend** · JavaScript on Cloudflare Workers Free, one SQLite-backed Durable Object for the demo store, a plain browser operator desk and a local message simulator. No paid database, LLM key, custom domain, messaging gateway or real payments.
- **Follow-up** · Local n8n calls the deadline check every minute. A Worker cron catches missed checks. The desk raises alerts and prepares updates. The operator sends allowed follow-ups in Inbox. No outbound campaign.
- **Cost** · ₹0 additional service spend is a hard limit. Local testing needs no Kipps account. A WhatsApp deployment runs only during verified grant coverage. When that ends, keep the local simulator, recorded walkthrough and source. Ongoing free live WhatsApp service is **not guaranteed**.

The [official Season 2 page](https://www.kipps.ai/hackathon/new-age-india-2026) describes the support track, at least three automated steps, the selected developers' 1,000 build-week credits and the **20 December 2026, 11:59 PM IST** deadline. Target a recorded WhatsApp walkthrough, repository and short write-up. A simulator alone cannot demonstrate the chosen live track.

Implementation agents should read [AGENTS.md](AGENTS.md) first.
