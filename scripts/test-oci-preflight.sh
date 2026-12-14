#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
preflight="$repo_root/scripts/oci-preflight.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/work"
cp "$preflight" "$tmp/work/oci-preflight.sh"

cat > "$tmp/bin/docker" <<'DOCKER"
#!/usr/bin/env bash
case "$*" in
  info|compose\\ version|compose\\ config\\ --quiet) exit 0 ;;
  *) echo "unexpected docker invocation: $*" >&2; exit 99 ;;
esac
DOCKER
chmod +x "$tmp/bin/docker"
export PATH="$tmp/bin:$PATH"

write_env() {
  printf 'BROKER_AUTH_SECRET=%s\\nPORT=%s\\n' "$1" "$2" > "$tmp/work/.env"
  chmod "$3" "$tmp/work/.env"
}

run_expect_fail() {
  local expected="$1"
  if (cd "$tmp/work" && bash ./oci-preflight.sh) >"$tmp/out" 2>&1; then
    echo "Expected failure containing: $expected" >&2
    cat "$tmp/out" >&2
    exit 1
  fi
  grep -F "$expected" "$tmp/out" >/dev/null || {
    echo "Missing expected diagnostic: $expected" >&2
    cat "$tmp/out" >&2
    exit 1
  }
}

write_env "0123456789abcdef0123456789abcdef" "127.0.0.1:3000" 600
(cd "$tmp/work" && bash ./oci-preflight.sh) >"$tmp/out"
grep -F "Preflight passed" "$tmp/out" >/dev/null

write_env "0123456789abcdef0123456789abcdef" "3000" 600
run_expect_fail "keep the API private"

write_env "short" "127.0.0.1:3000" 600
run_expect_fail "at least 32"

write_env "0123456789abcdef0123456789abcdef" "127.0.0.1:3000" 644
run_expect_fail "permissions are too broad"

marker="$tmp/should-not-exist"
write_env '$(touch '"$marker"')0123456789abcdef0123456789' "127.0.0.1:3000" 600
(cd "$tmp/work" && bash ./oci-preflight.sh) >"$tmp/out"
[[ ! -e "$marker" ]] || { echo "The .env file was executed unexpectedly" >&2; exit 1; }

echo "OCI preflight functional tests passed."
