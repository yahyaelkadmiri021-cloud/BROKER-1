import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

test('executes an assigned task and stores the model result', async (t) => {
  const calls = [];
  const store = createStore();
  const owner = { id: 'owner', email: 'owner@example.com', role: 'member' };
  store.users.set(owner.id, owner);
  const secret = 'model-execution-test-secret-at-least-32-characters';
  const auth = { authorization: 'Bearer ' + issueToken(owner, secret) };
  const server = createApiServer({ store, requireAuth: false, authSecret: secret,
    modelRunner: async (input) => { calls.push(input); return { content: 'Implementation plan ready.', model: 'mock-model', provider: 'mock-provider' }; }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body) });

  const agentResponse = await post('/api/v1/agents', { id: 'engineer', name: 'Engineering Agent', ownerId: 'owner', capabilities: ['engineering'] });
  assert.equal(agentResponse.status, 201);
  const taskResponse = await post('/api/v1/tasks', { id: 'task-1', title: 'Plan API change', description: 'Prepare a technical plan', requiredCapability: 'engineering', createdBy: 'engineer' });
  assert.equal(taskResponse.status, 201);
  const claim = await post('/api/v1/tasks/task-1/claim', { agentId: 'engineer' });
  assert.equal(claim.status, 200);

  const executed = await post('/api/v1/tasks/task-1/execute', { agentId: 'engineer' });
  assert.equal(executed.status, 200);
  const task = await executed.json();
  assert.equal(task.status, 'completed');
  assert.equal(task.result.content, 'Implementation plan ready.');
  assert.equal(calls.length, 1);
});

test('marks a task failed when the model provider fails', async (t) => {
  const store = createStore();
  const owner = { id: 'owner', email: 'owner@example.com', role: 'member' };
  store.users.set(owner.id, owner);
  const secret = 'model-execution-test-secret-at-least-32-characters';
  const auth = { authorization: 'Bearer ' + issueToken(owner, secret) };
  const server = createApiServer({ store, requireAuth: false, authSecret: secret, modelRunner: async () => { throw new Error('provider unavailable'); } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body) });
  await post('/api/v1/agents', { id: 'engineer', name: 'Engineering Agent', ownerId: 'owner', capabilities: ['engineering'] });
  await post('/api/v1/tasks', { id: 'task-2', title: 'Failing task', description: 'Test provider error', requiredCapability: 'engineering', createdBy: 'engineer' });
  await post('/api/v1/tasks/task-2/claim', { agentId: 'engineer' });
  const response = await post('/api/v1/tasks/task-2/execute', { agentId: 'engineer' });
  assert.equal(response.status, 502);
  const task = (await (await fetch(base + '/api/v1/tasks', { headers: auth })).json()).find((item) => item.id === 'task-2');
  assert.equal(task.status, 'failed');
  assert.equal(task.failure.code, 'model_execution_failed');
});
