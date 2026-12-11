import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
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

  const blocked = await fetch(base + '/api/v1/agents');
  assert.equal(blocked.status, 401);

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


test('admin bootstrap requires a high-entropy secret as well as the configured email', async (t) => {
  const previousEmail = process.env.BROKER_ADMIN_EMAIL;
  const previousToken = process.env.BROKER_ADMIN_BOOTSTRAP_TOKEN;
  t.after(() => {
    if (previousEmail === undefined) delete process.env.BROKER_ADMIN_EMAIL;
    else process.env.BROKER_ADMIN_EMAIL = previousEmail;
    if (previousToken === undefined) delete process.env.BROKER_ADMIN_BOOTSTRAP_TOKEN;
    else process.env.BROKER_ADMIN_BOOTSTRAP_TOKEN = previousToken;
  });
  process.env.BROKER_ADMIN_EMAIL = 'admin-one@example.test';
  process.env.BROKER_ADMIN_BOOTSTRAP_TOKEN = 'a-long-random-bootstrap-secret-for-tests-123456';
  const post = await startAuthTestServer(t);

  const withoutSecret = await post('/api/v1/auth/register', {
    email: 'admin-one@example.test',
    password: 'a-strong-password-123'
  });
  assert.equal(withoutSecret.status, 403);
  assert.equal((await withoutSecret.json()).error, 'admin_bootstrap_token_required');

  const withSecret = await post('/api/v1/auth/register', {
    email: 'admin-one@example.test',
    password: 'a-strong-password-123',
    adminBootstrapToken: process.env.BROKER_ADMIN_BOOTSTRAP_TOKEN
  });
  assert.equal(withSecret.status, 201);
  assert.equal((await withSecret.json()).user.role, 'admin');

  const wrongSecret = await post('/api/v1/auth/register', {
    email: 'admin-three@example.test',
    password: 'a-strong-password-123',
    adminBootstrapToken: 'wrong-bootstrap-secret'
  });
  assert.equal(wrongSecret.status, 201);
  assert.equal((await wrongSecret.json()).user.role, 'member');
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

test('audit log requires authentication and scopes member access while administrators can review all events', async (t) => {
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'audit-access-test-secret-with-at-least-32-characters';
  const member = { id: 'audit-member', email: 'member@example.test', role: 'member' };
  const admin = { id: 'audit-admin', email: 'admin@example.test', role: 'admin' };
  store.users.set(member.id, member);
  store.users.set(admin.id, admin);
  store.audit.set('member-event', {
    id: 'member-event', userId: member.id, action: 'member.action',
    entityType: 'task', entityId: 'task-member', details: {}, createdAt: new Date().toISOString()
  });
  store.audit.set('admin-event', {
    id: 'admin-event', userId: admin.id, action: 'admin.action',
    entityType: 'supplier', entityId: 'supplier-admin', details: {}, createdAt: new Date().toISOString()
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const anonymous = await fetch(base + '/api/v1/audit');
  assert.equal(anonymous.status, 401);

  const memberResponse = await fetch(base + '/api/v1/audit', {
    headers: { authorization: 'Bearer ' + issueToken(member, secret) }
  });
  assert.equal(memberResponse.status, 200);
  assert.deepEqual((await memberResponse.json()).map((event) => event.id), ['member-event']);

  const adminResponse = await fetch(base + '/api/v1/audit', {
    headers: { authorization: 'Bearer ' + issueToken(admin, secret) }
  });
  assert.equal(adminResponse.status, 200);
  assert.deepEqual(new Set((await adminResponse.json()).map((event) => event.id)), new Set(['member-event', 'admin-event']));
});


test('quote and approval reads always require authentication and enforce owner isolation', async (t) => {
  const { createStore } = await import('../src/store.js');
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const owner = { id: 'quote-owner', email: 'quote-owner@example.com', role: 'member' };
  const other = { id: 'quote-other', email: 'quote-other@example.com', role: 'member' };
  const secret = 'quote-read-access-test-secret-with-at-least-32-characters';
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  store.quotes.set('private-quote', {
    id: 'private-quote', principalId: owner.id, agentId: 'owner-agent',
    totalMinor: 4200, currency: 'MAD', status: 'ready_for_approval'
  });
  store.approvals.set('private-approval', {
    id: 'private-approval', principalId: owner.id, quoteId: 'private-quote',
    maxTotalMinor: 5000, currency: 'MAD', status: 'authorized'
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const path of ['/api/v1/quotes/private-quote', '/api/v1/approvals/private-approval']) {
    const anonymous = await fetch(base + path);
    assert.equal(anonymous.status, 401);

    const crossAccount = await fetch(base + path, {
      headers: { authorization: 'Bearer ' + issueToken(other, secret) }
    });
    assert.equal(crossAccount.status, 403);

    const ownerRead = await fetch(base + path, {
      headers: { authorization: 'Bearer ' + issueToken(owner, secret) }
    });
    assert.equal(ownerRead.status, 200);
  }
});


test('order listing requires authentication even when optional-auth mode is configured', async (t) => {
  const store = createStore();
  store.orders.set('private-order', {
    id: 'private-order', requesterId: 'buyer-agent', providerId: 'supplier-1',
    status: 'requested', budgetMinor: 5000, currency: 'MAD'
  });
  const server = createApiServer({ store, requireAuth: false });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/orders`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'authentication_required');
});


test('order listing returns only orders involving the authenticated account', async (t) => {
  const { issueToken } = await import('../src/auth.js');
  const store = createStore();
  const secret = 'order-list-owner-test-secret-with-at-least-32-characters';
  const owner = { id: 'order-owner', email: 'owner@example.test', role: 'member' };
  const other = { id: 'order-other', email: 'other@example.test', role: 'member' };
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  store.agents.set('owner-buyer-agent', { id: 'owner-buyer-agent', ownerId: owner.id });
  store.agents.set('other-buyer-agent', { id: 'other-buyer-agent', ownerId: other.id });
  store.orders.set('owner-order', {
    id: 'owner-order', requesterId: 'owner-buyer-agent', providerId: 'other-supplier',
    description: 'Owner order', status: 'requested'
  });
  store.orders.set('other-order', {
    id: 'other-order', requesterId: 'other-buyer-agent', providerId: 'unowned-provider',
    description: 'Other order', status: 'requested'
  });
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const url = `http://127.0.0.1:${server.address().port}/api/v1/orders`;

  const ownerResponse = await fetch(url, {
    headers: { authorization: 'Bearer ' + issueToken(owner, secret) }
  });
  assert.equal(ownerResponse.status, 200);
  assert.deepEqual((await ownerResponse.json()).map((order) => order.id), ['owner-order']);

  const otherResponse = await fetch(url, {
    headers: { authorization: 'Bearer ' + issueToken(other, secret) }
  });
  assert.equal(otherResponse.status, 200);
  assert.deepEqual((await otherResponse.json()).map((order) => order.id), ['other-order']);
});
