// Read-only board queries used by commands and views.

import { ACTIVE_SLOT_LEASE_MS, CLAIM_LEASE_MS, LANE_ORDER, LIVE_LEASE_MS, REVIEW_MARKER_MS, STATUSES, nowIso } from './types';
import { depsAccepted, isDeclinedProposal, isPendingProposal, isProposalCard } from './state';
import { liveUpdatedIso } from './slots';
import { cardReady, pathsOverlap } from './cards';
import type { BoardState, Ctx, Status, TaskCard, TaskState } from './types';

export function compareTasks(a: TaskCard, b: TaskCard): number {
  if (a.stage !== b.stage) return a.stage - b.stage;
  const laneA = LANE_ORDER.get(a.lane) ?? 99;
  const laneB = LANE_ORDER.get(b.lane) ?? 99;
  if (laneA !== laneB) return laneA - laneB;
  return a.id.localeCompare(b.id);
}

// Count how many blocked cards become ready when a card is accepted.
// A blocked card counts for the one dependency it still waits for.
export function unlockCounts(cards: TaskCard[], state: BoardState): Map<string, number> {
  const counts = new Map<string, number>();
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (task?.status !== 'blocked' || isProposalCard(task)) continue;
    if (!cardReady(card)) continue;
    const unmet = card.deps.filter((dep) => state.tasks[dep]?.status !== 'accepted');
    if (unmet.length === 1) counts.set(unmet[0], (counts.get(unmet[0]) ?? 0) + 1);
  }
  return counts;
}

export function compareByUnlock(a: TaskCard, b: TaskCard, unlocks: Map<string, number>): number {
  const diff = (unlocks.get(b.id) ?? 0) - (unlocks.get(a.id) ?? 0);
  return diff !== 0 ? diff : compareTasks(a, b);
}

export function cardSummary(card: TaskCard, unlocks = 0): Record<string, unknown> {
  return {
    id: card.id,
    title: card.title,
    stage: card.stage,
    lane: card.lane,
    size: card.size,
    deps: card.deps,
    unlocks,
    write_paths: card.writePaths,
    acceptance: card.acceptance,
    context: card.context,
    test_command: card.testCommand,
    integration: card.integration,
    seed: card.seed,
    planned: card.planned,
  };
}

export function statusCounts(cards: TaskCard[], state: BoardState): Record<Status, number> {
  const counts: Record<Status, number> = { blocked: 0, ready: 0, claimed: 0, in_review: 0, accepted: 0 };
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (!task || isProposalCard(task)) continue;
    const status = task.status;
    if (status && (STATUSES as readonly string[]).includes(status)) counts[status]++;
  }
  return counts;
}

/** Blocked cards whose dependencies are met but which still lack real context or a bun test command. */
export function needsRefinementCards(cards: TaskCard[], state: BoardState): TaskCard[] {
  return cards.filter((card) => {
    const task = state.tasks[card.id];
    if (!task || task.status !== 'blocked' || isProposalCard(task)) return false;
    return depsAccepted(card, state) && !cardReady(card);
  });
}

export function proposalCounts(cards: TaskCard[], state: BoardState): { proposed: number; declined: number } {
  let proposed = 0;
  let declined = 0;
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (!task) continue;
    if (isDeclinedProposal(task)) declined++;
    else if (isPendingProposal(task)) proposed++;
  }
  return { proposed, declined };
}

export function activeTaskCards(cards: TaskCard[], state: BoardState): TaskCard[] {
  return cards.filter((card) => state.tasks[card.id]?.status === 'claimed');
}

/** Cards that lock their write paths: claimed work and submissions waiting for review. */
export function lockedTaskCards(cards: TaskCard[], state: BoardState): TaskCard[] {
  return cards.filter((card) => {
    const status = state.tasks[card.id]?.status;
    return status === 'claimed' || status === 'in_review';
  });
}

export type ReviewMarkerState = 'none' | 'fresh' | 'stale' | 'closed';

/** Advisory review marker state: fresh under 30 minutes while the reviewer slot is open. */
export function reviewMarkerState(task: TaskState | undefined, state: BoardState, now: number): ReviewMarkerState {
  if (!task || !task.reviewingBy || !task.reviewStartedAt) return 'none';
  const started = Date.parse(task.reviewStartedAt);
  if (!Number.isFinite(started) || now - started > REVIEW_MARKER_MS) return 'stale';
  const slotAt = state.activeSlots?.[task.reviewingBy];
  const slotMs = typeof slotAt === 'string' ? Date.parse(slotAt) : NaN;
  if (!Number.isFinite(slotMs) || now - slotMs > ACTIVE_SLOT_LEASE_MS) return 'closed';
  return 'fresh';
}

export function findPathOverlap(a: TaskCard, b: TaskCard): { pa: string; pb: string } | null {
  for (const pa of a.writePaths) {
    for (const pb of b.writePaths) {
      if (pathsOverlap(pa, pb)) return { pa, pb };
    }
  }
  return null;
}

export function findClaimConflict(card: TaskCard, active: TaskCard[]): { other: TaskCard; pa: string; pb: string } | null {
  for (const other of active) {
    const overlap = findPathOverlap(other, card);
    if (overlap) return { other, ...overlap };
  }
  return null;
}

export function latestNote(task: TaskState | undefined): { at: string; agent: string; note: string } | null {
  if (!task) return null;
  for (let i = task.history.length - 1; i >= 0; i--) {
    const entry = task.history[i];
    if (entry.note && entry.note.trim()) return { at: entry.at, agent: entry.agent, note: entry.note };
  }
  return null;
}

export function activeClaims(
  cards: TaskCard[],
  state: BoardState,
): Array<{ id: string; agent: string; at: string; status: Status; parked: boolean; latestNote: { at: string; agent: string; note: string } | null }> {
  const active: Array<{
    id: string;
    agent: string;
    at: string;
    status: Status;
    parked: boolean;
    latestNote: { at: string; agent: string; note: string } | null;
  }> = [];
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (task && task.status === 'claimed' && task.claim) {
      active.push({
        id: card.id,
        agent: task.claim.agent,
        at: task.claim.at,
        status: task.status,
        parked: task.claim.parked === true,
        latestNote: latestNote(task),
      });
    }
  }
  return active.sort((a, b) => a.id.localeCompare(b.id));
}

export function lastActivityMs(task: TaskState): number {
  let latest = Number.isNaN(Date.parse(task.claim?.at ?? '')) ? 0 : Date.parse(task.claim?.at ?? '');
  for (const entry of task.history) {
    const t = Date.parse(entry.at);
    if (Number.isFinite(t) && t > latest) latest = t;
  }
  return latest;
}

/**
 * Release claims that have not seen any note for CLAIM_LEASE_MS. Returns true
 * if the state changed. Notes and submissions refresh the claim timestamp, so
 * an active worker keeps its claim.
 */
export function releaseStale(ctx: Ctx, cards: TaskCard[], state: BoardState, options: { quiet?: boolean } = {}): boolean {
  const now = ctx.now();
  let changed = false;
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (!task || task.status !== 'claimed') continue;
    if (now - lastActivityMs(task) <= CLAIM_LEASE_MS) continue;
    const at = nowIso(ctx);
    task.history.push({
      at,
      event: 'released',
      agent: 'board',
      note: `Auto-released: claim lease expired after ${Math.round(CLAIM_LEASE_MS / 60000)} minutes without activity`,
    });
    task.claim = null;
    task.status = depsAccepted(card, state) && cardReady(card) ? 'ready' : 'blocked';
    changed = true;
    if (!options.quiet) console.log(`Auto-released stale claim ${card.id} (${task.status}).`);
  }
  return changed;
}

/**
 * Drop live lines older than LIVE_LEASE_MS. Returns true if the state changed.
 * Malformed entries are left for `verify` to report; the live page ignores them.
 */
export function pruneLive(state: BoardState, now: number): boolean {
  if (!state.live || typeof state.live !== 'object' || Array.isArray(state.live)) return false;
  let changed = false;
  for (const [agent, line] of Object.entries(state.live)) {
    if (!line || typeof line !== 'object' || typeof line.since !== 'string') continue;
    const updated = liveUpdatedIso(line);
    if (updated && now - Date.parse(updated) > LIVE_LEASE_MS) {
      delete state.live[agent];
      changed = true;
    }
  }
  if (changed && Object.keys(state.live).length === 0) delete state.live;
  return changed;
}
