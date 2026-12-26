import test from 'node:test';
import assert from 'node:assert/strict';
import { runAllowedTests } from './run-tests.mjs';
test('runs only the predefined all-tests profile without a shell', () => {
  let call;
  const result = runAllowedTests('/tmp/broker-fixture', 'all', { spawnSync: (...args) => { call = args; return { status: 0, signal: null }; }});
  assert.equal(call[0], 'npm'); assert.deepEqual(call[1], ['test']); assert.equal(call[2].cwd, '/tmp/broker-fixture'); assert.equal(call[2].shell, false); assert.equal(result.exitCode, 0);
});
test('supports API and core workspace profiles', () => {
  const calls = [];
  for (const profile of ['api', 'core']) runAllowedTests('/repo', profile, { spawnSync: (command, args) => { calls.push({ command, args }); return { status: 0, signal: null }; }});
  assert.deepEqual(calls, [{ command: 'npm', args: ['--workspace', '@broker/api', 'test'] }, { command: 'npm', args: ['--workspace', '@broker/core', 'test'] }]);
});
test('rejects arbitrary scripts before spawning', () => {
  let called = false;
  assert.throws(() => runAllowedTests('/repo', 'install', { spawnSync: () => { called = true; return { status: 0 }; }}), /Unknown test profile/); assert.equal(called, false);
});
test('clamps execution timeout', () => {
  let options;
  runAllowedTests('/repo', 'all', { timeoutMs: 999999999, spawnSync: (_command, _args, value) => { options = value; return { status: 0, signal: null }; }});
  assert.equal(options.timeout, 900000); assert.equal(options.shell, false);
});
test('returns a structured timeout result when spawnSync reports ETIMEDOUT', () => {
  const result = runAllowedTests('/repo', 'all', { spawnSync: () => ({ status: null, signal: 'SIGTERM', error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }) });
  assert.deepEqual(result, { profile: 'all', command: 'npm', args: ['test'], exitCode: 124, timedOut: true, shell: false });
});
test('still throws non-timeout process launch errors', () => {
  const error = Object.assign(new Error('not found'), { code: 'ENOENT' });
  assert.throws(() => runAllowedTests('/repo', 'all', { spawnSync: () => ({ error }) }), /not found/);
});
