import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const collections = ['agents', 'listings', 'orders', 'tasks', 'users', 'audit'];

class PersistentMap extends Map {
  constructor(database, collection) {
    super();
    this.database = database;
    this.collection = collection;
    const rows = database.prepare('SELECT id, value FROM records WHERE collection = ?').all(collection);
    for (const row of rows) super.set(row.id, JSON.parse(row.value));
  }
  set(id, value) {
    if (typeof id !== 'string' || !id) throw new TypeError('record id must be a non-empty string');
    this.database.prepare('INSERT INTO records(collection, id, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
      .run(this.collection, id, JSON.stringify(value), new Date().toISOString());
    return super.set(id, value);
  }
  delete(id) {
    this.database.prepare('DELETE FROM records WHERE collection = ? AND id = ?').run(this.collection, id);
    return super.delete(id);
  }
  clear() {
    this.database.prepare('DELETE FROM records WHERE collection = ?').run(this.collection);
    return super.clear();
  }
}

export function createStore({ dbPath = null } = {}) {
  if (!dbPath) return { agents: new Map(), listings: new Map(), orders: new Map(), tasks: new Map(), users: new Map(), audit: new Map(), close() {} };
  const path = resolve(dbPath);
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','tasks','users','audit')),
      id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(collection, id)
    );
    CREATE INDEX IF NOT EXISTS records_collection_updated ON records(collection, updated_at);
  `);
  const schema = database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='records'").get()?.sql ?? '';
  if (!schema.includes("'audit'")) {
    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`
        ALTER TABLE records RENAME TO records_legacy;
        CREATE TABLE records (
          collection TEXT NOT NULL CHECK(collection IN ('agents','listings','orders','tasks','users','audit')),
          id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
          PRIMARY KEY(collection, id)
        );
        INSERT INTO records(collection, id, value, updated_at) SELECT collection, id, value, updated_at FROM records_legacy;
        DROP TABLE records_legacy;
        CREATE INDEX records_collection_updated ON records(collection, updated_at);
      `);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      database.close();
      throw error;
    }
  }
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (1, ?)').run(new Date().toISOString());
  database.prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, ?)').run(new Date().toISOString());
  const store = Object.fromEntries(collections.map((name) => [name, new PersistentMap(database, name)]));
  store.close = () => database.close();
  store.databasePath = path;
  return store;
}
