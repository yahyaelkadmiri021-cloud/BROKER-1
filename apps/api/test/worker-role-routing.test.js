import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { runAssignedTasks } from '../src/worker.js';

test('background worker forwards explicit role provider mapping to each orchestration role', async (t) => {
  const store = createStore();
  t.after(() => store.close?.());
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/orchestrations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownerId: 'role-map-owner', prompt: 'Verify worker-level role routing' })
  });
  assert.equal(response.status, 202);
  const queued = await response.json();
  const calls = [];
  const roleProviderMap = {
    ceo: 'openai',
    engineering: 'claude',
    'network-manager': 'mock',
    'independent-reviewer': 'gemini',
    synthesizer: 'grok'
  };
  const outcomes = await runAssignedTasks(store, async ({ agent, providerId }) => {
    calls.push({ role: agent.id, providerId });
    return { content: agent.name + ' test output', model: 'test-model', provider: providerId };
  }, 'role-map-worker', { taskId: queued.id, roleProviderMap });
  assert.equal(outcomes[0].status, 'completed');
  assert.deepEqual(calls, [
    { role: 'ceo', providerId: 'openai' },
    { role: 'engineering', providerId: 'claude' },
    { role: 'network-manager', providerId: 'mock' },
    { role: 'independent-reviewer', providerId: 'gemini' },
    { role: 'synthesizer', providerId: 'grok' }
  ]);
});
