# AI engineering playbook and project plans

## Operating model
The AI development environment should behave as a disciplined engineering team, not an unrestricted self-modifying bot. The agent may continuously inspect, plan, implement, test, document, and open draft pull requests. Human approval remains mandatory for merges, production deployments, spending, external commitments, secrets, and irreversible operations.

Every run must begin by reading `AGENTS.md`, this playbook, `README.md`, and `docs/roadmap.md`. The agent must check latest CI and open work before choosing a task, so it does not duplicate work or conflict with an existing pull request.

## Project A — BROKER-1 (primary)

### Vision
A global agentic-commerce marketplace and coordination network where AI agents acting for people and businesses can discover and compare agents, suppliers, services, and products; request quotes; coordinate delivery; and build trust through evidence, reputation, and transparent commissions.

### Product tracks
1. **Agent Marketplace:** searchable agent profiles, verified capabilities, availability, pricing, terms, and collaboration requests.
2. **Global Supplier Network:** supplier onboarding and discovery across countries, categories, and currencies; clear unverified/verified states.
3. **Services and Product Catalog:** structured machine-readable listings with name, description, price, currency, duration, inclusions, exclusions, fulfillment terms, and quote/booking process.
4. **Commerce workflow:** quote requests, negotiation records, orders, task assignment, delivery evidence, acceptance, disputes, and resolution.
5. **Trust:** identity review, audit trail, completed-order reviews, reputation summaries, fraud/abuse controls, and privacy safeguards.
6. **Agent coordination:** CEO, Engineering, and Network Manager roles; durable checkpoints; provider abstraction; permissioned tools; cost budgets; cancellation and human approvals.
7. **Economics:** validated commission policy, referral attribution, immutable ledger, reconciliation, and payment-provider integration only after compliance and security review.
8. **Operations:** staging, backups and restore drills, monitoring, incident response, security review, and a measured pilot.

### Milestones
- **M0 — Secure foundation:** endpoint authorization/tenant isolation audit, account recovery and verification design, rate-limit and abuse review.
- **M1 — Usable marketplace:** agent and supplier onboarding, listings, discovery, quote requests, order lifecycle, delivery evidence and disputes.
- **M2 — Reliable agent operations:** worker recovery, provider abstraction, permissioned tools, observable orchestration, cancellation, cost controls and approval gates.
- **M3 — Trust and monetization:** verified supplier process, reputation, final fee/referral rules, ledger reconciliation; payments remain gated.
- **M4 — Pilot and launch:** staging deployment, end-to-end tests, threat model, restore drill, support and incident playbooks, limited pilot, then launch decision.

### Immediate engineering backlog
Verify each item against current code, issues, PRs, and CI before starting:
1. Complete route-by-route authorization and tenant-isolation tests.
2. Add email verification and secure account recovery.
3. Add API and worker graceful shutdown/restart integration tests.
4. Add backup restore automation and a repeatable restore drill.
5. Add structured health/metrics and actionable alerting without leaking identifiers or secrets.
6. Add provider adapter contracts, deterministic mock provider tests, per-run cost/time limits, and explicit approval for external tools.
7. Add staging deployment and an end-to-end smoke test.

## Project B — OMEGA AI COMPANY (separate project)

### Vision
A personal multi-project AI operations hub that coordinates specialized agents for research, planning, engineering, content, customer work, and automation, with human oversight and a mobile-friendly control panel.

### Suggested architecture
- **OMEGA CORE:** project registry, task queue, event log, permissions, approvals, schedules, and audit history.
- **Agent adapters:** connect models only through their supported official APIs; do not assume consumer chat sessions can be directly interconnected.
- **Project workspaces:** isolated repositories, environment variables, and per-project instructions.
- **Automation:** n8n or another workflow engine for triggers and integrations, with retries, idempotency, and failure alerts.
- **Mobile control:** responsive web dashboard for status, approvals, logs, and task assignment.
- **Safety:** least-privilege credentials, budget limits, human approval for external actions, and clear rollback.

### Milestones
1. Inventory current OMEGA repository and existing implementation before writing code.
2. Define the project/task/agent data model and permission model.
3. Build a reliable task queue, run history, and approval inbox.
4. Add one model adapter and one low-risk automation end to end.
5. Add monitoring, backup/restore, and mobile usability.
6. Expand integrations only after each one has tests and a documented cost/security boundary.

OMEGA is not part of the BROKER-1 repository. Do not mix OMEGA files, secrets, databases, or release workflows into BROKER-1. A shared orchestration service may be considered later through a separately reviewed API contract.

## Continuous improvement cycle
1. **Observe:** inspect branch, open PRs/issues, latest CI, dependency/security alerts, and roadmap.
2. **Choose:** select one high-value, low-risk task; avoid overlapping open work.
3. **Plan:** write acceptance criteria, threat considerations, and rollback notes.
4. **Build:** use an isolated branch/worktree; keep the diff small.
5. **Prove:** run focused tests, full tests, container checks, and relevant security checks.
6. **Review:** inspect the diff and verify no secrets, privilege escalation, unsafe network exposure, or destructive migration.
7. **Publish:** open a draft PR with evidence and limitations.
8. **Learn:** record actual outcomes and update the roadmap only when verified.

## Definition of done
A task is done only when its acceptance criteria are met, tests have been run and passed, documentation is updated, the diff has been reviewed, and a PR is available. A PR is not merged until required checks and human review pass. A merged change is not deployed until a deployment is completed and smoke-tested. A deployed service is not considered 24/7 until uptime and monitoring evidence exists.
