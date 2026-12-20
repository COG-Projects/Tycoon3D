#!/usr/bin/env bun
// Single gate for Tycoon 3D (FND-002, FND-030). One check runs at a time via
// the lock; the full test step uses parallel worker processes per test file.
// Worker count defaults to available CPUs capped at 16; each PC can set
// CHECK_TEST_PARALLEL (whole number 1-64) once to override it.
// Runs: typecheck, build, board verify, tests. Any failure exits non-zero.
// `--fast` keeps the same steps but skips the slow test files in SLOW_TESTS.

import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_LOCK_PATH = path.join(ROOT, '.agents', 'board', 'check.lock');
export const CHECK_LOCK_STALE_MS = 30 * 60 * 1000;
export const CHECK_LOCK_WAIT_MS = 15 * 60 * 1000;

/** Slow test files skipped by `bun run check:fast` (from the newest full check log). */
export const SLOW_TESTS: readonly string[] = Object.freeze([
  'tests/save/RD-022.test.ts',
  'tests/fleet/FLT-013.test.ts',
  'tests/fleet/QA-003.test.ts',
  'tests/fleet/FLT-023.test.ts',
  'tests/scripts/board.test.ts',
  'tests/headless/FND-011.test.ts',
  'tests/cargo/CRG-023.test.ts',
  'tests/sim/roads/trafficSoak.test.ts',
  'tests/audio/AUD-008.test.ts',
  'tests/world/mapPicker.test.ts',
  'tests/scripts/commit-card.test.ts',
  'tests/world/starts.test.ts',
  'tests/world/generators.test.ts',
  'tests/world/features.test.ts',
  'tests/world/regression.test.ts',
]);

export type CheckMode = 'full' | 'fast';

/** Upper cap for the default full-check test workers. 16 stayed green on timing tests in repeated 16-core runs. */
export const MAX_CHECK_TEST_PARALLEL = 16;
/** Upper cap for the per-PC CHECK_TEST_PARALLEL environment override. */
export const MAX_CHECK_TEST_PARALLEL_OVERRIDE = 64;
/** Environment variable that overrides the full-check test worker count on one PC. */
export const CHECK_TEST_PARALLEL_ENV = 'CHECK_TEST_PARALLEL';

/**
 * Resolve the full-check test worker count. When CHECK_TEST_PARALLEL is unset
 * (or empty), use available CPUs capped at 16, so CI keeps its default. When
 * set, require a whole number from 1 to 64 and throw a clear error otherwise.
 */
export function resolveCheckTestParallel(
  env: Record<string, string | undefined> = process.env,
  cpuCount: number = os.availableParallelism(),
): number {
  const raw = env[CHECK_TEST_PARALLEL_ENV];
  if (raw === undefined || raw.trim() === '') {
    const cpus = Number.isFinite(cpuCount) && cpuCount > 0 ? Math.floor(cpuCount) : 1;
    return Math.max(1, Math.min(MAX_CHECK_TEST_PARALLEL, cpus));
  }
  const text = raw.trim();
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isInteger(value) || value < 1 || value > MAX_CHECK_TEST_PARALLEL_OVERRIDE) {
    throw new Error(
      `Invalid ${CHECK_TEST_PARALLEL_ENV}="${raw}". Set ${CHECK_TEST_PARALLEL_ENV} to a whole number from 1 to ${MAX_CHECK_TEST_PARALLEL_OVERRIDE}, or leave it unset.`,
    );
  }
  return value;
}

/** Worker processes for the full test step: per-PC override, or available CPU cores capped at 16. */
export const CHECK_TEST_PARALLEL = resolveCheckTestParallel();

export function buildTestCommand(mode: CheckMode = 'full'): string[] {
  if (mode === 'fast') {
    return ['bun', 'test', ...SLOW_TESTS.flatMap((file) => ['--path-ignore-patterns', file])];
  }
  return ['bun', 'test', `--parallel=${CHECK_TEST_PARALLEL}`];
}

export function parseCheckMode(argv: readonly string[]): CheckMode {
  return argv.includes('--fast') ? 'fast' : 'full';
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lockInfo(lockPath: string): { pid: number | null; text: string } {
  try {
    const raw = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: unknown; at?: unknown };
    const pid = typeof raw.pid === 'number' && Number.isInteger(raw.pid) && raw.pid > 0 ? raw.pid : null;
    const pidText = pid !== null ? `pid ${pid}` : 'unknown pid';
    const at = typeof raw.at === 'string' ? ` since ${raw.at}` : '';
    return { pid, text: `${pidText}${at}` };
  } catch {
    return { pid: null, text: 'unknown holder' };
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM means the process exists but belongs to another user.
    return code === 'EPERM';
  }
}

/** Serialize full `bun run check` runs across parallel agents. */
export function acquireCheckLock(lockPath = CHECK_LOCK_PATH): number {
  mkdirSync(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  let announced = false;
  while (true) {
    try {
      const fd = openSync(lockPath, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), cmd: 'bun run check' }));
      return fd;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      try {
        const info = lockInfo(lockPath);
        const deadHolder = info.pid !== null && !isProcessAlive(info.pid);
        if (deadHolder || Date.now() - statSync(lockPath).mtimeMs > CHECK_LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock vanished between checks. Retry.
      }
      if (!announced) {
        console.log(`Waiting for another check to finish (lock held by ${lockInfo(lockPath).text})...`);
        announced = true;
      }
      if (Date.now() - start > CHECK_LOCK_WAIT_MS) {
        throw new Error(`Another check is still running after 15 minutes (${lockPath}). Try again later.`);
      }
      sleepSync(250);
    }
  }
}

export function releaseCheckLock(lockPath: string, fd: number): void {
  try {
    closeSync(fd);
  } catch {
    // Ignore close errors.
  }
  try {
    unlinkSync(lockPath);
  } catch {
    // Ignore a missing lock.
  }
}

export interface Step {
  name: string;
  cmd: string[];
}

const STEPS: Step[] = [
  { name: 'typecheck', cmd: ['bun', 'run', 'typecheck'] },
  { name: 'build', cmd: ['bun', 'run', 'build'] },
  { name: 'board verify', cmd: ['bun', 'packages/board/board.ts', 'verify'] },
  { name: 'tests', cmd: buildTestCommand('full') },
];

export const FAST_STEPS: Step[] = [
  ...STEPS.slice(0, 3),
  { name: 'tests', cmd: buildTestCommand('fast') },
];

export function stepsForMode(mode: CheckMode): Step[] {
  return mode === 'fast' ? FAST_STEPS : STEPS;
}

function runSteps(steps: Step[]): number {
  const results: Array<{ name: string; status: number; ms: number }> = [];
  for (const step of steps) {
    const start = Date.now();
    console.log(`\n==> ${step.name}: ${step.cmd.join(' ')}`);
    const result = spawnSync(step.cmd[0], step.cmd.slice(1), { cwd: ROOT, stdio: 'inherit', shell: false });
    const status = result.status ?? 1;
    results.push({ name: step.name, status, ms: Date.now() - start });
    if (status !== 0) {
      console.error(`\n==> ${step.name} FAILED (exit ${status}). Stopped.`);
      for (const r of results) console.log(`  ${r.status === 0 ? 'PASS' : 'FAIL'} ${r.name} (${r.ms} ms)`);
      return 1;
    }
  }
  console.log('\n==> check passed');
  for (const r of results) console.log(`  PASS ${r.name} (${r.ms} ms)`);
  return 0;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  let lockFd: number | null = null;
  try {
    lockFd = acquireCheckLock();
    const mode = parseCheckMode(process.argv.slice(2));
    if (mode === 'fast') console.log(`Fast mode: skipping ${SLOW_TESTS.length} slow test file(s).`);
    const code = runSteps(stepsForMode(mode));
    process.exit(code);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Check error: ${message}`);
    process.exit(1);
  } finally {
    if (lockFd !== null) releaseCheckLock(CHECK_LOCK_PATH, lockFd);
  }
}

export { STEPS, runSteps };
