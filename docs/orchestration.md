# Role Orchestration

BROKER runs a durable, sequential provider-routed workflow for three internal roles:

1. **CEO** turns a user goal into priorities, milestones, dependencies, acceptance criteria, and approval gates.
2. **Engineering** turns the CEO plan into technical architecture, implementation steps, tests, and security considerations.
3. **Network Manager** evaluates network, provider, customer, matching, onboarding, and trust implications.

## API

- `POST /api/v1/orchestrations` with `{ "prompt": "..." }`. In local unauthenticated development mode an `ownerId` is also required. In authenticated mode, ownership always comes from the signed-in account; a supplied ownerId is ignored. The API queues the run and returns HTTP `202` with its ID and initial status.
- `GET /api/v1/orchestrations` lists the signed-in user's runs.
- `GET /api/v1/orchestrations/:id` reads one run, subject to owner authorization.
- `POST /api/v1/orchestrations/:id/cancel` cancels a queued run immediately or requests cancellation of an active run, subject to owner authorization. Terminal runs return HTTP `409`.

Prompts must be 1–8000 characters. Runs are stored in the SQLite `tasks` collection with `kind: "orchestration"` and an internal system agent assignment. The normal background worker processes the queue using the same durable SQLite lease as marketplace tasks. The API process does not wait for role execution to finish. The default worker uses the deterministic local mock provider at a USD 0 budget; its output is a test placeholder, not real model reasoning.

## Durable progress and recovery

Each role's status, output, model, provider, and completion timestamp are stored as the role finishes. Later roles receive the earlier completed outputs as context. A transient provider failure schedules the task using the worker's bounded retry policy. On retry or worker recovery after a lease expiry, completed roles are skipped and execution resumes from the first incomplete role. Permanent errors stop the pipeline and mark the failed role and run as failed. The run can be monitored through the GET endpoints or the dashboard's progress polling.

## Safety and current limitations

This is a sequential workflow, not three independent autonomous agents. The model client has no tools or external permissions. The roles can draft plans and recommendations only: they cannot edit repository files, send messages, contact providers, publish listings, accept contracts, spend money, or deploy services. Those actions require separately implemented permissioned adapters and explicit human approval.

The default workflow does not require external model credentials and makes no external model calls. A custom model runner can be injected by a controlled host, but the default runtime does not silently fall back to a paid provider. A transient retry repeats only the failed role. Owners may cancel queued or active runs. An active cancellation takes effect after the current provider request returns, and prevents later roles from starting. Cancellation, streaming/SSE, role-level quotas, monitoring/alerts, and independent tool permissions are not implemented. Background processing is available in Docker Compose, but BROKER has not yet been deployed to an always-on cloud host.
