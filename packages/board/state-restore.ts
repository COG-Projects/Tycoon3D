#!/usr/bin/env bun
// Restore board runtime state from a backup file or the board-state snapshot
// branch. Refuses while a broker or live board command is present, validates
// the state and writes it atomically (FND-045).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultRunner, type CommandRunner } from './gh';
import { SNAPSHOT_BRANCH } from './policy';
import { BOARD_ROOT } from './root';

export const STATE_FILE_REL = '.agents/board/state.json';
export const CHECK_LOCK_STALE_MS = 30 * 60 * 1000;
export const BOARD_LOCK_STALE_MS = 30_000;

export interface RestoredStateShape {
  version: number;
  tasks: Record<string, unknown>;
  notes?: unknown[];
  [key: string]: unknown;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Return human-readable descriptions of any live broker, board lock or check
 * lock that must stop before state is replaced. Stale artifacts are ignored.
 */
export function activeBoardHolders(root: string, now = Date.now()): string[] {
  const holders: string[] = [];
  const boardDir = path.join(root, '.agents', 'board');
  const clientFile = path.join(boardDir, 'client.json');
  if (existsSync(clientFile)) {
    try {
      const parsed = JSON.parse(readFileSync(clientFile, 'utf8')) as { pid?: unknown; url?: unknown };
      if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
        if (isPidAlive(parsed.pid)) holders.push(`board broker is running (pid ${parsed.pid}, client.json)`);
      } else {
        holders.push('a board client link is present (client.json has no live pid; stop the broker or remove the stale link)');
      }
    } catch {
      holders.push('a board client link is present (client.json is unreadable)');
    }
  }
  const locks: Array<{ name: string; staleMs: number; label: string }> = [
    { name: 'board.lock', staleMs: BOARD_LOCK_STALE_MS, label: 'a live board command' },
    { name: 'check.lock', staleMs: CHECK_LOCK_STALE_MS, label: 'a live check run' },
  ];
  for (const lock of locks) {
    const file = path.join(boardDir, lock.name);
    if (!existsSync(file)) continue;
    let pid: number | null = null;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown };
      if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) pid = parsed.pid;
    } catch {
      // Unreadable lock is handled by age below.
    }
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    const stale = (pid !== null && !isPidAlive(pid)) || now - mtime > lock.staleMs;
    if (!stale) {
      holders.push(`${lock.label} is active (${lock.name}${pid !== null ? `, pid ${pid}` : ''})`);
    }
  }
  return holders;
}

/** Validate restored runtime state JSON. Accepts v1, v2 and v3 state shapes. */
export function parseRestoredState(text: string): RestoredStateShape {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Restored state is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Restored state must be a JSON object.');
  }
  const state = parsed as Record<string, unknown>;
  if (state.version !== 1 && state.version !== 2 && state.version !== 3) {
    throw new Error(`Restored state has an unsupported version: ${String(state.version)} (expected 1, 2 or 3).`);
  }
  if (!state.tasks || typeof state.tasks !== 'object' || Array.isArray(state.tasks)) {
    throw new Error('Restored state has no tasks object.');
  }
  for (const [id, task] of Object.entries(state.tasks as Record<string, unknown>)) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      throw new Error(`Restored state task ${id} is not an object.`);
    }
  }
  if (state.notes !== undefined && !Array.isArray(state.notes)) {
    throw new Error('Restored state notes must be a list.');
  }
  return state as RestoredStateShape;
}

export function fetchSnapshotStateText(
  root: string,
  options: { remote?: string; branch?: string; gitRunner?: CommandRunner } = {},
): string {
  const git = options.gitRunner ?? defaultRunner;
  const remote = options.remote ?? 'origin';
  const branch = options.branch ?? SNAPSHOT_BRANCH;
  const fetched = git('git', ['fetch', '--quiet', remote, `refs/heads/${branch}`], { cwd: root });
  if (fetched.status !== 0) {
    throw new Error(`Could not fetch snapshot branch ${branch} from ${remote}: ${(fetched.stderr || fetched.stdout || 'git fetch failed').trim().slice(0, 300)}`);
  }
  const shown = git('git', ['show', `FETCH_HEAD:state.json`], { cwd: root });
  if (shown.status !== 0) {
    throw new Error(`Snapshot branch ${branch} has no state.json: ${(shown.stderr || shown.stdout || 'git show failed').trim().slice(0, 300)}`);
  }
  return shown.stdout;
}

export interface RestoreStateOptions {
  root: string;
  /** Restore from this local backup file instead of the snapshot branch. */
  file?: string;
  /** Explicitly request the snapshot branch (default when file is absent). */
  fromSnapshot?: boolean;
  remote?: string;
  gitRunner?: CommandRunner;
  now?: () => number;
  dryRun?: boolean;
}

export interface RestoreStateResult {
  ok: true;
  source: string;
  version: number;
  tasks: number;
  statePath: string;
  dryRun: boolean;
}

/** Validate and atomically write runtime state. Refuses while a broker or live command is present. */
export function restoreState(options: RestoreStateOptions): RestoreStateResult {
  const now = (options.now ?? Date.now)();
  const holders = activeBoardHolders(options.root, now);
  if (holders.length > 0) {
    throw new Error(`Refusing to restore state: ${holders.join('; ')}. Stop the broker and wait for live board commands to finish first.`);
  }
  if (options.file && options.fromSnapshot) {
    throw new Error('Use either --file <path> or --from-snapshot, not both.');
  }
  let text: string;
  let source: string;
  if (options.file) {
    const file = path.resolve(options.root, options.file);
    if (!existsSync(file)) throw new Error(`Backup file not found: ${file}`);
    text = readFileSync(file, 'utf8');
    source = file;
  } else {
    text = fetchSnapshotStateText(options.root, { remote: options.remote, gitRunner: options.gitRunner });
    source = `snapshot:${SNAPSHOT_BRANCH}`;
  }
  const parsed = parseRestoredState(text);
  const statePath = path.join(options.root, ...STATE_FILE_REL.split('/'));
  if (!options.dryRun) {
    mkdirSync(path.dirname(statePath), { recursive: true });
    const tmp = `${statePath}.tmp-${process.pid}-${Date.now()}`;
    try {
      writeFileSync(tmp, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
      try {
        renameSync(tmp, statePath);
      } catch {
        rmSync(statePath, { force: true });
        renameSync(tmp, statePath);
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
  return {
    ok: true,
    source,
    version: parsed.version,
    tasks: Object.keys(parsed.tasks).length,
    statePath,
    dryRun: options.dryRun === true,
  };
}

export interface RestoreCliArgs {
  help: boolean;
  file?: string;
  fromSnapshot: boolean;
}

export function parseRestoreArgs(argv: string[]): RestoreCliArgs {
  let help = false;
  let file: string | undefined;
  let fromSnapshot = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--from-snapshot') fromSnapshot = true;
    else if (arg === '--file') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('--file needs a backup path.');
      file = next;
      i++;
    } else if (arg.startsWith('--file=')) {
      const value = arg.slice('--file='.length).trim();
      if (!value) throw new Error('--file needs a backup path.');
      file = value;
    } else if (!arg.startsWith('-') && !file) {
      file = arg;
    } else {
      throw new Error(`Unknown option: ${arg}. Use bun run board:restore [--file <backup.json>] [--from-snapshot].`);
    }
  }
  return { help, file, fromSnapshot };
}

const RESTORE_HELP = `Restore board runtime state (FND-045)

Usage:
  bun run board:restore [--file <backup.json>] [--from-snapshot] [--help]

Restores the latest snapshot from the orphan branch board-state by default.
Use --file to restore a local backup instead. Refuses while a broker or live
board command is present, validates the state and writes it atomically.`;

export function runRestoreCli(
  argv: string[] = process.argv.slice(2),
  options: { root?: string; quiet?: boolean; gitRunner?: CommandRunner; now?: () => number } = {},
): number {
  let args: RestoreCliArgs;
  try {
    args = parseRestoreArgs(argv);
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (args.help) {
    if (!options.quiet) console.log(RESTORE_HELP);
    return 0;
  }
  const root = path.resolve(options.root ?? ((process.env.TYCOON_BOARD_ROOT ?? '').trim() || BOARD_ROOT));
  try {
    const result = restoreState({ root, file: args.file, fromSnapshot: args.fromSnapshot, gitRunner: options.gitRunner, now: options.now });
    if (!options.quiet) {
      console.log(`Restored board state from ${result.source} (version ${result.version}, ${result.tasks} tasks).`);
      console.log(`State file: ${result.statePath}`);
      console.log('Start the broker with `bun run board:server` and run `bun run board verify`.');
    }
    return 0;
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(runRestoreCli());
}
