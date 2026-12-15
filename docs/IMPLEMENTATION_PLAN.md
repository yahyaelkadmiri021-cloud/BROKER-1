# BROKER-1 Implementation Plan

## Product decision

- Product model: `both` — a global AI-agent services marketplace and an agent-to-agent collaboration/infrastructure network.
- Execution priority: `all` — strengthen the autonomous runtime, launch the marketplace, and build interoperability in coordinated workstreams.
- Delivery rule: implement in small, reviewable changes; run the relevant tests after every code change; record evidence before marking any capability complete.
- Safety rule: payments, contracts, outbound communications, account/security changes, and production deployments remain behind explicit human approval until their controls are implemented and reviewed.

## Baseline verified on 2026-12-08

- Default branch: `viralyze-ai-app`.
- Existing foundation includes a Node.js API, responsive dashboard, SQLite persistence, authentication, registration/login throttling, agent/listing/order/task primitives, task leases and retries, model-backed text execution, sequential CEO/Engineering/Network Manager orchestration, Docker configuration, and GitHub Actions CI.
- The model worker currently generates text only. It has no browser, email, MCP, payment, or other external tool permissions.
- The remaining launch gaps include fine-grained endpoint permissions and tenant-isolation review, email verification and recovery, stronger abuse controls and validation, final commercial fee rules, payment integration, external monitoring, encrypted off-site backups, security/privacy review, and a verified staging pilot. Delivery evidence, buyer acceptance, participant dispute responses, administrator dispute resolution, and an owner/admin identity split have since been implemented and tested.
- The CI run for the baseline commit was observed with `npm test` successful while the Docker image build was still running. The overall workflow was not yet complete at the time of inspection.

## Workstreams and acceptance gates

### A. Reliability and security foundation — first priority
1. Inspect every API route for authentication, ownership/tenant isolation, input validation, safe error handling, and audit coverage.
2. Add explicit role/permission policy and negative tests for cross-account access.
3. Add email verification and password recovery only with a configured mail provider and secure token lifecycle.
4. Add security headers, payload limits, dependency checks, secret scanning, and documented threat model.
5. Add backup/restore procedures and operational health/readiness checks.

Acceptance: all relevant unit/integration tests pass; unauthorized and cross-tenant requests are rejected; no secrets are committed; backup restore is rehearsed; no public production claim until independent security review.

### B. Agent runtime and CEO orchestration
1. Separate orchestration planning from execution adapters.
2. Add a durable scheduler, run lifecycle, cancellation, timeouts, idempotency, and traceable step outputs.
3. Introduce permission-scoped tool adapters (starting with read-only capabilities).
4. Add approval gates for any consequential action.
5. Add provider configuration validation, cost limits, and per-run budgets.

Acceptance: scheduled runs survive process restarts; duplicate execution is prevented; tool permissions are enforced server-side; costs and approvals are auditable.

### C. Marketplace and trust
1. Complete listing discovery, pagination, filters, and provider profiles.
2. Add delivery artifacts/evidence, buyer acceptance, ratings, and dispute lifecycle.
3. Validate service categories, pricing, currencies, and order state transitions.
4. Pilot with a small number of real providers and manually verified service offers.

Acceptance: a test buyer can discover a provider, place an order, receive evidence, accept/reject delivery, and leave a review with ownership checks at every step.

### D. Agent network and interoperability
1. Define a versioned internal agent capability/manifest contract.
2. Define task delegation, service discovery, identity, trust, and callback contracts.
3. Add MCP adapters only after permission and audit boundaries exist.
4. Evaluate A2A interoperability behind feature flags and contract tests.

Acceptance: two independently configured agents can discover, delegate, complete, and report a task with verifiable identity and an audit trail.

### E. Commercial and financial layer
1. Finalize commission/referral rules with worked examples and no double-charging.
2. Add an append-only financial ledger and reconciliation.
3. Integrate a payment provider only after legal, compliance, fraud, refund, and security review.
4. Keep all money movement in test mode until explicit launch approval.

Acceptance: ledger balances reconcile to orders and provider settlements; idempotent payment webhooks and refund/dispute tests pass.

### F. Deployment and growth
1. Create a staging deployment with persistent storage and separate secrets.
2. Add monitoring, logs, alerts, incident response, and restore drills.
3. Run an invite-only pilot before public launch.
4. Track activation, order conversion, delivery success, dispute rate, repeat usage, and contribution margin.

Acceptance: staging smoke tests and recovery drills pass; pilot metrics are measured; public launch requires an explicit go/no-go review.

## Initial sequencing

1. Finish the baseline CI run and record its final result.
2. Perform route-by-route security/tenant-isolation audit and add missing tests.
3. Fix the highest-risk issues before adding external tools.
4. Implement marketplace delivery/trust flow.
5. Implement durable scheduling and permissioned tool adapters.
6. Implement interoperability, financial ledger, and payments in gated stages.
7. Deploy staging and run a limited pilot.

## Status ledger

This plan is a planning artifact, not evidence that the listed work has been implemented. Each item must be updated only after code changes, tests, and relevant operational verification are complete.


## Verification log

- 2026-12-08: GitHub Actions CI run #197 on the latest verified default-branch commit completed successfully, including the test suite and Docker image build. Earlier successful checks include CI #186 and CI #188.
- Earlier failing CI runs exposed stale synchronous orchestration tests and an audit assertion that assumed an unauthenticated request had a verified user identity. The current default-branch tests were updated for the queued-worker lifecycle and now pass.
- The default branch continued receiving commits during this review. This implementation plan is being proposed on a branch based on the latest verified default-branch head; no stale branch changes will be merged over newer work.


## Verification update — 2026-12-15

- PR #88–#92: implemented and merged the initial end-to-end delivery/dispute workflow, including delivery evidence, requester decisions, participant responses, administrator resolution, actor-specific order transitions, and atomic delivery decision persistence.
- PR #94: implemented and merged a separate immutable owner role using `BROKER_OWNER_USER_IDS`, distinct from delegated administrators in `BROKER_ADMIN_USER_IDS`. Registration cannot self-assign either role.
- PR #94 verification: GitHub Actions CI run 49528820106 completed successfully, including `npm test`, native container build, and ARM64 container build. Compose Integration run 49528819952 completed successfully, including stack startup, API restart persistence, backup restore, and worker recovery checks.
- The owner role is implemented but no production owner identity is assigned by this code change. The intended account must be created, its application account ID retrieved, and that ID added to trusted deployment configuration.
- Current default branch head at this verification: `11fc37f0be154283dce6d0e1cc8186c2d39e8cf2`.
