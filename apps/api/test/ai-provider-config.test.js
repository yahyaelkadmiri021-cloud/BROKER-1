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
