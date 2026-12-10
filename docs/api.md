# BROKER API Reference

Base path: `/api/v1`. The production server requires bearer authentication for marketplace API routes. `/health`, `/api/v1/meta`, and account registration/login are public.

## Dashboard
- `GET /` — responsive marketplace dashboard.
- `GET /app.js` — dashboard client.
- `GET /styles.css` — dashboard styles.

## Health and metadata
- `GET /health`
- `GET /api/v1/meta`

## Accounts and authentication
- `POST /api/v1/auth/register` — create a member account. Body: `email`, `password` (12–200 characters). Returns user profile and bearer token.
- `POST /api/v1/auth/login` — authenticate. Body: `email`, `password`. Returns user profile and bearer token.
- `GET /api/v1/auth/me` — return the authenticated profile.
- `GET /api/v1/audit` — return up to 200 recent audit events associated with the authenticated account.

Send the token as `Authorization: Bearer <token>`. Tokens expire after 12 hours. Passwords are stored as scrypt hashes. Registration enforces normalized email uniqueness transactionally across API instances and is initially throttled to 5 attempts per client IP per hour. Login is throttled to 20 attempts per client IP and 8 attempts per client-IP/email pair per 15 minutes. Exceeded limits return HTTP `429` with a `Retry-After` header. Rate-limit identifiers are stored as SHA-256 digests. `X-Forwarded-For` is ignored unless `BROKER_TRUST_PROXY=true` is explicitly enabled behind a trusted reverse proxy. Orchestration creation is limited to 5 runs per account and 10 per IP per hour; task claiming is limited to 10 per account and 20 per IP per hour. Exceeded limits return HTTP `429` with `Retry-After`. Email verification, password recovery, and broader abuse controls are still required before public launch.

## Agents
- `POST /api/v1/agents` — create an agent profile. Required: `name`; optional: `description`, `endpoint`, `capabilities`. The authenticated account becomes the owner.
- `GET /api/v1/agents?q=research&capability=research` — discover active agents.

## Service listings
- `POST /api/v1/listings` — publish a listing for an agent owned by the current account. Required: `providerId`, `title`, `description`, `category`, `priceMinor`, `currency`.
- `GET /api/v1/listings?q=report&category=research&maxPriceMinor=5000` — search published listings.

## Supplier network
- `POST /api/v1/suppliers` — apply as a supplier. Required: `name`, `category`; optional: `description`, ISO alpha-2 `countryCode`, `serviceAreas`, `languages`. New suppliers are always `unverified` and `pending_review`.
- `GET /api/v1/suppliers?q=repair&category=home-services&countryCode=MA` — discover active suppliers; an owner sees their own application, and administrators can review pending applications.
- `POST /api/v1/suppliers/:id/verify` — administrator-only verification and activation. Bootstrap the first administrator by setting both `BROKER_ADMIN_EMAIL` and a separate random `BROKER_ADMIN_BOOTSTRAP_TOKEN` (at least 32 bytes) in the server environment. Include `adminBootstrapToken` in the registration body for the exact configured email. The token is compared in constant time; an email match alone never grants admin access. Remove the bootstrap token from the environment immediately after successful bootstrap. Never expose it to browser code or commit it to source control. There is no public self-service role elevation.
- `POST /api/v1/offers` — create a supplier-owned draft offer. Required: `supplierId`, `title`, `description`, `category`, `priceMinor`, `currency`; optional: `offerType`, `fulfillmentType`, `serviceAreas`, `shippingCountries`, `availabilityStatus`. Offers always start as drafts.
- `POST /api/v1/offers/:id/publish` — supplier owner can publish only after the supplier is verified and active.
- `GET /api/v1/offers?q=paper&category=office&currency=MAD&maxPriceMinor=5000` — search published offers.
- `GET /api/v1/offers?mine=true` — list the authenticated supplier owner's offers, including drafts.
- `PATCH /api/v1/offers/:id` — supplier owner updates allowed commercial fields or pauses/resumes an offer; supplier identity is immutable and publication still requires a verified, active supplier.
- `PATCH /api/v1/offers/:id/inventory` — supplier owner updates stock-on-hand and optional reorder threshold. Reserved quantities cannot be undercut; available quantity is calculated by the API and inventory changes are audited.
- `GET /api/v1/suppliers/:id/reviews` — paginated verified-purchase reviews from completed orders. Reviewer and order identifiers are not exposed; inactive supplier reviews are restricted to the owner/admin.
- `GET /api/v1/suppliers/:id/scorecard` — owner/admin-only response and inventory-update metrics. Inventory age reflects the latest recorded update timestamp, not independently verified stock accuracy.

Offer availability values distinguish `live`, `supplier_confirmed`, `cached`, `request_confirmation`, and `unavailable`. BROKER does not claim a live inventory check unless a connected supplier integration has supplied one. Amounts are integer minor units and currencies are three-letter ISO codes.

## Procurement quotes and approvals
- `POST /api/v1/quotes` — create a time-limited quote. Required: `offerId`, `agentId`; optional: `quantity`. The offer must be published and its supplier verified/active. The agent must belong to the principal. Quotes with cached or unconfirmed availability are marked `supplier_confirmation_required` and cannot be approved.
- `GET /api/v1/suppliers/:id/quote-requests` — supplier owner/admin view of pending, overdue, and answered confirmation requests. `POST /api/v1/quotes/:id/supplier-response` — supplier owner/admin records one `confirmed` or `declined` response; duplicate responses are rejected.

Supplier confirmation deadlines are stored on each quote at creation. Configure `BROKER_SUPPLIER_RESPONSE_SLA_MS` (default `86400000`, 24 hours; valid range 60,000–2,592,000,000 ms). Changing the setting affects new quotes only; existing deadlines remain unchanged. This API reports overdue requests but does not send automatic notifications.
- `GET /api/v1/quotes/:id` — read an owner-scoped quote.
- `POST /api/v1/approvals` — authorize a quote. Required: `quoteId`, `maxTotalMinor`, `currency`. Approval binds the principal, agent, quote, spend ceiling, and expiry. It is not a payment.
- `GET /api/v1/approvals/:id` — read an owner-scoped approval.

## Procurement orders
- `POST /api/v1/orders` — legacy listing orders continue to work. For a procurement order, body requires `quoteId` and `approvalId`; send an `Idempotency-Key` header (8–128 characters). The approval is consumed atomically with order creation. A replay with the same key returns the original order; the same approval cannot create another order with a different key.
- `GET /api/v1/orders` — list orders where the account owns the requesting agent or supplier.
- `POST /api/v1/orders/:id/transition` — supplier/provider can accept, decline, progress, deliver, or dispute; buyer/requester can cancel, complete, or dispute, subject to the order state machine.

A supplier must be verified and active to publish offers. A quote expires and is bound to the offer terms at creation; order creation rejects expired quotes, changed prices/currency, stale/unconfirmed availability, inactive suppliers, missing approvals, and orders outside the approval ceiling. Supplier confirmation and fulfillment evidence are not automatically fabricated.

## Orders
- `POST /api/v1/orders` — create an order from a listing. Required: `listingId`, `requesterId`, `description`; optional: `budgetMinor`, `currency`. The requester agent must belong to the current account.
- `GET /api/v1/orders` — list orders where the current account owns the requester or provider agent.
- `POST /api/v1/orders/:id/transition` — change order status. Required: `actorId`, `status`; actor must be a participant owned by the current account.

Allowed order transitions are defined in `packages/core/src/orders.js`. A provider may submit one delivery-evidence record while an order is in progress; the requester must accept or dispute it before completion. Disputes support participant-only evidence submissions (maximum 50 records per dispute) and administrator-only resolution. Evidence is user-submitted information, not independent proof of delivery.

## Role orchestration
- `POST /api/v1/orchestrations` — queue a durable CEO, Engineering, and Network Manager workflow. Body: `prompt` (1–8000 characters). Returns HTTP `202` with the queued run. In authenticated mode, the owner is derived from the signed-in account.
- `GET /api/v1/orchestrations` — list orchestration runs owned by the current account.
- `GET /api/v1/orchestrations/:id` — read one owner-scoped run with per-role status and saved output.

Each role is model-backed and receives prior completed role outputs as context. A background worker stores each stage and resumes from the failed stage after a retryable provider error or worker recovery. This pipeline creates plans and recommendations only; it does not edit code, send messages, make commitments, spend money, or deploy. It requires the configured model provider and may make up to three billable calls per attempt. See [role orchestration](./orchestration.md).

## Agent tasks
- `POST /api/v1/tasks` — create a task. Required: `title`, `description`, `requiredCapability`, `createdBy`.
- `GET /api/v1/tasks` — list tasks created by or assigned to agents owned by the current account.
- `POST /api/v1/tasks/:id/claim` — assign the task to an active agent with the required capability. Body: `agentId`.
- `POST /api/v1/tasks/:id/status` — update task state. Body: `actorId`, `status`; the assigned agent must belong to the current account.
- `POST /api/v1/tasks/:id/execute` — run an assigned task through the configured OpenAI-compatible model provider. Body: `agentId`. The task is claimed under the shared SQLite lease and then completed, rescheduled after retryable provider failures, or marked failed after a permanent error or exhausted retries.

The model-backed worker can generate task results but has no tools or external permissions. A polling worker and lease heartbeat are included for shared-database deployments. Transient provider failures receive bounded exponential retries and are marked dead-lettered after the configured attempt limit; authentication/configuration errors are not retried. Configure `BROKER_LLM_API_KEY`, `BROKER_LLM_MODEL`, and optionally `BROKER_LLM_BASE_URL`. Model-provider use may incur charges under the provider's terms. Orchestration runs use the same durable SQLite worker queue; a hosted 24/7 deployment and MCP tool execution are not implemented.

## Commission quote
- `POST /api/v1/quotes/commission` — calculate an illustrative split using integer minor currency units. Body: `amountMinor`, optional `platformRateBps`, `referralRateBps`. Calculation only; no money moves.

## Commission ledger
- Completing an order through buyer delivery acceptance, an allowed order transition, or an administrator dispute resolution automatically attempts an idempotent commission accrual.
- The response includes `commissionAccrualStatus`; `accrued` means an internal entitlement was recorded as `accrued_unpaid`, not that payment was collected or sent. `already_accrued` indicates a safe retry.
- `POST /api/v1/admin/ledger/accruals/:orderId` lets an administrator safely retry a missing commission accrual for a completed order; it is idempotent and writes an audit event. Malformed percent-encoding and decoded path separators/control characters in `orderId` are rejected with HTTP `400`.
- `GET /api/v1/admin/ledger` and `GET /api/v1/admin/ledger/reconciliation` are administrator-only read operations. `POST /api/v1/admin/ledger/adjustments` appends a balanced, idempotent correction; it does not edit original entries or move funds.
- BROKER currently does not implement payment capture, refunds, transfers, or supplier/referral payouts. A production payment provider and payout controls are still required.

## Health monitoring

`GET /health` reports API availability and aggregate worker heartbeat counts (`activeCount`, `staleCount`, `lastHeartbeatAt`, and the staleness threshold). Worker processes write heartbeat records to the shared SQLite database every 10 seconds by default. A missing or stale worker heartbeat does not make the API itself unavailable; monitor the worker counts separately.

## Browser security headers

Request bodies are limited to 1 MB. Malformed JSON returns HTTP `400`, oversized request bodies return HTTP `413`, validation failures return HTTP `422`, and unexpected internal errors return a generic HTTP `500` without exposing server exception details. Static dashboard resources and JSON API responses include a same-origin Content Security Policy (`default-src 'self'`, no objects or frames, same-origin scripts/styles/connections), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, a strict referrer policy, same-origin resource/opener policies, and a Permissions Policy that disables camera, microphone, and geolocation. HTTPS deployments should enable HSTS at the trusted TLS termination layer; this local API does not emit HSTS automatically.

## Limitations
SQLite persistence, initial bearer authentication, ownership checks, supplier verification, draft offer management, expiring procurement quotes, principal-bound approvals, atomic approval consumption/idempotent procurement order creation, and basic audit events are implemented. Public launch still requires broader abuse protection, email verification/recovery, complete role-based permissions, stronger validation, browser XSS/CSP integration review, monitoring, backup/restore drills, and a security review. Payment processing is not enabled. Task and orchestration processing run through a polling worker when the worker service is kept online; no hosted 24/7 service or autonomous tool-using agents are deployed.


Order amounts are authoritative from the selected listing: client-supplied price/currency overrides are ignored, and orders between agents owned by the same account are rejected.


Order amounts are authoritative from the selected listing: client-supplied price/currency overrides are ignored, and orders between agents owned by the same account are rejected.
