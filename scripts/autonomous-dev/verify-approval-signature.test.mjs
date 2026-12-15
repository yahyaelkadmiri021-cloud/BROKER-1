import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { approvalPayload, verifyApprovalSignature } from './verify-approval-signature.mjs';

function signedFixture() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const record = {
    schemaVersion: 1,
    decision: 'approved',
    reviewer: 'owner',
    patchSha256: 'a'.repeat(64),
    approvedAt: '2026-12-15T12:00:00.000Z',
    expiresAt: '2026-12-15T13:00:00.000Z',
    taskId: 'a1b2c3d4e5f6',
    proposalRule: 'invalid_package_json',
    proposalPath: 'apps/api/package.json'
  };
  record.signature = crypto.sign(null, approvalPayload(record), privateKey).toString('base64');
  return { record, publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

test('verifies a valid Ed25519 signature from the trusted configured key', () => {
  const { record, publicKey } = signedFixture();
  assert.deepEqual(verifyApprovalSignature(record, publicKey), { valid: true, reason: null });
});

test('rejects missing trusted public key', () => {
  const { record } = signedFixture();
  assert.equal(verifyApprovalSignature(record, undefined).reason, 'trusted_approval_public_key_missing');
});

test('rejects a changed task, path, or patch digest', () => {
  const { record, publicKey } = signedFixture();
  for (const field of ['taskId', 'proposalPath', 'patchSha256', 'reviewer']) {
    const changed = { ...record, [field]: field === 'patchSha256' ? 'b'.repeat(64) : 'changed-value' };
    assert.equal(verifyApprovalSignature(changed, publicKey).valid, false, field);
  }
});

test('rejects a signature created by an untrusted key', () => {
  const { record } = signedFixture();
  const other = crypto.generateKeyPairSync('ed25519').publicKey
    .export({ type: 'spki', format: 'pem' }).toString();
  assert.equal(verifyApprovalSignature(record, other).valid, false);
});

test('rejects non-Ed25519 keys and malformed records', () => {
  const { record } = signedFixture();
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey
    .export({ type: 'spki', format: 'pem' }).toString();
  assert.equal(verifyApprovalSignature(record, rsa).reason, 'approval_key_must_be_ed25519');
  assert.throws(() => approvalPayload({}), /missing a signed field/);
});
