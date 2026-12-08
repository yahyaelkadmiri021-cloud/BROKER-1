import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelClient } from '../src/model-client.js';

test('calls an OpenAI-compatible chat completion endpoint', async () => {
  let request;
  const client = createModelClient({
    apiKey: 'test-key',
    baseUrl: 'https://llm.example.test/v1',
    model: 'test-model',
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return { ok: true, json: async () => ({ model: 'test-model', choices: [{ message: { content: 'Task completed.' } }] }) };
    }
  });
  const result = await client({ agent: { name: 'Engineer', capabilities: ['engineering'] }, task: { title: 'Test', description: 'Run a test', requiredCapability: 'engineering' } });
  assert.equal(result.content, 'Task completed.');
  assert.equal(request.url, 'https://llm.example.test/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer test-key');
  assert.equal(JSON.parse(request.options.body).model, 'test-model');
});
test('fails clearly when model credentials are missing', async () => {
  const client = createModelClient({ apiKey: '', model: 'test-model' });
  await assert.rejects(() => client({ agent: {}, task: {} }), /BROKER_LLM_API_KEY/);
});
