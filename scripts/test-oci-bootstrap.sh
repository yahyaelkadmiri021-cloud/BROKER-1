#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bash -n "$repo_root/scripts/oci-bootstrap.sh"
bash "$repo_root/scripts/oci-bootstrap.sh" --help >/dev/null
if bash "$repo_root/scripts/oci-bootstrap.sh" unexpected >/dev/null 2>&1; then
  echo "Bootstrap should reject unknown arguments" >&2
  exit 1
fi
grep -F 'docker compose up -d --build' "$repo_root/scripts/oci-bootstrap.sh" >/dev/null
grep -F 'chmod 600 .env' "$repo_root/scripts/oci-bootstrap.sh" >/dev/null
grep -F 'git pull --ff-only' "$repo_root/scripts/oci-bootstrap.sh" >/dev/null
echo "OCI bootstrap static safety checks passed."
