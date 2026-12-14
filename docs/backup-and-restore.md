# BROKER SQLite Backup and Restore

The broker-backup Compose service runs apps/api/src/backup-scheduler.js. It creates consistent SQLite snapshots with VACUUM INTO, verifies them with PRAGMA integrity_check, and applies retention (14 days by default, keeping at least one generated backup).

Default paths:
- Live database: /app/data/broker.sqlite
- Backups: /app/data/backups/

Both paths are on the same broker_data Docker volume. This is not an off-site backup: loss of that volume can affect both the database and its snapshots. Copy verified backups to a separate access-controlled location. Never commit database or backup files to Git.

Check scheduler logs for a successful JSON result containing integrity=ok, non-zero sizeBytes, and the generated path: docker compose logs --tail=100 broker-backup. A running scheduler or successful API health response alone does not prove that a backup completed.

## Restore

Restoration is a maintenance operation. Schedule downtime and keep a separate copy of the candidate backup before proceeding.
1. Stop all database writers with docker compose down.
2. Confirm the exact verified backup filename in /app/data/backups.
3. Preserve the current database, then copy the chosen snapshot into place using a one-off container running as the unprivileged node user.
4. Start the stack and verify API login, worker heartbeat, and a test task.
5. Keep the previous database until the restored stack has passed verification.

Backups on the same volume do not protect against volume loss. Off-host copies must be encrypted and stored separately.
