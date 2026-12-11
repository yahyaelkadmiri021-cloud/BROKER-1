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
  assert.deepEqual(await response.json(), {
    status: 'ok',
    service: 'broker-api',
    workers: {
      activeCount: 0,
      staleCount: 0,
      lastHeartbeatAt: null,
      staleAfterMs: 30000
    }
  });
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



test('registration audit event is attributed to the newly created account', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  const secret = 'registration-audit-test-secret-at-least-32-characters';
  const server = createApiServer({ store, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'new-member@example.com', password: 'correct-horse-battery-123' })
  });
  assert.equal(response.status, 201);
  const payload = await response.json();
  const event = [...store.audit.values()].find((item) => item.action === 'account.registered');
  assert.ok(event);
  assert.equal(event.userId, payload.user.id);
  assert.equal(event.entityId, payload.user.id);
  assert.equal(payload.user.role, 'member');
});



test('audit feed is private to each member and visible across tenants only to admins', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'audit-tenant-isolation-test-secret-32-characters';
  const memberA = { id: 'audit-member-a', email: 'a@example.com', role: 'member' };
  const memberB = { id: 'audit-member-b', email: 'b@example.com', role: 'member' };
  const admin = { id: 'audit-admin', email: 'admin@example.com', role: 'admin' };
  for (const user of [memberA, memberB, admin]) store.users.set(user.id, user);
  for (const [id, userId] of [['event-a', memberA.id], ['event-b', memberB.id], ['event-admin', admin.id]]) {
    store.audit.set(id, { id, userId, action: 'test.event', entityType: 'test', entityId: id, details: {}, createdAt: '2026-12-09T00:00:00.000Z' });
  }

  const server = createApiServer({ store, requireAuth: false, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}/api/v1/audit`;
  const getAudit = (user) => fetch(base, { headers: { authorization: 'Bearer ' + issueToken(user, secret) } });

  assert.equal((await fetch(base)).status, 401);
  const memberResponse = await getAudit(memberA);
  assert.equal(memberResponse.status, 200);
  assert.deepEqual((await memberResponse.json()).map((event) => event.id), ['event-a']);

  const adminResponse = await getAudit(admin);
  assert.equal(adminResponse.status, 200);
  assert.deepEqual((await adminResponse.json()).map((event) => event.id), ['event-admin', 'event-b', 'event-a']);
});


test('health endpoint reports worker availability without exposing worker identifiers', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.startWorker('private-worker-id');
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
  const health = await response.json();
  assert.equal(response.status, 200);
  assert.equal(health.status, 'ok');
  assert.equal(health.workers.activeCount, 1);
  assert.equal(health.workers.staleCount, 0);
  assert.equal('workerId' in health.workers, false);
  assert.equal(JSON.stringify(health).includes('private-worker-id'), false);
});

test('supplier onboarding creates private supplier records and draft offers', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const owner = { id: 'owner-1', email: 'owner@example.com', role: 'member' };
  store.users.set(owner.id, owner);
  const secret = 'supplier-onboarding-test-secret-at-least-32';
  const authHeaders = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(owner, secret) };
  const server = createApiServer({ store, requireAuth: false, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const supplierResponse = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers: authHeaders,
    body: JSON.stringify({ name: 'Atlas Repairs', category: 'home-services', countryCode: 'MA', serviceAreas: ['Ben Guerir'] })
  });
  assert.equal(supplierResponse.status, 201);
  const supplier = await supplierResponse.json();
  assert.equal(supplier.verificationStatus, 'unverified');
  assert.equal(supplier.status, 'pending_review');

  const publicSuppliers = await fetch(base + '/api/v1/suppliers');
  assert.equal(publicSuppliers.status, 200);
  assert.deepEqual(await publicSuppliers.json(), []);

  store.suppliers.set('supplier-public', {
    id: 'supplier-public', ownerId: 'another-owner', name: 'Verified Public Supplier',
    category: 'home-services', verificationStatus: 'verified', status: 'active'
  });
  const publicAfterVerification = await fetch(base + '/api/v1/suppliers');
  assert.deepEqual((await publicAfterVerification.json()).map((item) => item.id), ['supplier-public']);

  const offerResponse = await fetch(base + '/api/v1/offers', {
    method: 'POST', headers: authHeaders,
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

test('supplier offer management is owner-scoped and supports safe price, availability, and pause updates', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'supplier-offer-management-secret-32-characters';
  const owner = { id: 'supplier-owner', email: 'owner@example.com', role: 'member' };
  const outsider = { id: 'supplier-outsider', email: 'outsider@example.com', role: 'member' };
  store.users.set(owner.id, owner);
  store.users.set(outsider.id, outsider);
  store.suppliers.set('managed-supplier', {
    id: 'managed-supplier', ownerId: owner.id, name: 'Managed Supplier', category: 'goods',
    verificationStatus: 'verified', status: 'active'
  });
  store.offers.set('managed-offer', {
    id: 'managed-offer', supplierId: 'managed-supplier', title: 'Copper cable',
    description: 'Electrical cable', category: 'electrical', offerType: 'product',
    priceMinor: 12000, currency: 'MAD', availabilityStatus: 'supplier_confirmed',
    fulfillmentType: 'supplier_direct', serviceAreas: [], shippingCountries: ['MA'],
    priceValidUntil: '2027-01-01T00:00:00.000Z', terms: '', returnPolicy: '',
    status: 'published', createdAt: '2026-12-01T00:00:00.000Z'
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ownerHeaders = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(owner, secret) };
  const outsiderHeaders = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(outsider, secret) };

  assert.equal((await fetch(base + '/api/v1/offers/managed-offer', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ priceMinor: 15000 })
  })).status, 401);
  assert.equal((await fetch(base + '/api/v1/offers/managed-offer', {
    method: 'PATCH', headers: outsiderHeaders, body: JSON.stringify({ priceMinor: 15000 })
  })).status, 403);
  assert.equal((await fetch(base + '/api/v1/offers/managed-offer', {
    method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ priceMinor: -1 })
  })).status, 422);
  assert.equal((await fetch(base + '/api/v1/offers/managed-offer', {
    method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ supplierId: 'other-supplier' })
  })).status, 422);

  const updated = await fetch(base + '/api/v1/offers/managed-offer', {
    method: 'PATCH', headers: ownerHeaders,
    body: JSON.stringify({ priceMinor: 15000, availabilityStatus: 'supplier_confirmed', priceValidUntil: '2027-02-01T00:00:00.000Z' })
  });
  assert.equal(updated.status, 200);
  const updatedOffer = await updated.json();
  assert.equal(updatedOffer.priceMinor, 15000);
  assert.equal(updatedOffer.supplierId, 'managed-supplier');
  assert.equal(updatedOffer.status, 'published');

  const paused = await fetch(base + '/api/v1/offers/managed-offer', {
    method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ status: 'paused' })
  });
  assert.equal(paused.status, 200);
  assert.equal((await paused.json()).status, 'paused');
  assert.deepEqual(await (await fetch(base + '/api/v1/offers', { headers: { authorization: ownerHeaders.authorization } })).json(), []);

  const republished = await fetch(base + '/api/v1/offers/managed-offer', {
    method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ status: 'published' })
  });
  assert.equal(republished.status, 200);
  assert.equal((await republished.json()).status, 'published');
  assert.equal(store.audit.size >= 3, true);
});

test('creates supplier-backed quotes and approval tokens bound to the principal and agent', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const owner = { id: 'buyer-1', email: 'buyer@example.com', role: 'member' };
  const supplierOwner = { id: 'supplier-owner', email: 'supplier@example.com', role: 'member' };
  const admin = { id: 'admin-1', email: 'admin@example.com', role: 'admin' };
  const secret = 'quote-test-secret-that-is-at-least-thirty-two';
  store.users.set(owner.id, owner);
  store.users.set(supplierOwner.id, supplierOwner);
  store.users.set(admin.id, admin);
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
  const server = createApiServer({ store, requireAuth: true, authSecret: secret, supplierResponseSlaMs: 60_000 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(owner, secret) };

  store.agents.set('supplier-owned-agent', {
    id: 'supplier-owned-agent', ownerId: supplierOwner.id,
    name: 'Supplier Agent', status: 'active', capabilities: ['procurement']
  });
  const selfDealQuote = await fetch(base + '/api/v1/quotes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(supplierOwner, secret) },
    body: JSON.stringify({ offerId: 'offer-live', agentId: 'supplier-owned-agent', quantity: 1 })
  });
  assert.equal(selfDealQuote.status, 409);
  assert.equal((await selfDealQuote.json()).error, 'self_dealing_not_allowed');

  const quoteResponse = await fetch(base + '/api/v1/quotes', {
    method: 'POST', headers,
    body: JSON.stringify({ offerId: 'offer-live', agentId: 'buyer-agent', quantity: 4 })
  });
  assert.equal(quoteResponse.status, 201);
  const quote = await quoteResponse.json();
  assert.equal(quote.totalMinor, 10000);
  assert.equal(quote.status, 'ready_for_approval');

  store.offers.set('offer-live', { ...store.offers.get('offer-live'), priceMinor: 3000 });
  const staleApprovalResponse = await fetch(base + '/api/v1/approvals', {
    method: 'POST', headers,
    body: JSON.stringify({ quoteId: quote.id, maxTotalMinor: 10000, currency: 'MAD' })
  });
  assert.equal(staleApprovalResponse.status, 409);
  assert.equal((await staleApprovalResponse.json()).error, 'offer_terms_changed_since_quote');
  store.offers.set('offer-live', { ...store.offers.get('offer-live'), priceMinor: 2500 });

  store.offers.set('offer-stock', {
    ...store.offers.get('offer-live'), id: 'offer-stock',
    inventory: { quantityOnHand: 10, reservedQuantity: 0, availableQuantity: 10 }
  });
  const stockQuoteResponse = await fetch(base + '/api/v1/quotes', {
    method: 'POST', headers,
    body: JSON.stringify({ offerId: 'offer-stock', agentId: 'buyer-agent', quantity: 4 })
  });
  assert.equal(stockQuoteResponse.status, 201);
  const stockQuote = await stockQuoteResponse.json();
  assert.equal(store.updateOfferInventory({
    offerId: 'offer-stock', inventory: { quantityOnHand: 2, updatedBy: supplierOwner.id }
  }).status, 'updated');
  const insufficientStockApproval = await fetch(base + '/api/v1/approvals', {
    method: 'POST', headers,
    body: JSON.stringify({ quoteId: stockQuote.id, maxTotalMinor: stockQuote.totalMinor, currency: 'MAD' })
  });
  assert.equal(insufficientStockApproval.status, 409);
  assert.equal((await insufficientStockApproval.json()).error, 'offer_inventory_changed_since_quote');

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
  assert.equal(order.unitPriceMinor, quote.unitPriceMinor);
  assert.equal(order.totalMinor, quote.totalMinor);
  assert.equal(order.terms, quote.terms);
  assert.equal(order.returnPolicy, quote.returnPolicy);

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

  const reusedApproval = await fetch(base + '/api/v1/orders', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'quote-order-0002' },
    body: JSON.stringify({ quoteId: quote.id, approvalId: approval.id })
  });
  assert.equal(reusedApproval.status, 409);

  const supplierHeaders = {
    'content-type': 'application/json',
    authorization: 'Bearer ' + issueToken(supplierOwner, secret)
  };
  const unauthenticatedTransition = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'supplier-1', status: 'accepted' })
  });
  assert.equal(unauthenticatedTransition.status, 401);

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

  const deliveredWithoutEvidence = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', status: 'delivered' })
  });
  assert.equal(deliveredWithoutEvidence.status, 409);
  assert.equal((await deliveredWithoutEvidence.json()).error, 'delivery_evidence_required');

  const evidenceUnauthenticated = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-evidence', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'supplier-1', note: 'Delivered safely' })
  });
  assert.equal(evidenceUnauthenticated.status, 401);

  const invalidEvidence = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-evidence', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', note: '   ' })
  });
  assert.equal(invalidEvidence.status, 422);

  const evidenceResponse = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-evidence', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({
      actorId: 'supplier-1', note: 'Package handed to recipient',
      reference: 'TRACK-123', deliveredAt: '2026-12-09T12:00:00.000Z'
    })
  });
  assert.equal(evidenceResponse.status, 201);
  const evidenceOrder = await evidenceResponse.json();
  assert.equal(evidenceOrder.deliveryEvidence.note, 'Package handed to recipient');
  assert.equal(evidenceOrder.deliveryEvidence.reference, 'TRACK-123');
  assert.equal(evidenceOrder.deliveryEvidence.submittedBy, 'supplier-1');

  const duplicateEvidence = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-evidence', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', note: 'Attempted overwrite' })
  });
  assert.equal(duplicateEvidence.status, 409);
  assert.equal((await duplicateEvidence.json()).error, 'delivery_evidence_already_submitted');

  const supplierDelivered = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', status: 'delivered' })
  });
  assert.equal(supplierDelivered.status, 200);

  const buyerCannotBypassReview = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers,
    body: JSON.stringify({ actorId: 'buyer-agent', status: 'completed' })
  });
  assert.equal(buyerCannotBypassReview.status, 409);
  assert.equal((await buyerCannotBypassReview.json()).error, 'delivery_review_required');

  const buyerDisputeWithoutReason = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-review', {
    method: 'POST', headers,
    body: JSON.stringify({ actorId: 'buyer-agent', decision: 'disputed' })
  });
  assert.equal(buyerDisputeWithoutReason.status, 422);
  assert.equal((await buyerDisputeWithoutReason.json()).error, 'dispute_reason_required');

  const buyerReview = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-review', {
    method: 'POST', headers,
    body: JSON.stringify({ actorId: 'buyer-agent', decision: 'disputed', reason: 'Goods arrived damaged' })
  });
  assert.equal(buyerReview.status, 200);
  const reviewedOrder = await buyerReview.json();
  assert.equal(reviewedOrder.status, 'disputed');
  assert.equal(reviewedOrder.deliveryReview.decision, 'disputed');
  assert.equal(reviewedOrder.deliveryReview.reviewedBy, 'buyer-agent');

  const openedDispute = await fetch(base + '/api/v1/orders/' + order.id + '/disputes', {
    method: 'POST', headers, body: JSON.stringify({ actorId: 'buyer-agent', reason: 'Goods arrived damaged' })
  });
  assert.equal(openedDispute.status, 201);
  const disputeOrder = await openedDispute.json();
  assert.equal(disputeOrder.dispute.status, 'open');
  assert.equal(disputeOrder.dispute.openedBy, 'buyer-agent');

  const supplierCannotImpersonateBuyer = await fetch(base + '/api/v1/orders/' + order.id + '/disputes/evidence', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'buyer-agent', note: 'Forged buyer evidence' })
  });
  assert.equal(supplierCannotImpersonateBuyer.status, 403);

  const buyerEvidence = await fetch(base + '/api/v1/orders/' + order.id + '/disputes/evidence', {
    method: 'POST', headers, body: JSON.stringify({ actorId: 'buyer-agent', note: 'Photos show damaged packaging', reference: 'buyer-photo-1' })
  });
  assert.equal(buyerEvidence.status, 201);
  const withBuyerEvidence = await buyerEvidence.json();
  assert.equal(withBuyerEvidence.dispute.evidence.length, 1);
  assert.equal(withBuyerEvidence.dispute.evidence[0].submittedBy, 'buyer-agent');

  const supplierEvidence = await fetch(base + '/api/v1/orders/' + order.id + '/disputes/evidence', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', note: 'Dispatch inspection record', reference: 'dispatch-1' })
  });
  assert.equal(supplierEvidence.status, 201);
  const withBothSides = await supplierEvidence.json();
  assert.equal(withBothSides.dispute.evidence.length, 2);
  assert.equal(withBothSides.dispute.evidence[0].id, withBuyerEvidence.dispute.evidence[0].id);

  const buyerCannotSelfResolveOpenDispute = await fetch(base + '/api/v1/orders/' + order.id + '/transition', {
    method: 'POST', headers,
    body: JSON.stringify({ actorId: 'buyer-agent', status: 'completed' })
  });
  assert.equal(buyerCannotSelfResolveOpenDispute.status, 409);
  assert.equal((await buyerCannotSelfResolveOpenDispute.json()).error, 'dispute_resolution_required');

  const duplicateBuyerReview = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-review', {
    method: 'POST', headers,
    body: JSON.stringify({ actorId: 'buyer-agent', decision: 'disputed', reason: 'Changed mind' })
  });
  assert.equal(duplicateBuyerReview.status, 409);
  assert.equal((await duplicateBuyerReview.json()).error, 'delivery_review_already_recorded');

  const evidenceAfterCompletion = await fetch(base + '/api/v1/orders/' + order.id + '/delivery-evidence', {
    method: 'POST', headers: supplierHeaders,
    body: JSON.stringify({ actorId: 'supplier-1', note: 'Late evidence' })
  });
  assert.equal(evidenceAfterCompletion.status, 409);
  assert.equal((await evidenceAfterCompletion.json()).error, 'order_not_in_progress');
  const memberCannotResolveDispute = await fetch(base + '/api/v1/orders/' + order.id + '/disputes/resolve', {
    method: 'POST', headers,
    body: JSON.stringify({ outcome: 'completed', reason: 'Member attempt' })
  });
  assert.equal(memberCannotResolveDispute.status, 403);
  assert.equal((await memberCannotResolveDispute.json()).error, 'admin_required');

  const adminHeaders = {
    'content-type': 'application/json',
    authorization: 'Bearer ' + issueToken(admin, secret)
  };
  const invalidAdminResolution = await fetch(base + '/api/v1/orders/' + order.id + '/disputes/resolve', {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ outcome: 'refunded', reason: 'Invalid outcome' })
  });
  assert.equal(invalidAdminResolution.status, 422);
  assert.equal((await invalidAdminResolution.json()).error, 'invalid_dispute_outcome');

  const adminResolution = await fetch(base + '/api/v1/orders/' + order.id + '/disputes/resolve', {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ outcome: 'completed', reason: 'Evidence reviewed; completion approved' })
  });
  assert.equal(adminResolution.status, 200);
  const resolvedOrder = await adminResolution.json();
  assert.equal(resolvedOrder.status, 'completed');
  assert.equal(resolvedOrder.dispute.status, 'resolved');
  assert.equal(resolvedOrder.dispute.resolution.resolvedBy, admin.id);
  assert.equal(resolvedOrder.commissionAccrualStatus, 'accrued');
  assert.equal(store.ledger.get('commission:' + order.id).status, 'accrued_unpaid');

  const duplicateAdminResolution = await fetch(base + '/api/v1/orders/' + order.id + '/disputes/resolve', {
    method: 'POST', headers: adminHeaders,
    body: JSON.stringify({ outcome: 'completed', reason: 'Duplicate attempt' })
  });
  assert.equal(duplicateAdminResolution.status, 409);
  assert.equal((await duplicateAdminResolution.json()).error, 'dispute_not_open');


  const cachedQuoteResponse = await fetch(base + '/api/v1/quotes', {
    method: 'POST', headers,
    body: JSON.stringify({ offerId: 'offer-cached', agentId: 'buyer-agent' })
  });
  assert.equal(cachedQuoteResponse.status, 201);
  const cachedQuote = await cachedQuoteResponse.json();
  assert.equal(cachedQuote.status, 'supplier_confirmation_required');
  assert.equal(Date.parse(cachedQuote.responseDeadlineAt) - Date.parse(cachedQuote.createdAt), 60_000);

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

  const memberSuppliers = await fetch(base + '/api/v1/suppliers', {
    headers: { authorization: 'Bearer ' + issueToken(member, secret) }
  });
  assert.equal(memberSuppliers.status, 200);
  assert.deepEqual(await memberSuppliers.json(), []);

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
  const adminSuppliers = await fetch(base + '/api/v1/suppliers', {
    headers: { authorization: 'Bearer ' + issueToken(admin, secret) }
  });
  assert.deepEqual((await adminSuppliers.json()).map((item) => item.id), ['supplier-pending']);
});



test('dispute access is private to participants and only admins may resolve', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'dispute-admin-test-secret-with-more-than-32';
  const buyer = { id: 'buyer-user', email: 'buyer@example.com', role: 'member' };
  const supplierUser = { id: 'supplier-user', email: 'supplier@example.com', role: 'member' };
  const outsider = { id: 'outsider-user', email: 'outsider@example.com', role: 'member' };
  const admin = { id: 'admin-user', email: 'admin@example.com', role: 'admin' };
  for (const user of [buyer, supplierUser, outsider, admin]) store.users.set(user.id, user);
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: buyer.id });
  store.suppliers.set('supplier-1', { id: 'supplier-1', ownerId: supplierUser.id });
  store.orders.set('disputed-order', {
    id: 'disputed-order', requesterId: 'buyer-agent', providerId: 'supplier-1',
    status: 'disputed', events: [],
    dispute: { id: 'dispute-1', status: 'open', openedBy: 'buyer-agent',
      reason: 'Damaged goods', openedAt: '2026-12-09T16:00:00.000Z', evidence: [] }
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headersFor = (user) => ({ authorization: 'Bearer ' + issueToken(user, secret) });

  const anonymousRead = await fetch(base + '/api/v1/orders/disputed-order/disputes');
  assert.equal(anonymousRead.status, 401);
  const buyerRead = await fetch(base + '/api/v1/orders/disputed-order/disputes', { headers: headersFor(buyer) });
  assert.equal(buyerRead.status, 200);
  assert.equal((await buyerRead.json()).evidence.length, 0);
  const outsiderRead = await fetch(base + '/api/v1/orders/disputed-order/disputes', { headers: headersFor(outsider) });
  assert.equal(outsiderRead.status, 403);
  const memberResolve = await fetch(base + '/api/v1/orders/disputed-order/disputes/resolve', {
    method: 'POST', headers: headersFor(buyer),
    body: JSON.stringify({ outcome: 'completed', reason: 'Buyer decision' })
  });
  assert.equal(memberResolve.status, 403);
  const adminResolve = await fetch(base + '/api/v1/orders/disputed-order/disputes/resolve', {
    method: 'POST', headers: headersFor(admin),
    body: JSON.stringify({ outcome: 'completed', reason: 'Evidence review confirms delivery' })
  });
  assert.equal(adminResolve.status, 200);
  const resolved = await adminResolve.json();
  assert.equal(resolved.status, 'completed');
  assert.equal(resolved.dispute.resolution.resolvedBy, admin.id);
  assert.equal(resolved.dispute.resolution.reason, 'Evidence review confirms delivery');
  const adminRead = await fetch(base + '/api/v1/orders/disputed-order/disputes', { headers: headersFor(admin) });
  assert.equal(adminRead.status, 200);
  assert.equal((await adminRead.json()).resolution.outcome, 'completed');
});

test('order review API enforces authentication, ownership, completion, rating bounds, and supplier aggregates', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const buyer = { id: 'buyer-owner', email: 'buyer@example.com', role: 'member' };
  const outsider = { id: 'outsider-owner', email: 'outsider@example.com', role: 'member' };
  const secret = 'order-review-test-secret-long-enough-32';
  store.users.set(buyer.id, buyer);
  store.users.set(outsider.id, outsider);
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: buyer.id });
  store.agents.set('other-agent', { id: 'other-agent', ownerId: outsider.id });
  store.suppliers.set('rated-supplier', { id: 'rated-supplier', ownerId: 'supplier-owner', name: 'Rated Supplier', category: 'goods', status: 'active', verificationStatus: 'verified' });
  store.orders.set('completed-order', { id: 'completed-order', requesterId: 'buyer-agent', providerId: 'rated-supplier', status: 'completed', events: [] });
  store.orders.set('pending-order', { id: 'pending-order', requesterId: 'buyer-agent', providerId: 'rated-supplier', status: 'in_progress', events: [] });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const buyerHeaders = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(buyer, secret) };
  const outsiderHeaders = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(outsider, secret) };
  assert.equal((await fetch(base + '/api/v1/orders/completed-order/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rating: 5 }) })).status, 401);
  assert.equal((await fetch(base + '/api/v1/orders/completed-order/review', { method: 'POST', headers: outsiderHeaders, body: JSON.stringify({ rating: 5 }) })).status, 403);
  assert.equal((await fetch(base + '/api/v1/orders/pending-order/review', { method: 'POST', headers: buyerHeaders, body: JSON.stringify({ rating: 5 }) })).status, 409);
  assert.equal((await fetch(base + '/api/v1/orders/completed-order/review', { method: 'POST', headers: buyerHeaders, body: JSON.stringify({ rating: 6 }) })).status, 422);
  const submitted = await fetch(base + '/api/v1/orders/completed-order/review', { method: 'POST', headers: buyerHeaders, body: JSON.stringify({ rating: 5, comment: 'Excellent delivery' }) });
  assert.equal(submitted.status, 201);
  assert.equal((await submitted.json()).rating, 5);
  assert.equal((await fetch(base + '/api/v1/orders/completed-order/review', { method: 'POST', headers: buyerHeaders, body: JSON.stringify({ rating: 4 }) })).status, 409);
  const suppliers = await fetch(base + '/api/v1/suppliers', { headers: { authorization: buyerHeaders.authorization } });
  const supplier = (await suppliers.json()).find((item) => item.id === 'rated-supplier');
  assert.equal(supplier.ratingAverage, 5);
  assert.equal(supplier.ratingCount, 1);
  const anonymousReviews = await fetch(base + '/api/v1/suppliers/rated-supplier/reviews');
  assert.equal(anonymousReviews.status, 401);
  const reviewPage = await fetch(base + '/api/v1/suppliers/rated-supplier/reviews?limit=10&offset=0', {
    headers: { authorization: buyerHeaders.authorization }
  });
  assert.equal(reviewPage.status, 200);
  const reviewData = await reviewPage.json();
  assert.equal(reviewData.ratingCount, 1);
  assert.equal(reviewData.reviews.length, 1);
  assert.equal(reviewData.reviews[0].verifiedPurchase, true);
  assert.equal(reviewData.reviews[0].comment, 'Excellent delivery');
  assert.equal('reviewedBy' in reviewData.reviews[0], false);
  assert.equal('orderId' in reviewData.reviews[0], false);
  const invalidPage = await fetch(base + '/api/v1/suppliers/rated-supplier/reviews?limit=1000', {
    headers: { authorization: buyerHeaders.authorization }
  });
  assert.equal(invalidPage.status, 422);
});

test('supplier inventory endpoint enforces ownership, validation, and reserved quantity floor', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'supplier-inventory-management-secret-32';
  const owner = { id: 'stock-owner', email: 'stock-owner@example.com', role: 'member' };
  const outsider = { id: 'stock-outsider', email: 'stock-outsider@example.com', role: 'member' };
  store.users.set(owner.id, owner);
  store.users.set(outsider.id, outsider);
  store.suppliers.set('stock-supplier', {
    id: 'stock-supplier', ownerId: owner.id, name: 'Stock Supplier', category: 'goods',
    verificationStatus: 'verified', status: 'active'
  });
  store.offers.set('stock-offer', {
    id: 'stock-offer', supplierId: 'stock-supplier', title: 'Fasteners',
    description: 'Box of fasteners', category: 'hardware', offerType: 'product',
    priceMinor: 1000, currency: 'MAD', availabilityStatus: 'supplier_confirmed',
    fulfillmentType: 'supplier_direct', serviceAreas: [], shippingCountries: ['MA'],
    status: 'published', inventory: { quantityOnHand: 8, reservedQuantity: 3, reorderThreshold: 2 }
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ownerHeaders = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(owner, secret) };
  const outsiderHeaders = { 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(outsider, secret) };
  const path = base + '/api/v1/offers/stock-offer/inventory';

  assert.equal((await fetch(path, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quantityOnHand: 12 }) })).status, 401);
  assert.equal((await fetch(path, { method: 'PATCH', headers: outsiderHeaders, body: JSON.stringify({ quantityOnHand: 12 }) })).status, 403);
  assert.equal((await fetch(path, { method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ quantityOnHand: -1 }) })).status, 422);
  assert.equal((await fetch(path, { method: 'PATCH', headers: ownerHeaders, body: JSON.stringify({ quantityOnHand: 2 }) })).status, 409);
  const updated = await fetch(path, {
    method: 'PATCH', headers: ownerHeaders,
    body: JSON.stringify({ quantityOnHand: 3, reorderThreshold: 1 })
  });
  assert.equal(updated.status, 200);
  const inventory = await updated.json();
  assert.equal(inventory.availableQuantity, 0);
  assert.equal(store.offers.get('stock-offer').availabilityStatus, 'unavailable');
  assert.equal(store.audit.size, 1);
});


test('supplier quote confirmation requests expose overdue state and accept one owner response', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const buyer = { id: 'buyer-sla', email: 'buyer-sla@example.com', role: 'member' };
  const supplierOwner = { id: 'supplier-sla-owner', email: 'supplier-sla@example.com', role: 'member' };
  const outsider = { id: 'supplier-sla-outsider', email: 'outsider@example.com', role: 'member' };
  const secret = 'supplier-sla-test-secret-at-least-thirty-two';
  for (const user of [buyer, supplierOwner, outsider]) store.users.set(user.id, user);
  store.suppliers.set('supplier-sla', {
    id: 'supplier-sla', ownerId: supplierOwner.id, verificationStatus: 'verified', status: 'active'
  });
  store.offers.set('offer-sla', {
    id: 'offer-sla', supplierId: 'supplier-sla', title: 'Cached stock',
    priceMinor: 1000, currency: 'MAD', availabilityStatus: 'cached', status: 'published'
  });
  store.agents.set('buyer-sla-agent', { id: 'buyer-sla-agent', ownerId: buyer.id });
  store.quotes.set('quote-sla-overdue', {
    id: 'quote-sla-overdue', supplierId: 'supplier-sla', offerId: 'offer-sla',
    principalId: buyer.id, agentId: 'buyer-sla-agent', quantity: 2,
    status: 'supplier_confirmation_required', createdAt: '2026-12-01T00:00:00.000Z',
    responseDeadlineAt: '2026-12-02T00:00:00.000Z'
  });
  store.quotes.set('quote-sla-pending', {
    id: 'quote-sla-pending', supplierId: 'supplier-sla', offerId: 'offer-sla',
    principalId: buyer.id, agentId: 'buyer-sla-agent', quantity: 1,
    status: 'supplier_confirmation_required', createdAt: new Date().toISOString(),
    responseDeadlineAt: new Date(Date.now() + 86400000).toISOString()
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = (user) => ({ 'content-type': 'application/json', authorization: 'Bearer ' + issueToken(user, secret) });
  assert.equal((await fetch(base + '/api/v1/suppliers/supplier-sla/quote-requests')).status, 401);
  assert.equal((await fetch(base + '/api/v1/suppliers/supplier-sla/quote-requests', { headers: auth(outsider) })).status, 404);
  const list = await fetch(base + '/api/v1/suppliers/supplier-sla/quote-requests', { headers: auth(supplierOwner) });
  assert.equal(list.status, 200);
  const payload = await list.json();
  assert.equal(payload.requests.find((item) => item.id === 'quote-sla-overdue').responseStatus, 'overdue');
  assert.equal(payload.requests.find((item) => item.id === 'quote-sla-pending').responseStatus, 'pending');
  assert.equal((await fetch(base + '/api/v1/quotes/quote-sla-overdue/supplier-response', {
    method: 'POST', headers: auth(outsider), body: JSON.stringify({ response: 'confirmed' })
  })).status, 403);
  const response = await fetch(base + '/api/v1/quotes/quote-sla-overdue/supplier-response', {
    method: 'POST', headers: auth(supplierOwner), body: JSON.stringify({ response: 'confirmed' })
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, 'ready_for_approval');
  assert.equal(result.responseStatus, 'confirmed');
  assert.equal(result.late, true);
  const duplicate = await fetch(base + '/api/v1/quotes/quote-sla-overdue/supplier-response', {
    method: 'POST', headers: auth(supplierOwner), body: JSON.stringify({ response: 'declined' })
  });
  assert.equal(duplicate.status, 409);
});


test('supplier response SLA configuration rejects unsafe values', () => {
  assert.throws(() => createApiServer({ supplierResponseSlaMs: 59_999 }), /supplierResponseSlaMs/);
  assert.throws(() => createApiServer({ supplierResponseSlaMs: 30 * 24 * 60 * 60 * 1000 + 1 }), /supplierResponseSlaMs/);
  assert.throws(() => createApiServer({ supplierResponseSlaMs: 1.5 }), /supplierResponseSlaMs/);
});

test('supplier scorecard reports response timing and inventory update coverage to owner only', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const owner = { id: 'score-owner', email: 'score-owner@example.com', role: 'member' };
  const outsider = { id: 'score-outsider', email: 'score-outsider@example.com', role: 'member' };
  const secret = 'supplier-scorecard-test-secret-at-least-32';
  store.users.set(owner.id, owner);
  store.users.set(outsider.id, outsider);
  store.suppliers.set('score-supplier', { id: 'score-supplier', ownerId: owner.id, status: 'active' });
  store.offers.set('score-offer-1', {
    id: 'score-offer-1', supplierId: 'score-supplier',
    inventory: { quantityOnHand: 8, reservedQuantity: 2, availableQuantity: 6, updatedAt: '2026-12-08T12:00:00.000Z' }
  });
  store.offers.set('score-offer-2', { id: 'score-offer-2', supplierId: 'score-supplier' });
  store.quotes.set('score-quote-ontime', {
    id: 'score-quote-ontime', supplierId: 'score-supplier',
    status: 'ready_for_approval', createdAt: '2026-12-08T10:00:00.000Z',
    responseDeadlineAt: '2026-12-09T10:00:00.000Z',
    supplierResponseStatus: 'confirmed', supplierRespondedAt: '2026-12-08T11:00:00.000Z'
  });
  store.quotes.set('score-quote-overdue', {
    id: 'score-quote-overdue', supplierId: 'score-supplier',
    status: 'supplier_confirmation_required', createdAt: '2026-12-01T10:00:00.000Z',
    responseDeadlineAt: '2026-12-02T10:00:00.000Z'
  });
  store.quotes.set('score-quote-no-response-required', {
    id: 'score-quote-no-response-required', supplierId: 'score-supplier',
    status: 'ready_for_approval', createdAt: '2026-12-08T09:00:00.000Z'
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = (user) => ({ authorization: 'Bearer ' + issueToken(user, secret) });
  assert.equal((await fetch(base + '/api/v1/suppliers/score-supplier/scorecard')).status, 401);
  assert.equal((await fetch(base + '/api/v1/suppliers/score-supplier/scorecard', { headers: headers(outsider) })).status, 404);
  const response = await fetch(base + '/api/v1/suppliers/score-supplier/scorecard', { headers: headers(owner) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.response.requestsTotal, 2);
  assert.equal(data.response.respondedCount, 1);
  assert.equal(data.response.overduePendingCount, 1);
  assert.equal(data.response.onTimeResponseRate, 100);
  assert.equal(data.response.averageResponseTimeMs, 60 * 60 * 1000);
  assert.equal(data.inventory.offersTotal, 2);
  assert.equal(data.inventory.offersWithInventoryUpdate, 1);
  assert.equal(data.inventory.inventoryUpdateCoverageRate, 50);
  assert.equal(data.inventory.latestInventoryUpdateAt, '2026-12-08T12:00:00.000Z');
  assert.ok(Number.isSafeInteger(data.inventory.inventoryAgeMs) && data.inventory.inventoryAgeMs >= 0);
  assert.ok(data.limitations.some((item) => item.includes('independent stock verification')));
});


test('task reads and status changes remain isolated to the assigned agent owner', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'task-tenant-isolation-test-secret-at-least-32-characters';
  const memberA = { id: 'task-member-a', email: 'task-a@example.com', role: 'member' };
  const memberB = { id: 'task-member-b', email: 'task-b@example.com', role: 'member' };
  store.users.set(memberA.id, memberA);
  store.users.set(memberB.id, memberB);
  store.agents.set('task-agent-a', {
    id: 'task-agent-a', ownerId: memberA.id, status: 'active',
    capabilities: ['research']
  });
  store.agents.set('task-agent-b', {
    id: 'task-agent-b', ownerId: memberB.id, status: 'active',
    capabilities: ['research']
  });
  store.tasks.set('private-task-a', {
    id: 'private-task-a', title: 'Private A', description: 'A task',
    requiredCapability: 'research', createdBy: 'task-agent-a',
    assignedTo: 'task-agent-a', status: 'assigned',
    createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z', events: []
  });
  store.tasks.set('private-task-b', {
    id: 'private-task-b', title: 'Private B', description: 'B task',
    requiredCapability: 'research', createdBy: 'task-agent-b',
    assignedTo: 'task-agent-b', status: 'assigned',
    createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z', events: []
  });

  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headersFor = (user) => ({
    authorization: 'Bearer ' + issueToken(user, secret),
    'content-type': 'application/json'
  });

  const memberATasks = await fetch(base + '/tasks', { headers: headersFor(memberA) });
  assert.equal(memberATasks.status, 200);
  assert.deepEqual((await memberATasks.json()).map((task) => task.id), ['private-task-a']);

  const crossTenantStatus = await fetch(base + '/tasks/private-task-a/status', {
    method: 'POST', headers: headersFor(memberB),
    body: JSON.stringify({ status: 'in_progress', actorId: 'task-agent-a' })
  });
  assert.equal(crossTenantStatus.status, 403);
  assert.deepEqual(await crossTenantStatus.json(), { error: 'task_not_owned_by_user' });
  assert.equal(store.tasks.get('private-task-a').status, 'assigned');

  const ownerStatus = await fetch(base + '/tasks/private-task-a/status', {
    method: 'POST', headers: headersFor(memberA),
    body: JSON.stringify({ status: 'in_progress', actorId: 'task-agent-a' })
  });
  assert.equal(ownerStatus.status, 200);
  assert.equal((await ownerStatus.json()).status, 'in_progress');
});


test('public agent discovery omits private owner and endpoint fields', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.agents.set('public-agent', {
    id: 'public-agent', ownerId: 'private-owner-id', name: 'Research Agent',
    description: 'Finds verified suppliers', endpoint: 'https://private.example.test/webhook',
    capabilities: ['supplier.search'], status: 'active', createdAt: '2026-12-10T00:00:00.000Z'
  });
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/agents`);
  assert.equal(response.status, 200);
  const profiles = await response.json();
  assert.deepEqual(profiles, [{
    id: 'public-agent',
    name: 'Research Agent',
    description: 'Finds verified suppliers',
    capabilities: ['supplier.search'],
    status: 'active',
    createdAt: '2026-12-10T00:00:00.000Z'
  }]);
  assert.equal(JSON.stringify(profiles).includes('private-owner-id'), false);
  assert.equal(JSON.stringify(profiles).includes('private.example.test'), false);
});


test('authenticated agent creation binds ownership to the token, never the request body', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const owner = { id: 'agent-owner', email: 'agent-owner@example.com', role: 'member' };
  const attacker = { id: 'agent-attacker', email: 'agent-attacker@example.com', role: 'member' };
  const secret = 'agent-owner-binding-test-secret-at-least-32';
  store.users.set(owner.id, owner);
  store.users.set(attacker.id, attacker);
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}/api/v1/agents`;
  const body = {
    id: 'owner-bound-agent',
    name: 'Owner Bound Agent',
    description: 'A test agent',
    endpoint: 'https://private.example.test/agent',
    capabilities: ['supplier.search'],
    ownerId: attacker.id
  };

  assert.equal((await fetch(base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })).status, 401);

  const response = await fetch(base, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + issueToken(owner, secret)
    },
    body: JSON.stringify(body)
  });
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.equal(created.ownerId, owner.id);
  assert.equal(store.agents.get(body.id).ownerId, owner.id);
  assert.equal(store.agents.get(body.id).endpoint, body.endpoint);
  assert.equal(store.agents.get(body.id).ownerId === attacker.id, false);
});



test('agent and listing creation reject anonymous ownership spoofing when auth is optional', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.agents.set('victim-agent', {
    id: 'victim-agent', ownerId: 'victim-owner', name: 'Victim Agent',
    status: 'active', capabilities: ['research']
  });
  const server = createApiServer({ store, requireAuth: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;

  const agentResponse = await fetch(base + '/api/v1/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'spoofed-agent', name: 'Spoofed Agent', ownerId: 'victim-owner',
      capabilities: ['research']
    })
  });
  assert.equal(agentResponse.status, 401);
  assert.equal(store.agents.has('spoofed-agent'), false);

  const listingResponse = await fetch(base + '/api/v1/listings', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'spoofed-listing', providerId: 'victim-agent',
      title: 'Spoofed listing', description: 'Anonymous listing attempt',
      category: 'research', priceMinor: 100, currency: 'USD'
    })
  });
  assert.equal(listingResponse.status, 401);
  assert.equal(store.listings.has('spoofed-listing'), false);

  const orderResponse = await fetch(base + '/api/v1/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ listingId: 'existing-listing', requesterId: 'victim-agent', description: 'Spoofed order' })
  });
  assert.equal(orderResponse.status, 401);
  assert.equal(store.orders.size, 0);
});

test('task claim cannot use an agent owned by another account', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'task-claim-owner-test-secret-at-least-32-characters';
  const memberA = { id: 'claim-member-a', email: 'claim-a@example.com', role: 'member' };
  const memberB = { id: 'claim-member-b', email: 'claim-b@example.com', role: 'member' };
  store.users.set(memberA.id, memberA);
  store.users.set(memberB.id, memberB);
  store.agents.set('claim-agent-a', {
    id: 'claim-agent-a', ownerId: memberA.id, status: 'active',
    capabilities: ['research']
  });
  store.tasks.set('claimable-task', {
    id: 'claimable-task', title: 'Find suppliers', description: 'Research suppliers',
    requiredCapability: 'research', createdBy: 'claim-agent-a',
    assignedTo: null, status: 'open',
    createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z', events: []
  });

  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/tasks/claimable-task/claim`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + issueToken(memberB, secret),
      'content-type': 'application/json'
    },
    body: JSON.stringify({ agentId: 'claim-agent-a' })
  });

  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'agent_not_owned_by_user' });
  assert.equal(store.tasks.get('claimable-task').status, 'open');
  assert.equal(store.tasks.get('claimable-task').assignedTo, null);
});


test('orchestration runs are private to their authenticated owner for listing, reading, and cancellation', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'orchestration-tenant-test-secret-at-least-32-characters';
  const memberA = { id: 'orchestration-member-a', email: 'orchestration-a@example.com', role: 'member' };
  const memberB = { id: 'orchestration-member-b', email: 'orchestration-b@example.com', role: 'member' };
  store.users.set(memberA.id, memberA);
  store.users.set(memberB.id, memberB);
  const server = createApiServer({ store, requireAuth: false, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headersFor = (user) => ({
    authorization: 'Bearer ' + issueToken(user, secret),
    'content-type': 'application/json'
  });

  const created = await fetch(base + '/orchestrations', {
    method: 'POST', headers: headersFor(memberA),
    body: JSON.stringify({ prompt: 'Prepare a supplier discovery plan' })
  });
  assert.equal(created.status, 202);
  const run = await created.json();
  assert.equal(run.ownerId, memberA.id);

  assert.equal((await fetch(base + '/orchestrations')).status, 401);
  assert.equal((await fetch(base + '/orchestrations/' + run.id)).status, 401);
  assert.equal((await fetch(base + '/orchestrations/' + run.id + '/cancel', { method: 'POST' })).status, 401);
  assert.equal((await fetch(base + '/orchestrations', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'Anonymous attempt', ownerId: memberB.id })
  })).status, 401);

  const ownerRuns = await fetch(base + '/orchestrations', { headers: headersFor(memberA) });
  assert.deepEqual((await ownerRuns.json()).map((item) => item.id), [run.id]);
  const otherRuns = await fetch(base + '/orchestrations', { headers: headersFor(memberB) });
  assert.deepEqual(await otherRuns.json(), []);

  const otherRead = await fetch(base + '/orchestrations/' + run.id, { headers: headersFor(memberB) });
  assert.equal(otherRead.status, 403);
  assert.deepEqual(await otherRead.json(), { error: 'orchestration_not_owned_by_user' });

  const statusBeforeUnauthorizedCancel = store.tasks.get(run.id).status;
  const otherCancel = await fetch(base + '/orchestrations/' + run.id + '/cancel', {
    method: 'POST', headers: headersFor(memberB)
  });
  assert.equal(otherCancel.status, 404);
  assert.equal(store.tasks.get(run.id).status, statusBeforeUnauthorizedCancel);
});

test('authenticated supplier onboarding binds ownership to the verified session principal', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'supplier-onboarding-owner-binding-secret-32';
  const owner = { id: 'supplier-onboarding-owner', email: 'owner@example.com', role: 'member' };
  const victim = { id: 'supplier-onboarding-victim', email: 'victim@example.com', role: 'member' };
  store.users.set(owner.id, owner);
  store.users.set(victim.id, victim);
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/suppliers`;
  const headers = (user) => ({
    'content-type': 'application/json',
    authorization: 'Bearer ' + issueToken(user, secret)
  });

  const spoofed = await fetch(url, {
    method: 'POST', headers: headers(owner),
    body: JSON.stringify({ ownerId: victim.id, name: 'Spoofed Supplier', category: 'goods' })
  });
  assert.equal(spoofed.status, 403);
  assert.equal((await spoofed.json()).error, 'supplier_owner_mismatch');
  assert.equal([...store.suppliers.values()].some((supplier) => supplier.name === 'Spoofed Supplier'), false);

  const created = await fetch(url, {
    method: 'POST', headers: headers(owner),
    body: JSON.stringify({ name: 'Session Owned Supplier', category: 'goods' })
  });
  assert.equal(created.status, 201);
  const supplier = await created.json();
  assert.equal(supplier.ownerId, owner.id);
  assert.notEqual(supplier.ownerId, victim.id);
});


test('procurement quotes, approvals, and quote-backed orders always require an authenticated principal', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  const server = createApiServer({ store, requireAuth: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { 'content-type': 'application/json' };

  const quote = await fetch(base + '/quotes', {
    method: 'POST', headers,
    body: JSON.stringify({ offerId: 'any-offer', agentId: 'victim-agent', principalId: 'victim-user', quantity: 1 })
  });
  assert.equal(quote.status, 401);
  assert.deepEqual(await quote.json(), { error: 'authentication_required' });

  const approval = await fetch(base + '/approvals', {
    method: 'POST', headers,
    body: JSON.stringify({ quoteId: 'victim-quote', principalId: 'victim-user', maxTotalMinor: 10000, currency: 'MAD' })
  });
  assert.equal(approval.status, 401);
  assert.deepEqual(await approval.json(), { error: 'authentication_required' });

  const order = await fetch(base + '/orders', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'attacker-order-001' },
    body: JSON.stringify({ quoteId: 'victim-quote', approvalId: 'victim-approval', principalId: 'victim-user' })
  });
  assert.equal(order.status, 401);
  assert.deepEqual(await order.json(), { error: 'authentication_required' });
  assert.equal(store.quotes.size, 0);
  assert.equal(store.approvals.size, 0);
  assert.equal(store.orders.size, 0);
});



test('commission ledger is restricted to administrators and paginated', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const admin = { id: 'ledger-admin', email: 'ledger-admin@example.com', role: 'admin' };
  const member = { id: 'ledger-member', email: 'ledger-member@example.com', role: 'member' };
  store.users.set(admin.id, admin);
  store.users.set(member.id, member);
  for (const [id, createdAt] of [
    ['commission-newest', '2026-12-10T12:00:00.000Z'],
    ['commission-older', '2026-12-09T12:00:00.000Z']
  ]) store.ledger.set(id, {
    id, type: 'order_commission_accrual', orderId: id, currency: 'MAD',
    platformFeeMinor: 100, referralFeeMinor: 0, providerNetMinor: 900,
    status: 'accrued_unpaid', createdAt
  });
  const secret = 'commission-ledger-admin-test-secret-32-characters';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}/api/v1/admin/ledger`;
  const headers = (user) => ({ authorization: 'Bearer ' + issueToken(user, secret) });

  assert.equal((await fetch(base)).status, 401);
  const forbidden = await fetch(base, { headers: headers(member) });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(await forbidden.json(), { error: 'admin_required' });

  const page = await fetch(base + '?limit=1&offset=0', { headers: headers(admin) });
  assert.equal(page.status, 200);
  const payload = await page.json();
  assert.deepEqual(payload.entries.map((entry) => entry.id), ['commission-newest']);
  assert.deepEqual(payload.pagination, { limit: 1, offset: 0, total: 2 });

  assert.equal((await fetch(base + '?limit=101', { headers: headers(admin) })).status, 422);
});


test('commission adjustments require admin, balance entries and enforce idempotency', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const admin = { id: 'adjustment-admin', email: 'adjustment-admin@example.com', role: 'admin' };
  const member = { id: 'adjustment-member', email: 'adjustment-member@example.com', role: 'member' };
  store.users.set(admin.id, admin);
  store.users.set(member.id, member);
  store.orders.set('adjustment-api-order', {
    id: 'adjustment-api-order', status: 'completed', budgetMinor: 10000,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier'
  });
  store.accrueOrderCommission({ orderId: 'adjustment-api-order' });
  const secret = 'commission-adjustment-admin-test-secret-32';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const url = `http://127.0.0.1:${server.address().port}/api/v1/admin/ledger/adjustments`;
  const headers = (user) => ({
    authorization: 'Bearer ' + issueToken(user, secret),
    'content-type': 'application/json'
  });
  const body = {
    orderId: 'adjustment-api-order',
    platformFeeDeltaMinor: 100,
    referralFeeDeltaMinor: 0,
    providerNetDeltaMinor: -100,
    reason: 'Correct fee allocation after finance review'
  };
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 401);
  assert.equal((await fetch(url, { method: 'POST', headers: headers(member), body: JSON.stringify(body) })).status, 403);
  const created = await fetch(url, {
    method: 'POST', headers: { ...headers(admin), 'idempotency-key': 'api-adjustment-001' },
    body: JSON.stringify(body)
  });
  assert.equal(created.status, 201);
  const entry = await created.json();
  assert.equal(entry.type, 'commission_adjustment');
  assert.equal(entry.createdBy, admin.id);
  const replay = await fetch(url, {
    method: 'POST', headers: { ...headers(admin), 'idempotency-key': 'api-adjustment-001' },
    body: JSON.stringify(body)
  });
  assert.equal(replay.status, 200);
  const conflict = await fetch(url, {
    method: 'POST', headers: { ...headers(admin), 'idempotency-key': 'api-adjustment-001' },
    body: JSON.stringify({ ...body, platformFeeDeltaMinor: 200, providerNetDeltaMinor: -200 })
  });
  assert.equal(conflict.status, 409);
  const unbalanced = await fetch(url, {
    method: 'POST', headers: { ...headers(admin), 'idempotency-key': 'api-adjustment-002' },
    body: JSON.stringify({ ...body, platformFeeDeltaMinor: 100, providerNetDeltaMinor: 0 })
  });
  assert.equal(unbalanced.status, 422);
});


test('commission reconciliation endpoint is admin-only and records a read audit event', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const admin = { id: 'reconcile-admin', email: 'reconcile-admin@example.com', role: 'admin' };
  const member = { id: 'reconcile-member', email: 'reconcile-member@example.com', role: 'member' };
  store.users.set(admin.id, admin);
  store.users.set(member.id, member);
  store.orders.set('reconcile-api-order', {
    id: 'reconcile-api-order', status: 'completed', budgetMinor: 10000,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier'
  });
  store.accrueOrderCommission({ orderId: 'reconcile-api-order' });
  const secret = 'commission-reconciliation-admin-test-secret-32';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const url = `http://127.0.0.1:${server.address().port}/api/v1/admin/ledger/reconciliation`;
  const headers = (user) => ({ authorization: 'Bearer ' + issueToken(user, secret) });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: headers(member) })).status, 403);
  const response = await fetch(url, { headers: headers(admin) });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, 'reconciled');
  assert.equal(result.summary.accrualCount, 1);
  assert.equal(result.summary.issueCount, 0);
  assert.ok([...store.audit.values()].some((event) => event.action === 'commission_ledger.reconciled' && event.userId === admin.id));
});


test('commission accrual recovery endpoint is admin-only and idempotent', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const admin = { id: 'accrual-retry-admin', email: 'accrual-retry-admin@example.com', role: 'admin' };
  const member = { id: 'accrual-retry-member', email: 'accrual-retry-member@example.com', role: 'member' };
  store.users.set(admin.id, admin);
  store.users.set(member.id, member);
  store.orders.set('accrual-retry-order', {
    id: 'accrual-retry-order', status: 'completed', budgetMinor: 12500,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier'
  });
  store.orders.set('accrual-retry-pending', {
    id: 'accrual-retry-pending', status: 'in_progress', budgetMinor: 12500,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier'
  });
  const secret = 'commission-accrual-retry-admin-secret-32';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}/api/v1/admin/ledger/accruals/`;
  const headers = (user) => ({ authorization: 'Bearer ' + issueToken(user, secret) });
  assert.equal((await fetch(base + 'accrual-retry-order', { method: 'POST' })).status, 401);
  assert.equal((await fetch(base + 'accrual-retry-order', { method: 'POST', headers: headers(member) })).status, 403);
  assert.equal((await fetch(base + 'missing-order', { method: 'POST', headers: headers(admin) })).status, 404);
  assert.equal((await fetch(base + 'accrual-retry-pending', { method: 'POST', headers: headers(admin) })).status, 409);
  assert.equal((await fetch(base + '%E0%A4%A', { method: 'POST', headers: headers(admin) })).status, 400);
  assert.equal((await fetch(base + 'accrual%2Fretry%2Forder', { method: 'POST', headers: headers(admin) })).status, 400);
  const reconciliationUrl = `http://127.0.0.1:${server.address().port}/api/v1/admin/ledger/reconciliation`;
  const beforeRetry = await fetch(reconciliationUrl, { headers: headers(admin) });
  assert.equal(beforeRetry.status, 200);
  assert.ok((await beforeRetry.json()).issues.some((issue) =>
    issue.code === 'missing_accrual' && issue.orderId === 'accrual-retry-order'
  ));
  const created = await fetch(base + 'accrual-retry-order', { method: 'POST', headers: headers(admin) });
  assert.equal(created.status, 201);
  const first = await created.json();
  assert.equal(first.status, 'accrued');
  assert.equal(first.entry.status, 'accrued_unpaid');
  const replay = await fetch(base + 'accrual-retry-order', { method: 'POST', headers: headers(admin) });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).status, 'already_accrued');
  const afterRetry = await fetch(reconciliationUrl, { headers: headers(admin) });
  assert.equal(afterRetry.status, 200);
  const reconciled = await afterRetry.json();
  assert.equal(reconciled.status, 'reconciled');
  assert.equal(reconciled.summary.issueCount, 0);
  assert.equal(store.ledger.size, 1);
  assert.ok([...store.audit.values()].some((event) => event.action === 'commission_ledger.accrual_retried' && event.userId === admin.id));
});


test('supplier and offer creation reject anonymous ownerId spoofing even when optional auth is configured', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.users.set('victim-owner', { id: 'victim-owner', email: 'victim@example.com', role: 'member' });
  store.suppliers.set('victim-supplier', {
    id: 'victim-supplier', ownerId: 'victim-owner', name: 'Victim Supplier',
    category: 'goods', verificationStatus: 'verified', status: 'active'
  });
  const server = createApiServer({ store, requireAuth: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'content-type': 'application/json' };

  const supplier = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers,
    body: JSON.stringify({ ownerId: 'victim-owner', name: 'Attacker Supplier', category: 'goods' })
  });
  assert.equal(supplier.status, 401);
  assert.deepEqual(await supplier.json(), { error: 'authentication_required' });

  const offer = await fetch(base + '/api/v1/offers', {
    method: 'POST', headers,
    body: JSON.stringify({
      supplierId: 'victim-supplier', title: 'Injected offer',
      description: 'Unauthorized offer', category: 'goods', offerType: 'product',
      priceMinor: 100, currency: 'MAD', availabilityStatus: 'supplier_confirmed',
      fulfillmentType: 'supplier_direct', serviceAreas: [], shippingCountries: [], status: 'draft'
    })
  });
  assert.equal(offer.status, 401);
  assert.deepEqual(await offer.json(), { error: 'authentication_required' });
  assert.equal(store.suppliers.size, 1);
  assert.equal(store.offers.size, 0);
});

test('public agent manifest exposes a stable read-only capability contract without private fields', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.agents.set('manifest-agent', {
    id: 'manifest-agent',
    ownerId: 'private-manifest-owner',
    name: 'Sourcing Agent',
    description: 'Finds and compares supplier offers',
    endpoint: 'https://private.example.test/agent',
    capabilities: ['supplier.search', 'offer.compare', 'supplier.search', ''],
    status: 'active',
    createdAt: '2026-12-11T00:00:00.000Z'
  });
  store.agents.set('paused-manifest-agent', {
    id: 'paused-manifest-agent',
    ownerId: 'private-manifest-owner',
    name: 'Paused Agent',
    description: 'Not discoverable',
    endpoint: 'https://private.example.test/paused',
    capabilities: ['supplier.search'],
    status: 'paused',
    createdAt: '2026-12-11T00:00:00.000Z'
  });

  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const base = `http://127.0.0.1:${server.address().port}/api/v1/agents`;
  const response = await fetch(base + '/manifest-agent/manifest');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    schemaVersion: '1.0',
    protocol: 'broker-ucp/1',
    agent: {
      id: 'manifest-agent',
      name: 'Sourcing Agent',
      description: 'Finds and compares supplier offers'
    },
    capabilities: ['offer.compare', 'supplier.search'],
    discovery: {
      profile: '/api/v1/agents',
      manifest: '/api/v1/agents/manifest-agent/manifest'
    },
    security: {
      commerceActionsRequirePrincipalAuthorization: true,
      readOnlyDiscovery: true
    }
  });

  const paused = await fetch(base + '/paused-manifest-agent/manifest');
  assert.equal(paused.status, 404);
  assert.deepEqual(await paused.json(), { error: 'agent_not_found' });
});

test('public supplier discovery exposes only verified suppliers and an allowlisted profile', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.suppliers.set('verified-public-supplier', {
    id: 'verified-public-supplier',
    ownerId: 'private-supplier-owner',
    name: 'Verified Global Supplier',
    category: 'wholesale',
    description: 'Verified wholesale catalog',
    countryCode: 'MA',
    serviceAreas: ['Morocco'],
    languages: ['ar', 'fr'],
    verificationStatus: 'verified',
    status: 'active',
    verifiedAt: '2026-12-11T10:00:00.000Z',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    endpoint: 'https://private.example.test/supplier',
    apiKey: 'must-never-be-public'
  });
  store.suppliers.set('active-but-unverified', {
    id: 'active-but-unverified',
    ownerId: 'another-private-owner',
    name: 'Unverified Supplier',
    category: 'wholesale',
    verificationStatus: 'unverified',
    status: 'active'
  });

  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/suppliers`);
  assert.equal(response.status, 200);
  const suppliers = await response.json();
  assert.deepEqual(suppliers, [{
    id: 'verified-public-supplier',
    name: 'Verified Global Supplier',
    category: 'wholesale',
    description: 'Verified wholesale catalog',
    countryCode: 'MA',
    serviceAreas: ['Morocco'],
    languages: ['ar', 'fr'],
    verificationStatus: 'verified',
    status: 'active',
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-11T10:00:00.000Z',
    verifiedAt: '2026-12-11T10:00:00.000Z',
    ratingAverage: null,
    ratingCount: 0
  }]);
  const serialized = JSON.stringify(suppliers);
  assert.equal(serialized.includes('private-supplier-owner'), false);
  assert.equal(serialized.includes('private.example.test'), false);
  assert.equal(serialized.includes('must-never-be-public'), false);
  assert.equal(serialized.includes('active-but-unverified'), false);

  const detailResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/suppliers/verified-public-supplier`);
  assert.equal(detailResponse.status, 200);
  assert.deepEqual(await detailResponse.json(), suppliers[0]);
  const hiddenDetail = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/suppliers/active-but-unverified`);
  assert.equal(hiddenDetail.status, 404);
  assert.deepEqual(await hiddenDetail.json(), { error: 'supplier_not_found' });
});



test('supplier connector discovery returns only public manifests in stable registry order', async (t) => {
  const { createSupplierConnector, createSupplierConnectorRegistry } = await import('../../../packages/core/src/index.js');
  const registry = createSupplierConnectorRegistry({
    connectors: [
      createSupplierConnector({
        id: 'zeta', name: 'Zeta Supplier', capabilities: ['catalog.search'],
        operations: { searchCatalog: async () => ({ privateResult: true }) }
      }),
      createSupplierConnector({
        id: 'alpha', name: 'Alpha Supplier', capabilities: ['availability.check'],
        operations: { checkAvailability: async () => ({ privateResult: true }) }
      })
    ]
  });
  const server = createApiServer({ supplierConnectorRegistry: registry });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/supplier-connectors`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    protocol: 'broker-supplier/1',
    connectors: [
      { protocol: 'broker-supplier/1', connector: { id: 'alpha', name: 'Alpha Supplier' }, capabilities: ['availability.check'] },
      { protocol: 'broker-supplier/1', connector: { id: 'zeta', name: 'Zeta Supplier' }, capabilities: ['catalog.search'] }
    ]
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('supplier connector discovery safely returns an empty manifest list when no registry is configured', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/supplier-connectors`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { protocol: 'broker-supplier/1', connectors: [] });
});
