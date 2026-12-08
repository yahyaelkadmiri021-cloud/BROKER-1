import { createStore } from './store.js';
import { transitionTask } from '../../../packages/core/src/index.js';
import { runTaskWithModel } from './model-client.js';

export async function runAssignedTasks(store, modelRunner = runTaskWithModel) {
  const outcomes = [];
  for (const task of store.tasks.values()) {
    if (task.status !== 'assigned' || !task.assignedTo) continue;
    const agent = store.agents.get(task.assignedTo);
    if (!agent || agent.status !== 'active') continue;
    const started = transitionTask(task, 'in_progress', agent.id);
    store.tasks.set(started.id, { ...started, workerStartedAt: new Date().toISOString() });
    try {
      const result = await modelRunner({ agent, task: started });
      const completed = {
        ...transitionTask(started, 'completed', agent.id),
        result: { content: result.content, model: result.model, provider: result.provider, completedAt: new Date().toISOString() }
      };
      store.tasks.set(completed.id, completed);
      outcomes.push({ taskId: task.id, status: 'completed' });
    } catch (error) {
      const failed = {
        ...transitionTask(started, 'failed', agent.id),
        failure: { code: 'model_execution_failed', at: new Date().toISOString() }
      };
      store.tasks.set(failed.id, failed);
      outcomes.push({ taskId: task.id, status: 'failed', reason: error?.message ?? 'unknown_error' });
    }
  }
  return outcomes;
}

const isDirectRun = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isDirectRun) {
  if (!process.env.BROKER_AUTH_SECRET || process.env.BROKER_AUTH_SECRET.length < 32) {
    throw new Error('Set BROKER_AUTH_SECRET to a random secret of at least 32 characters before starting the worker.');
  }
  const store = createStore({ dbPath: process.env.BROKER_DB_PATH ?? './data/broker.sqlite' });
  const intervalMs = Math.max(2_000, Number(process.env.BROKER_WORKER_INTERVAL_MS ?? 5_000));
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdout.write(`BROKER worker polling every ${intervalMs}ms (SQLite: ${store.databasePath})\\n`);
  try {
    while (!stopping) {
      const outcomes = await runAssignedTasks(store);
      for (const outcome of outcomes) process.stdout.write(JSON.stringify(outcome) + '\\n');
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  } finally {
    store.close();
  }
}
