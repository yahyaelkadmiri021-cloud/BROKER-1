import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { runAssignedTasks } from '../src/worker.js';

async function makeStore(t, prefix = 'broker-worker-') {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.agents.set('agent-1', { id: 'agent-1', status: 'active', ownerId: 'task-owner', capabilities: ['research'] });
  return store;
}

function addTask(store, id = 'task-1') {
  store.tasks.set(id, { id, assignedTo: 'agent-1', status: 'assigned', events: [], title: 'Find providers' });
}

test('worker executes an assigned task and stores the result', async (t) => {
  const store = await makeStore(t);
  addTask(store);
  const outcomes = await runAssignedTasks(store, async ({ task }) => ({
    content: 'Finished: ' + task.title, model: 'test-model', provider: 'test'
  }), 'worker-1');
  assert.deepEqual(outcomes, [{ taskId: 'task-1', status: 'completed', attemptCount: 1 }]);
  assert.equal(store.tasks.get('task-1').result.content, 'Finished: Find providers');
  assert.equal(store.tasks.get('task-1').attemptCount, 1);
  assert.ok([...store.audit.values()].some((event) =>
    event.action === 'task.completed' && event.entityId === 'task-1' && event.userId === 'task-owner'
  ));
  assert.equal(store.releaseTaskLease('task-1', 'worker-1'), false);
});

test('a transient error is retried only after its scheduled time, then succeeds', async (t) => {
  const store = await makeStore(t);
  addTask(store);
  let clock = Date.UTC(2026, 0, 1);
  const options = { now: () => clock, retryBaseMs: 100, maxAttempts: 3 };
  const first = await runAssignedTasks(store, async () => {
    const error = new Error('temporary upstream failure');
    error.retryable = true;
    error.code = 'provider_http_503';
    throw error;
  }, 'worker-1', options);
  assert.equal(first[0].status, 'retry_scheduled');
  assert.equal(store.tasks.get('task-1').status, 'assigned');
  assert.equal(store.tasks.get('task-1').attemptCount, 1);
  assert.equal(Date.parse(store.tasks.get('task-1').nextAttemptAt), clock + 100);
  assert.equal(store.audit.values().next().value.action, 'task.retry_scheduled');

  const tooEarly = await runAssignedTasks(store, async () => {
    throw new Error('must not execute before due time');
  }, 'worker-2', options);
  assert.deepEqual(tooEarly, []);

  clock += 100;
  const second = await runAssignedTasks(store, async () => ({
    content: 'Recovered', model: 'test-model', provider: 'test'
  }), 'worker-2', options);
  assert.deepEqual(second, [{ taskId: 'task-1', status: 'completed', attemptCount: 2 }]);
  assert.equal(store.tasks.get('task-1').result.content, 'Recovered');
  assert.equal(store.tasks.get('task-1').nextAttemptAt, undefined);
});

test('permanent errors fail immediately without scheduling another attempt', async (t) => {
  const store = await makeStore(t);
  addTask(store);
  const result = await runAssignedTasks(store, async () => {
    const error = new Error('invalid provider credentials');
    error.code = 'provider_http_401';
    throw error;
  }, 'worker-1', { retryBaseMs: 100 });
  assert.deepEqual(result, [{
    taskId: 'task-1', status: 'failed', reason: 'provider_http_401', attemptCount: 1
  }]);
  const task = store.tasks.get('task-1');
  assert.equal(task.status, 'failed');
  assert.equal(task.nextAttemptAt, undefined);
  assert.equal(task.deadLettered, false);
  assert.equal([...store.audit.values()].some((event) => event.action === 'task.retry_scheduled'), false);
});

test('a transient failure is dead-lettered after the maximum attempts', async (t) => {
  const store = await makeStore(t);
  addTask(store);
  let clock = Date.UTC(2026, 0, 1);
  const options = { now: () => clock, retryBaseMs: 100, maxAttempts: 2 };
  const failTransiently = async () => {
    const error = new Error('upstream unavailable');
    error.retryable = true;
    error.code = 'provider_network_error';
    throw error;
  };
  assert.equal((await runAssignedTasks(store, failTransiently, 'worker-1', options))[0].status, 'retry_scheduled');
  clock += 100;
  const final = await runAssignedTasks(store, failTransiently, 'worker-2', options);
  assert.equal(final[0].status, 'dead_lettered');
  assert.equal(store.tasks.get('task-1').status, 'failed');
  assert.equal(store.tasks.get('task-1').attemptCount, 2);
  assert.equal(store.tasks.get('task-1').deadLettered, true);
  assert.equal([...store.audit.values()].some((event) => event.action === 'task.dead_lettered'), true);
});

test('an active lease prevents a second worker from executing the same task', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-lease-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.agents.set('agent-1', { id: 'agent-1', status: 'active', capabilities: ['research'] });
  first.tasks.set('task-1', { id: 'task-1', assignedTo: 'agent-1', status: 'assigned', events: [] });
  second.refresh('agents');
  let release;
  let calls = 0;
  const executing = runAssignedTasks(first, async () => {
    calls += 1;
    await new Promise((resolve) => { release = resolve; });
    return { content: 'Done', model: 'test-model', provider: 'test' };
  }, 'worker-1');
  assert.equal(calls, 1);
  const blocked = await runAssignedTasks(second, async () => {
    calls += 1;
    return { content: 'Duplicate', model: 'test-model', provider: 'test' };
  }, 'worker-2');
  assert.deepEqual(blocked, []);
  assert.equal(calls, 1);
  release();
  assert.equal((await executing)[0].status, 'completed');
});

test('an expired lease recovers a task left in progress', async (t) => {
  const store = await makeStore(t, 'broker-recovery-');
  store.tasks.set('task-1', { id: 'task-1', assignedTo: 'agent-1', status: 'in_progress', events: [] });
  const { DatabaseSync } = await import('node:sqlite');
  const direct = new DatabaseSync(store.databasePath);
  direct.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?)')
    .run('task-1', 'dead-worker', Date.now() - 1);
  direct.close();
  const recovered = store.claimNextTask('worker-2', 60000);
  assert.equal(recovered.status, 'assigned');
  assert.equal(recovered.events[0].type, 'task.recovered_after_worker_lease_expiry');
});

test('worker heartbeat renews a lease while a long model call is running', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-heartbeat-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.agents.set('agent-1', { id: 'agent-1', status: 'active', capabilities: ['research'] });
  first.tasks.set('task-1', { id: 'task-1', assignedTo: 'agent-1', status: 'assigned', events: [], title: 'Long task' });
  const previousLease = process.env.BROKER_WORKER_LEASE_MS;
  process.env.BROKER_WORKER_LEASE_MS = '90';
  t.after(() => {
    if (previousLease === undefined) delete process.env.BROKER_WORKER_LEASE_MS;
    else process.env.BROKER_WORKER_LEASE_MS = previousLease;
  });
  let finish;
  let heartbeat;
  let heartbeatCleared = false;
  const running = runAssignedTasks(first, async () => {
    await new Promise((resolve) => { finish = resolve; });
    return { content: 'Done', model: 'test-model', provider: 'test' };
  }, 'worker-1', {
    setInterval: (callback) => { heartbeat = callback; return 'fake-heartbeat'; },
    clearInterval: (handle) => { heartbeatCleared = handle === 'fake-heartbeat'; }
  });
  assert.equal(typeof heartbeat, 'function');
  heartbeat();
  assert.equal(second.claimNextTask('worker-2', 90), null);
  finish();
  assert.equal((await running)[0].status, 'completed');
  assert.equal(heartbeatCleared, true);
  assert.equal(first.tasks.get('task-1').status, 'completed');
});


test('a worker that loses its lease cannot overwrite the next worker state', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-lease-fencing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.agents.set('agent-1', { id: 'agent-1', status: 'active', capabilities: ['research'] });
  first.tasks.set('task-1', { id: 'task-1', assignedTo: 'agent-1', status: 'assigned', events: [], title: 'Leased task' });
  let finish;
  const running = runAssignedTasks(first, async () => {
    await new Promise((resolve) => { finish = resolve; });
    return { content: 'Stale result', model: 'test-model', provider: 'test' };
  }, 'worker-1');
  assert.equal(typeof finish, 'function');
  assert.equal(first.releaseTaskLease('task-1', 'worker-1'), true);
  const nextOwner = second.claimNextTask('worker-2', 60000);
  assert.equal(nextOwner.status, 'assigned');
  finish();
  assert.deepEqual(await running, [{ taskId: 'task-1', status: 'lease_lost' }]);
  first.refresh('tasks');
  assert.equal(first.tasks.get('task-1').status, 'assigned');
  assert.equal(first.tasks.get('task-1').result, undefined);
  assert.equal(second.releaseTaskLease('task-1', 'worker-2'), true);
});

test('a fresh worker runtime recovers and completes a task after the previous runtime exits', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-process-restart-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const { DatabaseSync } = await import('node:sqlite');

  const crashedWorker = createStore({ dbPath });
  crashedWorker.agents.set('agent-1', {
    id: 'agent-1', status: 'active', ownerId: 'restart-owner', capabilities: ['research']
  });
  crashedWorker.tasks.set('task-after-restart', {
    id: 'task-after-restart',
    assignedTo: 'agent-1',
    status: 'in_progress',
    events: [],
    title: 'Resume after restart'
  });
  const direct = new DatabaseSync(dbPath);
  direct.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?)')
    .run('task-after-restart', 'crashed-worker', Date.now() - 1);
  direct.close();
  crashedWorker.close();

  const replacementWorker = createStore({ dbPath });
  t.after(() => replacementWorker.close());
  const outcomes = await runAssignedTasks(replacementWorker, async ({ task }) => ({
    content: 'Recovered: ' + task.title,
    model: 'test-model',
    provider: 'test'
  }), 'replacement-worker');

  assert.deepEqual(outcomes, [{
    taskId: 'task-after-restart',
    status: 'completed',
    attemptCount: 1
  }]);
  assert.equal(
    replacementWorker.tasks.get('task-after-restart').result.content,
    'Recovered: Resume after restart'
  );
  assert.ok([...replacementWorker.tasks.get('task-after-restart').events].some(
    (event) => event.type === 'task.recovered_after_worker_lease_expiry'
  ));
});


test('worker reopens a task when its assigned agent is missing or inactive', async (t) => {
  for (const scenario of ['missing', 'inactive']) {
    await t.test(scenario, async (t) => {
      const store = await makeStore(t);
      addTask(store);
      if (scenario === 'missing') {
        store.agents.delete('agent-1');
      } else {
        store.agents.set('agent-1', {
          ...store.agents.get('agent-1'),
          status: 'inactive'
        });
      }

      let modelRunnerCalled = false;
      const outcomes = await runAssignedTasks(store, async () => {
        modelRunnerCalled = true;
        return { content: 'must not run', model: 'test-model', provider: 'test' };
      }, 'worker-unavailable-agent');

      assert.equal(modelRunnerCalled, false);
      assert.deepEqual(outcomes, [{
        taskId: 'task-1',
        status: 'reopened',
        reason: 'assigned_agent_unavailable'
      }]);
      const reopened = store.tasks.get('task-1');
      assert.equal(reopened.status, 'open');
      assert.equal(reopened.assignedTo, null);
      assert.equal(reopened.nextAttemptAt, undefined);
      assert.ok(reopened.events.some((event) => event.type === 'task.agent_unavailable'));
      assert.ok([...store.audit.values()].some((event) =>
        event.action === 'task.agent_unavailable' && event.entityId === 'task-1'
      ));
    });
  }
});
