# Autonomous development foundation (v1)

This directory starts the safe, local-first development loop for BROKER-1. The first component is deliberately read-only: it inventories the repository, summarizes workspace package scripts, and flags a small set of high-confidence credential patterns without exposing matched values.

## Run

```bash
node scripts/autonomous-dev/scan.mjs
node --test scripts/autonomous-dev/*.test.mjs
node scripts/autonomous-dev/run-tests.mjs . all
```

Pass a repository directory as the optional first argument to scan another checkout.

## Safety properties

- Does not execute repository scripts or invoke external model APIs.
- Does not follow symbolic links.
- Skips dependency/build/data directories and oversized files.
- Never prints matched credential contents.
- Does not write, stage, commit, push, merge, or deploy files.
- Returns exit code 2 when review-worthy findings exist and 1 when the scan itself cannot complete.

## Next gated stages

1. Persist scan reports as task artifacts with bounded retention.
2. Turn findings into proposed tasks with file/line evidence.
3. Generate patches only in a disposable Git worktree on a feature branch.
4. Run an explicit allowlist of tests in a resource-limited environment.
5. Require an independent review and owner approval before opening a non-draft PR or changing protected branches.

The scanner is a foundation, not an always-on hosted agent. A persistent worker and deployment are still separate operational requirements.
