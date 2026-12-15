import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createLearningStore, verifyLearningMemory, recommendPriorities
} from './learning.mjs';

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'broker-learning-'));
}
const success = (overrides = {}) => ({
  project: 'broker-1', category: 'tests', outcome: 'success',
  source: 'ci', lessonCode: 'tests_passed', testsPassed: true, ...overrides
});

test('persists structured learning observations and verifies the hash chain', () => {
  const root = tempRoot();
  try {
    const store = createLearningStore({ rootDir: root, now: () => new Date('2026-12-15T10:00:00.000Z') });
    assert.equal(store.recordOutcome(success()).recordCount, 1);
    store.recordOutcome(success({ outcome: 'failure', testsPassed: false, lessonCode: 'tests_failed' }));
    const memory = store.readMemory();
    assert.equal(memory.records.length, 2);
    assert.equal(memory.records[1].previousHash, memory.records[0].hash);
    assert.equal(verifyLearningMemory(fs.readFileSync(store.memoryPath, 'utf8')).records.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rejects arbitrary text fields, invalid enums, and inconsistent outcomes', () => {
  const root = tempRoot();
  try {
    const store = createLearningStore({ rootDir: root });
    assert.throws(() => store.recordOutcome(success({ lesson: 'put a secret here' })), /invalid_observation|invalid/);
    assert.throws(() => store.recordOutcome(success({ category: 'unknown' })), /invalid_category/);
    assert.throws(() => store.recordOutcome(success({ outcome: 'success', testsPassed: false })), /success_requires_passing_tests/);
    assert.equal(fs.existsSync(store.memoryPath), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('detects tampering and broken hash chains', () => {
  const root = tempRoot();
  try {
    const store = createLearningStore({ rootDir: root });
    store.recordOutcome(success());
    const original = fs.readFileSync(store.memoryPath, 'utf8');
    const tampered = original.replace('tests_passed', 'ci_failed');
    assert.throws(() => verifyLearningMemory(tampered), /hash_mismatch/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('learned adjustments remain neutral until three completed observations', () => {
  const lowEvidence = recommendPriorities([{ category: 'tests', basePriority: 60 }], [
    { category: 'tests', outcome: 'success' }
  ]);
  assert.equal(lowEvidence[0].recommendedPriority, 60);
  assert.equal(lowEvidence[0].confidence, 'low');
});

test('adjusts category priorities from repeated outcomes and never exceeds bounds', () => {
  const records = [
    { category: 'tests', outcome: 'success' },
    { category: 'tests', outcome: 'success' },
    { category: 'tests', outcome: 'success' },
    { category: 'security', outcome: 'failure' },
    { category: 'security', outcome: 'failure' },
    { category: 'security', outcome: 'failure' }
  ];
  const result = recommendPriorities([
    { category: 'tests', basePriority: 95 },
    { category: 'security', basePriority: 5 }
  ], records);
  const tests = result.find(item => item.category === 'tests');
  const security = result.find(item => item.category === 'security');
  assert.equal(tests.recommendedPriority, 100);
  assert.equal(security.recommendedPriority, 0);
  assert.equal(tests.confidence, 'usable');
});

import { runLearningCli } from './cli.mjs';

test('CLI records structured outcomes and emits bounded recommendations', () => {
  const root = tempRoot();
  try {
    const recorded = runLearningCli([
      'record', 'broker-1', 'tests', 'success', 'tests_passed', 'ci', 'true'
    ], root);
    assert.equal(recorded.recorded, true);
    const report = runLearningCli(['recommend', 'broker-1'], root);
    assert.equal(report.recordCount, 1);
    assert.equal(report.recommendations.find(item => item.category === 'tests').confidence, 'low');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI rejects arbitrary free-form or malformed commands', () => {
  const root = tempRoot();
  try {
    assert.throws(() => runLearningCli(['record', 'broker-1', 'tests', 'success', 'tests_passed', 'ci', 'true', 'secret'], root));
    assert.throws(() => runLearningCli(['record', 'broker-1', 'tests', 'success', 'tests_passed', 'ci', 'maybe'], root));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('keeps learned outcomes isolated between projects', () => {
  const records = [
    { project: 'broker-1', category: 'tests', outcome: 'success' },
    { project: 'broker-1', category: 'tests', outcome: 'success' },
    { project: 'broker-1', category: 'tests', outcome: 'success' },
    { project: 'omega', category: 'tests', outcome: 'failure' },
    { project: 'omega', category: 'tests', outcome: 'failure' },
    { project: 'omega', category: 'tests', outcome: 'failure' }
  ];
  const broker = recommendPriorities([{ category: 'tests', basePriority: 50 }], records, { project: 'broker-1' });
  const omega = recommendPriorities([{ category: 'tests', basePriority: 50 }], records, { project: 'omega' });
  assert.equal(broker[0].recommendedPriority, 60);
  assert.equal(omega[0].recommendedPriority, 40);
});
