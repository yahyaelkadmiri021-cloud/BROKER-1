import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, issueToken, verifyToken } from '../src/auth.js';

test('password hashes verify without storing plaintext', () => {
  const hash = hashPassword('correct horse battery staple');
  assert.equal(hash.includes('correct horse'), false);
  assert.equal(verifyPassword('correct horse battery staple', hash), true);
  assert.equal(verifyPassword('wrong password', hash), false);
});
test('rejects weak passwords', () => {
  assert.throws(() => hashPassword('short'), /12 to 200/);
});
test('signed bearer tokens expire and reject tampering', () => {
  const secret = 'test-secret-that-is-at-least-thirty-two-characters';
  const now = 1_800_000_000_000;
  const token = issueToken({ id: 'user-1', role: 'member' }, secret, now);
  assert.equal(verifyToken(token, secret, now).sub, 'user-1');
  assert.equal(verifyToken(token, secret, now + 13 * 60 * 60 * 1000), null);
  assert.equal(verifyToken(token + 'x', secret, now), null);
});
