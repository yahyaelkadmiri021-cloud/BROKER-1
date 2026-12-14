import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

test('order transition endpoint enforces participant identity and atomic state changes', async (t) => {
  const store = createStore();
  store.agents.set('requester-agent', { id: 'requester-agent', ownerId: 'requester-owner', status: 'active', capabilities: [] });
  store.agents.set('provider-agent', { id: 'provider-agent', ownerId: 'provider-owner', status: 'active', capabilities: [] });
  store.agents.set('outsider-agent', { id: 'outsider-agent', ownerId: 'outsider-owner', status: 'active', capabilities: [] });
  store.orders.set('order-api-1', {
    id: 'order-api-1', requesterId: 'requester-agent', providerId: 'provider-agent',
    status: 'delivered', events: []
  });

  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const url = `http://127.0.0.1:${server.address().port}/api/v1/orders/order-api-1/transition`;
  const post = (actorId, status) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId, status })
  });

  const outsider = await post('outsider-agent', 'completed');
  assert.equal(outsider.status, 403);
  assert.deepEqual(await outsider.json(), { error: 'actor_not_authorized' });

  const completed = await post('requester-agent', 'completed');
  assert.equal(completed.status, 200);
  assert.equal((await completed.json()).status, 'completed');

  const duplicate = await post('provider-agent', 'completed');
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'invalid_order_transition' });
});
