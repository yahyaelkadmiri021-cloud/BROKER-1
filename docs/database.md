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


## Backup and offline restore

The Compose stack writes integrity-checked SQLite snapshots to `/app/data/backups` on the persistent `broker_data` volume. Each generated snapshot is restricted to owner read/write permissions (`0600`) because it contains account data and password hashes. Run a one-shot backup with:

```bash
docker compose exec broker node apps/api/src/backup.js
```

The command prints the backup path, byte size, and SQLite integrity result. Scheduled snapshots are managed by `broker-backup`. Keep encrypted off-host copies as well: a backup on the same volume does not protect against volume loss.

### Restore procedure

A restore replaces live application state. Schedule downtime and verify that a recent backup exists first.

1. Stop all database writers:

   ```bash
   docker compose stop broker broker-worker broker-backup
   ```

2. On the host, set `DB` to the actual mounted path of `broker.sqlite` and `BACKUP` to the selected snapshot. Then stage a separate copy on the same filesystem:

   ```bash
   DB=/path/to/persistent/broker.sqlite
   BACKUP=/path/to/persistent/backups/broker-<timestamp>.sqlite
   RESTORE="$DB.restore"
   test -s "$BACKUP"
   test ! -e "$RESTORE"
   cp -- "$BACKUP" "$RESTORE"
   ```

3. Verify the staged file using Node.js 22.13+:

   ```bash
   RESTORE="$RESTORE" node --input-type=module -e '
   import assert from "node:assert/strict";
   import { DatabaseSync } from "node:sqlite";
   const db = new DatabaseSync(process.env.RESTORE, { readOnly: true });
   try {
     assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
     db.prepare("SELECT collection, id, value FROM records LIMIT 1").all();
     console.log("Restore candidate passed SQLite integrity validation");
   } finally { db.close(); }'
   ```

4. Preserve the current database and switch to the verified copy. Both renames must be on the same filesystem:

   ```bash
   PREVIOUS="$DB.pre-restore-$(date -u +%Y%m%dT%H%M%SZ)"
   mv -- "$DB" "$PREVIOUS"
   mv -- "$RESTORE" "$DB"
   ```

   If the second rename fails, restore the previous file before starting any service.

5. Start services and verify health and sign-in/critical records:

   ```bash
   docker compose up -d broker broker-worker broker-backup
   docker compose ps
   curl --fail http://127.0.0.1:3000/health
   ```

6. Keep the previous database and backup until application checks pass. If validation fails, stop services and roll back using the preserved file.

**Safety:** Never replace SQLite while API, Worker, or backup scheduler has the database open. This runbook assumes a single-file snapshot produced by `VACUUM INTO`; do not copy a live WAL database by copying only its main file. The Compose CI test verifies snapshot creation, integrity, and presence of a known account; it does not simulate a production database replacement or prove off-host disaster recovery.
