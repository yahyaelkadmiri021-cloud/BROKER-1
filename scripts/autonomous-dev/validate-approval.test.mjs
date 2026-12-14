import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256OfPatch, validateApprovalRecord } from './validate-approval.mjs';

const now = Date.parse('2026-12-14T18:00:00.000Z');
const patch = 'diff --git a/apps/api/src/a.js b/apps/api/src/a.js\n';
const digest = sha256OfPatch(patch);
const record = overrides => ({
  schemaVersion: 1,
  decision: 'approved',
  reviewer: 'repository-owner',
  patchSha256: digest,
  approvedAt: new Date(now - 60_000).toISOString(),
  expiresAt: new Date(now + 60_000).toISOString(),
  ...overrides
});

test('accepts a current approval bound to the exact patch digest', () => {
  const result = validateApprovalRecord(record(), { expectedPatchSha256: digest, now });
  assert.equal(result.valid, true);
  assert.equal(result.safety.patchApplied, false);
  assert.equal(result.safety.cryptographicallyAuthenticated, false);
});

test('rejects an approval for a different patch digest', () => {
  const result = validateApprovalRecord(record(), { expectedPatchSha256: 'a'.repeat(64), now });
  assert.ok(result.reasons.includes('patch_digest_mismatch'));
});

test('rejects missing, rejected, or malformed approval records', () => {
  assert.equal(validateApprovalRecord(null, { expectedPatchSha256: digest, now }).valid, false);
  assert.ok(validateApprovalRecord(record({ decision: 'rejected' }), { expectedPatchSha256: digest, now }).reasons.includes('approval_not_granted'));
  assert.ok(validateApprovalRecord(record({ reviewer: '  ' }), { expectedPatchSha256: digest, now }).reasons.includes('invalid_reviewer'));
});

test('rejects expired, future, and excessively long approval windows', () => {
  assert.ok(validateApprovalRecord(record({ expiresAt: new Date(now - 1).toISOString() }), { expectedPatchSha256: digest, now }).reasons.includes('approval_expired_or_invalid'));
  assert.ok(validateApprovalRecord(record({ approvedAt: new Date(now + 1).toISOString() }), { expectedPatchSha256: digest, now }).reasons.includes('approval_time_out_of_window'));
  assert.ok(validateApprovalRecord(record({ expiresAt: new Date(now + 48 * 60 * 60 * 1000).toISOString() }), { expectedPatchSha256: digest, now }).reasons.includes('approval_window_too_long'));
});

test('rejects invalid digest formats and does not execute or apply anything', () => {
  const result = validateApprovalRecord(record({ patchSha256: 'not-a-digest' }), { expectedPatchSha256: digest, now });
  assert.ok(result.reasons.includes('invalid_patch_digest'));
  assert.equal(result.safety.commandsExecuted, false);
  assert.equal(result.safety.gitWritesPerformed, false);
});
