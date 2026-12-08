import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGoogleAuthorizationUrl, createPkcePair, decryptYouTubeTokens, encryptYouTubeTokens } from '../src/youtube.js';

test('creates a PKCE challenge and Google consent URL', () => {
  const pkce = createPkcePair();
  assert.ok(pkce.verifier.length >= 43);
  const url = new URL(buildGoogleAuthorizationUrl({
    clientId: 'client-id',
    redirectUri: 'https://example.com/api/v1/youtube/oauth/callback',
    state: 'random-state',
    codeChallenge: pkce.challenge
  }));
  assert.equal(url.searchParams.get('state'), 'random-state');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('scope'), /youtube\.upload/);
  assert.equal(url.searchParams.get('access_type'), 'offline');
});

test('encrypts and decrypts tokens with authenticated encryption', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  const tokens = { access_token: 'access', refresh_token: 'refresh', expiry_date: 123 };
  const encrypted = encryptYouTubeTokens(tokens, key);
  assert.notEqual(JSON.stringify(encrypted), JSON.stringify(tokens));
  assert.deepEqual(decryptYouTubeTokens(encrypted, key), tokens);
  assert.throws(() => decryptYouTubeTokens(encrypted, Buffer.alloc(32, 8).toString('base64')));
});

test('rejects malformed encryption keys and missing OAuth fields', () => {
  assert.throws(() => encryptYouTubeTokens({}, 'bad'));
  assert.throws(() => buildGoogleAuthorizationUrl({}));
});
