# Role Orchestration

BROKER exposes a sequential, model-backed orchestration pipeline for three internal roles:

1. **CEO** turns a user goal into priorities, milestones, dependencies, acceptance criteria, and approval gates.
2. **Engineering** turns the plan into technical architecture, implementation steps, tests, and security considerations.
3. **Network Manager** evaluates network, provider, customer, matching, onboarding, and trust implications.

## API

- `POST /api/v1/orchestrations` with `{ "prompt": "...", "ownerId": "..." }` in local unauthenticated development mode. In authenticated mode, the owner is always taken from the signed-in account; a supplied ownerId is ignored.
- `GET /api/v1/orchestrations` lists the signed-in user's runs.
- `GET /api/v1/orchestrations/:id` reads one run, subject to owner authorization.

Prompts must be 1–8000 characters. Each role output is saved as it completes, and later roles receive earlier outputs as context. A failed role marks the run failed and stops subsequent roles. Runs are stored in the existing SQLite `tasks` collection using `kind: "orchestration"`; no new database collection or migration is required.

## Safety and current limitations

This is a sequential orchestration pipeline, not three independent autonomous agents. The model client has no tools or external permissions. The roles can draft plans and recommendations only: they cannot edit repository files, send messages, contact providers, publish listings, accept contracts, spend money, or deploy services. Those actions require separately implemented permissioned adapters and explicit human approval.

The endpoint runs synchronously and makes up to three model calls per request. It requires the configured model provider credentials and may return HTTP 502 with the partial run if a role fails. Background orchestration, cancellation, streaming, quotas, rate limiting, and per-step retry policies are not implemented yet.
