# Autonomous development foundation

This module starts a safe, local-first development loop. The scanner inventories workspace package scripts and flags selected high-confidence credential patterns without exposing matched values. The test runner accepts only three fixed test profiles.

## Run

```bash
node scripts/autonomous-dev/scan.mjs
node --test scripts/autonomous-dev/*.test.mjs
node scripts/autonomous-dev/run-tests.mjs . all
```

## Safety

- Read-only repository scan; no project scripts or model APIs are executed.
- Symlinks and dependency/build/data directories are skipped.
- Credential matches are represented only by rule ID and path; values are never printed.
- Test execution is restricted to `all`, `api`, or `core`; no arbitrary command or shell string is accepted.
- Execution has a bounded timeout.
- No writes, commits, pushes, merges, or deployments are performed.

This is a local development foundation, not a continuously hosted agent. Task proposals, isolated patch generation, independent review, and human approval remain separate gates.
