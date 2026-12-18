import { isIP } from 'node:net';

function normalizeIp(value) {
  if (typeof value !== 'string') return null;
  let address = value.trim();
  if (address.startsWith('::ffff:')) address = address.slice(7);
  return isIP(address) ? address : null;
}

export function parseTrustedProxyIps(value = '') {
  const entries = String(value).split(',').map(item => item.trim()).filter(Boolean);
  const normalized = entries.map(normalizeIp);
  if (normalized.some(address => !address)) {
    throw new Error('BROKER_TRUSTED_PROXY_IPS must contain only valid IP addresses');
  }
  return new Set(normalized);
}

/**
 * Forwarded client addresses are trusted only when the immediate TCP peer is
 * explicitly allowlisted. Otherwise the socket peer remains the rate-limit key.
 */
export function resolveClientIp(request, { trustProxy = false, trustedProxyIps = new Set() } = {}) {
  const directIp = normalizeIp(request?.socket?.remoteAddress) ?? 'unknown';
  if (!trustProxy || !trustedProxyIps.has(directIp)) return directIp;
  const forwarded = request?.headers?.['x-forwarded-for'];
  if (typeof forwarded !== 'string' || !forwarded.trim()) return directIp;
  return normalizeIp(forwarded.split(',')[0]) ?? directIp;
}
