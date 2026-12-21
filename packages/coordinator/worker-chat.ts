// Chat-oriented worker helper (C7 pre-pilot): one-shot commands a chat slot
// runs between its own edits instead of the --work-cmd loop in worker run.
// Wait -> claim (fresh worktree) -> heartbeat -> submit (bundle, push, wait,
// submit, cleanup) -> release. Each call is stateless: the coordinator is the
// only source of truth, and the worktree is named from card, epoch and claim.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { cardBranchName, worktreePathForClaim, type ClaimWorktree } from './worktrees';
import { parseClaimWorktreeName, type WorkerWorktrees } from './worker';
import {
  WorkerLoopError,
  createClaimBundle,
  isWorktreeClean,
  resolveClaimBase,
  worktreeHead,
  type WorkerClaimView,
  type WorkerClientPort,
} from './worker-loop';

const SHA_RE = /^[0-9a-f]{40}$/;
const CLAIM_ENDED_CODES = new Set(['CARD_STATE', 'STALE_EPOCH', 'LEASE_EXPIRED']);

export interface ChatWorkerOptions {
  slotId: string;
  client: WorkerClientPort;
  worktrees: WorkerWorktrees;
  /** Local checkout used for git commands (defaults to the worktrees manager repoDir). */
  repoDir?: string;
  /** Best-effort `git fetch origin <base>` before resolving the base. Default true. */
  fetchBase?: boolean;
  /** Long-poll timeout while waiting for the push event. Default 25 s (max 60 s). */
  waitTimeoutMs?: number;
  /** How long submit waits for `claim.pushed`. Default 120 s. */
  pushTimeoutMs?: number;
  onLog?: (line: string) => void;
}

export interface ChatHeartbeatResult {
  slot_id: string;
  claim_id: number | null;
  session_heartbeat: number | null;
  lease_expires_at: number | null;
  warning_at: number | null;
}

export interface ChatClaimContext {
  slot_id: string;
  card_id: string;
  claim_id: number;
  epoch: number;
  branch: string;
  base_branch: string;
  base_sha: string;
  worktree: string;
  scope: string[];
  scope_digest: string;
  lease_expires_at: number | null;
  /** Same V5_* names the worker run work command gets. */
  env: Record<string, string>;
}

export interface ChatSubmitInput {
  claimId: number;
  cardId: string;
  epoch: number;
  title?: string;
  body?: string;
  /** Base branch name when --base-ref was used for the claim (default main). */
  baseRef?: string;
  /** Explicit base commit SHA (from worker claim output) instead of deriving it. */
  baseSha?: string;
}

export interface ChatSubmitResult {
  slot_id: string;
  card_id: string;
  claim_id: number;
  epoch: number;
  branch: string;
  head_sha: string;
  base_sha: string;
  state: string;
  pull_request_id: number | null;
  outbox_id: number | null;
  worktree_removed: boolean;
}

export interface ChatReleaseResult {
  slot_id: string;
  claim_id: number;
  released: boolean;
  already_ended: boolean;
  pending_push: boolean;
  quarantined: boolean;
  worktree_removed: boolean;
}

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

/** Refresh the slot session and, when given, the claim lease. Fails closed on any error. */
export async function heartbeatWorker(client: WorkerClientPort, claimId?: number): Promise<ChatHeartbeatResult> {
  const session = await client.slotHeartbeat();
  const slotId = typeof session?.slot_id === 'string' ? session.slot_id : '';
  if (claimId === undefined) {
    return {
      slot_id: slotId,
      claim_id: null,
      session_heartbeat: session?.session_heartbeat ?? null,
      lease_expires_at: null,
      warning_at: null,
    };
  }
  const claim = await client.heartbeatClaim(claimId);
  return {
    slot_id: slotId || String(claim?.slot_id ?? ''),
    claim_id: claimId,
    session_heartbeat: session?.session_heartbeat ?? null,
    lease_expires_at: claim?.lease_expires_at ?? null,
    warning_at: claim?.warning_at ?? null,
  };
}

export class ChatWorker {
  readonly slotId: string;
  readonly repoDir: string;
  private readonly client: WorkerClientPort;
  private readonly worktrees: WorkerWorktrees;
  private readonly fetchBase: boolean;
  private readonly waitTimeoutMs: number;
  private readonly pushTimeoutMs: number;
  private readonly log: (line: string) => void;

  constructor(options: ChatWorkerOptions) {
    if (!options.worktrees || options.worktrees.slotId !== options.slotId) {
      throw new Error('ChatWorker slotId must match the Worktrees manager slot');
    }
    this.slotId = options.slotId;
    this.client = options.client;
    this.worktrees = options.worktrees;
    this.repoDir = path.resolve(options.repoDir ?? options.worktrees.repoDir);
    this.fetchBase = options.fetchBase !== false;
    this.waitTimeoutMs = Math.max(1, Math.min(60_000, options.waitTimeoutMs ?? 25_000));
    this.pushTimeoutMs = Math.max(1, options.pushTimeoutMs ?? 120_000);
    this.log = options.onLog ?? (() => {});
  }

  /** Worktree directories currently on disk for this slot. */
  private pendingWorktrees(): string[] {
    const slotDir = this.worktrees.slotDir();
    if (!existsSync(slotDir)) return [];
    const names: string[] = [];
    for (const entry of readdirSync(slotDir, { withFileTypes: true })) {
      if (entry.isDirectory() && parseClaimWorktreeName(entry.name)) names.push(entry.name);
    }
    return names.sort();
  }

  private worktreePathFor(input: { cardId: string; epoch: number; claimId: number }): string {
    return worktreePathForClaim({
      root: this.worktrees.root,
      pc: this.worktrees.pc,
      slotId: this.worktrees.slotId,
      cardId: input.cardId,
      epoch: input.epoch,
      claimId: input.claimId,
    });
  }

  /** Remove only the claim worktrees whose directory name carries this claim id. */
  private removeWorktreeForClaim(claimId: number): boolean {
    const slotDir = this.worktrees.slotDir();
    if (!existsSync(slotDir)) return false;
    const keep: Array<{ claimId: number; epoch: number }> = [];
    let matched = false;
    for (const entry of readdirSync(slotDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const parsed = parseClaimWorktreeName(entry.name);
      if (!parsed) continue;
      if (parsed.claimId === claimId) matched = true;
      else keep.push({ claimId: parsed.claimId, epoch: parsed.epoch });
    }
    if (!matched) return false;
    return this.worktrees.reconcile(keep).removed.length > 0;
  }

  /**
   * Claim a card and create its fresh worktree at the claimed base. Refuses
   * when this slot already has a claim worktree on disk so a second claim
   * cannot overwrite unfinished work. A failure after the claim releases it.
   */
  async claim(cardId: string, opts: { baseRef?: string } = {}): Promise<ChatClaimContext> {
    if (typeof cardId !== 'string' || cardId.length === 0) throw new Error('card id is required');
    const pending = this.pendingWorktrees();
    if (pending.length > 0) {
      throw new WorkerLoopError(
        'WORKTREE_EXISTS',
        `slot ${this.slotId} already has a claim worktree (${pending.join(', ')}); submit or release it, or run worker reconcile, before claiming another card`,
      );
    }
    await this.client.slotHeartbeat();
    const claim: WorkerClaimView = await this.client.claimCard(cardId);
    let baseSha: string;
    let worktree: ClaimWorktree;
    try {
      baseSha = await resolveClaimBase(
        this.repoDir,
        opts.baseRef ? { ...claim, base_branch: opts.baseRef } : claim,
        { fetch: this.fetchBase },
      );
      worktree = this.worktrees.prepare({
        claimId: claim.claim_id,
        cardId: claim.card_id,
        epoch: claim.epoch,
        branch: claim.branch,
        baseSha,
      });
      this.worktrees.reconcile([{ claimId: claim.claim_id, epoch: claim.epoch }]);
    } catch (error) {
      this.log(`claim ${claim.claim_id} (${claim.card_id}) could not prepare a worktree: ${codeOf(error)} ${messageOf(error)}`);
      try {
        await this.client.releaseClaim(claim.claim_id);
      } catch {
        // Lease lost or already ended: the claim is not ours to release.
      }
      try {
        this.removeWorktreeForClaim(claim.claim_id);
      } catch {
        // Cleanup is best effort; the prepare error is the real failure.
      }
      throw error;
    }
    const scope = Array.isArray(claim.scope) ? claim.scope.map(String) : [];
    const env: Record<string, string> = {
      V5_SLOT: this.slotId,
      V5_CARD_ID: claim.card_id,
      V5_CLAIM_ID: String(claim.claim_id),
      V5_EPOCH: String(claim.epoch),
      V5_BRANCH: worktree.branch,
      V5_WORKTREE: worktree.path,
      V5_BASE_SHA: worktree.base_sha,
      V5_SCOPE: JSON.stringify(scope),
    };
    this.log(`claimed ${claim.card_id}: claim=${claim.claim_id} epoch=${claim.epoch} branch=${claim.branch} worktree=${worktree.path}`);
    return {
      slot_id: this.slotId,
      card_id: claim.card_id,
      claim_id: claim.claim_id,
      epoch: claim.epoch,
      branch: worktree.branch,
      base_branch: claim.base_branch ?? 'main',
      base_sha: worktree.base_sha,
      worktree: worktree.path,
      scope,
      scope_digest: claim.scope_digest ?? '',
      lease_expires_at: claim.lease_expires_at ?? null,
      env,
    };
  }

  async heartbeat(claimId?: number): Promise<ChatHeartbeatResult> {
    return heartbeatWorker(this.client, claimId);
  }

  /**
   * Derive the base commit for the bundle: explicit base SHA when given, else
   * the merge-base of HEAD and the base branch. The base must be an ancestor
   * of HEAD.
   */
  private async resolveSubmitBase(worktreePath: string, input: { baseRef?: string; baseSha?: string }): Promise<string> {
    if (input.baseSha) {
      const sha = String(input.baseSha).toLowerCase();
      if (!SHA_RE.test(sha)) throw new WorkerLoopError('NO_BASE', '--base-sha must be a 40-character commit SHA');
      const ancestor = runGit(['merge-base', '--is-ancestor', sha, 'HEAD'], worktreePath);
      if (ancestor.status !== 0) throw new WorkerLoopError('NO_BASE', `base ${sha} is not an ancestor of HEAD`);
      return sha;
    }
    const refSha = resolveClaimBase(
      this.repoDir,
      { base_sha: null, base_branch: input.baseRef ?? 'main' },
      { fetch: this.fetchBase },
    );
    const mergeBase = runGit(['merge-base', 'HEAD', refSha], worktreePath);
    const sha = mergeBase.stdout.trim().toLowerCase();
    if (mergeBase.status !== 0 || !SHA_RE.test(sha)) {
      throw new WorkerLoopError('NO_BASE', 'cannot find a common ancestor with the base branch');
    }
    return sha;
  }

  private verifyWorktreeBranch(worktreePath: string, input: { cardId: string; epoch: number }): void {
    const result = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], worktreePath);
    if (result.status !== 0) {
      throw new WorkerLoopError('GIT_FAILED', `cannot read the branch in ${worktreePath}: ${(result.stderr || result.stdout).trim() || `exit ${result.status}`}`);
    }
    const branch = result.stdout.trim();
    const normal = cardBranchName({ cardId: input.cardId, slotId: this.slotId });
    const fresh = cardBranchName({ cardId: input.cardId, slotId: this.slotId, epoch: input.epoch, freshBranch: true });
    if (branch !== normal && branch !== fresh) {
      throw new WorkerLoopError('GIT_FAILED', `worktree ${worktreePath} is on branch ${branch || 'unknown'}, expected ${normal} or ${fresh}`);
    }
  }

  /**
   * Submit the committed work in the claim worktree: refresh heartbeats,
   * verify a clean worktree with a commit on top of base, upload the bundle,
   * wait for `claim.pushed`, call submit, then remove the worktree. On failure
   * the claim and worktree stay in place so the chat can fix and retry, or
   * run worker release.
   */
  async submit(input: ChatSubmitInput): Promise<ChatSubmitResult> {
    if (!Number.isInteger(input.claimId) || input.claimId < 1) throw new Error('claim id must be a positive integer');
    if (!Number.isInteger(input.epoch) || input.epoch < 1) throw new Error('epoch must be a positive integer');
    const worktreePath = this.worktreePathFor(input);
    if (!existsSync(worktreePath)) {
      throw new WorkerLoopError('WORKTREE_MISSING', `claim worktree not found: ${worktreePath}; claim the card again or run worker reconcile`);
    }
    try {
      await this.client.slotHeartbeat();
    } catch (error) {
      throw new WorkerLoopError('SESSION_LOST', `slot heartbeat failed (${codeOf(error)}): ${messageOf(error)}`);
    }
    try {
      await this.client.heartbeatClaim(input.claimId);
    } catch (error) {
      throw new WorkerLoopError('LEASE_LOST', `claim ${input.claimId} heartbeat failed (${codeOf(error)}): ${messageOf(error)}`);
    }
    this.verifyWorktreeBranch(worktreePath, input);
    if (!isWorktreeClean(worktreePath)) {
      throw new WorkerLoopError('WORKTREE_DIRTY', `worktree ${worktreePath} has uncommitted changes; commit before submit`);
    }
    const headSha = worktreeHead(worktreePath);
    const baseSha = await this.resolveSubmitBase(worktreePath, input);
    if (headSha === baseSha) {
      throw new WorkerLoopError('NO_COMMIT', `the worktree did not create a commit on top of base ${baseSha.slice(0, 12)}`);
    }
    const bundle = createClaimBundle(worktreePath, baseSha, headSha);
    // Snapshot the event cursor before pushing so old events for this claim
    // (an earlier push failure or push) cannot decide this attempt.
    const baseline = await this.client.waitEvents(0, 0, { claimable: false });
    const baselineCursor = Number(baseline?.cursor ?? 0);
    const priorEvents = Array.isArray(baseline?.events) ? baseline.events : [];
    const queued = await this.client.pushBundle(input.claimId, { bundle, baseSha, headSha });
    this.log(`push queued: claim=${input.claimId} head=${headSha.slice(0, 12)} outbox=${queued?.outbox_id ?? '?'}`);
    await this.waitForPushed(input.claimId, headSha, baselineCursor, priorEvents, Boolean(queued?.dedupe));
    const submitted = await this.client.submitClaim(input.claimId, {
      head_sha: headSha,
      ...(typeof input.title === 'string' && input.title.length > 0 ? { title: input.title } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
    });
    let worktreeRemoved = false;
    try {
      worktreeRemoved = this.removeWorktreeForClaim(input.claimId);
    } catch (cleanupError) {
      this.log(`worktree cleanup after submit failed: ${messageOf(cleanupError)}`);
    }
    this.log(`submitted ${input.cardId}: state=${submitted?.state ?? 'in_review'} head=${headSha.slice(0, 12)}`);
    return {
      slot_id: this.slotId,
      card_id: input.cardId,
      claim_id: input.claimId,
      epoch: input.epoch,
      branch: submitted?.branch ?? '',
      head_sha: headSha,
      base_sha: baseSha,
      state: submitted?.state ?? 'in_review',
      pull_request_id: submitted?.pull_request_id ?? null,
      outbox_id: submitted?.outbox_id ?? null,
      worktree_removed: worktreeRemoved,
    };
  }

  private async waitForPushed(
    claimId: number,
    headSha: string,
    baselineCursor: number,
    priorEvents: readonly { seq?: number; type: string; payload: Record<string, any> }[],
    dedupe: boolean,
  ): Promise<void> {
    const outcomeOf = (event: { type: string; payload: Record<string, any> }): 'pushed' | 'failed' | 'lost' | null => {
      const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
      if (event.type === 'claim.pushed') {
        const pushedHead = String(payload.head_sha ?? '').toLowerCase();
        if (pushedHead === headSha) return 'pushed';
        throw new WorkerLoopError('PUSH_FAILED', `push finished at ${pushedHead || 'unknown head'}, expected ${headSha}`);
      }
      if (event.type === 'claim.push_failed') return 'failed';
      if (event.type === 'claim.expired' || event.type === 'claim.released' || event.type === 'claim.quarantined') return 'lost';
      return null;
    };
    if (dedupe) {
      // A deduplicated push already has its outbox row. When that row finished
      // earlier, its events are in history: use the last queued event for this
      // head to tell a finished push from one that is still in flight.
      let queuedIndex = -1;
      for (let i = 0; i < priorEvents.length; i += 1) {
        const event = priorEvents[i]!;
        const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
        if (event.type !== 'claim.push_queued' || Number(payload.claim_id) !== Number(claimId)) continue;
        if (String(payload.head_sha ?? '').toLowerCase() === headSha) queuedIndex = i;
      }
      if (queuedIndex >= 0) {
        for (let i = queuedIndex + 1; i < priorEvents.length; i += 1) {
          const event = priorEvents[i]!;
          const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
          if (Number(payload.claim_id) !== Number(claimId)) continue;
          const outcome = outcomeOf(event);
          if (outcome === 'pushed') return;
          if (outcome === 'failed') {
            throw new WorkerLoopError('PUSH_FAILED', String(payload.error ?? 'push failed'));
          }
          if (outcome === 'lost') {
            throw new WorkerLoopError('LEASE_LOST', `claim ${claimId} ended while the push was in flight (${event.type})`);
          }
        }
      }
    }
    const deadline = Date.now() + this.pushTimeoutMs;
    let cursor = baselineCursor;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new WorkerLoopError('PUSH_TIMEOUT', `push for claim ${claimId} did not finish within ${this.pushTimeoutMs} ms`);
      }
      const timeoutMs = Math.max(1, Math.min(this.waitTimeoutMs, remaining));
      const batch = await this.client.waitEvents(cursor, timeoutMs, { claimable: false });
      const events = Array.isArray(batch?.events) ? batch.events : [];
      const nextCursor = Number(batch?.cursor);
      if (Number.isFinite(nextCursor) && nextCursor > cursor) cursor = nextCursor;
      for (const event of events) {
        const payload = event && event.payload && typeof event.payload === 'object' ? event.payload : {};
        if (Number(payload.claim_id) !== Number(claimId)) continue;
        const outcome = outcomeOf(event);
        if (outcome === 'pushed') return;
        if (outcome === 'failed') {
          throw new WorkerLoopError('PUSH_FAILED', String(payload.error ?? 'push failed'));
        }
        if (outcome === 'lost') {
          throw new WorkerLoopError('LEASE_LOST', `claim ${claimId} ended while the push was in flight (${event.type})`);
        }
      }
    }
  }

  /**
   * Release the claim and remove its worktree. If the claim already ended
   * (expired, released, or superseded by a newer epoch) the worktree is still
   * removed and the result reports already_ended. Other errors leave the
   * worktree untouched and are thrown.
   */
  async release(claimId: number): Promise<ChatReleaseResult> {
    if (!Number.isInteger(claimId) || claimId < 1) throw new Error('claim id must be a positive integer');
    let result: any;
    let alreadyEnded = false;
    try {
      result = await this.client.releaseClaim(claimId);
    } catch (error) {
      if (!CLAIM_ENDED_CODES.has(codeOf(error))) throw error;
      alreadyEnded = true;
    }
    let worktreeRemoved = false;
    try {
      worktreeRemoved = this.removeWorktreeForClaim(claimId);
    } catch (cleanupError) {
      this.log(`worktree cleanup after release failed: ${messageOf(cleanupError)}`);
    }
    return {
      slot_id: this.slotId,
      claim_id: claimId,
      released: !alreadyEnded && result?.released !== false,
      already_ended: alreadyEnded,
      pending_push: Boolean(result?.pending_push),
      quarantined: Boolean(result?.quarantined),
      worktree_removed: worktreeRemoved,
    };
  }
}
