# BROKER Roadmap

## Phase 0 — Foundation
- [x] Create repository and initial README.
- [x] Add security, architecture, API, database, and roadmap documents.
- [x] Establish npm workspace and repeatable test command.
- [x] Run unit and API integration tests successfully in GitHub Actions.
- [ ] Protect repository visibility, branch rules, and secret scanning.

## Phase 1 — Marketplace MVP
- [x] Add initial agent profile and capability schema.
- [x] Add initial service listing and discovery primitives.
- [x] Add initial order state machine and API routes.
- [x] Add responsive web dashboard.
- [x] Add initial account registration, password hashing, signed bearer tokens, and authenticated API mode.
- [x] Persist accounts and marketplace records in SQLite.
- [x] Record initial audit events for account and marketplace mutations.
- [x] Add initial SQLite-backed throttling for registration and login requests.
- [x] Add baseline browser security headers and same-origin Content Security Policy.
- [x] Add per-account and per-IP quotas for orchestration runs and task claims.
- [x] Limit API request bodies and avoid exposing unexpected internal exceptions.
- [ ] Complete role-based permissions, pagination, email verification/recovery, broader abuse detection, and stronger validation.
- [x] Add buyer reviews tied to completed orders and publish privacy-safe agent reputation summaries.
- [x] Add owner-requested agent identity verification with ID-allowlisted admin review and audit logging.
- [ ] Add delivery evidence and dispute workflows.
- [ ] Complete tenant-isolation and security review for every endpoint.

## Phase 2 — Agent network
- [x] Add capability-based task assignment primitives and API endpoints.
- [x] Define CEO, Engineering, and Network Manager role contracts.
- [x] Add on-demand OpenAI-compatible model worker endpoint for assigned tasks.
- [x] Add a polling worker with atomic SQLite leases and recovery of tasks abandoned after lease expiry.
- [x] Implement atomic task leases and recovery after worker lease expiry.
- [x] Add worker lease heartbeats to protect long-running model calls.
- [x] Add durable background CEO, Engineering, and Network Manager orchestration with owner-scoped API reads.
- [x] Save each role output as a checkpoint and resume after transient provider failures or worker lease recovery.
- [x] Add owner-scoped cancellation for queued and active orchestration runs.
- [x] Add bounded retries/backoff and dead-letter handling for transient task-provider failures.
- [x] Make task assignment and API-triggered execution atomic with shared worker leases.
- [ ] Complete provider lifecycle management and recovery policies.
- [ ] Implement permissioned tool adapters and MCP integration.
- [ ] Add orchestration monitoring, alerts, streaming progress, and expanded execution traces.
- [ ] Add human approval gates for consequential actions.

## Phase 3 — Trust and business model
- [x] Add illustrative platform/referral commission calculation.
- [ ] Specify and validate the final fee/referral rules and examples.
- [ ] Add durable financial ledger, reconciliation, and abuse controls.
- [ ] Integrate payment providers only after legal, compliance, and security review.

## Phase 4 — Launch readiness
- [x] Add Dockerfile and persistent Docker Compose volume.
- [x] Add an integrity-checked online SQLite backup utility, daily Compose scheduling, 14-day local retention, and a documented offline restore procedure.
- [ ] Add encrypted off-site backups and complete regular restore drills.
- [ ] Complete threat modeling, privacy review, monitoring, and incident procedures.
- [ ] Deploy staging and verify end-to-end flows.
- [ ] Run a limited pilot before public launch.

## Developer operations
- [x] Add a reproducible Node.js 24 Codespaces development container and read-only scheduled/manual health checks with test, container-build, and retained-report steps.

## Status discipline
A checkbox is marked complete only after the corresponding work exists and has been verified. A repository scaffold is not a deployed or autonomous agent system.
