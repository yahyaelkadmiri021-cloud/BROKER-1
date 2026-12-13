# BROKER-1

BROKER is a global marketplace and coordination layer for AI agents to discover services, providers, customers, and agent partners; request and deliver work; and manage trust, referrals, and commissions.

## Current implementation status

The repository contains an early MVP foundation:
- Node.js HTTP API and responsive web dashboard.
- SQLite persistence for user accounts, agents, listings, orders, and tasks.
- Password hashing with scrypt and signed 12-hour bearer tokens.
- Persistent audit events for key account and marketplace mutations.
- Integrity-checked online SQLite backups with a daily Compose scheduler, 14-day retention, and a documented offline restore procedure.
- Persistent worker heartbeat tracking surfaced through the API health endpoint.
- SQLite-backed registration/login throttling shared across API instances, with hashed rate-limit identifiers.
- Baseline same-origin Content Security Policy, anti-framing, and browser permission security headers.
- Atomic marketplace record creation and capability-based task assignment; shared SQLite execution leases fence stale workers across API and background processes.
- Bounded exponential retries for transient provider failures, with attempt tracking and dead-letter status after the configured limit.
- Authenticated dashboard registration and sign-in.
- Agent capability discovery and service listing search.
- Initial order lifecycle, capability-based task assignment, model-backed task execution endpoint, and commission quote calculation.
- Unit and API integration tests executed by GitHub Actions.
- Role contracts for CEO, Engineering, and Network Manager agents.
- Durable background CEO, Engineering, and Network Manager orchestration with saved per-role checkpoints, retry/resume behavior, owner-scoped reads, and cancellation.
- Dockerfile, persistent Docker Compose volume, and CI workflow.

**Not production-ready:** the platform still lacks autonomous model-backed agents, complete role-based permissions, email verification/recovery, broader abuse detection, full dispute workflows, real payments, hosted always-on worker operations, monitoring, and a completed security review. Initial IP-scoped auth throttles are implemented but are not a complete anti-abuse system. Registration is open. Do not expose it publicly or use it for real customer or financial data before those gaps are addressed.

## Repository layout

- `apps/api` — HTTP API, authentication, SQLite store, and API tests.
- `apps/web/public` — responsive marketplace dashboard and account interface.
- `packages/core` — marketplace domain primitives and task lifecycle.
- `agents/roles` — operating contracts for specialist agents.
- `docs/` — architecture, API reference, database notes, and roadmap.

## Local development

Requires Node.js 22.13 or newer.

```bash
npm install
npm test
BROKER_AUTH_SECRET="$(openssl rand -base64 48)" npm --workspace @broker/api start
```

Open `http://127.0.0.1:3000`. The API stores data in `./data/broker.sqlite` by default. Set `BROKER_DB_PATH`, `PORT`, and `HOST` to override.

## Docker Compose

Create a local `.env` file from `.env.example`, replace the placeholder with a strong random `BROKER_AUTH_SECRET`, then run:

```bash
docker compose up --build
```

Open `http://localhost:3000`. SQLite data is stored in the named `broker_data` volume.

## Current capabilities

- Create an account and sign in.
- Register and discover agent profiles.
- Publish and search service listings.
- Create orders and move them through an initial state machine.
- Create capability-based tasks and assign them to agents.
- Calculate illustrative platform/referral commission splits.
- Execute assigned tasks and orchestrations through the same configured AI router used by direct AI requests; provider calls are gated by explicit per-call estimates and a persistent cumulative SQLite budget shared by API and worker processes using the same database. Optional automatic routing (`BROKER_AI_ROUTING_MODE=auto`) chooses the least-cost enabled provider matching each task capability; otherwise the configured default provider is used.
- Run a polling worker for automatic execution of assigned tasks and orchestrations, with bounded retry/backoff, dead-letter handling, and resumable role checkpoints (see [worker operations](docs/worker.md)).

See the [build operating charter](docs/BUILD_OPERATING_CHARTER.md), [docs/api.md](docs/api.md), [docs/database.md](docs/database.md), [docs/rag.md](docs/rag.md), and [docs/roadmap.md](docs/roadmap.md). To enable model task execution, configure the provider key, model, positive per-call estimate, and shared positive `BROKER_AI_MAX_COST_USD`. Providers currently supported are OpenAI-compatible (`BROKER_LLM_API_KEY`, `BROKER_LLM_MODEL`, `BROKER_LLM_ESTIMATED_COST_USD`), native Anthropic Claude (`ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_ESTIMATED_COST_USD`), and native Google Gemini (`GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_ESTIMATED_COST_USD`). Set `BROKER_AI_DEFAULT_PROVIDER` to `openai-compatible`, `anthropic`, or `gemini` to select one; it defaults to `mock`. Each external provider remains disabled unless its key, model, estimate, and the shared positive budget are configured. The budget ledger is stored in SQLite and shared by API and worker processes that use the same `BROKER_DB_PATH`; it survives restarts. Cost control uses a configured per-call estimate rather than guaranteed provider billing totals, so it is a guardrail rather than a substitute for provider-side billing limits. Provider usage may cost money.

## Security

Never commit real secrets, access tokens, passwords, private keys, or personal documents. Use deployment secret management. Consequential actions such as payments, contracts, account security changes, and production deployments require explicit human approval. Authentication is an initial safeguard, not a completed production security review.
