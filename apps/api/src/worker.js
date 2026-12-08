import { randomUUID } from 'node:crypto';
import { createStore } from './store.js';
import { transitionTask } from '../../../packages/core/src/index.js';
import { runTaskWithModel } from './model-client.js';

export async function runAssignedTasks(store, modelRunner = runTaskWithModel, workerId = randomUUID()) {
  store.refresh?.('agents');
  const leaseMs = Number(process.env.BROKER_WORKER_LEASE_MS ?? 600000);
  const task = store.claimNextTask
    ? store.claimNextTask(workerId, leaseMs)
    : [...store.tasks.values()].find((item) => item.status === 'assigned' && item.assignedTo);
  if (!task) return [];
  const agent = store.agents.get(task.assignedTo);
  if (!agent || agent.status !== 'active') {
    store.releaseTaskLease?.(task.id, workerId);
    return [{ taskId: task.id, status: 'skipped', reason: 'assigned_agent_unavailable' }];
  }
  let started;
  let leaseLost = false;
  const heartbeat = store.renewTaskLease
    ? setInterval(() => {
        try { if (!store.renewTaskLease(task.id, workerId, leaseMs)) leaseLost = true; }
        catch { leaseLost = true; }
      }, Math.max(10, Math.floor(leaseMs / 3)))
    : null;
  heartbeat?.unref?.();
  try {
    started = transitionTask(task, 'in_progress', agent.id);
    store.tasks.set(started.id, started);
    const result = await modelRunner({ agent, task: started });
    if (leaseLost) return [{ taskId: task.id, status: 'lease_lost' }];
    const completed = {
      ...transitionTask(started, 'completed', agent.id),
      result: { content: result.content, model: result.model, provider: result.provider, completedAt: new Date().toISOString() }
    };
    store.tasks.set(completed.id, completed);
    return [{ taskId: task.id, status: 'completed' }];
  } catch (error) {
    if (leaseLost) return [{ taskId: task.id, status: 'lease_lost' }];
    if (started) {
      const failed = {
        ...transitionTask(started, 'failed', agent.id),
        failure: { code: 'model_execution_failed', at: new Date().toISOString() }
      };
      store.tasks.set(failed.id, failed);
    }
    return [{ taskId: task.id, status: 'failed', reason: error?.message ?? 'unknown_error' }];
  } finally {
    if (heartbeat) clearInterval(heartbeat);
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
  const workerId = process.env.BROKER_WORKER_ID ?? randomUUID();
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdout.write('BROKER worker ' + workerId + ' polling every ' + intervalMs + 'ms (SQLite: ' + store.databasePath + ')\n');
  try {
    while (!stopping) {
      store.refresh('tasks');
      const outcomes = await runAssignedTasks(store, runTaskWithModel, workerId);
      for (const outcome of outcomes) process.stdout.write(JSON.stringify(outcome) + '\n');
      if (!outcomes.length) await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  } finally {
    store.close();
  }
}
