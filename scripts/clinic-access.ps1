param(
  [ValidateSet("Reception", "Supervisor", "Clear", "Status")]
  [string]$Role = "Status"
)

$ErrorActionPreference = "Stop"
$secretsPath = Join-Path $PSScriptRoot "..\.local\clinic\secrets.json"

if ($Role -eq "Clear") {
  Remove-Item Env:CLINIC_STAFF_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:CLINIC_STAFF_ROLE -ErrorAction SilentlyContinue
  try { Set-Clipboard -Value "" } catch {}
  Write-Output "Cleared CLINIC_STAFF_KEY, CLINIC_STAFF_ROLE, and clipboard."
  exit 0
}

if (-not (Test-Path $secretsPath)) {
  Write-Error "Missing $secretsPath. Run 'npm.cmd run clinic:init' first."
  exit 1
}

if ($Role -eq "Status") {
  $port = if ($env:CLINIC_PORT) { $env:CLINIC_PORT } else { "8791" }
  Write-Output "Secrets file: present ($secretsPath)"
  Write-Output "Active env role: $($env:CLINIC_STAFF_ROLE)"
  Write-Output "Desk URL: http://127.0.0.1:$port/"
  exit 0
}

$json = Get-Content $secretsPath -Raw | ConvertFrom-Json
if ($Role -eq "Reception") {
  $token = $json.receptionKey
} else {
  $token = $json.supervisorKey
}

if (-not $token) {
  Write-Error "Requested key missing in $secretsPath."
  exit 1
}

$env:CLINIC_STAFF_KEY = $token
$env:CLINIC_STAFF_ROLE = $Role.ToUpper()
try {
  Set-Clipboard -Value $token
  Write-Output "Configured $Role access in CLINIC_STAFF_KEY and copied key to clipboard (not printed to stdout)."
} catch {
  Write-Output "Configured $Role access in CLINIC_STAFF_KEY (clipboard unavailable in this shell)."
}
