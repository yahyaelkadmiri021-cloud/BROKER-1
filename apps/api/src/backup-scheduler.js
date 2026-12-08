import {
  existsSync,
  readdirSync,
  statSync,
  unlinkSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupDatabase } from './backup.js';

const BACKUP_PATTERN = /^broker-\d+(?:-\d+)?\.sqlite$/;

export function pruneBackups({
  backupDir,
  retentionDays = 14,
  now = Date.now,
  keepAtLeast = 1
} = {}) {
  if (typeof backupDir !== 'string' || !backupDir.trim()) {
    throw new TypeError('backupDir is required');
  }
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new RangeError('retentionDays must be between 1 and 3650');
  }
  if (!Number.isInteger(keepAtLeast) || keepAtLeast < 1 || keepAtLeast > 100) {
    throw new RangeError('keepAtLeast must be between 1 and 100');
  }
  if (!existsSync(backupDir)) return [];
  const cutoff = now() - retentionDays * 24 * 60 * 60 * 1000;
  const backups = readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && BACKUP_PATTERN.test(entry.name))
    .map((entry) => {
      const path = join(backupDir, entry.name);
      return { path, modifiedAt: statSync(path).mtimeMs };
    })
    .sort((left, right) => right.modifiedAt - left.modifiedAt);

  const remove = backups.slice(keepAtLeast).filter((backup) => backup.modifiedAt < cutoff);
  for (const backup of remove) unlinkSync(backup.path);
  return remove.map((backup) => backup.path);
}

export function runBackupCycle({
  dbPath = process.env.BROKER_DB_PATH ?? './data/broker.sqlite',
  backupDir = process.env.BROKER_BACKUP_DIR,
  retentionDays = Number(process.env.BROKER_BACKUP_RETENTION_DAYS ?? 14),
  now = Date.now
} = {}) {
  const backup = backupDatabase({ dbPath, backupDir, now });
  const outputDir = backupDir ?? join(resolve(dbPath).replace(/[/\\][^/\\]+$/, ''), 'backups');
  const removed = pruneBackups({ backupDir: outputDir, retentionDays, now });
  return { ...backup, removedCount: removed.length };
}

function wait(ms) {
  return new Promise((resolvePromise) => {
    let timer;
    const finish = () => {
      clearTimeout(timer);
      wakeWait = null;
      resolvePromise();
    };
    timer = setTimeout(finish, ms);
    timer.unref?.();
    wakeWait = finish;
  });
}

let wakeWait = null;
const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const startDelayMs = Math.max(0, Number(process.env.BROKER_BACKUP_START_DELAY_MS ?? 30000));
  const intervalMs = Math.max(60000, Number(process.env.BROKER_BACKUP_INTERVAL_MS ?? 86400000));
  const retryMs = Math.max(10000, Number(process.env.BROKER_BACKUP_RETRY_INTERVAL_MS ?? 60000));
  let stopping = false;
  const stop = () => {
    stopping = true;
    wakeWait?.();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdout.write('BROKER backup scheduler started; interval=' + intervalMs + 'ms\n');
  try {
    if (startDelayMs > 0) await wait(startDelayMs);
    while (!stopping) {
      let nextDelay = intervalMs;
      try {
        const result = runBackupCycle();
        process.stdout.write(JSON.stringify(result) + '\n');
      } catch (error) {
        nextDelay = retryMs;
        process.stderr.write('BROKER scheduled backup failed: ' + (error?.message ?? 'unknown error') + '\n');
      }
      if (!stopping) await wait(nextDelay);
    }
  } finally {
    wakeWait?.();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
