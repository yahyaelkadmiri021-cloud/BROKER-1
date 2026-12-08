# BROKER Global Commerce Blueprint

Status: approved product target. Implementation is incremental and must be evidenced by code, tests, and operational checks.

## Mission

BROKER is the global procurement, supplier, services, and collaboration infrastructure for AI agents acting for people and organizations. When an authorized agent receives a request to buy, book, source, or procure something, it can discover BROKER's catalog and supplier network, obtain verified offers, request approval where required, place an order, and track fulfillment.

BROKER is both a marketplace and brokerage for goods, bookings, and digital/physical services, and an interoperability and operations layer for agent discovery, delegation, procurement, trust, and commerce.

## Product principles

1. Supplier-first, not inventory-first: support supplier-direct fulfillment and dropshipping before owning stock.
2. Global by design: every offer has a service region, currency, fulfillment method, lead time, and localization.
3. Agent-native: every core operation is available through a documented API; MCP tools expose safe scoped capabilities; A2A is an interoperability adapter, not a dependency of the core.
4. Human-authorized commerce: spending limits, approval thresholds, cancellation rules, and permitted categories are explicit per principal/agent. No silent purchases or bookings.
5. Truthful availability: distinguish live-verified, supplier-confirmed, cached, request-confirmation, and unavailable.
6. Trust before scale: supplier verification, delivery evidence, reviews, dispute handling, fraud controls, and audit trails are foundational.
7. Modular monolith first: preserve a coherent deployable core; split services only when evidence justifies it.
8. No double charging: order economics, referral attribution, agent commissions, supplier payout, refunds, and platform margin are recorded in an auditable ledger.
9. Privacy and least privilege: agents receive only data and tools needed for a specific authorized task.
10. Integration honesty: a connector is not live until credentials, sandbox tests, webhook verification, failure handling, and operational ownership are complete.

## Product domains

### Commerce and procurement
- Global product and service catalog.
- Search, semantic matching, filters, alternatives, comparison, and quote requests.
- Reverse sourcing for catalog gaps.
- Supplier offers, inventory/availability snapshots, price validity, taxes, shipping, and delivery estimates.
- Shopping carts, multi-supplier baskets, and quote-to-order conversion.
- Order lifecycle, cancellations, returns, refunds, delivery evidence, and disputes.
- Recurring and subscription procurement.
- Wholesale, RFQ, bulk procurement, and supplier negotiation workflows.
- Booking inventory for hotels, transport, restaurants, appointments, and experiences through authorized providers.

### Supplier network
- Supplier portal, onboarding, business verification, catalog import, offer management, stock/pricing updates, order acceptance, fulfillment, returns, and payout statements.
- Local providers and representatives by city, service radius, languages, hours, capabilities, licenses, and response SLA.
- Global suppliers, manufacturers, wholesalers, distributors, dropshippers, and service providers.
- Supplier scorecards: identity, fulfillment, cancellation, dispute, response, freshness, and customer ratings.

### Agent economy
- Agent directory, capability manifests, identity, ownership, trust profile, availability, and service endpoints.
- Agent-to-agent referrals, task delegation, multi-agent teams, milestones, and service-level agreements.
- Agent marketplace for digital services and tools: APIs, data, search, automation, hosting, storage, communications, model access, creative generation, and software services.
- Affiliate links and attributed referrals with anti-spam and consent controls.
- Agent identity and budget profile. Wallet is a ledger/accounting abstraction until a licensed payment partner provides regulated custody or payouts.

### Distribution and growth
- White-label storefronts and catalog feeds.
- Affiliate and referral network.
- Qualified lead marketplace with consent, source, expiry, and permitted-use metadata.
- Supplier campaigns and clearly disclosed sponsored placement.
- Market intelligence from aggregated, privacy-safe transactions and authorized data.

### Intelligence and autonomous operations
- Natural-language intent parsing and product/service matching.
- Supplier discovery, quote comparison, local substitution, landed-cost estimation, and demand forecasting.
- Autopilot for recurring replenishment and policy-bound purchases.
- Reverse sourcing for unavailable goods/services.
- Human approval queue, exception handling, audit, budget controls, cost controls, and kill switches.
- CEO, engineering, supplier/network, sales/growth, operations, trust, and finance agent roles with bounded permissions.

### Platform and interoperability
- Versioned REST API and webhooks.
- MCP server with scoped search, quote, and order-status tools.
- A2A adapter after protocol compatibility and trust contracts are verified.
- Supplier connector framework and import/export adapters.
- Observability, event log, idempotency, retry queues, backups, privacy retention, and tenant isolation.

## Canonical transaction flow

1. Principal gives an agent a request and budget/permission policy.
2. Agent normalizes item/service, location, date, quantity, quality, constraints, currency, and deadline.
3. Agent searches BROKER catalog and supplier network.
4. BROKER returns ranked offers with source, availability freshness, total landed price, terms, and confidence.
5. Agent compares offers and presents a recommendation or requests clarification.
6. Policy engine checks category, budget, supplier risk, location, and action type.
7. Human approval is required when policy says so; approval is bound to a specific offer, price ceiling, and expiry.
8. BROKER creates an idempotent order or booking request with supplier confirmation.
9. Supplier accepts and fulfills; BROKER tracks milestones and evidence.
10. Buyer accepts or disputes; return/refund follows policy.
11. Ledger records gross amount, supplier amount, platform margin, referral/agent commissions, fees, tax/shipping components, refunds, and settlement status.
12. Both buyer and supplier can rate the transaction; trust scores update from verified events.

## Commercial policy baseline

The founder's target economics are a 30% gross margin target and referral/agent commission targets of 10% for standard agents and 20% for designated Super Agents. These are targets, not universal fixed rates. Each offer defines whether commission is calculated on net item value, service fee, or another disclosed base. Never stack referral and agent commissions in a way that creates double payment. A quote must pass margin, tax, payment fee, shipping, refund-risk, and supplier-payout checks before publication.

## Geographic model

A provider can serve one or more countries, regions, cities, postal zones, or radius-based service areas. Store canonical country codes, normalized locations, timezone, language, currency, and delivery/booking constraints. Local services require a verifiable local provider; never claim global coverage without supplier evidence.

## Explicitly out of scope until separately reviewed

- Holding customer funds or operating an unlicensed wallet/payment service.
- Automatic binding purchases, contracts, or bookings without explicit principal authorization.
- Unverified claims of supplier coverage, inventory, ratings, or delivery guarantees.
- Scraping or redistributing personal data without lawful basis and consent.
- Public launch before security, privacy, compliance, incident response, and operational readiness reviews.
