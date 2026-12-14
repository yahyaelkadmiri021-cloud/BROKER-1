import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RULES = Object.freeze({
  private_key_block: { priority: 'critical', title: 'Remove exposed private-key material and rotate the affected credential', action: 'Remove the key from tracked files and history using the repository owner’s approved process; revoke and rotate it with its provider.' },
  aws_access_key: { priority: 'critical', title: 'Investigate and rotate a potentially exposed cloud access key', action: 'Revoke or rotate the credential in the cloud provider, then remove it from tracked files and review access logs.' },
  github_token: { priority: 'critical', title: 'Revoke and rotate a potentially exposed GitHub token', action: 'Revoke the token in GitHub settings, create a replacement only through secret management, and remove the exposed value.' },
  slack_bot_token: { priority: 'critical', title: 'Revoke and rotate a potentially exposed Slack token', action: 'Revoke the token in Slack, inspect relevant audit activity, and move any replacement into secret management.' },
  openai_style_key: { priority: 'critical', title: 'Revoke and rotate a potentially exposed AI provider key', action: 'Revoke the key with its provider, review usage and billing, and use deployment secret management for any replacement.' },
  environment_file_present: { priority: 'high', title: 'Review a tracked environment file for secrets', action: 'Inspect the file securely, remove it from version control if it contains secrets, rotate affected credentials, and keep only a sanitized example file.' },
  invalid_package_json: { priority: 'medium', title: 'Repair an invalid package manifest', action: 'Validate and repair the JSON manifest, then run the approved workspace test profile.' },
  file_skipped_size_limit: { priority: 'low', title: 'Manually review a file skipped by the scanner size limit', action: 'Review the file with an appropriate bounded tool; the scanner intentionally skipped its contents.' }
});

function stableId(rule, file) {
  return crypto.createHash('sha256').update(rule + '\\0' + file).digest('hex').slice(0, 12);
}

/**
 * Convert scanner metadata into review-only proposals.
 * The report is treated as untrusted data; no source contents or secret values are accepted.
 */
export function buildTaskProposals(report) {
  if (!report || report.schemaVersion !== 1 || report.mode !== 'read-only' || !Array.isArray(report.findings)) {
    throw new TypeError('Expected a schemaVersion 1 read-only scanner report');
  }
  const proposals = [];
  const seen = new Set();
  for (const finding of report.findings) {
    if (!finding || typeof finding.rule !== 'string' || typeof finding.path !== 'string') continue;
    const rule = RULES[finding.rule];
    if (!rule) continue;
    const file = path.posix.normalize(finding.path);
    if (file.startsWith('../') || file === '..' || file.startsWith('/')) continue;
    const key = finding.rule + '\\0' + file;
    if (seen.has(key)) continue;
    seen.add(key);
    proposals.push({
      id: stableId(finding.rule, file),
      status: 'proposed',
      priority: rule.priority,
      title: rule.title,
      evidence: { rule: finding.rule, path: file },
      recommendedAction: rule.action,
      requiresHumanReview: true,
      mayExecuteAutomatically: false
    });
  }
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  proposals.sort((a, b) => rank[a.priority] - rank[b.priority] || a.evidence.path.localeCompare(b.evidence.path) || a.id.localeCompare(b.id));
  return {
    schemaVersion: 1,
    source: 'repository-scanner',
    generatedAt: typeof report.scannedAt === 'string' ? report.scannedAt : null,
    proposalCount: proposals.length,
    proposals,
    safety: {
      sourceFilesRead: false,
      commandsExecuted: false,
      filesChanged: false,
      credentialsIncluded: false,
      automaticExecutionAllowed: false
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const input = process.argv[2];
    if (!input) throw new Error('Usage: node propose-tasks.mjs <scanner-report.json>');
    const report = JSON.parse(fs.readFileSync(path.resolve(input), 'utf8'));
    process.stdout.write(JSON.stringify(buildTaskProposals(report), null, 2) + '\\n');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Task proposal generation failed') + '\\n');
    process.exitCode = 1;
  }
}
