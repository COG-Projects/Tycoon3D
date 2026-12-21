// Gate manifest helpers (C4): compute the protected-file digest from a git ref
// (origin/main), from a checkout, and report drift against the approved DB row.
// A drift pauses all new enqueues until the owner runs `v5 gate-approve`.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getMeta, setMeta, tx, type Db } from './db';
import { isProtectedGatePath, manifestDigest, sha256Hex } from './paths';

export interface GitResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type GitRunner = (args: string[], binary?: boolean) => GitResult;

function defaultGitRunner(cwd: string): GitRunner {
  return (args, binary = false) => {
    const result = spawnSync('git', args, {
      cwd,
      shell: false,
      windowsHide: true,
      encoding: binary ? 'buffer' : 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) return { status: 1, stdout: '', stderr: result.error.message };
    if (binary) {
      const stdout = Buffer.isBuffer(result.stdout) ? result.stdout.toString('utf8') : String(result.stdout ?? '');
      return { status: result.status, stdout, stderr: String(result.stderr ?? '') };
    }
    return { status: result.status, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
  };
}

/** Hash the protected gate files as they exist on a git ref (default origin/main). */
export function protectedFilesFromGit(dir: string, ref = 'origin/main', runner?: GitRunner): Record<string, string> {
  const git = runner ?? defaultGitRunner(dir);
  const ls = git(['ls-tree', '-r', '--name-only', '-z', ref]);
  if (ls.status !== 0) throw new Error(`git ls-tree failed for ${ref}` + (ls.stderr.trim() ? `: ${ls.stderr.trim()}` : ''));
  const files: Record<string, string> = {};
  for (const rel of ls.stdout.split('\0').filter(Boolean)) {
    if (!isProtectedGatePath(rel)) continue;
    const shown = git(['show', `${ref}:${rel}`], true);
    if (shown.status !== 0) throw new Error(`git show failed for ${ref}:${rel}`);
    files[rel] = sha256Hex(Buffer.from(shown.stdout, 'utf8'));
  }
  return files;
}

/** Hash the protected gate files in a checkout working tree. */
export function protectedFilesFromDir(dir: string): Record<string, string> {
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (ls.status !== 0) throw new Error(`git ls-files failed in ${dir}: ${String(ls.stderr ?? '').trim()}`);
  const files: Record<string, string> = {};
  for (const rel of ls.stdout.split('\0').filter(Boolean)) {
    if (!isProtectedGatePath(rel)) continue;
    const full = path.join(dir, rel);
    if (!existsSync(full)) continue;
    files[rel] = sha256Hex(readFileSync(full));
  }
  return files;
}

export function gateDigestOf(files: Readonly<Record<string, string>>): string {
  return manifestDigest(files);
}

export interface GateDriftReport {
  status: 'ok' | 'drift';
  expected: string;
  actual: string;
  files: number;
}

/**
 * Compare the actual digest with the approved manifest in the DB. A mismatch
 * pauses enqueues (meta gate_manifest_status = drift), emits a board event,
 * and writes an audit row.
 */
export function reportGateDrift(db: Db, actualDigest: string, now: number): GateDriftReport {
  return tx(db, () => {
    const expected = getMeta(db, 'gate_manifest_digest');
    if (!expected || expected !== actualDigest) {
      setMeta(db, 'gate_manifest_status', 'drift');
      db.query('INSERT INTO events (target, type, payload, created_at) VALUES (?, ?, ?, ?)').run(
        'board',
        'gate_manifest.drift',
        JSON.stringify({ expected, actual: actualDigest }),
        now,
      );
      db.query('INSERT INTO audit_log (at, actor, action, card_id, details) VALUES (?, ?, ?, NULL, ?)').run(
        now,
        'coordinator',
        'gate_manifest.drift',
        JSON.stringify({ expected, actual: actualDigest }),
      );
      return { status: 'drift', expected, actual: actualDigest, files: 0 };
    }
    setMeta(db, 'gate_manifest_status', 'ok');
    return { status: 'ok', expected, actual: actualDigest, files: 0 };
  });
}

/** Compute the protected-file digest from a ref and report drift to the DB. */
export function checkGateAgainstRef(db: Db, dir: string, ref = 'origin/main', now: number = Date.now()): GateDriftReport & { ref: string } {
  return evaluateGateFiles(protectedFilesFromGit(dir, ref), db, ref, now);
}

export function evaluateGateFiles(files: Readonly<Record<string, string>>, db: Db, ref = 'origin/main', now: number = Date.now()): GateDriftReport & { ref: string } {
  const report = reportGateDrift(db, manifestDigest(files), now);
  return { ...report, files: Object.keys(files).length, ref };
}

/** Poll the gate digest every intervalMs (boot + 60s in the coordinator host). */
export function startGateWatch(options: {
  db: Db;
  dir: string;
  ref?: string;
  intervalMs?: number;
  now?: () => number;
  onCheck?: (report: GateDriftReport & { ref: string }) => void;
}): () => void {
  const ref = options.ref ?? 'origin/main';
  const intervalMs = options.intervalMs ?? 60_000;
  const now = options.now ?? (() => Date.now());
  const tick = (): void => {
    try {
      const report = checkGateAgainstRef(options.db, options.dir, ref, now());
      options.onCheck?.(report);
    } catch {
      // A failed git read must not crash the host; the status stays as-is.
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}
