# ResolveIQ: WhatsApp Resolution and Escalation Plan

## Submission answers (copy and paste)

ResolveIQ is a WhatsApp support agent that decides, acts, verifies, and knows when to hand over. Register by midnight IST on Dec 10.

**Problem statement**

```text
Customers get trapped in bot loops, auto-replies, silent WhatsApp chats, falsely closed tickets, wrongful refund denials and unauthorised AI promises, and when they finally reach a human they must repeat everything to someone who often lacks the context or authority to fix it.
```

**Proposed solution**

```text
ResolveIQ is a multilingual WhatsApp support workflow built on the Kipps WhatsApp Agent that identifies the customer and intent, checks live order, payment and ticket state, resolves routine queries (tracking, cancellation, returns, refunds, billing) through policy-controlled actions, verifies the outcome before closing any case, never promises anything the backend has not confirmed, and escalates on clear triggers (request for a human, two failed attempts, high value or account lock, weak evidence for a denial, outage, or missed deadline) by sending a human with the right authority a complete packet containing the summary, transcript, evidence, actions already tried and recommended next step, while the customer gets a ticket ID, a response deadline and automatic follow-ups until the issue is truly solved.
```

**How I will use Kipps.AI**

```text
I will use the Kipps WhatsApp Agent as the customer-facing layer to understand text and voice notes in English and Indian languages, connect it through the Kipps API and n8n to order, payment and ticketing tools plus a case-state database, run a multi-step flow of classify, verify, decide, act, confirm and escalate, hand conversations to human agents in the Kipps inbox with a structured context summary, trigger deadline reminders and Slack or email alerts so no case goes silent, and optionally add the Kipps Voice Agent to call customers about urgent unresolved cases.
```

## How the workflow works

&#91;embedded content: support workflow · 5 steps and human handoff\]

Escalation fires immediately when any of these is true:

- The customer asks for a human.
- Two attempts fail, or the same question repeats.
- The case involves an account lock, ban, legal threat or an amount above the set limit.
- The bot would deny a refund despite photo or payment proof.
- A backend tool errors, an outage is detected, or a promised deadline is about to pass.

The handoff packet holds the ticket ID, customer, language, one-line issue, transcript, evidence, actions tried, trigger, and recommended next step. The AI stops replying while a human owns the chat. If no one picks up in time, n8n alerts a supervisor and tells the customer the new deadline.

## All 20 failures, mapped to fixes

The 20 cases reduce to six failure patterns. ResolveIQ prevents these in a business that deploys it; it cannot repair other companies' internal systems. Case numbers refer to your research file, and I have not re-verified those cases.

| Pattern | Cases | Fix | Demo test |
| --- | --- | --- | --- |
| Bot loops and blocked humans | 1 WhatsApp, 3 Hostinger, 8 StubHub, 17 Bajaj, 18 Prolific | "Human" always works; two-strike limit; account locks and time-critical events jump the queue; link failures open a ticket | Ask twice about a locked account |
| Silence and auto-reply only | 5 SKMEI, 6 Ajazz, 7 Supercell, 10 Headphone Zone | Ticket ID and deadline at once; self-service cancel and tracking; stalled-shipment and unanswered-ticket timers | Let a ticket deadline expire |
| Wrong state or false closure | 4 G2A, 15 Eneba, 19 Freecash | New issue never merges into a closed ticket; "resolved" needs backend proof and customer confirmation; failed replacement reopens | Replacement key fails again |
| Refund and billing failures | 11 Amazon India, 12 DoorDash, 13 Swiggy Instamart, 14 Cursor | Check payment ledger; read photo evidence; partial credit stays appealable; empty or odd data goes to a human | Expired-product photo; disputed partial refund |
| Unsafe AI actions or promises | 2 Meta Business, 9 Raleigh leasing | Label the AI; promises only from approved policy; human approval for exceptions; opt-in, approved templates and send-rate limits to lower ban risk | Ask the bot to extend a payment date |
| Outages and channel changes | 16 Eight Sleep, 20 Amex India | Detect complaint spikes; open one incident; block paid-replacement offers during it; broadcast updates; keep a human fallback | Five identical device failures |

## Kipps.AI setup and build plan

Build one demo business, a fictional online electronics store with mock order and payment data. A deep working flow will score better than 20 shallow ones.

| Layer | Tool | Job |
| --- | --- | --- |
| Conversation | Kipps WhatsApp Agent | Intent, language, replies, knowledge base |
| Logic | n8n with Kipps API | Rules, tool calls, timers, retries |
| Case memory | Google Sheets or Postgres | State, attempts, owner (AI or human), deadline |
| Handoff | Kipps inbox, Slack or email | Human takeover with context packet |
| Bonus | Kipps Voice Agent | Callback on urgent overdue cases |

Kipps' [launch page](https://www.producthunt.com/p/kipps-ai/kipps-ai-whatsapp-agent) describes voice-note understanding, 100+ languages, and human loop-in through API calls, CRM updates, email, WhatsApp or Slack, with replies from the Kipps inbox. Confirm exact API and webhook support at office hours.

### Build week

| Date | Deliverable |
| --- | --- |
| Dec 13 | Kipps agent connected to n8n; mock data ready |
| Dec 14 | Intent detection, customer lookup, case state |
| Dec 15 | Tracking, cancellation and refund flows |
| Dec 16 | Escalation rules and handoff packet |
| Dec 17 | Deadline timers, verified closure, reopen |
| Dec 18 | English, Hindi and Telugu tests; voice if time allows |
| Dec 19 | Run the failure tests above; fix; record video |
| Dec 20 | Submit repo, write-up and demo before 11:59 PM IST |

Track these in the demo: share resolved without a human, time to handoff, repeat questions after handoff (target zero), and reopened cases. Watch the 1,000 credits by testing logic with mock messages first. Outside WhatsApp's 24-hour reply window, follow-ups need approved templates.
