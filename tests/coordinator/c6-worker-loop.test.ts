import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CoordinatorClient } from '../../packages/coordinator/client';
import { CLAIM_LEASE_MS } from '../../packages/coordinator/contract';
import { startHardenedServer } from '../../packages/coordinator/host';
import { createApp } from '../../packages/coordinator/server';
import { WorkerWorktrees } from '../../packages/coordinator/worker';
import { WorkerLoop, WorkerLoopError, isWorktreeClean } from '../../packages/coordinator/worker-loop';
import { listWorktrees } from '../../packages/coordinator/worktrees';
import { makeEnv, seedManifest, tempDir, type Env } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');

function git(args: string[], cwd: string): string {
  const result = spawnSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', ...args],
    { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function appClient(env: Env, token: string): CoordinatorClient {
  const app = createApp(env.c);
  return new CoordinatorClient(
    { protocol: '5.0', base_url: 'http://127.0.0.1:5185', slot_token: token },
    { fetch: async (url, init) => app.fetch(new Request(url, init)) },
  );
}

function countingClient(real: CoordinatorClient) {
  const counts = { claims: 0, heartbeats: 0, slotHeartbeats: 0, releases: 0, pushes: 0, submits: 0 };
  const client = {
    counts,
    slotHeartbeat: () => {
      counts.slotHeartbeats += 1;
      return real.slotHeartbeat();
    },
    waitEvents: (cursor?: number, timeoutMs?: number, opts?: { claimable?: boolean }) => real.waitEvents(cursor, timeoutMs, opts),
    claimCard: (cardId: string) => {
      counts.claims += 1;
      return real.claimCard(cardId);
    },
    heartbeatClaim: (claimId: number) => {
      counts.heartbeats += 1;
      return real.heartbeatClaim(claimId);
    },
    releaseClaim: (claimId: number) => {
      counts.releases += 1;
      return real.releaseClaim(claimId);
    },
    pushBundle: (claimId: number, input: { bundle: Uint8Array; baseSha: string; headSha: string }) => {
      counts.pushes += 1;
      return real.pushBundle(claimId, input);
    },
    submitClaim: (claimId: number, input: { head_sha: string; title?: string; body?: string }) => {
      counts.submits += 1;
      return real.submitClaim(claimId, input);
    },
  };
  return client;
}

/** Single-flight outbox dispatcher (the real `serve` loop is async on an interval). */
function startDispatcher(env: Env): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void env.c
      .dispatchOutbox()
      .catch(() => {})
      .finally(() => {
        busy = false;
      });
  }, 5);
  return () => clearInterval(timer);
}

function newSlot(env: Env, id = 'agent-a1'): string {
  seedManifest(env.c);
  return env.c.addSlot({ id, role: 'worker', pc: 'pc1', account: 'a' }).token;
}

describe('v5 worker slot loop (C6 part 3)', () => {
  test('waits, claims a ready card, works in a fresh worktree, heartbeats, pushes, submits and cleans up', async () => {
    const env = makeEnv();
    const token = newSlot(env);
    env.c.addCard({ id: 'WL-1', scope: ['src/cards/WL-1/file.ts'], title: 'worker loop card' });
    const root = tempDir('v5-c6-loop-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = countingClient(appClient(env, token));
    const stop = startDispatcher(env);
    const seen: { path: string; branch: string; base: string } = { path: '', branch: '', base: '' };
    const loop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 500,
      heartbeatIntervalMs: 15,
      pushTimeoutMs: 5000,
      work: async ({ cardId, claim, worktree }) => {
        expect(cardId).toBe('WL-1');
        expect(claim.state).toBe('claimed');
        seen.path = worktree.path;
        seen.branch = worktree.branch;
        seen.base = worktree.base_sha;
        mkdirSync(path.join(worktree.path, 'src/cards/WL-1'), { recursive: true });
        writeFileSync(path.join(worktree.path, 'src/cards/WL-1/file.ts'), 'export const wl = 1;\n');
        git(['add', '--', 'src/cards/WL-1/file.ts'], worktree.path);
        git(['commit', '-q', '-m', 'feat(WL-1): worker loop file'], worktree.path);
        expect(isWorktreeClean(worktree.path)).toBe(true);
        // Wait long enough for at least one claim heartbeat.
        await new Promise((resolve) => setTimeout(resolve, 60));
        return { title: 'WL-1 worker loop', body: 'Body from the worker loop' };
      },
    });
    try {
      const summary = await loop.run({ maxClaims: 1 });
      expect(summary).toEqual({ claims: 1, submitted: 1 });
      stop();
      await env.c.dispatchOutbox();
      expect(seen.branch).toBe('card/WL-1-agent-a1');
      expect(seen.path).toBe(path.resolve(root, 'pc1', 'agent-a1', 'WL-1-e1-c1'));
      expect(seen.base).toMatch(/^[0-9a-f]{40}$/);
      expect(existsSync(seen.path)).toBe(false);
      expect(listWorktrees(env.repoDir).map((entry) => path.resolve(entry))).not.toContain(path.resolve(seen.path));
      expect(worktrees.tracked()).toEqual([]);
      expect(client.counts).toMatchObject({ claims: 1, pushes: 1, submits: 1, releases: 0 });
      expect(client.counts.slotHeartbeats).toBeGreaterThanOrEqual(1);
      expect(client.counts.heartbeats).toBeGreaterThanOrEqual(1);
      expect(loop.position()).toBeGreaterThan(0);

      const card = env.c.cardView('WL-1');
      expect(card.status).toBe('in_review');
      const pr = env.c.getPr('WL-1');
      expect(pr.state).toBe('open');
      expect(pr.pr_number).toBeTruthy();
      const createRow = env.c.listOutbox().find((row) => row.action === 'create_pr');
      expect(createRow?.payload.title).toBe('WL-1 worker loop');
      expect(createRow?.payload.body).toBe('Body from the worker loop');
      const branchHead = git(['rev-parse', 'refs/heads/card/WL-1-agent-a1'], env.repoDir);
      expect(pr.head_sha).toBe(branchHead);
      expect(env.c.cardView('WL-1').locks.length).toBe(1);
    } finally {
      stop();
      env.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('releases the claim and removes the worktree when the work step throws', async () => {
    const env = makeEnv();
    const token = newSlot(env);
    env.c.addCard({ id: 'WL-2', scope: ['src/cards/WL-2/file.ts'] });
    const root = tempDir('v5-c6-loop-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = countingClient(appClient(env, token));
    const expectedPath = path.resolve(root, 'pc1', 'agent-a1', 'WL-2-e1-c1');
    const loop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 400,
      work: async ({ worktree }) => {
        mkdirSync(path.join(worktree.path, 'src/cards/WL-2'), { recursive: true });
        writeFileSync(path.join(worktree.path, 'src/cards/WL-2/file.ts'), 'export const draft = 1;\n');
        throw new Error('focused tests failed');
      },
    });
    let caught: unknown = null;
    try {
      await loop.run({ maxClaims: 1 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('focused tests failed');
    expect(existsSync(expectedPath)).toBe(false);
    expect(worktrees.tracked()).toEqual([]);
    expect(client.counts.releases).toBe(1);
    expect(env.c.cardView('WL-2').status).toBe('ready');
    expect(env.c.cardView('WL-2').locks.length).toBe(0);
    const lockCount = env.c.db.query('SELECT COUNT(*) AS n FROM locks').get() as { n: number };
    expect(Number(lockCount.n)).toBe(0);
    env.close();
    rmSync(root, { recursive: true, force: true });
  });

  test('rejects an uncommitted worktree and a work step without a commit', async () => {
    const env = makeEnv();
    const token = newSlot(env);
    env.c.addCard({ id: 'WL-3', scope: ['src/cards/WL-3/file.ts'] });
    const root = tempDir('v5-c6-loop-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = countingClient(appClient(env, token));
    const expectedPath = path.resolve(root, 'pc1', 'agent-a1', 'WL-3-e1-c1');

    const dirtyLoop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 400,
      work: async ({ worktree }) => {
        mkdirSync(path.join(worktree.path, 'src/cards/WL-3'), { recursive: true });
        writeFileSync(path.join(worktree.path, 'src/cards/WL-3/file.ts'), 'export const uncommitted = 1;\n');
      },
    });
    let dirty: unknown = null;
    try {
      await dirtyLoop.run({ maxClaims: 1 });
    } catch (error) {
      dirty = error;
    }
    expect(dirty).toBeInstanceOf(WorkerLoopError);
    expect((dirty as WorkerLoopError).code).toBe('WORKTREE_DIRTY');
    expect(existsSync(expectedPath)).toBe(false);
    expect(env.c.cardView('WL-3').status).toBe('ready');

    const emptyLoop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 400,
      work: async () => {},
    });
    let empty: unknown = null;
    try {
      await emptyLoop.run({ maxClaims: 1 });
    } catch (error) {
      empty = error;
    }
    expect(empty).toBeInstanceOf(WorkerLoopError);
    expect((empty as WorkerLoopError).code).toBe('NO_COMMIT');
    expect(env.c.cardView('WL-3').status).toBe('ready');
    expect(env.c.cardView('WL-3').locks.length).toBe(0);
    expect(existsSync(expectedPath)).toBe(false);
    env.close();
    rmSync(root, { recursive: true, force: true });
  });

  test('stops on lease loss during work, releases nothing stale and removes the worktree', async () => {
    const env = makeEnv();
    const token = newSlot(env);
    env.c.addCard({ id: 'WL-4', scope: ['src/cards/WL-4/file.ts'] });
    const root = tempDir('v5-c6-loop-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = countingClient(appClient(env, token));
    const expectedPath = path.resolve(root, 'pc1', 'agent-a1', 'WL-4-e1-c1');
    let abortedSeen = false;
    const loop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 400,
      heartbeatIntervalMs: 10,
      sessionHeartbeatIntervalMs: 5_000,
      work: async ({ worktree, signal }) => {
        mkdirSync(path.join(worktree.path, 'src/cards/WL-4'), { recursive: true });
        writeFileSync(path.join(worktree.path, 'src/cards/WL-4/file.ts'), 'export const late = 1;\n');
        env.clock.advance(CLAIM_LEASE_MS + 1);
        const started = Date.now();
        while (!signal.aborted && Date.now() - started < 1000) await new Promise((resolve) => setTimeout(resolve, 10));
        abortedSeen = signal.aborted;
      },
    });
    let caught: unknown = null;
    try {
      await loop.run({ maxClaims: 1 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(WorkerLoopError);
    expect((caught as WorkerLoopError).code).toBe('LEASE_LOST');
    expect(abortedSeen).toBe(true);
    expect(existsSync(expectedPath)).toBe(false);
    // expireLeases already returned the card to ready and freed the lock.
    expect(env.c.cardView('WL-4').status).toBe('ready');
    expect(env.c.cardView('WL-4').locks.length).toBe(0);
    env.close();
    rmSync(root, { recursive: true, force: true });
  });

  test('fails cleanly when the push is rejected by the outbox', async () => {
    const env = makeEnv();
    const token = newSlot(env);
    env.c.addCard({ id: 'WL-5', scope: ['src/cards/WL-5/file.ts'] });
    env.fake.failOnce.push_branch = { status: 'rejected', error: 'non-fast-forward' };
    const root = tempDir('v5-c6-loop-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = countingClient(appClient(env, token));
    const stop = startDispatcher(env);
    const expectedPath = path.resolve(root, 'pc1', 'agent-a1', 'WL-5-e1-c1');
    const loop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 300,
      pushTimeoutMs: 5000,
      work: async ({ worktree }) => {
        mkdirSync(path.join(worktree.path, 'src/cards/WL-5'), { recursive: true });
        writeFileSync(path.join(worktree.path, 'src/cards/WL-5/file.ts'), 'export const pushed = 1;\n');
        git(['add', '--', 'src/cards/WL-5/file.ts'], worktree.path);
        git(['commit', '-q', '-m', 'feat(WL-5): push will fail'], worktree.path);
      },
    });
    let caught: unknown = null;
    try {
      await loop.run({ maxClaims: 1 });
    } catch (error) {
      caught = error;
    } finally {
      stop();
    }
    expect(caught).toBeInstanceOf(WorkerLoopError);
    expect((caught as WorkerLoopError).code).toBe('PUSH_FAILED');
    expect((caught as Error).message).toContain('non-fast-forward');
    expect(existsSync(expectedPath)).toBe(false);
    expect(env.fake.pushedBranches.size).toBe(0);
    expect(env.c.cardView('WL-5').status).toBe('ready');
    expect(env.c.cardView('WL-5').locks.length).toBe(0);
    expect(client.counts.releases).toBe(1);
    env.close();
    rmSync(root, { recursive: true, force: true });
  });

  test('the push wait does not announce or consume a second ready card', async () => {
    const env = makeEnv();
    const token = newSlot(env);
    env.c.addCard({ id: 'WL-6', scope: ['src/cards/WL-6/file.ts'] });
    env.c.addCard({ id: 'WL-7', scope: ['src/cards/WL-7/file.ts'] });
    const root = tempDir('v5-c6-loop-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = countingClient(appClient(env, token));
    const stop = startDispatcher(env);
    let claimed = '';
    const loop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 500,
      pushTimeoutMs: 5000,
      work: async ({ cardId, worktree }) => {
        claimed = cardId;
        mkdirSync(path.join(worktree.path, `src/cards/${cardId}`), { recursive: true });
        writeFileSync(path.join(worktree.path, `src/cards/${cardId}/file.ts`), `export const c = '${cardId}';\n`);
        git(['add', '--', `src/cards/${cardId}/file.ts`], worktree.path);
        git(['commit', '-q', '-m', `feat(${cardId}): second card waits`], worktree.path);
      },
    });
    try {
      const summary = await loop.run({ maxClaims: 1 });
      expect(summary).toEqual({ claims: 1, submitted: 1 });
      expect(claimed).toBe('WL-6');
      const claimables = env.c.eventsFor('agent-a1', 0).filter((event: any) => event.type === 'card.claimable');
      expect(claimables.length).toBe(1);
      expect(claimables[0].payload.card_id).toBe('WL-6');
      expect(env.c.cardView('WL-6').status).toBe('in_review');
      expect(env.c.cardView('WL-7').status).toBe('ready');
      expect(env.c.cardView('WL-7').locks.length).toBe(0);
    } finally {
      stop();
      env.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('reports SESSION_LOST and cleans up when the slot session heartbeat fails during work', async () => {
    const env = makeEnv();
    const token = newSlot(env);
    env.c.addCard({ id: 'WL-8', scope: ['src/cards/WL-8/file.ts'] });
    const root = tempDir('v5-c6-loop-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const base = countingClient(appClient(env, token));
    let sessionCalls = 0;
    const client = {
      ...base,
      slotHeartbeat: () => {
        sessionCalls += 1;
        if (sessionCalls > 1) {
          return Promise.reject(Object.assign(new Error('session rejected by coordinator'), { code: 'UNAVAILABLE' }));
        }
        return base.slotHeartbeat();
      },
    };
    const expectedPath = path.resolve(root, 'pc1', 'agent-a1', 'WL-8-e1-c1');
    let sawAbort = false;
    const loop = new WorkerLoop({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 400,
      heartbeatIntervalMs: 5_000,
      sessionHeartbeatIntervalMs: 10,
      work: async ({ worktree, signal }) => {
        mkdirSync(path.join(worktree.path, 'src/cards/WL-8'), { recursive: true });
        writeFileSync(path.join(worktree.path, 'src/cards/WL-8/file.ts'), 'export const lost = 1;\n');
        const started = Date.now();
        while (!signal.aborted && Date.now() - started < 1000) await new Promise((resolve) => setTimeout(resolve, 10));
        sawAbort = signal.aborted;
      },
    });
    let caught: unknown = null;
    try {
      await loop.run({ maxClaims: 1 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(WorkerLoopError);
    expect((caught as WorkerLoopError).code).toBe('SESSION_LOST');
    expect(sawAbort).toBe(true);
    expect(existsSync(expectedPath)).toBe(false);
    expect(worktrees.tracked()).toEqual([]);
    expect(base.counts.releases).toBe(1);
    expect(env.c.cardView('WL-8').status).toBe('ready');
    expect(env.c.cardView('WL-8').locks.length).toBe(0);
    env.close();
    rmSync(root, { recursive: true, force: true });
  });
});

describe('v5 worker CLI (C6 part 3)', () => {
  test('reconcile removes stale worktrees; run executes --work-cmd against a live coordinator', async () => {
    const env = makeEnv();
    seedManifest(env.c);
    const slot = env.c.addSlot({ id: 'agent-a1', role: 'worker', pc: 'pc1', account: 'a' });
    const host = startHardenedServer(env.c, { host: '127.0.0.1', port: 0 });
    const cfgDir = tempDir('v5-c6-cli-cfg-');
    const rootReconcile = tempDir('v5-c6-cli-reconcile-');
    const rootRun = tempDir('v5-c6-cli-run-');
    const stop = startDispatcher(env);
    try {
      const configFile = path.join(cfgDir, 'client.json');
      writeFileSync(configFile, JSON.stringify({ protocol: '5.0', base_url: host.url, slot_token: slot.token }));
      const baseSha = git(['rev-parse', 'main'], env.repoDir);

      // Reconcile: one stale leftover worktree in the slot folder goes away.
      const reconcileMgr = new WorkerWorktrees({ repoDir: env.repoDir, root: rootReconcile, pc: 'pc1', slotId: 'agent-a1' });
      const stale = reconcileMgr.prepare({ claimId: 99, cardId: 'WL-OLD', epoch: 1, branch: 'card/WL-OLD-agent-a1', baseSha });
      expect(existsSync(stale.path)).toBe(true);
      const rec = spawnSync(
        process.execPath,
        [
          'packages/coordinator/cli.ts',
          'worker',
          'reconcile',
          '--repo',
          env.repoDir,
          '--worktrees',
          rootReconcile,
          '--pc',
          'pc1',
          '--slot',
          'agent-a1',
          '--keep',
          '7:2',
        ],
        { cwd: ROOT, encoding: 'utf8', timeout: 30_000, windowsHide: true },
      );
      expect(rec.status).toBe(0);
      const recOut = JSON.parse(rec.stdout);
      expect(recOut.ok).toBe(true);
      expect(recOut.removed).toEqual([stale.path]);
      expect(existsSync(stale.path)).toBe(false);

      // Run: the CLI worker loop claims WL-CLI, runs the work command, pushes and submits.
      env.c.addCard({ id: 'WL-CLI', scope: ['src/cards/WL-CLI/file.ts'], title: 'CLI card' });
      const workScript = path.join(cfgDir, 'work.ts');
      writeFileSync(
        workScript,
        [
          "import { spawnSync } from 'node:child_process';",
          "import { mkdirSync, writeFileSync } from 'node:fs';",
          'const card = String(process.env.V5_CARD_ID);',
          'const dir = String(process.env.V5_WORKTREE);',
          'mkdirSync(`src/cards/${card}`, { recursive: true });',
          "writeFileSync(`src/cards/${card}/file.ts`, `export const card = '${card}';\\n`);",
          'const run = (args: string[]) => {',
          "  const r = spawnSync('git', ['-c', 'user.name=CI', '-c', 'user.email=ci@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', ...args], { cwd: dir, encoding: 'utf8' });",
          '  if (r.status !== 0) { process.stderr.write(String(r.stderr || r.stdout)); process.exit(1); }',
          '};',
          "run(['add', '--', `src/cards/${card}/file.ts`]);",
          "run(['commit', '-q', '-m', `feat(${card}): cli work`]);",
        ].join('\n'),
      );
      const rosterFile = path.join(cfgDir, 'roster.json');
      writeFileSync(
        rosterFile,
        JSON.stringify({
          pcs: [{ id: 'pc1', account: 'a', host: '127.0.0.1', coordinator: true, workers: ['agent-a1'], reviewers: ['taskmaster-a1'], max_open: 5 }],
        }),
      );
      const bunPath = process.execPath.replace(/\\/g, '/');
      const scriptPath = workScript.replace(/\\/g, '/');
      const runResult = await runCliAsync(
        [
          'worker',
          'run',
          '--config',
          configFile,
          '--repo',
          env.repoDir,
          '--worktrees',
          rootRun,
          '--pc',
          'pc1',
          '--slot',
          'agent-a1',
          '--roster',
          rosterFile,
          '--work-cmd',
          `"${bunPath}" "${scriptPath}"`,
          '--heartbeat-ms',
          '50',
          '--session-heartbeat-ms',
          '50',
          '--push-timeout-ms',
          '10000',
          '--max-claims',
          '1',
        ],
        60_000,
      );
      expect(runResult.code).toBe(0);
      const runOut = JSON.parse(runResult.stdout);
      expect(runOut).toEqual({ ok: true, slot_id: 'agent-a1', claims: 1, submitted: 1 });
      expect(env.c.cardView('WL-CLI').status).toBe('in_review');
      expect(existsSync(path.resolve(rootRun, 'pc1', 'agent-a1'))).toBe(true);
      const leftover = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: env.repoDir, encoding: 'utf8' });
      expect(leftover.stdout).not.toContain('WL-CLI-e1-c1');

      // Roster validation: a reviewer slot cannot run as a worker.
      const badRoster = await runCliAsync(
        ['worker', 'run', '--config', configFile, '--repo', env.repoDir, '--worktrees', rootRun, '--pc', 'pc1', '--slot', 'taskmaster-a1', '--roster', rosterFile, '--work-cmd', 'echo hi'],
        30_000,
      );
      expect(badRoster.code).toBe(1);
      expect(badRoster.stderr).toContain('not a worker');
    } finally {
      stop();
      host.stop();
      env.close();
      rmSync(cfgDir, { recursive: true, force: true });
      rmSync(rootReconcile, { recursive: true, force: true });
      rmSync(rootRun, { recursive: true, force: true });
    }
  });
});

function runCliAsync(args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['packages/coordinator/cli.ts', ...args], { cwd: ROOT, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`worker CLI timeout after ${timeoutMs} ms: ${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
