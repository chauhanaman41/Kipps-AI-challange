# ResolveIQ · Local release and live handoff

## Run the local demo

Use Node 24 in the project folder. On a fresh checkout run `npm.cmd ci` and create `.dev.vars` with the generator in [04](04-tools.md). Existing installations should keep their local secrets. Run `npm.cmd run lab` and open [the loopback demo desk](http://127.0.0.1:8790/). Sign in with the local DESK_SECRET, issue a pass for A, select track, enter NS-101 and send “Track NS-101”. Use FIXED followed by the returned ticket. In Scenarios select a profile and run it. Each run executes real fixture assertions against a fresh in-memory store. No recorded outcomes are inserted into your queue. Ctrl+C discards the lab database.

The Worker at port 8787 remains the persistent integration target for `npm.cmd run dev` and `npm.cmd run smoke`. The scenario runner uses Node's SQLite and exists only in the lab. Run the smoke test against disposable local state because it changes mode and issues passes.

## Optional checks on Windows

Run `npm.cmd test` for the core suite. The additional tools are already installed locally in ignored directories. To reproduce on another checkout with Chrome installed, run these commands from the project root.

```powershell
npm.cmd install --prefix .local/browser --no-audit --no-fund playwright-core@1.66.0
node scripts/check-desk.mjs
npm.cmd install --prefix .local/tools --no-audit --no-fund n8n@2.50.9
node scripts/check-n8n.mjs
node scripts/check-n8n.mjs --schedule
```

The browser script uses a temporary local server and random credentials. The n8n test uses its own ignored database, an ephemeral header and loopback endpoint. Its manual entry exists only in the test copy. The schedule check activates a separate copy in an isolated loopback database for two ticks and stops the process. The original export remains inactive. Never publish this temporary workflow externally or use the test environment settings on a shared instance.

## Submission summary

ResolveIQ handles support for a fictional electronics store. It verifies order ownership, checks live mock records and requests explicit confirmation before changing a record. A second check protects against a changed ledger. Disputed outcomes go to a person with the evidence and history attached. The prototype demonstrates English, Hindi and Telugu support, assisted claims, reminders, simulated appointments and cross-channel case links. Local simulation establishes backend behavior. A separate WhatsApp recording is required to demonstrate the real channel.

## Live session prerequisites

1. Confirm the dedicated Kipps organization and its grant balance, expiry, included WhatsApp number, model, API Functions, Flow and Inbox. Confirm no external Meta charges, renewals or automatic top-ups. Redact personal details in screenshots.
2. Sign into the correct Kipps workspace and Cloudflare Workers Free account privately. Confirm permission to deploy the synthetic Worker to a free workers.dev origin and connect only the designated test number. No public traffic or real customer data.
3. Identify the tester and eligible Inbox operator by role. The tester initiates the WhatsApp session. Keep passwords, API keys, OTPs and access tokens out of chat. The baseline tool calls the Worker directly. It requires no developer API key.
4. Follow [05](05-kipps.md) and [12](12-whatsapp.md). Keep the live switch PAUSED until ready. Set separate deployed secrets, never LOCAL_ONLY. Use only the minimum enabled channel secrets. Verify protected routes reject missing credentials and that simulator routes return 404 before activation.
5. Execute [L1–L4](08-tests.md), check the grant delta, confirm manual ownership and pause both systems. Follow [07](07-cost-and-operations.md) for shutdown. No uncovered services are permitted.
6. For repository publication confirm the GitHub owner, repository name and visibility. Keep the local video separate from source. Publish and submit only with explicit authorization.
