# 24-hour launch-readiness sprint

## Objective

Produce a verifiable **private pilot candidate** for BROKER-1 within one focused 24-hour engineering window. This is not a promise of public production launch. The current README explicitly says the platform is not production-ready.

## Non-negotiable constraints

- $0 only: no paid APIs, hosted services, subscriptions, credits, or card trials.
- No production deployment, public exposure, payments, customer onboarding, real personal data, or financial transactions.
- No merge, release, or irreversible action without the owner's explicit approval.
- Do not add credentials or secrets to the repository.
- Keep all changes on this sprint branch and open draft PRs for review.
- Do not claim tests passed unless a CI run for the exact commit proves it.

## Work sequence

### Hour 0–2: baseline and reproducibility
- Record current branch/commit and open PR dependencies.
- Run the complete existing CI test suite and native container build.
- Capture failures and distinguish code failures from environment/quota/network failures.
- Verify the commission test changes are included and covered by CI.

### Hour 2–6: critical correctness and isolation
- Review registration/login, authorization boundaries, owner/admin allowlists, and tenant-scoped reads/writes.
- Add focused regression tests for any confirmed defect; do not change auth policy or secrets without approval.
- Review order/delivery/dispute transitions and idempotency boundaries.
- Check API request validation, error redaction, rate limiting, and pagination limits.

### Hour 6–10: marketplace pilot flows
- Verify account creation and login in a local/test environment.
- Verify agent registration/discovery, supplier discovery, listing creation/search, order creation, delivery evidence, acceptance/dispute, and audit history.
- Verify commission calculations remain illustrative only; no funds are moved.
- Verify AI task execution is disabled unless a zero-cost, explicitly configured provider is independently confirmed.

### Hour 10–14: operational safety
- Validate Docker build and private localhost-only Compose defaults.
- Inspect backup integrity checks and perform a non-production restore drill if the environment permits.
- Document worker start/stop, retry/dead-letter behavior, health checks, and recovery steps.
- Do not provision infrastructure or expose ports publicly.

### Hour 14–18: security and privacy gate
- Review threat model, data minimization, logging/redaction, registration abuse controls, and tenant isolation.
- Record unresolved email verification/recovery, abuse detection, monitoring/alerting, and security-review gaps.
- Do not accept real identity documents, passwords, payment details, or customer production data in the pilot.

### Hour 18–22: verification
- Run all tests and container checks on the final sprint head.
- Require green CI for the exact head commit.
- Review every changed file and ensure no secrets, paid integrations, or unsafe deployment changes.

### Hour 22–24: release decision
- Prepare a private pilot checklist and rollback/backup notes.
- Classify outcome as: pilot candidate, blocked, or not ready.
- Public launch is prohibited unless all security, legal, privacy, operational, and human-review gates are separately approved.

## Current known blockers from repository documentation

- Full fine-grained role permissions and endpoint-by-endpoint tenant-isolation review are incomplete.
- Email verification and password recovery are not implemented.
- Broader abuse detection is incomplete.
- Durable provider health checks, monitoring, and alerts are incomplete.
- Real payment integration is intentionally absent.
- Encrypted off-site backups and completed restore drills are outstanding.
- Threat modeling, privacy review, incident procedures, staging E2E, and limited pilot are outstanding.
- The current autonomous maintenance workflow is read-only: it runs tests, scans, proposes tasks, and builds a container; it does not generate or apply code changes.

## Definition of done

A private pilot candidate requires:
1. Exact-head CI green for tests and container build.
2. Critical marketplace flows verified in a non-production environment.
3. No unresolved critical/high security finding.
4. Backup and restore procedure verified.
5. Clear operator runbook, limitations, and rollback instructions.
6. Explicit owner approval before any deployment or external exposure.

If any gate cannot be verified in the available free environment, mark it blocked rather than weakening the gate.
