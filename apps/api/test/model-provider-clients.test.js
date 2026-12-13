import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnthropicModelClient, createGeminiModelClient } from '../src/model-provider-clients.js';
import { createConfiguredAiRouter } from '../src/ai-runtime.js';

test('Anthropic client sends native Messages API request and normalizes text and usage', async () => {
  let captured;
  const client = createAnthropicModelClient({
    apiKey: 'test-anthropic-key',
    model: 'claude-test',
    baseUrl: 'https://anthropic.example/v1',
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({
        model: 'claude-test',
        content: [{ type: 'text', text: 'Claude result' }],
        usage: { input_tokens: 13, output_tokens: 8 }
      }) };
    }
  });
  const output = await client({ agent: { name: 'Reviewer' }, task: { title: 'Review', description: 'Check API' } });
  assert.equal(captured.url, 'https://anthropic.example/v1/messages');
  assert.equal(captured.options.headers['x-api-key'], 'test-anthropic-key');
  assert.equal(captured.options.headers['anthropic-version'], '2023-06-01');
  assert.equal(captured.body.model, 'claude-test');
  assert.equal(captured.body.max_tokens, 2048);
  assert.equal(output.content, 'Claude result');
  assert.equal(output.provider, 'anthropic');
  assert.deepEqual(output.usage, { inputTokens: 13, outputTokens: 8, totalTokens: 21 });
});

test('Gemini client sends native generateContent request and normalizes usage', async () => {
  let captured;
  const client = createGeminiModelClient({
    apiKey: 'test-gemini-key',
    model: 'gemini-test',
    baseUrl: 'https://gemini.example/v1beta',
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => ({
        candidates: [{ content: { parts: [{ text: 'Gemini result' }] } }],
        usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 9, totalTokenCount: 26 }
      }) };
    }
  });
  const output = await client({ agent: { name: 'Planner' }, task: { title: 'Plan', description: 'Create plan' } });
  assert.equal(captured.url, 'https://gemini.example/v1beta/models/gemini-test:generateContent');
  assert.equal(captured.options.headers['x-goog-api-key'], 'test-gemini-key');
  assert.equal(captured.body.systemInstruction.parts[0].text.length > 0, true);
  assert.equal(output.content, 'Gemini result');
  assert.equal(output.provider, 'gemini');
  assert.deepEqual(output.usage, { inputTokens: 17, outputTokens: 9, totalTokens: 26 });
});

test('Claude and Gemini remain disabled unless key, model, estimate, and global budget exist', () => {
  const router = createConfiguredAiRouter({ env: {} });
  const providers = router.listProviders();
  assert.equal(providers.find((provider) => provider.id === 'anthropic').enabled, false);
  assert.equal(providers.find((provider) => provider.id === 'gemini').enabled, false);
});

test('native provider errors classify rate limits as retryable', async () => {
  const client = createAnthropicModelClient({
    apiKey: 'test-key',
    model: 'claude-test',
    fetchImpl: async () => ({ ok: false, status: 429 })
  });
  await assert.rejects(
    client({ agent: {}, task: {} }),
    (error) => error.code === 'provider_rate_limited' && error.retryable === true
  );
});
