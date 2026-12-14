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

async function createAgent(base, token, id) {
  const response = await fetch(`${base}/api/v1/agents`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id, name: id, ownerId: 'forged-owner', capabilities: ['research'] })
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function createTask(base, token, createdBy, id = 'research-task') {
  return fetch(`${base}/api/v1/tasks`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      id,
      title: 'Research task',
      description: 'Prepare a short research report',
      requiredCapability: 'research',
      createdBy
    })
  });
}

test('protected task creation rejects an agent owned by another account', async (t) => {
  const base = await withServer(t);
  const owner = await register(base, 'task-owner@example.test');
  const attacker = await register(base, 'task-attacker@example.test');
  await createAgent(base, owner.token, 'owner-agent');

  const response = await createTask(base, attacker.token, 'owner-agent', 'forged-task');
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'creator_not_owned_by_user' });
});

test('protected task claim and status updates reject agents owned by another account', async (t) => {
  const base = await withServer(t);
  const owner = await register(base, 'task-author@example.test');
  const assigned = await register(base, 'task-assignee@example.test');
  const attacker = await register(base, 'task-outsider@example.test');

  await createAgent(base, owner.token, 'task-author-agent');
  await createAgent(base, assigned.token, 'task-assigned-agent');
  await createAgent(base, attacker.token, 'task-attacker-agent');

  const created = await createTask(base, owner.token, 'task-author-agent', 'owned-task');
  assert.equal(created.status, 201);

  const unauthorizedClaim = await fetch(`${base}/api/v1/tasks/owned-task/claim`, {
    method: 'POST',
    headers: { authorization: `Bearer ${attacker.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ agentId: 'task-assigned-agent' })
  });
  assert.equal(unauthorizedClaim.status, 403);
  assert.deepEqual(await unauthorizedClaim.json(), { error: 'agent_not_owned_by_user' });

  const validClaim = await fetch(`${base}/api/v1/tasks/owned-task/claim`, {
    method: 'POST',
    headers: { authorization: `Bearer ${assigned.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ agentId: 'task-assigned-agent' })
  });
  assert.equal(validClaim.status, 200);

  const unauthorizedTransition = await fetch(`${base}/api/v1/tasks/owned-task/status`, {
    method: 'POST',
    headers: { authorization: `Bearer ${attacker.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ actorId: 'task-assigned-agent', status: 'in_progress' })
  });
  assert.equal(unauthorizedTransition.status, 403);
  assert.deepEqual(await unauthorizedTransition.json(), { error: 'task_not_owned_by_user' });
});
