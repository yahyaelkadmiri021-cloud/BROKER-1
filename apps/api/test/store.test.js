import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { createOrchestrationTask } from '../src/orchestration-runner.js';
import { backupDatabase } from '../src/backup.js';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';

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

test('SQLite worker lease recovery keeps orchestration events bounded and records recovery', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-orchestration-retention-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  t.after(() => store.close());
  const task = createOrchestrationTask({
    id: 'retention-recovery-run', ownerId: 'retention-owner', prompt: 'Recover safely'
  });
  task.status = 'in_progress';
  task.events = Array.from({ length: 500 }, (_, index) => ({
    type: 'orchestration.step_started', role: 'ceo', at: new Date(index).toISOString()
  }));
  store.tasks.set(task.id, task);
  const recovered = store.claimNextTask('retention-worker', 60000, Date.now());
  assert.equal(recovered.id, task.id);
  assert.equal(recovered.events.length, 500);
  assert.equal(recovered.events.at(-1).type, 'orchestration.worker_recovered');
  assert.equal(recovered.events.some((event) => event.at === new Date(0).toISOString()), false);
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


test('in-memory rate limits block excess attempts and reset after the window', () => {
  const store = createStore();
  const first = store.consumeRateLimit('login-key', 2, 1000, 10000);
  const second = store.consumeRateLimit('login-key', 2, 1000, 10001);
  const blocked = store.consumeRateLimit('login-key', 2, 1000, 10002);
  assert.deepEqual(first, { allowed: true, remaining: 1, resetAt: 11000 });
  assert.deepEqual(second, { allowed: true, remaining: 0, resetAt: 11000 });
  assert.deepEqual(blocked, { allowed: false, remaining: 0, resetAt: 11000 });
  assert.deepEqual(store.consumeRateLimit('login-key', 2, 1000, 11000), {
    allowed: true, remaining: 1, resetAt: 12000
  });
});

test('persistent rate limits are shared across store instances and expire', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-rate-limit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  assert.equal(first.consumeRateLimit('hashed-key', 2, 1000, 5000).allowed, true);
  assert.equal(second.consumeRateLimit('hashed-key', 2, 1000, 5001).allowed, true);
  assert.equal(first.consumeRateLimit('hashed-key', 2, 1000, 5002).allowed, false);
  assert.equal(second.consumeRateLimit('hashed-key', 2, 1000, 6000).allowed, true);
});


test('manual task status changes are blocked while a worker lease is active', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-leased-transition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.tasks.set('task-1', {
    id: 'task-1', status: 'assigned', assignedTo: 'agent-1', events: []
  });
  assert.equal(store.claimTaskById('task-1', 'worker-1', 60000).id, 'task-1');
  assert.throws(
    () => store.transitionTaskByAgent('task-1', 'cancelled', 'agent-1'),
    (error) => error.code === 'task_leased'
  );
  assert.equal(store.releaseTaskLease('task-1', 'worker-1'), true);
  assert.equal(store.transitionTaskByAgent('task-1', 'cancelled', 'agent-1').status, 'cancelled');
});

test('an expired lease cannot be renewed by its former owner', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-expired-renewal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.tasks.set('task-1', {
    id: 'task-1', status: 'assigned', assignedTo: 'agent-1', events: []
  });
  store.claimTaskById('task-1', 'worker-1', 60000);
  const { DatabaseSync } = await import('node:sqlite');
  const direct = new DatabaseSync(store.databasePath);
  direct.prepare('UPDATE task_leases SET expires_at = ? WHERE task_id = ?').run(Date.now() - 1, 'task-1');
  direct.close();
  assert.equal(store.renewTaskLease('task-1', 'worker-1', 60000), false);
});


test('insertUnique prevents record ID collisions across persistent store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-insert-unique-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  assert.equal(first.insertUnique('orders', 'same-order', {
    id: 'same-order', description: 'original order'
  }), true);
  assert.equal(second.insertUnique('orders', 'same-order', {
    id: 'same-order', description: 'attempted overwrite'
  }), false);
  second.refresh('orders');
  assert.equal(second.orders.get('same-order').description, 'original order');
});


test('atomic task completion requires the current worker lease', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-atomic-completion-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.agents.set('agent-1', { id: 'agent-1', status: 'active', capabilities: ['research'] });
  store.tasks.set('task-1', {
    id: 'task-1', status: 'in_progress', assignedTo: 'agent-1',
    events: [], title: 'Atomic completion'
  });
  const { DatabaseSync } = await import('node:sqlite');
  const direct = new DatabaseSync(store.databasePath);
  direct.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?)')
    .run('task-1', 'worker-current', Date.now() + 60000);
  direct.close();

  const lost = store.completeTaskWithLease('task-1', 'worker-stale', {
    content: 'stale result', model: 'test', provider: 'test'
  });
  assert.equal(lost.status, 'lease_lost');
  const completed = store.completeTaskWithLease('task-1', 'worker-current', {
    content: 'current result', model: 'test', provider: 'test'
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.task.status, 'completed');
  assert.equal(completed.task.result.content, 'current result');
});

test('atomic task completion does not override an orchestration cancellation request', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-atomic-cancel-completion-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.tasks.set('orchestration-1', {
    id: 'orchestration-1', kind: 'orchestration', ownerId: 'owner-1',
    status: 'in_progress', assignedTo: 'system-agent',
    cancelRequestedAt: new Date().toISOString(), events: [], steps: []
  });
  const { DatabaseSync } = await import('node:sqlite');
  const direct = new DatabaseSync(store.databasePath);
  direct.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?)')
    .run('orchestration-1', 'worker-current', Date.now() + 60000);
  direct.close();

  const result = store.completeTaskWithLease('orchestration-1', 'worker-current', {
    content: 'must not persist', model: 'test', provider: 'test'
  });
  assert.equal(result.status, 'cancel_requested');
  assert.equal(result.task.status, 'in_progress');
  store.refresh('tasks');
  assert.equal(store.tasks.get('orchestration-1').status, 'in_progress');
  assert.equal(store.tasks.get('orchestration-1').result, undefined);
});


test('creates an integrity-checked SQLite backup while the API database is open', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-backup-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.agents.set('backup-agent', {
    id: 'backup-agent', name: 'Backup test agent', status: 'active',
    capabilities: ['research']
  });

  const backup = backupDatabase({
    dbPath: store.databasePath,
    backupDir: join(directory, 'backups'),
    now: () => 123456789
  });
  assert.equal(backup.integrity, 'ok');
  assert.ok(backup.sizeBytes > 0);
  assert.equal(existsSync(backup.path), true);

  const snapshot = new DatabaseSync(backup.path, { readOnly: true });
  try {
    const row = snapshot.prepare(
      "SELECT value FROM records WHERE collection = 'agents' AND id = ?"
    ).get('backup-agent');
    assert.equal(JSON.parse(row.value).name, 'Backup test agent');
    assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    snapshot.close();
  }
});

test('backup utility refuses missing database files and creates unique names', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-backup-names-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.throws(
    () => backupDatabase({ dbPath: join(directory, 'missing.sqlite') }),
    /database file does not exist/
  );

  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  const backupDir = join(directory, 'backups');
  const first = backupDatabase({ dbPath: store.databasePath, backupDir, now: () => 777 });
  const second = backupDatabase({ dbPath: store.databasePath, backupDir, now: () => 777 });
  assert.notEqual(first.path, second.path);
  assert.equal(existsSync(first.path), true);
  assert.equal(existsSync(second.path), true);
});


test('worker heartbeat is shared across store instances and detects stale workers', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-worker-health-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  const base = Date.UTC(2026, 0, 1);
  const startAt = new Date(base).toISOString();
  const lastSeenAt = new Date(base + 5000).toISOString();
  first.startWorker('worker-health-1', startAt);
  second.heartbeatWorker('worker-health-1', lastSeenAt);

  const active = first.getWorkerHealth({ now: base + 10000, staleAfterMs: 30000 });
  assert.equal(active.activeCount, 1);
  assert.equal(active.staleCount, 0);
  assert.equal(active.lastHeartbeatAt, lastSeenAt);

  const stale = second.getWorkerHealth({ now: base + 40000, staleAfterMs: 30000 });
  assert.equal(stale.activeCount, 0);
  assert.equal(stale.staleCount, 1);
  second.stopWorker('worker-health-1', new Date(base + 41000).toISOString());
  assert.equal(first.getWorkerHealth({ now: base + 42000 }).activeCount, 0);
});


test('order transitions are atomic across persistent store instances and reject stale concurrent transitions', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-atomic-order-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.agents.set('requester-1', { id: 'requester-1', ownerId: 'requester-owner' });
  first.agents.set('provider-1', { id: 'provider-1', ownerId: 'provider-owner' });
  first.orders.set('order-1', {
    id: 'order-1', requesterId: 'requester-1', providerId: 'provider-1',
    status: 'accepted', events: []
  });
  assert.throws(
    () => first.transitionOrderAtomically('order-1', 'in_progress', 'provider-1', 'attacker-owner'),
    (error) => error.code === 'actor_not_authorized'
  );
  const started = first.transitionOrderAtomically('order-1', 'in_progress', 'provider-1', 'provider-owner');
  assert.equal(started.status, 'in_progress');
  assert.throws(
    () => second.transitionOrderAtomically('order-1', 'in_progress', 'provider-1', 'provider-owner'),
    /Invalid order transition: in_progress -> in_progress/
  );
  assert.throws(
    () => second.transitionOrderAtomically('order-1', 'in_progress', 'attacker-1', 'attacker-owner'),
    (error) => error.code === 'actor_not_authorized'
  );
  second.refresh('orders');
  assert.equal(second.orders.get('order-1').status, 'in_progress');
});

test('in-memory order transition enforces participant and actor-role checks', () => {
  const store = createStore();
  store.agents.set('requester-1', { id: 'requester-1', ownerId: 'requester-owner' });
  store.agents.set('provider-1', { id: 'provider-1', ownerId: 'provider-owner' });
  store.orders.set('order-1', {
    id: 'order-1', requesterId: 'requester-1', providerId: 'provider-1',
    status: 'accepted', events: []
  });
  assert.throws(
    () => store.transitionOrderAtomically('order-1', 'in_progress', 'outsider', 'outsider-owner'),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.throws(
    () => store.transitionOrderAtomically('order-1', 'in_progress', 'provider-1', 'attacker-owner'),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.throws(
    () => store.transitionOrderAtomically('order-1', 'in_progress', 'requester-1', 'requester-owner'),
    (error) => error.code === 'invalid_order_transition'
  );
  assert.equal(store.transitionOrderAtomically('order-1', 'in_progress', 'provider-1', 'provider-owner').status, 'in_progress');
});

test('resolves an open dispute atomically and persists the decision in SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-dispute-resolution-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  let storeClosed = false;
  t.after(() => { if (!storeClosed) store.close(); });
  store.orders.set('order-disputed', {
    id: 'order-disputed', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status: 'disputed', events: [],
    dispute: { id: 'dispute-1', status: 'open', summary: 'Incomplete delivery' }
  });
  const resolved = store.resolveDisputeAtomically(
    'order-disputed', 'cancelled', 'admin-1', 'Reviewed the evidence and cancelled the order',
    '2026-12-15T12:00:00.000Z'
  );
  assert.equal(resolved.status, 'cancelled');
  assert.equal(resolved.dispute.status, 'resolved');
  assert.equal(resolved.dispute.resolution, 'cancelled');
  assert.equal(resolved.events.at(-1).type, 'order.dispute_resolved');
  assert.throws(
    () => store.resolveDisputeAtomically('order-disputed', 'completed', 'admin-1', 'Duplicate resolution'),
    (error) => error.code === 'dispute_not_open'
  );
  store.close();
  storeClosed = true;
  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  assert.equal(reopened.orders.get('order-disputed').dispute.resolvedBy, 'admin-1');
  assert.equal(reopened.orders.get('order-disputed').status, 'cancelled');
});

test('rejects nonparticipants from appending dispute responses in memory', () => {
  const store = createStore();
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer-user' });
  store.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller-user' });
  store.orders.set('order-with-dispute', {
    id: 'order-with-dispute', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status: 'disputed', events: [],
    dispute: { id: 'dispute-1', status: 'open', responses: [] }
  });
  const response = {
    id: 'response-1', message: 'A participant response.',
    authorId: 'outsider-user', participantRole: 'requester',
    submittedAt: '2026-12-15T12:30:00.000Z'
  };
  assert.throws(
    () => store.appendDisputeResponseAtomically('order-with-dispute', response, 'outsider-user', response.submittedAt),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.equal(store.orders.get('order-with-dispute').dispute.responses.length, 0);
  const accepted = store.appendDisputeResponseAtomically(
    'order-with-dispute',
    { ...response, id: 'buyer-response', authorId: 'buyer-user' },
    'buyer-user',
    response.submittedAt
  );
  assert.equal(accepted.dispute.responses.length, 1);
  assert.equal(accepted.dispute.responses[0].authorId, 'buyer-user');
});

test('persists dispute participant responses atomically in SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-dispute-responses-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  let storeClosed = false;
  t.after(() => { if (!storeClosed) store.close(); });
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer-user' });
  store.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller-user' });
  store.orders.set('order-with-dispute', {
    id: 'order-with-dispute', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status: 'disputed', events: [],
    dispute: { id: 'dispute-1', status: 'open', summary: 'Missing deliverable', responses: [] }
  });
  const response = {
    id: 'response-1', message: 'Please review the attached scope again.',
    authorId: 'buyer-user', participantRole: 'requester', submittedAt: '2026-12-15T12:30:00.000Z'
  };
  assert.throws(
    () => store.appendDisputeResponseAtomically('order-with-dispute', { ...response, id: 'outsider-response', authorId: 'outsider-user' }, 'outsider-user', response.submittedAt),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.equal(store.orders.get('order-with-dispute').dispute.responses.length, 0);
  const updated = store.appendDisputeResponseAtomically('order-with-dispute', response, 'buyer-user', response.submittedAt);
  assert.equal(updated.dispute.responses.length, 1);
  assert.equal(updated.events.at(-1).type, 'order.dispute_response_added');
  store.close();
  storeClosed = true;
  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  assert.equal(reopened.orders.get('order-with-dispute').dispute.responses[0].id, 'response-1');
});

test('rejects delivery reviews from a non-owner in memory', () => {
  const store = createStore();
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer-user' });
  store.orders.set('order-delivery-review-memory', {
    id: 'order-delivery-review-memory', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status: 'delivered', events: [],
    deliverySubmissions: [{ id: 'delivery-memory', status: 'pending_review', submittedBy: 'seller-user' }]
  });
  assert.throws(
    () => store.decideDeliveryAtomically(
      'order-delivery-review-memory', 'delivery-memory', 'accept', 'buyer-agent', 'outsider-user',
      '', null, '2026-12-15T13:00:00.000Z'
    ),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.equal(store.orders.get('order-delivery-review-memory').status, 'delivered');
});

test('commits delivery review and dispute creation atomically in SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-delivery-decision-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  let storeClosed = false;
  t.after(() => { if (!storeClosed) store.close(); });
  store.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer-user' });
  store.orders.set('order-delivery-review', {
    id: 'order-delivery-review', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status: 'delivered', events: [],
    deliverySubmissions: [{
      id: 'delivery-1', summary: 'Work delivered', evidence: [],
      submittedBy: 'seller-user', status: 'pending_review'
    }]
  });
  assert.throws(
    () => store.decideDeliveryAtomically(
      'order-delivery-review', 'delivery-1', 'dispute', 'buyer-agent', 'outsider-user',
      'Unauthorized dispute', 'dispute-outsider', '2026-12-15T12:59:00.000Z'
    ),
    (error) => error.code === 'actor_not_authorized'
  );
  const updated = store.decideDeliveryAtomically(
    'order-delivery-review', 'delivery-1', 'dispute', 'buyer-agent', 'buyer-user',
    'The work is incomplete', 'dispute-1', '2026-12-15T13:00:00.000Z'
  );
  assert.equal(updated.status, 'disputed');
  assert.equal(updated.deliverySubmissions[0].status, 'disputed');
  assert.equal(updated.dispute.status, 'open');
  assert.equal(updated.dispute.id, 'dispute-1');
  assert.throws(
    () => store.decideDeliveryAtomically(
      'order-delivery-review', 'delivery-1', 'accept', 'buyer-agent', 'buyer-user',
      '', null, '2026-12-15T13:01:00.000Z'
    ),
    (error) => error.code === 'delivery_not_reviewable'
  );
  store.close();
  storeClosed = true;
  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  const persisted = reopened.orders.get('order-delivery-review');
  assert.equal(persisted.status, 'disputed');
  assert.equal(persisted.deliverySubmissions[0].status, 'disputed');
  assert.equal(persisted.dispute.status, 'open');
});


test('rejects delivery submissions from a non-owner in memory', () => {
  const store = createStore();
  store.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller-user' });
  store.orders.set('order-delivery-memory', {
    id: 'order-delivery-memory', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status: 'in_progress', deliverySubmissions: [], events: []
  });
  const delivery = {
    id: 'delivery-outsider', summary: 'Attempted delivery', evidence: [],
    submittedBy: 'outsider-user', status: 'pending_review'
  };
  assert.throws(
    () => store.appendDeliveryAtomically('order-delivery-memory', 'seller-agent', 'outsider-user', delivery),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.equal(store.orders.get('order-delivery-memory').deliverySubmissions.length, 0);
  const accepted = store.appendDeliveryAtomically(
    'order-delivery-memory', 'seller-agent', 'seller-user',
    { ...delivery, id: 'delivery-owner', submittedBy: 'seller-user' }
  );
  assert.equal(accepted.deliverySubmissions.length, 1);
});

test('delivery submission commits atomically to persistent SQLite storage', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-atomic-delivery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  first.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller-user' });
  first.orders.set('order-delivery-1', {
    id: 'order-delivery-1',
    requesterId: 'buyer-agent',
    providerId: 'seller-agent',
    status: 'in_progress',
    deliverySubmissions: [],
    events: []
  });

  const delivery = {
    id: 'delivery-persisted-1',
    summary: 'Persistent delivery',
    evidence: [],
    submittedBy: 'seller-user',
    submittedAt: '2026-12-16T12:00:00.000Z',
    status: 'pending_review'
  };
  assert.throws(
    () => first.appendDeliveryAtomically('order-delivery-1', 'seller-agent', 'outsider-user', {
      ...delivery, id: 'delivery-outsider', submittedBy: 'outsider-user'
    }, delivery.submittedAt),
    (error) => error.code === 'actor_not_authorized'
  );
  assert.equal(first.orders.get('order-delivery-1').deliverySubmissions.length, 0);
  const updated = first.appendDeliveryAtomically('order-delivery-1', 'seller-agent', 'seller-user', delivery, delivery.submittedAt);
  assert.equal(updated.deliverySubmissions.length, 1);
  first.close();

  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  assert.equal(reopened.orders.get('order-delivery-1').deliverySubmissions[0].id, delivery.id);
  assert.equal(reopened.orders.get('order-delivery-1').events.at(-1).type, 'order.delivery_submitted');
});


test('SQLite delivery submissions serialize concurrent writers and reject stale cached order state', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-atomic-delivery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  let storesClosed = false;
  t.after(() => { if (!storesClosed) { first.close(); second.close(); } });

  first.agents.set('seller-agent', { id: 'seller-agent', ownerId: 'seller-user' });
  first.orders.set('order-atomic-delivery', {
    id: 'order-atomic-delivery', requesterId: 'buyer-agent', providerId: 'seller-agent',
    status: 'in_progress', events: [], deliverySubmissions: []
  });
  second.refresh('orders');
  second.refresh('agents');

  first.appendDeliveryAtomically('order-atomic-delivery', 'seller-agent', 'seller-user', {
    id: 'delivery-1', summary: 'First delivery', evidence: [], submittedBy: 'seller-user', status: 'pending_review'
  }, '2026-12-16T12:00:00.000Z');
  second.appendDeliveryAtomically('order-atomic-delivery', 'seller-agent', 'seller-user', {
    id: 'delivery-2', summary: 'Second delivery', evidence: [], submittedBy: 'seller-user', status: 'pending_review'
  }, '2026-12-16T12:01:00.000Z');

  second.refresh('orders');
  assert.equal(second.orders.get('order-atomic-delivery').deliverySubmissions.length, 2);
  assert.equal(second.orders.get('order-atomic-delivery').events.filter(
    (event) => event.type === 'order.delivery_submitted'
  ).length, 2);

  first.refresh('orders');
  first.orders.set('order-atomic-delivery', {
    ...first.orders.get('order-atomic-delivery'), status: 'delivered'
  });
  assert.throws(
    () => second.appendDeliveryAtomically('order-atomic-delivery', 'seller-agent', 'seller-user', {
      id: 'delivery-3', summary: 'Stale write', evidence: [], submittedBy: 'seller-user', status: 'pending_review'
    }),
    (error) => error.code === 'order_not_in_progress'
  );

  first.close();
  second.close();
  storesClosed = true;
  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  assert.equal(reopened.orders.get('order-atomic-delivery').status, 'delivered');
  assert.equal(reopened.orders.get('order-atomic-delivery').deliverySubmissions.length, 2);
});

test('atomic inquiry responses recheck supplier verification inside the SQLite transaction', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-atomic-inquiry-verification-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  let storeClosed = false;
  t.after(() => { if (!storeClosed) store.close(); });

  const supplier = {
    id: 'supplier-agent',
    ownerId: 'supplier-owner',
    supplierProfile: { verificationStatus: 'suspended' }
  };
  store.agents.set(supplier.id, supplier);
  store.inquiries.set('inquiry-suspended', {
    id: 'inquiry-suspended',
    providerAgentId: supplier.id,
    providerOwnerId: 'supplier-owner',
    status: 'submitted'
  });

  assert.throws(
    () => store.respondInquiryAtomically(
      'inquiry-suspended',
      'supplier-owner',
      { id: 'inquiry-suspended', status: 'quoted', quote: { amountMinor: 12000, currency: 'CAD' } },
      '2026-12-18T13:30:00.000Z',
      true
    ),
    (error) => error.code === 'supplier_verification_required'
  );
  store.refresh('inquiries');
  assert.equal(store.inquiries.get('inquiry-suspended').status, 'submitted');

  store.agents.set(supplier.id, {
    ...supplier,
    supplierProfile: { verificationStatus: 'verified' }
  });
  store.inquiries.set('inquiry-verified', {
    id: 'inquiry-verified',
    providerAgentId: supplier.id,
    providerOwnerId: 'supplier-owner',
    status: 'submitted'
  });
  const accepted = store.respondInquiryAtomically(
    'inquiry-verified',
    'supplier-owner',
    { id: 'inquiry-verified', status: 'quoted', quote: { amountMinor: 12000, currency: 'CAD' } },
    '2026-12-18T13:31:00.000Z',
    true
  );
  assert.equal(accepted.status, 'quoted');

  store.close();
  storeClosed = true;
  const reopened = createStore({ dbPath });
  t.after(() => reopened.close());
  assert.equal(reopened.inquiries.get('inquiry-suspended').status, 'submitted');
  assert.equal(reopened.inquiries.get('inquiry-verified').status, 'quoted');
});
