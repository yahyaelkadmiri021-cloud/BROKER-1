# Autonomous development foundation

This module starts a safe, local-first development loop. The scanner inventories workspace package scripts and flags selected high-confidence credential patterns without exposing matched values. The test runner accepts only three fixed test profiles. The proposal generator converts scanner metadata into deterministic, prioritized review items and uses project-scoped development learning to rank tasks within each severity level. The scheduled Cloud maintenance workflow now runs the scanner and proposal generator and uploads both reports as artifacts.

## Run

```bash
node scripts/autonomous-dev/scan.mjs > scanner-report.json
node scripts/autonomous-dev/propose-tasks.mjs scanner-report.json broker-1
node --test scripts/autonomous-dev/*.test.mjs
node scripts/autonomous-dev/run-tests.mjs . all
```

## CI result summarizer (read-only)

`node scripts/autonomous-dev/ci-report.mjs < runs.json` summarizes GitHub Actions run
records produced externally (for example `gh run list --json name,status,conclusion,htmlUrl,headBranch,headSha`).
The module performs no network calls, no Git writes, and no merges; it prints counts, failed
and pending run references, and exits non-zero when failures are present. It is a reporting
aid for the existing human-review and approval gates, not an auto-merge mechanism.

```bash
gh run list --limit 20 --json name,status,conclusion,htmlUrl,headBranch,headSha > runs.json
node scripts/autonomous-dev/ci-report.mjs < runs.json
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

## Exact-patch approval and isolated application

Validate an owner-reviewed approval record against the SHA-256 digest of the exact UTF-8 patch:

```bash
node scripts/autonomous-dev/validate-approval.mjs proposed-change.diff approval.json
node scripts/autonomous-dev/validate-patch.mjs proposed-change.diff
```

The approval record must identify a reviewer, state `decision: "approved"`, match the patch digest exactly, and have a valid approval window no longer than 24 hours. It is workflow metadata, not cryptographic identity proof; a trusted human approval workflow must create and protect it.

The runner exports `applyApprovedPatchInWorktree` from `approved-worktree-runner.mjs`. It validates the patch and approval again, creates a separate Git worktree, checks the patch with `git apply --check`, and then applies it. If Git rejects the patch, it attempts to remove only the new worktree and branch and reports cleanup status.

The runner does not generate patches, run project code or tests, commit, push, merge, or deploy. A successfully applied patch remains uncommitted in its isolated worktree for independent review and approved testing. See [PATCH-SAFETY.md](./PATCH-SAFETY.md).

## Command-line entry point

After a trusted human process has created an approval JSON file for the exact patch digest, apply it with:

```bash
node scripts/autonomous-dev/apply-approved-patch.mjs <repo-dir> <worktree-dir> <new-branch> <base-ref> <patch.diff> <approval.json>
```

Exit code `0` means the patch was applied in the separate worktree; `2` means validation or approval rejected it; `1` means the CLI could not complete input/setup. The command never commits, pushes, merges, deploys, or runs project tests.

## Proposal-bound approval

For a patch produced to address one scanner proposal, use `validateTaskBoundApproval` from `validate-task-approval.mjs` in the trusted approval workflow. In addition to the existing exact patch SHA-256 and expiry checks, the approval record must include:

- `taskId`: the proposal's stable 12-character ID.
- `proposalRule`: the exact scanner rule ID from proposal evidence.
- `proposalPath`: the exact normalized evidence path from proposal evidence.

The validator rejects a mismatched task ID, rule, path, non-pending proposal, unsafe evidence path, or proposal that enables automatic execution. This prevents a valid approval record for one proposal from being casually reused for another. It remains metadata validation only: the reviewer identity is not cryptographically authenticated, and this module does not apply patches, execute commands, or write Git refs. The trusted human approval process must still create and protect the approval record.


## Task-bound patch application CLI

After a trusted human approval process creates an approval JSON record for one pending scanner proposal and the exact patch digest, apply it in an isolated worktree:

```bash
node scripts/autonomous-dev/apply-approved-task-patch.mjs <repo-dir> <worktree-dir> <new-branch> <base-ref> <patch.diff> <proposal.json> <approval.json>
```

The CLI checks the proposal ID, scanner rule, normalized evidence path, pending status, human-review flags, exact patch SHA-256, reviewer field, and approval expiry before it invokes the isolated worktree runner. A rejection exits with code `2` before Git worktree or branch creation; setup/input failures exit with code `1`.

The CLI does not authenticate the reviewer identity: the reviewer field is metadata, not cryptographic proof. A trusted human approval process must create and protect approval records. Successful patches remain uncommitted in a separate worktree. The CLI never runs project code or tests, commits, pushes, merges, or deploys. Run the project test suite and conduct independent review before any separately authorized integration.

## Cryptographically authenticated task pipeline

The task apply/install/test pipeline requires both task-bound approval metadata and a valid Ed25519 signature before it creates a worktree or changes any file.

- The signature covers the decision, reviewer label, task ID, proposal rule/path, exact patch SHA-256, approval timestamps, and keyId.
- The operator supplies a trusted public-key map through BROKER_APPROVAL_PUBLIC_KEYS_JSON. The map is external runtime configuration; do not commit it or accept it from a task payload.
- Example shape (replace the placeholder with a real Ed25519 public key; JSON \n escapes become PEM newlines after parsing):

  ```sh
  export BROKER_APPROVAL_PUBLIC_KEYS_JSON='{"owner-key-1":"-----BEGIN PUBLIC KEY-----\nREPLACE_WITH_BASE64_DER\n-----END PUBLIC KEY-----\n"}'
  ```

- The corresponding private key must remain outside the repository and outside agent-controlled environments. The operator must independently bind each key ID to the intended human reviewer.
- A signature proves possession of a private key, not a person's legal identity. A public key must be provisioned through a trusted out-of-band process before the pipeline can run.
- Missing trusted keys, unknown key IDs, malformed signatures, tampering, expired approvals, and approvals with a validity window longer than 24 hours fail closed before patch application.
- Only all, api, or core test profiles are accepted. Dependencies install with lifecycle scripts disabled. Successful and failed worktrees remain uncommitted for independent review.
- The pipeline never commits, pushes, merges, deploys, sends external messages, or spends money.

Run the integrated pipeline with:

```sh
node scripts/autonomous-dev/run-approved-task-pipeline.mjs <repo-dir> <worktree-dir> <branch> <base-ref> <patch.diff> <proposal.json> <approval.json> [all|api|core]
```

This is an approval-gated development primitive, not a continuously hosted agent. CI verifies the code; a trusted operator must still review the resulting worktree and PR before any merge or deployment.
