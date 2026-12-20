// Board state load, sync, migration and locking.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AGENT_IDS, LEGACY_AGENT_IDS, agentRole } from './roster';
import { cardReady, loadCards } from './cards';
import { LOCK_STALE_MS, LOCK_WAIT_MS, nowIso } from './types';
import { pruneActiveSlots } from './slots';
import { pruneLive, releaseStale } from './queries';
import type { BoardNote, BoardState, Ctx, Status, TaskCard, TaskState } from './types';

export const HELD_LOCKS = new Set<string>();

export const STATE_MISSING_GUIDANCE =
  'Run `bun run board:restore` to restore the latest snapshot or `bun run board:reconcile` to reconcile the state before using board commands.';

/** Error text for a missing runtime state file. Board commands never auto-initialize state. */
export function missingStateMessage(statePath: string): string {
  return `Board state is missing: ${statePath}. ${STATE_MISSING_GUIDANCE} State is never auto-initialized.`;
}

/** Fail closed when runtime state is absent, before any lock or directory is created. */
export function assertStateFile(ctx: Ctx): void {
  if (!existsSync(ctx.statePath)) throw new Error(missingStateMessage(ctx.statePath));
}

/** Taskmaster override for notes/releases: current taskmasters and the historical advisor. */
export function isTaskmasterName(agent: string): boolean {
  return agentRole(agent) === 'taskmaster' || agent === 'advisor';
}

/** True for a pending proposal: a proposal flag with no decline. */
export function isPendingProposal(task: TaskState | undefined): boolean {
  return !!task && !!task.proposal && !task.decline;
}

/** True for a declined proposal. Declined cards stay blocked and cannot be claimed or approved. */
export function isDeclinedProposal(task: TaskState | undefined): boolean {
  return !!task && !!task.decline;
}

/** True for proposed or declined cards: out of counts, next, unlocks, locks and the GitHub mirror. */
export function isProposalCard(task: TaskState | undefined): boolean {
  return !!task && (!!task.proposal || !!task.decline);
}

export const KNOWN_AGENT_ORDER = [...AGENT_IDS, ...LEGACY_AGENT_IDS];

export function emptyState(ctx: Ctx): BoardState {
  return { version: 3, updatedAt: nowIso(ctx), tasks: {}, notes: [] };
}

export function freshTask(): TaskState {
  return { status: 'blocked', claim: null, history: [] };
}

export function seedStateEntry(ctx: Ctx): TaskState {
  const at = nowIso(ctx);
  return {
    status: 'accepted',
    claim: null,
    acceptedAt: at,
    acceptedBy: 'seed',
    legacyAccepted: true,
    history: [{ at, event: 'accepted', agent: 'seed', note: 'Seed task from completed work' }],
  };
}

export function depsAccepted(card: TaskCard, state: BoardState): boolean {
  return card.deps.every((dep) => state.tasks[dep]?.status === 'accepted');
}

export function initState(ctx: Ctx, cards: TaskCard[]): BoardState {
  const state = emptyState(ctx);
  for (const card of cards) {
    state.tasks[card.id] = card.seed ? seedStateEntry(ctx) : freshTask();
  }
  for (const card of cards) {
    if (card.seed) continue;
    state.tasks[card.id].status = depsAccepted(card, state) ? 'ready' : 'blocked';
  }
  return state;
}

export function migrateV1(raw: BoardState, ctx: Ctx): BoardState {
  const at = nowIso(ctx);
  const state = emptyState(ctx);
  state.notes = Array.isArray(raw.notes) ? raw.notes : [];
  for (const [id, old] of Object.entries(raw.tasks ?? {})) {
    const task: TaskState = {
      status: old.status,
      claim: old.claim ?? null,
      history: Array.isArray(old.history) ? old.history : [],
    };
    if (old.acceptedAt) task.acceptedAt = old.acceptedAt;
    if (old.acceptedBy) task.acceptedBy = old.acceptedBy;
    if (task.status === 'review') {
      // v1 review tasks are worker-submitted work. Move them back to ready
      // without a claim so the worker can re-claim and submit under v4.
      task.status = 'ready';
      task.claim = null;
      task.history.push({ at, event: 'migrated', agent: 'board', note: 'v1 review -> ready: re-claim and submit under the v4 review lifecycle' });
    }
    state.tasks[id] = task;
  }
  return migrateToV3(state);
}

/** Migrate a v1/v2 state object to v3 in place: old accepted cards become legacyAccepted and allHands is removed. */
export function migrateToV3(state: BoardState): BoardState {
  if (state.version !== 3) {
    for (const task of Object.values(state.tasks ?? {})) {
      if (task && task.status === 'accepted' && task.legacyAccepted !== true) task.legacyAccepted = true;
    }
    state.version = 3;
  }
  const legacy = state as unknown as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(legacy, 'allHands')) delete legacy.allHands;
  return state;
}

const STALE_SUBMISSION_FIELDS = ['prUrl', 'submittedAt', 'submittedBy', 'headSha', 'headBranch', 'mergedAt', 'mergeCommit'] as const;
const STALE_REVIEW_AND_ACCEPT_FIELDS = ['reviewingBy', 'reviewStartedAt', 'acceptedAt', 'acceptedBy', 'legacyAccepted'] as const;
const IN_REVIEW_FORBIDDEN_FIELDS = ['mergedAt', 'mergeCommit', 'acceptedAt', 'acceptedBy', 'legacyAccepted'] as const;

function deleteTaskField(task: TaskState, key: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(task, key)) return false;
  delete (task as unknown as Record<string, unknown>)[key];
  return true;
}

/**
 * Remove fields that validation forbids on the current status. Old v2/v3
 * reopens and submissions could leave a PR link or merge field on a ready,
 * blocked or claimed card; sync and migration clean them up.
 */
export function clearStaleTaskFields(task: TaskState): boolean {
  let changed = false;
  if (task.status === 'accepted') return false;
  if (task.status === 'in_review') {
    for (const key of IN_REVIEW_FORBIDDEN_FIELDS) changed = deleteTaskField(task, key) || changed;
    return changed;
  }
  for (const key of STALE_SUBMISSION_FIELDS) changed = deleteTaskField(task, key) || changed;
  for (const key of STALE_REVIEW_AND_ACCEPT_FIELDS) changed = deleteTaskField(task, key) || changed;
  return changed;
}

export function syncState(cards: TaskCard[], state: BoardState): boolean {
  let changed = false;
  if (!Array.isArray(state.notes)) {
    state.notes = [];
    changed = true;
  }
  for (const card of cards) {
    if (!state.tasks[card.id]) {
      state.tasks[card.id] = freshTask();
      changed = true;
    }
    const task = state.tasks[card.id];
    if (clearStaleTaskFields(task)) changed = true;
    if (task.claim === undefined) {
      task.claim = null;
      changed = true;
    }
    if (!Array.isArray(task.history)) {
      task.history = [];
      changed = true;
    }
  }
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (task.status === 'accepted' || task.status === 'claimed' || task.status === 'in_review') continue;
    if (isProposalCard(task)) {
      // Proposed and declined cards reuse blocked status and never become ready on their own.
      if (task.status !== 'blocked') {
        task.status = 'blocked';
        changed = true;
      }
      continue;
    }
    // Thin cards with met dependencies stay blocked as needs refinement. An
    // existing ready card is left ready so verify can report the invalid state.
    const next: Status = depsAccepted(card, state) && (cardReady(card) || task.status === 'ready') ? 'ready' : 'blocked';
    if (task.status !== next) {
      task.status = next;
      changed = true;
    }
  }
  return changed;
}

export function writeState(ctx: Ctx, state: BoardState): void {
  state.updatedAt = nowIso(ctx);
  mkdirSync(ctx.boardDir, { recursive: true });
  const tmp = `${ctx.statePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  try {
    renameSync(tmp, ctx.statePath);
  } catch {
    rmSync(ctx.statePath, { force: true });
    renameSync(tmp, ctx.statePath);
  }
}

export function loadState(ctx: Ctx, cards: TaskCard[] = loadCards(ctx)): BoardState {
  assertStateFile(ctx);
  const raw = readFileSync(ctx.statePath, 'utf8');
  const parsed = JSON.parse(raw) as { version?: number; tasks?: Record<string, TaskState>; notes?: BoardNote[] };
  if (!parsed || (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3) || typeof parsed.tasks !== 'object' || parsed.tasks === null) {
    throw new Error('Board state is invalid. Restore .agents/board/state.json or remove it to reinitialize.');
  }
  let state: BoardState;
  if (parsed.version === 1) {
    state = migrateV1(parsed as unknown as BoardState, ctx);
    releaseStale(ctx, cards, state, { quiet: true });
    syncState(cards, state);
    writeState(ctx, state);
    return state;
  }
  const migrated = parsed.version === 2;
  state = parsed as BoardState;
  if (migrated) migrateToV3(state);
  const released = releaseStale(ctx, cards, state, { quiet: true });
  const synced = syncState(cards, state);
  const pruned = pruneLive(state, ctx.now());
  const slotsPruned = pruneActiveSlots(state, ctx.now());
  if (migrated || released || synced || pruned || slotsPruned) writeState(ctx, state);
  return state;
}

export function readStateFile(ctx: Ctx, cards: TaskCard[]): BoardState {
  assertStateFile(ctx);
  const raw = readFileSync(ctx.statePath, 'utf8');
  const parsed = JSON.parse(raw) as { version?: number; tasks?: Record<string, TaskState>; notes?: BoardNote[] };
  if (!parsed || (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3) || typeof parsed.tasks !== 'object' || parsed.tasks === null) {
    throw new Error('Board state is invalid. Restore .agents/board/state.json or remove it to reinitialize.');
  }
  let state: BoardState;
  if (parsed.version === 1) {
    state = migrateV1(parsed as unknown as BoardState, ctx);
    let changed = true;
    if (releaseStale(ctx, cards, state, { quiet: true })) changed = true;
    if (syncState(cards, state)) changed = true;
    if (changed) writeState(ctx, state);
    return state;
  }
  const migrated = parsed.version === 2;
  state = parsed as BoardState;
  if (migrated) migrateToV3(state);
  let changed = migrated || releaseStale(ctx, cards, state, { quiet: true });
  if (syncState(cards, state)) changed = true;
  if (pruneLive(state, ctx.now())) changed = true;
  if (pruneActiveSlots(state, ctx.now())) changed = true;
  if (changed) writeState(ctx, state);
  return state;
}

export function withLock<T>(ctx: Ctx, fn: () => T): T {
  mkdirSync(ctx.boardDir, { recursive: true });
  // Re-entrant lock within one process (for example a test calling `run`
  // while console.log is redirected). Cross-process locking uses the file.
  const key = path.resolve(ctx.lockPath);
  if (HELD_LOCKS.has(key)) return fn();
  const start = Date.now();
  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = openSync(ctx.lockPath, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: nowIso(ctx) }));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      try {
        const stat = statSync(ctx.lockPath);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(ctx.lockPath);
          continue;
        }
      } catch {
        // Lock vanished between checks. Retry.
      }
      if (Date.now() - start > LOCK_WAIT_MS) {
        throw new Error('Board is locked by another process. Try again in a moment.');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  HELD_LOCKS.add(key);
  try {
    return fn();
  } finally {
    HELD_LOCKS.delete(key);
    try {
      closeSync(fd);
    } catch {
      // Ignore close errors.
    }
    try {
      unlinkSync(ctx.lockPath);
    } catch {
      // Ignore unlock errors.
    }
  }
}
