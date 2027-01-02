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
- [ ] Complete role-based permissions, email verification/recovery, broader abuse detection, and stronger validation.
- [x] Add bounded, deterministic pagination to agent and listing discovery APIs while preserving legacy responses when pagination is omitted (PR #161; CI and Compose integration passed).
- [x] Extend bounded, deterministic pagination to global supplier discovery, applying filters before pagination and preserving legacy responses (PR #163; CI, native/ARM64 builds, and Compose integration passed).
- [x] Add buyer reviews tied to completed orders and publish privacy-safe agent reputation summaries.
- [x] Add owner-requested agent identity verification with ID-allowlisted admin review and audit logging.
- [x] Separate immutable deployment-configured owner identity from delegated administrators; client registration cannot assign privileged roles.
- [x] Add delivery evidence, requester acceptance/dispute decisions, participant responses, and administrator dispute resolution with atomic persistence.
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
- [x] Expose sanitized in-process AI provider lifecycle states, bounded failure counts, and recovery after a successful request (PR #164; runtime state resets on process restart).
- [ ] Complete durable provider health checks, outage recovery policies, monitoring, and alerts.
- [ ] Implement permissioned tool adapters and MCP integration.
- [x] Add owner-scoped read-only orchestration execution traces with allowlisted lifecycle fields, per-role durations, persisted 500-event retention, and sensitive-output redaction (PRs #165–#167; CI, native/ARM64 builds, and Compose integration passed).
- [ ] Add broader orchestration monitoring, alerts, and streaming progress.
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

## Recent verified progress — 2026-12-15
- PR #88–#92 implemented the dispute lifecycle: administrator resolution, participant responses, actor-specific order transitions, and atomic delivery acceptance/dispute creation. The corresponding CI and Compose integration runs passed before merge.
- PR #94 added the distinct `BROKER_OWNER_USER_IDS` owner allowlist, separate from `BROKER_ADMIN_USER_IDS`; its CI and full Compose integration passed before merge. The intended production owner account still must be provisioned and its account ID entered in deployment configuration.
- The repository remains a development MVP: email verification/recovery, full endpoint-by-endpoint tenant-isolation review, staging deployment, external monitoring, payments, and a real-provider pilot remain incomplete.

## Recent verified progress — 2026-12-18
- PR #168 completed orchestration trace retention across cancellation and SQLite worker-lease recovery, added an explicit `worker_recovered` trace event, and tested both paths. CI, native/ARM64 builds, and Compose integration passed.
- PR #166 completed the structured orchestration lifecycle sequence by adding worker-claimed, started, per-role checkpointed, completed, failed, and dead-lettered events. It extended the owner-scoped trace allowlist and added success/failure redaction tests. CI, native/ARM64 builds, and Compose integration passed.
- PR #167 enforces the 500-event trace-history ceiling at write time in worker and role-runner updates, not just in API serialization; regression tests prove the persisted history stays capped. CI, native/ARM64 builds, and Compose integration passed.
- PR #164 added sanitized provider lifecycle states (`configured`, `available`, `degraded`, `disabled`), bounded failure counts, and recovery after a successful request. CI, native/ARM64 builds, and Compose integration passed; provider status remains process-local.
- PR #165 added owner-scoped orchestration traces with allowlisted lifecycle events, per-role timing, bounded history, and tests proving cross-owner denial and redaction of prompts, outputs, and provider/model identifiers. CI, native/ARM64 builds, and Compose integration passed. PR #166 completed explicit worker-claimed, started, per-role checkpointed, completed, failed, and dead-lettered events with ordered trace tests. PR #167 enforces the 500-event retention limit in persisted run history. Broader monitoring, alerts, and streaming remain open.
- PR #161 added opt-in bounded pagination (`limit`/`offset`) to agent and listing discovery, stable source ordering, validation errors for invalid bounds, API tests, and API documentation. CI (including native and ARM64 container builds) and Compose integration passed; the integration verified API restart persistence, SQLite backup restoration, and worker recovery. The PR was squash-merged into `viralyze-ai-app`.
- PR #162 documented pagination for AI-agent clients in `llms.txt`. PR #163 extended the same contract to `/api/v1/suppliers`, with filter-first deterministic ordering, invalid-bound validation, regression tests, and API documentation. CI and Compose integration passed, including native/ARM64 builds, API restart persistence, SQLite backup restoration, and worker recovery; both PRs were squash-merged.

## Recent verified progress — 2026-12-25

- PR #197 was merged on 2026-12-25 as `afddcf7b83db980f95062a5092e57522707b5e59`. It added a deterministic provider lifecycle policy (`apps/api/src/provider-lifecycle.js`): `configured` / `available` / `degraded` / `disabled` states, transient vs permanent failure classification, a bounded permanent-failure circuit with supervised probe recovery, and credential-free whitelisted provider metadata. Local `npm test` ran 283 tests with 0 failures (API 204, core 27, autonomous-dev scripts 52); GitHub Actions CI run [51843910756](https://github.com/yahyaelkadmiri021-cloud/BROKER-1/actions/runs/51843910756) and Compose Integration run [51843910775](https://github.com/yahyaelkadmiri021-cloud/BROKER-1/actions/runs/51843910775) both passed on the PR head `e61a6234754ec511fa522fdfcd2ed513a0c6b45b` before merge.
- Remaining provider work is unchanged and unchecked: durable cross-process health aggregation, external health probes, monitoring and alerts, and live adapter connectivity (unproven at the $0 budget) stay open.

## Status discipline
A checkbox is marked complete only after the corresponding work exists and has been verified. A repository scaffold is not a deployed or autonomous agent system.
## Recent verified progress — 2026-12-22
- PR #187 replaced floating-point commission fee multiplication with exact BigInt integer arithmetic while preserving basis-point validation and floor rounding. Its tests cover ordinary splits, maximum-safe-integer amounts, conservation of the order amount, and combined-rate rejection. The change is limited to deterministic commission calculation; it does not create ledger postings, move funds, or integrate payments. PR CI and Compose Integration passed before merge.
- PR #170 added a distinct sanitized provider_timeout error code and keeps timeout failures within the existing bounded retry/backoff/dead-letter policy. A regression test verifies retryability and that nested timeout details are not exposed. CI and Compose Integration passed before merge.
- PR #189 remains an open draft test-only change for zero-value and full-rate commission boundaries, stacked on the commission implementation branch. It is not marked complete here and should be reviewed/rebased deliberately before merge.

## Recent verified progress — 2026-12-27
- PR #212 was squash-merged as `04812fdf35dba87519f5e249f86da27d0d76109f`. It validates timezone-aware RFQ creation and mutation timestamps, keeps `validUntil` optional but validated when supplied, and requires bounded non-empty actor IDs for quote/lifecycle events.
- PR #212 CI run #2432 and Compose Integration run #146 both completed successfully on the reviewed head `b0ccd39436de77de7ee3e7cea19c2fcbcb8ca7ea` before merge. This is core-level validation only; it does not add API routes or durable RFQ storage.
- The RFQ API/persistence integration and endpoint-by-endpoint tenant-isolation review remain incomplete.
