import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

function databasePair(t, prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => {
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, dbPath, first, second };
}

test('SQLite allows only one competing delivery decision across independent connections', async (t) => {
  const { dbPath, first, second } = databasePair(t, 'broker-delivery-decision-race-');
  first.agents.set('buyer-agent', { id: 'buyer-agent', ownerId: 'buyer-owner' });
  first.orders.set('delivery-race-order', {
    id: 'delivery-race-order',
    requesterId: 'buyer-agent',
    providerId: 'seller-agent',
    status: 'delivered',
    deliverySubmissions: [{
      id: 'delivery-race-item',
      summary: 'Completed work',
      status: 'pending_review',
      evidence: []
    }],
    events: []
  });

  const decide = (store, decision, disputeId) => {
    try {
      return {
        ok: true,
        order: store.decideDeliveryAtomically(
          'delivery-race-order',
          'delivery-race-item',
          decision,
          'buyer-agent',
          'buyer-owner',
          decision === 'dispute' ? 'Work is incomplete' : '',
          disputeId
        )
      };
    } catch (error) {
      return { ok: false, code: error.code };
    }
  };

  const outcomes = [
    decide(first, 'accept', null),
    decide(second, 'dispute', 'delivery-race-dispute')
  ];
  assert.equal(outcomes.filter((item) => item.ok).length, 1);
  assert.deepEqual(
    outcomes.filter((item) => !item.ok).map((item) => item.code),
    ['delivery_not_reviewable']
  );

  const persisted = createStore({ dbPath });
  t.after(() => persisted.close());
  const order = persisted.orders.get('delivery-race-order');
  assert.ok(['completed', 'disputed'].includes(order.status));
  assert.notEqual(order.deliverySubmissions[0].status, 'pending_review');
  assert.equal(order.deliverySubmissions.filter((item) => item.status === 'accepted' || item.status === 'disputed').length, 1);
  if (order.status === 'disputed') {
    assert.equal(order.dispute.id, 'delivery-race-dispute');
    assert.equal(order.dispute.status, 'open');
  } else {
    assert.equal(order.deliverySubmissions[0].status, 'accepted');
    assert.equal(order.dispute, undefined);
  }
});

test('SQLite permits only one competing admin resolution of an open dispute', async (t) => {
  const { dbPath, first, second } = databasePair(t, 'broker-dispute-resolution-race-');
  first.orders.set('dispute-race-order', {
    id: 'dispute-race-order',
    requesterId: 'buyer-agent',
    providerId: 'seller-agent',
    status: 'disputed',
    dispute: {
      id: 'dispute-race-id',
      status: 'open',
      summary: 'Delivery quality is disputed'
    },
    events: []
  });

  const resolve = (store, outcome, adminId) => {
    try {
      return {
        ok: true,
        order: store.resolveDisputeAtomically(
          'dispute-race-order',
          outcome,
          adminId,
          'Reviewed the submitted evidence'
        )
      };
    } catch (error) {
      return { ok: false, code: error.code };
    }
  };

  const outcomes = [
    resolve(first, 'completed', 'admin-one'),
    resolve(second, 'cancelled', 'admin-two')
  ];
  assert.equal(outcomes.filter((item) => item.ok).length, 1);
  assert.deepEqual(
    outcomes.filter((item) => !item.ok).map((item) => item.code),
    ['dispute_not_open']
  );

  const persisted = createStore({ dbPath });
  t.after(() => persisted.close());
  const order = persisted.orders.get('dispute-race-order');
  assert.equal(order.dispute.status, 'resolved');
  assert.ok(['completed', 'cancelled'].includes(order.dispute.resolution));
  assert.ok(['admin-one', 'admin-two'].includes(order.dispute.resolvedBy));
  assert.equal(order.events.filter((event) => event.type === 'order.dispute_resolved').length, 1);
});
