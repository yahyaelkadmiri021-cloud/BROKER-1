import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

test('persists marketplace records across store instances', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-db-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const first = createStore({ dbPath });
  first.agents.set('agent-1', { id: 'agent-1', name: 'Research Agent' });
  first.tasks.set('task-1', { id: 'task-1', status: 'open' });
  first.users.set('user-1', { id: 'user-1', email: 'user@example.com' });
  first.close();
  const second = createStore({ dbPath });
  assert.equal(second.agents.get('agent-1').name, 'Research Agent');
  assert.equal(second.tasks.get('task-1').status, 'open');
  assert.equal(second.users.get('user-1').email, 'user@example.com');
  second.close();
});
