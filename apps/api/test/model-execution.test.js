import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

test('executes an assigned task and stores the model result', async (t) => {
  const calls = [];
  const server = createApiServer({
    modelRunner: async (input) => { calls.push(input); return { content: 'Implementation plan ready.', model: 'mock-model', provider: 'mock-provider' }; }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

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

test('default task execution uses the local mock router without external model credentials', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (path, body) => fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

  await post('/api/v1/agents', {
    id: 'mock-engineer', name: 'Mock Engineering Agent',
    ownerId: 'owner-mock', capabilities: ['engineering']
  });
  await post('/api/v1/tasks', {
    id: 'mock-task', title: 'Check zero-cost default',
    description: 'This must run through the mock provider',
    requiredCapability: 'engineering', createdBy: 'mock-engineer'
  });
  await post('/api/v1/tasks/mock-task/claim', { agentId: 'mock-engineer' });

  const response = await post('/api/v1/tasks/mock-task/execute', { agentId: 'mock-engineer' });
  assert.equal(response.status, 200);
  const task = await response.json();
  assert.equal(task.status, 'completed');
  assert.equal(task.result.provider, 'mock');
  assert.match(task.result.content, /no external model was called/);
});

test('marks a task failed when the model provider fails', async (t) => {
  const server = createApiServer({ modelRunner: async () => { throw new Error('provider unavailable'); } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await post('/api/v1/agents', { id: 'engineer', name: 'Engineering Agent', ownerId: 'owner', capabilities: ['engineering'] });
  await post('/api/v1/tasks', { id: 'task-2', title: 'Failing task', description: 'Test provider error', requiredCapability: 'engineering', createdBy: 'engineer' });
  await post('/api/v1/tasks/task-2/claim', { agentId: 'engineer' });
  const response = await post('/api/v1/tasks/task-2/execute', { agentId: 'engineer' });
  assert.equal(response.status, 502);
  const task = (await (await fetch(base + '/api/v1/tasks')).json()).find((item) => item.id === 'task-2');
  assert.equal(task.status, 'failed');
  assert.equal(task.failure.code, 'model_execution_failed');
});
