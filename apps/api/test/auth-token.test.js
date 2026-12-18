import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { issueToken, verifyToken } from '../src/auth.js';

const secret = 'jwt-validation-regression-secret-with-at-least-32-characters';
const user = { id: 'token-user-123', role: 'member' };

test('JWT verification accepts a correctly signed token before its expiry', () => {
  const now = 1_800_000_000_000;
  const token = issueToken(user, secret, now);
  const claims = verifyToken(token, secret, now + 1_000);

  assert.equal(claims.sub, user.id);
  assert.equal(claims.role, user.role);
  assert.ok(claims.exp > Math.floor((now + 1_000) / 1000));
});

test('JWT verification rejects a token at and after its expiry boundary', () => {
  const now = 1_800_000_000_000;
  const token = issueToken(user, secret, now);
  const expiry = Math.floor(now / 1000) + 60 * 60 * 12;

  assert.equal(verifyToken(token, secret, expiry * 1000), null);
  assert.equal(verifyToken(token, secret, (expiry + 1) * 1000), null);
});

test('JWT verification rejects tampered payloads and signatures from another secret', () => {
  const token = issueToken(user, secret);
  const [payload, signature] = token.split('.');
  const changedPayload = Buffer.from(JSON.stringify({
    sub: 'attacker-controlled-user',
    role: 'owner',
    exp: Math.floor(Date.now() / 1000) + 3600
  })).toString('base64url');

  assert.equal(verifyToken(changedPayload + '.' + signature, secret), null);
  assert.equal(verifyToken(token, secret + '-wrong'), null);
});

test('JWT verification rejects malformed token shapes and undersized secrets', () => {
  const token = issueToken(user, secret);

  for (const malformed of [
    '',
    'not-a-token',
    token + '.extra',
    token.split('.')[0] + '.',
    '.' + token.split('.')[1]
  ]) {
    assert.equal(verifyToken(malformed, secret), null);
  }

  assert.equal(verifyToken(token, 'too-short'), null);
  assert.throws(() => issueToken(user, 'too-short'), /at least 32 characters/);
});

test('JWT verification rejects correctly signed but invalid JSON payloads', () => {
  const payload = Buffer.from('{invalid-json').toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');

  assert.equal(verifyToken(payload + '.' + signature, secret), null);
});
