import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanRepository } from './scan.mjs';
import { buildTaskProposals } from './propose-tasks.mjs';

/**
 * Run one bounded autonomous-development cycle.
 * This first release is intentionally observe-and-propose only: it never edits
 * project files, executes project scripts, pushes commits, or deploys.
 */
export function runDevelopmentCycle(rootDir = process.cwd(), options = {}) {
  const root = path.resolve(rootDir);
  const project = typeof options.project === 'string' && options.project.trim()
    ? options.project.trim().slice(0, 80) : 'broker-1';
  const scan = scanRepository(root, {
    maxFiles: Number.isInteger(options.maxFiles) ? options.maxFiles : 5000,
    maxFileBytes: Number.isInteger(options.maxFileBytes) ? options.maxFileBytes : 256 * 1024
  });
  const proposals = buildTaskProposals(scan, { rootDir: root, project });
  const blocked = scan.findings.some(item =>
    ['private_key_block', 'aws_access_key', 'github_token', 'slack_bot_token', 'openai_style_key', 'environment_file_present'].includes(item.rule)
  );
  return {
    schemaVersion: 1,
    engine: 'broker-autonomous-development',
    engineVersion: '2.0.0',
    cycleId: scan.scannedAt,
    project,
    status: blocked ? 'blocked_for_security_review' : proposals.proposalCount ? 'tasks_proposed' : 'healthy_no_safe_task',
    summary: {
      filesScanned: scan.fileCount,
      packagesFound: scan.packageCount,
      findings: scan.findings.length,
      proposals: proposals.proposalCount
    },
    scan,
    proposals,
    execution: {
      mode: 'observe-and-propose',
      sourceFilesChanged: false,
      projectCommandsExecuted: false,
      commitsCreated: false,
      pullRequestsCreated: false,
      deploymentsTriggered: false,
      requiresHumanApprovalForWrites: true
    },
    nextActions: blocked
      ? ['Pause automated changes until security findings are reviewed and any exposed credentials are rotated.']
      : proposals.proposalCount
        ? ['Review prioritized proposals; implement only explicitly approved, tested changes.']
        : ['Continue scheduled health scans; connect a separately provisioned local model runner before enabling code-generation tasks.']
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const root = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
    const report = runDevelopmentCycle(root, { project: process.argv[3] ?? 'broker-1' });
    const output = process.env.BROKER_ENGINE_REPORT
      ? path.resolve(process.env.BROKER_ENGINE_REPORT) : null;
    if (output) {
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    }
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (report.status === 'blocked_for_security_review') process.exitCode = 2;
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Autonomous development cycle failed') + '\n');
    process.exitCode = 1;
  }
}
