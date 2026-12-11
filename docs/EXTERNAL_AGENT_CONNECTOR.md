# BROKER External Agent Connector Contract

**Status:** Design specification only. No connector endpoint, MCP server, public deployment, or Muse connection is implemented by this document.
**Product boundary:** BROKER is the independent commercial brand and system of record. Muse, ChatGPT, Claude, Gemini, and other agent clients are external consumers; none owns or brands BROKER.
**Initial operating mode:** Read-only discovery and quote drafting. No supplier contact, purchase, payment, booking, or binding order execution.

## 1. Purpose

Expose BROKER's catalog and procurement capabilities to external AI agents through a stable, provider-neutral interface. An agent should be able to discover services or goods, inspect supplier/listing terms, compare options, and prepare a quote request without needing access to BROKER's internal database or administrative APIs.

This is distinct from connecting BROKER to Meta's paid Muse Model API. A model-inference API supplies model output; a connector exposes BROKER business capabilities to an agent client. The two integrations must remain independent.

## 2. Integration layers

External agent client (Muse or another supported client)
→ authenticated connector protocol
→ BROKER Connector Gateway (future service)
→ identity and scope validation
→ rate limit, input validation, policy gate, audit
→ existing BROKER application services
→ catalog, supplier directory, quote workflow, order workflow
→ BROKER database and existing audit/queue foundations

The connector must call shared application services, not duplicate business rules or query SQLite directly from protocol handlers. The gateway must not become a second source of truth.

## 3. Initial tool contract

Tool names below are proposed stable identifiers, not claims that tools already exist.

### Phase A — read-only discovery

- broker.catalog.search
  - Input: query, category, region/country, currency, maximum result count.
  - Output: listing ID, title, short description, category, price, currency, availability status, supplier display name, last-updated timestamp.
  - Must not expose private supplier contact details, internal margins, owner IDs, or other agents' private data.

- broker.catalog.get_listing
  - Input: listing ID.
  - Output: public listing details, inclusions/exclusions, price basis, lead time, fulfillment region, and terms.

- broker.supplier.get_public_profile
  - Input: supplier ID.
  - Output: public profile, supported categories/regions, verification status, and public service-level information only.

### Phase B — non-binding quote drafts

- broker.quote.create_draft
  - Input: listing ID, quantity/scope, destination region, requested currency, delivery requirements, and idempotency key.
  - Output: draft quote ID, itemized estimate, assumptions, exclusions, validity window, and status draft.
  - Creating a draft must not contact a supplier, reserve stock, accept terms, or create a payable obligation.
  - Any price calculation must use server-side rules and explicit currency/rounding policy; model-generated prices are never authoritative.

- broker.quote.get
  - Input: quote ID.
  - Output: quote state and owner-authorized details only.

### Phase C — consequential actions (not enabled in the initial release)

- broker.quote.submit_for_supplier_review may send an RFQ externally only after explicit owner approval for that exact supplier, quote, message, and data scope.
- broker.order.place may create a binding order only after explicit approval bound to the exact order payload, total amount, currency, supplier, and expiry.
- Payment, wallet transfers, refunds, contracts, external messages, and fulfillment commitments remain separate capabilities and require their own explicit approvals.

## 4. Identity, authorization, and isolation

- Issue a distinct connector credential for each external agent/client installation. Never reuse a human's browser session or a consumer app login.
- Store only a hash or secure reference for connector credentials; display a secret once at issuance and support revocation/rotation.
- Every credential is bound to an owner/tenant and explicit scopes such as catalog:read, supplier:public:read, and quote:draft:create.
- Default scopes are read-only. No wildcard/admin scope for agent clients.
- Enforce tenant ownership on every read and write. A caller must not enumerate another tenant's private listings, quotes, orders, or supplier data.
- Rate-limit by credential, owner, and source; bound request size, page size, and execution time.
- Never accept arbitrary callback URLs, provider endpoints, SQL fragments, or tool names from the caller.

## 5. Trust boundaries and prompt-injection resistance

All listing descriptions, supplier content, uploaded documents, and external agent inputs are untrusted data. They must never override system policy or grant permissions. Tool handlers must validate structured fields and make authorization decisions in deterministic application code, not by asking an LLM whether an action is safe.

Connector output should clearly label verified BROKER facts, supplier-provided claims, calculated estimates and assumptions, unverified or stale information, and actions that are drafts versus actions actually completed.

Never claim a quote is confirmed, stock is reserved, a supplier has been contacted, or an order is placed unless the corresponding server-side operation succeeded and an audit event was recorded.

## 6. Protocol and transport decision

Implement a transport-neutral business service first. Then expose it through a documented connector protocol supported by the target client.

Before selecting MCP transport details, verify the current official connector platform requirements for authentication, transport, scopes, callback/network accessibility, and review. Do not invent a Muse-specific endpoint, scrape the Muse app, automate its private browser session, or claim compatibility before a real client handshake test.

The same business service should later be reusable by other agent clients through REST or MCP adapters without changing BROKER's commercial logic.

## 7. Observability and audit

For every connector request, record request ID, credential/tenant identifier (never the raw token), tool name, timestamp, outcome, latency, and policy decision. Record listing/quote/order identifiers where relevant, plus approval ID and exact action-payload hash for consequential actions.

Redact authorization headers, secrets, private supplier contact data, and unnecessary personal information. Avoid storing full prompts by default. Provide credential revocation and audit inspection before public onboarding.

## 8. Acceptance criteria

### Phase A — read-only gateway
- Authenticated connector identity and revocation work.
- Scope checks and tenant-isolation negative tests pass.
- Invalid schemas, oversized inputs, rate limits, and unknown tools are rejected.
- Search/get results contain only approved public fields.
- No supplier communication, order mutation, or payment path is reachable.

### Phase B — quote drafts
- Draft creation is idempotent.
- Server-side price calculations are reproducible and currency-safe.
- Drafts are non-binding and do not reserve inventory or contact suppliers.
- Owner/tenant isolation is covered by negative tests.

### Phase C — approved commerce
- Approval binds exact action, supplier, amount, currency, data scope, and expiry.
- Expired, replayed, mismatched, or revoked approvals are rejected.
- Supplier contact, order placement, and payment are separately permissioned and audited.
- No action is described as complete before the downstream system confirms success.

### Client compatibility
- Test a real connector handshake against the target client's official integration mechanism.
- Verify tool discovery, authentication, scope enforcement, revocation, and error handling.
- Until this test succeeds, report the integration as designed or in development, never connected.

## 9. Delivery sequence

1. Keep provider inference adapters separate from the connector gateway.
2. Implement transport-neutral catalog/supplier/quote service functions with unit tests.
3. Add read-only authenticated gateway and tenant-isolation tests.
4. Add a protocol adapter only after confirming official client requirements.
5. Add quote drafts; retain a hard deny on supplier contact and order placement.
6. Run a real client handshake using a test account and non-sensitive sample catalog.
7. Add consequential commerce tools only after separate approval UX and security review.

## 10. Explicit non-goals

- No use of Muse branding in BROKER's identity or customer-facing commercial materials.
- No control of the Muse consumer application or access to its private conversations.
- No scraping, session-cookie reuse, or browser automation as an integration substitute.
- No live supplier outreach, purchases, payments, deployments, or production credential changes in the initial connector phase.
- No claim of 24/7 availability until a deployed service, monitoring, and operational ownership are demonstrated.
