// Core board types, lane definitions and constants.

import path from 'node:path';
import type { AgentActivity } from './board-activity';

export const BACKLOG_REL = path.join('docs', 'backlog');
export const BOARD_REL = path.join('.agents', 'board');

export const LOCK_STALE_MS = 30_000;
export const LOCK_WAIT_MS = 8_000;
export const CLAIM_LEASE_MS = 90 * 60 * 1000;
// A live line means "what I am doing now". It expires after 15 minutes without
// a heartbeat, so an old line never keeps an agent shown as working.
export const LIVE_LEASE_MS = 15 * 60 * 1000;
// A working agent with no update for this long is shown as quiet (amber) before
// it counts as stalled. Heartbeats refresh the update time, not the start time.
export const LIVE_QUIET_MS = 5 * 60 * 1000;
// A working agent or lead with no update for this long is flagged as stalled on
// the live page and in `board swarm`. Long steps must send a heartbeat.
export const STALL_MS = 10 * 60 * 1000;
export const LIVE_NOTE_MAX = 80;
export const HANDOFF_NOTE_MAX = 240;
/** Advisory review marker lifetime (30 minutes). */
export const REVIEW_MARKER_MS = 30 * 60 * 1000;
export const HEAD_SHA_PATTERN = /^[0-9a-f]{7,64}$/i;
export const DEFAULT_REQUIRED_EVIDENCE = 'bun run check';
// An open chat slot stays active while it has activity. After 30 minutes with
// no open/heartbeat refresh it releases its slot so a crashed chat cannot hold
// one of the 5 active chat places forever.
export const ACTIVE_SLOT_LEASE_MS = 30 * 60 * 1000;
export const PR_URL_PATTERN = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+/;

export type LaneId =
  | 'foundation'
  | 'world'
  | 'roads'
  | 'vehicles'
  | 'fleet'
  | 'cargo'
  | 'towns'
  | 'economy'
  | 'visuals'
  | 'ui'
  | 'audio'
  | 'rivals'
  | 'qa';

export interface LaneDef {
  id: LaneId;
  prefix: string;
  label: string;
  planned: number;
}

export const LANES: LaneDef[] = [
  { id: 'foundation', prefix: 'FND', label: 'Foundation', planned: 15 },
  { id: 'world', prefix: 'WLD', label: 'World', planned: 10 },
  { id: 'roads', prefix: 'RD', label: 'Roads and traffic', planned: 15 },
  { id: 'vehicles', prefix: 'VEH', label: 'Vehicles and unlocks', planned: 12 },
  { id: 'fleet', prefix: 'FLT', label: 'Fleet and routes', planned: 14 },
  { id: 'cargo', prefix: 'CRG', label: 'Cargo and industry', planned: 14 },
  { id: 'towns', prefix: 'TWN', label: 'Towns', planned: 8 },
  { id: 'economy', prefix: 'ECO', label: 'Economy', planned: 10 },
  { id: 'visuals', prefix: 'VIS', label: '3D and camera', planned: 14 },
  { id: 'ui', prefix: 'UI', label: 'UI and UX', planned: 14 },
  { id: 'audio', prefix: 'AUD', label: 'Audio', planned: 8 },
  { id: 'rivals', prefix: 'RIV', label: 'Rivals and scenarios', planned: 10 },
  { id: 'qa', prefix: 'QA', label: 'QA and release', planned: 16 },
];

export const LANE_BY_ID = new Map<string, LaneDef>(LANES.map((lane) => [lane.id, lane]));
export const LANE_ORDER = new Map<string, number>(LANES.map((lane, index) => [lane.id, index]));

export const STAGE_PLANNED: Record<number, number> = { 0: 20, 1: 45, 2: 45, 3: 25, 4: 25 };
export const PLANNED_TOTAL = 160;

export const GATE_IDS = ['QA-012', 'QA-013', 'QA-014', 'QA-015', 'QA-016'];
export const FORBIDDEN_WRITE_PREFIXES = ['docs/backlog', '.agents/board', 'src/generated'];


export const STATUSES = ['blocked', 'ready', 'claimed', 'in_review', 'accepted'] as const;
export type Status = (typeof STATUSES)[number];

// Account model: 2 accounts, each with 7 slots (2 taskmasters + 5 agents).
// Any 5 slots per account may be open at once. One chat = one main agent.
// Any roster agent may claim any ready card. Lanes are topic labels only.
// Old 8-chat names stay valid for reading history, accepted cards and notes,
// but they cannot claim new cards or write new live lines.

export interface TaskCard {
  id: string;
  title: string;
  stage: number;
  lane: LaneId;
  size: 'S' | 'M' | 'L';
  deps: string[];
  writePaths: string[];
  acceptance: string[];
  integration: boolean;
  seed: boolean;
  planned: boolean;
  file: string;
  /** Real context/problem text from the card body (Context / Why section). Old cards may have ''. */
  context: string;
  /** Focused test command from the card body (Test command section). Old cards may have ''. */
  testCommand: string;
  /** Optional Out of scope notes from the card body. */
  outOfScope: string;
}

export interface Claim {
  agent: string;
  at: string;
  // A parked claim is code-complete work that waits for another worker's
  // red check. The claim stays owned and still blocks overlapping paths, but
  // the worker may hold one more active claim at the same time.
  parked?: boolean;
  /** Optional rough claim-time estimate in whole minutes (1-240). */
  etaMinutes?: number;
}

export interface HistoryEntry {
  at: string;
  event: string;
  agent: string;
  note?: string;
}

export interface Proposal {
  /** Current roster slot that proposed the card. */
  by: string;
  /** Proposal time (ISO). */
  at: string;
  /** Reason and source card or PR. */
  why: string;
}

export interface Decline {
  /** Taskmaster that declined the proposal. */
  by: string;
  at: string;
  note: string;
}

export interface Suggestion {
  /** Current roster slot that suggested the change. */
  agent: string;
  at: string;
  note: string;
  dismissedAt?: string;
  dismissedBy?: string;
  dismissNote?: string;
}

export interface TaskState {
  status: Status;
  claim: Claim | null;
  acceptedAt?: string;
  acceptedBy?: string;
  prUrl?: string;
  /** v4 review/lifecycle fields (state version 3). */
  submittedAt?: string;
  submittedBy?: string;
  headSha?: string;
  headBranch?: string;
  mergedAt?: string;
  mergeCommit?: string;
  reviewRound?: number;
  reviewingBy?: string;
  reviewStartedAt?: string;
  legacyAccepted?: boolean;
  /** Pending (or declined) proposal flag. Proposed cards reuse blocked status. */
  proposal?: Proposal;
  /** Set when a taskmaster declines a proposal. Declined cards stay blocked and cannot be claimed. */
  decline?: Decline;
  /** Suggestions from any current roster slot. Never change the card status. */
  suggestions?: Suggestion[];
  history: HistoryEntry[];
}

export interface BoardNote {
  at: string;
  agent: string;
  note: string;
}

/** A short live status line an agent posts for work that is not on a card. */
export interface LiveLine {
  note: string;
  /** Start of the live line; stays fixed across heartbeats. */
  since: string;
  /** Last update or heartbeat for the line. Older state has no `at`; use `since` then. */
  at?: string;
  cardId?: string | null;
}

/** Latest board handoff note for one slot. Advisory only; never active work. */
export interface Handoff {
  at: string;
  note: string;
  cardId?: string;
}

export interface BoardState {
  version: 3;
  updatedAt: string;
  tasks: Record<string, TaskState>;
  notes: BoardNote[];
  live?: Record<string, LiveLine>;
  activity?: Record<string, AgentActivity>;
  activeSlots?: Record<string, string>;
  handoffs?: Record<string, Handoff>;
}

export interface LiveEntry {
  agent: string;
  note: string;
  since: string;
  /** Last update or heartbeat for the line (ISO time). */
  at: string;
  cardId?: string | null;
}

export interface Flags {
  [key: string]: string | boolean;
}

export interface Ctx {
  root: string;
  backlogDir: string;
  boardDir: string;
  statePath: string;
  lockPath: string;
  agent?: string;
  now: () => number;
}

export interface ParsedArgs {
  positional: string[];
  flags: Flags;
}

export function makeCtx(root: string, agent?: string, now?: () => number): Ctx {
  const boardDir = path.join(root, BOARD_REL);
  return {
    root,
    backlogDir: path.join(root, BACKLOG_REL),
    boardDir,
    statePath: path.join(boardDir, 'state.json'),
    lockPath: path.join(boardDir, 'board.lock'),
    agent,
    now: now ?? (() => Date.now()),
  };
}

export function nowIso(ctx: Ctx): string {
  return new Date(ctx.now()).toISOString();
}
