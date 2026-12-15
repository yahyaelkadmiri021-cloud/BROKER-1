import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256OfPatch } from './validate-approval.mjs';

const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'apply-approved-task-patch.mjs');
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
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-approved-task-cli-'));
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
  const approval = {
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
  const patchFile = path.join(root, 'change.diff');
  const proposalFile = path.join(root, 'proposal.json');
  const approvalFile = path.join(root, 'approval.json');
  fs.writeFileSync(patchFile, patch);
  fs.writeFileSync(proposalFile, JSON.stringify(proposal));
  fs.writeFileSync(approvalFile, JSON.stringify(approval));
  return { root, repo, patchFile, proposalFile, approvalFile, worktree: path.join(root, 'worktree') };
}

function run(env, branch) {
  return spawnSync(process.execPath, [
    cliPath, env.repo, env.worktree, branch, 'main',
    env.patchFile, env.proposalFile, env.approvalFile
  ], { encoding: 'utf8', shell: false });
}

test('CLI applies a patch only when approval matches proposal identity and patch digest', () => {
  const env = fixture();
  try {
    const result = run(env, 'agent/task-approved');
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.applied, true);
    assert.equal(report.taskApproval.valid, true);
    assert.equal(fs.readFileSync(path.join(env.worktree, 'apps', 'api', 'src', 'ready.js'), 'utf8'), 'const ready = true;\n');
    assert.equal(fs.readFileSync(path.join(env.repo, 'apps', 'api', 'src', 'ready.js'), 'utf8'), 'const ready = false;\n');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test('CLI rejects a task-ID mismatch before creating a worktree or branch', () => {
  const env = fixture();
  try {
    const approval = JSON.parse(fs.readFileSync(env.approvalFile, 'utf8'));
    approval.taskId = 'f6e5d4c3b2a1';
    fs.writeFileSync(env.approvalFile, JSON.stringify(approval));
    const result = run(env, 'agent/task-rejected');
    assert.equal(result.status, 2);
    const report = JSON.parse(result.stdout);
    assert.equal(report.applied, false);
    assert.equal(report.stage, 'task_approval');
    assert.ok(report.reasons.includes('task_id_mismatch'));
    assert.equal(fs.existsSync(env.worktree), false);
    const branch = spawnSync('git', ['branch', '--list', 'agent/task-rejected'], {
      cwd: env.repo, encoding: 'utf8', shell: false
    });
    assert.equal(branch.stdout.trim(), '');
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});
