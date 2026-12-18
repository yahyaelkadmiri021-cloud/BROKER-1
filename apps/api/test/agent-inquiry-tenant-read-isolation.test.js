import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

const AUTH_SECRET = 'inquiry-tenant-isolation-secret-at-least-32-characters';

async function withServer(t) {
  const server = createApiServer({ requireAuth: true, authSecret: AUTH_SECRET });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())
  ));
  return `http://127.0.0.1:${server.address().port}`;
}

async function register(base, email) {
  const response = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'inquiry-test-password-123' })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function createAgent(base, account, id) {
  const response = await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${account.token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ id, name: id, capabilities: ['research'] })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function submitInquiry(base, requester, requesterAgent, providerAgent, message) {
  const response = await fetch(`${base}/api/v1/agent-inquiries`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${requester.token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      requesterAgentId: requesterAgent.id,
      providerAgentId: providerAgent.id,
      requestType: 'quote',
      message
    })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function listInquiries(base, account) {
  const response = await fetch(`${base}/api/v1/agent-inquiries`, {
    headers: { authorization: `Bearer ${account.token}` }
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('agent inquiry collection is visible only to its requester and provider accounts', async (t) => {
  const base = await withServer(t);
  const buyerA = await register(base, 'inquiry-buyer-a@example.test');
  const sellerA = await register(base, 'inquiry-seller-a@example.test');
  const buyerB = await register(base, 'inquiry-buyer-b@example.test');
  const sellerB = await register(base, 'inquiry-seller-b@example.test');
  const outsider = await register(base, 'inquiry-outsider@example.test');

  const buyerAgentA = await createAgent(base, buyerA, 'inquiry-buyer-agent-a');
  const sellerAgentA = await createAgent(base, sellerA, 'inquiry-seller-agent-a');
  const buyerAgentB = await createAgent(base, buyerB, 'inquiry-buyer-agent-b');
  const sellerAgentB = await createAgent(base, sellerB, 'inquiry-seller-agent-b');

  const inquiryA = await submitInquiry(base, buyerA, buyerAgentA, sellerAgentA, 'Private quote request A');
  const inquiryB = await submitInquiry(base, buyerB, buyerAgentB, sellerAgentB, 'Private quote request B');

  assert.deepEqual((await listInquiries(base, buyerA)).map((item) => item.id), [inquiryA.id]);
  assert.deepEqual((await listInquiries(base, sellerA)).map((item) => item.id), [inquiryA.id]);
  assert.deepEqual((await listInquiries(base, buyerB)).map((item) => item.id), [inquiryB.id]);
  assert.deepEqual((await listInquiries(base, sellerB)).map((item) => item.id), [inquiryB.id]);
  assert.deepEqual(await listInquiries(base, outsider), []);
});
