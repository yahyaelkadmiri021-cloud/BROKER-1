# Worker operation

The API can execute tasks on demand through `POST /api/v1/tasks/:id/execute`. For automatic processing, run the worker against the same persistent SQLite database as the API:

```bash
npm --workspace @broker/api run worker
```

Docker Compose starts the API and one worker service together:

```bash
docker compose up --build
```

Both services share the `broker_data` volume and use the same `BROKER_DB_PATH`. The worker polls every 5 seconds by default. Set `BROKER_WORKER_INTERVAL_MS` to change the idle polling interval (minimum 2 seconds), and `BROKER_WORKER_LEASE_MS` to change the task lease duration (default 10 minutes).

## Reliability and limits

- Task claiming uses a SQLite `BEGIN IMMEDIATE` transaction and a durable lease table, preventing two workers from claiming the same task while its lease is active.
- When a worker crashes, another worker can recover an `in_progress` task after its lease expires.
- The API refreshes persisted records on each request so it can observe worker updates from the shared database.
- **Do not scale to multiple worker replicas yet.** Lease renewal/heartbeats are not implemented; a model call that runs longer than the lease could be executed twice after lease expiry. Keep one worker replica and set the lease longer than the provider timeout.
- Automatic retries/backoff and dead-letter handling are not implemented. A provider failure marks the task `failed`; it is not silently retried.
- Provider calls may incur charges. The worker only generates text; it does not send messages, spend money, sign contracts, or invoke external tools.
