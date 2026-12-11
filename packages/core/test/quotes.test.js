import test from 'node:test';
import assert from 'node:assert/strict';
import { createApproval, createQuote } from '../src/quotes.js';

const offer = {
  id: 'offer-1', supplierId: 'supplier-1', status: 'published',
  priceMinor: 12500, currency: 'MAD', availabilityStatus: 'supplier_confirmed',
  priceValidUntil: '2027-01-01T00:00:00.000Z', terms: 'Standard terms'
};

test('creates a time-limited quote using integer minor currency units', () => {
  const quote = createQuote({
    id: 'quote-1', offer, principalId: 'principal-1', agentId: 'agent-1',
    quantity: 3, now: '2026-12-08T12:00:00.000Z'
  });
  assert.equal(quote.totalMinor, 37500);
  assert.equal(quote.currency, 'MAD');
  assert.equal(quote.status, 'ready_for_approval');
  assert.equal(quote.quantity, 3);
});

test('marks cached or unconfirmed offers as requiring supplier confirmation', () => {
  const quote = createQuote({
    id: 'quote-2', offer: { ...offer, availabilityStatus: 'cached' },
    principalId: 'principal-1', agentId: 'agent-1', now: '2026-12-08T12:00:00.000Z'
  });
  assert.equal(quote.status, 'supplier_confirmation_required');
});

test('rejects expired offers, unpublished offers, and invalid quantities', () => {
  assert.throws(() => createQuote({ id: 'q', offer: { ...offer, status: 'draft' }, principalId: 'p', agentId: 'a' }), /published offer/);
  assert.throws(() => createQuote({ id: 'q', offer: { ...offer, priceValidUntil: '2020-01-01T00:00:00Z' }, principalId: 'p', agentId: 'a', now: '2026-12-08T12:00:00Z' }), /expired/);
  assert.throws(() => createQuote({ id: 'q', offer, principalId: 'p', agentId: 'a', quantity: 0 }), /quantity/);
});

test('approval binds the quote, principal, agent, currency, and spending ceiling', () => {
  const quote = createQuote({ id: 'quote-3', offer, principalId: 'p1', agentId: 'a1', now: '2026-12-08T12:00:00Z' });
  const approval = createApproval({
    id: 'approval-1', nonce: 'single-use-nonce', quote,
    principalId: 'p1', agentId: 'a1', maxTotalMinor: quote.totalMinor, currency: 'MAD',
    now: '2026-12-08T12:01:00Z'
  });
  assert.equal(approval.status, 'authorized');
  assert.equal(approval.quoteId, quote.id);
  assert.equal(approval.usedAt, null);
  assert.throws(() => createApproval({
    id: 'approval-2', nonce: 'n2', quote, principalId: 'other', agentId: 'a1',
    maxTotalMinor: quote.totalMinor, currency: 'MAD', now: '2026-12-08T12:01:00Z'
  }), /does not match/);
  assert.throws(() => createApproval({
    id: 'approval-3', nonce: 'n3', quote, principalId: 'p1', agentId: 'a1',
    maxTotalMinor: quote.totalMinor - 1, currency: 'MAD', now: '2026-12-08T12:01:00Z'
  }), /cover the quoted total/);
});

test('rejects malformed source offer money, identity, currency, and availability', () => {
  const invalidOffers = [
    { ...offer, priceMinor: -1 },
    { ...offer, priceMinor: Number.MAX_SAFE_INTEGER + 1 },
    { ...offer, currency: 'dollars' },
    { ...offer, id: '' },
    { ...offer, supplierId: '' },
    { ...offer, availabilityStatus: 'maybe' }
  ];
  for (const invalidOffer of invalidOffers) {
    assert.throws(() => createQuote({
      id: 'invalid-quote', offer: invalidOffer,
      principalId: 'principal-1', agentId: 'agent-1',
      now: '2026-12-08T12:00:00.000Z'
    }));
  }
});

test('refuses to create a quote when supplier availability is explicitly unavailable', () => {
  assert.throws(() => createQuote({
    id: 'unavailable-quote',
    offer: { ...offer, availabilityStatus: 'unavailable' },
    principalId: 'principal-1', agentId: 'agent-1',
    now: '2026-12-08T12:00:00.000Z'
  }), /unavailable offer/);
});

test('rejects malformed offer price expiry instead of throwing a date conversion error', () => {
  assert.throws(() => createQuote({
    id: 'invalid-expiry', offer: { ...offer, priceValidUntil: 'not-a-date' },
    principalId: 'principal-1', agentId: 'agent-1',
    now: '2026-12-08T12:00:00.000Z'
  }), /priceValidUntil/);
});
