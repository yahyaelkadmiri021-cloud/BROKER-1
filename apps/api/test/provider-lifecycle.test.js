import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_LIFECYCLE_STATES,
  classifyExecutionFailure,
  createProviderState,
  recordExecutionFailure,
  recordExecutionSuccess,
  getRunBlock,
  describeProviderState,
  ALLOWED_TRANSITIONS
} from '../src/provider-lifecycle.js';

function failure(code, extras = {}) {
  return Object.assign(new Error(code), { code, ...extras });
}

test('classifies timeouts, rate limits, network errors, and 5xx as transient', () => {
  const transient = [
    failure('provider_timeout'),
    failure('provider_network_error'),
    failure('provider_rate_limited'),
    failure('provider_http_408'),
    failure('provider_http_429'),
    failure('provider_http_500'),
    failure('provider_http_503'),
    failure('provider_http_504'),
    failure('provider_execution_failed', { retryable: true })
  ];
  for (const error of transient) {
    assert.equal(classifyExecutionFailure(error).failureType, 'transient', error.code);
  }
});

test('classifies 4xx, invalid results, invalid JSON, and missing configuration as permanent', () => {
  const permanent = [
    failure('provider_invalid_result'),
    failure('provider_invalid_json'),
    failure('provider_empty_completion'),
    failure('provider_http_400'),
    failure('provider_http_401'),
    failure('provider_http_404'),
    failure('model_api_key_missing'),
    failure('model_name_missing'),
    failure('provider_execution_failed', { retryable: false })
  ];
  for (const error of permanent) {
    assert.equal(classifyExecutionFailure(error).failureType, 'permanent', error.code);
  }
});

test('a new enabled provider starts configured and a disabled provider starts disabled', () => {
  const enabled = createProviderState({ enabled: true });
  assert.equal(enabled.state, PROVIDER_LIFECYCLE_STATES.CONFIGURED);
  assert.equal(enabled.reason, null);
  const disabled = createProviderState({ enabled: false });
  assert.equal(disabled.state, PROVIDER_LIFECYCLE_STATES.DISABLED);
  assert.equal(disabled.reason, 'operator_disabled');
});

test('permanent failures open the circuit only after the configured threshold', () => {
  const state = createProviderState({ enabled: true, openAfterPermanentFailures: 3 });
  const permanent = { code: 'provider_invalid_result', failureType: 'permanent', retryable: false };
  recordExecutionFailure(state, permanent, '2026-12-25T10:00:01.000Z');
  recordExecutionFailure(state, permanent, '2026-12-25T10:00:02.000Z');
  assert.equal(state.circuitOpen, false);
  assert.equal(state.state, 'degraded');
  assert.equal(state.consecutivePermanentFailures, 2);
  recordExecutionFailure(state, permanent, '2026-12-25T10:00:03.000Z');
  assert.equal(state.circuitOpen, true);
  assert.equal(state.reason, 'circuit_open');
  assert.equal(state.openedAt, '2026-12-25T10:00:03.000Z');
  assert.deepEqual(getRunBlock(state), { allowed: false, code: 'provider_circuit_open', reason: 'circuit_open' });
});

test('transient failures degrade the provider without opening the circuit', () => {
  const state = createProviderState({ enabled: true, openAfterPermanentFailures: 3 });
  const transient = { code: 'provider_timeout', failureType: 'transient', retryable: true };
  for (const at of ['2026-12-25T10:00:01.000Z', '2026-12-25T10:00:02.000Z']) {
    recordExecutionFailure(state, transient, at);
  }
  assert.equal(state.state, 'degraded');
  assert.equal(state.circuitOpen, false);
  assert.equal(state.consecutiveTransientFailures, 2);
  assert.equal(state.consecutivePermanentFailures, 0);
  assert.deepEqual(getRunBlock(state), { allowed: true });
});

test('a successful execution closes an open circuit, resets counters, and records recovery', () => {
  const state = createProviderState({ enabled: true, openAfterPermanentFailures: 1 });
  recordExecutionFailure(
    state,
    { code: 'provider_invalid_result', failureType: 'permanent', retryable: false },
    '2026-12-25T10:00:01.000Z'
  );
  assert.equal(state.circuitOpen, true);
  recordExecutionSuccess(state, '2026-12-25T10:00:05.000Z');
  assert.equal(state.state, PROVIDER_LIFECYCLE_STATES.AVAILABLE);
  assert.equal(state.circuitOpen, false);
  assert.equal(state.reason, null);
  assert.equal(state.consecutiveFailures, 0);
  assert.equal(state.consecutivePermanentFailures, 0);
  assert.equal(state.openedAt, null);
  assert.equal(state.recoveredAt, '2026-12-25T10:00:05.000Z');
  assert.deepEqual(getRunBlock(state), { allowed: true });
});

test('a disabled provider rejects runs and ignores recorded outcomes', () => {
  const state = createProviderState({ enabled: false });
  assert.deepEqual(getRunBlock(state, { enabled: false }), {
    allowed: false,
    code: 'provider_disabled',
    reason: 'operator_disabled'
  });
  recordExecutionFailure(
    state,
    { code: 'provider_timeout', failureType: 'transient', retryable: true },
    '2026-12-25T10:00:01.000Z'
  );
  recordExecutionSuccess(state, '2026-12-25T10:00:02.000Z');
  assert.equal(state.state, PROVIDER_LIFECYCLE_STATES.DISABLED);
  assert.equal(state.consecutiveFailures, 0);
});

test('zero threshold disables automatic circuit opening', () => {
  const state = createProviderState({ enabled: true, openAfterPermanentFailures: 0 });
  recordExecutionFailure(
    state,
    { code: 'provider_invalid_result', failureType: 'permanent', retryable: false },
    '2026-12-25T10:00:01.000Z'
  );
  recordExecutionFailure(
    state,
    { code: 'provider_invalid_result', failureType: 'permanent', retryable: false },
    '2026-12-25T10:00:02.000Z'
  );
  assert.equal(state.circuitOpen, false);
  assert.deepEqual(getRunBlock(state), { allowed: true });
});

test('the transition table keeps disabled terminal and permits recovery from degraded', () => {
  assert.equal(ALLOWED_TRANSITIONS.disabled.success, undefined);
  assert.equal(ALLOWED_TRANSITIONS.disabled.failure, undefined);
  assert.equal(ALLOWED_TRANSITIONS.degraded.success, PROVIDER_LIFECYCLE_STATES.AVAILABLE);
  assert.equal(ALLOWED_TRANSITIONS.degraded.failure, PROVIDER_LIFECYCLE_STATES.DEGRADED);
});

test('the public state snapshot never includes credential fields', () => {
  const state = createProviderState({ enabled: true });
  state.apiKey = 'sk-secret-value';
  state.authorization = 'Bearer sk-secret-value';
  const snapshot = describeProviderState(state);
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes('sk-secret-value'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot, 'apiKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(snapshot, 'authorization'), false);
});
