# 01 · Product and store policy

> For the planned upgrade, see [10 · upgrade](10-upgrade.md). This guide describes the baseline.

[Guide index](../README.md) · These are fictional store rules for Northstar Electronics. All prices are INR and all financial records are synthetic. The product is a supervised support demo for a single operator.

## What a customer should experience

1. Identify as Northstar's AI assistant. Detect English, Hindi or Telugu and use that language. Honour a request for a human immediately, even with no order number.
2. Establish a demo identity, identify the issue, create a ticket and give a next-update time. Ask for one missing fact at a time. Never ask someone to resend proof already on the ticket.
3. Read the store records. Explain the result or offer one permitted action. Require explicit confirmation bound to that exact action. Verify the resulting state from a fresh read.
4. Ask whether the issue is fixed. An explicit resolution reply plus current proof closes it. If the customer disputes the result, reopen or escalate. A receipt, an Inbox close event and a timeout cannot close a case.
5. When a person is needed, give the ticket and next-update target, stop the bot, and show the operator the reason, evidence and next step. A target is for an **update**, never a guarantee of money, delivery or resolution.

## Identity and scope

The operator creates a temporary demo pass for a fictional customer in the desk and gives it to the tester before the run. The tester includes it in the opening chat, for example `DEMO A7B9C2D4E6F8 Track NS-101`. Example passes in these guides are inert. Match the pass to a customer on the server, then match the order's customer ID. Use the pass for subsequent turns in this test chat. An order ID, the LLM's statement of identity and a phone number typed into chat confer no access.

The pass is a test fixture for a closed, supervised session. The API Function reference does not establish an authenticated sender or immutable inbound message ID in every call. Restrict the run to synthetic orders. Never use this design to authorize real refunds, disclose real orders or authenticate real customers. With no valid pass, allow only generic help, one request for the pass, and unverified human intake. A foreign and a missing order have the same reply. After two misses route to a person without disclosing the record.

## Decision order

Evaluate from top to bottom on each new turn. Append all applicable reasons, use the highest authority required, and skip writes whenever a stop rule matches. Preserve previously captured facts. Do not wait for complete identity to accept an escalation.

| Priority | Condition | Result |
| --- | --- | --- |
| 1 | Existing human owner, including queued cases | Record new text if received, keep manual mode, no AI answer or mutation |
| 2 | Human request, lock, ban, legal threat, safety concern, urgent event within 24 hours | Immediate handoff. No verification barrier |
| 3 | Missing identity, order or intent | Ask once for the missing fact. On a second failed attempt or a repeated unresolved question, hand off |
| 4 | Lookup failed, empty ledger where payment is expected, inconsistent state, unsupported exception or proof contradicts a denial | Hand off. Never substitute a guessed answer |
| 5 | Affected order total **above ₹5,000** (500000 paise), suspected duplicate debit, partial refund dispute, refund request requiring judgment | Human review, even when the requested amount is smaller |
| 6 | Active incident, stalled shipment, failed replacement, broken support link, imminent or missed update deadline | Alert and hand off. Block replacement sales and repeated self-service steps |
| 7 | Valid order and supported routine request | Apply the table below and verify the result |

A failed attempt is a distinct turn with no progress because of a bad identifier, unclear intent or missing required detail. Increment the consecutive counter, reset it only on verified progress. A repeated question means the second unresolved request with the same normalized intent, order and unmet need, even when rephrased. Exclude duplicate deliveries, requested details and confirmations. A plain greeting or first clarification prompt costs no strike. When unsure whether a denial is justified, escalate on the first turn.

## Action matrix

| Intent | Eligibility and action | Proof before offering closure |
| --- | --- | --- |
| Track | Read current status and last scan. Include ETA only if present. Shipped with no scan for **48 h or longer** goes to fulfilment | Order ID, version, status, scan timestamp and optional ETA |
| Cancel | Only `PLACED` or `PACKED` with an exact settled mock payment, no prior refund or return. Show amount and ask for `CONFIRM <code>`. Set `CANCELLED` and create one pending mock reversal atomically | Re-read cancelled order and reversal ID, amount and status. Say refund pending. A separate refund complaint stays open |
| Return | A delivered item from 0 through exactly 7×24 h after delivery, full matching payment, no refund or active return. Confirm once and create a return request. An existing request is read-only | Re-read matching `REQUESTED` return ID. Only the request is verified. Do not promise collection or refund |
| Refund status | Read settled and pending entries separately. Give exact recorded state and amounts. A request to issue money, dispute, missing expected reversal or conflicting evidence goes to billing | Current ledger reference and state. A pending transaction answers a status question only. Never claim bank receipt |
| Billing | Report the recorded single matching charge. Compare price, total debits and settled refunds in integer paise. Duplicate, mismatch or payment extension request goes to billing | Ledger reference, gross paid, settled refund and net amount |
| Other | One clarification for unclear text. Unsupported changes, non-eligible cancellation or return, and requests for exceptions go to a person | Operator must supply a verified outcome before closure |

For a shipped cancellation offer human review of next steps. Never create a return before delivery. For a photo or payment slip, record a proof reference and the customer's statement. Have a human inspect the original in Inbox. A screenshot alone cannot authorize a payout. Do not fetch arbitrary media links.

## Routing and time

Use UTC epoch milliseconds internally. Display absolute times as `13 Dec, 2:30 PM IST` using `Asia/Kolkata`. All clocks run continuously for this demo. Begin the first deadline at ticket creation. On escalation use the earlier of the existing due time and the new target.

| Queue | Owns | First update within |
| --- | --- | --- |
| `SUPERVISOR` | Lock, ban, legal, safety, high value, urgent event, incident or missed deadline | 15 minutes |
| `BILLING` | Payment, refund, partial credit, proof conflict or payment exception | 30 minutes |
| `FULFILMENT` | Shipment, cancellation, return, replacement or broken delivery link | 60 minutes |
| `SUPPORT` | Human request without other context, clarification, language or tool problem | 60 minutes |

One solo operator plays each role. Route supervisor first, then billing, fulfilment, support. Queue names are internal. Kipps assigns the actual chat to that operator. A human can verify a mock correction or record a reviewed decision with its evidence. No one transfers real money.

- At **T−5 minutes**, alert the operator once. Move unattended AI work to human review, retaining the original due time. For a case awaiting the customer's answer, create one reminder draft and keep the proof.
- At **T**, if still open without an update, mark overdue, route to supervisor and prepare an apology with a new target of now + 15 minutes. If still unattended at that new time, keep a persistent overdue alert. Do not roll deadlines forever or generate repeated messages.
- A verified human update sets a new queue deadline. A claim, draft, AI message or customer ping never resets the clock. A closed case has no active timer. Do not send follow-ups automatically on WhatsApp. See [operations](07-cost-and-operations.md).

## Incidents, closure and reopen

Count distinct verified customers reporting the same normalized `model + fault` within a rolling 10 minutes. At five, open one incident, attach affected open tickets, assign supervisor and prepare one update per affected ticket. Further matching reports join it. Deduplicate on customer and incident. Disable paid replacement suggestions globally for that fault. Only the supervisor may mark the incident restored with a reference. Prepare recovery updates, then verify each case separately.

A customer saying `FIXED <ticket>` after verified proof can close the ticket. A negative response while awaiting confirmation routes it to a human. A recurrence explicitly referring to the same issue within seven days of closure reopens that ticket into human review and invalidates old proof. A different issue, different order or later recurrence gets a fresh ID with a related-ticket link when applicable. A customer may have multiple cases. When the reference is ambiguous, ask for the ticket instead of guessing.
