$ErrorActionPreference = 'Stop'
$model = if ($env:BROKER_OLLAMA_MODEL) { $env:BROKER_OLLAMA_MODEL } else { 'qwen2.5:3b' }

if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
  throw 'Ollama is not installed. Install it once from https://ollama.com/download, reopen PowerShell, then run this script again.'
}

$ollamaReady = $false
try { Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 | Out-Null; $ollamaReady = $true } catch {}
if (-not $ollamaReady) {
  Start-Process -FilePath (Get-Command ollama).Source -ArgumentList 'serve' -WindowStyle Hidden
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    try { Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 2 | Out-Null; $ollamaReady = $true; break } catch {}
  }
}
if (-not $ollamaReady) { throw 'Ollama server did not start on 127.0.0.1:11434.' }

Write-Host "Downloading/verifying local model: $model"
ollama pull $model
if ($LASTEXITCODE -ne 0) { throw 'Ollama model download failed.' }

$env:BROKER_OLLAMA_ENABLED = 'true'
$env:BROKER_OLLAMA_MODEL = $model
$env:BROKER_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
$env:BROKER_AI_ALLOW_PAID = 'false'
$env:BROKER_AI_DEFAULT_PROVIDER = 'ollama'
$env:BROKER_AI_MAX_COST_USD_PER_RUN = '0'

Write-Host 'Checking local Ollama inference...'
ollama run $model 'Reply with exactly: BROKER OFFLINE MODEL READY'
if ($LASTEXITCODE -ne 0) { throw 'Local model inference failed. Ensure the Ollama app/server is running.' }

if (-not $env:BROKER_AUTH_SECRET -or $env:BROKER_AUTH_SECRET.Length -lt 32) {
  $bytes = New-Object byte[] 48
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  $env:BROKER_AUTH_SECRET = [Convert]::ToBase64String($bytes)
}
Write-Host 'Starting BROKER in local Ollama mode. Internet is no longer needed after the model is downloaded.'
npm --workspace @broker/api run offline
