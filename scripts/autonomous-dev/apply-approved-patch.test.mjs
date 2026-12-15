import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256OfPatch } from './validate-approval.mjs';

const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'apply-approved-patch.mjs');
const patch = `diff --git a/apps/api/src/ready.js b/apps/api/src/ready.js
index 1111111..2222222 100644
--- a/apps/api/src/ready.js
+++ b/apps/api/src/ready.js
@@ -1 +1 @@
-const ready = false;
+const ready = true;
`;

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false });
  if (result.status !== 0) throw new Error('git_fixture_setup_failed');
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-approved-cli-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'apps', 'api', 'src'), { recursive: true });
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.name', 'BROKER test']);
  git(repo, ['config', 'user.email', 'broker-test@example.invalid']);
  fs.writeFileSync(path.join(repo, 'apps', 'api', 'src', 'ready.js'), 'const ready = false;\\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'initial fixture']);
  const patchFile = path.join(root, 'change.diff');
  const approvalFile = path.join(root, 'approval.json');
  fs.writeFileSync(patchFile, patch);
  const now = Date.now();
  fs.writeFileSync(approvalFile, JSON.stringify({
    schemaVersion: 1,
    decision: 'approved',
    reviewer: 'repository-owner',
    patchSha256: sha256OfPatch(patch),
    approvedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString()
  }));
  return { root, repo, patchFile, approvalFile, worktree: path.join(root, 'worktree') };
}

test('CLI applies an approved exact patch in a separate worktree', () => {
  const env = fixture();
  try {
    const result = spawnSync(process.execPath, [
      cliPath, env.repo, env.worktree, 'agent/cli-task', 'main', env.patchFile, env.approvalFile
    ], { encoding: 'utf8', shell: false });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.applied, true);
    assert.equal(fs.readFileSync(path.join(env.worktree, 'apps', 'api', 'src', 'ready.js'), 'utf8'), 'const ready = true;\\n');
    assert.equal(fs.readFileSync(path.join(env.repo, 'apps', 'api', 'src', 'ready.js'), 'utf8'), 'const ready = false;\\n');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('CLI refuses a rejected approval without creating a worktree', () => {
  const env = fixture();
  try {
    const record = JSON.parse(fs.readFileSync(env.approvalFile, 'utf8'));
    record.decision = 'rejected';
    fs.writeFileSync(env.approvalFile, JSON.stringify(record));
    const result = spawnSync(process.execPath, [
      cliPath, env.repo, env.worktree, 'agent/cli-rejected', 'main', env.patchFile, env.approvalFile
    ], { encoding: 'utf8', shell: false });
    assert.equal(result.status, 2);
    const report = JSON.parse(result.stdout);
    assert.equal(report.applied, false);
    assert.equal(report.stage, 'approval');
    assert.equal(fs.existsSync(env.worktree), false);
    assert.equal(gitBranchExists(env.repo, 'agent/cli-rejected'), false);
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

function gitBranchExists(repo, branch) {
  const result = spawnSync('git', ['branch', '--list', branch], { cwd: repo, encoding: 'utf8', shell: false });
  return result.status === 0 && result.stdout.trim().length > 0;
}
