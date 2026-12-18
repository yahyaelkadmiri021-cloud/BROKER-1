import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

test('SQLite quote response rechecks persisted supplier verification atomically', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-supplier-quote-atomic-'));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });

  const supplierId = 'supplier-sqlite-1';
  const ownerId = 'supplier-owner-1';
  const profile = {
    country: 'Canada',
    countryCode: 'CA',
    type: 'wholesaler',
    categories: ['electronics'],
    currencies: ['CAD'],
    verificationStatus: 'suspended'
  };
  store.agents.set(supplierId, {
    id: supplierId,
    ownerId,
    status: 'active',
    supplierProfile: profile
  });

  const rejectedInquiry = {
    id: 'inquiry-revoked-1',
    requesterAgentId: 'buyer-agent-1',
    requesterOwnerId: 'buyer-owner-1',
    providerAgentId: supplierId,
    providerOwnerId: ownerId,
    requestType: 'quote',
    status: 'submitted',
    message: 'Quote request'
  };
  store.inquiries.set(rejectedInquiry.id, rejectedInquiry);

  assert.throws(
    () => store.respondInquiryAtomically(
      rejectedInquiry.id,
      ownerId,
      { ...rejectedInquiry, status: 'quoted', quote: { amountMinor: 12000, currency: 'CAD' } },
      new Date().toISOString(),
      true
    ),
    (error) => error.code === 'supplier_verification_required'
  );
  store.refresh('inquiries');
  assert.equal(store.inquiries.get(rejectedInquiry.id).status, 'submitted');

  store.agents.set(supplierId, {
    ...store.agents.get(supplierId),
    supplierProfile: { ...profile, verificationStatus: 'verified' }
  });
  const verifiedInquiry = {
    ...rejectedInquiry,
    id: 'inquiry-verified-1'
  };
  store.inquiries.set(verifiedInquiry.id, verifiedInquiry);

  const quoted = store.respondInquiryAtomically(
    verifiedInquiry.id,
    ownerId,
    { ...verifiedInquiry, status: 'quoted', quote: { amountMinor: 12000, currency: 'CAD' } },
    new Date().toISOString(),
    true
  );
  assert.equal(quoted.status, 'quoted');
  assert.deepEqual(quoted.quote, { amountMinor: 12000, currency: 'CAD' });
  store.refresh('inquiries');
  assert.equal(store.inquiries.get(verifiedInquiry.id).status, 'quoted');
});
