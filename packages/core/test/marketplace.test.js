import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, findAgents, createListing, searchListings, calculateCommission } from '../src/index.js';

test('creates and discovers active agents by capability', () => {
  const agent = createAgent({ id: 'a1', name: 'Research Agent', ownerId: 'owner1', capabilities: ['research'] });
  assert.equal(findAgents([agent], { capability: 'research' }).length, 1);
  assert.equal(findAgents([{ ...agent, status: 'paused' }]).length, 0);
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

test('commission calculation stays exact for maximum safe minor-unit amounts', () => {
  const amountMinor = Number.MAX_SAFE_INTEGER;
  const result = calculateCommission({
    amountMinor, platformRateBps: 3333, referralRateBps: 2222
  });
  const amount = BigInt(amountMinor);
  const platformFeeMinor = Number(amount * 3333n / 10000n);
  const referralFeeMinor = Number(amount * 2222n / 10000n);
  assert.deepEqual(result, {
    amountMinor, platformFeeMinor, referralFeeMinor,
    providerNetMinor: amountMinor - platformFeeMinor - referralFeeMinor
  });
  assert.equal(
    BigInt(result.platformFeeMinor) + BigInt(result.referralFeeMinor) + BigInt(result.providerNetMinor),
    amount
  );
});
