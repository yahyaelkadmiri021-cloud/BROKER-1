import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PROFILES = Object.freeze({
  all: ['test'],
  api: ['--workspace', '@broker/api', 'test'],
  core: ['--workspace', '@broker/core', 'test']
});

/**
 * Execute only a named, pre-approved npm test profile.
 * No user-provided command, shell string, or arbitrary npm script is accepted.
 */
export function runAllowedTests(root = process.cwd(), profile = 'all', options = {}) {
  if (!Object.hasOwn(PROFILES, profile)) {
    throw new RangeError('Unknown test profile. Allowed profiles: all, api, core');
  }
  const cwd = path.resolve(root);
  const timeoutMs = Number.isInteger(options.timeoutMs)
    ? Math.max(1000, Math.min(options.timeoutMs, 900000))
    : 600000;
  const execute = options.spawnSync ?? spawnSync;
  const args = [...PROFILES[profile]];
  const result = execute('npm', args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
    shell: false,
    windowsHide: true,
    stdio: 'inherit'
  });
  if (result.error) throw result.error;
  return {
    profile,
    command: 'npm',
    args,
    exitCode: Number.isInteger(result.status) ? result.status : 1,
    timedOut: result.signal === 'SIGTERM' || result.error?.code === 'ETIMEDOUT',
    shell: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const root = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
    const profile = process.argv[3] ?? 'all';
    const result = runAllowedTests(root, profile);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exitCode = result.exitCode;
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : 'Test execution failed') + '\n');
    process.exitCode = 1;
  }
}
