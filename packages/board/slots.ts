// Chat slots, live lines and activity recording.

import { agentAccount, isRosterAgent } from './roster';
import { ACTIVE_SLOT_LEASE_MS, nowIso } from './types';
import { KNOWN_AGENT_ORDER } from './state';
import { simplifyText } from './board-activity';
import type { AgentActivity } from './board-activity';
import type { BoardState, Ctx, LiveEntry } from './types';

export function activeSlotEntries(state: BoardState, now: number): Array<{ agent: string; at: string }> {
  const slots = state.activeSlots;
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return [];
  const result: Array<{ agent: string; at: string }> = [];
  for (const [agent, at] of Object.entries(slots)) {
    if (!isRosterAgent(agent)) continue;
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) continue;
    if (now - Date.parse(at) > ACTIVE_SLOT_LEASE_MS) continue;
    result.push({ agent, at });
  }
  return result.sort((a, b) => a.agent.localeCompare(b.agent));
}

/** Drop stale open-slot entries. Returns true if the state changed. */
export function pruneActiveSlots(state: BoardState, now: number): boolean {
  const slots = state.activeSlots;
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return false;
  let changed = false;
  for (const [agent, at] of Object.entries(slots)) {
    if (!isRosterAgent(agent) || typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || now - Date.parse(at) > ACTIVE_SLOT_LEASE_MS) {
      delete slots[agent];
      changed = true;
    }
  }
  if (changed && Object.keys(slots).length === 0) delete state.activeSlots;
  return changed;
}

export function activeSlotCountForAccount(state: BoardState, accountId: string, now: number, ignoreAgent?: string): number {
  return activeSlotEntries(state, now).filter((entry) => {
    if (entry.agent === ignoreAgent) return false;
    return agentAccount(entry.agent) === accountId;
  }).length;
}

export function openSlotForAgent(ctx: Ctx, state: BoardState, agent: string): void {
  const at = nowIso(ctx);
  if (!state.activeSlots || typeof state.activeSlots !== 'object' || Array.isArray(state.activeSlots)) state.activeSlots = {};
  state.activeSlots[agent] = at;
}

/** Last update (heartbeat) time of a live line; older state without `at` uses `since`. */
export function liveUpdatedIso(line: { since?: unknown; at?: unknown } | null | undefined): string | null {
  if (!line || typeof line !== 'object') return null;
  const at = typeof line.at === 'string' && Number.isFinite(Date.parse(line.at)) ? line.at : null;
  const since = typeof line.since === 'string' && Number.isFinite(Date.parse(line.since)) ? line.since : null;
  return at ?? since;
}

export function liveStartedIso(line: { since?: unknown } | null | undefined, fallback: string): string {
  if (!line || typeof line !== 'object') return fallback;
  return typeof line.since === 'string' && Number.isFinite(Date.parse(line.since)) ? line.since : fallback;
}

export function liveEntries(state: BoardState): LiveEntry[] {
  const live = state.live;
  if (!live || typeof live !== 'object' || Array.isArray(live)) return [];
  const entries: LiveEntry[] = [];
  for (const agent of KNOWN_AGENT_ORDER) {
    const line = live[agent];
    if (!line || typeof line !== 'object') continue;
    if (typeof line.note !== 'string' || !line.note.trim()) continue;
    const updated = liveUpdatedIso(line);
    if (!updated) continue;
    const entry: LiveEntry = { agent, note: line.note, since: liveStartedIso(line, updated), at: updated };
    if (typeof line.cardId === 'string' && line.cardId.trim()) entry.cardId = line.cardId;
    entries.push(entry);
  }
  return entries;
}

export function clearLiveLine(state: BoardState, agent: string): boolean {
  if (!state.live || typeof state.live !== 'object' || Array.isArray(state.live)) return false;
  if (!(agent in state.live)) return false;
  delete state.live[agent];
  if (Object.keys(state.live).length === 0) delete state.live;
  return true;
}

export function recordActivity(
  state: BoardState,
  agent: string,
  at: string,
  kind: AgentActivity['kind'],
  doing: string,
  cardId?: string | null,
  cardTitle?: string | null,
): void {
  if (!state.activity || typeof state.activity !== 'object' || Array.isArray(state.activity)) {
    state.activity = {};
  }
  const entry: AgentActivity = { at, kind, doing: simplifyText(doing, 80) };
  if (cardId) entry.cardId = cardId;
  if (cardTitle) entry.cardTitle = cardTitle;
  state.activity[agent] = entry;
}
