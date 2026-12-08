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

test('verifies the connected YouTube channel identity', async () => {
  const { fetchConnectedYouTubeChannel } = await import('../src/youtube.js');
  let requested;
  const channel = await fetchConnectedYouTubeChannel({
    accessToken: 'access-token',
    fetchImpl: async (url, options) => {
      requested = { url: String(url), authorization: options.headers.authorization };
      return new Response(JSON.stringify({ items: [{ id: 'UC123', snippet: { title: 'WHAT IF UNIVERSE' } }] }), { status: 200 });
    }
  });
  assert.equal(channel.channelId, 'UC123');
  assert.equal(channel.title, 'WHAT IF UNIVERSE');
  assert.equal(requested.authorization, 'Bearer access-token');
  assert.match(requested.url, /mine=true/);
});

test('rejects Google accounts without a YouTube channel', async () => {
  const { fetchConnectedYouTubeChannel } = await import('../src/youtube.js');
  await assert.rejects(
    fetchConnectedYouTubeChannel({
      accessToken: 'access-token',
      fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 })
    }),
    { code: 'youtube_channel_not_found' }
  );
});
