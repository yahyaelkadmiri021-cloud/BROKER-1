export function createListing({ id, providerId, title, description, category, priceMinor, currency, deliveryDays = 1, capabilities = [], availability = 'available', terms = '', tags = [], createdAt = new Date().toISOString() }) {
  for (const [key, value] of Object.entries({ id, providerId, title, description, category, currency })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${key} is required`);
  }
  const titleText = title.trim();
  if (titleText.length > 120) throw new TypeError('title must be 120 characters or fewer after trimming');
  const descriptionText = description.trim();
  if (descriptionText.length > 2000) throw new TypeError('description must be 2000 characters or fewer after trimming');
  const categoryText = category.trim();
  if (categoryText.length > 60) throw new TypeError('category must be 60 characters or fewer after trimming');
  if (!/^[A-Za-z]{3}$/.test(currency)) throw new TypeError('currency must be a 3-letter ISO-4217 code');
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) throw new TypeError('priceMinor must be a non-negative safe integer');
  if (!Number.isInteger(deliveryDays) || deliveryDays < 1 || deliveryDays > 365) throw new TypeError('deliveryDays must be an integer between 1 and 365');
  if (!Array.isArray(capabilities) || capabilities.length > 30 || capabilities.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 80)) {
    throw new TypeError('capabilities must contain at most 30 non-empty strings of 80 characters or fewer');
  }
  if (!Array.isArray(tags) || tags.length > 30 || tags.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 40)) {
    throw new TypeError('tags must contain at most 30 non-empty strings of 40 characters or fewer');
  }
  if (!['available', 'limited', 'unavailable'].includes(availability)) throw new TypeError('availability must be available, limited, or unavailable');
  if (typeof terms !== 'string' || terms.length > 2000) throw new TypeError('terms must be a string of 2000 characters or fewer');
  return {
    id, providerId, title: titleText, description: descriptionText, category: categoryText,
    priceMinor, currency: currency.toUpperCase(), deliveryDays,
    capabilities: [...new Set(capabilities.map((item) => item.trim()))],
    availability, terms: terms.trim(), tags: [...new Set(tags.map((item) => item.trim()))],
    status: 'published', createdAt
  };
}
export function searchListings(listings, { query, category, maxPriceMinor, capability, availability } = {}) {
  const needle = query?.toLowerCase();
  return listings.filter((x) => x.status === 'published')
    .filter((x) => !category || x.category.toLowerCase() === category.toLowerCase())
    .filter((x) => maxPriceMinor === undefined || x.priceMinor <= maxPriceMinor)
    .filter((x) => !capability || (x.capabilities ?? []).some((item) => item.toLowerCase() === capability.toLowerCase()))
    .filter((x) => !availability || x.availability === availability)
    .filter((x) => !needle || `${x.title} ${x.description} ${x.category} ${(x.capabilities ?? []).join(' ')} ${(x.tags ?? []).join(' ')} ${x.terms ?? ''}`.toLowerCase().includes(needle));
}
