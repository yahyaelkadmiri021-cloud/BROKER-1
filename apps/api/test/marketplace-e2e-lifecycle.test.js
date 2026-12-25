import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

const secret = 'e2e-lifecycle-secret-with-at-least-thirty-two-chars';

async function fixture(t) {
  const store = createStore();
  store.users.set('buyer', { id: 'buyer', email: 'buyer@example.test', role: 'member' });
  store.users.set('seller', { id: 'seller', email: 'seller@example.test', role: 'member' });
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer', status: 'active', capabilities: ['research'] });
  store.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller', status: 'active', capabilities: ['research'] });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, path, user, body) => fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${issueToken({ id: user, role: 'member' }, secret)}`,
      'content-type': 'application/json'
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { store, call };
}

test('chained marketplace flow: listing → order → delivery → acceptance → review, with no ledger posting', async (t) => {
  const { store, call } = await fixture(t);

  const listing = await (await call('POST', '/api/v1/listings', 'seller', {
    providerId: 'seller-agent',
    title: 'Research brief',
    description: 'A concise market research report',
    category: 'research',
    priceMinor: 2500,
    currency: 'USD',
    deliveryDays: 3,
    capabilities: ['research'],
    availability: 'available'
  })).json();
  assert.equal(listing.providerId, 'seller-agent');

  const order = await (await call('POST', '/api/v1/orders', 'buyer', {
    listingId: listing.id,
    requesterId: 'buyer-agent',
    description: 'Prepare the research brief'
  })).json();
  assert.equal(order.status, 'requested');
  assert.equal(order.providerId, 'seller-agent');
  assert.equal(order.budgetMinor, 2500);
  assert.equal(order.currency, 'USD');

  const accepted = await call('POST', `/api/v1/orders/${order.id}/transition`, 'seller', {
    actorId: 'seller-agent', status: 'accepted'
  });
  assert.equal(accepted.status, 200);
  const inProgress = await call('POST', `/api/v1/orders/${order.id}/transition`, 'seller', {
    actorId: 'seller-agent', status: 'in_progress'
  });
  assert.equal(inProgress.status, 200);

  const delivery = await (await call('POST', `/api/v1/orders/${order.id}/deliveries`, 'seller', {
    summary: 'Final research report submitted',
    evidence: [{ title: 'Final report', url: 'https://example.test/report.pdf', description: 'Completed deliverable' }]
  })).json();
  assert.equal(delivery.status, 'pending_review');

  const delivered = await call('POST', `/api/v1/orders/${order.id}/transition`, 'seller', {
    actorId: 'seller-agent', status: 'delivered'
  });
  assert.equal(delivered.status, 200);

  const acceptedDelivery = await call(
    'POST', `/api/v1/orders/${order.id}/deliveries/${delivery.id}/decision`, 'buyer', { decision: 'accept' }
  );
  assert.equal(acceptedDelivery.status, 200);
  const completed = await acceptedDelivery.json();
  assert.equal(completed.status, 'completed');

  const review = await call('POST', `/api/v1/orders/${order.id}/reviews`, 'buyer', {
    score: 5, comment: 'Delivered on scope and on time.'
  });
  assert.equal(review.status, 201);

  const reputation = await (await call('GET', '/api/v1/agents/seller-agent/reputation', 'buyer')).json();
  assert.equal(reputation.completedOrders, 1);
  assert.equal(reputation.reviewCount, 1);
  assert.equal(reputation.averageScore, 5);

  // No money movement: the completed commercial flow must not create ledger postings.
  assert.equal(store.ledgerTransactions.size, 0);

  const actions = [...store.audit.values()].map((event) => event.action);
  for (const required of ['order.created', 'order.status_changed', 'order.delivery_submitted', 'agent.review_published']) {
    assert.ok(actions.includes(required), `missing audit action ${required}`);
  }
});
