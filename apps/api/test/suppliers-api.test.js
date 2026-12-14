import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

async function withServer(t) {
  const server = createApiServer({ requireAuth: true, authSecret: 'supplier-test-secret-with-more-than-thirty-two-characters' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return 'http://127.0.0.1:' + server.address().port;
}

async function register(base, email) {
  const response = await fetch(base + '/api/v1/auth/register', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'supplier-test-password-2026' })
  });
  assert.equal(response.status, 201);
  return (await response.json()).token;
}

const profile = {
  country: 'United States', countryCode: 'us', region: 'California', city: 'Los Angeles',
  type: 'wholesaler', website: 'https://example.test', currencies: ['usd', 'eur'],
  languages: ['English'], categories: ['electronics', 'components'],
  fulfilmentRegions: ['North America', 'Europe'], minimumOrderMinor: 25000, leadTimeDays: 14
};

test('supplier registration is authenticated, owner-scoped, searchable and unverified by default', async (t) => {
  const base = await withServer(t);
  const token = await register(base, 'supplier@example.test');
  const created = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Example Components', description: 'Wholesale electronic components', category: 'wholesale', supplierProfile: profile })
  });
  assert.equal(created.status, 201);
  const supplier = await created.json();
  assert.equal(supplier.supplierProfile.countryCode, 'US');
  assert.equal(supplier.supplierProfile.verificationStatus, 'unverified');
  assert.equal(supplier.ownerId, (await (await fetch(base + '/api/v1/auth/me', { headers: { authorization: 'Bearer ' + token } })).json()).id);

  const list = await fetch(base + '/api/v1/suppliers?country=US&type=wholesaler&category=electronics&currency=EUR');
  assert.equal(list.status, 200);
  const matches = await list.json();
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, supplier.id);
});

test('supplier registration rejects anonymous, malformed and duplicate submissions', async (t) => {
  const base = await withServer(t);
  const payload = { name: 'Supplier', supplierProfile: profile };
  const anonymous = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
  });
  assert.equal(anonymous.status, 401);
  const token = await register(base, 'other-supplier@example.test');
  const invalid = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Invalid', supplierProfile: { ...profile, countryCode: 'USA' } })
  });
  assert.equal(invalid.status, 400);
  const first = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'supplier-fixed-id', name: 'Valid', supplierProfile: profile })
  });
  assert.equal(first.status, 201);
  const duplicate = await fetch(base + '/api/v1/suppliers', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'supplier-fixed-id', name: 'Overwrite', supplierProfile: profile })
  });
  assert.equal(duplicate.status, 409);
  const all = await (await fetch(base + '/api/v1/suppliers')).json();
  assert.equal(all.length, 1);
  assert.equal(all[0].name, 'Valid');
});
