import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrustedProxyIps, resolveClientIp } from '../src/trusted-proxy.js';

test('rejects invalid trusted proxy address configuration', () => {
  assert.throws(() => parseTrustedProxyIps('127.0.0.1,not-an-ip'), /valid IP addresses/);
});

test('normalizes IPv4-mapped IPv6 proxy addresses', () => {
  const trusted = parseTrustedProxyIps('::ffff:127.0.0.1, 192.0.2.10');
  assert.equal(trusted.has('127.0.0.1'), true);
  assert.equal(trusted.has('192.0.2.10'), true);
});

test('ignores forwarded headers from an untrusted immediate peer', () => {
  const request = {
    socket: { remoteAddress: '127.0.0.1' },
    headers: { 'x-forwarded-for': '198.51.100.7' }
  };
  assert.equal(resolveClientIp(request, {
    trustProxy: true,
    trustedProxyIps: parseTrustedProxyIps('203.0.113.10')
  }), '127.0.0.1');
});

test('uses the first forwarded address only for an allowlisted proxy peer', () => {
  const request = {
    socket: { remoteAddress: '203.0.113.10' },
    headers: { 'x-forwarded-for': '198.51.100.7, 192.0.2.2' }
  };
  assert.equal(resolveClientIp(request, {
    trustProxy: true,
    trustedProxyIps: parseTrustedProxyIps('203.0.113.10')
  }), '198.51.100.7');
});

test('falls back to the immediate peer when the forwarded value is malformed', () => {
  const request = {
    socket: { remoteAddress: '203.0.113.10' },
    headers: { 'x-forwarded-for': 'attacker-controlled-value' }
  };
  assert.equal(resolveClientIp(request, {
    trustProxy: true,
    trustedProxyIps: parseTrustedProxyIps('203.0.113.10')
  }), '203.0.113.10');
});

import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';

test('refuses trusted-proxy mode without an explicit proxy IP allowlist', () => {
  const store = createStore();
  try {
    assert.throws(() => createApiServer({
      store,
      trustProxy: true,
      trustedProxyIpList: ''
    }), /BROKER_TRUST_PROXY requires BROKER_TRUSTED_PROXY_IPS/);
  } finally {
    store.close();
  }
});

test('untrusted direct clients cannot evade registration throttling with forwarded headers', async (t) => {
  const store = createStore();
  const server = createApiServer({
    store,
    requireAuth: true,
    authSecret: 'trusted-proxy-integration-test-secret-at-least-32',
    trustProxy: true,
    trustedProxyIpList: '203.0.113.10'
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
        email: 'untrusted-proxy-' + attempt + '@example.test',
        password: 'strong-proxy-test-password-123'
      })
    });
    assert.equal(response.status, 201);
  }

  const sixth = await fetch(base + '/api/v1/auth/register', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '203.0.113.99'
    },
    body: JSON.stringify({
      email: 'untrusted-proxy-six@example.test',
      password: 'strong-proxy-test-password-123'
    })
  });
  assert.equal(sixth.status, 429);
  assert.equal((await sixth.json()).error, 'rate_limit_exceeded');
});

test('ignores malformed trusted proxy configuration when proxy trust is disabled', () => {
  const store = createStore();
  try {
    const server = createApiServer({
      store,
      trustProxy: false,
      trustedProxyIpList: 'not-an-ip'
    });
    assert.equal(typeof server.listen, 'function');
  } finally {
    store.close();
  }
});
