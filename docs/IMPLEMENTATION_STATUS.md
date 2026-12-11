# BROKER-1 Implementation Status

Last verified code slice: supplier catalog, quote, approval, approved-order flow, commission controls, SQLite backup restoration, and authenticated orchestration tests (CI commit 53404d23c39f7ef49669a1b885204bf0e88cdcb8).

## Implemented in the current development branch

- Public, read-only agent capability manifests with a versioned `broker-ucp/1` identifier; manifests expose only public identity and sorted capabilities, never owner IDs or private endpoints.
- A versioned `broker-supplier/1` connector contract for read-only catalog search and availability checks, with declared-operation validation, safe public manifests, and abort-signal propagation. This is an adapter interface only; no live supplier connector or credential integration is implied.
- An in-memory supplier connector registry with duplicate-ID protection, safe sorted manifest discovery, lookup, and removal; registry operations are local only and do not establish external supplier connectivity.
- A read-only `GET /api/v1/supplier-connectors` discovery endpoint exposes only versioned public manifests from an explicitly injected registry; it returns an empty list when no registry is configured and never exposes operation handlers or private connector data.
- Validated supplier offer domain objects with product, physical service, digital service, booking, and wholesale types.
- Offer validation for integer minor-unit prices, ISO currency codes, fulfillment methods, geographic coverage, and availability provenance.
- Search over published offers by query, category, type, currency, price ceiling, fulfillment, availability, service area, and shipping country.
- SQLite-backed supplier, offer, quote, and approval collections with a schema migration that preserves existing marketplace records.
- Supplier application endpoint and dashboard form. New suppliers begin as unverified and pending review.
- Admin-only supplier verification and activation. Set both `BROKER_ADMIN_EMAIL` and a separate high-entropy `BROKER_ADMIN_BOOTSTRAP_TOKEN` (at least 32 bytes); the exact matching email must present the token as `adminBootstrapToken` during registration. An email match alone never grants admin access. Remove the bootstrap token from the deployment environment immediately after successful bootstrap.
- Supplier-owned draft offer creation and an owner-scoped dashboard view of drafts.
- Offer publication is blocked until the supplier is verified and active.
- Expiring quotes bind an offer, supplier, principal, agent, quantity, currency, and total.
- Quote creation independently validates source offer identity, safe integer price, currency shape, availability status, and price-expiry timestamps before calculating a quote.
- Quote creation rejects offers explicitly marked unavailable; cached or request-confirmation availability remains gated for supplier confirmation before approval.
- Cached or request-confirmation availability cannot be approved as if it were confirmed.
- Approval creation re-reads the current offer and verified supplier state, and rejects changed price, currency, availability, publication, supplier identity, or expired quote terms before authorizing spend.
- When an offer tracks inventory, approval creation also rechecks current available quantity against the quoted quantity and rejects stale stock before authorizing spend; final reservation remains atomic at order creation.
- Inventory updates are validated again at the store boundary in both memory and SQLite: on-hand and reorder values must be non-negative safe integers, and reserved stock cannot be undercut. Legacy inventory rows without a reservation counter are normalized to zero.
- Procurement reservations derive available stock from validated on-hand and reserved counters rather than trusting a cached available-quantity field, preventing stale stock snapshots from overselling.
- Spending approvals bind the quote, principal, agent, currency, maximum total, and expiry.
- Procurement order creation requires an approval and an `Idempotency-Key`.
- Approval consumption, order persistence, and idempotency-key recording are atomic in SQLite. Replays return the original order; a different key cannot reuse a consumed approval.
- Supplier-side order acceptance and fulfillment transitions are separated from buyer-side completion.
- Completed-order commission accrual is attempted on buyer acceptance, eligible order completion transitions, and administrator dispute completion. An administrator-only idempotent recovery endpoint retries missing accruals and audits the attempt; entries remain `accrued_unpaid` and do not represent payment.
- Inventory reservations are settled atomically on cancellation/decline (released) and delivery or dispute resolution as completed (fulfilled); SQLite lifecycle regressions cover both dispute outcomes and reject duplicate resolution across independent store instances. The API regression also verifies that dispute resolution is admin-only, validates outcomes, and rejects duplicate resolution.
- Commission accrual uses server-side basis-point policies, integer minor-unit arithmetic, and idempotent accrued_unpaid entries; this is an internal entitlement record, not collected or paid money.
- The commission ledger is append-only in memory and SQLite, with admin-only read, balanced adjustment, accrual-recovery, and read-only reconciliation endpoints. Reconciliation detects missing/duplicate accruals, orphan adjustments, invalid balances, and unsafe aggregate totals.
- SQLite backup uses VACUUM INTO, integrity verification, scheduled retention, and documented offline restore steps. CI tests restore marketplace records and a completed order with quote, approval, accrual, adjustment, and reconciliation data into a fresh database.
- Durable orchestration tests cover role sequencing, retry/resume, ownership isolation, worker process persistence, lease fencing, cancellation, and authenticated rate limiting.
- Audit events are recorded for supplier application/verification, offer creation/publication, quote creation/approval, procurement order creation, and commission controls. Audit-log reads require authentication; members can read only their own events, while administrators can review all events.
- Dashboard supplier application and draft offer workflows.

## Verification evidence

- GitHub Actions CI passed on commit cdf81d6f418c19fefbc3a0c27891ffe9b1785987 for both push and pull-request runs; all per-file Node tests, Compose validation, and Docker image build completed successfully. The orchestration test fixture now authenticates requests consistently with the API's required-auth policy.
- Core-domain tests cover offer validation/search, quote expiry, and approval binding.
- API tests cover supplier onboarding, admin verification, offer publication ownership, quote creation, stale availability rejection, approval binding, order replay, approval reuse rejection, and supplier/buyer lifecycle permissions.
- SQLite tests cover migration from an earlier records schema and atomic one-time order creation across separate store instances.

## Not yet implemented or not yet verified

- Real supplier connectors, supplier-side inventory/price webhooks, or continuously refreshed availability.
- Real dropshipping order forwarding to supplier systems.
- Supplier evidence-document review, advanced supplier risk scoring, returns/refunds, and a complete commercial dispute operation. The current branch has an admin-only dispute-resolution slice and inventory settlement, but not a full evidence, refund, or support workflow.
- Live payments, card processing, escrow, payouts, or regulated wallet custody.
- Real carrier booking, parcel tracking, customs, and booking-provider integrations.
- External MCP server transport and A2A adapter. The UCP document is a proposed API contract, not a deployed interoperability endpoint.
- Full catalog taxonomy, independent catalog-item records, multi-supplier carts, RFQs/wholesale negotiation, recurring procurement, white-label storefronts, affiliate payouts, and lead marketplace.
- Production-grade role permissions across every legacy route, monitoring/alerting, incident response, compliance review, and hosted 24/7 worker operations.
- Live supplier coverage in any city/country must not be claimed until suppliers are actually onboarded and verified.

## Operational boundary

This branch is still a development branch and the pull request remains draft. The API can exercise supplier applications and demo procurement records, but a real commercial transaction still requires a verified real supplier, a signed supplier agreement, a payment provider, customer support, refund/dispute handling, and legal/compliance review. No production payment or purchase should be represented as enabled.
