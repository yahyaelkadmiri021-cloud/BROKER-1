import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMockProvider,
  createMultiModelRouter,
  createZeroCostMultiModelRouter
} from '../src/multi-model-router.js';

test('zero-cost router defaults to deterministic local mock provider', async () => {
  let externalCalls = 0;
  const router = createZeroCostMultiModelRouter();
  const result = await router.run({
    agent: { name: 'Planner' },
    task: { title: 'Plan network', description: 'Test input' }
  });
  assert.equal(result.provider, 'mock');
  assert.equal(result.model, 'broker-deterministic-mock-v1');
  assert.match(result.content, /no external model was called/);
  assert.deepEqual(router.listProviders().map((item) => item.id), ['mock']);
  assert.equal(externalCalls, 0);
});

test('router rejects unregistered providers without fallback', async () => {
  let calls = 0;
  const router = createZeroCostMultiModelRouter();
  await assert.rejects(
    router.run({ providerId: 'openai' }),
    (error) => error.code === 'provider_not_registered'
  );
  assert.equal(calls, 0);
});

test('zero budget rejects a provider with a positive estimated cost before calling it', async () => {
  let calls = 0;
  const paid = {
    id: 'paid-test',
    estimatedCostUsd: 0.01,
    async generate() { calls += 1; return { content: 'should not run' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), paid], maxCostUsd: 0 });
  await assert.rejects(
    router.run({ providerId: 'paid-test' }),
    (error) => error.code === 'provider_budget_exceeded'
  );
  assert.equal(calls, 0);
});

test('unknown provider cost is rejected before execution', async () => {
  let calls = 0;
  const unknownCost = {
    id: 'unknown-cost',
    async generate() { calls += 1; return { content: 'should not run' }; }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), unknownCost],
    maxCostUsd: 10
  });
  await assert.rejects(
    router.run({ providerId: 'unknown-cost' }),
    (error) => error.code === 'provider_cost_unknown'
  );
  assert.equal(calls, 0);
});

test('disabled provider cannot be called', async () => {
  let calls = 0;
  const disabled = {
    id: 'disabled',
    enabled: false,
    estimatedCostUsd: 0,
    async generate() { calls += 1; return { content: 'should not run' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), disabled] });
  await assert.rejects(
    router.run({ providerId: 'disabled' }),
    (error) => error.code === 'provider_disabled'
  );
  assert.equal(calls, 0);
});

test('provider response is normalized and whitespace is trimmed', async () => {
  const custom = {
    id: 'custom',
    displayName: 'Test adapter',
    capabilities: ['review'],
    estimatedCostUsd: 0,
    async generate() {
      return { content: '  reviewed  ', model: 'custom-model', usage: { outputTokens: 3 } };
    }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), custom] });
  assert.deepEqual(await router.run({ providerId: 'custom' }), {
    content: 'reviewed',
    model: 'custom-model',
    provider: 'custom',
    usage: { outputTokens: 3 }
  });
});

test('router rejects invalid provider result', async () => {
  const invalid = {
    id: 'invalid',
    estimatedCostUsd: 0,
    async generate() { return { content: '   ' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), invalid] });
  await assert.rejects(
    router.run({ providerId: 'invalid' }),
    (error) => error.code === 'provider_invalid_result'
  );
});

test('router validates provider ids, duplicates, defaults, and budget', () => {
  assert.throws(() => createMultiModelRouter({ providers: [], defaultProvider: 'mock' }), /at least one provider/);
  assert.throws(() => createMultiModelRouter({ providers: [createMockProvider(), createMockProvider()] }), /duplicate provider/);
  assert.throws(() => createMultiModelRouter({ providers: [createMockProvider()], defaultProvider: 'missing' }), /default provider/);
  assert.throws(() => createMultiModelRouter({ maxCostUsd: -1 }), /maxCostUsd/);
});

test('permanent failures open the circuit after the configured threshold and block further calls', async () => {
  let calls = 0;
  const failing = {
    id: 'flaky-permanent',
    estimatedCostUsd: 0,
    async generate() {
      calls += 1;
      const error = new Error('invalid result');
      error.code = 'provider_invalid_result';
      error.retryable = false;
      throw error;
    }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), failing],
    openAfterPermanentFailures: 2
  });
  await assert.rejects(router.run({ providerId: 'flaky-permanent' }));
  await assert.rejects(router.run({ providerId: 'flaky-permanent' }));
  const open = router.listProviders().find((item) => item.id === 'flaky-permanent');
  assert.equal(open.state, 'degraded');
  assert.equal(open.circuitOpen, true);
  assert.equal(open.consecutivePermanentFailures, 2);
  await assert.rejects(
    router.run({ providerId: 'flaky-permanent' }),
    (error) => error.code === 'provider_circuit_open'
  );
  assert.equal(calls, 2);
});

test('a successful probe closes an open circuit and records recovery', async () => {
  let calls = 0;
  const recovering = {
    id: 'recovering',
    estimatedCostUsd: 0,
    async generate() {
      calls += 1;
      if (calls <= 2) {
        const error = new Error('invalid result');
        error.code = 'provider_invalid_result';
        error.retryable = false;
        throw error;
      }
      return { content: 'recovered output', model: 'local-recovery-model' };
    }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), recovering],
    openAfterPermanentFailures: 2
  });
  await assert.rejects(router.run({ providerId: 'recovering' }));
  await assert.rejects(router.run({ providerId: 'recovering' }));
  assert.equal(router.listProviders().find((item) => item.id === 'recovering').circuitOpen, true);
  const result = await router.run({ providerId: 'recovering' }, { probe: true });
  assert.equal(result.provider, 'recovering');
  assert.equal(result.content, 'recovered output');
  const after = router.listProviders().find((item) => item.id === 'recovering');
  assert.equal(after.state, 'available');
  assert.equal(after.circuitOpen, false);
  assert.equal(after.consecutivePermanentFailures, 0);
  assert.equal(typeof after.recoveredAt, 'string');
});

test('transient failures degrade a provider but keep the circuit closed until success', async () => {
  let calls = 0;
  const intermittent = {
    id: 'intermittent',
    estimatedCostUsd: 0,
    async generate() {
      calls += 1;
      if (calls === 1) {
        const error = new Error('timed out');
        error.code = 'provider_timeout';
        error.retryable = true;
        throw error;
      }
      return { content: 'recovered after transient failure' };
    }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), intermittent] });
  await assert.rejects(router.run({ providerId: 'intermittent' }), (error) => error.code === 'provider_timeout');
  const degraded = router.listProviders().find((item) => item.id === 'intermittent');
  assert.equal(degraded.state, 'degraded');
  assert.equal(degraded.circuitOpen, false);
  assert.equal(degraded.consecutiveTransientFailures, 1);
  const result = await router.run({ providerId: 'intermittent' });
  assert.equal(result.content, 'recovered after transient failure');
  const available = router.listProviders().find((item) => item.id === 'intermittent');
  assert.equal(available.state, 'available');
  assert.equal(available.consecutiveFailures, 0);
});

test('preflight rejections do not record provider failure counters', async () => {
  const paid = {
    id: 'paid-guard',
    estimatedCostUsd: 0.01,
    async generate() { return { content: 'must not run' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), paid], maxCostUsd: 0 });
  await assert.rejects(router.run({ providerId: 'paid-guard' }), (error) => error.code === 'provider_budget_exceeded');
  await assert.rejects(router.run({ providerId: 'missing-provider' }), (error) => error.code === 'provider_not_registered');
  const listed = router.listProviders().find((item) => item.id === 'paid-guard');
  assert.equal(listed.state, 'configured');
  assert.equal(listed.consecutiveFailures, 0);
  assert.equal(listed.lastErrorCode, null);
});

test('provider listing metadata never exposes adapter credential fields', () => {
  const secretHolder = {
    id: 'secret-holder',
    estimatedCostUsd: 0,
    apiKey: 'sk-secret-adapter-value',
    headers: { authorization: 'Bearer sk-secret-adapter-value' },
    async generate() { return { content: 'ok' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), secretHolder] });
  const listed = router.listProviders().find((item) => item.id === 'secret-holder');
  const serialized = JSON.stringify(listed);
  assert.equal(serialized.includes('sk-secret-adapter-value'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(listed, 'apiKey'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(listed, 'headers'), false);
});
