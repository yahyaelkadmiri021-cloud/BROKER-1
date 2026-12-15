import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLearningStore } from '../dev-learning/learning.mjs';
import { buildTaskProposals } from './propose-tasks.mjs';

const report = findings => ({ schemaVersion: 1, mode: 'read-only', scannedAt: '2026-12-15T00:00:00.000Z', findings });
function fixture() { return fs.mkdtempSync(path.join(os.tmpdir(), 'broker-proposals-')); }

test('creates prioritized review-only proposals without including secret values', () => {
  const rootDir = fixture();
  try {
    const secret = 'ghp_' + 'A'.repeat(32);
    const result = buildTaskProposals(report([
      { rule: 'github_token', path: 'config/settings.js', value: secret },
      { rule: 'environment_file_present', path: 'apps/api/.env.production' }
    ]), { rootDir });
    assert.equal(result.proposalCount, 2);
    assert.equal(result.proposals[0].priority, 'critical');
    assert.equal(result.proposals[1].priority, 'high');
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(result.safety.automaticExecutionAllowed, false);
    assert.equal(result.proposals.every(item => item.requiresHumanReview && !item.mayExecuteAutomatically), true);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test('uses project-scoped learning to rank proposals within the same severity', () => {
  const rootDir = fixture();
  try {
    const store = createLearningStore({ rootDir });
    for (let i = 0; i < 3; i++) {
      store.recordOutcome({ project: 'broker-1', category: 'tests', outcome: 'failure', source: 'ci', lessonCode: 'tests_failed', testsPassed: false });
      store.recordOutcome({ project: 'broker-1', category: 'automation', outcome: 'success', source: 'review', lessonCode: 'task_completed', testsPassed: true });
      store.recordOutcome({ project: 'omega', category: 'tests', outcome: 'success', source: 'ci', lessonCode: 'tests_passed', testsPassed: true });
    }
    const result = buildTaskProposals(report([
      { rule: 'invalid_package_json', path: 'package.json' },
      { rule: 'file_skipped_size_limit', path: 'docs/large-guide.md' }
    ]), { rootDir, project: 'broker-1' });
    assert.equal(result.proposals[0].category, 'tests');
    assert.equal(result.proposals[0].learning.failures, 3);
    assert.equal(result.proposals[0].learning.confidence, 'usable');
    assert.equal(result.proposals[0].priorityScore, 64);
    assert.equal(result.proposals[1].learning.successes, 0);
    assert.equal(result.learningRecordCount, 6);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test('keeps critical proposals ahead of lower severity after negative learning', () => {
  const rootDir = fixture();
  try {
    const store = createLearningStore({ rootDir });
    for (let i = 0; i < 3; i++) store.recordOutcome({
      project: 'broker-1', category: 'security', outcome: 'failure',
      source: 'review', lessonCode: 'review_changes_requested', testsPassed: false
    });
    const result = buildTaskProposals(report([
      { rule: 'invalid_package_json', path: 'package.json' },
      { rule: 'github_token', path: 'src/config.js' }
    ]), { rootDir });
    assert.equal(result.proposals[0].priority, 'critical');
    assert.equal(result.proposals[0].learning.failures, 3);
    assert.equal(result.proposals[0].priorityScore, 94);
    assert.equal(result.proposals[1].priority, 'medium');
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test('deduplicates findings and returns deterministic identifiers and order', () => {
  const rootDir = fixture();
  try {
    const input = report([
      { rule: 'invalid_package_json', path: 'package.json' },
      { rule: 'invalid_package_json', path: 'package.json' }
    ]);
    const first = buildTaskProposals(input, { rootDir }), second = buildTaskProposals(input, { rootDir });
    assert.equal(first.proposalCount, 1);
    assert.equal(first.proposals[0].id, second.proposals[0].id);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test('ignores unknown rules and unsafe or malformed paths', () => {
  const rootDir = fixture();
  try {
    const result = buildTaskProposals(report([
      { rule: 'unknown_rule', path: 'src/a.js' },
      { rule: 'github_token', path: '../../outside.txt' },
      { rule: 'github_token', path: '/etc/passwd' },
      { rule: 'github_token', path: 'apps\\api\\secrets.js' },
      { rule: 'github_token', path: 'apps/api/../outside.js' }
    ]), { rootDir });
    assert.equal(result.proposalCount, 0);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test('rejects unsupported scanner report versions and modes', () => {
  const rootDir = fixture();
  try {
    assert.throws(() => buildTaskProposals({ schemaVersion: 2, mode: 'read-only', findings: [] }, { rootDir }), /schemaVersion 1/);
    assert.throws(() => buildTaskProposals({ schemaVersion: 1, mode: 'write', findings: [] }, { rootDir }), /schemaVersion 1/);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});
