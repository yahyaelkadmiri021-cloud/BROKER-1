# Isolated worktree patch runner (v1)

This runner is the first bounded patch-application stage. It validates a unified diff with `validate-patch.mjs`, creates a new Git worktree outside the source checkout, runs `git apply --check`, and only then applies the patch inside that worktree.

## Safety boundaries

- Uses fixed Git argument arrays with `shell: false`; no arbitrary shell command is accepted.
- Requires a new, non-existing worktree destination outside the repository.
- Rejects patches that fail the existing path, secret, binary, symlink, size, or file-count checks.
- Does not commit, push, merge, deploy, or delete the worktree.
- Leaves a failed worktree in place for inspection if a Git operation fails.
- A successful patch application is not approval to run project code. Tests and independent review are still required.

The caller must supply an existing repository, an existing parent directory for the worktree, a valid base ref, a unique branch name, and the diff text. This module does not contact model providers or create a persistent 24/7 worker.
