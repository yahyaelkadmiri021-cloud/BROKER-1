# ADR: Cloud runtime architecture for BROKER-1

- Status: Proposed; no hosting provider selected
- Date: 2026-12-14
- Scope: API, background worker, persistence, and free-tier deployment constraints

## Context

The current application is not a stateless web-only service:

- The API and worker are separate Node.js processes.
- The worker is a long-running polling loop; it claims tasks, renews leases, writes results, and reports heartbeats.
- Both processes must use the same durable SQLite database file through `BROKER_DB_PATH`.
- The storage adapter uses Node's `node:sqlite` `DatabaseSync` API and synchronous filesystem access.
- Docker Compose currently supplies the shared `broker_data` volume for API, worker, and backups.

A successful GitHub Actions test/build or a static website response does not provide an always-on API, shared persistent storage, or a running task worker.

## Decision

Do not deploy the current API/worker unchanged to a serverless runtime or claim a free 24/7 deployment until all runtime and storage requirements are proven.

Do not treat Cloudflare Workers + D1 as a drop-in replacement:
- Workers do not run this Node process as a permanent polling daemon.
- D1 is accessed through a service binding/API, not as the same local SQLite file opened by `DatabaseSync`.
- The current synchronous store and shared-file assumptions must be replaced, not hidden behind a deployment setting.

Two viable architecture tracks remain:

### Track A — persistent Node host

Use only if a provider offers, within its confirmed free quota:
1. A continuously running Node-compatible API process.
2. A continuously running worker process.
3. A durable disk/volume accessible to both processes, with supported SQLite locking/WAL semantics.
4. Backup storage and a tested restore path.
5. Explicit quota, sleep, bandwidth, CPU, and storage limits that fit the expected workload.

No such provider is currently verified or configured for this repository. A free tier that sleeps or lacks persistent shared disk does not meet this track.

### Track B — serverless/event-driven redesign

If no qualifying persistent free host exists, redesign before deployment:
1. Replace direct `DatabaseSync` usage with an asynchronous storage contract.
2. Port records, leases, rate limits, and heartbeat operations to a managed database with explicit transaction/concurrency guarantees.
3. Replace the permanent polling loop with queue/event-driven task execution and bounded scheduled recovery.
4. Make task execution idempotent across retries and duplicate delivery.
5. Rework backup, restore, migrations, and health reporting for the selected platform.
6. Run integration tests against the actual database/runtime, not only mocks.

A D1/Workers implementation is a separate adapter and worker redesign project; it is not a configuration-only change.

## Non-goals

- No provider account creation, billing activation, paid trial, card requirement, or quota increase.
- No production secrets in GitHub or source files.
- No model API calls or supplier/customer outreach.
- No merge or deployment approval is implied by this ADR.

## Required evidence before calling the service production-ready

- API and worker run on the selected platform for a measured soak period.
- A task is created, claimed, executed, and completed across the real API/worker boundary.
- Worker restart and lease-expiry recovery are demonstrated.
- Concurrent API/worker access and database locking are tested.
- Backup integrity and restore are demonstrated using a separate test database.
- Health/alerting, log retention, quotas, and failure behavior are documented.
- Authentication, authorization, abuse controls, and security review gates are closed.

## Current conclusion

The repository is testable and container-buildable, but it does not currently have a verified always-on host or cloud database. Keep deployment status as **not deployed / no verified 24-7 runtime** until the evidence above exists.
