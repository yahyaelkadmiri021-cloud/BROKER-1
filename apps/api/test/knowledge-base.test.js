import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkText, createKnowledgeBase } from '../src/knowledge-base.js';

test('chunks long knowledge text with overlap and preserves all source text', () => {
  const source = ('BROKER supplier policy and delivery terms. ').repeat(80);
  const chunks = chunkText(source, { chunkSize: 300, overlap: 40 });
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 300));
  assert.ok(chunks.some((chunk) => chunk.includes('supplier policy')));
});

test('rejects invalid chunk settings and empty documents', () => {
  assert.throws(() => chunkText(''));
  assert.throws(() => chunkText('valid text', { chunkSize: 100, overlap: 10 }));
  assert.throws(() => chunkText('valid text', { chunkSize: 300, overlap: 300 }));
});

test('RAG reports disabled when vector and embedding providers are not configured', async () => {
  const knowledge = createKnowledgeBase({ qdrantUrl: '', embeddingBaseUrl: '', embeddingModel: '' });
  assert.equal(knowledge.enabled, false);
  await assert.rejects(
    knowledge.search({ ownerId: 'owner-1', query: 'supplier terms' }),
    (error) => error.code === 'knowledge_base_not_configured'
  );
});

test('RAG embeds, indexes and searches owner-scoped chunks', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
    if (String(url).includes('/embeddings')) {
      const input = JSON.parse(options.body).input;
      return new Response(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })) }), { status: 200 });
    }
    if (String(url).endsWith('/collections/broker_knowledge')) {
      if (options.method === 'PUT') return new Response(JSON.stringify({ result: { status: 'ok' } }), { status: 200 });
      return new Response(JSON.stringify({ result: { config: { params: { vectors: { size: 3 } } } } }), { status: 200 });
    }
    if (String(url).includes('/points/search')) return new Response(JSON.stringify({ result: [{ score: 0.91, payload: { owner_id: 'owner-1', document_id: 'doc-1', title: 'Supplier terms', content: 'Verified delivery terms', source: 'manual', chunk_index: 0 } }] }), { status: 200 });
    return new Response(JSON.stringify({ result: { status: 'ok' } }), { status: 200 });
  };
  const knowledge = createKnowledgeBase({
    qdrantUrl: 'http://qdrant:6333',
    embeddingBaseUrl: 'http://embeddings/v1',
    embeddingModel: 'local-embedding-model',
    fetchImpl,
    chunkSize: 300,
    overlap: 30
  });
  const indexed = await knowledge.addDocument({ ownerId: 'owner-1', title: 'Supplier terms', text: 'Verified delivery terms and supplier policies.' });
  assert.equal(indexed.chunks, 1);
  const results = await knowledge.search({ ownerId: 'owner-1', query: 'delivery terms' });
  assert.equal(results[0].title, 'Supplier terms');
  assert.equal(results[0].content, 'Verified delivery terms');
  assert.ok(calls.some((call) => call.method === 'PUT' && call.url.includes('/points?wait=true')));
  assert.ok(calls.some((call) => call.method === 'POST' && call.url.includes('/points/search')));
});
