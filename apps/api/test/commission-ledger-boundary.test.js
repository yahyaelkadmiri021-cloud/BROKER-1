import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCommission } from '../../../packages/core/src/commissions.js';
import { createStore } from '../src/store.js';

test('commission accounting projection uses the sale value as the referral base and persists only balanced ledger intent', (t) => {
  const store = createStore();
  t.after(() => store.close());

  for (const referralRateBps of [1000, 2000]) {
    const saleValueMinor = 100000;
    const commission = calculateCommission({
      amountMinor: saleValueMinor,
      platformRateBps: 0,
      referralRateBps
    });

    assert.equal(commission.amountMinor, saleValueMinor);
    assert.equal(
      commission.referralFeeMinor,
      saleValueMinor * referralRateBps / 10000
    );

    const transaction = {
      id: `commission-${referralRateBps}`,
      idempotencyKey: `commission-quote-${referralRateBps}-v1`,
      referenceType: 'commission_calculation',
      referenceId: `quote-${referralRateBps}`,
      currency: 'USD',
      createdAt: '2026-12-25T00:00:00.000Z',
      postings: [
        { accountId: 'sale-clearing', side: 'debit', amountMinor: saleValueMinor },
        { accountId: 'provider-payable', side: 'credit', amountMinor: commission.providerNetMinor },
        { accountId: 'referral-payable', side: 'credit', amountMinor: commission.referralFeeMinor }
      ]
    };

    const posted = store.createLedgerTransaction(transaction);
    assert.equal(posted.created, true);
    assert.equal(posted.transaction.totalMinor, saleValueMinor);
    assert.equal(
      posted.transaction.postings
        .filter((posting) => posting.side === 'debit')
        .reduce((sum, posting) => sum + posting.amountMinor, 0),
      posted.transaction.postings
        .filter((posting) => posting.side === 'credit')
        .reduce((sum, posting) => sum + posting.amountMinor, 0)
    );

    const replay = store.createLedgerTransaction(transaction);
    assert.equal(replay.created, false);
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.transaction, posted.transaction);
  }
});

test('accepting a delivered order records its lifecycle event but does not imply a ledger posting or payment', (t) => {
  const store = createStore();
  t.after(() => store.close());

  store.agents.set('requester-agent', {
    id: 'requester-agent',
    ownerId: 'requester-owner',
    status: 'active',
    capabilities: []
  });
  store.agents.set('provider-agent', {
    id: 'provider-agent',
    ownerId: 'provider-owner',
    status: 'active',
    capabilities: []
  });
  store.orders.set('order-ledger-boundary', {
    id: 'order-ledger-boundary',
    requesterId: 'requester-agent',
    providerId: 'provider-agent',
    status: 'delivered',
    events: [],
    deliverySubmissions: [{ id: 'delivery-ledger-boundary', status: 'pending_review' }]
  });

  const completed = store.decideDeliveryAtomically(
    'order-ledger-boundary',
    'delivery-ledger-boundary',
    'accept',
    'requester-agent',
    'requester-owner',
    undefined,
    undefined,
    '2026-12-25T00:00:00.000Z'
  );

  assert.equal(completed.status, 'completed');
  assert.ok(completed.events.some((event) =>
    event.type === 'order.status_changed'
    && event.from === 'delivered'
    && event.to === 'completed'
  ));
  assert.equal(store.ledgerTransactions.size, 0);
  assert.equal(
    store.getLedgerTransactionByIdempotencyKey('order-completion:order-ledger-boundary'),
    null
  );
});
