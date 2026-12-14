# 04 · Windows build and deployment

> For the planned upgrade, see [16 · release](16-release.md). This guide describes the baseline.

[Guide index](../README.md) · Run commands from PowerShell 7 in `D:\Kipps.ai`. Node 24.11.0, npm 11.6.1, PowerShell 7 and Git were present when these guides were written. For the implemented project use [17](17-handoff.md). Skip scaffolding on an existing checkout.

## 1. Scaffold once

Use Windows 11 for local Wrangler. Install [Node 24 LTS](https://nodejs.org/en/download) and [Git for Windows](https://git-scm.com/download/win) if absent. Use the Windows x64 Visual C++ runtime linked by [Wrangler setup](https://developers.cloudflare.com/workers/wrangler/install-and-update/) if the local runtime cannot start. All commands use the local package binary or npm's Windows launcher.

```powershell
Set-Location -LiteralPath 'D:\Kipps.ai'
node --version
npm.cmd --version
git --version
git init -b main
npm.cmd init -y
npm.cmd pkg set type=module "scripts.test=node --test" "scripts.dev=wrangler dev --local --ip 127.0.0.1 --port 8787" "scripts.smoke=node scripts/smoke.mjs"
npm.cmd install --save-dev --save-exact wrangler@4
New-Item -ItemType Directory -Force -Path src, public, test, scripts, workflows
```

Before generating secrets, create `.gitignore` containing the following entries. Never stage the entire folder blindly. Commit `package.json` and `package-lock.json`. Use `npm.cmd ci` on subsequent checkouts.

```gitignore
node_modules/
.wrangler/
.dev.vars*
.env*
.local/
*.sqlite*
*.log
recordings/
usage-exports/
```

Create `wrangler.jsonc` at the project root. Use the [Worker assets binding](https://developers.cloudflare.com/workers/static-assets/binding/), [SQLite class migration](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/) and [cron trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/). The migration registers a class. The [SQL migration](02-architecture.md) creates its tables.

```json
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "resolveiq-northstar",
  "main": "src/index.mjs",
  "compatibility_date": "2026-12-01",
  "workers_dev": true,
  "preview_urls": false,
  "assets": {
    "directory": "./public",
    "binding": "ASSETS",
    "run_worker_first": true
  },
  "durable_objects": {
    "bindings": [{ "name": "STORE", "class_name": "Store" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Store"] }],
  "triggers": { "crons": ["*/2 * * * *"] },
  "observability": { "enabled": false }
}
```

Dispatch only the static allowlist to `env.ASSETS.fetch(request)`. Reserve `/v1`, `/ops`, `/local` and `/health` for the Worker. In `scheduled` await `env.STORE.getByName("northstar-v1").tick()`. Put authorization and error mapping outside the object and policy checks inside. Only public assets belong under `public/`.

## 2. Local secrets and first run

Generate independent secrets once. Use this from the project root. The script refuses to overwrite an existing local file.

```powershell
if (Test-Path -LiteralPath '.dev.vars') { throw 'Local secrets already exist' }
$lines = foreach ($name in 'TOOL_SECRET','DESK_SECRET','TICK_SECRET','FLOW_SECRET','WEB_SECRET','MOBILE_SECRET','INSTAGRAM_SECRET','VOICE_SECRET','MCP_SECRET') {
  $key = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
  "$name=$key"
}
Set-Content -LiteralPath '.dev.vars' -Value ($lines + 'LOCAL_ONLY=1') -Encoding utf8NoBOM
Remove-Variable -Name key,lines
git check-ignore .dev.vars
```

Expect `.dev.vars` from the last command. Keep the file private. Use a local editor to copy only the relevant value when testing. Never put `LOCAL_ONLY` in the deployed config. Keep Cloudflare and Kipps keys out of this file. See [Wrangler secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

Implement the [target files](02-architecture.md) before running the following. Use `npm.cmd test` for pure policy and in-memory SQL. In terminal A run `npm.cmd run dev`. Open [local desk](http://127.0.0.1:8787/) and sign in with the local desk secret. Local storage persists under `.wrangler`. Use isolated in-memory databases for tests.

In terminal B run this check with the local desk token. A local prompt protects it from command history. PowerShell 7 only.

```powershell
$base = 'http://127.0.0.1:8787'
Invoke-RestMethod -Uri "$base/health"
$token = Read-Host 'Local DESK_SECRET' -AsSecureString
$common = @{
  Method = 'Post'
  Authentication = 'Bearer'
  Token = $token
  AllowUnencryptedAuthentication = $true
  ContentType = 'application/json'
  MaximumRedirection = 0
}
$p = Invoke-RestMethod @common -Uri "$base/ops/pass" -Body '{"customer":"A"}'
$body = @{ pass=$p.pass; lang='en'; intent='track'; order='NS-101'; text='Track NS-101' }
Invoke-RestMethod @common -Uri "$base/local/turn" -Body ($body | ConvertTo-Json)
Remove-Variable -Name token,common,p,body
npm.cmd run smoke
```

The unencrypted authentication override above applies only to the literal local loopback address. Expect `VERIFY_CUSTOMER`, a ticket and the recorded shipping state. No WhatsApp message should exist. The smoke script must read local variables privately, disallow redirects and test the [HTTP checks](08-tests.md). Keep local mode PAUSED outside tests of the actual tool route.

## 3. n8n for on-time follow-up

Use [self-hosted n8n 2.x via npm](https://docs.n8n.io/hosting/installation/npm/) for this internal workflow. Node 24 is compatible with that line. Keep it outside the app dependencies, bound to loopback. No n8n Cloud, public webhook, Docker, Slack or email credentials are required. Follow the [community licence](https://docs.n8n.io/sustainable-use-license/) for internal use.

```powershell
New-Item -ItemType Directory -Force -Path '.local/n8n'
Push-Location -LiteralPath '.local/n8n'
npm.cmd init -y
npm.cmd pkg set name=resolveiq-local-automation
npm.cmd install --save-exact n8n@2
$env:N8N_LISTEN_ADDRESS = '127.0.0.1'
$env:GENERIC_TIMEZONE = 'Asia/Kolkata'
$env:N8N_DIAGNOSTICS_ENABLED = 'false'
$env:N8N_USER_FOLDER = (Get-Location).Path
.\node_modules\.bin\n8n.cmd start
```

After stopping with Ctrl+C use `Pop-Location`. On later starts repeat from `Push-Location`, skipping all npm commands. Keep the local user folder and login private.

1. Visit [local n8n](http://localhost:5678/), set up the local owner, and create `ResolveIQ deadlines`. Set workflow timezone to `Asia/Kolkata`. Disable saving successful executions and execution progress.
2. Add [Schedule Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.scheduletrigger/) → Minutes → every 1 minute. Connect to [HTTP Request](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/) named `Check deadlines`.
3. Choose POST, `http://127.0.0.1:8787/v1/tick`, Generic Credential Type → Header Auth. Store the name `Authorization` and value `Bearer ` followed by the local tick secret in the credential manager. Send JSON body `{}`. Set timeout 4000 ms, redirects off and Retry On Fail off. No message content or agent credential passes through n8n.
4. Execute once. Expect HTTP 200 with `{"warned":0,"overdue":0,"drafts":0}` on an empty queue. Save and **publish**. Verify the desk's last tick advances and that an injected deadline produces one alert. If n8n stops, the deployed cron catches up. For local development with n8n stopped invoke tick manually.
5. For the hosted demo, switch the URL to the exact HTTPS Worker origin plus `/v1/tick` and select a **different** Header Auth credential with its deployed secret. Test and republish. Export JSON, remove credential references, instance metadata, pinned data and execution examples. Replace the URL with the loopback URL and store as `workflows/deadlines.json`. Re-import locally and bind the local credential to prove reproducibility.

## 4. Deploy once the local tests pass

Use an isolated [Cloudflare Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) account with no paid plan. Select a free workers.dev subdomain. Do not accept an upgrade or attach a payment method. In the root terminal run the following **only for the authorized demo deployment**.

```powershell
npx.cmd wrangler login
npx.cmd wrangler whoami
npx.cmd wrangler deploy --dry-run
npx.cmd wrangler deploy
npx.cmd wrangler secret put DESK_SECRET
npx.cmd wrangler secret put TICK_SECRET
npx.cmd wrangler secret put TOOL_SECRET
```

Confirm the account and unused Worker name before the first deploy. Stop on a collision. Use the name `resolveiq-northstar-` plus a newly generated six-hex suffix in that case. Each secret prompt takes a fresh random 64-hex value from a password manager. Do not reuse local secrets. The first deployment must reject protected requests until all three secrets exist. Each secret update redeploys.

Use the printed HTTPS origin. Check health, unauthorized 401, absent `/local/turn` (404), PAUSED mode, initial data, tick and desk login. Confirm the cron in the dashboard, allowing propagation time. Then follow [Kipps setup](05-kipps.md). If hosting is unavailable or a paid prompt appears, keep running locally. Never expose an n8n editor or local desk with a tunnel.
