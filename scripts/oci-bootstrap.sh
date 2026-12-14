#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'EOF'
BROKER-1 OCI ARM64 VM bootstrap
Usage: sudo bash scripts/oci-bootstrap.sh [--help]

Installs Ubuntu's Docker Engine and Compose packages, clones or fast-forward
updates BROKER-1, creates a private .env with a fresh random auth secret only
when no .env exists, and validates Compose/preflight configuration.

This script does NOT create OCI resources, change cloud firewall rules, expose
the API publicly, start containers, enable paid AI providers, or overwrite an
existing .env file.
Optional test/development override: BROKER_INSTALL_DIR (default /opt/BROKER-1).
EOF
}
if [[ "${1:-}" == "--help" ]]; then usage; exit 0; fi
if [[ $# -ne 0 ]]; then echo "Unknown argument: $1" >&2; usage >&2; exit 2; fi

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "OK: $*"; }

[[ "$(id -u)" == "0" ]] || fail "Run with sudo: sudo bash scripts/oci-bootstrap.sh"
[[ -r /etc/os-release ]] || fail "Cannot identify the Linux distribution."
. /etc/os-release
[[ "${ID:-}" == "ubuntu" ]] || fail "This bootstrap currently supports Ubuntu only."
arch="$(uname -m)"
[[ "$arch" == "aarch64" || "$arch" == "arm64" ]] || fail "Expected an ARM64 OCI Ampere host; detected $arch."
command -v apt-get >/dev/null 2>&1 || fail "apt-get is required."
command -v systemctl >/dev/null 2>&1 || fail "systemd is required."

install_dir="${BROKER_INSTALL_DIR:-/opt/BROKER-1}"
repo_url="https://github.com/yahyaelkadmiri021-cloud/BROKER-1.git"

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates git openssl docker.io docker-compose-v2
systemctl enable --now docker
pass "Docker Engine and Compose packages installed"

if [[ -e "$install_dir" ]]; then
  [[ -d "$install_dir/.git" ]] || fail "$install_dir exists but is not a Git repository; refusing to overwrite it."
  origin="$(git -C "$install_dir" remote get-url origin)"
  [[ "$origin" == "$repo_url" || "$origin" == "git@github.com:yahyaelkadmiri021-cloud/BROKER-1.git" ]] || fail "Existing repository origin does not match BROKER-1."
  git -C "$install_dir" pull --ff-only
else
  parent="$(dirname "$install_dir")"
  mkdir -p "$parent"
  git clone "$repo_url" "$install_dir"
fi
pass "BROKER-1 repository is present and updated without force"

cd "$install_dir"
[[ -f .env.example ]] || fail "Repository is missing .env.example."
if [[ ! -e .env ]]; then
  secret="$(openssl rand -hex 32)"
  awk -v secret="$secret" '
    /^BROKER_AUTH_SECRET=/ { print "BROKER_AUTH_SECRET=" secret; found=1; next }
    { print }
    END { if (!found) exit 42 }
  ' .env.example > .env || fail "Could not create .env from the expected template."
  chmod 600 .env
  pass "Created private .env with a fresh random authentication secret"
else
  chmod 600 .env
  pass "Existing .env preserved; permissions restricted to owner"
fi

docker compose config --quiet || fail "Compose configuration is invalid; inspect .env before starting services."
bash scripts/oci-preflight.sh
echo
echo "Bootstrap complete. No containers were started."
echo "Review the OCI security list/NSG and confirm every resource is Always Free-eligible."
echo "When ready, start manually from $install_dir with: docker compose up -d --build"
echo "The API remains bound to 127.0.0.1:3000; configure HTTPS separately before public access."
