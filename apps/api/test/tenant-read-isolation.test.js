import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

const AUTH_SECRET = 'tenant-isolation-test-secret-at-least-32-characters';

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

async function createOwnedAgent(base, token, id) {
  const response = await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id, name: id, capabilities: ['research'] })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function createOwnedTask(base, token, agentId, id) {
  const response = await fetch(`${base}/api/v1/tasks`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      id,
      title: id,
      description: 'Tenant isolation fixture',
      requiredCapability: 'research',
      createdBy: agentId
    })
  });
  assert.equal(response.status, 201);
  return response.json();
}

test('authenticated task and audit collections never disclose another tenant records', async (t) => {
  const base = await withServer(t);
  const alice = await register(base, 'tenant-alice@example.test');
  const bob = await register(base, 'tenant-bob@example.test');

  const aliceAgent = await createOwnedAgent(base, alice.token, 'alice-agent');
  const bobAgent = await createOwnedAgent(base, bob.token, 'bob-agent');
  await createOwnedTask(base, alice.token, aliceAgent.id, 'alice-task');
  await createOwnedTask(base, bob.token, bobAgent.id, 'bob-task');

  const aliceTasksResponse = await fetch(`${base}/api/v1/tasks`, {
    headers: { authorization: `Bearer ${alice.token}` }
  });
  assert.equal(aliceTasksResponse.status, 200);
  const aliceTasks = await aliceTasksResponse.json();
  assert.deepEqual(aliceTasks.map((task) => task.id), ['alice-task']);

  const bobTasksResponse = await fetch(`${base}/api/v1/tasks`, {
    headers: { authorization: `Bearer ${bob.token}` }
  });
  assert.equal(bobTasksResponse.status, 200);
  const bobTasks = await bobTasksResponse.json();
  assert.deepEqual(bobTasks.map((task) => task.id), ['bob-task']);

  const aliceAudit = await (await fetch(`${base}/api/v1/audit`, {
    headers: { authorization: `Bearer ${alice.token}` }
  })).json();
  const bobAudit = await (await fetch(`${base}/api/v1/audit`, {
    headers: { authorization: `Bearer ${bob.token}` }
  })).json();

  assert.ok(aliceAudit.length > 0);
  assert.ok(bobAudit.length > 0);
  assert.ok(aliceAudit.every((event) => event.userId === alice.user.id));
  assert.ok(bobAudit.every((event) => event.userId === bob.user.id));
  assert.ok(aliceAudit.every((event) => event.entityId !== 'bob-task'));
  assert.ok(bobAudit.every((event) => event.entityId !== 'alice-task'));
});
