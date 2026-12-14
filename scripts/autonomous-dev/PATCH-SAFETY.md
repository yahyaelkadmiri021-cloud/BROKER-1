# Patch safety gate (v1)

The patch validator is a preflight check for a future isolated-worktree executor. It does not apply patches, invoke Git, run tests, contact model providers, or write repository files.

## Usage

```bash
node scripts/autonomous-dev/validate-patch.mjs proposed-change.diff
node --test scripts/autonomous-dev/*.test.mjs
```

The validator enforces byte, file-count, and changed-line limits; restricts paths to selected source, agent, documentation, and autonomous-development directories; blocks package manifests, lockfiles, environment files, GitHub workflow files, binary patches, symlink/submodule modes, and credential-shaped additions.

## Safety boundary

An accepted result means only that the patch passed these syntactic preflight checks. It is not proof that the patch is correct, secure, or safe to execute. Independent review, isolated worktree application, approved tests, and human approval remain mandatory. No patch is applied by this tool.
