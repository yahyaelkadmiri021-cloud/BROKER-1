const MAX_QUANTITY = 10000;
const MAX_QUOTE_TTL_MS = 30 * 60 * 1000;

export function createQuote({
  id, offer, principalId, agentId, quantity = 1,
  now = new Date().toISOString(), ttlMs = 15 * 60 * 1000
}) {
  for (const [name, value] of Object.entries({ id, principalId, agentId })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' is required');
  }
  if (!offer || offer.status !== 'published') throw new TypeError('a published offer is required');
  for (const [name, value] of Object.entries({ offerId: offer.id, supplierId: offer.supplierId })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`offer ${name} is required`);
  }
  if (!Number.isSafeInteger(offer.priceMinor) || offer.priceMinor < 0) {
    throw new TypeError('offer priceMinor must be a non-negative safe integer');
  }
  if (typeof offer.currency !== 'string' || !/^[A-Z]{3}$/.test(offer.currency)) {
    throw new TypeError('offer currency must be a three-letter uppercase ISO code');
  }
  if (!['live', 'supplier_confirmed', 'cached', 'request_confirmation', 'unavailable'].includes(offer.availabilityStatus)) {
    throw new TypeError('offer availabilityStatus is invalid');
  }
  if (offer.availabilityStatus === 'unavailable') throw new TypeError('cannot quote an unavailable offer');
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) throw new TypeError('quantity must be an integer from 1 to 10000');
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > MAX_QUOTE_TTL_MS) throw new TypeError('quote ttl must be between 1 second and 30 minutes');
  const createdAt = new Date(now);
  if (!Number.isFinite(createdAt.getTime())) throw new TypeError('now must be a valid date');
  const priceExpiry = offer.priceValidUntil == null ? null : Date.parse(offer.priceValidUntil);
  if (offer.priceValidUntil != null && !Number.isFinite(priceExpiry)) {
    throw new TypeError('offer priceValidUntil must be a valid date or null');
  }
  if (priceExpiry !== null && priceExpiry <= createdAt.getTime()) throw new TypeError('offer price has expired');
  const totalMinor = offer.priceMinor * quantity;
  if (!Number.isSafeInteger(totalMinor)) throw new TypeError('quote total exceeds the safe integer range');
  const expiresAt = new Date(Math.min(
    createdAt.getTime() + ttlMs,
    priceExpiry ?? Number.MAX_SAFE_INTEGER
  )).toISOString();
  const status = ['live', 'supplier_confirmed'].includes(offer.availabilityStatus)
    ? 'ready_for_approval'
    : 'supplier_confirmation_required';
  return {
    id, offerId: offer.id, supplierId: offer.supplierId, principalId, agentId,
    quantity, unitPriceMinor: offer.priceMinor, totalMinor, currency: offer.currency,
    availabilityStatus: offer.availabilityStatus, status,
    terms: offer.terms ?? '', returnPolicy: offer.returnPolicy ?? '',
    createdAt: createdAt.toISOString(), expiresAt
  };
}

export function createApproval({
  id, nonce, quote, principalId, agentId, maxTotalMinor, currency,
  now = new Date().toISOString()
}) {
  for (const [name, value] of Object.entries({ id, nonce, principalId, agentId })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' is required');
  }
  if (!quote || quote.status !== 'ready_for_approval') throw new TypeError('quote is not ready for approval');
  if (quote.principalId !== principalId || quote.agentId !== agentId) throw new TypeError('approval principal or agent does not match quote');
  if (!Number.isSafeInteger(maxTotalMinor) || maxTotalMinor < quote.totalMinor) throw new TypeError('maxTotalMinor must cover the quoted total');
  if (currency !== quote.currency) throw new TypeError('approval currency must match quote currency');
  const current = Date.parse(now);
  const expiry = Date.parse(quote.expiresAt);
  if (!Number.isFinite(current) || !Number.isFinite(expiry) || expiry <= current) throw new TypeError('quote has expired');
  return {
    id, nonce, quoteId: quote.id, principalId, agentId,
    maxTotalMinor, currency, status: 'authorized',
    createdAt: new Date(current).toISOString(), expiresAt: quote.expiresAt, usedAt: null
  };
}
