#!/usr/bin/env bash
set -euo pipefail
MODEL="${BROKER_OLLAMA_MODEL:-qwen2.5:3b}"

if ! command -v ollama >/dev/null 2>&1; then
  echo "Install Ollama once from https://ollama.com/download, then rerun this script." >&2
  exit 1
fi

if ! curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  nohup ollama serve >/tmp/broker-ollama.log 2>&1 &
  for _ in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then break; fi
    sleep 1
  done
fi
if ! curl -fsS http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  echo "Ollama server did not start on 127.0.0.1:11434; see /tmp/broker-ollama.log" >&2
  exit 1
fi

echo "Downloading/verifying local model: $MODEL"
ollama pull "$MODEL"
export BROKER_OLLAMA_ENABLED=true
export BROKER_OLLAMA_MODEL="$MODEL"
export BROKER_OLLAMA_BASE_URL=http://127.0.0.1:11434
export BROKER_AI_ALLOW_PAID=false
export BROKER_AI_DEFAULT_PROVIDER=ollama
export BROKER_AI_MAX_COST_USD_PER_RUN=0

echo "Checking local Ollama inference..."
ollama run "$MODEL" 'Reply with exactly: BROKER OFFLINE MODEL READY'
export BROKER_AUTH_SECRET="${BROKER_AUTH_SECRET:-$(openssl rand -base64 48)}"
echo "Starting BROKER in local Ollama mode. Internet is no longer needed after the model is downloaded."
npm --workspace @broker/api run offline
