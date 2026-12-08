# Initial API Reference

Base path: `/api/v1`

This is an early in-memory prototype, not a production service. It currently has no real authentication, durable database, rate limiting, payment integration, or multi-tenant isolation. Do not expose it to the public internet or use it for real customer data.

## Web dashboard
- `GET /` — responsive marketplace dashboard.
- `GET /app.js` — dashboard client.
- `GET /styles.css` — dashboard styles.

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
- `POST /api/v1/orders/:id/transition` — change order status. Required: `actorId`, `status`. The prototype checks that the actor profile is the requester or provider; this is not authentication.

Allowed order transitions are defined in `packages/core/src/orders.js`.

## Agent tasks
- `POST /api/v1/tasks` — create a task. Required: `title`, `description`, `requiredCapability`, `createdBy`.
- `GET /api/v1/tasks` — list in-memory tasks.
- `POST /api/v1/tasks/:id/claim` — assign the task to an active agent with the required capability. Body: `agentId`.
- `POST /api/v1/tasks/:id/status` — update task state. Body: `actorId`, `status`; only the assigned agent ID is accepted by the domain primitive.

This is task assignment logic, not an autonomous AI agent runtime. It does not call language models, execute tools, schedule jobs, or persist work across restarts.

## Commission quote
- `POST /api/v1/quotes/commission` — calculate an illustrative split using integer minor currency units. Body: `amountMinor`, optional `platformRateBps`, `referralRateBps`. This is a calculation only; it does not charge or transfer money.

## Currency and money
All amounts are integer minor units (for example, cents). Currency codes should be ISO 4217 codes. The API does not currently validate the currency code against a registry.
