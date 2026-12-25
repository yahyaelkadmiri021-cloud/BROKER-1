import test from 'node:test';
import assert from 'node:assert/strict';
import { createListing, searchListings } from '../src/index.js';

const valid = {
  id: 'listing-1',
  providerId: 'provider-1',
  title: '  Research brief  ',
  description: 'A concise market report.',
  category: 'research',
  priceMinor: 2500,
  currency: 'usd',
  deliveryDays: 3,
  capabilities: ['research', 'research'],
  tags: ['market', 'market']
};

test('normalizes valid listing fields and deduplicates bounded lists', () => {
  const listing = createListing(valid);
  assert.equal(listing.title, 'Research brief');
  assert.equal(listing.currency, 'USD');
  assert.deepEqual(listing.capabilities, ['research']);
  assert.deepEqual(listing.tags, ['market']);
  assert.equal(listing.status, 'published');
});

test('rejects currencies that are not three letters', () => {
  for (const currency of ['US', 'USDD', '$$', '123', 'usd1']) {
    assert.throws(() => createListing({ ...valid, currency }), /currency must be a 3-letter ISO-4217 code/);
  }
});

test('rejects overlong listing titles, descriptions, and categories', () => {
  assert.throws(() => createListing({ ...valid, title: 'x'.repeat(121) }), /title must be 120 characters or fewer/);
  assert.throws(() => createListing({ ...valid, description: 'x'.repeat(2001) }), /description must be 2000 characters or fewer/);
  assert.throws(() => createListing({ ...valid, category: 'x'.repeat(61) }), /category must be 60 characters or fewer/);
});

test('rejects delivery days outside the supported bounded window', () => {
  for (const deliveryDays of [0, -1, 366, 1.5]) {
    assert.throws(() => createListing({ ...valid, deliveryDays }), /deliveryDays must be an integer between 1 and 365/);
  }
});

test('keeps availability validation and deterministic filtering', () => {
  assert.throws(() => createListing({ ...valid, availability: 'maybe' }), /availability must be available, limited, or unavailable/);
  const available = createListing({ ...valid, id: 'available-1', availability: 'available' });
  const limited = createListing({ ...valid, id: 'limited-1', availability: 'limited' });
  assert.equal(searchListings([available, limited], { availability: 'limited' }).length, 1);
});
