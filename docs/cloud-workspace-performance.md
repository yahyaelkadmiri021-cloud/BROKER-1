# Cloud Workspace Performance and Recovery

## Current workspace profile

The named Vercel sandbox `broker1-deploy` currently has 2 vCPUs and 4 GiB RAM. It is a development workspace, not a 24/7 production host. A fresh sandbox session can be resumed from its latest snapshot.

## Diagnose slowness

From the repository root run:

    bash scripts/cloud-workspace-doctor.sh

The script is read-only. It reports CPU load, available memory, disk usage, top processes, Node.js processes, and Git changes. Default warnings are disk usage at 85%, available memory at or below 15%, and load average above 2 per CPU.

## Safe recovery procedure

1. Run the doctor and identify the actual bottleneck.
2. Do not kill unknown processes or delete repository data to make the machine appear faster.
3. Commit/push valuable changes to the working branch first.
4. If a known build or test process is stuck, stop only that process after confirming its PID and purpose.
5. If the session is genuinely unhealthy, create a fresh snapshot when it is responsive, then resume the named sandbox from the latest snapshot.
6. Re-run the doctor, syntax checks, and project tests after recovery.

## Avoid unnecessary work

- Do not run multiple full dependency installs concurrently.
- Reuse the existing `node_modules` and package cache where possible.
- Run focused tests while iterating; run the full test suite before pushing.
- Keep generated build output and large test artifacts out of Git.
- Use GitHub as the durable source of truth; snapshots are recovery points, not backups of production data.

## Verified baseline (2026-12-14)

A fresh resumed session reported 2 vCPUs, 4 GiB RAM, 4.0 GiB available memory, 64 GiB disk with 2.0 GiB used (4%), load average 0.00, and no active Node.js build/server process. This is a clean baseline, not a guarantee about future sessions.
