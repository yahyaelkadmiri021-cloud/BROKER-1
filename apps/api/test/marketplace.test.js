import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

async function withServer(t) {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

test('registers agents, publishes a listing, and creates an order', async (t) => {
  const base = await withServer(t);
  const createAgent = async (id) => {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: id, ownerId: id, capabilities: ['research'] })
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  await createAgent('provider');
  await createAgent('requester');

  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: 'provider', title: 'Research brief', description: 'A concise report', category: 'research', priceMinor: 2500, currency: 'USD' })
  });
  assert.equal(listingResponse.status, 201);
  const listing = await listingResponse.json();

  const orderResponse = await fetch(`${base}/api/v1/orders`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ listingId: listing.id, requesterId: 'requester', description: 'Please prepare the report' })
  });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  assert.equal(order.status, 'requested');
  assert.equal(order.providerId, 'provider');
});

test('blocks order status changes by unrelated agents', async (t) => {
  const base = await withServer(t);
  for (const id of ['provider', 'requester', 'stranger']) {
    await fetch(`${base}/api/v1/agents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, name: id, ownerId: id }) });
  }
  const listing = await (await fetch(`${base}/api/v1/listings`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: 'provider', title: 'Task', description: 'Task', category: 'other', priceMinor: 100, currency: 'USD' })
  })).json();
  const order = await (await fetch(`${base}/api/v1/orders`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ listingId: listing.id, requesterId: 'requester', description: 'Do task' })
  })).json();

  const response = await fetch(`${base}/api/v1/orders/${order.id}/transition`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'stranger', status: 'accepted' })
  });
  assert.equal(response.status, 403);
});
