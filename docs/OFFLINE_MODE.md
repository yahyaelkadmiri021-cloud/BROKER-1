# BROKER offline mode

BROKER's local runtime can run without an internet connection once Node.js dependencies are installed.

## What works offline

- Local HTTP API bound to `127.0.0.1` by default.
- SQLite records, tasks, audit events, and provider cooldown state.
- Background worker polling and resumable local task processing.
- Local tools: calculator, commission calculation, catalog search, inventory summary, non-binding quote drafts, and text slug generation.
- Zero-cost deterministic mock orchestration.

## What does not work offline

- Calls to OpenAI, Claude, Gemini, Grok, Meta Muse Model API, external supplier sites, remote agents, payments, and remote backups.
- The mock provider is not a real language model. It produces an explicit deterministic test response.
- A local worker runs only while the computer is powered on and the process remains open. It is not a cloud 24/7 service.

## Start

Requires Node.js 22.13+ and dependencies installed once while online:

```bash
npm install
```

Set a strong local secret, then start API and worker together:

PowerShell:
```powershell
$env:BROKER_AUTH_SECRET = [Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))
npm --workspace @broker/api run offline
```

macOS/Linux:
```bash
export BROKER_AUTH_SECRET="$(openssl rand -base64 48)"
npm --workspace @broker/api run offline
```

Open `http://127.0.0.1:3000`. Stop with Ctrl+C. The default SQLite path is relative to the API workspace; set `BROKER_DB_PATH` to choose a persistent location.

## Local tools API

- `GET /api/v1/tools` lists local tools.
- `POST /api/v1/tools/run` requires a bearer token and accepts `{"tool":"calculator","input":{"a":2,"b":3,"operation":"add"}}`.

Offline mode forces the mock provider and a zero-dollar budget even if paid-provider environment variables exist. It does not delete API keys; keep real keys out of local offline configuration and never commit them.
