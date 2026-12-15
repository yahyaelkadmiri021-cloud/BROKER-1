import test from 'node:test';
import assert from 'node:assert/strict';
import { sha256OfPatch } from './validate-approval.mjs';
import { validateTaskBoundApproval } from './validate-task-approval.mjs';

const now = Date.parse('2026-12-15T11:00:00.000Z');
const patch = 'diff --git a/apps/api/src/health.js b/apps/api/src/health.js\\n';
const digest = sha256OfPatch(patch);
const proposal = {
  id: 'a1b2c3d4e5f6',
  status: 'proposed',
  requiresHumanReview: true,
  mayExecuteAutomatically: false,
  evidence: { rule: 'invalid_package_json', path: 'apps/api/package.json' }
};
const approval = overrides => ({
  schemaVersion: 1,
  decision: 'approved',
  reviewer: 'repository-owner',
  patchSha256: digest,
  approvedAt: new Date(now - 60_000).toISOString(),
  expiresAt: new Date(now + 60_000).toISOString(),
  taskId: proposal.id,
  proposalRule: proposal.evidence.rule,
  proposalPath: proposal.evidence.path,
  ...overrides
});

test('accepts approval bound to both the exact patch and proposal identity', () => {
  const result = validateTaskBoundApproval({
    proposal, approvalRecord: approval(), expectedPatchSha256: digest, now
  });
  assert.equal(result.valid, true);
  assert.equal(result.scope, 'single-proposal-and-exact-patch-only');
  assert.equal(result.safety.patchApplied, false);
  assert.equal(result.safety.reviewerCryptographicallyAuthenticated, false);
});

test('rejects approval reused for a different proposal ID', () => {
  const result = validateTaskBoundApproval({
    proposal: { ...proposal, id: 'f6e5d4c3b2a1' },
    approvalRecord: approval(),
    expectedPatchSha256: digest,
    now
  });
  assert.ok(result.reasons.includes('task_id_mismatch'));
});

test('rejects changed proposal evidence even when patch digest matches', () => {
  const result = validateTaskBoundApproval({
    proposal: { ...proposal, evidence: { ...proposal.evidence, path: 'apps/api/src/other.js' } },
    approvalRecord: approval(),
    expectedPatchSha256: digest,
    now
  });
  assert.ok(result.reasons.includes('proposal_path_mismatch'));
});

test('rejects automatic or non-pending proposals', () => {
  const result = validateTaskBoundApproval({
    proposal: { ...proposal, status: 'applied', mayExecuteAutomatically: true },
    approvalRecord: approval(),
    expectedPatchSha256: digest,
    now
  });
  assert.ok(result.reasons.includes('proposal_not_pending'));
  assert.ok(result.reasons.includes('proposal_safety_flags_invalid'));
});

test('rejects unsafe evidence paths and missing task bindings', () => {
  const unsafe = validateTaskBoundApproval({
    proposal: { ...proposal, evidence: { rule: 'invalid_package_json', path: '../outside.js' } },
    approvalRecord: approval(),
    expectedPatchSha256: digest,
    now
  });
  assert.ok(unsafe.reasons.includes('invalid_proposal_evidence_path'));
  const missing = validateTaskBoundApproval({
    proposal,
    approvalRecord: approval({ taskId: undefined }),
    expectedPatchSha256: digest,
    now
  });
  assert.ok(missing.reasons.includes('task_id_mismatch'));
});
