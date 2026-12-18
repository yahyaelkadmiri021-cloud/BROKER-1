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


test('marketplace listings expose searchable capabilities, availability, tags, and terms', async (t) => {
  const base = await withServer(t);
  for (const id of ['metadata-provider', 'metadata-requester']) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: id, ownerId: id, capabilities: ['research'] })
    });
    assert.equal(response.status, 201);
  }

  const created = await fetch(`${base}/api/v1/listings`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'metadata-provider', title: 'Global supplier research',
      description: 'Verified market research for procurement agents',
      category: 'research', priceMinor: 4200, currency: 'usd', deliveryDays: 3,
      capabilities: ['supplier-sourcing', 'market-analysis', 'supplier-sourcing'],
      availability: 'limited', terms: 'One revision included',
      tags: ['global', 'procurement']
    })
  });
  assert.equal(created.status, 201);
  const listing = await created.json();
  assert.deepEqual(listing.capabilities, ['supplier-sourcing', 'market-analysis']);
  assert.equal(listing.availability, 'limited');
  assert.equal(listing.terms, 'One revision included');
  assert.deepEqual(listing.tags, ['global', 'procurement']);

  const capabilitySearch = await fetch(`${base}/api/v1/listings?capability=supplier-sourcing`);
  assert.equal(capabilitySearch.status, 200);
  assert.equal((await capabilitySearch.json()).length, 1);

  const tagSearch = await fetch(`${base}/api/v1/listings?q=procurement`);
  assert.equal((await tagSearch.json()).length, 1);

  const availabilitySearch = await fetch(`${base}/api/v1/listings?availability=available`);
  assert.equal((await availabilitySearch.json()).length, 0);
});

test('rejects invalid marketplace listing metadata', async (t) => {
  const base = await withServer(t);
  await fetch(`${base}/api/v1/agents`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'invalid-metadata-provider', name: 'Provider', ownerId: 'owner' })
  });
  const response = await fetch(`${base}/api/v1/listings`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'invalid-metadata-provider', title: 'Invalid listing',
      description: 'Invalid metadata', category: 'research',
      priceMinor: 100, currency: 'USD', availability: 'maybe'
    })
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { error: 'invalid_request', message: 'availability must be available, limited, or unavailable' });
});


test('compares two to five published marketplace listings in requested order', async (t) => {
  const base = await withServer(t);
  const agentResponse = await fetch(`${base}/api/v1/agents`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'compare-provider', name: 'Compare Provider', ownerId: 'compare-owner' })
  });
  assert.equal(agentResponse.status, 201);

  const ids = [];
  for (const [title, priceMinor, availability] of [
    ['Fast research', 3000, 'available'],
    ['Deep research', 5000, 'limited']
  ]) {
    const response = await fetch(`${base}/api/v1/listings`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: 'compare-provider', title, description: title,
        category: 'research', priceMinor, currency: 'USD',
        capabilities: ['market-analysis'], availability
      })
    });
    assert.equal(response.status, 201);
    ids.push((await response.json()).id);
  }

  const response = await fetch(`${base}/api/v1/listings/compare?ids=${ids.join(",")}`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.listings.map((item) => item.id), ids);
  assert.deepEqual(result.listings.map((item) => item.priceMinor), [3000, 5000]);
  assert.deepEqual(result.listings.map((item) => item.availability), ['available', 'limited']);
  assert.deepEqual(result.listings[0].capabilities, ['market-analysis']);
});

test('rejects invalid listing comparison IDs and hides missing listings', async (t) => {
  const base = await withServer(t);
  const tooFew = await fetch(`${base}/api/v1/listings/compare?ids=one`);
  assert.equal(tooFew.status, 400);
  assert.deepEqual(await tooFew.json(), {
    error: 'invalid_comparison_ids', message: 'Provide 2–5 unique listing IDs.'
  });

  const duplicates = await fetch(`${base}/api/v1/listings/compare?ids=one,one`);
  assert.equal(duplicates.status, 400);

  const missing = await fetch(`${base}/api/v1/listings/compare?ids=one,two`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'listing_not_found' });
});


test('rejects orders for listings marked unavailable', async (t) => {
  const base = await withServer(t);
  for (const id of ['unavailable-provider', 'unavailable-requester']) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: id, ownerId: id })
    });
    assert.equal(response.status, 201);
  }

  const listingResponse = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'unavailable-provider',
      title: 'Temporarily unavailable service',
      description: 'This service cannot accept new orders',
      category: 'research',
      priceMinor: 1200,
      currency: 'USD',
      availability: 'unavailable'
    })
  });
  assert.equal(listingResponse.status, 201);
  const listing = await listingResponse.json();

  const orderResponse = await fetch(`${base}/api/v1/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      listingId: listing.id,
      requesterId: 'unavailable-requester',
      description: 'Attempt to order unavailable service'
    })
  });
  assert.equal(orderResponse.status, 409);
  assert.deepEqual(await orderResponse.json(), { error: 'listing_unavailable' });

  const orders = await (await fetch(`${base}/api/v1/orders`)).json();
  assert.equal(orders.length, 0);
});


test('supplier discovery supports bounded deterministic pagination and preserves legacy responses', async (t) => {
  const base = await withServer(t);
  const supplierIds = ['supplier-zeta', 'supplier-alpha', 'supplier-delta', 'supplier-beta'];
  for (const id of supplierIds) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id, name: id, ownerId: id,
        supplierProfile: {
          country: 'Morocco', countryCode: 'MA', type: 'manufacturer',
          categories: ['textiles'], currencies: ['MAD', 'EUR'], status: 'published'
        }
      })
    });
    assert.equal(response.status, 201);
  }

  const first = await (await fetch(`${base}/api/v1/suppliers?country=MA&category=textiles&limit=2`)).json();
  const second = await (await fetch(`${base}/api/v1/suppliers?country=MA&category=textiles&limit=2&offset=2`)).json();
  assert.equal(first.pagination.limit, 2);
  assert.equal(first.pagination.offset, 0);
  assert.equal(first.pagination.total, 4);
  assert.equal(first.items.length, 2);
  assert.equal(second.items.length, 2);
  assert.deepEqual(first.items.map((item) => item.id), ['supplier-alpha', 'supplier-beta']);
  assert.deepEqual(second.items.map((item) => item.id), ['supplier-delta', 'supplier-zeta']);
  assert.equal(first.pagination.hasNextPage, true);
  assert.equal(first.pagination.nextOffset, 2);
  assert.equal(second.pagination.hasPreviousPage, true);
  assert.equal(second.pagination.hasNextPage, false);
  assert.equal(second.pagination.nextOffset, null);

  const legacy = await (await fetch(`${base}/api/v1/suppliers?country=MA`)).json();
  assert.ok(Array.isArray(legacy));
  assert.equal(legacy.length, 4);

  const empty = await (await fetch(`${base}/api/v1/suppliers?limit=2&offset=20`)).json();
  assert.equal(empty.items.length, 0);
  assert.equal(empty.pagination.total, 4);

  for (const query of ['?limit=0', '?limit=101', '?limit=1.5', '?offset=-1', '?offset=abc', '?offset=1000001']) {
    const response = await fetch(`${base}/api/v1/suppliers${query}`);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: 'invalid_pagination', message: 'limit must be 1–100 and offset must be 0–1000000.'
    });
  }
});

test('agent and listing discovery support bounded limit/offset pagination without changing legacy responses', async (t) => {
  const base = await withServer(t);
  for (const id of ['page-provider', 'page-requester', 'page-agent-3', 'page-agent-4']) {
    const response = await fetch(`${base}/api/v1/agents`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, name: id, ownerId: id, capabilities: ['research'] })
    });
    assert.equal(response.status, 201);
  }

  const agentOffsetZero = await (await fetch(`${base}/api/v1/agents?capability=research&limit=2&offset=0`)).json();
  const agentOffsetTwo = await (await fetch(`${base}/api/v1/agents?capability=research&limit=2&offset=2`)).json();
  assert.equal(agentOffsetZero.pagination.limit, 2);
  assert.equal(agentOffsetZero.pagination.offset, 0);
  assert.equal(agentOffsetZero.pagination.total, 4);
  assert.equal(agentOffsetZero.items.length, 2);
  assert.equal(agentOffsetTwo.items.length, 2);
  assert.equal(agentOffsetZero.pagination.hasNextPage, true);
  assert.equal(agentOffsetZero.pagination.nextOffset, 2);
  assert.equal(agentOffsetTwo.pagination.hasPreviousPage, true);
  assert.equal(agentOffsetTwo.pagination.hasNextPage, false);
  assert.equal(new Set([...agentOffsetZero.items, ...agentOffsetTwo.items].map((item) => item.id)).size, 4);

  const emptyAgentPage = await (await fetch(`${base}/api/v1/agents?limit=2&offset=20`)).json();
  assert.equal(emptyAgentPage.items.length, 0);
  assert.equal(emptyAgentPage.pagination.total, 4);
  assert.equal(emptyAgentPage.pagination.hasNextPage, false);

  const legacyAgents = await (await fetch(`${base}/api/v1/agents`)).json();
  assert.ok(Array.isArray(legacyAgents));

  for (const [index, title] of ['Page listing one', 'Page listing two', 'Page listing three'].entries()) {
    const response = await fetch(`${base}/api/v1/listings`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        providerId: 'page-provider', title, description: title, category: 'research',
        priceMinor: 1000 + index, currency: 'USD'
      })
    });
    assert.equal(response.status, 201);
  }
  const listingOffsetZero = await (await fetch(`${base}/api/v1/listings?category=research&limit=2&offset=0`)).json();
  const listingOffsetTwo = await (await fetch(`${base}/api/v1/listings?category=research&limit=2&offset=2`)).json();
  assert.equal(listingOffsetZero.pagination.total, 3);
  assert.equal(listingOffsetZero.items.length, 2);
  assert.equal(listingOffsetTwo.items.length, 1);
  assert.equal(listingOffsetTwo.pagination.hasNextPage, false);
  assert.equal(listingOffsetTwo.pagination.nextOffset, null);

  const emptyListingPage = await (await fetch(`${base}/api/v1/listings?limit=2&offset=50`)).json();
  assert.equal(emptyListingPage.items.length, 0);
  assert.equal(emptyListingPage.pagination.total, 3);

  const legacyListings = await (await fetch(`${base}/api/v1/listings`)).json();
  assert.ok(Array.isArray(legacyListings));

  for (const query of ['?limit=0', '?limit=101', '?limit=1.5', '?offset=-1', '?offset=abc', '?offset=1000001']) {
    const agentResponse = await fetch(`${base}/api/v1/agents${query}`);
    assert.equal(agentResponse.status, 400);
    assert.deepEqual(await agentResponse.json(), {
      error: 'invalid_pagination', message: 'limit must be 1–100 and offset must be 0–1000000.'
    });
    const listingResponse = await fetch(`${base}/api/v1/listings${query}`);
    assert.equal(listingResponse.status, 400);
  }
});
