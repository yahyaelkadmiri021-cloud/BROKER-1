import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

function transaction(overrides = {}) {
  return {
    id: 'ledger-order-1001',
    idempotencyKey: 'order-1001-completion-v1',
    referenceType: 'order',
    referenceId: 'order-1001',
    currency: 'MAD',
    createdAt: '2026-12-14T21:20:00.000Z',
    postings: [
      { accountId: 'platform-clearing', side: 'debit', amountMinor: 12500 },
      { accountId: 'provider-payable', side: 'credit', amountMinor: 11000 },
      { accountId: 'platform-revenue', side: 'credit', amountMinor: 1500 }
    ],
    ...overrides
  };
}

test('persists ledger transaction and replays same idempotency key after restart', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-ledger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');

  const firstStore = createStore({ dbPath });
  const first = firstStore.createLedgerTransaction(transaction());
  assert.equal(first.created, true);
  assert.equal(first.replayed, false);
  firstStore.close();

  const secondStore = createStore({ dbPath });
  t.after(() => secondStore.close());
  const replay = secondStore.createLedgerTransaction(transaction());
  assert.equal(replay.created, false);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.transaction, first.transaction);
  assert.deepEqual(secondStore.getLedgerTransactionByIdempotencyKey('order-1001-completion-v1'), first.transaction);
});

test('rejects reuse of an idempotency key with different transaction data', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-ledger-conflict-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());

  store.createLedgerTransaction(transaction());
  assert.throws(
    () => store.createLedgerTransaction(transaction({ postings: [
      { accountId: 'platform-clearing', side: 'debit', amountMinor: 12600 },
      { accountId: 'provider-payable', side: 'credit', amountMinor: 11100 },
      { accountId: 'platform-revenue', side: 'credit', amountMinor: 1500 }
    ] })),
    (error) => error.code === 'idempotency_conflict'
  );
});

test('rejects transaction id collision under a different idempotency key', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-ledger-id-conflict-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createStore({ dbPath: join(directory, 'broker.sqlite') });
  t.after(() => store.close());

  store.createLedgerTransaction(transaction());
  assert.throws(
    () => store.createLedgerTransaction(transaction({ idempotencyKey: 'different-key' })),
    (error) => error.code === 'ledger_id_conflict'
  );
});

test('supports in-memory idempotency with the same conflict semantics', () => {
  const store = createStore();
  const first = store.createLedgerTransaction(transaction());
  const replay = store.createLedgerTransaction(transaction());
  assert.equal(first.created, true);
  assert.equal(replay.replayed, true);
  assert.throws(
    () => store.createLedgerTransaction(transaction({ currency: 'USD' })),
    (error) => error.code === 'idempotency_conflict'
  );
});
