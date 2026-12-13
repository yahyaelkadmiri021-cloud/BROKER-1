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
    body: JSON.stringify({ listingId: listing.id, requesterId: 'requester', description: 'Please prepare the report', budgetMinor: 1, currency: 'EUR' })
  });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  assert.equal(order.status, 'requested');
  assert.equal(order.providerId, 'provider');
  assert.equal(order.budgetMinor, 2500);
  assert.equal(order.currency, 'USD');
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


test('duplicate order IDs are rejected without overwriting the original order', async (t) => {
  const base = await withServer(t);
  for (const id of ['provider', 'requester', 'other-requester']) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: id, ownerId: id, capabilities: ['research'] })
    });
    assert.equal(response.status, 201);
  }
  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'provider', title: 'Research', description: 'Research',
      category: 'research', priceMinor: 1000, currency: 'USD'
    })
  });
  const listing = await listingResponse.json();

  const first = await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'fixed-order-id', listingId: listing.id,
      requesterId: 'requester', description: 'Original order'
    })
  });
  assert.equal(first.status, 201);

  const duplicate = await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'fixed-order-id', listingId: listing.id,
      requesterId: 'other-requester', description: 'Malicious overwrite attempt'
    })
  });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'order_exists' });

  const orders = await (await fetch(`${base}/api/v1/orders`)).json();
  assert.equal(orders.length, 1);
  assert.equal(orders[0].description, 'Original order');
  assert.equal(orders[0].requesterId, 'requester');
});


test('invalid order transitions return conflict without leaking an exception', async (t) => {
  const base = await withServer(t);
  for (const id of ['provider', 'requester']) {
    await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: id, ownerId: id })
    });
  }
  const listing = await (await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'provider', title: 'Research', description: 'Research',
      category: 'research', priceMinor: 100, currency: 'USD'
    })
  })).json();
  const order = await (await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ listingId: listing.id, requesterId: 'requester', description: 'Research' })
  })).json();
  const response = await fetch(`${base}/api/v1/orders/${order.id}/transition`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'requester', status: 'completed' })
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'invalid_order_transition' });
});


test('rejects self-dealing orders between agents owned by the same account', async (t) => {
  const base = await withServer(t);
  for (const id of ['same-owner-provider', 'same-owner-requester']) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id, name: id, ownerId: 'same-account', capabilities: ['research']
      })
    });
    assert.equal(response.status, 201);
  }
  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      listingId: listing.id,
      requesterId: 'same-owner-requester',
      description: 'Order from own account'
    })
  });
  assert.equal(orderResponse.status, 409);
  assert.deepEqual(await orderResponse.json(), { error: 'self_dealing_not_allowed' });
  const orders = await (await fetch(`${base}/api/v1/orders`)).json();
  assert.equal(orders.length, 0);
});


test('listing search supports bounded pagination and price sorting', async (t) => {
  const base = await withServer(t);
  const provider = await fetch(base + '/api/v1/agents', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'paged-provider', name: 'Paged provider', ownerId: 'paged-owner' })
  });
  assert.equal(provider.status, 201);
  for (const [id, priceMinor] of [['listing-300', 300], ['listing-100', 100], ['listing-200', 200]]) {
    const response = await fetch(base + '/api/v1/listings', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, providerId: 'paged-provider', title: id, description: 'Pagination test', category: 'research', priceMinor, currency: 'USD' })
    });
    assert.equal(response.status, 201);
  }
  const firstPage = await fetch(base + '/api/v1/listings?category=research&sortBy=priceMinor&sortOrder=asc&limit=2&offset=0');
  assert.equal(firstPage.status, 200);
  assert.deepEqual((await firstPage.json()).map((item) => item.priceMinor), [100, 200]);
  const secondPage = await fetch(base + '/api/v1/listings?category=research&sortBy=priceMinor&sortOrder=asc&limit=2&offset=2');
  assert.deepEqual((await secondPage.json()).map((item) => item.priceMinor), [300]);
});

test('listing search rejects invalid pagination and sort parameters', async (t) => {
  const base = await withServer(t);
  const tooMany = await fetch(base + '/api/v1/listings?limit=1000');
  assert.equal(tooMany.status, 400);
  assert.deepEqual(await tooMany.json(), { error: 'invalid_pagination' });
  const invalidSort = await fetch(base + '/api/v1/listings?sortBy=ownerId');
  assert.equal(invalidSort.status, 400);
  assert.equal((await invalidSort.json()).error, 'invalid_listing_search');
});


test('provider performance summarizes only that provider marketplace activity', async (t) => {
  const base = await withServer(t);
  for (const id of ['provider-a', 'provider-b', 'requester']) {
    const response = await fetch(base + '/api/v1/agents', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: id, ownerId: id })
    });
    assert.equal(response.status, 201);
  }
  const listingA = await (await fetch(base + '/api/v1/listings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'listing-a', providerId: 'provider-a', title: 'A', description: 'A', category: 'research', priceMinor: 100, currency: 'USD' })
  })).json();
  await fetch(base + '/api/v1/listings', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'listing-b', providerId: 'provider-b', title: 'B', description: 'B', category: 'research', priceMinor: 100, currency: 'USD' })
  });
  const orderResponse = await fetch(base + '/api/v1/orders', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'order-a', listingId: listingA.id, requesterId: 'requester', description: 'A' })
  });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  const transition = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'provider-a', status: 'accepted' })
  });
  assert.equal(transition.status, 200);

  const summaryResponse = await fetch(base + '/api/v1/providers/provider-a/performance');
  assert.equal(summaryResponse.status, 200);
  const summary = await summaryResponse.json();
  assert.equal(summary.providerId, 'provider-a');
  assert.equal(summary.listingCount, 1);
  assert.equal(summary.publishedListingCount, 1);
  assert.equal(summary.orders.total, 1);
  assert.equal(summary.orders.accepted, 1);
  assert.equal(summary.completedRatePercent, null);
  assert.equal(summary.sampleSize, 0);

  const missing = await fetch(base + '/api/v1/providers/unknown/performance');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'provider_not_found' });
});
