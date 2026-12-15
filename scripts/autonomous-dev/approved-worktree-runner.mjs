import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { validatePatch } from './validate-patch.mjs';
import { sha256OfPatch, validateApprovalRecord } from './validate-approval.mjs';

const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/;
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/;

function git(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: options.cwd,
    input: options.input,
    encoding: 'utf8',
    shell: false,
    timeout: 120000,
    maxBuffer: 1024 * 1024
  });
  if (result.error) throw new Error('git_process_failed');
  if (result.status !== 0) throw new Error('git_command_failed');
  return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/**
 * Apply a prevalidated, explicitly approved patch in a new isolated worktree.
 * Approval is bound to the exact UTF-8 patch digest and revalidated at execution time.
 * Does not commit, push, merge, deploy, or delete the worktree.
 */
export function applyApprovedPatchInWorktree({
  repoDir,
  worktreeDir,
  branch,
  baseRef,
  diff,
  approvalRecord,
  now = Date.now(),
  runGit = git
}) {
  const validation = validatePatch(diff);
  if (!validation.accepted) {
    return { applied: false, stage: 'validation', reasons: validation.reasons };
  }

  const patchSha256 = sha256OfPatch(diff);
  const approval = validateApprovalRecord(approvalRecord, {
    expectedPatchSha256: patchSha256,
    now
  });
  if (!approval.valid) {
    return {
      applied: false,
      stage: 'approval',
      reasons: approval.reasons,
      patchSha256,
      safety: { gitOperationsStarted: false, committed: false, pushed: false, merged: false, deployed: false }
    };
  }

  if (!SAFE_BRANCH.test(branch ?? '') || !SAFE_REF.test(baseRef ?? '')) {
    return { applied: false, stage: 'arguments', reasons: ['invalid_branch_or_base_ref'] };
  }

  let repoReal;
  let parentReal;
  try {
    repoReal = fs.realpathSync(repoDir);
    parentReal = fs.realpathSync(path.dirname(worktreeDir));
  } catch {
    return { applied: false, stage: 'paths', reasons: ['repository_or_worktree_parent_unavailable'] };
  }
  const target = path.resolve(parentReal, path.basename(worktreeDir));
  const relative = path.relative(repoReal, target);
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    return { applied: false, stage: 'paths', reasons: ['worktree_must_be_outside_repository'] };
  }
  if (fs.existsSync(target)) {
    return { applied: false, stage: 'paths', reasons: ['worktree_path_already_exists'] };
  }

  let worktreeCreated = false;
  try {
    runGit(['-C', repoReal, 'worktree', 'add', '-b', branch, target, baseRef]);
    worktreeCreated = true;
    runGit(['-C', target, 'apply', '--check', '-'], { input: diff });
    runGit(['-C', target, 'apply', '-'], { input: diff });
    return {
      applied: true,
      stage: 'patch_applied',
      worktree: target,
      branch,
      baseRef,
      patchSha256,
      approval: { valid: true, scope: approval.scope },
      validation,
      safety: {
        committed: false,
        pushed: false,
        merged: false,
        deployed: false,
        worktreeDeleted: false,
        requiresTestsAndIndependentReview: true
      }
    };
  } catch {
    let cleanup = { attempted: false, worktreeRemoved: false, branchDeleted: false };
    if (worktreeCreated) {
      cleanup.attempted = true;
      try {
        runGit(['-C', repoReal, 'worktree', 'remove', '--force', target]);
        cleanup.worktreeRemoved = true;
      } catch {
        // Preserve the original failure and report incomplete cleanup without masking it.
      }
      if (cleanup.worktreeRemoved) {
        try {
          runGit(['-C', repoReal, 'branch', '-D', branch]);
          cleanup.branchDeleted = true;
        } catch {
          // The branch may remain if Git refuses cleanup; never hide this state.
        }
      }
    }
    return {
      applied: false,
      stage: 'git',
      reasons: ['git_worktree_or_patch_operation_failed'],
      worktree: target,
      patchSha256,
      cleanup,
      safety: { committed: false, pushed: false, merged: false, deployed: false }
    };
  }
}
