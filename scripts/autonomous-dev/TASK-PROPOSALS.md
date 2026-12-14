# Evidence-backed task proposals (v1)

This stage converts the read-only repository scanner's structured findings into deterministic, prioritized task proposals.

## Usage

First save the scanner output as JSON, then run:

```bash
node scripts/autonomous-dev/scan.mjs > scanner-report.json
node scripts/autonomous-dev/propose-tasks.mjs scanner-report.json
node --test scripts/autonomous-dev/*.test.mjs
```

The output contains a proposal ID, priority, evidence rule and path, and a recommended action. It never includes matched credential values or source-file contents.

## Safety boundary

- Proposals are data for review, not instructions to execute.
- No source files are read by the proposal generator.
- No shell commands, model APIs, network calls, Git writes, or deployments are performed.
- Unknown rules and unsafe paths are ignored.
- Every proposal requires human review; automatic execution is explicitly disabled.

## Remaining stages

A later implementation may persist proposals, assign them to model roles, and prepare patches in disposable worktrees. That must add input validation, resource limits, untrusted-output handling, independent patch review, and approval gates before any code can be changed or pushed. This module does not create an always-on worker.
