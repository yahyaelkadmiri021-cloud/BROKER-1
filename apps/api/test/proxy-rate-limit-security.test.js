import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

test('untrusted X-Forwarded-For headers cannot bypass registration IP rate limits', async (t) => {
  const previousTrustProxy = process.env.BROKER_TRUST_PROXY;
  process.env.BROKER_TRUST_PROXY = 'false';
  t.after(() => {
    if (previousTrustProxy === undefined) delete process.env.BROKER_TRUST_PROXY;
    else process.env.BROKER_TRUST_PROXY = previousTrustProxy;
  });

  const store = createStore();
  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret: 'proxy-rate-limit-test-secret-with-at-least-32-characters'
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close();
  });

  const base = 'http://127.0.0.1:' + server.address().port;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await fetch(base + '/api/v1/auth/register', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '198.51.100.' + attempt
      },
      body: JSON.stringify({
        email: 'proxy-limit-' + attempt + '@example.test',
        password: 'strong-proxy-test-password-123'
      })
    });
    assert.equal(response.status, 201);
  }

  const spoofedSixthAddress = await fetch(base + '/api/v1/auth/register', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '203.0.113.99'
    },
    body: JSON.stringify({
      email: 'proxy-limit-six@example.test',
      password: 'strong-proxy-test-password-123'
    })
  });
  assert.equal(spoofedSixthAddress.status, 429);
  assert.equal((await spoofedSixthAddress.json()).error, 'rate_limit_exceeded');
});
