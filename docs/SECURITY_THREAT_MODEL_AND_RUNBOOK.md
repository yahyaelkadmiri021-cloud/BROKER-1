# BROKER Security Threat Model and Incident Runbook

Status: baseline for review; not a certification or proof that production controls are deployed.

## 1. Security objectives

BROKER must preserve:
- Confidentiality of user data, supplier credentials, model prompts, API keys, and commercial terms.
- Integrity of catalog data, quotes, commissions, agent identities, task state, and audit events.
- Availability of the API, worker, database, and agent workflows.
- Separation between tenants, agent owners, suppliers, and platform operators.
- Human control over irreversible, financial, public, or externally visible actions.

## 2. Assets and trust boundaries

### Assets
- Authentication secret, password hashes, session/bearer tokens, and provider API keys.
- User, tenant, agent, supplier, listing, quote, order, task, and orchestration records.
- Provider prompts, outputs, usage/cost data, and checkpoints.
- SQLite database, backups, container images, source repository, CI credentials, and deployment configuration.
- Approval records and immutable evidence of sensitive actions.

### Trust boundaries
1. Public client -> API edge.
2. Authenticated user -> tenant-scoped application services.
3. BROKER orchestrator -> model provider adapters.
4. Model output / retrieved content -> deterministic policy and validation layer.
5. BROKER -> supplier, logistics, payment, email, and other external systems.
6. Developer workstation -> GitHub, CI, registry, and production environment.

Treat all model output, repository text, uploaded files, supplier descriptions, and external API responses as untrusted data. None of these may grant permissions or authorize tools.

## 3. Threat register and mandatory controls

| Threat | Required control | Verification |
|---|---|---|
| Unauthenticated access / owner spoofing | Require authentication on every non-public API route; derive owner and tenant only from verified claims; reject body-supplied owner IDs as authorization | Integration tests for missing, invalid, expired, and cross-tenant tokens |
| Privilege escalation | Explicit roles and permission checks for owner/admin actions; deny by default | Role matrix tests for every privileged route |
| Tenant data leakage | Apply tenant scope in every query and mutation; avoid unscoped collection dumps | Two-tenant negative tests |
| Prompt injection | Treat model output as data; structured tool schemas; policy checks outside model; no model-authored shell execution | Adversarial prompt and tool-boundary tests |
| Secret disclosure | Secret manager/environment only; redact logs; scan commits and CI artifacts; rotate exposed keys | Secret scanning and redaction tests |
| Paid API surprise | Zero-dollar default, hard per-run ceiling, no paid fallback, provider preflight before network call | Fake-provider tests prove zero-budget calls are blocked |
| Provider outage/quota exhaustion | Bounded retries, circuit breakers, durable checkpoints, pause when no eligible provider remains | Simulated 429/5xx/outage tests |
| SSRF / malicious provider URL | Fixed provider endpoints or strict HTTPS host allowlist; no arbitrary endpoint from user/model input | URL validation tests |
| Request flooding / resource exhaustion | Body and output bounds, request timeouts, per-IP and per-tenant quotas, bounded queues | Load and abuse tests |
| Replay / duplicate commerce actions | Idempotency keys, uniqueness constraints, state machine validation, transaction-level approval | Concurrent duplicate-request tests |
| Supply-chain compromise | Lockfile, minimal dependencies, dependency audit, secret scan, code scanning, least-privilege CI tokens | CI security jobs and reviewed dependency updates |
| Data loss / corruption | Automated encrypted backups, retention policy, restore drills, SQLite integrity checks | Scheduled restore test and recorded evidence |
| Unsafe release | Staging, migration checks, health checks, rollback plan, owner approval | Release checklist; no auto-production deployment |

## 4. Non-negotiable authorization rules

- A request body field such as `ownerId`, `tenantId`, `role`, or `isAdmin` is never proof of identity or privilege.
- The authenticated principal must come from verified server-side token/session claims.
- Public endpoints must be explicitly allowlisted; all other `/api/v1/*` routes require authentication.
- Development proposal generation, provider configuration, task orchestration, audit access, and administrative functions require an owner/admin permission check.
- Every data access must include the authenticated tenant/owner scope unless the data is intentionally public.
- Missing auth configuration, weak secrets, unknown provider costs, and invalid policy state must fail closed.

## 5. Model-provider connection policy

- `registered`, `enabled`, `configured`, `reachable`, and `connected` are different states. The UI/API may report `connected` only after a successful authenticated handshake with the configured model and a verified response.
- A mock response must always be labelled as mock and must never count as provider connectivity.
- Keep all paid providers disabled while the owner budget is USD 0. No fallback may bypass this ceiling.
- API keys must be entered only into server-side secret storage. Never paste them into chat, source files, GitHub issues, PR comments, or logs.
- Consumer chat subscriptions and browser sessions are not API credentials.
- The Meta Muse Model API is separate from the Muse consumer app. Do not claim Muse-app connectivity unless a supported official connector handshake succeeds.
- Provider health checks must not send user prompts or incur charges; use documented zero-cost metadata endpoints where available. If no such endpoint exists, report `unknown` until an explicitly approved smoke test is performed.

## 6. Safe autonomous development lifecycle

1. Scan only repository paths on an explicit allowlist; exclude secrets, local data, build outputs, dependency caches, and generated artifacts.
2. Create a task with a bounded objective, allowed files, acceptance tests, and risk tier.
3. Ask a local or explicitly approved model for a patch proposal; model output is untrusted.
4. Validate patch paths, file types, size, syntax, and prohibited changes.
5. Apply only in a fresh isolated Git worktree; never edit the protected base branch.
6. Run only deterministic, allowlisted test commands. Never execute shell commands authored by a model.
7. Run secret scanning, dependency checks, tests, and static/security checks.
8. Require independent review for auth, tenant boundaries, payment, provider routing, secrets, migrations, and deployment code.
9. Open a draft PR with evidence and risk summary. Do not merge or deploy automatically.
10. Preserve checkpoints and logs; clean up the isolated worktree after recording the result.

Protected paths (authentication, authorization, payment, secret storage, deployment, CI permissions, database migrations) require explicit owner approval before application, even when a proposal is generated locally.

## 7. Availability, backups, and recovery

- Run API and worker as separately supervised processes with bounded restart policy and health/readiness checks.
- Use persistent storage for SQLite; enable WAL and verify backups are consistent.
- Backups must be encrypted, access-controlled, versioned, and stored separately from the primary host.
- Define recovery point objective (RPO) and recovery time objective (RTO) before launch; do not claim a recovery guarantee until restore drills demonstrate it.
- On database integrity failure: stop writes, preserve a forensic copy, restore the latest verified backup to an isolated location, run integrity and migration checks, then obtain owner approval before switching traffic.
- On provider outage: stop or queue tasks with checkpoints; do not spin in retry loops or silently switch to a paid provider.

## 8. Incident response

### Severity
- SEV-1: suspected credential compromise, cross-tenant data exposure, unauthorized payment/order, destructive production action, or sustained platform compromise.
- SEV-2: confirmed service outage, database corruption, provider routing bypass, or material abuse.
- SEV-3: isolated defect, degraded integration, or non-sensitive data inconsistency.

### First response
1. Stop the affected worker or integration; disable the compromised provider or credential.
2. Preserve relevant logs, audit events, timestamps, and affected commit/deployment identifiers. Do not expose secrets in the incident ticket.
3. Revoke/rotate compromised credentials in the provider's official console.
4. Restrict access and pause external actions, order transitions, and deployments.
5. Determine affected tenants, records, tasks, providers, and time window.
6. Restore from a verified backup if integrity or availability is affected.
7. Run regression and security tests before resuming.
8. Record root cause, impact, corrective actions, and owner sign-off.

### Credential compromise
- Revoke the credential immediately at its issuer.
- Replace it through secret storage, not Git.
- Search repository history, CI logs, artifacts, and application logs for exposure; rotate any downstream credential that may have been accessible.
- Never assume deleting a leaked file invalidates the leaked credential.

## 9. Release gate

A release is blocked until all applicable items are evidenced:
- [ ] Authentication required on all non-public routes; no request-body owner spoofing.
- [ ] Tenant isolation and role authorization tests pass.
- [ ] Provider zero-budget guard and no-paid-fallback tests pass.
- [ ] Secret scanning, dependency review, and code scanning pass.
- [ ] API/worker health, bounded retries, and queue recovery are tested.
- [ ] Backup restore and database integrity checks are demonstrated.
- [ ] Threat model and incident contacts/runbook are reviewed.
- [ ] Staging smoke tests and rollback procedure pass.
- [ ] Owner explicitly approves the exact production target and release.

## 10. Current known limitations

This document does not implement controls by itself. The repository still needs code-level authorization/tenant-isolation review, supply-chain scanning, backup/restore automation, request timeouts, provider readiness state, and production deployment evidence. The current local self-development endpoint returns proposal-only diffs and does not scan the repository or apply patches. No 24/7 availability is claimed for a local workstation runtime.
