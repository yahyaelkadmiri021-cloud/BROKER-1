import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { canonicalApprovalPayload } from './approval-payload.mjs';
import { sha256OfPatch } from './validate-approval.mjs';
import { runApprovedTaskPipeline } from './run-approved-task-pipeline.mjs';

const patch = [
  'diff --git a/apps/api/src/ready.js b/apps/api/src/ready.js',
  'index 1111111..2222222 100644',
  '--- a/apps/api/src/ready.js',
  '+++ b/apps/api/src/ready.js',
  '@@ -1 +1 @@',
  '-const ready = false;',
  '+const ready = true;',
  ''
].join('\n');

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  if (result.status !== 0) throw new Error('git_fixture_setup_failed');
  return result.stdout.trim();
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-approved-pipeline-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'apps', 'api', 'src'), { recursive: true });
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.name', 'BROKER test']);
  git(repo, ['config', 'user.email', 'broker-test@example.invalid']);
  fs.writeFileSync(path.join(repo, 'apps', 'api', 'src', 'ready.js'), 'const ready = false;\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'initial fixture']);

  const proposal = {
    id: 'a1b2c3d4e5f6',
    status: 'proposed',
    requiresHumanReview: true,
    mayExecuteAutomatically: false,
    evidence: { rule: 'invalid_package_json', path: 'apps/api/src/ready.js' }
  };
  const now = Date.now();
  const approvalRecord = {
    schemaVersion: 1,
    decision: 'approved',
    reviewer: 'repository-owner',
    patchSha256: sha256OfPatch(patch),
    approvedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    taskId: proposal.id,
    proposalRule: proposal.evidence.rule,
    proposalPath: proposal.evidence.path
  };
  const keys = crypto.generateKeyPairSync('ed25519');
  approvalRecord.signature = crypto.sign(null, canonicalApprovalPayload(approvalRecord), keys.privateKey).toString('base64');
  const approvalPublicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
  return { root, repo, worktree: path.join(root, 'worktree'), proposal, approvalRecord, approvalPublicKey, now };
}

function run(env, options = {}) {
  return runApprovedTaskPipeline({
    repoDir: env.repo,
    worktreeDir: env.worktree,
    branch: 'agent/task-approved',
    baseRef: 'main',
    diff: patch,
    proposal: env.proposal,
    approvalRecord: env.approvalRecord,
    approvalPublicKey: env.approvalPublicKey,
    now: env.now,
    ...options
  });
}

test('pipeline applies the approved proposal, installs safely, and runs an allowlisted test profile', () => {
  const env = fixture();
  try {
    let installedAt = null;
    let tested = null;
    const result = run(env, {
      install: (worktree) => {
        installedAt = worktree;
        assert.equal(fs.readFileSync(path.join(worktree, 'apps/api/src/ready.js'), 'utf8'), 'const ready = true;\n');
        return { status: 0 };
      },
      testRunner: (worktree, profile) => {
        tested = { worktree, profile };
        return { exitCode: 0, timedOut: false };
      }
    });

    assert.equal(result.success, true);
    assert.equal(result.stage, 'tests_passed');
    assert.equal(result.exitCode, 0);
    assert.equal(result.safety.patchApplied, true);
    assert.equal(result.safety.dependenciesInstalled, true);
    assert.equal(result.safety.testsExecuted, true);
    assert.equal(result.safety.committed, false);
    assert.equal(result.safety.pushed, false);
    assert.equal(result.safety.merged, false);
    assert.equal(result.safety.deployed, false);
    assert.equal(installedAt, env.worktree);
    assert.deepEqual(tested, { worktree: env.worktree, profile: 'all' });
    assert.equal(fs.readFileSync(path.join(env.repo, 'apps/api/src/ready.js'), 'utf8'), 'const ready = false;\n');
    assert.ok(git(env.worktree, ['status', '--short']).includes('apps/api/src/ready.js'));
    assert.equal(git(env.worktree, ['rev-list', '--count', 'HEAD']), '1');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline rejects an invalid test profile before any Git or install operation', () => {
  const env = fixture();
  try {
    let applied = false;
    let installed = false;
    const result = run(env, {
      testProfile: 'arbitrary-shell-command',
      applyPatch: () => { applied = true; return { applied: true }; },
      install: () => { installed = true; return { status: 0 }; }
    });
    assert.equal(result.stage, 'test_profile');
    assert.equal(result.exitCode, 2);
    assert.equal(applied, false);
    assert.equal(installed, false);
    assert.equal(fs.existsSync(env.worktree), false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline rejects a mismatched task approval before worktree creation', () => {
  const env = fixture();
  try {
    env.approvalRecord.taskId = 'f6e5d4c3b2a1';
    let applied = false;
    const result = run(env, { applyPatch: () => { applied = true; return { applied: true }; } });
    assert.equal(result.stage, 'task_approval');
    assert.ok(result.reasons.includes('task_id_mismatch'));
    assert.equal(applied, false);
    assert.equal(fs.existsSync(env.worktree), false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('dependency installation failure prevents tests and preserves the uncommitted worktree', () => {
  const env = fixture();
  try {
    let tested = false;
    const result = run(env, {
      install: () => ({ status: 1 }),
      testRunner: () => { tested = true; return { exitCode: 0 }; }
    });
    assert.equal(result.success, false);
    assert.equal(result.stage, 'dependency_install');
    assert.equal(result.safety.patchApplied, true);
    assert.equal(result.safety.dependenciesInstalled, false);
    assert.equal(result.safety.testsExecuted, false);
    assert.equal(tested, false);
    assert.equal(fs.readFileSync(path.join(env.worktree, 'apps/api/src/ready.js'), 'utf8'), 'const ready = true;\n');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('failed or timed-out tests leave the patch uncommitted for review', () => {
  const env = fixture();
  try {
    const result = run(env, {
      install: () => ({ status: 0 }),
      testRunner: () => ({ exitCode: 1, timedOut: true })
    });
    assert.equal(result.success, false);
    assert.equal(result.stage, 'tests_failed');
    assert.equal(result.timedOut, true);
    assert.equal(result.safety.testsExecuted, true);
    assert.equal(result.safety.committed, false);
    assert.equal(git(env.worktree, ['rev-list', '--count', 'HEAD']), '1');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline rejects an unsigned or tampered approval before creating a worktree', () => {
  const env = fixture();
  try {
    env.approvalRecord.reviewer = 'attacker-controlled-label';
    let applied = false;
    const result = run(env, { applyPatch: () => { applied = true; return { applied: true }; } });
    assert.equal(result.stage, 'task_approval');
    assert.ok(result.reasons.includes('approval_signature_invalid'));
    assert.equal(applied, false);
    assert.equal(fs.existsSync(env.worktree), false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline rejects a missing trusted public key before creating a worktree', () => {
  const env = fixture();
  try {
    let applied = false;
    const result = run(env, { approvalPublicKey: undefined, applyPatch: () => { applied = true; return { applied: true }; } });
    assert.equal(result.stage, 'task_approval');
    assert.ok(result.reasons.includes('trusted_approval_public_key_missing'));
    assert.equal(applied, false);
    assert.equal(fs.existsSync(env.worktree), false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline reports thrown test-runner timeouts explicitly and keeps changes uncommitted', () => {
  const env = fixture();
  try {
    const timeout = new Error('process timed out');
    timeout.code = 'ETIMEDOUT';
    const result = run(env, {
      install: () => ({ status: 0 }),
      testRunner: () => { throw timeout; }
    });
    assert.equal(result.success, false);
    assert.equal(result.stage, 'tests');
    assert.deepEqual(result.reasons, ['tests_timed_out']);
    assert.equal(result.timedOut, true);
    assert.equal(result.safety.dependenciesInstalled, true);
    assert.equal(result.safety.committed, false);
    assert.equal(git(env.worktree, ['rev-list', '--count', 'HEAD']), '1');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline reports thrown dependency-install timeouts without running tests', () => {
  const env = fixture();
  try {
    let tested = false;
    const timeout = new Error('install timed out');
    timeout.code = 'ETIMEDOUT';
    const result = run(env, {
      install: () => { throw timeout; },
      testRunner: () => { tested = true; return { exitCode: 0 }; }
    });
    assert.equal(result.success, false);
    assert.equal(result.stage, 'dependency_install');
    assert.deepEqual(result.reasons, ['dependency_install_timed_out']);
    assert.equal(result.safety.patchApplied, true);
    assert.equal(result.safety.dependenciesInstalled, false);
    assert.equal(result.safety.testsExecuted, false);
    assert.equal(tested, false);
    assert.equal(result.safety.committed, false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline reports unexpected test-runner exceptions without claiming tests passed', () => {
  const env = fixture();
  try {
    const result = run(env, {
      install: () => ({ status: 0 }),
      testRunner: () => { throw new Error('unexpected runner failure'); }
    });
    assert.equal(result.success, false);
    assert.equal(result.stage, 'tests');
    assert.deepEqual(result.reasons, ['test_runner_failed']);
    assert.equal(result.safety.dependenciesInstalled, true);
    assert.equal(result.safety.testsExecuted, false);
    assert.equal(result.safety.committed, false);
    assert.equal(result.safety.pushed, false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});
