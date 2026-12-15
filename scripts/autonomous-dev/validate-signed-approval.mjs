import crypto from 'node:crypto';
import { validateTaskBoundApproval } from './validate-task-approval.mjs';
import { canonicalApprovalPayload } from './approval-payload.mjs';

/**
 * Validate the task/patch/time claims and verify an Ed25519 signature using a
 * public key supplied by trusted runtime configuration, never by the record.
 */
export function validateSignedTaskBoundApproval({
  proposal,
  approvalRecord,
  expectedPatchSha256,
  approvalPublicKey,
  now = Date.now()
} = {}) {
  const base = validateTaskBoundApproval({ proposal, approvalRecord, expectedPatchSha256, now });
  const reasons = [...base.reasons];

  if (typeof approvalPublicKey !== 'string' || !approvalPublicKey.trim()) {
    reasons.push('trusted_approval_public_key_missing');
  }
  if (typeof approvalRecord?.signature !== 'string' ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(approvalRecord.signature) ||
      approvalRecord.signature.length > 256) {
    reasons.push('approval_signature_missing_or_malformed');
  }

  if (reasons.length === 0) {
    try {
      const key = crypto.createPublicKey(approvalPublicKey);
      if (key.asymmetricKeyType !== 'ed25519') {
        reasons.push('approval_key_must_be_ed25519');
      } else {
        const signature = Buffer.from(approvalRecord.signature, 'base64');
        const valid = crypto.verify(null, canonicalApprovalPayload(approvalRecord), key, signature);
        if (!valid) reasons.push('approval_signature_invalid');
      }
    } catch {
      reasons.push('approval_signature_verification_failed');
    }
  }

  return {
    valid: reasons.length === 0,
    reasons: [...new Set(reasons)],
    scope: 'single-proposal-exact-patch-and-signed-approval-only',
    safety: {
      ...base.safety,
      reviewerCryptographicallyAuthenticated: reasons.length === 0,
      trustedPublicKeyProvidedByRuntime: typeof approvalPublicKey === 'string' && approvalPublicKey.trim().length > 0
    }
  };
}
