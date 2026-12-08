import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

test('creates a task, assigns a capable agent, and completes it', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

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
  const server = createApiServer({
    modelRunner: async ({ task }) => ({
      content: 'Executed: ' + task.title,
      model: 'test-model',
      provider: 'test'
    })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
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
