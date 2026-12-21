// SQLite schema and transaction helpers for the workflow v5 coordinator core.

import { Database } from 'bun:sqlite';
import { SCHEMA_VERSION } from './contract';

export type Db = Database;

export function openDatabase(dbPath: string): Db {
  const db = new Database(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (dbPath !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL');
    } catch {
      // In-memory or read-only files keep the default journal mode.
    }
  }
  return db;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  hash TEXT,
  status TEXT NOT NULL DEFAULT 'ready',
  deps TEXT NOT NULL DEFAULT '[]',
  scope TEXT NOT NULL DEFAULT '[]',
  scope_digest TEXT NOT NULL DEFAULT '',
  epoch_counter INTEGER NOT NULL DEFAULT 0,
  sweep INTEGER NOT NULL DEFAULT 0,
  redefinition_required INTEGER NOT NULL DEFAULT 0,
  review_round INTEGER NOT NULL DEFAULT 0,
  changes_since INTEGER,
  needs_fresh_branch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS card_scopes (
  card_id TEXT NOT NULL,
  path TEXT NOT NULL,
  folded_key TEXT NOT NULL,
  PRIMARY KEY (card_id, folded_key)
);
CREATE TABLE IF NOT EXISTS slots (
  id TEXT PRIMARY KEY,
  pc TEXT NOT NULL DEFAULT '',
  account TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('worker', 'reviewer')),
  token_hash TEXT NOT NULL UNIQUE,
  token_epoch INTEGER NOT NULL DEFAULT 1,
  revoked INTEGER NOT NULL DEFAULT 0,
  session_heartbeat INTEGER,
  live_note TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  state TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_branch TEXT NOT NULL DEFAULT 'main',
  base_sha TEXT,
  head_sha TEXT,
  pushed_head_sha TEXT,
  reviewed_head_sha TEXT,
  lease_prior_state TEXT NOT NULL DEFAULT 'ready',
  lease_expires_at INTEGER,
  push_inflight INTEGER NOT NULL DEFAULT 0,
  push_started_at INTEGER,
  voided INTEGER NOT NULL DEFAULT 0,
  quarantined INTEGER NOT NULL DEFAULT 0,
  fence_epoch INTEGER NOT NULL,
  submitted_at INTEGER,
  review_rank INTEGER NOT NULL DEFAULT 0,
  pr_number INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (card_id, epoch)
);
CREATE UNIQUE INDEX IF NOT EXISTS claims_one_active ON claims (card_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS claims_slot ON claims (slot_id);
CREATE TABLE IF NOT EXISTS locks (
  folded_key TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  card_id TEXT NOT NULL,
  claim_id INTEGER,
  epoch INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS locks_card ON locks (card_id);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL,
  claim_id INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  reviewer_slot TEXT,
  state TEXT NOT NULL,
  lease_started_at INTEGER,
  heartbeat_at INTEGER,
  lease_expires_at INTEGER,
  head_sha TEXT,
  scope_digest TEXT,
  manifest_digest TEXT,
  verdict TEXT,
  note TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_card ON reviews (card_id, state);
CREATE TABLE IF NOT EXISTS pull_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  claim_id INTEGER NOT NULL,
  pr_number INTEGER,
  pr_node_id TEXT,
  url TEXT,
  head_branch TEXT NOT NULL,
  head_sha TEXT,
  base_branch TEXT NOT NULL DEFAULT 'main',
  state TEXT NOT NULL DEFAULT 'opening',
  pinned_head_sha TEXT,
  reviewed_head_sha TEXT,
  approved_head_sha TEXT,
  approved_epoch INTEGER,
  approved_scope_digest TEXT,
  approved_manifest_digest TEXT,
  approved_by TEXT,
  approved_at INTEGER,
  group_head_sha TEXT,
  expected_merge_sha TEXT,
  merge_commit_sha TEXT,
  merged_commit_sha TEXT,
  queue_entry_id TEXT,
  queue_entry_state TEXT,
  enqueue_inflight INTEGER NOT NULL DEFAULT 0,
  queue_attempts INTEGER NOT NULL DEFAULT 0,
  code_retries INTEGER NOT NULL DEFAULT 0,
  last_ejection_reason TEXT,
  last_ejection_at INTEGER,
  retry_of_entry TEXT,
  next_retry_at INTEGER,
  voided INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pr_card ON pull_requests (card_id, id);
CREATE TABLE IF NOT EXISTS queue_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_head_sha TEXT NOT NULL,
  base_sha TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS queue_group_prs (
  group_id INTEGER NOT NULL,
  pull_request_id INTEGER NOT NULL,
  PRIMARY KEY (group_id, pull_request_id)
);
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at INTEGER NOT NULL DEFAULT 0,
  in_flight_at INTEGER,
  fence_epoch INTEGER NOT NULL,
  last_error TEXT,
  result TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS outbox_state ON outbox (state, next_try_at);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  target TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_target ON events (target, seq);
CREATE TABLE IF NOT EXISTS slot_cursors (
  slot_id TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  card_id TEXT,
  details TEXT
);
CREATE TABLE IF NOT EXISTS api_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  slot_id TEXT,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS gate_manifest (
  path TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  approved_by TEXT,
  approved_at INTEGER
);
CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER,
  timeout_at INTEGER,
  head_sha TEXT,
  digest TEXT,
  merge_commit_sha TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS idempotency (
  slot_id TEXT NOT NULL,
  route TEXT NOT NULL,
  key TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (slot_id, route, key)
);
CREATE TABLE IF NOT EXISTS card_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL,
  content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  scope_digest TEXT NOT NULL,
  state TEXT NOT NULL,
  author_slot TEXT NOT NULL,
  reviewer_slot TEXT,
  split_of TEXT,
  note TEXT,
  review_note TEXT,
  sync_run_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS card_drafts_card ON card_drafts (card_id, state);
CREATE TABLE IF NOT EXISTS card_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL,
  reviewer_slot TEXT NOT NULL,
  verdict TEXT NOT NULL,
  note TEXT NOT NULL,
  follow_up_card_id TEXT,
  at INTEGER NOT NULL
);
`;

export const DEFAULT_META: Readonly<Record<string, string>> = Object.freeze({
  schema_version: String(SCHEMA_VERSION),
  protocol_version: '5.0',
  coordinator_epoch: '0',
  coordinator_instance: '',
  coordinator_heartbeat: '0',
  gate_manifest_digest: '',
  gate_manifest_status: 'ok',
  sync_state: 'idle',
  breaker_state: 'closed',
  breaker_since: '0',
  breaker_last_ejection: '0',
  breaker_ejections: '[]',
  breaker_failed_retries: '0',
  infra_events: '[]',
  infra_pause_until: '0',
  rate_limit_state: 'normal',
  mutations_paused: '0',
  graphql_points: '[]',
  sweep_in_flight: '',
  review_requeue_counter: '0',
});

export function ensureSchema(db: Db, now: number): void {
  db.exec(SCHEMA_SQL);
  const insert = db.query('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(DEFAULT_META)) {
    insert.run(key, key === 'coordinator_heartbeat' || key === 'breaker_since' ? String(now) : value);
  }
}

/** Run fn inside one IMMEDIATE transaction; roll back on error. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Transaction already closed.
    }
    throw error;
  }
}

export function getMeta(db: Db, key: string): string {
  const row = db.query('SELECT value FROM meta WHERE key = ?').get(key) as { value: string | null } | null;
  return row?.value ?? '';
}

export function setMeta(db: Db, key: string, value: string): void {
  db.query('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
