# SQLite backup and restore

BROKER stores accounts, password hashes, listings, tasks, role outputs, and audit records in SQLite. Treat the database and every backup as sensitive data.

## Create a backup

Local Node.js:

    npm --workspace @broker/api run backup

Docker Compose:

    docker compose exec broker npm --workspace @broker/api run backup

The utility creates a consistent online snapshot using SQLite VACUUM INTO, checks the resulting database with PRAGMA integrity_check, and prints the absolute path, byte size, and integrity result as JSON.

By default, the backup is stored in a backups directory beside the configured database file. Set BROKER_BACKUP_DIR to choose another location. In the Compose deployment, with BROKER_DB_PATH=/app/data/broker.sqlite, the default location is /app/data/backups inside the persistent broker_data volume.

## Automatic backups

Docker Compose now starts a dedicated broker-backup service. It waits 30 seconds after startup, creates the first backup, then repeats every 24 hours. A failed backup is retried after 60 seconds. The service retains generated backup files for 14 days and always keeps at least one newest backup. Both API and backup service share broker_data, so the backup scheduler can access the live SQLite database without stopping API or worker.

Configuration values can be set in the environment: BROKER_BACKUP_START_DELAY_MS (30000), BROKER_BACKUP_INTERVAL_MS (86400000), BROKER_BACKUP_RETRY_INTERVAL_MS (60000), BROKER_BACKUP_RETENTION_DAYS (14), and BROKER_BACKUP_DIR (/app/data/backups in Compose). The scheduler command can also be run directly with npm --workspace @broker/api run backup:scheduled.

The backup scheduler logs every backup result and retention count to its container logs. Monitor those logs; the /health endpoint currently reports API and worker state, not backup scheduler state.

## Restore

1. Stop both API and worker services before replacing the live database.
2. Preserve a copy of the current database as a rollback point.
3. Copy the chosen verified backup file to the configured BROKER_DB_PATH.
4. Ensure the restored file is readable and writable by the container/application user.
5. Start the API and worker, then verify /health, account login, listings, tasks, and orchestration history.

Never replace a live SQLite database while either the API or worker is running. Keep the original file until the restored service has been checked.

## Operational limits

- Backups are not encrypted by this utility. Protect the backup directory with filesystem permissions and encrypted storage.
- The automatic scheduler rotates local copies by retention age, but it does not upload backups off-site or encrypt them. Before relying on this for production recovery, configure a separate encrypted off-site copy and periodically test restoration.
- A backup in the same Docker volume protects against some logical errors, not loss of the entire host or volume. Keep a separate protected copy.
- .gitignore excludes local SQLite database and backup files. Do not force-add them to the public repository.