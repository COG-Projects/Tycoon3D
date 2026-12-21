// Config-driven PC and slot roster for v5 (C6). Growth is config only:
// adding a PC is one entry in pcs[]. Slot names are validated once here and
// reused by the coordinator, worktree paths and the worker prompts.

import { safeNameIssue } from './worktrees';

export interface PcConfig {
  /** Short PC id used in worktree paths, e.g. "pc1". */
  id: string;
  /** Account label, e.g. "a". */
  account: string;
  /** Loopback address or LAN host for the coordinator. */
  host: string;
  /** True for the PC that runs the coordinator (at most one). */
  coordinator?: boolean;
  workers: string[];
  reviewers: string[];
  /** Max open chats on this PC (a pair with the coordinator). Default 5. */
  max_open?: number;
}

export interface RosterConfig {
  pcs: PcConfig[];
}

export const MAX_OPEN_PER_PC = 5;

export function defaultPcConfig(): PcConfig {
  return {
    id: 'pc1',
    account: 'a',
    host: '127.0.0.1',
    coordinator: true,
    workers: ['agent-a1', 'agent-a2', 'agent-a3', 'agent-a4'],
    reviewers: ['taskmaster-a1'],
    max_open: MAX_OPEN_PER_PC,
  };
}

export function defaultRosterConfig(): RosterConfig {
  return { pcs: [defaultPcConfig()] };
}

/** Returns a list of problems; an empty list means the config is valid. */
export function validateRosterConfig(config: RosterConfig): string[] {
  const errors: string[] = [];
  if (!config || !Array.isArray(config.pcs) || config.pcs.length === 0) return ['roster needs at least one PC'];
  const pcs = new Set<string>();
  const slots = new Set<string>();
  let coordinators = 0;
  for (const pc of config.pcs) {
    const label = pc?.id ?? '?';
    const pcIssue = safeNameIssue(pc?.id, 'pc id');
    if (pcIssue) errors.push(`${label}: ${pcIssue}`);
    else if (pcs.has(pc.id)) errors.push(`duplicate pc id: ${pc.id}`);
    else pcs.add(pc.id);
    if (typeof pc?.account !== 'string' || !/^[a-z0-9][a-z0-9-]*$/i.test(pc.account)) errors.push(`${label}: account is required (letters, digits, dash)`);
    if (typeof pc?.host !== 'string' || pc.host.trim().length === 0) errors.push(`${label}: host is required`);
    if (pc?.coordinator) coordinators += 1;
    const workers = Array.isArray(pc?.workers) ? pc.workers : [];
    const reviewers = Array.isArray(pc?.reviewers) ? pc.reviewers : [];
    if (workers.length === 0) errors.push(`${label}: needs at least one worker slot`);
    if (reviewers.length === 0) errors.push(`${label}: needs at least one reviewer slot`);
    const open = workers.length + reviewers.length;
    const maxOpen = pc?.max_open ?? MAX_OPEN_PER_PC;
    if (!Number.isInteger(maxOpen) || maxOpen < 1 || maxOpen > MAX_OPEN_PER_PC) {
      errors.push(`${label}: max_open must be 1..${MAX_OPEN_PER_PC} (got ${String(pc?.max_open)})`);
    } else if (open > maxOpen) {
      errors.push(`${label}: ${open} slots exceed max_open ${maxOpen}`);
    }
    for (const slotId of [...workers, ...reviewers]) {
      const issue = safeNameIssue(slotId, 'slot id');
      if (issue) errors.push(`${label}: ${issue}`);
      else if (slots.has(slotId)) errors.push(`duplicate slot id: ${slotId}`);
      else slots.add(slotId);
    }
  }
  if (coordinators > 1) errors.push('at most one PC may run the coordinator');
  return errors;
}

export interface RosterSlot {
  id: string;
  role: 'worker' | 'reviewer';
  pc: string;
  account: string;
}

export function rosterSlots(config: RosterConfig): RosterSlot[] {
  const slots: RosterSlot[] = [];
  for (const pc of config.pcs) {
    for (const id of pc.workers) slots.push({ id, role: 'worker', pc: pc.id, account: pc.account });
    for (const id of pc.reviewers) slots.push({ id, role: 'reviewer', pc: pc.id, account: pc.account });
  }
  return slots;
}

export function roleOfSlot(config: RosterConfig, slotId: string): RosterSlot | null {
  return rosterSlots(config).find((slot) => slot.id === slotId) ?? null;
}

export function parseRosterConfig(text: string): RosterConfig {
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.pcs)) throw new Error('roster config must be an object with a pcs array');
  return parsed as RosterConfig;
}
