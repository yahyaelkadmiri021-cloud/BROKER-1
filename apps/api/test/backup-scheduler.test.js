import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore } from '../src/store.js';
import { pruneBackups, runBackupCycle } from '../src/backup-scheduler.js';

test('backup retention removes only old generated backups and keeps the newest copy', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-backup-retention-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const day = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 11, 8);
  const oldA = join(directory, 'broker-100.sqlite');
  const oldB = join(directory, 'broker-200-1.sqlite');
  const newest = join(directory, 'broker-300.sqlite');
  const unrelated = join(directory, 'customer-export.sqlite');
  const nested = join(directory, 'broker-400.sqlite');

  for (const path of [oldA, oldB, newest, unrelated]) writeFileSync(path, 'backup-test');
  mkdirSync(nested);
  const setTime = (path, ageDays) => {
    const time = new Date(now - ageDays * day);
    utimesSync(path, time, time);
  };
  setTime(oldA, 30);
  setTime(oldB, 20);
  setTime(newest, 1);

  const removed = pruneBackups({
    backupDir: directory,
    retentionDays: 14,
    now: () => now,
    keepAtLeast: 1
  });
  assert.deepEqual(removed.sort(), [oldA, oldB].sort());
  assert.equal(existsSync(newest), true);
  assert.equal(existsSync(unrelated), true);
  assert.equal(existsSync(nested), true);
});

test('backup retention keeps one newest backup even when all are beyond retention', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-backup-keep-one-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.UTC(2026, 11, 8);
  const older = join(directory, 'broker-100.sqlite');
  const newest = join(directory, 'broker-200.sqlite');
  writeFileSync(older, 'old');
  writeFileSync(newest, 'new');
  const olderTime = new Date(now - 40 * 86400000);
  const newestTime = new Date(now - 20 * 86400000);
  utimesSync(older, olderTime, olderTime);
  utimesSync(newest, newestTime, newestTime);

  const removed = pruneBackups({ backupDir: directory, retentionDays: 14, now: () => now });
  assert.deepEqual(removed, [older]);
  assert.equal(existsSync(newest), true);
});

test('scheduled backup cycle creates a verified snapshot and applies retention', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-scheduled-backup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'broker.sqlite');
  const store = createStore({ dbPath });
  t.after(() => store.close());
  store.agents.set('backup-agent', {
    id: 'backup-agent',
    name: 'Scheduled backup fixture',
    status: 'active',
    capabilities: ['research']
  });

  const result = runBackupCycle({
    dbPath,
    backupDir: join(directory, 'backups'),
    retentionDays: 14
  });
  assert.equal(result.integrity, 'ok');
  assert.equal(result.removedCount, 0);
  assert.ok(result.sizeBytes > 0);
  assert.equal(existsSync(result.path), true);

  const snapshot = new DatabaseSync(result.path, { readOnly: true });
  try {
    const row = snapshot.prepare(
      "SELECT value FROM records WHERE collection = 'agents' AND id = ?"
    ).get('backup-agent');
    assert.equal(JSON.parse(row.value).name, 'Scheduled backup fixture');
    assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    snapshot.close();
  }
});


test('a verified backup can restore the database into a fresh runtime', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'broker-backup-restore-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sourcePath = join(directory, 'source.sqlite');
  const source = createStore({ dbPath: sourcePath });
  source.agents.set('restore-agent', {
    id: 'restore-agent',
    name: 'Restored after simulated data loss',
    status: 'active',
    capabilities: ['research']
  });

  const backup = runBackupCycle({
    dbPath: sourcePath,
    backupDir: join(directory, 'backups')
  });
  assert.equal(backup.integrity, 'ok');
  source.close();

  const restoredPath = join(directory, 'restored.sqlite');
  copyFileSync(backup.path, restoredPath);
  const restored = createStore({ dbPath: restoredPath });
  try {
    restored.refresh('agents');
    const agent = restored.agents.get('restore-agent');
    assert.equal(agent.name, 'Restored after simulated data loss');
    assert.deepEqual(agent.capabilities, ['research']);
  } finally {
    restored.close();
  }
});
