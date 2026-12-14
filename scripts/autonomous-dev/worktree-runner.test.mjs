import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPatchInWorktree } from './worktree-runner.mjs';

const patch = `diff --git a/apps/api/src/ready.js b/apps/api/src/ready.js
index 1111111..2222222 100644
--- a/apps/api/src/ready.js
+++ b/apps/api/src/ready.js
@@ -1 +1 @@
-const ready = false;
+const ready = true;
`;

test('creates a separate worktree and checks patch before applying it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-runner-'));
  const repo = path.join(root, 'repo');
  const worktree = path.join(root, 'worktree');
  fs.mkdirSync(repo);
  const calls = [];
  const result = applyPatchInWorktree({
    repoDir: repo, worktreeDir: worktree, branch: 'agent/task-1',
    baseRef: 'main', diff: patch,
    runGit: (args, options = {}) => { calls.push({ args, input: options.input }); }
  });
  assert.equal(result.applied, true);
  assert.equal(calls.length, 3);
  assert.match(calls[0].args.join(' '), /worktree add -b agent\/task-1/);
  assert.match(calls[1].args.join(' '), /apply --check -/);
  assert.match(calls[2].args.join(' '), /apply -/);
  assert.equal(result.safety.committed, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('rejects an unsafe patch before invoking git', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-runner-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  let calls = 0;
  const result = applyPatchInWorktree({
    repoDir: repo, worktreeDir: path.join(root, 'worktree'),
    branch: 'agent/task-2', baseRef: 'main',
    diff: patch.replaceAll('apps/api/src/ready.js', '../../escape.js'),
    runGit: () => { calls += 1; }
  });
  assert.equal(result.applied, false);
  assert.equal(result.stage, 'validation');
  assert.equal(calls, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('refuses a worktree path inside the source repository', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-runner-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  let calls = 0;
  const result = applyPatchInWorktree({
    repoDir: repo, worktreeDir: path.join(repo, 'nested-worktree'),
    branch: 'agent/task-3', baseRef: 'main', diff: patch,
    runGit: () => { calls += 1; }
  });
  assert.equal(result.applied, false);
  assert.ok(result.reasons.includes('worktree_must_be_outside_repository'));
  assert.equal(calls, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('refuses an existing worktree destination and invalid branch values', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-runner-'));
  const repo = path.join(root, 'repo');
  const worktree = path.join(root, 'exists');
  fs.mkdirSync(repo);
  fs.mkdirSync(worktree);
  let calls = 0;
  const existing = applyPatchInWorktree({
    repoDir: repo, worktreeDir: worktree, branch: 'agent/task-4',
    baseRef: 'main', diff: patch, runGit: () => { calls += 1; }
  });
  assert.ok(existing.reasons.includes('worktree_path_already_exists'));
  const invalid = applyPatchInWorktree({
    repoDir: repo, worktreeDir: path.join(root, 'other'), branch: '--delete',
    baseRef: 'main', diff: patch, runGit: () => { calls += 1; }
  });
  assert.ok(invalid.reasons.includes('invalid_branch_or_base_ref'));
  assert.equal(calls, 0);
  fs.rmSync(root, { recursive: true, force: true });
});
