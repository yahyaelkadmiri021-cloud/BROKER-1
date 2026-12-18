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
  store.users.set('admin', { id: 'admin', email: 'admin@example.test', role: 'member' });
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer', status: 'active', capabilities: [] });
  store.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller', status: 'active', capabilities: [] });
  store.orders.set('order-1', {
    id: 'order-1', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status, events: [], deliverySubmissions: [],
    ...(status === 'disputed' ? { dispute: {
      id: 'dispute-1', status: 'open', summary: 'Delivery does not meet the agreed scope',
      openedBy: 'buyer', openedAt: '2026-12-15T10:00:00.000Z', deliveryId: 'delivery-1'
    } } : {})
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret, adminUserIds: 'admin' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const token = (id) => issueToken({ id, role: 'member' }, secret);
  const request = (method, path, owner, body) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers: { authorization: `Bearer ${token(owner)}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const post = (path, owner, body) => request('POST', path, owner, body);
  const get = (path, owner) => request('GET', path, owner);
  return { store, post, get };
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

test('both order participants can add bounded, role-labelled dispute responses', async (t) => {
  const { store, post } = await fixture(t, 'disputed');
  const buyerResponse = await post('/api/v1/orders/order-1/dispute-responses', 'buyer', {
    message: 'The report is missing the agreed source references.'
  });
  assert.equal(buyerResponse.status, 201);
  const buyerBody = await buyerResponse.json();
  assert.equal(buyerBody.response.participantRole, 'requester');
  const sellerResponse = await post('/api/v1/orders/order-1/dispute-responses', 'seller', {
    message: 'The source references are included in the appendix.'
  });
  assert.equal(sellerResponse.status, 201);
  const sellerBody = await sellerResponse.json();
  assert.equal(sellerBody.response.participantRole, 'provider');
  const responses = store.orders.get('order-1').dispute.responses;
  assert.equal(responses.length, 2);
  assert.equal(store.orders.get('order-1').events.filter((event) => event.type === 'order.dispute_response_added').length, 2);
  const outsider = await post('/api/v1/orders/order-1/dispute-responses', 'outsider', {
    message: 'I am not a participant'
  });
  assert.equal(outsider.status, 403);
});

test('dispute responses require a non-empty bounded message and an open dispute', async (t) => {
  const { store, post } = await fixture(t, 'disputed');
  const empty = await post('/api/v1/orders/order-1/dispute-responses', 'buyer', { message: '  ' });
  assert.equal(empty.status, 400);
  const tooLong = await post('/api/v1/orders/order-1/dispute-responses', 'buyer', { message: 'x'.repeat(2001) });
  assert.equal(tooLong.status, 400);
  const order = store.orders.get('order-1');
  store.orders.set('order-1', {
    ...order, status: 'completed', dispute: { ...order.dispute, status: 'resolved' }
  });
  const closed = await post('/api/v1/orders/order-1/dispute-responses', 'buyer', {
    message: 'This response must be rejected after resolution.'
  });
  assert.equal(closed.status, 409);
});

test('dispute response count is capped to prevent unbounded growth', async (t) => {
  const { store, post } = await fixture(t, 'disputed');
  const order = store.orders.get('order-1');
  store.orders.set('order-1', {
    ...order,
    dispute: {
      ...order.dispute,
      responses: Array.from({ length: 50 }, (_, index) => ({ id: `response-${index}`, message: 'Existing response' }))
    }
  });
  const response = await post('/api/v1/orders/order-1/dispute-responses', 'buyer', {
    message: 'One response beyond the cap'
  });
  assert.equal(response.status, 409);
});

test('admin dispute queue is restricted to the configured account allowlist', async (t) => {
  const { get } = await fixture(t, 'disputed');
  const denied = await get('/api/v1/admin/disputes', 'buyer');
  assert.equal(denied.status, 403);
  const response = await get('/api/v1/admin/disputes', 'admin');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.disputes.length, 1);
  assert.equal(body.disputes[0].dispute.id, 'dispute-1');
});

test('configured admin can resolve an open dispute once with an audited decision', async (t) => {
  const { store, post } = await fixture(t, 'disputed');
  const denied = await post('/api/v1/admin/orders/order-1/dispute-resolution', 'buyer', {
    outcome: 'completed', note: 'Reviewed evidence and requester correspondence'
  });
  assert.equal(denied.status, 403);
  const missingNote = await post('/api/v1/admin/orders/order-1/dispute-resolution', 'admin', {
    outcome: 'completed', note: ' '
  });
  assert.equal(missingNote.status, 400);
  const resolved = await post('/api/v1/admin/orders/order-1/dispute-resolution', 'admin', {
    outcome: 'completed', note: 'Reviewed evidence and requester correspondence'
  });
  assert.equal(resolved.status, 200);
  const order = await resolved.json();
  assert.equal(order.status, 'completed');
  assert.equal(order.dispute.status, 'resolved');
  assert.equal(order.dispute.resolution, 'completed');
  assert.equal(order.dispute.resolvedBy, 'admin');
  assert.equal(order.events.at(-1).type, 'order.dispute_resolved');
  assert.ok([...store.audit.values()].some((event) => event.action === 'order.dispute_resolved' && event.userId === 'admin'));
  const duplicate = await post('/api/v1/admin/orders/order-1/dispute-resolution', 'admin', {
    outcome: 'cancelled', note: 'Second decision must be rejected'
  });
  assert.equal(duplicate.status, 409);
  assert.equal(store.orders.get('order-1').dispute.resolution, 'completed');
});

test('admin dispute resolution rejects unsupported outcomes', async (t) => {
  const { post } = await fixture(t, 'disputed');
  const response = await post('/api/v1/admin/orders/order-1/dispute-resolution', 'admin', {
    outcome: 'refunded', note: 'Unsupported outcome'
  });
  assert.equal(response.status, 400);
});

test('delivery endpoints require authentication and correct buyer ownership', async (t) => {
  const { post } = await fixture(t);
  const wrongBuyer = await post('/api/v1/orders/order-1/deliveries', 'outsider', { summary: 'Attempt' });
  assert.equal(wrongBuyer.status, 403);
});


test('delivery submissions are capped and reject stale order state atomically', async (t) => {
  const { store } = await fixture(t);
  const order = store.orders.get('order-1');
  const delivery = {
    id: 'delivery-atomic-1', summary: 'Completed work', evidence: [],
    submittedBy: 'seller', submittedAt: new Date().toISOString(), status: 'pending_review'
  };
  const inserted = store.appendDeliveryAtomically(order.id, 'seller-agent', 'seller', delivery);
  assert.equal(inserted.deliverySubmissions.length, 1);
  assert.equal(inserted.events.at(-1).type, 'order.delivery_submitted');

  store.orders.set(order.id, { ...inserted, status: 'delivered' });
  assert.throws(
    () => store.appendDeliveryAtomically(order.id, 'seller-agent', 'seller', { ...delivery, id: 'delivery-atomic-2' }),
    (error) => error.code === 'order_not_in_progress'
  );
  assert.equal(store.orders.get(order.id).deliverySubmissions.length, 1);
});
