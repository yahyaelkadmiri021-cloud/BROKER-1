import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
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
  migrated.orders.set('legacy-completed-order', {
    id: 'legacy-completed-order', status: 'completed', budgetMinor: 10000,
    currency: 'MAD', requesterId: 'buyer-legacy', providerId: 'supplier-legacy'
  });
  const accrued = migrated.accrueOrderCommission({ orderId: 'legacy-completed-order' });
  assert.equal(accrued.status, 'accrued');
  assert.equal(accrued.entry.platformFeeMinor, 1000);
  migrated.close();
  const reopened = createStore({ dbPath });
  assert.equal(reopened.ledger.get('commission:legacy-completed-order').status, 'accrued_unpaid');
  reopened.close();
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

test('restores a SQLite backup into a fresh database and preserves marketplace records', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-backup-restore-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sourcePath = join(directory, 'source.sqlite');
  const source = createStore({ dbPath: sourcePath });
  source.agents.set('restore-agent', {
    id: 'restore-agent', name: 'Restored agent', status: 'active',
    capabilities: ['procurement']
  });
  source.listings.set('restore-listing', {
    id: 'restore-listing', title: 'Restored listing', status: 'published'
  });

  const backup = backupDatabase({
    dbPath: source.databasePath,
    backupDir: join(directory, 'backups'),
    now: () => 987654321
  });
  source.close();

  const restoredPath = join(directory, 'restored.sqlite');
  await copyFile(backup.path, restoredPath);
  const restored = createStore({ dbPath: restoredPath });
  try {
    assert.equal(restored.agents.get('restore-agent').name, 'Restored agent');
    assert.equal(restored.listings.get('restore-listing').title, 'Restored listing');
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      assert.equal(
        integrity.prepare('PRAGMA integrity_check').get().integrity_check,
        'ok'
      );
    } finally {
      integrity.close();
    }
  } finally {
    restored.close();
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

test('approved order creation is atomic, one-time, and idempotent across SQLite store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-approved-order-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.approvals.set('approval-1', {
    id: 'approval-1', quoteId: 'quote-1', principalId: 'buyer-1',
    status: 'authorized', maxTotalMinor: 5000, currency: 'MAD',
    expiresAt: '2027-01-01T00:00:00.000Z', usedAt: null
  });
  const order = {
    id: 'order-1', quoteId: 'quote-1', requesterId: 'agent-1',
    providerId: 'supplier-1', budgetMinor: 4500, currency: 'MAD', status: 'requested'
  };
  const created = first.createOrderFromApproval({
    order, approvalId: 'approval-1', principalId: 'buyer-1',
    idempotencyKey: 'approved-order-0001', at: '2026-12-08T12:00:00.000Z'
  });
  assert.equal(created.duplicate, false);
  assert.equal(created.order.id, 'order-1');

  const replay = second.createOrderFromApproval({
    order: { ...order, id: 'order-duplicate' }, approvalId: 'approval-1',
    principalId: 'buyer-1', idempotencyKey: 'approved-order-0001',
    at: '2026-12-08T12:01:00.000Z'
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.order.id, 'order-1');

  assert.throws(
    () => second.createOrderFromApproval({
      order: { ...order, id: 'order-conflict', quoteId: 'different-quote' },
      approvalId: 'approval-1', principalId: 'buyer-1',
      idempotencyKey: 'approved-order-0001', at: '2026-12-08T12:01:30.000Z'
    }),
    (error) => error.code === 'idempotency_conflict'
  );

  assert.throws(
    () => second.createOrderFromApproval({
      order: { ...order, id: 'order-2' }, approvalId: 'approval-1',
      principalId: 'buyer-1', idempotencyKey: 'approved-order-0002',
      at: '2026-12-08T12:02:00.000Z'
    }),
    (error) => error.code === 'approval_not_usable'
  );
  second.refresh('orders', 'approvals');
  assert.equal(second.orders.get('order-1').id, 'order-1');
  assert.equal(second.approvals.get('approval-1').status, 'used');
});

test('expired approval cannot create a procurement order in SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-expired-approval-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());
  store.approvals.set('approval-expired', {
    id: 'approval-expired', quoteId: 'quote-expired', principalId: 'buyer-expired',
    status: 'authorized', maxTotalMinor: 5000, currency: 'MAD',
    expiresAt: '2026-12-08T11:59:59.000Z', usedAt: null
  });
  const order = {
    id: 'order-expired', quoteId: 'quote-expired', requesterId: 'agent-expired',
    providerId: 'supplier-expired', budgetMinor: 4500, currency: 'MAD', status: 'requested'
  };

  assert.throws(
    () => store.createOrderFromApproval({
      order, approvalId: 'approval-expired', principalId: 'buyer-expired',
      idempotencyKey: 'expired-approval-0001', at: '2026-12-08T12:00:00.000Z'
    }),
    (error) => error.code === 'approval_expired'
  );
  store.refresh('orders', 'approvals');
  assert.equal(store.orders.has('order-expired'), false);
  assert.equal(store.approvals.get('approval-expired').status, 'authorized');
});

test('expired approval cannot create a procurement order in the in-memory store', () => {
  const store = createStore();
  store.approvals.set('approval-memory-expired', {
    id: 'approval-memory-expired', quoteId: 'quote-memory-expired',
    principalId: 'buyer-memory-expired', status: 'authorized',
    maxTotalMinor: 5000, currency: 'MAD',
    expiresAt: '2026-12-08T11:59:59.000Z', usedAt: null
  });
  const order = {
    id: 'order-memory-expired', quoteId: 'quote-memory-expired',
    requesterId: 'agent-memory-expired', providerId: 'supplier-memory-expired',
    budgetMinor: 4500, currency: 'MAD', status: 'requested'
  };

  assert.throws(
    () => store.createOrderFromApproval({
      order, approvalId: 'approval-memory-expired',
      principalId: 'buyer-memory-expired',
      idempotencyKey: 'memory-expired-approval-0001',
      at: '2026-12-08T12:00:00.000Z'
    }),
    (error) => error.code === 'approval_expired'
  );
  assert.equal(store.orders.has('order-memory-expired'), false);
  assert.equal(store.approvals.get('approval-memory-expired').status, 'authorized');
});


test('delivery evidence is append-only and rejected after order leaves in_progress in memory', () => {
  const store = createStore();
  store.orders.set('delivery-order', {
    id: 'delivery-order', providerId: 'supplier-1', status: 'in_progress'
  });
  const evidence = {
    id: 'evidence-1', submittedBy: 'supplier-1',
    note: 'Handed to recipient', deliveredAt: '2026-12-09T12:00:00.000Z',
    submittedAt: '2026-12-09T12:01:00.000Z'
  };
  assert.equal(store.attachDeliveryEvidence({
    orderId: 'delivery-order', providerId: 'supplier-1', evidence
  }).status, 'attached');
  assert.equal(store.attachDeliveryEvidence({
    orderId: 'delivery-order', providerId: 'supplier-1', evidence: { ...evidence, id: 'evidence-2' }
  }).status, 'evidence_already_submitted');
  store.orders.set('delivery-order', { ...store.orders.get('delivery-order'), status: 'completed' });
  assert.equal(store.attachDeliveryEvidence({
    orderId: 'delivery-order', providerId: 'supplier-1', evidence: { ...evidence, id: 'evidence-3' }
  }).status, 'order_not_in_progress');
});

test('delivery evidence persistence is atomic and append-only in SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-delivery-evidence-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.orders.set('delivery-order', {
    id: 'delivery-order', providerId: 'supplier-1', status: 'in_progress'
  });
  const evidence = {
    id: 'evidence-1', submittedBy: 'supplier-1',
    note: 'Handed to recipient', deliveredAt: '2026-12-09T12:00:00.000Z',
    submittedAt: '2026-12-09T12:01:00.000Z'
  };
  assert.equal(first.attachDeliveryEvidence({
    orderId: 'delivery-order', providerId: 'supplier-1', evidence
  }).status, 'attached');
  assert.equal(second.attachDeliveryEvidence({
    orderId: 'delivery-order', providerId: 'supplier-1', evidence: { ...evidence, id: 'evidence-2' }
  }).status, 'evidence_already_submitted');
  second.refresh('orders');
  assert.equal(second.orders.get('delivery-order').deliveryEvidence.id, 'evidence-1');
  assert.equal(second.orders.get('delivery-order').deliveryEvidence.note, 'Handed to recipient');
});


test('delivery evidence review is single-use and records buyer decision in memory', () => {
  const store = createStore();
  store.orders.set('review-order', {
    id: 'review-order', requesterId: 'buyer-1', providerId: 'supplier-1',
    status: 'delivered', deliveryEvidence: { id: 'evidence-1', note: 'Delivered' }, events: []
  });
  const review = {
    id: 'review-1', decision: 'accepted', reviewedBy: 'buyer-1',
    reviewedAt: '2026-12-09T13:00:00.000Z'
  };
  const result = store.reviewDeliveryEvidence({ orderId: 'review-order', requesterId: 'buyer-1', review });
  assert.equal(result.status, 'reviewed');
  assert.equal(result.order.status, 'completed');
  assert.equal(result.order.deliveryReview.id, 'review-1');
  assert.equal(result.order.events.at(-1).type, 'order.delivery_evidence_reviewed');
  assert.equal(store.reviewDeliveryEvidence({
    orderId: 'review-order', requesterId: 'buyer-1', review: { ...review, id: 'review-2', decision: 'disputed' }
  }).status, 'review_already_recorded');
});

test('delivery evidence review is atomic and single-use in SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-delivery-review-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.orders.set('review-order', {
    id: 'review-order', requesterId: 'buyer-1', providerId: 'supplier-1',
    status: 'delivered', deliveryEvidence: { id: 'evidence-1', note: 'Delivered' }, events: []
  });
  const review = {
    id: 'review-1', decision: 'disputed', reason: 'Package damaged',
    reviewedBy: 'buyer-1', reviewedAt: '2026-12-09T13:00:00.000Z'
  };
  const result = first.reviewDeliveryEvidence({ orderId: 'review-order', requesterId: 'buyer-1', review });
  assert.equal(result.status, 'reviewed');
  assert.equal(result.order.status, 'disputed');
  assert.equal(second.reviewDeliveryEvidence({
    orderId: 'review-order', requesterId: 'buyer-1', review: { ...review, id: 'review-2', decision: 'accepted' }
  }).status, 'review_already_recorded');
  second.refresh('orders');
  assert.equal(second.orders.get('review-order').deliveryReview.reason, 'Package damaged');
  assert.equal(second.orders.get('review-order').status, 'disputed');
});


test('order dispute evidence is append-only and admin resolution is single-use in memory', () => {
  const store = createStore();
  store.orders.set('dispute-memory', {
    id: 'dispute-memory', requesterId: 'buyer-1', providerId: 'supplier-1',
    status: 'disputed', events: []
  });
  const dispute = { id: 'dispute-1', status: 'open', openedBy: 'buyer-1',
    reason: 'Damaged goods', openedAt: '2026-12-09T14:00:00.000Z', evidence: [] };
  assert.equal(store.openOrderDispute({ orderId: 'dispute-memory', openedBy: 'buyer-1', dispute }).status, 'opened');
  assert.equal(store.openOrderDispute({ orderId: 'dispute-memory', openedBy: 'buyer-1', dispute: { ...dispute, id: 'dispute-2' } }).status, 'dispute_already_opened');
  assert.equal(store.addDisputeEvidence({
    orderId: 'dispute-memory', actorId: 'buyer-1',
    evidence: { id: 'ev-1', submittedBy: 'buyer-1', note: 'Photo evidence', submittedAt: '2026-12-09T14:01:00.000Z' }
  }).status, 'added');
  assert.equal(store.addDisputeEvidence({
    orderId: 'dispute-memory', actorId: 'supplier-1',
    evidence: { id: 'ev-2', submittedBy: 'supplier-1', note: 'Dispatch record', submittedAt: '2026-12-09T14:02:00.000Z' }
  }).order.dispute.evidence.length, 2);
  for (let index = 2; index < 50; index += 1) {
    assert.equal(store.addDisputeEvidence({
      orderId: 'dispute-memory', actorId: 'buyer-1',
      evidence: { id: `ev-${index + 1}`, submittedBy: 'buyer-1', note: 'Additional evidence', submittedAt: `2026-12-09T14:03:${String(index).padStart(2, '0')}.000Z` }
    }).status, 'added');
  }
  assert.equal(store.addDisputeEvidence({
    orderId: 'dispute-memory', actorId: 'buyer-1',
    evidence: { id: 'ev-51', submittedBy: 'buyer-1', note: 'Over limit', submittedAt: '2026-12-09T14:04:00.000Z' }
  }).status, 'evidence_limit_reached');
  const resolution = { id: 'resolution-1', outcome: 'completed', reason: 'Partial refund agreed', resolvedBy: 'admin-1', resolvedAt: '2026-12-09T15:00:00.000Z' };
  assert.equal(store.resolveOrderDispute({ orderId: 'dispute-memory', adminId: 'admin-1', resolution }).status, 'resolved');
  assert.equal(store.orders.get('dispute-memory').status, 'completed');
  assert.equal(store.orders.get('dispute-memory').dispute.evidence.length, 50);
  assert.equal(store.resolveOrderDispute({ orderId: 'dispute-memory', adminId: 'admin-1', resolution }).status, 'dispute_not_open');
});

test('SQLite order disputes serialize opening, preserve both parties evidence, and resolve once', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-order-dispute-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.orders.set('dispute-sqlite', {
    id: 'dispute-sqlite', requesterId: 'buyer-1', providerId: 'supplier-1',
    status: 'disputed', events: []
  });
  const dispute = { id: 'dispute-1', status: 'open', openedBy: 'buyer-1',
    reason: 'Damaged goods', openedAt: '2026-12-09T14:00:00.000Z', evidence: [] };
  assert.equal(first.openOrderDispute({ orderId: 'dispute-sqlite', openedBy: 'buyer-1', dispute }).status, 'opened');
  assert.equal(second.openOrderDispute({ orderId: 'dispute-sqlite', openedBy: 'buyer-1', dispute: { ...dispute, id: 'dispute-2' } }).status, 'dispute_already_opened');
  assert.equal(first.addDisputeEvidence({
    orderId: 'dispute-sqlite', actorId: 'buyer-1',
    evidence: { id: 'ev-1', submittedBy: 'buyer-1', note: 'Photo evidence', submittedAt: '2026-12-09T14:01:00.000Z' }
  }).status, 'added');
  assert.equal(second.addDisputeEvidence({
    orderId: 'dispute-sqlite', actorId: 'supplier-1',
    evidence: { id: 'ev-2', submittedBy: 'supplier-1', note: 'Dispatch record', submittedAt: '2026-12-09T14:02:00.000Z' }
  }).status, 'added');
  const resolution = { id: 'resolution-1', outcome: 'cancelled', reason: 'Evidence supports cancellation', resolvedBy: 'admin-1', resolvedAt: '2026-12-09T15:00:00.000Z' };
  assert.equal(first.resolveOrderDispute({ orderId: 'dispute-sqlite', adminId: 'admin-1', resolution }).status, 'resolved');
  assert.equal(second.resolveOrderDispute({ orderId: 'dispute-sqlite', adminId: 'admin-1', resolution }).status, 'dispute_not_open');
  second.refresh('orders');
  const saved = second.orders.get('dispute-sqlite');
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.dispute.status, 'resolved');
  assert.deepEqual(saved.dispute.evidence.map((item) => item.id), ['ev-1', 'ev-2']);
  assert.equal(saved.events.at(-1).type, 'order.dispute_resolved');
});

test('order reviews are one-time and require a completed requester order in memory', () => {
  const store = createStore();
  store.orders.set('reviewable-order', { id: 'reviewable-order', requesterId: 'buyer-agent', providerId: 'supplier-1', status: 'completed', events: [] });
  const review = { id: 'review-1', rating: 5, comment: 'Excellent', reviewedBy: 'buyer-agent', createdAt: '2026-12-09T16:00:00.000Z' };
  assert.equal(store.submitOrderReview({ orderId: 'reviewable-order', requesterId: 'outsider', review }).status, 'requester_mismatch');
  assert.equal(store.submitOrderReview({ orderId: 'reviewable-order', requesterId: 'buyer-agent', review }).status, 'submitted');
  assert.equal(store.submitOrderReview({ orderId: 'reviewable-order', requesterId: 'buyer-agent', review: { ...review, id: 'review-2' } }).status, 'review_already_recorded');
  store.orders.set('pending-order', { id: 'pending-order', requesterId: 'buyer-agent', status: 'in_progress' });
  assert.equal(store.submitOrderReview({ orderId: 'pending-order', requesterId: 'buyer-agent', review }).status, 'order_not_completed');
});

test('SQLite order review is atomic across store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-order-review-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.orders.set('reviewable-order', { id: 'reviewable-order', requesterId: 'buyer-agent', providerId: 'supplier-1', status: 'completed', events: [] });
  const review = { id: 'review-1', rating: 4, comment: 'Good', reviewedBy: 'buyer-agent', createdAt: '2026-12-09T16:00:00.000Z' };
  assert.equal(first.submitOrderReview({ orderId: 'reviewable-order', requesterId: 'buyer-agent', review }).status, 'submitted');
  assert.equal(second.submitOrderReview({ orderId: 'reviewable-order', requesterId: 'buyer-agent', review: { ...review, id: 'review-2' } }).status, 'review_already_recorded');
  second.refresh('orders');
  assert.equal(second.orders.get('reviewable-order').customerReview.id, 'review-1');
});

test('offer inventory updates preserve reserved stock and recover availability in memory', () => {
  const store = createStore();
  store.offers.set('stock-offer', {
    id: 'stock-offer', supplierId: 'supplier-1', availabilityStatus: 'supplier_confirmed',
    inventory: { quantityOnHand: 8, reservedQuantity: 3, reorderThreshold: 2 }
  });
  const reduced = store.updateOfferInventory({
    offerId: 'stock-offer', inventory: { quantityOnHand: 3, reorderThreshold: 1, updatedBy: 'owner-1' }
  });
  assert.equal(reduced.status, 'updated');
  assert.equal(reduced.offer.inventory.availableQuantity, 0);
  assert.equal(reduced.offer.availabilityStatus, 'unavailable');
  assert.equal(store.updateOfferInventory({
    offerId: 'stock-offer', inventory: { quantityOnHand: 2, updatedBy: 'owner-1' }
  }).status, 'below_reserved_quantity');
  const replenished = store.updateOfferInventory({
    offerId: 'stock-offer', inventory: { quantityOnHand: 9, updatedBy: 'owner-1' }
  });
  assert.equal(replenished.offer.inventory.availableQuantity, 6);
  assert.equal(replenished.offer.availabilityStatus, 'request_confirmation');
  assert.equal(replenished.offer.inventoryEvents.length, 2);
});

test('offer inventory updates are atomic and persistent across SQLite store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-offer-inventory-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.offers.set('stock-offer', {
    id: 'stock-offer', supplierId: 'supplier-1', availabilityStatus: 'supplier_confirmed',
    inventory: { quantityOnHand: 10, reservedQuantity: 4, reorderThreshold: 2 }
  });
  assert.equal(first.updateOfferInventory({
    offerId: 'stock-offer', inventory: { quantityOnHand: 4, updatedBy: 'owner-1' }
  }).status, 'updated');
  assert.equal(second.updateOfferInventory({
    offerId: 'stock-offer', inventory: { quantityOnHand: 3, updatedBy: 'owner-1' }
  }).status, 'below_reserved_quantity');
  second.refresh('offers');
  const saved = second.offers.get('stock-offer');
  assert.equal(saved.inventory.quantityOnHand, 4);
  assert.equal(saved.inventory.availableQuantity, 0);
  assert.equal(saved.availabilityStatus, 'unavailable');
});


test('inventory store boundary rejects malformed stock values and normalizes legacy reservations', async (t) => {
  const memory = createStore();
  memory.offers.set('memory-stock', {
    id: 'memory-stock', availabilityStatus: 'supplier_confirmed',
    inventory: { quantityOnHand: 5, reservedQuantity: 2 }
  });
  for (const inventory of [
    { quantityOnHand: -1 }, { quantityOnHand: 1.5 },
    { quantityOnHand: Number.NaN }, { quantityOnHand: Number.MAX_SAFE_INTEGER + 1 },
    { quantityOnHand: 5, reorderThreshold: -1 },
    { quantityOnHand: 5, reorderThreshold: 1.25 }
  ]) {
    assert.equal(memory.updateOfferInventory({ offerId: 'memory-stock', inventory }).status, 'invalid_inventory_update');
  }
  assert.equal(memory.updateOfferInventory({
    offerId: 'memory-stock', inventory: { quantityOnHand: 5 }
  }).offer.inventory.availableQuantity, 3);

  const directory = await mkdtemp(join(tmpdir(), 'broker-invalid-inventory-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const sqlite = createStore({ dbPath });
  t.after(() => sqlite.close());
  sqlite.offers.set('sqlite-stock', {
    id: 'sqlite-stock', availabilityStatus: 'supplier_confirmed',
    inventory: { quantityOnHand: 5, reservedQuantity: 2 }
  });
  assert.equal(sqlite.updateOfferInventory({
    offerId: 'sqlite-stock', inventory: { quantityOnHand: -4 }
  }).status, 'invalid_inventory_update');
  assert.equal(sqlite.updateOfferInventory({
    offerId: 'sqlite-stock', inventory: { quantityOnHand: 5 }
  }).offer.inventory.availableQuantity, 3);
});

test('order status transitions reject stale writes across SQLite store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-order-transition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.orders.set('transition-order', {
    id: 'transition-order', status: 'requested', events: []
  });

  const accepted = first.transitionOrder({
    orderId: 'transition-order', nextStatus: 'accepted', actorId: 'supplier-1',
    at: '2026-12-09T18:00:00.000Z'
  });
  assert.equal(accepted.status, 'transitioned');
  assert.equal(accepted.order.status, 'accepted');

  const staleDecline = second.transitionOrder({
    orderId: 'transition-order', nextStatus: 'declined', actorId: 'supplier-1',
    at: '2026-12-09T18:00:01.000Z'
  });
  assert.equal(staleDecline.status, 'invalid_transition');
  second.refresh('orders');
  assert.equal(second.orders.get('transition-order').status, 'accepted');
  assert.equal(second.orders.get('transition-order').events.length, 1);
});

test('in-memory order status transitions use the same transition rules', () => {
  const store = createStore();
  store.orders.set('transition-order', {
    id: 'transition-order', status: 'requested', events: []
  });
  assert.equal(store.transitionOrder({
    orderId: 'transition-order', nextStatus: 'accepted', actorId: 'supplier-1'
  }).status, 'transitioned');
  assert.equal(store.transitionOrder({
    orderId: 'transition-order', nextStatus: 'declined', actorId: 'supplier-1'
  }).status, 'invalid_transition');
  assert.equal(store.transitionOrder({
    orderId: 'missing-order', nextStatus: 'accepted', actorId: 'supplier-1'
  }).status, 'order_not_found');
});

test('procurement approvals and idempotency keys are isolated by authenticated principal', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-principal-isolation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const buyerA = createStore({ dbPath });
  const buyerB = createStore({ dbPath });
  t.after(() => { buyerA.close(); buyerB.close(); });

  buyerA.approvals.set('approval-buyer-a', {
    id: 'approval-buyer-a', quoteId: 'quote-buyer-a', principalId: 'buyer-a',
    status: 'authorized', maxTotalMinor: 5000, currency: 'MAD',
    expiresAt: '2027-01-01T00:00:00.000Z', usedAt: null
  });
  const order = {
    id: 'order-buyer-a', quoteId: 'quote-buyer-a', requesterId: 'agent-a',
    providerId: 'supplier-a', budgetMinor: 4500, currency: 'MAD', status: 'requested'
  };

  assert.equal(buyerB.findIdempotentOrder({
    principalId: 'buyer-b', idempotencyKey: 'shared-order-key-01',
    quoteId: 'quote-buyer-a', approvalId: 'approval-buyer-a'
  }), null);
  assert.throws(
    () => buyerB.createOrderFromApproval({
      order: { ...order, id: 'forged-order-b' },
      approvalId: 'approval-buyer-a', principalId: 'buyer-b',
      idempotencyKey: 'shared-order-key-01'
    }),
    (error) => error.code === 'approval_mismatch'
  );

  const created = buyerA.createOrderFromApproval({
    order, approvalId: 'approval-buyer-a', principalId: 'buyer-a',
    idempotencyKey: 'shared-order-key-01'
  });
  assert.equal(created.duplicate, false);
  assert.equal(created.order.id, 'order-buyer-a');
  assert.equal(buyerB.findIdempotentOrder({
    principalId: 'buyer-b', idempotencyKey: 'shared-order-key-01',
    quoteId: 'quote-buyer-a', approvalId: 'approval-buyer-a'
  }), null);
  buyerB.refresh('orders', 'approvals');
  assert.equal(buyerB.orders.has('forged-order-b'), false);
  assert.equal(buyerB.orders.has('order-buyer-a'), true);
  assert.equal(buyerB.approvals.get('approval-buyer-a').status, 'used');
});

test('supplier quote responses are atomic and accepted only once across SQLite store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-supplier-quote-response-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });
  first.quotes.set('supplier-quote-once', {
    id: 'supplier-quote-once', supplierId: 'supplier-owner-1',
    status: 'supplier_confirmation_required',
    responseDeadlineAt: '2027-01-01T00:00:00.000Z'
  });

  const accepted = first.respondToSupplierQuote({
    quoteId: 'supplier-quote-once', supplierId: 'supplier-owner-1',
    response: 'confirmed', respondedAt: '2026-12-10T12:00:00.000Z'
  });
  assert.equal(accepted.status, 'responded');
  assert.equal(accepted.quote.status, 'ready_for_approval');
  assert.equal(accepted.quote.supplierResponseStatus, 'confirmed');
  assert.equal(accepted.quote.supplierResponseLate, false);

  const replay = second.respondToSupplierQuote({
    quoteId: 'supplier-quote-once', supplierId: 'supplier-owner-1',
    response: 'declined', respondedAt: '2026-12-10T12:01:00.000Z'
  });
  assert.equal(replay.status, 'supplier_response_not_pending');
  second.refresh('quotes');
  assert.equal(second.quotes.get('supplier-quote-once').supplierResponseStatus, 'confirmed');
  assert.equal(second.quotes.get('supplier-quote-once').status, 'ready_for_approval');
  assert.equal(second.respondToSupplierQuote({
    quoteId: 'supplier-quote-once', supplierId: 'another-supplier',
    response: 'declined'
  }).status, 'supplier_mismatch');
});


test('approved orders reserve tracked offer inventory atomically and idempotent retries do not reserve twice', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-inventory-reservation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });

  first.offers.set('stocked-offer', {
    id: 'stocked-offer', supplierId: 'supplier-stock', status: 'published',
    inventory: { quantityOnHand: 5, reservedQuantity: 0, availableQuantity: 5 }
  });
  for (const [id, principalId, quoteId] of [
    ['stock-approval-a', 'stock-buyer-a', 'stock-quote-a'],
    ['stock-approval-b', 'stock-buyer-b', 'stock-quote-b']
  ]) {
    first.approvals.set(id, {
      id, quoteId, principalId, status: 'authorized',
      maxTotalMinor: 10000, currency: 'MAD', expiresAt: '2027-01-01T00:00:00.000Z'
    });
  }
  const orderA = {
    id: 'stock-order-a', quoteId: 'stock-quote-a', offerId: 'stocked-offer',
    requesterId: 'stock-agent-a', providerId: 'supplier-stock', supplierId: 'supplier-stock',
    quantity: 4, budgetMinor: 4000, currency: 'MAD', status: 'requested'
  };
  const created = first.createOrderFromApproval({
    order: orderA, approvalId: 'stock-approval-a', principalId: 'stock-buyer-a',
    idempotencyKey: 'stock-reservation-a'
  });
  assert.equal(created.duplicate, false);
  assert.equal(created.order.inventoryReservation.quantity, 4);

  const replay = second.createOrderFromApproval({
    order: { ...orderA, id: 'stock-order-a-replay' },
    approvalId: 'stock-approval-a', principalId: 'stock-buyer-a',
    idempotencyKey: 'stock-reservation-a'
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.order.id, 'stock-order-a');

  const orderB = { ...orderA, id: 'stock-order-b', quoteId: 'stock-quote-b', quantity: 2 };
  assert.throws(() => second.createOrderFromApproval({
    order: orderB, approvalId: 'stock-approval-b', principalId: 'stock-buyer-b',
    idempotencyKey: 'stock-reservation-b'
  }), (error) => error.code === 'insufficient_inventory');

  second.refresh('offers', 'orders', 'approvals');
  const savedOffer = second.offers.get('stocked-offer');
  assert.equal(savedOffer.inventory.quantityOnHand, 5);
  assert.equal(savedOffer.inventory.reservedQuantity, 4);
  assert.equal(savedOffer.inventory.availableQuantity, 1);
  assert.equal(second.orders.has('stock-order-b'), false);
  assert.equal(second.approvals.get('stock-approval-b').status, 'authorized');

  first.offers.set('stale-available-stock', {
    id: 'stale-available-stock', supplierId: 'supplier-stock', status: 'published',
    inventory: { quantityOnHand: 5, reservedQuantity: 4, availableQuantity: 5 }
  });
  first.approvals.set('stock-approval-c', {
    id: 'stock-approval-c', quoteId: 'stock-quote-c', principalId: 'stock-buyer-c',
    status: 'authorized', maxTotalMinor: 10000, currency: 'MAD',
    expiresAt: '2027-01-01T00:00:00.000Z'
  });
  const oversellOrder = {
    ...orderA, id: 'stock-order-c', quoteId: 'stock-quote-c',
    offerId: 'stale-available-stock', quantity: 2
  };
  assert.throws(() => first.createOrderFromApproval({
    order: oversellOrder, approvalId: 'stock-approval-c', principalId: 'stock-buyer-c',
    idempotencyKey: 'stock-reservation-c'
  }), (error) => error.code === 'insufficient_inventory');
  assert.equal(first.orders.has('stock-order-c'), false);
});


test('order cancellation, delivery, and dispute resolution settle inventory reservations atomically in SQLite', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-inventory-lifecycle-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => { first.close(); second.close(); });

  first.offers.set('lifecycle-offer', {
    id: 'lifecycle-offer', availabilityStatus: 'supplier_confirmed',
    inventory: { quantityOnHand: 10, reservedQuantity: 8, availableQuantity: 2 }
  });
  for (const [id, status, reservationStatus] of [
    ['cancelled-stock-order', 'requested', 'reserved'],
    ['delivered-stock-order', 'in_progress', 'reserved'],
    ['disputed-stock-order', 'disputed', 'reserved'],
    ['completed-dispute-stock-order', 'disputed', 'reserved']
  ]) {
    first.orders.set(id, {
      id, requesterId: 'buyer-agent', providerId: 'supplier-agent', status, events: [],
      inventoryReservation: { offerId: 'lifecycle-offer', quantity: 2, status: reservationStatus }
    });
  }
  first.orders.set('disputed-stock-order', {
    ...first.orders.get('disputed-stock-order'),
    dispute: { id: 'dispute-stock', status: 'open', openedBy: 'buyer-agent', evidence: [] }
  });
  first.orders.set('completed-dispute-stock-order', {
    ...first.orders.get('completed-dispute-stock-order'),
    dispute: { id: 'dispute-completed-stock', status: 'open', openedBy: 'buyer-agent', evidence: [] }
  });

  const cancelled = first.transitionOrder({
    orderId: 'cancelled-stock-order', nextStatus: 'cancelled', actorId: 'buyer-agent',
    at: '2026-12-10T18:00:00.000Z'
  });
  assert.equal(cancelled.status, 'transitioned');
  assert.equal(cancelled.order.inventoryReservation.status, 'released');

  const delivered = second.transitionOrder({
    orderId: 'delivered-stock-order', nextStatus: 'delivered', actorId: 'supplier-agent',
    at: '2026-12-10T18:01:00.000Z'
  });
  assert.equal(delivered.status, 'transitioned');
  assert.equal(delivered.order.inventoryReservation.status, 'fulfilled');

  const resolved = first.resolveOrderDispute({
    orderId: 'disputed-stock-order', adminId: 'admin-1',
    resolution: {
      id: 'resolution-stock', outcome: 'cancelled', reason: 'Refund approved',
      resolvedBy: 'admin-1', resolvedAt: '2026-12-10T18:02:00.000Z'
    }
  });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.order.inventoryReservation.status, 'released');

  const completedDispute = second.resolveOrderDispute({
    orderId: 'completed-dispute-stock-order', adminId: 'admin-1',
    resolution: {
      id: 'resolution-completed-stock', outcome: 'completed', reason: 'Dispute resolved in favor of completion',
      resolvedBy: 'admin-1', resolvedAt: '2026-12-10T18:03:00.000Z'
    }
  });
  assert.equal(completedDispute.status, 'resolved');
  assert.equal(completedDispute.order.inventoryReservation.status, 'fulfilled');
  assert.equal(first.resolveOrderDispute({
    orderId: 'completed-dispute-stock-order', adminId: 'admin-2',
    resolution: {
      id: 'duplicate-resolution-completed-stock', outcome: 'completed', reason: 'Duplicate concurrent resolution attempt',
      resolvedBy: 'admin-2', resolvedAt: '2026-12-10T18:03:01.000Z'
    }
  }).status, 'dispute_not_open');

  assert.equal(second.transitionOrder({
    orderId: 'cancelled-stock-order', nextStatus: 'cancelled', actorId: 'buyer-agent'
  }).status, 'invalid_transition');

  second.refresh('offers', 'orders');
  const inventory = second.offers.get('lifecycle-offer').inventory;
  assert.equal(inventory.quantityOnHand, 6);
  assert.equal(inventory.reservedQuantity, 0);
  assert.equal(inventory.availableQuantity, 6);
  assert.equal(second.offers.get('lifecycle-offer').inventoryEvents.length, 4);
  assert.equal(second.orders.get('cancelled-stock-order').inventoryReservation.status, 'released');
  assert.equal(second.orders.get('delivered-stock-order').inventoryReservation.status, 'fulfilled');
  assert.equal(second.orders.get('disputed-stock-order').inventoryReservation.status, 'released');
  assert.equal(second.orders.get('completed-dispute-stock-order').inventoryReservation.status, 'fulfilled');
});

test('in-memory order cancellation releases a tracked inventory reservation only once', () => {
  const store = createStore();
  store.offers.set('memory-stock-offer', {
    id: 'memory-stock-offer', availabilityStatus: 'unavailable',
    inventory: { quantityOnHand: 3, reservedQuantity: 3, availableQuantity: 0 }
  });
  store.orders.set('memory-stock-order', {
    id: 'memory-stock-order', requesterId: 'buyer-agent', providerId: 'supplier-agent',
    status: 'requested', events: [],
    inventoryReservation: { offerId: 'memory-stock-offer', quantity: 3, status: 'reserved' }
  });

  const cancelled = store.transitionOrder({
    orderId: 'memory-stock-order', nextStatus: 'cancelled', actorId: 'buyer-agent'
  });
  assert.equal(cancelled.order.inventoryReservation.status, 'released');
  assert.equal(store.offers.get('memory-stock-offer').inventory.reservedQuantity, 0);
  assert.equal(store.offers.get('memory-stock-offer').inventory.availableQuantity, 3);
  assert.equal(store.offers.get('memory-stock-offer').availabilityStatus, 'request_confirmation');
  assert.equal(store.offers.get('memory-stock-offer').inventoryEvents.length, 1);
  assert.equal(store.transitionOrder({
    orderId: 'memory-stock-order', nextStatus: 'cancelled', actorId: 'buyer-agent'
  }).status, 'invalid_transition');
  assert.equal(store.offers.get('memory-stock-offer').inventoryEvents.length, 1);
});

test('commission accrual is created once only for completed orders in memory', () => {
  const store = createStore({ commissionRates: { platformRateBps: 1000, referralRateBps: 500 } });
  store.orders.set('ledger-order', {
    id: 'ledger-order', status: 'in_progress', budgetMinor: 10000,
    currency: 'MAD', requesterId: 'buyer-1', providerId: 'supplier-1', referralBeneficiaryId: 'partner-1'
  });
  assert.equal(store.accrueOrderCommission({ orderId: 'ledger-order' }).status, 'order_not_completed');
  store.orders.set('ledger-order', { ...store.orders.get('ledger-order'), status: 'completed' });
  const accrued = store.accrueOrderCommission({ orderId: 'ledger-order', at: '2026-12-10T18:00:00.000Z' });
  assert.equal(accrued.status, 'accrued');
  assert.equal(accrued.entry.platformFeeMinor, 1000);
  assert.equal(accrued.entry.referralFeeMinor, 500);
  assert.equal(accrued.entry.providerNetMinor, 8500);
  assert.equal(accrued.entry.status, 'accrued_unpaid');
  assert.equal(store.accrueOrderCommission({ orderId: 'ledger-order' }).status, 'already_accrued');
  assert.equal(store.ledger.size, 1);
});

test('SQLite commission accrual is atomic and idempotent across store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-commission-ledger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const commissionRates = { platformRateBps: 1000, referralRateBps: 2000 };
  const first = createStore({ dbPath, commissionRates });
  const second = createStore({ dbPath, commissionRates });
  t.after(() => { first.close(); second.close(); });
  first.orders.set('ledger-sql-order', {
    id: 'ledger-sql-order', status: 'completed', budgetMinor: 25000,
    currency: 'USD', requesterId: 'buyer-2', providerId: 'supplier-2', referralBeneficiaryId: 'partner-2'
  });
  const result = first.accrueOrderCommission({ orderId: 'ledger-sql-order', at: '2026-12-10T18:01:00.000Z' });
  assert.equal(result.status, 'accrued');
  const replay = second.accrueOrderCommission({ orderId: 'ledger-sql-order', at: '2026-12-10T18:02:00.000Z' });
  assert.equal(replay.status, 'already_accrued');
  assert.equal(replay.entry.platformFeeMinor, 2500);
  assert.equal(replay.entry.referralFeeMinor, 5000);
  assert.equal(replay.entry.providerNetMinor, 17500);
  assert.equal(replay.entry.status, 'accrued_unpaid');
  second.refresh('ledger');
  assert.equal(second.ledger.size, 1);
});


test('commission policy is validated at store construction and cannot be overridden per accrual', () => {
  const invalidRates = [
    { platformRateBps: -1, referralRateBps: 0 },
    { platformRateBps: 10001, referralRateBps: 0 },
    { platformRateBps: 1000.5, referralRateBps: 0 },
    { platformRateBps: 8000, referralRateBps: 3000 },
    { platformRateBps: 1000, referralRateBps: Number.NaN }
  ];
  for (const commissionRates of invalidRates) {
    assert.throws(() => createStore({ commissionRates }), /commissionRates must contain valid integer basis-point rates/);
  }
  const store = createStore({ commissionRates: { platformRateBps: 700, referralRateBps: 300 } });
  store.orders.set('policy-order', {
    id: 'policy-order', status: 'completed', budgetMinor: 10000,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier',
    referralBeneficiaryId: 'trusted-referrer'
  });
  const result = store.accrueOrderCommission({
    orderId: 'policy-order',
    platformRateBps: 9999,
    referralRateBps: 0,
    referralBeneficiaryId: 'attacker-controlled-referrer'
  });
  assert.equal(result.status, 'accrued');
  assert.equal(result.entry.platformRateBps, 700);
  assert.equal(result.entry.referralRateBps, 300);
  assert.equal(result.entry.referralBeneficiaryId, 'trusted-referrer');
  assert.equal(result.entry.platformFeeMinor, 700);
  assert.equal(result.entry.referralFeeMinor, 300);
  assert.equal(result.entry.providerNetMinor, 9000);
  assert.equal(store.accrueOrderCommission({ orderId: 'policy-order' }).status, 'already_accrued');
});


test('commission adjustments are balanced, append-only, non-negative and idempotent in memory', () => {
  const store = createStore({ commissionRates: { platformRateBps: 1000, referralRateBps: 500 } });
  store.orders.set('adjustment-order', {
    id: 'adjustment-order', status: 'completed', budgetMinor: 10000,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier',
    referralBeneficiaryId: 'partner'
  });
  const accrual = store.accrueOrderCommission({ orderId: 'adjustment-order' }).entry;
  assert.throws(() => store.ledger.set(accrual.id, { ...accrual, platformFeeMinor: 0 }), /ledger is append-only/);
  assert.throws(() => store.ledger.delete(accrual.id), /ledger is append-only/);
  assert.throws(() => store.ledger.clear(), /ledger is append-only/);
  const request = {
    orderId: 'adjustment-order', idempotencyKey: 'adjustment-key-001',
    platformFeeDeltaMinor: 100, referralFeeDeltaMinor: 0,
    providerNetDeltaMinor: -100, reason: 'Correct fee allocation after review',
    adminId: 'finance-admin'
  };
  const first = store.appendCommissionAdjustment(request);
  assert.equal(first.status, 'recorded');
  assert.equal(first.entry.createdBy, 'finance-admin');
  assert.equal(store.ledger.get(accrual.id).platformFeeMinor, 1000);
  assert.equal(store.appendCommissionAdjustment(request).status, 'already_recorded');
  assert.equal(store.appendCommissionAdjustment({ ...request, platformFeeDeltaMinor: 200, providerNetDeltaMinor: -200 }).status, 'idempotency_conflict');
  assert.equal(store.appendCommissionAdjustment({
    ...request, idempotencyKey: 'adjustment-key-002',
    platformFeeDeltaMinor: -2000, providerNetDeltaMinor: 2000
  }).status, 'adjustment_would_make_balance_negative');
  assert.equal(store.appendCommissionAdjustment({
    ...request, idempotencyKey: 'adjustment-key-003',
    platformFeeDeltaMinor: 100, providerNetDeltaMinor: 0
  }).status, 'adjustment_not_balanced');
  assert.equal(store.ledger.size, 2);
});

test('SQLite commission adjustments are atomic and idempotent across store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-commission-adjustment-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const commissionRates = { platformRateBps: 1000, referralRateBps: 500 };
  const first = createStore({ dbPath, commissionRates });
  const second = createStore({ dbPath, commissionRates });
  t.after(() => { first.close(); second.close(); });
  first.orders.set('sqlite-adjustment-order', {
    id: 'sqlite-adjustment-order', status: 'completed', budgetMinor: 10000,
    currency: 'USD', requesterId: 'buyer', providerId: 'supplier',
    referralBeneficiaryId: 'partner'
  });
  const accrual = first.accrueOrderCommission({ orderId: 'sqlite-adjustment-order' }).entry;
  assert.throws(() => first.ledger.set(accrual.id, { ...accrual, platformFeeMinor: 0 }), /ledger is append-only/);
  assert.throws(() => first.ledger.delete(accrual.id), /ledger is append-only/);
  assert.throws(() => first.ledger.clear(), /ledger is append-only/);
  assert.throws(() => second.ledger.delete(accrual.id), /ledger is append-only/);
  assert.throws(() => second.ledger.clear(), /ledger is append-only/);
  const request = {
    orderId: 'sqlite-adjustment-order', idempotencyKey: 'sqlite-adjust-key-01',
    platformFeeDeltaMinor: 50, referralFeeDeltaMinor: 0,
    providerNetDeltaMinor: -50, reason: 'Correct allocation after reconciliation',
    adminId: 'finance-admin'
  };
  assert.equal(first.appendCommissionAdjustment(request).status, 'recorded');
  assert.equal(second.appendCommissionAdjustment(request).status, 'already_recorded');
  assert.equal(second.appendCommissionAdjustment({
    ...request, idempotencyKey: 'sqlite-adjust-key-02',
    platformFeeDeltaMinor: -2000, providerNetDeltaMinor: 2000
  }).status, 'adjustment_would_make_balance_negative');
  second.refresh('ledger');
  assert.equal(second.ledger.size, 2);
});


test('commission ledger reconciliation reports clean balances and missing accruals', () => {
  const store = createStore({ commissionRates: { platformRateBps: 1000, referralRateBps: 500 } });
  store.orders.set('reconcile-complete', {
    id: 'reconcile-complete', status: 'completed', budgetMinor: 10000,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier',
    referralBeneficiaryId: 'partner'
  });
  store.orders.set('reconcile-missing', {
    id: 'reconcile-missing', status: 'completed', budgetMinor: 5000,
    currency: 'MAD', requesterId: 'buyer', providerId: 'supplier'
  });
  store.accrueOrderCommission({ orderId: 'reconcile-complete' });
  store.appendCommissionAdjustment({
    orderId: 'reconcile-complete', idempotencyKey: 'reconcile-adjust-001',
    platformFeeDeltaMinor: 100, referralFeeDeltaMinor: 0,
    providerNetDeltaMinor: -100, reason: 'Correct allocation after finance review',
    adminId: 'finance-admin'
  });
  const result = store.reconcileCommissionLedger();
  assert.equal(result.status, 'review_required');
  assert.equal(result.summary.completedOrderCount, 2);
  assert.equal(result.summary.accrualCount, 1);
  assert.equal(result.summary.adjustmentCount, 1);
  assert.ok(result.issues.some((issue) => issue.code === 'missing_accrual' && issue.orderId === 'reconcile-missing'));
  assert.deepEqual(result.totals, [{
    currency: 'MAD', platformFeeMinor: 1100, referralFeeMinor: 500,
    providerNetMinor: 8400, orderCount: 1
  }]);
});

test('commission ledger reconciliation reads fresh SQLite records', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-commission-reconcile-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath, commissionRates: { platformRateBps: 1000, referralRateBps: 0 } });
  t.after(() => store.close());
  store.orders.set('sqlite-reconcile-order', {
    id: 'sqlite-reconcile-order', status: 'completed', budgetMinor: 20000,
    currency: 'USD', requesterId: 'buyer', providerId: 'supplier'
  });
  store.accrueOrderCommission({ orderId: 'sqlite-reconcile-order' });
  const result = store.reconcileCommissionLedger();
  assert.equal(result.status, 'reconciled');
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.totals, [{
    currency: 'USD', platformFeeMinor: 2000, referralFeeMinor: 0,
    providerNetMinor: 18000, orderCount: 1
  }]);
});


test('commission reconciliation flags duplicate accruals and orphan adjustments', () => {
  const store = createStore({ commissionRates: { platformRateBps: 1000, referralRateBps: 0 } });
  store.orders.set('duplicate-accrual-order', {
    id: 'duplicate-accrual-order', status: 'completed', budgetMinor: 10000,
    currency: 'USD', requesterId: 'buyer', providerId: 'supplier'
  });
  const accrual = store.accrueOrderCommission({ orderId: 'duplicate-accrual-order' }).entry;
  store.ledger.set('commission:duplicate-copy', {
    ...accrual, id: 'commission:duplicate-copy'
  });
  store.ledger.set('commission-adjustment:orphan-0001', {
    id: 'commission-adjustment:orphan-0001', type: 'commission_adjustment',
    orderId: 'missing-order', relatedEntryId: 'commission:missing-order',
    currency: 'USD', platformFeeDeltaMinor: 10, referralFeeDeltaMinor: 0,
    providerNetDeltaMinor: -10, createdAt: new Date().toISOString()
  });
  const result = store.reconcileCommissionLedger();
  assert.ok(result.issues.some((issue) => issue.code === 'duplicate_accrual' && issue.orderId === 'duplicate-accrual-order'));
  assert.ok(result.issues.some((issue) => issue.code === 'orphan_adjustment' && issue.orderId === 'missing-order'));
  assert.equal(result.status, 'review_required');
});


test('commission reconciliation preserves exact aggregate totals beyond safe integer range', () => {
  const store = createStore();
  for (const id of ['large-total-a', 'large-total-b']) {
    store.orders.set(id, {
      id, status: 'completed', budgetMinor: 0, currency: 'USD',
      requesterId: 'buyer', providerId: 'supplier'
    });
    store.ledger.set('commission:' + id, {
      id: 'commission:' + id, type: 'order_commission_accrual', orderId: id,
      currency: 'USD', requesterId: 'buyer', providerId: 'supplier',
      referralBeneficiaryId: null, amountMinor: 0,
      platformFeeMinor: Number.MAX_SAFE_INTEGER, referralFeeMinor: 0,
      providerNetMinor: 0, platformRateBps: 0, referralRateBps: 0,
      status: 'accrued_unpaid'
    });
  }
  const result = store.reconcileCommissionLedger();
  assert.ok(result.issues.some((issue) => issue.code === 'aggregate_total_unsafe'));
  assert.equal(result.status, 'review_required');
  assert.equal(result.totals[0].platformFeeMinor, '18014398509481982');
});


test('commission adjustments reject balances that overflow safe minor-unit integers', () => {
  const store = createStore({ commissionRates: { platformRateBps: 10000, referralRateBps: 0 } });
  store.orders.set('max-safe-adjustment-order', {
    id: 'max-safe-adjustment-order', status: 'completed',
    budgetMinor: Number.MAX_SAFE_INTEGER, currency: 'USD',
    requesterId: 'buyer', providerId: 'supplier'
  });
  const accrual = store.accrueOrderCommission({ orderId: 'max-safe-adjustment-order' }).entry;
  assert.equal(accrual.platformFeeMinor, Number.MAX_SAFE_INTEGER);
  const result = store.appendCommissionAdjustment({
    orderId: 'max-safe-adjustment-order', idempotencyKey: 'overflow-adjust-01',
    platformFeeDeltaMinor: 1, referralFeeDeltaMinor: 0, providerNetDeltaMinor: -1,
    reason: 'Reject balance beyond safe integer range', adminId: 'finance-admin'
  });
  assert.equal(result.status, 'adjustment_would_make_balance_negative');
  assert.equal(store.ledger.size, 1);
});


test('SQLite backup restoration preserves orders, quotes, approvals, and commission ledger', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-full-backup-restore-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sourcePath = join(directory, 'source.sqlite');
  const source = createStore({
    dbPath: sourcePath,
    commissionRates: { platformRateBps: 1000, referralRateBps: 500 }
  });
  source.orders.set('restore-completed-order', {
    id: 'restore-completed-order', status: 'completed', budgetMinor: 20000,
    currency: 'MAD', requesterId: 'restore-buyer', providerId: 'restore-supplier',
    referralBeneficiaryId: 'restore-partner'
  });
  source.quotes.set('restore-quote', {
    id: 'restore-quote', orderId: 'restore-completed-order',
    status: 'ready_for_approval', totalMinor: 20000, currency: 'MAD'
  });
  source.approvals.set('restore-approval', {
    id: 'restore-approval', quoteId: 'restore-quote', principalId: 'restore-buyer',
    status: 'authorized', maxTotalMinor: 20000, currency: 'MAD',
    expiresAt: '2027-01-01T00:00:00.000Z', usedAt: null
  });
  const accrual = source.accrueOrderCommission({
    orderId: 'restore-completed-order',
    at: '2026-12-10T19:00:00.000Z'
  });
  assert.equal(accrual.status, 'accrued');
  const adjustment = source.appendCommissionAdjustment({
    orderId: 'restore-completed-order',
    idempotencyKey: 'restore-ledger-adjustment-001',
    platformFeeDeltaMinor: 100, referralFeeDeltaMinor: 0,
    providerNetDeltaMinor: -100,
    reason: 'Restore test verifies retained adjustment history',
    adminId: 'restore-admin',
    at: '2026-12-10T19:01:00.000Z'
  });
  assert.equal(adjustment.status, 'recorded');

  const backup = backupDatabase({
    dbPath: source.databasePath,
    backupDir: join(directory, 'backups'),
    now: () => 987654322
  });
  source.close();

  const restoredPath = join(directory, 'restored-full.sqlite');
  await copyFile(backup.path, restoredPath);
  const restored = createStore({
    dbPath: restoredPath,
    commissionRates: { platformRateBps: 1000, referralRateBps: 500 }
  });
  try {
    assert.equal(restored.orders.get('restore-completed-order').status, 'completed');
    assert.equal(restored.quotes.get('restore-quote').status, 'ready_for_approval');
    assert.equal(restored.approvals.get('restore-approval').status, 'authorized');
    assert.equal(restored.ledger.size, 2);
    assert.equal(restored.ledger.get('commission:restore-completed-order').status, 'accrued_unpaid');
    assert.equal(restored.ledger.get('commission-adjustment:restore-ledger-adjustment-001').status, 'recorded');
    const reconciliation = restored.reconcileCommissionLedger();
    assert.equal(reconciliation.status, 'reconciled');
    assert.deepEqual(reconciliation.issues, []);
    assert.deepEqual(reconciliation.totals, [{
      currency: 'MAD', platformFeeMinor: 2100, referralFeeMinor: 1000,
      providerNetMinor: 16900, orderCount: 1
    }]);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      assert.equal(integrity.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      integrity.close();
    }
  } finally {
    restored.close();
  }
});
