# 13 · Native workflows, CRM and preventive support

[Plan](10-upgrade.md) · [Job contract](11-engine.md) · Configure five separate **drafts** under Workflow Campaigns. Use a local graph evaluator for all activation tests. Keep drafts stopped. An active trigger may consume credits or write a contact before downstream checks.

## Trigger recipes

| Draft | Setup | Outcome |
| --- | --- | --- |
| RQ-End | [WhatsApp Conversation End](https://docs.kipps.ai/workflow-campaign/nodes/whatsapp-conversation-end-trigger-node) → AI Condition below → Create or update variable `review_required=yes` | Queue operator reconciliation. A closed Inbox conversation alone never changes the case |
| RQ-Event | [API / Webhook Trigger](https://docs.kipps.ai/workflow-campaign/nodes/api-or-webhook-trigger-node) → Received → Router chain. Error → operator review | Mirror a single Worker event using the node-specific URL |
| RQ-Warehouse | [Google Sheet Trigger](https://docs.kipps.ai/workflow-campaign/nodes/google-sheet-trigger-node) → map the new row → Router on `kind` | Each change appends a new event row. Do not depend on edits to an existing row firing |
| RQ-Contact | [Contact trigger](https://docs.kipps.ai/workflow-campaign/nodes/contact-trigger-node) → filter `needs-review` → variable `review_required=yes` | Staff review list. Exclude already processed keys. Do not tag the same contact again on this path |
| RQ-Call | [Incoming Call Trigger](https://docs.kipps.ai/workflow-campaign/nodes/incoming-call-trigger-node) on the test line → route on an available outcome | The trigger follows call end. With unknown outcome request review. Never infer a missed call from silence or guarantee five-second delivery |

Suggested end condition for the dashboard.

```text
The customer asked for a human, reported an unresolved fault, disputed a refund, or described a failed action, and the conversation lacks explicit confirmation that this same issue was solved. Treat a thank-you or inactivity as inconclusive.
```

The condition sees limited recent context, including at most the last 50 messages according to the trigger guide. Check every open deadline independently. Kipps end events are dashboard signals. No generic outbound callback into the Worker is assumed. The operator matches the open case and records a review through the desk. Only the simulator injects `conversation_ended`.

## Webhook and routing

1. Copy the URL from the RQ-Event node. The [public schema](https://backend.kipps.ai/api/schema/) lists `POST /campaign/webhook/{campaign_uuid}/{node_id}/inbound/` and `POST /campaign/webhook/{campaign_uuid}/inbound/`. Prefer the node's generated URL. Never guess IDs. The dashboard guide requires JSON with phone and `Authorization: Api-Key <developer-key>`. A real POST can create or update Contacts. Never send it as a health check.
2. Build a pure serializer. Resolve the phone only at a permitted external boundary. For the local sink use the invalid placeholder below and reject any network dispatch. Keep the developer key absent in LOCAL and COVERED. The WhatsApp API Function still uses its independent bearer credential.
3. In Parameter Mapping assign `phone` to Phone Number, `active_case_id` to the matching text field, and create text fields `rq_event, rq_kind, rq_severity, rq_due`. Use the same names as payload keys. Keep ticket amounts, transcript and proof outside CRM.
4. Chain [Router](https://docs.kipps.ai/workflow-campaign/nodes/router-node) checks one field at a time. First check `rq_severity = urgent`, then `rq_kind = incident`, then `rq_kind = appointment`. Unknown → manual. Urgent → supervisor draft, incident → affected cohort, appointment → reminder draft. Add [variable](https://docs.kipps.ai/workflow-campaign/nodes/variable-node) `rq_result` to label each branch. This variable is workflow context. A CRM write requires its own verified mapping.
5. In [Write back to sheet](https://docs.kipps.ai/workflow-campaign/nodes/write-back-node) use a separate synthetic audit worksheet, keyed by event ID. Input columns are `phone,rq_event,rq_kind,active_case_id,rq_severity,rq_due`. Output columns are `rq_event,rq_result,recorded_at`. Avoid feeding output back to the trigger. In LOCAL replace both tabs with in-memory arrays. Operator reconciliation wins over any conflicting sheet row.

```json
{
  "phone": "TESTER_ONLY_NO_SEND",
  "active_case_id": "RI-1A2B3C4D5E6F",
  "rq_event": "NS104-settled-48h",
  "rq_kind": "refund_check",
  "rq_severity": "normal",
  "rq_due": "2026-12-19T09:00:00Z"
}
```

## Dispatch policy and timelines

Use the existing [timers](01-product.md) plus these milestones. Recheck ownership, eligibility, opt-out and event freshness at dispatch. Use UTC internally. Hold if timestamps or consent are absent. A post-resolution quality check is distinct from resolving the original case.

| Event | Criterion | Draft or simulated result |
| --- | --- | --- |
| `shipment_stalled` or `refund_failed` | No scan for 48 hours or recorded failure | Offer reship review, refund review or callback. No entitlement promise. Suppress if newer scan or settlement exists |
| `deadline_warning` or `incident` | Existing warning or fifth distinct report | One supervisor alert, one update per affected tester and web banner. Restoration requires a reference |
| `conversation_ended` | Missing proof, ambiguous outcome or unserved human request | Review immediately. At +24h create a held check-in if no newer inbound or confirmed resolution |
| `call_ended` | Recorded missed, dropped, busy or after-hours outcome | Prepare a private ticket invitation and claim form. An inbound phone call is not WhatsApp permission |
| `appointment` | Verified booking | One reminder 15 minutes before the slot, cancelled with booking |
| `warranty_due` | Warranty or synthetic AMC expiry minus 15 days | Offer diagnostic Flow and renewal booking. Never auto-renew |
| `refund_check` | High-value or damaged item, +48h from recorded settlement | Ask if funds arrived. Negative answer routes to billing. Any goodwill coupon requires a supervisor decision, simulated value ₹0 |
| `anniversary` | Opted-in synthetic birthday or purchase anniversary, 10 AM IST | One loyalty draft per year. Skip unknown dates. Keep separate from support |
| `lead` | Synthetic Meta, Google Ads, LinkedIn or Zoho contact | Lead Qualification → Router. Explicit consultation request is hot, product interest warm, other leads held. Hot simulates voice → warm transfer to sales. Warm opens catalog Flow |

On an unresolved refund, merge the 24-hour and 48-hour check-ins into the later one if both would ask about bank receipt. Drop stale drafts on new information. Limit simulated outreach to one per purpose per customer per day, except the baseline incident and deadline rules. No promotional drafts while a dispute is open.

## Delivery rehearsal

Draw WhatsApp Template, WhatsApp Notification and Outbound Phone Call branches only in inactive drafts. Use template names `rq_case_update`, `rq_booking` and `rq_ops_alert` for mocks. Example customer copy “Update on {{1}}. Your case needs review. Reply here to continue.” Never include vulnerable details. Staff alert contains ticket and queue only. Model a single supervisor recipient, no group. [Built-in notifications](https://docs.kipps.ai/whatsapp-agents/whatsapp-ai-agent/function-call/built-in-functions) can consume credits per recipient. The urgent branch simulates zero-delay calling only with a callback opt-in. Suppress if a person has already responded.

Approved templates, conversation windows and consent are separate checks. This build sends **no** proactive campaigns, notifications, templates or calls. Keep live interaction to covered inbound replies and manual responses under [07](07-cost-and-operations.md). No retries of unknown provider outcomes. If the builder requires activating a campaign or buying a number to save it, keep the graph as a local fixture only.
