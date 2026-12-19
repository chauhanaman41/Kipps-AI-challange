param([Parameter(Mandatory=$true,Position=0)]
  [ValidateSet('Reception','Supervisor','Webhook','Clear')] [string]$Role)
$ErrorActionPreference='Stop'
if ($Role -eq 'Clear') { Set-Clipboard -Value ' '; return }
$names=@{Reception='CLINIC_RECEPTION_KEY';Supervisor='CLINIC_SUPERVISOR_KEY';Webhook='CLINIC_WEBHOOK_SECRET'}
$keys=Import-Clixml (Join-Path $PSScriptRoot '../.local/clinic-production.clixml')
$value=[Net.NetworkCredential]::new('', $keys[$names[$Role]]).Password
if (!$value) { throw 'Missing credential' }
Set-Clipboard -Value $value
Write-Output "Copied $Role for Sahyog. Run with Clear after pasting."
