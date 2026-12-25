import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, createSupplierProfile } from '../src/index.js';

const validProfile = {
  country: 'United States',
  countryCode: 'us',
  region: 'California',
  city: 'Los Angeles',
  type: 'wholesaler',
  website: 'https://example.test',
  currencies: ['usd', 'eur', 'usd'],
  languages: ['English'],
  categories: ['Electronics', 'components'],
  fulfilmentRegions: ['North America', 'Europe'],
  minimumOrderMinor: 25000,
  leadTimeDays: 14
};

test('normalizes supplier profile identifiers, lists, and verification state', () => {
  const profile = createSupplierProfile(validProfile);
  assert.equal(profile.countryCode, 'US');
  assert.deepEqual(profile.currencies, ['USD', 'EUR']);
  assert.deepEqual(profile.categories, ['electronics', 'components']);
  assert.deepEqual(profile.fulfilmentRegions, ['North America', 'Europe']);
  assert.equal(profile.status, 'published');
  assert.equal(profile.verificationStatus, 'unverified');
  assert.equal(profile.minimumOrderMinor, 25000);
  assert.equal(profile.leadTimeDays, 14);
});

test('attaches a normalized unverified profile to an agent without commercial endorsement', () => {
  const agent = createAgent({
    id: 'supplier-agent',
    name: 'Example Components',
    ownerId: 'owner-1',
    supplierProfile: validProfile
  });
  assert.equal(agent.supplierProfile.countryCode, 'US');
  assert.equal(agent.trustStatus, 'unverified');
  assert.equal(agent.commercialStatus, 'profile_only');
});

test('rejects invalid supplier identity and type values', () => {
  assert.throws(() => createSupplierProfile({ ...validProfile, countryCode: 'U1' }), /ISO alpha-2/);
  assert.throws(() => createSupplierProfile({ ...validProfile, type: 'retailer-pro' }), /unsupported supplier type/);
  assert.throws(() => createSupplierProfile({ ...validProfile, status: 'archived' }), /unsupported supplier status/);
});

test('rejects malformed bounded lists and currency codes', () => {
  assert.throws(() => createSupplierProfile({ ...validProfile, currencies: ['US'] }), /three-letter codes/);
  assert.throws(() => createSupplierProfile({ ...validProfile, categories: Array.from({ length: 31 }, (_, i) => `c${i}`) }), /invalid supplier categories/);
  assert.throws(() => createSupplierProfile({ ...validProfile, languages: ['x'.repeat(81)] }), /invalid supplier languages/);
});

test('rejects non-numeric or out-of-window commercial bounds', () => {
  assert.throws(() => createSupplierProfile({ ...validProfile, minimumOrderMinor: -100 }), /minimumOrderMinor/);
  assert.throws(() => createSupplierProfile({ ...validProfile, leadTimeDays: 3651 }), /leadTimeDays/);
  assert.throws(() => createSupplierProfile({ ...validProfile, leadTimeDays: -2 }), /leadTimeDays/);
});
