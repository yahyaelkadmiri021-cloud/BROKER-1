import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTaskProposals } from './propose-tasks.mjs';

const report = findings => ({ schemaVersion: 1, mode: 'read-only', scannedAt: '2026-12-15T00:00:00.000Z', findings });

test('creates prioritized review-only proposals without including secret values', () => {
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
  assert.equal(result.proposals.every(item => item.requiresHumanReview && !item.mayExecuteAutomatically), true);
});

test('deduplicates findings and returns deterministic identifiers and order', () => {
  const input = report([
    { rule: 'invalid_package_json', path: 'package.json' },
    { rule: 'invalid_package_json', path: 'package.json' }
  ]);
  const first = buildTaskProposals(input), second = buildTaskProposals(input);
  assert.equal(first.proposalCount, 1);
  assert.equal(first.proposals[0].id, second.proposals[0].id);
});

test('ignores unknown rules and unsafe or malformed paths', () => {
  const result = buildTaskProposals(report([
    { rule: 'unknown_rule', path: 'src/a.js' },
    { rule: 'github_token', path: '../../outside.txt' },
    { rule: 'github_token', path: '/etc/passwd' },
    { rule: 'github_token', path: 'apps\\api\\secrets.js' },
    { rule: 'github_token', path: 'apps/api/../outside.js' }
  ]));
  assert.equal(result.proposalCount, 0);
});

test('rejects inherited object property names as unknown rules', () => {
  const result = buildTaskProposals(report([
    { rule: 'constructor', path: 'src/a.js' },
    { rule: 'toString', path: 'src/b.js' },
    { rule: '__proto__', path: 'src/c.js' },
    { rule: 'hasOwnProperty', path: 'src/d.js' }
  ]));
  assert.equal(result.proposalCount, 0);
  assert.deepEqual(result.proposals, []);
});

test('rejects unsupported scanner report versions and modes', () => {
  assert.throws(() => buildTaskProposals({ schemaVersion: 2, mode: 'read-only', findings: [] }), /schemaVersion 1/);
  assert.throws(() => buildTaskProposals({ schemaVersion: 1, mode: 'write', findings: [] }), /schemaVersion 1/);
});
