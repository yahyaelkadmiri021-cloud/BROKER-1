import { calculateCommission } from './commissions.js';

// Commercial policy constants. These describe illustrative commercial rules
// only; they do not move money, create invoices, or settle payments.

// Referral commission is calculated on the sale value (gross transaction
// amount), never on gross margin. Standard 10%, premium 20%.
export const REFERRAL_COMMISSION_BPS = Object.freeze({
  standard: 1000,
  premium: 2000
});

// Target commercial gross margin: (price - cost) / price = 30%. This is a
// pricing target and must not be blended with referral commission rates.
export const TARGET_GROSS_MARGIN_BPS = 3000;

function requireSafeNonNegativeInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}

export function resolveReferralRateBps(level = 'standard') {
  const rate = REFERRAL_COMMISSION_BPS[level];
  if (!Number.isInteger(rate)) {
    throw new TypeError('unknown referral level: expected "standard" (10%) or "premium" (20%)');
  }
  return rate;
}

// Referral fee uses the sale value as its base. The platform fee is set to
// zero here so the returned referral figure can be audited independently of
// platform commission policy.
export function referralCommissionFromSaleValue({ saleValueMinor, level = 'standard' } = {}) {
  const amountMinor = requireSafeNonNegativeInteger(saleValueMinor, 'saleValueMinor');
  const referralRateBps = resolveReferralRateBps(level);
  const split = calculateCommission({
    amountMinor,
    platformRateBps: 0,
    referralRateBps
  });
  return {
    base: 'sale_value',
    saleValueMinor: amountMinor,
    referralRateBps,
    referralFeeMinor: split.referralFeeMinor
  };
}

export function evaluateGrossMargin({ priceMinor, costMinor } = {}) {
  const price = requireSafeNonNegativeInteger(priceMinor, 'priceMinor');
  const cost = requireSafeNonNegativeInteger(costMinor, 'costMinor');
  if (price === 0) throw new TypeError('priceMinor must be greater than zero to evaluate margin');
  const priceBig = BigInt(price);
  const costBig = BigInt(cost);
  const grossMarginBps = Number((priceBig - costBig) * 10000n / priceBig);
  return {
    basis: 'sale_price_minus_cost',
    priceMinor: price,
    costMinor: cost,
    grossMarginBps,
    targetBps: TARGET_GROSS_MARGIN_BPS,
    meetsTarget: grossMarginBps >= TARGET_GROSS_MARGIN_BPS
  };
}

export function describeCommercialRules() {
  return Object.freeze({
    referralCommission: Object.freeze({
      base: 'sale_value',
      levels: REFERRAL_COMMISSION_BPS,
      note: 'Referral commission is 10% (standard) or 20% (premium) of sale value, not of gross margin.'
    }),
    grossMargin: Object.freeze({
      targetBps: TARGET_GROSS_MARGIN_BPS,
      note: 'The 30% target gross margin = (price - cost) / price; it is a pricing target and is separate from referral commission.'
    }),
    monetaryNature: 'Illustrative policy helpers only; no payment, payout, or settlement is performed.'
  });
}
