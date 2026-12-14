#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'EOF'
BROKER-1 OCI preflight
Usage: bash scripts/oci-preflight.sh [--help]

Read-only checks before starting the Compose stack:
- Linux ARM64 host (warning only on other architectures)
- Docker Engine and Compose availability
- private .env file and strong BROKER_AUTH_SECRET
- localhost-only API port binding
- valid Compose configuration

This script does not create cloud resources, change firewall rules, or start containers.
EOF
}

if [[ "${1:-}" == "--help" ]]; then usage; exit 0; fi
if [[ $# -ne 0 ]]; then echo "Unknown argument: $1" >&2; usage >&2; exit 2; fi

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "OK: $*"; }

[[ "$(uname -s)" == "Linux" ]] || fail "Run this on the Linux cloud VM."
arch="$(uname -m)"
if [[ "$arch" == "aarch64" || "$arch" == "arm64" ]]; then
  pass "ARM64 architecture detected ($arch)"
else
  echo "WARN: expected ARM64 for the planned OCI A1 VM; detected $arch"
fi

command -v docker >/dev/null 2>&1 || fail "Docker is not installed."
docker info >/dev/null 2>&1 || fail "Docker daemon is unavailable to the current user."
docker compose version >/dev/null 2>&1 || fail "Docker Compose plugin is unavailable."
pass "Docker Engine and Compose are available"

[[ -f .env ]] || fail "Missing .env file in the repository root."
mode="$(stat -c '%a' .env 2>/dev/null || stat -f '%Lp' .env 2>/dev/null || true)"
[[ -n "$mode" ]] || fail "Cannot inspect .env permissions."
if (( (8#$mode & 077) != 0 )); then
  fail ".env permissions are too broad ($mode); run chmod 600 .env"
fi
pass ".env exists and is not group/world accessible"

# Parse only the two expected keys; never execute or source the .env file.
secret="$(awk -F= '$1 == "BROKER_AUTH_SECRET" { sub(/^[^=]*=/, ""); print; exit }' .env)"
port="$(awk -F= '$1 == "PORT" { sub(/^[^=]*=/, ""); print; exit }' .env)"
secret="${secret%\"}"; secret="${secret#\"}"
[[ "$secret" =~ .{32,} ]] || fail "BROKER_AUTH_SECRET must contain at least 32 characters."
[[ "$port" == "127.0.0.1:3000" ]] || fail "Set PORT=127.0.0.1:3000 to keep the API private behind HTTPS proxy/SSH tunnel."
pass "Required secret is present and API bind is localhost-only"

docker compose config --quiet || fail "Compose configuration is invalid."
pass "Compose configuration is valid"
echo "Preflight passed. No containers were started and no cloud settings were changed."
