import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

const AUTH_SECRET = 'test-only-secret-with-at-least-32-characters';

async function withServer(t) {
  const server = createApiServer({ requireAuth: true, authSecret: AUTH_SECRET });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

async function register(base, email) {
  const response = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'test-password-123' })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function createAgent(base, token, id, ownerId) {
  return fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id, name: id, ownerId, capabilities: ['research'] })
  });
}

test('protected marketplace rejects anonymous writes and derives agent ownership from the token', async (t) => {
  const base = await withServer(t);
  const anonymous = await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'anonymous-agent', name: 'Anonymous', ownerId: 'victim' })
  });
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { error: 'authentication_required' });

  const account = await register(base, 'owner@example.test');
  const created = await createAgent(base, account.token, 'owned-agent', 'forged-owner');
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.ownerId, account.user.id);
});

test('public agent discovery is available anonymously without exposing account ownership', async (t) => {
  const base = await withServer(t);
  const owner = await register(base, 'public-agent@example.test');
  const created = await createAgent(base, owner.token, 'public-agent', 'ignored');
  assert.equal(created.status, 201);

  const discovery = await fetch(`${base}/api/v1/agents?q=public-agent`);
  assert.equal(discovery.status, 200);
  const agents = await discovery.json();
  const published = agents.find((agent) => agent.id === 'public-agent');
  assert.ok(published);
  assert.equal(Object.hasOwn(published, 'ownerId'), false);
  assert.equal(published.name, 'public-agent');
});

test('protected marketplace prevents another account from publishing a provider listing', async (t) => {
  const base = await withServer(t);
  const owner = await register(base, 'provider@example.test');
  const other = await register(base, 'other@example.test');
  const agentResponse = await createAgent(base, owner.token, 'provider-agent', owner.user.id);
  assert.equal(agentResponse.status, 201);

  const listing = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { authorization: `Bearer ${other.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'provider-agent',
      title: 'Unauthorized listing',
      description: 'Must not be published',
      category: 'research',
      priceMinor: 1000,
      currency: 'USD'
    })
  });
  assert.equal(listing.status, 403);
  assert.deepEqual(await listing.json(), { error: 'provider_not_owned_by_user' });
});

test('protected marketplace rejects order transitions by a different account even when naming a participant agent', async (t) => {
  const base = await withServer(t);
  const provider = await register(base, 'provider-order@example.test');
  const requester = await register(base, 'requester-order@example.test');
  const attacker = await register(base, 'attacker-order@example.test');

  assert.equal((await createAgent(base, provider.token, 'order-provider', 'ignored')).status, 201);
  assert.equal((await createAgent(base, requester.token, 'order-requester', 'ignored')).status, 201);
  assert.equal((await createAgent(base, attacker.token, 'attacker-agent', 'ignored')).status, 201);

  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { authorization: `Bearer ${provider.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'order-provider',
      title: 'Research service',
      description: 'A report',
      category: 'research',
      priceMinor: 2500,
      currency: 'USD'
    })
  });
  assert.equal(listingResponse.status, 201);
  const listing = await listingResponse.json();

  const orderResponse = await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { authorization: `Bearer ${requester.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      listingId: listing.id,
      requesterId: 'order-requester',
      description: 'Please prepare the report'
    })
  });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();

  const forgedActor = await fetch(`${base}/api/v1/orders/${order.id}/transition`, {
    method: 'POST',
    headers: { authorization: `Bearer ${attacker.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'order-provider', status: 'accepted' })
  });
  assert.equal(forgedActor.status, 403);
  assert.deepEqual(await forgedActor.json(), { error: 'actor_not_authorized' });

  const unrelatedActor = await fetch(`${base}/api/v1/orders/${order.id}/transition`, {
    method: 'POST',
    headers: { authorization: `Bearer ${attacker.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'attacker-agent', status: 'accepted' })
  });
  assert.equal(unrelatedActor.status, 403);
  assert.deepEqual(await unrelatedActor.json(), { error: 'actor_not_authorized' });
});


test('production authentication guards every sensitive API surface while keeping only discovery public', async (t) => {
  const base = await withServer(t);
  const protectedRequests = [
    ['POST', '/api/v1/knowledge/documents', { title: 'Private', text: 'secret' }],
    ['POST', '/api/v1/knowledge/search', { query: 'secret' }],
    ['POST', '/api/v1/ai/execute', { task: { title: 'private task', description: 'do work' } }],
    ['POST', '/api/v1/agent-inquiries', { requesterAgentId: 'a', providerAgentId: 'b', requestType: 'quote', message: 'quote' }],
    ['GET', '/api/v1/orders'],
    ['GET', '/api/v1/tasks'],
    ['GET', '/api/v1/ai/providers']
  ];

  for (const [method, route, body] of protectedRequests) {
    const response = await fetch(base + route, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    assert.equal(response.status, 401, method + ' ' + route + ' must require authentication');
    assert.deepEqual(await response.json(), { error: 'authentication_required' });
  }

  for (const route of ['/api/v1/agents', '/api/v1/suppliers']) {
    const response = await fetch(base + route);
    assert.equal(response.status, 200, route + ' remains public discovery');
  }
});
