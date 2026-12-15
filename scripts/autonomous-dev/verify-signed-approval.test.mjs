import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { approvalSigningPayload, verifySignedApproval } from './verify-signed-approval.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
const trustedPublicKeys = { 'owner-key-1': publicPem };

function signedRecord(overrides = {}) {
  const record = {
    schemaVersion: 1,
    decision: 'approved',
    reviewer: 'repository-owner',
    taskId: 'a1b2c3d4e5f6',
    proposalRule: 'invalid_package_json',
    proposalPath: 'apps/api/package.json',
    patchSha256: 'a'.repeat(64),
    approvedAt: '2026-12-15T10:00:00.000Z',
    expiresAt: '2026-12-15T11:00:00.000Z',
    keyId: 'owner-key-1',
    ...overrides
  };
  record.signature = sign(null, approvalSigningPayload(record), privateKey).toString('base64');
  return record;
}

test('accepts a valid Ed25519 signature from a trusted key', () => {
  const result = verifySignedApproval({ approvalRecord: signedRecord(), trustedPublicKeys });
  assert.equal(result.valid, true);
  assert.equal(result.authenticated, true);
  assert.equal(result.keyId, 'owner-key-1');
});

test('rejects a signature after any security-relevant field is changed', () => {
  const record = signedRecord();
  record.proposalPath = 'apps/api/other.json';
  const result = verifySignedApproval({ approvalRecord: record, trustedPublicKeys });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('signature_verification_failed'));
});

test('rejects an unknown key ID even when signature encoding is valid', () => {
  const result = verifySignedApproval({
    approvalRecord: signedRecord({ keyId: 'untrusted-key' }),
    trustedPublicKeys
  });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('untrusted_key_id'));
});

test('rejects malformed and non-approved records before cryptographic verification', () => {
  const result = verifySignedApproval({
    approvalRecord: signedRecord({ decision: 'denied' }),
    trustedPublicKeys
  });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('approval_not_approved'));
});

test('rejects non-Ed25519 trusted public keys', () => {
  const { publicKey: rsaPublic } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const result = verifySignedApproval({
    approvalRecord: signedRecord(),
    trustedPublicKeys: { 'owner-key-1': rsaPublic.export({ type: 'spki', format: 'pem' }) }
  });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('trusted_key_not_ed25519'));
});

test('signing payload is domain separated and stable across signature metadata', () => {
  const record = signedRecord();
  const first = approvalSigningPayload(record);
  const second = approvalSigningPayload({ ...record, signature: 'different', keyId: 'other-metadata' });
  assert.deepEqual(first, second);
});
