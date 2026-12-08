# Database

The API supports durable SQLite storage for user accounts, agents, listings, orders, tasks, and audit events.

## Configuration

Set `BROKER_DB_PATH` to the SQLite file location. The production entry point defaults to `./data/broker.sqlite`. The containing directory is created automatically.

The database uses WAL journaling, a busy timeout, and a schema migration ledger. JSON records are keyed by collection and ID. The current adapter preserves the existing domain API while persisting each map write synchronously. Audit events are written as a separate collection and are exposed read-only through the API.

## Operational requirements

- Put the database on persistent disk, not an ephemeral container filesystem.
- Back up the database and its WAL safely using SQLite's online backup facilities or a coordinated snapshot.
- Restrict filesystem permissions to the service account.
- Keep the database outside any public web directory.
- Define retention and deletion policies for account and audit data.
- For multi-instance production deployments, move to a managed database with tested migrations and concurrency controls.

This is an initial persistence milestone, not a substitute for production database operations or a reviewed data-retention policy.
