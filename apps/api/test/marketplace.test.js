import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

async function withServer(t) {
  const store = createStore();
  const secret = 'marketplace-tests-secret-at-least-32-characters';
  for (const id of ['provider', 'requester', 'stranger', 'other-requester', 'same-account']) {
    store.users.set(id, { id, email: `${id}@example.com`, role: 'member' });
  }
  const server = createApiServer({ store, requireAuth: false, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, auth: (id) => ({ authorization: 'Bearer ' + issueToken(store.users.get(id), secret) }) };
}

test('registers agents, publishes a listing, and creates an order', async (t) => {
  const { base, auth } = await withServer(t);
  const createAgent = async (id) => {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...auth(id) },
      body: JSON.stringify({ id, name: id, ownerId: 'spoofed-owner', capabilities: ['research'] })
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  await createAgent('provider');
  await createAgent('requester');

  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth('provider') },
    body: JSON.stringify({ providerId: 'provider', title: 'Research brief', description: 'A concise report', category: 'research', priceMinor: 2500, currency: 'USD' })
  });
  assert.equal(listingResponse.status, 201);
  const listing = await listingResponse.json();

  const orderResponse = await fetch(`${base}/api/v1/orders`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth('requester') },
    body: JSON.stringify({ listingId: listing.id, requesterId: 'requester', description: 'Please prepare the report', budgetMinor: 1, currency: 'EUR' })
  });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  assert.equal(order.status, 'requested');
  assert.equal(order.providerId, 'provider');
  assert.equal(order.budgetMinor, 2500);
  assert.equal(order.currency, 'USD');
});

test('requires authentication before changing order status', async (t) => {
  const { base, auth } = await withServer(t);
  for (const id of ['provider', 'requester', 'stranger']) {
    await fetch(`${base}/api/v1/agents`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(id) }, body: JSON.stringify({ id, name: id, ownerId: 'ignored' }) });
  }
  const listing = await (await fetch(`${base}/api/v1/listings`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth('provider') },
    body: JSON.stringify({ providerId: 'provider', title: 'Task', description: 'Task', category: 'other', priceMinor: 100, currency: 'USD' })
  })).json();
  const order = await (await fetch(`${base}/api/v1/orders`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...auth('requester') },
    body: JSON.stringify({ listingId: listing.id, requesterId: 'requester', description: 'Do task' })
  })).json();

  const response = await fetch(`${base}/api/v1/orders/${order.id}/transition`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'stranger', status: 'accepted' })
  });
  assert.equal(response.status, 401);
});


test('duplicate order IDs are rejected without overwriting the original order', async (t) => {
  const { base, auth } = await withServer(t);
  for (const id of ['provider', 'requester', 'other-requester']) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth(id) },
      body: JSON.stringify({ id, name: id, ownerId: 'ignored', capabilities: ['research'] })
    });
    assert.equal(response.status, 201);
  }
  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('provider') },
    body: JSON.stringify({
      providerId: 'provider', title: 'Research', description: 'Research',
      category: 'research', priceMinor: 1000, currency: 'USD'
    })
  });
  const listing = await listingResponse.json();

  const first = await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('requester') },
    body: JSON.stringify({
      id: 'fixed-order-id', listingId: listing.id,
      requesterId: 'requester', description: 'Original order'
    })
  });
  assert.equal(first.status, 201);

  const duplicate = await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('other-requester') },
    body: JSON.stringify({
      id: 'fixed-order-id', listingId: listing.id,
      requesterId: 'other-requester', description: 'Malicious overwrite attempt'
    })
  });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'order_exists' });

  const anonymousOrders = await fetch(`${base}/api/v1/orders`);
  assert.equal(anonymousOrders.status, 401);
  assert.deepEqual(await anonymousOrders.json(), { error: 'authentication_required' });
});


test('requires authentication before validating order transitions', async (t) => {
  const { base, auth } = await withServer(t);
  for (const id of ['provider', 'requester']) {
    await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth(id) },
      body: JSON.stringify({ id, name: id, ownerId: 'ignored' })
    });
  }
  const listing = await (await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('provider') },
    body: JSON.stringify({
      providerId: 'provider', title: 'Research', description: 'Research',
      category: 'research', priceMinor: 100, currency: 'USD'
    })
  })).json();
  const order = await (await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('requester') },
    body: JSON.stringify({ listingId: listing.id, requesterId: 'requester', description: 'Research' })
  })).json();
  const response = await fetch(`${base}/api/v1/orders/${order.id}/transition`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'requester', status: 'completed' })
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'authentication_required' });
});


test('rejects self-dealing orders between agents owned by the same account', async (t) => {
  const { base, auth } = await withServer(t);
  for (const id of ['same-owner-provider', 'same-owner-requester']) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth('same-account') },
      body: JSON.stringify({
        id, name: id, ownerId: 'ignored', capabilities: ['research']
      })
    });
    assert.equal(response.status, 201);
  }
  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('same-account') },
    body: JSON.stringify({
      providerId: 'same-owner-provider',
      title: 'Own listing',
      description: 'Test listing',
      category: 'research',
      priceMinor: 5000,
      currency: 'USD'
    })
  });
  assert.equal(listingResponse.status, 201);
  const listing = await listingResponse.json();

  const orderResponse = await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('same-account') },
    body: JSON.stringify({
      listingId: listing.id,
      requesterId: 'same-owner-requester',
      description: 'Order from own account'
    })
  });
  assert.equal(orderResponse.status, 409);
  assert.deepEqual(await orderResponse.json(), { error: 'self_dealing_not_allowed' });
  const anonymousOrders = await fetch(`${base}/api/v1/orders`);
  assert.equal(anonymousOrders.status, 401);
  assert.deepEqual(await anonymousOrders.json(), { error: 'authentication_required' });
});

test('publishes a versioned public agent manifest without leaking private endpoint or owner data', async (t) => {
  const { base, auth } = await withServer(t);
  const created = await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('provider') },
    body: JSON.stringify({
      id: 'manifest-agent',
      name: 'Supplier Discovery Agent',
      description: 'Finds verified supplier offers',
      endpoint: 'https://private.example.internal/agent',
      capabilities: ['offer_search', 'quote_request']
    })
  });
  assert.equal(created.status, 201);

  const response = await fetch(`${base}/api/v1/agents/manifest-agent/manifest`);
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.schemaVersion, '1.0');
  assert.equal(manifest.protocol, 'broker-ucp/1');
  assert.deepEqual(manifest.agent, {
    id: 'manifest-agent',
    name: 'Supplier Discovery Agent',
    description: 'Finds verified supplier offers'
  });
  assert.deepEqual(manifest.capabilities, ['offer_search', 'quote_request']);
  assert.equal(JSON.stringify(manifest).includes('private.example.internal'), false);
  assert.equal(JSON.stringify(manifest).includes('ownerId'), false);
});

test('does not disclose manifests for unknown, inactive, or reserved system agents', async (t) => {
  const { base, auth } = await withServer(t);
  const missing = await fetch(`${base}/api/v1/agents/not-found/manifest`);
  assert.equal(missing.status, 404);

  await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth('provider') },
    body: JSON.stringify({ id: 'paused-agent', name: 'Paused', capabilities: [] })
  });
  const { store } = await withServer(t);
  store.agents.get('paused-agent').status = 'paused';
  const paused = await fetch(`${base}/api/v1/agents/paused-agent/manifest`);
  assert.equal(paused.status, 404);
});
