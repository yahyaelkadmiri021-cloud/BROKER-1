import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { hashPassword } from '../src/auth.js';

async function withServer(t) {
  const store = createStore();
  const adminId = 'configured-platform-admin-id';
  store.insertUserIfEmailAbsent({ id: adminId, email: 'admin@example.test', passwordHash: hashPassword('verification-test-password-2026'), role: 'member', createdAt: new Date().toISOString() });
  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret: 'agent-verification-test-secret-with-more-than-thirty-two-characters',
    adminUserIds: adminId
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}


async function login(base, email) {
  const response = await fetch(base + '/api/v1/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'verification-test-password-2026' })
  });
  assert.equal(response.status, 200);
  return (await response.json()).token;
}

async function register(base, email) {
  const response = await fetch(base + '/api/v1/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'verification-test-password-2026' })
  });
  assert.equal(response.status, 201);
  return (await response.json()).token;
}

test('agent verification is owner-requested and restricted to configured administrators', async (t) => {
  const base = await withServer(t);
  const adminToken = await login(base, 'admin@example.test');
  const ownerToken = await register(base, 'owner@example.test');
  const otherToken = await register(base, 'other@example.test');
  const auth = (token) => ({ authorization: 'Bearer ' + token, 'content-type': 'application/json' });

  const created = await fetch(base + '/api/v1/agents', {
    method: 'POST', headers: auth(ownerToken),
    body: JSON.stringify({ name: 'Supplier Agent', capabilities: ['wholesale'], verificationStatus: 'verified' })
  });
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.verificationStatus, 'unverified');

  const foreignRequest = await fetch(base + '/api/v1/agents/' + agent.id + '/verification-requests', {
    method: 'POST', headers: auth(otherToken), body: JSON.stringify({ reason: 'Not my agent' })
  });
  assert.equal(foreignRequest.status, 403);

  const requested = await fetch(base + '/api/v1/agents/' + agent.id + '/verification-requests', {
    method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ reason: 'Business registration available for review' })
  });
  assert.equal(requested.status, 202);
  assert.equal((await requested.json()).verificationStatus, 'pending');

  const memberQueue = await fetch(base + '/api/v1/admin/agent-verifications', { headers: auth(ownerToken) });
  assert.equal(memberQueue.status, 403);
  const queue = await fetch(base + '/api/v1/admin/agent-verifications', { headers: auth(adminToken) });
  assert.equal(queue.status, 200);
  assert.equal((await queue.json())[0].id, agent.id);

  const memberDecision = await fetch(base + '/api/v1/admin/agents/' + agent.id + '/verification', {
    method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ status: 'verified' })
  });
  assert.equal(memberDecision.status, 403);

  const approved = await fetch(base + '/api/v1/admin/agents/' + agent.id + '/verification', {
    method: 'POST', headers: auth(adminToken), body: JSON.stringify({ status: 'verified', note: 'Evidence reviewed by administrator' })
  });
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).verificationStatus, 'verified');

  const reputation = await fetch(base + '/api/v1/agents/' + agent.id + '/reputation');
  assert.equal(reputation.status, 200);
  assert.equal((await reputation.json()).identityStatus, 'verified');
});

test('agent verification rejects invalid decisions and duplicate pending requests', async (t) => {
  const base = await withServer(t);
  const adminToken = await login(base, 'admin@example.test');
  const ownerToken = await register(base, 'owner2@example.test');
  const headers = { authorization: 'Bearer ' + ownerToken, 'content-type': 'application/json' };
  const created = await fetch(base + '/api/v1/agents', {
    method: 'POST', headers, body: JSON.stringify({ name: 'Another Agent' })
  });
  const agent = await created.json();

  const first = await fetch(base + '/api/v1/agents/' + agent.id + '/verification-requests', {
    method: 'POST', headers, body: JSON.stringify({})
  });
  assert.equal(first.status, 202);
  const duplicate = await fetch(base + '/api/v1/agents/' + agent.id + '/verification-requests', {
    method: 'POST', headers, body: JSON.stringify({})
  });
  assert.equal(duplicate.status, 409);

  const invalid = await fetch(base + '/api/v1/admin/agents/' + agent.id + '/verification', {
    method: 'POST', headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'verified_by_owner' })
  });
  assert.equal(invalid.status, 400);
});


test('supplier verification status stays synchronized across its supplier profile and public directory', async (t) => {
  const base = await withServer(t);
  const adminToken = await login(base, 'admin@example.test');
  const ownerToken = await register(base, 'supplier-owner@example.test');
  const auth = (token) => ({ authorization: 'Bearer ' + token, 'content-type': 'application/json' });

  const created = await fetch(base + '/api/v1/suppliers', {
    method: 'POST',
    headers: auth(ownerToken),
    body: JSON.stringify({
      name: 'North America Components',
      description: 'Wholesale electronic components',
      category: 'wholesale',
      supplierProfile: {
        country: 'United States', countryCode: 'US', type: 'wholesaler',
        categories: ['electronics'], currencies: ['USD']
      }
    })
  });
  assert.equal(created.status, 201);
  const supplier = await created.json();
  assert.equal(supplier.verificationStatus, 'unverified');
  assert.equal(supplier.supplierProfile.verificationStatus, 'unverified');

  const requested = await fetch(base + '/api/v1/agents/' + supplier.id + '/verification-requests', {
    method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ reason: 'Company registration available' })
  });
  assert.equal(requested.status, 202);
  const pending = await requested.json();
  assert.equal(pending.verificationStatus, 'pending');

  const publicPending = await (await fetch(base + '/api/v1/suppliers')).json();
  const pendingSupplier = publicPending.find((item) => item.id === supplier.id);
  assert.equal(pendingSupplier.verificationStatus, 'pending');
  assert.equal(pendingSupplier.supplierProfile.verificationStatus, 'pending');

  const approved = await fetch(base + '/api/v1/admin/agents/' + supplier.id + '/verification', {
    method: 'POST', headers: auth(adminToken),
    body: JSON.stringify({ status: 'verified', note: 'Supplier evidence reviewed' })
  });
  assert.equal(approved.status, 200);

  const publicVerified = await (await fetch(base + '/api/v1/suppliers')).json();
  const verifiedSupplier = publicVerified.find((item) => item.id === supplier.id);
  assert.equal(verifiedSupplier.verificationStatus, 'verified');
  assert.equal(verifiedSupplier.supplierProfile.verificationStatus, 'verified');
  assert.equal(verifiedSupplier.supplierProfile.verificationNote, 'Supplier evidence reviewed');
});
