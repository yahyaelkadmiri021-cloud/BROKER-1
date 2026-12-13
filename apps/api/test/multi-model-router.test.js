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

test('router status reports configured default and budget without provider secrets', () => {
  const router = createMultiModelRouter({
    providers: [createMockProvider()],
    defaultProvider: 'mock',
    maxCostUsd: 1.25
  });
  assert.deepEqual(router.getStatus(), {
    defaultProvider: 'mock', maxCostUsd: 1.25,
    spentCostUsd: 0, reservedCostUsd: 0, remainingCostUsd: 1.25
  });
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


test('router enforces a cumulative budget across sequential calls', async () => {
  let calls = 0;
  const metered = {
    id: 'metered',
    estimatedCostUsd: 0.6,
    async generate() { calls += 1; return { content: 'ok' }; }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), metered],
    maxCostUsd: 1
  });
  await router.run({ providerId: 'metered' });
  await assert.rejects(
    router.run({ providerId: 'metered' }),
    (error) => error.code === 'provider_budget_exceeded'
  );
  assert.equal(calls, 1);
  assert.deepEqual(router.getStatus(), {
    defaultProvider: 'mock', maxCostUsd: 1,
    spentCostUsd: 0.6, reservedCostUsd: 0, remainingCostUsd: 0.4
  });
});

test('router reserves budget before awaiting concurrent provider calls', async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const metered = {
    id: 'concurrent-metered',
    estimatedCostUsd: 0.7,
    async generate() { calls += 1; await gate; return { content: 'ok' }; }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), metered],
    maxCostUsd: 1
  });
  const first = router.run({ providerId: 'concurrent-metered' });
  await assert.rejects(
    router.run({ providerId: 'concurrent-metered' }),
    (error) => error.code === 'provider_budget_exceeded'
  );
  assert.equal(calls, 1);
  assert.equal(router.getStatus().reservedCostUsd, 0.7);
  release();
  await first;
  assert.equal(router.getStatus().spentCostUsd, 0.7);
  assert.equal(router.getStatus().reservedCostUsd, 0);
});

test('router reconciles higher provider-reported cost without undercounting', async () => {
  const metered = {
    id: 'reported-cost',
    estimatedCostUsd: 0.1,
    async generate() { return { content: 'ok', usage: { costUsd: 0.25 } }; }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), metered],
    maxCostUsd: 1
  });
  await router.run({ providerId: 'reported-cost' });
  assert.equal(router.getStatus().spentCostUsd, 0.25);
  assert.equal(router.getStatus().remainingCostUsd, 0.75);
});

test('router conservatively charges the estimate when a dispatched call fails', async () => {
  const metered = {
    id: 'failing-metered',
    estimatedCostUsd: 0.2,
    async generate() { throw new Error('upstream disconnected after dispatch'); }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), metered],
    maxCostUsd: 1
  });
  await assert.rejects(router.run({ providerId: 'failing-metered' }));
  assert.equal(router.getStatus().spentCostUsd, 0.2);
  assert.equal(router.getStatus().reservedCostUsd, 0);
});


test('automatic routing selects the cheapest enabled provider matching task capability', async () => {
  const calls = [];
  const router = createMultiModelRouter({
    providers: [
      createMockProvider(),
      { id: 'research-premium', enabled: true, capabilities: ['research'], estimatedCostUsd: 0.08,
        async generate() { calls.push('research-premium'); return { content: 'premium research' }; } },
      { id: 'research-budget', enabled: true, capabilities: ['research'], estimatedCostUsd: 0.02,
        async generate() { calls.push('research-budget'); return { content: 'budget research' }; } },
      { id: 'engineering-only', enabled: true, capabilities: ['engineering'], estimatedCostUsd: 0.001,
        async generate() { calls.push('engineering-only'); return { content: 'engineering' }; } }
    ],
    maxCostUsd: 1
  });
  const result = await router.run({
    providerId: 'auto',
    task: { requiredCapability: 'research' }
  });
  assert.equal(result.provider, 'research-budget');
  assert.deepEqual(calls, ['research-budget']);
  assert.equal(router.getStatus().spentCostUsd, 0.02);
});

test('automatic routing uses configured default when no enabled provider matches capability', async () => {
  const router = createMultiModelRouter({
    providers: [
      createMockProvider(),
      { id: 'research-only', enabled: true, capabilities: ['research'], estimatedCostUsd: 0.01,
        async generate() { return { content: 'research' }; } }
    ],
    defaultProvider: 'mock',
    maxCostUsd: 1
  });
  const result = await router.run({
    providerId: 'auto',
    task: { requiredCapability: 'engineering' }
  });
  assert.equal(result.provider, 'mock');
  assert.match(result.content, /no external model was called/);
});
