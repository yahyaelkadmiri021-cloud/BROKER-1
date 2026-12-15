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


## Approved task pipeline: apply, install, test

For a proposal that has a trusted, task-bound human approval record for the exact patch digest, run the complete bounded pipeline:

```bash
node scripts/autonomous-dev/run-approved-task-pipeline.mjs <repo-dir> <worktree-dir> <new-branch> <base-ref> <patch.diff> <proposal.json> <approval.json> [all|api|core]
```

The pipeline validates the proposal identity and exact patch approval before creating a worktree, applies the patch in that isolated worktree, installs dependencies with `npm install --ignore-scripts`, then runs only one of the fixed test profiles (`all`, `api`, or `core`). Installation and test execution have bounded timeouts and do not invoke a shell command string.

The resulting worktree remains uncommitted whether tests pass or fail. A passing test run is evidence for review, not permission to commit, push, merge, or deploy. A failing install or test run is reported with a stage-specific result; the worktree is retained for diagnosis. The reviewer field in the approval JSON remains metadata, not cryptographic identity proof. Approval records must be created and protected by a trusted human process.

This pipeline is a manually invoked, approval-gated local/Codespaces tool. It is not a continuously running cloud agent and it does not generate patches or call paid model APIs.


## Cryptographically signed task approvals

The approved-task pipeline now requires an Ed25519 signature over the canonical approval claims. The trusted public key is read from `BROKER_APPROVAL_PUBLIC_KEY` at runtime; a key embedded in the approval JSON is never trusted. Editing the reviewer label, proposal identity, patch digest, or approval timestamps invalidates the signature.

Create an Ed25519 key pair in a trusted environment:

```bash
openssl genpkey -algorithm ED25519 -out approval-private.pem
openssl pkey -in approval-private.pem -pubout -out approval-public.pem
```

Keep `approval-private.pem` outside the repository and Codespace; never commit it or place it in a client-side app. Configure only the public PEM as `BROKER_APPROVAL_PUBLIC_KEY` in the trusted execution environment. The private key must be held by the human approver. The current CLI validates signed records but does not yet provide a complete key-management or signing UI; create signatures only through a trusted offline process that signs the canonical payload produced by `approval-payload.mjs`.

A signature proves possession of the configured private key, not the real-world identity of the reviewer. Protect the private key, rotate it if exposed, and require independent review of the resulting worktree. Missing public keys and unsigned/tampered records are rejected before any worktree is created.
