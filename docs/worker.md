# Continuous Worker (single replica)

The API can still execute a task on demand through `POST /api/v1/tasks/:id/execute`.
For automatic processing, run one worker process against the same persistent SQLite file and volume as the API:

```bash
npm --workspace @broker/api run worker
```

The worker polls every 5 seconds by default and executes tasks already in `assigned` state using the configured `BROKER_LLM_*` provider. Configure `BROKER_DB_PATH` identically for API and worker. Set `BROKER_WORKER_INTERVAL_MS` to adjust polling (minimum 2 seconds).

**Important operational limits:** this first worker is intentionally single-replica and sequential. Do not run multiple worker replicas against the same SQLite database; there is not yet a cross-process atomic lease/claim protocol. A worker restart leaves tasks in `in_progress` untouched; automated lease expiry/recovery and retry/backoff are still pending. Provider calls may incur charges. The worker performs model text generation only; it does not send messages, spend money, sign contracts, or invoke external tools.

In Docker Compose, run the worker as a second service sharing the same `broker_data` volume. Do not deploy multiple worker replicas until database-level leases are implemented.
