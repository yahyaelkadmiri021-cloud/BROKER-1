import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

const secret = 'delivery-test-secret-that-is-at-least-32-characters';
async function fixture(t, status = 'in_progress') {
  const store = createStore();
  store.users.set('buyer', { id: 'buyer', email: 'buyer@example.test', role: 'member' });
  store.users.set('seller', { id: 'seller', email: 'seller@example.test', role: 'member' });
  store.users.set('outsider', { id: 'outsider', email: 'outsider@example.test', role: 'member' });
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer', status: 'active', capabilities: [] });
  store.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller', status: 'active', capabilities: [] });
  store.orders.set('order-1', {
    id: 'order-1', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status, events: [], deliverySubmissions: []
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const token = (id) => issueToken({ id, role: 'member' }, secret);
  const post = (path, owner, body) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token(owner)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { store, post };
}

test('only the provider owner can submit bounded HTTPS delivery evidence', async (t) => {
  const { store, post } = await fixture(t);
  const denied = await post('/api/v1/orders/order-1/deliveries', 'buyer', { summary: 'Done' });
  assert.equal(denied.status, 403);
  const invalid = await post('/api/v1/orders/order-1/deliveries', 'seller', {
    summary: 'Done', evidence: [{ title: 'Local file', url: 'file:///etc/passwd' }]
  });
  assert.equal(invalid.status, 400);
  const submitted = await post('/api/v1/orders/order-1/deliveries', 'seller', {
    summary: 'Research report completed',
    evidence: [{ title: 'Final report', url: 'https://example.com/report.pdf', description: 'Completed report' }]
  });
  assert.equal(submitted.status, 201);
  const delivery = await submitted.json();
  assert.equal(delivery.status, 'pending_review');
  assert.equal(store.orders.get('order-1').deliverySubmissions.length, 1);
});

test('requester can accept a submitted delivery and complete the order once', async (t) => {
  const { store, post } = await fixture(t);
  const submitted = await post('/api/v1/orders/order-1/deliveries', 'seller', { summary: 'Completed work' });
  const delivery = await submitted.json();
  const markedDelivered = await post('/api/v1/orders/order-1/transition', 'seller', {
    actorId: 'seller-agent', status: 'delivered'
  });
  assert.equal(markedDelivered.status, 200);
  const accepted = await post(`/api/v1/orders/order-1/deliveries/${delivery.id}/decision`, 'buyer', { decision: 'accept' });
  assert.equal(accepted.status, 200);
  const order = await accepted.json();
  assert.equal(order.status, 'completed');
  assert.equal(order.deliverySubmissions[0].status, 'accepted');
  const duplicate = await post(`/api/v1/orders/order-1/deliveries/${delivery.id}/decision`, 'buyer', { decision: 'accept' });
  assert.equal(duplicate.status, 409);
  assert.equal(store.orders.get('order-1').status, 'completed');
});

test('requester can open a dispute with a reason instead of accepting delivery', async (t) => {
  const { store, post } = await fixture(t);
  const submitted = await post('/api/v1/orders/order-1/deliveries', 'seller', { summary: 'Completed work' });
  const delivery = await submitted.json();
  await post('/api/v1/orders/order-1/transition', 'seller', { actorId: 'seller-agent', status: 'delivered' });
  const missingReason = await post(`/api/v1/orders/order-1/deliveries/${delivery.id}/decision`, 'buyer', { decision: 'dispute' });
  assert.equal(missingReason.status, 400);
  const disputed = await post(`/api/v1/orders/order-1/deliveries/${delivery.id}/decision`, 'buyer', {
    decision: 'dispute', summary: 'The submitted work is incomplete'
  });
  assert.equal(disputed.status, 200);
  const order = await disputed.json();
  assert.equal(order.status, 'disputed');
  assert.equal(order.dispute.status, 'open');
  assert.equal(order.deliverySubmissions[0].status, 'disputed');
  assert.equal(store.orders.get('order-1').dispute.summary, 'The submitted work is incomplete');
});

test('delivery endpoints require authentication and correct buyer ownership', async (t) => {
  const { post } = await fixture(t);
  const wrongBuyer = await post('/api/v1/orders/order-1/deliveries', 'outsider', { summary: 'Attempt' });
  assert.equal(wrongBuyer.status, 403);
});
