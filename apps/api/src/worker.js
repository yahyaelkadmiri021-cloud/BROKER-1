import { randomUUID } from 'node:crypto';
import { createStore } from './store.js';
import { transitionTask } from '../../../packages/core/src/index.js';
import { createConfiguredTaskRunner } from './ai-provider-config.js';
import { runOrchestrationTask } from './orchestration-runner.js';

const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_ALLOWED_ATTEMPTS = 10;
const DEFAULT_RETRY_BASE_MS = 5000;
const MAX_RETRY_DELAY_MS = 300000;
const MAX_ORCHESTRATION_EVENTS = 500;

function appendOrchestrationEvents(existing, additions) {
  return [...(Array.isArray(existing) ? existing : []), ...additions].slice(-MAX_ORCHESTRATION_EVENTS);
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

function safeErrorCode(error) {
  const candidate = typeof error?.code === 'string' ? error.code.toLowerCase() : '';
  return /^[a-z0-9_]{1,64}$/.test(candidate) ? candidate : 'model_execution_failed';
}

function auditWorkerEvent(store, action, task, details = {}) {
  if (!store.audit?.set) return;
  const id = randomUUID();
  store.audit.set(id, {
    id,
    userId: task.kind === 'orchestration' ? task.ownerId : (store.agents.get(task.assignedTo)?.ownerId ?? null),
    action,
    entityType: task.kind === 'orchestration' ? 'orchestration' : 'task',
    entityId: task.id,
    details,
    createdAt: new Date().toISOString()
  });
}

function confirmLeaseOwnership(store, taskId, workerId, leaseMs, at = Date.now()) {
  if (typeof store.renewTaskLease !== 'function') return true;
  try {
    return store.renewTaskLease(taskId, workerId, leaseMs, at);
  } catch {
    return false;
  }
}

export async function runAssignedTasks(store, modelRunner = createConfiguredTaskRunner(), workerId = randomUUID(), options = {}) {
  store.refresh?.('agents');
  const leaseMs = boundedInteger(process.env.BROKER_WORKER_LEASE_MS, 600000, 10, 3600000);
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const maxAttempts = boundedInteger(options.maxAttempts ?? process.env.BROKER_WORKER_MAX_ATTEMPTS, DEFAULT_MAX_ATTEMPTS, 1, MAX_ALLOWED_ATTEMPTS);
  const retryBaseMs = boundedInteger(options.retryBaseMs ?? process.env.BROKER_WORKER_RETRY_BASE_MS, DEFAULT_RETRY_BASE_MS, 100, MAX_RETRY_DELAY_MS);
  const retryMaxMs = boundedInteger(options.retryMaxMs ?? process.env.BROKER_WORKER_RETRY_MAX_MS, MAX_RETRY_DELAY_MS, retryBaseMs, 3600000);
  const task = options.taskId
    ? (store.claimTaskById
        ? store.claimTaskById(options.taskId, workerId, leaseMs, now())
        : [...store.tasks.values()].find((item) => item.id === options.taskId && item.status === 'assigned' && item.assignedTo &&
          (!item.nextAttemptAt || !Number.isFinite(Date.parse(item.nextAttemptAt)) || Date.parse(item.nextAttemptAt) <= now())))
    : (store.claimNextTask
        ? store.claimNextTask(workerId, leaseMs, now())
        : [...store.tasks.values()].find((item) => item.status === 'assigned' && item.assignedTo &&
          (!item.nextAttemptAt || !Number.isFinite(Date.parse(item.nextAttemptAt)) || Date.parse(item.nextAttemptAt) <= now())));
  if (!task) return [];

  const agent = store.agents.get(task.assignedTo);
  if (!agent || agent.status !== 'active') {
    if (store.releaseTaskLease) store.releaseTaskLease(task.id, workerId);
    const reopened = {
      ...task,
      status: 'open',
      assignedTo: null,
      updatedAt: new Date(now()).toISOString(),
      events: [...(task.events ?? []), { type: 'task.agent_unavailable', at: new Date(now()).toISOString() }]
    };
    delete reopened.nextAttemptAt;
    store.tasks.set(reopened.id, reopened);
    auditWorkerEvent(store, 'task.agent_unavailable', reopened);
    return [{ taskId: task.id, status: 'reopened', reason: 'assigned_agent_unavailable' }];
  }

  let started;
  let leaseLost = false;
  const scheduleInterval = options.setInterval ?? setInterval;
  const cancelInterval = options.clearInterval ?? clearInterval;
  const heartbeat = store.renewTaskLease
    ? scheduleInterval(() => {
        try { if (!confirmLeaseOwnership(store, task.id, workerId, leaseMs, now())) leaseLost = true; }
        catch { leaseLost = true; }
      }, Math.max(10, Math.floor(leaseMs / 3)))
    : null;
  heartbeat?.unref?.();

  try {
    started = transitionTask(task, 'in_progress', agent.id);
    started.attemptCount = boundedInteger(task.attemptCount, 0, 0, MAX_ALLOWED_ATTEMPTS) + 1;
    started.maxAttempts = boundedInteger(task.maxAttempts ?? maxAttempts, maxAttempts, 1, MAX_ALLOWED_ATTEMPTS);
    delete started.nextAttemptAt;
    delete started.failure;
    if (started.kind === 'orchestration') {
      started.events = appendOrchestrationEvents(started.events, [
        { type: 'orchestration.worker_claimed', attempt: started.attemptCount, at: started.updatedAt },
        { type: 'orchestration.started', attempt: started.attemptCount, at: started.updatedAt }
      ]);
    }
    store.tasks.set(started.id, started);

    const result = started.kind === 'orchestration'
      ? await runOrchestrationTask(store, modelRunner, started, {
          ensureLease: () => !leaseLost && confirmLeaseOwnership(store, task.id, workerId, leaseMs, now())
        })
      : await modelRunner({ agent, task: started });
    if (leaseLost || !confirmLeaseOwnership(store, task.id, workerId, leaseMs, now())) {
      leaseLost = true;
      return [{ taskId: task.id, status: 'lease_lost' }];
    }
    const completedAt = new Date(now()).toISOString();
    const normalizedResult = {
      content: result.content,
      model: result.model,
      provider: result.provider
    };
    let completion;
    if (store.completeTaskWithLease) {
      completion = store.completeTaskWithLease(task.id, workerId, normalizedResult, completedAt);
    } else {
      const latestTask = store.tasks.get(task.id) ?? started;
      const completed = {
        ...transitionTask(latestTask, 'completed', agent.id, completedAt),
        result: { ...normalizedResult, completedAt }
      };
      delete completed.nextAttemptAt;
      delete completed.failure;
      store.tasks.set(completed.id, completed);
      completion = { status: 'completed', task: completed };
    }
    if (completion.status === 'lease_lost') {
      leaseLost = true;
      return [{ taskId: task.id, status: 'lease_lost' }];
    }
    if (completion.status === 'cancel_requested') {
      const error = new Error('orchestration cancellation requested before completion');
      error.code = 'orchestration_cancelled';
      error.cancelled = true;
      throw error;
    }
    let completed = completion.task;
    if (completed.kind === 'orchestration' &&
        !(completed.events ?? []).some((event) => event.type === 'orchestration.completed')) {
      completed = {
        ...completed,
        events: appendOrchestrationEvents(completed.events, [{ type: 'orchestration.completed', attempt: started.attemptCount, at: completedAt }])
      };
      store.tasks.set(completed.id, completed);
    }
    auditWorkerEvent(store, task.kind === 'orchestration' ? 'orchestration.completed' : 'task.completed', completed, { attemptCount: started.attemptCount });
    return [{ taskId: task.id, status: 'completed', attemptCount: started.attemptCount }];
  } catch (error) {
    if (leaseLost || (started && !confirmLeaseOwnership(store, task.id, workerId, leaseMs, now()))) {
      leaseLost = true;
      return [{ taskId: task.id, status: 'lease_lost' }];
    }
    if (started) {
      store.refresh?.('tasks');
      const activeTask = store.tasks.get(task.id) ?? started;
      const at = new Date(now()).toISOString();
      const code = safeErrorCode(error);
      const retryable = error?.retryable === true;
      if (error?.cancelled === true && task.kind === 'orchestration') {
        const cancelled = activeTask.status === 'cancelled'
          ? activeTask
          : {
              ...transitionTask(activeTask, 'cancelled', agent.id, at),
              cancelledAt: at
            };
        cancelled.steps = (cancelled.steps ?? []).map((step) =>
          step.status === 'running' ? { ...step, status: 'cancelled', cancelledAt: at } : step
        );
        cancelled.cancelRequestedAt = activeTask.cancelRequestedAt ?? at;
        store.tasks.set(cancelled.id, cancelled);
        auditWorkerEvent(store, 'orchestration.cancelled', cancelled, { attemptCount: activeTask.attemptCount });
        return [{ taskId: task.id, status: 'cancelled' }];
      }
      if (retryable && activeTask.attemptCount < activeTask.maxAttempts) {
        const delayMs = Math.min(retryBaseMs * (2 ** Math.max(0, activeTask.attemptCount - 1)), retryMaxMs);
        const nextAttemptAt = new Date(now() + delayMs).toISOString();
        const scheduled = {
          ...activeTask,
          status: 'assigned',
          updatedAt: at,
          nextAttemptAt,
          lastErrorCode: code,
          failure: { code, at },
          events: task.kind === 'orchestration'
            ? appendOrchestrationEvents(activeTask.events, [{
              type: 'orchestration.retry_scheduled',
              attempt: activeTask.attemptCount,
              maxAttempts: activeTask.maxAttempts,
              nextAttemptAt,
              errorCode: code,
              at
            }])
            : [...(activeTask.events ?? []), {
              type: 'task.retry_scheduled',
              attempt: activeTask.attemptCount,
              maxAttempts: activeTask.maxAttempts,
              nextAttemptAt,
              errorCode: code,
              at
            }]
        };
        store.tasks.set(scheduled.id, scheduled);
        auditWorkerEvent(store, task.kind === 'orchestration' ? 'orchestration.retry_scheduled' : 'task.retry_scheduled', scheduled, {
          attemptCount: activeTask.attemptCount,
          maxAttempts: activeTask.maxAttempts,
          nextAttemptAt,
          errorCode: code
        });
        return [{ taskId: task.id, status: 'retry_scheduled', attemptCount: activeTask.attemptCount, nextAttemptAt }];
      }

      const failed = {
        ...transitionTask(activeTask, 'failed', agent.id),
        lastErrorCode: code,
        failure: { code, at },
        deadLettered: retryable && activeTask.attemptCount >= activeTask.maxAttempts
      };
      if (failed.kind === 'orchestration') {
        failed.events = appendOrchestrationEvents(failed.events, [{
          type: failed.deadLettered ? 'orchestration.dead_lettered' : 'orchestration.failed',
          attempt: activeTask.attemptCount,
          maxAttempts: activeTask.maxAttempts,
          errorCode: code,
          at
        }]);
      } else if (failed.deadLettered) {
        failed.events = [...failed.events, { type: 'task.dead_lettered', attempt: activeTask.attemptCount, errorCode: code, at }];
      }
      store.tasks.set(failed.id, failed);
      auditWorkerEvent(store, failed.deadLettered ? 'task.dead_lettered' : (task.kind === 'orchestration' ? 'orchestration.failed' : 'task.failed'), failed, {
        attemptCount: activeTask.attemptCount,
        maxAttempts: activeTask.maxAttempts,
        errorCode: code,
        retryable
      });
      return [{ taskId: task.id, status: failed.deadLettered ? 'dead_lettered' : 'failed', reason: code, attemptCount: activeTask.attemptCount }];
    }
    return [{ taskId: task.id, status: 'failed', reason: safeErrorCode(error) }];
  } finally {
    if (heartbeat !== null) cancelInterval(heartbeat);
    store.releaseTaskLease?.(task.id, workerId);
  }
}

const isDirectRun = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isDirectRun) {
  if (!process.env.BROKER_AUTH_SECRET || process.env.BROKER_AUTH_SECRET.length < 32) {
    throw new Error('Set BROKER_AUTH_SECRET to a random secret of at least 32 characters before starting the worker.');
  }
  const store = createStore({ dbPath: process.env.BROKER_DB_PATH ?? './data/broker.sqlite' });
  const intervalMs = Math.max(2000, Number(process.env.BROKER_WORKER_INTERVAL_MS ?? 5000));
  const heartbeatIntervalMs = Math.max(1000, Number(process.env.BROKER_WORKER_HEARTBEAT_INTERVAL_MS ?? 10000));
  const workerId = process.env.BROKER_WORKER_ID ?? randomUUID();
  store.startWorker?.(workerId);
  const heartbeatTimer = setInterval(() => {
    try {
      store.heartbeatWorker?.(workerId);
    } catch (error) {
      process.stderr.write('BROKER worker heartbeat failed: ' + (error?.message ?? 'unknown error') + '\\n');
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdout.write('BROKER worker ' + workerId + ' polling every ' + intervalMs + 'ms (SQLite: ' + store.databasePath + ')\n');
  try {
    while (!stopping) {
      store.refresh('tasks');
      const outcomes = await runAssignedTasks(store, createConfiguredTaskRunner(), workerId);
      for (const outcome of outcomes) process.stdout.write(JSON.stringify(outcome) + '\n');
      if (!outcomes.length) await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  } finally {
    clearInterval(heartbeatTimer);
    store.stopWorker?.(workerId);
    store.close();
  }
}
