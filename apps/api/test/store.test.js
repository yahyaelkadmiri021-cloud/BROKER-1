import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

test('persists marketplace records across store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-db-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  first.agents.set('agent-1', { id: 'agent-1', name: 'Research Agent' });
  first.tasks.set('task-1', { id: 'task-1', status: 'open' });
  first.users.set('user-1', { id: 'user-1', email: 'user@example.com' });
  first.close();
  const second = createStore({ dbPath });
  assert.equal(second.agents.get('agent-1').name, 'Research Agent');
  assert.equal(second.tasks.get('task-1').status, 'open');
  assert.equal(second.users.get('user-1').email, 'user@example.com');
  second.close();
});

test('migrates an earlier database schema without losing records', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = await mkdtemp(join(tmpdir(), 'broker-migrate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'legacy.sqlite');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE records (
      collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','tasks')),
      id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(collection, id)
    );
    CREATE INDEX records_collection_updated ON records(collection, updated_at);
    INSERT INTO records(collection,id,value,updated_at) VALUES ('agents','legacy-agent','{"id":"legacy-agent"}','2026-01-01T00:00:00.000Z');
  `);
  legacy.close();

  const migrated = createStore({ dbPath });
  assert.equal(migrated.agents.get('legacy-agent').id, 'legacy-agent');
  migrated.audit.set('event-1', { id: 'event-1', action: 'migration.test' });
  assert.equal(migrated.audit.get('event-1').action, 'migration.test');
  migrated.close();
});


test('an API execution lease blocks worker queue claims for the same task', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-specific-lease-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const apiStore = createStore({ dbPath });
  const workerStore = createStore({ dbPath });
  t.after(() => { apiStore.close(); workerStore.close(); });
  apiStore.tasks.set('task-1', {
    id: 'task-1', status: 'assigned', assignedTo: 'agent-1',
    events: [], nextAttemptAt: null
  });
  const claimed = apiStore.claimTaskById('task-1', 'api-execution-1', 60000);
  assert.equal(claimed.id, 'task-1');
  assert.equal(workerStore.claimNextTask('worker-1', 60000), null);
  assert.equal(apiStore.releaseTaskLease('task-1', 'api-execution-1'), true);
  assert.equal(workerStore.claimNextTask('worker-1', 60000).id, 'task-1');
});

test('direct task claims respect the retry schedule', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-specific-retry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.tasks.set('task-1', {
    id: 'task-1', status: 'assigned', assignedTo: 'agent-1',
    events: [], nextAttemptAt: new Date(Date.now() + 60000).toISOString()
  });
  assert.equal(store.claimTaskById('task-1', 'api-execution-1', 60000), null);
});


test('task assignment is atomic and a second agent cannot overwrite the winner', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-atomic-assignment-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.agents.set('agent-1', {
    id: 'agent-1', status: 'active', capabilities: ['research'], ownerId: 'owner-1'
  });
  first.agents.set('agent-2', {
    id: 'agent-2', status: 'active', capabilities: ['research'], ownerId: 'owner-2'
  });
  first.tasks.set('task-1', {
    id: 'task-1', status: 'open', requiredCapability: 'research',
    createdBy: 'creator', assignedTo: null, events: []
  });
  const winner = first.assignTaskToAgent('task-1', 'agent-1', 'owner-1');
  assert.equal(winner.assignedTo, 'agent-1');
  assert.throws(
    () => second.assignTaskToAgent('task-1', 'agent-2', 'owner-2'),
    (error) => error.code === 'task_not_open'
  );
  second.refresh('tasks');
  assert.equal(second.tasks.get('task-1').assignedTo, 'agent-1');
});
