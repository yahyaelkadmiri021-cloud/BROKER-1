import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';
import { runAssignedTasks } from '../src/worker.js';

async function withServer(t, options = {}) {
  const store = options.store ?? createStore();
  const server = createApiServer({ ...options, store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    store,
    get: (path, headers = {}) => fetch(base + path, { headers }),
    post: (path, body, headers = {}) => fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
  };
}

test('queues orchestration and worker completes CEO, Engineering, and Network Manager sequentially', async (t) => {
  const calls = [];
  const modelRunner = async ({ agent, task }) => {
    calls.push({ role: agent.id, description: task.description });
    return { content: agent.name + ' output', model: 'test-model', provider: 'test-provider' };
  };
  const api = await withServer(t, { modelRunner });
  const created = await api.post('/api/v1/orchestrations', { ownerId: 'owner-1', prompt: 'Build the agent marketplace' });
  assert.equal(created.status, 202);
  const queued = await created.json();
  assert.equal(queued.status, 'assigned');
  assert.deepEqual(queued.steps.map((step) => step.role), ['ceo', 'engineering', 'network-manager']);

  const outcomes = await runAssignedTasks(api.store, modelRunner, 'test-worker');
  assert.equal(outcomes[0].status, 'completed');
  const run = api.store.tasks.get(queued.id);
  assert.equal(run.status, 'completed');
  assert.ok(run.steps.every((step) => step.status === 'completed'));
  assert.equal(calls.length, 3);
  assert.match(calls[1].description, /CEO output/);
  assert.match(calls[2].description, /Engineering output/);

  const listed = await (await api.get('/api/v1/orchestrations')).json();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, queued.id);
  const fetched = await (await api.get('/api/v1/orchestrations/' + queued.id)).json();
  assert.equal(fetched.ownerId, 'owner-1');
  assert.equal(fetched.status, 'completed');
});

test('rejects empty orchestration prompts', async (t) => {
  const api = await withServer(t);
  const response = await api.post('/api/v1/orchestrations', { ownerId: 'owner-1', prompt: ' ' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_prompt');
});

test('worker records a failed role and stops the orchestration pipeline', async (t) => {
  let calls = 0;
  const modelRunner = async () => {
    calls += 1;
    if (calls === 2) throw new Error('provider unavailable');
    return { content: 'first output', model: 'test-model', provider: 'test-provider' };
  };
  const api = await withServer(t, { modelRunner });
  const response = await api.post('/api/v1/orchestrations', { ownerId: 'owner-1', prompt: 'Test failure handling' });
  assert.equal(response.status, 202);
  const queued = await response.json();

  const outcomes = await runAssignedTasks(api.store, modelRunner, 'failure-worker');
  assert.equal(outcomes[0].status, 'failed');
  const run = api.store.tasks.get(queued.id);
  assert.equal(run.status, 'failed');
  assert.equal(run.steps[0].status, 'completed');
  assert.equal(run.steps[1].status, 'failed');
  assert.equal(run.steps[2].status, 'pending');
  assert.equal(calls, 2);
});

test('authenticated orchestration remains restricted to its owner while queued and after execution', async (t) => {
  const store = createStore();
  const secret = 'orchestration-owner-test-secret-at-least-32-characters';
  const owner = { id: 'owner-a', email: 'owner-a@example.test', role: 'member', passwordHash: 'unused' };
  const other = { id: 'owner-b', email: 'owner-b@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  const modelRunner = async () => ({ content: 'role output', model: 'test-model', provider: 'test-provider' });
  const api = await withServer(t, { store, requireAuth: true, authSecret: secret, modelRunner });
  const ownerHeaders = { authorization: 'Bearer ' + issueToken(owner, secret) };
  const otherHeaders = { authorization: 'Bearer ' + issueToken(other, secret) };

  const created = await api.post('/api/v1/orchestrations', { prompt: 'Owner scoped test' }, ownerHeaders);
  assert.equal(created.status, 202);
  const queued = await created.json();
  assert.equal(queued.ownerId, owner.id);

  const hiddenFromOtherBeforeExecution = await api.get('/api/v1/orchestrations/' + queued.id, otherHeaders);
  assert.equal(hiddenFromOtherBeforeExecution.status, 403);
  const listBeforeExecution = await (await api.get('/api/v1/orchestrations', otherHeaders)).json();
  assert.deepEqual(listBeforeExecution, []);

  await runAssignedTasks(store, modelRunner, 'owner-test-worker');
  const forbidden = await api.get('/api/v1/orchestrations/' + queued.id, otherHeaders);
  assert.equal(forbidden.status, 403);
  const hiddenFromList = await (await api.get('/api/v1/orchestrations', otherHeaders)).json();
  assert.deepEqual(hiddenFromList, []);
  const ownerRead = await api.get('/api/v1/orchestrations/' + queued.id, ownerHeaders);
  assert.equal(ownerRead.status, 200);
  assert.equal((await ownerRead.json()).status, 'completed');
});
