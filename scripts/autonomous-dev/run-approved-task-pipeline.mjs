import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { applyApprovedPatchInWorktree } from './approved-worktree-runner.mjs';
import { sha256OfPatch } from './validate-approval.mjs';
import { validateTaskBoundApproval } from './validate-task-approval.mjs';
import { verifySignedApproval } from './verify-signed-approval.mjs';
import { runAllowedTests } from './run-tests.mjs';

const TEST_PROFILES = new Set(['all', 'api', 'core']);
const INSTALL_TIMEOUT_MS = 300_000;

function installDependencies(worktreeDir) {
  return spawnSync('npm', ['install', '--ignore-scripts'], {
    cwd: worktreeDir,
    encoding: 'utf8',
    timeout: INSTALL_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
    shell: false,
    windowsHide: true,
    stdio: 'ignore'
  });
}

/**
 * Apply one task-bound, cryptographically authenticated approval in an isolated
 * worktree. Trusted public keys must be supplied by the operator, never by the task.
 * Leaves the worktree uncommitted and never pushes, merges, or deploys.
 */
export function runApprovedTaskPipeline({
  repoDir,
  worktreeDir,
  branch,
  baseRef,
  diff,
  proposal,
  approvalRecord,
  trustedPublicKeys,
  testProfile = 'all',
  now = Date.now(),
  applyPatch = applyApprovedPatchInWorktree,
  install = installDependencies,
  testRunner = runAllowedTests
}) {
  const safety = {
    patchApplied: false,
    dependenciesInstalled: false,
    testsExecuted: false,
    committed: false,
    pushed: false,
    merged: false,
    deployed: false,
    approvalCryptographicallyAuthenticated: false,
    requiresIndependentReview: true
  };

  if (!TEST_PROFILES.has(testProfile)) {
    return { success: false, stage: 'test_profile', reasons: ['test_profile_not_allowlisted'], exitCode: 2, safety };
  }

  const approval = validateTaskBoundApproval({
    proposal,
    approvalRecord,
    expectedPatchSha256: sha256OfPatch(diff),
    now
  });
  if (!approval.valid) {
    return { success: false, stage: 'task_approval', reasons: approval.reasons, exitCode: 2, safety };
  }

  const signedApproval = verifySignedApproval({ approvalRecord, trustedPublicKeys, now });
  if (!signedApproval.valid) {
    return { success: false, stage: 'signed_approval', reasons: signedApproval.reasons, exitCode: 2, safety };
  }
  safety.approvalCryptographicallyAuthenticated = true;

  const applied = applyPatch({
    repoDir: path.resolve(repoDir),
    worktreeDir: path.resolve(worktreeDir),
    branch,
    baseRef,
    diff,
    approvalRecord,
    now
  });
  if (!applied.applied) {
    return { success: false, stage: applied.stage, reasons: applied.reasons ?? [], apply: applied, exitCode: 2, safety };
  }
  safety.patchApplied = true;

  let installResult;
  try {
    installResult = install(path.resolve(worktreeDir));
  } catch {
    return { success: false, stage: 'dependency_install', reasons: ['dependency_install_failed'], apply: applied, exitCode: 1, safety };
  }
  if (installResult?.error || installResult?.status !== 0) {
    return {
      success: false,
      stage: 'dependency_install',
      reasons: [installResult?.error?.code === 'ETIMEDOUT' ? 'dependency_install_timed_out' : 'dependency_install_failed'],
      apply: applied,
      exitCode: 1,
      safety
    };
  }
  safety.dependenciesInstalled = true;

  let tests;
  try {
    tests = testRunner(path.resolve(worktreeDir), testProfile);
  } catch {
    return { success: false, stage: 'tests', reasons: ['test_runner_failed'], apply: applied, exitCode: 1, safety };
  }
  safety.testsExecuted = true;
  const passed = tests?.exitCode === 0 && tests?.timedOut !== true;
  return {
    success: passed,
    stage: passed ? 'tests_passed' : 'tests_failed',
    testProfile,
    testExitCode: Number.isInteger(tests?.exitCode) ? tests.exitCode : 1,
    timedOut: tests?.timedOut === true,
    apply: applied,
    exitCode: passed ? 0 : 1,
    safety
  };
}

function loadTrustedPublicKeys() {
  const raw = process.env.BROKER_APPROVAL_PUBLIC_KEYS_JSON;
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('trusted_public_keys_invalid');
  return parsed;
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const args = process.argv.slice(2);
  if (args.length < 7 || args.length > 8) {
    process.stderr.write('Usage: node run-approved-task-pipeline.mjs <repo-dir> <worktree-dir> <branch> <base-ref> <patch.diff> <proposal.json> <approval.json> [all|api|core]\\n');
    process.exitCode = 1;
  } else {
    try {
      const [repoDir, worktreeDir, branch, baseRef, patchFile, proposalFile, approvalFile, testProfile = 'all'] = args;
      const result = runApprovedTaskPipeline({
        repoDir,
        worktreeDir,
        branch,
        baseRef,
        diff: fs.readFileSync(path.resolve(patchFile), 'utf8'),
        proposal: JSON.parse(fs.readFileSync(path.resolve(proposalFile), 'utf8')),
        approvalRecord: JSON.parse(fs.readFileSync(path.resolve(approvalFile), 'utf8')),
        trustedPublicKeys: loadTrustedPublicKeys(),
        testProfile
      });
      process.stdout.write(JSON.stringify(result, null, 2) + '\\n');
      process.exitCode = result.exitCode;
    } catch {
      process.stderr.write('approved_task_pipeline_failed\\n');
      process.exitCode = 1;
    }
  }
}
