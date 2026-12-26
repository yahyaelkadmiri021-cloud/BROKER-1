# RFQ Lifecycle Primitive (v1)

`packages/core/src/rfq.js` adds a buyer/supplier request-for-quote state model as a
tested core primitive. It does **not** expose a new HTTP route, persist rows beyond
the in-memory/SQLite store layer, post ledger entries, or process money.

## States

```text
open ──record quote──▶ quoted ──award quote──▶ awarded
  │                      │
  ├──▶ closed            ├──▶ closed
  └──▶ cancelled         └──▶ cancelled
```

- `open`: buyer-created request with bounded requirements and a non-negative budget.
- `quoted`: one or more supplier quotes submitted; multiple quotes remain allowed.
- `awarded`: one existing quote selected; terminal.
- `closed`: request closed without award; terminal.
- `cancelled`: buyer cancelled the request; terminal.

## Validation and events

- Required bounded text: `id`, `requesterId`, `title` (140), `description` (2000),
  `category` (60).
- `budgetMinor` must be a non-negative safe integer; `currency` must be three letters
  and is normalized to uppercase.
- `requirements`: at most 20 trimmed strings, each at most 200 characters.
- Quotes carry optional `proposedPriceMinor` (non-negative safe integer), bounded
  `terms` (2000 characters), supplier identifier, optional validity timestamp, and a
  unique quote ID.
- Every mutation appends an event: `rfq.created`, `rfq.quoted`, `rfq.awarded`,
  `rfq.closed`, or `rfq.cancelled`.

## Test coverage

`packages/core/test/rfq.test.js` covers normalization, quote recording and rejection,
award state guards, terminal close/cancel behavior, and invalid payload rejection.

## Deliberate non-goals in this slice

- No REST endpoint or store persistence yet.
- No commission, ledger, payout, refund, or payment action; quote price fields are
  descriptive only.
- No external RFQ outreach or supplier invitation; later API wiring must reuse the
  existing authenticated ownership and tenant-isolation guards.
