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

function validateTimestamp(value, field, { optional = false } = {}) {
  if (value === null && optional) return null;
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`${field} must be a valid ISO-8601 timestamp with timezone`);
  }
  const [, year, month, day, hour, minute, second, zone, offsetHour, offsetMinute] = match;
  const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  const validDate = calendar.getUTCFullYear() === Number(year) &&
    calendar.getUTCMonth() === Number(month) - 1 &&
    calendar.getUTCDate() === Number(day) &&
    Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59;
  const validOffset = zone === 'Z' || (Number(offsetHour) <= 23 && Number(offsetMinute) <= 59);
  if (!validDate || !validOffset) throw new TypeError(`${field} must be a valid ISO-8601 timestamp with timezone`);
  return value;
}

export function createRfq({ id, requesterId, supplierId = null, title, description, category = 'general', budgetMinor, currency = 'USD', requirements = [], createdAt = new Date().toISOString() }) {
  const rfqId = requiredText(id, 'id', 80);
  const requester = requiredText(requesterId, 'requesterId', 80);
  const supplier = supplierId === null ? null : requiredText(supplierId, 'supplierId', 80);
  const titleText = requiredText(title, 'title', 140);
  const descriptionText = requiredText(description, 'description', 2000);
  const categoryText = requiredText(category, 'category', 60);
  if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) throw new TypeError('currency must be a 3-letter ISO-4217 code');
  if (!Array.isArray(requirements) || requirements.length > 20 || requirements.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 200)) {
    throw new TypeError('requirements must contain at most 20 non-empty strings of 200 characters or fewer');
  }
  const budget = validateMoney(budgetMinor, 'budgetMinor', { required: true });
  const createdTimestamp = validateTimestamp(createdAt, 'createdAt');
  return {
    id: rfqId,
    requesterId: requester,
    supplierId: supplier,
    title: titleText,
    description: descriptionText,
    category: categoryText.toLowerCase(),
    budgetMinor: budget,
    currency: currency.toUpperCase(),
    requirements: requirements.map((item) => item.trim()),
    status: 'open',
    quotes: [],
    selectedQuoteId: null,
    events: [{ type: 'rfq.created', from: null, to: 'open', at: createdTimestamp }],
    createdAt: createdTimestamp,
    updatedAt: createdTimestamp
  };
}

export function canTransitionRfq(rfq, nextStatus) {
  return transitions[rfq.status]?.has(nextStatus) === true;
}

function emit(rfq, type, to, actorId, at, extra = {}) {
  const actor = requiredText(actorId, 'actorId', 80);
  const timestamp = validateTimestamp(at, 'at');
  return {
    ...rfq,
    status: to,
    updatedAt: timestamp,
    events: [...rfq.events, { type, from: rfq.status, to, actorId: actor, at: timestamp, ...extra }]
  };
}

export function recordQuote(rfq, { quoteId, supplierId, proposedPriceMinor = null, currency = rfq.currency, terms = '', validUntil = null }, actorId, at = new Date().toISOString()) {
  if (!['open', 'quoted'].includes(rfq.status)) throw new Error(`rfq status ${rfq.status} cannot accept a quote`);
  const id = requiredText(quoteId, 'quoteId', 80);
  const supplier = requiredText(supplierId, 'supplierId', 80);
  if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) throw new TypeError('currency must be a 3-letter ISO-4217 code');
  if (currency.toUpperCase() !== rfq.currency) throw new TypeError('quote currency must match RFQ currency');
  const price = validateMoney(proposedPriceMinor, 'proposedPriceMinor');
  if (typeof terms !== 'string' || terms.trim().length > 2000) throw new TypeError('terms must be a string of 2000 characters or fewer');
  const expiry = validateTimestamp(validUntil, 'validUntil', { optional: true });
  const submittedAt = validateTimestamp(at, 'at');
  const actor = requiredText(actorId, 'actorId', 80);
  if (rfq.quotes.some((quote) => quote.id === id)) throw new Error('rfq quote already exists');
  const quote = {
    id,
    supplierId: supplier,
    proposedPriceMinor: price,
    currency: currency.toUpperCase(),
    terms: terms.trim(),
    validUntil: expiry,
    submittedAt
  };
  const withQuote = { ...rfq, quotes: [...rfq.quotes, quote], updatedAt: submittedAt };
  return emit(withQuote, 'rfq.quoted', rfq.status === 'open' ? 'quoted' : rfq.status, actor, submittedAt, { quoteId: id });
}

export function awardQuote(rfq, quoteId, actorId, at = new Date().toISOString()) {
  if (!canTransitionRfq(rfq, 'awarded')) throw new Error(`invalid RFQ transition: ${rfq.status} -> awarded`);
  const id = requiredText(quoteId, 'quoteId', 80);
  const quote = rfq.quotes.find((item) => item.id === id);
  if (!quote) throw new Error('rfq quote not found');
  return emit({ ...rfq, selectedQuoteId: id }, 'rfq.awarded', 'awarded', actorId, at, { quoteId: id });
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
