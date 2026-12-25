import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiServer } from '../src/server.js';

async function withServer(t) {
  const server = createApiServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

async function quote(base, body) {
  const response = await fetch(`${base}/api/v1/quotes/commission`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: response.status, json: await response.json() };
}

test('commission quote returns exact integer fee split and provider net', async (t) => {
  const base = await withServer(t);
  const response = await quote(base, { amountMinor: 25000, platformRateBps: 1000, referralRateBps: 200 });
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, {
    amountMinor: 25000,
    platformFeeMinor: 2500,
    referralFeeMinor: 500,
    providerNetMinor: 22000
  });
});

test('commission quote applies default platform rate and zero referral when omitted', async (t) => {
  const base = await withServer(t);
  const response = await quote(base, { amountMinor: 25000 });
  assert.equal(response.status, 200);
  assert.equal(response.json.platformFeeMinor, 2500);
  assert.equal(response.json.referralFeeMinor, 0);
  assert.equal(response.json.providerNetMinor, 22500);
});

test('commission quote rejects invalid and over-100% rate combinations as 422', async (t) => {
  const base = await withServer(t);
  const negativeAmount = await quote(base, { amountMinor: -1 });
  assert.equal(negativeAmount.status, 422);
  assert.equal(negativeAmount.json.error, 'invalid_request');

  const rateOutOfRange = await quote(base, { amountMinor: 1000, platformRateBps: 10001 });
  assert.equal(rateOutOfRange.status, 422);

  const combinedOver100 = await quote(base, { amountMinor: 1000, platformRateBps: 8000, referralRateBps: 3000 });
  assert.equal(combinedOver100.status, 422);
  assert.match(combinedOver100.json.message, /100%/);
});
