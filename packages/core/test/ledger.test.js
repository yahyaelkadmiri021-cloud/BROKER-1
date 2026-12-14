import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedgerTransaction } from '../src/ledger.js';

const valid = () => ({
  id: 'ledger_001',
  idempotencyKey: 'order_001_completed_v1',
  referenceType: 'order',
  referenceId: 'order_001',
  currency: 'MAD',
  createdAt: '2026-12-14T21:00:00.000Z',
  postings: [
    { accountId: 'platform_clearing', side: 'debit', amountMinor: 12500 },
    { accountId: 'provider_payable', side: 'credit', amountMinor: 11000 },
    { accountId: 'platform_revenue', side: 'credit', amountMinor: 1500 }
  ]
});

test('creates an immutable balanced double-entry transaction', () => {
  const entry = createLedgerTransaction(valid());
  assert.equal(entry.totalMinor, 12500);
  assert.equal(entry.currency, 'MAD');
  assert.equal(entry.postings.length, 3);
  assert.equal(Object.isFrozen(entry), true);
  assert.equal(Object.isFrozen(entry.postings), true);
  assert.equal(Object.isFrozen(entry.postings[0]), true);
});

test('rejects unbalanced postings', () => {
  const input = valid();
  input.postings[2].amountMinor = 1499;
  assert.throws(() => createLedgerTransaction(input), /must balance/);
});

test('rejects duplicate accounts to avoid ambiguous netting', () => {
  const input = valid();
  input.postings[2].accountId = 'provider_payable';
  assert.throws(() => createLedgerTransaction(input), /only once/);
});

test('rejects invalid currencies, sides, and unsafe amounts', () => {
  const currency = valid();
  currency.currency = 'mad';
  assert.throws(() => createLedgerTransaction(currency), /three-letter uppercase/);

  const side = valid();
  side.postings[0].side = 'transfer';
  assert.throws(() => createLedgerTransaction(side), /debit or credit/);

  const amount = valid();
  amount.postings[0].amountMinor = Number.MAX_SAFE_INTEGER + 1;
  assert.throws(() => createLedgerTransaction(amount), /positive safe integer/);
});

test('rejects postings that mix currencies', () => {
  const input = valid();
  input.postings[0].currency = 'USD';
  assert.throws(() => createLedgerTransaction(input), /transaction currency/);
});

test('requires an idempotency key and valid timestamp', () => {
  const missingKey = valid();
  missingKey.idempotencyKey = ' ';
  assert.throws(() => createLedgerTransaction(missingKey), /idempotencyKey is required/);

  const badDate = valid();
  badDate.createdAt = 'not-a-date';
  assert.throws(() => createLedgerTransaction(badDate), /valid date string/);
});
