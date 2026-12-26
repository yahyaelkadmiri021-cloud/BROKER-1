const transitions = {
  open: new Set(['quoted', 'closed', 'cancelled']),
  quoted: new Set(['awarded', 'closed', 'cancelled']),
  awarded: new Set(),
  closed: new Set(),
  cancelled: new Set()
};

function requiredText(value, field, max) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`);
  const text = value.trim();
  if (text.length > max) throw new TypeError(`${field} must be ${max} characters or fewer after trimming`);
  return text;
}

function validateMoney(value, field, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new TypeError(`${field} is required`);
    return null;
  }
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${field} must be a non-negative safe integer`);
  return value;
}

export function createRfq({ id, requesterId, supplierId = null, title, description, category = 'general', budgetMinor, currency = 'USD', requirements = [], createdAt = new Date().toISOString() }) {
  requiredText(id, 'id', 80);
  requiredText(requesterId, 'requesterId', 80);
  if (supplierId !== null && (typeof supplierId !== 'string' || !supplierId.trim())) throw new TypeError('supplierId must be null or a non-empty string');
  const titleText = requiredText(title, 'title', 140);
  const descriptionText = requiredText(description, 'description', 2000);
  const categoryText = requiredText(category, 'category', 60);
  if (!/^[A-Za-z]{3}$/.test(currency)) throw new TypeError('currency must be a 3-letter ISO-4217 code');
  if (!Array.isArray(requirements) || requirements.length > 20 || requirements.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 200)) {
    throw new TypeError('requirements must contain at most 20 non-empty strings of 200 characters or fewer');
  }
  const budget = validateMoney(budgetMinor, 'budgetMinor', { required: true });
  return {
    id,
    requesterId,
    supplierId: supplierId?.trim() ?? null,
    title: titleText,
    description: descriptionText,
    category: categoryText.toLowerCase(),
    budgetMinor: budget,
    currency: currency.toUpperCase(),
    requirements: requirements.map((item) => item.trim()),
    status: 'open',
    quotes: [],
    selectedQuoteId: null,
    events: [{ type: 'rfq.created', from: null, to: 'open', at: createdAt }],
    createdAt,
    updatedAt: createdAt
  };
}

export function canTransitionRfq(rfq, nextStatus) {
  return transitions[rfq.status]?.has(nextStatus) === true;
}

function emit(rfq, type, to, actorId, at, extra = {}) {
  return {
    ...rfq,
    status: to,
    updatedAt: at,
    events: [...rfq.events, { type, from: rfq.status, to, actorId, at, ...extra }]
  };
}

export function recordQuote(rfq, { quoteId, supplierId, proposedPriceMinor = null, currency = rfq.currency, terms = '', validUntil = null }, actorId, at = new Date().toISOString()) {
  if (!['open', 'quoted'].includes(rfq.status)) throw new Error(`rfq status ${rfq.status} cannot accept a quote`);
  requiredText(quoteId, 'quoteId', 80);
  requiredText(supplierId, 'supplierId', 80);
  if (!/^[A-Za-z]{3}$/.test(currency)) throw new TypeError('currency must be a 3-letter ISO-4217 code');
  const price = validateMoney(proposedPriceMinor, 'proposedPriceMinor');
  if (typeof terms !== 'string' || terms.length > 2000) throw new TypeError('terms must be a string of 2000 characters or fewer');
  if (validUntil !== null && typeof validUntil !== 'string') throw new TypeError('validUntil must be an ISO timestamp or null');
  if (rfq.quotes.some((quote) => quote.id === quoteId)) throw new Error('rfq quote already exists');
  const quote = {
    id: quoteId,
    supplierId: supplierId.trim(),
    proposedPriceMinor: price,
    currency: currency.toUpperCase(),
    terms: terms.trim(),
    validUntil,
    submittedAt: at
  };
  const withQuote = { ...rfq, quotes: [...rfq.quotes, quote], updatedAt: at };
  const emitted = emit(withQuote, 'rfq.quoted', rfq.status === 'open' ? 'quoted' : rfq.status, actorId, at, { quoteId });
  return emitted;
}

export function awardQuote(rfq, quoteId, actorId, at = new Date().toISOString()) {
  if (!canTransitionRfq(rfq, 'awarded')) throw new Error(`invalid RFQ transition: ${rfq.status} -> awarded`);
  const quote = rfq.quotes.find((item) => item.id === quoteId);
  if (!quote) throw new Error('rfq quote not found');
  const awarded = emit({ ...rfq, selectedQuoteId: quoteId }, 'rfq.awarded', 'awarded', actorId, at, { quoteId });
  return awarded;
}

export function closeRfq(rfq, reason, actorId, at = new Date().toISOString()) {
  const reasonText = requiredText(reason, 'reason', 300);
  if (!canTransitionRfq(rfq, 'closed')) throw new Error(`invalid RFQ transition: ${rfq.status} -> closed`);
  return emit(rfq, 'rfq.closed', 'closed', actorId, at, { reason: reasonText });
}

export function cancelRfq(rfq, reason = 'cancelled by requester', actorId, at = new Date().toISOString()) {
  const reasonText = requiredText(reason, 'reason', 300);
  if (!canTransitionRfq(rfq, 'cancelled')) throw new Error(`invalid RFQ transition: ${rfq.status} -> cancelled`);
  return emit(rfq, 'rfq.cancelled', 'cancelled', actorId, at, { reason: reasonText });
}
