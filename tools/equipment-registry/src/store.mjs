// Storage for the equipment registry: one SQLite file, separate from the
// WeaveStream database and from the local auto-numbering ledger.
//
// Uniqueness: the `code` table's primary key is the normalized code, and it
// holds primary codes and aliases in the same domain. A reservation is a
// row insert inside a write transaction, so SQLite's UNIQUE constraint (not
// application code) arbitrates two simultaneous claims on one number.
// Rows are never deleted: a retired device keeps its reservation.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identity (
  id         TEXT PRIMARY KEY,
  state      TEXT NOT NULL CHECK (state IN ('pending', 'verified', 'retired')),
  company_id TEXT,
  asset_id   TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((company_id IS NULL) = (asset_id IS NULL)),
  CHECK (state <> 'verified' OR (company_id IS NOT NULL AND asset_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS code (
  key          TEXT PRIMARY KEY,
  identity_id  TEXT NOT NULL REFERENCES identity (id),
  role         TEXT NOT NULL CHECK (role IN ('primary', 'alias')),
  reserved_at  TEXT NOT NULL,
  published_at TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS code_one_primary
  ON code (identity_id) WHERE role = 'primary';
CREATE INDEX IF NOT EXISTS code_by_identity ON code (identity_id);

-- One immutable row per real pending→verified transition. Never updated.
-- Legacy verified rows have no receipt and stay a no-op on repeat confirm.
CREATE TABLE IF NOT EXISTS transition_receipt (
  id            TEXT PRIMARY KEY,
  identity_id   TEXT NOT NULL REFERENCES identity (id),
  code          TEXT NOT NULL,
  company_id    TEXT NOT NULL,
  asset_id      TEXT NOT NULL,
  actor_user_id TEXT,
  actor_kind    TEXT NOT NULL CHECK (actor_kind IN ('user', 'internal', 'cli')),
  confirmed_at  TEXT NOT NULL,
  CHECK (
    (actor_kind = 'user' AND actor_user_id IS NOT NULL)
    OR (actor_kind <> 'user' AND actor_user_id IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS transition_receipt_one
  ON transition_receipt (identity_id);
`;

function isBusy(error) {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '';
  return /SQLITE_BUSY|database is locked|SQLITE_LOCKED/i.test(message);
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(sleeper, 0, 0, ms);
}

/** Opens (and, on first use, creates) a registry database file. */
export function openRegistryDb(filename) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA busy_timeout = 10000');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  if (!row) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  } else if (Number(row.value) !== SCHEMA_VERSION) {
    db.close();
    throw new Error(`registry schema ${row.value} is not supported (expected ${SCHEMA_VERSION})`);
  }
  return db;
}

/**
 * Runs `fn` inside `BEGIN IMMEDIATE`. The immediate lock is what makes a
 * reservation atomic across processes: the second writer waits
 * (`busy_timeout`) until the first commits, then its insert fails on the
 * UNIQUE key instead of adding a second reservation.
 */
export function withWriteTransaction(db, fn) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      db.exec('BEGIN IMMEDIATE');
      break;
    } catch (error) {
      if (!isBusy(error) || attempt >= 10) throw error;
      sleepSync(25 * (attempt + 1));
    }
  }
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction is already gone; the original error is the useful one.
    }
    throw error;
  }
}

/** Plain read helper: no transaction, WAL readers see the last commit. */
export function readAll(db, sql, ...params) {
  return db.prepare(sql).all(...params).map((row) => ({ ...row }));
}
