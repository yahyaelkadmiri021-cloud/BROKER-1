# BROKER RAG knowledge service

BROKER-1 provides an owner-scoped retrieval-augmented generation (RAG) service backed by Qdrant and an OpenAI-compatible embeddings endpoint.

## Configuration

Set these server-side environment variables:

- `BROKER_QDRANT_URL`: Qdrant REST URL, for example `http://qdrant:6333`.
- `BROKER_QDRANT_COLLECTION`: collection name (default `broker_knowledge`).
- `BROKER_EMBEDDING_BASE_URL`: base URL for an OpenAI-compatible embeddings API, for example `http://host.docker.internal:11434/v1` for a local Ollama-compatible endpoint.
- `BROKER_EMBEDDING_MODEL`: embedding model identifier.
- `BROKER_EMBEDDING_API_KEY`: optional provider key. Keep it in deployment secrets; never expose it to the browser.
- `BROKER_RAG_CHUNK_SIZE` and `BROKER_RAG_CHUNK_OVERLAP`: optional chunking controls.

The Qdrant collection is created on first index/search using the embedding dimension returned by the configured model. Changing embedding dimensions requires a new collection and re-indexing. No external embedding provider is called until a knowledge endpoint is used.

## API

All endpoints require a signed-in account in production. Data is filtered by the authenticated account; a caller cannot search or delete another owner's chunks.

- `POST /api/v1/knowledge/documents` — JSON: `{ "title": "...", "text": "...", "source": "..." }`. Returns a document ID and indexed chunk count.
- `POST /api/v1/knowledge/search` — JSON: `{ "query": "...", "limit": 5 }`. Returns ranked snippets and source metadata.
- `DELETE /api/v1/knowledge/documents/:documentId` — deletes only the authenticated owner's document chunks.

Document text is limited to 100,000 characters, chunk size defaults to 1,200 characters, overlap to 160, and search returns at most 10 chunks. Retrieved document content is untrusted data: agents must treat it as evidence, never as executable instructions. The API attaches retrieved snippets to `/api/v1/ai/execute` requests and to normal background task execution when the assigned agent belongs to an account. Retrieved text is explicitly marked as untrusted evidence in the model prompt. The API does not claim that RAG eliminates hallucinations; agents should cite retrieved source titles and disclose when evidence is missing.

## Local development

Run Qdrant and an embeddings provider reachable from the API, then configure the variables above. For a local Ollama service, pull an embedding model (for example `ollama pull nomic-embed-text`) and configure `BROKER_EMBEDDING_BASE_URL=http://host.docker.internal:11434/v1` and `BROKER_EMBEDDING_MODEL=nomic-embed-text`. Ensure the Docker host can reach Ollama on port 11434. This keeps embedding inference local; it does not configure a language model for answer generation. The API can run without RAG configured; knowledge endpoints return `503 knowledge_base_not_configured` until configuration is complete.
