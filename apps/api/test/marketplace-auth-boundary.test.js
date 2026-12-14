import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

const AUTH_SECRET = 'test-only-secret-with-at-least-32-characters';

async function withServer(t) {
  const server = createApiServer({ requireAuth: true, authSecret: AUTH_SECRET });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

async function register(base, email) {
  const response = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'test-password-123' })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function createAgent(base, token, id, ownerId) {
  return fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id, name: id, ownerId, capabilities: ['research'] })
  });
}

test('protected marketplace rejects anonymous writes and derives agent ownership from the token', async (t) => {
  const base = await withServer(t);
  const anonymous = await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'anonymous-agent', name: 'Anonymous', ownerId: 'victim' })
  });
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { error: 'authentication_required' });

  const account = await register(base, 'owner@example.test');
  const created = await createAgent(base, account.token, 'owned-agent', 'forged-owner');
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.ownerId, account.user.id);
});

test('protected marketplace prevents another account from publishing a provider listing', async (t) => {
  const base = await withServer(t);
  const owner = await register(base, 'provider@example.test');
  const other = await register(base, 'other@example.test');
  const agentResponse = await createAgent(base, owner.token, 'provider-agent', owner.user.id);
  assert.equal(agentResponse.status, 201);

  const listing = await fetch(`${base}/api/v1/listings`, {
    method: 'POST',
    headers: { authorization: `Bearer ${other.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      providerId: 'provider-agent',
      title: 'Unauthorized listing',
      description: 'Must not be published',
      category: 'research',
      priceMinor: 1000,
      currency: 'USD'
    })
  });
  assert.equal(listing.status, 403);
  assert.deepEqual(await listing.json(), { error: 'provider_not_owned_by_user' });
});
