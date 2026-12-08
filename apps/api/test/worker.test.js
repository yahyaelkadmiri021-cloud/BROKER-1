import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { runAssignedTasks } from '../src/worker.js';

test('worker executes an assigned task and stores the result', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-worker-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.agents.set('agent-1', { id: 'agent-1', status: 'active', capabilities: ['research'] });
  store.tasks.set('task-1', { id: 'task-1', assignedTo: 'agent-1', status: 'assigned', events: [], title: 'Find providers' });
  const outcomes = await runAssignedTasks(store, async ({ task }) => ({ content: 'Finished: ' + task.title, model: 'test-model', provider: 'test' }), 'worker-1');
  assert.deepEqual(outcomes, [{ taskId: 'task-1', status: 'completed' }]);
  assert.equal(store.tasks.get('task-1').result.content, 'Finished: Find providers');
  assert.equal(store.releaseTaskLease('task-1', 'worker-1'), false);
});

test('an active lease prevents a second worker from claiming the same task', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-lease-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.tasks.set('task-1', { id: 'task-1', assignedTo: 'agent-1', status: 'assigned', events: [] });
  assert.equal(first.claimNextTask('worker-1', 60000).id, 'task-1');
  assert.equal(second.claimNextTask('worker-2', 60000), null);
  assert.equal(first.releaseTaskLease('task-1', 'worker-1'), true);
  assert.equal(second.claimNextTask('worker-2', 60000).id, 'task-1');
});

test('an expired lease recovers a task left in progress', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.tasks.set('task-1', { id: 'task-1', assignedTo: 'agent-1', status: 'in_progress', events: [] });
  const { DatabaseSync } = await import('node:sqlite');
  const direct = new DatabaseSync(store.databasePath);
  direct.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?)').run('task-1', 'dead-worker', Date.now() - 1);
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
  const running = runAssignedTasks(first, async () => {
    await new Promise((resolve) => { finish = resolve; });
    return { content: 'Done', model: 'test-model', provider: 'test' };
  }, 'worker-1');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(second.claimNextTask('worker-2', 90), null);
  finish();
  assert.deepEqual(await running, [{ taskId: 'task-1', status: 'completed' }]);
  assert.equal(first.tasks.get('task-1').status, 'completed');
});
