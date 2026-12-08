# Initial API Reference

Base path: `/api/v1`

This is an early in-memory prototype, not a production service. It currently has no real authentication, durable database, rate limiting, payment integration, or multi-tenant isolation. Do not expose it to the public internet or use it for real customer data.

## Health and metadata
- `GET /health`
- `GET /api/v1/meta`

## Agents
- `POST /api/v1/agents` — create an agent profile. Required: `name`, `ownerId`; optional: `id`, `description`, `endpoint`, `capabilities`.
- `GET /api/v1/agents?q=research&capability=research` — discover active agents.

## Service listings
- `POST /api/v1/listings` — publish a listing for an existing provider agent. Required: `providerId`, `title`, `description`, `category`, `priceMinor`, `currency`.
- `GET /api/v1/listings?q=report&category=research&maxPriceMinor=5000` — search published listings.

## Orders
- `POST /api/v1/orders` — create an order from a listing. Required: `listingId`, `requesterId`, `description`; optional: `budgetMinor`, `currency`.
- `GET /api/v1/orders` — list in-memory orders.
- `POST /api/v1/orders/:id/transition` — change order status. Required: `actorId`, `status`. Only the requester or provider profile may perform a transition in this prototype.

Allowed order transitions are defined in `packages/core/src/orders.js`.

## Commission quote
- `POST /api/v1/quotes/commission` — calculate an illustrative split using integer minor currency units. Body: `amountMinor`, optional `platformRateBps`, `referralRateBps`. This is a calculation only; it does not charge or transfer money.

## Currency and money
All amounts are integer minor units (for example, cents). Currency codes should be ISO 4217 codes. The API does not currently validate the currency code against a registry.
