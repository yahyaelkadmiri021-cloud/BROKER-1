// Read-only summarizer for GitHub Actions run records. This module parses
// run records produced externally (for example `gh run list --json ...`);
// it never calls the network, never changes refs, and never merges.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FAILURE_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure']);
const PENDING_STATUSES = new Set(['queued', 'in_progress', 'waiting', 'pending']);

function normalizeRun(run) {
  return {
    name: typeof run?.name === 'string' ? run.name : 'unnamed-workflow',
    status: typeof run?.status === 'string' ? run.status : 'unknown',
    conclusion: typeof run?.conclusion === 'string' ? run.conclusion : null,
    headBranch: typeof run?.headBranch === 'string' ? run.headBranch : null,
    headSha: typeof run?.headSha === 'string' ? run.headSha.slice(0, 12) : null,
    htmlUrl: typeof run?.htmlUrl === 'string' ? run.htmlUrl : null
  };
}

export function summarizeWorkflowRuns(input) {
  const runs = Array.isArray(input)
    ? input
    : Array.isArray(input?.workflow_runs)
      ? input.workflow_runs
      : [];

  const summary = {
    total: runs.length,
    queued: 0,
    inProgress: 0,
    pending: 0,
    success: 0,
    failed: 0,
    cancelled: 0,
    skipped: 0,
    other: 0,
    failures: [],
    pendingRuns: [],
    healthy: false
  };

  for (const raw of runs) {
    const run = normalizeRun(raw);
    if (PENDING_STATUSES.has(run.status) && run.conclusion === null) {
      summary.pending += 1;
      summary.pendingRuns.push(run);
      if (run.status === 'queued') summary.queued += 1;
      if (run.status === 'in_progress') summary.inProgress += 1;
      continue;
    }
    switch (run.conclusion) {
      case 'success':
        summary.success += 1;
        break;
      case 'skipped':
        summary.skipped += 1;
        break;
      case 'cancelled':
        summary.cancelled += 1;
        break;
      default:
        if (FAILURE_CONCLUSIONS.has(run.conclusion)) {
          summary.failed += 1;
          summary.failures.push(run);
        } else {
          summary.other += 1;
          summary.failures.push({ ...run, reason: run.conclusion ?? 'unknown' });
        }
    }
  }

  summary.healthy = summary.total > 0 && summary.failures.length === 0 && summary.pending === 0;
  return summary;
}

export function formatReport(summary) {
  const lines = [
    `CI runs: ${summary.total} | success ${summary.success} | failed ${summary.failed} | pending ${summary.pending} | cancelled ${summary.cancelled} | skipped ${summary.skipped} | other ${summary.other}`,
    `healthy: ${summary.healthy ? 'yes' : 'no'}`
  ];
  for (const failure of summary.failures) {
    lines.push(`- FAILED ${failure.name} (${failure.conclusion ?? failure.reason ?? 'unknown'}) ${failure.htmlUrl ?? ''}`.trim());
  }
  for (const run of summary.pendingRuns) {
    lines.push(`- PENDING ${run.name} [${run.status}] ${run.htmlUrl ?? ''}`.trim());
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(0, 'utf8'));
  } catch (error) {
    process.stderr.write(`ci-report: invalid JSON input: ${error.message}\n`);
    process.exitCode = 1;
    process.exit();
  }
  const summary = summarizeWorkflowRuns(parsed);
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.stdout.write('\n' + formatReport(summary) + '\n');
  process.exitCode = summary.failed > 0 ? 1 : 0;
}
