import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

test('agent marketplace API stores commercial profile fields and filters by category and availability', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;

  const created = await fetch(base + '/api/v1/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'agent-marketplace-translator',
      name: 'Arabic-English Translator',
      ownerId: 'owner-marketplace',
      description: 'Human-reviewed translation and localization workflow.',
      category: 'translation',
      capabilities: ['translation', 'localization'],
      languages: ['Arabic', 'English'],
      pricingModel: 'per_task',
      priceMinor: 3500,
      currency: 'mad',
      availability: 'available',
      responseTime: 'Within one business day',
      terms: 'Human review included; revisions agreed before work.'
    })
  });
  assert.equal(created.status, 201);
  const agent = await created.json();
  assert.equal(agent.currency, 'MAD');
  assert.equal(agent.priceMinor, 3500);
  assert.deepEqual(agent.languages, ['Arabic', 'English']);
  assert.equal(agent.responseTime, 'Within one business day');
  assert.equal(agent.trustStatus, 'unverified');
  assert.equal(agent.commercialStatus, 'profile_only');

  const filtered = await fetch(base + '/api/v1/agents?category=translation&availability=available');
  assert.equal(filtered.status, 200);
  const agents = await filtered.json();
  assert.equal(agents.length, 1);
  assert.equal(agents[0].id, 'agent-marketplace-translator');

  const empty = await fetch(base + '/api/v1/agents?category=translation&availability=busy');
  assert.deepEqual(await empty.json(), []);
});

test('agent marketplace accepts quote and cooperation inquiries without treating them as orders or payments', async (t) => {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}`;
  const createAgent = async (id, ownerId, name) => {
    const response = await fetch(base + '/api/v1/agents', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, ownerId, name, category: 'research', capabilities: ['research'], pricingModel: 'quote', currency: 'USD' })
    });
    assert.equal(response.status, 201);
  };
  await createAgent('requester-agent', 'owner-a', 'Requester');
  await createAgent('provider-agent', 'owner-b', 'Provider');
  const response = await fetch(base + '/api/v1/agent-inquiries', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requesterAgentId: 'requester-agent', providerAgentId: 'provider-agent', requestType: 'quote', message: 'Please quote a research brief.' })
  });
  assert.equal(response.status, 201);
  const inquiry = await response.json();
  assert.equal(inquiry.status, 'submitted');
  assert.equal(inquiry.requestType, 'quote');
  assert.equal(inquiry.requesterOwnerId, 'owner-a');
  assert.equal(inquiry.providerOwnerId, 'owner-b');
  const listed = await fetch(base + '/api/v1/agent-inquiries');
  assert.equal((await listed.json()).length, 1);
  assert.equal((await fetch(base + '/api/v1/orders')).status, 200);
  assert.deepEqual(await (await fetch(base + '/api/v1/orders')).json(), []);
});

test('public agent and supplier discovery omit owner and internal verification metadata', async (t) => {
  const { createStore } = await import('../src/store.js');
  const store = createStore();
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    store.close?.();
    return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const created = await fetch(base + '/api/v1/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'public-supplier-agent',
      name: 'Global Components Supplier',
      ownerId: 'private-account-id',
      description: 'Components for international procurement',
      capabilities: ['wholesale'],
      supplierProfile: {
        country: 'Canada',
        countryCode: 'CA',
        type: 'wholesaler',
        website: 'https://supplier.example',
        contactEmail: 'sales@supplier.example',
        categories: ['components']
      }
    })
  });
  assert.equal(created.status, 201);
  const stored = await created.json();
  store.agents.set(stored.id, {
    ...stored,
    verificationReason: 'private verification submission',
    verificationRequestedAt: '2026-12-15T00:00:00.000Z',
    verificationReviewedAt: '2026-12-15T00:01:00.000Z',
    verificationReviewedBy: 'private-reviewer-id',
    verificationNote: 'internal reviewer note',
    supplierProfile: {
      ...stored.supplierProfile,
      verificationRequestedAt: '2026-12-15T00:00:00.000Z',
      verificationReviewedAt: '2026-12-15T00:01:00.000Z',
      verificationReviewedBy: 'private-reviewer-id',
      verificationNote: 'supplier internal note'
    }
  });

  const agentsResponse = await fetch(base + '/api/v1/agents?q=Global%20Components');
  assert.equal(agentsResponse.status, 200);
  const [publicAgent] = await agentsResponse.json();
  assert.equal(publicAgent.id, stored.id);
  assert.equal(publicAgent.name, 'Global Components Supplier');
  assert.equal(publicAgent.verificationStatus, 'unverified');
  assert.equal('ownerId' in publicAgent, false);
  assert.equal('verificationReason' in publicAgent, false);
  assert.equal('verificationRequestedAt' in publicAgent, false);
  assert.equal('verificationReviewedAt' in publicAgent, false);
  assert.equal('verificationReviewedBy' in publicAgent, false);
  assert.equal('verificationNote' in publicAgent, false);

  const suppliersResponse = await fetch(base + '/api/v1/suppliers?country=CA');
  assert.equal(suppliersResponse.status, 200);
  const [publicSupplier] = await suppliersResponse.json();
  assert.equal(publicSupplier.id, stored.id);
  assert.equal(publicSupplier.supplierProfile.contactEmail, 'sales@supplier.example');
  assert.equal(publicSupplier.supplierProfile.verificationStatus, 'unverified');
  assert.equal('ownerId' in publicSupplier, false);
  assert.equal('verificationReviewedBy' in publicSupplier.supplierProfile, false);
  assert.equal('verificationNote' in publicSupplier.supplierProfile, false);
});
