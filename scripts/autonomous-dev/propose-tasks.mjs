import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLearningStore, recommendPriorities } from '../dev-learning/learning.mjs';

const RULES = Object.freeze({
  private_key_block: { priority: 'critical', category: 'security', basePriority: 100, title: 'Investigate and rotate exposed private-key material', action: 'Securely revoke or rotate the credential, remove the exposed material through the approved repository process, and review access logs.' },
  aws_access_key: { priority: 'critical', category: 'security', basePriority: 100, title: 'Investigate and rotate a potentially exposed cloud key', action: 'Revoke or rotate the credential with the cloud provider, review access activity, and remove the exposed value from tracked files.' },
  github_token: { priority: 'critical', category: 'security', basePriority: 100, title: 'Revoke and rotate a potentially exposed GitHub token', action: 'Revoke the token in GitHub settings, review recent activity, and store any replacement only in approved secret management.' },
  slack_bot_token: { priority: 'critical', category: 'security', basePriority: 100, title: 'Revoke and rotate a potentially exposed Slack token', action: 'Revoke the token with Slack, inspect relevant audit activity, and use secret management for any replacement.' },
  openai_style_key: { priority: 'critical', category: 'security', basePriority: 100, title: 'Revoke and rotate a potentially exposed AI provider key', action: 'Revoke the key with its provider, review usage and billing, and use deployment secret management for any replacement.' },
  environment_file_present: { priority: 'high', category: 'security', basePriority: 90, title: 'Review a tracked environment file securely', action: 'Inspect the file in a secure environment; if it contains credentials, rotate them and replace the tracked file with a sanitized example.' },
  invalid_package_json: { priority: 'medium', category: 'tests', basePriority: 70, title: 'Repair an invalid package manifest', action: 'Validate and repair the JSON manifest, then run the approved workspace test profile.' },
  file_skipped_size_limit: { priority: 'low', category: 'documentation', basePriority: 30, title: 'Manually review a file skipped by the scanner size limit', action: 'Review the file with a separate bounded tool; the scanner intentionally skipped its contents.' }
});

function safeEvidencePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || value.includes('\\') || value.includes('\0')) return null;
  const normalized = path.posix.normalize(value);
  if (normalized !== value || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) return null;
  return normalized;
}

function stableId(rule, file) {
  return crypto.createHash('sha256').update(rule + '\0' + file, 'utf8').digest('hex').slice(0, 12);
}

/** Convert scanner metadata into deterministic, learning-ranked, human-reviewed proposals. */
export function buildTaskProposals(report, { rootDir = process.cwd(), project = 'broker-1' } = {}) {
  if (!report || report.schemaVersion !== 1 || report.mode !== 'read-only' || !Array.isArray(report.findings)) {
    throw new TypeError('Expected a schemaVersion 1 read-only scanner report');
  }
  const store = createLearningStore({ rootDir });
  const memory = store.readMemory();
  const categories = [...new Set(Object.values(RULES).map(definition => definition.category))];
  const learned = recommendPriorities(categories.map(category => ({ category, basePriority: 50 })), memory.records, { project });
  const learnedByCategory = new Map(learned.map(item => [item.category, item]));
  const proposals = [];
  const seen = new Set();
  for (const finding of report.findings) {
    if (!finding || typeof finding.rule !== 'string' || !Object.hasOwn(RULES, finding.rule)) continue;
    const rule = RULES[finding.rule];
    const file = safeEvidencePath(finding.path);
    if (!file) continue;
    const key = finding.rule + '\0' + file;
    if (seen.has(key)) continue;
    seen.add(key);
    const learning = learnedByCategory.get(rule.category);
    proposals.push({
      id: stableId(finding.rule, file),
      status: 'proposed',
      priority: rule.priority,
      priorityScore: Math.max(0, Math.min(100, rule.basePriority + learning.learnedAdjustment)),
      category: rule.category,
      title: rule.title,
      evidence: { rule: finding.rule, path: file },
      recommendedAction: rule.action,
      learning: {
        project,
        confidence: learning.confidence,
        successes: learning.evidence.successes,
        failures: learning.evidence.failures,
        blocked: learning.evidence.blocked,
        adjustment: learning.learnedAdjustment
      },
      requiresHumanReview: true,
      mayExecuteAutomatically: false
    });
  }
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  proposals.sort((a, b) => rank[a.priority] - rank[b.priority] ||
    b.priorityScore - a.priorityScore ||
    a.evidence.path.localeCompare(b.evidence.path) || a.id.localeCompare(b.id));
  return {
    schemaVersion: 1,
    source: 'repository-scanner',
    project,
    generatedAt: typeof report.scannedAt === 'string' ? report.scannedAt : null,
    learningRecordCount: memory.records.filter(record => record.project === project).length,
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
    if (!input) throw new Error('Usage: node propose-tasks.mjs <scanner-report.json> [project-id]');
    const report = JSON.parse(fs.readFileSync(path.resolve(input), 'utf8'));
    const result = buildTaskProposals(report, { project: process.argv[3] ?? 'broker-1' });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Task proposal generation failed') + '\n');
    process.exitCode = 1;
  }
}
