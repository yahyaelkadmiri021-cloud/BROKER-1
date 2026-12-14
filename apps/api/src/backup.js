import { DatabaseSync } from 'node:sqlite';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function sqlString(value) {
  return "'" + value.replaceAll("'", "''") + "'";
}

export function backupDatabase({
  dbPath = process.env.BROKER_DB_PATH ?? './data/broker.sqlite',
  backupDir = process.env.BROKER_BACKUP_DIR,
  now = Date.now
} = {}) {
  const sourcePath = resolve(dbPath);
  if (!existsSync(sourcePath) || !statSync(sourcePath).isFile()) {
    throw new Error('BROKER database file does not exist');
  }

  const outputDir = resolve(backupDir ?? join(dirname(sourcePath), 'backups'));
  if (outputDir === sourcePath) throw new Error('Backup directory cannot be the database file');
  mkdirSync(outputDir, { recursive: true });

  const timestamp = String(now()).replace(/[^0-9]/g, '');
  let targetPath = join(outputDir, 'broker-' + timestamp + '.sqlite');
  let suffix = 1;
  while (existsSync(targetPath)) {
    targetPath = join(outputDir, 'broker-' + timestamp + '-' + suffix + '.sqlite');
    suffix += 1;
  }

  let source;
  try {
    source = new DatabaseSync(sourcePath);
    source.exec('PRAGMA busy_timeout = 10000');
    source.exec('VACUUM INTO ' + sqlString(targetPath));
    // Backups contain account records and password hashes; restrict the snapshot to its owner.
    chmodSync(targetPath, 0o600);
  } finally {
    source?.close();
  }

  try {
    const verify = new DatabaseSync(targetPath, { readOnly: true });
    let integrity;
    try {
      integrity = verify.prepare('PRAGMA integrity_check').get();
    } finally {
      verify.close();
    }
    if (integrity?.integrity_check !== 'ok') {
      throw new Error('SQLite backup integrity check failed');
    }
    const sizeBytes = statSync(targetPath).size;
    if (!sizeBytes) throw new Error('SQLite backup is empty');
    return { path: targetPath, sizeBytes, integrity: 'ok' };
  } catch (error) {
    rmSync(targetPath, { force: true });
    throw error;
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    const backup = backupDatabase();
    process.stdout.write(JSON.stringify(backup) + '\n');
  } catch (error) {
    process.stderr.write('BROKER backup failed: ' + (error?.message ?? 'unknown error') + '\n');
    process.exitCode = 1;
  }
}
