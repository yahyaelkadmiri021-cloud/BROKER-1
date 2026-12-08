export function calculateCommission({ amountMinor, platformRateBps = 1000, referralRateBps = 0 }) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) throw new TypeError('amountMinor must be a non-negative safe integer');
  for (const [name, rate] of Object.entries({ platformRateBps, referralRateBps })) {
    if (!Number.isInteger(rate) || rate < 0 || rate > 10000) throw new TypeError(`${name} must be between 0 and 10000 basis points`);
  }
  if (platformRateBps + referralRateBps > 10000) throw new RangeError('combined commission cannot exceed 100%');
  const platformFeeMinor = Math.floor(amountMinor * platformRateBps / 10000);
  const referralFeeMinor = Math.floor(amountMinor * referralRateBps / 10000);
  return { amountMinor, platformFeeMinor, referralFeeMinor, providerNetMinor: amountMinor - platformFeeMinor - referralFeeMinor };
}
