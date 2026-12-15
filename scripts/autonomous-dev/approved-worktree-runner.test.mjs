import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyApprovedPatchInWorktree } from './approved-worktree-runner.mjs';
import { sha256OfPatch } from './validate-approval.mjs';

const now = Date.parse('2026-12-15T12:00:00.000Z');
const patch = `diff --git a/apps/api/src/ready.js b/apps/api/src/ready.js
index 1111111..2222222 100644
--- a/apps/api/src/ready.js
+++ b/apps/api/src/ready.js
@@ -1 +1 @@
-const ready = false;
+const ready = true;
`;
const digest = sha256OfPatch(patch);

function approvedRecord(overrides = {}) {
  return {
    schemaVersion: 1,
    decision: 'approved',
    reviewer: 'repository-owner',
    patchSha256: digest,
    approvedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    ...overrides
  };
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-approved-runner-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  return { root, repoDir: repo, worktreeDir: path.join(root, 'worktree') };
}

test('refuses missing approval before invoking Git', () => {
  const env = setup();
  let calls = 0;
  try {
    const result = applyApprovedPatchInWorktree({
      ...env, branch: 'agent/task-1', baseRef: 'main', diff: patch, now,
      runGit: () => { calls += 1; }
    });
    assert.equal(result.applied, false);
    assert.equal(result.stage, 'approval');
    assert.ok(result.reasons.includes('approval_not_granted'));
    assert.equal(calls, 0);
    assert.equal(result.safety.gitOperationsStarted, false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('refuses approval for a different patch digest before invoking Git', () => {
  const env = setup();
  let calls = 0;
  try {
    const result = applyApprovedPatchInWorktree({
      ...env, branch: 'agent/task-2', baseRef: 'main', diff: patch,
      approvalRecord: approvedRecord({ patchSha256: 'a'.repeat(64) }), now,
      runGit: () => { calls += 1; }
    });
    assert.equal(result.applied, false);
    assert.equal(result.stage, 'approval');
    assert.ok(result.reasons.includes('patch_digest_mismatch'));
    assert.equal(calls, 0);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('refuses expired approval before invoking Git', () => {
  const env = setup();
  let calls = 0;
  try {
    const result = applyApprovedPatchInWorktree({
      ...env, branch: 'agent/task-3', baseRef: 'main', diff: patch,
      approvalRecord: approvedRecord({ expiresAt: new Date(now - 1).toISOString() }), now,
      runGit: () => { calls += 1; }
    });
    assert.equal(result.applied, false);
    assert.equal(result.stage, 'approval');
    assert.ok(result.reasons.includes('approval_expired_or_invalid'));
    assert.equal(calls, 0);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('valid exact-patch approval gates the isolated worktree apply sequence', () => {
  const env = setup();
  const calls = [];
  try {
    const result = applyApprovedPatchInWorktree({
      ...env, branch: 'agent/task-4', baseRef: 'main', diff: patch,
      approvalRecord: approvedRecord(), now,
      runGit: (args, options = {}) => { calls.push({ args, input: options.input }); }
    });
    assert.equal(result.applied, true, JSON.stringify(result));
    assert.equal(result.stage, 'patch_applied');
    assert.equal(result.patchSha256, digest);
    assert.equal(calls.length, 3);
    assert.match(calls[0].args.join(' '), /worktree add -b agent\/task-4/);
    assert.match(calls[1].args.join(' '), /apply --check -/);
    assert.match(calls[2].args.join(' '), /apply -/);
    assert.equal(calls[1].input, patch);
    assert.equal(calls[2].input, patch);
    assert.equal(result.safety.committed, false);
    assert.equal(result.safety.pushed, false);
    assert.equal(result.safety.merged, false);
    assert.equal(result.safety.deployed, false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('rejects unsafe patches before approval or Git operations', () => {
  const env = setup();
  let calls = 0;
  try {
    const unsafe = patch.replaceAll('apps/api/src/ready.js', '../../outside.js');
    const result = applyApprovedPatchInWorktree({
      ...env, branch: 'agent/task-5', baseRef: 'main', diff: unsafe,
      approvalRecord: approvedRecord(), now,
      runGit: () => { calls += 1; }
    });
    assert.equal(result.applied, false);
    assert.equal(result.stage, 'validation');
    assert.equal(calls, 0);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});
