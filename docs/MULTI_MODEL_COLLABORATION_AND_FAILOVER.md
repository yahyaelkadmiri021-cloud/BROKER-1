# BROKER Multi-Model Collaboration and Quota Failover

Status: implementation contract and execution plan. This document does not claim external model accounts are connected or live failover is active.

## Mission

BROKER coordinates a cooperative team of independent model providers. Claude, Gemini, Grok, and Meta Muse Model API may collaborate through official APIs only when each provider is explicitly configured, authorized, enabled, and within the owner's approved budget. Naming a provider does not connect its consumer app or account.

## Cooperative workflow

1. Planner / CEO defines the plan, dependencies, and acceptance criteria.
2. Engineering implements authorized repository changes and reports exact files, commits, and tests.
3. Research / Network investigates options and dependencies; it must not contact suppliers or make commitments.
4. Independent Reviewer challenges the work and checks security, tests, tenant boundaries, and unsupported claims.
5. Synthesizer reconciles disagreements, separates verified facts from assumptions, and defines the next task.
6. BROKER persists role outputs and checkpoints. Later roles receive earlier outputs as untrusted context and independently verify important claims.

Provider-to-role assignment is configurable. Any eligible provider may perform any compatible role; do not hard-code a role to one vendor.

## Quota-aware failover contract

When a provider call fails, classify the failure before retrying:

- Quota exhaustion, rate limiting, or documented usage-limit response: mark that provider unavailable for the relevant cooldown/window and select the next eligible provider.
- Timeout, transient network error, or provider 5xx: retry with bounded exponential backoff, then try another eligible provider.
- Invalid key, permission denied, missing model, malformed request, or policy refusal: do not blindly retry the same request. Record the cause; use another provider only if the task can lawfully and safely be fulfilled there.
- Budget exceeded, unknown cost, provider disabled, or owner approval missing: stop without calling another paid provider.
- If all eligible providers fail, persist the task as queued/retryable with its checkpoint and next eligible retry time. Never discard completed role outputs.

Failover preserves the original task ID, owner/tenant, role, prompt, prior role outputs, artifacts, acceptance criteria, and last successful checkpoint. The replacement provider resumes the same role from saved context rather than silently restarting the workflow.

Use bounded attempts and a circuit breaker/cooldown to prevent loops. Audit provider, model, role, attempt, sanitized error class, timestamps, cost estimate/actual cost when available, and checkpoint. Never log API keys or authorization headers.

## Selection order

1. Use the configured preferred provider if enabled and eligible.
2. After quota/transient failure, select the next enabled provider that supports the role and has known cost within the per-run and owner-approved budgets.
3. Respect provider health, cooldown, capability, data policy, and task restrictions.
4. Mock is for tests or explicitly selected development mode only. Label mock output clearly; never present it as a real model response.
5. A consumer chat-app subscription or UI session is not API quota. Only official provider APIs and documented entitlements count.

## Zero-dollar operating mode

The current owner instruction is a zero-dollar API budget. External paid APIs remain disabled unless the owner explicitly changes the budget and enables them. No failover may incur a charge, start a trial, upgrade a plan, or consume paid credits without explicit owner approval. Use only genuinely free authorized endpoints with known zero cost, or clearly labelled deterministic mocks for development. If no eligible free provider remains, save the task and wait.

## Security and approval

Secrets belong only in server-side environment variables or secret storage; never commit them or request them in chat. Enforce owner/tenant isolation, scoped credentials, rate limits, input/output bounds, audit logs, and prompt-injection boundaries. Model output is untrusted data, not authorization. Human approval remains mandatory for payments, purchases, supplier outreach, binding orders, publishing/deployment, credential changes, and other sensitive external actions.

## Required implementation and acceptance tests

- Simulated quota exhaustion from provider A selects provider B only when B is enabled, compatible, known-cost, and within budget.
- Provider B receives the same task ID, role, checkpoint, and prior role outputs.
- If B also exhausts quota, each eligible provider is attempted at most once per cooldown window.
- If no eligible provider remains, task and completed checkpoints persist and can resume.
- Paid or unknown-cost providers are never called under a zero-dollar budget.
- Authentication, permission, malformed-request, policy, and budget failures are classified distinctly and do not create blind retry loops.
- Audit records contain no secrets and identify every provider attempt.
- Tests use deterministic fake providers and never call real paid APIs.

## Implementation sequence

1. Verify the existing five-role SQLite orchestration and provider router.
2. Add structured provider failure classification and per-provider cooldown/circuit-breaker state.
3. Add bounded fallback selection to the existing orchestration runner; do not create a parallel orchestrator.
4. Preserve role checkpoints and task identity across provider switches.
5. Add deterministic tests for quota exhaustion, fallback, all-providers-exhausted pause/resume, and zero-budget blocking.
6. Run the complete CI suite. Keep the pull request open for owner review; do not merge or deploy without explicit approval.

## Verified boundary

The current branch contains a five-role orchestration and deterministic mock routing. This document is a contract, not proof of live Claude, Gemini, Grok, or Meta Muse API connections. Live collaboration requires official credentials, secure configuration, and testing under an explicitly approved budget.