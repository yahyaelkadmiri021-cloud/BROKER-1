import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_APPROVAL_WINDOW_MS = 24 * 60 * 60 * 1000;
const SHA256 = /^[a-f0-9]{64}$/;

export function validateApprovalRecord(record, { expectedPatchSha256, now = Date.now() } = {}) {
  const reasons = [];
  if (!record || record.schemaVersion !== 1) reasons.push('unsupported_schema');
  if (!SHA256.test(expectedPatchSha256 || '')) reasons.push('invalid_expected_patch_digest');
  if (!record || record.decision !== 'approved') reasons.push('approval_not_granted');
  if (!record || typeof record.reviewer !== 'string' || !record.reviewer.trim() || record.reviewer.length > 120) reasons.push('invalid_reviewer');
  if (!record || !SHA256.test(record.patchSha256 || '')) reasons.push('invalid_patch_digest');
  if (record?.patchSha256 && expectedPatchSha256 && record.patchSha256 !== expectedPatchSha256) reasons.push('patch_digest_mismatch');

  const approvedAt = Date.parse(record?.approvedAt);
  const expiresAt = Date.parse(record?.expiresAt);
  if (!Number.isFinite(approvedAt) || !Number.isFinite(expiresAt)) {
    reasons.push('invalid_approval_timestamps');
  } else {
    if (approvedAt > now || approvedAt < now - MAX_APPROVAL_WINDOW_MS) reasons.push('approval_time_out_of_window');
    if (expiresAt <= now || expiresAt <= approvedAt) reasons.push('approval_expired_or_invalid');
    if (expiresAt - approvedAt > MAX_APPROVAL_WINDOW_MS) reasons.push('approval_window_too_long');
  }

  return {
    valid: reasons.length === 0,
    reasons: [...new Set(reasons)],
    scope: 'single-patch-digest-only',
    safety: {
      patchApplied: false,
      commandsExecuted: false,
      gitWritesPerformed: false,
      deploymentPerformed: false,
      cryptographicallyAuthenticated: false,
      requiresTrustedHumanWorkflow: true
    }
  };
}

export function sha256OfPatch(patch) {
  if (typeof patch !== 'string') throw new TypeError('Patch must be UTF-8 text');
  return crypto.createHash('sha256').update(patch, 'utf8').digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [patchPath, approvalPath] = process.argv.slice(2);
    if (!patchPath || !approvalPath) throw new Error('Usage: node validate-approval.mjs <patch.diff> <approval.json>');
    const patch = fs.readFileSync(path.resolve(patchPath), 'utf8');
    const approval = JSON.parse(fs.readFileSync(path.resolve(approvalPath), 'utf8'));
    const result = validateApprovalRecord(approval, { expectedPatchSha256: sha256OfPatch(patch) });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (!result.valid) process.exitCode = 2;
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Approval validation failed') + '\n');
    process.exitCode = 1;
  }
}
