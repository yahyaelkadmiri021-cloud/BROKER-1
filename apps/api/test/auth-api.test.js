import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { hashPassword, issueToken } from '../src/auth.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('registers users and protects marketplace API with bearer tokens', async (t) => {
  const store = createStore();
  const secret = 'api-test-secret-with-more-than-thirty-two-characters';
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, token) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body)
  });

  const publicDiscovery = await fetch(base + '/api/v1/agents');
  assert.equal(publicDiscovery.status, 200);
  assert.deepEqual(await publicDiscovery.json(), []);

  const registered = await post('/api/v1/auth/register', { email: 'Broker.User@example.com', password: 'a-strong-password-123' });
  assert.equal(registered.status, 201);
  const { token, user } = await registered.json();
  assert.equal(user.email, 'broker.user@example.com');

  const duplicate = await post('/api/v1/auth/register', { email: 'broker.user@example.com', password: 'a-strong-password-123' });
  assert.equal(duplicate.status, 409);

  const login = await post('/api/v1/auth/login', { email: 'BROKER.USER@example.com', password: 'a-strong-password-123' });
  assert.equal(login.status, 200);

  const created = await post('/api/v1/agents', { name: 'Owner agent', capabilities: ['research'], ownerId: 'forged-owner' }, token);
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.ownerId, user.id);

  const reservedAgent = await post('/api/v1/agents', {
    id: 'broker-orchestration-system',
    name: 'Spoofed orchestration agent',
    capabilities: ['orchestration']
  }, token);
  assert.equal(reservedAgent.status, 400);
  assert.equal((await reservedAgent.json()).error, 'reserved_agent_id');
  assert.equal(store.agents.has('broker-orchestration-system'), false);

  const audit = await fetch(base + '/api/v1/audit', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(audit.status, 200);
  assert.ok((await audit.json()).some((event) => event.action === 'agent.created' && event.entityId === agent.id));

  const me = await fetch(base + '/api/v1/auth/me', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).id, user.id);
  store.close();
});


async function startAuthTestServer(t) {
  const store = createStore();
  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret: 'rate-limit-test-secret-with-at-least-32-characters'
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
}

test('registration is rate limited by client address', async (t) => {
  const post = await startAuthTestServer(t);
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await post('/api/v1/auth/register', {
      email: `registration-${attempt}@example.test`,
      password: 'a-strong-password-123'
    });
    assert.equal(response.status, 201);
  }
  const blocked = await post('/api/v1/auth/register', {
    email: 'registration-six@example.test',
    password: 'a-strong-password-123'
  });
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error, 'rate_limit_exceeded');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('login attempts are limited by client address and email pair', async (t) => {
  const post = await startAuthTestServer(t);
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const response = await post('/api/v1/auth/login', {
      email: 'nonexistent@example.test',
      password: 'wrong-password'
    });
    assert.equal(response.status, 401);
  }
  const blocked = await post('/api/v1/auth/login', {
    email: 'nonexistent@example.test',
    password: 'wrong-password'
  });
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error, 'rate_limit_exceeded');
});


test('concurrent registrations for one email create only one account across API instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-unique-email-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const stores = [createStore({ dbPath }), createStore({ dbPath })];
  const secret = 'multi-instance-registration-test-secret-32chars';
  const servers = stores.map((store) => createApiServer({
    store, requireAuth: true, authSecret: secret
  }));
  for (const server of servers) {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  }
  t.after(async () => {
    await Promise.all(servers.map((server) =>
      new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    ));
    stores.forEach((store) => store.close());
  });

  const responses = await Promise.all(servers.map((server, index) => fetch(
    `http://127.0.0.1:${server.address().port}/api/v1/auth/register`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'same-account@example.test',
        password: 'strong-registration-password-123-' + index
      })
    }
  )));
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
  stores[0].refresh('users');
  assert.equal([...stores[0].users.values()].filter((user) => user.email === 'same-account@example.test').length, 1);
});


test('agent identity verification is owner-requested and admin-approved only', async (t) => {
  const store = createStore();
  const secret = 'verification-test-secret-with-more-than-32-characters';
  const adminUserId = 'configured-platform-admin-id';
  store.users.set(adminUserId, { id: adminUserId, email: 'trust-admin@example.test', passwordHash: hashPassword('strong-password-12345'), role: 'member', createdAt: new Date().toISOString() });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret, adminUserIds: adminUserId });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, token) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body)
  });
  const register = async (email) => {
    const response = await post('/api/v1/auth/register', { email, password: 'strong-password-12345' });
    assert.equal(response.status, 201);
    return response.json();
  };

  const owner = await register('agent-owner@example.test');
  const adminLogin = await post('/api/v1/auth/login', { email: 'trust-admin@example.test', password: 'strong-password-12345' });
  assert.equal(adminLogin.status, 200);
  const admin = await adminLogin.json();
  assert.equal(admin.user.role, 'admin');
  assert.equal(owner.user.role, 'member');

  const created = await post('/api/v1/agents', {
    name: 'Verification candidate', category: 'research', capabilities: ['research']
  }, owner.token);
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.verificationStatus, 'unverified');

  const forged = await post(`/api/v1/admin/agents/${agent.id}/verification`, { status: 'verified' }, owner.token);
  assert.equal(forged.status, 403);

  const request = await post(`/api/v1/agents/${agent.id}/verification-requests`, { reason: 'Business registration available for review.' }, owner.token);
  assert.equal(request.status, 202);
  assert.equal((await request.json()).verificationStatus, 'pending');

  const pendingForMember = await fetch(base + '/api/v1/admin/agent-verifications', {
    headers: { authorization: 'Bearer ' + owner.token }
  });
  assert.equal(pendingForMember.status, 403);

  const queue = await fetch(base + '/api/v1/admin/agent-verifications', {
    headers: { authorization: 'Bearer ' + admin.token }
  });
  assert.equal(queue.status, 200);
  assert.equal((await queue.json()).some((item) => item.id === agent.id), true);

  const approved = await post(`/api/v1/admin/agents/${agent.id}/verification`, { status: 'verified', note: 'Reviewed by platform administrator.' }, admin.token);
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).verificationStatus, 'verified');

  const reputation = await fetch(base + `/api/v1/agents/${agent.id}/reputation`);
  assert.equal(reputation.status, 200);
  assert.equal((await reputation.json()).identityStatus, 'verified');
  const duplicateRequest = await post(`/api/v1/agents/${agent.id}/verification-requests`, {}, owner.token);
  assert.equal(duplicateRequest.status, 409);
});


test('deployment-configured owner is distinct from admins and cannot be self-assigned', async (t) => {
  const store = createStore();
  const secret = 'owner-role-test-secret-with-more-than-thirty-two-characters';
  const ownerId = 'immutable-owner-account-id';
  const adminId = 'delegated-admin-account-id';
  store.users.set(ownerId, { id: ownerId, email: 'owner@example.test', passwordHash: hashPassword('strong-password-12345'), role: 'member', createdAt: new Date().toISOString() });
  store.users.set(adminId, { id: adminId, email: 'admin@example.test', passwordHash: hashPassword('strong-password-12345'), role: 'member', createdAt: new Date().toISOString() });
  const server = createApiServer({
    store, requireAuth: true, authSecret: secret,
    ownerUserIds: ownerId, adminUserIds: adminId
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const ownerLogin = await post('/api/v1/auth/login', { email: 'owner@example.test', password: 'strong-password-12345' });
  const adminLogin = await post('/api/v1/auth/login', { email: 'admin@example.test', password: 'strong-password-12345' });
  assert.equal(ownerLogin.status, 200);
  assert.equal(adminLogin.status, 200);
  const owner = await ownerLogin.json();
  const admin = await adminLogin.json();
  assert.equal(owner.user.role, 'owner');
  assert.equal(admin.user.role, 'admin');

  const ownerMe = await fetch(base + '/api/v1/auth/me', { headers: { authorization: 'Bearer ' + owner.token } });
  const adminMe = await fetch(base + '/api/v1/auth/me', { headers: { authorization: 'Bearer ' + admin.token } });
  assert.equal((await ownerMe.json()).role, 'owner');
  assert.equal((await adminMe.json()).role, 'admin');

  const ownerQueue = await fetch(base + '/api/v1/admin/agent-verifications', { headers: { authorization: 'Bearer ' + owner.token } });
  const adminQueue = await fetch(base + '/api/v1/admin/agent-verifications', { headers: { authorization: 'Bearer ' + admin.token } });
  assert.equal(ownerQueue.status, 200);
  assert.equal(adminQueue.status, 200);

  const forgedRegistration = await post('/api/v1/auth/register', {
    email: 'self-appointed@example.test',
    password: 'strong-password-12345',
    role: 'owner'
  });
  assert.equal(forgedRegistration.status, 201);
  const forged = await forgedRegistration.json();
  assert.equal(forged.user.role, 'member');
  const forgedMe = await fetch(base + '/api/v1/auth/me', { headers: { authorization: 'Bearer ' + forged.token } });
  assert.equal((await forgedMe.json()).role, 'member');
});


test('signed JWT role claims cannot elevate a persisted member account', async (t) => {
  const store = createStore();
  const secret = 'jwt-role-claim-test-secret-with-at-least-32-characters';
  const memberId = 'ordinary-member-account';
  store.users.set(memberId, {
    id: memberId,
    email: 'ordinary-member@example.test',
    passwordHash: hashPassword('strong-member-password-123'),
    role: 'member',
    createdAt: new Date().toISOString()
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });

  // Even a correctly signed token carrying an elevated role must not override
  // the account's persisted/configured authorization state.
  const forgedRoleToken = issueToken({ id: memberId, role: 'owner' }, secret);
  const me = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/me`, {
    headers: { authorization: `Bearer ${forgedRoleToken}` }
  });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).role, 'member');

  const adminOnly = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/admin/agent-verifications`, {
    headers: { authorization: `Bearer ${forgedRoleToken}` }
  });
  assert.equal(adminOnly.status, 403);
});


test('login returns the same generic failure for unknown accounts and incorrect passwords', async (t) => {
  const post = await startAuthTestServer(t);
  const registration = await post('/api/v1/auth/register', {
    email: 'known-account@example.test',
    password: 'known-account-password-123'
  });
  assert.equal(registration.status, 201);

  const knownAccountFailure = await post('/api/v1/auth/login', {
    email: 'known-account@example.test',
    password: 'incorrect-password-123'
  });
  const unknownAccountFailure = await post('/api/v1/auth/login', {
    email: 'unknown-account@example.test',
    password: 'incorrect-password-123'
  });

  assert.equal(knownAccountFailure.status, 401);
  assert.equal(unknownAccountFailure.status, 401);
  assert.deepEqual(await knownAccountFailure.json(), await unknownAccountFailure.json());
});
