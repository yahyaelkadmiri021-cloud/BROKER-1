import test from 'node:test';
import assert from 'node:assert/strict';
import { createTask, assignTask, transitionTask } from '../src/tasks.js';

const agent = { id: 'agent_1', status: 'active', capabilities: ['engineering'] };
const task = () => createTask({ id: 'task_1', title: 'Implement endpoint', description: 'Add a route', requiredCapability: 'engineering', createdBy: 'ceo_agent' });

test('assigns an open task to a capable active agent', () => {
  const assigned = assignTask(task(), agent);
  assert.equal(assigned.status, 'assigned');
  assert.equal(assigned.assignedTo, agent.id);
});
test('rejects agents without required capability', () => {
  assert.throws(() => assignTask(task(), { ...agent, capabilities: ['sales'] }), /lacks required capability/);
});
test('only assigned agent can move task through execution', () => {
  const assigned = assignTask(task(), agent);
  assert.throws(() => transitionTask(assigned, 'in_progress', 'other_agent'), /only the assigned agent/);
  const started = transitionTask(assigned, 'in_progress', agent.id);
  const done = transitionTask(started, 'completed', agent.id);
  assert.equal(done.status, 'completed');
});
