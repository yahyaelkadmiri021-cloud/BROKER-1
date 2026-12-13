import { randomUUID } from 'node:crypto';

const DEFAULT_CHUNK_SIZE = 1200;
const DEFAULT_OVERLAP = 160;

function safeCollectionName(value) {
  return /^[a-zA-Z0-9_-]{1,100}$/.test(value);
}

export function chunkText(text, { chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_OVERLAP } = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new TypeError('document text is required');
  if (!Number.isInteger(chunkSize) || chunkSize < 200 || chunkSize > 8000) throw new TypeError('chunkSize must be between 200 and 8000');
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) throw new TypeError('overlap must be smaller than chunkSize');
  const normalized = text.replace(/\r\n?/g, '\n').replace(/[\t ]+/g, ' ').trim();
  const chunks = [];
  let start = 0;
  while (start < normalized.length) {
    let end = Math.min(start + chunkSize, normalized.length);
    if (end < normalized.length) {
      const boundary = Math.max(normalized.lastIndexOf('\n', end), normalized.lastIndexOf('. ', end), normalized.lastIndexOf(' ', end));
      if (boundary > start + Math.floor(chunkSize * 0.6)) end = boundary + 1;
    }
    const content = normalized.slice(start, end).trim();
    if (content) chunks.push(content);
    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

export function createKnowledgeBase({
  qdrantUrl = process.env.BROKER_QDRANT_URL,
  collection = process.env.BROKER_QDRANT_COLLECTION || 'broker_knowledge',
  embeddingBaseUrl = process.env.BROKER_EMBEDDING_BASE_URL,
  embeddingModel = process.env.BROKER_EMBEDDING_MODEL,
  embeddingApiKey = process.env.BROKER_EMBEDDING_API_KEY || '',
  fetchImpl = fetch,
  chunkSize = Number(process.env.BROKER_RAG_CHUNK_SIZE || DEFAULT_CHUNK_SIZE),
  overlap = Number(process.env.BROKER_RAG_CHUNK_OVERLAP || DEFAULT_OVERLAP)
} = {}) {
  const enabled = Boolean(qdrantUrl && embeddingBaseUrl && embeddingModel && safeCollectionName(collection));
  let vectorSize = null;
  let collectionReady = false;

  async function request(url, options = {}) {
    const response = await fetchImpl(url, {
      ...options,
      headers: {
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(embeddingApiKey && url.startsWith(embeddingBaseUrl || '\u0000') ? { authorization: 'Bearer ' + embeddingApiKey } : {}),
        ...(options.headers || {})
      },
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) {
      const error = new Error('Knowledge provider returned HTTP ' + response.status);
      error.code = response.status === 429 ? 'knowledge_provider_rate_limited' : 'knowledge_provider_error';
      error.retryable = response.status === 429 || response.status >= 500;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }

  async function embed(texts) {
    const base = embeddingBaseUrl.endsWith('/') ? embeddingBaseUrl : embeddingBaseUrl + '/';
    const result = await request(new URL('embeddings', base).toString(), {
      method: 'POST',
      body: JSON.stringify({ model: embeddingModel, input: texts })
    });
    const vectors = result?.data?.sort((a, b) => a.index - b.index).map((item) => item.embedding);
    if (!Array.isArray(vectors) || vectors.length !== texts.length || vectors.some((v) => !Array.isArray(v) || !v.length || v.some((n) => !Number.isFinite(n)))) {
      const error = new Error('Embedding provider returned invalid vectors');
      error.code = 'invalid_embedding_response';
      throw error;
    }
    if (vectorSize !== null && vectors.some((v) => v.length !== vectorSize)) {
      const error = new Error('Embedding dimensions changed; use a new Qdrant collection');
      error.code = 'embedding_dimension_mismatch';
      throw error;
    }
    vectorSize = vectors[0].length;
    return vectors;
  }

  async function ensureCollection(size) {
    if (collectionReady) return;
    const base = qdrantUrl.endsWith('/') ? qdrantUrl : qdrantUrl + '/';
    let existing = false;
    try {
      await request(new URL('collections/' + encodeURIComponent(collection), base).toString());
      existing = true;
    } catch (error) {
      if (error.code !== 'knowledge_provider_error') throw error;
    }
    if (!existing) {
      await request(new URL('collections/' + encodeURIComponent(collection), base).toString(), {
        method: 'PUT',
        body: JSON.stringify({ vectors: { size, distance: 'Cosine' } })
      });
    } else {
      const info = await request(new URL('collections/' + encodeURIComponent(collection), base).toString());
      const existingSize = info?.result?.config?.params?.vectors?.size;
      if (typeof existingSize === 'number' && existingSize !== size) {
        const error = new Error('Qdrant collection dimensions do not match the embedding model');
        error.code = 'embedding_dimension_mismatch';
        throw error;
      }
    }
    collectionReady = true;
  }

  function assertEnabled() {
    if (!enabled) {
      const error = new Error('RAG requires BROKER_QDRANT_URL, BROKER_EMBEDDING_BASE_URL and BROKER_EMBEDDING_MODEL');
      error.code = 'knowledge_base_not_configured';
      throw error;
    }
  }

  return Object.freeze({
    enabled,
    async addDocument({ ownerId, title, text, source = 'manual' }) {
      assertEnabled();
      if (typeof ownerId !== 'string' || !ownerId.trim()) throw new TypeError('ownerId is required');
      if (typeof title !== 'string' || !title.trim() || title.length > 200) throw new TypeError('title must contain 1–200 characters');
      if (typeof text !== 'string' || !text.trim() || text.length > 100000) throw new TypeError('text must contain 1–100000 characters');
      const documentId = randomUUID();
      const chunks = chunkText(text, { chunkSize, overlap });
      const vectors = await embed(chunks);
      await ensureCollection(vectors[0].length);
      const points = chunks.map((content, index) => ({
        id: randomUUID(),
        vector: vectors[index],
        payload: { owner_id: ownerId, document_id: documentId, title: title.trim(), source: String(source).slice(0, 500), chunk_index: index, content }
      }));
      const base = qdrantUrl.endsWith('/') ? qdrantUrl : qdrantUrl + '/';
      await request(new URL('collections/' + encodeURIComponent(collection) + '/points?wait=true', base).toString(), {
        method: 'PUT',
        body: JSON.stringify({ points })
      });
      return { documentId, title: title.trim(), chunks: points.length, source };
    },
    async search({ ownerId, query, limit = 5 }) {
      assertEnabled();
      if (typeof ownerId !== 'string' || !ownerId.trim()) throw new TypeError('ownerId is required');
      if (typeof query !== 'string' || !query.trim() || query.length > 4000) throw new TypeError('query must contain 1–4000 characters');
      const safeLimit = Math.max(1, Math.min(Number.isInteger(limit) ? limit : 5, 10));
      const [vector] = await embed([query]);
      await ensureCollection(vector.length);
      const base = qdrantUrl.endsWith('/') ? qdrantUrl : qdrantUrl + '/';
      const result = await request(new URL('collections/' + encodeURIComponent(collection) + '/points/search', base).toString(), {
        method: 'POST',
        body: JSON.stringify({
          vector,
          limit: safeLimit,
          with_payload: true,
          filter: { must: [{ key: 'owner_id', match: { value: ownerId } }] }
        })
      });
      return (result?.result || []).map((item) => ({
        score: item.score,
        documentId: item.payload?.document_id,
        title: item.payload?.title,
        source: item.payload?.source,
        chunkIndex: item.payload?.chunk_index,
        content: item.payload?.content
      }));
    },
    async deleteDocument({ ownerId, documentId }) {
      assertEnabled();
      if (!ownerId || !documentId) throw new TypeError('ownerId and documentId are required');
      const base = qdrantUrl.endsWith('/') ? qdrantUrl : qdrantUrl + '/';
      await request(new URL('collections/' + encodeURIComponent(collection) + '/points/delete?wait=true', base).toString(), {
        method: 'POST',
        body: JSON.stringify({ filter: { must: [
          { key: 'owner_id', match: { value: ownerId } },
          { key: 'document_id', match: { value: documentId } }
        ] } })
      });
      return { documentId, deleted: true };
    }
  });
}
