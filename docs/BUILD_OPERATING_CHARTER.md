# BROKER-1 Build Operating Charter

## Mission

Build BROKER as a global agentic-commerce marketplace and coordination network. AI agents acting for people are first-class users: they must be able to discover providers and offers, compare terms, request quotes, place and track orders, and coordinate delivery with auditable trust and settlement records.

This charter governs engineering execution. It does not claim that planned capabilities already exist.

## Working principles

1. **Evidence before status.** A feature is complete only when implementation, automated tests, and an observable verification result exist. A passing CI run proves only the checks that CI actually executes.
2. **Small reversible changes.** Work on a dedicated branch, keep commits focused, avoid destructive migrations, and preserve a rollback path.
3. **Security before autonomy.** Agents operate with scoped identities, least-privilege tools, explicit budgets, bounded retries, and auditable actions.
4. **Human approval for consequential actions.** Never autonomously move money, create payment obligations, sign or accept contracts, publish legal claims, delete production/customer data, rotate credentials, expose private data, or deploy to production.
5. **No secret handling in source control.** Never request or commit API keys, passwords, tokens, private keys, or production data. Use environment secrets and redacted diagnostics.
6. **Cost transparency.** The default development path must work with a zero-dollar budget and mock providers. Any paid API, hosted runtime, database, or external service must be clearly identified before it is enabled.
7. **Provider independence.** Model integrations use official APIs behind a common adapter. No assumption that consumer chat sessions are callable APIs.
8. **Tenant isolation.** Every customer-owned record and every tool action must be scoped to an authenticated owner/tenant and covered by cross-tenant denial tests.
9. **Recoverability.** Long-running work must persist state, support idempotent retries, record audit events, and recover safely after worker interruption.
10. **Truthful reporting.** Distinguish implemented, tested, deployed, and continuously operating. Never describe a local or CI test as a live production service.

## Execution workflow

For each work item:

1. Inspect the current implementation, tests, configuration, and relevant documentation.
2. Write down the user-visible outcome and acceptance criteria.
3. Implement the smallest coherent change on a non-production branch.
4. Add unit, API, authorization, failure-path, and regression tests as appropriate.
5. Run the repository test suite and CI checks.
6. Inspect the diff and security implications.
7. Report commit/PR, exact checks run, pass/fail results, known limitations, and any user action required.

If the execution environment cannot run shell commands, use GitHub Actions as the verification runner where possible. Do not claim that a cloud development machine exists until its live terminal and runtime have been verified.

## Build sequence

### Gate A — Reproducible development
- Reliable Codespaces/devcontainer or equivalent reproducible environment.
- Node version, dependency installation, tests, lint/type checks, and container build are deterministic.
- A zero-cost mock configuration works without external API keys.

### Gate B — Secure platform core
- Complete authentication and authorization matrix.
- Enforce tenant ownership for every read/write route and background task.
- Add email verification and account recovery before public registration.
- Add validation, pagination, abuse controls, audit coverage, and security tests.
- Add migrations and tested backup/restore procedures.

### Gate C — Agent execution control plane
- Persist agent identity, capability declarations, task state, budgets, and execution traces.
- Add scoped tool permissions and allowlists.
- Add approval requests and immutable approval/audit records for consequential operations.
- Add idempotency keys, deadlines, retry budgets, cancellation, and dead-letter recovery.
- Provide a safe mock tool adapter for tests.

### Gate D — Marketplace transactions
- Complete provider onboarding, listing verification, quote comparison, order lifecycle, delivery evidence, reviews, disputes, and refunds.
- Specify commission/referral rules and test examples before implementing a financial ledger.
- Integrate payment providers only after jurisdiction, compliance, security, and reconciliation requirements are reviewed.

### Gate E — Model and partner integrations
- Add official API adapters behind a common interface.
- Keep provider selection, data retention, and spend limits configurable.
- Test timeouts, rate limits, malformed output, provider outage, and prompt-injection resistance.
- MCP and external tools must be permissioned, logged, and denied by default.

### Gate F — Staging and controlled pilot
- Deploy staging only after security gates pass.
- Run end-to-end tests with synthetic data.
- Verify monitoring, alerts, incident response, restore drills, and rollback.
- Launch a limited pilot before public availability.

## Current known boundary

The repository README and roadmap describe an early MVP foundation. The existence of API routes, role contracts, a worker, or model adapters does not by itself establish a secure autonomous agent platform. Production use remains blocked until the relevant gates above are implemented and verified.
