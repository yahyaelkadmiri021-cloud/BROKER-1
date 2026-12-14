#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

node_version="$(node --version 2>/dev/null || true)"
node_major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"

if (( node_major < 22 )); then
  echo "ERROR: Node.js 22.13+ is required; found $node_version." >&2
  exit 1
fi

echo "[1/3] Runtime: Node $node_version; npm $(npm --version)"
echo "[2/3] Installing workspace dependencies..."
npm install --no-audit --no-fund
echo "[3/3] Running all workspace tests..."
npm test

echo "Cloud workspace checks passed. No deployment or Git push was performed."
