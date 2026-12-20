#!/usr/bin/env bun
// Tycoon 3D task board (v2).
// Task cards in docs/backlog/ are read-only definitions. Runtime state lives in
// .agents/board/state.json. Every command takes the board lock, so claims are
// atomic across parallel chats.
//
// Flow: blocked -> ready -> claimed -> accepted. A worker accepts its own task
// with evidence (submit --note). Only `claimed` counts as active, so accepted
// work frees the worker at once. There is no Foreman gate and no review queue.
// Agent 1 (Taskmaster, board name `advisor`) is optional: it audits, reopens weak work and adds cards.

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOARD_ROOT } from './root';
import { forwardCliToBroker } from './client';
import {
  ACCOUNT_GROUPS,
  ACCOUNTS,
  AGENT_IDS,
  LEGACY_AGENT_IDS,
  ROSTER_AGENTS,
  accountGroup,
  agentAccount,
  agentLabel,
  agentRole,
  isKnownAgent,
  isLeadAgent,
  isLegacyAgent,
  isRosterAgent,
  rosterAgent,
  type AccountGroup,
  type RosterAgent,
} from './roster';
import {
  activityFor,
  simplifyCardTitle,
  simplifyText,
  type AgentActivity,
} from './board-activity';

export { ACCOUNT_GROUPS, ACCOUNTS, AGENT_IDS, LEGACY_AGENT_IDS, ROSTER_AGENTS, isKnownAgent, isLeadAgent, isLegacyAgent, isRosterAgent };
export type { AccountGroup, RosterAgent };
export { activityFor, simplifyCardTitle, simplifyText };
export type { AgentActivity };

const ROOT = BOARD_ROOT;
const BACKLOG_REL = path.join('docs', 'backlog');
const BOARD_REL = path.join('.agents', 'board');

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
export const ALL_HANDS_NOTE_MAX = 160;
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

const LANE_BY_ID = new Map<string, LaneDef>(LANES.map((lane) => [lane.id, lane]));
const LANE_ORDER = new Map<string, number>(LANES.map((lane, index) => [lane.id, index]));

const STAGE_PLANNED: Record<number, number> = { 0: 20, 1: 45, 2: 45, 3: 25, 4: 25 };
const PLANNED_TOTAL = 160;

const SHARED_FILES = [
  'src/main.ts',
  'src/save.ts',
  'index.html',
  'src/style.css',
  'src/data/settings.ts',
];

const SHARED_AREAS = ['src/contracts', 'src/app'];

// Hot files that two workers could want at the same time (for example adding
// an export or hook). Non-integration cards still list explicit files, but
// these are routed through the integration queue so parallel agents do not
// overwrite each other. A card that lists a hot file belongs to the worker
// whose lanes include the card's lane. The board does not block these; it
// shows the queue and blocks only real path overlaps with a claimed task.
const INTEGRATION_QUEUE_FILES: Array<{ path: string }> = [
  { path: 'src/data/cargoTypes.ts' },
  { path: 'src/data/industries.ts' },
  { path: 'src/data/truckTypes.ts' },
  { path: 'src/data/costs.ts' },
  { path: 'src/render/renderer.ts' },
  { path: 'src/render/terrain.ts' },
  { path: 'src/render/towns.ts' },
  { path: 'src/ui/hud.ts' },
  { path: 'src/audio/music.ts' },
  { path: 'src/audio/director.ts' },
];

const GATE_IDS = ['QA-012', 'QA-013', 'QA-014', 'QA-015', 'QA-016'];
const FORBIDDEN_WRITE_PREFIXES = ['docs/backlog', '.agents/board', 'src/generated'];

const HELD_LOCKS = new Set<string>();

const STATUSES = ['blocked', 'ready', 'claimed', 'accepted'] as const;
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

export interface AllHandsState {
  active: boolean;
  since: string;
  by: string;
  note?: string;
}

export interface BoardState {
  version: 2;
  updatedAt: string;
  tasks: Record<string, TaskState>;
  notes: BoardNote[];
  live?: Record<string, LiveLine>;
  activity?: Record<string, AgentActivity>;
  activeSlots?: Record<string, string>;
  allHands?: AllHandsState;
}

interface LiveEntry {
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

function nowIso(ctx: Ctx): string {
  return new Date(ctx.now()).toISOString();
}

function stripQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseScalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  return stripQuotes(value);
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',') {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts.filter((part) => part.length > 0);
}

export function parseCard(filePath: string, file: string): TaskCard {
  const text = readFileSync(filePath, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`${file}: missing frontmatter block`);

  const data: Record<string, unknown> = {};
  let listKey: string | null = null;
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      (data[listKey] as unknown[]).push(parseScalar(item[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (!kv) throw new Error(`${file}: cannot parse frontmatter line: ${line}`);
    const key = kv[1];
    const value = kv[2].trim();
    if (value === '') {
      data[key] = [];
      listKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = parseInlineArray(value);
      listKey = null;
    } else {
      data[key] = parseScalar(value);
      listKey = null;
    }
  }

  const asStringArray = (value: unknown): string[] => {
    if (Array.isArray(value)) return value.map((v) => String(v));
    if (typeof value === 'string' && value.length > 0) return [value];
    return [];
  };

  const sections = cardSections(text);
  let context = firstCardSection(sections, /^(context(\s*\/\s*(why|problem))?|why|problem(\s*\/\s*why)?)$/i);
  if (!context) {
    // FND-040 proposals keep the reason in a Proposal section: "- Why: ...".
    const proposal = sections.get('proposal') ?? '';
    const whyLine = proposal.match(/^\s*-\s*Why:\s*(.+)$/mi);
    if (whyLine) context = whyLine[1].trim();
  }
  const rawTest = firstCardSection(sections, /^test command(s)?$/i);
  const testCommand = rawTest
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```$/, '')
    .split(/\r?\n/)[0]
    .replace(/`/g, '')
    .trim();
  const outOfScope = firstCardSection(sections, /^out of scope/i);

  const stageRaw = data.stage;
  const stage = typeof stageRaw === 'number' ? stageRaw : Number(stageRaw);

  return {
    id: String(data.id ?? ''),
    title: String(data.title ?? ''),
    stage,
    lane: String(data.lane ?? '') as LaneId,
    size: String(data.size ?? '') as 'S' | 'M' | 'L',
    deps: asStringArray(data.deps),
    writePaths: asStringArray(data.write_paths),
    acceptance: asStringArray(data.acceptance),
    integration: data.integration === true,
    seed: data.seed === true,
    planned: data.planned === true,
    file,
    context,
    testCommand,
    outOfScope,
  };
}

/** Split a card markdown body into sections keyed by their lower-case ## heading. */
function cardSections(text: string): Map<string, string> {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const sections = new Map<string, string>();
  let key: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (key !== null) sections.set(key, buf.join('\n').trim());
  };
  for (const line of body.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      flush();
      key = heading[1].trim().toLowerCase();
      buf = [];
    } else if (key !== null) {
      buf.push(line);
    }
  }
  flush();
  return sections;
}

function firstCardSection(sections: Map<string, string>, names: RegExp): string {
  for (const [key, value] of sections) {
    if (names.test(key) && value.trim()) return value.trim();
  }
  return '';
}

export function loadCards(ctx: Ctx): TaskCard[] {
  if (!existsSync(ctx.backlogDir)) throw new Error(`Backlog folder not found: ${ctx.backlogDir}`);
  const files = readdirSync(ctx.backlogDir)
    .filter((file) => file.endsWith('.md'))
    .sort();
  return files.map((file) => parseCard(path.join(ctx.backlogDir, file), file));
}

function normalizePath(value: string): string {
  return value
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+/g, '/')
    .replace(/\/+$/, '');
}

function hasGlob(value: string): boolean {
  return /[*?[\]{}]/.test(value);
}

function globToRegExp(glob: string): RegExp {
  let out = '^';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i++;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$+.|()[]{}'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += '$';
  return new RegExp(out);
}

function staticPrefix(glob: string): string {
  const index = glob.search(/[*?[\]{}]/);
  const prefix = index === -1 ? glob : glob.slice(0, index);
  return prefix.replace(/\/+$/, '');
}

export function pathCovers(pattern: string, file: string): boolean {
  const p = normalizePath(pattern);
  const f = normalizePath(file);
  if (!hasGlob(p)) return f === p || f.startsWith(`${p}/`);
  return globToRegExp(p).test(f);
}

export function pathsOverlap(a: string, b: string): boolean {
  const pa = normalizePath(a);
  const pb = normalizePath(b);
  if (pa === pb) return true;
  const ga = hasGlob(pa);
  const gb = hasGlob(pb);
  if (!ga && !gb) return pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`);
  if (ga && !gb) {
    if (pathCovers(pa, pb)) return true;
    const sa = staticPrefix(pa);
    return sa === pb || sa.startsWith(`${pb}/`);
  }
  if (!ga && gb) {
    if (pathCovers(pb, pa)) return true;
    const sb = staticPrefix(pb);
    return sb === pa || sb.startsWith(`${pa}/`);
  }
  const sa = staticPrefix(pa);
  const sb = staticPrefix(pb);
  if (sa === sb) return true;
  if (sa.startsWith(`${sb}/`) || sb.startsWith(`${sa}/`)) return true;
  return pathCovers(pa, sb) || pathCovers(pb, sa);
}

function coversSharedFile(writePath: string): string | null {
  for (const shared of SHARED_FILES) {
    if (pathCovers(writePath, shared)) return shared;
  }
  return null;
}

function coversSharedArea(writePath: string): string | null {
  const normalized = normalizePath(writePath);
  for (const area of SHARED_AREAS) {
    if (normalized === area || normalized.startsWith(`${area}/`) || pathCovers(writePath, `${area}/x`)) return area;
  }
  return null;
}

export function coversShared(writePath: string): string | null {
  return coversSharedFile(writePath) ?? coversSharedArea(writePath);
}

export function coversIntegrationQueue(writePath: string): string | null {
  for (const hot of INTEGRATION_QUEUE_FILES) {
    if (pathCovers(writePath, hot.path)) return hot.path;
  }
  return null;
}

export function isIntegrationCard(card: TaskCard): boolean {
  if (card.integration) return true;
  return card.writePaths.some((writePath) => coversShared(writePath) !== null || coversIntegrationQueue(writePath) !== null);
}

/** Legacy all-hands flag kept readable for old state and the live page. */
export function allHandsActive(state: BoardState): boolean {
  return state.allHands?.active === true;
}

/** Taskmaster override for notes/releases: current taskmasters and the historical advisor. */
function isTaskmasterName(agent: string): boolean {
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

const KNOWN_AGENT_ORDER = [...AGENT_IDS, ...LEGACY_AGENT_IDS];

function emptyState(ctx: Ctx): BoardState {
  return { version: 2, updatedAt: nowIso(ctx), tasks: {}, notes: [] };
}

function freshTask(): TaskState {
  return { status: 'blocked', claim: null, history: [] };
}

function seedStateEntry(ctx: Ctx): TaskState {
  const at = nowIso(ctx);
  return {
    status: 'accepted',
    claim: null,
    acceptedAt: at,
    acceptedBy: 'seed',
    history: [{ at, event: 'accepted', agent: 'seed', note: 'Seed task from completed work' }],
  };
}

function depsAccepted(card: TaskCard, state: BoardState): boolean {
  return card.deps.every((dep) => state.tasks[dep]?.status === 'accepted');
}

function initState(ctx: Ctx, cards: TaskCard[]): BoardState {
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

function migrateV1(raw: BoardState, ctx: Ctx): BoardState {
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
      // without a claim so the worker can re-claim and self-accept, or the
      // Taskmaster (board name `advisor`) can accept them with evidence.
      task.status = 'ready';
      task.claim = null;
      task.history.push({ at, event: 'migrated', agent: 'board', note: 'v1 review -> ready: re-claim and submit with evidence, or Taskmaster (advisor) accepts with evidence' });
    }
    state.tasks[id] = task;
  }
  return state;
}

function syncState(cards: TaskCard[], state: BoardState): boolean {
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
    if (task.status === 'accepted' || task.status === 'claimed') continue;
    if (isProposalCard(task)) {
      // Proposed and declined cards reuse blocked status and never become ready on their own.
      if (task.status !== 'blocked') {
        task.status = 'blocked';
        changed = true;
      }
      continue;
    }
    const next: Status = depsAccepted(card, state) ? 'ready' : 'blocked';
    if (task.status !== next) {
      task.status = next;
      changed = true;
    }
  }
  return changed;
}

function writeState(ctx: Ctx, state: BoardState): void {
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
  if (!existsSync(ctx.statePath)) {
    const state = initState(ctx, cards);
    writeState(ctx, state);
    return state;
  }
  const raw = readFileSync(ctx.statePath, 'utf8');
  const parsed = JSON.parse(raw) as { version?: number; tasks?: Record<string, TaskState>; notes?: BoardNote[] };
  if (!parsed || (parsed.version !== 1 && parsed.version !== 2) || typeof parsed.tasks !== 'object' || parsed.tasks === null) {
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
  state = parsed as BoardState;
  const released = releaseStale(ctx, cards, state, { quiet: true });
  const synced = syncState(cards, state);
  const pruned = pruneLive(state, ctx.now());
  const slotsPruned = pruneActiveSlots(state, ctx.now());
  if (released || synced || pruned || slotsPruned) writeState(ctx, state);
  return state;
}

function readStateFile(ctx: Ctx, cards: TaskCard[]): BoardState {
  if (!existsSync(ctx.statePath)) {
    const state = initState(ctx, cards);
    writeState(ctx, state);
    return state;
  }
  const raw = readFileSync(ctx.statePath, 'utf8');
  const parsed = JSON.parse(raw) as { version?: number; tasks?: Record<string, TaskState>; notes?: BoardNote[] };
  if (!parsed || (parsed.version !== 1 && parsed.version !== 2) || typeof parsed.tasks !== 'object' || parsed.tasks === null) {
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
  state = parsed as BoardState;
  let changed = releaseStale(ctx, cards, state, { quiet: true });
  if (syncState(cards, state)) changed = true;
  if (pruneLive(state, ctx.now())) changed = true;
  if (pruneActiveSlots(state, ctx.now())) changed = true;
  if (changed) writeState(ctx, state);
  return state;
}

function withLock<T>(ctx: Ctx, fn: () => T): T {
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

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          // Boolean flags do not swallow the next positional argument.
          if (['json', 'integration', 'all', 'help'].includes(key)) flags[key] = true;
          else flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function requireAgent(ctx: Ctx, flags: Flags): string {
  const fromFlag = typeof flags.agent === 'string' ? flags.agent.trim() : '';
  const fromCtx = (ctx.agent ?? '').trim();
  const fromEnv = (process.env.BOARD_AGENT ?? '').trim();
  const agent = fromFlag || fromCtx || fromEnv;
  if (!agent) throw new Error('Missing --agent <name> (or set BOARD_AGENT).');
  return agent;
}

/** Like requireAgent, but rejects names that are not a roster or history name. */
function requireKnownAgent(ctx: Ctx, flags: Flags): string {
  const agent = requireAgent(ctx, flags);
  if (!isKnownAgent(agent)) {
    throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
  }
  return agent;
}

/** New work must use a current account slot name, never an old history name. */
function requireRosterAgent(ctx: Ctx, flags: Flags): string {
  const agent = requireAgent(ctx, flags);
  if (!isKnownAgent(agent)) {
    throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
  }
  if (isLeadAgent(agent)) {
    throw new Error(`${agent} is an old lead name. One chat = one main agent now; use your account slot name such as agent-a1.`);
  }
  if (!isRosterAgent(agent)) {
    throw new Error(`${agent} is a legacy history-only name. Use a current account slot name such as agent-a1 or taskmaster-a1.`);
  }
  return agent;
}

/** Accept, reopen and add are taskmaster-only actions on current slot names. */
function requireTaskmaster(ctx: Ctx, flags: Flags): string {
  const agent = requireRosterAgent(ctx, flags);
  if (agentRole(agent) !== 'taskmaster') {
    throw new Error(`${agent} is not a taskmaster. Only current taskmaster slots (taskmaster-a1/a2, taskmaster-b1/b2) can do this.`);
  }
  return agent;
}

/** The right clear command for a current roster agent. */
function clearHint(agent: string): string {
  return `bun run board now --agent ${agent} --clear`;
}

/** Extract the first GitHub pull request URL from a note. */
export function extractPrUrl(text: string): string | null {
  const match = PR_URL_PATTERN.exec(text ?? '');
  return match ? match[0] : null;
}

/** Open chat slots that are still fresh. Returns agent -> opened/last refreshed ISO time. */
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

function activeSlotCountForAccount(state: BoardState, accountId: string, now: number, ignoreAgent?: string): number {
  return activeSlotEntries(state, now).filter((entry) => {
    if (entry.agent === ignoreAgent) return false;
    return agentAccount(entry.agent) === accountId;
  }).length;
}

function openSlotForAgent(ctx: Ctx, state: BoardState, agent: string): void {
  const at = nowIso(ctx);
  if (!state.activeSlots || typeof state.activeSlots !== 'object' || Array.isArray(state.activeSlots)) state.activeSlots = {};
  state.activeSlots[agent] = at;
}

/** Last update (heartbeat) time of a live line; older state without `at` uses `since`. */
function liveUpdatedIso(line: { since?: unknown; at?: unknown } | null | undefined): string | null {
  if (!line || typeof line !== 'object') return null;
  const at = typeof line.at === 'string' && Number.isFinite(Date.parse(line.at)) ? line.at : null;
  const since = typeof line.since === 'string' && Number.isFinite(Date.parse(line.since)) ? line.since : null;
  return at ?? since;
}

function liveStartedIso(line: { since?: unknown } | null | undefined, fallback: string): string {
  if (!line || typeof line !== 'object') return fallback;
  return typeof line.since === 'string' && Number.isFinite(Date.parse(line.since)) ? line.since : fallback;
}

function liveEntries(state: BoardState): LiveEntry[] {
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

function clearLiveLine(state: BoardState, agent: string): boolean {
  if (!state.live || typeof state.live !== 'object' || Array.isArray(state.live)) return false;
  if (!(agent in state.live)) return false;
  delete state.live[agent];
  if (Object.keys(state.live).length === 0) delete state.live;
  return true;
}

function recordActivity(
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

function compareTasks(a: TaskCard, b: TaskCard): number {
  if (a.stage !== b.stage) return a.stage - b.stage;
  const laneA = LANE_ORDER.get(a.lane) ?? 99;
  const laneB = LANE_ORDER.get(b.lane) ?? 99;
  if (laneA !== laneB) return laneA - laneB;
  return a.id.localeCompare(b.id);
}

// Count how many blocked cards become ready when a card is accepted.
// A blocked card counts for the one dependency it still waits for.
function unlockCounts(cards: TaskCard[], state: BoardState): Map<string, number> {
  const counts = new Map<string, number>();
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (task?.status !== 'blocked' || isProposalCard(task)) continue;
    const unmet = card.deps.filter((dep) => state.tasks[dep]?.status !== 'accepted');
    if (unmet.length === 1) counts.set(unmet[0], (counts.get(unmet[0]) ?? 0) + 1);
  }
  return counts;
}

function compareByUnlock(a: TaskCard, b: TaskCard, unlocks: Map<string, number>): number {
  const diff = (unlocks.get(b.id) ?? 0) - (unlocks.get(a.id) ?? 0);
  return diff !== 0 ? diff : compareTasks(a, b);
}

function cardSummary(card: TaskCard, unlocks = 0): Record<string, unknown> {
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

function statusCounts(cards: TaskCard[], state: BoardState): Record<Status, number> {
  const counts: Record<Status, number> = { blocked: 0, ready: 0, claimed: 0, accepted: 0 };
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (!task || isProposalCard(task)) continue;
    const status = task.status;
    if (status && (STATUSES as readonly string[]).includes(status)) counts[status]++;
  }
  return counts;
}

function proposalCounts(cards: TaskCard[], state: BoardState): { proposed: number; declined: number } {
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

function activeTaskCards(cards: TaskCard[], state: BoardState): TaskCard[] {
  return cards.filter((card) => state.tasks[card.id]?.status === 'claimed');
}

function findPathOverlap(a: TaskCard, b: TaskCard): { pa: string; pb: string } | null {
  for (const pa of a.writePaths) {
    for (const pb of b.writePaths) {
      if (pathsOverlap(pa, pb)) return { pa, pb };
    }
  }
  return null;
}

function findClaimConflict(card: TaskCard, active: TaskCard[]): { other: TaskCard; pa: string; pb: string } | null {
  for (const other of active) {
    const overlap = findPathOverlap(other, card);
    if (overlap) return { other, ...overlap };
  }
  return null;
}

function latestNote(task: TaskState | undefined): { at: string; agent: string; note: string } | null {
  if (!task) return null;
  for (let i = task.history.length - 1; i >= 0; i--) {
    const entry = task.history[i];
    if (entry.note && entry.note.trim()) return { at: entry.at, agent: entry.agent, note: entry.note };
  }
  return null;
}

function activeClaims(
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

function lastActivityMs(task: TaskState): number {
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
    task.status = depsAccepted(card, state) ? 'ready' : 'blocked';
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

export function validate(cards: TaskCard[], state: BoardState): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map<string, TaskCard>();
  const thinContext: string[] = [];
  const thinTest: string[] = [];

  for (const card of cards) {
    if (byId.has(card.id)) errors.push(`Duplicate task id ${card.id}`);
    byId.set(card.id, card);
    if (!/^[A-Z]+-\d{3}$/.test(card.id)) errors.push(`${card.id}: id must match LANE-000`);
    if (card.file !== `${card.id}.md`) errors.push(`${card.id}: filename ${card.file} must be ${card.id}.md`);
    const lane = LANE_BY_ID.get(card.lane);
    if (!lane) errors.push(`${card.id}: unknown lane ${card.lane}`);
    else if (!card.id.startsWith(`${lane.prefix}-`)) errors.push(`${card.id}: id prefix must be ${lane.prefix}`);
    if (!Number.isInteger(card.stage) || card.stage < 0 || card.stage > 4) errors.push(`${card.id}: stage must be 0..4`);
    if (!['S', 'M', 'L'].includes(card.size)) errors.push(`${card.id}: size must be S, M, or L`);
    if (!card.title.trim()) errors.push(`${card.id}: title is empty`);
    if (card.writePaths.length === 0) errors.push(`${card.id}: write_paths is empty`);
    if (card.acceptance.length === 0) errors.push(`${card.id}: acceptance is empty`);
    for (const writePath of card.writePaths) {
      const normalized = normalizePath(writePath);
      if (!normalized || normalized.startsWith('/') || normalized.includes('..')) {
        errors.push(`${card.id}: bad write path ${writePath}`);
      }
      const shared = coversShared(writePath);
      if (shared && !card.integration) {
        errors.push(`${card.id}: write path ${writePath} covers shared file or area ${shared} but integration is not true`);
      }
      if (!card.integration && hasGlob(writePath)) {
        errors.push(`${card.id}: write path ${writePath} uses a glob; non-integration cards must list explicit files`);
      }
      for (const forbidden of FORBIDDEN_WRITE_PREFIXES) {
        if (normalized === forbidden || normalized.startsWith(`${forbidden}/`) || pathCovers(writePath, `${forbidden}/x`)) {
          errors.push(`${card.id}: write path ${writePath} covers read-only area ${forbidden}`);
        }
      }
    }
    if (card.integration) {
      const listsSharedOrQueue = card.writePaths.some(
        (writePath) => coversShared(writePath) !== null || coversIntegrationQueue(writePath) !== null,
      );
      // integration: true is also needed when a card overlaps the write paths of an
      // accepted non-integration card (hot file or test file). That overlap is valid
      // justification for integration and must not raise a warning.
      const overlapsNonIntegration = cards.some(
        (other) => other.id !== card.id && !other.integration && findPathOverlap(card, other) !== null,
      );
      if (!listsSharedOrQueue && !overlapsNonIntegration) {
        warnings.push(`${card.id}: integration task does not list a shared file or area`);
      }
    }
  }

  const planned = cards.filter((card) => card.planned);
  if (planned.length !== PLANNED_TOTAL) {
    errors.push(`Planned cards: expected ${PLANNED_TOTAL}, found ${planned.length}`);
  }
  for (const lane of LANES) {
    const count = planned.filter((card) => card.lane === lane.id).length;
    if (count !== lane.planned) errors.push(`Lane ${lane.id}: expected ${lane.planned} planned cards, found ${count}`);
  }
  for (const [stageKey, expected] of Object.entries(STAGE_PLANNED)) {
    const stage = Number(stageKey);
    const count = planned.filter((card) => card.stage === stage).length;
    if (count !== expected) errors.push(`Stage ${stage}: expected ${expected} planned cards, found ${count}`);
  }
  if (cards.length < PLANNED_TOTAL) errors.push(`Total cards: expected at least ${PLANNED_TOTAL}, found ${cards.length}`);

  for (let i = 0; i < cards.length; i++) {
    const a = cards[i];
    if (a.integration) continue;
    for (let j = i + 1; j < cards.length; j++) {
      const b = cards[j];
      if (b.integration) continue;
      const overlap = findPathOverlap(a, b);
      if (overlap) {
        errors.push(`Write-path overlap between non-integration cards: ${a.id} (${overlap.pa}) and ${b.id} (${overlap.pb})`);
      }
    }
  }

  for (const card of cards) {
    for (const depId of card.deps) {
      if (depId === card.id) errors.push(`${card.id}: depends on itself`);
      const dep = byId.get(depId);
      if (!dep) {
        errors.push(`${card.id}: unknown dependency ${depId}`);
        continue;
      }
      if (dep.stage > card.stage) {
        errors.push(`${card.id}: stage ${card.stage} depends on later-stage task ${depId} (stage ${dep.stage})`);
      }
    }
  }

  const color = new Map<string, number>();
  const stack: string[] = [];
  const visit = (id: string): void => {
    const current = color.get(id) ?? 0;
    if (current === 1) {
      errors.push(`Dependency cycle: ${[...stack, id].join(' -> ')}`);
      return;
    }
    if (current === 2) return;
    color.set(id, 1);
    stack.push(id);
    const card = byId.get(id);
    if (card) {
      for (const depId of card.deps) {
        if (byId.has(depId)) visit(depId);
      }
    }
    stack.pop();
    color.set(id, 2);
  };
  for (const card of cards) visit(card.id);

  for (const gateId of GATE_IDS) {
    const gate = byId.get(gateId);
    if (!gate) {
      errors.push(`Missing gate task ${gateId}`);
      continue;
    }
    const expected = new Set(
      cards.filter((card) => card.planned && card.stage === gate.stage && card.id !== gateId).map((card) => card.id),
    );
    if (gateId === 'QA-016') expected.add('QA-015');
    const actual = new Set(gate.deps);
    for (const id of expected) {
      if (!actual.has(id)) errors.push(`${gateId}: missing gate dependency ${id}`);
    }
    for (const id of actual) {
      if (!expected.has(id)) errors.push(`${gateId}: unexpected gate dependency ${id}`);
    }
  }

  if (!state || state.version !== 2 || typeof state.tasks !== 'object' || state.tasks === null) {
    errors.push('State: invalid shape (expected version 2)');
    return { errors, warnings };
  }

  for (const card of cards) {
    const task = state.tasks[card.id];
    if (!task) {
      errors.push(`State: missing task ${card.id}`);
      continue;
    }
    if (!(STATUSES as readonly string[]).includes(task.status)) {
      errors.push(`State: ${card.id} has invalid status ${task.status}`);
      continue;
    }
    const depsOk = depsAccepted(card, state);
    if (task.status === 'accepted') {
      if (!depsOk) errors.push(`State: completed task ${card.id} has unmet dependencies`);
      if (task.claim) errors.push(`State: completed task ${card.id} still has a claim`);
      if (!task.acceptedAt) errors.push(`State: completed task ${card.id} has no acceptedAt`);
    } else if (task.status === 'claimed') {
      if (!depsOk) errors.push(`State: claimed task ${card.id} has unmet dependencies`);
      if (!task.claim || !task.claim.agent) errors.push(`State: claimed task ${card.id} has no claim`);
      else if (!isKnownAgent(task.claim.agent)) errors.push(`State: claim for ${card.id} has unknown agent ${task.claim.agent}`);
      else if (isLeadAgent(task.claim.agent)) errors.push(`State: claim for ${card.id} has chat lead name ${task.claim.agent}`);
    } else if (task.status === 'ready') {
      if (!depsOk) errors.push(`State: ready task ${card.id} has unmet dependencies`);
      if (task.claim) errors.push(`State: ready task ${card.id} has a claim`);
    } else if (task.status === 'blocked') {
      if (!isProposalCard(task) && depsOk) errors.push(`State: blocked task ${card.id} has all dependencies completed`);
      if (task.claim) errors.push(`State: blocked task ${card.id} has a claim`);
    }
    if (isProposalCard(task) && task.status !== 'blocked') {
      errors.push(`State: proposed or declined task ${card.id} must stay blocked`);
    }
    if (task.proposal !== undefined) {
      const proposal = task.proposal as unknown;
      if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
        errors.push(`State: ${card.id} proposal must be an object`);
      } else {
        const p = proposal as Partial<Proposal>;
        if (typeof p.by !== 'string' || !isKnownAgent(p.by)) errors.push(`State: ${card.id} proposal has unknown proposer ${String(p.by)}`);
        if (typeof p.at !== 'string' || !Number.isFinite(Date.parse(p.at))) errors.push(`State: ${card.id} proposal has an invalid time`);
        if (typeof p.why !== 'string' || !p.why.trim()) errors.push(`State: ${card.id} proposal has no reason`);
      }
    }
    if (task.decline !== undefined) {
      const decline = task.decline as unknown;
      if (!decline || typeof decline !== 'object' || Array.isArray(decline)) {
        errors.push(`State: ${card.id} decline must be an object`);
      } else {
        const d = decline as Partial<Decline>;
        if (typeof d.by !== 'string' || !isKnownAgent(d.by)) errors.push(`State: ${card.id} decline has unknown taskmaster ${String(d.by)}`);
        if (typeof d.at !== 'string' || !Number.isFinite(Date.parse(d.at))) errors.push(`State: ${card.id} decline has an invalid time`);
        if (typeof d.note !== 'string' || !d.note.trim()) errors.push(`State: ${card.id} decline has no note`);
      }
    }
    if (task.suggestions !== undefined) {
      if (!Array.isArray(task.suggestions)) {
        errors.push(`State: ${card.id} suggestions must be a list`);
      } else {
        task.suggestions.forEach((raw, index) => {
          const label = `State: ${card.id} suggestion ${index + 1}`;
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            errors.push(`${label} is invalid`);
            return;
          }
          if (typeof raw.agent !== 'string' || !isKnownAgent(raw.agent)) errors.push(`${label} has unknown author ${String(raw.agent)}`);
          if (typeof raw.at !== 'string' || !Number.isFinite(Date.parse(raw.at))) errors.push(`${label} has an invalid time`);
          if (typeof raw.note !== 'string' || !raw.note.trim()) errors.push(`${label} is empty`);
          if (raw.dismissedAt !== undefined && (typeof raw.dismissedAt !== 'string' || !Number.isFinite(Date.parse(raw.dismissedAt)))) {
            errors.push(`${label} has an invalid dismissed time`);
          }
          if (raw.dismissedBy !== undefined && (typeof raw.dismissedBy !== 'string' || !isKnownAgent(raw.dismissedBy))) {
            errors.push(`${label} has an invalid dismisser`);
          }
        });
      }
    }
    if (card.seed && task.status !== 'accepted') errors.push(`State: seed task ${card.id} must be completed`);
    // Thin old cards only warn; only new cards must carry context and a test command.
    if (!card.context || isTitleRepeatingText(card.context, card.title)) thinContext.push(card.id);
    if (!card.testCommand) thinTest.push(card.id);
  }
  const listIds = (ids: string[]): string => `${ids.slice(0, 12).join(', ')}${ids.length > 12 ? `, and ${ids.length - 12} more` : ''}`;
  if (thinContext.length > 0) {
    warnings.push(`${thinContext.length} card(s) have no real Context / Why text (old thin cards still load and work): ${listIds(thinContext)}`);
  }
  if (thinTest.length > 0) {
    warnings.push(`${thinTest.length} card(s) have no Test command (old thin cards still load and work): ${listIds(thinTest)}`);
  }
  for (const id of Object.keys(state.tasks)) {
    if (!byId.has(id)) errors.push(`State: unknown task ${id}`);
  }

  const active = activeTaskCards(cards, state);
  const byAgent = new Map<string, string[]>();
  for (const card of active) {
    const agent = state.tasks[card.id]?.claim?.agent ?? '';
    const list = byAgent.get(agent) ?? [];
    list.push(card.id);
    byAgent.set(agent, list);
  }
  for (const [agent, ids] of byAgent) {
    const activeIds = ids.filter((id) => state.tasks[id]?.claim?.parked !== true);
    const parkedIds = ids.filter((id) => state.tasks[id]?.claim?.parked === true);
    if (activeIds.length > 1) errors.push(`State: agent ${agent} holds multiple active tasks: ${activeIds.join(', ')}`);
    if (parkedIds.length > 1) errors.push(`State: agent ${agent} holds multiple parked tasks: ${parkedIds.join(', ')}`);
  }
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const overlap = findPathOverlap(active[i], active[j]);
      if (overlap) {
        errors.push(`State: active claims overlap: ${active[i].id} (${overlap.pa}) and ${active[j].id} (${overlap.pb})`);
      }
    }
  }

  if (state.live !== undefined) {
    if (typeof state.live !== 'object' || state.live === null || Array.isArray(state.live)) {
      errors.push('State: live must be an object keyed by agent name');
    } else {
      for (const [agent, line] of Object.entries(state.live)) {
        if (!isKnownAgent(agent)) errors.push(`State: live line for unknown agent ${agent}`);
        if (!line || typeof line !== 'object') {
          errors.push(`State: live line for ${agent} is invalid`);
          continue;
        }
        const note = line.note;
        const since = line.since;
        if (typeof note !== 'string' || !note.trim()) errors.push(`State: live line for ${agent} is empty`);
        else if (/[\r\n]/.test(note)) errors.push(`State: live line for ${agent} must be one line`);
        else if (note.length > LIVE_NOTE_MAX) errors.push(`State: live line for ${agent} is longer than ${LIVE_NOTE_MAX} characters`);
        if (typeof since !== 'string' || !Number.isFinite(Date.parse(since))) {
          errors.push(`State: live line for ${agent} has an invalid time`);
        }
        if (line.cardId !== undefined && (typeof line.cardId !== 'string' || !line.cardId.trim())) {
          errors.push(`State: live line for ${agent} has an invalid cardId`);
        }
      }
    }
  }

  if (state.activity !== undefined) {
    if (typeof state.activity !== 'object' || state.activity === null || Array.isArray(state.activity)) {
      errors.push('State: activity must be an object keyed by agent name');
    } else {
      const kinds = ['claimed', 'parked', 'submitted', 'note', 'live'];
      for (const [agent, entry] of Object.entries(state.activity)) {
        if (!isKnownAgent(agent)) errors.push(`State: activity for unknown agent ${agent}`);
        if (!entry || typeof entry !== 'object') {
          errors.push(`State: activity for ${agent} is invalid`);
          continue;
        }
        if (typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))) {
          errors.push(`State: activity for ${agent} has an invalid time`);
        }
        if (typeof entry.kind !== 'string' || !kinds.includes(entry.kind)) {
          errors.push(`State: activity for ${agent} has an invalid kind`);
        }
        if (typeof entry.doing !== 'string' || !entry.doing.trim()) {
          errors.push(`State: activity for ${agent} is empty`);
        } else if (/[\r\n]/.test(entry.doing)) {
          errors.push(`State: activity for ${agent} must be one line`);
        }
      }
    }
  }

  if (state.activeSlots !== undefined) {
    if (typeof state.activeSlots !== 'object' || state.activeSlots === null || Array.isArray(state.activeSlots)) {
      errors.push('State: activeSlots must be an object keyed by agent name');
    } else {
      const perAccount = new Map<string, number>();
      for (const [agent, at] of Object.entries(state.activeSlots)) {
        if (!isRosterAgent(agent)) errors.push(`State: active slot for non-roster agent ${agent}`);
        if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) {
          errors.push(`State: active slot for ${agent} has an invalid time`);
        }
        const account = agentAccount(agent);
        if (account) perAccount.set(account, (perAccount.get(account) ?? 0) + 1);
      }
      for (const group of ACCOUNT_GROUPS) {
        const count = perAccount.get(group.account) ?? 0;
        if (count > group.maxActiveChats) {
          errors.push(`State: account ${group.account} has ${count} active slots (max ${group.maxActiveChats})`);
        }
      }
    }
  }

  if (state.allHands !== undefined) {
    const ah = state.allHands;
    if (!ah || typeof ah !== 'object' || Array.isArray(ah)) {
      errors.push('State: allHands must be an object');
    } else {
      if (typeof ah.active !== 'boolean') errors.push('State: allHands.active must be true or false');
      if (ah.by !== 'advisor') errors.push('State: allHands.by must be advisor');
      if (typeof ah.since !== 'string' || !Number.isFinite(Date.parse(ah.since))) {
        errors.push('State: allHands.since has an invalid time');
      }
      if (ah.note !== undefined) {
        if (typeof ah.note !== 'string') errors.push('State: allHands.note must be text');
        else {
          if (/[\r\n]/.test(ah.note)) errors.push('State: allHands.note must be one line');
          if (ah.note.length > ALL_HANDS_NOTE_MAX) errors.push(`State: allHands.note is longer than ${ALL_HANDS_NOTE_MAX} characters`);
        }
      }
    }
  }

  return { errors, warnings };
}

function validateCardInput(input: {
  id?: string;
  title?: string;
  stage?: number;
  lane?: string;
  size?: string;
  deps?: string[];
  writePaths?: string[];
  acceptance?: string[];
  integration?: boolean;
}): string[] {
  const errors: string[] = [];
  if (!input.id || !/^[A-Z]+-\d{3}$/.test(input.id)) errors.push('id must match LANE-000 (for example FND-017)');
  if (!input.title || !input.title.trim()) errors.push('--title is required');
  const lane = input.lane ? LANE_BY_ID.get(input.lane) : undefined;
  if (!lane) errors.push(`unknown lane ${input.lane ?? '(missing)'}`);
  else if (input.id && !input.id.startsWith(`${lane.prefix}-`)) errors.push(`id prefix must be ${lane.prefix} for lane ${lane.id}`);
  if (!Number.isInteger(input.stage) || (input.stage as number) < 0 || (input.stage as number) > 4) errors.push('--stage must be 0..4');
  if (!input.size || !['S', 'M', 'L'].includes(input.size)) errors.push('--size must be S, M, or L');
  if (!input.writePaths || input.writePaths.length === 0) errors.push('--write is required');
  if (!input.acceptance || input.acceptance.length === 0) errors.push('--accept is required');
  for (const writePath of input.writePaths ?? []) {
    const normalized = normalizePath(writePath);
    if (!normalized || normalized.startsWith('/') || normalized.includes('..')) errors.push(`bad write path ${writePath}`);
    if (!input.integration && hasGlob(writePath)) errors.push(`write path ${writePath} uses a glob; set integration: true or list explicit files`);
    for (const forbidden of FORBIDDEN_WRITE_PREFIXES) {
      if (normalized === forbidden || normalized.startsWith(`${forbidden}/`) || pathCovers(writePath, `${forbidden}/x`)) {
        errors.push(`write path ${writePath} covers read-only area ${forbidden}`);
      }
    }
    const shared = coversShared(writePath);
    if (shared && !input.integration) errors.push(`write path ${writePath} covers shared file or area ${shared}; set integration: true`);
  }
  return errors;
}

function compactText(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 3).trimEnd()}...` : flat;
}

function compactAcceptance(card: TaskCard, max = 200): string {
  const checks = card.acceptance.map((check) => check.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (checks.length === 0) return '(none recorded)';
  const shown = checks.length <= 2 ? checks.join(' | ') : `${checks.slice(0, 2).join(' | ')} (+${checks.length - 2} more)`;
  return compactText(shown, max);
}

/** Shared card list lines for `board next` and the captured-output next view. */
function cardListLines(card: TaskCard, unlocks: Map<string, number>): string[] {
  return [
    `${card.id}  ${card.title}`,
    `  stage ${card.stage} | ${card.lane} | size ${card.size}${isIntegrationCard(card) ? ' | integration/queue' : ''}`,
    `  unlocks: ${unlocks.get(card.id) ?? 0} card(s) when completed`,
    ...(card.deps.length > 0 ? [`  deps: ${card.deps.join(', ')}`] : []),
    `  write paths: ${card.writePaths.join(', ')}`,
    `  context: ${card.context ? compactText(card.context, 160) : '(none recorded)'}`,
    `  acceptance: ${compactAcceptance(card)}`,
  ];
}

function formatNext(ready: TaskCard[], shown: TaskCard[], unlocks: Map<string, number>, agent = ''): string {
  if (shown.length === 0) {
    if (ready.length === 0) {
      return 'No ready card is claimable right now. Wait for dependencies or active claims to clear; do not claim blocked cards.\n';
    }
    return 'No ready tasks match. Run `bun run board status` or `bun run board verify`.\n';
  }
  const lines: string[] = [];
  const header = agent
    ? `Ready tasks (${shown.length} of ${ready.length} claimable for ${agent}; any roster agent may claim any ready card):`
    : `Ready tasks (${shown.length} of ${ready.length} claimable; any roster agent may claim any ready card):`;
  lines.push(header);
  for (const card of shown) {
    lines.push('');
    lines.push(...cardListLines(card, unlocks));
  }
  lines.push('', 'Claim one with: bun run board claim <task-id> --agent <name>');
  return `${lines.join('\n')}\n`;
}

function nextSelection(cards: TaskCard[], state: BoardState, flags: Flags): { ready: TaskCard[]; shown: TaskCard[]; unlocks: Map<string, number>; agent: string; allHands: boolean } {
  const lane = typeof flags.lane === 'string' ? flags.lane : null;
  const stage = flags.stage !== undefined ? Number(flags.stage) : null;
  const limit = flags.limit !== undefined ? Math.max(1, Number(flags.limit)) : 5;
  const agent = typeof flags.agent === 'string' ? flags.agent.trim() : '';
  if (lane && !LANE_BY_ID.has(lane)) throw new Error(`Unknown lane: ${lane}`);
  if (stage !== null && (!Number.isInteger(stage) || stage < 0 || stage > 4)) {
    throw new Error('--stage must be 0, 1, 2, 3, or 4.');
  }
  if (!Number.isFinite(limit)) throw new Error('--limit must be a number.');
  if (agent) {
    if (!isKnownAgent(agent)) {
      throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
    }
    if (isLeadAgent(agent)) {
      throw new Error(`${agent} is an old lead name and cannot claim cards. Use your account slot name such as agent-a1.`);
    }
    if (!isRosterAgent(agent)) {
      throw new Error(`${agent} is a legacy history-only name and cannot claim new cards. Use a current slot name such as agent-a1 or taskmaster-a1.`);
    }
  }
  const active = activeTaskCards(cards, state);
  const unlocks = unlockCounts(cards, state);
  const base = cards
    .filter((card) => {
      const task = state.tasks[card.id];
      if (task?.status !== 'ready' || isProposalCard(task)) return false;
      if (lane && card.lane !== lane) return false;
      if (stage !== null && card.stage !== stage) return false;
      return findClaimConflict(card, active) === null;
    })
    .sort((a, b) => compareByUnlock(a, b, unlocks));
  return { ready: base, shown: base.slice(0, limit), unlocks, agent, allHands: allHandsActive(state) };
}

function printCardList(shown: TaskCard[], unlocks: Map<string, number>): void {
  for (const card of shown) {
    console.log('');
    for (const line of cardListLines(card, unlocks)) console.log(line);
  }
}

export function cmdNext(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  const { ready, shown, unlocks, agent } = nextSelection(cards, state, flags);
  if (flags.json) {
    console.log(JSON.stringify(shown.map((card) => cardSummary(card, unlocks.get(card.id) ?? 0)), null, 2));
    return;
  }
  if (shown.length === 0) {
    console.log('No ready card is claimable right now. Wait for dependencies or active claims to clear; do not claim blocked cards.');
    return;
  }
  const header = agent
    ? `Ready tasks (${shown.length} of ${ready.length} claimable for ${agent}; any roster agent may claim any ready card):`
    : `Ready tasks (${shown.length} of ${ready.length} claimable; any roster agent may claim any ready card):`;
  console.log(header);
  printCardList(shown, unlocks);
  console.log('');
  console.log('Claim one with: bun run board claim <task-id> --agent <name>');
}

export const ETA_MIN_MINUTES = 1;
export const ETA_MAX_MINUTES = 240;

/** Parse the optional claim-time --eta flag: a whole number of minutes from 1 to 240. */
export function parseEtaMinutes(raw: string | boolean | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) {
    throw new Error('--eta must be a whole number of minutes from 1 to 240, for example --eta 15.');
  }
  const minutes = Number(text);
  if (!Number.isInteger(minutes) || minutes < ETA_MIN_MINUTES || minutes > ETA_MAX_MINUTES) {
    throw new Error('--eta must be a whole number of minutes from 1 to 240, for example --eta 15.');
  }
  return minutes;
}

export function cmdClaim(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board claim <task-id> --agent <name> [--eta <minutes>]');
  const agent = requireAgent(ctx, flags);
  if (!isKnownAgent(agent)) {
    throw new Error(`Unknown agent: ${agent}. Use a roster name such as agent-a1 or taskmaster-a1.`);
  }
  if (isLeadAgent(agent)) {
    throw new Error(`${agent} is an old lead name and cannot claim cards. Use your account slot name such as agent-a1.`);
  }
  if (!isRosterAgent(agent)) {
    throw new Error(`${agent} is a legacy history-only name and cannot claim new cards. Use a current slot name such as agent-a1 or taskmaster-a1.`);
  }
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);

  if (isDeclinedProposal(task)) throw new Error(`Task ${id} is a declined proposal and cannot be claimed.`);
  if (isPendingProposal(task)) {
    throw new Error(`Task ${id} is a pending proposal and cannot be claimed. A taskmaster must approve it first: bun run board approve ${id} --agent taskmaster-a1`);
  }
  if (task.status === 'blocked') {
    const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
    throw new Error(`Task ${id} is blocked by: ${unmet.join(', ')}`);
  }
  if (task.status === 'claimed') throw new Error(`Task ${id} is already claimed by ${task.claim?.agent ?? 'unknown'}.`);
  if (task.status === 'accepted') throw new Error(`Task ${id} is already completed.`);
  if (task.status !== 'ready') throw new Error(`Task ${id} is ${task.status}, not ready.`);

  const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
  if (unmet.length > 0) throw new Error(`Task ${id} has unmet dependencies: ${unmet.join(', ')}`);

  const active = activeTaskCards(cards, state);

  const held = active.filter(
    (item) => state.tasks[item.id]?.claim?.agent === agent && state.tasks[item.id]?.claim?.parked !== true,
  );
  if (held.length > 0) throw new Error(`Agent ${agent} already holds ${held[0].id}. Submit, park or release it first.`);

  const conflict = findClaimConflict(card, active);
  if (conflict) throw new Error(`Write path overlap with active task ${conflict.other.id}: ${conflict.pa} vs ${conflict.pb}`);

  const etaMinutes = parseEtaMinutes(flags.eta as string | boolean | undefined);
  const at = nowIso(ctx);
  task.status = 'claimed';
  task.claim = etaMinutes === undefined ? { agent, at } : { agent, at, etaMinutes };
  task.history.push({ at, event: 'claimed', agent });
  // Starting card work replaces any special-task live line for this agent.
  clearLiveLine(state, agent);
  recordActivity(state, agent, at, 'claimed', simplifyCardTitle(card.title), id, card.title);
  writeState(ctx, state);

  console.log(`Claimed ${id} for ${agent}.`);
  console.log(`Topic label: ${card.lane} (any roster agent may claim any ready card).`);
  console.log(`Title: ${card.title}`);
  if (etaMinutes !== undefined) console.log(`ETA: ~${etaMinutes}m (rough claim-time estimate).`);
  console.log(`Write paths (edit only these): ${card.writePaths.join(', ')}`);
  console.log('Acceptance checks:');
  for (const check of card.acceptance) console.log(`  - ${check}`);
  console.log('Run `bun run check` and the focused tests before you submit.');
  console.log(`When done: bun run board submit ${id} --agent ${agent} --note "bun run check pass; <focused tests>"`);
}

export function cmdPark(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board park <task-id> --agent <name> --note "<why>"');
  const agent = requireKnownAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'claimed') throw new Error(`Task ${id} is ${task.status}; only claimed tasks can be parked.`);
  if (task.claim?.agent !== agent) throw new Error(`Task ${id} is claimed by ${task.claim?.agent ?? 'unknown'}, not ${agent}.`);
  if (task.claim.parked) throw new Error(`Task ${id} is already parked for ${agent}.`);
  const otherParked = cards.find(
    (other) =>
      other.id !== id &&
      state.tasks[other.id]?.status === 'claimed' &&
      state.tasks[other.id]?.claim?.agent === agent &&
      state.tasks[other.id]?.claim?.parked === true,
  );
  if (otherParked) throw new Error(`Agent ${agent} already holds parked ${otherParked.id}. Submit or release it first.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Park needs a reason: use --note "<why, for example: check fails only in another claim>".');
  const at = nowIso(ctx);
  task.claim.parked = true;
  task.claim.at = at;
  task.history.push({ at, event: 'parked', agent, note });
  recordActivity(state, agent, at, 'parked', simplifyText(`Paused: ${note}`), id, card.title);
  clearCardLiveLine(cards, state, agent, id);
  writeState(ctx, state);
  console.log(`Parked ${id} for ${agent}. The claim stays yours and still blocks overlapping write paths.`);
  console.log('You may hold one active claim plus this parked claim. Report and stop; submit the parked card when check is green.');
  console.log(`Submit ${id} when bun run check is green: bun run board submit ${id} --agent ${agent} --note "<evidence>"`);
}

export function cmdSubmit(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board submit <task-id> --agent <name> --note "<evidence>"');
  const agent = requireKnownAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}`);
  if (task.status !== 'claimed') throw new Error(`Task ${id} is ${task.status}, not claimed.`);
  if (task.claim?.agent !== agent) throw new Error(`Task ${id} is claimed by ${task.claim?.agent ?? 'unknown'}, not ${agent}.`);
  const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
  if (unmet.length > 0) throw new Error(`Task ${id} has unmet dependencies: ${unmet.join(', ')}`);

  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Submit needs evidence: use --note "<checks run and results>". This note is the audit trail for the completed task.');
  const fromFlag = typeof flags.pr === 'string' ? flags.pr.trim() : '';
  const prUrl = fromFlag ? extractPrUrl(fromFlag) : null;
  const finalPrUrl = prUrl ?? extractPrUrl(note);
  if (finalPrUrl) task.prUrl = finalPrUrl;
  const at = nowIso(ctx);
  task.status = 'accepted';
  task.claim = null;
  task.acceptedAt = at;
  task.acceptedBy = agent;
  task.history.push({ at, event: 'accepted', agent, note });
  recordActivity(state, agent, at, 'submitted', simplifyText(`Finished ${id}`), id, card.title);
  clearCardLiveLine(cards, state, agent, id);

  const unblocked: string[] = [];
  for (const other of cards) {
    const otherState = state.tasks[other.id];
    if (!otherState || otherState.status !== 'blocked') continue;
    if (depsAccepted(other, state)) {
      otherState.status = 'ready';
      unblocked.push(other.id);
    }
  }
  writeState(ctx, state);
  console.log(`Completed ${id} by ${agent} (self-certified with evidence).`);
  console.log(`Evidence: ${note}`);
  if (unblocked.length > 0) console.log(`Unblocked: ${unblocked.join(', ')}`);
  if (finalPrUrl) console.log(`PR: ${finalPrUrl}`);
  console.log('A taskmaster on Account A or B may audit completed work and merge the card PR; it will reopen the card if it finds a real gap.');
}

/** Open a chat slot on an account (max 5 active chats per account). */
export function cmdOpen(ctx: Ctx, state: BoardState, flags: Flags): void {
  const agent = requireRosterAgent(ctx, flags);
  const now = ctx.now();
  pruneActiveSlots(state, now);
  const account = agentAccount(agent);
  const group = ACCOUNT_GROUPS.find((item) => item.account === account);
  if (!group) throw new Error(`Unknown account for ${agent}.`);
  const alreadyOpen = activeSlotEntries(state, now).some((entry) => entry.agent === agent);
  const count = activeSlotCountForAccount(state, account, now, agent);
  if (!alreadyOpen && count >= group.maxActiveChats) {
    const openIds = activeSlotEntries(state, now)
      .filter((entry) => agentAccount(entry.agent) === account)
      .map((entry) => entry.agent);
    throw new Error(
      `Account ${account} already has ${count}/${group.maxActiveChats} active chats (${openIds.join(', ')}). Close one first: bun run board close --agent <name>`,
    );
  }
  openSlotForAgent(ctx, state, agent);
  const at = nowIso(ctx);
  if (!state.live) state.live = {};
  const current = state.live[agent];
  if (typeof flags.note === 'string' && flags.note.trim()) {
    const note = validateLiveNote(flags.note);
    const keepSince = current && liveUpdatedIso(current) ? liveStartedIso(current, at) : at;
    state.live[agent] = { note, since: keepSince, at };
    recordActivity(state, agent, at, 'live', note);
  } else if (!current || now - Date.parse(liveUpdatedIso(current) ?? '') > LIVE_LEASE_MS) {
    delete state.live[agent];
  }
  writeState(ctx, state);
  const used = activeSlotCountForAccount(state, account, now);
  console.log(`Opened ${agent} on ${group.label} (${used}/${group.maxActiveChats} active chats).`);
  console.log(`Keep the slot fresh with: bun run board heartbeat --agent ${agent}`);
  console.log(`Close it when the chat ends: bun run board close --agent ${agent}`);
}

/** Close a chat slot and clear its live line. A claim must be submitted or released first. */
export function cmdClose(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  const agent = requireRosterAgent(ctx, flags);
  const now = ctx.now();
  pruneActiveSlots(state, now);
  const force = flags.force === true || flags.force === 'true';
  const held = activeTaskCards(cards, state).filter((card) => state.tasks[card.id]?.claim?.agent === agent);
  if (held.length > 0 && !force) {
    throw new Error(
      `${agent} still holds claimed card(s): ${held.map((card) => card.id).join(', ')}. Submit or release them first, or ask a taskmaster to take over.`,
    );
  }
  const wasOpen = !!state.activeSlots && typeof state.activeSlots[agent] === 'string';
  if (state.activeSlots) {
    delete state.activeSlots[agent];
    if (Object.keys(state.activeSlots).length === 0) delete state.activeSlots;
  }
  clearLiveLine(state, agent);
  writeState(ctx, state);
  const account = agentAccount(agent);
  const group = ACCOUNT_GROUPS.find((item) => item.account === account);
  const used = group ? activeSlotCountForAccount(state, account, now) : 0;
  console.log(
    wasOpen
      ? `Closed ${agent} on ${group?.label ?? account} (${used}/${group?.maxActiveChats ?? 5} active chats).`
      : `${agent} was not open (${used}/${group?.maxActiveChats ?? 5} active chats on ${group?.label ?? account}).`,
  );
  if (held.length > 0) console.log(`Warning: forced close while still holding ${held.map((card) => card.id).join(', ')}.`);
}

export function cmdNote(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  const agent = requireKnownAgent(ctx, flags);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Usage: bun run board note [<task-id>] --agent <name> --note "<text>"');
  const at = nowIso(ctx);
  if (!id) {
    state.notes.push({ at, agent, note });
    recordActivity(state, agent, at, 'note', simplifyText(note));
    writeState(ctx, state);
    console.log(`Check-in added by ${agent}.`);
    console.log(`Note: ${note}`);
    return;
  }
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'claimed' && task.status !== 'accepted' && task.status !== 'ready') {
    throw new Error(`Task ${id} is ${task.status}; task notes are only for claimed, ready or completed tasks.`);
  }
  if (!isTaskmasterName(agent) && task.status === 'claimed' && task.claim?.agent !== agent) {
    throw new Error(`Only the claim owner or a taskmaster can add a note to claimed task ${id}.`);
  }
  task.history.push({ at, event: 'note', agent, note });
  // A note on a claimed task refreshes the claim lease.
  if (task.status === 'claimed' && task.claim) task.claim.at = at;
  recordActivity(state, agent, at, 'note', simplifyText(note), id, card.title);
  writeState(ctx, state);
  console.log(`Note added to ${id} by ${agent}.`);
  console.log(`Note: ${note}`);
}

/**
 * Post, clear or list an agent's live line: a short status for work that is
 * not on a card (a special task). Stored in state.live[agent]; lasts
 * LIVE_LEASE_MS (15 minutes without a heartbeat).
 */
function validateLiveNote(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Missing note text: use --note "<short line>".');
  }
  const note = raw.trim();
  if (!note) throw new Error('The live line is empty. Use --note "<short line>" or --clear.');
  if (/[\r\n]/.test(note)) throw new Error('Keep the live line on one line. Remove line breaks.');
  if (note.length > LIVE_NOTE_MAX) {
    throw new Error(`Keep the live line short: ${LIVE_NOTE_MAX} characters or fewer (this one has ${note.length}).`);
  }
  return note;
}

function resolveCardFlag(ctx: Ctx, cards: TaskCard[], raw: unknown): TaskCard | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Missing card ID: use --card <ID>.');
  }
  const id = raw.trim();
  const list = cards.length ? cards : loadCards(ctx);
  const card = list.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  return card;
}

function activeClaimCardFor(cards: TaskCard[], state: BoardState, agent: string): TaskCard | null {
  return (
    cards.find((card) => {
      const task = state.tasks[card.id];
      return task?.status === 'claimed' && task.claim?.agent === agent && task.claim.parked !== true;
    }) ?? null
  );
}

function cardFromLiveLine(cards: TaskCard[], state: BoardState, agent: string): TaskCard | null {
  const cardId = state.live?.[agent]?.cardId;
  if (typeof cardId !== 'string' || !cardId.trim()) return null;
  return cards.find((card) => card.id === cardId) ?? null;
}

/**
 * A card that is parked, released, accepted or submitted ends its live line,
 * so the page shows the agent as paused or idle with its last action instead
 * of old work. A live line that belongs to another active claim the agent
 * still holds stays.
 */
function clearCardLiveLine(cards: TaskCard[], state: BoardState, agent: string, cardId: string): void {
  const line = state.live?.[agent];
  if (!line) return;
  const liveCardId = typeof line.cardId === 'string' && line.cardId.trim() ? line.cardId.trim() : null;
  const otherActive = activeClaimCardFor(cards, state, agent);
  if (liveCardId === cardId || !otherActive) clearLiveLine(state, agent);
}

/**
 * Post, clear or list an agent's live line: a short status for work that is
 * not on a card (a special task). Stored in state.live[agent]; lasts
 * LIVE_LEASE_MS (15 minutes without a heartbeat). Optional --card links the
 * card the agent is working on. `--chat <n>` sets or clears the live lines of
 * all 4 subagents of that chat at once, so a lead can register its swarm right
 * after spawning it.
 */
export function cmdNow(ctx: Ctx, state: BoardState, flags: Flags, cards: TaskCard[] = []): void {
  const explicitAgent = typeof flags.agent === 'string' ? flags.agent.trim() : '';
  const hasNote = flags.note !== undefined;
  const wantClear = flags.clear !== undefined && flags.clear !== false;
  if (wantClear && hasNote) throw new Error('Use --note "<short line>" or --clear, not both.');
  if (flags.lead !== undefined || flags.chat !== undefined) {
    throw new Error('The 8-chat lead/swarm commands are gone. One chat = one main agent: use --agent agent-a1 (or your account slot name).');
  }
  if (!explicitAgent && !hasNote && !wantClear) {
    const entries = liveEntries(state);
    if (flags.json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    if (entries.length === 0) {
      console.log('Live now (special tasks): none');
      return;
    }
    console.log('Live now (special tasks):');
    for (const entry of entries) {
      const card = entry.cardId ? `  · card ${entry.cardId}` : '';
      const updated = entry.at === entry.since ? '' : ` (updated ${entry.at})`;
      console.log(`  ${entry.agent.padEnd(16)} since ${entry.since}${updated}  — ${entry.note}${card}`);
    }
    return;
  }
  const agent = requireRosterAgent(ctx, flags);
  if (wantClear) {
    const had = clearLiveLine(state, agent);
    if (state.activeSlots && state.activeSlots[agent]) state.activeSlots[agent] = nowIso(ctx);
    writeState(ctx, state);
    console.log(had ? `Live line cleared for ${agent}.` : `No live line was set for ${agent}.`);
    return;
  }
  if (!hasNote) {
    throw new Error('Usage: bun run board now --agent <name> --note "<short line>" | bun run board now --agent <name> --clear | bun run board now [--json]');
  }
  const note = validateLiveNote(flags.note);
  let card = resolveCardFlag(ctx, cards, flags.card);
  if (!card) card = activeClaimCardFor(cards, state, agent);
  const at = nowIso(ctx);
  if (!state.live) state.live = {};
  state.live[agent] = card ? { note, since: at, at, cardId: card.id } : { note, since: at, at };
  if (state.activeSlots && state.activeSlots[agent]) state.activeSlots[agent] = at;
  recordActivity(state, agent, at, 'live', note, card?.id ?? null, card?.title ?? null);
  writeState(ctx, state);
  console.log(`Live line set for ${agent}: ${note}`);
  if (card) console.log(`Card: ${card.id} — ${card.title}`);
  console.log(`The live page shows it live. Clear it when done: ${clearHint(agent)}`);
}

/**
 * Refresh an agent's presence. With --note it works like `now`. Without a
 * note it keeps the current live note (or the active claim description) and
 * refreshes since, so a long task stays visible as working.
 */
export function cmdHeartbeat(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  if (flags.lead !== undefined || flags.chat !== undefined) {
    throw new Error('The 8-chat lead/swarm commands are gone. One chat = one main agent: use --agent agent-a1 (or your account slot name).');
  }
  const agent = requireRosterAgent(ctx, flags);
  const hasNote = flags.note !== undefined;
  let card = resolveCardFlag(ctx, cards, flags.card);
  let note: string;
  if (hasNote) {
    note = validateLiveNote(flags.note);
  } else {
    const previous = state.live?.[agent];
    if (previous && typeof previous.note === 'string' && previous.note.trim()) {
      note = previous.note.trim();
    } else if (card) {
      note = simplifyCardTitle(card.title, LIVE_NOTE_MAX);
    } else {
      const claimed = activeClaimCardFor(cards, state, agent);
      if (claimed) {
        card = claimed;
        note = simplifyCardTitle(claimed.title, LIVE_NOTE_MAX);
      } else {
        // No live line, card or claim: never revive an old finished note as live work.
        note = '';
      }
    }
    if (!note) {
      throw new Error('Heartbeat needs a note or active work: use --note "<short line>".');
    }
    note = validateLiveNote(note);
  }
  if (!card) card = cardFromLiveLine(cards, state, agent);
  if (!card) card = activeClaimCardFor(cards, state, agent);
  const at = nowIso(ctx);
  if (!state.live) state.live = {};
  // A heartbeat keeps the start time of the line and only refreshes its update time.
  const previousLine = state.live[agent];
  const since = previousLine && liveUpdatedIso(previousLine) ? liveStartedIso(previousLine, at) : at;
  state.live[agent] = card ? { note, since, at, cardId: card.id } : { note, since, at };
  if (state.activeSlots && state.activeSlots[agent]) state.activeSlots[agent] = at;
  recordActivity(state, agent, at, 'live', note, card?.id ?? null, card?.title ?? null);
  writeState(ctx, state);
  console.log(`Heartbeat for ${agent}: ${note}`);
  if (card) console.log(`Card: ${card.id} — ${card.title}`);
  console.log(`The live page shows it live. Clear it when done: ${clearHint(agent)}`);
}

/**
 * All-hands mode lets any worker claim any ready card. The Taskmaster turns it
 * on or off for a final push; file locks, write paths, integration rules and
 * checks do not change. Stored in state.allHands.
 */
export function cmdAllHands(ctx: Ctx, state: BoardState, positional: string[], flags: Flags): void {
  const action = (positional[0] ?? 'status').toLowerCase();
  if (action === 'status') {
    const ah = state.allHands;
    if (!ah || !ah.active) {
      console.log('All-hands mode: not set (legacy flag). Every roster agent may claim any ready card.');
      return;
    }
    console.log(`All-hands mode: ON since ${ah.since} by ${ah.by}${ah.note ? ` — ${ah.note}` : ''} (legacy flag). Every roster agent may claim any ready card.`);
    return;
  }
  if (action !== 'on' && action !== 'off') {
    throw new Error('Usage: bun run board allhands on|off --agent advisor [--note "<why>"] | bun run board allhands status');
  }
  const agent = requireAgent(ctx, flags);
  if (agent !== 'advisor') {
    throw new Error('Only the Taskmaster (agent advisor) can turn all-hands mode on or off.');
  }
  if (action === 'off') {
    if (!state.allHands?.active) {
      console.log('All-hands mode is already OFF.');
      return;
    }
    delete state.allHands;
    writeState(ctx, state);
    console.log('All-hands legacy flag is OFF. Claims stay open to every roster agent.');
    return;
  }
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (/[\r\n]/.test(note)) throw new Error('Keep the all-hands note on one line.');
  if (note.length > ALL_HANDS_NOTE_MAX) {
    throw new Error(`Keep the all-hands note short: ${ALL_HANDS_NOTE_MAX} characters or fewer (this one has ${note.length}).`);
  }
  const at = nowIso(ctx);
  state.allHands = { active: true, since: at, by: agent, note };
  writeState(ctx, state);
  console.log('All-hands legacy flag is ON. Claims are already open to every roster agent; file locks, write paths and checks still apply.');
  if (note) console.log(`Note: ${note}`);
}

export function cmdAccept(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board accept <task-id> --agent <name> --note "<evidence>"');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status === 'accepted') throw new Error(`Task ${id} is already completed.`);
  if (task.status === 'blocked') {
    const unmet = card.deps.filter((depId) => state.tasks[depId]?.status !== 'accepted');
    throw new Error(`Task ${id} is blocked by: ${unmet.join(', ')}`);
  }
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Accept needs evidence: use --note "<checks run and results>".');
  const at = nowIso(ctx);
  const claimOwner = task.claim?.agent ?? null;
  task.history.push({ at, event: 'accepted', agent, note });
  task.status = 'accepted';
  task.claim = null;
  task.acceptedAt = at;
  task.acceptedBy = agent;
  if (claimOwner) clearCardLiveLine(cards, state, claimOwner, id);

  const unblocked: string[] = [];
  for (const other of cards) {
    const otherState = state.tasks[other.id];
    if (!otherState || otherState.status !== 'blocked') continue;
    if (depsAccepted(other, state)) {
      otherState.status = 'ready';
      unblocked.push(other.id);
    }
  }
  writeState(ctx, state);
  console.log(`Completed ${id} by ${agent}.`);
  if (unblocked.length > 0) console.log(`Unblocked: ${unblocked.join(', ')}`);
}

export function cmdRelease(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board release <task-id> --agent <name> [--note <text>]');
  const agent = requireKnownAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'claimed') throw new Error(`Task ${id} is ${task.status}; only claimed tasks can be released.`);
  if (!isTaskmasterName(agent) && task.claim?.agent !== agent) {
    throw new Error(`Only the claim owner or a taskmaster can release ${id}.`);
  }
  const note = typeof flags.note === 'string' ? flags.note : '';
  const at = nowIso(ctx);
  const claimOwner = task.claim?.agent ?? null;
  task.claim = null;
  task.status = depsAccepted(card, state) ? 'ready' : 'blocked';
  task.history.push({ at, event: 'released', agent, note });
  if (claimOwner) clearCardLiveLine(cards, state, claimOwner, id);
  writeState(ctx, state);
  console.log(`Released ${id} back to ${task.status}.`);
  if (note) console.log(`Note: ${note}`);
}

export function cmdReopen(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board reopen <task-id> --agent <name> --note "<why>"');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status !== 'accepted') throw new Error(`Task ${id} is ${task.status}; only completed tasks can be reopened.`);
  if (card.seed) throw new Error(`Seed task ${id} cannot be reopened.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Reopen needs a reason: use --note "<why>".');
  const at = nowIso(ctx);
  task.status = depsAccepted(card, state) ? 'ready' : 'blocked';
  task.claim = null;
  delete task.acceptedAt;
  delete task.acceptedBy;
  task.history.push({ at, event: 'reopened', agent, note });

  const reopened: string[] = [id];
  let changed = true;
  while (changed) {
    changed = false;
    for (const other of cards) {
      const otherState = state.tasks[other.id];
      if (!otherState || otherState.status !== 'accepted' || other.seed) continue;
      if (!depsAccepted(other, state)) {
        otherState.status = 'ready';
        otherState.claim = null;
        delete otherState.acceptedAt;
        delete otherState.acceptedBy;
        otherState.history.push({ at, event: 'reopened', agent, note: `Dependency ${id} was reopened` });
        reopened.push(other.id);
        changed = true;
      }
    }
  }
  writeState(ctx, state);
  console.log(`Reopened ${reopened.join(', ')}.`);
  console.log(`Reason: ${note}`);
}

export function cmdAdd(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): string {
  const id = typeof flags.id === 'string' ? flags.id.trim() : '';
  const title = typeof flags.title === 'string' ? flags.title.trim() : '';
  const stage = Number(flags.stage);
  const lane = typeof flags.lane === 'string' ? flags.lane.trim() : '';
  const size = typeof flags.size === 'string' ? flags.size.trim() : '';
  const deps = typeof flags.deps === 'string' && flags.deps !== 'none' ? flags.deps.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const rawWrite = flags.write;
  const writePaths = Array.isArray(rawWrite) ? rawWrite.map(String) : typeof rawWrite === 'string' ? rawWrite.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const rawAccept = flags.accept;
  const acceptance = Array.isArray(rawAccept) ? rawAccept.map(String) : typeof rawAccept === 'string' ? rawAccept.split('|').map((s) => s.trim()).filter(Boolean) : [];
  const integration = flags.integration === true || flags.integration === 'true';
  const why = typeof flags.why === 'string' ? flags.why.trim() : '';
  const testCommand = typeof flags.test === 'string' ? flags.test.trim() : '';
  const summary = typeof flags.summary === 'string' ? flags.summary.trim() : '';
  const outOfScope = typeof flags['out-of-scope'] === 'string' ? flags['out-of-scope'].trim() : '';
  const agent = requireTaskmaster(ctx, flags);

  const input = { id, title, stage, lane, size, deps, writePaths, acceptance, integration };
  const errors = [...validateNewCardText({ title, why, testCommand }), ...validateCardInput(input)];
  if (errors.length > 0) throw new Error(`Cannot add card:\n  - ${errors.join('\n  - ')}`);
  if (cards.some((card) => card.id === id)) throw new Error(`Card ${id} already exists.`);
  const unknownDeps = deps.filter((dep) => !cards.some((card) => card.id === dep));
  if (unknownDeps.length > 0) throw new Error(`Unknown dependency in --deps: ${unknownDeps.join(', ')}`);
  for (const depId of deps) {
    const dep = cards.find((card) => card.id === depId)!;
    if (dep.stage > stage) throw new Error(`Card ${id} (stage ${stage}) cannot depend on later-stage ${depId} (stage ${dep.stage}).`);
  }
  if (!integration) {
    for (const other of cards) {
      if (other.integration) continue;
      const overlap = findPathOverlap(other, { ...other, id, writePaths });
      if (overlap) throw new Error(`Write-path overlap with ${other.id}: ${overlap.pa} vs ${overlap.pb}`);
    }
  }

  const fm: string[] = [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    `stage: ${stage}`,
    `lane: ${lane}`,
    `size: ${size}`,
    'planned: false',
    deps.length > 0 ? `deps: [${deps.join(', ')}]` : 'deps: []',
    'write_paths:',
    ...writePaths.map((p) => `  - ${p}`),
    'acceptance:',
    ...acceptance.map((a) => `  - ${a}`),
  ];
  if (integration) fm.push('integration: true');
  fm.push('---', '');
  const body = buildCardBody({
    id,
    title,
    summary: defaultCardSummary(why, title, summary),
    why,
    stage,
    lane,
    size,
    deps,
    writePaths,
    acceptance,
    integration,
    testCommand,
    outOfScope,
    notes: `Added by ${agent} (board add). The Context / Why and acceptance checks above are the worker's brief. Edit only the write paths. Run the Test command and \`bun run check\` before you submit. Do not edit task cards or board state.`,
  });
  const file = path.join(ctx.backlogDir, `${id}.md`);
  if (!existsSync(ctx.backlogDir)) throw new Error(`Backlog folder not found: ${ctx.backlogDir}`);
  writeFileSync(file, `${fm.join('\n')}\n${body}`, 'utf8');

  const card: TaskCard = {
    id, title, stage, lane: lane as LaneId, size: size as 'S' | 'M' | 'L', deps,
    writePaths, acceptance, integration, seed: false, planned: false, file: `${id}.md`,
  };
  cards.push(card);
  const at = nowIso(ctx);
  state.tasks[id] = {
    status: depsAccepted(card, state) ? 'ready' : 'blocked',
    claim: null,
    history: [{ at, event: 'added', agent, note: title }],
  };
  writeState(ctx, state);
  return id;
}

const TITLE_STOP_WORDS = new Set(['a', 'an', 'the', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'with', 'via', 'from', 'by', 'at', 'new']);

function titleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !TITLE_STOP_WORDS.has(token));
}

/** Word overlap score (Jaccard) between two card titles, 0..1. */
export function titleSimilarity(a: string, b: string): number {
  const ta = new Set(titleTokens(a));
  const tb = new Set(titleTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const token of ta) if (tb.has(token)) common++;
  return common / (ta.size + tb.size - common);
}

/** True when two titles are the same or nearly the same (shared words, not spelling). */
export function titlesNearlySame(a: string, b: string): boolean {
  const na = a.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nb = b.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!na || !nb) return false;
  if (na === nb) return true;
  return titleSimilarity(a, b) >= 0.6;
}

export const MIN_CONTEXT_CHARS = 12;

/** True when context text is empty or only repeats the card title (no real reason). */
export function isTitleRepeatingText(text: string, title: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const t = norm(text);
  const h = norm(title);
  if (!t) return true;
  if (t === h) return true;
  const titleTokens = new Set(h.split(' ').filter(Boolean));
  const textTokens = t.split(' ').filter(Boolean);
  if (textTokens.length > 0 && textTokens.every((token) => titleTokens.has(token) || TITLE_STOP_WORDS.has(token))) return true;
  return titlesNearlySame(text, title) && titleSimilarity(text, title) >= 0.85;
}

/** Rules for new cards and proposals: real --why context that is not the title, plus a focused --test command. */
export function validateNewCardText(input: { title: string; why: string; testCommand: string }): string[] {
  const errors: string[] = [];
  const why = input.why.trim();
  if (!why) {
    errors.push('--why is required: say why the change is needed and what the current behaviour is');
  } else if (/[\r\n]/.test(why)) {
    errors.push('Keep --why on one line.');
  } else if (why.length < MIN_CONTEXT_CHARS) {
    errors.push(`--why is too short (${why.length} characters): give at least ${MIN_CONTEXT_CHARS} characters of context`);
  } else if (isTitleRepeatingText(why, input.title)) {
    errors.push('--why only repeats the title: say why the change is needed and what the current behaviour is');
  }
  const test = input.testCommand.trim();
  if (!test) {
    errors.push('--test is required: name the focused test command, for example bun test tests/<area>/');
  } else if (/[\r\n]/.test(test)) {
    errors.push('Keep --test on one line.');
  } else if (test.length < 3) {
    errors.push('--test is too short: name the focused test command.');
  }
  return errors;
}

/** Summary for a new card: explicit --summary, else the first sentence of the context. */
export function defaultCardSummary(why: string, title: string, explicit = ''): string {
  const given = explicit.replace(/\s+/g, ' ').trim();
  if (given) return /[.!?]$/.test(given) ? given : `${given}.`;
  const flat = why.replace(/\s+/g, ' ').trim();
  const first = flat ? flat.split(/(?<=[.!?])\s/)[0].trim() : '';
  const sentence = first || title;
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/** Markdown body for a new card or proposal: Summary, Context / Why, Scope, Acceptance checks, Test command, optional Out of scope, Notes. */
function buildCardBody(input: {
  id: string;
  title: string;
  summary: string;
  why: string;
  stage: number;
  lane: string;
  size: string;
  deps: string[];
  writePaths: string[];
  acceptance: string[];
  integration: boolean;
  testCommand: string;
  outOfScope: string;
  notes: string;
}): string {
  const lines: string[] = [
    `# ${input.id} — ${input.title}`,
    '',
    '## Summary',
    '',
    input.summary,
    '',
    '## Context / Why',
    '',
    input.why,
    '',
    '## Scope',
    '',
    `- Stage: ${input.stage}`,
    `- Lane: ${input.lane}`,
    `- Size: ${input.size}`,
    `- Dependencies: ${input.deps.length > 0 ? input.deps.join(', ') : 'none'}`,
    `- Write paths: ${input.writePaths.join(', ')}`,
    ...(input.integration ? ['- Integration task: yes (shared file, shared area or integration queue file)'] : []),
    '',
    '## Acceptance checks',
    '',
    ...input.acceptance.map((check) => `- ${check}`),
    '',
    '## Test command',
    '',
    `\`${input.testCommand}\``,
    '',
  ];
  const outOfScope = input.outOfScope.trim();
  if (outOfScope) lines.push('## Out of scope', '', outOfScope, '');
  lines.push('## Notes', '', input.notes, '');
  return lines.join('\n');
}

function nextCardId(cards: TaskCard[], lane: LaneDef): string {
  let max = 0;
  const pattern = new RegExp(`^${lane.prefix}-(\\d+)$`);
  for (const card of cards) {
    const match = pattern.exec(card.id);
    if (match) max = Math.max(max, Number.parseInt(match[1], 10));
  }
  return `${lane.prefix}-${String(max + 1).padStart(3, '0')}`;
}

function findProposalDuplicate(
  cards: TaskCard[],
  candidate: { id: string; title: string; writePaths: string[] },
): { card: TaskCard; reason: string } | null {
  const sameId = cards.find((card) => card.id === candidate.id);
  if (sameId) return { card: sameId, reason: `same ID ${candidate.id}` };
  for (const card of cards) {
    for (const mine of candidate.writePaths) {
      for (const theirs of card.writePaths) {
        if (pathsOverlap(mine, theirs)) return { card, reason: `same write paths (${mine} vs ${theirs})` };
      }
    }
  }
  let best: { card: TaskCard; score: number } | null = null;
  for (const card of cards) {
    if (!titlesNearlySame(candidate.title, card.title)) continue;
    const score = titleSimilarity(candidate.title, card.title);
    if (!best || score > best.score) best = { card, score };
  }
  if (best) return { card: best.card, reason: 'nearly the same title' };
  return null;
}

/**
 * Propose a new card. Any current roster slot may propose. The card is saved
 * as a blocked card with a proposal flag (proposer, time, why) in state and
 * docs/backlog. Duplicates (same write paths, ID or a nearly same title)
 * create nothing and point to `board suggest <CARD-ID>` instead.
 */
export function cmdPropose(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): string {
  const agent = requireRosterAgent(ctx, flags);
  const title = typeof flags.title === 'string' ? flags.title.trim() : '';
  const laneId = typeof flags.lane === 'string' ? flags.lane.trim() : '';
  const why = typeof flags.why === 'string' ? flags.why.trim() : '';
  if (!title) throw new Error('Propose needs a title: use --title "<text>".');
  if (/[\r\n]/.test(title)) throw new Error('Keep the title on one line.');
  const lane = LANE_BY_ID.get(laneId);
  if (!lane) throw new Error(`Unknown lane: ${laneId || '(missing)'}. Use --lane <lane>.`);
  if (!why) throw new Error('Propose needs a reason: use --why "<reason and source card or PR>".');
  if (/[\r\n]/.test(why)) throw new Error('Keep --why on one line.');
  const testCommand = typeof flags.test === 'string' ? flags.test.trim() : '';
  const summary = typeof flags.summary === 'string' ? flags.summary.trim() : '';
  const outOfScope = typeof flags['out-of-scope'] === 'string' ? flags['out-of-scope'].trim() : '';
  const stage = flags.stage === undefined ? 4 : Number(flags.stage);
  const size = flags.size === undefined ? 'M' : String(flags.size).trim();
  const rawWrite = flags.write;
  const writePaths = Array.isArray(rawWrite)
    ? rawWrite.map(String)
    : typeof rawWrite === 'string' && rawWrite.trim()
      ? rawWrite.split(',').map((item) => item.trim()).filter(Boolean)
      : [];
  const rawAccept = flags.accept;
  const acceptance = Array.isArray(rawAccept)
    ? rawAccept.map(String)
    : typeof rawAccept === 'string' && rawAccept.trim()
      ? rawAccept.split('|').map((item) => item.trim()).filter(Boolean)
      : [];
  const requestedId = typeof flags.id === 'string' ? flags.id.trim() : '';
  const id = requestedId || nextCardId(cards, lane);
  const effectiveWrite = writePaths.length > 0 ? writePaths : [`docs/design/${id}.md`];
  const effectiveAccept = acceptance.length > 0 ? acceptance : ['Taskmaster reviews the proposal and the card scope'];
  const integration =
    flags.integration === true ||
    flags.integration === 'true' ||
    effectiveWrite.some((writePath) => coversShared(writePath) !== null || coversIntegrationQueue(writePath) !== null);

  const input = { id, title, stage, lane: laneId, size, deps: [], writePaths: effectiveWrite, acceptance: effectiveAccept, integration };
  const errors = [...validateNewCardText({ title, why, testCommand }), ...validateCardInput(input)];
  if (errors.length > 0) throw new Error(`Cannot propose card:\n  - ${errors.join('\n  - ')}`);

  const duplicate = findProposalDuplicate(cards, { id, title, writePaths: effectiveWrite });
  if (duplicate) {
    throw new Error(
      `Propose rejected: ${duplicate.card.id} (${duplicate.card.title}) already covers this (${duplicate.reason}). No card was created.\n` +
        `Use instead: bun run board suggest ${duplicate.card.id} --agent ${agent} --note "<change>"`,
    );
  }

  const at = nowIso(ctx);
  const fm: string[] = [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    `stage: ${stage}`,
    `lane: ${laneId}`,
    `size: ${size}`,
    'planned: false',
    'deps: []',
    'write_paths:',
    ...effectiveWrite.map((item) => `  - ${item}`),
    'acceptance:',
    ...effectiveAccept.map((item) => `  - ${item}`),
  ];
  if (integration) fm.push('integration: true');
  fm.push('---', '');
  const body = buildCardBody({
    id,
    title,
    summary: defaultCardSummary(why, title, summary),
    why,
    stage,
    lane: laneId,
    size,
    deps: [],
    writePaths: effectiveWrite,
    acceptance: effectiveAccept,
    integration,
    testCommand,
    outOfScope,
    notes: `Proposed by ${agent} at ${at}. This card stays blocked and cannot be claimed until a taskmaster approves it: \`bun run board approve ${id} --agent <taskmaster>\`. A taskmaster can decline it with \`bun run board decline ${id} --agent <taskmaster> --note "<why>"\`. Do not edit task cards or board state.`,
  });
  const file = path.join(ctx.backlogDir, `${id}.md`);
  if (!existsSync(ctx.backlogDir)) throw new Error(`Backlog folder not found: ${ctx.backlogDir}`);
  writeFileSync(file, `${fm.join('\n')}\n${body}`, 'utf8');

  const card: TaskCard = {
    id, title, stage, lane: laneId as LaneId, size: size as 'S' | 'M' | 'L', deps: [],
    writePaths: effectiveWrite, acceptance: effectiveAccept, integration, seed: false, planned: false, file: `${id}.md`,
  };
  cards.push(card);
  state.tasks[id] = {
    status: 'blocked',
    claim: null,
    proposal: { by: agent, at, why },
    history: [{ at, event: 'proposed', agent, note: why }],
  };
  recordActivity(state, agent, at, 'note', simplifyText(`Proposed ${id}`), id, title);
  writeState(ctx, state);
  return id;
}

/** Save a suggestion on any open card. Never changes the card status. */
export function cmdSuggest(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board suggest <task-id> --agent <name> --note "<change>"');
  const agent = requireRosterAgent(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (task.status === 'accepted') throw new Error(`Task ${id} is completed; suggestions only work on open cards.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Suggest needs text: use --note "<change>".');
  if (/[\r\n]/.test(note)) throw new Error('Keep the suggestion on one line.');
  const at = nowIso(ctx);
  if (!Array.isArray(task.suggestions)) task.suggestions = [];
  task.suggestions.push({ at, agent, note });
  task.history.push({ at, event: 'suggested', agent, note });
  recordActivity(state, agent, at, 'note', simplifyText(`Suggested a change to ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Suggestion saved on ${id} by ${agent}. The card status did not change.`);
  console.log(`Note: ${note}`);
}

/** Dismiss a suggestion on a card. Taskmaster-only. */
export function cmdDismiss(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board dismiss <task-id> --agent <taskmaster> [--index <n>] [--note "<why>"]');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  const list = Array.isArray(task.suggestions) ? task.suggestions : [];
  if (list.length === 0) throw new Error(`Task ${id} has no suggestions to dismiss.`);
  let index = -1;
  if (flags.index !== undefined) {
    const wanted = Number(flags.index);
    if (!Number.isInteger(wanted) || wanted < 1 || wanted > list.length) {
      throw new Error(`--index must be a suggestion number from 1 to ${list.length} (1 = oldest).`);
    }
    if (list[wanted - 1].dismissedAt) throw new Error(`Suggestion ${wanted} on ${id} is already dismissed.`);
    index = wanted - 1;
  } else {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i].dismissedAt) {
        index = i;
        break;
      }
    }
    if (index === -1) throw new Error(`Task ${id} has no open suggestions to dismiss.`);
  }
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  const at = nowIso(ctx);
  const suggestion = list[index];
  suggestion.dismissedAt = at;
  suggestion.dismissedBy = agent;
  if (note) suggestion.dismissNote = note;
  task.history.push({
    at,
    event: 'dismissed',
    agent,
    note: `Dismissed suggestion ${index + 1} from ${suggestion.agent}${note ? `: ${note}` : ''}`,
  });
  recordActivity(state, agent, at, 'note', simplifyText(`Dismissed a suggestion on ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Dismissed suggestion ${index + 1} on ${id} by ${suggestion.agent} for ${agent}.`);
}

/**
 * Approve a pending proposal. Taskmaster-only. Checks lane prefix, deps and
 * write-path overlap with active cards, clears the proposal flag, recomputes
 * ready or blocked from deps, records history and makes the card claimable.
 */
export function cmdApprove(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board approve <task-id> --agent <taskmaster>');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (isDeclinedProposal(task)) throw new Error(`Task ${id} was declined and cannot be approved.`);
  if (!isPendingProposal(task)) throw new Error(`Task ${id} is not a pending proposal.`);

  const lane = LANE_BY_ID.get(card.lane);
  if (!lane) throw new Error(`Cannot approve ${id}: unknown lane ${card.lane}.`);
  if (!card.id.startsWith(`${lane.prefix}-`)) {
    throw new Error(`Cannot approve ${id}: lane ${card.lane} needs an id with prefix ${lane.prefix}-.`);
  }
  const errors = validateCardInput({
    id: card.id,
    title: card.title,
    stage: card.stage,
    lane: card.lane,
    size: card.size,
    deps: card.deps,
    writePaths: card.writePaths,
    acceptance: card.acceptance,
    integration: isIntegrationCard(card),
  });
  if (errors.length > 0) throw new Error(`Cannot approve ${id}:\n  - ${errors.join('\n  - ')}`);
  const unknownDeps = card.deps.filter((dep) => !cards.some((item) => item.id === dep));
  if (unknownDeps.length > 0) throw new Error(`Cannot approve ${id}: unknown dependency ${unknownDeps.join(', ')}.`);
  for (const depId of card.deps) {
    const dep = cards.find((item) => item.id === depId)!;
    if (dep.stage > card.stage) {
      throw new Error(`Cannot approve ${id} (stage ${card.stage}): dependency ${depId} is in a later stage (${dep.stage}).`);
    }
  }
  const active = activeTaskCards(cards, state);
  const conflict = findClaimConflict(card, active);
  if (conflict) {
    throw new Error(`Cannot approve ${id}: write path overlap with active task ${conflict.other.id}: ${conflict.pa} vs ${conflict.pb}`);
  }
  if (!card.integration) {
    for (const other of cards) {
      if (other.id === id || other.integration) continue;
      // Proposed and declined cards do not lock write paths.
      if (isProposalCard(state.tasks[other.id])) continue;
      const overlap = findPathOverlap(card, other);
      if (overlap) {
        throw new Error(`Cannot approve ${id}: write-path overlap with ${other.id}: ${overlap.pa} vs ${overlap.pb}`);
      }
    }
  }

  const proposer = task.proposal?.by ?? 'unknown';
  const at = nowIso(ctx);
  delete task.proposal;
  task.status = depsAccepted(card, state) ? 'ready' : 'blocked';
  task.history.push({ at, event: 'approved', agent, note: `Approved proposal from ${proposer}` });
  recordActivity(state, agent, at, 'note', simplifyText(`Approved ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Approved ${id} for ${agent}. Card is now ${task.status} and can be claimed when ready.`);
}

/** Decline a pending proposal. Taskmaster-only. Declined cards cannot be claimed or approved. */
export function cmdDecline(ctx: Ctx, cards: TaskCard[], state: BoardState, positional: string[], flags: Flags): void {
  const id = positional[0];
  if (!id) throw new Error('Usage: bun run board decline <task-id> --agent <taskmaster> --note "<why>"');
  const agent = requireTaskmaster(ctx, flags);
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`Unknown task: ${id}`);
  const task = state.tasks[id];
  if (!task) throw new Error(`State has no entry for ${id}. Run \`bun run board verify\`.`);
  if (isDeclinedProposal(task)) throw new Error(`Task ${id} is already declined.`);
  if (!isPendingProposal(task)) throw new Error(`Task ${id} is not a pending proposal.`);
  const note = typeof flags.note === 'string' ? flags.note.trim() : '';
  if (!note) throw new Error('Decline needs a reason: use --note "<why>".');
  if (/[\r\n]/.test(note)) throw new Error('Keep the decline note on one line.');
  const at = nowIso(ctx);
  task.decline = { by: agent, at, note };
  task.status = 'blocked';
  task.claim = null;
  task.history.push({ at, event: 'declined', agent, note });
  recordActivity(state, agent, at, 'note', simplifyText(`Declined ${id}`), id, card.title);
  writeState(ctx, state);
  console.log(`Declined ${id} by ${agent}. It cannot be claimed or approved and stays out of ready and blocked counts.`);
}

export function cmdStatus(cards: TaskCard[], state: BoardState, flags: Flags): void {
  const counts = statusCounts(cards, state);
  const proposalTotals = proposalCounts(cards, state);
  const planned = cards.filter((card) => card.planned).length;
  const extra = cards.length - planned;
  const byStage: Record<number, Record<Status, number>> = {};
  for (let stage = 0; stage <= 4; stage++) {
    byStage[stage] = { blocked: 0, ready: 0, claimed: 0, accepted: 0 };
    for (const card of cards) {
      if (card.stage !== stage) continue;
      const task = state.tasks[card.id];
      if (!task || isProposalCard(task)) continue;
      const status = task.status;
      if (status && (STATUSES as readonly string[]).includes(status)) byStage[stage][status]++;
    }
  }
  const byLane: Record<string, Record<Status, number>> = {};
  for (const lane of LANES) {
    byLane[lane.id] = { blocked: 0, ready: 0, claimed: 0, accepted: 0 };
    for (const card of cards) {
      if (card.lane !== lane.id) continue;
      const task = state.tasks[card.id];
      if (!task || isProposalCard(task)) continue;
      const status = task.status;
      if (status && (STATUSES as readonly string[]).includes(status)) byLane[lane.id][status]++;
    }
  }
  const active = activeClaims(cards, state);
  const activeCards = activeTaskCards(cards, state);
  const allHands = allHandsActive(state);
  const unlocks = unlockCounts(cards, state);
  const readyCards = cards
    .filter((card) => state.tasks[card.id]?.status === 'ready')
    .sort((a, b) => compareByUnlock(a, b, unlocks));
  const claimable = readyCards.filter((card) => findClaimConflict(card, activeCards) === null);
  const claimableIds = claimable.map((card) => card.id);
  const readyByAgent: Record<string, string[]> = {};
  for (const agent of AGENT_IDS) readyByAgent[agent] = [...claimableIds];
  const ready = readyCards.map((card) => card.id);
  const checkins = state.notes.slice(-10);

  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          planned,
          extra,
          total: cards.length,
          counts,
          proposed: proposalTotals.proposed,
          declined: proposalTotals.declined,
          byStage,
          byLane,
          activeClaims: active,
          live: liveEntries(state),
          activity: state.activity ?? {},
          allHands: state.allHands ?? null,
          readyByAgent,
          ready,
          unlocks: Object.fromEntries(readyCards.map((card) => [card.id, unlocks.get(card.id) ?? 0])),
          checkins,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`Tycoon 3D board: ${cards.length} cards (${planned} planned, ${extra} added)`);
  const proposalBits = proposalTotals.proposed > 0 || proposalTotals.declined > 0
    ? ` | proposed ${proposalTotals.proposed} | declined ${proposalTotals.declined}`
    : '';
  console.log(`Status: ready ${counts.ready} | claimed ${counts.claimed} | completed ${counts.accepted} | blocked ${counts.blocked}${proposalBits}`);
  if (allHands && state.allHands) {
    console.log(`All-hands legacy flag: ON since ${state.allHands.since} by ${state.allHands.by}${state.allHands.note ? ` — ${state.allHands.note}` : ''}. Claims are always open to every roster agent.`);
  }
  console.log('');
  console.log('By stage:');
  for (let stage = 0; stage <= 4; stage++) {
    const row = byStage[stage];
    console.log(`  Stage ${stage}: ready ${row.ready}, claimed ${row.claimed}, completed ${row.accepted}, blocked ${row.blocked}`);
  }
  console.log('');
  console.log('By lane:');
  for (const lane of LANES) {
    const row = byLane[lane.id];
    console.log(`  ${lane.id.padEnd(10)} ready ${String(row.ready).padStart(2)}, claimed ${row.claimed}, completed ${String(row.accepted).padStart(2)}, blocked ${String(row.blocked).padStart(2)}`);
  }
  console.log('');
  const liveActive = active.filter((claim) => !claim.parked);
  const parkedActive = active.filter((claim) => claim.parked);
  if (liveActive.length === 0) {
    console.log('Active claims: none');
  } else {
    console.log('Active claims:');
    for (const claim of liveActive) {
      const note = claim.latestNote ? `  — note: ${claim.latestNote.note}` : '';
      console.log(`  ${claim.id}  ${claim.status}  ${claim.agent}  since ${claim.at}${note}`);
    }
  }
  if (parkedActive.length > 0) {
    console.log('Parked claims (code complete; waiting for check; owner may hold one more active claim):');
    for (const claim of parkedActive) {
      const note = claim.latestNote ? `  — note: ${claim.latestNote.note}` : '';
      console.log(`  ${claim.id}  ${claim.status}  ${claim.agent}  since ${claim.at}${note}`);
    }
  }
  console.log('');
  const live = liveEntries(state);
  if (live.length === 0) {
    console.log('Live now (special tasks): none');
  } else {
    console.log('Live now (special tasks):');
    for (const entry of live) {
      const card = entry.cardId ? `  · card ${entry.cardId}` : '';
      console.log(`  ${entry.agent.padEnd(16)} since ${entry.since}  — ${entry.note}${card}`);
    }
  }
  const activityRows = Object.entries(state.activity ?? {}).sort((a, b) => a[0].localeCompare(b[0]));
  if (activityRows.length > 0) {
    console.log('');
    console.log('Agent activity (last reported step):');
    for (const [agent, entry] of activityRows) {
      const card = entry.cardId ? ` · card ${entry.cardId}` : '';
      console.log(`  ${agent.padEnd(16)} ${entry.kind.padEnd(9)} at ${entry.at}  — ${entry.doing}${card}`);
    }
  }
  console.log('');
  const pendingProposals = cards
    .filter((card) => isPendingProposal(state.tasks[card.id]))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (pendingProposals.length > 0) {
    console.log(`Pending proposals (${pendingProposals.length}; blocked, not claimable, out of ready and blocked counts):`);
    for (const card of pendingProposals) {
      const proposal = state.tasks[card.id].proposal!;
      console.log(`  ${card.id}  ${card.title}  — by ${proposal.by} at ${proposal.at}: ${proposal.why}`);
    }
    console.log('');
  }
  const readyWithUnlocks = (ids: string[]): string => ids.map((id) => `${id} (unlocks ${unlocks.get(id) ?? 0})`).join(', ');
  console.log(`Ready queue (${claimableIds.length} claimable by any roster agent; unlock-first order): ${claimableIds.length > 0 ? readyWithUnlocks(claimableIds) : 'none'}`);
  console.log('');
  console.log('Integration queue (shared/hot files):');
  const queued = readyCards.filter((card) => !card.integration && isIntegrationCard(card));
  const claimedQueue = activeCards.filter((card) => !card.integration && isIntegrationCard(card));
  if (queued.length === 0 && claimedQueue.length === 0) console.log('  none');
  for (const card of claimedQueue) console.log(`  CLAIMED ${card.id}  ${card.title}`);
  for (const card of queued) console.log(`  ready   ${card.id}  ${card.title}`);
  console.log('');
  if (checkins.length === 0) {
    console.log('Check-ins: none');
  } else {
    console.log(`Check-ins (last ${checkins.length}):`);
    for (const item of checkins) console.log(`  ${item.at}  ${item.agent}  — ${item.note}`);
  }
  console.log('');
  console.log(`Ready (${ready.length}): ${ready.length > 0 ? readyWithUnlocks(ready) : 'none'}`);
}

export function cmdRoster(flags: Flags): void {
  const accounts = ACCOUNT_GROUPS.map((group) => ({
    account: group.account,
    label: group.label,
    color: group.color,
    maxActiveChats: group.maxActiveChats,
    taskmasters: group.taskmasters.map((agent) => ({
      id: agent.id,
      label: agent.label,
      shortLabel: agent.shortLabel,
      role: agent.role,
      account: agent.account,
      slot: agent.slot,
      color: agent.color,
    })),
    agents: group.agents
      .filter((agent) => agent.role === 'agent')
      .map((agent) => ({
        id: agent.id,
        label: agent.label,
        shortLabel: agent.shortLabel,
        role: agent.role,
        account: agent.account,
        slot: agent.slot,
        color: agent.color,
      })),
  }));
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          total: ROSTER_AGENTS.length,
          accounts,
          limits: {
            slotsPerAccount: ACCOUNTS[0]?.taskmasterSlots + (ACCOUNTS[0]?.agentSlots ?? 0),
            taskmasterSlots: ACCOUNTS[0]?.taskmasterSlots ?? 2,
            agentSlots: ACCOUNTS[0]?.agentSlots ?? 5,
            maxActiveChatsPerAccount: ACCOUNTS[0]?.maxActiveChats ?? 5,
          },
          legacy: LEGACY_AGENT_IDS,
        },
        null,
        2,
      ),
    );
    return;
  }
  const tm = ACCOUNTS[0]?.taskmasterSlots ?? 2;
  const ag = ACCOUNTS[0]?.agentSlots ?? 5;
  const max = ACCOUNTS[0]?.maxActiveChats ?? 5;
  console.log(`Tycoon 3D roster: ${ROSTER_AGENTS.length} slots on ${ACCOUNT_GROUPS.length} accounts (${tm} taskmasters + ${ag} agents per account; max ${max} active chats per account)`);
  for (const group of ACCOUNT_GROUPS) {
    console.log('');
    console.log(`${group.label} (${group.account}): max ${group.maxActiveChats} active chats`);
    for (const agent of group.agents) {
      console.log(`  ${agent.id.padEnd(16)} ${agent.role.padEnd(10)} slot ${agent.slot.padEnd(7)} ${agent.label}`);
    }
  }
  console.log('');
  console.log('Old 8-chat names are history only: they can be read in old state and notes but cannot claim cards or write new live lines.');
}

function validLiveLine(state: BoardState, agent: string, now: number): LiveEntry | null {
  const line = state.live?.[agent];
  if (!line || typeof line !== 'object') return null;
  if (typeof line.note !== 'string' || !line.note.trim()) return null;
  const updated = liveUpdatedIso(line);
  if (!updated) return null;
  if (now - Date.parse(updated) > LIVE_LEASE_MS) return null;
  const entry: LiveEntry = { agent, note: line.note, since: liveStartedIso(line, updated), at: updated };
  if (typeof line.cardId === 'string' && line.cardId.trim()) entry.cardId = line.cardId;
  return entry;
}

function ageMinutes(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 'now';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function cmdSwarm(ctx: Ctx, cards: TaskCard[], state: BoardState, flags: Flags): void {
  const now = ctx.now();
  const claimedByAgent = new Map<string, TaskCard[]>();
  for (const card of activeTaskCards(cards, state)) {
    const agent = state.tasks[card.id]?.claim?.agent ?? '';
    const list = claimedByAgent.get(agent) ?? [];
    list.push(card);
    claimedByAgent.set(agent, list);
  }

  const openAgents = new Set(activeSlotEntries(state, now).map((entry) => entry.agent));
  const accounts = ACCOUNT_GROUPS.map((group) => {
    const openIds = group.agents.map((agent) => agent.id).filter((id) => openAgents.has(id));
    return {
    account: group.account,
    label: group.label,
    color: group.color,
    maxActiveChats: group.maxActiveChats,
    openCount: openIds.length,
    activeCount: openIds.length,
    agents: group.agents.map((agent) => {
      const claimed = claimedByAgent.get(agent.id) ?? [];
      const activeClaim = claimed.find((card) => state.tasks[card.id]?.claim?.parked !== true) ?? null;
      const parkedClaim = claimed.find((card) => state.tasks[card.id]?.claim?.parked === true) ?? null;
      const live = validLiveLine(state, agent.id, now);
      const status: 'working' | 'parked' | 'idle' = activeClaim || live ? 'working' : parkedClaim ? 'parked' : 'idle';
      let lastActivity = -Infinity;
      if (activeClaim) lastActivity = lastActivityMs(state.tasks[activeClaim.id]);
      if (live) lastActivity = Math.max(lastActivity, Date.parse(live.at));
      if (!Number.isFinite(lastActivity) && activeClaim) lastActivity = Date.parse(state.tasks[activeClaim.id].claim?.at ?? '');
      const quiet = status === 'working' && Number.isFinite(lastActivity) && now - lastActivity > LIVE_QUIET_MS;
      const stalled = status === 'working' && Number.isFinite(lastActivity) && now - lastActivity > STALL_MS;
      const updatedAt = live?.at ?? (activeClaim && Number.isFinite(lastActivity) ? new Date(lastActivity).toISOString() : parkedClaim?.claim?.at ?? null);
      const stored = activityFor(state, agent.id);
      const activity = stored ?? null;
      let currentCardId: string | null = activeClaim?.id ?? null;
      let currentCardTitle: string | null = activeClaim?.title ?? null;
      let plainDoing: string | null = null;
      if (live) {
        plainDoing = live.note;
        const liveCard = live.cardId ? cards.find((card) => card.id === live.cardId) : null;
        if (liveCard) {
          currentCardId = liveCard.id;
          currentCardTitle = liveCard.title;
        } else if (live.cardId) {
          currentCardId = live.cardId;
          currentCardTitle = activity && activity.cardId === live.cardId ? activity.cardTitle ?? null : null;
        }
      } else if (activeClaim) {
        plainDoing =
          activity && activity.cardId === activeClaim.id && activity.doing
            ? activity.doing
            : simplifyCardTitle(activeClaim.title);
      } else if (parkedClaim) {
        currentCardId = parkedClaim.id;
        currentCardTitle = parkedClaim.title;
        plainDoing = simplifyCardTitle(parkedClaim.title);
      } else if (activity) {
        plainDoing = activity.doing ?? null;
        currentCardId = activity.cardId ?? null;
        currentCardTitle = activity.cardTitle ?? null;
      }
      const lastSeenAt =
        stored?.at ?? live?.at ?? activeClaim?.claim?.at ?? parkedClaim?.claim?.at ?? null;
      const parts: string[] = [];
      if (activeClaim) parts.push(`${activeClaim.id} ${activeClaim.title}`);
      if (parkedClaim) parts.push(`parked ${parkedClaim.id} ${parkedClaim.title}`);
      if (live) parts.push(activeClaim ? `now: ${live.note}` : live.note);
      const since = live?.since ?? activeClaim?.claim?.at ?? parkedClaim?.claim?.at ?? null;
      return {
        id: agent.id,
        label: agent.label,
        shortLabel: agent.shortLabel,
        role: agent.role,
        account: agent.account,
        slot: agent.slot,
        open: openAgents.has(agent.id),
        color: agent.color,
        status,
        stalled,
        quiet,
        card: activeClaim?.id ?? null,
        cardId: currentCardId,
        cardTitle: currentCardTitle,
        parkedCard: parkedClaim?.id ?? null,
        live: live?.note ?? null,
        doing: parts.join(' | '),
        plainDoing,
        activity,
        lastSeenAt,
        since,
        updatedAt,
        age: updatedAt ? ageMinutes(updatedAt, now) : null,
      };
    }),
    };
  });

  const allAgents = accounts.flatMap((group) => group.agents);
  const counts = {
    working: allAgents.filter((agent) => agent.status === 'working').length,
    parked: allAgents.filter((agent) => agent.status === 'parked').length,
    idle: allAgents.filter((agent) => agent.status === 'idle').length,
    stalled: allAgents.filter((agent) => agent.stalled).length,
    total: allAgents.length,
    open: allAgents.filter((agent) => agent.open).length,
    openLimit: accounts.reduce((sum, group) => sum + group.maxActiveChats, 0),
  };
  if (flags.json) {
    console.log(JSON.stringify({ now: new Date(now).toISOString(), counts, accounts }, null, 2));
    return;
  }
  console.log(`Accounts: ${accounts.length} accounts, ${counts.total} slots | open chats ${counts.open}/${counts.openLimit} | working ${counts.working} | parked ${counts.parked} | idle ${counts.idle} | stalled ${counts.stalled}`);
  for (const group of accounts) {
    console.log('');
    console.log(`${group.label}: ${group.openCount}/${group.maxActiveChats} active chats`);
    for (const agent of group.agents) {
      const tag = agent.stalled ? 'STALLED' : agent.status;
      const open = agent.open ? 'open' : 'closed';
      const detail = agent.doing || '-';
      const age = agent.age ? ` (updated ${agent.age} ago)` : '';
      const plain = agent.plainDoing && !detail.includes(agent.plainDoing) ? ` — ${agent.plainDoing}` : '';
      const card = agent.cardId ? ` — card ${agent.cardId}` : '';
      console.log(`  ${agent.id.padEnd(16)} ${agent.role.padEnd(10)} ${open.padEnd(6)} ${tag.padEnd(8)} ${detail}${plain}${card}${age}`);
    }
  }
}

export function cmdVerify(cards: TaskCard[], state: BoardState, flags: Flags): void {
  const { errors, warnings } = validate(cards, state);
  const counts = statusCounts(cards, state);
  const planned = cards.filter((card) => card.planned).length;
  const extra = cards.length - planned;
  if (flags.json) {
    console.log(JSON.stringify({ ok: errors.length === 0, planned, extra, total: cards.length, counts, errors, warnings }, null, 2));
    if (errors.length > 0) process.exitCode = 1;
    return;
  }
  if (errors.length > 0) {
    console.error(`Board verify failed with ${errors.length} error(s):`);
    for (const error of errors) console.error(`  - ${error}`);
    if (warnings.length > 0) {
      console.error(`Warnings (${warnings.length}):`);
      for (const warning of warnings) console.error(`  - ${warning}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Board verify passed: ${cards.length} cards (${planned} planned, ${extra} added); completed ${counts.accepted}, ready ${counts.ready}, claimed ${counts.claimed}, blocked ${counts.blocked}.`);
  if (warnings.length > 0) {
    console.log(`Warnings (${warnings.length}):`);
    for (const warning of warnings) console.log(`  - ${warning}`);
  }
}

export function printHelp(): void {
  console.log(`Tycoon 3D board (v3, account model)

Usage:
  bun run board server [--port 5181] [--page-port 5180]
  bun run board roster [--json]
  bun run board swarm [--json]
  bun run board status [--json]
  bun run board open --agent <name> [--note "<short line>"]
  bun run board close --agent <name> [--force]
  bun run board next [--agent <name>] [--lane <lane>] [--stage <0-4>] [--limit <n>] [--json]
  bun run board claim <task-id> --agent <name> [--eta <minutes>]
  bun run board park <task-id> --agent <name> --note "<why>"
  bun run board submit <task-id> --agent <name> --note "<evidence>" [--pr <url>]
  bun run board note [<task-id>] --agent <name> --note "<text>"
  bun run board now --agent <name> --note "<short line>" [--card <ID>]
  bun run board now --agent <name> --clear
  bun run board now [--json]
  bun run board heartbeat --agent <name> [--note "<short line>"] [--card <ID>]
  bun run board accept <task-id> --agent <name> --note "<evidence>"
  bun run board release <task-id> --agent <name> [--note <text>]
  bun run board reopen <task-id> --agent <name> --note "<why>"
  bun run board add --agent <taskmaster> --id <ID> --title <text> --stage <0-4> --lane <lane> --size S|M|L --deps "A,B" --write "path,path" --accept "check|check" --why "<why needed and current behaviour>" --test "<focused test command>" [--summary "<one line>"] [--out-of-scope "<text>"] [--integration]
  bun run board propose --agent <slot> --title "<text>" --lane <lane> --why "<why needed and current behaviour>" --test "<focused test command>" [--stage <0-4>] [--size S|M|L] [--write "a,b"] [--accept "check|check"] [--summary "<one line>"] [--out-of-scope "<text>"]
  bun run board suggest <task-id> --agent <slot> --note "<change>"
  bun run board dismiss <task-id> --agent <taskmaster> [--index <n>] [--note "<why>"]
  bun run board approve <task-id> --agent <taskmaster>
  bun run board decline <task-id> --agent <taskmaster> --note "<why>"
  bun run board verify [--json]
  bun run board cpu-watch --account b [--interval <seconds>] [--once]
  bun run board help

Account roster: 2 accounts x 7 slots (2 taskmasters + 5 agents).
Account A: taskmaster-a1, taskmaster-a2, agent-a1..agent-a5.
Account B: taskmaster-b1, taskmaster-b2, agent-b1..agent-b5.
Max 5 active chats per account. Open a slot before work, keep it fresh with
heartbeat, and close it when the chat ends. One chat = one main agent; there
are no subagents and no separate lead rows. New accounts are added in
packages/board/roster.ts only.
Any current slot may claim any ready card. Card lanes are topic labels only.
Old 8-chat names (taskmaster-1..8, worker-1..24, lead-1..8, advisor,
worker-systems, worker-audio, worker-industry, worker-graphics, worker-fleet)
are history only: they can still be read in old state and notes, but they
cannot claim new cards or write new live lines. --lead and --chat are removed.

Flow: blocked -> ready -> claimed -> completed.
Card text for new cards (add and propose): --why must give real context that
is not missing, too short or only the title; --test must name the focused test
command. New card bodies have Summary, Context / Why, Scope, Acceptance checks,
Test command and optional Out of scope sections. \`board next\` shows a compact
context line and the acceptance checks for each ready card. Old cards without
these sections still load and work; \`board verify\` only warns about them.
Any current slot can propose new work with \`propose\`; a proposed card reuses
blocked status, carries a proposal flag (proposer, time, why), stays out of
next and ready/blocked counts, adds no unlocks, locks no write paths and cannot
be claimed. Propose checks the whole card pool first: if a card already covers
the same write paths, ID or a nearly same title, it creates nothing and offers
\`bun run board suggest <CARD-ID> --agent <slot> --note "<change>"\` instead.
\`suggest\` saves a suggestion with author and time on any open card and never
changes its status; taskmasters can dismiss a suggestion with \`dismiss\`.
Taskmasters approve a proposal with \`approve\` (lane prefix, deps and active
write-path overlap checked; flag cleared; ready or blocked from deps) or
reject it with \`decline --note\`; declined cards cannot be claimed or approved
and stay out of ready and blocked counts. Proposed and declined cards are not
mirrored to GitHub Issues.
Claim a card, edit only its write paths in your own checkout/branch, run
checks, then submit with evidence and the PR URL. Submit completes the task and
unblocks dependents at once. Keep one active claim plus at most one parked
claim. File overlap locks still apply. A claim with no note for 90 minutes is
released by the board. A live line is 80 characters, one line, and expires
after 15 minutes without a heartbeat. An open slot expires after 30 minutes
without any open/heartbeat/activity refresh.
Taskmasters handle integration, review, PR merge and conflicts first; when that
queue is empty they claim ready cards like agents.
\`bun run board roster\` lists the 14 slot names. \`bun run board swarm\` shows
account slots and what each agent is doing now.
State lives in .agents/board/state.json on the canonical main checkout. With
the board server running, CLI commands from any chat checkout forward to the
broker (POST http://127.0.0.1:5181/command) and the live board is at
http://127.0.0.1:5180/ with instant SSE updates.
Task cards in docs/backlog/ are read-only for agents.
The live page shows one CPU meter per account (PC). The broker samples PC 1
(Account A) itself; on PC 2 keep \`bun run board cpu-watch --account b\` running
to post PC 2 CPU to the broker over the LAN join token.`);
}

const outputBuffers = new WeakMap<object, string[]>();

function captureOutput(text: string): void {
  if (captureActive) {
    outputBuffers.get(captureActive)?.push(text);
    return;
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

let captureActive: object | null = null;

/** Test helper: collect `next` output from `run` without redirecting console.log. */
export function withCapturedOutput<T extends object>(target: T, fn: () => void): string {
  const lines: string[] = [];
  outputBuffers.set(target, lines);
  const prev = captureActive;
  captureActive = target;
  try {
    fn();
  } finally {
    captureActive = prev;
  }
  return lines.join('');
}

export function run(
  root: string,
  argv: string[],
  options: { agent?: string; quiet?: boolean; now?: () => number } = {},
): number {
  const ctx = makeCtx(root, options.agent, options.now);
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }
  const { positional, flags } = parseArgs(rest);
  if (command === 'serve') {
    // The CLI entry handles `serve` before calling run(); callers of run() use `server` via the CLI too.
    throw new Error('Use `bun run board server --no-open` (or `bun run board:server`) to start the board broker and live page.');
  }
  const cards = loadCards(ctx);
  let exitCode = 0;
  const prevExitCode = process.exitCode;
  process.exitCode = 0;
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  try {
    withLock(ctx, () => {
      const state = readStateFile(ctx, cards);
      switch (command) {
        case 'roster':
          cmdRoster(flags);
          break;
        case 'swarm':
          cmdSwarm(ctx, cards, state, flags);
          break;
        case 'next': {
          const result = nextSelection(cards, state, flags);
          const text = flags.json
            ? JSON.stringify(result.shown.map((card) => cardSummary(card, result.unlocks.get(card.id) ?? 0)), null, 2)
            : formatNext(result.ready, result.shown, result.unlocks, result.agent);
          captureOutput(text);
          break;
        }
        case 'open':
          cmdOpen(ctx, state, flags);
          break;
        case 'close':
          cmdClose(ctx, cards, state, flags);
          break;
        case 'claim':
          cmdClaim(ctx, cards, state, positional, flags);
          break;
        case 'park':
          cmdPark(ctx, cards, state, positional, flags);
          break;
        case 'submit':
          cmdSubmit(ctx, cards, state, positional, flags);
          break;
        case 'note':
          cmdNote(ctx, cards, state, positional, flags);
          break;
        case 'now':
          cmdNow(ctx, state, flags, cards);
          break;
        case 'heartbeat':
          cmdHeartbeat(ctx, cards, state, flags);
          break;
        case 'allhands':
          cmdAllHands(ctx, state, positional, flags);
          break;
        case 'accept':
          cmdAccept(ctx, cards, state, positional, flags);
          break;
        case 'release':
          cmdRelease(ctx, cards, state, positional, flags);
          break;
        case 'reopen':
          cmdReopen(ctx, cards, state, positional, flags);
          break;
        case 'add': {
          const id = cmdAdd(ctx, cards, state, flags);
          if (!options.quiet) {
            console.log(`Added ${id} to docs/backlog/${id}.md and the board.`);
            console.log('Run `bun run board verify` and mention the new card in your report.');
          }
          break;
        }
        case 'propose': {
          const id = cmdPropose(ctx, cards, state, flags);
          if (!options.quiet) {
            console.log(`Proposed ${id} in docs/backlog/${id}.md; it stays blocked until a taskmaster approves it.`);
            console.log(`Approve: bun run board approve ${id} --agent <taskmaster> | Decline: bun run board decline ${id} --agent <taskmaster> --note "<why>"`);
          }
          break;
        }
        case 'suggest':
          cmdSuggest(ctx, cards, state, positional, flags);
          break;
        case 'dismiss':
          cmdDismiss(ctx, cards, state, positional, flags);
          break;
        case 'approve':
          cmdApprove(ctx, cards, state, positional, flags);
          break;
        case 'decline':
          cmdDecline(ctx, cards, state, positional, flags);
          break;
        case 'status':
          cmdStatus(cards, state, flags);
          break;
        case 'verify':
          cmdVerify(cards, state, flags);
          break;
        default:
          throw new Error(`Unknown command: ${command}. Run \`bun run board help\`.`);
      }
    });
    exitCode = process.exitCode ?? 0;
  } finally {
    process.exitCode = prevExitCode;
  }
  return exitCode;
}

const isCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    const argv = process.argv.slice(2);
    if (argv[0] === 'serve') {
      const { runBoardPageCli } = await import('./board-page');
      const code = await runBoardPageCli(argv.slice(1));
      if (code !== 0) process.exit(code);
    } else if (argv[0] === 'server') {
      const { runBoardBrokerCli } = await import('./board-server');
      const code = await runBoardBrokerCli(argv.slice(1));
      if (code !== 0) process.exit(code);
    } else if (argv[0] === 'cpu-watch') {
      const { runCpuWatchCli } = await import('./cpu-monitor');
      const code = await runCpuWatchCli(argv.slice(1));
      if (code !== 0) process.exit(code);
    } else {
      const cliRoot = (process.env.TYCOON_BOARD_ROOT ?? '').trim() || ROOT;
      const forwarded = await forwardCliToBroker(cliRoot, argv);
      if (forwarded) {
        if (forwarded.stdout) process.stdout.write(forwarded.stdout);
        if (forwarded.stderr) process.stderr.write(forwarded.stderr);
        process.exit(forwarded.code);
      }
      const code = run(cliRoot, argv);
      process.exit(code);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
