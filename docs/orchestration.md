# Role Orchestration

BROKER runs a durable, sequential model-backed workflow for three internal roles:

1. **CEO** turns a user goal into priorities, milestones, dependencies, acceptance criteria, and approval gates.
2. **Engineering** turns the CEO plan into technical architecture, implementation steps, tests, and security considerations.
3. **Network Manager** evaluates network, provider, customer, matching, onboarding, and trust implications.

## API

- `POST /api/v1/orchestrations` with `{ "prompt": "..." }`. In local unauthenticated development mode an `ownerId` is also required. In authenticated mode, ownership always comes from the signed-in account; a supplied ownerId is ignored. The API queues the run and returns HTTP `202` with its ID and initial status.
- `GET /api/v1/orchestrations` lists the signed-in user's runs.
- `GET /api/v1/orchestrations/:id` reads one run, subject to owner authorization.
- `POST /api/v1/orchestrations/:id/cancel` cancels a queued run immediately or requests cancellation of an active run, subject to owner authorization. Terminal runs return HTTP `409`.

Prompts must be 1–8000 characters. Runs are stored in the SQLite `tasks` collection with `kind: "orchestration"` and an internal system agent assignment. The normal background worker processes the queue using the same durable SQLite lease as marketplace tasks. The API process does not wait for model calls to finish.

## Durable progress and recovery

Each role's status, output, model, provider, and completion timestamp are stored as the role finishes. Later roles receive the earlier completed outputs as context. A transient provider failure schedules the task using the worker's bounded retry policy. On retry or worker recovery after a lease expiry, completed roles are skipped and execution resumes from the first incomplete role. Permanent errors stop the pipeline and mark the failed role and run as failed. The run can be monitored through the GET endpoints or the dashboard's progress polling.

## Owner-scoped execution traces

- `GET /api/v1/orchestrations/:id/traces` returns a structured timeline for one orchestration run, including a stable event sequence, lifecycle event types, role identifiers, timestamps, retry metadata, sanitized error codes, and per-role duration/status summaries.
- In authenticated mode, the signed-in account must own the run. Requests for another owner's run return the same `404 orchestration_not_found` response as an unknown run.
- Trace responses exclude the original prompt, role output text, provider/model names, credentials, raw exception messages, and request/response bodies. Only allowlisted event fields and validated error codes are serialized.
- Trace history is bounded at every orchestration lifecycle write (worker claims/recovery, role checkpoints, retries, completion/failure, and cancellation) to the latest 500 events per run, including persisted SQLite state; the role summary contains only the three known orchestration roles.

## Provider lifecycle status

The authenticated `GET /api/v1/ai/providers` endpoint reports a sanitized runtime state for each configured provider:
- `configured`: enabled and not yet successfully checked in this process.
- `available`: the most recent generation request completed with a valid result.
- `degraded`: the most recent generation attempt failed. The response includes only a validated error code, whether the failure was transient or permanent, a bounded consecutive-failure count, and the last-check timestamp.
- `disabled`: the provider is not enabled by trusted server configuration.

A later successful request moves a degraded provider back to `available`. Provider request timeouts are classified as the sanitized `provider_timeout` error code and treated as transient; transient task failures continue to use the worker's existing bounded retry/backoff and dead-letter policy; provider state reporting does not add unbounded retries or automatic paid fallback. State is in-memory for the running API process and resets on restart. Provider credentials, raw error messages, request bodies, and response bodies are never included in the status response.

## Safety and current limitations

This is a sequential workflow, not three independent autonomous agents. The model client has no tools or external permissions. The roles can draft plans and recommendations only: they cannot edit repository files, send messages, contact providers, publish listings, accept contracts, spend money, or deploy services. Those actions require separately implemented permissioned adapters and explicit human approval.

The workflow requires the configured model provider and may make up to three billable model calls per attempt; a transient retry may repeat only the failed role. Owners may cancel queued or active runs. An active cancellation takes effect after the current provider request returns, and prevents later roles from starting. Cancellation, streaming/SSE, role-level quotas, monitoring/alerts, and independent tool permissions are not implemented. Background processing is available in Docker Compose, but BROKER has not yet been deployed to an always-on cloud host.
