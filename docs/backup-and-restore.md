# BROKER SQLite Backup and Restore

## What the scheduled backup does

The `broker-backup` Compose service runs `apps/api/src/backup-scheduler.js`.
It creates a consistent SQLite snapshot with `VACUUM INTO`, verifies the snapshot
with `PRAGMA integrity_check`, and applies retention (14 days by default, keeping
at least one generated backup).

The default paths in Compose are:

- Live database: `/app/data/broker.sqlite`
- Backups: `/app/data/backups/`

Both paths are on the same `broker_data` Docker volume. This protects against
some database-level failures, but **it is not an off-site backup**. Loss or
corruption of that Docker volume can affect both the live database and its backups.
Copy verified backups to a separate, access-controlled storage location regularly.
Do not commit database files or backup files to Git.

## Verify a backup

Check the `broker-backup` container logs for a successful JSON result containing
`"integrity":"ok"`, a non-zero `sizeBytes`, and the generated `path`:

```sh
docker compose logs --tail=100 broker-backup
```

A running scheduler or a successful API health response alone does not prove that
a backup completed. Keep an independent copy outside the Docker volume.

## Restore procedure

Restoration is a maintenance operation. Schedule downtime and ensure you have
a separate copy of the candidate backup before proceeding.

1. Stop every service that can write to the database:

   ```sh
   docker compose down
   ```

2. Confirm the backup filename exists under `/app/data/backups` in the
   `broker_data` volume. Replace `broker-<timestamp>.sqlite` below with the
   exact verified filename; do not use a wildcard.

3. Preserve the current database, then copy the selected snapshot into place.
   This one-off container runs as the image's unprivileged `node` user, mounts
   the same Compose data volume, and starts no dependencies. The copied file is
   therefore owned by `node`; do not run `chown` from this unprivileged container:

   ```sh
   docker compose run --rm --no-deps --entrypoint sh broker -c '
     set -eu
     backup="/app/data/backups/broker-<timestamp>.sqlite"
     test -s "$backup"
     if [ -f /app/data/broker.sqlite ]; then
       cp /app/data/broker.sqlite "/app/data/broker.sqlite.pre-restore-$(date +%s)"
     fi
     cp "$backup" /app/data/broker.sqlite
     test -s /app/data/broker.sqlite
   '
   ```

4. Start the services and verify both API liveness and worker readiness:

   ```sh
   docker compose up -d
   docker compose ps
   docker compose logs --tail=100 broker broker-worker broker-backup
   ```

   Check `GET /health/live` for API liveness and `GET /health` for readiness.
   In production Compose, readiness requires at least one fresh worker heartbeat.

5. Verify application data and task processing before resuming normal traffic.
   Keep the pre-restore database copy until the restored service is confirmed.

## Operational limits

- The scheduler runs inside the same host and volume as the database.
- Local snapshots do not protect against host, volume, account, or region loss.
- This repository's CI validates backup creation and SQLite integrity, but it
  does not prove that a live production host has run a backup or completed a restore.
- A restore has not been performed against a production BROKER deployment.
