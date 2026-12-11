import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOpenAIProvider, createClaudeProvider, createGeminiProvider, createGrokProvider,
  createMetaMuseModelApiProvider, createVercelAiGatewayProvider, createConfiguredMultiModelRouter
} from '../src/providers.js';

function fakeFetch(payload, status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(payload); } };
  };
  return { fetchImpl, calls };
}

const cases = [
  ['OpenAI', createOpenAIProvider, { choices: [{ message: { content: 'OpenAI result' } }] }, 'https://api.openai.com/v1/chat/completions', 'openai'],
  ['Claude', createClaudeProvider, { content: [{ type: 'text', text: 'Claude result' }] }, 'https://api.anthropic.com/v1/messages', 'claude'],
  ['Gemini', createGeminiProvider, { candidates: [{ content: { parts: [{ text: 'Gemini result' }] } }] }, 'https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent', 'gemini'],
  ['Grok', createGrokProvider, { choices: [{ message: { content: 'Grok result' } }] }, 'https://api.x.ai/v1/chat/completions', 'grok']
];

for (const [label, factory, payload, endpoint, id] of cases) {
  test(label + ' adapter sends an authenticated request and normalizes text', async () => {
    const fake = fakeFetch(payload);
    const provider = factory({
      apiKey: 'test-secret', model: 'test-model', enabled: true,
      estimatedCostUsd: 0.001, fetchImpl: fake.fetchImpl
    });
    const result = await provider.generate({ agent: { name: 'Reviewer' }, task: { title: 'Review', description: 'Check this' } });
    assert.equal(provider.id, id);
    assert.equal(result.content, payload.choices?.[0]?.message?.content ?? payload.content?.[0]?.text ?? payload.candidates?.[0]?.content?.parts?.[0]?.text);
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].url, endpoint);
    assert.match(JSON.stringify(fake.calls[0].init.headers), /test-secret/);
  });
}

test('providers stay disabled without explicit paid opt-in, credentials, model, and known estimate', () => {
  const router = createConfiguredMultiModelRouter({
    env: {
      BROKER_AI_ALLOW_PAID: 'false',
      BROKER_OPENAI_API_KEY: 'present',
      BROKER_OPENAI_MODEL: 'model',
      BROKER_OPENAI_ESTIMATED_COST_USD: '0.001'
    },
    fetchImpl: async () => { throw new Error('must not call network'); }
  });
  const providers = router.listProviders();
  for (const id of ['openai', 'claude', 'gemini', 'grok', 'muse']) {
    assert.equal(providers.find((item) => item.id === id).enabled, false);
  }
  assert.equal(providers.find((item) => item.id === 'mock').enabled, true);
});

test('unknown cost cannot be used even when paid providers are opted in', async () => {
  const router = createConfiguredMultiModelRouter({
    env: {
      BROKER_AI_ALLOW_PAID: 'true',
      BROKER_AI_DEFAULT_PROVIDER: 'openai',
      BROKER_AI_MAX_COST_USD_PER_RUN: '1',
      BROKER_OPENAI_API_KEY: 'test-secret',
      BROKER_OPENAI_MODEL: 'test-model'
    },
    fetchImpl: async () => { throw new Error('must not call network'); }
  });
  await assert.rejects(router.run({}), (error) => error.code === 'provider_disabled');
});

test('configured providers require positive budget before any provider request', async () => {
  const fake = fakeFetch({ choices: [{ message: { content: 'should not happen' } }] });
  const router = createConfiguredMultiModelRouter({
    env: {
      BROKER_AI_ALLOW_PAID: 'true',
      BROKER_AI_DEFAULT_PROVIDER: 'openai',
      BROKER_AI_MAX_COST_USD_PER_RUN: '0',
      BROKER_OPENAI_API_KEY: 'test-secret',
      BROKER_OPENAI_MODEL: 'test-model',
      BROKER_OPENAI_ESTIMATED_COST_USD: '0.01'
    },
    fetchImpl: fake.fetchImpl
  });
  await assert.rejects(router.run({}), (error) => error.code === 'provider_budget_exceeded');
  assert.equal(fake.calls.length, 0);
});

test('Meta Muse Model API uses the official Responses endpoint and normalizes output_text', async () => {
  const fake = fakeFetch({ output_text: 'Meta Muse result' });
  const provider = createMetaMuseModelApiProvider({
    apiKey: 'meta-test-secret', model: 'muse-spark-1.3', enabled: true,
    estimatedCostUsd: 0.001, fetchImpl: fake.fetchImpl
  });
  const result = await provider.generate({ agent: { name: 'Planner' }, task: { title: 'Plan', description: 'Test' } });
  assert.equal(provider.id, 'meta-muse-model-api');
  assert.equal(result.content, 'Meta Muse result');
  assert.equal(fake.calls[0].url, 'https://api.meta.ai/v1/responses');
  assert.equal(fake.calls[0].init.headers.authorization, 'Bearer meta-test-secret');
  assert.equal(JSON.parse(fake.calls[0].init.body).model, 'muse-spark-1.3');
});

test('Meta Muse Model API is not activated without explicit cost and paid opt-in', () => {
  const provider = createMetaMuseModelApiProvider({
    env: { BROKER_META_MODEL_API_KEY: 'key', BROKER_META_MUSE_MODEL: 'muse-spark-1.3', BROKER_AI_ALLOW_PAID: 'false' }
  });
  assert.equal(provider.enabled, false);
});

test('paid provider cannot be enabled with a zero-dollar estimate', () => {
  const provider = createOpenAIProvider({
    apiKey: 'test-secret', model: 'test-model', enabled: true, estimatedCostUsd: 0
  });
  assert.equal(provider.enabled, false);
});

test('Vercel AI Gateway adapter routes an OpenAI-compatible request through the official gateway endpoint', async () => {
  const fake = fakeFetch({ model: 'anthropic/claude-sonnet', choices: [{ message: { content: 'Gateway result' } }] });
  const provider = createVercelAiGatewayProvider({
    apiKey: 'vercel-test-secret', model: 'anthropic/claude-sonnet', enabled: true,
    estimatedCostUsd: 0.001, fetchImpl: fake.fetchImpl
  });
  const result = await provider.generate({ agent: { name: 'Router' }, task: { title: 'Route', description: 'Gateway test' } });
  assert.equal(provider.id, 'vercel-ai-gateway');
  assert.equal(result.content, 'Gateway result');
  assert.equal(fake.calls[0].url, 'https://ai-gateway.vercel.sh/v1/chat/completions');
  assert.equal(fake.calls[0].init.headers.authorization, 'Bearer vercel-test-secret');
  assert.equal(JSON.parse(fake.calls[0].init.body).model, 'anthropic/claude-sonnet');
});

test('Vercel AI Gateway remains disabled without explicit opt-in and positive budget configuration', () => {
  const provider = createVercelAiGatewayProvider({
    env: { AI_GATEWAY_API_KEY: 'key', BROKER_VERCEL_AI_GATEWAY_MODEL: 'openai/gpt-6', BROKER_VERCEL_AI_GATEWAY_ESTIMATED_COST_USD: '0.01', BROKER_AI_ALLOW_PAID: 'false' }
  });
  assert.equal(provider.enabled, false);
});
