// Worker slot loop (C6 part 3, PLAN 5.4): wait -> claim -> fresh worktree ->
// work -> commit -> bundle -> push -> submit -> cleanup. Runs on a worker PC;
// the `work` callback (or --work-cmd in the CLI) edits the fresh worktree, runs
// focused tests and commits. The coordinator wakes waiters with
// `card.claimable` events; the loop never falls back to local state.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClaimWorktree } from './worktrees';
import type { WorkerWorktrees } from './worker';

export interface WorkerEvent {
  seq: number;
  target: string;
  type: string;
  payload: Record<string, any>;
  created_at: number;
}

export interface WorkerClaimView {
  claim_id: number;
  card_id: string;
  slot_id: string;
  epoch: number;
  state: string;
  branch: string;
  base_branch: string;
  base_sha: string | null;
  head_sha: string | null;
  pushed_head_sha: string | null;
  lease_expires_at: number | null;
  scope: string[];
  scope_digest: string;
  [key: string]: any;
}

/** The subset of CoordinatorClient the worker loop calls (PLAN 5.4 / CONTRACT route table). */
export interface WorkerClientPort {
  slotHeartbeat(idempotencyKey?: string): Promise<any>;
  waitEvents(
    cursor?: number,
    timeoutMs?: number,
    opts?: { claimable?: boolean },
  ): Promise<{ events: WorkerEvent[]; cursor: number; timed_out?: boolean }>;
  claimCard(cardId: string, idempotencyKey?: string): Promise<WorkerClaimView>;
  heartbeatClaim(claimId: number, idempotencyKey?: string): Promise<any>;
  releaseClaim(claimId: number, idempotencyKey?: string): Promise<any>;
  pushBundle(claimId: number, input: { bundle: Uint8Array; baseSha: string; headSha: string }, idempotencyKey?: string): Promise<any>;
  submitClaim(
    claimId: number,
    input: { head_sha: string; title?: string; body?: string; base_branch?: string },
    idempotencyKey?: string,
  ): Promise<any>;
}

export interface WorkerWorkContext {
  slotId: string;
  cardId: string;
  claim: WorkerClaimView;
  worktree: ClaimWorktree;
  /** Aborted when the claim lease is lost, the session is lost, or the loop stops. */
  signal: AbortSignal;
}

export interface WorkerWorkResult {
  title?: string;
  body?: string;
}

export type WorkerWorkFn = (context: WorkerWorkContext) => Promise<WorkerWorkResult | void> | WorkerWorkResult | void;

export type WorkerLoopErrorCode =
  | 'GIT_FAILED'
  | 'NO_BASE'
  | 'BUNDLE_FAILED'
  | 'WORKTREE_DIRTY'
  | 'WORKTREE_EXISTS'
  | 'WORKTREE_MISSING'
  | 'NO_COMMIT'
  | 'PUSH_FAILED'
  | 'PUSH_TIMEOUT'
  | 'LEASE_LOST'
  | 'SESSION_LOST'
  | 'ABORTED';

export class WorkerLoopError extends Error {
  readonly code: WorkerLoopErrorCode;

  constructor(code: WorkerLoopErrorCode, message: string) {
    super(message);
    this.name = 'WorkerLoopError';
    this.code = code;
  }
}

export interface WorkerLoopOptions {
  slotId: string;
  client: WorkerClientPort;
  worktrees: WorkerWorktrees;
  /** Local checkout used for git commands (defaults to the worktrees manager repoDir). */
  repoDir?: string;
  work: WorkerWorkFn;
  /** Overrides the base commit resolution for a granted claim. */
  resolveBaseSha?: (claim: WorkerClaimView) => Promise<string> | string;
  /** Best-effort `git fetch origin <base>` before resolving origin/<base>. Default true. */
  fetchBase?: boolean;
  /** Slide the claim lease while `work` runs. Default 60 s (PLAN 5.3). */
  heartbeatIntervalMs?: number;
  /** Refresh the slot session heartbeat while the loop runs. Default 30 s. */
  sessionHeartbeatIntervalMs?: number;
  /** How long to wait for `claim.pushed` after uploading a bundle. Default 120 s. */
  pushTimeoutMs?: number;
  /** Long-poll timeout for `wait`. Default 25 s (server maximum 60 s). */
  waitTimeoutMs?: number;
  onLog?: (line: string) => void;
}

export interface RunOptions {
  signal?: AbortSignal;
  maxClaims?: number;
}

export interface RunSummary {
  claims: number;
  submitted: number;
}

export interface CompleteClaimResult {
  headSha: string;
  submitted: any;
  worktree: ClaimWorktree;
}

const CLAIM_RETRY_CODES = new Set(['NOT_OWNER', 'SCOPE_CONFLICT', 'AT_CAPACITY', 'CARD_STATE', 'NOT_FOUND']);
const SHA_RE = /^[0-9a-f]{40}$/;

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.length > 0 ? code : 'ERROR';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(args: string[], cwd: string, timeoutMs = 120_000): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('git', ['-c', 'core.hooksPath=', '-c', 'advice.detachedHead=false', ...args], {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw new WorkerLoopError('GIT_FAILED', `git ${args[0] ?? ''} failed: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function gitOut(args: string[], cwd: string): string {
  const result = runGit(args, cwd);
  if (result.status !== 0) {
    throw new WorkerLoopError('GIT_FAILED', `git ${args[0] ?? ''} failed: ${(result.stderr || result.stdout).trim() || `exit ${result.status}`}`);
  }
  return result.stdout.trim();
}

/** HEAD commit SHA of a worktree. */
export function worktreeHead(worktreePath: string): string {
  const sha = gitOut(['rev-parse', 'HEAD'], worktreePath).toLowerCase();
  if (!SHA_RE.test(sha)) throw new WorkerLoopError('GIT_FAILED', `unexpected HEAD SHA in ${worktreePath}`);
  return sha;
}

/** True when the worktree has no uncommitted or untracked changes. */
export function isWorktreeClean(worktreePath: string): boolean {
  return gitOut(['status', '--porcelain'], worktreePath).length === 0;
}

/** Build a git bundle of `baseSha..HEAD` from a claim worktree (at most 25 MiB checked by the coordinator). */
export function createClaimBundle(worktreePath: string, baseSha: string, headSha: string): Uint8Array {
  const base = String(baseSha).toLowerCase();
  const head = String(headSha).toLowerCase();
  if (!SHA_RE.test(base) || !SHA_RE.test(head)) {
    throw new WorkerLoopError('BUNDLE_FAILED', 'base and head must be 40-character commit SHAs');
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'v5-claim-bundle-'));
  try {
    const bundleFile = path.join(tmpDir, 'claim.bundle');
    const created = runGit(['bundle', 'create', bundleFile, `${base}..HEAD`], worktreePath);
    if (created.status !== 0) {
      throw new WorkerLoopError('BUNDLE_FAILED', `git bundle create failed: ${(created.stderr || created.stdout).trim() || `exit ${created.status}`}`);
    }
    return new Uint8Array(readFileSync(bundleFile));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Base commit for a new claim worktree: the claim's base when the coordinator
 * already knows it, else origin/<base_branch> (best-effort fetch), else the
 * local <base_branch>. Never returns a non-SHA value.
 */
export function resolveClaimBase(
  repoDir: string,
  claim: Pick<WorkerClaimView, 'base_sha' | 'base_branch'>,
  opts: { fetch?: boolean } = {},
): string {
  if (typeof claim.base_sha === 'string' && SHA_RE.test(claim.base_sha.toLowerCase())) return claim.base_sha.toLowerCase();
  const branchRaw = typeof claim.base_branch === 'string' && claim.base_branch.length > 0 ? claim.base_branch : 'main';
  if (!/^[A-Za-z0-9._/-]+$/.test(branchRaw) || branchRaw.startsWith('-') || branchRaw.includes('..')) {
    throw new WorkerLoopError('NO_BASE', `unsafe base branch name: ${branchRaw}`);
  }
  if (opts.fetch !== false) {
    // Best effort: an offline worker uses the refs it already has.
    try {
      runGit(['fetch', '--no-tags', 'origin', branchRaw], repoDir, 30_000);
    } catch {
      // Ignore network or missing-remote errors; the ref check below decides.
    }
  }
  for (const ref of [`origin/${branchRaw}^{commit}`, `${branchRaw}^{commit}`]) {
    const result = runGit(['rev-parse', '--verify', '--quiet', ref], repoDir);
    if (result.status !== 0) continue;
    const sha = result.stdout.trim().toLowerCase();
    if (SHA_RE.test(sha)) return sha;
  }
  throw new WorkerLoopError('NO_BASE', `cannot resolve base ${branchRaw} in ${repoDir}; fetch origin or pass an explicit base`);
}

interface Candidate {
  cardId: string;
  priority: number;
}

/**
 * One worker slot's event-driven loop. It keeps its own event cursor, claims
 * only cards the coordinator announced (`card.claimable` or its own
 * `card.changes`), prepares a fresh worktree per claim, heartbeats the lease
 * while the work step runs, uploads the bundle, waits for the push, submits,
 * and removes the worktree on submit, failure or lease loss.
 */
export class WorkerLoop {
  readonly slotId: string;
  readonly repoDir: string;
  private readonly client: WorkerClientPort;
  private readonly worktrees: WorkerWorktrees;
  private readonly work: WorkerWorkFn;
  private readonly resolveBaseSha: ((claim: WorkerClaimView) => Promise<string> | string) | null;
  private readonly fetchBase: boolean;
  private readonly heartbeatIntervalMs: number;
  private readonly sessionHeartbeatIntervalMs: number;
  private readonly pushTimeoutMs: number;
  private readonly waitTimeoutMs: number;
  private readonly log: (line: string) => void;
  private cursor = 0;
  private candidates: Candidate[] = [];
  private pendingEvents: WorkerEvent[] = [];

  constructor(options: WorkerLoopOptions) {
    if (!options.worktrees || options.worktrees.slotId !== options.slotId) {
      throw new Error('WorkerLoop slotId must match the Worktrees manager slot');
    }
    this.slotId = options.slotId;
    this.client = options.client;
    this.worktrees = options.worktrees;
    this.repoDir = path.resolve(options.repoDir ?? options.worktrees.repoDir);
    this.work = options.work;
    this.resolveBaseSha = options.resolveBaseSha ?? null;
    this.fetchBase = options.fetchBase !== false;
    this.heartbeatIntervalMs = Math.max(1, options.heartbeatIntervalMs ?? 60_000);
    this.sessionHeartbeatIntervalMs = Math.max(1, options.sessionHeartbeatIntervalMs ?? 30_000);
    this.pushTimeoutMs = Math.max(1, options.pushTimeoutMs ?? 120_000);
    this.waitTimeoutMs = Math.max(1, Math.min(60_000, options.waitTimeoutMs ?? 25_000));
    this.log = options.onLog ?? (() => {});
  }

  /** Last event sequence consumed from the coordinator (diagnostic only; the cursor is not persisted). */
  position(): number {
    return this.cursor;
  }

  private ingestEvents(events: readonly WorkerEvent[]): void {
    for (const event of events) {
      if (!event || typeof event.type !== 'string') continue;
      const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
      const cardId = typeof payload.card_id === 'string' ? payload.card_id : '';
      if (!cardId) continue;
      if (event.type === 'card.claimable') {
        this.candidates.push({ cardId, priority: 1 });
      } else if (event.type === 'card.changes') {
        // The slot-targeted copy marks this slot's own changes card (preferred).
        const own = event.target === `slot:${this.slotId}`;
        this.candidates.push({ cardId, priority: own ? 0 : 2 });
      }
    }
  }

  private takeCandidates(): string[] {
    if (this.pendingEvents.length > 0) {
      this.ingestEvents(this.pendingEvents.splice(0, this.pendingEvents.length));
    }
    const ordered = this.candidates
      .map((entry, index) => ({ ...entry, index }))
      .sort((a, b) => a.priority - b.priority || a.index - b.index);
    this.candidates = [];
    const seen = new Set<string>();
    const cards: string[] = [];
    for (const entry of ordered) {
      if (seen.has(entry.cardId)) continue;
      seen.add(entry.cardId);
      cards.push(entry.cardId);
    }
    return cards;
  }

  /**
   * Wait for the next claimable card event, then claim it. Returns null when
   * the signal is aborted. Claim errors that mean "not this card any more"
   * (first refusal, scope conflict, capacity, stale state) skip to the next
   * candidate; fail-closed errors (auth, protocol, network) are thrown.
   */
  async nextClaim(signal?: AbortSignal): Promise<WorkerClaimView | null> {
    for (;;) {
      if (signal?.aborted) return null;
      const cards = this.takeCandidates();
      for (const cardId of cards) {
        if (signal?.aborted) return null;
        try {
          const claim = await this.client.claimCard(cardId);
          this.log(`claimed ${cardId}: claim=${claim.claim_id} epoch=${claim.epoch} branch=${claim.branch}`);
          return claim;
        } catch (error) {
          const code = codeOf(error);
          if (CLAIM_RETRY_CODES.has(code)) {
            this.log(`claim ${cardId} skipped (${code})`);
            continue;
          }
          throw error;
        }
      }
      const batch = await this.client.waitEvents(this.cursor, this.waitTimeoutMs);
      const nextCursor = Number(batch?.cursor);
      if (Number.isFinite(nextCursor) && nextCursor > this.cursor) this.cursor = nextCursor;
      this.ingestEvents(Array.isArray(batch?.events) ? batch.events : []);
    }
  }

  /**
   * Run one granted claim to completion: fresh worktree, work step with lease
   * heartbeat, clean-commit check, bundle upload, wait for `claim.pushed`,
   * submit, then remove the worktree. On any failure the claim is released
   * (best effort) and the worktree is removed before the error is rethrown.
   */
  async completeClaim(claim: WorkerClaimView, signal?: AbortSignal): Promise<CompleteClaimResult> {
    let baseSha: string;
    let worktree: ClaimWorktree;
    try {
      baseSha = await this.resolveBase(claim);
      worktree = this.worktrees.prepare({
        claimId: claim.claim_id,
        cardId: claim.card_id,
        epoch: claim.epoch,
        branch: claim.branch,
        baseSha,
      });
      // Keep this claim's worktree and remove leftovers from earlier runs.
      this.worktrees.reconcile([{ claimId: claim.claim_id, epoch: claim.epoch }]);
    } catch (error) {
      this.log(`claim ${claim.claim_id} (${claim.card_id}) could not prepare: ${codeOf(error)} ${messageOf(error)}`);
      await this.cleanupFailedClaim(claim);
      throw error;
    }
    this.log(`worktree ready for ${claim.card_id}: ${worktree.path} (base ${baseSha.slice(0, 12)})`);

    const claimAbort = new AbortController();
    const workAbort = new AbortController();
    const linkSignal = (source?: AbortSignal): void => {
      if (!source) return;
      if (source.aborted) {
        workAbort.abort(source.reason);
        return;
      }
      source.addEventListener('abort', () => workAbort.abort(source.reason), { once: true });
    };
    linkSignal(signal);
    linkSignal(claimAbort.signal);

    let leaseError: WorkerLoopError | null = null;
    let heartbeatBusy = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    const stopHeartbeat = (): void => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };
    const heartbeatOnce = async (): Promise<void> => {
      if (heartbeatBusy || leaseError) return;
      heartbeatBusy = true;
      try {
        await this.client.heartbeatClaim(claim.claim_id);
      } catch (error) {
        leaseError = new WorkerLoopError('LEASE_LOST', `claim ${claim.claim_id} heartbeat failed (${codeOf(error)}): ${messageOf(error)}`);
        claimAbort.abort(leaseError);
      } finally {
        heartbeatBusy = false;
      }
    };
    heartbeatTimer = setInterval(() => void heartbeatOnce(), this.heartbeatIntervalMs);
    (heartbeatTimer as { unref?: () => void }).unref?.();

    try {
      const workResult =
        (await this.work({
          slotId: this.slotId,
          cardId: claim.card_id,
          claim,
          worktree,
          signal: workAbort.signal,
        })) ?? {};
      if (leaseError) throw leaseError;
      if (signal?.aborted) throw new WorkerLoopError('ABORTED', 'worker loop stopped while the work step ran');
      if (workAbort.signal.aborted) throw new WorkerLoopError('LEASE_LOST', 'claim lease was lost while the work step ran');

      if (!isWorktreeClean(worktree.path)) {
        throw new WorkerLoopError('WORKTREE_DIRTY', `worktree ${worktree.path} has uncommitted changes; commit before submit`);
      }
      const headSha = worktreeHead(worktree.path);
      if (headSha === baseSha) {
        throw new WorkerLoopError('NO_COMMIT', `the work step did not create a commit on top of base ${baseSha.slice(0, 12)}`);
      }
      const bundle = createClaimBundle(worktree.path, baseSha, headSha);
      const queued = await this.client.pushBundle(claim.claim_id, { bundle, baseSha, headSha });
      this.log(`push queued: claim=${claim.claim_id} head=${headSha.slice(0, 12)} outbox=${queued?.outbox_id ?? '?'}`);
      await this.waitForPushed(claim, headSha, signal, () => leaseError);
      if (leaseError) throw leaseError;
      if (signal?.aborted) throw new WorkerLoopError('ABORTED', 'worker loop stopped while waiting for the push');

      const submitted = await this.client.submitClaim(claim.claim_id, {
        head_sha: headSha,
        ...(typeof workResult.title === 'string' && workResult.title.length > 0 ? { title: workResult.title } : {}),
        ...(workResult.body !== undefined ? { body: workResult.body } : {}),
      });
      stopHeartbeat();
      this.log(`submitted ${claim.card_id}: state=${submitted?.state ?? 'in_review'} head=${headSha.slice(0, 12)}`);
      try {
        this.worktrees.finish(claim.claim_id, claim.epoch);
        this.worktrees.reconcile([]);
      } catch (cleanupError) {
        this.log(`worktree cleanup after submit failed: ${messageOf(cleanupError)}`);
      }
      return { headSha, submitted, worktree };
    } catch (error) {
      stopHeartbeat();
      this.log(`claim ${claim.claim_id} (${claim.card_id}) failed: ${codeOf(error)} ${messageOf(error)}`);
      await this.cleanupFailedClaim(claim);
      throw error;
    }
  }

  /** Release the claim (best effort) and remove its worktree after a failure. */
  private async cleanupFailedClaim(claim: WorkerClaimView): Promise<void> {
    this.log(`releasing claim ${claim.claim_id} and removing its worktree`);
    try {
      const release = await this.client.releaseClaim(claim.claim_id);
      if (release && release.released === false) {
        this.log(`release of claim ${claim.claim_id} is pending the in-flight push; the coordinator quarantines it when the push ends`);
      }
    } catch {
      // Lease lost, already submitted, or stale epoch: the claim is not ours to end.
    }
    try {
      this.worktrees.finish(claim.claim_id, claim.epoch);
    } catch (cleanupError) {
      this.log(`worktree cleanup failed: ${messageOf(cleanupError)}`);
    }
    try {
      this.worktrees.reconcile([]);
    } catch (cleanupError) {
      this.log(`worktree reconcile failed: ${messageOf(cleanupError)}`);
    }
  }

  /**
   * Run the slot loop: clean leftovers, keep the session online, then repeat
   * wait -> claim -> complete until the signal aborts or maxClaims is reached.
   * A session heartbeat failure stops the loop fail-closed (SESSION_LOST).
   */
  async run(opts: RunOptions = {}): Promise<RunSummary> {
    const external = opts.signal;
    const controller = new AbortController();
    const externalAborted = (): boolean => Boolean(external?.aborted);
    const onExternalAbort = (): void => controller.abort(external?.reason);
    if (external) {
      if (external.aborted) controller.abort(external.reason);
      else external.addEventListener('abort', onExternalAbort, { once: true });
    }
    let sessionError: WorkerLoopError | null = null;
    const summary: RunSummary = { claims: 0, submitted: 0 };
    this.worktrees.reconcile([]);

    let sessionBusy = false;
    const sessionOnce = async (): Promise<void> => {
      if (sessionBusy || sessionError) return;
      sessionBusy = true;
      try {
        await this.client.slotHeartbeat();
      } catch (error) {
        sessionError = new WorkerLoopError('SESSION_LOST', `slot heartbeat failed (${codeOf(error)}): ${messageOf(error)}; stopping the worker loop`);
        if (!controller.signal.aborted) controller.abort(sessionError);
      } finally {
        sessionBusy = false;
      }
    };
    await sessionOnce();
    const sessionTimer = setInterval(() => void sessionOnce(), this.sessionHeartbeatIntervalMs);
    (sessionTimer as { unref?: () => void }).unref?.();

    try {
      while (!controller.signal.aborted && !sessionError && (opts.maxClaims === undefined || summary.claims < opts.maxClaims)) {
        const claim = await this.nextClaim(controller.signal);
        if (!claim) break;
        summary.claims += 1;
        try {
          await this.completeClaim(claim, controller.signal);
          summary.submitted += 1;
        } catch (error) {
          if (sessionError) throw sessionError;
          if (error instanceof WorkerLoopError && error.code === 'ABORTED' && externalAborted()) break;
          throw error;
        }
      }
      if (sessionError) throw sessionError;
      return summary;
    } finally {
      clearInterval(sessionTimer);
      if (external) external.removeEventListener('abort', onExternalAbort);
    }
  }

  private async resolveBase(claim: WorkerClaimView): Promise<string> {
    if (this.resolveBaseSha) {
      const sha = String(await this.resolveBaseSha(claim)).toLowerCase();
      if (!SHA_RE.test(sha)) throw new WorkerLoopError('NO_BASE', `base SHA for ${claim.card_id} is not a 40-character commit SHA`);
      return sha;
    }
    return resolveClaimBase(this.repoDir, claim, { fetch: this.fetchBase });
  }

  private async waitForPushed(
    claim: WorkerClaimView,
    headSha: string,
    signal: AbortSignal | undefined,
    leaseError: () => WorkerLoopError | null,
  ): Promise<void> {
    const deadline = Date.now() + this.pushTimeoutMs;
    for (;;) {
      if (signal?.aborted) throw new WorkerLoopError('ABORTED', 'worker loop stopped while waiting for the push');
      const lost = leaseError();
      if (lost) throw lost;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new WorkerLoopError('PUSH_TIMEOUT', `push for claim ${claim.claim_id} did not finish within ${this.pushTimeoutMs} ms`);
      }
      const timeoutMs = Math.max(1, Math.min(this.waitTimeoutMs, remaining));
      // Park for events only: never pull claimable cards while a push is pending.
      const batch = await this.client.waitEvents(this.cursor, timeoutMs, { claimable: false });
      const events = Array.isArray(batch?.events) ? batch.events : [];
      const nextCursor = Number(batch?.cursor);
      if (Number.isFinite(nextCursor) && nextCursor > this.cursor) this.cursor = nextCursor;
      for (let i = 0; i < events.length; i += 1) {
        const event = events[i]!;
        const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
        const ours = Number(payload.claim_id) === Number(claim.claim_id);
        if (ours && event.type === 'claim.pushed') {
          this.stashCardEvents(events.slice(i + 1));
          const pushedHead = String(payload.head_sha ?? '').toLowerCase();
          if (pushedHead === headSha) return;
          throw new WorkerLoopError('PUSH_FAILED', `push finished at ${pushedHead || 'unknown head'}, expected ${headSha}`);
        }
        if (ours && event.type === 'claim.push_failed') {
          this.stashCardEvents(events.slice(i + 1));
          throw new WorkerLoopError('PUSH_FAILED', String(payload.error ?? 'push failed'));
        }
        if (ours && (event.type === 'claim.expired' || event.type === 'claim.released' || event.type === 'claim.quarantined')) {
          this.stashCardEvents(events.slice(i + 1));
          throw new WorkerLoopError('LEASE_LOST', `claim ${claim.claim_id} ended while the push was in flight (${event.type})`);
        }
        this.stashCardEvents([event]);
      }
    }
  }

  /** Keep card events for the next claim search (the cursor has moved past them). */
  private stashCardEvents(events: readonly WorkerEvent[]): void {
    for (const event of events) {
      const payload = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
      if (typeof payload.card_id !== 'string' || payload.card_id.length === 0) continue;
      if (event.type === 'card.claimable' || event.type === 'card.changes' || event.type === 'card.blocked') {
        this.pendingEvents.push(event);
      }
    }
  }
}
