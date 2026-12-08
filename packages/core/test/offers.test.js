import test from 'node:test';
import assert from 'node:assert/strict';
import { createOffer, searchOffers } from '../src/offers.js';

const base = {
  id: 'offer-1', supplierId: 'supplier-1', title: 'Emergency electrician',
  description: 'Local electrical repair service', category: 'home-services',
  offerType: 'physical_service', priceMinor: 25000, currency: 'MAD',
  availabilityStatus: 'supplier_confirmed', fulfillmentType: 'local_service',
  serviceAreas: ['Ben Guerir', 'Marrakesh'], status: 'published'
};

test('creates a normalized supplier offer with explicit availability provenance fields', () => {
  const offer = createOffer(base);
  assert.equal(offer.title, 'Emergency electrician');
  assert.equal(offer.currency, 'MAD');
  assert.equal(offer.availabilityStatus, 'supplier_confirmed');
  assert.deepEqual(offer.serviceAreas, ['Ben Guerir', 'Marrakesh']);
  assert.equal(offer.priceValidUntil, null);
});

test('rejects malformed money, currency, fulfillment, and geographic data', () => {
  assert.throws(() => createOffer({ ...base, priceMinor: -1 }), /priceMinor/);
  assert.throws(() => createOffer({ ...base, currency: 'DOLLAR' }), /currency/);
  assert.throws(() => createOffer({ ...base, fulfillmentType: 'teleport' }), /fulfillmentType/);
  assert.throws(() => createOffer({ ...base, shippingCountries: ['Morocco'] }), /shippingCountries/);
});

test('searches only published offers and applies commerce filters', () => {
  const offers = [
    createOffer(base),
    createOffer({ ...base, id: 'offer-2', title: 'Online logo design', category: 'design', offerType: 'digital_service', fulfillmentType: 'digital_delivery', serviceAreas: [], priceMinor: 10000 }),
    createOffer({ ...base, id: 'offer-3', status: 'paused' }),
    createOffer({ ...base, id: 'offer-4', availabilityStatus: 'unavailable' })
  ];
  assert.deepEqual(searchOffers(offers, { serviceArea: 'marrakesh', maxPriceMinor: 30000 }).map((x) => x.id), ['offer-1']);
  assert.deepEqual(searchOffers(offers, { offerType: 'digital_service', currency: 'MAD' }).map((x) => x.id), ['offer-2']);
  assert.equal(searchOffers(offers, { query: 'electrician' }).length, 1);
});

test('rejects an invalid max price filter rather than silently returning misleading results', () => {
  assert.throws(() => searchOffers([], { maxPriceMinor: -5 }), /maxPriceMinor/);
});

test('catalog search hides offers whose supplier price validity has expired', () => {
  const offers = [
    createOffer({ ...base, id: 'offer-current', priceValidUntil: '2027-01-01T00:00:00.000Z' }),
    createOffer({ ...base, id: 'offer-expired', priceValidUntil: '2026-12-01T00:00:00.000Z' }),
    createOffer({ ...base, id: 'offer-no-expiry', priceValidUntil: null })
  ];
  const results = searchOffers(offers, { now: '2026-12-08T00:00:00.000Z' });
  assert.deepEqual(results.map((offer) => offer.id), ['offer-current', 'offer-no-expiry']);
});

test('catalog search rejects an invalid reference time', () => {
  assert.throws(() => searchOffers([], { now: 'not-a-date' }), /now must be a valid date/);
});

test('catalog search excludes supplier offers explicitly marked unavailable', () => {
  const offers = [
    createOffer({ ...base, id: 'offer-available', availabilityStatus: 'supplier_confirmed' }),
    createOffer({ ...base, id: 'offer-unavailable', availabilityStatus: 'unavailable' }),
    createOffer({ ...base, id: 'offer-confirmation-needed', availabilityStatus: 'request_confirmation' })
  ];
  assert.deepEqual(searchOffers(offers).map((offer) => offer.id), ['offer-available', 'offer-confirmation-needed']);
});
