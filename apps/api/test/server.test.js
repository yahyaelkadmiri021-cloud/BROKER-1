import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

test('health endpoint returns service status', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: 'ok',
    service: 'broker-api',
    workers: {
      activeCount: 0,
      staleCount: 0,
      lastHeartbeatAt: null,
      staleAfterMs: 30000
    }
  });
});

test('metadata endpoint describes the current API foundation', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/meta`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: 'BROKER', version: '0.1.0', status: 'mvp-foundation' });
});


test('serves the dashboard and API with restrictive security headers', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const [path, expectedType] of [
    ['/', 'text/html'],
    ['/app.js', 'text/javascript'],
    ['/styles.css', 'text/css'],
    ['/api/v1/meta', 'application/json']
  ]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', new RegExp(expectedType));
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(response.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    assert.match(response.headers.get('content-security-policy') ?? '', /object-src 'none'/);
    assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  }
});


test('rejects malformed and oversized JSON bodies with safe status codes', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const malformed = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not-json'
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'invalid_json' });

  const oversized = await fetch(base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'x'.repeat(1_000_001)
  });
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: 'request_body_too_large' });
});

test('does not expose unexpected internal error messages to API clients', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.refresh = () => { throw new Error('private sqlite path /srv/private/broker.sqlite'); };
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'internal_server_error' });
});

test('validation errors remain client errors with a safe message', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'not-an-email', password: 'valid-password-123' })
  });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    error: 'invalid_request',
    message: 'a valid email is required'
  });
});


test('health endpoint reports worker availability without exposing worker identifiers', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  store.startWorker('private-worker-id');
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  t.after(() => store.close?.());

  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
  const health = await response.json();
  assert.equal(response.status, 200);
  assert.equal(health.status, 'ok');
  assert.equal(health.workers.activeCount, 1);
  assert.equal(health.workers.staleCount, 0);
  assert.equal('workerId' in health.workers, false);
  assert.equal(JSON.stringify(health).includes('private-worker-id'), false);
});


test('refuses authenticated API startup when the signing secret is missing or weak', () => {
  assert.throws(
    () => createApiServer({ requireAuth: true, authSecret: '' }),
    /BROKER_AUTH_SECRET must contain at least 32 characters/
  );
  assert.throws(
    () => createApiServer({ requireAuth: true, authSecret: 'too-short' }),
    /BROKER_AUTH_SECRET must contain at least 32 characters/
  );
});

test('allows authenticated API construction with a sufficiently strong secret', () => {
  const server = createApiServer({
    requireAuth: true,
    authSecret: 'test-secret-that-is-at-least-thirty-two-characters'
  });
  assert.equal(typeof server.listen, 'function');
});
