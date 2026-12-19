param([ValidateSet('Save','Verify')][string]$Action = 'Save')
$ErrorActionPreference = 'Stop'
$keyPath = Join-Path $PSScriptRoot '../.local/kipps-developer.clixml'
try {
    if ($Action -eq 'Save') {
        $secret = Read-Host 'Paste the replacement Kipps developer key (hidden)' -AsSecureString
        if ($secret.Length -lt 16) { throw 'Key is missing or too short.' }
        New-Item -ItemType Directory -Path (Split-Path $keyPath) -Force | Out-Null
        $secret | Export-Clixml -LiteralPath $keyPath
        Write-Output 'Saved with Windows user encryption in the ignored .local directory.'
    } else {
        $secret = Import-Clixml -LiteralPath $keyPath
        $headers = @{ Authorization = 'Api-Key ' + [Net.NetworkCredential]::new('', $secret).Password }
        $response = Invoke-WebRequest -Uri 'https://backend.kipps.ai/test/' -Headers $headers -Method Get -MaximumRedirection 0 -TimeoutSec 20 -UseBasicParsing
        Write-Output "Kipps credential check HTTP $([int]$response.StatusCode)"
        if ($response.StatusCode -ne 200) { throw 'Credential verification failed. No response body was printed.' }
        $body = $response.Content | ConvertFrom-Json
        if ($body.message -ne 'Credentials are valid.') { throw 'Unexpected credential response. Verification is incomplete.' }
        Write-Output 'Credentials verified. No campaign or model request was made.'
    }
} catch {
    Write-Error 'Kipps key setup/check failed. Check the local credential, network access and account status. Sensitive error details were suppressed.'
    exit 1
} finally {
    Remove-Variable secret,headers,response,body -ErrorAction SilentlyContinue
}
