const OFFER_TYPES = new Set(['product', 'physical_service', 'digital_service', 'booking', 'wholesale']);
const AVAILABILITY = new Set(['live', 'supplier_confirmed', 'cached', 'request_confirmation', 'unavailable']);
const FULFILLMENT = new Set(['dropship', 'supplier_direct', 'local_service', 'digital_delivery', 'booking', 'pickup']);
const STATUSES = new Set(['draft', 'published', 'paused', 'rejected']);

function requiredText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' is required');
  return value.trim();
}

export function createOffer({
  id, catalogItemId = null, supplierId, title, description, category,
  offerType = 'product', priceMinor, currency, availabilityStatus = 'request_confirmation',
  fulfillmentType = 'supplier_direct', serviceAreas = [], shippingCountries = [],
  estimatedLeadTime = null, verifiedAt = null, priceValidUntil = null,
  terms = '', returnPolicy = '', status = 'draft', createdAt = new Date().toISOString()
}) {
  const normalizedId = requiredText(id, 'id');
  const normalizedSupplierId = requiredText(supplierId, 'supplierId');
  const normalizedTitle = requiredText(title, 'title');
  const normalizedDescription = requiredText(description, 'description');
  const normalizedCategory = requiredText(category, 'category');
  if (!OFFER_TYPES.has(offerType)) throw new TypeError('offerType is invalid');
  if (!AVAILABILITY.has(availabilityStatus)) throw new TypeError('availabilityStatus is invalid');
  if (!FULFILLMENT.has(fulfillmentType)) throw new TypeError('fulfillmentType is invalid');
  if (!STATUSES.has(status)) throw new TypeError('status is invalid');
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) throw new TypeError('priceMinor must be a non-negative safe integer');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new TypeError('currency must be a three-letter uppercase ISO code');
  if (!Array.isArray(serviceAreas) || !Array.isArray(shippingCountries)) throw new TypeError('serviceAreas and shippingCountries must be arrays');
  if (serviceAreas.some((x) => typeof x !== 'string' || !x.trim()) || shippingCountries.some((x) => typeof x !== 'string' || !/^[A-Z]{2}$/.test(x))) {
    throw new TypeError('serviceAreas must be non-empty strings and shippingCountries must be ISO alpha-2 codes');
  }
  for (const [name, value] of [['verifiedAt', verifiedAt], ['priceValidUntil', priceValidUntil]]) {
    if (value !== null && (!Number.isFinite(Date.parse(value)))) throw new TypeError(name + ' must be a valid date or null');
  }
  return {
    id: normalizedId, catalogItemId, supplierId: normalizedSupplierId,
    title: normalizedTitle, description: normalizedDescription, category: normalizedCategory,
    offerType, priceMinor, currency, availabilityStatus, fulfillmentType,
    serviceAreas: [...new Set(serviceAreas.map((x) => x.trim()))],
    shippingCountries: [...new Set(shippingCountries)],
    estimatedLeadTime, verifiedAt, priceValidUntil,
    terms: String(terms), returnPolicy: String(returnPolicy), status, createdAt
  };
}

export function searchOffers(offers, {
  query, category, offerType, currency, maxPriceMinor, fulfillmentType,
  availabilityStatus, serviceArea, shippingCountry, now = new Date().toISOString()
} = {}) {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const currentTime = Date.parse(now);
  if (!Number.isFinite(currentTime)) throw new TypeError('now must be a valid date');
  if (maxPriceMinor !== undefined && (!Number.isSafeInteger(maxPriceMinor) || maxPriceMinor < 0)) {
    throw new TypeError('maxPriceMinor must be a non-negative safe integer');
  }
  return offers.filter((offer) => offer.status === 'published')
    .filter((offer) => offer.availabilityStatus !== 'unavailable')
    .filter((offer) => !offer.priceValidUntil || Date.parse(offer.priceValidUntil) > currentTime)
    .filter((offer) => !category || offer.category.toLowerCase() === category.toLowerCase())
    .filter((offer) => !offerType || offer.offerType === offerType)
    .filter((offer) => !currency || offer.currency === currency.toUpperCase())
    .filter((offer) => maxPriceMinor === undefined || offer.priceMinor <= maxPriceMinor)
    .filter((offer) => !fulfillmentType || offer.fulfillmentType === fulfillmentType)
    .filter((offer) => !availabilityStatus || offer.availabilityStatus === availabilityStatus)
    .filter((offer) => !serviceArea || offer.serviceAreas.some((area) => area.toLowerCase() === serviceArea.toLowerCase()))
    .filter((offer) => !shippingCountry || offer.shippingCountries.includes(shippingCountry.toUpperCase()))
    .filter((offer) => !needle || (offer.title + ' ' + offer.description + ' ' + offer.category).toLowerCase().includes(needle));
}
