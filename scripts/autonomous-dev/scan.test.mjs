import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanRepository } from './scan.mjs';

function fixture() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'broker-scan-'));
}

test('scans packages and reports read-only safety guarantees', () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, 'apps', 'api'), { recursive: true });
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'root', workspaces: ['apps/*'], scripts: { test: 'node --test' } }));
    fs.writeFileSync(path.join(root, 'apps', 'api', 'package.json'), JSON.stringify({ name: '@broker/api', scripts: { test: 'node --test' } }));
    const report = scanRepository(root);
    assert.equal(report.status, 'scanned');
    assert.equal(report.packageCount, 2);
    assert.equal(report.safety.wroteFiles, false);
    assert.equal(report.safety.executedProjectCode, false);
    assert.equal(report.safety.secretValuesIncluded, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('detects a credential-shaped value without returning its contents', () => {
  const root = fixture();
  try {
    const fakeToken = 'ghp_' + 'A'.repeat(32);
    fs.writeFileSync(path.join(root, 'config.js'), `export const token = "${fakeToken}";`);
    const report = scanRepository(root);
    assert.equal(report.status, 'review_required');
    assert.deepEqual(report.findings, [{ rule: 'github_token', path: 'config.js' }]);
    assert.equal(JSON.stringify(report).includes(fakeToken), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('does not follow symlinks or scan dependency directories', () => {
  const root = fixture();
  const outside = fixture();
  try {
    fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', 'ignored.js'), 'ignored');
    fs.writeFileSync(path.join(outside, 'outside.js'), 'outside');
    fs.symlinkSync(outside, path.join(root, 'linked'), 'dir');
    const report = scanRepository(root);
    assert.equal(report.fileCount, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('fails closed when the file-count safety limit is exceeded', () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b');
    assert.throws(() => scanRepository(root, { maxFiles: 1 }), /safety limit/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('flags nested environment files but permits the example template', () => {
  const root = fixture();
  try {
    fs.mkdirSync(path.join(root, 'apps', 'api'), { recursive: true });
    fs.writeFileSync(path.join(root, '.env.example'), 'SAFE_PLACEHOLDER=value');
    fs.writeFileSync(path.join(root, 'apps', 'api', '.env.production'), 'PRIVATE_VALUE=not-read');
    const report = scanRepository(root);
    assert.equal(report.status, 'review_required');
    assert.deepEqual(report.findings, [{ rule: 'environment_file_present', path: 'apps/api/.env.production' }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
