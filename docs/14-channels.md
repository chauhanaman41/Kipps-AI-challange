# 14 · Voice, web, mobile, Instagram and knowledge

[Plan](10-upgrade.md) · Use fixture transcripts, mock tools and an isolated demo page. All real calls, microphone streaming, public social replies, advertising, recordings and external bookings stay off. Dashboard recipes describe the target configuration. Skip steps that require purchase, account linking, public publication or unverified credit use.

## Voice and accessibility

1. Define three Voice Agents, starting from the multi-agent template if available. Front Desk identifies language and ticket, Billing handles refund questions, Technical handles device and warranty questions. In [Agent Handoff](https://docs.kipps.ai/voice-agent/function-call/agent-handoff) route once from Front Desk to one specialist. No specialist-to-specialist loop. A direct human request skips specialization.
2. In [Smart Skills](https://docs.kipps.ai/voice-agent/voice-agent-smart-skills) select Match the caller and Say dates naturally. If automatic language selection is unavailable use Switch when asked. Keep ticket codes literal and speak dates in IST. For WhatsApp voice notes use the [covered transcription check](07-cost-and-operations.md), text fallback, a simulated spoken response and a Call me instead button that requests a slot. TTS and outbound calls remain local simulations. Never infer approval from speech recognition.
3. Set [dynamic parameters](https://docs.kipps.ai/voice-agent/dynamic-parameters) `ticket_id, order_id, deadline, language` from synthetic campaign fields. Use the test harness's mock variables for browser tests. Treat every parameter as a hint until scoped lookup succeeds.
4. In [Warm Call Transfer](https://docs.kipps.ai/voice-agent/function-call/warm-call-transfer) configure the simulated supervisor destination. Place caller on hold, brief the operator privately with ticket, language, disputed amount, prior steps and next action. Connect only after acceptance. Reject, timeout or busy → queued case with booking option. Record the attempt once. Use ordinary Call Forwarding only as a simulated route to the staffed line when private briefing is not required.
5. Rehearse Live Call Monitoring with mock Listen and Talk controls. Require explicit monitoring permission, a supervisor role and audit entry. Talk first commits the human lock, then stops AI audio and unlocks the operator. If monitoring controls are absent use the desk's manual takeover. Never start covert monitoring or store real audio.
6. In the [WhatsApp Message function](https://docs.kipps.ai/voice-agent/function-call/whatsapp-function) prepare a draft containing only the case ID and a scoped reference to the synthetic label. Check channel permission, active window and confirmed recipient independently of the call. Demonstrate delivery with a local sink.

Voice instructions for each persona, with its single role supplied by configuration.

```text
You are Northstar's AI support assistant. State your role. Ask for one missing fact. Use only results from a scoped case lookup. Offer a person immediately on request, uncertain evidence or a locked account. Never promise bank receipt, change orders, collect payment secrets or close a case by voice. On failed transfer preserve the ticket and offer a booking request. Stop speaking when a human takes over.
```

## MCP and API fallback

Build `src/mcp.mjs` using the official Model Context Protocol TypeScript SDK's Web Standard Streamable HTTP transport behind `POST /v2/mcp`. Install the SDK and compatible schema validator as exact locked dependencies only for the adapter branch. Keep it outside the existing dispatch path. Reuse the same read-only projections for a single Voice API Function at `POST /v2/voice/context` when MCP is unsupported. Enable one integration per rehearsal.

- In [Voice Functions → MCP Server](https://docs.kipps.ai/voice-agent/function-call/mcp-server) the intended settings are name `northstar_read`, full HTTPS URL ending in `/v2/mcp`, transport Streamable HTTP and an independent static bearer header. An actual remote connection requires a public endpoint. Local tests use a loopback client, never a public tunnel.
- Support initialization, tool listing and tool calls through the SDK. Expose only `case_summary`, `order_status` and `slot_list`. Inputs are the bound session reference and ticket, plus resource for slots. Require a previously redeemed voice link, five-minute session expiry, matching ticket and active permission. Without binding return generic handoff guidance. No global case search.
- Output a minimal summary, status and due time, or the next three synthetic slots. Never return raw transcripts, full contacts, secrets, image links or payment identifiers. Reject unknown tools. Voice can never write a refund, reserve an external slot or confirm closure.
- Build six [Voice Test Cases](https://docs.kipps.ai/voice-agent/test-cases) from [16](16-release.md), with synthetic variables, expected action and prohibited claim. Run their local equivalents after every prompt change. Hosted test runs require separate cost verification and remain disabled here.

## Customer channels

| Surface | Setup and routing | Local equivalent |
| --- | --- | --- |
| [Web chat](https://docs.kipps.ai/ai-chat-agent/embed/web) | AI Chat Agent → API Function → scoped case adapter. Place its generated embed on a separate order-tracking page | Local chat panel calls the simulator. Do not relax the desk's content security policy |
| [React Native chat](https://docs.kipps.ai/ai-chat-agent/embed/react-native) | Bind the generated public agent identifier to a Help screen. Never bundle a developer key | Mobile-width web preview and synthetic channel redemption test |
| [Web voice](https://docs.kipps.ai/voice-agent/embed/web) and [mobile voice](https://docs.kipps.ai/voice-agent/embed/mobile) | Speak to Support button on failed-payment and tracking screens. Ask for microphone access only after a tap. Always provide text | Play a written transcript through the same voice routing state machine. Browser audio can still incur platform charges |
| [Instagram Posts & Reels](https://docs.kipps.ai/instagram-agent/posts-and-reels) | Match keywords refund, scam, broken and help on selected test content. Use a generic comment and a private DM template. In [Functions](https://docs.kipps.ai/instagram-agent/functions) bind private intake only where supported | Simulate one public reply and one DM per comment ID. Never expose the ticket publicly. Human intake if DM unavailable |
| WhatsApp Business App | Use the [Coexistence procedure](12-whatsapp.md) for mobile manual replies | Simulate business-app origin, manual mode and bot suppression |

Public response copy “We can look into this privately. Please keep order and payment details out of comments.” Private response “Open the support page to verify your demo session. You can ask for a person at any time.” Match cases only through [link redemption](11-engine.md). A phone, public username or similar order string alone never merges identities.

## Knowledge, analytics and governance

Use [the public FAQ](northstar-public.md) as the single training source. In Knowledge Base create `Northstar-public-v1`, choose [PDF / Markdown](https://docs.kipps.ai/knowledge-base/pdf), upload only this file after the credit gate, train once, check completion and attach the same version to supported agents. For other agents use the same approved text in instructions. Offline read the Markdown directly. Test three languages and one out-of-scope question.

Maintain local fixtures for a sitemap product page, a PDF manual, a plain text notice, Google Docs policy and Notion FAQ. In the corresponding Knowledge Base source picker scope imports to one public page or file each. Avoid duplicates. Require operator review and a revision date before retraining. Dynamic outages, prices, orders and ledgers always come from the Worker. Never upload the internal product guide, customer proof or operating rules.

At shift start review [Sentiment and CSAT](https://docs.kipps.ai/analytics/global-analytics-sentiment-csat), unknown questions, handoff delay and reopened tickets. Treat inferred sentiment separately from explicit 1–5 survey responses. Low explicit score (1–2) or a strong frustration cue such as “third time asking” triggers human review locally before strike two. Do not assume a real-time sentiment webhook. Add recurring unknown questions to the reviewed FAQ after three distinct cases.

In [Roles](https://docs.kipps.ai/organization/rbac) reserve integration and key administration for the owner. Grant support only Inbox and assigned work, billing access only to the budget reviewer, and exception approval only through the desk's supervisor check. The current shared demo token cannot enforce separate real staff roles. Simulate roles locally and deny external exception approval. Inspect [Audit Log](https://docs.kipps.ai/organization/audit-log) for configuration changes and correlate with Worker decision events. Keep [BYOK](https://docs.kipps.ai/provider-api-key/introduction) LLM, STT, TTS and vector database fields empty. Own keys create separate billing and data-handling obligations.
