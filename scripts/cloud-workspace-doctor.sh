#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(pwd)"
DISK_WARN=85
MEM_WARN=15
LOAD_PER_CPU_WARN=2
warn=0
info() { printf '[INFO] %s\n' "$*"; }
ok() { printf '[ OK ] %s\n' "$*"; }
warning() { printf '[WARN] %s\n' "$*"; warn=1; }

printf '\nBROKER-1 Cloud Workspace Doctor\n'
printf 'Repository: %s\n' "$ROOT"
printf 'Time: %s\n\n' "$(date -u '+%Y-%m-%d %H:%M:%S UTC')"

if [[ ! -d "$ROOT/.git" ]]; then
  warning "Git repository not found. Run this script from the repository root."
  exit 2
fi

cores="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)"
read -r load1 _ < <(awk '{print $1, $2}' /proc/loadavg)
mem_available_kb="$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)"
mem_total_kb="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
mem_available_pct=$((mem_available_kb * 100 / mem_total_kb))
disk_pct="$(df -P "$ROOT" | awk 'NR==2 {gsub(/%/, "", $5); print $5}')"
load_x1000="$(awk -v n="$load1" 'BEGIN {printf "%.0f", n*1000}')"
load_per_cpu_x1000=$((load_x1000 / cores))
load_warn_x1000=2000

printf '%-24s %s\n' "CPU cores:" "$cores"
printf '%-24s %s\n' "Load average (1m):" "$load1"
printf '%-24s %s%%\n' "Available memory:" "$mem_available_pct"
printf '%-24s %s%%\n' "Disk used:" "$disk_pct"
printf '\n'

if (( disk_pct >= DISK_WARN )); then
  warning "Disk usage is high: $disk_pct% (threshold $DISK_WARN%)."
else
  ok "Disk usage is within threshold."
fi

if (( mem_available_pct <= MEM_WARN )); then
  warning "Available memory is low: $mem_available_pct% (threshold $MEM_WARN%)."
else
  ok "Available memory is within threshold."
fi

if (( load_per_cpu_x1000 >= load_warn_x1000 )); then
  warning "Load per CPU is high; inspect the process list before stopping anything."
else
  ok "CPU load is within threshold."
fi

printf '\nTop processes by CPU and memory:\n'
ps -eo pid,ppid,%cpu,%mem,rss,etime,comm --sort=-%cpu | head -12

printf '\nNode-related processes:\n'
if pgrep -a -f '[n]ode|[n]pm|[v]ite|[n]ext' | head -20; then :; else
  info "No Node.js build/server process is currently running."
fi

printf '\nRepository state:\n'
git status --short --branch
if git diff --quiet && git diff --cached --quiet; then
  ok "No tracked working-tree changes."
else
  warning "Tracked changes exist; review them before snapshotting or resetting."
fi

printf '\nSafe next steps:\n'
printf '%s\n' '- If CPU is high, inspect the top-process list; do not kill unknown processes.'
printf '%s\n' '- If memory is low, stop only a known idle build/server process.'
printf '%s\n' '- If disk is high, inspect large folders with: du -xhd1 /vercel/sandbox 2>/dev/null | sort -h'
printf '%s\n' '- Save work to GitHub, then create a fresh snapshot before a planned restart.'
printf '%s\n' '- A snapshot restores the workspace; it does not provide an always-on production server.'

if (( warn )); then
  printf '\nResult: WARNINGS FOUND\n'
  exit 1
fi
printf '\nResult: HEALTHY\n'
