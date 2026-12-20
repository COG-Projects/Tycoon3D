#!/usr/bin/env bun
// Read-only board state doctor (FND-045): reports state existence/schema,
// stale locks, snapshot age, canonical freshness and (with --deep) merged PRs
// that are still marked in review. Writes nothing.
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPrUrl } from './args';
import { defaultRunner, runGh, type CommandRunner } from './gh';
import { SNAPSHOT_BRANCH } from './policy';
import { BOARD_ROOT } from './root';
import { loadSnapshotStatus } from './snapshot';
import { BOARD_LOCK_STALE_MS, CHECK_LOCK_STALE_MS, STATE_FILE_REL } from './state-restore';
import { LOCK_STALE_MS } from './types';

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheck {
  id: string;
  status: DoctorCheckStatus;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
  state?: { version: number; tasks: number };
}

export interface DoctorOptions {
  root: string;
  deep?: boolean;
  now?: () => number;
  gitRunner?: CommandRunner;
  ghRunner?: CommandRunner;
  ghPath?: string | null;
  snapshotMaxAgeMs?: number;
  boardLockStaleMs?: number;
  checkLockStaleMs?: number;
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

function formatAge(ms: number): string {
  if (!Number.isFinite(ms)) return 'unknown';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function inspectLocks(root: string, nowMs: number, options: DoctorOptions): DoctorCheck {
  const boardDir = path.join(root, '.agents', 'board');
  const locks = [
    { name: 'board.lock', staleMs: options.boardLockStaleMs ?? LOCK_STALE_MS ?? BOARD_LOCK_STALE_MS },
    { name: 'check.lock', staleMs: options.checkLockStaleMs ?? CHECK_LOCK_STALE_MS },
  ];
  const stale: string[] = [];
  const live: string[] = [];
  for (const lock of locks) {
    const file = path.join(boardDir, lock.name);
    if (!existsSync(file)) continue;
    let pid: number | null = null;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown };
      if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) pid = parsed.pid;
    } catch {
      // Age decides below when the lock file is unreadable.
    }
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    const age = nowMs - mtime;
    const pidDead = pid !== null && !isPidAlive(pid);
    const tooOld = Number.isFinite(age) && age > lock.staleMs;
    if (pidDead || tooOld) {
      const reasons: string[] = [];
      if (pidDead) reasons.push(`pid ${pid} is not running`);
      if (tooOld) reasons.push(`age ${formatAge(age)} > ${formatAge(lock.staleMs)}`);
      stale.push(`${lock.name} (${reasons.join(', ')})`);
    } else {
      live.push(`${lock.name}${pid !== null ? ` pid ${pid}` : ''}`);
    }
  }
  if (stale.length > 0) return { id: 'locks', status: 'fail', detail: `stale lock(s): ${stale.join('; ')}` };
  if (live.length > 0) return { id: 'locks', status: 'pass', detail: `no stale locks (live: ${live.join('; ')})` };
  return { id: 'locks', status: 'pass', detail: 'no stale locks' };
}

function inspectSnapshot(root: string, nowMs: number, options: DoctorOptions): DoctorCheck {
  const status = loadSnapshotStatus(root);
  if (!status) {
    return { id: 'snapshot', status: 'warn', detail: `no snapshot status recorded yet (${SNAPSHOT_BRANCH} branch status missing)` };
  }
  const lastSuccess = status.lastSuccessAt;
  if (!status.ok || status.failures > 0) {
    return {
      id: 'snapshot',
      status: 'fail',
      detail: `last snapshot attempt failed (${status.failures} failure(s)): ${status.error ?? 'unknown error'}; last success ${lastSuccess ?? 'never'}`,
    };
  }
  if (!lastSuccess) {
    return { id: 'snapshot', status: 'warn', detail: 'snapshot status has no last success time' };
  }
  const successMs = Date.parse(lastSuccess);
  if (!Number.isFinite(successMs)) {
    return { id: 'snapshot', status: 'warn', detail: `snapshot lastSuccessAt is invalid: ${lastSuccess}` };
  }
  const age = nowMs - successMs;
  const maxAge = options.snapshotMaxAgeMs ?? 24 * 60 * 60 * 1000;
  const commit = status.lastCommit ? `, commit ${status.lastCommit.slice(0, 12)}` : '';
  if (age > maxAge) {
    return {
      id: 'snapshot',
      status: 'fail',
      detail: `snapshot ${SNAPSHOT_BRANCH} is stale: last success ${lastSuccess} (age ${formatAge(age)} > ${formatAge(maxAge)}${commit})`,
    };
  }
  return {
    id: 'snapshot',
    status: 'pass',
    detail: `snapshot ${SNAPSHOT_BRANCH} last success ${lastSuccess} (age ${formatAge(age)}${commit})`,
  };
}

function inspectCanonical(root: string, options: DoctorOptions): DoctorCheck {
  const git = options.gitRunner ?? defaultRunner;
  const run = (args: string[]) => git('git', args, { cwd: root });
  const inside = run(['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
    return { id: 'canonical', status: 'warn', detail: 'not a git checkout; canonical freshness unknown' };
  }
  let status: DoctorCheckStatus = 'pass';
  const notes: string[] = [];
  const issues: string[] = [];
  const demote = (next: DoctorCheckStatus) => {
    if (next === 'fail' || (next === 'warn' && status === 'pass')) status = next;
  };
  const branchRes = run(['rev-parse', '--abbrev-ref', 'HEAD']);
  const headRes = run(['rev-parse', 'HEAD']);
  const originRes = run(['rev-parse', '--verify', 'origin/main']);
  const dirtyRes = run(['status', '--porcelain']);
  const branch = branchRes.status === 0 ? branchRes.stdout.trim() : '';
  const head = headRes.status === 0 ? headRes.stdout.trim().slice(0, 12) : '';
  if (branch) {
    notes.push(`branch ${branch}`);
    if (branch !== 'main') {
      demote('warn');
      issues.push(`not on main (${branch})`);
    }
  } else {
    demote('warn');
    issues.push('could not read current branch');
  }
  if (head) notes.push(`HEAD ${head}`);
  if (originRes.status !== 0) {
    demote('warn');
    issues.push('origin/main ref not found (run git fetch)');
  } else {
    const countRes = run(['rev-list', '--left-right', '--count', 'origin/main...HEAD']);
    if (countRes.status !== 0) {
      demote('warn');
      issues.push('could not compare HEAD with origin/main');
    } else {
      const [behindText, aheadText] = countRes.stdout.trim().split(/\s+/);
      const behind = Number.parseInt(behindText ?? '', 10);
      const ahead = Number.parseInt(aheadText ?? '', 10);
      if (Number.isFinite(behind) && Number.isFinite(ahead)) {
        if (behind > 0) {
          demote('fail');
          issues.push(`behind origin/main by ${behind} commit(s)`);
        } else if (ahead > 0) {
          notes.push(`ahead of origin/main by ${ahead} commit(s)`);
        } else {
          notes.push('up to date with origin/main');
        }
      } else {
        demote('warn');
        issues.push('could not parse ahead/behind counts');
      }
    }
  }
  if (dirtyRes.status === 0) {
    const dirtyLines = dirtyRes.stdout.trim() ? dirtyRes.stdout.trim().split('\n').length : 0;
    if (dirtyLines > 0) {
      demote('warn');
      issues.push(`${dirtyLines} uncommitted change(s)`);
    } else {
      notes.push('clean');
    }
  } else {
    demote('warn');
    issues.push('git status failed');
  }
  return { id: 'canonical', status, detail: [notes.join(', '), ...issues].filter(Boolean).join('; ') };
}

function prUrlsForTask(task: Record<string, unknown>): string[] {
  const urls = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    const found = extractPrUrl(value);
    if (found) urls.add(found);
  };
  add(task.prUrl);
  add(task.pr);
  if (Array.isArray(task.history)) {
    for (const entry of task.history) {
      if (entry && typeof entry === 'object') add((entry as { note?: unknown }).note);
    }
  }
  return [...urls];
}

function inspectMergedInReview(
  root: string,
  parsedState: Record<string, unknown> | null,
  options: DoctorOptions,
): DoctorCheck {
  const rawTasks = parsedState && typeof parsedState.tasks === 'object' && parsedState.tasks !== null && !Array.isArray(parsedState.tasks)
    ? (parsedState.tasks as Record<string, unknown>)
    : null;
  if (!rawTasks) {
    return { id: 'merged-in-review', status: 'warn', detail: 'state unavailable; cannot scan review tasks' };
  }
  const reviewTasks: Array<{ id: string; task: Record<string, unknown> }> = [];
  for (const [id, raw] of Object.entries(rawTasks)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const task = raw as Record<string, unknown>;
    if (task.status === 'in_review' || task.status === 'review') reviewTasks.push({ id, task });
  }
  if (reviewTasks.length === 0) {
    return { id: 'merged-in-review', status: 'pass', detail: 'no tasks are marked in review' };
  }
  if (!options.deep) {
    return {
      id: 'merged-in-review',
      status: 'pass',
      detail: `${reviewTasks.length} task(s) in review (${reviewTasks.map((entry) => entry.id).join(', ')}); deep PR check not run`,
    };
  }
  const problems: string[] = [];
  const warnings: string[] = [];
  let checked = 0;
  for (const { id, task } of reviewTasks) {
    const urls = prUrlsForTask(task);
    if (urls.length === 0) {
      warnings.push(`${id}: no PR link to verify`);
      continue;
    }
    if (urls.length > 1) {
      warnings.push(`${id}: multiple PR links (${urls.join(', ')})`);
      continue;
    }
    const url = urls[0];
    const result = runGh(['pr', 'view', url, '--json', 'state,mergedAt,mergeCommit,url'], {
      cwd: root,
      runner: options.ghRunner,
      ghPath: options.ghPath,
    });
    checked += 1;
    if (result.status !== 0) {
      problems.push(`${id}: could not check ${url} (${(result.stderr || result.stdout || 'gh failed').trim().slice(0, 160)})`);
      continue;
    }
    let info: { state?: unknown } | null = null;
    try {
      info = JSON.parse(result.stdout) as { state?: unknown };
    } catch {
      problems.push(`${id}: gh returned invalid JSON for ${url}`);
      continue;
    }
    const prState = typeof info?.state === 'string' ? info.state.toUpperCase() : '';
    if (prState === 'MERGED') {
      problems.push(`merged PR still marked in review: ${id} (${url})`);
    }
  }
  if (problems.length > 0) {
    return { id: 'merged-in-review', status: 'fail', detail: problems.join('; ') };
  }
  if (warnings.length > 0) {
    return { id: 'merged-in-review', status: 'warn', detail: `${warnings.join('; ')}; checked ${checked} PR(s)` };
  }
  return { id: 'merged-in-review', status: 'pass', detail: `no merged PRs are still marked in review (${checked} PR(s) checked)` };
}

/** Build the read-only doctor report. Never writes to disk. */
export function runDoctor(options: DoctorOptions): DoctorReport {
  const nowMs = (options.now ?? Date.now)();
  const statePath = path.join(options.root, ...STATE_FILE_REL.split('/'));
  let parsedState: Record<string, unknown> | null = null;
  let stateCheck: DoctorCheck;
  let schemaCheck: DoctorCheck;
  let stateSummary: { version: number; tasks: number } | undefined;
  if (!existsSync(statePath)) {
    stateCheck = { id: 'state', status: 'fail', detail: `missing ${STATE_FILE_REL}; restore with bun run board:restore or reconcile with bun run board:reconcile` };
    schemaCheck = { id: 'schema', status: 'fail', detail: 'no state file to check' };
  } else {
    try {
      const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('state is not a JSON object');
      parsedState = parsed as Record<string, unknown>;
      const tasks = parsedState.tasks;
      const taskCount = tasks && typeof tasks === 'object' && !Array.isArray(tasks) ? Object.keys(tasks as Record<string, unknown>).length : 0;
      const version = typeof parsedState.version === 'number' ? parsedState.version : 0;
      stateCheck = { id: 'state', status: 'pass', detail: `present at ${STATE_FILE_REL} (${taskCount} tasks, version ${version})` };
      if (parsedState.version !== 2 && parsedState.version !== 3) {
        schemaCheck = { id: 'schema', status: 'fail', detail: `unsupported version ${String(parsedState.version)} (expected 2 or 3)` };
      } else if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) {
        schemaCheck = { id: 'schema', status: 'fail', detail: 'the tasks field is missing or not an object' };
      } else {
        schemaCheck = { id: 'schema', status: 'pass', detail: `version ${parsedState.version}, tasks object valid` };
      }
      if (version > 0) stateSummary = { version, tasks: taskCount };
    } catch (error) {
      stateCheck = { id: 'state', status: 'fail', detail: `unreadable state: ${error instanceof Error ? error.message : String(error)}` };
      schemaCheck = { id: 'schema', status: 'fail', detail: 'state JSON is invalid' };
    }
  }
  const checks: DoctorCheck[] = [
    stateCheck,
    schemaCheck,
    inspectLocks(options.root, nowMs, options),
    inspectSnapshot(options.root, nowMs, options),
    inspectCanonical(options.root, options),
    inspectMergedInReview(options.root, parsedState, options),
  ];
  return {
    ok: checks.every((check) => check.status !== 'fail'),
    checks,
    ...(stateSummary ? { state: stateSummary } : {}),
  };
}

export interface DoctorCliArgs {
  help: boolean;
  deep: boolean;
  json: boolean;
}

export function parseDoctorArgs(argv: string[]): DoctorCliArgs {
  let help = false;
  let deep = false;
  let json = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--deep') deep = true;
    else if (arg === '--json') json = true;
    else throw new Error(`Unknown option: ${arg}. Use bun run board:doctor [--deep] [--json].`);
  }
  return { help, deep, json };
}

const DOCTOR_HELP = `Read-only board state doctor (FND-045)

Usage:
  bun run board:doctor [--deep] [--json] [--help]

Reports state, schema, stale locks, snapshot age, canonical freshness and,
with --deep, merged PRs whose cards are still marked in review. Writes nothing.`;

export function runDoctorCli(
  argv: string[] = process.argv.slice(2),
  options: Omit<DoctorOptions, 'deep'> & { quiet?: boolean } = { root: BOARD_ROOT },
): number {
  let args: DoctorCliArgs;
  try {
    args = parseDoctorArgs(argv);
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (args.help) {
    if (!options.quiet) console.log(DOCTOR_HELP);
    return 0;
  }
  const root = path.resolve(options.root ?? ((process.env.TYCOON_BOARD_ROOT ?? '').trim() || BOARD_ROOT));
  const report = runDoctor({ ...options, root, deep: args.deep });
  if (!options.quiet) {
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log('Board doctor');
      for (const check of report.checks) {
        console.log(`  ${check.status.toUpperCase().padEnd(4)} ${check.id}: ${check.detail}`);
      }
      const counts = { pass: 0, warn: 0, fail: 0 };
      for (const check of report.checks) counts[check.status] += 1;
      console.log(`Result: ${report.ok ? 'OK' : 'FAILED'} (${counts.pass} pass, ${counts.warn} warn, ${counts.fail} fail)`);
    }
  }
  return report.ok ? 0 : 1;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  process.exit(runDoctorCli(process.argv.slice(2), { root: BOARD_ROOT }));
}
