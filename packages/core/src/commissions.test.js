import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCommission } from './commissions.js';

test('calculates ordinary commission splits in minor currency units', () => {
  assert.deepEqual(calculateCommission({
    amountMinor: 10000,
    platformRateBps: 1000,
    referralRateBps: 500
  }), {
    amountMinor: 10000,
    platformFeeMinor: 1000,
    referralFeeMinor: 500,
    providerNetMinor: 8500
  });
});

test('keeps commission rounding exact for maximum safe integer amounts', () => {
  const amountMinor = Number.MAX_SAFE_INTEGER;
  const result = calculateCommission({
    amountMinor,
    platformRateBps: 3333,
    referralRateBps: 1234
  });
  const amount = BigInt(amountMinor);
  const expectedPlatform = amount * 3333n / 10000n;
  const expectedReferral = amount * 1234n / 10000n;
  assert.equal(result.platformFeeMinor, Number(expectedPlatform));
  assert.equal(result.referralFeeMinor, Number(expectedReferral));
  assert.equal(result.providerNetMinor, Number(amount - expectedPlatform - expectedReferral));
  assert.equal(result.platformFeeMinor + result.referralFeeMinor + result.providerNetMinor, amountMinor);
});

test('rejects combined commission rates above the order amount', () => {
  assert.throws(() => calculateCommission({
    amountMinor: 100,
    platformRateBps: 6000,
    referralRateBps: 4001
  }), /combined commission cannot exceed 100%/);
});

test('handles zero-value orders and zero commission rates without drift', () => {
  assert.deepEqual(calculateCommission({
    amountMinor: 0,
    platformRateBps: 0,
    referralRateBps: 0
  }), {
    amountMinor: 0,
    platformFeeMinor: 0,
    referralFeeMinor: 0,
    providerNetMinor: 0
  });
});

test('handles a full platform commission without a negative provider balance', () => {
  assert.deepEqual(calculateCommission({
    amountMinor: 101,
    platformRateBps: 10000,
    referralRateBps: 0
  }), {
    amountMinor: 101,
    platformFeeMinor: 101,
    referralFeeMinor: 0,
    providerNetMinor: 0
  });
});

test('rejects negative and unsafe order amounts', () => {
  for (const amountMinor of [-1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => calculateCommission({ amountMinor }), {
      name: 'TypeError',
      message: 'amountMinor must be a non-negative safe integer'
    });
  }
});
