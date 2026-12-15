import crypto from 'node:crypto';

const SIGNED_FIELDS = Object.freeze([
  'schemaVersion', 'decision', 'reviewer', 'patchSha256', 'approvedAt',
  'expiresAt', 'taskId', 'proposalRule', 'proposalPath'
]);

/** Canonical payload: fixed field order, exact string/number values, no extras. */
export function approvalPayload(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('Approval record must be an object');
  }
  const payload = {};
  for (const field of SIGNED_FIELDS) {
    if (!Object.hasOwn(record, field)) throw new TypeError('Approval record is missing a signed field');
    payload[field] = record[field];
  }
  return Buffer.from(JSON.stringify(payload), 'utf8');
}

/**
 * Verify an Ed25519 signature over the exact task-bound approval payload.
 * The public key must come from trusted deployment configuration, never the record.
 */
export function verifyApprovalSignature(record, publicKeyPem) {
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) {
    return { valid: false, reason: 'trusted_approval_public_key_missing' };
  }
  if (typeof record?.signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(record.signature)) {
    return { valid: false, reason: 'approval_signature_missing_or_malformed' };
  }
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') {
      return { valid: false, reason: 'approval_key_must_be_ed25519' };
    }
    const valid = crypto.verify(null, approvalPayload(record), key, Buffer.from(record.signature, 'base64'));
    return { valid, reason: valid ? null : 'approval_signature_invalid' };
  } catch {
    return { valid: false, reason: 'approval_signature_verification_failed' };
  }
}
