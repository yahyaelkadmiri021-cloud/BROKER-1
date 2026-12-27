import test from 'node:test';
import assert from 'node:assert/strict';
import { createRfq, canTransitionRfq, recordQuote, awardQuote, closeRfq, cancelRfq } from '../src/index.js';

const base = {
  id: 'rfq-1',
  requesterId: 'buyer-1',
  title: '  Need branded widgets  ',
  description: 'Bulk sourcing request for Q1',
  category: 'Components',
  budgetMinor: 10000,
  currency: 'usd',
  requirements: ['MOQ 100 units', 'Delivery within 30 days']
};

test('creates an open RFQ with normalized bounded fields and an initial event', () => {
  const rfq = createRfq({ ...base, id: ' rfq-1 ', requesterId: ' buyer-1 ' });
  assert.equal(rfq.id, 'rfq-1');
  assert.equal(rfq.requesterId, 'buyer-1');
  assert.equal(rfq.status, 'open');
  assert.equal(rfq.title, 'Need branded widgets');
  assert.equal(rfq.category, 'components');
  assert.equal(rfq.currency, 'USD');
  assert.equal(rfq.budgetMinor, 10000);
  assert.deepEqual(rfq.quotes, []);
  assert.equal(rfq.events.at(-1).type, 'rfq.created');
  assert.ok(canTransitionRfq(rfq, 'quoted'));
  assert.throws(() => createRfq({ ...base, id: 'x'.repeat(81) }), /id must be/);
  assert.throws(() => createRfq({ ...base, supplierId: ' ' }), /supplierId is required/);
  assert.throws(() => createRfq({ ...base, supplierId: 'x'.repeat(81) }), /supplierId must be/);
});

test('records supplier quotes, keeps the RFQ quoted, and rejects duplicate or malformed quotes', () => {
  const first = recordQuote(createRfq(base), {
    quoteId: ' quote-1 ', supplierId: ' supplier-1 ', proposedPriceMinor: 9500, currency: 'USD', terms: 'Net 15',
    validUntil: '2027-01-15T12:00:00Z'
  }, 'buyer-1');
  assert.equal(first.status, 'quoted');
  assert.equal(first.quotes.length, 1);
  assert.equal(first.quotes[0].id, 'quote-1');
  assert.equal(first.quotes[0].supplierId, 'supplier-1');

  const second = recordQuote(first, {
    quoteId: 'quote-2', supplierId: 'supplier-2', proposedPriceMinor: 9800, terms: 'FOB destination'
  }, 'buyer-1');
  assert.equal(second.status, 'quoted');
  assert.equal(second.quotes.length, 2);

  assert.throws(() => recordQuote(second, { quoteId: 'quote-1', supplierId: 'supplier-1' }, 'buyer-1'), /already exists/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-3', supplierId: 'supplier-1', currency: 'US' }), /currency/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-4', supplierId: 'supplier-1', currency: 'EUR' }), /must match/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-5', supplierId: 'supplier-1', proposedPriceMinor: -1 }), /proposedPriceMinor/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-6', supplierId: 'supplier-1', validUntil: 'tomorrow' }), /ISO-8601/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-7', supplierId: 'supplier-1', validUntil: '2027-02-30T10:00:00Z' }), /ISO-8601/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-8', supplierId: 'supplier-1', validUntil: '2027-01-15T12:00:00' }), /ISO-8601/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-9', supplierId: 'supplier-1' }, 'buyer-1', 'not-a-date'), /at/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-10', supplierId: 'supplier-1' }, ' '), /actorId/);
  assert.throws(() => recordQuote(createRfq(base), { quoteId: 'quote-11', supplierId: 'supplier-1' }, 'buyer-1', null), /at/);
});

test('awards an existing quote only from the quoted state and makes awarded terminal', () => {
  const quoted = recordQuote(createRfq(base), {
    quoteId: 'quote-1', supplierId: 'supplier-1', proposedPriceMinor: 9500
  }, 'buyer-1');
  const awarded = awardQuote(quoted, 'quote-1', 'buyer-1');
  assert.equal(awarded.status, 'awarded');
  assert.equal(awarded.selectedQuoteId, 'quote-1');
  assert.equal(awarded.events.at(-1).type, 'rfq.awarded');
  assert.throws(() => awardQuote(awarded, 'quote-1', 'buyer-1'), /invalid RFQ transition/);
  assert.throws(() => awardQuote(quoted, 'missing-quote', 'buyer-1'), /quote not found/);
  assert.throws(() => awardQuote(createRfq(base), 'quote-1', 'buyer-1'), /invalid RFQ transition/);
});

test('closes or cancels an RFQ and blocks further transitions after a terminal state', () => {
  const closed = closeRfq(createRfq(base), 'No longer required', 'buyer-1');
  assert.equal(closed.status, 'closed');
  assert.equal(closed.events.at(-1).type, 'rfq.closed');
  assert.throws(() => closeRfq(closed, 'again', 'buyer-1'), /invalid RFQ transition/);

  const cancelled = cancelRfq(createRfq(base), 'Budget withdrawn', 'buyer-1');
  assert.equal(cancelled.status, 'cancelled');
  assert.throws(() => cancelRfq(cancelled, 'again', 'buyer-1'), /invalid RFQ transition/);
});

test('rejects invalid RFQ validation payloads without persisting state', () => {
  assert.throws(() => createRfq({ ...base, title: '   ' }), /title is required/);
  assert.throws(() => createRfq({ ...base, budgetMinor: -100 }), /budgetMinor/);
  assert.throws(() => createRfq({ ...base, currency: 'US' }), /currency/);
  assert.throws(() => createRfq({ ...base, requirements: Array.from({ length: 21 }, (_, i) => `req-${i}`) }), /requirements/);
  assert.throws(() => createRfq({ ...base, createdAt: 'yesterday' }), /createdAt/);
  assert.throws(() => createRfq({ ...base, createdAt: null }), /createdAt/);
});
