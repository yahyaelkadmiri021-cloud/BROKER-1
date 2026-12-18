import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

test('SQLite serializes competing quote acceptance across independent store connections', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'broker-quote-acceptance-'));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  const second = createStore({ dbPath });
  t.after(() => {
    first.close();
    second.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const inquiry = {
    id: 'sqlite-quote-inquiry',
    requestType: 'quote',
    requesterAgentId: 'sqlite-buyer-agent',
    providerAgentId: 'sqlite-seller-agent',
    requesterOwnerId: 'sqlite-buyer-owner',
    providerOwnerId: 'sqlite-seller-owner',
    message: 'Prepare a procurement quote.',
    status: 'quoted',
    quote: { amountMinor: 15400, currency: 'EUR', duration: '6 days', terms: 'Freight included.' },
    createdAt: '2026-12-18T00:00:00.000Z'
  };
  first.inquiries.set(inquiry.id, inquiry);

  const makeOrder = (id) => ({
    id,
    listingId: 'inquiry:' + inquiry.id,
    requesterId: inquiry.requesterAgentId,
    providerId: inquiry.providerAgentId,
    description: inquiry.message,
    budgetMinor: inquiry.quote.amountMinor,
    currency: inquiry.quote.currency,
    status: 'accepted',
    sourceInquiryId: inquiry.id,
    quote: inquiry.quote,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    events: []
  });

  const attempts = [
    () => first.acceptQuoteAtomically(inquiry.id, makeOrder('sqlite-order-one'), inquiry.requesterOwnerId),
    () => second.acceptQuoteAtomically(inquiry.id, makeOrder('sqlite-order-two'), inquiry.requesterOwnerId)
  ];
  const outcomes = attempts.map((attempt) => {
    try {
      return { ok: true, result: attempt() };
    } catch (error) {
      return { ok: false, code: error.code };
    }
  });

  assert.equal(outcomes.filter((item) => item.ok).length, 1);
  assert.deepEqual(outcomes.filter((item) => !item.ok).map((item) => item.code), ['quote_not_available']);

  const persisted = createStore({ dbPath });
  t.after(() => persisted.close());
  const storedInquiry = persisted.inquiries.get(inquiry.id);
  assert.equal(storedInquiry.status, 'accepted');
  assert.ok(storedInquiry.orderId);
  const linkedOrders = [...persisted.orders.values()].filter((order) => order.sourceInquiryId === inquiry.id);
  assert.equal(linkedOrders.length, 1);
  assert.equal(linkedOrders[0].id, storedInquiry.orderId);
  assert.equal(linkedOrders[0].budgetMinor, 15400);
  assert.equal(linkedOrders[0].currency, 'EUR');
});
