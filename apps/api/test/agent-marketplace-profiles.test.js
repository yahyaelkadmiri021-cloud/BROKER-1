import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { createAgent } from '../../../packages/core/src/agents.js';
import { issueToken } from '../src/auth.js';

test('agent marketplace API stores commercial profile fields and filters by category and availability', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const created = await fetch(base + '/api/v1/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'agent-marketplace-translator',
      name: 'Arabic-English Translator',
      ownerId: 'owner-marketplace',
      description: 'Human-reviewed translation and localization workflow.',
      category: 'translation',
      capabilities: ['translation', 'localization'],
      languages: ['Arabic', 'English'],
      pricingModel: 'per_task',
      priceMinor: 3500,
      currency: 'mad',
      availability: 'available',
      responseTime: 'Within one business day',
      terms: 'Human review included; revisions agreed before work.'
    })
  });
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.currency, 'MAD');
  assert.equal(agent.priceMinor, 3500);
  assert.deepEqual(agent.languages, ['Arabic', 'English']);
  assert.equal(agent.responseTime, 'Within one business day');
  assert.equal(agent.trustStatus, 'unverified');
  assert.equal(agent.commercialStatus, 'profile_only');

  const filtered = await fetch(base + '/api/v1/agents?category=translation&availability=available');
  assert.equal(filtered.status, 200);
  const agents = await filtered.json();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].id, 'agent-marketplace-translator');

  const empty = await fetch(base + '/api/v1/agents?category=translation&availability=busy');
  assert.deepEqual(await empty.json(), []);
});

test('agent marketplace accepts quote and cooperation inquiries without treating them as orders or payments', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const createAgent = async (id, ownerId, name) => {
    const response = await fetch(base + '/api/v1/agents', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, ownerId, name, category: 'research', capabilities: ['research'], pricingModel: 'quote', currency: 'USD' })
    });
    assert.equal(response.status, 201);
  };
  await createAgent('requester-agent', 'owner-a', 'Requester');
  await createAgent('provider-agent', 'owner-b', 'Provider');
  const response = await fetch(base + '/api/v1/agent-inquiries', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requesterAgentId: 'requester-agent', providerAgentId: 'provider-agent', requestType: 'quote', message: 'Please quote a research brief.' })
  });
  assert.equal(response.status, 201);
  const inquiry = await response.json();
  assert.equal(inquiry.status, 'submitted');
  assert.equal(inquiry.requestType, 'quote');
  assert.equal(inquiry.requesterOwnerId, 'owner-a');
  assert.equal(inquiry.providerOwnerId, 'owner-b');
  const listed = await fetch(base + '/api/v1/agent-inquiries');
  assert.equal((await listed.json()).length, 1);
  assert.equal((await fetch(base + '/api/v1/orders')).status, 200);
  assert.deepEqual(await (await fetch(base + '/api/v1/orders')).json(), []);
});

test('only the authenticated buyer can publish one review after a completed transaction', async (t) => {
  const store = createStore();
  const buyer = { id: 'buyer-user', email: 'buyer@example.com', role: 'member' };
  const providerOwner = { id: 'provider-user', email: 'provider@example.com', role: 'member' };
  store.users.set(buyer.id, buyer);
  store.users.set(providerOwner.id, providerOwner);
  store.agents.set('buyer-agent', createAgent({
    id: 'buyer-agent', name: 'Buyer Agent', ownerId: buyer.id, capabilities: ['procurement']
  }));
  store.agents.set('provider-agent', createAgent({
    id: 'provider-agent', name: 'Provider Agent', ownerId: providerOwner.id, capabilities: ['research']
  }));
  store.orders.set('completed-order', {
    id: 'completed-order', requesterId: 'buyer-agent', providerId: 'provider-agent',
    status: 'completed', budgetMinor: 5000, currency: 'USD'
  });
  store.orders.set('delivered-order', {
    id: 'delivered-order', requesterId: 'buyer-agent', providerId: 'provider-agent',
    status: 'delivered', budgetMinor: 5000, currency: 'USD'
  });
  const secret = 'trust-test-secret-with-more-than-thirty-two-characters';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const buyerHeaders = { authorization: 'Bearer ' + issueToken(buyer, secret), 'content-type': 'application/json' };
  const providerHeaders = { authorization: 'Bearer ' + issueToken(providerOwner, secret), 'content-type': 'application/json' };

  const unauthenticated = await fetch(base + '/api/v1/orders/completed-order/reviews', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ score: 5 })
  });
  assert.equal(unauthenticated.status, 401);

  const premature = await fetch(base + '/api/v1/orders/delivered-order/reviews', {
    method: 'POST', headers: buyerHeaders, body: JSON.stringify({ score: 5 })
  });
  assert.equal(premature.status, 409);

  const wrongOwner = await fetch(base + '/api/v1/orders/completed-order/reviews', {
    method: 'POST', headers: providerHeaders, body: JSON.stringify({ score: 5 })
  });
  assert.equal(wrongOwner.status, 403);

  const submitted = await fetch(base + '/api/v1/orders/completed-order/reviews', {
    method: 'POST', headers: buyerHeaders, body: JSON.stringify({ score: 5, comment: 'Delivered as agreed.' })
  });
  assert.equal(submitted.status, 201);
  const review = await submitted.json();
  assert.equal(review.score, 5);
  assert.equal(review.orderId, 'completed-order');

  const duplicate = await fetch(base + '/api/v1/orders/completed-order/reviews', {
    method: 'POST', headers: buyerHeaders, body: JSON.stringify({ score: 4 })
  });
  assert.equal(duplicate.status, 409);

  const reputation = await fetch(base + '/api/v1/agents/provider-agent/reputation', { headers: buyerHeaders });
  assert.equal(reputation.status, 200);
  const summary = await reputation.json();
  assert.equal(summary.identityStatus, 'unverified');
  assert.equal(summary.commercialStatus, 'profile_only');
  assert.equal(summary.completedTransactions, 1);
  assert.equal(summary.reviewCount, 1);
  assert.equal(summary.averageScore, 5);

  const listed = await fetch(base + '/api/v1/agents', { headers: buyerHeaders });
  const provider = (await listed.json()).find((agent) => agent.id === 'provider-agent');
  assert.equal(provider.reputation.averageScore, 5);
  assert.equal(provider.trustStatus, 'unverified');
  store.close();
});
