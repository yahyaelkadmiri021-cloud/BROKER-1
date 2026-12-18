import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

test('quote workflow enforces provider and requester ownership and accepts a priced offer', async (t) => {
  const store = createStore();
  const secret = 'quote-workflow-test-secret-with-more-than-32-chars';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, token) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body)
  });
  const register = async email => {
    const response = await post('/api/v1/auth/register', { email, password: 'a-strong-password-123' });
    assert.equal(response.status, 201);
    return response.json();
  };
  const requesterUser = await register('requester-quote@example.test');
  const providerUser = await register('provider-quote@example.test');
  const outsiderUser = await register('outsider-quote@example.test');
  const createAgent = async (name, token) => {
    const response = await post('/api/v1/agents', { name, capabilities: ['research'] }, token);
    assert.equal(response.status, 201);
    return response.json();
  };
  const requester = await createAgent('Requester agent', requesterUser.token);
  const provider = await createAgent('Provider agent', providerUser.token);
  const outsider = await createAgent('Outsider agent', outsiderUser.token);
  const submitted = await post('/api/v1/agent-inquiries', {
    requesterAgentId: requester.id, providerAgentId: provider.id, requestType: 'quote', message: 'Research a market and provide a concise report.'
  }, requesterUser.token);
  assert.equal(submitted.status, 201);
  const inquiry = await submitted.json();

  const unauthenticated = await post(`/api/v1/agent-inquiries/${inquiry.id}/respond`, {
    decision: 'quote', amountMinor: 12500, currency: 'USD', duration: '3 days'
  });
  assert.equal(unauthenticated.status, 401);

  const wrongProvider = await post(`/api/v1/agent-inquiries/${inquiry.id}/respond`, {
    decision: 'quote', amountMinor: 12500, currency: 'USD', duration: '3 days'
  }, requesterUser.token);
  assert.equal(wrongProvider.status, 403);

  const concurrentQuotes = await Promise.all([1, 2].map(() => post(`/api/v1/agent-inquiries/${inquiry.id}/respond`, {
    decision: 'quote', amountMinor: 12500, currency: 'usd', duration: '3 business days', terms: 'One revision included.'
  }, providerUser.token)));
  assert.deepEqual(concurrentQuotes.map((response) => response.status).sort(), [200, 409]);
  const quoteResponse = concurrentQuotes.find((response) => response.status === 200);
  const quoted = await quoteResponse.json();
  assert.equal(quoted.status, 'quoted');
  assert.deepEqual(quoted.quote, { amountMinor: 12500, currency: 'USD', duration: '3 business days', terms: 'One revision included.' });

  const outsiderAccept = await post(`/api/v1/agent-inquiries/${inquiry.id}/accept`, {}, outsiderUser.token);
  assert.equal(outsiderAccept.status, 403);

  const accepted = await post(`/api/v1/agent-inquiries/${inquiry.id}/accept`, {}, requesterUser.token);
  assert.equal(accepted.status, 200);
  const acceptedResult = await accepted.json();
  assert.equal(acceptedResult.inquiry.status, 'accepted');
  assert.equal(acceptedResult.order.status, 'accepted');
  assert.equal(acceptedResult.order.budgetMinor, 12500);
  assert.equal(acceptedResult.order.sourceInquiryId, inquiry.id);
  assert.equal(store.orders.get(acceptedResult.order.id).providerId, provider.id);
  assert.equal(store.inquiries.get(inquiry.id).orderId, acceptedResult.order.id);

  const duplicateAccept = await post(`/api/v1/agent-inquiries/${inquiry.id}/accept`, {}, requesterUser.token);
  assert.equal(duplicateAccept.status, 409);
  assert.equal((await duplicateAccept.json()).error, 'quote_not_available');
  assert.equal(store.inquiries.get(inquiry.id).quote.amountMinor, 12500);
});


test('unverified supplier cannot publish listings or complete quote orders', async (t) => {
  const store = createStore();
  const secret = 'verified-supplier-test-secret-with-more-than-32-chars';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, token) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(body)
  });
  const register = async (email) => {
    const response = await fetch(base + '/api/v1/auth/register', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'a-strong-password-123' })
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const requesterUser = await register('buyer-verified-check@example.test');
  const supplierUser = await register('seller-verified-check@example.test');
  const createAgent = async (name, token, supplierProfile) => {
    const response = await post('/api/v1/agents', { name, capabilities: ['wholesale'], ...(supplierProfile ? { supplierProfile } : {}) }, token);
    assert.equal(response.status, 201);
    return response.json();
  };
  const requester = await createAgent('Buyer agent', requesterUser.token);
  const supplier = await createAgent('Unverified supplier', supplierUser.token, {
    country: 'Canada', countryCode: 'CA', type: 'wholesaler', categories: ['electronics'], currencies: ['CAD']
  });
  assert.equal(supplier.supplierProfile.verificationStatus, 'unverified');

  const listing = await post('/api/v1/listings', {
    providerId: supplier.id, title: 'Electronic parts', description: 'Bulk components',
    category: 'electronics', priceMinor: 10000, currency: 'CAD'
  }, supplierUser.token);
  assert.equal(listing.status, 403);
  assert.deepEqual(await listing.json(), { error: 'supplier_verification_required' });

  const inquiry = await post('/api/v1/agent-inquiries', {
    requesterAgentId: requester.id, providerAgentId: supplier.id,
    requestType: 'quote', message: 'Quote for bulk electronic components'
  }, requesterUser.token);
  assert.equal(inquiry.status, 201);
  const inquiryData = await inquiry.json();

  const quote = await post('/api/v1/agent-inquiries/' + inquiryData.id + '/respond', {
    decision: 'quote', amountMinor: 10000, currency: 'CAD', duration: '7 days'
  }, supplierUser.token);
  assert.equal(quote.status, 403);
  assert.deepEqual(await quote.json(), { error: 'supplier_verification_required' });

  // Simulate the state produced by the existing administrator verification workflow.
  const verifiedSupplier = {
    ...store.agents.get(supplier.id),
    verificationStatus: 'verified',
    supplierProfile: { ...supplier.supplierProfile, verificationStatus: 'verified' }
  };
  store.agents.set(supplier.id, verifiedSupplier);
  const approvedListing = await post('/api/v1/listings', {
    providerId: supplier.id, title: 'Electronic parts', description: 'Bulk components',
    category: 'electronics', priceMinor: 10000, currency: 'CAD'
  }, supplierUser.token);
  assert.equal(approvedListing.status, 201);

  const acceptedAfterVerificationInquiry = await post('/api/v1/agent-inquiries', {
    requesterAgentId: requester.id, providerAgentId: supplier.id,
    requestType: 'quote', message: 'Second quote after verification'
  }, requesterUser.token);
  assert.equal(acceptedAfterVerificationInquiry.status, 201);
  const secondInquiry = await acceptedAfterVerificationInquiry.json();
  const secondQuote = await post('/api/v1/agent-inquiries/' + secondInquiry.id + '/respond', {
    decision: 'quote', amountMinor: 12000, currency: 'CAD', duration: '10 days'
  }, supplierUser.token);
  assert.equal(secondQuote.status, 200);

  const suspendedSupplier = {
    ...store.agents.get(supplier.id),
    verificationStatus: 'suspended',
    supplierProfile: { ...store.agents.get(supplier.id).supplierProfile, verificationStatus: 'suspended' }
  };
  store.agents.set(supplier.id, suspendedSupplier);
  const staleQuoteAcceptance = await post('/api/v1/agent-inquiries/' + secondInquiry.id + '/accept', {}, requesterUser.token);
  assert.equal(staleQuoteAcceptance.status, 403);
  assert.deepEqual(await staleQuoteAcceptance.json(), { error: 'supplier_verification_required' });

  store.agents.set(supplier.id, {
    ...store.agents.get(supplier.id),
    supplierProfile: { ...store.agents.get(supplier.id).supplierProfile, verificationStatus: 'verified' }
  });
  // Simulate verification revocation after the route check but before the atomic write.
  const thirdInquiryResponse = await post('/api/v1/agent-inquiries', {
    requesterAgentId: requester.id, providerAgentId: supplier.id,
    requestType: 'quote', message: 'Quote during a verification-state race'
  }, requesterUser.token);
  assert.equal(thirdInquiryResponse.status, 201);
  const thirdInquiry = await thirdInquiryResponse.json();
  const originalRespondAtomically = store.respondInquiryAtomically;
  store.respondInquiryAtomically = (...args) => {
    const currentSupplier = store.agents.get(supplier.id);
    store.agents.set(supplier.id, {
      ...currentSupplier,
      supplierProfile: { ...currentSupplier.supplierProfile, verificationStatus: 'suspended' }
    });
    return originalRespondAtomically(...args);
  };
  const racedQuote = await post('/api/v1/agent-inquiries/' + thirdInquiry.id + '/respond', {
    decision: 'quote', amountMinor: 15000, currency: 'CAD', duration: '5 days'
  }, supplierUser.token);
  assert.equal(racedQuote.status, 403);
  assert.deepEqual(await racedQuote.json(), { error: 'supplier_verification_required' });
  assert.equal(store.inquiries.get(thirdInquiry.id).status, 'submitted');
});
