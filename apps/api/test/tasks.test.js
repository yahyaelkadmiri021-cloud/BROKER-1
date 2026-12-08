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
