# Sahyog | Support track

## Why this matters

A caregiver may ask where to park and then ask for a family member's visit details from the same phone. The first question should be easy. The second could expose a different person's appointment. The fictional Riya and Kabir fixture models this boundary. No patient interviews or field outcomes are claimed.

## Design and tradeoffs

Kipps receives the chat and invokes clinic_support. The Worker checks policy before a state change. One Durable Object coordinates clinic state so concurrent confirmations can be checked against current availability. This simplifies consistency while limiting throughput per clinic. A public answer cache avoids repeat retrieval. Private history requires separate authorization. A human lock prevents further automated answers. Staff still have to work the queue and verify Inbox ownership.

## Three-minute recording plan

| Time | Show | Evidence required |
| --- | --- | --- |
| 0:00 | Shared-phone problem and Support track | Fictional identities |
| 0:20 | Ask where to park in Hindi or Telugu | Show phone and corresponding function call |
| 0:50 | Request a visit, try an invalid confirmation, then confirm correctly | One visit in the desk even after retry |
| 1:40 | Ask for a human, inspect the queue and take over in Inbox | Show context, owner and next action |
| 2:10 | Send another question while staff own the case | Record the absence of a bot reply and show the staff response |
| 2:30 | Explain the architecture and remaining delivery risks | Show deployed route version |

## Release decision

Use 22 December 2026 for planning. Verify the exact closing time in the participant portal. The earlier spending cutoff remains in force. Confirm number entitlement, model billing and granted credits in writing before any live test. Follow [the runbook](19-clinic-live.md). Mask phone numbers, tokens, passes, identifiers and unrelated chats before publishing. Record per-language successful turns, elapsed phone time and failed attempts separately from fixture scores. Check the final video and repository links signed out before submission.

Next work is a backed-up v2 migration, supervised replay of the same acceptance sequence over WhatsApp and reconciliation of staff ownership with Inbox. Local automation cannot certify transport behavior.
