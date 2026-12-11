# BROKER Multi-Model Network — Architecture and Delivery Plan

**Status:** Provider adapters implemented for OpenAI, Anthropic Claude, Google Gemini, and xAI Grok; they remain disabled by default. Muse is a disabled placeholder pending verification of an official integration interface. Live credentials and end-to-end provider connectivity have not been configured or verified.
**Branch:** `feat/multi-model-orchestrator-design`
**Budget constraint:** USD 0 for external model/API usage at the initial stage.
**Product decision:** Automatic collaboration for reversible internal work; explicit owner approval for sensitive or externally consequential actions.

## 1. Objective

Create a provider-neutral orchestration layer inside BROKER-1 that can coordinate:
- OpenAI models (ChatGPT-family models through the OpenAI API)
- Anthropic Claude models
- Google Gemini models
- xAI Grok models
- Muse, only through a documented API, MCP server, webhook, or other supported integration exposed by the Muse product

The network coordinates model calls; it does not merge or share private consumer-app chat sessions. Each provider is an independently configured adapter. The current ChatGPT conversation is not itself an API endpoint; OpenAI API access is a separate integration and may have separate billing.

## 2. Current repository baseline

The default branch already has a Node.js API, SQLite persistence, a polling worker with durable leases/retries, model-backed text execution through an OpenAI-compatible endpoint, and a sequential CEO/Engineering/Network Manager orchestration. The existing orchestration is text-only: its documentation says it has no tools or external permissions. Reuse the existing queue, lease, retry, authentication, and audit foundations; do not create a second scheduler or a parallel database.

Relevant existing areas:
- `apps/api`: API, model client, worker, orchestration lifecycle, tests
- `packages/core`: domain primitives
- `agents/roles`: role contracts
- `docs/orchestration.md`, `docs/api.md`: current workflow contracts

## 3. Target architecture

```text
Owner / BROKER API
       |
       v
Multi-Model Orchestrator
  | task planner and policy
  | provider router
  | budget / quota guard
  | approval gate
  | trace and audit writer
  |
  +--> OpenAI adapter
  +--> Anthropic adapter (Claude)
  +--> Google adapter (Gemini)
  +--> xAI adapter (Grok)
  +--> Muse adapter (only if supported API/MCP/webhook is verified)
  +--> Local/mock adapter (zero-cost development and CI)
       |
       v
Shared task envelope + structured result
       |
       v
SQLite queue / existing worker leases / audit events
```

Keep this as a modular monolith initially. Provider adapters must be isolated modules implementing one common interface. No provider receives another provider's credentials or unrestricted access to BROKER data.

## 4. Provider adapter contract

Each adapter should implement:
- `id`, `displayName`, `capabilities`, `isConfigured()`
- `healthCheck()` that never reveals secrets
- `generate(request, options)` returning normalized text, structured output when supported, provider/model identifiers, usage metadata if supplied, latency, and a redacted request ID
- timeout, cancellation, bounded retry for transient failures, and normalized error classes

Initial adapters:
1. `mock`: deterministic, always available in tests; no network calls.
2. `openai-compatible`: reuse the existing model-client foundation where possible.
3. `anthropic`: official Messages API adapter, disabled without explicit credentials.
4. `google`: official Gemini API adapter, disabled without explicit credentials.
5. `xai`: official xAI API adapter, disabled without explicit credentials.
6. `muse`: do not invent endpoints. Implement only after the user supplies/validates official product documentation and the app exposes an authenticated integration method. Prefer MCP or signed webhooks where supported.

Provider configuration is environment/secret-manager based. Never store provider keys in SQLite, source files, browser storage, task prompts, logs, or GitHub. Never ask the user to paste secrets into chat.

Suggested environment variables (all optional):
- `BROKER_AI_ROUTER_ENABLED=false`
- `BROKER_AI_DEFAULT_PROVIDER=mock`
- `BROKER_AI_MAX_PROVIDER_CALLS_PER_RUN=0`
- `BROKER_AI_MAX_COST_USD_PER_RUN=0`
- `BROKER_AI_TIMEOUT_MS=30000`
- `BROKER_OPENAI_API_KEY=`
- `BROKER_ANTHROPIC_API_KEY=`
- `BROKER_GEMINI_API_KEY=`
- `BROKER_XAI_API_KEY=`
- `BROKER_MUSE_MCP_URL=` (only after verified support; secret auth configured separately)

Do not add real values to `.env.example`. Provider adapters must remain disabled when credentials are absent.

## 5. Zero-dollar operating mode

The initial default is **no paid external API calls**:
- CI and local development use the deterministic mock adapter.
- Router returns `provider_unavailable` rather than silently calling a paid API.
- External providers are disabled unless an owner explicitly configures them and sets a non-zero run budget.
- No automatic trial consumption, paid fallback, or hidden billing.
- Free quotas offered by third parties may change and must never be treated as guaranteed or unlimited.

This allows the orchestration architecture, routing, task persistence, approval policy, and tests to be developed at USD 0. It does not promise that five live commercial models can all be queried for free. Real multi-provider inference requires provider access and may incur charges.

## 6. Collaboration workflow

Use a configurable workflow rather than hard-coding brand names as roles:
1. Planner: converts the owner's goal into bounded subtasks and acceptance criteria.
2. Researcher: gathers evidence where an enabled provider/tool supports it; all claims carry source metadata.
3. Architect: proposes design and identifies dependencies.
4. Implementer: produces a patch proposal or task instructions; code execution is a separate sandboxed capability.
5. Reviewer: independently reviews the proposal and tests against acceptance criteria.
6. Synthesizer: resolves disagreements, records confidence and unresolved questions, and emits the final recommendation.

The router chooses providers by declared capability, availability, latency, configured budget, and policy. It must not assume one model is always superior. For important code changes, require at least one independent review when a second provider is available; otherwise label the review as single-provider.

Every run stores:
- run ID, owner ID, goal, policy version
- task graph and dependency edges
- provider/model selected per step
- prompt template/version and redacted input/output references
- timestamps, status, retry count, usage/cost if known
- structured findings, confidence, disagreement notes
- approval requests and decisions
- audit events and final outcome

Avoid storing unnecessary personal data. Add retention controls before production use.

## 7. Autonomy and approval policy

### May run automatically (reversible/internal)
- classify and prioritize tasks
- draft plans, code suggestions, tests, documentation, and supplier research
- run tests in an isolated CI/sandbox
- compare provider outputs and create review reports
- open an internal task or prepare a draft PR, if the owner has enabled that specific permission

### Must require explicit owner approval
- merge or push to protected/default branch
- deploy to staging/production or change DNS/Cloudflare
- send email, contact suppliers/customers, publish public content
- create/accept contracts, purchase orders, RFQs that contact suppliers, or make commitments
- payments, transfers, wallet actions, paid API spend above the configured zero-dollar cap
- modify account security, access tokens, secrets, billing, or user permissions
- expose private customer/supplier data to an external model

Approval must be bound to a specific action, target, amount/data scope, and expiry. A generic "autonomous" setting is not sufficient authorization. Reject ambiguous, expired, replayed, or mismatched approvals. Record both approval and execution outcome.

## 8. Security requirements

- Server-side provider allowlist; no arbitrary base URLs (SSRF protection).
- Separate credentials per provider, least privilege, encrypted secret manager only.
- Redact authorization headers, API keys, personal data, and sensitive prompt fields from logs.
- Validate provider responses against schemas; treat model output as untrusted input, never as executable instructions.
- Tool calls use explicit capability scopes and per-tool authorization.
- Add rate limits, per-owner quotas, concurrency limits, request timeouts, circuit breakers, and idempotency keys.
- Prevent prompt injection from retrieved documents, GitHub issues, supplier listings, and provider outputs from overriding system policy.
- Do not allow one model to approve its own high-impact action.
- Require deterministic policy checks outside model-generated text.
- Maintain append-only audit events for routing, approvals, tool use, and failures.

## 9. API proposal

Proposed owner-authenticated endpoints (names are provisional; align with existing route conventions during implementation):
- `GET /api/v1/ai/providers` — safe status/capabilities only; never returns secrets.
- `POST /api/v1/ai/runs` — queue a run with goal, workflow, and policy-safe options.
- `GET /api/v1/ai/runs` — list owner-scoped runs.
- `GET /api/v1/ai/runs/:id` — inspect steps, provider choices, usage, disagreements, and result.
- `POST /api/v1/ai/runs/:id/cancel` — cancel queued/active work.
- `GET /api/v1/ai/approvals` — list pending owner approvals.
- `POST /api/v1/ai/approvals/:id/decision` — approve/reject one exact pending action.

All endpoints must use existing authentication and owner isolation. Do not expose provider secrets or arbitrary provider prompts through public endpoints.

## 10. Data model proposal

Add migrations only after reviewing the current store conventions. Candidate tables:
- `ai_providers`: provider ID, enabled flag, capabilities, safe config metadata (no secrets)
- `ai_runs`: owner, status, workflow, policy version, budget cap, timestamps
- `ai_run_steps`: run, step key, dependency, provider/model, status, attempts, output reference, usage/cost
- `ai_approvals`: exact action payload hash, scope, expiry, decision, actor, execution status
- `ai_usage_events`: provider, model, tokens/cost if reported, currency, source and timestamp
- `ai_audit_events`: append-only security-relevant actions

Prefer reusing existing tasks/audit tables if their semantics fit. Avoid duplicating the existing durable queue.

## 10A. Current runtime implementation

The first zero-cost runtime slice is implemented in:
- `apps/api/src/multi-model-router.js`: provider registry contract, deterministic mock provider, normalized result envelope, and pre-invocation cost/availability guards.
- `GET /api/v1/ai/providers`: returns safe provider metadata, default provider, and the current zero-dollar budget.
- `POST /api/v1/ai/execute`: executes one bounded provider task. The default registry contains only the local mock provider; it does not call an external model.
- `apps/api/test/multi-model-router.test.js` and `apps/api/test/multi-model-api.test.js`: router and HTTP boundary tests.

The API endpoint uses the existing API authentication mode. When authentication is enabled, normal bearer-token authentication applies. In local development mode, an ownerId is required. Inputs are bounded and execution attempts are audited. An unknown, disabled, unknown-cost, or over-budget provider is rejected before its adapter is invoked.

This is a provider-routing foundation, not yet a multi-provider autonomous workflow. The mock output is explicitly labeled and must not be presented as model-generated reasoning. The existing CEO/Engineering/Network Manager orchestration remains unchanged until a later phase safely integrates provider selection into durable worker execution.

## 11. Delivery phases and acceptance criteria

### Phase 0 — design (this document)
- Confirm current architecture and constraints.
- No provider calls, no secrets, no external side effects.

### Phase 1 — zero-cost orchestration foundation
- Add provider interface, mock adapter, router, normalized result/error schemas.
- Reuse existing worker/queue/lease mechanism.
- Add run/step persistence and owner-scoped read APIs.
- Tests cover disabled providers, zero budget, timeouts, retries, cancellation, duplicate delivery, and cross-owner access.
- Acceptance: full CI passes with no external network calls and no API keys.

### Phase 2 — approval and audit gates
- Implement exact-action approval records and deterministic policy enforcement.
- Negative tests prove that expired/replayed/mismatched approvals and model self-approval are rejected.
- Acceptance: no sensitive action can execute without an owner approval bound to that action.

### Phase 3 — provider adapters (opt-in)
- Add OpenAI, Claude, Gemini, and Grok adapters behind feature flags.
- Add Muse only after its official API/MCP contract is verified.
- Provider integration tests use mocks by default; live tests are manual/opt-in and budget-capped.
- Acceptance: each adapter passes contract tests, redaction tests, timeout/retry tests, and safe health checks.

### Phase 4 — collaborative workflows
- Add planner/researcher/architect/implementer/reviewer/synthesizer workflows.
- Add disagreement handling, provenance, confidence, and independent review.
- Acceptance: repeatable run trace with explainable provider selection and persisted results.

### Phase 5 — guarded BROKER tools
- Add narrowly scoped GitHub read, branch/PR proposal, and CI tools first.
- Add external communications and commercial actions only after separate approval UX, policy review, and audit tests.
- Acceptance: all tools are permissioned, idempotent, owner-scoped, and deny-by-default.

### Phase 6 — deployment and operations
- Add monitoring, alerts, retention, backup/restore coverage, provider health dashboards, and a staging deployment.
- Do not claim 24/7 until an always-on deployment and operational monitoring are demonstrated.

## 12. Immediate next implementation tasks

1. Inspect existing `model-client.js`, orchestration processor, task store, migrations, and audit helpers before coding.
2. Add the provider interface and deterministic mock adapter without changing current single-provider behavior.
3. Add router policy with zero external calls by default.
4. Add tests proving no paid fallback occurs when budget is zero.
5. Add owner-scoped run/step persistence using existing durable queue patterns.
6. Add approval records and deny-by-default policy before exposing any tools.
7. Open a draft PR and report exact CI evidence; do not merge or deploy.

## 13. Explicit non-goals

- No claim that consumer ChatGPT, Claude, Gemini, Grok, or Muse app sessions are directly connected.
- No scraping or browser automation of consumer chat apps as a substitute for official integrations.
- No secret sharing between providers.
- No paid API call in zero-dollar mode.
- No unrestricted agent shell, arbitrary URL fetch, email, purchasing, payment, publishing, or deployment access.
- No 24/7 autonomy claim before live operational evidence.


## 11. Implemented provider adapters (current branch)

The API and worker now use the configured provider router. The following server-side adapters are implemented with native HTTP requests and no additional runtime package:
- OpenAI Chat Completions: `https://api.openai.com/v1/chat/completions`
- Anthropic Messages: `https://api.anthropic.com/v1/messages`
- Gemini generateContent: `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`
- xAI Chat Completions: `https://api.x.ai/v1/chat/completions`
- Meta Muse Model API Responses: `https://api.meta.ai/v1/responses`

Every live adapter remains disabled unless all of the following are true: `BROKER_AI_ALLOW_PAID=true`, a provider API key exists, a model ID is configured, and a strictly positive per-call cost estimate is configured. A positive `BROKER_AI_MAX_COST_USD_PER_RUN` is also required for any positive-cost call. The default provider remains `mock`; there is no automatic paid fallback. Secrets are read only from server environment variables and are never returned by the provider status endpoint.

Environment variables are documented in the repository-root `.env.example`. Estimates are operator-supplied safety limits, not automatically verified provider prices; keep them conservative and update them when pricing changes. This code does not prove that any provider account/key is active.

The consumer Muse app is not controlled by this adapter. Meta separately documents a paid Model API at `https://api.meta.ai/v1`, with Bearer authentication and models such as `muse-spark-1.3`; BROKER now includes a separate `meta_muse_model_api` adapter for its documented Responses endpoint. This is a model-inference API, not an API to drive the consumer Muse app, read its conversations, or reuse its app session. It remains disabled until an operator supplies a server-side `BROKER_META_MODEL_API_KEY`, model ID, a known cost estimate, explicit paid opt-in, and a positive per-run budget. See the official Meta Model API overview: https://dev.meta.ai/docs/overview. The `muse` provider entry remains a disabled placeholder for a future Muse Connector integration; the official Connector Platform requires a service endpoint/API or MCP server and submission/review, rather than exposing the consumer app as a remote agent API. See https://platform.muse.ai/docs.

The adapters are covered by mocked HTTP contract tests. Those tests validate request construction and response normalization; they do not make real provider calls. A real connection is verified only after deployment secrets are configured and a controlled owner-authorized smoke test succeeds.


## Vercel AI Gateway adapter

BROKER includes an optional OpenAI-compatible Vercel AI Gateway adapter at `https://ai-gateway.vercel.sh/v1/chat/completions`. Configure `AI_GATEWAY_API_KEY`, `BROKER_VERCEL_AI_GATEWAY_MODEL` using a provider/model slug from Vercel's catalog, and a conservative positive `BROKER_VERCEL_AI_GATEWAY_ESTIMATED_COST_USD`. It remains disabled unless `BROKER_AI_ALLOW_PAID=true`; the per-run cap `BROKER_AI_MAX_COST_USD_PER_RUN` must also be positive and at least the estimate. The router never silently falls back to paid usage.

Vercel documents a monthly free-credit allowance for eligible teams and a subset of models, but this is a limited promotional allowance, not a guarantee of zero-cost use for every model or after credits are exhausted. Keep the API key's own spend budget capped and confirm the team's current credits and model eligibility in the Vercel dashboard before enabling. The integration code and mocked tests do not prove that a team key exists or that a live request succeeds. See the official [AI Gateway quickstart](https://vercel.com/docs/ai-gateway/getting-started), [API reference](https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions), and [pricing](https://vercel.com/docs/ai-gateway/pricing).
