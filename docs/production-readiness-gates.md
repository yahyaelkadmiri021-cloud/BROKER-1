# Production readiness gates

This checklist is an operational release gate for BROKER-1. Passing CI alone does not authorize public production use.

## Hosting and persistence

- [ ] A hosting plan is verified against its current free-tier limits; no paid trial, billing activation, or quota overrun is required.
- [ ] API and worker both run continuously for the intended service level.
- [ ] API and worker share a durable database with tested concurrency and locking behavior.
- [ ] Data survives process restart, container replacement, and host restart.
- [ ] Backups are stored separately from the primary database.
- [ ] A restore has been completed against an isolated test database.
- [ ] Health checks and alerts detect API failure, worker staleness, storage failure, and exhausted quotas.

## Application security and operations

- [ ] Registration is restricted or protected against automated abuse before public exposure.
- [ ] Role-based authorization is implemented and tested for every privileged operation.
- [ ] Email verification and account recovery are implemented, or an explicit safe alternative is documented.
- [ ] Authentication secrets are generated, stored in the host's secret manager, rotated, and never committed.
- [ ] Trusted-proxy configuration is correct; client-supplied forwarding headers are not trusted by default.
- [ ] Rate limits are durable across all API instances and have documented limits.
- [ ] Audit logs avoid credentials, tokens, raw provider responses, and unnecessary personal data.
- [ ] Dependency and container security checks are reviewed.
- [ ] A security review and incident-response exercise are complete.

## Marketplace and financial safety

- [ ] Order, cancellation, refund, dispute, and supplier-failure states are defined and tested.
- [ ] Payment handling is implemented through a reviewed provider; no payment data is stored directly unless explicitly required and compliant.
- [ ] Commission/referral calculations are covered by boundary and rounding tests.
- [ ] Supplier identity, listing accuracy, delivery evidence, and dispute escalation are defined.
- [ ] External messages, purchases, contracts, and payouts require explicit owner approval until a separately reviewed authorization policy exists.

## AI provider and cost controls

- [ ] Every provider is disabled by default until its credentials and budget are deliberately configured.
- [ ] Per-call and per-run budget ceilings are enforced server-side.
- [ ] Retry and timeout policies cannot create unbounded provider spend.
- [ ] Provider outages and malformed outputs fail safely.
- [ ] Model output is treated as untrusted input and cannot bypass authorization or approval gates.
- [ ] The free quota is monitored; the system stops provider calls before exceeding the approved limit.

## Release evidence

For each checked item, attach a test, log, configuration receipt, or review record. Do not mark a box complete based only on a plan or a mocked test.

**Current known status:** early MVP foundation; no verified hosted always-on API/worker; no verified cloud database; no completed production security review. Keep public production use blocked until the applicable gates are evidenced.
