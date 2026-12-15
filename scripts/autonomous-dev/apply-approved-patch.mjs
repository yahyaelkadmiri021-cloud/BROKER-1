import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyApprovedPatchInWorktree } from './approved-worktree-runner.mjs';

const args = process.argv.slice(2);

if (args.length !== 6) {
  process.stderr.write('Usage: node apply-approved-patch.mjs <repo-dir> <worktree-dir> <branch> <base-ref> <patch.diff> <approval.json>\\n');
  process.exitCode = 1;
} else {
  try {
    const [repoDir, worktreeDir, branch, baseRef, patchFile, approvalFile] = args;
    const diff = fs.readFileSync(path.resolve(patchFile), 'utf8');
    const approvalRecord = JSON.parse(fs.readFileSync(path.resolve(approvalFile), 'utf8'));
    const result = applyApprovedPatchInWorktree({
      repoDir: path.resolve(repoDir),
      worktreeDir: path.resolve(worktreeDir),
      branch,
      baseRef,
      diff,
      approvalRecord
    });
    process.stdout.write(JSON.stringify(result, null, 2) + '\\n');
    if (!result.applied) process.exitCode = 2;
  } catch {
    process.stderr.write('approved_patch_cli_failed\\n');
    process.exitCode = 1;
  }
}
