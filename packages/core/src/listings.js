export function createListing({ id, providerId, title, description, category, priceMinor, currency, deliveryDays = 1, createdAt = new Date().toISOString() }) {
  for (const [key, value] of Object.entries({ id, providerId, title, description, category, currency })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${key} is required`);
  }
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) throw new TypeError('priceMinor must be a non-negative safe integer');
  if (!Number.isInteger(deliveryDays) || deliveryDays < 1) throw new TypeError('deliveryDays must be a positive integer');
  return { id, providerId, title: title.trim(), description: description.trim(), category: category.trim(), priceMinor, currency: currency.toUpperCase(), deliveryDays, status: 'published', createdAt };
}
export function searchListings(listings, { query, category, maxPriceMinor, limit = 50, offset = 0, sortBy = 'createdAt', sortOrder = 'desc' } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new TypeError('limit must be an integer from 1 to 100');
  if (!Number.isSafeInteger(offset) || offset < 0) throw new TypeError('offset must be a non-negative integer');
  if (!['createdAt', 'priceMinor', 'deliveryDays', 'title'].includes(sortBy)) throw new TypeError('unsupported listing sort field');
  if (!['asc', 'desc'].includes(sortOrder)) throw new TypeError('sortOrder must be asc or desc');
  const needle = query?.toLowerCase();
  const direction = sortOrder === 'asc' ? 1 : -1;
  return listings.filter((x) => x.status === 'published')
    .filter((x) => !category || x.category.toLowerCase() === category.toLowerCase())
    .filter((x) => maxPriceMinor === undefined || x.priceMinor <= maxPriceMinor)
    .filter((x) => !needle || `${x.title} ${x.description} ${x.category}`.toLowerCase().includes(needle))
    .sort((a, b) => {
      const left = a[sortBy]; const right = b[sortBy];
      const compared = typeof left === 'string' ? left.localeCompare(right) : left - right;
      return compared * direction || a.id.localeCompare(b.id);
    })
    .slice(offset, offset + limit);
}
