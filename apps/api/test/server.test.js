import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

test('health endpoint returns service status', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', service: 'broker-api' });
});

test('metadata endpoint describes the current API foundation', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/meta`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: 'BROKER', version: '0.1.0', status: 'mvp-foundation' });
});


test('serves the dashboard and API with restrictive security headers', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const [path, expectedType] of [
    ['/', 'text/html'],
    ['/app.js', 'text/javascript'],
    ['/styles.css', 'text/css'],
    ['/api/v1/meta', 'application/json']
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', new RegExp(expectedType));
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(response.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.match(response.headers.get('content-security-policy') ?? '', /object-src 'none'/);
    assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  }
});


test('rejects malformed and oversized JSON bodies with safe status codes', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const malformed = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not-json'
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'invalid_json' });

  const oversized = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'x'.repeat(1_000_001)
  });
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: 'request_body_too_large' });
});

test('does not expose unexpected internal error messages to API clients', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.refresh = () => { throw new Error('private sqlite path /srv/private/broker.sqlite'); };
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'internal_server_error' });
});

test('validation errors remain client errors with a safe message', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'not-an-email', password: 'valid-password-123' })
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    error: 'invalid_request',
    message: 'a valid email is required'
  });
});

test('supplier onboarding creates private supplier records and draft offers', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const supplierResponse = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownerId: 'owner-1', name: 'Atlas Repairs', category: 'home-services', countryCode: 'MA', serviceAreas: ['Ben Guerir'] })
  });
  assert.equal(supplierResponse.status, 201);
  const supplier = await supplierResponse.json();
  assert.equal(supplier.verificationStatus, 'unverified');
  assert.equal(supplier.status, 'pending_review');

  const offerResponse = await fetch(base + '/api/v1/offers', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      supplierId: supplier.id, title: 'Electrical repair', description: 'On-site electrical repair',
      category: 'home-services', offerType: 'physical_service', priceMinor: 15000, currency: 'MAD',
      fulfillmentType: 'local_service', serviceAreas: ['Ben Guerir']
    })
  });
  assert.equal(offerResponse.status, 201);
  const offer = await offerResponse.json();
  assert.equal(offer.status, 'draft');

  const hidden = await fetch(base + '/api/v1/offers');
  assert.equal(hidden.status, 200);
  assert.deepEqual(await hidden.json(), []);

  const prematurePublish = await fetch(base + `/api/v1/offers/${offer.id}/publish`, { method: 'POST' });
  assert.equal(prematurePublish.status, 403);
});

test('only an owner can publish offers after supplier verification', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.suppliers.set('supplier-verified', {
    id: 'supplier-verified', ownerId: 'owner-verified', name: 'Verified Supplier',
    category: 'digital', verificationStatus: 'verified', status: 'active'
  });
  store.offers.set('offer-ready', {
    id: 'offer-ready', supplierId: 'supplier-verified', title: 'Design service',
    description: 'Digital design', category: 'design', offerType: 'digital_service',
    priceMinor: 10000, currency: 'MAD', availabilityStatus: 'supplier_confirmed',
    fulfillmentType: 'digital_delivery', serviceAreas: [], shippingCountries: [], status: 'draft'
  });
  const { issueToken } = await import('../src/auth.js');
  const secret = 'test-secret-that-is-long-enough-for-broker-auth';
  const ownerUser = { id: 'owner-verified', email: 'owner@example.com', role: 'member' };
  const otherUser = { id: 'other-user', email: 'other@example.com', role: 'member' };
  store.users.set(ownerUser.id, ownerUser);
  store.users.set(otherUser.id, otherUser);
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const unauthorized = await fetch(base + '/api/v1/offers/offer-ready/publish', { method: 'POST' });
  assert.equal(unauthorized.status, 401);

  const forbidden = await fetch(base + '/api/v1/offers/offer-ready/publish', {
    method: 'POST', headers: { authorization: 'Bearer ' + issueToken(otherUser, secret) }
  });
  assert.equal(forbidden.status, 403);

  const published = await fetch(base + '/api/v1/offers/offer-ready/publish', {
    method: 'POST', headers: { authorization: 'Bearer ' + issueToken(ownerUser, secret) }
  });
  assert.equal(published.status, 200);
  assert.equal((await published.json()).status, 'published');

  const visible = await fetch(base + '/api/v1/offers', { headers: { authorization: 'Bearer ' + issueToken(ownerUser, secret) } });
  assert.equal(visible.status, 200);
  assert.equal((await visible.json()).length, 1);
});

test('creates supplier-backed quotes and approval tokens bound to the principal and agent', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const owner = { id: 'buyer-1', email: 'buyer@example.com', role: 'member' };
  const otherBuyer = { id: 'buyer-2', email: 'other-buyer@example.com', role: 'member' };
  const supplierOwner = { id: 'supplier-owner', email: 'supplier@example.com', role: 'member' };
  const secret = 'quote-test-secret-that-is-at-least-thirty-two';
  store.users.set(owner.id, owner);
  store.users.set(supplierOwner.id, supplierOwner);
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: owner.id, name: 'Buyer Agent', status: 'active', capabilities: ['procurement'] });
  store.suppliers.set('supplier-1', {
    id: 'supplier-1', ownerId: 'supplier-owner', name: 'Verified Shop',
    verificationStatus: 'verified', status: 'active'
  });
  store.offers.set('offer-live', {
    id: 'offer-live', supplierId: 'supplier-1', title: 'Office paper',
    description: 'A4 paper pack', category: 'office', offerType: 'product',
    priceMinor: 2500, currency: 'MAD', availabilityStatus: 'supplier_confirmed',
    fulfillmentType: 'dropship', priceValidUntil: '2027-01-01T00:00:00.000Z',
    terms: 'Supplier confirms before dispatch', returnPolicy: 'Returns within 7 days',
    serviceAreas: [], shippingCountries: ['MA'], status: 'published'
  });
  store.offers.set('offer-cached', {
    ...store.offers.get('offer-live'), id: 'offer-cached', availabilityStatus: 'cached'
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(owner, secret) };

  const quoteResponse = await fetch(base + '/api/v1/quotes', {
    method: 'POST', headers,
    body: JSON.stringify({ offerId: 'offer-live', agentId: 'buyer-agent', quantity: 4 })
  });
  assert.equal(quoteResponse.status, 201);
  const quote = await quoteResponse.json();
  assert.equal(quote.totalMinor, 10000);
  assert.equal(quote.status, 'ready_for_approval');

  const approvalResponse = await fetch(base + '/api/v1/approvals', {
    method: 'POST', headers,
    body: JSON.stringify({ quoteId: quote.id, maxTotalMinor: 10000, currency: 'MAD' })
  });
  assert.equal(approvalResponse.status, 201);
  const approval = await approvalResponse.json();
  assert.equal(approval.status, 'authorized');
  assert.equal(approval.quoteId, quote.id);
  assert.equal(approval.agentId, 'buyer-agent');

  const orderResponse = await fetch(base + '/api/v1/orders', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'quote-order-0001' },
    body: JSON.stringify({ quoteId: quote.id, approvalId: approval.id })
  });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  assert.equal(order.status, 'requested');
  assert.equal(order.budgetMinor, 10000);
  assert.equal(order.supplierId, 'supplier-1');

  store.quotes.set(quote.id, { ...quote, expiresAt: '2000-01-01T00:00:00.000Z' });
  const replayResponse = await fetch(base + '/api/v1/orders', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'quote-order-0001' },
    body: JSON.stringify({ quoteId: quote.id, approvalId: approval.id })
  });
  assert.equal(replayResponse.status, 200);
  const replay = await replayResponse.json();
  assert.equal(replay.id, order.id);
  assert.equal(replay.idempotentReplay, true);

  const changedQuoteReplay = await fetch(base + '/api/v1/orders', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'quote-order-0001' },
    body: JSON.stringify({ quoteId: 'different-quote-id', approvalId: approval.id })
  });
  assert.equal(changedQuoteReplay.status, 409);
  assert.equal((await changedQuoteReplay.json()).error, 'idempotency_conflict');

  const changedApprovalReplay = await fetch(base + '/api/v1/orders', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'quote-order-0001' },
    body: JSON.stringify({ quoteId: quote.id, approvalId: 'different-approval-id' })
  });
  assert.equal(changedApprovalReplay.status, 409);
  assert.equal((await changedApprovalReplay.json()).error, 'idempotency_conflict');

  store.users.set(otherBuyer.id, otherBuyer);
  const crossAccountReplay = await fetch(base + '/api/v1/orders', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + issueToken(otherBuyer, secret),
      'idempotency-key': 'quote-order-0001'
    },
    body: JSON.stringify({ quoteId: quote.id, approvalId: approval.id })
  });
  assert.equal(crossAccountReplay.status, 403);
  assert.equal((await crossAccountReplay.json()).error, 'quote_not_owned_by_user');

  const reusedApproval = await fetch(base + '/api/v1/orders', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'quote-order-0002' },
    body: JSON.stringify({ quoteId: quote.id, approvalId: approval.id })
  });
  assert.equal(reusedApproval.status, 409);

  const supplierHeaders = {
    'content-type': 'application/json',
    authorization: 'Bearer ' + issueToken(supplierOwner, secret)
  };
  const supplierAccept = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', status: 'accepted' })
  });
  assert.equal(supplierAccept.status, 200);
  assert.equal((await supplierAccept.json()).status, 'accepted');

  const supplierCannotCancel = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', status: 'cancelled' })
  });
  assert.equal(supplierCannotCancel.status, 403);

  const supplierProgress = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', status: 'in_progress' })
  });
  assert.equal(supplierProgress.status, 200);

  const supplierDelivered = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', status: 'delivered' })
  });
  assert.equal(supplierDelivered.status, 200);

  const buyerCompleted = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers,
    body: JSON.stringify({ actorId: 'buyer-agent', status: 'completed' })
  });
  assert.equal(buyerCompleted.status, 200);
  assert.equal((await buyerCompleted.json()).status, 'completed');

  const cachedQuoteResponse = await fetch(base + '/api/v1/quotes', {
    method: 'POST', headers,
    body: JSON.stringify({ offerId: 'offer-cached', agentId: 'buyer-agent' })
  });
  assert.equal(cachedQuoteResponse.status, 201);
  const cachedQuote = await cachedQuoteResponse.json();
  assert.equal(cachedQuote.status, 'supplier_confirmation_required');

  const rejectedApproval = await fetch(base + '/api/v1/approvals', {
    method: 'POST', headers,
    body: JSON.stringify({ quoteId: cachedQuote.id, maxTotalMinor: cachedQuote.totalMinor, currency: 'MAD' })
  });
  assert.equal(rejectedApproval.status, 422);
});

test('supplier verification is restricted to authenticated administrators', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const admin = { id: 'admin-1', email: 'admin@example.com', role: 'admin' };
  const member = { id: 'member-1', email: 'member@example.com', role: 'member' };
  const secret = 'supplier-admin-test-secret-with-more-than-32';
  store.users.set(admin.id, admin);
  store.users.set(member.id, member);
  store.suppliers.set('supplier-pending', {
    id: 'supplier-pending', ownerId: 'supplier-owner', name: 'Pending Supplier',
    category: 'logistics', verificationStatus: 'unverified', status: 'pending_review'
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const forbidden = await fetch(base + '/api/v1/suppliers/supplier-pending/verify', {
    method: 'POST', headers: { authorization: 'Bearer ' + issueToken(member, secret) }
  });
  assert.equal(forbidden.status, 403);

  const verified = await fetch(base + '/api/v1/suppliers/supplier-pending/verify', {
    method: 'POST', headers: { authorization: 'Bearer ' + issueToken(admin, secret) }
  });
  assert.equal(verified.status, 200);
  const supplier = await verified.json();
  assert.equal(supplier.verificationStatus, 'verified');
  assert.equal(supplier.status, 'active');
});



test('procurement quotes, approvals, and orders stay scoped to the authenticated owner', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const owner = { id: 'procurement-owner', email: 'owner@example.com', role: 'member' };
  const other = { id: 'procurement-other', email: 'other@example.com', role: 'member' };
  const secret = 'procurement-visibility-test-secret-at-least-32';
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  store.agents.set('procurement-agent', { id: 'procurement-agent', ownerId: owner.id });
  store.suppliers.set('procurement-supplier', { id: 'procurement-supplier', ownerId: 'supplier-owner' });
  store.quotes.set('private-quote', {
    id: 'private-quote', principalId: owner.id, agentId: 'procurement-agent',
    offerId: 'offer-1', supplierId: 'procurement-supplier', totalMinor: 5000,
    currency: 'MAD', status: 'ready_for_approval', expiresAt: '2027-01-01T00:00:00.000Z'
  });
  store.approvals.set('private-approval', {
    id: 'private-approval', principalId: owner.id, agentId: 'procurement-agent',
    quoteId: 'private-quote', maxTotalMinor: 5000, currency: 'MAD', status: 'authorized'
  });
  store.orders.set('private-order', {
    id: 'private-order', requesterId: 'procurement-agent',
    providerId: 'procurement-supplier', quoteId: 'private-quote'
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ownerHeaders = { authorization: 'Bearer ' + issueToken(owner, secret) };
  const otherHeaders = { authorization: 'Bearer ' + issueToken(other, secret) };

  assert.equal((await fetch(base + '/api/v1/quotes/private-quote')).status, 401);
  assert.equal((await fetch(base + '/api/v1/approvals/private-approval')).status, 401);
  assert.equal((await fetch(base + '/api/v1/orders')).status, 401);
  assert.equal((await fetch(base + '/api/v1/quotes/private-quote', { headers: ownerHeaders })).status, 200);
  const hiddenQuote = await fetch(base + '/api/v1/quotes/private-quote', { headers: otherHeaders });
  assert.equal(hiddenQuote.status, 403);

  assert.equal((await fetch(base + '/api/v1/approvals/private-approval', { headers: ownerHeaders })).status, 200);
  const hiddenApproval = await fetch(base + '/api/v1/approvals/private-approval', { headers: otherHeaders });
  assert.equal(hiddenApproval.status, 403);

  const ownerOrders = await fetch(base + '/api/v1/orders', { headers: ownerHeaders });
  assert.equal(ownerOrders.status, 200);
  assert.deepEqual((await ownerOrders.json()).map((order) => order.id), ['private-order']);
  const otherOrders = await fetch(base + '/api/v1/orders', { headers: otherHeaders });
  assert.equal(otherOrders.status, 200);
  assert.deepEqual(await otherOrders.json(), []);
});
