import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';
import { backupDatabase } from '../src/backup.js';

test('database backups are private owner-only files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-private-backup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  store.users.set('user-1', { id: 'user-1', email: 'private@example.test', passwordHash: 'not-a-real-hash' });
  store.close();
  const backup = backupDatabase({ dbPath, backupDir: join(directory, 'backups'), now: () => 123456789 });
  const mode = (await stat(backup.path)).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(backup.integrity, 'ok');
});
