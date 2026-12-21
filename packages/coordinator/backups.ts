// Encrypted coordinator backups and restore (C4, PLAN 5.8).
// Backup: SQLite VACUUM INTO temp file, integrity_check, SHA-256, AES-256-GCM
// envelope, copy off-host and verify the copied checksum, retention pruning.
// Restore: decrypt, verify hash, integrity_check, row counts, manifest digest.
// Keys never enter the repo, the DB, logs, or chat.

import { Database } from 'bun:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { openDatabase } from './db';

export const BACKUP_VERSION = 1;
export const BACKUP_ALG = 'aes-256-gcm';
export const BACKUP_INTERVAL_MS = 60_000;
// User decision 2026-12-21: 1 copy per day for 7 days, no hourly copies.
// The newest backup is always the newest copy of the current day, so a
// restore after a fresh failure loses at most the time since the last backup.
export const DEFAULT_RETENTION = Object.freeze({ hourly: 0, daily: 7 });
export const MISSED_BACKUP_ALERT = 3;
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const BACKUP_NAME = /^tycoon3d-(\d+)-[A-Za-z0-9]+\.t3backup$/;

export type BackupKeyMaterial = Buffer | string;

type Kdf =
  | { name: 'raw' }
  | { name: 'scrypt'; salt: string; n: number; r: number; p: number };

interface BackupEnvelope {
  magic: 'T3DBK';
  version: 1;
  alg: 'aes-256-gcm';
  created_at: number;
  source: string;
  bytes: number;
  sha256: string;
  tables: Record<string, number>;
  gate_manifest_digest: string;
  kdf: Kdf;
  iv: string;
  tag: string;
  data: string;
}

export interface BackupResult {
  ok: true;
  file: string;
  offhost_file: string | null;
  sha256: string;
  offhost_sha256_verified: boolean;
  bytes: number;
  tables: Record<string, number>;
  gate_manifest_digest: string;
  created_at: number;
  duration_ms: number;
}

export interface RestoreResult {
  ok: true;
  target: string;
  integrity: 'ok';
  tables: Record<string, number>;
  gate_manifest_digest: string;
  created_at: number;
  bytes: number;
}

export interface BackupMonitorState {
  last_success_at: number | null;
  consecutive_misses: number;
  alert: boolean;
}

/** Parse key file text: base64-encoded 32-byte key, or a passphrase. */
export function parseBackupKey(text: string): BackupKeyMaterial {
  const trimmed = text.replace(/\r?\n/g, '').trim();
  if (/^[A-Za-z0-9+/]{43}=?$/.test(trimmed)) {
    const raw = Buffer.from(trimmed, 'base64');
    if (raw.length === 32) return raw;
  }
  return trimmed;
}

function deriveKey(material: BackupKeyMaterial, kdf: Kdf): Buffer {
  if (kdf.name === 'raw') {
    if (!Buffer.isBuffer(material)) throw new Error('raw backup key must be a 32-byte Buffer');
    if (material.length !== 32) throw new Error('raw backup key must be 32 bytes');
    return material;
  }
  if (typeof material !== 'string' || material.length === 0) throw new Error('passphrase backup key must be a non-empty string');
  return scryptSync(material, Buffer.from(kdf.salt, 'base64'), 32, {
    N: kdf.n,
    r: kdf.r,
    p: kdf.p,
    maxmem: 256 * 1024 * 1024,
  });
}

function kdfForNewEnvelope(material: BackupKeyMaterial): Kdf {
  if (Buffer.isBuffer(material)) {
    if (material.length !== 32) throw new Error('raw backup key must be 32 bytes');
    return { name: 'raw' };
  }
  if (material.length === 0) throw new Error('backup passphrase must not be empty');
  return { name: 'scrypt', salt: randomBytes(16).toString('base64'), n: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P };
}

function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function listTables(db: Database): Record<string, number> {
  const names = db
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const counts: Record<string, number> = {};
  for (const row of names) {
    const result = db.query(`SELECT COUNT(*) AS n FROM ${quoteIdent(row.name)}`).get() as { n: number };
    counts[row.name] = Number(result.n);
  }
  return counts;
}

function readGateDigest(db: Database): string {
  try {
    const row = db.query("SELECT value FROM meta WHERE key = 'gate_manifest_digest'").get() as { value: string } | null;
    return row?.value ?? '';
  } catch {
    return '';
  }
}

function sameRecord(a: Record<string, number>, b: Record<string, number>): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key, index) => key === keysB[index] && a[key] === b[key]);
}

function parseEnvelope(text: string): BackupEnvelope {
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('backup file is not valid JSON');
  }
  if (!parsed || parsed.magic !== 'T3DBK' || parsed.version !== BACKUP_VERSION || parsed.alg !== BACKUP_ALG) {
    throw new Error('backup file has an unsupported format or version');
  }
  if (typeof parsed.data !== 'string' || typeof parsed.iv !== 'string' || typeof parsed.tag !== 'string') {
    throw new Error('backup file is missing encrypted fields');
  }
  if (!parsed.kdf || (parsed.kdf.name !== 'raw' && parsed.kdf.name !== 'scrypt')) {
    throw new Error('backup file has an unsupported key derivation');
  }
  return parsed as BackupEnvelope;
}

function decryptEnvelope(envelope: BackupEnvelope, key: BackupKeyMaterial): Buffer {
  const keyBuf = deriveKey(key, envelope.kdf);
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('backup file has invalid encryption parameters');
  const decipher = createDecipheriv('aes-256-gcm', keyBuf, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
  const expected = Buffer.from(envelope.sha256, 'hex');
  const actual = Buffer.from(sha256(plain), 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error('backup plaintext hash mismatch');
  }
  return plain;
}

export interface CreateBackupOptions {
  db: Database;
  workDir: string;
  outDir: string;
  offhostDir?: string;
  key: BackupKeyMaterial;
  /** When set, targets inside this repo directory are refused. */
  repoDir?: string;
  now?: number;
  retention?: { hourly: number; daily: number };
  copy?: (source: string, destination: string) => void;
}

/** Run one encrypted backup and verify the off-host copy. */
export function createBackup(options: CreateBackupOptions): BackupResult {
  const started = Date.now();
  const nowV = options.now ?? Date.now();
  const retention = options.retention ?? DEFAULT_RETENTION;
  if (options.repoDir) {
    for (const dir of [options.outDir, options.offhostDir].filter((value): value is string => Boolean(value))) {
      if (isInside(options.repoDir, dir)) throw new Error(`backups must never be stored in the repo: ${dir}`);
    }
  }
  mkdirSync(options.workDir, { recursive: true });
  mkdirSync(options.outDir, { recursive: true });
  if (options.offhostDir) mkdirSync(options.offhostDir, { recursive: true });

  const snapshotPath = path.join(options.workDir, `snapshot-${nowV}-${randomBytes(6).toString('hex')}.sqlite`);
  try {
    options.db.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`);
    let tables: Record<string, number>;
    let gateDigest: string;
    const snapshot = new Database(snapshotPath, { readonly: true });
    try {
      const integrity = snapshot.query('PRAGMA integrity_check').get() as { integrity_check?: string } | null;
      if (!integrity || integrity.integrity_check !== 'ok') throw new Error('snapshot integrity_check failed');
      tables = listTables(snapshot);
      gateDigest = readGateDigest(snapshot);
    } finally {
      snapshot.close();
    }
    const plain = readFileSync(snapshotPath);
    if (plain.length > MAX_BACKUP_BYTES) throw new Error(`snapshot exceeds ${MAX_BACKUP_BYTES} bytes`);
    const hash = sha256(plain);
    const kdf = kdfForNewEnvelope(options.key);
    const keyBuf = deriveKey(options.key, kdf);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', keyBuf, iv);
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope: BackupEnvelope = {
      magic: 'T3DBK',
      version: BACKUP_VERSION,
      alg: BACKUP_ALG,
      created_at: nowV,
      source: 'coordinator',
      bytes: plain.length,
      sha256: hash,
      tables,
      gate_manifest_digest: gateDigest,
      kdf,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    };
    const fileName = `tycoon3d-${nowV}-${randomBytes(4).toString('hex')}.t3backup`;
    const outFile = path.join(options.outDir, fileName);
    writeFileSync(outFile, JSON.stringify(envelope), { mode: 0o600 });
    let offhostFile: string | null = null;
    let offhostVerified = false;
    if (options.offhostDir) {
      offhostFile = path.join(options.offhostDir, fileName);
      const copy = options.copy ?? copyFileSync;
      copy(outFile, offhostFile);
      const sourceHash = sha256(readFileSync(outFile));
      const copyHash = sha256(readFileSync(offhostFile));
      if (sourceHash !== copyHash) throw new Error('off-host backup copy checksum mismatch');
      offhostVerified = true;
    }
    pruneBackups(options.offhostDir ? [options.outDir, options.offhostDir] : [options.outDir], retention, nowV);
    return {
      ok: true,
      file: outFile,
      offhost_file: offhostFile,
      sha256: hash,
      offhost_sha256_verified: offhostVerified,
      bytes: plain.length,
      tables,
      gate_manifest_digest: gateDigest,
      created_at: nowV,
      duration_ms: Date.now() - started,
    };
  } finally {
    rmSync(snapshotPath, { force: true });
  }
}

/** Decrypt and hash-check a backup file without restoring it. */
export function verifyBackupFile(backupFile: string, key: BackupKeyMaterial): { ok: true; created_at: number; tables: Record<string, number>; gate_manifest_digest: string; sha256: string; bytes: number } {
  const envelope = parseEnvelope(readFileSync(backupFile, 'utf8'));
  const plain = decryptEnvelope(envelope, key);
  if (plain.length !== envelope.bytes || sha256(plain) !== envelope.sha256) {
    throw new Error('backup plaintext does not match its envelope metadata');
  }
  return {
    ok: true,
    created_at: envelope.created_at,
    tables: envelope.tables,
    gate_manifest_digest: envelope.gate_manifest_digest,
    sha256: envelope.sha256,
    bytes: envelope.bytes,
  };
}

export interface RestoreBackupOptions {
  backupFile: string;
  key: BackupKeyMaterial;
  targetPath: string;
  overwrite?: boolean;
  now?: number;
}

/** Restore an encrypted backup to a fresh DB and verify integrity, counts, and manifest digest. */
export function restoreBackup(options: RestoreBackupOptions): RestoreResult {
  if (existsSync(options.targetPath) && options.overwrite !== true) {
    throw new Error(`restore target exists (use overwrite to replace): ${options.targetPath}`);
  }
  const envelope = parseEnvelope(readFileSync(options.backupFile, 'utf8'));
  const plain = decryptEnvelope(envelope, options.key);
  if (plain.length !== envelope.bytes || sha256(plain) !== envelope.sha256) {
    throw new Error('backup plaintext does not match its envelope metadata');
  }
  mkdirSync(path.dirname(path.resolve(options.targetPath)), { recursive: true });
  const temp = `${options.targetPath}.restore-${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, plain, { mode: 0o600 });
  try {
    const db = new Database(temp, { readonly: true });
    let integrity: string;
    let tables: Record<string, number>;
    let gateDigest: string;
    try {
      const check = db.query('PRAGMA integrity_check').get() as { integrity_check?: string } | null;
      integrity = check?.integrity_check ?? 'failed';
      tables = listTables(db);
      gateDigest = readGateDigest(db);
    } finally {
      db.close();
    }
    if (integrity !== 'ok') throw new Error('restored database integrity_check failed');
    if (!sameRecord(tables, envelope.tables)) throw new Error('restored row counts do not match backup metadata');
    if (gateDigest !== envelope.gate_manifest_digest) throw new Error('restored gate manifest digest does not match backup metadata');
    if (existsSync(options.targetPath)) rmSync(options.targetPath, { force: true });
    renameSync(temp, options.targetPath);
    return {
      ok: true,
      target: options.targetPath,
      integrity: 'ok',
      tables,
      gate_manifest_digest: gateDigest,
      created_at: envelope.created_at,
      bytes: plain.length,
    };
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Keep the newest backup per hour (last N hours) and per day (last N days); delete the rest. */
export function pruneBackups(dirs: readonly string[], retention: { hourly: number; daily: number } = DEFAULT_RETENTION, now: number = Date.now()): string[] {
  const removed: string[] = [];
  const hourCutoff = now - retention.hourly * 3_600_000;
  const dayCutoff = now - retention.daily * 86_400_000;
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const files: Array<{ name: string; created: number }> = [];
    for (const name of readdirSync(dir)) {
      const match = BACKUP_NAME.exec(name);
      if (match) files.push({ name, created: Number(match[1]) });
    }
    files.sort((a, b) => b.created - a.created || (a.name < b.name ? -1 : 1));
    const keep = new Set<string>();
    const hours = new Set<number>();
    const days = new Set<number>();
    for (const file of files) {
      const hour = Math.floor(file.created / 3_600_000);
      const day = Math.floor(file.created / 86_400_000);
      if (file.created > hourCutoff && !hours.has(hour) && hours.size < retention.hourly) {
        hours.add(hour);
        keep.add(file.name);
      }
      if (file.created > dayCutoff && !days.has(day) && days.size < retention.daily) {
        days.add(day);
        keep.add(file.name);
      }
    }
    for (const file of files) {
      if (!keep.has(file.name)) {
        rmSync(path.join(dir, file.name), { force: true });
        removed.push(file.name);
      }
    }
  }
  return removed;
}

/** Alert after 3 consecutive missed backups (PLAN 5.8). */
export class BackupMonitor {
  private lastSuccess: number | null = null;
  private misses = 0;

  recordSuccess(now: number): BackupMonitorState {
    this.lastSuccess = now;
    this.misses = 0;
    return this.state();
  }

  recordMiss(_now: number): BackupMonitorState {
    this.misses += 1;
    return this.state();
  }

  state(): BackupMonitorState {
    return {
      last_success_at: this.lastSuccess,
      consecutive_misses: this.misses,
      alert: this.misses >= MISSED_BACKUP_ALERT,
    };
  }
}

export interface BackupLoopEvent {
  ok: boolean;
  state: BackupMonitorState;
  backup: BackupResult | null;
  error: string | null;
}

export interface BackupLoopOptions {
  dbPath: string;
  /** Path to the key file (base64 32-byte key or passphrase). Contents never logged. */
  keyFile: string;
  outDir: string;
  workDir: string;
  offhostDir?: string;
  repoDir?: string;
  intervalMs?: number;
  retention?: { hourly: number; daily: number };
  onResult?: (event: BackupLoopEvent) => void;
}

export interface BackupLoop {
  stop(): void;
  /** Run one backup now (single-flight; a tick during a running backup is skipped). */
  runOnce(): void;
  monitor: BackupMonitor;
}

/** Periodic encrypted backup loop for the coordinator process (PLAN 5.8). */
export function startBackupLoop(options: BackupLoopOptions): BackupLoop {
  const monitor = new BackupMonitor();
  let running = false;
  const runOnce = () => {
    if (running) return;
    running = true;
    const now = Date.now();
    try {
      const db = openDatabase(options.dbPath);
      let backup: BackupResult;
      try {
        backup = createBackup({
          db,
          workDir: options.workDir,
          outDir: options.outDir,
          ...(options.offhostDir ? { offhostDir: options.offhostDir } : {}),
          ...(options.repoDir ? { repoDir: options.repoDir } : {}),
          key: parseBackupKey(readFileSync(options.keyFile, 'utf8')),
          retention: options.retention ?? DEFAULT_RETENTION,
          now,
        });
      } finally {
        db.close();
      }
      options.onResult?.({ ok: true, state: monitor.recordSuccess(now), backup, error: null });
    } catch (error) {
      options.onResult?.({
        ok: false,
        state: monitor.recordMiss(now),
        backup: null,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(runOnce, Math.max(1_000, options.intervalMs ?? BACKUP_INTERVAL_MS));
  return { stop: () => clearInterval(timer), runOnce, monitor };
}
