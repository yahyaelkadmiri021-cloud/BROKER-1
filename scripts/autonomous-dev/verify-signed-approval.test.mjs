import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { approvalSigningPayload, verifySignedApproval } from './verify-signed-approval.mjs';

const NOW = Date.parse('2026-12-15T10:30:00.000Z');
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

const verify = (approvalRecord, extra = {}) =>
  verifySignedApproval({ approvalRecord, trustedPublicKeys, now: NOW, ...extra });

test('accepts a valid Ed25519 signature from a trusted key', () => {
  const result = verify(signedRecord());
  assert.equal(result.valid, true);
  assert.equal(result.authenticated, true);
  assert.equal(result.keyId, 'owner-key-1');
});

test('rejects a signature after a signed identity or patch field is changed', () => {
  const record = signedRecord();
  record.proposalPath = 'apps/api/other.json';
  const result = verify(record);
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('signature_verification_failed'));
});

test('binds the key ID into the signed payload', () => {
  const record = signedRecord();
  record.keyId = 'other-trusted-key';
  const result = verify(record, { trustedPublicKeys: { 'other-trusted-key': publicPem } });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('signature_verification_failed'));
});

test('rejects an unknown key ID', () => {
  const result = verify(signedRecord({ keyId: 'untrusted-key' }));
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('untrusted_key_id'));
});

test('fails closed when the trusted public-key map is missing', () => {
  const result = verifySignedApproval({ approvalRecord: signedRecord(), now: NOW });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('trusted_public_keys_required'));
});

test('rejects malformed and non-approved records before cryptographic verification', () => {
  const result = verify(signedRecord({ decision: 'denied' }));
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('approval_not_approved'));
});

test('rejects malformed signature encodings', () => {
  const record = signedRecord();
  record.signature = 'not-base64';
  const result = verify(record);
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('invalid_signature_encoding'));
});

test('rejects non-Ed25519 trusted public keys', () => {
  const { publicKey: rsaPublic } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const result = verify(signedRecord(), {
    trustedPublicKeys: { 'owner-key-1': rsaPublic.export({ type: 'spki', format: 'pem' }) }
  });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('trusted_key_not_ed25519'));
});

test('rejects expired approvals even when their signature is cryptographically valid', () => {
  const result = verify(signedRecord(), { now: Date.parse('2026-12-15T11:00:00.000Z') });
  assert.equal(result.valid, false);
  assert.ok(result.reasons.includes('approval_expired_or_invalid'));
});

test('rejects approvals issued in the future or with excessive validity windows', () => {
  const future = verify(signedRecord({ approvedAt: '2026-12-15T10:31:00.000Z' }));
  assert.ok(future.reasons.includes('approval_time_out_of_window'));
  const longWindow = verify(signedRecord({ expiresAt: '2026-12-16T10:00:01.000Z' }));
  assert.ok(longWindow.reasons.includes('approval_window_too_long'));
});

test('signing payload is domain separated and includes the selected key ID', () => {
  const record = signedRecord();
  const first = approvalSigningPayload(record);
  const second = approvalSigningPayload({ ...record, signature: 'different' });
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, approvalSigningPayload({ ...record, keyId: 'another-key' }));
});
