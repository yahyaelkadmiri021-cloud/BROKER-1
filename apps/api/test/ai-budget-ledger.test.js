import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { createMockProvider, createMultiModelRouter } from '../src/multi-model-router.js';

async function stores(t) {
  const directory = await mkdtemp(join(tmpdir(), 'broker-ai-budget-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  return { first, second };
}

test('SQLite AI budget reservations are shared atomically across store instances', async (t) => {
  const { first, second } = await stores(t);
  assert.equal(first.reserveAiBudget('reservation-a', 0.7, 1), true);
  assert.equal(second.reserveAiBudget('reservation-b', 0.7, 1), false);
  assert.deepEqual(second.getAiBudgetStatus(), { spentCostUsd: 0, reservedCostUsd: 0.7 });
  first.settleAiBudget('reservation-a', 0.7);
  assert.equal(second.reserveAiBudget('reservation-c', 0.4, 1), false);
  assert.equal(second.reserveAiBudget('reservation-d', 0.3, 1), true);
  second.settleAiBudget('reservation-d', 0.3);
  assert.deepEqual(first.getAiBudgetStatus(), { spentCostUsd: 1, reservedCostUsd: 0 });
});

test('expired AI budget reservations are reclaimed', async (t) => {
  const { first, second } = await stores(t);
  const now = Date.now();
  assert.equal(first.reserveAiBudget('expired', 0.8, 1, now - 1, now - 2), true);
  assert.equal(second.reserveAiBudget('fresh', 0.8, 1, now + 60000, now), true);
  assert.deepEqual(first.getAiBudgetStatus(now), { spentCostUsd: 0, reservedCostUsd: 0.8 });
});

test('separate model routers share one durable budget across API and worker stores', async (t) => {
  const { first, second } = await stores(t);
  let calls = 0;
  const provider = {
    id: 'metered',
    estimatedCostUsd: 0.6,
    async generate() { calls += 1; return { content: 'done' }; }
  };
  const routerA = createMultiModelRouter({
    providers: [createMockProvider(), provider], maxCostUsd: 1, budgetLedger: first
  });
  const routerB = createMultiModelRouter({
    providers: [createMockProvider(), provider], maxCostUsd: 1, budgetLedger: second
  });
  await routerA.run({ providerId: 'metered' });
  await assert.rejects(
    routerB.run({ providerId: 'metered' }),
    (error) => error.code === 'provider_budget_exceeded'
  );
  assert.equal(calls, 1);
  assert.deepEqual(routerB.getStatus(), {
    defaultProvider: 'mock', maxCostUsd: 1,
    spentCostUsd: 0.6, reservedCostUsd: 0, remainingCostUsd: 0.4
  });
});
