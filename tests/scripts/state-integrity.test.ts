import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAST_STEPS, STEPS } from '../../scripts/check';
import { run, loadCards, loadState, makeCtx } from '../../packages/board/board';
import { startBoardBroker, type BoardBroker } from '../../packages/board/board-server';
import { forwardCliToBroker } from '../../packages/board/client';
import { defaultRunner, type CommandRunner, type RunnerResult } from '../../packages/board/gh';
import { SNAPSHOT_BRANCH } from '../../packages/board/policy';
import {
  StateSnapshotScheduler,
  isSnapshotEnabled,
  loadSnapshotStatus,
  pushStateSnapshot,
  saveSnapshotStatus,
  snapshotState,
  snapshotStatusPath,
} from '../../packages/board/snapshot';
import { restoreState, runRestoreCli, activeBoardHolders } from '../../packages/board/state-restore';
import { runDoctor, runDoctorCli } from '../../packages/board/state-doctor';
import { buildReconcilePlan, runReconcile, runReconcileCli } from '../../packages/board/state-reconcile';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const T0 = Date.parse('2026-12-20T09:00:00.000Z');
const temps: string[] = [];
const brokers: BoardBroker[] = [];

afterEach(() => {
  for (const broker of brokers.splice(0)) {
    try {
      broker.stop();
    } catch {
      // ignore
    }
  }
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = 'tycoon3d-state-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function stateFilePath(root: string): string {
  return path.join(root, '.agents', 'board', 'state.json');
}

function writeStateFile(root: string, state: unknown): void {
  mkdirSync(path.join(root, '.agents', 'board'), { recursive: true });
  const text = typeof state === 'string' ? state : JSON.stringify(state, null, 2);
  writeFileSync(stateFilePath(root), text, 'utf8');
}

function readStateFile(root: string): any {
  return JSON.parse(readFileSync(stateFilePath(root), 'utf8'));
}

function cardText(id: string, writePath = 'src/sim/stateGate.ts'): string {
  return [
    '---',
    `id: ${id}`,
    `title: Test card ${id}`,
    'stage: 1',
    'lane: foundation',
    'size: S',
    'planned: false',
    'deps: []',
    'write_paths:',
    `  - ${writePath}`,
    'acceptance:',
    '  - test only',
    '---',
    '',
    '## Summary',
    '',
    `Summary for ${id}.`,
    '',
    '## Context / Why',
    '',
    'This is enough real context text for the state integrity test fixture and it does not repeat the title.',
    '',
    '## Test command',
    '',
    '`bun test tests/scripts/state-integrity.test.ts`',
    '',
  ].join('\n');
}

function miniBoardWithState(ids: string[] = ['FND-090']): string {
  const dir = tempDir();
  const backlog = path.join(dir, 'docs', 'backlog');
  mkdirSync(backlog, { recursive: true });
  const tasks: Record<string, any> = {};
  for (const id of ids) {
    writeFileSync(path.join(backlog, `${id}.md`), cardText(id), 'utf8');
    tasks[id] = { status: 'ready', claim: null, history: [] };
  }
  writeStateFile(dir, { version: 2, updatedAt: new Date(T0).toISOString(), tasks, notes: [] });
  return dir;
}

function readyTask(): any {
  return { status: 'ready', claim: null, history: [] };
}

function acceptedTask(prUrl?: string): any {
  return {
    status: 'accepted',
    claim: null,
    acceptedAt: new Date(T0).toISOString(),
    acceptedBy: 'agent-a1',
    ...(prUrl ? { prUrl } : {}),
    history: [{ at: new Date(T0).toISOString(), event: 'accepted', agent: 'agent-a1', note: 'done' }],
  };
}

function quiet<T>(fn: () => T): T {
  const log = console.log;
  const error = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
    console.error = error;
  }
}

function capture(fn: () => unknown): string {
  const log = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  };
  try {
    fn();
  } finally {
    console.log = log;
  }
  return lines.join('\n');
}

function gitRun(cwd: string, args: string[]): RunnerResult {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function makeGitRepo(): { root: string; remote: string } {
  const base = tempDir('tycoon3d-state-git-');
  const root = path.join(base, 'repo');
  const remote = path.join(base, 'remote.git');
  mkdirSync(root);
  mkdirSync(remote);
  const bare = gitRun(remote, ['init', '--bare']);
  if (bare.status !== 0) throw new Error(`git init --bare failed: ${bare.stderr}`);
  const init = gitRun(root, ['init', '-b', 'main']);
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  gitRun(root, ['config', 'user.name', 'Test']);
  gitRun(root, ['config', 'user.email', 'test@example.com']);
  const added = gitRun(root, ['remote', 'add', 'origin', remote]);
  if (added.status !== 0) throw new Error(`git remote add failed: ${added.stderr}`);
  return { root, remote };
}

function gitPassRunner(): CommandRunner {
  return (command, args) => {
    if (command !== 'git') return { status: 127, stdout: '', stderr: 'not git' };
    const key = args.join(' ');
    if (key === 'rev-parse --is-inside-work-tree') return { status: 0, stdout: 'true\n', stderr: '' };
    if (key === 'rev-parse --abbrev-ref HEAD') return { status: 0, stdout: 'main\n', stderr: '' };
    if (key === 'rev-parse HEAD') return { status: 0, stdout: '64faabb31d63550524e4b75022201c0fe25ed391\n', stderr: '' };
    if (key === 'rev-parse --verify origin/main') return { status: 0, stdout: '64faabb31d63550524e4b75022201c0fe25ed391\n', stderr: '' };
    if (key === 'rev-list --left-right --count origin/main...HEAD') return { status: 0, stdout: '0\t0\n', stderr: '' };
    if (key === 'status --porcelain') return { status: 0, stdout: '', stderr: '' };
    return { status: 1, stdout: '', stderr: `unexpected git ${key}` };
  };
}

const PR_187 = 'https://github.com/CrimsonOnGit/Tycoon3D/pull/187';
const PR_188 = 'https://github.com/CrimsonOnGit/Tycoon3D/pull/188';
const MERGE_COMMIT = '64faabb31d63550524e4b75022201c0fe25ed391';
const HEAD_SHA = 'faf2503ab8c1d9d2f0e1c93597016e5a0eb162f5';

function mergedPrJson(url: string): string {
  return JSON.stringify({
    state: 'MERGED',
    mergedAt: '2026-12-20T08:57:12Z',
    mergeCommit: { oid: MERGE_COMMIT },
    headRefOid: HEAD_SHA,
    headRefName: 'card/FND-044-taskmaster-a1',
    baseRefName: 'main',
    url,
  });
}

describe('FND-045 missing state and cards-only verify', () => {
  test('a state-requiring command with no state fails with restore/reconcile guidance and writes nothing', () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, 'docs', 'backlog'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'backlog', 'FND-090.md'), cardText('FND-090'), 'utf8');
    expect(() => quiet(() => run(dir, ['status']))).toThrow(/Board state is missing.*board:restore.*board:reconcile/s);
    expect(existsSync(path.join(dir, '.agents'))).toBe(false);
    const ctx = makeCtx(dir);
    expect(() => loadState(ctx)).toThrow(/board:restore.*board:reconcile/s);
    expect(existsSync(path.join(dir, '.agents'))).toBe(false);
  });

  test('verify --cards-only, roster and help work without state and create no state file', () => {
    const dir = tempDir();
    cpSync(path.join(ROOT, 'docs', 'backlog'), path.join(dir, 'docs', 'backlog'), { recursive: true });
    const jsonOut = capture(() => {
      expect(run(dir, ['verify', '--cards-only', '--json'])).toBe(0);
    });
    const parsed = JSON.parse(jsonOut);
    expect(parsed.ok).toBe(true);
    expect(parsed.cardsOnly).toBe(true);
    expect(parsed.total).toBeGreaterThan(300);
    expect(existsSync(stateFilePath(dir))).toBe(false);
    expect(existsSync(path.join(dir, '.agents'))).toBe(false);

    const rosterOut = capture(() => {
      expect(run(dir, ['roster', '--json'])).toBe(0);
    });
    expect(rosterOut).toContain('taskmaster-a1');
    const helpOut = capture(() => {
      expect(run(dir, ['help'])).toBe(0);
    });
    expect(helpOut).toContain('Usage:');
    expect(existsSync(path.join(dir, '.agents'))).toBe(false);

    // A fresh checkout running the real CLI in cards-only mode passes and creates no state.
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'packages', 'board', 'board.ts'), 'verify', '--cards-only', '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, TYCOON_BOARD_ROOT: dir, TYCOON_BOARD_INTERNAL: '1' },
    });
    expect(cli.status).toBe(0);
    expect(JSON.parse(cli.stdout).ok).toBe(true);
    expect(existsSync(stateFilePath(dir))).toBe(false);
  });

  test('scripts/check.ts runs verify --cards-only in both full and fast steps', () => {
    expect(STEPS.find((step) => step.name === 'board verify')?.cmd).toEqual(['bun', 'packages/board/board.ts', 'verify', '--cards-only']);
    expect(FAST_STEPS.find((step) => step.name === 'board verify')?.cmd).toEqual(['bun', 'packages/board/board.ts', 'verify', '--cards-only']);
  });

  test('cards-only verify fails with errors for an invalid card pool without touching state', () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, 'docs', 'backlog'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'backlog', 'BAD-001.md'), cardText('FND-090'), 'utf8');
    const out = capture(() => {
      expect(run(dir, ['verify', '--cards-only', '--json'])).toBe(1);
    });
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(false);
    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(existsSync(path.join(dir, '.agents'))).toBe(false);
  });
});

describe('FND-045 state snapshots', () => {
  test('pushStateSnapshot round-trips to the orphan board-state branch and only that ref', () => {
    const { root, remote } = makeGitRepo();
    const state = { version: 2, updatedAt: new Date(T0).toISOString(), tasks: { 'FND-090': readyTask() }, notes: [] };
    writeStateFile(root, state);
    const first = pushStateSnapshot({ root, now: () => T0 });
    expect(first.ok).toBe(true);
    expect(first.commit).toMatch(/^[0-9a-f]{40}$/);
    const refs = gitRun(remote, ['for-each-ref', '--format=%(refname)']);
    expect(refs.stdout.trim().split('\n')).toEqual([`refs/heads/${SNAPSHOT_BRANCH}`]);
    const parent = gitRun(root, ['rev-list', '--parents', '-n', '1', first.commit!]);
    expect(parent.stdout.trim()).toBe(first.commit);
    const tree = gitRun(root, ['ls-tree', '-r', '--name-only', first.commit!]);
    expect(tree.stdout.trim()).toBe('state.json');
    expect(gitRun(root, ['fetch', '--quiet', 'origin', `refs/heads/${SNAPSHOT_BRANCH}`]).status).toBe(0);
    expect(JSON.parse(gitRun(root, ['show', 'FETCH_HEAD:state.json']).stdout)).toEqual(state);

    const nextState = { ...state, notes: [{ at: new Date(T0).toISOString(), agent: 'taskmaster-a1', note: 'second' }] };
    writeStateFile(root, nextState);
    const second = pushStateSnapshot({ root, now: () => T0 + 1000 });
    expect(second.ok).toBe(true);
    expect(second.commit).not.toBe(first.commit);
    const refsAfter = gitRun(remote, ['for-each-ref', '--format=%(refname)']);
    expect(refsAfter.stdout.trim().split('\n')).toEqual([`refs/heads/${SNAPSHOT_BRANCH}`]);
    const remoteSha = gitRun(remote, ['rev-parse', `refs/heads/${SNAPSHOT_BRANCH}`]).stdout.trim();
    expect(remoteSha).toBe(second.commit);
    expect(gitRun(root, ['fetch', '--quiet', 'origin', `refs/heads/${SNAPSHOT_BRANCH}`]).status).toBe(0);
    expect(JSON.parse(gitRun(root, ['show', 'FETCH_HEAD:state.json']).stdout)).toEqual(nextState);
  });

  test('snapshotState writes snapshot.json status and records failures without throwing', () => {
    const { root } = makeGitRepo();
    writeStateFile(root, { version: 2, updatedAt: new Date(T0).toISOString(), tasks: {}, notes: [] });
    const good = snapshotState({ root, now: () => T0 });
    expect(good.ok).toBe(true);
    expect(good.failures).toBe(0);
    expect(good.nextAttemptAt).toBeNull();
    const status = loadSnapshotStatus(root);
    expect(status).toMatchObject({
      version: 1,
      branch: SNAPSHOT_BRANCH,
      ok: true,
      failures: 0,
      lastCommit: good.commit,
      lastAttemptAt: new Date(T0).toISOString(),
      lastSuccessAt: new Date(T0).toISOString(),
    });
    expect(existsSync(snapshotStatusPath(root))).toBe(true);

    const broken = tempDir();
    writeStateFile(broken, { version: 2, updatedAt: new Date(T0).toISOString(), tasks: {}, notes: [] });
    const failed = snapshotState({ root: broken, now: () => T0, backoffBaseMs: 1000 });
    expect(failed.ok).toBe(false);
    expect(failed.failures).toBe(1);
    expect(failed.nextAttemptAt).toBe(new Date(T0 + 1000).toISOString());
    const failedStatus = loadSnapshotStatus(broken);
    expect(failedStatus?.ok).toBe(false);
    expect(failedStatus?.failures).toBe(1);
    expect(failedStatus?.error).toBeTruthy();

    const missing = tempDir();
    expect(snapshotState({ root: missing }).ok).toBe(false);
  });

  test('scheduler debounces bursts and coalesces to one snapshot', async () => {
    const { root } = makeGitRepo();
    writeStateFile(root, { version: 2, updatedAt: new Date(T0).toISOString(), tasks: {}, notes: [] });
    let pushes = 0;
    const counting: CommandRunner = (command, args, options) => {
      if (command === 'git' && args[0] === 'push') pushes += 1;
      return defaultRunner(command, args, options);
    };
    const scheduler = new StateSnapshotScheduler({ root, debounceMs: 30, gitRunner: counting, now: () => T0 });
    scheduler.schedule();
    scheduler.schedule();
    scheduler.schedule();
    expect(pushes).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(pushes).toBe(1);
    expect(loadSnapshotStatus(root)?.ok).toBe(true);
    scheduler.stop();
  });

  test('scheduler backs off after failures with a cap and resets after success', () => {
    const { root } = makeGitRepo();
    writeStateFile(root, { version: 2, updatedAt: new Date(T0).toISOString(), tasks: {}, notes: [] });
    let clock = T0;
    let fail = true;
    let attempts = 0;
    const fakeGit: CommandRunner = (command, args) => {
      if (command !== 'git') return { status: 127, stdout: '', stderr: 'not git' };
      if (args[0] === 'hash-object') {
        attempts += 1;
        if (fail) return { status: 1, stdout: '', stderr: 'simulated failure' };
        return { status: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
      }
      if (args[0] === 'read-tree' || args[0] === 'update-index') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'write-tree') return { status: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' };
      if (args[0] === 'commit-tree') return { status: 0, stdout: `${'c'.repeat(40)}\n`, stderr: '' };
      if (args[0] === 'push') return { status: 0, stdout: '', stderr: '' };
      return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
    };
    const scheduler = new StateSnapshotScheduler({
      root,
      debounceMs: 999_999,
      backoffBaseMs: 1000,
      backoffMaxMs: 4000,
      gitRunner: fakeGit,
      now: () => clock,
    });
    const first = scheduler.flush();
    expect(first?.ok).toBe(false);
    expect(first?.failures).toBe(1);
    expect(attempts).toBe(1);
    expect(first?.nextAttemptAt).toBe(new Date(T0 + 1000).toISOString());
    expect(scheduler.flush()).toBeNull();
    expect(attempts).toBe(1);
    clock = T0 + 1000;
    const second = scheduler.flush();
    expect(second?.ok).toBe(false);
    expect(second?.failures).toBe(2);
    expect(attempts).toBe(2);
    expect(second?.nextAttemptAt).toBe(new Date(T0 + 3000).toISOString());
    clock = T0 + 3000;
    const third = scheduler.flush();
    expect(third?.failures).toBe(3);
    expect(attempts).toBe(3);
    expect(third?.nextAttemptAt).toBe(new Date(T0 + 7000).toISOString());
    clock = T0 + 7000;
    fail = false;
    const fourth = scheduler.flush();
    expect(fourth?.ok).toBe(true);
    expect(fourth?.failures).toBe(0);
    expect(fourth?.nextAttemptAt).toBeNull();
    expect(loadSnapshotStatus(root)?.failures).toBe(0);
    scheduler.stop();
  });

  test('broker schedules a snapshot after state mutations and honors TYCOON_BOARD_SNAPSHOT=off', async () => {
    expect(isSnapshotEnabled({ TYCOON_BOARD_SNAPSHOT: 'off' })).toBe(false);
    expect(isSnapshotEnabled({})).toBe(true);
    const { root } = makeGitRepo();
    mkdirSync(path.join(root, 'docs', 'backlog'), { recursive: true });
    writeFileSync(path.join(root, 'docs', 'backlog', 'FND-090.md'), cardText('FND-090'), 'utf8');
    writeStateFile(root, { version: 2, updatedAt: new Date(T0).toISOString(), tasks: { 'FND-090': readyTask() }, notes: [] });
    let pushes = 0;
    const counting: CommandRunner = (command, args, options) => {
      if (command === 'git' && args[0] === 'push') pushes += 1;
      return defaultRunner(command, args, options);
    };
    const prevInternal = process.env.TYCOON_BOARD_INTERNAL;
    delete process.env.TYCOON_BOARD_INTERNAL;
    const broker = startBoardBroker({
      root,
      port: 0,
      pagePort: 0,
      hostname: '127.0.0.1',
      githubSync: false,
      openPrsSync: false,
      cpuSampleIntervalMs: 0,
      writeClientFile: true,
      snapshot: true,
      snapshotDebounceMs: 25,
      snapshotGitRunner: counting,
    });
    brokers.push(broker);
    try {
      const status = await forwardCliToBroker(root, ['status', '--json']);
      expect(status?.code).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 70));
      expect(pushes).toBe(0);
      const open = await forwardCliToBroker(root, ['open', '--agent', 'agent-a1']);
      expect(open?.code).toBe(0);
      let waited = 0;
      while (pushes === 0 && waited < 2000) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        waited += 25;
      }
      expect(pushes).toBeGreaterThanOrEqual(1);
      expect(loadSnapshotStatus(root)?.ok).toBe(true);
    } finally {
      broker.stop();
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }

    const offRoot = miniBoardWithState();
    const prevEnv = process.env.TYCOON_BOARD_SNAPSHOT;
    process.env.TYCOON_BOARD_SNAPSHOT = 'off';
    try {
      const offBroker = startBoardBroker({
        root: offRoot,
        port: 0,
        pagePort: 0,
        hostname: '127.0.0.1',
        githubSync: false,
        openPrsSync: false,
        cpuSampleIntervalMs: 0,
        writeClientFile: true,
      });
      brokers.push(offBroker);
      expect(offBroker.snapshotScheduler).toBeNull();
      delete process.env.TYCOON_BOARD_INTERNAL;
      const opened = await forwardCliToBroker(offRoot, ['open', '--agent', 'agent-a1']);
      expect(opened?.code).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(existsSync(snapshotStatusPath(offRoot))).toBe(false);
    } finally {
      if (prevEnv === undefined) delete process.env.TYCOON_BOARD_SNAPSHOT;
      else process.env.TYCOON_BOARD_SNAPSHOT = prevEnv;
      if (prevInternal === undefined) delete process.env.TYCOON_BOARD_INTERNAL;
      else process.env.TYCOON_BOARD_INTERNAL = prevInternal;
    }
  });
});

describe('FND-045 state restore', () => {
  test('restores atomically from a snapshot or backup file and validates input', () => {
    const { root } = makeGitRepo();
    const state = { version: 2, updatedAt: new Date(T0).toISOString(), tasks: { 'FND-090': readyTask() }, notes: [] };
    writeStateFile(root, state);
    const snap = snapshotState({ root, now: () => T0 });
    expect(snap.ok).toBe(true);
    rmSync(stateFilePath(root), { force: true });
    const restored = restoreState({ root, now: () => T0 + 1000 });
    expect(restored.ok).toBe(true);
    expect(restored.version).toBe(2);
    expect(restored.tasks).toBe(1);
    expect(readStateFile(root)).toEqual(state);

    const backup = path.join(root, 'backup.json');
    const alternate = { ...state, notes: [{ at: new Date(T0).toISOString(), agent: 'taskmaster-a1', note: 'backup copy' }] };
    writeFileSync(backup, JSON.stringify(alternate, null, 2), 'utf8');
    expect(restoreState({ root, file: backup }).ok).toBe(true);
    expect(readStateFile(root)).toEqual(alternate);
    const bad = path.join(root, 'bad.json');
    writeFileSync(bad, '{"version":9,"tasks":{}}', 'utf8');
    expect(() => restoreState({ root, file: bad })).toThrow(/version/i);
    expect(readStateFile(root)).toEqual(alternate);

    rmSync(stateFilePath(root), { force: true });
    expect(capture(() => expect(runRestoreCli([], { root, now: () => T0 + 2000 })).toBe(0))).toContain('Restored board state');
    expect(readStateFile(root)).toEqual(state);
  });

  test('restore refuses while a broker or live board command is present', () => {
    const dir = miniBoardWithState();
    const backup = path.join(dir, 'backup.json');
    writeFileSync(backup, JSON.stringify({ version: 2, updatedAt: new Date(T0).toISOString(), tasks: { 'FND-090': readyTask() }, notes: [] }), 'utf8');
    writeFileSync(path.join(dir, '.agents', 'board', 'client.json'), JSON.stringify({ pid: process.pid, url: 'http://127.0.0.1:5181' }), 'utf8');
    expect(activeBoardHolders(dir, T0).join(' ')).toMatch(/broker is running/);
    expect(() => restoreState({ root: dir, file: backup })).toThrow(/Refusing to restore state.*broker/i);
    expect(runRestoreCli(['--file', backup], { root: dir, quiet: true })).toBe(1);
    rmSync(path.join(dir, '.agents', 'board', 'client.json'), { force: true });
    writeFileSync(path.join(dir, '.agents', 'board', 'board.lock'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), 'utf8');
    expect(() => restoreState({ root: dir, file: backup })).toThrow(/Refusing to restore state.*live board command/i);
    expect(existsSync(stateFilePath(dir))).toBe(true);
  });
});

describe('FND-045 state doctor', () => {
  test('reports state, schema, stale locks, snapshot age and canonical freshness', () => {
    const dir = miniBoardWithState();
    saveSnapshotStatus(dir, {
      version: 1,
      branch: SNAPSHOT_BRANCH,
      ok: true,
      pending: false,
      failures: 0,
      lastAttemptAt: new Date(T0 - 30_000).toISOString(),
      lastSuccessAt: new Date(T0 - 60_000).toISOString(),
      lastCommit: MERGE_COMMIT,
      nextAttemptAt: null,
      error: null,
    });
    const lockFile = path.join(dir, '.agents', 'board', 'board.lock');
    writeFileSync(lockFile, JSON.stringify({ pid: 2_147_483_646, at: new Date(T0 - 120_000).toISOString() }), 'utf8');
    const report = runDoctor({ root: dir, now: () => T0, gitRunner: gitPassRunner() });
    const byId = Object.fromEntries(report.checks.map((check) => [check.id, check]));
    expect(report.checks.map((check) => check.id)).toEqual(['state', 'schema', 'locks', 'snapshot', 'canonical', 'merged-in-review']);
    expect(byId.state.status).toBe('pass');
    expect(byId.schema.status).toBe('pass');
    expect(byId.locks.status).toBe('fail');
    expect(byId.locks.detail).toMatch(/stale lock/);
    expect(byId.snapshot.status).toBe('pass');
    expect(byId.snapshot.detail).toMatch(/age/);
    expect(byId.canonical.status).toBe('pass');
    expect(report.ok).toBe(false);

    rmSync(lockFile);
    const clean = runDoctor({ root: dir, now: () => T0, gitRunner: gitPassRunner() });
    expect(clean.ok).toBe(true);
    expect(capture(() => expect(runDoctorCli(['--json'], { root: dir, now: () => T0, gitRunner: gitPassRunner() })).toBe(0))).toContain('"ok": true');
  });

  test('deep doctor reports a merged PR still marked in review', () => {
    const dir = tempDir();
    writeStateFile(dir, {
      version: 2,
      updatedAt: new Date(T0).toISOString(),
      tasks: { 'FND-090': acceptedTask(), 'FND-091': { ...readyTask(), status: 'in_review', prUrl: PR_187 } },
      notes: [],
    });
    let ghCalls = 0;
    const ghMerged: CommandRunner = (command, args) => {
      ghCalls += 1;
      expect(command).toBe('gh');
      expect(args.slice(0, 2)).toEqual(['pr', 'view']);
      return { status: 0, stdout: mergedPrJson(args[2]), stderr: '' };
    };
    const shallow = runDoctor({ root: dir, now: () => T0, gitRunner: gitPassRunner() });
    const shallowCheck = shallow.checks.find((check) => check.id === 'merged-in-review');
    expect(shallowCheck?.detail).toMatch(/deep PR check not run/);
    expect(ghCalls).toBe(0);
    const deep = runDoctor({ root: dir, deep: true, now: () => T0, gitRunner: gitPassRunner(), ghRunner: ghMerged, ghPath: 'gh' });
    const deepCheck = deep.checks.find((check) => check.id === 'merged-in-review');
    expect(deepCheck?.status).toBe('fail');
    expect(deepCheck?.detail).toMatch(/merged PR still marked in review: FND-091/);
    expect(ghCalls).toBe(1);
    expect(deep.ok).toBe(false);
    const ghOpen: CommandRunner = () => ({ status: 0, stdout: JSON.stringify({ state: 'OPEN' }), stderr: '' });
    const openReport = runDoctor({ root: dir, deep: true, now: () => T0, gitRunner: gitPassRunner(), ghRunner: ghOpen, ghPath: 'gh' });
    expect(openReport.checks.find((check) => check.id === 'merged-in-review')?.status).toBe('pass');
  });
});

describe('FND-045 state reconcile', () => {
  test('dry-run reports the diff and treats existing accepted tasks as legacy accepted without writes', () => {
    const dir = tempDir();
    const state = {
      version: 2,
      updatedAt: new Date(T0).toISOString(),
      notes: [],
      allHands: { active: false, by: 'advisor', since: new Date(T0).toISOString() },
      tasks: { 'FND-090': acceptedTask(), 'FND-091': readyTask() },
    };
    writeStateFile(dir, state);
    const before = readFileSync(stateFilePath(dir), 'utf8');
    const result = runReconcile({ root: dir, now: () => T0 });
    expect(result.applied).toBe(false);
    expect(result.plan.versionFrom).toBe(2);
    expect(result.plan.versionTo).toBe(3);
    expect(result.plan.acceptedLegacy).toEqual(['FND-090']);
    expect(result.plan.removedAllHands).toBe(true);
    expect(result.plan.nextState.version).toBe(3);
    expect(result.plan.nextState.allHands).toBeUndefined();
    expect(result.plan.nextState.tasks['FND-090'].legacyAccepted).toBe(true);
    expect(result.plan.nextState.tasks['FND-091'].legacyAccepted).toBeUndefined();
    expect(readFileSync(stateFilePath(dir), 'utf8')).toBe(before);
    const out = capture(() => expect(runReconcileCli([], { root: dir, now: () => T0 })).toBe(0));
    expect(out).toContain('Reconcile report');
    expect(out).toContain('legacyAccepted');
    expect(out).toContain('Dry run: no files were written');
    expect(readFileSync(stateFilePath(dir), 'utf8')).toBe(before);
  });

  test('--from-github adds merge metadata only for unambiguous merged PRs and reports conflicts', () => {
    const dir = tempDir();
    writeStateFile(dir, {
      version: 2,
      updatedAt: new Date(T0).toISOString(),
      notes: [],
      tasks: {
        'FND-090': acceptedTask(PR_187),
        'FND-091': acceptedTask(PR_188),
        'FND-092': acceptedTask('not-a-pr-url'),
        'FND-093': acceptedTask(),
      },
    });
    const before = readFileSync(stateFilePath(dir), 'utf8');
    let calls = 0;
    const ghRunner: CommandRunner = (command, args) => {
      calls += 1;
      expect(command).toBe('gh');
      expect(args.slice(0, 2)).toEqual(['pr', 'view']);
      const url = args[2];
      if (url === PR_187) return { status: 0, stdout: mergedPrJson(url), stderr: '' };
      if (url === PR_188) return { status: 0, stdout: JSON.stringify({ state: 'OPEN' }), stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected PR' };
    };
    const plan = buildReconcilePlan({ root: dir, fromGitHub: true, ghRunner, ghPath: 'gh', now: () => T0 });
    expect(calls).toBe(2);
    expect(plan.ok).toBe(false);
    expect(plan.mergedMetadata['FND-090']).toMatchObject({
      prUrl: PR_187,
      mergedAt: '2026-12-20T08:57:12Z',
      mergeCommit: MERGE_COMMIT,
      headSha: HEAD_SHA,
      headBranch: 'card/FND-044-taskmaster-a1',
    });
    expect(plan.nextState.tasks['FND-090']).toMatchObject({
      status: 'accepted',
      legacyAccepted: true,
      mergedAt: '2026-12-20T08:57:12Z',
      mergeCommit: MERGE_COMMIT,
      headSha: HEAD_SHA,
    });
    expect(plan.conflicts.map((conflict) => conflict.taskId).sort()).toEqual(['FND-091', 'FND-092']);
    expect(plan.conflicts.find((conflict) => conflict.taskId === 'FND-091')?.reason).toMatch(/not MERGED/);
    expect(plan.nextState.tasks['FND-091'].mergedAt).toBeUndefined();
    expect(plan.nextState.tasks['FND-093'].legacyAccepted).toBe(true);
    expect(plan.nextState.tasks['FND-093'].mergedAt).toBeUndefined();
    const backupRel = '.agents/board/backups/pre.json';
    expect(() =>
      runReconcile({ root: dir, fromGitHub: true, apply: true, backup: backupRel, ghRunner, ghPath: 'gh', now: () => T0 }),
    ).toThrow(/conflict/i);
    expect(readFileSync(stateFilePath(dir), 'utf8')).toBe(before);
    expect(existsSync(path.join(dir, ...backupRel.split('/')))).toBe(false);
  });

  test('duplicate PR links never guess and apply requires a stopped broker and a backup path', () => {
    const dir = tempDir();
    writeStateFile(dir, {
      version: 2,
      updatedAt: new Date(T0).toISOString(),
      notes: [],
      tasks: { 'FND-090': acceptedTask(PR_188), 'FND-091': acceptedTask(PR_188) },
    });
    let calls = 0;
    const ghRunner: CommandRunner = () => {
      calls += 1;
      return { status: 0, stdout: mergedPrJson(PR_188), stderr: '' };
    };
    const plan = buildReconcilePlan({ root: dir, fromGitHub: true, ghRunner, ghPath: 'gh', now: () => T0 });
    expect(calls).toBe(0);
    expect(plan.conflicts.map((conflict) => conflict.taskId)).toEqual(['FND-090', 'FND-091']);
    expect(plan.conflicts[0]?.reason).toMatch(/multiple tasks/);
    expect(Object.keys(plan.mergedMetadata)).toEqual([]);

    const cleanDir = tempDir();
    writeStateFile(cleanDir, {
      version: 2,
      updatedAt: new Date(T0).toISOString(),
      notes: [],
      tasks: { 'FND-090': acceptedTask(PR_187), 'FND-091': acceptedTask() },
    });
    const original = readFileSync(stateFilePath(cleanDir), 'utf8');
    expect(() =>
      runReconcile({ root: cleanDir, fromGitHub: true, apply: true, ghRunner, ghPath: 'gh', now: () => T0 }),
    ).toThrow(/--backup/);
    const backupRel = '.agents/board/backups/state-pre.json';
    const applied = runReconcile({
      root: cleanDir,
      fromGitHub: true,
      apply: true,
      backup: backupRel,
      ghRunner,
      ghPath: 'gh',
      now: () => T0,
    });
    expect(applied.applied).toBe(true);
    expect(applied.backupPath).toBe(path.join(cleanDir, ...backupRel.split('/')));
    expect(readFileSync(applied.backupPath!, 'utf8')).toBe(original);
    const next = readStateFile(cleanDir);
    expect(next.version).toBe(3);
    expect(next.tasks['FND-090']).toMatchObject({
      status: 'accepted',
      legacyAccepted: true,
      mergedAt: '2026-12-20T08:57:12Z',
      mergeCommit: MERGE_COMMIT,
    });
    expect(next.tasks['FND-091'].legacyAccepted).toBe(true);
    expect(next.tasks['FND-091'].mergedAt).toBeUndefined();

    const busyDir = tempDir();
    writeStateFile(busyDir, {
      version: 2,
      updatedAt: new Date(T0).toISOString(),
      notes: [],
      tasks: { 'FND-090': acceptedTask() },
    });
    const busyBefore = readFileSync(stateFilePath(busyDir), 'utf8');
    writeFileSync(path.join(busyDir, '.agents', 'board', 'client.json'), JSON.stringify({ pid: process.pid, url: 'http://127.0.0.1:5181' }), 'utf8');
    expect(() =>
      runReconcile({ root: busyDir, apply: true, backup: '.agents/board/backups/busy.json', now: () => T0 }),
    ).toThrow(/Refusing to apply reconcile.*broker/i);
    expect(readFileSync(stateFilePath(busyDir), 'utf8')).toBe(busyBefore);
    expect(existsSync(path.join(busyDir, '.agents', 'board', 'backups', 'busy.json'))).toBe(false);
  });
});

describe('FND-045 recovery scripts and ignore rules', () => {
  test('package.json defines the recovery scripts and .gitignore ignores runtime state artifacts', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['board:restore']).toContain('state-restore.ts');
    expect(pkg.scripts['board:doctor']).toContain('state-doctor.ts');
    expect(pkg.scripts['board:reconcile']).toContain('state-reconcile.ts');
    for (const name of ['board:restore', 'board:doctor', 'board:reconcile']) {
      const scriptFile = pkg.scripts[name]!.split(/\s+/)[1]!;
      expect(existsSync(path.join(ROOT, scriptFile))).toBe(true);
    }
    const ignore = readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
    for (const entry of [
      '.agents/board/state.json',
      '.agents/board/state.pre-v4.json',
      '.agents/board/backups/',
      '.agents/board/snapshot.json',
      '.agents/board/snapshot.json.tmp-*',
    ]) {
      expect(ignore).toContain(entry);
    }
  });
});
