import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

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
  const audit = await fetch(base + '/api/v1/audit', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(audit.status, 200);
  assert.ok((await audit.json()).some((event) => event.action === 'agent.created' && event.entityId === agent.id));

  const me = await fetch(base + '/api/v1/auth/me', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).id, user.id);
  store.close();
});
