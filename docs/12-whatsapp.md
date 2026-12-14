# 12 · Guided WhatsApp and operator setup

[Plan](10-upgrade.md) · [Engine](11-engine.md) · Use a separate draft agent named `Northstar Guided`. Keep the current agent live configuration untouched. Follow [the spend gate](07-cost-and-operations.md) before any dashboard test, upload or training.

## Entry and triage

1. Generate a link locally with `new URL("https://wa.me/" + digits)` and `url.searchParams.set("text","HELP NS-103")`. Use only the authorized test number, country code and digits without a plus. Use the browser's Create QR Code on the final link for a synthetic label. Offline use a QR pointing at a fixture landing page on the test machine. Never include credentials, passes or payment details. The order is a hint requiring the normal ownership check.
2. In [WhatsApp Embed](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/embed) copy the floating button into the isolated demo tracking page only after coverage. Enable typing and read receipts for the tester. They indicate activity, never support acceptance. Keep [Fast Reply](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/whatsapp-fast-reply) off on transactional chats unless tests prove it bypasses only greetings without active tickets. Simulate greeting responses locally. Never intercept YES, NO, thanks, status, human, FIXED or CONFIRM. Skipping inference does not establish a zero total charge.
3. Configure the [baseline API function](05-kipps.md) for routine turns. Add `start_guided` at `POST /v2/journey/start` with the same static authorization and v1 fields plus fixed channel `whatsapp`. For cancellation, return, refund appeal, address correction, diagnostic and booking requests use only this function for intake. Accept `refund_dispute` for appeals and extend only the v2 intent list with `address_edit, diagnostic, booking`. Address correction records a review request without collecting an address. No automatic change to shipping data.
4. In [Built-in Functions](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/function-call/built-in-functions) add Jump to Flow named `guide_case`. Choose the draft Flow Agent `Northstar Actions`, landing node `Start`, execute immediately. Use Specific Person for the solo operator. Configure a separate inactive Round Robin example for trained Tier-1 members only. Supervisor and legal cases always use Specific Person.
5. Preserve the language, privacy and error rules in [06](06-agent.md). Replace its “call resolve_support once” routing rule for this agent with the following block.

```text
For each new turn, call exactly one intake function. For a person, lock, urgent risk, dispute with contradictory evidence or an existing case needing immediate escalation use resolve_support first and follow its handoff. For a guided action use start_guided. For all remaining turns use resolve_support.
On GUIDED give the exact resume instructions and invoke guide_case. Do not interpret a button as approval. On HANDOFF give the prepared notice and assign a human. On SILENT send nothing. On REPLY reproduce only the returned reply. On any function error request a human. Never infer delivery, refund settlement or an appointment from a request.
```

In the rest of the baseline instructions, replace references to the output of `resolve_support` with “the selected intake function”. Set the `start_guided` description to “Use for a guided change or booking before any action. Return the resume instructions verbatim. Never call both intake tools.” Set `guide_case` to “Invoke only when the immediately preceding start_guided response says GUIDED.” A failure to transfer leaves the case open for the desk.

## Visual Flow Agent

Turn [Continue from previous taps](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/continue-from-previous-taps) off. Follow the [message](https://docs.kipps.ai/whatsapp-agents/flow-agent/message-nodes), [input](https://docs.kipps.ai/whatsapp-agents/flow-agent/input-nodes) and [logic node](https://docs.kipps.ai/whatsapp-agents/flow-agent/logic-and-action-nodes) references. Rehearse this graph in the local simulator before publishing anything.

| Node | Configure | Next |
| --- | --- | --- |
| Start | Text Input asks tester to paste the short-lived journey ID from the private intake. Do not assume Jump forwards arbitrary variables. Start at version 1 | Check |
| Check | API / Webhook POST `/v2/journey/step`, static `Authorization: Bearer <FLOW_SECRET>`, JSON, step `resume`, value empty | Condition on returned `result` |
| Menu | List / Menu shows only actions allowed for this ticket. Include Human and Stop on every collection screen | Select one permitted branch |
| Cancel | Show server order and amount. Buttons Review, Stop, Human. Review requests challenge. Text Input collects exact typed CONFIRM command | Worker rechecks at commit. Never execute on tap |
| Claim | Native WhatsApp Flow message with screen 1 order and category, screen 2 defect and evidence reference, screen 3 summary and submit | Save draft, route money disputes to billing and eligible returns to typed confirmation |
| Diagnose | One approved PDF or 30-second setup clip. Reply Buttons Fixed, Still broken, Human | Fixed requests explicit ticket confirmation after proof. Unresolved routes with steps attempted |
| Address | Ask only whether a correction is needed | Human checks fulfilment stage. Never echo private address |
| Booking | Show the three desk-supplied simulated slots. Save preference | Operator holds and books through the desk. Reply only with verified booking status |
| No reply | Wait five minutes. If available, enable Auto-continue if no reply to enter a reminder branch once | Create one reminder draft, expire challenge, end without closing |
| Exit | Show safe server copy, or use the human handoff node | No auto-close. Check MANUAL in Inbox |

For each API node map `result, step, reply, version, ticket` into distinct node-specific variables. Send `journeyId, version, step, value` with the prior verified version. For Flow clients unable to generate UUIDs, implement a separate `/v2/flow/step` adapter protected by FLOW_SECRET. Derive requestId deterministically from SHA-256 of journey ID, version and expected step, encoded as UUIDv8. Reject changed values on replay. Point every such node at this adapter. For initial AI intake derive requestId on the server using the existing receipt lookup when the tool lacks an upstream UUID. Never ask an LLM to synthesize identifiers.

The API node has one outgoing connector even on error. Add Condition nodes for exact `OK`, `HANDOFF` and `SILENT` after **each** call. Only OK advances. Missing or unexpected fields go to manual review. Never reuse a preceding response variable. If typed confirmation, secure headers, variable mapping or silent exit cannot be demonstrated, use the baseline typed path and leave the guided version unpublished.

## Evidence, contacts and tools

- Native form media support depends on the account and template. Use a synthetic photo reference in the local form. Where attachment upload is unavailable, ask for a photo in the same private chat and reference it in Inbox. Never collect a real UPI ID. Offer “original payment method” or “speak to billing” as preference only. No automatic credit or rejection.
- Use Compare Dates for calendar-day hints only. Compute the exact 168-hour return boundary, warranty and SLA instants in the Worker. Set the mock warranty to 365 days from delivery. No warranty promise for missing dates.
- In Contacts → Custom Fields create `active_case_id` and `case_queue` as text, `strike_count` as number, `vip` and `outage_affected` as yes/no text. Tag Contact adds `needs-review` or `outage`. Find Contact by Field searches the case ID for staff assistance. Never authenticate by a match. Mirror the most recently updated open ticket only. Clear it on closure or expose the next open case. Ignore stale writes by case version.
- Add Card Lead Capture and Voice Note Lead only on an isolated staff demo agent. Set Allowed Numbers to the designated staff tester, including country code. A warranty card, doorstep picture or damaged box is **not guaranteed** to parse as a contact card. Check the extraction against the fixture before operator attachment. A ten-second regional note becomes an unverified note. Never overwrite the customer's identity from a rider's phone. If staff-only access cannot be enforced use the desk.
- In Assets upload only synthetic manuals, labels, invoices and troubleshooting media. A public manual can be reused. An invoice or shipping label requires verified scope and a private, expiring reference. No real documents. In CSV Function use columns `model,warranty_days,guide_id` with row `Dock,365,GUIDE-01`. Shopify Function remains disconnected. Simulate lookup using the seeded orders, with no Shopify store purchase.
- In Inbox compare the [conversation outcome and reply origin](https://docs.kipps.ai/whatsapp-inbox/whatsapp-conversation-resolution) with desk events. Record AI, Flow, human, template and Business App separately when visible. Missing origin stays unknown. Never equate an inactive thread to FIXED. Use [Coexistence](https://docs.kipps.ai/integration/whatsapp-coexistence) only as a simulated mobile operator channel. A phone takeover must set manual ownership before responding, then record the response in the desk.
