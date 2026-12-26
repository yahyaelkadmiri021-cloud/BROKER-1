import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../src/store.js';

const repositoryRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const workerEntry = join(repositoryRoot, 'apps/api/src/worker.js');

async function readWorkerHealth(dbPath) {
  const store = createStore({ dbPath });
  try {
    return store.getWorkerHealth();
  } finally {
    store.close();
  }
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  throw new Error(message);
}

test('worker process registers its heartbeat and stops cleanly on SIGTERM', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-worker-process-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const child = spawn(process.execPath, [workerEntry], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      BROKER_DB_PATH: dbPath,
      BROKER_AUTH_SECRET: 'worker-lifecycle-test-secret-longer-than-thirty-two-characters',
      BROKER_WORKER_INTERVAL_MS: '2000',
      BROKER_WORKER_HEARTBEAT_INTERVAL_MS: '1000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await new Promise((resolveExit) => child.once('exit', resolveExit));
    }
  });

  const active = await waitFor(async () => {
    if (child.exitCode !== null) throw new Error('Worker exited unexpectedly: ' + output);
    const health = await readWorkerHealth(dbPath);
    return health.activeCount === 1 ? health : null;
  }, 'Worker heartbeat was not registered: ' + output);
  assert.equal(active.activeCount, 1);

  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  child.kill('SIGTERM');
  const timeout = new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('Worker did not stop after SIGTERM: ' + output)), 5000);
    timer.unref?.();
  });
  const [exitCode] = await Promise.race([
    exited.then((code, signal) => [code, signal]),
    timeout
  ]);
  assert.equal(exitCode, 0, output);

  const stopped = await readWorkerHealth(dbPath);
  assert.equal(stopped.activeCount, 0);
  assert.equal(stopped.staleCount, 0);
});
