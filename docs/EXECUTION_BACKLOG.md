# BROKER-1 Execution Backlog

This is the working delivery checklist for the approved global commerce vision. A checkbox is marked complete only after implementation, tests, and operational evidence are linked.

Legend: [ ] not verified, [x] verified complete. Planning documents alone do not satisfy implementation.

## P0 — safe commerce foundation

- [ ] Catalog item and supplier offer domain models with strict validation.
- [ ] Supplier profiles, onboarding status, verification evidence, and service areas.
- [x] Supplier ownership and tenant isolation tests — verified by API ownership and cross-account visibility tests.
- [ ] Offer search filters: query, category, location, type, currency, price, fulfillment, availability freshness.
- [ ] Quote lifecycle with expiry and full landed-cost components.
- [ ] Approval objects bound to quote revision, price ceiling, principal, agent, and expiry.
- [ ] Idempotency keys for all commerce mutations.
- [ ] Auditable order and fulfillment state machine.
- [ ] Supplier confirmation and delivery evidence.
- [ ] Pagination, request validation, safe errors, and rate limits.
- [ ] API integration tests and database migration/restore tests.
- [ ] Dashboard for supplier, offer, quote, and order workflows.

## P1 — trust and supplier operations

- [x] Supplier application and verification workflow — application, admin-only activation, and supplier ownership paths are covered by API tests.
- [ ] Supplier portal: listings, inventory, prices, service coverage, order acceptance.
- [x] Supplier inventory update slice — owner-scoped stock-on-hand and reorder threshold updates preserve reserved quantities, compute available stock, record history, and automatically hide zero-availability offers.
- [x] Owner-scoped offer management slice — authenticated supplier owner can edit validated commercial fields and pause/resume publication; immutable supplier identity and verification gate are enforced.
- [ ] Provider response SLAs and stale-offer handling (owner response API and per-quote deadlines are implemented; `BROKER_SUPPLIER_RESPONSE_SLA_MS` configures new deadlines, while automatic notifications and stale-offer sweeps remain outstanding).
- [x] Reviews based only on verified transactions — one immutable review per completed order, buyer ownership enforced, rating range validated, and supplier review listing exposes verified-purchase reviews without buyer/order identifiers.
- [ ] Returns, cancellations, disputes, and refunds (simulation first).
- [ ] Local-provider directory and city/region service coverage.
- [x] Initial owner-scoped supplier scorecard — reports quote response counts, overdue pending requests, on-time response rate, average response time, and inventory update coverage; independent inventory accuracy and abuse reporting remain outstanding.
- [ ] Catalog import/export and supplier feeds.

## P1 — agent interoperability

- [ ] Versioned agent capability manifest.
- [ ] Scoped machine-to-machine credentials and rotation.
- [ ] MCP read-only discovery tools and contract tests.
- [ ] Quote tools after policy and audit controls.
- [ ] Signed webhook delivery and retry/dead-letter handling.
- [ ] A2A adapter after current official protocol review.
- [ ] Multi-agent task delegation and team milestones.

## P2 — commerce expansion

- [ ] Dropshipping supplier connectors and order forwarding.
- [ ] Reverse sourcing and supplier RFQ workflow.
- [ ] Wholesale and bulk quote requests.
- [ ] Recurring/subscription procurement.
- [ ] Booking adapters for hotels, transport, appointments, restaurants, and experiences.
- [ ] Digital services and software/API catalog.
- [ ] Logistics, tracking, returns, and customs partner integrations.
- [ ] White-label storefronts and product feeds.
- [ ] Affiliate/referral attribution and lead marketplace.
- [ ] Market intelligence from aggregated privacy-safe data.

## P2 — finance and controls

- [ ] Append-only double-entry ledger with reconciliation.
- [ ] Separate supplier payable, platform revenue, commission, tax, shipping, refund, and chargeback entries.
- [ ] Commission policy engine with worked examples and no double charging.
- [ ] Wallet display as accounting ledger only; no stored value or custody until licensed partner and legal approval.
- [ ] Payment-provider sandbox integration, webhook signatures, idempotency, refunds, and reconciliation.
- [ ] Production payments only after legal, compliance, fraud, and security approval.

## P2 — autonomous operations

- [ ] Durable scheduler and recurring jobs.
- [ ] Per-agent and per-principal budgets and cost ceilings.
- [ ] Approval inbox and emergency kill switch.
- [ ] Tool permissions enforced server-side.
- [ ] Supplier discovery and price/availability refresh jobs.
- [ ] Demand forecasting and sourcing recommendations.
- [ ] CEO, engineering, supplier/network, sales, trust, finance, and operations roles with bounded permissions.
- [ ] Monitoring, tracing, alerts, incident runbooks, backup/restore drills.

## P3 — global scale

- [ ] Multi-currency display and FX source policy.
- [ ] Localized catalog, languages, time zones, taxes, and shipping rules.
- [ ] Country-by-country supplier and service coverage verification.
- [ ] Regional data/privacy/commercial compliance review.
- [ ] Multi-region availability and disaster recovery.
- [ ] White-label partner ecosystem and public developer portal.

## Release gates

### Gate 0: internal prototype
Core catalog, offers, supplier profiles, quote and approval flow work with seeded demo data. No live payment or external supplier claim.

### Gate 1: invite-only pilot
Verified suppliers, real quote confirmation, auditable orders, delivery evidence, support and dispute process. Limited geography/categories.

### Gate 2: agent pilot
External agent can authenticate, search, quote, and read order status using documented API/MCP. Order placement remains approval-bound.

### Gate 3: commercial launch
Security/privacy review, payment partner approval, reconciliation, refunds, monitoring, incident response, supplier contracts, support and legal review complete.

### Gate 4: scale
Automated supplier integrations, local network coverage, wholesale, logistics, white-label, recurring procurement, and A2A.

## Verified implementation slices (integration/global-commerce-v3)

The following narrower acceptance slices are implemented and covered by the current unit/API tests. These do not imply that the broader P0 workstream is complete.

- [x] Supplier offer validation: integer minor-unit prices, ISO currency code shape, offer/fulfillment/availability enums, and geographic fields.
- [x] Offer discovery filters: text, category, offer type, currency, maximum price, fulfillment type, availability, service area, and shipping country.
- [x] Offer freshness visibility: public search excludes unpublished, unavailable, and price-expired offers.
- [x] Quote expiry and amount calculation: quantity validation, integer minor-unit totals, and a maximum 30-minute quote lifetime.
- [x] Approval binding: quote, principal, agent, currency, spend ceiling, and quote expiry are checked.
- [x] Procurement order placement: approval is single-use and order creation is transactionally idempotent per principal; retries must match the original request fingerprint.
- [x] Commerce read isolation: quote and approval reads require authentication and enforce principal ownership; order listing is scoped to participating account owners.
- [x] Supplier workflow slice: application, admin-only verification, owner-scoped draft offer creation, and owner-only publication after verification.

Still incomplete within P0: full landed-cost breakdowns, quote revision snapshots, delivery evidence, full pagination/validation coverage, all-mutation idempotency, and comprehensive migration/restore drills. Keep the broader P0 checkboxes above open until those complete acceptance criteria are met.

## Additional verified implementation slices (integration/global-commerce-v3)

- [x] Inventory reservation lifecycle: atomic reserve/release/fulfill transitions, stale-stock revalidation, and oversell guards, including completed dispute outcomes.
- [x] Commission accrual slice: server-configured platform/referral basis-point rates, idempotent completed-order accrual, and admin recovery for missing accruals.
- [x] Append-only commission ledger controls: immutable entries, admin-only ledger reads, balanced idempotent adjustments, and read-only reconciliation with duplicate/missing/orphan detection. This is not a complete accounting ledger and does not move money.
- [x] SQLite backup and restore verification: backup integrity checks and restore tests preserving marketplace records, orders, quotes, approvals, commission accruals, adjustments, and reconciliation totals.
- [x] Durable orchestration acceptance slice: sequential role execution, transient retry/resume, owner isolation, separate-worker persistence, lease fencing, cancellation, and authenticated rate limits.
- [x] CI validation on commit cdf81d6f418c19fefbc3a0c27891ffe9b1785987: push and pull-request workflows passed, including authenticated orchestration tests, per-file test execution, Compose validation, and Docker image build.

These verified slices do not complete the broader finance, autonomous operations, supplier integration, or global launch workstreams.

## Current known baseline

The current repository is an early MVP foundation with Node.js API, SQLite persistence, authentication, agent/listing/order/task records, durable role orchestration, background worker, and CI. It does not yet provide the full catalog/supplier/quote/approval/payment/logistics/agent-interoperability platform described in the blueprint. Do not describe the target architecture as implemented until corresponding acceptance tests pass.
