import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

const AUTH_SECRET = 'order-tenant-isolation-secret-at-least-32-characters';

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

async function post(base, path, token, body) {
  return fetch(base + path, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
}

async function createAgent(base, token, id) {
  const response = await post(base, '/api/v1/agents', token, {
    id, name: id, capabilities: ['research']
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function createOrderForTenant(base, token, prefix) {
  const provider = await createAgent(base, token, `${prefix}-provider`);
  const requester = await createAgent(base, token, `${prefix}-requester`);
  const listingResponse = await post(base, '/api/v1/listings', token, {
    providerId: provider.id,
    title: `${prefix} research listing`,
    description: 'Tenant isolation order fixture',
    category: 'research',
    priceMinor: 2500,
    currency: 'USD'
  });
  assert.equal(listingResponse.status, 201);
  const listing = await listingResponse.json();

  const orderResponse = await post(base, '/api/v1/orders', token, {
    listingId: listing.id,
    requesterId: requester.id,
    description: `${prefix} private order`
  });
  assert.equal(orderResponse.status, 201);
  return orderResponse.json();
}

test('authenticated order collections expose only orders involving the current account agents', async (t) => {
  const base = await withServer(t);
  const alice = await register(base, 'orders-alice@example.test');
  const bob = await register(base, 'orders-bob@example.test');

  const aliceOrder = await createOrderForTenant(base, alice.token, 'alice');
  const bobOrder = await createOrderForTenant(base, bob.token, 'bob');

  const aliceResponse = await fetch(`${base}/api/v1/orders`, {
    headers: { authorization: `Bearer ${alice.token}` }
  });
  assert.equal(aliceResponse.status, 200);
  const aliceOrders = await aliceResponse.json();
  assert.deepEqual(aliceOrders.map((order) => order.id), [aliceOrder.id]);

  const bobResponse = await fetch(`${base}/api/v1/orders`, {
    headers: { authorization: `Bearer ${bob.token}` }
  });
  assert.equal(bobResponse.status, 200);
  const bobOrders = await bobResponse.json();
  assert.deepEqual(bobOrders.map((order) => order.id), [bobOrder.id]);
});
