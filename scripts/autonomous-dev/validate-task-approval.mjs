import { validateApprovalRecord } from './validate-approval.mjs';

const TASK_ID = /^[a-f0-9]{12}$/;
const RULE_ID = /^[a-z0-9_]{1,64}$/;

function safeEvidencePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 ||
      value.includes('\\\\') || value.includes('\\0') || value.startsWith('/')) return false;
  const segments = value.split('/');
  return segments.every(segment => segment && segment !== '.' && segment !== '..');
}

/**
 * Validate exact-patch approval and bind it to one immutable proposal identity.
 * This checks metadata only; it does not authenticate the reviewer or apply code.
 */
export function validateTaskBoundApproval({
  proposal,
  approvalRecord,
  expectedPatchSha256,
  now = Date.now()
} = {}) {
  const base = validateApprovalRecord(approvalRecord, { expectedPatchSha256, now });
  const reasons = [...base.reasons];

  if (!proposal || !TASK_ID.test(proposal.id || '')) reasons.push('invalid_proposal_id');
  if (!proposal || proposal.status !== 'proposed') reasons.push('proposal_not_pending');
  if (!proposal || proposal.requiresHumanReview !== true || proposal.mayExecuteAutomatically !== false) {
    reasons.push('proposal_safety_flags_invalid');
  }

  const rule = proposal?.evidence?.rule;
  const evidencePath = proposal?.evidence?.path;
  if (typeof rule !== 'string' || !RULE_ID.test(rule)) reasons.push('invalid_proposal_rule');
  if (!safeEvidencePath(evidencePath)) reasons.push('invalid_proposal_evidence_path');

  if (!approvalRecord || approvalRecord.taskId !== proposal?.id) reasons.push('task_id_mismatch');
  if (!approvalRecord || approvalRecord.proposalRule !== rule) reasons.push('proposal_rule_mismatch');
  if (!approvalRecord || approvalRecord.proposalPath !== evidencePath) reasons.push('proposal_path_mismatch');

  return {
    valid: reasons.length === 0,
    reasons: [...new Set(reasons)],
    scope: 'single-proposal-and-exact-patch-only',
    safety: {
      patchApplied: false,
      commandsExecuted: false,
      gitWritesPerformed: false,
      reviewerCryptographicallyAuthenticated: false,
      requiresTrustedHumanWorkflow: true
    }
  };
}
