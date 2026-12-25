# Commercial Rules — Referral Commission vs Gross Margin

Scope: illustrative, deterministic policy helpers in `packages/core/src/commercial-rules.js`.
No payment provider, payout, reserve, settlement, or ledger posting is created here.

## Referral commission (base: sale value)

| Level | Rate | Basis |
| --- | --- | --- |
| standard | 10% (`1000` basis points) | Sale value (gross order amount in minor units) |
| premium | 20% (`2000` basis points) | Sale value (gross order amount in minor units) |

`referralCommissionFromSaleValue({ saleValueMinor, level })` returns
`{ base: 'sale_value', saleValueMinor, referralRateBps, referralFeeMinor }`.
The referral fee is computed from the sale value; it is never derived from profit or margin.
Calculation uses the existing exact integer `calculateCommission` helper with the platform
rate set to zero so the referral component can be audited independently.

## Gross margin target (separate commercial rule)

- Target gross margin: 30% (`3000` basis points).
- Formula: `grossMarginBps = ((priceMinor - costMinor) * 10000) / priceMinor`.
- `evaluateGrossMargin({ priceMinor, costMinor })` returns the margin and `meetsTarget`.

The 30% gross margin is a pricing target. It must not be blended with the 10%/20% referral
commission: one is profit over cost relative to price; the other is a fee on the sale value.

## Boundaries

- Inputs are non-negative safe integers in minor currency units; zero price is rejected for
  margin evaluation.
- These helpers produce figures only. They do not move funds, create invoices, entitle a
  referrer to payout, or replace reviewed accounting records.
- Payment, refund, and settlement integrations remain blocked pending legal, compliance,
  security, and founder approval (see `docs/ledger-accounting.md` and roadmap Phase 3).

## Tests

- `packages/core/test/commercial-rules.test.js` covers rate resolution, sale-value base
  math, invalid inputs, margin target comparison, commission/margin separation, and the
  frozen policy description.
