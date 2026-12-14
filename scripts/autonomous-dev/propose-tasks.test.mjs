import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaskProposals } from './propose-tasks.mjs';

const report = findings => ({
  schemaVersion: 1,
  mode: 'read-only',
  scannedAt: '2026-12-14T00:00:00.000Z',
  findings
});

test('creates prioritized proposals without including secret values', () => {
  const secret = 'ghp_' + 'A'.repeat(32);
  const result = buildTaskProposals(report([
    { rule: 'github_token', path: 'config/settings.js', value: secret },
    { rule: 'environment_file_present', path: 'apps/api/.env.production' }
  ]));
  assert.equal(result.proposalCount, 2);
  assert.equal(result.proposals[0].priority, 'critical');
  assert.equal(result.proposals[1].priority, 'high');
  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal(result.safety.automaticExecutionAllowed, false);
});

test('deduplicates findings and returns deterministic identifiers and order', () => {
  const input = report([
    { rule: 'invalid_package_json', path: 'package.json' },
    { rule: 'invalid_package_json', path: 'package.json' }
  ]);
  const first = buildTaskProposals(input);
  const second = buildTaskProposals(input);
  assert.equal(first.proposalCount, 1);
  assert.equal(first.proposals[0].id, second.proposals[0].id);
});

test('ignores unknown rules and unsafe paths', () => {
  const result = buildTaskProposals(report([
    { rule: 'unknown_rule', path: 'src/a.js' },
    { rule: 'github_token', path: '../../outside.txt' },
    { rule: 'github_token', path: '/etc/passwd' }
  ]));
  assert.equal(result.proposalCount, 0);
});

test('rejects unsupported scanner report versions and modes', () => {
  assert.throws(() => buildTaskProposals({ schemaVersion: 2, mode: 'read-only', findings: [] }), /schemaVersion 1/);
  assert.throws(() => buildTaskProposals({ schemaVersion: 1, mode: 'write', findings: [] }), /schemaVersion 1/);
});
