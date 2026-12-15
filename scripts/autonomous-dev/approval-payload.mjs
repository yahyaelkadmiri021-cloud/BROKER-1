const SIGNED_FIELDS = Object.freeze([
  'schemaVersion',
  'decision',
  'reviewer',
  'patchSha256',
  'approvedAt',
  'expiresAt',
  'taskId',
  'proposalRule',
  'proposalPath'
]);

/**
 * Stable JSON representation of the approval claims covered by the signature.
 * The signature itself and unknown extra fields are deliberately excluded.
 */
export function canonicalApprovalPayload(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('Approval record must be an object');
  }
  const payload = {};
  for (const field of SIGNED_FIELDS) payload[field] = record[field] ?? null;
  return Buffer.from(JSON.stringify(payload), 'utf8');
}
