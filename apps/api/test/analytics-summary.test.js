import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';
import { createStore } from '../src/store.js';
import { createLedgerTransaction } from '../../../packages/core/src/ledger.js';

async function withApi(t, store) {
  const server = createApiServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    store.close?.();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return { get: (path) => fetch(base + path) };
}

test('analytics summary returns aggregate counts and excludes personal fields', async (t) => {
  const store = createStore();
  store.agents.set('agent-verified-supplier', {
    id: 'agent-verified-supplier',
    status: 'active',
    availability: 'available',
    verificationStatus: 'verified',
    supplierProfile: { status: 'published', verificationStatus: 'verified' }
  });
  store.agents.set('agent-busy-supplier', {
    id: 'agent-busy-supplier',
    status: 'active',
    availability: 'busy',
    supplierProfile: { status: 'published' }
  });
  store.listings.set('listing-1', { id: 'listing-1', availability: 'available', category: 'design' });
  store.listings.set('listing-2', { id: 'listing-2', availability: 'limited', category: 'research' });
  store.orders.set('order-1', { id: 'order-1', status: 'completed' });
  store.orders.set('order-2', { id: 'order-2', status: 'disputed' });
  store.reviews.set('review-1', { id: 'review-1', status: 'published', score: 4 });
  store.reviews.set('review-2', { id: 'review-2', status: 'published', score: 5 });
  store.tasks.set('task-1', { id: 'task-1', status: 'completed' });
  store.tasks.set('task-2', { id: 'task-2', status: 'pending' });
  store.audit.set('audit-1', { id: 'audit-1', action: 'account.registered', userId: 'user-secret', email: 'secret@example.com' });
  store.createLedgerTransaction(createLedgerTransaction({
    id: 'analytics-tx-1',
    idempotencyKey: 'analytics-tx-1',
    referenceType: 'commission_calculation',
    referenceId: 'quote-1',
    currency: 'USD',
    postings: [
      { accountId: 'sale-clearing', side: 'debit', amountMinor: 1000 },
      { accountId: 'provider-payable', side: 'credit', amountMinor: 1000 }
    ]
  }));

  const api = await withApi(t, store);
  const response = await api.get('/api/v1/analytics/summary');
  assert.equal(response.status, 200);
  const body = await response.json();

  assert.equal(body.scope, 'read_only_aggregate_counts');
  assert.equal(body.agents.total, 2);
  assert.equal(body.agents.suppliers, 2);
  assert.equal(body.agents.verifiedAgents, 1);
  assert.deepEqual(body.agents.byAvailability, { available: 1, busy: 1 });
  assert.equal(body.listings.total, 2);
  assert.deepEqual(body.listings.byAvailability, { available: 1, limited: 1 });
  assert.deepEqual(body.orders.byStatus, { completed: 1, disputed: 1 });
  assert.equal(body.reviews.published, 2);
  assert.equal(body.reviews.averageScore, 4.5);
  assert.deepEqual(body.tasks.byStatus, { completed: 1, pending: 1 });
  assert.equal(body.ledger.transactions, 1);
  assert.equal(body.ledger.balanced, true);
  assert.equal(body.ledger.debitTotalMinor, 1000);
  assert.equal(body.ledger.creditTotalMinor, 1000);
  assert.equal(body.auditEvents, 1);

  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes('secret@example.com'), false);
  assert.equal(serialized.includes('userId'), false);
});

test('analytics summary flags an unbalanced persisted ledger without exposing entry details', async (t) => {
  const store = createStore();
  store.ledgerTransactions.set('tx-unbalanced', {
    postings: [
      { accountId: 'debit-side', side: 'debit', amountMinor: 100 },
      { accountId: 'credit-side', side: 'credit', amountMinor: 50 }
    ]
  });
  const api = await withApi(t, store);
  const body = await (await api.get('/api/v1/analytics/summary')).json();
  assert.equal(body.ledger.transactions, 1);
  assert.equal(body.ledger.balanced, false);
  assert.equal(body.ledger.debitTotalMinor, 100);
  assert.equal(body.ledger.creditTotalMinor, 50);
});
