import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

test('concurrent acceptance of one quote creates exactly one order', async (t) => {
  const store = createStore();
  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret: 'quote-accept-race-test-secret-more-than-32-chars'
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
    store.close();
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, token) => fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });
  const register = async (email) => {
    const response = await post('/api/v1/auth/register', {
      email,
      password: 'quote-accept-race-password-123'
    });
    assert.equal(response.status, 201);
    return response.json();
  };
  const buyer = await register('quote-race-buyer@example.test');
  const seller = await register('quote-race-seller@example.test');

  const createAgent = async (name, token) => {
    const response = await post('/api/v1/agents', {
      name,
      capabilities: ['research']
    }, token);
    assert.equal(response.status, 201);
    return response.json();
  };
  const requester = await createAgent('Quote race buyer agent', buyer.token);
  const provider = await createAgent('Quote race supplier agent', seller.token);

  const submitted = await post('/api/v1/agent-inquiries', {
    requesterAgentId: requester.id,
    providerAgentId: provider.id,
    requestType: 'quote',
    message: 'Prepare a market research report.'
  }, buyer.token);
  assert.equal(submitted.status, 201);
  const inquiry = await submitted.json();

  const quoted = await post(`/api/v1/agent-inquiries/${inquiry.id}/respond`, {
    decision: 'quote',
    amountMinor: 8750,
    currency: 'USD',
    duration: '4 business days',
    terms: 'One revision included.'
  }, seller.token);
  assert.equal(quoted.status, 200);
  assert.equal((await quoted.json()).status, 'quoted');

  const outcomes = await Promise.all([
    post(`/api/v1/agent-inquiries/${inquiry.id}/accept`, {}, buyer.token),
    post(`/api/v1/agent-inquiries/${inquiry.id}/accept`, {}, buyer.token)
  ]);
  assert.deepEqual(outcomes.map((response) => response.status).sort(), [200, 409]);

  const success = outcomes.find((response) => response.status === 200);
  const accepted = await success.json();
  assert.equal(accepted.inquiry.status, 'accepted');
  assert.equal(accepted.order.sourceInquiryId, inquiry.id);
  assert.equal(accepted.order.budgetMinor, 8750);
  assert.equal(accepted.order.currency, 'USD');

  const createdOrders = [...store.orders.values()].filter((order) => order.sourceInquiryId === inquiry.id);
  assert.equal(createdOrders.length, 1);
  assert.equal(createdOrders[0].id, accepted.order.id);
  assert.equal(store.inquiries.get(inquiry.id).orderId, accepted.order.id);
});
