import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { transitionTask } from '../../../packages/core/src/index.js';

const collections = ['agents', 'listings', 'orders', 'tasks', 'users', 'audit'];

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
      agents: new Map(), listings: new Map(), orders: new Map(),
      tasks: new Map(), users: new Map(), audit: new Map(), close() {}
    };
    memory.rateLimits = new Map();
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
        events: [...(task.events ?? []), {
          type: immediate ? 'orchestration.cancelled' : 'orchestration.cancel_requested',
          at
        }]
      };
      memory.tasks.set(taskId, updated);
      return { accepted: true, status: updated.status, cancellationRequested: !immediate };
    };
    memory.aiBudget = { spentCostUsd: 0, reservations: new Map() };
    memory.reserveAiBudget = (reservationId, amountUsd, maxCostUsd, expiresAt = Date.now() + 600000, now = Date.now()) => {
      if (!reservationId || !Number.isFinite(amountUsd) || amountUsd < 0 || !Number.isFinite(maxCostUsd) || maxCostUsd < 0) throw new TypeError('invalid AI budget reservation');
      for (const [id, reservation] of memory.aiBudget.reservations) if (reservation.expiresAt <= now) memory.aiBudget.reservations.delete(id);
      const reserved = [...memory.aiBudget.reservations.values()].reduce((sum, item) => sum + item.amountUsd, 0);
      if (memory.aiBudget.spentCostUsd + reserved + amountUsd > maxCostUsd + 1e-10) return false;
      memory.aiBudget.reservations.set(reservationId, { amountUsd, expiresAt }); return true;
    };
    memory.settleAiBudget = (reservationId, chargedCostUsd) => {
      if (!Number.isFinite(chargedCostUsd) || chargedCostUsd < 0) throw new TypeError('invalid AI budget settlement');
      memory.aiBudget.reservations.delete(reservationId); memory.aiBudget.spentCostUsd += chargedCostUsd;
    };
    memory.getAiBudgetStatus = (now = Date.now()) => {
      for (const [id, reservation] of memory.aiBudget.reservations) if (reservation.expiresAt <= now) memory.aiBudget.reservations.delete(id);
      return { spentCostUsd: memory.aiBudget.spentCostUsd, reservedCostUsd: [...memory.aiBudget.reservations.values()].reduce((sum, item) => sum + item.amountUsd, 0) };
    };
    memory.taskLeases = new Map();
    memory.claimTaskById = (taskId, workerId, leaseMs = 600000, now = Date.now()) => {
      if (typeof taskId !== 'string' || !taskId) throw new TypeError('taskId is required');
      if (typeof workerId !== 'string' || !workerId) throw new TypeError('workerId is required');
      if (!Number.isFinite(now) || !Number.isSafeInteger(leaseMs) || leaseMs < 1) throw new TypeError('invalid task lease');
      const task = memory.tasks.get(taskId);
      if (!task || task.status !== 'assigned' || !task.assignedTo) return null;
      if (task.nextAttemptAt) {
        const dueAt = Date.parse(task.nextAttemptAt);
        if (Number.isFinite(dueAt) && dueAt > now) return null;
      }
      const current = memory.taskLeases.get(taskId);
      if (current && current.expiresAt > now) return null;
      memory.taskLeases.set(taskId, { workerId, expiresAt: now + leaseMs });
      return task;
    };
    memory.claimNextTask = (workerId, leaseMs = 600000, now = Date.now()) => {
      if (typeof workerId !== 'string' || !workerId) throw new TypeError('workerId is required');
      if (!Number.isFinite(now) || !Number.isSafeInteger(leaseMs) || leaseMs < 1) throw new TypeError('invalid task lease');
      for (const task of memory.tasks.values()) {
        if (!['assigned', 'in_progress'].includes(task.status) || !task.assignedTo) continue;
        if (task.status === 'assigned' && task.nextAttemptAt) {
          const dueAt = Date.parse(task.nextAttemptAt);
          if (Number.isFinite(dueAt) && dueAt > now) continue;
        }
        const current = memory.taskLeases.get(task.id);
        if (current && current.expiresAt > now) continue;
        let recovered = task;
        if (task.status === 'in_progress') {
          const recoveredAt = new Date(now).toISOString();
          recovered = {
            ...task,
            status: 'assigned',
            updatedAt: recoveredAt,
            events: [...(task.events ?? []), {
              type: 'task.recovered_after_worker_lease_expiry',
              at: recoveredAt
            }]
          };
          memory.tasks.set(task.id, recovered);
        }
        memory.taskLeases.set(task.id, { workerId, expiresAt: now + leaseMs });
        return recovered;
      }
      return null;
    };
    memory.releaseTaskLease = (taskId, workerId) => {
      const lease = memory.taskLeases.get(taskId);
      if (!lease || lease.workerId !== workerId) return false;
      return memory.taskLeases.delete(taskId);
    };
    memory.renewTaskLease = (taskId, workerId, leaseMs = 600000, now = Date.now()) => {
      const lease = memory.taskLeases.get(taskId);
      if (!lease || lease.workerId !== workerId || lease.expiresAt <= now) return false;
      lease.expiresAt = now + leaseMs;
      return true;
    };
    memory.completeTaskWithLease = (taskId, workerId, result, at = new Date().toISOString()) => {
      const now = Date.parse(at);
      if (!Number.isFinite(now)) throw new TypeError('completion time must be valid');
      const task = memory.tasks.get(taskId);
      const lease = memory.taskLeases.get(taskId);
      if (!task || !lease || lease.workerId !== workerId || lease.expiresAt <= now) return { status: 'lease_lost' };
      if (task.cancelRequestedAt || task.status === 'cancelled') return { status: 'cancel_requested', task };
      const completed = {
        ...transitionTask(task, 'completed', task.assignedTo, at),
        result: { ...result, completedAt: at }
      };
      delete completed.nextAttemptAt;
      delete completed.failure;
      memory.tasks.set(taskId, completed);
      memory.taskLeases.delete(taskId);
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
      collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','tasks','users','audit')),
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
    CREATE TABLE IF NOT EXISTS ai_budget_state (id INTEGER PRIMARY KEY CHECK(id = 1), spent_cost_usd REAL NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    INSERT OR IGNORE INTO ai_budget_state(id, spent_cost_usd, updated_at) VALUES (1, 0, CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS ai_budget_reservations (reservation_id TEXT PRIMARY KEY, amount_usd REAL NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ai_budget_reservations_expiry ON ai_budget_reservations(expires_at);
  `);
  const schema = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='records'").get()?.sql ?? '';
  if (!schema.includes("'audit'")) {
    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`
        ALTER TABLE records RENAME TO records_legacy;
        CREATE TABLE records (
          collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','tasks','users','audit')),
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
        events: [...(task.events ?? []), {
          type: workerActive ? 'orchestration.cancel_requested' : 'orchestration.cancelled',
          at
        }]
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
        if (task.status === 'in_progress') {
          task.status = 'assigned'; task.updatedAt = new Date(now).toISOString();
          task.events = [...(task.events ?? []), { type: 'task.recovered_after_worker_lease_expiry', at: task.updatedAt }];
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
  store.releaseTaskLease = (taskId, workerId) => database.prepare('DELETE FROM task_leases WHERE task_id = ? AND worker_id = ?').run(taskId, workerId).changes > 0;
  store.renewTaskLease = (taskId, workerId, leaseMs = 600000, now = Date.now()) => database.prepare('UPDATE task_leases SET expires_at = ? WHERE task_id = ? AND worker_id = ? AND expires_at > ?').run(now + leaseMs, taskId, workerId, now).changes > 0;
  store.reserveAiBudget = (reservationId, amountUsd, maxCostUsd, expiresAt = Date.now() + 600000, now = Date.now()) => {
    if (!reservationId || !Number.isFinite(amountUsd) || amountUsd < 0 || !Number.isFinite(maxCostUsd) || maxCostUsd < 0 || !Number.isFinite(expiresAt) || !Number.isFinite(now)) throw new TypeError('invalid AI budget reservation');
    database.exec('BEGIN IMMEDIATE');
    try {
      database.prepare('DELETE FROM ai_budget_reservations WHERE expires_at <= ?').run(now);
      const state = database.prepare('SELECT spent_cost_usd FROM ai_budget_state WHERE id = 1').get();
      const reserved = database.prepare('SELECT COALESCE(SUM(amount_usd), 0) AS total FROM ai_budget_reservations').get().total;
      if (state.spent_cost_usd + reserved + amountUsd > maxCostUsd + 1e-10) { database.exec('COMMIT'); return false; }
      database.prepare('INSERT INTO ai_budget_reservations(reservation_id, amount_usd, expires_at) VALUES (?, ?, ?)').run(reservationId, amountUsd, expiresAt);
      database.exec('COMMIT'); return true;
    } catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  store.settleAiBudget = (reservationId, chargedCostUsd) => {
    if (!Number.isFinite(chargedCostUsd) || chargedCostUsd < 0) throw new TypeError('invalid AI budget settlement');
    database.exec('BEGIN IMMEDIATE');
    try {
      database.prepare('DELETE FROM ai_budget_reservations WHERE reservation_id = ?').run(reservationId);
      database.prepare('UPDATE ai_budget_state SET spent_cost_usd = spent_cost_usd + ?, updated_at = ? WHERE id = 1').run(chargedCostUsd, new Date().toISOString());
      database.exec('COMMIT');
    } catch (error) { try { database.exec('ROLLBACK'); } catch {} throw error; }
  };
  store.getAiBudgetStatus = (now = Date.now()) => {
    database.prepare('DELETE FROM ai_budget_reservations WHERE expires_at <= ?').run(now);
    const state = database.prepare('SELECT spent_cost_usd FROM ai_budget_state WHERE id = 1').get();
    const reserved = database.prepare('SELECT COALESCE(SUM(amount_usd), 0) AS total FROM ai_budget_reservations').get().total;
    return { spentCostUsd: state.spent_cost_usd, reservedCostUsd: reserved };
  };
  store.close = () => database.close();
  store.databasePath = path;
  return store;
}
