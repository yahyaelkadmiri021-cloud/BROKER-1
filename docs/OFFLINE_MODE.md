# BROKER offline mode

BROKER's local runtime can run without an internet connection once Node.js dependencies are installed.

## What works offline

- Local HTTP API bound to `127.0.0.1` by default.
- SQLite records, tasks, audit events, and provider cooldown state.
- Background worker polling and resumable local task processing.
- Local tools: calculator, commission calculation, catalog search, inventory summary, non-binding quote drafts, and text slug generation.
- A real local language model through Ollama (zero API cost), after a one-time model download.
- A guarded self-development endpoint that asks the local model for unified-diff proposals from explicitly supplied source files; it never writes, commits, pushes, or deploys code.
- Zero-cost deterministic mock orchestration when Ollama is not enabled.

## What does not work offline

- Calls to OpenAI, Claude, Gemini, Grok, Meta Muse Model API, external supplier sites, remote agents, payments, and remote backups.
- The mock provider is not a real language model. It produces an explicit deterministic test response.
- Ollama requires the local Ollama application/server and a downloaded model. Cloud models, external suppliers, and remote agents are unavailable without internet.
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


## One-time local model setup

Install Ollama once from the official installer at `https://ollama.com/download`. Then, while internet is available, run the platform helper from the repository root.

Windows PowerShell:
```powershell
.\\scripts\\start-broker-ollama.ps1
```

macOS/Linux:
```bash
bash scripts/start-broker-ollama.sh
```

The default model is `qwen2.5:3b`. The first run downloads it; later runs reuse the local model files. Choose a smaller model if the computer has limited RAM. Keep the Ollama service on the same computer; BROKER only permits a loopback URL by default.

The scripts set `BROKER_OLLAMA_ENABLED=true`, select `ollama`, and force paid providers off with a zero-dollar budget. After the model has been downloaded and dependencies installed, local inference works without internet.

## Local self-development proposals

`POST /api/v1/development/proposals` requires an owner identity and an active local Ollama provider. Send an objective and 1–12 source files (relative paths and contents). The endpoint asks Ollama to return a unified diff proposal. It rejects secret-looking content, path traversal, unsupported file types, and oversized input.

**Safety boundary:** proposals are returned for human review only. BROKER does not automatically apply the patch, run commands, commit, push, merge, or deploy it. This first version only sees files explicitly supplied in the request; it does not scan the whole repository.

## Local tools API

- `GET /api/v1/tools` lists local tools.
- `POST /api/v1/tools/run` requires a bearer token and accepts `{"tool":"calculator","input":{"a":2,"b":3,"operation":"add"}}`.

Offline mode forces paid providers off and a zero-dollar budget even if paid-provider environment variables exist. It selects Ollama when `BROKER_OLLAMA_ENABLED=true`; otherwise it uses the deterministic mock provider. It does not delete API keys; keep real keys out of local offline configuration and never commit them.
