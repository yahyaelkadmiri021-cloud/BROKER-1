$ErrorActionPreference = 'Stop'
$model = if ($env:BROKER_OLLAMA_MODEL) { $env:BROKER_OLLAMA_MODEL } else { 'qwen2.5:3b' }

if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
  throw 'Ollama is not installed. Install it once from https://ollama.com/download, reopen PowerShell, then run this script again.'
}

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
  $env:BROKER_AUTH_SECRET = [Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))
}
Write-Host 'Starting BROKER in local Ollama mode. Internet is no longer needed after the model is downloaded.'
npm --workspace @broker/api run offline
