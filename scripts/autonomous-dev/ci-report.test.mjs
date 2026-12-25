import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeWorkflowRuns, formatReport } from './ci-report.mjs';

test('marks completed successful runs healthy', () => {
  const summary = summarizeWorkflowRuns([
    { name: 'test', status: 'completed', conclusion: 'success', htmlUrl: 'https://example/r/1' },
    { name: 'compose-integration', status: 'completed', conclusion: 'success' }
  ]);
  assert.equal(summary.total, 2);
  assert.equal(summary.success, 2);
  assert.equal(summary.failed, 0);
  assert.equal(summary.pending, 0);
  assert.equal(summary.healthy, true);
});

test('collects failed and timed-out conclusions with links', () => {
  const summary = summarizeWorkflowRuns([
    { name: 'test', status: 'completed', conclusion: 'failure', htmlUrl: 'https://example/r/9' },
    { name: 'build', status: 'completed', conclusion: 'timed_out' },
    { name: 'checks', status: 'completed', conclusion: 'skipped' }
  ]);
  assert.equal(summary.failed, 2);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.healthy, false);
  assert.equal(summary.failures[0].name, 'test');
  const report = formatReport(summary);
  assert.match(report, /FAILED test/);
  assert.match(report, /https?:\/\/example\/r\/9/);
});

test('pending runs keep the report non-healthy without being failures', () => {
  const summary = summarizeWorkflowRuns([
    { name: 'test', status: 'in_progress' },
    { name: 'compose', status: 'queued' },
    { name: 'old', status: 'completed', conclusion: 'success' }
  ]);
  assert.equal(summary.pending, 2);
  assert.equal(summary.inProgress, 1);
  assert.equal(summary.queued, 1);
  assert.equal(summary.failed, 0);
  assert.equal(summary.healthy, false);
  assert.equal(summary.pendingRuns.length, 2);
});

test('accepts the workflow_runs wrapper and treats empty input as a non-healthy no-op', () => {
  const wrapped = summarizeWorkflowRuns({ workflow_runs: [{ name: 'x', status: 'completed', conclusion: 'success' }] });
  assert.equal(wrapped.success, 1);
  const empty = summarizeWorkflowRuns([]);
  assert.equal(empty.total, 0);
  assert.equal(empty.healthy, false);
  const emptyObject = summarizeWorkflowRuns({});
  assert.equal(emptyObject.total, 0);
});

test('unknown conclusions are reported without being misclassified as success', () => {
  const summary = summarizeWorkflowRuns([
    { name: 'mystery', status: 'completed', conclusion: 'action_required' }
  ]);
  assert.equal(summary.success, 0);
  assert.equal(summary.other, 1);
  assert.equal(summary.healthy, false);
});
