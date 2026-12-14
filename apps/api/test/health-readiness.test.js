import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

test('worker-aware readiness is separate from API liveness', async (t) => {
  const previous = process.env.BROKER_REQUIRE_WORKER_HEALTH;
  process.env.BROKER_REQUIRE_WORKER_HEALTH = 'true';
  const store = createStore();
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => {
    store.close?.();
    if (previous === undefined) delete process.env.BROKER_REQUIRE_WORKER_HEALTH;
    else process.env.BROKER_REQUIRE_WORKER_HEALTH = previous;
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const live = await fetch(base + '/health/live');
  assert.equal(live.status, 200);
  const unavailable = await fetch(base + '/health');
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).status, 'degraded');
  store.startWorker('readiness-test-worker');
  const ready = await fetch(base + '/health');
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).workers.activeCount, 1);
});
