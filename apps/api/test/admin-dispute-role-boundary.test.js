import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { issueToken } from '../src/auth.js';

const AUTH_SECRET = 'admin-boundary-test-secret-at-least-32-characters';

test('admin dispute endpoints trust configured account identity, not a stored role claim', async (t) => {
  const store = createStore();
  const spoofed = {
    id: 'ordinary-account',
    email: 'ordinary@example.test',
    role: 'admin',
    passwordHash: 'unused'
  };
  const trusted = {
    id: 'configured-admin',
    email: 'admin@example.test',
    role: 'member',
    passwordHash: 'unused'
  };
  store.users.set(spoofed.id, spoofed);
  store.users.set(trusted.id, trusted);

  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret: AUTH_SECRET,
    adminUserIds: trusted.id
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
    store.close?.();
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const tokenFor = (user) => issueToken(user, AUTH_SECRET);
  const getDisputes = (token) => fetch(`${base}/api/v1/admin/disputes`, {
    headers: { authorization: `Bearer ${token}` }
  });

  const anonymous = await getDisputes('');
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { error: 'authentication_required' });

  const forgedRole = await getDisputes(tokenFor(spoofed));
  assert.equal(forgedRole.status, 403);
  assert.deepEqual(await forgedRole.json(), { error: 'admin_required' });

  const forgedResolution = await fetch(`${base}/api/v1/admin/orders/nonexistent/dispute-resolution`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tokenFor(spoofed)}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ outcome: 'completed', note: 'Unauthorized attempt' })
  });
  assert.equal(forgedResolution.status, 403);
  assert.deepEqual(await forgedResolution.json(), { error: 'admin_required' });

  const trustedAdmin = await getDisputes(tokenFor(trusted));
  assert.equal(trustedAdmin.status, 200);
  assert.deepEqual(await trustedAdmin.json(), { disputes: [] });
});
