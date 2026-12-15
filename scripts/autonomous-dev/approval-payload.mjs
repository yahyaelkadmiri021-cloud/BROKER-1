const SIGNED_FIELDS = Object.freeze([
  'schemaVersion', 'decision', 'reviewer', 'patchSha256', 'approvedAt',
  'expiresAt', 'taskId', 'proposalRule', 'proposalPath'
]);

/** Stable JSON bytes for the claims covered by an approval signature. */
export function canonicalApprovalPayload(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError('Approval record must be an object');
  }
  const payload = {};
  for (const field of SIGNED_FIELDS) payload[field] = record[field] ?? null;
  return Buffer.from(JSON.stringify(payload), 'utf8');
}
