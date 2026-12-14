import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, findAgents, createListing, searchListings, calculateCommission } from '../src/index.js';

test('creates and discovers active agents by capability', () => {
  const agent = createAgent({ id: 'a1', name: 'Research Agent', ownerId: 'owner1', capabilities: ['research'] });
  assert.equal(findAgents([agent], { capability: 'research' }).length, 1);
  assert.equal(findAgents([{ ...agent, status: 'paused' }]).length, 0);
});

test('creates commercial agent profiles and filters by category, availability, and language', () => {
  const agent = createAgent({
    id: 'translator', name: 'Global Translator', ownerId: 'owner1',
    category: 'translation', capabilities: ['translation', 'localization'],
    languages: ['Arabic', 'English'], pricingModel: 'per_task', priceMinor: 2500,
    currency: 'mad', availability: 'available'
  });
  assert.equal(agent.currency, 'MAD');
  assert.equal(findAgents([agent], { category: 'translation' }).length, 1);
  assert.equal(findAgents([agent], { availability: 'busy' }).length, 0);
  assert.equal(findAgents([agent], { query: 'english' }).length, 1);
  assert.equal(findAgents([agent], { query: 'localization' }).length, 1);
});

test('requires valid commercial terms for priced agents', () => {
  assert.throws(() => createAgent({ id: 'bad', name: 'Bad Agent', ownerId: 'owner1', pricingModel: 'hourly' }), /priceMinor is required/);
  assert.throws(() => createAgent({ id: 'bad', name: 'Bad Agent', ownerId: 'owner1', pricingModel: 'quote', currency: 'US' }), /three-letter code/);
});

test('creates and filters published listings', () => {
  const listing = createListing({ id: 'l1', providerId: 'a1', title: 'Research', description: 'Market report', category: 'research', priceMinor: 5000, currency: 'usd' });
  assert.equal(searchListings([listing], { category: 'research', maxPriceMinor: 6000 }).length, 1);
  assert.equal(searchListings([listing], { maxPriceMinor: 1000 }).length, 0);
});

test('calculates fees in integer minor currency units', () => {
  assert.deepEqual(calculateCommission({ amountMinor: 10000, platformRateBps: 1000, referralRateBps: 500 }), {
    amountMinor: 10000, platformFeeMinor: 1000, referralFeeMinor: 500, providerNetMinor: 8500
  });
  assert.throws(() => calculateCommission({ amountMinor: 100, platformRateBps: 9000, referralRateBps: 2000 }), /cannot exceed/);
});
