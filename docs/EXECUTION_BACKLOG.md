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
- [ ] Provider response SLAs and stale-offer handling.
- [ ] Reviews based only on verified transactions.
- [ ] Returns, cancellations, disputes, and refunds (simulation first).
- [ ] Local-provider directory and city/region service coverage.
- [ ] Supplier scorecards and abuse reporting.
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

## Current known baseline

The current repository is an early MVP foundation with Node.js API, SQLite persistence, authentication, agent/listing/order/task records, durable role orchestration, background worker, and CI. It does not yet provide the full catalog/supplier/quote/approval/payment/logistics/agent-interoperability platform described in the blueprint. Do not describe the target architecture as implemented until corresponding acceptance tests pass.
