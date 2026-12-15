import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrustedProxyIps, resolveClientIp } from './trusted-proxy.js';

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
