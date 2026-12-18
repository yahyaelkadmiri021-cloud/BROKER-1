import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfiguredAiRouter, createConfiguredTaskRunner } from '../src/ai-provider-config.js';

test('Gemini stays disabled and mock remains default without explicit key/model/budget', async () => {
  const router = createConfiguredAiRouter({ env: {} });
  assert.equal(router.defaultProvider, 'mock');
  assert.equal(router.budgetUsd, 0);
  assert.deepEqual(router.listProviders().map((item) => [item.id, item.enabled]), [
    ['mock', true],
    ['gemini', false]
  ]);
  await assert.rejects(router.run({ providerId: 'gemini' }), (error) => error.code === 'provider_disabled');
});

test('Gemini activates only with key, model, positive estimate and positive internal budget', async () => {
  const calls = [];
  const env = {
    GEMINI_API_KEY: 'test-key',
    GEMINI_MODEL: 'gemini-test-model',
    GEMINI_ESTIMATED_COST_USD: '0.000001',
    GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    BROKER_AI_MAX_COST_USD: '0.001',
    BROKER_AI_DEFAULT_PROVIDER: 'gemini'
  };
  const router = createConfiguredAiRouter({
    env,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        async json() {
          return { model: 'gemini-test-model', choices: [{ message: { content: '  Gemini test result  ' } }] };
        }
      };
    }
  });

  assert.equal(router.defaultProvider, 'gemini');
  assert.equal(router.budgetUsd, 0.001);
  assert.equal(router.listProviders().find((item) => item.id === 'gemini').enabled, true);
  const result = await router.run({ agent: { name: 'Test agent', capabilities: ['review'] }, task: { title: 'test', description: 'hello' } });
  assert.equal(result.provider, 'gemini');
  assert.equal(result.content, 'Gemini test result');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-key');
  assert.equal(JSON.parse(calls[0].init.body).model, 'gemini-test-model');
});

test('Gemini does not activate when the internal budget is zero', () => {
  const router = createConfiguredAiRouter({
    env: {
      GEMINI_API_KEY: 'test-key',
      GEMINI_MODEL: 'gemini-test-model',
      GEMINI_ESTIMATED_COST_USD: '0.000001',
      BROKER_AI_MAX_COST_USD: '0'
    }
  });
  assert.equal(router.defaultProvider, 'mock');
  assert.equal(router.listProviders().find((item) => item.id === 'gemini').enabled, false);
});

test('background task runner preserves the existing model client unless Gemini is explicitly selected', async () => {
  const fallback = async () => ({ content: 'fallback' });
  const disabled = createConfiguredTaskRunner({ env: {}, fallbackRunner: fallback });
  assert.equal(disabled, fallback);

  const calls = [];
  const runner = createConfiguredTaskRunner({
    env: {
      GEMINI_API_KEY: 'test-key',
      GEMINI_MODEL: 'gemini-test-model',
      GEMINI_ESTIMATED_COST_USD: '0.000001',
      BROKER_AI_MAX_COST_USD: '0.001',
      BROKER_AI_DEFAULT_PROVIDER: 'gemini'
    },
    fallbackRunner: fallback,
    fetchImpl: async (url) => {
      calls.push(String(url));
      return { ok: true, async json() { return { choices: [{ message: { content: 'worker result' } }] }; } };
    }
  });
  const result = await runner({
    agent: { name: 'Worker', capabilities: ['engineering'] },
    task: { title: 'Run task', description: 'safe test' }
  });
  assert.equal(result.provider, 'gemini');
  assert.equal(result.content, 'worker result');
  assert.equal(calls.length, 1);
});


test('provider lifecycle reports configured, degraded, recovered, and disabled states without secrets', async () => {
  let shouldFail = true;
  const router = (await import('../src/multi-model-router.js')).createMultiModelRouter({
    providers: [
      {
        id: 'remote-test',
        displayName: 'Remote Test Provider',
        enabled: true,
        apiKey: 'never-expose-this-secret',
        estimatedCostUsd: 0.001,
        async generate() {
          if (shouldFail) {
            const error = new Error('sensitive provider response must not be exposed');
            error.code = 'provider_rate_limited';
            error.retryable = true;
            throw error;
          }
          return { content: 'recovered result', model: 'test-model' };
        }
      },
      {
        id: 'disabled-test',
        displayName: 'Disabled Test Provider',
        enabled: false,
        apiKey: 'another-secret',
        estimatedCostUsd: 0,
        async generate() { throw new Error('must not run'); }
      }
    ],
    defaultProvider: 'remote-test',
    maxCostUsd: 0.01
  });

  const initial = router.listProviders();
  assert.equal(initial.find((item) => item.id === 'remote-test').state, 'configured');
  assert.equal(initial.find((item) => item.id === 'disabled-test').state, 'disabled');
  assert.equal(JSON.stringify(initial).includes('never-expose-this-secret'), false);
  assert.equal(JSON.stringify(initial).includes('another-secret'), false);

  await assert.rejects(router.run(), (error) => error.code === 'provider_rate_limited');
  const degraded = router.listProviders().find((item) => item.id === 'remote-test');
  assert.equal(degraded.state, 'degraded');
  assert.equal(degraded.consecutiveFailures, 1);
  assert.equal(degraded.lastErrorCode, 'provider_rate_limited');
  assert.equal(degraded.lastFailureType, 'transient');
  assert.equal(JSON.stringify(degraded).includes('sensitive provider response'), false);

  shouldFail = false;
  const result = await router.run();
  assert.equal(result.content, 'recovered result');
  const recovered = router.listProviders().find((item) => item.id === 'remote-test');
  assert.equal(recovered.state, 'available');
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.lastErrorCode, null);
  assert.equal(recovered.lastFailureType, null);

  await assert.rejects(router.run({ providerId: 'disabled-test' }), (error) => error.code === 'provider_disabled');
  assert.equal(router.listProviders().find((item) => item.id === 'disabled-test').state, 'disabled');
});

test('provider lifecycle classifies permanent failures without exposing error messages', async () => {
  const router = (await import('../src/multi-model-router.js')).createMultiModelRouter({
    providers: [{
      id: 'permanent-test',
      enabled: true,
      estimatedCostUsd: 0,
      async generate() {
        const error = new Error('private response body containing credential');
        error.code = 'provider_http_401';
        error.retryable = false;
        throw error;
      }
    }],
    defaultProvider: 'permanent-test',
    maxCostUsd: 0
  });
  await assert.rejects(router.run(), (error) => error.code === 'provider_http_401');
  const status = router.listProviders()[0];
  assert.equal(status.state, 'degraded');
  assert.equal(status.lastFailureType, 'permanent');
  assert.equal(status.lastErrorCode, 'provider_http_401');
  assert.equal(JSON.stringify(status).includes('credential'), false);
});
