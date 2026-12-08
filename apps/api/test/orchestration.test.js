import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

async function withServer(t, options = {}) {
  const server = createApiServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    get: (path) => fetch(base + path),
    post: (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  };
}

test('runs CEO, Engineering, and Network Manager sequentially and persists the orchestration', async (t) => {
  const calls = [];
  const api = await withServer(t, { modelRunner: async ({ agent, task }) => {
    calls.push({ role: agent.id, description: task.description });
    return { content: agent.name + ' output', model: 'test-model', provider: 'test-provider' };
  }});
  const created = await api.post('/api/v1/orchestrations', { ownerId: 'owner-1', prompt: 'Build the agent marketplace' });
  assert.equal(created.status, 201);
  const run = await created.json();
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.steps.map((step) => step.role), ['ceo', 'engineering', 'network-manager']);
  assert.ok(run.steps.every((step) => step.status === 'completed'));
  assert.equal(calls.length, 3);
  assert.match(calls[1].description, /CEO output/);
  assert.match(calls[2].description, /Engineering output/);
  const listed = await (await api.get('/api/v1/orchestrations')).json();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, run.id);
  const fetched = await (await api.get('/api/v1/orchestrations/' + run.id)).json();
  assert.equal(fetched.ownerId, 'owner-1');
});

test('rejects empty orchestration prompts', async (t) => {
  const api = await withServer(t);
  const response = await api.post('/api/v1/orchestrations', { ownerId: 'owner-1', prompt: ' ' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_prompt');
});

test('records a failed role and stops the orchestration pipeline', async (t) => {
  let calls = 0;
  const api = await withServer(t, { modelRunner: async () => {
    calls += 1;
    if (calls === 2) throw new Error('provider unavailable');
    return { content: 'first output', model: 'test-model', provider: 'test-provider' };
  }});
  const response = await api.post('/api/v1/orchestrations', { ownerId: 'owner-1', prompt: 'Test failure handling' });
  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.orchestration.status, 'failed');
  assert.equal(body.orchestration.steps[0].status, 'completed');
  assert.equal(body.orchestration.steps[1].status, 'failed');
  assert.equal(body.orchestration.steps[2].status, 'pending');
  assert.equal(calls, 2);
});

import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

test('authenticated orchestration is restricted to its owner', async (t) => {
  const store = createStore();
  const secret = 'orchestration-owner-test-secret-at-least-32-characters';
  const owner = { id: 'owner-a', email: 'owner-a@example.test', role: 'member', passwordHash: 'unused' };
  const other = { id: 'owner-b', email: 'owner-b@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  const server = createApiServer({ store, requireAuth: true, authSecret: secret, modelRunner: async () => ({ content: 'role output', model: 'test-model', provider: 'test-provider' }) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ownerHeaders = { authorization: 'Bearer ' + issueToken(owner, secret), 'content-type': 'application/json' };
  const otherHeaders = { authorization: 'Bearer ' + issueToken(other, secret) };
  const created = await fetch(base + '/api/v1/orchestrations', { method: 'POST', headers: ownerHeaders, body: JSON.stringify({ prompt: 'Owner scoped test' }) });
  assert.equal(created.status, 201);
  const run = await created.json();
  assert.equal(run.ownerId, owner.id);
  const forbidden = await fetch(base + '/api/v1/orchestrations/' + run.id, { headers: otherHeaders });
  assert.equal(forbidden.status, 403);
  const hiddenFromList = await fetch(base + '/api/v1/orchestrations', { headers: otherHeaders });
  assert.deepEqual(await hiddenFromList.json(), []);
});
