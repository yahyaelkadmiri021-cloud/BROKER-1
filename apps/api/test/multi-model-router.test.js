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


test('quota or transient failure fails over to the next eligible provider', async () => {
  const attempts = [];
  const primary = {
    id: 'primary',
    estimatedCostUsd: 0,
    async generate() {
      attempts.push('primary');
      const error = new Error('quota exhausted');
      error.code = 'provider_rate_limited';
      error.retryable = true;
      throw error;
    }
  };
  const secondary = {
    id: 'secondary',
    estimatedCostUsd: 0,
    async generate(request) {
      attempts.push('secondary:' + request.providerId);
      return { content: 'resumed by secondary', model: 'secondary-model' };
    }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), primary, secondary],
    defaultProvider: 'primary',
    maxCostUsd: 0
  });
  const result = await router.run({ providerId: 'primary', fallbackProviderIds: ['secondary'], task: { title: 'same task' } });
  assert.equal(result.provider, 'secondary');
  assert.equal(result.content, 'resumed by secondary');
  assert.deepEqual(attempts, ['primary', 'secondary:secondary']);
});

test('failover never calls paid or unknown-cost providers under a zero-dollar budget', async () => {
  let paidCalls = 0;
  const primary = {
    id: 'primary',
    estimatedCostUsd: 0,
    async generate() {
      const error = new Error('temporary outage');
      error.code = 'provider_rate_limited';
      error.retryable = true;
      throw error;
    }
  };
  const paid = {
    id: 'paid',
    estimatedCostUsd: 0.02,
    async generate() { paidCalls += 1; return { content: 'must not run' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), primary, paid], maxCostUsd: 0 });
  await assert.rejects(
    router.run({ providerId: 'primary', fallbackProviderIds: ['paid'] }),
    (error) => error.code === 'provider_failover_unavailable'
  );
  assert.equal(paidCalls, 0);
});

test('non-retryable authentication failures do not fail over', async () => {
  let secondaryCalls = 0;
  const primary = {
    id: 'primary',
    estimatedCostUsd: 0,
    async generate() {
      const error = new Error('invalid credentials');
      error.code = 'provider_http_401';
      throw error;
    }
  };
  const secondary = {
    id: 'secondary',
    estimatedCostUsd: 0,
    async generate() { secondaryCalls += 1; return { content: 'must not run' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), primary, secondary], maxCostUsd: 0 });
  await assert.rejects(router.run({ providerId: 'primary', fallbackProviderIds: ['secondary'] }),
    (error) => error.code === 'provider_http_401');
  assert.equal(secondaryCalls, 0);
});


test('router skips providers during persisted cooldown and uses next eligible provider', async () => {
  const calls = [];
  const state = {
    getProviderCooldown(id) {
      return id === 'primary' ? { providerId: id, cooldownUntil: Date.now() + 10000 } : null;
    },
    setProviderCooldown() { throw new Error('no cooldown expected'); }
  };
  const primary = {
    id: 'primary',
    estimatedCostUsd: 0,
    async generate() { calls.push('primary'); return { content: 'must not run' }; }
  };
  const secondary = {
    id: 'secondary',
    estimatedCostUsd: 0,
    async generate() { calls.push('secondary'); return { content: 'fallback response' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), primary, secondary], maxCostUsd: 0 });
  const result = await router.run({
    providerId: 'primary',
    fallbackProviderIds: ['secondary'],
    providerState: state
  });
  assert.equal(result.provider, 'secondary');
  assert.deepEqual(calls, ['secondary']);
});
