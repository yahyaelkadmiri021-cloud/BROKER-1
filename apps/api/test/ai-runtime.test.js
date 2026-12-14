import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfiguredAiRouter, createRouterModelRunner } from '../src/ai-runtime.js';

test('configured runtime defaults to zero-cost mock without making external calls', async () => {
  let calls = 0;
  const router = createConfiguredAiRouter({
    env: {},
    fetchImpl: async () => { calls += 1; throw new Error('must not call network'); }
  });
  const result = await router.run({
    agent: { name: 'Planner' },
    task: { title: 'Plan' }
  });
  assert.equal(result.provider, 'mock');
  assert.equal(calls, 0);
  assert.equal(router.getStatus().maxCostUsd, 0);
  assert.equal(router.listProviders().find((item) => item.id === 'openai-compatible').enabled, false);
});

test('configured runtime enables model calls only with key, model, estimate, and positive budget', async () => {
  let request;
  const router = createConfiguredAiRouter({
    env: {
      BROKER_LLM_API_KEY: 'test-secret',
      BROKER_LLM_MODEL: 'test-model',
      BROKER_LLM_BASE_URL: 'https://models.example/v1',
      BROKER_LLM_ESTIMATED_COST_USD: '0.02',
      BROKER_AI_MAX_COST_USD: '0.10',
      BROKER_AI_DEFAULT_PROVIDER: 'openai-compatible'
    },
    fetchImpl: async (url, options) => {
      request = { url: String(url), options, body: JSON.parse(options.body) };
      return {
        ok: true,
        json: async () => ({
          model: 'test-model',
          choices: [{ message: { content: '  Completed safely  ' } }],
          usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }
        })
      };
    }
  });
  const result = await router.run({
    agent: { name: 'Researcher', ownerId: 'owner-1', capabilities: ['research'] },
    task: { title: 'Find suppliers', description: 'Compare verified suppliers' }
  });
  assert.equal(request.url, 'https://models.example/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer test-secret');
  assert.equal(request.body.model, 'test-model');
  assert.equal(result.content, 'Completed safely');
  assert.equal(result.provider, 'openai-compatible');
  assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 7, totalTokens: 18 });
  assert.equal(router.getStatus().spentCostUsd, 0.02);
  assert.equal(router.getStatus().remainingCostUsd, 0.08);
});

test('model provider stays disabled if no positive budget estimate is configured', async () => {
  let calls = 0;
  const router = createConfiguredAiRouter({
    env: {
      BROKER_LLM_API_KEY: 'test-secret',
      BROKER_LLM_MODEL: 'test-model',
      BROKER_AI_MAX_COST_USD: '5',
      BROKER_AI_DEFAULT_PROVIDER: 'mock'
    },
    fetchImpl: async () => { calls += 1; throw new Error('must not call network'); }
  });
  await assert.rejects(
    router.run({ providerId: 'openai-compatible', agent: {}, task: {} }),
    (error) => error.code === 'provider_disabled'
  );
  assert.equal(calls, 0);
});

test('router-backed worker adapter preserves owner and task context', async () => {
  let captured;
  const adapter = createRouterModelRunner({
    run: async (request) => {
      captured = request;
      return { content: 'ok', model: 'mock', provider: 'mock' };
    }
  });
  await adapter({
    agent: { id: 'agent-1', name: 'Researcher', ownerId: 'owner-7', capabilities: ['research'] },
    task: { id: 'task-1', kind: 'normal', title: 'Research', description: 'Details', requiredCapability: 'research' }
  });
  assert.equal(captured.agent.ownerId, 'owner-7');
  assert.equal(captured.task.id, 'task-1');
  assert.equal(captured.task.description, 'Details');
});


test('configured runtime exposes Grok and GLM only when credentials, model, cost estimate, and budget are present', async () => {
  const requests = [];
  const router = createConfiguredAiRouter({
    env: {
      BROKER_AI_MAX_COST_USD: '0.20',
      XAI_API_KEY: 'xai-test-key',
      XAI_MODEL: 'grok-test',
      XAI_ESTIMATED_COST_USD: '0.02',
      ZAI_API_KEY: 'zai-test-key',
      ZAI_MODEL: 'glm-test',
      ZAI_ESTIMATED_COST_USD: '0.03'
    },
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), authorization: options.headers.authorization });
      return {
        ok: true,
        json: async () => ({
          model: 'provider-test',
          choices: [{ message: { content: 'provider response' } }],
          usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 }
        })
      };
    }
  });

  const providers = router.listProviders();
  assert.equal(providers.find((item) => item.id === 'xai').enabled, true);
  assert.equal(providers.find((item) => item.id === 'zai').enabled, true);

  await router.run({ providerId: 'xai', agent: { name: 'Grok' }, task: { title: 'Grok check' } });
  await router.run({ providerId: 'zai', agent: { name: 'GLM' }, task: { title: 'GLM check' } });

  assert.deepEqual(requests, [
    { url: 'https://api.x.ai/v1/chat/completions', authorization: 'Bearer xai-test-key' },
    { url: 'https://api.z.ai/api/paas/v4/chat/completions', authorization: 'Bearer zai-test-key' }
  ]);
});

test('Grok and GLM remain disabled when cost controls are incomplete', () => {
  const router = createConfiguredAiRouter({
    env: {
      XAI_API_KEY: 'xai-test-key',
      XAI_MODEL: 'grok-test',
      XAI_ESTIMATED_COST_USD: '0.02',
      ZAI_API_KEY: 'zai-test-key',
      ZAI_MODEL: 'glm-test',
      ZAI_ESTIMATED_COST_USD: '0.03'
    }
  });
  const providers = router.listProviders();
  assert.equal(providers.find((item) => item.id === 'xai').enabled, false);
  assert.equal(providers.find((item) => item.id === 'zai').enabled, false);
});
