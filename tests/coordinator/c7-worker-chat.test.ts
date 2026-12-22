import { describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CoordinatorClient } from '../../packages/coordinator/client';
import { CLAIM_LEASE_MS } from '../../packages/coordinator/contract';
import { startHardenedServer } from '../../packages/coordinator/host';
import { createApp } from '../../packages/coordinator/server';
import { WorkerWorktrees } from '../../packages/coordinator/worker';
import { ChatWorker, heartbeatWorker } from '../../packages/coordinator/worker-chat';
import { WorkerLoopError } from '../../packages/coordinator/worker-loop';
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

/** Single-flight outbox dispatcher (the real serve loop is async on an interval). */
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

function newWorkerSlot(env: Env, id = 'agent-a1'): string {
  seedManifest(env.c);
  return env.c.addSlot({ id, role: 'worker', pc: 'pc1', account: 'a' }).token;
}

async function expectLoopError(fn: () => Promise<unknown>, code: string): Promise<WorkerLoopError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(WorkerLoopError);
    expect((error as WorkerLoopError).code).toBe(code);
    return error as WorkerLoopError;
  }
  throw new Error(`expected ${code}, but no error was thrown`);
}

describe('v5 chat worker helper (C7)', () => {
  test('retries submit without pushing again after a failed submit call, and retries a push failure with a new commit', async () => {
    // (a) Submit call fails after the push finished: a retry reuses the finished push.
    const env = makeEnv();
    const token = newWorkerSlot(env);
    env.c.addCard({ id: 'WC-RETRY', scope: ['src/cards/WC-RETRY/file.ts'] });
    const root = tempDir('v5-c7-chat-retry-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const real = appClient(env, token);
    let pushCalls = 0;
    let submitCalls = 0;
    const flaky = {
      slotHeartbeat: () => real.slotHeartbeat(),
      waitEvents: (cursor?: number, timeoutMs?: number, opts?: { claimable?: boolean }) => real.waitEvents(cursor, timeoutMs, opts),
      claimCard: (cardId: string) => real.claimCard(cardId),
      heartbeatClaim: (claimId: number) => real.heartbeatClaim(claimId),
      releaseClaim: (claimId: number) => real.releaseClaim(claimId),
      pushBundle: (claimId: number, input: { bundle: Uint8Array; baseSha: string; headSha: string }) => {
        pushCalls += 1;
        return real.pushBundle(claimId, input);
      },
      submitClaim: (claimId: number, input: { head_sha: string; title?: string; body?: string }) => {
        submitCalls += 1;
        if (submitCalls === 1) return Promise.reject(Object.assign(new Error('coordinator unreachable'), { code: 'NETWORK' }));
        return real.submitClaim(claimId, input);
      },
    };
    const stop = startDispatcher(env);
    const helper = new ChatWorker({ slotId: 'agent-a1', client: flaky, worktrees, fetchBase: false, waitTimeoutMs: 300, pushTimeoutMs: 5_000 });
    try {
      const ctx = await helper.claim('WC-RETRY');
      mkdirSync(path.join(ctx.worktree, 'src/cards/WC-RETRY'), { recursive: true });
      writeFileSync(path.join(ctx.worktree, 'src/cards/WC-RETRY/file.ts'), 'export const retry = 1;\n');
      git(['add', '--', 'src/cards/WC-RETRY/file.ts'], ctx.worktree);
      git(['commit', '-q', '-m', 'feat(WC-RETRY): commit'], ctx.worktree);
      let firstError: any = null;
      try {
        await helper.submit({ claimId: ctx.claim_id, cardId: 'WC-RETRY', epoch: ctx.epoch });
      } catch (error) {
        firstError = error;
      }
      expect(firstError?.code).toBe('NETWORK');
      expect(existsSync(ctx.worktree)).toBe(true);
      expect(env.c.cardView('WC-RETRY').status).toBe('claimed');
      const retried = await helper.submit({ claimId: ctx.claim_id, cardId: 'WC-RETRY', epoch: ctx.epoch, title: 'WC-RETRY retried' });
      expect(retried).toMatchObject({ state: 'in_review', worktree_removed: true });
      expect(pushCalls).toBe(2);
      expect(env.fake.calls.filter((call) => call.action === 'push_branch').length).toBe(1);
      expect(env.c.cardView('WC-RETRY').status).toBe('in_review');
      expect(existsSync(ctx.worktree)).toBe(false);

      // (a2) Submit committed on the server but its response was lost: the retry
      // hits CARD_STATE on the claim heartbeat and re-submits the same head idempotently.
      env.c.addCard({ id: 'WC-RETRY-B', scope: ['src/cards/WC-RETRY-B/file.ts'] });
      let lostCalls = 0;
      const lostClient = {
        ...flaky,
        submitClaim: (claimId: number, input: { head_sha: string; title?: string; body?: string; base_branch?: string }) => {
          lostCalls += 1;
          if (lostCalls === 1) {
            return real.submitClaim(claimId, input).then(() => Promise.reject(Object.assign(new Error('response lost'), { code: 'NETWORK' })));
          }
          return real.submitClaim(claimId, input);
        },
      };
      const helperLost = new ChatWorker({
        slotId: 'agent-a1',
        client: lostClient,
        worktrees,
        fetchBase: false,
        waitTimeoutMs: 300,
        pushTimeoutMs: 5_000,
      });
      const ctxB = await helperLost.claim('WC-RETRY-B');
      mkdirSync(path.join(ctxB.worktree, 'src/cards/WC-RETRY-B'), { recursive: true });
      writeFileSync(path.join(ctxB.worktree, 'src/cards/WC-RETRY-B/file.ts'), 'export const retryB = 1;\n');
      git(['add', '--', 'src/cards/WC-RETRY-B/file.ts'], ctxB.worktree);
      git(['commit', '-q', '-m', 'feat(WC-RETRY-B): commit'], ctxB.worktree);
      let lostError: any = null;
      try {
        await helperLost.submit({ claimId: ctxB.claim_id, cardId: 'WC-RETRY-B', epoch: ctxB.epoch });
      } catch (error) {
        lostError = error;
      }
      expect(lostError?.code).toBe('NETWORK');
      expect(env.c.cardView('WC-RETRY-B').status).toBe('in_review');
      expect(existsSync(ctxB.worktree)).toBe(true);
      const pushesBefore = env.fake.calls.filter((call) => call.action === 'push_branch').length;
      const retriedLoss = await helperLost.submit({ claimId: ctxB.claim_id, cardId: 'WC-RETRY-B', epoch: ctxB.epoch });
      expect(retriedLoss).toMatchObject({ card_id: 'WC-RETRY-B', state: 'in_review', worktree_removed: true });
      expect(env.fake.calls.filter((call) => call.action === 'push_branch').length).toBe(pushesBefore);
      expect(env.c.listOutbox().filter((row) => row.action === 'create_pr' && row.payload.card_id === 'WC-RETRY-B').length).toBe(1);
      expect(existsSync(ctxB.worktree)).toBe(false);
    } finally {
      stop();
      env.close();
      rmSync(root, { recursive: true, force: true });
    }

    // (b) Push rejected once: a new commit after the failure pushes and submits cleanly.
    const env2 = makeEnv();
    const token2 = newWorkerSlot(env2);
    env2.c.addCard({ id: 'WC-RETRY2', scope: ['src/cards/WC-RETRY2/file.ts'] });
    const root2 = tempDir('v5-c7-chat-retry2-');
    const worktrees2 = new WorkerWorktrees({ repoDir: env2.repoDir, root: root2, pc: 'pc1', slotId: 'agent-a1' });
    const stop2 = startDispatcher(env2);
    const helper2 = new ChatWorker({
      slotId: 'agent-a1',
      client: appClient(env2, token2),
      worktrees: worktrees2,
      fetchBase: false,
      waitTimeoutMs: 300,
      pushTimeoutMs: 5_000,
    });
    try {
      const ctx = await helper2.claim('WC-RETRY2');
      const file = path.join(ctx.worktree, 'src/cards/WC-RETRY2/file.ts');
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'export const v = 1;\n');
      git(['add', '--', 'src/cards/WC-RETRY2/file.ts'], ctx.worktree);
      git(['commit', '-q', '-m', 'feat(WC-RETRY2): commit 1'], ctx.worktree);
      env2.fake.failOnce.push_branch = { status: 'rejected', error: 'first push rejected' };
      await expectLoopError(
        () => helper2.submit({ claimId: ctx.claim_id, cardId: 'WC-RETRY2', epoch: ctx.epoch }),
        'PUSH_FAILED',
      );
      writeFileSync(file, 'export const v = 2;\n');
      git(['add', '--', 'src/cards/WC-RETRY2/file.ts'], ctx.worktree);
      git(['commit', '-q', '-m', 'feat(WC-RETRY2): commit 2'], ctx.worktree);
      const second = await helper2.submit({ claimId: ctx.claim_id, cardId: 'WC-RETRY2', epoch: ctx.epoch });
      expect(second).toMatchObject({ state: 'in_review', worktree_removed: true });
      expect(env2.c.cardView('WC-RETRY2').status).toBe('in_review');
      expect(env2.fake.calls.filter((call) => call.action === 'push_branch').length).toBe(2);
      expect(env2.c.getPr('WC-RETRY2').head_sha).toBe(second.head_sha);
    } finally {
      stop2();
      env2.close();
      rmSync(root2, { recursive: true, force: true });
    }
  });

  test('claims into a fresh worktree, heartbeats, submits a committed change and cleans up', async () => {
    const env = makeEnv();
    const token = newWorkerSlot(env);
    env.c.addCard({ id: 'WC-1', scope: ['src/cards/WC-1/file.ts'], title: 'chat worker card' });
    env.c.addCard({ id: 'WC-2', scope: ['src/cards/WC-2/file.ts'], title: 'second card' });
    const root = tempDir('v5-c7-chat-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = appClient(env, token);
    const stop = startDispatcher(env);
    const helper = new ChatWorker({
      slotId: 'agent-a1',
      client,
      worktrees,
      fetchBase: false,
      waitTimeoutMs: 500,
      pushTimeoutMs: 10_000,
    });
    try {
      // A non-main base branch flows from claim (worktree base) through submit (PR base).
      git(['branch', 'release'], env.repoDir);
      const ctx = await helper.claim('WC-1', { baseRef: 'release' });
      expect(ctx).toMatchObject({
        slot_id: 'agent-a1',
        card_id: 'WC-1',
        claim_id: 1,
        epoch: 1,
        branch: 'card/WC-1-agent-a1',
        base_branch: 'release',
        worktree: path.resolve(root, 'pc1', 'agent-a1', 'WC-1-e1-c1'),
        scope: ['src/cards/WC-1/file.ts'],
      });
      expect(ctx.base_sha).toMatch(/^[0-9a-f]{40}$/);
      expect(ctx.base_sha).toBe(git(['rev-parse', 'HEAD'], ctx.worktree));
      expect(ctx.env).toMatchObject({
        V5_SLOT: 'agent-a1',
        V5_CARD_ID: 'WC-1',
        V5_CLAIM_ID: '1',
        V5_EPOCH: '1',
        V5_BRANCH: 'card/WC-1-agent-a1',
        V5_WORKTREE: ctx.worktree,
        V5_BASE_SHA: ctx.base_sha,
      });
      expect(JSON.parse(ctx.env.V5_SCOPE!)).toEqual(['src/cards/WC-1/file.ts']);
      expect(env.c.cardView('WC-1').status).toBe('claimed');
      expect(env.c.db.query("SELECT session_heartbeat FROM slots WHERE id = 'agent-a1'").get()).toMatchObject({ session_heartbeat: expect.any(Number) });

      // A second claim in the same slot is refused before the coordinator is called.
      await expectLoopError(() => helper.claim('WC-2'), 'WORKTREE_EXISTS');
      expect(env.c.cardView('WC-2').status).toBe('ready');

      // Heartbeat refreshes both the session and the sliding claim lease.
      const beat = await heartbeatWorker(client, ctx.claim_id);
      expect(beat.slot_id).toBe('agent-a1');
      expect(beat.claim_id).toBe(ctx.claim_id);
      expect(beat.lease_expires_at).toBeGreaterThanOrEqual(ctx.lease_expires_at!);
      const sessionOnly = await heartbeatWorker(client);
      expect(sessionOnly).toMatchObject({ slot_id: 'agent-a1', claim_id: null, lease_expires_at: null });

      // Dirty worktree: refused, claim and worktree stay for the chat to fix.
      mkdirSync(path.join(ctx.worktree, 'src/cards/WC-1'), { recursive: true });
      writeFileSync(path.join(ctx.worktree, 'src/cards/WC-1/file.ts'), 'export const wc = 1;\n');
      await expectLoopError(
        () => helper.submit({ claimId: ctx.claim_id, cardId: 'WC-1', epoch: ctx.epoch }),
        'WORKTREE_DIRTY',
      );
      expect(existsSync(ctx.worktree)).toBe(true);
      expect(env.c.cardView('WC-1').status).toBe('claimed');

      // No commit yet: refused, claim and worktree stay.
      git(['add', '--', 'src/cards/WC-1/file.ts'], ctx.worktree);
      git(['stash', 'push', '-q', '-m', 'wip'], ctx.worktree);
      await expectLoopError(
        () => helper.submit({ claimId: ctx.claim_id, cardId: 'WC-1', epoch: ctx.epoch }),
        'NO_COMMIT',
      );
      git(['stash', 'pop', '-q'], ctx.worktree);

      // Commit and submit with title/body; the helper waits for claim.pushed then submits.
      git(['add', '--', 'src/cards/WC-1/file.ts'], ctx.worktree);
      git(['commit', '-q', '-m', 'feat(WC-1): chat helper'], ctx.worktree);
      const headSha = git(['rev-parse', 'HEAD'], ctx.worktree);
      const result = await helper.submit({
        claimId: ctx.claim_id,
        cardId: 'WC-1',
        epoch: ctx.epoch,
        title: 'WC-1 chat helper',
        body: 'Chat helper body',
        baseRef: 'release',
        baseSha: ctx.base_sha,
      });
      expect(result).toMatchObject({
        slot_id: 'agent-a1',
        card_id: 'WC-1',
        claim_id: ctx.claim_id,
        epoch: ctx.epoch,
        branch: 'card/WC-1-agent-a1',
        head_sha: headSha,
        base_sha: ctx.base_sha,
        state: 'in_review',
        worktree_removed: true,
      });
      expect(existsSync(ctx.worktree)).toBe(false);
      expect(listWorktrees(env.repoDir).map((entry) => path.resolve(entry))).not.toContain(path.resolve(ctx.worktree));
      expect(worktrees.tracked()).toEqual([]);
      expect(env.c.cardView('WC-1').status).toBe('in_review');
      expect(env.c.cardView('WC-1').locks.length).toBe(1);
      stop();
      await env.c.dispatchOutbox();
      const pr = env.c.getPr('WC-1');
      expect(pr.state).toBe('open');
      expect(pr.head_sha).toBe(headSha);
      const createRow = env.c.listOutbox().find((row) => row.action === 'create_pr');
      expect(createRow?.payload.title).toBe('WC-1 chat helper');
      expect(createRow?.payload.body).toBe('Chat helper body');
      expect(createRow?.payload.base_branch).toBe('release');
      expect(pr.base_branch).toBe('release');
    } finally {
      stop();
      env.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('keeps the claim on a scope violation and recovers it with release', async () => {
    const env = makeEnv();
    const token = newWorkerSlot(env);
    env.c.addCard({ id: 'WC-SCOPE', scope: ['src/cards/WC-SCOPE/file.ts'] });
    const root = tempDir('v5-c7-chat-scope-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = appClient(env, token);
    const stop = startDispatcher(env);
    const helper = new ChatWorker({ slotId: 'agent-a1', client, worktrees, fetchBase: false, waitTimeoutMs: 300, pushTimeoutMs: 5_000 });
    try {
      const ctx = await helper.claim('WC-SCOPE');
      await expectLoopError(
        () => helper.submit({ claimId: 999, cardId: 'WC-SCOPE', epoch: ctx.epoch }),
        'WORKTREE_MISSING',
      );
      expect(env.c.cardView('WC-SCOPE').status).toBe('claimed');
      mkdirSync(path.join(ctx.worktree, 'src/cards/WC-SCOPE'), { recursive: true });
      writeFileSync(path.join(ctx.worktree, 'src/cards/WC-SCOPE/file.ts'), 'export const ok = 1;\n');
      writeFileSync(path.join(ctx.worktree, 'README.md'), '# out of scope\n');
      git(['add', '--', 'src/cards/WC-SCOPE/file.ts', 'README.md'], ctx.worktree);
      git(['commit', '-q', '-m', 'feat(WC-SCOPE): out of scope change'], ctx.worktree);
      let caught: any = null;
      try {
        await helper.submit({ claimId: ctx.claim_id, cardId: 'WC-SCOPE', epoch: ctx.epoch });
      } catch (error) {
        caught = error;
      }
      expect(caught?.code).toBe('SCOPE_VIOLATION');
      expect(existsSync(ctx.worktree)).toBe(true);
      expect(env.c.cardView('WC-SCOPE').status).toBe('claimed');

      const released = await helper.release(ctx.claim_id);
      expect(released).toMatchObject({
        slot_id: 'agent-a1',
        claim_id: ctx.claim_id,
        released: true,
        already_ended: false,
        worktree_removed: true,
      });
      expect(existsSync(ctx.worktree)).toBe(false);
      expect(env.c.cardView('WC-SCOPE').status).toBe('ready');
      expect(env.c.cardView('WC-SCOPE').locks.length).toBe(0);
    } finally {
      stop();
      env.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('reports push failure and lease loss fail-closed without destroying the worktree; release handles an ended claim', async () => {
    // Push rejected by the fake GitHub: claim stays, release returns it to ready.
    const env = makeEnv();
    const token = newWorkerSlot(env);
    env.c.addCard({ id: 'WC-PUSH', scope: ['src/cards/WC-PUSH/file.ts'] });
    const root = tempDir('v5-c7-chat-push-');
    const worktrees = new WorkerWorktrees({ repoDir: env.repoDir, root, pc: 'pc1', slotId: 'agent-a1' });
    const client = appClient(env, token);
    const stop = startDispatcher(env);
    const helper = new ChatWorker({ slotId: 'agent-a1', client, worktrees, fetchBase: false, waitTimeoutMs: 300, pushTimeoutMs: 5_000 });
    try {
      const ctx = await helper.claim('WC-PUSH');
      mkdirSync(path.join(ctx.worktree, 'src/cards/WC-PUSH'), { recursive: true });
      writeFileSync(path.join(ctx.worktree, 'src/cards/WC-PUSH/file.ts'), 'export const pushed = 1;\n');
      git(['add', '--', 'src/cards/WC-PUSH/file.ts'], ctx.worktree);
      git(['commit', '-q', '-m', 'feat(WC-PUSH): commit'], ctx.worktree);
      env.fake.failOnce.push_branch = { status: 'rejected', error: 'push rejected by test' };
      const failed = await expectLoopError(
        () => helper.submit({ claimId: ctx.claim_id, cardId: 'WC-PUSH', epoch: ctx.epoch }),
        'PUSH_FAILED',
      );
      expect(failed.message).toContain('push rejected by test');
      expect(existsSync(ctx.worktree)).toBe(true);
      expect(env.c.cardView('WC-PUSH').status).toBe('claimed');
      expect(env.c.cardView('WC-PUSH').active_claim.push_inflight).toBe(false);
      const released = await helper.release(ctx.claim_id);
      expect(released).toMatchObject({ released: true, worktree_removed: true });
      expect(env.c.cardView('WC-PUSH').status).toBe('ready');
      expect(env.c.cardView('WC-PUSH').locks.length).toBe(0);
    } finally {
      stop();
      env.close();
      rmSync(root, { recursive: true, force: true });
    }

    // Lease expired: submit fails with LEASE_LOST, keeps the worktree, release cleans the ended claim.
    const expEnv = makeEnv();
    const expToken = newWorkerSlot(expEnv);
    expEnv.c.addCard({ id: 'WC-LOST', scope: ['src/cards/WC-LOST/file.ts'] });
    const expRoot = tempDir('v5-c7-chat-lost-');
    const expWorktrees = new WorkerWorktrees({ repoDir: expEnv.repoDir, root: expRoot, pc: 'pc1', slotId: 'agent-a1' });
    const expHelper = new ChatWorker({
      slotId: 'agent-a1',
      client: appClient(expEnv, expToken),
      worktrees: expWorktrees,
      fetchBase: false,
      waitTimeoutMs: 300,
      pushTimeoutMs: 5_000,
    });
    try {
      const ctx = await expHelper.claim('WC-LOST');
      mkdirSync(path.join(ctx.worktree, 'src/cards/WC-LOST'), { recursive: true });
      writeFileSync(path.join(ctx.worktree, 'src/cards/WC-LOST/file.ts'), 'export const lost = 1;\n');
      git(['add', '--', 'src/cards/WC-LOST/file.ts'], ctx.worktree);
      git(['commit', '-q', '-m', 'feat(WC-LOST): commit'], ctx.worktree);
      expEnv.clock.advance(CLAIM_LEASE_MS + 1);
      expEnv.c.expireLeases();
      expect(expEnv.c.cardView('WC-LOST').status).toBe('ready');
      await expectLoopError(
        () => expHelper.submit({ claimId: ctx.claim_id, cardId: 'WC-LOST', epoch: ctx.epoch }),
        'LEASE_LOST',
      );
      expect(existsSync(ctx.worktree)).toBe(true);
      const released = await expHelper.release(ctx.claim_id);
      expect(released).toMatchObject({ released: false, already_ended: true, worktree_removed: true });
      expect(existsSync(ctx.worktree)).toBe(false);
    } finally {
      expEnv.close();
      rmSync(expRoot, { recursive: true, force: true });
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

describe('v5 chat worker CLI (C7)', () => {
  test(
    'wait, claim, heartbeat, submit and release drive one chat-style card through the coordinator',
    async () => {
      const env = makeEnv();
      seedManifest(env.c);
      const slot = env.c.addSlot({ id: 'agent-a1', role: 'worker', pc: 'pc1', account: 'a' });
      const reviewer = env.c.addSlot({ id: 'taskmaster-a1', role: 'reviewer', pc: 'pc1', account: 'a' });
      env.c.addCard({ id: 'WC-CLI-1', scope: ['src/cards/WC-CLI-1/file.ts'], title: 'CLI chat card' });
      env.c.addCard({ id: 'WC-CLI-2', scope: ['src/cards/WC-CLI-2/file.ts'], title: 'CLI release card' });
      const host = startHardenedServer(env.c, { host: '127.0.0.1', port: 0 });
      const cfgDir = tempDir('v5-c7-chat-cli-');
      const root = tempDir('v5-c7-chat-cli-wt-');
      const stop = startDispatcher(env);
      try {
        const configFile = path.join(cfgDir, 'client.json');
        writeFileSync(configFile, JSON.stringify({ protocol: '5.0', base_url: host.url, slot_token: slot.token }));
        const rosterFile = path.join(cfgDir, 'roster.json');
        writeFileSync(
          rosterFile,
          JSON.stringify({
            pcs: [{ id: 'pc1', account: 'a', host: '127.0.0.1', coordinator: true, workers: ['agent-a1'], reviewers: ['taskmaster-a1'], max_open: 5 }],
          }),
        );
        // The automatic lease keeper is tested in claim-watch.test.ts; keep this flow deterministic.
        const baseArgs = ['--config', configFile, '--repo', env.repoDir, '--worktrees', root, '--pc', 'pc1', '--slot', 'agent-a1', '--no-watch'];

        // wait: refreshes the slot session heartbeat, then gets the claimable card at once.
        const waitRes = await runCliAsync(['worker', 'wait', '--config', configFile, '--cursor', '0', '--timeout-ms', '200'], 30_000);
        expect(waitRes.code).toBe(0);
        const waitOut = JSON.parse(waitRes.stdout);
        expect(waitOut.events.some((event: any) => event.type === 'card.claimable' && event.payload.card_id === 'WC-CLI-1')).toBe(true);
        expect(env.c.db.query("SELECT session_heartbeat FROM slots WHERE id = 'agent-a1'").get()?.session_heartbeat).toBeGreaterThan(0);

        // claim: fresh worktree and context.
        const claimRes = await runCliAsync(['worker', 'claim', ...baseArgs, '--card', 'WC-CLI-1', '--roster', rosterFile], 30_000);
        expect(claimRes.code, claimRes.stderr).toBe(0);
        const claimOut = JSON.parse(claimRes.stdout);
        expect(claimOut).toMatchObject({
          ok: true,
          slot_id: 'agent-a1',
          card_id: 'WC-CLI-1',
          claim_id: 1,
          epoch: 1,
          branch: 'card/WC-CLI-1-agent-a1',
          worktree: path.resolve(root, 'pc1', 'agent-a1', 'WC-CLI-1-e1-c1'),
        });
        expect(claimOut.env.V5_WORKTREE).toBe(claimOut.worktree);
        expect(existsSync(claimOut.worktree)).toBe(true);

        // Second claim while a worktree exists fails closed and leaves the other card ready.
        const blocked = await runCliAsync(['worker', 'claim', ...baseArgs, '--card', 'WC-CLI-2'], 30_000);
        expect(blocked.code).toBe(1);
        expect(blocked.stderr).toContain('WORKTREE_EXISTS');
        expect(env.c.cardView('WC-CLI-2').status).toBe('ready');

        // heartbeat: session only and with a claim.
        const beatSession = await runCliAsync(['worker', 'heartbeat', '--config', configFile], 30_000);
        expect(beatSession.code).toBe(0);
        expect(JSON.parse(beatSession.stdout)).toMatchObject({ ok: true, claim_id: null, lease_expires_at: null });
        const beatClaim = await runCliAsync(['worker', 'heartbeat', '--config', configFile, '--claim', '1'], 30_000);
        expect(beatClaim.code).toBe(0);
        const beatOut = JSON.parse(beatClaim.stdout);
        expect(beatOut).toMatchObject({ ok: true, slot_id: 'agent-a1', claim_id: 1 });
        expect(typeof beatOut.lease_expires_at).toBe('number');

        // Work in the fresh worktree, commit, then submit with a PR body file.
        mkdirSync(path.join(claimOut.worktree, 'src/cards/WC-CLI-1'), { recursive: true });
        writeFileSync(path.join(claimOut.worktree, 'src/cards/WC-CLI-1/file.ts'), 'export const cli = 1;\n');
        git(['add', '--', 'src/cards/WC-CLI-1/file.ts'], claimOut.worktree);
        git(['commit', '-q', '-m', 'feat(WC-CLI-1): chat CLI work'], claimOut.worktree);
        const headSha = git(['rev-parse', 'HEAD'], claimOut.worktree);
        const bodyFile = path.join(cfgDir, 'pr-body.md');
        writeFileSync(bodyFile, 'Files: src/cards/WC-CLI-1/file.ts\nTests: focused pass\n');
        const submitRes = await runCliAsync(
          [
            'worker',
            'submit',
            ...baseArgs,
            '--card',
            'WC-CLI-1',
            '--claim',
            '1',
            '--epoch',
            '1',
            '--title',
            'WC-CLI-1 chat CLI',
            '--body-file',
            bodyFile,
            '--roster',
            rosterFile,
            '--push-timeout-ms',
            '10000',
          ],
          60_000,
        );
        expect(submitRes.code, submitRes.stderr).toBe(0);
        const submitOut = JSON.parse(submitRes.stdout);
        expect(submitOut).toMatchObject({
          ok: true,
          slot_id: 'agent-a1',
          card_id: 'WC-CLI-1',
          claim_id: 1,
          epoch: 1,
          head_sha: headSha,
          state: 'in_review',
          worktree_removed: true,
        });
        expect(existsSync(claimOut.worktree)).toBe(false);
        const card = env.c.cardView('WC-CLI-1');
        expect(card.status).toBe('in_review');
        expect(card.locks.length).toBe(1);
        const pr = env.c.getPr('WC-CLI-1');
        expect(pr.head_sha).toBe(headSha);
        expect(pr.state).toBe('open');
        const createRow = env.c.listOutbox().find((row) => row.action === 'create_pr');
        expect(createRow?.payload.title).toBe('WC-CLI-1 chat CLI');
        expect(createRow?.payload.body).toBe('Files: src/cards/WC-CLI-1/file.ts\nTests: focused pass\n');

        // release: claim a second card, then abandon it; claim and lock clear and the worktree goes away.
        const claim2 = await runCliAsync(['worker', 'claim', ...baseArgs, '--card', 'WC-CLI-2'], 30_000);
        expect(claim2.code, claim2.stderr).toBe(0);
        const ctx2 = JSON.parse(claim2.stdout);
        const releaseRes = await runCliAsync(
          ['worker', 'release', ...baseArgs, '--claim', String(ctx2.claim_id), '--roster', rosterFile],
          30_000,
        );
        expect(releaseRes.code, releaseRes.stderr).toBe(0);
        expect(JSON.parse(releaseRes.stdout)).toMatchObject({
          ok: true,
          claim_id: ctx2.claim_id,
          released: true,
          already_ended: false,
          worktree_removed: true,
        });
        expect(existsSync(ctx2.worktree)).toBe(false);
        expect(env.c.cardView('WC-CLI-2').status).toBe('ready');
        expect(env.c.cardView('WC-CLI-2').locks.length).toBe(0);

        // Roster validation: a reviewer slot cannot claim as a worker.
        const reviewerConfig = path.join(cfgDir, 'reviewer-client.json');
        writeFileSync(reviewerConfig, JSON.stringify({ protocol: '5.0', base_url: host.url, slot_token: reviewer.token }));
        const badRoster = await runCliAsync(
          [
            'worker',
            'claim',
            '--config',
            reviewerConfig,
            '--repo',
            env.repoDir,
            '--worktrees',
            root,
            '--pc',
            'pc1',
            '--slot',
            'taskmaster-a1',
            '--card',
            'WC-CLI-2',
            '--roster',
            rosterFile,
          ],
          30_000,
        );
        expect(badRoster.code).toBe(1);
        expect(badRoster.stderr).toContain('not a worker');
        expect(env.c.cardView('WC-CLI-2').status).toBe('ready');
      } finally {
        stop();
        host.stop();
        env.close();
        rmSync(cfgDir, { recursive: true, force: true });
        rmSync(root, { recursive: true, force: true });
      }
    },
    90_000,
  );
});
