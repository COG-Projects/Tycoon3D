// Shared fixtures for the workflow v5 coordinator core tests (C2).

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Coordinator, SimulatedCrash } from '../../packages/coordinator/core';
import type { ActionHandler, HandlerContext, OutboxHandlers } from '../../packages/coordinator/github';
import { sha256Hex } from '../../packages/coordinator/paths';
import type { ReviewPacketReader } from '../../packages/coordinator/review-github';

export const WORKER = 'agent-a1';
export const WORKER2 = 'agent-a2';
export const WORKER3 = 'agent-a3';
export const WORKER4 = 'agent-a4';
export const REVIEWER = 'taskmaster-a1';
export const REVIEWER2 = 'taskmaster-a2';
export const REVIEWER3 = 'taskmaster-a3';

export function tempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function makeClock(start = 1_700_000_000_000) {
  let t = start;
  return {
    now: () => t,
    at: () => t,
    advance(ms: number) {
      t += ms;
      return t;
    },
  };
}

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'].includes(key)) continue;
    env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  env.LC_ALL = 'C';
  Object.assign(env, extra);
  return env;
}

export class GitFixture {
  readonly dir: string;
  readonly configFile: string;

  constructor() {
    this.dir = tempDir('v5-git-');
    this.configFile = path.join(this.dir, '.gitconfig-empty');
    writeFileSync(this.configFile, '');
    this.run(['init', '-q', '-b', 'main']);
    writeFileSync(path.join(this.dir, 'README.md'), '# fixture\n');
    writeFileSync(path.join(this.dir, 'src-placeholder'), '');
    rmSync(path.join(this.dir, 'src-placeholder'));
    mkdirSync(path.join(this.dir, 'src'), { recursive: true });
    writeFileSync(path.join(this.dir, 'src/a.ts'), 'export const a = 0;\n');
    this.run(['add', '--', 'README.md', 'src/a.ts']);
    this.run(['commit', '-q', '-m', 'base']);
  }

  run(args: string[], extraEnv: Record<string, string> = {}, input?: string) {
    const result = spawnSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=', ...args],
      {
        cwd: this.dir,
        env: baseEnv({ GIT_CONFIG_GLOBAL: this.configFile, ...extraEnv }),
        encoding: 'utf8',
        input,
        shell: false,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
    return result;
  }

  head(rev = 'HEAD'): string {
    return this.run(['rev-parse', rev]).stdout.trim();
  }

  commitFile(rel: string, content: string, message = 'change'): string {
    const full = path.join(this.dir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
    this.run(['add', '--', rel]);
    this.run(['commit', '-q', '-m', message]);
    return this.head();
  }

  bundle(from: string, to: string): Uint8Array {
    const dir = tempDir('v5-bundle-src-');
    const file = path.join(dir, 'upload.bundle');
    try {
      let rev = to;
      if (to === 'HEAD' || to === this.head()) {
        rev = 'HEAD';
      } else {
        // Bundle needs a ref tip; raw SHAs give "Refusing to create empty bundle".
        rev = `refs/v5-bundle/tip-${to.slice(0, 12)}`;
        this.run(['update-ref', rev, to]);
      }
      this.run(['bundle', 'create', file, `${from}..${rev}`]);
      return new Uint8Array(readFileSync(file));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Create a commit on top of parentSha with arbitrary tree entries (for symlink/submodule fixtures). */
  commitWithEntries(parentSha: string, entries: Array<{ path: string; mode: string; content?: string; sha?: string }>, message: string): string {
    const indexDir = tempDir('v5-index-');
    const indexFile = path.join(indexDir, 'index');
    try {
      this.run(['read-tree', parentSha], { GIT_INDEX_FILE: indexFile });
      for (const entry of entries) {
        const blob = entry.sha ?? this.run(['hash-object', '-w', '--stdin'], {}, entry.content ?? '').stdout.trim();
        this.run(['update-index', '--add', '--cacheinfo', `${entry.mode},${blob},${entry.path}`], { GIT_INDEX_FILE: indexFile });
      }
      const tree = this.run(['write-tree'], { GIT_INDEX_FILE: indexFile }).stdout.trim();
      const commit = this.run(['commit-tree', tree, '-p', parentSha, '-m', message], {
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      }).stdout.trim();
      this.run(['update-ref', `refs/heads/probe-${commit.slice(0, 8)}`, commit]);
      return commit;
    } finally {
      rmSync(indexDir, { recursive: true, force: true });
    }
  }
}

export interface BundleFixture {
  fx: GitFixture;
  repoDir: string;
  baseSha: string;
  headSha: string;
  bundle: Uint8Array;
}

let bundleFixtureCache: BundleFixture | null = null;

/** One shared small repo + bundle: base commit -> feature commit touching src/a.ts. */
export function getBundleFixture(): BundleFixture {
  if (bundleFixtureCache) return bundleFixtureCache;
  const fx = new GitFixture();
  const baseSha = fx.head();
  const headSha = fx.commitFile('src/a.ts', 'export const a = 1;\n', 'feature a');
  const bundle = fx.bundle(baseSha, headSha);
  bundleFixtureCache = { fx, repoDir: fx.dir, baseSha, headSha, bundle };
  return bundleFixtureCache;
}

export interface CardBundle {
  cardId: string;
  headSha: string;
  scope: string[];
  bundle: Uint8Array;
}

const cardBundles = new Map<string, CardBundle>();

/** Per-card feature commit on top of the shared base, touching only src/cards/<cardId>/file.ts. */
export function cardBundle(cardId: string): CardBundle {
  let entry = cardBundles.get(cardId);
  if (!entry) {
    const fx = getBundleFixture();
    const rel = `src/cards/${cardId}/file.ts`;
    const headSha = fx.fx.commitWithEntries(
      fx.baseSha,
      [{ path: rel, mode: '100644', content: `export const card = '${cardId}';\n` }],
      `feature ${cardId}`,
    );
    entry = { cardId, headSha, scope: [`src/cards/${cardId}/**`], bundle: fx.fx.bundle(fx.baseSha, headSha) };
    cardBundles.set(cardId, entry);
  }
  return entry;
}

export function expectedMergeSha(payload: { pr_node_id: string; expected_head_oid: string; attempt?: number }): string {
  return sha256Hex(`merge:${payload.pr_node_id}:${payload.expected_head_oid}:${payload.attempt ?? 1}`).slice(0, 40);
}

/** In-memory fake GitHub for the outbox. Effects live outside the coordinator DB. */
export class FakeGitHub {
  calls: Array<{ action: string; dedupe_key: string; payload: Record<string, any> }> = [];
  effectCounts: Record<string, number> = {};
  pushedBranches = new Map<string, string>();
  prsByBranch = new Map<string, { pr_number: number; pr_node_id: string; url: string; head_sha: string }>();
  queue = new Map<string, { entry_id: string; head_sha: string; expected_merge_sha: string }>();
  closed = new Set<number>();
  accepted = new Map<number, string>();
  syncPr: { pr_number: number; pr_node_id: string; url: string; head_sha: string } | null = null;
  failOnce: Record<string, { status: 'retry' | 'rejected'; error: string; retryAfterMs?: number } | null> = {};
  private nextPr = 101;

  totalCalls(action: string): number {
    return this.calls.filter((call) => call.action === action).length;
  }

  handlers(): OutboxHandlers {
    const record = (action: string, payload: Record<string, any>, ctx: HandlerContext) => {
      this.calls.push({ action, dedupe_key: ctx.dedupe_key, payload: { ...payload } });
      this.effectCounts[action] = (this.effectCounts[action] ?? 0) + 1;
      const failed = this.failOnce[action];
      if (failed) {
        this.failOnce[action] = null;
        return failed;
      }
      return null;
    };
    const push: ActionHandler = {
      readBack: async (payload) =>
        this.pushedBranches.get(payload.branch) === payload.head_sha ? { status: 'done', result: { sha: payload.head_sha } } : { status: 'absent' },
      execute: async (payload, ctx) => {
        const failed = record('push_branch', payload, ctx);
        if (failed) return failed;
        this.pushedBranches.set(payload.branch, payload.head_sha);
        return { status: 'done', result: { sha: payload.head_sha } };
      },
    };
    const createPr: ActionHandler = {
      readBack: async (payload) => {
        const pr = this.prsByBranch.get(payload.head_branch);
        return pr && pr.head_sha === payload.head_sha ? { status: 'done', result: pr } : { status: 'absent' };
      },
      execute: async (payload, ctx) => {
        const failed = record('create_pr', payload, ctx);
        if (failed) return failed;
        const number = this.nextPr++;
        const pr = {
          pr_number: number,
          pr_node_id: `PR_${number}`,
          url: `https://github.com/COG-Projects/Tycoon3D/pull/${number}`,
          head_sha: payload.head_sha,
        };
        this.prsByBranch.set(payload.head_branch, pr);
        return { status: 'done', result: pr };
      },
    };
    const enqueue: ActionHandler = {
      readBack: async (payload) => {
        const entry = this.queue.get(payload.pr_node_id);
        return entry && entry.head_sha === payload.expected_head_oid
          ? { status: 'done', result: { queue_entry_id: entry.entry_id, expected_merge_sha: entry.expected_merge_sha } }
          : { status: 'absent' };
      },
      execute: async (payload, ctx) => {
        const failed = record('enqueue_pr', payload, ctx);
        if (failed) return failed;
        const entry = {
          entry_id: `MQ_${ctx.dedupe_key.slice(-10)}`,
          head_sha: payload.expected_head_oid,
          expected_merge_sha: expectedMergeSha(payload),
        };
        this.queue.set(payload.pr_node_id, entry);
        return { status: 'done', result: { queue_entry_id: entry.entry_id, expected_merge_sha: entry.expected_merge_sha } };
      },
    };
    const dequeue: ActionHandler = {
      readBack: async (payload) => (this.queue.has(payload.pr_node_id) ? { status: 'absent' } : { status: 'done', result: { removed: true } }),
      execute: async (payload, ctx) => {
        const failed = record('dequeue_pr', payload, ctx);
        if (failed) return failed;
        this.queue.delete(payload.pr_node_id);
        return { status: 'done', result: { removed: true } };
      },
    };
    const closePr: ActionHandler = {
      readBack: async (payload) => (this.closed.has(payload.pr_number) ? { status: 'done', result: { closed: true } } : { status: 'absent' }),
      execute: async (payload, ctx) => {
        const failed = record('close_pr', payload, ctx);
        if (failed) return failed;
        this.closed.add(payload.pr_number);
        return { status: 'done', result: { closed: true } };
      },
    };
    const sync: ActionHandler = {
      readBack: async (payload) =>
        this.syncPr && this.syncPr.head_sha === payload.head_sha ? { status: 'done', result: this.syncPr } : { status: 'absent' },
      execute: async (payload, ctx) => {
        const failed = record('sync_pr', payload, ctx);
        if (failed) return failed;
        const number = this.nextPr++;
        const pr = { pr_number: number, pr_node_id: `PR_sync_${number}`, url: `https://github.com/COG-Projects/Tycoon3D/pull/${number}`, head_sha: payload.head_sha };
        this.syncPr = pr;
        return { status: 'done', result: pr };
      },
    };
    const accept: ActionHandler = {
      readBack: async (payload) =>
        this.accepted.get(payload.pr_number) === payload.merge_commit_sha
          ? { status: 'done', result: { merge_commit_sha: payload.merge_commit_sha } }
          : { status: 'absent' },
      execute: async (payload, ctx) => {
        const failed = record('accept_card', payload, ctx);
        if (failed) return failed;
        this.accepted.set(payload.pr_number, payload.merge_commit_sha);
        return { status: 'done', result: { merge_commit_sha: payload.merge_commit_sha } };
      },
    };
    return { push_branch: push, create_pr: createPr, enqueue_pr: enqueue, dequeue_pr: dequeue, close_pr: closePr, sync_pr: sync, accept_card: accept };
  }
}

export interface CrashControl {
  before: string | null;
  after: string | null;
}

export interface Env {
  c: Coordinator;
  fake: FakeGitHub;
  clock: ReturnType<typeof makeClock>;
  dir: string;
  dbPath: string;
  repoDir: string;
  crash: CrashControl;
  setCrash(mode: { before?: string | null; after?: string | null }): void;
  close(): void;
}

export function makeEnv(
  opts: {
    dbPath?: string;
    instanceId?: string;
    takeover?: boolean;
    handlers?: OutboxHandlers;
    reviewReader?: ReviewPacketReader;
    fake?: FakeGitHub;
    clock?: ReturnType<typeof makeClock>;
    now?: () => number;
    crash?: CrashControl;
    repoDir?: string;
  } = {},
): Env {
  const fx = getBundleFixture();
  const dir = opts.dbPath ? path.dirname(opts.dbPath) : tempDir('v5-coord-');
  const dbPath = opts.dbPath ?? path.join(dir, 'coordinator.db');
  const clock = opts.clock ?? makeClock();
  const fake = opts.fake ?? new FakeGitHub();
  const crash: CrashControl = opts.crash ?? { before: null, after: null };
  const handlers = opts.handlers ?? fake.handlers();
  const c = new Coordinator({
    dbPath,
    instanceId: opts.instanceId ?? 'coord-1',
    now: opts.now ?? clock.now,
    takeover: opts.takeover,
    handlers,
    ...(opts.reviewReader ? { reviewReader: opts.reviewReader } : {}),
    repoDir: opts.repoDir ?? fx.repoDir,
    bundleDir: path.join(dir, 'bundles'),
    testHooks: {
      beforeExecute: (row) => {
        if (crash.before === row.action) throw new SimulatedCrash(`before ${row.action}`);
      },
      afterExecute: (row) => {
        if (crash.after === row.action) throw new SimulatedCrash(`after ${row.action}`);
      },
    },
  });
  return {
    c,
    fake,
    clock,
    dir,
    dbPath,
    repoDir: fx.repoDir,
    crash,
    setCrash(mode) {
      crash.before = mode.before ?? null;
      crash.after = mode.after ?? null;
    },
    close() {
      try {
        c.close();
      } catch {
        // Already closed or fenced.
      }
    },
  };
}

export function seedSlots(c: Coordinator): { worker: string; worker2: string; worker3: string; worker4: string; reviewer: string; reviewer2: string; reviewer3: string } {
  const tokens: Record<string, string> = {};
  for (const id of [WORKER, WORKER2, WORKER3, WORKER4]) tokens[id] = c.addSlot({ id, role: 'worker' }).token;
  for (const id of [REVIEWER, REVIEWER2, REVIEWER3]) tokens[id] = c.addSlot({ id, role: 'reviewer' }).token;
  return {
    worker: tokens[WORKER]!,
    worker2: tokens[WORKER2]!,
    worker3: tokens[WORKER3]!,
    worker4: tokens[WORKER4]!,
    reviewer: tokens[REVIEWER]!,
    reviewer2: tokens[REVIEWER2]!,
    reviewer3: tokens[REVIEWER3]!,
  };
}

export function seedManifest(c: Coordinator, hash = 'sha256:manifest-v1'): string {
  const result = c.approveGateManifest({ 'package.json': hash, 'scripts/check.ts': hash, 'playwright.config.ts': hash }, 'owner');
  return result.digest;
}

export async function driveToInReview(
  env: Env,
  cardId: string,
  opts: { worker?: string; scope?: string[]; title?: string } = {},
): Promise<{ card: any; claim: any; bundle: CardBundle; baseSha: string }> {
  const cb = cardBundle(cardId);
  const fx = getBundleFixture();
  const worker = opts.worker ?? WORKER;
  env.c.addCard({ id: cardId, scope: opts.scope ?? cb.scope, title: opts.title ?? cardId });
  const claim = env.c.claimCard(worker, cardId);
  env.c.pushBundle(worker, claim.claim_id, { bundle: cb.bundle, baseSha: fx.baseSha, headSha: cb.headSha });
  await env.c.dispatchOutbox();
  env.c.submitClaim(worker, claim.claim_id, { headSha: cb.headSha, title: cardId });
  await env.c.dispatchOutbox();
  return { card: env.c.cardView(cardId), claim, bundle: cb, baseSha: fx.baseSha };
}

export function approveCard(env: Env, cardId: string, reviewer = REVIEWER): any {
  const cb = cardBundle(cardId);
  const review = env.c.claimReview(reviewer, cardId);
  const card = env.c.cardView(cardId);
  env.c.approveReview(reviewer, review.review_id, {
    headSha: cb.headSha,
    scopeDigest: card.scope_digest,
    manifestDigest: env.c.getMetaValue('gate_manifest_digest'),
  });
  return review;
}

export async function driveToQueued(
  env: Env,
  cardId: string,
  opts: { worker?: string; reviewer?: string } = {},
): Promise<any> {
  const cb = cardBundle(cardId);
  await driveToInReview(env, cardId, { worker: opts.worker });
  approveCard(env, cardId, opts.reviewer ?? REVIEWER);
  env.c.requestEnqueue(cardId, { ciGateGreen: true, ciHeadSha: cb.headSha });
  await env.c.dispatchOutbox();
  return env.c.getPr(cardId);
}

export async function driveToChanges(
  env: Env,
  cardId: string,
  opts: { worker?: string; reviewer?: string } = {},
): Promise<any> {
  const worker = opts.worker ?? WORKER;
  const reviewer = opts.reviewer ?? REVIEWER;
  await driveToInReview(env, cardId, { worker });
  const review = env.c.claimReview(reviewer, cardId);
  env.c.requestChangesReview(reviewer, review.review_id, { note: 'please fix' });
  await env.c.dispatchOutbox();
  return env.c.cardView(cardId);
}

export async function driveToAccepted(
  env: Env,
  cardId: string,
  opts: { worker?: string; reviewer?: string } = {},
): Promise<any> {
  const pr = await driveToQueued(env, cardId, opts);
  env.c.observeMerge(cardId, { mergeCommitSha: pr.expected_merge_sha });
  await env.c.dispatchOutbox();
  return env.c.getPr(cardId);
}

export function latestSeq(c: Coordinator): number {
  const row = c.db.query('SELECT COALESCE(MAX(seq), 0) AS m FROM events').get() as { m: number };
  return Number(row.m);
}

export function expectCoordinatorError(fn: () => unknown, code: string): any {
  try {
    fn();
  } catch (error: any) {
    if (error?.code !== code) {
      throw new Error(`expected error code ${code}, got ${error?.code ?? error?.message ?? error}`);
    }
    return error;
  }
  throw new Error(`expected error code ${code}, but no error was thrown`);
}
