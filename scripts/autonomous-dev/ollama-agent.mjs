import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = process.env.GITHUB_REPOSITORY;
const runId = process.env.GITHUB_RUN_ID ?? String(Date.now());
const base = process.env.AUTONOMOUS_BASE ?? 'viralyze-ai-app';
const model = process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:1.5b';
const host = (process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
const root = process.cwd();
const taskFile = path.resolve('.github/AUTONOMOUS_TASK.md');
if (!repo || !fs.existsSync(taskFile)) throw new Error('Missing repository context or autonomous task file');

function run(command, args, options = {}) {
  // Never expose GitHub credentials to model execution or test subprocesses.
  const safeEnv = { ...process.env };
  delete safeEnv.GITHUB_TOKEN;
  delete safeEnv.GH_TOKEN;
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: options.timeout ?? 600000, env: safeEnv, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').slice(-5000)}`);
  return result.stdout ?? '';
}

const status = run('git', ['status', '--porcelain']);
if (status.trim()) throw new Error('Working tree must be clean before autonomous generation');

const candidates = [];
for (const dir of ['scripts/autonomous-dev', 'scripts/dev-learning', 'apps', 'packages']) {
  if (!fs.existsSync(dir)) continue;
  const result = run('find', [dir, '-type', 'f', '-not', '-path', '*/node_modules/*']);
  for (const file of result.split('\n').filter(Boolean)) {
    if (/\.(mjs|js|ts|tsx|json)$/.test(file)) candidates.push(file);
  }
}
const selected = candidates.sort().slice(0, 24);
const context = selected.map(file => {
  const content = fs.readFileSync(file, 'utf8');
  return `\n--- FILE: ${file} ---\n${content.slice(0, 9000)}`;
}).join('\n').slice(0, 90000);
const task = fs.readFileSync(taskFile, 'utf8').slice(0, 8000);
const prompt = `You are a conservative senior engineer working on BROKER-1.\nTASK:\n${task}\n\nREPOSITORY FILES:\n${context}\n\nReturn ONLY valid JSON with exactly one key: "patch". Its value must be a unified git diff, or an empty string if no safe change is justified. Do not use markdown fences. Only edit existing files under scripts/autonomous-dev/, scripts/dev-learning/, apps/, packages/, or add tests under those trees. Never edit workflows, package manifests, lockfiles, auth, secrets, payments, deployments, or external integrations. Include regression tests for behavior changes.`;
const response = await fetch(`${host}/api/generate`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model, prompt, stream: false, format: 'json', options: { temperature: 0.1, num_ctx: 8192 } })
});
if (!response.ok) throw new Error(`Ollama request failed: HTTP ${response.status}`);
const generated = await response.json();
let payload;
try { payload = JSON.parse(generated.response); } catch { throw new Error('Model did not return valid JSON'); }
if (!payload || typeof payload.patch !== 'string') throw new Error('Model response has no patch string');
let patch = payload.patch.trim();
if (patch.length > 100000) throw new Error('Generated patch exceeds the 100 KB safety limit');
if (!patch) {
  console.log('No safe code change identified; ending this cycle without a PR.');
  process.exit(0);
}
patch = patch.replace(/^\`\`\`(?:diff)?\s*/i, '').replace(/\s*\`\`\`$/, '');
const check = spawnSync('git', ['apply', '--check', '--'], { input: patch, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
if (check.status !== 0) throw new Error(`Generated patch did not apply cleanly: ${check.stderr}`);
run('git', ['apply', '--'], { input: patch });

// Include both tracked modifications and newly-created files. Reject deletions,
// renames, copies, conflicts, symlinks, and any path outside the explicit allowlist.
const statusOutput = run('git', ['status', '--porcelain', '--untracked-files=all']);
const entries = statusOutput.split('\n').filter(Boolean).map(line => ({
  code: line.slice(0, 2),
  file: line.slice(3)
}));
const allowed = /^(scripts\/(autonomous-dev|dev-learning)\/|apps\/|packages\/)/;
const forbidden = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|\.env(?:\..*)?|ollama-agent\.mjs)$/;
function validatePath(file) {
  if (!file || file.includes('\\') || file.includes('\0')) return false;
  const resolved = path.resolve(root, file);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) return false;
  if (!allowed.test(file) || forbidden.test(file)) return false;
  const parts = relative.split(path.sep);
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    let stat;
    try { stat = fs.lstatSync(current); } catch { return false; }
    if (stat.isSymbolicLink()) return false;
    if (i < parts.length - 1 && !stat.isDirectory()) return false;
    if (i === parts.length - 1 && !stat.isFile()) return false;
  }
  return true;
}
if (!entries.length || entries.some(({ code, file }) =>
  !/^[ ?M A]{2}$/.test(code) || code.includes('D') || code.includes('R') || code.includes('C') || code.includes('U') || !validatePath(file)
)) {
  run('git', ['reset', '--hard', 'HEAD']);
  run('git', ['clean', '-fd']);
  throw new Error('Patch changed a forbidden path/type or used a deletion/rename; all generated changes discarded');
}
const rawDiff = run('git', ['diff', '--raw']);
if (/:.* 120000 /.test(rawDiff) || /:.* 160000 /.test(rawDiff)) {
  run('git', ['reset', '--hard', 'HEAD']);
  run('git', ['clean', '-fd']);
  throw new Error('Patch introduced a symlink or submodule change; all generated changes discarded');
}
run('git', ['diff', '--check']);
try {
  run('npm', ['test'], { timeout: 900000, stdio: 'inherit' });
} catch (error) {
  run('git', ['reset', '--hard', 'HEAD']);
  run('git', ['clean', '-fd']);
  throw new Error(`Full test suite failed; generated changes discarded. ${error.message}`);
}
const changed = entries.map(entry => entry.file);
const branch = `autonomous/ollama-${runId}`;
run('git', ['config', 'user.name', 'BROKER Autonomous Agent']);
run('git', ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
run('git', ['checkout', '-b', branch]);
run('git', ['add', '--', ...changed]);
run('git', ['commit', '-m', 'chore(autonomous): apply tested AI-generated improvement']);
const githubToken = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
if (!githubToken) throw new Error('Missing GitHub token; refusing to publish generated changes');
// Credentials are introduced only after generation and the full test suite have finished.
run('gh', ['auth', 'setup-git'], { env: { ...process.env, GH_TOKEN: githubToken } });
run('git', ['push', 'origin', branch], { env: { ...process.env, GH_TOKEN: githubToken } });
const prUrl = run('gh', ['pr', 'create', '--repo', repo, '--base', base, '--head', branch,
  '--title', 'Autonomous improvement: tested code change',
  '--body', 'Generated by the local Ollama code agent. The patch was path-allowlisted and the full npm test suite passed before this PR was opened. Human review remains required unless repository branch protection enforces required checks and auto-merge is enabled.']).trim();
console.log(`Created PR: ${prUrl}`);

// Auto-merge is attempted only when the base branch has required status checks.
// This prevents an unreviewed model patch from merging into an unprotected branch.
const protection = spawnSync('gh', ['api', `repos/${repo}/branches/${base}/protection/required_status_checks`], { encoding: 'utf8' });
if (protection.status === 0) {
  const checks = JSON.parse(protection.stdout || '{}');
  if (Array.isArray(checks.contexts) && checks.contexts.length > 0) {
    const prNumber = prUrl.match(/\/pull\/(\d+)/)?.[1];
    if (prNumber) {
      const merge = spawnSync('gh', ['pr', 'merge', prNumber, '--repo', repo, '--auto', '--squash'], { encoding: 'utf8' });
      if (merge.status === 0) console.log(`Auto-merge queued for PR #${prNumber}; GitHub will wait for required checks.`);
      else console.log(`Auto-merge not enabled: ${merge.stderr || merge.stdout}`);
    }
  } else console.log('Auto-merge withheld: base branch has no required status-check contexts.');
} else console.log('Auto-merge withheld: branch protection could not be verified.');
