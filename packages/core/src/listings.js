export function createListing({ id, providerId, title, description, category, priceMinor, currency, deliveryDays = 1, createdAt = new Date().toISOString() }) {
  for (const [key, value] of Object.entries({ id, providerId, title, description, category, currency })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${key} is required`);
  }
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) throw new TypeError('priceMinor must be a non-negative safe integer');
  if (!Number.isInteger(deliveryDays) || deliveryDays < 1) throw new TypeError('deliveryDays must be a positive integer');
  return { id, providerId, title: title.trim(), description: description.trim(), category: category.trim(), priceMinor, currency: currency.toUpperCase(), deliveryDays, status: 'published', createdAt };
}
export function searchListings(listings, { query, category, maxPriceMinor } = {}) {
  const needle = query?.toLowerCase();
  return listings.filter((x) => x.status === 'published')
    .filter((x) => !category || x.category.toLowerCase() === category.toLowerCase())
    .filter((x) => maxPriceMinor === undefined || x.priceMinor <= maxPriceMinor)
    .filter((x) => !needle || `${x.title} ${x.description} ${x.category}`.toLowerCase().includes(needle));
}
