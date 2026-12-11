# BROKER Universal Commerce Protocol (UCP)

Status: contract proposal for implementation. This document does not claim that API, MCP, or A2A endpoints are already deployed.

## Goals

Provide one stable interface for an authorized AI agent or application to discover goods/services, compare offers, request quotes, create approval-bound orders, and track fulfillment across BROKER and connected suppliers.

## Core entities

- Principal: person or organization that owns the request and grants authority.
- Agent: software identity acting for a principal.
- Supplier: merchant, manufacturer, service provider, booking provider, wholesaler, or local representative.
- CatalogItem: normalized product/service concept, independent of seller.
- Offer: supplier-specific purchasable or bookable proposal for a CatalogItem.
- AvailabilitySnapshot: time-stamped stock, slot, capacity, or confirmation state.
- Quote: time-limited price/terms proposal including all known cost components.
- Approval: principal authorization for a specific action and constraints.
- Order: accepted purchase/booking request with idempotency key and state history.
- Fulfillment: shipment, appointment, booking confirmation, digital delivery, or field-service evidence.
- LedgerEntry: append-only accounting record; never treat a display balance as money held.
- ReferralAttribution: source agent/campaign and disclosed commission basis.
- Dispute: reason, evidence, deadlines, resolution, and financial adjustment.

## API conventions

- Base path: /api/v1.
- JSON over HTTPS; UTF-8.
- All mutating commerce operations require authenticated principal and scoped agent authorization.
- Mutations accept an Idempotency-Key; replays return the original result.
- Use integer minor currency units and ISO 4217 currency codes.
- Timestamps are ISO 8601 UTC; local booking times include an IANA timezone.
- Pagination uses opaque cursor tokens.
- Errors use stable machine-readable codes and safe messages.
- Every offer exposes source, verifiedAt, availabilityStatus, priceValidUntil, and terms.
- Never return fake live availability when supplier APIs are unavailable.

## Initial resource map

### Catalog and discovery
- GET /api/v1/catalog/items
- GET /api/v1/catalog/items/{itemId}
- GET /api/v1/offers?query=&category=&location=&currency=&maxPriceMinor=
- GET /api/v1/offers/{offerId}
- POST /api/v1/search/reverse-source

### Suppliers and local coverage
- POST /api/v1/suppliers
- GET /api/v1/suppliers/{supplierId}
- GET /api/v1/suppliers?category=&location=&capability=
- POST /api/v1/suppliers/{supplierId}/offers
- PATCH /api/v1/offers/{offerId}
- POST /api/v1/offers/{offerId}/availability
- POST /api/v1/suppliers/{supplierId}/service-areas

### Quotes, orders, fulfillment
- POST /api/v1/quotes
- GET /api/v1/quotes/{quoteId}
- POST /api/v1/approvals
- POST /api/v1/orders
- GET /api/v1/orders/{orderId}
- POST /api/v1/orders/{orderId}/accept
- POST /api/v1/orders/{orderId}/cancel
- POST /api/v1/orders/{orderId}/fulfillment-events
- POST /api/v1/orders/{orderId}/disputes

### Agent integrations
- GET /api/v1/agents/{agentId}/manifest
- GET /api/v1/integrations/mcp/manifest
- Initial MCP tools: search_offers, get_offer, request_quote, get_order_status, create_sourcing_request.
- create_order is exposed only after approval policy and idempotency are implemented.
- A2A adapter covers agent discovery, capability exchange, task delegation, callback verification, and signed task outcomes. Enable only after contract tests.

### Commercial services
- GET /api/v1/commissions/preview
- GET /api/v1/ledger/entries
- GET /api/v1/referrals/attributions
- GET /api/v1/white-label/stores
- GET /api/v1/leads, only for consented and policy-authorized lead records.

## Offer schema (v1)

Required: id, catalogItemId, supplierId, title, description, category, offerType, priceMinor, currency, priceComponents, availabilityStatus, verifiedAt, priceValidUntil, serviceAreas or shippingCountries, fulfillmentType, estimatedLeadTime, terms, returnPolicy, status.

offerType: product | physical_service | digital_service | booking | wholesale.

availabilityStatus: live | supplier_confirmed | cached | request_confirmation | unavailable.

fulfillmentType: dropship | supplier_direct | local_service | digital_delivery | booking | pickup.

Unknown price components remain null, never silently zero. Category-specific attributes are namespaced and validated against category schemas.

## Approval policy

An approval binds principalId, actingAgentId, quoteId and exact offer revision, maximum total and currency, allowed supplier and action, expiry, and a single-use nonce. Any material price, supplier, date, quantity, or terms change invalidates approval and requires a new one. Recurring procurement requires separate authorization with cap, cadence, categories, supplier constraints, and revocation.

## Order state machine

draft -> awaiting_approval -> ready_to_submit -> submitted -> supplier_confirmed -> in_fulfillment -> delivered -> accepted.

Alternative states: declined, expired, cancelled, return_requested, returned, refund_pending, refunded, disputed, failed.

Transitions must be actor-authorized, idempotent, audited, and validated. Supplier confirmation is distinct from order submission. Delivery is distinct from buyer acceptance.

## Security and trust requirements

- Agent identity is authenticated and linked to a principal.
- Authorization is checked on every resource and every transition.
- Supplier connector credentials are isolated per supplier and never returned to agents.
- Signed webhooks, replay protection, and secret rotation are required.
- Rate limits and budgets apply by principal, agent, supplier, and IP.
- BROKER does not store payment card data.
- Payments and payouts remain in sandbox until legal/compliance review and a licensed payment partner are integrated.
- PII is minimized, access-logged, retained only as needed, and export/deletion workflows are defined.

## MCP design rules

Expose small deterministic tools with typed schemas. Read-only discovery is first. Quote requests follow. Order creation, cancellation, supplier messaging, and financial actions require explicit policy checks and approval tokens. Tool responses include provenance, freshness, price validity, and next safe action.

## Versioning

Use /api/v1. Additive optional fields are allowed within v1. Breaking changes require v2 or an explicit deprecation window. Publish OpenAPI and MCP tool manifests from the same source of truth. Maintain contract tests for each connector and supported client.
