# Listing Field Validation Bounds (v1)

Applied in `packages/core/src/listings.js` (`createListing`). Bounds tighten input
rejection before persistence; they do not change pricing, commissions, or money
movement. Invalid values throw `TypeError`; the API maps those to `422 invalid_request`.

## Enforced rules

| Field | Rule |
|---|---|
| `title` | Required trimmed string; at most 120 characters |
| `description` | Required trimmed string; at most 2000 characters |
| `category` | Required trimmed string; at most 60 characters |
| `currency` | Exactly three letters; normalized to uppercase (ISO-4217 style code) |
| `priceMinor` | Non-negative safe integer |
| `deliveryDays` | Integer from 1 to 365 |
| `capabilities` | At most 30 non-empty strings, each ≤ 80 characters; trimmed/deduplicated |
| `tags` | At most 30 non-empty strings, each ≤ 40 characters; trimmed/deduplicated |
| `availability` | One of `available`, `limited`, `unavailable` |
| `terms` | String ≤ 2000 characters; trimmed |

## Tests

`packages/core/test/listings.test.js` covers normalization (lowercase currency,
trimming, deduplication) and rejection of malformed currency, overlong text fields,
out-of-window delivery days, and unsupported availability values.

## Compatibility note

The change rejects only payloads that previously bypassed structural checks
(garbled currencies, unbounded titles/descriptions, delivery windows beyond a year).
Valid existing listings and tests remain accepted; no database migration is required
because rejected values never reach persisted state.
