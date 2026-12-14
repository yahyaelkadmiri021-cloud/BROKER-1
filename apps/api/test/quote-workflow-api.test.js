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

  const quoteResponse = await post(`/api/v1/agent-inquiries/${inquiry.id}/respond`, {
    decision: 'quote', amountMinor: 12500, currency: 'usd', duration: '3 business days', terms: 'One revision included.'
  }, providerUser.token);
  assert.equal(quoteResponse.status, 200);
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
