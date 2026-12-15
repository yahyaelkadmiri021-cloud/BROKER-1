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

## Exact-patch human approval record

Validate an owner-reviewed approval record against the SHA-256 digest of the exact patch:

```bash
node scripts/autonomous-dev/validate-approval.mjs proposed-change.diff approval.json
```

The record must identify an approver, state `decision: "approved"`, match the patch digest exactly, and have a valid approval window no longer than 24 hours. This is workflow metadata only: it is not cryptographically authenticated and must be created and protected by a trusted human approval workflow. A valid result does not apply a patch, run commands, write Git objects, or deploy.

## Approval-gated isolated patch application

The worktree runner now requires a valid approval record for the exact UTF-8 patch digest before it starts any Git operation:

```js
import { applyApprovedPatchInWorktree } from './approved-worktree-runner.mjs';

const result = applyApprovedPatchInWorktree({
  repoDir,
  worktreeDir,
  branch,
  baseRef,
  diff,
  approvalRecord
});
```

Missing, rejected, expired, malformed, or digest-mismatched approval is rejected before creating a worktree. The runner still applies only a bounded patch in a new worktree outside the source checkout, with `git apply --check` before application. If Git rejects the patch after worktree creation, it attempts to remove only the newly created worktree and its newly created branch, and reports whether cleanup completed. It never commits, pushes, merges, deploys, or runs project tests. A trusted human approval workflow must protect the approval record; the record itself is not a cryptographic identity proof. Tests and independent review remain mandatory after application.
