# Patch safety gate (v1)

The patch validator is a preflight check used by the approval-gated isolated-worktree runner. The runner applies only a validated patch whose exact SHA-256 digest has a current approval record. It creates a separate Git worktree and never commits, pushes, merges, deploys, or executes project code.

## Usage

```bash
node scripts/autonomous-dev/validate-patch.mjs proposed-change.diff
node --test scripts/autonomous-dev/*.test.mjs
```

The validator enforces byte, file-count, and changed-line limits; restricts paths to selected source, agent, documentation, and autonomous-development directories; blocks package manifests, lockfiles, environment files, GitHub workflow files, binary patches, symlink/submodule modes, and credential-shaped additions.

## Safety boundary

An accepted result means only that the patch passed these syntactic preflight checks. It is not proof that the patch is correct, secure, or safe to execute. Independent review and approved tests remain mandatory after application. The runner cleans up its new worktree and branch when Git rejects a patch and reports incomplete cleanup if Git refuses removal.
