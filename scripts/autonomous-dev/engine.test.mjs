import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDevelopmentCycle } from './engine.mjs';

function fixture() { return fs.mkdtempSync(path.join(os.tmpdir(), 'broker-engine-')); }

test('runs a bounded cycle and reports a healthy repository without writing source files', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { test: 'node --test' } }));
    const report = runDevelopmentCycle(root);
    assert.equal(report.status, 'healthy_no_safe_task');
    assert.equal(report.execution.mode, 'observe-and-propose');
    assert.equal(report.execution.sourceFilesChanged, false);
    assert.equal(report.execution.projectCommandsExecuted, false);
    assert.equal(fs.readdirSync(root).length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('blocks automated changes when the scanner detects a credential-shaped value', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'settings.js'), 'const token = "ghp_' + 'A'.repeat(32) + '";');
    const report = runDevelopmentCycle(root);
    assert.equal(report.status, 'blocked_for_security_review');
    assert.equal(report.summary.findings, 1);
    assert.equal(report.execution.sourceFilesChanged, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('proposes known remediation work without exposing secret values', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{ invalid json');
    const report = runDevelopmentCycle(root);
    assert.equal(report.status, 'tasks_proposed');
    assert.equal(report.summary.proposals, 1);
    assert.equal(report.proposals.proposals[0].evidence.path, 'package.json');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
