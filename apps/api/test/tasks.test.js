import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

test('creates a task, assigns a capable agent, and completes it', async (t) => {
  const store = createStore();
  const user = { id: 'task-owner', email: 'task-owner@example.com', role: 'member' };
  store.users.set(user.id, user);
  const secret = 'tasks-test-secret-at-least-32-characters-long';
  const auth = { authorization: 'Bearer ' + issueToken(user, secret) };
  const server = createApiServer({ store, requireAuth: false, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body) });

  for (const [id, capabilities] of [['ceo', ['planning']], ['engineer', ['engineering']]]) {
    const response = await post('/api/v1/agents', { id, name: id, ownerId: id, capabilities });
    assert.equal(response.status, 201);
  }
  const created = await post('/api/v1/tasks', { title: 'Build API route', description: 'Implement and test a route', requiredCapability: 'engineering', createdBy: 'ceo' });
  assert.equal(created.status, 201);
  const task = await created.json();

  const claimed = await post(`/api/v1/tasks/${task.id}/claim`, { agentId: 'engineer' });
  assert.equal(claimed.status, 200);
  assert.equal((await claimed.json()).status, 'assigned');

  const started = await post(`/api/v1/tasks/${task.id}/status`, { actorId: 'engineer', status: 'in_progress' });
  assert.equal(started.status, 200);
  const completed = await post(`/api/v1/tasks/${task.id}/status`, { actorId: 'engineer', status: 'completed' });
  assert.equal(completed.status, 200);
  assert.equal((await completed.json()).status, 'completed');
});

test('serves the dashboard from the API origin', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /BROKER/);
});

test('direct task execution shares the worker execution path and returns the result', async (t) => {
  const store = createStore();
  const user = { id: 'execution-owner', email: 'execution-owner@example.com', role: 'member' };
  store.users.set(user.id, user);
  const secret = 'tasks-execution-test-secret-at-least-32-characters';
  const auth = { authorization: 'Bearer ' + issueToken(user, secret) };
  const server = createApiServer({
    store, requireAuth: false, authSecret: secret,
    modelRunner: async ({ task }) => ({
      content: 'Executed: ' + task.title,
      model: 'test-model',
      provider: 'test'
    })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth },
    body: JSON.stringify(body)
  });
  await post('/api/v1/agents', { id: 'creator', name: 'Creator', ownerId: 'creator', capabilities: ['planning'] });
  await post('/api/v1/agents', { id: 'worker', name: 'Worker', ownerId: 'worker', capabilities: ['research'] });
  const created = await post('/api/v1/tasks', {
    title: 'Research suppliers', description: 'Find three suppliers',
    requiredCapability: 'research', createdBy: 'creator'
  });
  const task = await created.json();
  assert.equal(created.status, 201);
  assert.equal((await post(`/api/v1/tasks/${task.id}/claim`, { agentId: 'worker' })).status, 200);

  const executed = await post(`/api/v1/tasks/${task.id}/execute`, { agentId: 'worker' });
  assert.equal(executed.status, 200);
  const completed = await executed.json();
  assert.equal(completed.status, 'completed');
  assert.equal(completed.result.content, 'Executed: Research suppliers');

  const duplicate = await post(`/api/v1/tasks/${task.id}/execute`, { agentId: 'worker' });
  assert.equal(duplicate.status, 409);
});


test('task claims are limited per account to protect background model execution', async (t) => {
  const store = createStore();
  const secret = 'task-claim-quota-test-secret-32-characters';
  const user = { id: 'claim-owner', email: 'claim-owner@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(user.id, user);
  store.agents.set('claim-agent', {
    id: 'claim-agent', ownerId: user.id, status: 'active',
    capabilities: ['research'], name: 'Quota test agent'
  });
  for (let index = 0; index < 11; index += 1) {
    const id = 'quota-task-' + index;
    store.tasks.set(id, {
      id, title: 'Quota task ' + index, description: 'Test',
      requiredCapability: 'research', createdBy: 'creator',
      status: 'open', assignedTo: null, events: []
    });
  }
  const server = createApiServer({ store, requireAuth: true, authSecret: secret });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())
  ));
  t.after(() => store.close?.());
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = issueToken(user, secret);
  const claim = (id) => fetch(base + '/api/v1/tasks/' + id + '/claim', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token
    },
    body: JSON.stringify({ agentId: 'claim-agent' })
  });
  for (let index = 0; index < 10; index += 1) {
    assert.equal((await claim('quota-task-' + index)).status, 200);
  }
  const blocked = await claim('quota-task-10');
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error, 'rate_limit_exceeded');
});
