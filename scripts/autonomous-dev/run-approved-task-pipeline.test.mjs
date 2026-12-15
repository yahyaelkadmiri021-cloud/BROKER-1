import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { approvalSigningPayload } from './verify-signed-approval.mjs';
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
].join('\\n');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
const trustedPublicKeys = { 'owner-key-1': publicPem };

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
  fs.writeFileSync(path.join(repo, 'apps', 'api', 'src', 'ready.js'), 'const ready = false;\\n');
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
    proposalPath: proposal.evidence.path,
    keyId: 'owner-key-1'
  };
  approvalRecord.signature = sign(null, approvalSigningPayload(approvalRecord), privateKey).toString('base64');
  return { root, repo, worktree: path.join(root, 'worktree'), proposal, approvalRecord, now };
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
    trustedPublicKeys,
    now: env.now,
    ...options
  });
}

test('pipeline applies signed approved proposal, installs safely, and runs allowlisted tests', () => {
  const env = fixture();
  try {
    let installedAt = null;
    let tested = null;
    const result = run(env, {
      install: (worktree) => {
        installedAt = worktree;
        assert.equal(fs.readFileSync(path.join(worktree, 'apps/api/src/ready.js'), 'utf8'), 'const ready = true;\\n');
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
    assert.equal(result.safety.approvalCryptographicallyAuthenticated, true);
    assert.equal(result.safety.patchApplied, true);
    assert.equal(result.safety.dependenciesInstalled, true);
    assert.equal(result.safety.testsExecuted, true);
    assert.equal(result.safety.committed, false);
    assert.equal(result.safety.pushed, false);
    assert.equal(result.safety.merged, false);
    assert.equal(result.safety.deployed, false);
    assert.equal(installedAt, env.worktree);
    assert.deepEqual(tested, { worktree: env.worktree, profile: 'all' });
    assert.equal(fs.readFileSync(path.join(env.repo, 'apps/api/src/ready.js'), 'utf8'), 'const ready = false;\\n');
    assert.ok(git(env.worktree, ['status', '--short']).includes('apps/api/src/ready.js'));
    assert.equal(git(env.worktree, ['rev-list', '--count', 'HEAD']), '1');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline fails closed when trusted public keys are missing', () => {
  const env = fixture();
  try {
    let applied = false;
    const result = run(env, {
      trustedPublicKeys: null,
      applyPatch: () => { applied = true; return { applied: true }; }
    });
    assert.equal(result.success, false);
    assert.equal(result.stage, 'signed_approval');
    assert.ok(result.reasons.includes('trusted_public_keys_required'));
    assert.equal(applied, false);
    assert.equal(fs.existsSync(env.worktree), false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline rejects a tampered signature before creating a worktree', () => {
  const env = fixture();
  try {
    env.approvalRecord.proposalPath = 'apps/api/src/other.js';
    let applied = false;
    const result = run(env, { applyPatch: () => { applied = true; return { applied: true }; } });
    assert.equal(result.success, false);
    assert.equal(result.stage, 'signed_approval');
    assert.ok(result.reasons.includes('signature_verification_failed'));
    assert.equal(applied, false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('pipeline rejects an unknown signing key before creating a worktree', () => {
  const env = fixture();
  try {
    env.approvalRecord.keyId = 'unknown-key';
    let applied = false;
    const result = run(env, { applyPatch: () => { applied = true; return { applied: true }; } });
    assert.equal(result.stage, 'signed_approval');
    assert.ok(result.reasons.includes('untrusted_key_id'));
    assert.equal(applied, false);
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
    assert.equal(fs.readFileSync(path.join(env.worktree, 'apps/api/src/ready.js'), 'utf8'), 'const ready = true;\\n');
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
