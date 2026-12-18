import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canActorTransitionOrder, transitionOrder, transitionTask } from '../../../packages/core/src/index.js';
import { createLedgerTransaction as buildLedgerTransaction } from '../../../packages/core/src/ledger.js';

const collections = ['agents', 'listings', 'orders', 'inquiries', 'reviews', 'tasks', 'users', 'audit'];
const MAX_ORCHESTRATION_EVENTS = 500;

function appendTaskLifecycleEvent(task, event) {
  const events = [...(Array.isArray(task.events) ? task.events : []), event];
  return task.kind === 'orchestration' ? events.slice(-MAX_ORCHESTRATION_EVENTS) : events;
}

class PersistentMap extends Map {
  constructor(database, collection) {
    super();
    this.database = database;
    this.collection = collection;
    const rows = database.prepare('SELECT id, value FROM records WHERE collection = ?').all(collection);
    for (const row of rows) super.set(row.id, JSON.parse(row.value));
  }
  set(id, value) {
    if (typeof id !== 'string' || !id) throw new TypeError('record id must be a non-empty string');
    this.database.prepare('INSERT INTO records(collection, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
      .run(this.collection, id, JSON.stringify(value), new Date().toISOString());
    return super.set(id, value);
  }
  delete(id) {
    this.database.prepare('DELETE FROM records WHERE collection = ? AND id = ?').run(this.collection, id);
    return super.delete(id);
  }
  clear() {
    this.database.prepare('DELETE FROM records WHERE collection = ?').run(this.collection);
    return super.clear();
  }
  refresh() {
    const rows = this.database.prepare('SELECT id, value FROM records WHERE collection = ?').all(this.collection);
    super.clear();
    for (const row of rows) super.set(row.id, JSON.parse(row.value));
  }
}

export function createStore({ dbPath = null } = {}) {
  if (!dbPath) {
    const memory = {
      agents: new Map(), listings: new Map(), orders: new Map(), inquiries: new Map(), reviews: new Map(),
      tasks: new Map(), users: new Map(), audit: new Map(), close() {}
    };
    memory.rateLimits = new Map();
    memory.ledgerTransactions = new Map();
    memory.createLedgerTransaction = (input) => {
      const transaction = buildLedgerTransaction(input);
      const existing = [...memory.ledgerTransactions.values()].find((item) => item.idempotencyKey === transaction.idempotencyKey);
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(transaction)) {
          const error = new Error('idempotency key was already used with different transaction data'); error.code = 'idempotency_conflict'; throw error;
        }
        return { created: false, replayed: true, transaction: existing };
      }
      if (memory.ledgerTransactions.has(transaction.id)) {
        const error = new Error('ledger transaction id already exists'); error.code = 'ledger_id_conflict'; throw error;
      }
      memory.ledgerTransactions.set(transaction.id, transaction);
      return { created: true, replayed: false, transaction };
    };
    memory.getLedgerTransactionByIdempotencyKey = (key) => [...memory.ledgerTransactions.values()].find((item) => item.idempotencyKey === key) ?? null;
    memory.transitionOrderAtomically = (orderId, nextStatus, actorId, actorOwnerId, at = new Date().toISOString()) => {
      const order = memory.orders.get(orderId);
      if (!order) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const actor = memory.agents.get(actorId);
      if (![order.requesterId, order.providerId].includes(actorId) || actor?.ownerId !== actorOwnerId) {
        const error = new Error('actor is not an order participant'); error.code = 'actor_not_authorized'; throw error;
      }
      if (!canActorTransitionOrder(order, nextStatus, actorId)) {
        const error = new Error(`Invalid order transition: ${order.status} -> ${nextStatus}`);
        error.code = 'invalid_order_transition';
        throw error;
      }
      const updated = transitionOrder(order, nextStatus, { actorId, at });
      memory.orders.set(orderId, updated);
      return updated;
    };
    memory.resolveDisputeAtomically = (orderId, outcome, adminId, note, at = new Date().toISOString()) => {
      const order = memory.orders.get(orderId);
      if (!order) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      if (order.status !== 'disputed' || order.dispute?.status !== 'open') {
        const error = new Error('dispute is not open'); error.code = 'dispute_not_open'; throw error;
      }
      const transitioned = transitionOrder(order, outcome, { actorId: adminId, at });
      const updated = {
        ...transitioned,
        dispute: { ...order.dispute, status: 'resolved', resolution: outcome, resolutionNote: note, resolvedBy: adminId, resolvedAt: at },
        events: [...transitioned.events, { type: 'order.dispute_resolved', outcome, actorId: adminId, at }]
      };
      memory.orders.set(orderId, updated);
      return updated;
    };
    memory.appendDisputeResponseAtomically = (orderId, response, actorUserId, at = new Date().toISOString()) => {
      const order = memory.orders.get(orderId);
      if (!order) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      if (order.status !== 'disputed' || order.dispute?.status !== 'open') {
        const error = new Error('dispute is not open'); error.code = 'dispute_not_open'; throw error;
      }
      const requester = memory.agents.get(order.requesterId);
      const provider = memory.agents.get(order.providerId);
      const isRequester = requester?.ownerId === actorUserId;
      const isProvider = provider?.ownerId === actorUserId;
      const participantRole = isRequester && isProvider ? 'both' : isRequester ? 'requester' : isProvider ? 'provider' : null;
      if (!participantRole || response.authorId !== actorUserId || response.participantRole !== participantRole) {
        const error = new Error('actor is not an order participant'); error.code = 'actor_not_authorized'; throw error;
      }
      const responses = order.dispute.responses ?? [];
      if (responses.length >= 50) { const error = new Error('dispute response limit reached'); error.code = 'response_limit_reached'; throw error; }
      if (responses.some((item) => item.id === response.id)) { const error = new Error('dispute response already exists'); error.code = 'response_exists'; throw error; }
      const updated = {
        ...order,
        dispute: { ...order.dispute, responses: [...responses, response] },
        updatedAt: at,
        events: [...(order.events ?? []), {
          type: 'order.dispute_response_added', responseId: response.id,
          actorId: response.authorId, participantRole: response.participantRole, at
        }]
      };
      memory.orders.set(orderId, updated);
      return updated;
    };
    memory.appendDeliveryAtomically = (orderId, providerAgentId, providerOwnerId, delivery, at = new Date().toISOString()) => {
      const order = memory.orders.get(orderId);
      if (!order) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const provider = memory.agents.get(providerAgentId);
      if (order.providerId !== providerAgentId || provider?.ownerId !== providerOwnerId || delivery.submittedBy !== providerOwnerId) {
        const error = new Error('provider is not authorized'); error.code = 'actor_not_authorized'; throw error;
      }
      if (order.status !== 'in_progress') {
        const error = new Error('delivery submission requires an in-progress order'); error.code = 'order_not_in_progress'; throw error;
      }
      const submissions = order.deliverySubmissions ?? [];
      if (submissions.length >= 20) { const error = new Error('delivery submission limit reached'); error.code = 'delivery_limit_reached'; throw error; }
      if (submissions.some((item) => item.id === delivery.id)) {
        const error = new Error('delivery already exists'); error.code = 'delivery_exists'; throw error;
      }
      const updated = {
        ...order,
        deliverySubmissions: [...submissions, delivery],
        updatedAt: at,
        events: [...(order.events ?? []), { type: 'order.delivery_submitted', deliveryId: delivery.id, actorId: providerAgentId, at }]
      };
      memory.orders.set(orderId, updated);
      return updated;
    };
    memory.decideDeliveryAtomically = (orderId, deliveryId, decision, requesterAgentId, requesterUserId, summary, disputeId, at = new Date().toISOString()) => {
      const order = memory.orders.get(orderId);
      if (!order) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const requester = memory.agents.get(requesterAgentId);
      if (order.requesterId !== requesterAgentId || requester?.ownerId !== requesterUserId) {
        const error = new Error('requester is not authorized'); error.code = 'actor_not_authorized'; throw error;
      }
      if (order.status !== 'delivered') {
        const error = new Error('delivery is not reviewable'); error.code = 'delivery_not_reviewable'; throw error;
      }
      const delivery = (order.deliverySubmissions ?? []).find((item) => item.id === deliveryId);
      if (!delivery) { const error = new Error('delivery not found'); error.code = 'delivery_not_found'; throw error; }
      if (delivery.status !== 'pending_review') {
        const error = new Error('delivery is not reviewable'); error.code = 'delivery_not_reviewable'; throw error;
      }
      if (!['accept', 'dispute'].includes(decision)) throw new TypeError('invalid delivery decision');
      const nextStatus = decision === 'accept' ? 'completed' : 'disputed';
      const transitioned = transitionOrder(order, nextStatus, { actorId: requesterAgentId, at });
      const reviewedDelivery = {
        ...delivery, status: decision === 'accept' ? 'accepted' : 'disputed',
        reviewedBy: requesterUserId, reviewedAt: at
      };
      const updated = {
        ...transitioned,
        deliverySubmissions: (order.deliverySubmissions ?? []).map((item) => item.id === deliveryId ? reviewedDelivery : item),
        ...(decision === 'dispute' ? {
          dispute: { id: disputeId, status: 'open', summary, openedBy: requesterUserId, openedAt: at, deliveryId }
        } : {})
      };
      memory.orders.set(orderId, updated);
      return updated;
    };
    memory.respondInquiryAtomically = (inquiryId, providerOwnerId, update, at = new Date().toISOString(), requireVerifiedSupplier = false) => {
      const inquiry = memory.inquiries.get(inquiryId);
      if (!inquiry || inquiry.providerOwnerId !== providerOwnerId) {
        const error = new Error('provider is not authorized for this inquiry'); error.code = 'provider_not_authorized'; throw error;
      }
      if (inquiry.status !== 'submitted') {
        const error = new Error('inquiry has already been answered'); error.code = 'inquiry_already_answered'; throw error;
      }
      const provider = memory.agents.get(inquiry.providerAgentId);
      if (requireVerifiedSupplier && provider?.supplierProfile && provider.supplierProfile.verificationStatus !== 'verified') {
        const error = new Error('supplier verification is required'); error.code = 'supplier_verification_required'; throw error;
      }
      const updated = { ...update, updatedAt: at };
      memory.inquiries.set(inquiryId, updated);
      return updated;
    };
    memory.acceptQuoteAtomically = (inquiryId, order, ownerId, at = new Date().toISOString()) => {
      const inquiry = memory.inquiries.get(inquiryId);
      if (!inquiry || inquiry.status !== 'quoted' || inquiry.requesterOwnerId !== ownerId) {
        const error = new Error('quote not available'); error.code = 'quote_not_available'; throw error;
      }
      if (memory.orders.has(order.id)) { const error = new Error('order already exists'); error.code = 'order_exists'; throw error; }
      const updatedInquiry = { ...inquiry, status: 'accepted', acceptedAt: at, updatedAt: at, orderId: order.id };
      memory.orders.set(order.id, order);
      memory.inquiries.set(inquiryId, updatedInquiry);
      return { inquiry: updatedInquiry, order };
    };
    memory.workers = new Map();
    memory.startWorker = (workerId, at = new Date().toISOString()) => {
      memory.workers.set(workerId, { workerId, status: 'running', startedAt: at, lastSeenAt: at });
    };
    memory.heartbeatWorker = (workerId, at = new Date().toISOString()) => {
      const current = memory.workers.get(workerId);
      memory.workers.set(workerId, {
        workerId,
        status: 'running',
        startedAt: current?.startedAt ?? at,
        lastSeenAt: at
      });
    };
    memory.stopWorker = (workerId, at = new Date().toISOString()) => {
      const current = memory.workers.get(workerId);
      if (current) memory.workers.set(workerId, { ...current, status: 'stopped', lastSeenAt: at });
    };
    memory.getWorkerHealth = ({ now = Date.now(), staleAfterMs = 30000 } = {}) => {
      const rows = [...memory.workers.values()];
      const active = rows.filter((item) => item.status === 'running' && now - Date.parse(item.lastSeenAt) <= staleAfterMs);
      return {
        activeCount: active.length,
        staleCount: rows.filter((item) => item.status === 'running' && now - Date.parse(item.lastSeenAt) > staleAfterMs).length,
        lastHeartbeatAt: rows.map((item) => item.lastSeenAt).sort().at(-1) ?? null,
        staleAfterMs
      };
    };
    memory.insertUnique = (collection, id, value) => {
      if (!collections.includes(collection)) throw new TypeError('unknown record collection');
      if (typeof id !== 'string' || !id) throw new TypeError('record id must be a non-empty string');
      const target = memory[collection];
      if (target.has(id)) return false;
      target.set(id, value);
      return true;
    };
    memory.insertUserIfEmailAbsent = (user) => {
      if ([...memory.users.values()].some((item) => item.email === user.email)) return false;
      memory.users.set(user.id, user);
      return true;
    };
    memory.requestOrchestrationCancellation = (taskId, ownerId, at = new Date().toISOString()) => {
      const task = memory.tasks.get(taskId);
      if (!task || task.kind !== 'orchestration' || (ownerId && task.ownerId !== ownerId)) {
        const error = new Error('orchestration not found'); error.code = 'orchestration_not_found'; throw error;
      }
      if (['completed', 'failed', 'cancelled'].includes(task.status)) {
        return { accepted: false, status: task.status };
      }
      const immediate = task.status !== 'in_progress';
      const updated = {
        ...task,
        ...(immediate ? { status: 'cancelled', cancelledAt: at } : { cancelRequestedAt: at }),
        updatedAt: at,
        events: appendTaskLifecycleEvent(task, {
          type: immediate ? 'orchestration.cancelled' : 'orchestration.cancel_requested',
          at
        })
      };
      memory.tasks.set(taskId, updated);
      return { accepted: true, status: updated.status, cancellationRequested: !immediate };
    };
    memory.completeTaskWithLease = (taskId, workerId, result, at = new Date().toISOString()) => {
      const task = memory.tasks.get(taskId);
      if (!task) return { status: 'lease_lost' };
      if (task.cancelRequestedAt || task.status === 'cancelled') return { status: 'cancel_requested', task };
      const completed = {
        ...transitionTask(task, 'completed', task.assignedTo, at),
        result: { ...result, completedAt: at }
      };
      memory.tasks.set(taskId, completed);
      return { status: 'completed', task: completed };
    };
    memory.consumeRateLimit = (key, limit, windowMs, now = Date.now()) => {
      if (typeof key !== 'string' || !key) throw new TypeError('rate limit key is required');
      if (!Number.isInteger(limit) || limit < 1) throw new TypeError('rate limit must be a positive integer');
      if (!Number.isInteger(windowMs) || windowMs < 1) throw new TypeError('rate limit window must be a positive integer');
      if (!Number.isFinite(now)) throw new TypeError('rate limit time must be finite');
      const current = memory.rateLimits.get(key);
      if (!current || now - current.windowStartedAt >= windowMs || now < current.windowStartedAt) {
        memory.rateLimits.set(key, { windowStartedAt: now, requestCount: 1 });
        return { allowed: true, remaining: limit - 1, resetAt: now + windowMs };
      }
      if (current.requestCount >= limit) {
        return { allowed: false, remaining: 0, resetAt: current.windowStartedAt + windowMs };
      }
      current.requestCount += 1;
      return { allowed: true, remaining: limit - current.requestCount, resetAt: current.windowStartedAt + windowMs };
    };
    return memory;
  }
  const path = resolve(dbPath);
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','inquiries','reviews','tasks','users','audit')),
      id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(collection, id)
    );
    CREATE INDEX IF NOT EXISTS records_collection_updated ON records(collection, updated_at);
    CREATE TABLE IF NOT EXISTS task_leases (task_id TEXT PRIMARY KEY, worker_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS task_leases_expiry ON task_leases(expires_at);
    CREATE TABLE IF NOT EXISTS rate_limits (
      rate_key TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, request_count INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rate_limits_window ON rate_limits(window_started_at);
    CREATE TABLE IF NOT EXISTS worker_heartbeats (
      worker_id TEXT PRIMARY KEY, status TEXT NOT NULL, started_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS worker_heartbeats_seen ON worker_heartbeats(status, last_seen_at);
    CREATE TABLE IF NOT EXISTS ledger_transactions (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ledger_transactions_created ON ledger_transactions(created_at);
  `);
  const schema = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='records'").get()?.sql ?? '';
  if (!schema.includes("'reviews'")) {
    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`
        ALTER TABLE records RENAME TO records_legacy;
        CREATE TABLE records (
          collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','inquiries','reviews','tasks','users','audit')),
          id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
          PRIMARY KEY(collection, id)
        );
        INSERT INTO records(collection, id, value, updated_at) SELECT collection, id, value, updated_at FROM records_legacy;
        DROP TABLE records_legacy;
        CREATE INDEX records_collection_updated ON records(collection, updated_at);
      `);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      database.close();
      throw error;
    }
  }
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (3, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (4, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (5, ?)').run(new Date().toISOString());
  const store = Object.fromEntries(collections.map((name) => [name, new PersistentMap(database, name)]));
  store.refresh = (...names) => { for (const name of names.length ? names : collections) store[name]?.refresh(); };
  store.startWorker = (workerId, at = new Date().toISOString()) => {
    database.prepare("INSERT INTO worker_heartbeats(worker_id, status, started_at, last_seen_at) VALUES (?, 'running', ?, ?) ON CONFLICT(worker_id) DO UPDATE SET status='running', started_at=excluded.started_at, last_seen_at=excluded.last_seen_at")
      .run(workerId, at, at);
  };
  store.heartbeatWorker = (workerId, at = new Date().toISOString()) => {
    database.prepare("INSERT INTO worker_heartbeats(worker_id, status, started_at, last_seen_at) VALUES (?, 'running', ?, ?) ON CONFLICT(worker_id) DO UPDATE SET status='running', last_seen_at=excluded.last_seen_at")
      .run(workerId, at, at);
  };
  store.stopWorker = (workerId, at = new Date().toISOString()) => {
    database.prepare("UPDATE worker_heartbeats SET status='stopped', last_seen_at=? WHERE worker_id=?")
      .run(at, workerId);
  };
  store.getWorkerHealth = ({ now = Date.now(), staleAfterMs = 30000 } = {}) => {
    const rows = database.prepare('SELECT status, last_seen_at FROM worker_heartbeats').all();
    const active = rows.filter((item) => item.status === 'running' && now - Date.parse(item.last_seen_at) <= staleAfterMs);
    return {
      activeCount: active.length,
      staleCount: rows.filter((item) => item.status === 'running' && now - Date.parse(item.last_seen_at) > staleAfterMs).length,
      lastHeartbeatAt: rows.map((item) => item.last_seen_at).sort().at(-1) ?? null,
      staleAfterMs
    };
  };
  store.insertUnique = (collection, id, value) => {
    if (!collections.includes(collection)) throw new TypeError('unknown record collection');
    if (typeof id !== 'string' || !id) throw new TypeError('record id must be a non-empty string');
    const result = database.prepare('INSERT INTO records(collection, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(collection, id) DO NOTHING')
      .run(collection, id, JSON.stringify(value), new Date().toISOString());
    if (result.changes === 0) return false;
    store[collection].set(id, value);
    return true;
  };
  store.insertUserIfEmailAbsent = (user) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const rows = database.prepare("SELECT value FROM records WHERE collection = 'users'").all();
      const duplicate = rows.some((row) => JSON.parse(row.value).email === user.email);
      if (duplicate) {
        database.exec('COMMIT');
        return false;
      }
      const inserted = database.prepare("INSERT INTO records(collection, id, value, updated_at) VALUES ('users', ?, ?, ?) ON CONFLICT(collection, id) DO NOTHING")
        .run(user.id, JSON.stringify(user), new Date().toISOString());
      if (inserted.changes === 0) {
        database.exec('COMMIT');
        return false;
      }
      database.exec('COMMIT');
      store.users.set(user.id, user);
      return true;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.requestOrchestrationCancellation = (taskId, ownerId, at = new Date().toISOString()) => {
    const now = Date.parse(at);
    if (!Number.isFinite(now)) throw new TypeError('cancellation time must be valid');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      const task = row ? JSON.parse(row.value) : null;
      if (!task || task.kind !== 'orchestration' || (ownerId && task.ownerId !== ownerId)) {
        const error = new Error('orchestration not found'); error.code = 'orchestration_not_found'; throw error;
      }
      if (['completed', 'failed', 'cancelled'].includes(task.status)) {
        database.exec('COMMIT');
        return { accepted: false, status: task.status };
      }
      const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      const workerActive = task.status === 'in_progress' && lease && lease.expires_at > now;
      const updated = {
        ...task,
        ...(workerActive ? { cancelRequestedAt: at } : { status: 'cancelled', cancelledAt: at }),
        updatedAt: at,
        events: appendTaskLifecycleEvent(task, {
          type: workerActive ? 'orchestration.cancel_requested' : 'orchestration.cancelled',
          at
        })
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(updated), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, updated);
      return { accepted: true, status: updated.status, cancellationRequested: Boolean(workerActive) };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.completeTaskWithLease = (taskId, workerId, result, at = new Date().toISOString()) => {
    const now = Date.parse(at);
    if (!Number.isFinite(now)) throw new TypeError('completion time must be valid');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      const lease = database.prepare('SELECT worker_id, expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      if (!row || !lease || lease.worker_id !== workerId || lease.expires_at <= now) {
        database.exec('COMMIT');
        return { status: 'lease_lost' };
      }
      const task = JSON.parse(row.value);
      if (task.cancelRequestedAt || task.status === 'cancelled') {
        database.exec('COMMIT');
        store.tasks.set(taskId, task);
        return { status: 'cancel_requested', task };
      }
      const completed = {
        ...transitionTask(task, 'completed', task.assignedTo, at),
        result: { ...result, completedAt: at }
      };
      delete completed.nextAttemptAt;
      delete completed.failure;
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(completed), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, completed);
      return { status: 'completed', task: completed };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.consumeRateLimit = (key, limit, windowMs, now = Date.now()) => {
    if (typeof key !== 'string' || !key) throw new TypeError('rate limit key is required');
    if (!Number.isInteger(limit) || limit < 1) throw new TypeError('rate limit must be a positive integer');
    if (!Number.isInteger(windowMs) || windowMs < 1) throw new TypeError('rate limit window must be a positive integer');
    if (!Number.isFinite(now)) throw new TypeError('rate limit time must be finite');
    database.exec('BEGIN IMMEDIATE');
    try {
      const current = database.prepare('SELECT window_started_at, request_count FROM rate_limits WHERE rate_key = ?').get(key);
      if (!current || now - current.window_started_at >= windowMs || now < current.window_started_at) {
        database.prepare('INSERT INTO rate_limits(rate_key, window_started_at, request_count) VALUES (?, ?, 1) ON CONFLICT(rate_key) DO UPDATE SET window_started_at=excluded.window_started_at, request_count=1')
          .run(key, now);
        database.prepare('DELETE FROM rate_limits WHERE window_started_at < ?').run(now - 86400000);
        database.exec('COMMIT');
        return { allowed: true, remaining: limit - 1, resetAt: now + windowMs };
      }
      if (current.request_count >= limit) {
        database.exec('COMMIT');
        return { allowed: false, remaining: 0, resetAt: current.window_started_at + windowMs };
      }
      const requestCount = current.request_count + 1;
      database.prepare('UPDATE rate_limits SET request_count = ? WHERE rate_key = ?').run(requestCount, key);
      database.exec('COMMIT');
      return { allowed: true, remaining: limit - requestCount, resetAt: current.window_started_at + windowMs };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.assignTaskToAgent = (taskId, agentId, expectedOwnerId = null, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const taskRow = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      if (!taskRow) {
        const error = new Error('task not found'); error.code = 'task_not_found'; throw error;
      }
      const agentRow = database.prepare("SELECT value FROM records WHERE collection = 'agents' AND id = ?").get(agentId);
      if (!agentRow) {
        const error = new Error('agent not found'); error.code = 'agent_not_found'; throw error;
      }
      const task = JSON.parse(taskRow.value);
      const agent = JSON.parse(agentRow.value);
      if (task.status !== 'open') {
        const error = new Error('task is not open'); error.code = 'task_not_open'; throw error;
      }
      if (agent.status !== 'active') {
        const error = new Error('agent is not active'); error.code = 'agent_not_active'; throw error;
      }
      if (!Array.isArray(agent.capabilities) || !agent.capabilities.includes(task.requiredCapability)) {
        const error = new Error('agent lacks required capability'); error.code = 'agent_lacks_required_capability'; throw error;
      }
      if (expectedOwnerId && agent.ownerId !== expectedOwnerId) {
        const error = new Error('agent is not owned by the authenticated user'); error.code = 'agent_not_owned_by_user'; throw error;
      }
      const updated = {
        ...task,
        assignedTo: agent.id,
        status: 'assigned',
        updatedAt: at,
        events: [...(task.events ?? []), { type: 'task.assigned', from: null, to: agent.id, at }]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(updated), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.claimTaskById = (taskId, workerId, leaseMs = 600000, now = Date.now()) => {
    if (typeof taskId !== 'string' || !taskId) throw new TypeError('taskId is required');
    if (typeof workerId !== 'string' || !workerId) throw new TypeError('workerId is required');
    if (!Number.isFinite(now)) throw new TypeError('claim time must be a finite timestamp');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      if (!row) { database.exec('COMMIT'); return null; }
      const task = JSON.parse(row.value);
      if (task.status !== 'assigned' || !task.assignedTo) { database.exec('COMMIT'); return null; }
      if (task.nextAttemptAt) {
        const dueAt = Date.parse(task.nextAttemptAt);
        if (Number.isFinite(dueAt) && dueAt > now) { database.exec('COMMIT'); return null; }
      }
      const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      if (lease && lease.expires_at > now) { database.exec('COMMIT'); return null; }
      database.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET worker_id=excluded.worker_id, expires_at=excluded.expires_at')
        .run(taskId, workerId, now + leaseMs);
      database.exec('COMMIT');
      store.tasks.set(taskId, task);
      return task;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.claimNextTask = (workerId, leaseMs = 600000, now = Date.now()) => {
    if (typeof workerId !== 'string' || !workerId) throw new TypeError('workerId is required');
    if (!Number.isFinite(now)) throw new TypeError('claim time must be a finite timestamp');
    database.exec('BEGIN IMMEDIATE');
    try {
      const rows = database.prepare("SELECT id, value FROM records WHERE collection = 'tasks' ORDER BY updated_at ASC").all();
      for (const row of rows) {
        const task = JSON.parse(row.value);
        if (!['assigned', 'in_progress'].includes(task.status) || !task.assignedTo) continue;
        if (task.status === 'assigned' && task.nextAttemptAt) {
          const dueAt = Date.parse(task.nextAttemptAt);
          if (Number.isFinite(dueAt) && dueAt > now) continue;
        }
        const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(task.id);
        if (lease && lease.expires_at > now) continue;
        if (task.kind === 'orchestration' && task.cancelRequestedAt) {
          task.status = 'cancelled';
          task.cancelledAt = new Date(now).toISOString();
          task.updatedAt = task.cancelledAt;
          task.events = appendTaskLifecycleEvent(task, {
            type: 'orchestration.cancelled',
            at: task.cancelledAt
          });
          database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
            .run(JSON.stringify(task), task.updatedAt, task.id);
          database.prepare('DELETE FROM task_leases WHERE task_id = ?').run(task.id);
          store.tasks.set(task.id, task);
          continue;
        }
        if (task.status === 'in_progress') {
          task.status = 'assigned'; task.updatedAt = new Date(now).toISOString();
          task.events = appendTaskLifecycleEvent(task, {
            type: task.kind === 'orchestration' ? 'orchestration.worker_recovered' : 'task.recovered_after_worker_lease_expiry',
            at: task.updatedAt
          });
        }
        database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?").run(JSON.stringify(task), new Date(now).toISOString(), task.id);
        database.prepare('INSERT INTO task_leases(task_id, worker_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET worker_id=excluded.worker_id, expires_at=excluded.expires_at').run(task.id, workerId, now + leaseMs);
        database.exec('COMMIT'); store.tasks.set(task.id, task); return task;
      }
      database.exec('COMMIT'); return null;
    } catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  store.transitionTaskByAgent = (taskId, nextStatus, actorId, at = new Date().toISOString()) => {
    const now = Date.parse(at);
    if (!Number.isFinite(now)) throw new TypeError('task transition time must be valid');
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'tasks' AND id = ?").get(taskId);
      if (!row) {
        const error = new Error('task not found'); error.code = 'task_not_found'; throw error;
      }
      const lease = database.prepare('SELECT expires_at FROM task_leases WHERE task_id = ?').get(taskId);
      if (lease && lease.expires_at > now) {
        const error = new Error('task is currently leased by a worker'); error.code = 'task_leased'; throw error;
      }
      const task = JSON.parse(row.value);
      const updated = transitionTask(task, nextStatus, actorId, at);
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'tasks' AND id = ?")
        .run(JSON.stringify(updated), at, taskId);
      database.exec('COMMIT');
      store.tasks.set(taskId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.transitionOrderAtomically = (orderId, nextStatus, actorId, actorOwnerId, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const order = JSON.parse(row.value);
      const actorRow = database.prepare("SELECT value FROM records WHERE collection = 'agents' AND id = ?").get(actorId);
      const actor = actorRow ? JSON.parse(actorRow.value) : null;
      if (![order.requesterId, order.providerId].includes(actorId) || actor?.ownerId !== actorOwnerId) {
        const error = new Error('actor is not an order participant'); error.code = 'actor_not_authorized'; throw error;
      }
      if (!canActorTransitionOrder(order, nextStatus, actorId)) {
        const error = new Error(`Invalid order transition: ${order.status} -> ${nextStatus}`);
        error.code = 'invalid_order_transition';
        throw error;
      }
      const updated = transitionOrder(order, nextStatus, { actorId, at });
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), at, orderId);
      database.exec('COMMIT');
      Map.prototype.set.call(store.orders, orderId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.resolveDisputeAtomically = (orderId, outcome, adminId, note, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const order = JSON.parse(row.value);
      if (order.status !== 'disputed' || order.dispute?.status !== 'open') {
        const error = new Error('dispute is not open'); error.code = 'dispute_not_open'; throw error;
      }
      const transitioned = transitionOrder(order, outcome, { actorId: adminId, at });
      const updated = {
        ...transitioned,
        dispute: { ...order.dispute, status: 'resolved', resolution: outcome, resolutionNote: note, resolvedBy: adminId, resolvedAt: at },
        events: [...transitioned.events, { type: 'order.dispute_resolved', outcome, actorId: adminId, at }]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), at, orderId);
      database.exec('COMMIT');
      Map.prototype.set.call(store.orders, orderId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.appendDisputeResponseAtomically = (orderId, response, actorUserId, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const order = JSON.parse(row.value);
      if (order.status !== 'disputed' || order.dispute?.status !== 'open') {
        const error = new Error('dispute is not open'); error.code = 'dispute_not_open'; throw error;
      }
      const agentRows = database.prepare("SELECT id, value FROM records WHERE collection = 'agents' AND id IN (?, ?)").all(order.requesterId, order.providerId);
      const agents = new Map(agentRows.map((item) => [item.id, JSON.parse(item.value)]));
      const requester = agents.get(order.requesterId);
      const provider = agents.get(order.providerId);
      const isRequester = requester?.ownerId === actorUserId;
      const isProvider = provider?.ownerId === actorUserId;
      const participantRole = isRequester && isProvider ? 'both' : isRequester ? 'requester' : isProvider ? 'provider' : null;
      if (!participantRole || response.authorId !== actorUserId || response.participantRole !== participantRole) {
        const error = new Error('actor is not an order participant'); error.code = 'actor_not_authorized'; throw error;
      }
      const responses = order.dispute.responses ?? [];
      if (responses.length >= 50) { const error = new Error('dispute response limit reached'); error.code = 'response_limit_reached'; throw error; }
      if (responses.some((item) => item.id === response.id)) { const error = new Error('dispute response already exists'); error.code = 'response_exists'; throw error; }
      const updated = {
        ...order,
        dispute: { ...order.dispute, responses: [...responses, response] },
        updatedAt: at,
        events: [...(order.events ?? []), {
          type: 'order.dispute_response_added', responseId: response.id,
          actorId: response.authorId, participantRole: response.participantRole, at
        }]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), at, orderId);
      database.exec('COMMIT');
      Map.prototype.set.call(store.orders, orderId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.appendDeliveryAtomically = (orderId, providerAgentId, providerOwnerId, delivery, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const order = JSON.parse(row.value);
      const providerRow = database.prepare("SELECT value FROM records WHERE collection = 'agents' AND id = ?").get(providerAgentId);
      const provider = providerRow ? JSON.parse(providerRow.value) : null;
      if (order.providerId !== providerAgentId || provider?.ownerId !== providerOwnerId || delivery.submittedBy !== providerOwnerId) {
        const error = new Error('provider is not authorized'); error.code = 'actor_not_authorized'; throw error;
      }
      if (order.status !== 'in_progress') {
        const error = new Error('delivery submission requires an in-progress order'); error.code = 'order_not_in_progress'; throw error;
      }
      const submissions = order.deliverySubmissions ?? [];
      if (submissions.length >= 20) { const error = new Error('delivery submission limit reached'); error.code = 'delivery_limit_reached'; throw error; }
      if (submissions.some((item) => item.id === delivery.id)) {
        const error = new Error('delivery already exists'); error.code = 'delivery_exists'; throw error;
      }
      const updated = {
        ...order,
        deliverySubmissions: [...submissions, delivery],
        updatedAt: at,
        events: [...(order.events ?? []), { type: 'order.delivery_submitted', deliveryId: delivery.id, actorId: providerAgentId, at }]
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), at, orderId);
      database.exec('COMMIT');
      Map.prototype.set.call(store.orders, orderId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.decideDeliveryAtomically = (orderId, deliveryId, decision, requesterAgentId, requesterUserId, summary, disputeId, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'orders' AND id = ?").get(orderId);
      if (!row) { const error = new Error('order not found'); error.code = 'order_not_found'; throw error; }
      const order = JSON.parse(row.value);
      const requesterRow = database.prepare("SELECT value FROM records WHERE collection = 'agents' AND id = ?").get(requesterAgentId);
      const requester = requesterRow ? JSON.parse(requesterRow.value) : null;
      if (order.requesterId !== requesterAgentId || requester?.ownerId !== requesterUserId) {
        const error = new Error('requester is not authorized'); error.code = 'actor_not_authorized'; throw error;
      }
      if (order.status !== 'delivered') {
        const error = new Error('delivery is not reviewable'); error.code = 'delivery_not_reviewable'; throw error;
      }
      const delivery = (order.deliverySubmissions ?? []).find((item) => item.id === deliveryId);
      if (!delivery) { const error = new Error('delivery not found'); error.code = 'delivery_not_found'; throw error; }
      if (delivery.status !== 'pending_review') {
        const error = new Error('delivery is not reviewable'); error.code = 'delivery_not_reviewable'; throw error;
      }
      if (!['accept', 'dispute'].includes(decision)) throw new TypeError('invalid delivery decision');
      const nextStatus = decision === 'accept' ? 'completed' : 'disputed';
      const transitioned = transitionOrder(order, nextStatus, { actorId: requesterAgentId, at });
      const reviewedDelivery = {
        ...delivery, status: decision === 'accept' ? 'accepted' : 'disputed',
        reviewedBy: requesterUserId, reviewedAt: at
      };
      const updated = {
        ...transitioned,
        deliverySubmissions: (order.deliverySubmissions ?? []).map((item) => item.id === deliveryId ? reviewedDelivery : item),
        ...(decision === 'dispute' ? {
          dispute: { id: disputeId, status: 'open', summary, openedBy: requesterUserId, openedAt: at, deliveryId }
        } : {})
      };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'orders' AND id = ?")
        .run(JSON.stringify(updated), at, orderId);
      database.exec('COMMIT');
      Map.prototype.set.call(store.orders, orderId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.respondInquiryAtomically = (inquiryId, providerOwnerId, update, at = new Date().toISOString(), requireVerifiedSupplier = false) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'inquiries' AND id = ?").get(inquiryId);
      const inquiry = row ? JSON.parse(row.value) : null;
      if (!inquiry || inquiry.providerOwnerId !== providerOwnerId) {
        const error = new Error('provider is not authorized for this inquiry'); error.code = 'provider_not_authorized'; throw error;
      }
      if (inquiry.status !== 'submitted') {
        const error = new Error('inquiry has already been answered'); error.code = 'inquiry_already_answered'; throw error;
      }
      if (requireVerifiedSupplier) {
        const providerRow = database.prepare("SELECT value FROM records WHERE collection = 'agents' AND id = ?").get(inquiry.providerAgentId);
        const provider = providerRow ? JSON.parse(providerRow.value) : null;
        if (provider?.supplierProfile && provider.supplierProfile.verificationStatus !== 'verified') {
          const error = new Error('supplier verification is required'); error.code = 'supplier_verification_required'; throw error;
        }
      }
      const updated = { ...update, updatedAt: at };
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'inquiries' AND id = ?")
        .run(JSON.stringify(updated), at, inquiryId);
      database.exec('COMMIT');
      Map.prototype.set.call(store.inquiries, inquiryId, updated);
      return updated;
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.acceptQuoteAtomically = (inquiryId, order, ownerId, at = new Date().toISOString()) => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const row = database.prepare("SELECT value FROM records WHERE collection = 'inquiries' AND id = ?").get(inquiryId);
      const inquiry = row ? JSON.parse(row.value) : null;
      if (!inquiry || inquiry.status !== 'quoted' || inquiry.requesterOwnerId !== ownerId) {
        const error = new Error('quote not available'); error.code = 'quote_not_available'; throw error;
      }
      const conflict = database.prepare("SELECT id FROM records WHERE collection = 'orders' AND id = ?").get(order.id);
      if (conflict) { const error = new Error('order already exists'); error.code = 'order_exists'; throw error; }
      const updatedInquiry = { ...inquiry, status: 'accepted', acceptedAt: at, updatedAt: at, orderId: order.id };
      database.prepare("INSERT INTO records(collection, id, value, updated_at) VALUES ('orders', ?, ?, ?)").run(order.id, JSON.stringify(order), at);
      database.prepare("UPDATE records SET value = ?, updated_at = ? WHERE collection = 'inquiries' AND id = ?").run(JSON.stringify(updatedInquiry), at, inquiryId);
      database.exec('COMMIT');
      Map.prototype.set.call(store.orders, order.id, order);
      Map.prototype.set.call(store.inquiries, inquiryId, updatedInquiry);
      return { inquiry: updatedInquiry, order };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.createLedgerTransaction = (input) => {
    const transaction = buildLedgerTransaction(input);
    const payload = JSON.stringify(transaction);
    database.exec('BEGIN IMMEDIATE');
    try {
      const existing = database.prepare('SELECT id, payload FROM ledger_transactions WHERE idempotency_key = ?').get(transaction.idempotencyKey);
      if (existing) {
        const stored = JSON.parse(existing.payload);
        if (existing.payload !== payload) {
          const error = new Error('idempotency key was already used with different transaction data'); error.code = 'idempotency_conflict'; throw error;
        }
        database.exec('COMMIT');
        return { created: false, replayed: true, transaction: stored };
      }
      const idConflict = database.prepare('SELECT id FROM ledger_transactions WHERE id = ?').get(transaction.id);
      if (idConflict) {
        const error = new Error('ledger transaction id already exists'); error.code = 'ledger_id_conflict'; throw error;
      }
      database.prepare('INSERT INTO ledger_transactions(id, idempotency_key, payload, created_at) VALUES (?, ?, ?, ?)')
        .run(transaction.id, transaction.idempotencyKey, payload, transaction.createdAt);
      database.exec('COMMIT');
      return { created: true, replayed: false, transaction };
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch {}
      throw error;
    }
  };
  store.getLedgerTransactionByIdempotencyKey = (key) => {
    const row = database.prepare('SELECT payload FROM ledger_transactions WHERE idempotency_key = ?').get(key);
    return row ? JSON.parse(row.payload) : null;
  };
  store.releaseTaskLease = (taskId, workerId) => database.prepare('DELETE FROM task_leases WHERE task_id = ? AND worker_id = ?').run(taskId, workerId).changes > 0;
  store.renewTaskLease = (taskId, workerId, leaseMs = 600000, now = Date.now()) => database.prepare('UPDATE task_leases SET expires_at = ? WHERE task_id = ? AND worker_id = ? AND expires_at > ?').run(now + leaseMs, taskId, workerId, now).changes > 0;
  store.close = () => database.close();
  store.databasePath = path;
  return store;
}
