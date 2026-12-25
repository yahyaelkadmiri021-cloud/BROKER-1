import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REFERRAL_COMMISSION_BPS,
  TARGET_GROSS_MARGIN_BPS,
  resolveReferralRateBps,
  referralCommissionFromSaleValue,
  evaluateGrossMargin,
  describeCommercialRules
} from '../src/commercial-rules.js';

test('referral levels are fixed at 10% and 20% of sale value', () => {
  assert.equal(REFERRAL_COMMISSION_BPS.standard, 1000);
  assert.equal(REFERRAL_COMMISSION_BPS.premium, 2000);
  assert.equal(resolveReferralRateBps('standard'), 1000);
  assert.equal(resolveReferralRateBps('premium'), 2000);
  assert.throws(() => resolveReferralRateBps('gold'), /unknown referral level/);
});

test('referral commission uses the sale value as its base, not margin', () => {
  const standard = referralCommissionFromSaleValue({ saleValueMinor: 100000, level: 'standard' });
  assert.deepEqual(standard, {
    base: 'sale_value',
    saleValueMinor: 100000,
    referralRateBps: 1000,
    referralFeeMinor: 10000
  });
  const premium = referralCommissionFromSaleValue({ saleValueMinor: 100000, level: 'premium' });
  assert.equal(premium.referralFeeMinor, 20000);
});

test('rejects malformed sale values before calculating a referral fee', () => {
  for (const saleValueMinor of [1.5, -1, NaN, '1000']) {
    assert.throws(
      () => referralCommissionFromSaleValue({ saleValueMinor }),
      /saleValueMinor must be a non-negative safe integer/
    );
  }
});

test('gross margin target is 30% of price and stays distinct from commission', () => {
  assert.equal(TARGET_GROSS_MARGIN_BPS, 3000);
  const onTarget = evaluateGrossMargin({ priceMinor: 10000, costMinor: 7000 });
  assert.equal(onTarget.grossMarginBps, 3000);
  assert.equal(onTarget.meetsTarget, true);
  const belowTarget = evaluateGrossMargin({ priceMinor: 10000, costMinor: 8000 });
  assert.equal(belowTarget.grossMarginBps, 2000);
  assert.equal(belowTarget.meetsTarget, false);
  // A 20% referral fee on the same sale must not be read as a 20% margin.
  const referral = referralCommissionFromSaleValue({ saleValueMinor: 10000, level: 'premium' });
  assert.equal(referral.referralFeeMinor, 2000);
  assert.notEqual(referral.referralRateBps, onTarget.grossMarginBps);
});

test('rejects invalid margin inputs and zero price', () => {
  assert.throws(() => evaluateGrossMargin({ priceMinor: 0, costMinor: 0 }), /priceMinor must be greater than zero/);
  assert.throws(() => evaluateGrossMargin({ priceMinor: 1000, costMinor: -5 }), /costMinor must be a non-negative safe integer/);
});

test('policy description exposes both rules without monetary action', () => {
  const description = describeCommercialRules();
  assert.equal(description.referralCommission.levels.standard, 1000);
  assert.equal(description.grossMargin.targetBps, 3000);
  assert.match(description.monetaryNature, /no payment, payout, or settlement/i);
  assert.throws(() => { description.referralCommission.levels.standard = 5; });
});
