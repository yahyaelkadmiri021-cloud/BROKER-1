import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { createStore } from '../src/store.js';

const repositoryRoot = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const apiEntry = join(repositoryRoot, 'apps/api/src/server.js');

async function unusedPort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const port = server.address().port;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

async function startApi({ port, dbPath }) {
  const child = spawn(process.execPath, [apiEntry], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      BROKER_DB_PATH: dbPath,
      BROKER_AUTH_SECRET: 'restart-test-secret-that-is-longer-than-thirty-two-characters'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });

  const url = `http://127.0.0.1:${port}/health`;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('API exited before becoming healthy: ' + output);
    try {
      const response = await fetch(url);
      if (response.ok) return { child, url, output: () => output };
    } catch {}
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  child.kill('SIGKILL');
  throw new Error('API did not become healthy in time: ' + output);
}

async function stopApi(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  child.kill('SIGTERM');
  const timeout = new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('API did not exit after SIGTERM')), 5000);
    timer.unref?.();
  });
  await Promise.race([exited, timeout]);
}

test('API gracefully stops and restarts against the same persistent SQLite database', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-api-restart-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const seed = createStore({ dbPath });
  seed.agents.set('restart-agent', {
    id: 'restart-agent',
    name: 'Restart verification agent',
    status: 'active',
    ownerId: 'restart-owner',
    capabilities: ['research']
  });
  seed.close();

  const port = await unusedPort();
  const first = await startApi({ port, dbPath });
  t.after(async () => {
    if (first.child.exitCode === null) await stopApi(first.child);
  });
  const firstHealth = await fetch(first.url);
  assert.equal(firstHealth.status, 200);
  assert.equal((await firstHealth.json()).service, 'broker-api');
  await stopApi(first.child);
  assert.equal(first.child.exitCode, 0, first.output());

  const second = await startApi({ port, dbPath });
  t.after(async () => {
    if (second.child.exitCode === null) await stopApi(second.child);
  });
  const secondHealth = await fetch(second.url);
  assert.equal(secondHealth.status, 200);
  assert.equal((await secondHealth.json()).status, 'ok');
  await stopApi(second.child);
  assert.equal(second.child.exitCode, 0, second.output());

  const restored = createStore({ dbPath });
  try {
    assert.equal(restored.agents.get('restart-agent').ownerId, 'restart-owner');
    assert.deepEqual(restored.agents.get('restart-agent').capabilities, ['research']);
  } finally {
    restored.close();
  }
});
