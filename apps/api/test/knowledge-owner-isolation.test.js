import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

const authSecret = 'test-auth-secret-with-at-least-thirty-two-characters';

async function withServer(t, options = {}) {
  const server = createApiServer({ requireAuth: true, authSecret, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

async function register(base, email) {
  const response = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'correct-horse-battery-staple-2026' })
  });
  assert.equal(response.status, 201);
  return response.json();
}

test('knowledge routes require authentication and ignore client-supplied owner IDs', async (t) => {
  const indexedOwners = [];
  const searchedOwners = [];
  const knowledgeBase = {
    enabled: true,
    async addDocument(input) {
      indexedOwners.push(input.ownerId);
      return { documentId: 'document-1', chunks: 1 };
    },
    async search(input) {
      searchedOwners.push(input.ownerId);
      return [];
    },
    async deleteDocument() {
      return { documentId: 'document-1' };
    }
  };
  const base = await withServer(t, { knowledgeBase });
  const unauthenticated = await fetch(`${base}/api/v1/knowledge/documents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownerId: 'victim-owner', title: 'Private notes', text: 'private content' })
  });
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(indexedOwners, []);

  const account = await register(base, 'knowledge-owner@example.test');
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${account.token}`
  };
  const indexed = await fetch(`${base}/api/v1/knowledge/documents`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ownerId: 'victim-owner', title: 'Private notes', text: 'private content' })
  });
  assert.equal(indexed.status, 201);
  assert.deepEqual(indexedOwners, [account.user.id]);

  const searched = await fetch(`${base}/api/v1/knowledge/search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ownerId: 'victim-owner', query: 'private notes' })
  });
  assert.equal(searched.status, 200);
  assert.deepEqual(searchedOwners, [account.user.id]);
});
