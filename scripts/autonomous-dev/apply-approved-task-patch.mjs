import fs from 'node:fs';
import path from 'node:path';
import { applyApprovedPatchInWorktree } from './approved-worktree-runner.mjs';
import { sha256OfPatch } from './validate-approval.mjs';
import { validateTaskBoundApproval } from './validate-task-approval.mjs';

const args = process.argv.slice(2);
if (args.length !== 7) {
  process.stderr.write('Usage: node apply-approved-task-patch.mjs <repo-dir> <worktree-dir> <branch> <base-ref> <patch.diff> <proposal.json> <approval.json>\\n');
  process.exitCode = 1;
} else {
  try {
    const [repoDir, worktreeDir, branch, baseRef, patchFile, proposalFile, approvalFile] = args;
    const diff = fs.readFileSync(path.resolve(patchFile), 'utf8');
    const proposal = JSON.parse(fs.readFileSync(path.resolve(proposalFile), 'utf8'));
    const approvalRecord = JSON.parse(fs.readFileSync(path.resolve(approvalFile), 'utf8'));
    const taskApproval = validateTaskBoundApproval({ proposal, approvalRecord, expectedPatchSha256: sha256OfPatch(diff) });
    if (!taskApproval.valid) {
      process.stdout.write(JSON.stringify({ applied: false, stage: 'task_approval', reasons: taskApproval.reasons, safety: taskApproval.safety }, null, 2) + '\\n');
      process.exitCode = 2;
    } else {
      const result = applyApprovedPatchInWorktree({ repoDir: path.resolve(repoDir), worktreeDir: path.resolve(worktreeDir), branch, baseRef, diff, approvalRecord });
      process.stdout.write(JSON.stringify({ ...result, taskApproval: { valid: true, scope: taskApproval.scope } }, null, 2) + '\\n');
      if (!result.applied) process.exitCode = 2;
    }
  } catch {
    process.stderr.write('approved_task_patch_cli_failed\\n');
    process.exitCode = 1;
  }
}
