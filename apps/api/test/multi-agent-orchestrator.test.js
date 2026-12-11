import test from 'node:test';
import assert from 'node:assert/strict';
import { createZeroCostMultiModelRouter } from '../src/multi-model-router.js';
import { createMultiAgentOrchestrator } from '../src/multi-agent-orchestrator.js';

test('runs a complete five-role workflow using only the deterministic mock', async () => {
  const events = [];
  const orchestrator = createMultiAgentOrchestrator({
    router: createZeroCostMultiModelRouter(),
    audit: (event) => events.push(event),
    now: (() => { let n = 0; return () => '2026-12-11T00:00:0' + n++ + 'Z'; })()
  });
  const result = await orchestrator.run({
    runId: 'run_test_0001',
    ownerId: 'owner-1',
    goal: 'Design the BROKER agent connector'
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.providerMode, 'mock-only');
  assert.equal(result.steps.length, 5);
  assert.deepEqual(result.steps.map((step) => step.id), [
    'planner', 'researcher', 'architect', 'reviewer', 'synthesizer'
  ]);
  assert.ok(result.steps.every((step) => step.provider === 'mock'));
  assert.match(result.steps[0].content, /no external model was called/);
  assert.match(result.steps[3].content, /no external model was called/);
  assert.equal(result.approvalRequiredForExternalActions, true);
  assert.equal(events[0].event, 'ai.run.started');
  assert.equal(events.filter((event) => event.event === 'ai.run.step.completed').length, 5);
  assert.equal(events.at(-1).event, 'ai.run.completed');
});

test('passes prior role outputs to later steps as untrusted context', async () => {
  const requests = [];
  const router = {
    async run(request) {
      requests.push(request);
      return { provider: 'mock', model: 'test', content: 'output-' + requests.length, usage: null };
    }
  };
  const orchestrator = createMultiAgentOrchestrator({ router });
  await orchestrator.run({ runId: 'run_context_01', ownerId: 'owner-1', goal: 'Test context passing' });
  assert.match(requests[1].task.description, /output-1/);
  assert.match(requests[1].task.description, /untrusted context/);
  assert.match(requests[4].task.description, /output-4/);
});

test('stops on provider failure and records a failed run without pretending completion', async () => {
  const events = [];
  let calls = 0;
  const router = {
    async run() {
      calls += 1;
      const error = new Error('disabled');
      error.code = 'provider_disabled';
      throw error;
    }
  };
  const orchestrator = createMultiAgentOrchestrator({ router, audit: (event) => events.push(event) });
  await assert.rejects(
    orchestrator.run({ runId: 'run_failure_01', ownerId: 'owner-1', goal: 'Fail safely' }),
    (error) => error.code === 'provider_disabled'
  );
  assert.equal(calls, 1);
  assert.equal(events.at(-1).event, 'ai.run.failed');
  assert.equal(events.at(-1).completedStepCount, 0);
});

test('validates owner, run identifier, goal, and workflow bounds', async () => {
  const router = createZeroCostMultiModelRouter();
  const orchestrator = createMultiAgentOrchestrator({ router });
  await assert.rejects(orchestrator.run({ runId: 'run_valid_01', goal: 'missing owner' }), /ownerId/);
  await assert.rejects(orchestrator.run({ runId: 'x', ownerId: 'owner-1', goal: 'bad id' }), /runId/);
  await assert.rejects(orchestrator.run({ runId: 'run_valid_02', ownerId: 'owner-1', goal: ' ' }), /goal/);
  assert.throws(() => createMultiAgentOrchestrator({ router, workflow: [{ id: 'only', name: 'Only', capability: 'planning' }] }), /between 2 and 8/);
});
