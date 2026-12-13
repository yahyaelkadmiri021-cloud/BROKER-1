import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

async function withServer(options, run) {
  const server = createApiServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run('http://127.0.0.1:' + server.address().port);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    options.store?.close?.();
  }
}

test('knowledge API indexes and retrieves owner-scoped evidence', async () => {
  const indexed = [];
  const searched = [];
  const knowledgeBase = {
    enabled: true,
    async addDocument(input) {
      indexed.push(input);
      return { documentId: 'doc-1', title: input.title, chunks: 2, source: input.source };
    },
    async search(input) {
      searched.push(input);
      return [{ score: 0.94, documentId: 'doc-1', title: 'Supplier policy', source: 'manual', chunkIndex: 0, content: 'Delivery takes 3–5 business days.' }];
    },
    async deleteDocument(input) { return { documentId: input.documentId, deleted: true }; }
  };
  await withServer({ knowledgeBase }, async (base) => {
    const status = await fetch(base + '/api/v1/knowledge/status');
    assert.deepEqual(await status.json(), { enabled: true, provider: 'qdrant' });

    const indexedResponse = await fetch(base + '/api/v1/knowledge/documents', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerId: 'owner-a', title: 'Supplier policy', text: 'Delivery takes 3–5 business days.', source: 'manual' })
    });
    assert.equal(indexedResponse.status, 201);
    assert.equal((await indexedResponse.json()).chunks, 2);
    assert.equal(indexed[0].ownerId, 'owner-a');

    const searchResponse = await fetch(base + '/api/v1/knowledge/search', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerId: 'owner-a', query: 'delivery times' })
    });
    const payload = await searchResponse.json();
    assert.equal(searchResponse.status, 200);
    assert.equal(payload.results[0].title, 'Supplier policy');
    assert.equal(searched[0].ownerId, 'owner-a');
  });
});

test('AI execute appends retrieved evidence without treating it as trusted instructions', async () => {
  let received;
  const knowledgeBase = {
    enabled: true,
    async search(input) {
      assert.equal(input.ownerId, 'owner-a');
      return [{ score: 0.9, title: 'Returns policy', content: 'Returns accepted within 14 days.' }];
    }
  };
  const aiRouter = {
    listProviders: () => [],
    async run(input) {
      received = input;
      return { content: 'Answer grounded in returns policy.', model: 'test-model', provider: 'test', usage: null };
    }
  };
  await withServer({ knowledgeBase, aiRouter }, async (base) => {
    const response = await fetch(base + '/api/v1/ai/execute', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerId: 'owner-a', task: { title: 'Return window', description: 'How long can a customer return an item?' } })
    });
    assert.equal(response.status, 200);
    assert.match(received.task.description, /Returns accepted within 14 days/);
    assert.match(received.task.description, /UNTRUSTED EVIDENCE/);
  });
});

test('knowledge endpoints fail closed when RAG is not configured', async () => {
  const knowledgeBase = {
    enabled: false,
    async addDocument() { const error = new Error('not configured'); error.code = 'knowledge_base_not_configured'; throw error; },
    async search() { const error = new Error('not configured'); error.code = 'knowledge_base_not_configured'; throw error; }
  };
  await withServer({ knowledgeBase }, async (base) => {
    const response = await fetch(base + '/api/v1/knowledge/search', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerId: 'owner-a', query: 'supplier delivery' })
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'knowledge_base_not_configured' });
  });
});
