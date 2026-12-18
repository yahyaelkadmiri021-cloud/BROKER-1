import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

const authSecret = 'orchestration-owner-isolation-test-secret-at-least-32';

async function withAuthenticatedServer(t) {
  const store = createStore();
  const owner = { id: 'orchestration-owner-a', email: 'owner-a@example.test', role: 'member', passwordHash: 'unused' };
  const other = { id: 'orchestration-owner-b', email: 'owner-b@example.test', role: 'member', passwordHash: 'unused' };
  store.users.set(owner.id, owner);
  store.users.set(other.id, other);
  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret,
    modelRunner: async () => ({ content: 'test output', model: 'test-model', provider: 'test-provider' })
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ownerHeaders = {
    authorization: `Bearer ${issueToken(owner, authSecret)}`,
    'content-type': 'application/json'
  };
  const otherHeaders = {
    authorization: `Bearer ${issueToken(other, authSecret)}`,
    'content-type': 'application/json'
  };
  return {
    store, owner, other, ownerHeaders, otherHeaders,
    get: (path, headers) => fetch(base + path, { headers }),
    post: (path, body, headers) => fetch(base + path, {
      method: 'POST', headers, body: JSON.stringify(body)
    })
  };
}

test('orchestration ownership comes from the authenticated account, not request body', async (t) => {
  const api = await withAuthenticatedServer(t);
  const response = await api.post('/api/v1/orchestrations', {
    prompt: 'Owner isolation test',
    ownerId: api.other.id
  }, api.ownerHeaders);
  assert.equal(response.status, 202);
  const run = await response.json();
  assert.equal(run.ownerId, api.owner.id);
  assert.notEqual(run.ownerId, api.other.id);
});

test('orchestration list, detail, traces, and cancellation are owner-scoped', async (t) => {
  const api = await withAuthenticatedServer(t);
  const created = await api.post('/api/v1/orchestrations', {
    prompt: 'Private orchestration'
  }, api.ownerHeaders);
  assert.equal(created.status, 202);
  const run = await created.json();
  const runPath = `/api/v1/orchestrations/${run.id}`;

  const ownerList = await api.get('/api/v1/orchestrations', api.ownerHeaders);
  assert.equal(ownerList.status, 200);
  assert.deepEqual((await ownerList.json()).map((item) => item.id), [run.id]);

  const otherList = await api.get('/api/v1/orchestrations', api.otherHeaders);
  assert.equal(otherList.status, 200);
  assert.deepEqual(await otherList.json(), []);

  const ownerDetail = await api.get(runPath, api.ownerHeaders);
  assert.equal(ownerDetail.status, 200);
  assert.equal((await ownerDetail.json()).ownerId, api.owner.id);

  const otherDetail = await api.get(runPath, api.otherHeaders);
  assert.equal(otherDetail.status, 403);
  assert.deepEqual(await otherDetail.json(), { error: 'orchestration_not_owned_by_user' });

  const otherTrace = await api.get(`${runPath}/traces`, api.otherHeaders);
  assert.equal(otherTrace.status, 404);
  assert.deepEqual(await otherTrace.json(), { error: 'orchestration_not_found' });

  const otherCancel = await api.post(`${runPath}/cancel`, {}, api.otherHeaders);
  assert.equal(otherCancel.status, 404);
  assert.deepEqual(await otherCancel.json(), { error: 'orchestration_not_found' });
  assert.equal(api.store.tasks.get(run.id).status, 'assigned');

  const ownerCancel = await api.post(`${runPath}/cancel`, {}, api.ownerHeaders);
  assert.equal(ownerCancel.status, 200);
  assert.equal(api.store.tasks.get(run.id).status, 'cancelled');
  assert.ok(api.store.tasks.get(run.id).cancelledAt);
});
