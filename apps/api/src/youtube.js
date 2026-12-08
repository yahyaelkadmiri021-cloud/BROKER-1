import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, stat } from 'node:fs';
import { basename } from 'node:path';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const YOUTUBE_UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly'
];

function requiredString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' is required');
  return value.trim();
}
function encryptionKey(value) {
  if (typeof value !== 'string') throw new TypeError('YOUTUBE_TOKEN_ENCRYPTION_KEY must be base64');
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw new TypeError('YOUTUBE_TOKEN_ENCRYPTION_KEY must encode exactly 32 random bytes');
  }
  return key;
}
export function createPkcePair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}
export function buildGoogleAuthorizationUrl({ clientId, redirectUri, state, codeChallenge }) {
  const url = new URL(GOOGLE_AUTH);
  url.search = new URLSearchParams({
    client_id: requiredString(clientId, 'GOOGLE_CLIENT_ID'),
    redirect_uri: requiredString(redirectUri, 'GOOGLE_REDIRECT_URI'),
    response_type: 'code',
    scope: YOUTUBE_SCOPES.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state: requiredString(state, 'OAuth state'),
    code_challenge: requiredString(codeChallenge, 'PKCE challenge'),
    code_challenge_method: 'S256'
  }).toString();
  return url.toString();
}
async function tokenRequest(params, fetchImpl = fetch) {
  const response = await fetchImpl(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error('Google OAuth token request failed');
    error.code = 'google_oauth_failed';
    error.status = response.status;
    throw error;
  }
  return payload;
}
export async function exchangeGoogleCode({ code, clientId, clientSecret, redirectUri, codeVerifier, fetchImpl }) {
  return tokenRequest({
    code: requiredString(code, 'OAuth code'),
    client_id: requiredString(clientId, 'GOOGLE_CLIENT_ID'),
    client_secret: requiredString(clientSecret, 'GOOGLE_CLIENT_SECRET'),
    redirect_uri: requiredString(redirectUri, 'GOOGLE_REDIRECT_URI'),
    grant_type: 'authorization_code',
    code_verifier: requiredString(codeVerifier, 'PKCE verifier')
  }, fetchImpl);
}
export async function refreshGoogleToken({ refreshToken, clientId, clientSecret, fetchImpl }) {
  return tokenRequest({
    refresh_token: requiredString(refreshToken, 'refresh token'),
    client_id: requiredString(clientId, 'GOOGLE_CLIENT_ID'),
    client_secret: requiredString(clientSecret, 'GOOGLE_CLIENT_SECRET'),
    grant_type: 'refresh_token'
  }, fetchImpl);
}
export function encryptYouTubeTokens(tokens, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(key), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
  return {
    version: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64')
  };
}
export function decryptYouTubeTokens(envelope, key) {
  if (!envelope || envelope.version !== 1) throw new TypeError('unsupported encrypted token envelope');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(key), Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
    decipher.final()
  ]);
  return JSON.parse(plaintext.toString('utf8'));
}
export async function beginYouTubeVideoUpload({ accessToken, title, description = '', tags = [], privacyStatus = 'private', filePath, mimeType = 'video/mp4', fetchImpl = fetch }) {
  requiredString(accessToken, 'YouTube access token');
  const safeTitle = requiredString(title, 'video title');
  if (!['private', 'unlisted', 'public'].includes(privacyStatus)) throw new TypeError('invalid YouTube privacy status');
  const info = await stat(filePath);
  if (!info.isFile() || info.size < 1) throw new TypeError('video file must be a non-empty regular file');
  const metadata = {
    snippet: { title: safeTitle, description, tags, categoryId: '28' },
    status: { privacyStatus, selfDeclaredMadeForKids: false }
  };
  const init = await fetchImpl(YOUTUBE_UPLOAD + '?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + accessToken,
      'content-type': 'application/json; charset=UTF-8',
      'x-upload-content-type': mimeType,
      'x-upload-content-length': String(info.size)
    },
    body: JSON.stringify(metadata)
  });
  if (!init.ok) throw new Error('YouTube rejected the upload initialization (HTTP ' + init.status + ')');
  const uploadUrl = init.headers.get('location');
  if (!uploadUrl || new URL(uploadUrl).origin !== 'https://www.googleapis.com') throw new Error('YouTube returned an unexpected upload URL');
  const stream = createReadStream(filePath);
  const uploaded = await fetchImpl(uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': mimeType, 'content-length': String(info.size) },
    body: stream,
    duplex: 'half'
  });
  const result = await uploaded.json().catch(() => ({}));
  if (!uploaded.ok) throw new Error('YouTube video upload failed (HTTP ' + uploaded.status + ')');
  return { videoId: result.id ?? null, title: safeTitle, privacyStatus, sourceFile: basename(filePath), status: result.status?.uploadStatus ?? 'uploaded' };
}


export async function fetchConnectedYouTubeChannel({ accessToken, fetchImpl = fetch }) {
  requiredString(accessToken, 'YouTube access token');
  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.search = new URLSearchParams({ part: 'id,snippet', mine: 'true' }).toString();
  const response = await fetchImpl(url, { headers: { authorization: 'Bearer ' + accessToken } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Unable to verify the connected YouTube channel (HTTP ' + response.status + ')');
  const channel = payload.items?.[0];
  if (!channel?.id) {
    const error = new Error('No YouTube channel was found for this Google account');
    error.code = 'youtube_channel_not_found';
    throw error;
  }
  return {
    channelId: channel.id,
    title: channel.snippet?.title ?? '',
    customUrl: channel.snippet?.customUrl ?? null
  };
}
