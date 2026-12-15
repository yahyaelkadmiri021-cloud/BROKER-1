# Autonomous development foundation

This module starts a safe, local-first development loop. The scanner inventories workspace package scripts and flags selected high-confidence credential patterns without exposing matched values. The test runner accepts only three fixed test profiles. The proposal generator converts scanner metadata into deterministic, prioritized review items and uses project-scoped development learning to rank tasks within each severity level. The scheduled Cloud maintenance workflow now runs the scanner and proposal generator and uploads both reports as artifacts.

## Run

```bash
node scripts/autonomous-dev/scan.mjs > scanner-report.json
node scripts/autonomous-dev/propose-tasks.mjs scanner-report.json broker-1
node --test scripts/autonomous-dev/*.test.mjs
node scripts/autonomous-dev/run-tests.mjs . all
```

## Learning behavior

- Reads the validated append-only `.broker-dev/learning.jsonl` memory.
- Uses only records for the requested project; BROKER-1 and OMEGA history do not contaminate one another.
- Requires at least three completed observations before applying a category adjustment.
- Applies a bounded adjustment of at most 10 points and preserves the original severity order (critical, high, medium, low).
- Missing memory produces neutral priorities; invalid or corrupted memory fails closed.

## Safety

- Read-only repository scan; no project scripts or model APIs are executed.
- Symlinks, dependency/build/data directories, and the private `.broker-dev` learning-memory directory are skipped.
- Credential matches are represented only by rule ID and path; values are never printed.
- Test execution is restricted to `all`, `api`, or `core`; no arbitrary command or shell string is accepted.
- Execution has a bounded timeout.
- Proposal generation consumes scanner metadata and structured learning records, never source contents.
- Proposals are deterministic, deduplicated, and always require human review.
- Unknown rules and unsafe paths are ignored; automatic execution is disabled.
- No writes, commits, pushes, merges, or deployments are performed by the proposal generator.

This is a local development foundation, not a continuously hosted agent. Patch generation, isolated worktree application, independent review, and human approval remain separate gates.
