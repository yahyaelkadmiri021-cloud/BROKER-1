# Database

The API supports durable SQLite storage for agents, listings, orders, and tasks.

## Configuration

Set `BROKER_DB_PATH` to the SQLite file location. The production entry point defaults to `./data/broker.sqlite`. The containing directory is created automatically.

The database uses WAL journaling, a busy timeout, and a schema migration ledger. JSON records are keyed by collection and ID. The current adapter preserves the existing domain API while persisting each map write synchronously.

## Operational requirements

- Put the database on persistent disk, not an ephemeral container filesystem.
- Back up the database and its WAL safely using SQLite's online backup facilities or a coordinated snapshot.
- Restrict filesystem permissions to the service account.
- Keep the database outside any public web directory.
- For multi-instance production deployments, move to a managed database with tested migrations and concurrency controls.

This is a first persistence milestone, not a substitute for production database operations or a reviewed data-retention policy.
