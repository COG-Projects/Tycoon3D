// Runtime state snapshots to the orphan `board-state` branch (FND-045).
// The broker debounces snapshots after state mutations and force-pushes only
// refs/heads/board-state with a single root commit containing state.json.
// Failures never block board commands; they set an exponential backoff.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultRunner, type CommandRunner } from './gh';
import { SNAPSHOT_BRANCH } from './policy';

export const SNAPSHOT_STATUS_PATH = '.agents/board/snapshot.json';
export const SNAPSHOT_ENV = 'TYCOON_BOARD_SNAPSHOT';
export const SNAPSHOT_DEBOUNCE_MS = 3_000;
export const SNAPSHOT_BACKOFF_BASE_MS = 30_000;
export const SNAPSHOT_BACKOFF_MAX_MS = 10 * 60_000;
export const SNAPSHOT_TARGET_REF = `refs/heads/${SNAPSHOT_BRANCH}`;

export interface SnapshotStatus {
  version: 1;
  branch: string;
  ok: boolean;
  pending: boolean;
  failures: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastCommit: string | null;
  nextAttemptAt: string | null;
  error: string | null;
}

export interface SnapshotResult {
  ok: boolean;
  branch: string;
  commit: string | null;
  error?: string;
  failures: number;
  nextAttemptAt: string | null;
}

export interface SnapshotOptions {
  root: string;
  remote?: string;
  gitRunner?: CommandRunner;
  now?: () => number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export function snapshotStatusPath(root: string): string {
  return path.join(root, ...SNAPSHOT_STATUS_PATH.split('/'));
}

/** True unless TYCOON_BOARD_SNAPSHOT=off. */
export function isSnapshotEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env[SNAPSHOT_ENV] ?? 'on').trim().toLowerCase() !== 'off';
}

export function loadSnapshotStatus(root: string): SnapshotStatus | null {
  const file = snapshotStatusPath(root);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<SnapshotStatus>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return null;
    return {
      version: 1,
      branch: typeof parsed.branch === 'string' ? parsed.branch : SNAPSHOT_BRANCH,
      ok: parsed.ok === true,
      pending: parsed.pending === true,
      failures: typeof parsed.failures === 'number' && parsed.failures >= 0 ? Math.floor(parsed.failures) : 0,
      lastAttemptAt: typeof parsed.lastAttemptAt === 'string' ? parsed.lastAttemptAt : null,
      lastSuccessAt: typeof parsed.lastSuccessAt === 'string' ? parsed.lastSuccessAt : null,
      lastCommit: typeof parsed.lastCommit === 'string' ? parsed.lastCommit : null,
      nextAttemptAt: typeof parsed.nextAttemptAt === 'string' ? parsed.nextAttemptAt : null,
      error: typeof parsed.error === 'string' ? parsed.error : null,
    };
  } catch {
    return null;
  }
}

export function saveSnapshotStatus(root: string, status: SnapshotStatus): void {
  const file = snapshotStatusPath(root);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`, 'utf8');
    try {
      renameSync(tmp, file);
    } catch {
      rmSync(file, { force: true });
      renameSync(tmp, file);
    }
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Ignore temp cleanup errors.
    }
    throw error;
  }
}

function validateSnapshotState(text: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Board state is not valid JSON; snapshot skipped.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Board state must be a JSON object; snapshot skipped.');
  }
  const state = parsed as { version?: unknown; tasks?: unknown };
  if (state.version !== 1 && state.version !== 2 && state.version !== 3) {
    throw new Error('Board state has an unsupported version; snapshot skipped.');
  }
  if (!state.tasks || typeof state.tasks !== 'object' || Array.isArray(state.tasks)) {
    throw new Error('Board state has no tasks object; snapshot skipped.');
  }
}

/**
 * Create a parentless commit containing only state.json and force-push it to
 * refs/heads/board-state on the remote. Never updates local branches or any
 * other remote ref. Returns a result instead of throwing for scheduler safety.
 */
export function pushStateSnapshot(options: SnapshotOptions): { ok: boolean; commit: string | null; error?: string } {
  const root = options.root;
  const remote = options.remote ?? 'origin';
  const git = options.gitRunner ?? defaultRunner;
  const stateFile = path.join(root, '.agents', 'board', 'state.json');
  let tempIndex: string | null = null;
  try {
    if (!existsSync(stateFile)) throw new Error(`Board state is missing: ${stateFile}`);
    const content = readFileSync(stateFile, 'utf8');
    validateSnapshotState(content);
    const identity = {
      GIT_AUTHOR_NAME: 'Tycoon Board',
      GIT_AUTHOR_EMAIL: 'board@tycoon3d.local',
      GIT_COMMITTER_NAME: 'Tycoon Board',
      GIT_COMMITTER_EMAIL: 'board@tycoon3d.local',
    };
    const runGit = (args: string[], env: Record<string, string | undefined> = {}) =>
      git('git', args, { cwd: root, env: { ...identity, ...env } });
    const hash = runGit(['hash-object', '-w', stateFile]);
    if (hash.status !== 0) throw new Error((hash.stderr || hash.stdout || 'git hash-object failed').trim());
    const blob = hash.stdout.trim().split(/\s+/)[0] ?? '';
    if (!/^[0-9a-f]{40,64}$/i.test(blob)) throw new Error(`git hash-object returned an invalid object id: ${hash.stdout.trim()}`);

    tempIndex = path.join(os.tmpdir(), `tycoon-board-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const indexEnv = { GIT_INDEX_FILE: tempIndex };
    let result = runGit(['read-tree', '--empty'], indexEnv);
    if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'git read-tree failed').trim());
    result = runGit(['update-index', '--add', '--cacheinfo', `100644,${blob},state.json`], indexEnv);
    if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'git update-index failed').trim());
    result = runGit(['write-tree'], indexEnv);
    if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'git write-tree failed').trim());
    const tree = result.stdout.trim();
    if (!/^[0-9a-f]{40,64}$/i.test(tree)) throw new Error(`git write-tree returned an invalid tree id: ${result.stdout.trim()}`);

    const now = options.now ?? Date.now;
    const message = `Board state snapshot ${new Date(now()).toISOString()}`;
    result = runGit(['commit-tree', tree, '-m', message]);
    if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'git commit-tree failed').trim());
    const commit = result.stdout.trim();
    if (!/^[0-9a-f]{40,64}$/i.test(commit)) throw new Error(`git commit-tree returned an invalid commit id: ${result.stdout.trim()}`);

    const refspec = `+${commit}:${SNAPSHOT_TARGET_REF}`;
    result = runGit(['push', '--quiet', remote, refspec]);
    if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'git push to board-state failed').trim().slice(0, 400));
    return { ok: true, commit };
  } catch (error) {
    return { ok: false, commit: null, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (tempIndex) {
      try {
        rmSync(tempIndex, { force: true });
      } catch {
        // Ignore temp index cleanup errors.
      }
    }
  }
}

function backoffDelay(failures: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, failures - 1));
}

/** Attempt one snapshot and record its status, including failure backoff. Never throws. */
export function snapshotState(options: SnapshotOptions): SnapshotResult {
  const now = options.now ?? Date.now;
  const previous = loadSnapshotStatus(options.root);
  const at = new Date(now()).toISOString();
  const pushed = pushStateSnapshot(options);
  const baseMs = options.backoffBaseMs ?? SNAPSHOT_BACKOFF_BASE_MS;
  const maxMs = options.backoffMaxMs ?? SNAPSHOT_BACKOFF_MAX_MS;
  let status: SnapshotStatus;
  if (pushed.ok) {
    status = {
      version: 1,
      branch: SNAPSHOT_BRANCH,
      ok: true,
      pending: false,
      failures: 0,
      lastAttemptAt: at,
      lastSuccessAt: at,
      lastCommit: pushed.commit,
      nextAttemptAt: null,
      error: null,
    };
  } else {
    const failures = (previous?.failures ?? 0) + 1;
    status = {
      version: 1,
      branch: SNAPSHOT_BRANCH,
      ok: false,
      pending: false,
      failures,
      lastAttemptAt: at,
      lastSuccessAt: previous?.lastSuccessAt ?? null,
      lastCommit: previous?.lastCommit ?? null,
      nextAttemptAt: new Date(now() + backoffDelay(failures, baseMs, maxMs)).toISOString(),
      error: pushed.error ?? 'snapshot failed',
    };
  }
  try {
    saveSnapshotStatus(options.root, status);
  } catch {
    // A status-file error must not break snapshots or board commands.
  }
  return {
    ok: pushed.ok,
    branch: SNAPSHOT_BRANCH,
    commit: pushed.commit,
    ...(pushed.error ? { error: pushed.error } : {}),
    failures: status.failures,
    nextAttemptAt: status.nextAttemptAt,
  };
}

export interface StateSnapshotSchedulerOptions extends SnapshotOptions {
  debounceMs?: number;
  onResult?: (result: SnapshotResult) => void;
}

/** Coalesces state mutations into one debounced snapshot and backs off after failures. */
export class StateSnapshotScheduler {
  private readonly options: StateSnapshotSchedulerOptions;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private pending = false;
  lastResult: SnapshotResult | null = null;

  constructor(options: StateSnapshotSchedulerOptions) {
    this.options = options;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  schedule(): void {
    if (this.running) {
      this.pending = true;
      return;
    }
    if (this.timer) return;
    const debounce = this.options.debounceMs ?? SNAPSHOT_DEBOUNCE_MS;
    const status = loadSnapshotStatus(this.options.root);
    let wait = debounce;
    if (status && status.failures > 0 && status.nextAttemptAt) {
      const until = Date.parse(status.nextAttemptAt);
      const remaining = Number.isFinite(until) ? until - this.now() : 0;
      if (remaining > wait) wait = remaining;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, Math.max(0, wait));
    const handle = this.timer as unknown as { unref?: () => void };
    if (typeof handle.unref === 'function') handle.unref();
  }

  flush(): SnapshotResult | null {
    if (this.running) {
      this.pending = true;
      return null;
    }
    const status = loadSnapshotStatus(this.options.root);
    if (status && status.failures > 0 && status.nextAttemptAt) {
      const until = Date.parse(status.nextAttemptAt);
      if (Number.isFinite(until) && until > this.now()) return null;
    }
    this.running = true;
    this.pending = false;
    try {
      const result = snapshotState({
        root: this.options.root,
        remote: this.options.remote,
        gitRunner: this.options.gitRunner,
        now: this.options.now,
        backoffBaseMs: this.options.backoffBaseMs,
        backoffMaxMs: this.options.backoffMaxMs,
      });
      this.lastResult = result;
      try {
        this.options.onResult?.(result);
      } catch {
        // Listener errors must never affect commands.
      }
      return result;
    } catch (error) {
      const result: SnapshotResult = {
        ok: false,
        branch: SNAPSHOT_BRANCH,
        commit: null,
        error: error instanceof Error ? error.message : String(error),
        failures: 1,
        nextAttemptAt: new Date(this.now() + SNAPSHOT_BACKOFF_BASE_MS).toISOString(),
      };
      this.lastResult = result;
      return result;
    } finally {
      this.running = false;
      if (this.pending) {
        this.pending = false;
        this.schedule();
      }
    }
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = false;
  }
}
