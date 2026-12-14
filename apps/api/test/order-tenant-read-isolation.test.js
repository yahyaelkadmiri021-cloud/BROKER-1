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

async function createOrderBetweenAccounts(base, requesterAccount, providerAccount, prefix) {
  const provider = await createAgent(base, providerAccount.token, `${prefix}-provider`);
  const requester = await createAgent(base, requesterAccount.token, `${prefix}-requester`);
  const listingResponse = await post(base, '/api/v1/listings', providerAccount.token, {
    providerId: provider.id,
    title: `${prefix} research listing`,
    description: 'Tenant isolation order fixture',
    category: 'research',
    priceMinor: 2500,
    currency: 'USD'
  });
  assert.equal(listingResponse.status, 201);
  const listing = await listingResponse.json();

  const orderResponse = await post(base, '/api/v1/orders', requesterAccount.token, {
    listingId: listing.id,
    requesterId: requester.id,
    description: `${prefix} private order`
  });
  assert.equal(orderResponse.status, 201);
  return orderResponse.json();
}

async function listOrders(base, account) {
  const response = await fetch(`${base}/api/v1/orders`, {
    headers: { authorization: `Bearer ${account.token}` }
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('authenticated order collections expose orders only to their requester and provider accounts', async (t) => {
  const base = await withServer(t);
  const alice = await register(base, 'orders-alice@example.test');
  const bob = await register(base, 'orders-bob@example.test');
  const carol = await register(base, 'orders-carol@example.test');
  const dave = await register(base, 'orders-dave@example.test');
  const outsider = await register(base, 'orders-outsider@example.test');

  const firstOrder = await createOrderBetweenAccounts(base, alice, bob, 'first');
  const secondOrder = await createOrderBetweenAccounts(base, carol, dave, 'second');

  assert.deepEqual((await listOrders(base, alice)).map((order) => order.id), [firstOrder.id]);
  assert.deepEqual((await listOrders(base, bob)).map((order) => order.id), [firstOrder.id]);
  assert.deepEqual((await listOrders(base, carol)).map((order) => order.id), [secondOrder.id]);
  assert.deepEqual((await listOrders(base, dave)).map((order) => order.id), [secondOrder.id]);
  assert.deepEqual(await listOrders(base, outsider), []);

  const forgedTransition = await post(
    base,
    `/api/v1/orders/${firstOrder.id}/transition`,
    outsider.token,
    { actorId: firstOrder.requesterId, status: 'accepted' }
  );
  assert.equal(forgedTransition.status, 403);
  assert.equal((await listOrders(base, alice))[0].status, firstOrder.status);
});
