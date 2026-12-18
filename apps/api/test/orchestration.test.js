import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { runAssignedTasks } from '../src/worker.js';
import { issueToken } from '../src/auth.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function withServer(t, options = {}) {
  const server = createApiServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    get: (path, headers = {}) => fetch(base + path, { headers }),
    post: (path, body, headers = {}) => fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
  };
}

test('queues a durable orchestration and worker runs CEO, Engineering, and Network Manager sequentially', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  const calls = [];
  const modelRunner = async ({ agent, task }) => {
    calls.push({ role: agent.id, description: task.description });
    return { content: agent.name + ' output', model: 'test-model', provider: 'test-provider' };
  };
  const api = await withServer(t, { store, modelRunner });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'owner-1', prompt: 'Build the agent marketplace'
  });
  assert.equal(created.status, 202);
  const queued = await created.json();
  assert.equal(queued.kind, 'orchestration');
  assert.equal(queued.status, 'assigned');
  assert.ok(queued.steps.every((step) => step.status === 'pending'));
  assert.equal(calls.length, 0);

  const outcomes = await runAssignedTasks(store, modelRunner, 'orchestration-worker');
  assert.equal(outcomes[0].status, 'completed');
  const run = store.tasks.get(queued.id);
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.steps.map((step) => step.role), ['ceo', 'engineering', 'network-manager']);
  assert.ok(run.steps.every((step) => step.status === 'completed'));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => call.role), ['ceo', 'engineering', 'network-manager']);
  assert.match(calls[1].description, /CEO output/);
  assert.match(calls[2].description, /Engineering output/);

  const listed = await (await api.get('/api/v1/orchestrations')).json();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, run.id);
  const fetched = await (await api.get('/api/v1/orchestrations/' + run.id)).json();
  assert.equal(fetched.ownerId, 'owner-1');
  assert.equal(fetched.status, 'completed');
});

test('orchestration lifecycle event storage retains only the latest 500 events', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  const api = await withServer(t, { store, modelRunner: async () => ({ content: 'ok' }) });
  const created = await api.post('/api/v1/orchestrations', { ownerId: 'retention-owner', prompt: 'Retention test' });
  assert.equal(created.status, 202);
  const run = await created.json();
  run.events = Array.from({ length: 500 }, (_, index) => ({
    type: 'orchestration.step_started', role: 'ceo', at: new Date(index).toISOString(), attempt: 1
  }));
  store.tasks.set(run.id, run);
  await runAssignedTasks(store, async () => ({ content: 'ok' }), 'retention-worker');
  const persisted = store.tasks.get(run.id);
  assert.equal(persisted.events.length, 500);
  assert.ok(persisted.events.some((event) => event.type === 'orchestration.completed'));
  assert.equal(persisted.events.some((event) => event.at === new Date(0).toISOString()), false);
  const trace = await (await api.get('/api/v1/orchestrations/' + run.id + '/traces')).json();
  assert.ok(trace.events.length > 0 && trace.events.length <= 500);
});

test('owner-scoped orchestration traces expose sanitized lifecycle metadata only', async (t) => {
  const store = createStore();
  const secret = 'orchestration-trace-test-secret-at-least-32-characters';
  const owner = { id: 'trace-owner', email: 'trace-owner@example.test', role: 'member', passwordHash: 'unused' };
  const other = { id: 'trace-other', email: 'trace-other@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  const server = createApiServer({
    store, requireAuth: true, authSecret: secret,
    modelRunner: async ({ agent }) => ({ content: 'PRIVATE ROLE OUTPUT: ' + agent.id, model: 'private-model', provider: 'private-provider' })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ownerHeaders = { authorization: 'Bearer ' + issueToken(owner, secret), 'content-type': 'application/json' };
  const otherHeaders = { authorization: 'Bearer ' + issueToken(other, secret) };
  const created = await fetch(base + '/api/v1/orchestrations', {
    method: 'POST', headers: ownerHeaders, body: JSON.stringify({ prompt: 'PRIVATE PROMPT' })
  });
  assert.equal(created.status, 202);
  const run = await created.json();
  await runAssignedTasks(store, async ({ agent }) => ({
    content: 'PRIVATE ROLE OUTPUT: ' + agent.id, model: 'private-model', provider: 'private-provider'
  }), 'trace-worker');

  const response = await fetch(base + '/api/v1/orchestrations/' + run.id + '/traces', { headers: ownerHeaders });
  assert.equal(response.status, 200);
  const trace = await response.json();
  assert.equal(trace.taskId, run.id);
  assert.equal(trace.status, 'completed');
  assert.equal(trace.steps.length, 3);
  assert.ok(trace.steps.every((step) => step.status === 'completed' && Number.isFinite(step.durationMs)));
  assert.deepEqual(trace.events.map((event) => event.type), [
    'orchestration.queued',
    'orchestration.worker_claimed', 'orchestration.started',
    'orchestration.step_started', 'orchestration.step_completed', 'orchestration.step_checkpointed',
    'orchestration.step_started', 'orchestration.step_completed', 'orchestration.step_checkpointed',
    'orchestration.step_started', 'orchestration.step_completed', 'orchestration.step_checkpointed',
    'orchestration.completed'
  ]);
  assert.equal(JSON.stringify(trace).includes('PRIVATE PROMPT'), false);
  assert.equal(JSON.stringify(trace).includes('PRIVATE ROLE OUTPUT'), false);
  assert.equal(JSON.stringify(trace).includes('private-model'), false);
  assert.equal(JSON.stringify(trace).includes('private-provider'), false);

  const forbidden = await fetch(base + '/api/v1/orchestrations/' + run.id + '/traces', { headers: otherHeaders });
  assert.equal(forbidden.status, 404);
  assert.deepEqual(await forbidden.json(), { error: 'orchestration_not_found' });
});

test('orchestration trace records sanitized terminal failure events', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  const api = await withServer(t, { store });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'trace-failure-owner', prompt: 'Exercise a permanent provider failure'
  });
  assert.equal(created.status, 202);
  const run = await created.json();
  const outcomes = await runAssignedTasks(store, async () => {
    const error = new Error('raw provider response with private credential');
    error.code = 'provider_http_401';
    throw error;
  }, 'trace-failure-worker');
  assert.equal(outcomes[0].status, 'failed');

  const response = await api.get('/api/v1/orchestrations/' + run.id + '/traces');
  assert.equal(response.status, 200);
  const trace = await response.json();
  assert.ok(trace.events.some((event) => event.type === 'orchestration.worker_claimed'));
  assert.ok(trace.events.some((event) => event.type === 'orchestration.step_failed' && event.errorCode === 'provider_http_401'));
  assert.ok(trace.events.some((event) => event.type === 'orchestration.failed' && event.errorCode === 'provider_http_401'));
  assert.equal(JSON.stringify(trace).includes('raw provider response'), false);
  assert.equal(JSON.stringify(trace).includes('private credential'), false);
});

test('rejects empty orchestration prompts', async (t) => {
  const api = await withServer(t);
  const response = await api.post('/api/v1/orchestrations', { ownerId: 'owner-1', prompt: ' ' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_prompt');
});

test('permanent role failure is recorded and stops later roles', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  let calls = 0;
  const modelRunner = async () => {
    calls += 1;
    if (calls === 2) {
      const error = new Error('provider credentials are invalid');
      error.code = 'provider_http_401';
      throw error;
    }
    return { content: 'first output', model: 'test-model', provider: 'test-provider' };
  };
  const api = await withServer(t, { store, modelRunner });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'owner-1', prompt: 'Test permanent failure'
  });
  assert.equal(created.status, 202);
  const queued = await created.json();
  const outcome = await runAssignedTasks(store, modelRunner, 'orchestration-worker');
  assert.equal(outcome[0].status, 'failed');
  const run = store.tasks.get(queued.id);
  assert.equal(run.status, 'failed');
  assert.equal(run.steps[0].status, 'completed');
  assert.equal(run.steps[1].status, 'failed');
  assert.equal(run.steps[2].status, 'pending');
  assert.equal(calls, 2);
});

test('transient role failure retries only that role and resumes saved orchestration progress', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  let clock = Date.UTC(2026, 0, 1);
  const calls = [];
  let engineeringFails = true;
  const modelRunner = async ({ agent, task }) => {
    calls.push({ role: agent.id, description: task.description });
    if (agent.id === 'engineering' && engineeringFails) {
      engineeringFails = false;
      const error = new Error('temporary upstream failure');
      error.code = 'provider_http_503';
      error.retryable = true;
      throw error;
    }
    return { content: agent.name + ' output', model: 'test-model', provider: 'test-provider' };
  };
  const api = await withServer(t, { store, modelRunner });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'owner-1', prompt: 'Resume after transient failure'
  });
  const queued = await created.json();
  const options = { now: () => clock, retryBaseMs: 100, maxAttempts: 3 };
  const first = await runAssignedTasks(store, modelRunner, 'orchestration-worker', options);
  assert.equal(first[0].status, 'retry_scheduled');
  let run = store.tasks.get(queued.id);
  assert.equal(run.status, 'assigned');
  assert.equal(run.steps[0].status, 'completed');
  assert.equal(run.steps[1].status, 'pending');
  assert.equal(run.steps[2].status, 'pending');
  assert.equal(run.attemptCount, 1);

  assert.deepEqual(await runAssignedTasks(store, modelRunner, 'other-worker', options), []);
  clock += 100;
  const second = await runAssignedTasks(store, modelRunner, 'orchestration-worker-2', options);
  assert.equal(second[0].status, 'completed');
  run = store.tasks.get(queued.id);
  assert.equal(run.status, 'completed');
  assert.ok(run.steps.every((step) => step.status === 'completed'));
  assert.deepEqual(calls.map((call) => call.role), ['ceo', 'engineering', 'engineering', 'network-manager']);
  assert.match(calls[2].description, /CEO output/);
  assert.equal(calls.some((call) => call.role === 'ceo' && calls.indexOf(call) > 0), false);
});

test('authenticated orchestration remains restricted to its owner while queued', async (t) => {
  const store = createStore();
  const secret = 'orchestration-owner-test-secret-at-least-32-characters';
  const owner = { id: 'owner-a', email: 'owner-a@example.test', role: 'member', passwordHash: 'unused' };
  const other = { id: 'owner-b', email: 'owner-b@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret: secret,
    modelRunner: async () => ({ content: 'role output', model: 'test-model', provider: 'test-provider' })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ownerHeaders = { authorization: 'Bearer ' + issueToken(owner, secret), 'content-type': 'application/json' };
  const otherHeaders = { authorization: 'Bearer ' + issueToken(other, secret) };
  const created = await fetch(base + '/api/v1/orchestrations', {
    method: 'POST', headers: ownerHeaders, body: JSON.stringify({ prompt: 'Owner scoped test' })
  });
  assert.equal(created.status, 202);
  const run = await created.json();
  assert.equal(run.ownerId, owner.id);
  assert.equal(run.status, 'assigned');
  const forbidden = await fetch(base + '/api/v1/orchestrations/' + run.id, { headers: otherHeaders });
  assert.equal(forbidden.status, 403);
  const hiddenFromList = await fetch(base + '/api/v1/orchestrations', { headers: otherHeaders });
  assert.deepEqual(await hiddenFromList.json(), []);
});


test('queued orchestration is visible to a separate worker process through persistent SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-durable-orchestration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const apiStore = createStore({ dbPath });
  const workerStore = createStore({ dbPath });
  t.after(() => { apiStore.close(); workerStore.close(); });
  const modelRunner = async ({ agent }) => ({
    content: agent.name + ' durable output',
    model: 'test-model',
    provider: 'test-provider'
  });
  const api = await withServer(t, { store: apiStore, modelRunner });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'owner-durable', prompt: 'Verify cross-process persistence'
  });
  assert.equal(created.status, 202);
  const queued = await created.json();

  workerStore.refresh('agents', 'tasks');
  assert.equal(workerStore.tasks.get(queued.id).status, 'assigned');
  const outcome = await runAssignedTasks(workerStore, modelRunner, 'separate-worker');
  assert.equal(outcome[0].status, 'completed');

  apiStore.refresh('tasks', 'audit');
  const completed = apiStore.tasks.get(queued.id);
  assert.equal(completed.status, 'completed');
  assert.ok(completed.steps.every((step) => step.status === 'completed'));
  assert.ok([...apiStore.audit.values()].some((event) =>
    event.entityId === queued.id && event.action === 'orchestration.queued'
  ));
  assert.ok([...workerStore.audit.values()].some((event) =>
    event.entityId === queued.id && event.userId === 'owner-durable' && event.action === 'orchestration.completed'
  ));
});


test('a stale orchestration worker cannot overwrite a checkpoint after lease recovery', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-orchestration-fencing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const firstStore = createStore({ dbPath });
  const secondStore = createStore({ dbPath });
  t.after(() => { firstStore.close(); secondStore.close(); });
  const api = await withServer(t, { store: firstStore });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'owner-fence', prompt: 'Test checkpoint fencing'
  });
  assert.equal(created.status, 202);
  const queued = await created.json();

  let releaseFirstRole;
  let signalFirstRoleStarted;
  const firstRoleStarted = new Promise((resolve) => { signalFirstRoleStarted = resolve; });
  const staleRunner = async ({ agent }) => {
    if (agent.id === 'ceo') {
      await new Promise((resolve) => { releaseFirstRole = resolve; signalFirstRoleStarted(); });
      return { content: 'STALE CEO OUTPUT', model: 'stale-model', provider: 'stale-provider' };
    }
    return { content: 'stale later output', model: 'stale-model', provider: 'stale-provider' };
  };
  const staleExecution = runAssignedTasks(firstStore, staleRunner, 'worker-old');
  await firstRoleStarted;

  assert.equal(firstStore.releaseTaskLease(queued.id, 'worker-old'), true);
  const freshRunner = async ({ agent }) => ({
    content: 'FRESH ' + agent.name + ' OUTPUT',
    model: 'fresh-model',
    provider: 'fresh-provider'
  });
  const recovered = await runAssignedTasks(secondStore, freshRunner, 'worker-new');
  assert.equal(recovered[0].status, 'completed');

  releaseFirstRole();
  assert.deepEqual(await staleExecution, [{ taskId: queued.id, status: 'lease_lost' }]);
  firstStore.refresh('tasks');
  const finalRun = firstStore.tasks.get(queued.id);
  assert.equal(finalRun.status, 'completed');
  assert.equal(finalRun.steps[0].result.content, 'FRESH CEO OUTPUT');
  assert.ok(finalRun.steps.every((step) => step.status === 'completed'));
});


test('authenticated users are limited to five queued orchestrations per hour', async (t) => {
  const store = createStore();
  const secret = 'orchestration-rate-limit-test-secret-32chars';
  const user = { id: 'quota-owner', email: 'quota-owner@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(user.id, user);
  const api = await withServer(t, { store, requireAuth: true, authSecret: secret });
  const token = issueToken(user, secret);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await api.post('/api/v1/orchestrations', {
      prompt: 'bounded model work ' + attempt
    }, { authorization: 'Bearer ' + token });
    assert.equal(response.status, 202);
  }
  const blocked = await api.post('/api/v1/orchestrations', {
    prompt: 'sixth request should be rejected'
  }, { authorization: 'Bearer ' + token });
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error, 'rate_limit_exceeded');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  store.close?.();
});


test('an owner can cancel a queued orchestration before a worker claims it', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  const api = await withServer(t, { store });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'cancel-owner', prompt: 'Cancel before start'
  });
  const queued = await created.json();
  const cancelledResponse = await api.post('/api/v1/orchestrations/' + queued.id + '/cancel', {});
  assert.equal(cancelledResponse.status, 200);
  const cancelled = await cancelledResponse.json();
  assert.equal(cancelled.status, 'cancelled');
  assert.ok(cancelled.cancelledAt);
  let calls = 0;
  const outcome = await runAssignedTasks(store, async () => {
    calls += 1;
    return { content: 'should not run', model: 'test-model', provider: 'test' };
  }, 'cancel-test-worker');
  assert.deepEqual(outcome, []);
  assert.equal(calls, 0);
});

test('cancellation during a role stops later stages after the current model call returns', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-orchestration-cancel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const apiStore = createStore({ dbPath });
  const workerStore = createStore({ dbPath });
  t.after(() => { apiStore.close(); workerStore.close(); });
  const api = await withServer(t, { store: apiStore });
  const created = await api.post('/api/v1/orchestrations', {
    ownerId: 'cancel-owner', prompt: 'Cancel during CEO role'
  });
  const queued = await created.json();

  let finishCurrentRole;
  let notifyStarted;
  const started = new Promise((resolve) => { notifyStarted = resolve; });
  const calls = [];
  const modelRunner = async ({ agent }) => {
    calls.push(agent.id);
    if (agent.id === 'ceo') {
      await new Promise((resolve) => { finishCurrentRole = resolve; notifyStarted(); });
    }
    return { content: agent.name + ' output', model: 'test-model', provider: 'test' };
  };
  const execution = runAssignedTasks(workerStore, modelRunner, 'cancel-worker');
  await started;

  const cancelResponse = await api.post('/api/v1/orchestrations/' + queued.id + '/cancel', {});
  assert.equal(cancelResponse.status, 200);
  const requested = await cancelResponse.json();
  assert.equal(requested.status, 'in_progress');
  assert.ok(requested.cancelRequestedAt);

  finishCurrentRole();
  assert.deepEqual(await execution, [{ taskId: queued.id, status: 'cancelled' }]);
  apiStore.refresh('tasks', 'audit');
  const cancelled = apiStore.tasks.get(queued.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.steps[0].status, 'cancelled');
  assert.equal(cancelled.steps[1].status, 'pending');
  assert.equal(cancelled.steps[2].status, 'pending');
  assert.deepEqual(calls, ['ceo']);
  assert.ok([...apiStore.audit.values()].some((event) =>
    event.entityId === queued.id && event.action === 'orchestration.cancelled' && event.userId === 'cancel-owner'
  ));
});

test('cancelling an orchestration preserves the 500-event storage bound', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  const api = await withServer(t, { store });
  const created = await api.post('/api/v1/orchestrations', { ownerId: 'cancel-retention-owner', prompt: 'Cancel retention test' });
  assert.equal(created.status, 202);
  const run = await created.json();
  run.events = Array.from({ length: 500 }, (_, index) => ({
    type: 'orchestration.step_started', role: 'ceo', at: new Date(index).toISOString()
  }));
  store.tasks.set(run.id, run);
  const cancelled = await api.post('/api/v1/orchestrations/' + run.id + '/cancel', {});
  assert.equal(cancelled.status, 200);
  const persisted = store.tasks.get(run.id);
  assert.equal(persisted.events.length, 500);
  assert.equal(persisted.events.at(-1).type, 'orchestration.cancelled');
});

test('another authenticated account cannot cancel an orchestration', async (t) => {
  const store = createStore();
  const secret = 'orchestration-cancel-owner-test-secret-32chars';
  const owner = { id: 'cancel-owner-a', email: 'owner-a@example.test', role: 'member', passwordHash: 'unused' };
  const other = { id: 'cancel-owner-b', email: 'owner-b@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  const api = await withServer(t, { store, requireAuth: true, authSecret: secret });
  const ownerToken = issueToken(owner, secret);
  const otherToken = issueToken(other, secret);
  const created = await api.post('/api/v1/orchestrations', {
    prompt: 'Owner scoped cancellation test'
  }, { authorization: 'Bearer ' + ownerToken });
  const run = await created.json();
  const denied = await api.post('/api/v1/orchestrations/' + run.id + '/cancel', {}, {
    authorization: 'Bearer ' + otherToken
  });
  assert.equal(denied.status, 404);
  assert.equal(store.tasks.get(run.id).status, 'assigned');
  store.close?.();
});
