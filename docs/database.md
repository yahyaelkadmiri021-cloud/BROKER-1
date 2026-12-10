# Database

The API supports durable SQLite storage for user accounts, agents, listings, orders, tasks, and audit events.

## Configuration

Set `BROKER_DB_PATH` to the SQLite file location. The production entry point defaults to `./data/broker.sqlite`. The containing directory is created automatically.

Commission rates are configured by the API process, not by callers of the accrual method. Set `BROKER_COMMISSION_PLATFORM_RATE_BPS` and `BROKER_COMMISSION_REFERRAL_RATE_BPS` to integer basis-point values; each must be between 0 and 10000 and their sum cannot exceed 10000. Defaults are 1000 (10%) platform and 0% referral. A referral beneficiary is read from the completed order's persisted `referralBeneficiaryId`, never accepted as an accrual-call override. Keep these settings in deployment secrets/configuration and review changes as financial policy.

The database uses WAL journaling, a busy timeout, and a schema migration ledger. JSON records are keyed by collection and ID. The current adapter preserves the existing domain API while persisting each map write synchronously. Audit events are written as a separate collection and are exposed read-only through the API.

## Operational requirements

- Put the database on persistent disk, not an ephemeral container filesystem.
- Back up the database and its WAL safely using SQLite's online backup facilities or a coordinated snapshot.
- Restrict filesystem permissions to the service account.
- Keep the database outside any public web directory.
- Define retention and deletion policies for account and audit data.
- For multi-instance production deployments, move to a managed database with tested migrations and concurrency controls.

## Commission adjustments

Administrators can append a correction through `POST /api/v1/admin/ledger/adjustments`. Each adjustment references an existing commission accrual and records signed deltas for platform fee, referral fee, and provider net. The three deltas must sum to zero, must not reduce any resulting balance below zero, and require a reason plus an idempotency key. The authenticated administrator ID is recorded from the session, never accepted from the request body.

Adjustment balancing and accumulated-balance validation use exact integer arithmetic (`BigInt`) before values are accepted as safe minor-unit integers. This avoids floating-point rounding during repeated corrections.

Adjustments are new `commission_adjustment` ledger entries; the original accrual and prior adjustments are not edited or deleted. Repeating the same idempotency key and payload returns the original entry; reusing the key for a different payload is rejected. This is an internal accounting correction only: it does not move funds, issue refunds, or initiate payouts.

Administrators can run a read-only check with `GET /api/v1/admin/ledger/reconciliation`. It compares completed orders with accrual entries, recalculates fee amounts using the rates stored on each accrual, verifies source currency and parties, checks adjustment linkage and balance invariants, and reports completed orders without accruals and flags duplicate accruals or orphan adjustments. The response groups current adjusted balances by currency and lists review issues. Each run is recorded in the audit log; reconciliation never changes ledger entries or initiates money movement.

This is an initial persistence milestone, not a substitute for production database operations or a reviewed data-retention policy.
