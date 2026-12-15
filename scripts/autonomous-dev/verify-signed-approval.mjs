import { createPublicKey, verify as verifySignature } from 'node:crypto';

const SIGNED_FIELDS = [
  'schemaVersion', 'decision', 'reviewer', 'taskId', 'proposalRule',
  'proposalPath', 'patchSha256', 'approvedAt', 'expiresAt', 'keyId'
];
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_APPROVAL_WINDOW_MS = 24 * 60 * 60 * 1000;
const SIGNATURE_BYTES = 64;

export function approvalSigningPayload(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('approval_record_required');
  }
  const payload = {};
  for (const field of SIGNED_FIELDS) payload[field] = record[field] ?? null;
  return Buffer.from('BROKER-APPROVAL-ED25519-V1\\n' + JSON.stringify(payload), 'utf8');
}

/**
 * A valid signature proves possession of the private key, not legal identity.
 * The operator must bind keyId to a human reviewer outside this repository.
 */
export function verifySignedApproval({ approvalRecord, trustedPublicKeys, now = Date.now() } = {}) {
  if (!approvalRecord || typeof approvalRecord !== 'object' || Array.isArray(approvalRecord)) {
    return { valid: false, reasons: ['approval_record_required'], authenticated: false };
  }

  const reasons = [];
  const { keyId, signature } = approvalRecord;
  if (!trustedPublicKeys || typeof trustedPublicKeys !== 'object' || Array.isArray(trustedPublicKeys)) {
    reasons.push('trusted_public_keys_required');
  }
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) reasons.push('invalid_key_id');
  if (approvalRecord.schemaVersion !== 1) reasons.push('unsupported_schema_version');
  if (approvalRecord.decision !== 'approved') reasons.push('approval_not_approved');
  if (typeof approvalRecord.reviewer !== 'string' || approvalRecord.reviewer.trim().length === 0 || approvalRecord.reviewer.length > 120) reasons.push('reviewer_required');
  if (typeof approvalRecord.taskId !== 'string' || !/^[a-f0-9]{12}$/.test(approvalRecord.taskId)) reasons.push('invalid_task_id');
  if (typeof approvalRecord.proposalRule !== 'string' || !/^[a-z0-9_]{1,64}$/.test(approvalRecord.proposalRule)) reasons.push('invalid_proposal_rule');
  const proposalPath = approvalRecord.proposalPath;
  if (typeof proposalPath !== 'string' || proposalPath.length === 0 || proposalPath.length > 512 ||
      proposalPath.startsWith('/') || proposalPath.includes('\\\\') || proposalPath.includes('\\0') ||
      proposalPath.split('/').some(part => !part || part === '.' || part === '..')) {
    reasons.push('invalid_proposal_path');
  }
  if (typeof approvalRecord.patchSha256 !== 'string' || !SHA256.test(approvalRecord.patchSha256)) reasons.push('invalid_patch_digest');

  if (typeof approvalRecord.approvedAt !== 'string' || typeof approvalRecord.expiresAt !== 'string') {
    reasons.push('invalid_approval_timestamps');
  } else {
    const approvedAt = Date.parse(approvalRecord.approvedAt);
    const expiresAt = Date.parse(approvalRecord.expiresAt);
    if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt)) {
      reasons.push('invalid_approval_timestamps');
    } else {
      if (approvedAt > now || approvedAt < now - MAX_APPROVAL_WINDOW_MS) reasons.push('approval_time_out_of_window');
      if (expiresAt <= now || expiresAt <= approvedAt) reasons.push('approval_expired_or_invalid');
      if (expiresAt - approvedAt > MAX_APPROVAL_WINDOW_MS) reasons.push('approval_window_too_long');
    }
  }

  if (typeof signature !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(signature)) {
    reasons.push('invalid_signature_encoding');
  } else {
    const bytes = Buffer.from(signature, 'base64');
    if (bytes.length !== SIGNATURE_BYTES || bytes.toString('base64') !== signature) reasons.push('invalid_signature_encoding');
  }
  if (reasons.length) return { valid: false, reasons: [...new Set(reasons)], authenticated: false };

  const publicKey = Object.hasOwn(trustedPublicKeys, keyId) ? trustedPublicKeys[keyId] : null;
  if (typeof publicKey !== 'string' || publicKey.length === 0) {
    return { valid: false, reasons: ['untrusted_key_id'], authenticated: false };
  }

  try {
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'ed25519') {
      return { valid: false, reasons: ['trusted_key_not_ed25519'], authenticated: false };
    }
    const valid = verifySignature(null, approvalSigningPayload(approvalRecord), key, Buffer.from(signature, 'base64'));
    return valid
      ? { valid: true, reasons: [], authenticated: true, keyId }
      : { valid: false, reasons: ['signature_verification_failed'], authenticated: false };
  } catch {
    return { valid: false, reasons: ['signature_verification_failed'], authenticated: false };
  }
}
