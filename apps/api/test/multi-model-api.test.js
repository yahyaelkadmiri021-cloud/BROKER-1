import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { createZeroCostMultiModelRouter, createMockProvider, createMultiModelRouter } from '../src/multi-model-router.js';

async function withApi(t, options = {}) {
  const store = options.store || createStore();
  const server = createApiServer({ store, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return {
    get: (path) => fetch(base + path),
    post: (path, body) => fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }),
    store
  };
}

test('provider status endpoint exposes safe metadata and keeps Gemini disabled at zero budget', async (t) => {
  const api = await withApi(t);
  const response = await api.get('/api/v1/ai/providers');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.defaultProvider, 'mock');
  assert.equal(body.budgetUsd, 0);
  assert.deepEqual(body.providers.map((item) => [item.id, item.enabled]), [['mock', true], ['gemini', false]]);
  assert.equal(JSON.stringify(body).includes('API_KEY'), false);
  for (const item of body.providers) {
    assert.equal(typeof item.circuitOpen, 'boolean');
    assert.equal(Object.prototype.hasOwnProperty.call(item, 'apiKey'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(item, 'headers'), false);
  }
});

test('execute endpoint maps an open provider circuit to a 503 rejection without leaking internals', async (t) => {
  const failing = {
    id: 'open-circuit',
    estimatedCostUsd: 0,
    async generate() {
      const error = new Error('invalid result');
      error.code = 'provider_invalid_result';
      error.retryable = false;
      throw error;
    }
  };
  const router = createMultiModelRouter({
    providers: [createMockProvider(), failing],
    openAfterPermanentFailures: 1
  });
  await router.run({ providerId: 'open-circuit' }).catch(() => {});
  const api = await withApi(t, { aiRouter: router });
  const response = await api.post('/api/v1/ai/execute', {
    ownerId: 'owner-circuit',
    providerId: 'open-circuit',
    agent: { name: 'Planner' },
    task: { title: 'Circuit guard', description: 'Confirm 503 mapping' }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'provider_circuit_open' });
});

test('AI execute endpoint runs the local mock provider and records an audit event', async (t) => {
  const api = await withApi(t, { aiRouter: createZeroCostMultiModelRouter() });
  const response = await api.post('/api/v1/ai/execute', {
    ownerId: 'owner-1',
    agent: { name: 'Planner', capabilities: ['planning'] },
    task: { title: 'Plan multi-model network', description: 'Prepare a safe local test' }
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.provider, 'mock');
  assert.match(result.content, /no external model was called/);
  assert.ok([...api.store.audit.values()].some((event) => event.action === 'ai.execution_completed'));
});

test('AI execute rejects unknown providers without paid or implicit fallback', async (t) => {
  const api = await withApi(t, { aiRouter: createZeroCostMultiModelRouter() });
  const response = await api.post('/api/v1/ai/execute', {
    ownerId: 'owner-1',
    providerId: 'openai',
    agent: { name: 'Planner' },
    task: { title: 'Must not call paid model', description: 'Test no fallback' }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'provider_not_registered' });
  assert.ok([...api.store.audit.values()].some((event) => event.action === 'ai.execution_rejected'));
});

test('AI execute enforces provider budget before invoking an adapter', async (t) => {
  let calls = 0;
  const paid = {
    id: 'paid-test',
    estimatedCostUsd: 0.05,
    async generate() { calls += 1; return { content: 'not allowed' }; }
  };
  const router = createMultiModelRouter({ providers: [createMockProvider(), paid], maxCostUsd: 0 });
  const api = await withApi(t, { aiRouter: router });
  const response = await api.post('/api/v1/ai/execute', {
    ownerId: 'owner-1',
    providerId: 'paid-test',
    agent: { name: 'Planner' },
    task: { title: 'Budget gate', description: 'No paid call' }
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'provider_budget_exceeded' });
  assert.equal(calls, 0);
});

test('AI execute validates task input before provider invocation', async (t) => {
  let calls = 0;
  const router = createMultiModelRouter({
    providers: [{
      id: 'counter',
      estimatedCostUsd: 0,
      async generate() { calls += 1; return { content: 'unexpected' }; }
    }],
    defaultProvider: 'counter'
  });
  const api = await withApi(t, { aiRouter: router });
  const response = await api.post('/api/v1/ai/execute', {
    ownerId: 'owner-1',
    agent: { name: 'Planner' },
    task: { title: ' ' }
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'invalid_ai_task' });
  assert.equal(calls, 0);
});
