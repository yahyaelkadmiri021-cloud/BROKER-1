# Ledger and accounting foundation

BROKER-1 now has an immutable, balanced double-entry ledger primitive and durable SQLite persistence for ledger transactions.

## What is implemented

- Transactions require a unique ID, idempotency key, reference type and ID, ISO-like timestamp, and three-letter uppercase currency code.
- Each transaction contains at least two postings. Every posting has an account ID, debit/credit side, positive integer amount in minor currency units, and the transaction currency.
- Debit and credit totals must balance exactly. Floating-point amounts are not accepted.
- A transaction ID and idempotency key are unique. Replaying the same idempotency key with identical transaction data returns the original transaction; changing the payload under an existing key is rejected.
- SQLite writes use an immediate transaction so the idempotency check and insert are atomic across concurrent writers.
- The in-memory adapter follows the same replay and conflict semantics for tests.

## Current boundaries

This is an accounting-record foundation only. It does **not**:
- move, collect, hold, or settle money;
- connect to a bank, card processor, wallet, or payment provider;
- prove that a customer paid or a supplier was paid;
- automatically create ledger entries when an order changes status;
- expose a public ledger API or a customer-facing account balance.

Do not interpret an order marked completed as proof of settlement. Do not use this ledger as a substitute for payment-provider records or a reviewed accounting system.

## Order cancellation and refund boundary

The current order lifecycle supports status transitions to `cancelled`, including cancellation from requested, accepted, and in-progress states, and cancellation as an administrator's dispute-resolution outcome. These transitions update order state and append order events; they do **not** initiate a refund, reverse a payment, release held funds, or create ledger postings. The commission endpoint (`POST /api/v1/quotes/commission`) returns a calculation only; it does not charge a customer, reserve a commission, or create an accounting entry.

Until a reviewed payment/refund integration exists, clients and operators must not describe a cancelled order as refunded or a calculated commission as earned, collected, or settled. Any future refund flow must verify the original payment with its provider, support idempotent full and partial refunds, and reconcile provider outcomes before recording accounting reversals.

## Next integration gates

Before connecting ledger entries to marketplace orders:
1. Define and review the chart of accounts and the legal/accounting treatment of each event.
2. Specify the exact order, refund, cancellation, chargeback, and commission events that create postings.
3. Make order transition plus ledger posting atomic, or use a transactional outbox with reconciliation.
4. Add owner-scoped, read-only ledger queries and immutable reversal entries; never edit or delete a posted transaction.
5. Add reconciliation reports and tests for retries, concurrent requests, refunds, partial refunds, and multi-currency boundaries.
6. Obtain qualified accounting and legal review before real funds or customer balances are represented.

## Verification

Run `npm test` from the repository root. The ledger core tests cover balancing and validation; API store tests cover persistence across restart, exact replay, idempotency conflicts, and ID collisions.
