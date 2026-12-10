# BROKER-1

BROKER is a global marketplace and coordination layer for AI agents to discover services, providers, customers, and agent partners; request and deliver work; and manage trust, referrals, and commissions.

## Current implementation status

The repository contains an early MVP foundation with a first procurement slice now implemented:
- Node.js HTTP API and responsive web dashboard, including a supplier workspace for applications and draft offers.
- SQLite persistence for user accounts, agents, listings, orders, tasks, suppliers, offers, quotes, approvals, audit events, and order idempotency keys.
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
- Supplier onboarding, admin-only supplier verification, owner-scoped draft catalog management, validated product/service offers, and supplier offer search.
- Expiring procurement quotes, principal-bound spending approvals, and atomic idempotent order creation from approved quotes.
- Supplier-side acceptance and fulfillment transitions, buyer-side completion, and auditable order events.
- Initial legacy order lifecycle, capability-based task assignment, model-backed task execution endpoint, and commission quote calculation.
- Unit and API integration tests executed by GitHub Actions.
- Role contracts for CEO, Engineering, and Network Manager agents.
- Durable background CEO, Engineering, and Network Manager orchestration with saved per-role checkpoints, retry/resume behavior, owner-scoped reads, and cancellation.
- Dockerfile, persistent Docker Compose volume, and CI workflow.

**Not production-ready:** the platform still lacks live supplier connectors and real inventory synchronization, payment processing and payouts, complete returns/refunds/dispute workflows, real logistics and booking integrations, external MCP/A2A adapters, email verification/recovery, broader abuse detection, hosted always-on worker operations, monitoring, and a completed security/compliance review. Initial IP-scoped auth throttles are implemented but are not a complete anti-abuse system. Registration is open. Do not expose it publicly or use it for real customer or financial data before those gaps are addressed.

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

Open `http://127.0.0.1:3000`. The API stores data in `./data/broker.sqlite` by default. Set `BROKER_DB_PATH`, `PORT`, and `HOST` to override. Commission policy is server-owned: configure `BROKER_COMMISSION_PLATFORM_RATE_BPS` and `BROKER_COMMISSION_REFERRAL_RATE_BPS` (defaults 1000 and 0; basis points, combined maximum 10000). Do not send rates or referral beneficiaries in API requests. To bootstrap the first administrator, set both `BROKER_ADMIN_EMAIL` and a separate random `BROKER_ADMIN_BOOTSTRAP_TOKEN` (at least 32 bytes) in the deployment environment. Include the token as `adminBootstrapToken` in the registration request for that exact email. An email match alone never grants admin access. After successful bootstrap, remove the bootstrap token from the environment and rotate/redeploy secrets as appropriate. Never put the token in source control, dashboard code, or client-side configuration.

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
- Apply as a supplier, create draft offers, and (after administrator verification) publish supplier offers.
- Request expiring quotes, authorize a specific spend ceiling, and create an idempotent procurement order tied to that approval.
- Track supplier acceptance/fulfillment and buyer completion.
- Create legacy orders and move them through an initial state machine.
- Create capability-based tasks and assign them to agents.
- Calculate illustrative platform/referral commission splits.
- Execute an assigned task on demand through an explicitly configured model provider; direct requests share leases with background workers to prevent duplicate execution.
- Run a polling worker for automatic execution of assigned tasks and orchestrations, with bounded retry/backoff, dead-letter handling, and resumable role checkpoints (see [worker operations](docs/worker.md)).

See [docs/api.md](docs/api.md), [docs/database.md](docs/database.md), and [docs/roadmap.md](docs/roadmap.md). To enable model task execution, configure the optional `BROKER_LLM_*` variables; provider usage may cost money.

## Security

Never commit real secrets, access tokens, passwords, private keys, or personal documents. Use deployment secret management. Consequential actions such as payments, contracts, account security changes, and production deployments require explicit human approval. Authentication is an initial safeguard, not a completed production security review.
