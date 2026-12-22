# Sahyog | Support track

## Why this matters

A caregiver may ask where to park and then ask for a family member's visit details from the same phone. The first question should be easy. The second could expose a different person's appointment. The fictional Riya and Kabir fixture models this boundary. No patient interviews or field outcomes are claimed.

## Design and tradeoffs

Kipps receives the chat and invokes clinic_support. The Worker checks policy before a state change. One Durable Object coordinates clinic state so concurrent confirmations can be checked against current availability. This simplifies consistency while limiting throughput per clinic. A public answer cache avoids repeat retrieval. Private history requires separate authorization. A human lock prevents further automated answers. Staff still have to work the queue and verify Inbox ownership.

## Current honest status (22 December 2026)

- **Hosted `v4` infrastructure:** Deployed at `https://resolveiq-sahyog-clinic.chauhanaman41.workers.dev/` (`schema: "4"`, `mode: "PAUSED"`, all live send flags `"0"`, `capabilitiesCount: 116`). Zero real patient data. No **current** Kipps/Meta/Cloudflare balance or live delivery is claimed as verified (the `988.0` Kipps credit read was a point-in-time check before template submission).
- **CMS / coverage status:** User-reported as confirmed on 2026-12-22; **written proof is not yet archived** in this repository or verified independently here.
- **Local verified build (simulated only):** `SAVE` → `ACTION` → `FOLLOW-UP` 3-step fake-provider harness via `/clinic/v2/turn` (`clinic:submission`: `232/232` paired `H001`–`H116` cases), `C01`–`C20` (`clinic:verify`), `122/122` Cold + Warm evals (`clinic:eval`), and offline `clinic:demo` (loopback-only `fetch` guard + demo-only `/clinic/sim/turn` fake-provider hook verified end-to-end with `1` simulated `demo_inbox` send and zero duplicates).
- **Live WhatsApp delivery:** **NOT verified / BLOCKED.** Do **not** claim live delivery, template approval, or quality rating until Meta clears review and the supervised 2nd-phone run succeeds.

### Active live blockers

1. Template `sahyog_demo_reminder` is still **`In review`** in Meta WhatsApp Manager.
2. **Meta `"Missing valid payment method"` warning** (risk of error `131042`): since Meta's Oct 1, 2026 pricing update, utility templates sent inside a 24h customer-service window are billed per message. Meta's current Pricing page FEP section specifies **Click-to-WhatsApp (CTWA) ads** (do **not** assume a Facebook Page CTA qualifies), and no authoritative source guarantees FEP bypasses `"Missing valid payment method"`.
3. **Language-code check:** Meta shows `"English"` (`en`) while Kipps lists `"English (US)"`; [config.mjs](file:///d:/Kipps.ai/src/clinic/integrations/config.mjs#L72-L96) currently coerces `KIPPS_TEMPLATE_LANG` outside `["en","hi","te"]` to `"en"`. Verify raw synced `language` once approved.
4. **Agent isolation:** Kipps Auto Reply is **OFF**. **Agent 1** retains `resolve_support` and `assign_to_human_agent` (user declined deletion), and **Agent 2** has no `GeminiKey` (user declined attaching it). No documented reversible per-function detach toggle exists.
5. **Production remains `PAUSED`** with `CONTACT_SYNC=0`, `FOLLOWUP_SEND=0`, `DEMO_ACCELERATED=0`, `MAX_LIVE_SENDS=0`.

## Three-minute honest recording plan (works offline today at ₹0)

| Time | Show | Evidence required |
| --- | --- | --- |
| 0:00 | Shared-phone problem, Support track & `₹0` honest status | Fictional identities; state clearly what is simulated vs. blocked live |
| 0:20 | Ask where to park in Hindi or Telugu (`clinic:demo`) | Show local Desk simulator / `DEMO <pass>` + grounded reply |
| 0:50 | Request a visit (`SAVE`), confirm via exact `BOOK <code>` (`ACTION`), advance clock & drain fake queue (`FOLLOW-UP`) | Show single visit, `Integrations` `SIMULATED` contact projection & `demo_inbox` |
| 1:40 | Ask for a human, inspect queue, confirm `HUMAN` lock suppresses reply | Show owner lock & zero further AI responses / zero follow-up sends |
| 2:10 | Show Hospital Hub (`H001`–`H116`) & hosted `v4` `/health` (`schema: "4"`, `PAUSED`) | Show live Cloudflare `v4` deployment with external sends OFF |
| 2:30 | State remaining live blockers transparently | Template `In review`, missing payment method, agent tool isolation |

## Release decision

- **Honest submission now?** **Conditional only — not confirmed to qualify.** A local/hybrid submission (labeling all `clinic:demo` and `clinic:submission` results as **synthetic/simulated** and marking live WhatsApp delivery **`BLOCKED`**) is only eligible **if the organizer explicitly accepts simulated/local evidence**. Do **not** assume it satisfies organizer requirements without written confirmation.
- **Live WhatsApp delivery claim?** **No** — wait until Meta approves `sahyog_demo_reminder`, the payment-method / `₹0` billing path is resolved in writing, agent tool isolation is decided, and the supervised 2nd-phone run is observed and blurred/recorded per [19-clinic-live.md](19-clinic-live.md) and [submission-evidence.md](submission-evidence.md).
