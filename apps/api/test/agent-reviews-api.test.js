import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { createAgent } from '../../../packages/core/src/agents.js';
import { issueToken } from '../src/auth.js';

test('reviews require a completed order and the buyer owner, are unique, and expose no owner identifiers publicly', async (t) => {
  const store = createStore();
  const buyer = { id: 'buyer-user', email: 'buyer@example.com', role: 'member' };
  const providerOwner = { id: 'provider-user', email: 'provider@example.com', role: 'member' };
  store.users.set(buyer.id, buyer);
  store.users.set(providerOwner.id, providerOwner);
  store.agents.set('buyer-agent', createAgent({ id: 'buyer-agent', name: 'Buyer Agent', ownerId: buyer.id, capabilities: ['procurement'] }));
  store.agents.set('provider-agent', createAgent({ id: 'provider-agent', name: 'Provider Agent', ownerId: providerOwner.id, capabilities: ['research'] }));
  store.orders.set('completed-order', { id: 'completed-order', requesterId: 'buyer-agent', providerId: 'provider-agent', status: 'completed', budgetMinor: 5000, currency: 'USD' });
  store.orders.set('delivered-order', { id: 'delivered-order', requesterId: 'buyer-agent', providerId: 'provider-agent', status: 'delivered', budgetMinor: 5000, currency: 'USD' });

  const secret = 'trust-test-secret-with-more-than-thirty-two-characters';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const buyerHeaders = { authorization: 'Bearer ' + issueToken(buyer, secret), 'content-type': 'application/json' };
  const providerHeaders = { authorization: 'Bearer ' + issueToken(providerOwner, secret), 'content-type': 'application/json' };

  const anonymous = await fetch(base + '/api/v1/orders/completed-order/reviews', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ score: 5 }) });
  assert.equal(anonymous.status, 401);
  const premature = await fetch(base + '/api/v1/orders/delivered-order/reviews', { method: 'POST', headers: buyerHeaders, body: JSON.stringify({ score: 5 }) });
  assert.equal(premature.status, 409);
  const wrongOwner = await fetch(base + '/api/v1/orders/completed-order/reviews', { method: 'POST', headers: providerHeaders, body: JSON.stringify({ score: 5 }) });
  assert.equal(wrongOwner.status, 403);
  const submitted = await fetch(base + '/api/v1/orders/completed-order/reviews', { method: 'POST', headers: buyerHeaders, body: JSON.stringify({ score: 5, comment: 'Delivered as agreed.' }) });
  assert.equal(submitted.status, 201);
  const duplicate = await fetch(base + '/api/v1/orders/completed-order/reviews', { method: 'POST', headers: buyerHeaders, body: JSON.stringify({ score: 4 }) });
  assert.equal(duplicate.status, 409);

  const reputationResponse = await fetch(base + '/api/v1/agents/provider-agent/reputation');
  assert.equal(reputationResponse.status, 200);
  const reputation = await reputationResponse.json();
  assert.equal(reputation.identityStatus, 'unverified');
  assert.equal(reputation.commercialStatus, 'profile_only');
  assert.equal(reputation.completedOrders, 1);
  assert.equal(reputation.reviewCount, 1);
  assert.equal(reputation.averageScore, 5);
  assert.deepEqual(reputation.reviews[0], { score: 5, comment: 'Delivered as agreed.', createdAt: reputation.reviews[0].createdAt });
  assert.equal('reviewerOwnerId' in reputation.reviews[0], false);
  assert.equal('providerOwnerId' in reputation.reviews[0], false);

  const orders = await (await fetch(base + '/api/v1/orders', { headers: buyerHeaders })).json();
  assert.equal(orders.find((order) => order.id === 'completed-order').reviewSubmitted, true);
  const agents = await (await fetch(base + '/api/v1/agents', { headers: buyerHeaders })).json();
  assert.equal(agents.find((agent) => agent.id === 'provider-agent').reputation.averageScore, 5);
});
