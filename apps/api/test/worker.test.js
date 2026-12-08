import test from 'node:test';
import assert from 'node:assert/strict';
import { runAssignedTasks } from '../src/worker.js';

test('worker executes assigned tasks and persists completed results', async () => {
  const agent = { id: 'agent-1', status: 'active', capabilities: ['research'] };
  const task = { id: 'task-1', assignedTo: agent.id, status: 'assigned', events: [], title: 'Find providers' };
  const store = { agents: new Map([[agent.id, agent]]), tasks: new Map([[task.id, task]]) };
  const outcomes = await runAssignedTasks(store, async ({ task: input }) => ({
    content: `Finished: ${input.title}`, model: 'test-model', provider: 'test'
  }));
  assert.deepEqual(outcomes, [{ taskId: 'task-1', status: 'completed' }]);
  assert.equal(store.tasks.get(task.id).status, 'completed');
  assert.equal(store.tasks.get(task.id).result.content, 'Finished: Find providers');
});

test('worker records a failed task when the model provider errors', async () => {
  const agent = { id: 'agent-1', status: 'active', capabilities: ['research'] };
  const task = { id: 'task-2', assignedTo: agent.id, status: 'assigned', events: [] };
  const store = { agents: new Map([[agent.id, agent]]), tasks: new Map([[task.id, task]]) };
  const outcomes = await runAssignedTasks(store, async () => { throw new Error('provider offline'); });
  assert.equal(outcomes[0].status, 'failed');
  assert.equal(store.tasks.get(task.id).status, 'failed');
});
