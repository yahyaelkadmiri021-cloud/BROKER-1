import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

test('order transition endpoint enforces participant roles and protects delivery/dispute decisions', async (t) => {
  const store = createStore();
  store.agents.set('requester-agent', { id: 'requester-agent', ownerId: 'requester-owner', status: 'active', capabilities: [] });
  store.agents.set('provider-agent', { id: 'provider-agent', ownerId: 'provider-owner', status: 'active', capabilities: [] });
  store.agents.set('outsider-agent', { id: 'outsider-agent', ownerId: 'outsider-owner', status: 'active', capabilities: [] });
  store.orders.set('order-api-1', {
    id: 'order-api-1', requesterId: 'requester-agent', providerId: 'provider-agent',
    status: 'requested', events: []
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

  const outsider = await post('outsider-agent', 'accepted');
  assert.equal(outsider.status, 403);
  assert.deepEqual(await outsider.json(), { error: 'actor_not_authorized' });

  const requesterCannotAccept = await post('requester-agent', 'accepted');
  assert.equal(requesterCannotAccept.status, 409);
  assert.deepEqual(await requesterCannotAccept.json(), { error: 'invalid_order_transition' });

  const accepted = await post('provider-agent', 'accepted');
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).status, 'accepted');

  const requesterCannotStart = await post('requester-agent', 'in_progress');
  assert.equal(requesterCannotStart.status, 409);
  const started = await post('provider-agent', 'in_progress');
  assert.equal(started.status, 200);

  const requesterCannotDeliver = await post('requester-agent', 'delivered');
  assert.equal(requesterCannotDeliver.status, 409);
  const delivered = await post('provider-agent', 'delivered');
  assert.equal(delivered.status, 200);
  assert.equal((await delivered.json()).status, 'delivered');

  const requesterCannotBypassDeliveryReview = await post('requester-agent', 'completed');
  assert.equal(requesterCannotBypassDeliveryReview.status, 409);
  const providerCannotCompleteOwnDelivery = await post('provider-agent', 'completed');
  assert.equal(providerCannotCompleteOwnDelivery.status, 409);
  assert.equal(store.orders.get('order-api-1').status, 'delivered');

  store.orders.set('order-api-1', {
    ...store.orders.get('order-api-1'),
    status: 'disputed',
    dispute: { id: 'dispute-1', status: 'open', summary: 'Needs review' }
  });
  const requesterCannotBypassAdminResolution = await post('requester-agent', 'cancelled');
  assert.equal(requesterCannotBypassAdminResolution.status, 409);
  const providerCannotBypassAdminResolution = await post('provider-agent', 'completed');
  assert.equal(providerCannotBypassAdminResolution.status, 409);
  assert.equal(store.orders.get('order-api-1').dispute.status, 'open');
});
