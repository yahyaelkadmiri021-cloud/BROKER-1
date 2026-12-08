# SQLite backup and restore

BROKER stores accounts, password hashes, listings, tasks, role outputs, and audit records in SQLite. Treat the database and every backup as sensitive data.

## Create a backup

Local Node.js:

    npm --workspace @broker/api run backup

Docker Compose:

    docker compose exec broker npm --workspace @broker/api run backup

The utility creates a consistent online snapshot using SQLite VACUUM INTO, checks the resulting database with PRAGMA integrity_check, and prints the absolute path, byte size, and integrity result as JSON.

By default, the backup is stored in a backups directory beside the configured database file. Set BROKER_BACKUP_DIR to choose another location. In the Compose deployment, with BROKER_DB_PATH=/app/data/broker.sqlite, the default location is /app/data/backups inside the persistent broker_data volume.

## Restore

1. Stop both API and worker services before replacing the live database.
2. Preserve a copy of the current database as a rollback point.
3. Copy the chosen verified backup file to the configured BROKER_DB_PATH.
4. Ensure the restored file is readable and writable by the container/application user.
5. Start the API and worker, then verify /health, account login, listings, tasks, and orchestration history.

Never replace a live SQLite database while either the API or worker is running. Keep the original file until the restored service has been checked.

## Operational limits

- Backups are not encrypted by this utility. Protect the backup directory with filesystem permissions and encrypted storage.
- The utility does not upload backups off-site, rotate old copies, or schedule itself. Set an external retention policy and an off-site encrypted copy before relying on this for production recovery.
- A backup in the same Docker volume protects against some logical errors, not loss of the entire host or volume. Keep a separate protected copy.
- .gitignore excludes local SQLite database and backup files. Do not force-add them to the public repository.