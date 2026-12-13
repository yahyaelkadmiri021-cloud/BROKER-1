# Worker operation

The API can execute tasks on demand through `POST /api/v1/tasks/:id/execute` and queue durable three-role orchestration runs through `POST /api/v1/orchestrations`. Both are processed through the same polling worker and SQLite database:

```bash
npm --workspace @broker/api run worker
```

Docker Compose starts the API and one worker service together:

```bash
docker compose up --build
```

Both services share the `broker_data` volume and use the same `BROKER_DB_PATH`. The worker polls every 5 seconds by default. Set `BROKER_WORKER_INTERVAL_MS` to change the idle polling interval (minimum 2 seconds), `BROKER_WORKER_LEASE_MS` to change the task lease duration (default 10 minutes), and `BROKER_WORKER_HEARTBEAT_INTERVAL_MS` to change its heartbeat interval (default 10 seconds). The API `/health` endpoint reports active and stale worker counts without disclosing worker identifiers; a heartbeat is considered stale after 30 seconds.

## Retry policy

- Only explicitly classified transient provider failures are retried: HTTP 408, 429, 5xx, request timeouts, and selected transient network errors.
- Authentication/configuration errors, other 4xx responses, invalid JSON, and empty completions fail immediately without retry.
- The default maximum is 3 total attempts, including the first attempt. Configure `BROKER_WORKER_MAX_ATTEMPTS` from 1 to 10.
- Retry delays use exponential backoff: 5 seconds, then 10 seconds by default; later attempts continue to 20 seconds and are capped. Configure `BROKER_WORKER_RETRY_BASE_MS` (minimum 100 ms) and `BROKER_WORKER_RETRY_MAX_MS` (maximum 1 hour).
- A retry remains `assigned` but carries a durable `nextAttemptAt`; task claiming will not pick it up before that timestamp. Every retry and terminal failure is recorded in task events and the audit collection.
- When the maximum attempt count is exhausted after transient failures, the task becomes `failed` with `deadLettered: true` and a `task.dead_lettered` audit event. No raw provider response or secret is stored in failure metadata.

## Reliability and limits

- Task assignment, direct task claims, and manual task-state changes use SQLite `BEGIN IMMEDIATE` transactions. Direct API execution and background workers share the same durable lease table, preventing double assignment and duplicate execution while a lease is active. Manual state changes are rejected while a worker owns a live lease.
- When a worker crashes, another worker can recover an `in_progress` task after its lease expires.
- The API refreshes persisted records on each request so it can observe worker updates from the shared database.
- Workers renew their task lease every one-third of the configured lease duration while a model call is running and verify ownership again before recording a result. Expired leases cannot be resurrected by a former owner. If renewal or final ownership verification fails, the worker does not write a stale completion or failure result. Atomic claims and heartbeats support multiple worker processes sharing the same SQLite database; test this under the intended deployment load before scaling replicas.
- Orchestration tasks persist CEO, Engineering, and Network Manager role outputs as checkpoints. After a retryable provider failure or worker lease recovery, completed roles are skipped and the first incomplete role is resumed.
- The configured model provider is called through the common AI router for both direct AI requests and worker-executed tasks. The OpenAI-compatible adapter remains disabled unless an API key, model name, positive `BROKER_LLM_ESTIMATED_COST_USD`, positive `BROKER_AI_MAX_COST_USD`, and an explicit default provider selection are configured. The mock provider is the zero-cost default.
- The router reserves estimated cost in SQLite before dispatch, so API and worker processes sharing the same `BROKER_DB_PATH` compete against one durable budget. Reservations expire after ten minutes to recover from crashed processes; the configured model request timeout is shorter. Settled spend survives process restarts. Higher provider-reported `costUsd` or `estimatedCostUsd` values are not undercounted.
- Important current limitation: this is one shared deployment-level budget, not separate per-user quotas. It uses a configured per-call estimate, not guaranteed provider billing totals. Keep provider-side billing limits enabled and verify current prices before enabling paid models.
- The provider integration generates text only. It does not send messages, spend money, sign contracts, or invoke external tools.
