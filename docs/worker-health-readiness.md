# Worker-aware production health readiness

The API `GET /health` endpoint reports API health and worker heartbeat counts.

By default, the endpoint remains an API-only liveness check and returns HTTP 200 when the API is healthy. This preserves local development and deployments where a worker is intentionally not started.

For deployments that require task execution, set:

```bash
BROKER_REQUIRE_WORKER_HEALTH=true
```

When enabled, `/health` returns HTTP 503 with `status: "degraded"` if no worker heartbeat is currently fresh. It returns HTTP 200 with `status: "ok"` when at least one worker heartbeat is active.

The worker records a heartbeat in the shared SQLite database. The API and worker must therefore use the same persistent `BROKER_DB_PATH` volume. A worker that exits without a graceful shutdown stops refreshing its heartbeat and becomes stale after the configured heartbeat freshness window (30 seconds by default).

## Deployment notes

- Configure this flag on the API service only when the deployment platform's health-check ordering permits the worker to start independently.
- Do not enable it on an API whose worker is configured to wait for the API to become healthy before starting; that creates a startup dependency cycle.
- Keep the worker process under a supervisor/restart policy.
- A healthy heartbeat is evidence that the worker process is alive, not proof that a model provider is reachable or that queued work is completing.
- Keep the database on persistent storage shared by API and worker; ephemeral filesystems are not supported for durable task processing.
