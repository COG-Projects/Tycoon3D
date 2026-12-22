// Automatic claim lease keeper for chat workers (v5).
//
// A chat model step can run longer than the 10-minute claim lease. `worker
// claim` starts this keeper as a detached helper process. It refreshes the
// slot session and the claim lease every 30 s until the claim ends (submit,
// release, lease loss), `worker submit`/`worker release` writes a stop file,
// or the max lifetime ends (60 min by default). It never prints or stores the
// slot token; state files live outside the repo under the OS temp folder.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAIM_HEARTBEAT_MS } from './contract';

/**
 * How often the keeper refreshes the slot session and the claim lease: half
 * the 60 s contract heartbeat (PLAN 5.3), so the 60 s slot session online
 * window never lapses between beats.
 */
export const CLAIM_WATCH_INTERVAL_MS = CLAIM_HEARTBEAT_MS / 2;
/** Default maximum lifetime of one keeper (the claim lease is 10 minutes). */
export const CLAIM_WATCH_MAX_MS = 60 * 60 * 1000;
/** Smallest accepted interval or lifetime (tests use short values). */
export const CLAIM_WATCH_MIN_MS = 10;

/** Codes that mean the claim is over (or this slot must not use it). Retrying cannot help. */
const CLAIM_WATCH_ENDED_CODES = new Set([
  'CARD_STATE',
  'STALE_EPOCH',
  'LEASE_EXPIRED',
  'NOT_OWNER',
  'NOT_FOUND',
  'UNAUTHORIZED',
  'INVALID_TOKEN',
  'PROTOCOL_MISMATCH',
]);

export interface ClaimWatchClient {
  slotHeartbeat(idempotencyKey?: string): Promise<any>;
  heartbeatClaim(claimId: number, idempotencyKey?: string): Promise<any>;
}

export type ClaimWatchReason = 'ended' | 'max_lifetime' | 'stopped';

export interface ClaimWatchState {
  pid: number;
  slot_id: string;
  claim_id: number;
  interval_ms: number;
  max_ms: number;
  started_at: number;
  expires_at: number;
  beats: number;
  last_beat_at: number | null;
  lease_expires_at: number | null;
  last_error: string | null;
}

export interface ClaimWatchSummary {
  slot_id: string;
  claim_id: number;
  reason: ClaimWatchReason;
  beats: number;
  last_beat_at: number | null;
  lease_expires_at: number | null;
  last_error: string | null;
  state_file: string;
}

export interface RunClaimWatchOptions {
  client: ClaimWatchClient;
  slotId: string;
  claimId: number;
  intervalMs?: number;
  maxMs?: number;
  stateDir?: string;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onLog?: (line: string) => void;
}

export type ClaimWatchSpawn = (
  command: string,
  args: readonly string[],
  options: { detached: boolean; stdio: 'ignore'; windowsHide: boolean; env: NodeJS.ProcessEnv },
) => { pid?: number; unref?: () => void };

export interface StartClaimWatchOptions {
  configPath: string;
  slotId: string;
  claimId: number;
  cliPath: string;
  intervalMs?: number;
  maxMs?: number;
  stateDir?: string;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  spawnFn?: ClaimWatchSpawn;
}

export interface ClaimWatchHandle {
  enabled: boolean;
  pid: number | null;
  interval_ms: number | null;
  max_ms: number | null;
  expires_at: number | null;
  state_file: string | null;
  error?: string;
  reason?: string;
}

/** Folder for keeper state and stop files. Tests can point TYCOON3D_CLAIM_WATCH_DIR at a temp folder. */
export function claimWatchStateDir(): string {
  const override = process.env.TYCOON3D_CLAIM_WATCH_DIR;
  if (typeof override === 'string' && override.trim().length > 0) return path.resolve(override);
  return path.join(os.tmpdir(), 'tycoon3d-claim-watch');
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_');
}

export function claimWatchPaths(slotId: string, claimId: number, stateDir = claimWatchStateDir()): { state_file: string; stop_file: string } {
  const base = path.join(stateDir, `${safeName(slotId)}-${claimId}`);
  return { state_file: `${base}.json`, stop_file: `${base}.stop` };
}

export function readClaimWatchState(stateFile: string): ClaimWatchState | null {
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as ClaimWatchState) : null;
  } catch {
    return null;
  }
}

function writeClaimWatchState(stateFile: string, state: ClaimWatchState): void {
  try {
    mkdirSync(path.dirname(stateFile), { recursive: true });
    const temp = `${stateFile}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(state)}\n`, 'utf8');
    renameSync(temp, stateFile);
  } catch {
    // The state file is diagnostics only; a keeper never fails because of it.
  }
}

function removeFile(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // Best effort.
  }
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.length > 0 ? code : 'ERROR';
}

function normalizeTiming(value: number | undefined, fallback: number): number {
  const ms = Math.trunc(value ?? fallback);
  return Number.isFinite(ms) ? Math.max(CLAIM_WATCH_MIN_MS, ms) : Math.max(CLAIM_WATCH_MIN_MS, fallback);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    // Keep the timer referenced: in the detached keeper it is the only handle that keeps the process alive.
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Refresh the slot session and the claim lease until the claim ends, a stop
 * file appears, the signal aborts or the max lifetime ends. Transient errors
 * (network, coordinator down) are retried on the next tick while the lease
 * still has time. The final summary is returned; state and stop files are removed.
 */
export async function runClaimWatch(options: RunClaimWatchOptions): Promise<ClaimWatchSummary> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const intervalMs = normalizeTiming(options.intervalMs, CLAIM_WATCH_INTERVAL_MS);
  const maxMs = normalizeTiming(options.maxMs, CLAIM_WATCH_MAX_MS);
  const claimId = options.claimId;
  const log = options.onLog ?? (() => {});
  const paths = claimWatchPaths(options.slotId, claimId, options.stateDir);
  const startedAt = now();
  const state: ClaimWatchState = {
    pid: process.pid,
    slot_id: options.slotId,
    claim_id: claimId,
    interval_ms: intervalMs,
    max_ms: maxMs,
    started_at: startedAt,
    expires_at: startedAt + maxMs,
    beats: 0,
    last_beat_at: null,
    lease_expires_at: null,
    last_error: null,
  };
  writeClaimWatchState(paths.state_file, state);
  log(`lease keeper started: claim=${claimId} interval=${intervalMs}ms max=${maxMs}ms`);

  const finish = (reason: ClaimWatchReason): ClaimWatchSummary => {
    removeFile(paths.state_file);
    removeFile(paths.stop_file);
    log(`lease keeper stopped: claim=${claimId} reason=${reason} beats=${state.beats}`);
    return {
      slot_id: state.slot_id,
      claim_id: claimId,
      reason,
      beats: state.beats,
      last_beat_at: state.last_beat_at,
      lease_expires_at: state.lease_expires_at,
      last_error: state.last_error,
      state_file: paths.state_file,
    };
  };

  for (;;) {
    if (options.signal?.aborted) return finish('stopped');
    if (existsSync(paths.stop_file)) return finish('stopped');
    if (now() - startedAt >= maxMs) return finish('max_lifetime');
    try {
      await options.client.slotHeartbeat();
      const claim = await options.client.heartbeatClaim(claimId);
      state.beats += 1;
      state.last_beat_at = now();
      state.last_error = null;
      if (typeof claim?.lease_expires_at === 'number') state.lease_expires_at = claim.lease_expires_at;
      if (typeof claim?.slot_id === 'string' && claim.slot_id.length > 0) state.slot_id = claim.slot_id;
      writeClaimWatchState(paths.state_file, state);
      log(`lease keeper beat: claim=${claimId} beats=${state.beats} lease_expires_at=${state.lease_expires_at ?? 'unknown'}`);
    } catch (error) {
      const code = codeOf(error);
      state.last_error = code;
      if (CLAIM_WATCH_ENDED_CODES.has(code)) return finish('ended');
      writeClaimWatchState(paths.state_file, state);
      log(`lease keeper retrying: claim=${claimId} ${code}`);
    }
    const remaining = maxMs - (now() - startedAt);
    if (remaining <= 0) return finish('max_lifetime');
    await sleep(Math.min(intervalMs, remaining), options.signal);
  }
}

/**
 * Start the detached keeper for a freshly claimed card. The keeper process is
 * `worker watch` from this CLI; it stops by itself when the claim ends, and
 * `stopClaimWatcher` stops it early. Returns enabled:false (never throws) when
 * the spawn fails so the claim itself still succeeds; the worker then falls
 * back to manual `worker heartbeat`.
 */
export function startClaimWatcher(options: StartClaimWatchOptions): ClaimWatchHandle {
  const now = options.now ?? Date.now;
  const intervalMs = normalizeTiming(options.intervalMs, CLAIM_WATCH_INTERVAL_MS);
  const maxMs = normalizeTiming(options.maxMs, CLAIM_WATCH_MAX_MS);
  const startedAt = now();
  const paths = claimWatchPaths(options.slotId, options.claimId, options.stateDir);
  const base = {
    pid: null,
    interval_ms: intervalMs,
    max_ms: maxMs,
    expires_at: startedAt + maxMs,
    state_file: paths.state_file,
  };
  try {
    mkdirSync(path.dirname(paths.state_file), { recursive: true });
    // A stop file for this claim id can only be stale; the watcher removes it when it exits.
    removeFile(paths.stop_file);
    const args = [
      options.cliPath,
      'worker',
      'watch',
      '--config',
      path.resolve(options.configPath),
      '--claim',
      String(options.claimId),
      '--slot',
      options.slotId,
      '--interval-ms',
      String(intervalMs),
      '--max-ms',
      String(maxMs),
    ];
    const spawnFn: ClaimWatchSpawn =
      options.spawnFn ?? ((command, spawnArgs, spawnOptions) => spawn(command, [...spawnArgs], spawnOptions));
    const child = spawnFn(options.execPath ?? process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: options.env ?? process.env,
    });
    child.unref?.();
    const pid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : null;
    if (pid === null) return { enabled: false, ...base, error: 'SPAWN_FAILED' };
    return { enabled: true, ...base, pid };
  } catch (error) {
    return { enabled: false, ...base, error: codeOf(error) };
  }
}

/**
 * Ask the keeper for this claim to stop. Returns true when the keeper was
 * still running (its state file exists). If the keeper already exited (for
 * example it saw the claim end first), no stop file is left behind.
 */
export function stopClaimWatcher(slotId: string, claimId: number, opts: { stateDir?: string; now?: () => number } = {}): boolean {
  try {
    const paths = claimWatchPaths(slotId, claimId, opts.stateDir);
    mkdirSync(path.dirname(paths.stop_file), { recursive: true });
    writeFileSync(paths.stop_file, `${JSON.stringify({ requested_at: (opts.now ?? Date.now)() })}\n`, 'utf8');
    // The keeper removes both files on exit. If its state file is already gone
    // it exited first; do not leave the stop file behind.
    if (!existsSync(paths.state_file)) {
      removeFile(paths.stop_file);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
