#!/usr/bin/env bun
// Self-contained read-only live board page.
// Run this single file: `bun packages/board/board-page.ts` (or double-click live-board.cmd).
// It reads docs/backlog and .agents/board/state.json, serves a small HTML page and
// a JSON snapshot, and never writes board state. The page polls every 5 seconds.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHAT_GROUPS,
  LEAD_AGENTS,
  ROSTER_AGENTS,
  LEGACY_AGENT_LABELS,
  TASKMASTER_IDS,
  isKnownAgent,
  type AgentRole,
} from './roster';
import { BOARD_ROOT } from './root';
import { BOARD_PAGE_HTML } from './board-page-view';
import { simplifyCardTitle, simplifyText, type AgentActivity } from './board-activity';
export { BOARD_PAGE_HTML };

const CLAIM_LEASE_MS = 90 * 60 * 1000;
// A live line is "what I am doing now". It goes stale after 15 minutes without
// a heartbeat, so old lines never keep an idle agent looking busy. Keep this in
// sync with LIVE_LEASE_MS in packages/board/board.ts.
const LIVE_LEASE_MS = 15 * 60 * 1000;
// A working agent with no update for this long shows a quiet (amber) state.
const LIVE_QUIET_MS = 5 * 60 * 1000;
// A working agent or lead with no update for this long shows a stall alert on the page.
const STALL_MS = 10 * 60 * 1000;
const MODULE_ROOT = BOARD_ROOT;

export interface BoardPageCard {
  id: string;
  title: string;
  summary: string;
  stage: number;
  lane: string;
  laneLabel: string;
  size: string;
  status: 'blocked' | 'ready' | 'claimed' | 'accepted';
  statusLabel: 'Blocked' | 'Ready' | 'Claimed' | 'Parked' | 'Done';
  integration: boolean;
  deps: string[];
  blockingDeps: string[];
  claimAgent: string | null;
  claimAgentLabel: string | null;
  claimAt: string | null;
  parked: boolean;
  parkedNote: string | null;
  acceptedAt: string | null;
  acceptedBy?: string | null;
  acceptedByLabel: string | null;
  latestNote: string | null;
}

export interface BoardPageNote {
  at: string;
  agent: string;
  agentLabel: string;
  note: string;
}

export interface BoardPageAgent {
  id: string;
  name: string;
  role: string;
  /** Roster role: general worker or taskmaster. */
  kind: AgentRole;
  /** Swarm chat that starts this agent (1-2 = taskmasters, 3-8 = workers). */
  chat: number;
  /** Human-facing chat name: Taskmaster 1-2 or Worker Swarm 1-6. */
  chatName: string;
  color: string;
  status: 'working' | 'paused' | 'idle' | 'finished';
  doing: string | null;
  /** True when `doing` is the agent's own live line (a special task), not a card. */
  special: boolean;
  /** Start time of the live line; null when the agent is not on a special task. */
  since: string | null;
  /** Start time of the current step: the live line, or the oldest active claim. */
  startedAt: string | null;
  /** True when the current step has no new update for STALL_MS. */
  stalled: boolean;
  /** True when the current step has no new update for LIVE_QUIET_MS (amber, before stalled). */
  quiet: boolean;
  /** Last update or heartbeat time of the current work; null when not working. */
  updatedAt: string | null;
  /** The agent's own short line about what it is doing now, card or no card. */
  liveNote: string | null;
  /** Start time of the live line; null when the agent has no live line. */
  liveSince: string | null;
  /** Short plain description of current work; null when idle or finished. */
  plainDoing: string | null;
  /** The card the agent is working on (claim or live line), or null. */
  currentCard: { id: string; title: string } | null;
  /** Latest timestamp from any board report for this agent; null if never seen. */
  lastSeenAt: string | null;
  /** Kind of the last board report ('live', 'claimed', 'submitted', 'parked', 'note'), else null. */
  lastActionKind: string | null;
  /** Short plain line about the last reported action; stays after the agent goes idle. */
  lastActionText: string | null;
  working: Array<{ id: string; title: string }>;
  paused: Array<{ id: string; title: string; note: string | null }>;
  /** Latest plain notes the agent wrote to the board. */
  recentNotes: Array<{ at: string; note: string }>;
  readyCount: number;
  doneCount: number;
  categoryTotal: number;
  categoryDone: number;
  doneRecent: number;
  note: string | null;
}

export interface BoardPageTaskmaster {
  now: string | null;
  since: string | null;
  notes: Array<{ at: string; note: string }>;
  createdCards: Array<{ id: string; title: string; at: string }>;
}

export interface BoardPageEvent {
  at: string;
  kind: 'claimed' | 'finished' | 'paused';
  agent: string;
  cardId: string;
  title: string;
}

export interface BoardPageStall {
  agent: string;
  agentLabel: string;
  doing: string;
  since: string;
  /** Last update or heartbeat time; the alert age counts from here. */
  updatedAt: string | null;
  ageMs: number;
}

export interface BoardPageRequest {
  board: string;
  boardLabel: string;
  at: string;
  title: string;
  type: string;
}

/** Chat lead row: lead-1..lead-8, one per chat. Live lines and activity only. */
export interface BoardPageLead {
  id: string;
  /** Display name: '<chat name> (lead)', e.g. 'Taskmaster 2 (lead)'. */
  name: string;
  chat: number;
  chatName: string;
  color: string;
  status: 'working' | 'idle';
  doing: string | null;
  plainDoing: string | null;
  since: string | null;
  lastSeenAt: string | null;
  lastActionKind: string | null;
  lastActionText: string | null;
  liveNote: string | null;
  liveSince: string | null;
  /** Last update or heartbeat time of the lead's live line. */
  updatedAt: string | null;
  stalled: boolean;
  quiet: boolean;
  currentCard: { id: string; title: string } | null;
  /** Newest plain notes the lead wrote to the board, up to 5. */
  recentNotes: Array<{ at: string; note: string }>;
}

export interface BoardPageSwarmChat {
  chat: number;
  /** Chat label: 'Taskmaster 1', 'Taskmaster 2', 'Worker Swarm 1'..'Worker Swarm 6'. */
  name: string;
  role: AgentRole;
  agents: BoardPageAgent[];
  lead: BoardPageLead;
  working: number;
}

export interface BoardPageProgress {
  total: number;
  accepted: number;
  claimed: number;
  parked: number;
  ready: number;
  blocked: number;
  /** Rounded accepted / total * 100; 0 when total is 0. */
  percent: number;
}

export interface BoardPageCategoryProgress extends BoardPageProgress {
  id: string;
  label: string;
}

export interface BoardPageData {
  generatedAt: string;
  boardUpdatedAt: string;
  counts: {
    total: number;
    planned: number;
    added: number;
    accepted: number;
    claimed: number;
    parked: number;
    ready: number;
    blocked: number;
  };
  cards: BoardPageCard[];
  readyByAgent: Array<{ label: string; ids: string[] }>;
  notes: BoardPageNote[];
  lanes: Array<{ id: string; label: string }>;
  stages: Array<{ id: number; label: string }>;
  agents: BoardPageAgent[];
  chats: BoardPageSwarmChat[];
  progress: {
    total: BoardPageProgress;
    byCategory: BoardPageCategoryProgress[];
  };
  agentLabels: Record<string, string>;
  agentColors: Record<string, string>;
  taskmaster: BoardPageTaskmaster;
  events: BoardPageEvent[];
  stalled: BoardPageStall[];
  requests: BoardPageRequest[];
}

// Chat leads: one per chat (lead-1..lead-8) from the shared roster. The page
// shows them above the 4 subagents of their chat; they have live lines and
// activity but no card claims.
const PAGE_LEADS = LEAD_AGENTS.map((lead) => ({
  id: lead.id,
  name: lead.label,
  chat: lead.chat,
  chatName: CHAT_GROUPS.find((group) => group.chat === lead.chat)?.label ?? lead.label,
  color: lead.color,
}));

export const AGENT_LABELS: Record<string, string> = {
  ...Object.fromEntries(ROSTER_AGENTS.map((agent) => [agent.id, agent.label])),
  ...Object.fromEntries(PAGE_LEADS.map((lead) => [lead.id, lead.name])),
  ...LEGACY_AGENT_LABELS,
  seed: 'Seed',
  board: 'Board',
  foreman: 'Foreman',
  'worker-present': 'worker-present (old)',
};

const AGENT_COLORS: Record<string, string> = {
  ...Object.fromEntries(ROSTER_AGENTS.map((agent) => [agent.id, agent.color])),
  ...Object.fromEntries(PAGE_LEADS.map((lead) => [lead.id, lead.color])),
  advisor: '#fb7185',
  'worker-systems': '#fb923c',
  'worker-audio': '#facc15',
  'worker-industry': '#a3e635',
  'worker-graphics': '#a78bfa',
  'worker-fleet': '#38bdf8',
};

export const STAGE_LABELS: Array<{ id: number; label: string }> = [
  { id: 0, label: 'Foundation' },
  { id: 1, label: 'Network MVP' },
  { id: 2, label: 'Living Network' },
  { id: 3, label: 'Rivals and Long Game' },
  { id: 4, label: 'Release Candidate' },
];

export function agentLabel(name: string | null | undefined): string {
  if (!name) return '';
  return AGENT_LABELS[name] ?? name;
}

const PAGE_LANES: Array<{ id: string; label: string }> = [
  { id: 'foundation', label: 'Foundation' },
  { id: 'world', label: 'World' },
  { id: 'roads', label: 'Roads and traffic' },
  { id: 'vehicles', label: 'Vehicles and unlocks' },
  { id: 'fleet', label: 'Fleet and routes' },
  { id: 'cargo', label: 'Cargo and industry' },
  { id: 'towns', label: 'Towns' },
  { id: 'economy', label: 'Economy' },
  { id: 'visuals', label: '3D and camera' },
  { id: 'ui', label: 'UI and UX' },
  { id: 'audio', label: 'Audio' },
  { id: 'rivals', label: 'Rivals and scenarios' },
  { id: 'qa', label: 'QA and release' },
];
const PAGE_LANE_ORDER = new Map(PAGE_LANES.map((lane, index) => [lane.id, index]));
const PAGE_LANE_LABELS = new Map(PAGE_LANES.map((lane) => [lane.id, lane.label]));

// Human-facing roster for the live page: Chats 1-2 taskmasters and Chats 3-8
// workers (Worker Swarm 1-6). Lanes are topic labels on cards and are not tied
// to any agent.
const PAGE_CHAT_NAMES = new Map(CHAT_GROUPS.map((group) => [group.chat, group.label]));
function pageChatName(chat: number, role: AgentRole): string {
  return PAGE_CHAT_NAMES.get(chat) ?? (role === 'taskmaster' ? `Taskmaster ${chat}` : `Worker Swarm ${chat - 2}`);
}
const PAGE_AGENTS = ROSTER_AGENTS.map((agent) => {
  const chatName = pageChatName(agent.chat, agent.role);
  return {
    id: agent.id,
    name: agent.label,
    role: `${agent.role === 'taskmaster' ? 'Taskmaster' : 'Worker'} · ${chatName}`,
    kind: agent.role,
    chat: agent.chat,
    chatName,
    color: agent.color,
  };
});

function progressForCards(cards: BoardPageCard[]): BoardPageProgress {
  let accepted = 0;
  let claimed = 0;
  let parked = 0;
  let ready = 0;
  let blocked = 0;
  for (const card of cards) {
    if (card.status === 'accepted') accepted++;
    else if (card.status === 'ready') ready++;
    else if (card.status === 'blocked') blocked++;
    else if (card.status === 'claimed') {
      if (card.parked) parked++;
      else claimed++;
    }
  }
  const total = cards.length;
  return {
    total,
    accepted,
    claimed,
    parked,
    ready,
    blocked,
    percent: total > 0 ? Math.round((accepted / total) * 100) : 0,
  };
}
const RECENT_DONE_MS = 2 * 60 * 60 * 1000;

// Live lines from state.live (set with `board now`). The page never writes
// state; expired or malformed entries are ignored here, as on the next tool load.
function readLiveLines(state: PageState, nowMs: number): Map<string, { note: string; since: string; at: string; cardId: string | null }> {
  const result = new Map<string, { note: string; since: string; at: string; cardId: string | null }>();
  const live = state.live;
  if (!live || typeof live !== 'object' || Array.isArray(live)) return result;
  for (const [agentId, raw] of Object.entries(live)) {
    if (!isKnownAgent(agentId)) continue;
    if (!raw || typeof raw !== 'object') continue;
    const note = typeof raw.note === 'string' ? raw.note.trim() : '';
    const since = typeof raw.since === 'string' && Number.isFinite(Date.parse(raw.since)) ? raw.since : '';
    // The lease counts from the last update (heartbeat); older state has no `at` and uses `since`.
    const rawAt = typeof raw.at === 'string' && Number.isFinite(Date.parse(raw.at)) ? raw.at : '';
    const at = rawAt || since;
    if (!note || !at || nowMs - Date.parse(at) > LIVE_LEASE_MS) continue;
    const cardId = typeof raw.cardId === 'string' && raw.cardId.trim() ? raw.cardId.trim() : null;
    result.set(agentId, { note, since: since || at, at, cardId });
  }
  return result;
}

// Last reported activity per agent from state.activity (set by board commands).
// Malformed or unknown entries are ignored; the page never writes state.
function readPageActivity(state: PageState): Map<string, AgentActivity> {
  const result = new Map<string, AgentActivity>();
  const raw = state.activity;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  const kinds: Array<AgentActivity['kind']> = ['claimed', 'parked', 'submitted', 'note', 'live'];
  for (const [agentId, item] of Object.entries(raw)) {
    if (!isKnownAgent(agentId) || !item || typeof item !== 'object') continue;
    const at = typeof item.at === 'string' ? item.at : '';
    const atMs = Date.parse(at);
    if (!Number.isFinite(atMs)) continue;
    const doing = typeof item.doing === 'string' ? simplifyText(item.doing) : '';
    if (!doing) continue;
    const kindRaw = typeof item.kind === 'string' ? item.kind : '';
    const kind = (kinds as string[]).includes(kindRaw) ? (kindRaw as AgentActivity['kind']) : 'note';
    const cardId = typeof item.cardId === 'string' && item.cardId.trim() ? item.cardId.trim() : null;
    const cardTitle = typeof item.cardTitle === 'string' && item.cardTitle.trim() ? simplifyText(item.cardTitle) : null;
    result.set(agentId, { at, kind, doing, cardId, cardTitle });
  }
  return result;
}

interface PageCardDef {
  id: string;
  title: string;
  summary: string;
  stage: number;
  lane: string;
  size: string;
  deps: string[];
  planned: boolean;
  integration: boolean;
  file: string;
}

interface PageClaim {
  agent: string;
  at: string;
  parked?: boolean;
}

interface PageTask {
  status: 'blocked' | 'ready' | 'claimed' | 'accepted';
  claim: PageClaim | null;
  acceptedAt?: string;
  acceptedBy?: string;
  history?: Array<{ at?: string; agent?: string; note?: string }>;
}

interface PageState {
  version: number;
  updatedAt: string;
  tasks: Record<string, PageTask>;
  notes?: Array<{ at: string; agent: string; note: string }>;
  live?: Record<string, { note?: unknown; since?: unknown; at?: unknown; cardId?: unknown }>;
  activity?: Record<string, { at?: unknown; kind?: unknown; doing?: unknown; cardId?: unknown; cardTitle?: unknown }>;
}

function stripQuotes(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function parseInlineList(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((part) => stripQuotes(part.trim()))
    .filter((part) => part.length > 0);
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractCardSummary(markdown: string, fallback: string): string {
  const match = markdown.match(/^##\s+Summary\s*$/m);
  if (!match || match.index === undefined) return fallback;
  const after = markdown.slice(match.index).replace(/^##\s+Summary\s*\r?\n?/, '');
  const nextHeading = after.search(/^##\s/m);
  const section = nextHeading === -1 ? after : after.slice(0, nextHeading);
  const firstParagraph = section.trim().split(/\r?\n\s*\r?\n/)[0] ?? '';
  const text = stripInlineMarkdown(firstParagraph);
  return text || fallback;
}

function parsePageCard(filePath: string, file: string): PageCardDef {
  const text = readFileSync(filePath, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`${file}: missing frontmatter block`);
  const data: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      (data[listKey] as string[]).push(stripQuotes(item[1].trim()));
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
      data[key] = parseInlineList(value);
      listKey = null;
    } else {
      data[key] = stripQuotes(value);
      listKey = null;
    }
  }
  const asText = (value: string | string[] | undefined): string =>
    Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
  const asList = (value: string | string[] | undefined): string[] =>
    Array.isArray(value) ? value : value ? [value] : [];
  const title = asText(data.title);
  const stage = Number(asText(data.stage));
  return {
    id: asText(data.id),
    title,
    summary: extractCardSummary(text, title),
    stage: Number.isFinite(stage) ? stage : 0,
    lane: asText(data.lane),
    size: asText(data.size),
    deps: asList(data.deps),
    planned: asText(data.planned) === 'true',
    integration: asText(data.integration) === 'true',
    file,
  };
}

function loadPageCards(root: string): PageCardDef[] {
  const backlogDir = path.join(root, 'docs', 'backlog');
  if (!existsSync(backlogDir)) throw new Error(`Backlog folder not found: ${backlogDir}`);
  return readdirSync(backlogDir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => parsePageCard(path.join(backlogDir, file), file));
}

function comparePageCards(a: PageCardDef, b: PageCardDef): number {
  if (a.stage !== b.stage) return a.stage - b.stage;
  const laneA = PAGE_LANE_ORDER.get(a.lane) ?? 99;
  const laneB = PAGE_LANE_ORDER.get(b.lane) ?? 99;
  if (laneA !== laneB) return laneA - laneB;
  return a.id.localeCompare(b.id);
}

// Read-only state load. A missing, mid-write or invalid file returns null;
// statuses are then derived in memory for this snapshot. This never writes.
function readPageState(root: string): PageState | null {
  const statePath = path.join(root, '.agents', 'board', 'state.json');
  if (!existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as PageState;
    if (parsed && parsed.version === 2 && typeof parsed.tasks === 'object' && parsed.tasks !== null) return parsed;
  } catch {
    // A board command may be replacing the file at this instant. The next poll will retry.
  }
  return null;
}

function lastActivityMsForPage(task: PageTask): number {
  const claimAt = task.claim?.at ? Date.parse(task.claim.at) : 0;
  let latest = Number.isFinite(claimAt) ? claimAt : 0;
  for (const entry of task.history ?? []) {
    const t = entry.at ? Date.parse(entry.at) : NaN;
    if (Number.isFinite(t) && t > latest) latest = t;
  }
  return latest;
}

// Who did the task: the worker named in the submit history, else the accepting agent.
function acceptedByOwner(history: PageTask['history']): string | null {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (entry.agent && entry.agent !== 'advisor' && /\bsubmit/i.test(entry.note ?? '')) return entry.agent;
  }
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].agent && history[i].agent !== 'advisor') return history[i].agent as string;
  }
  return null;
}

function latestNoteText(task: PageTask | undefined): string | null {
  if (!task || !Array.isArray(task.history)) return null;
  for (let i = task.history.length - 1; i >= 0; i--) {
    const entry = task.history[i];
    if (entry.note && entry.note.trim()) return entry.note;
  }
  return null;
}

// Card requests are written by workers to docs/agent-requests/<board>.md.
// Each request starts with a heading like: ## 2026-12-18 03:55 UTC — Title
function readAgentRequests(root: string): BoardPageRequest[] {
  const dir = path.join(root, 'docs', 'agent-requests');
  if (!existsSync(dir)) return [];
  const requests: BoardPageRequest[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.md')).sort()) {
    const board = file.slice(0, -3);
    const text = readFileSync(path.join(dir, file), 'utf8');
    const lines = text.split(/\r?\n/);
    let current: BoardPageRequest | null = null;
    for (const line of lines) {
      const heading = line.match(/^##\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC)\s+[\u2014-]\s+(.+?)\s*$/);
      if (heading) {
        current = {
          board,
          boardLabel: agentLabel(board),
          at: heading[1],
          title: heading[2].trim(),
          type: 'request',
        };
        requests.push(current);
        continue;
      }
      const typeLine = line.match(/^-\s+Type:\s*(.+?)\s*$/);
      if (typeLine && current) current.type = typeLine[1].trim();
    }
  }
  requests.sort((a, b) => b.at.localeCompare(a.at));
  return requests;
}

export function buildBoardPageData(root: string): BoardPageData {
  const cards = loadPageCards(root).sort(comparePageCards);
  const rawState = readPageState(root);
  const nowMs = Date.now();
  const state: PageState = rawState ?? {
    version: 2,
    updatedAt: new Date(nowMs).toISOString(),
    tasks: {},
    notes: [],
  };
  const depsAccepted = (card: PageCardDef): boolean =>
    card.deps.every((dep) => state.tasks[dep]?.status === 'accepted');
  const statusById = new Map<string, BoardPageCard['status']>();
  for (const card of cards) {
    const task = state.tasks[card.id];
    let status: BoardPageCard['status'] = task?.status ?? 'blocked';
    if (status === 'claimed' && task) {
      if (!task.claim || nowMs - lastActivityMsForPage(task) > CLAIM_LEASE_MS) {
        status = depsAccepted(card) ? 'ready' : 'blocked';
      }
    } else if (status !== 'accepted') {
      status = depsAccepted(card) ? 'ready' : 'blocked';
    }
    statusById.set(card.id, status);
  }
  let accepted = 0;
  let claimed = 0;
  let parked = 0;
  let ready = 0;
  let blocked = 0;
  const pageCards: BoardPageCard[] = cards.map((card) => {
    const task = state.tasks[card.id];
    const status = statusById.get(card.id) ?? 'blocked';
    const claim = status === 'claimed' ? (task?.claim ?? null) : null;
    const isParked = status === 'claimed' && claim?.parked === true;
    if (status === 'accepted') accepted++;
    else if (status === 'ready') ready++;
    else if (status === 'blocked') blocked++;
    else if (status === 'claimed') {
      if (isParked) parked++;
      else claimed++;
    }
    const note = latestNoteText(task);
    const blockingDeps = card.deps.filter((dep) => state.tasks[dep]?.status !== 'accepted');
    const statusLabel: BoardPageCard['statusLabel'] =
      status === 'accepted'
        ? 'Done'
        : status === 'claimed'
          ? isParked
            ? 'Parked'
            : 'Claimed'
          : status === 'ready'
            ? 'Ready'
            : 'Blocked';
    const owner = status === 'accepted' ? acceptedByOwner(task?.history) : null;
    return {
      id: card.id,
      title: card.title,
      summary: card.summary,
      stage: card.stage,
      lane: card.lane,
      laneLabel: PAGE_LANE_LABELS.get(card.lane) ?? card.lane,
      size: card.size,
      status,
      statusLabel,
      integration: card.integration,
      deps: card.deps,
      blockingDeps,
      claimAgent: status === 'claimed' && claim ? claim.agent : null,
      claimAgentLabel: status === 'claimed' && claim ? agentLabel(claim.agent) : null,
      claimAt: status === 'claimed' && claim ? claim.at : null,
      parked: isParked,
      parkedNote: isParked ? note : null,
      acceptedAt: task?.acceptedAt ?? null,
      acceptedBy: owner,
      acceptedByLabel: task?.acceptedBy ? agentLabel(task.acceptedBy) : null,
      latestNote: note,
    };
  });
  const readyIds = new Set(pageCards.filter((card) => card.status === 'ready').map((card) => card.id));
  // Every roster agent shares the same ready queue. Lanes are topic labels only.
  const readyCardIds = cards.filter((card) => readyIds.has(card.id)).map((card) => card.id);
  const readyByAgent = PAGE_AGENTS.map((agent) => ({ label: agent.name, ids: readyCardIds }));
  const planned = cards.filter((card) => card.planned).length;
  const notes = (state.notes ?? []).slice(-12).reverse().map((note) => ({
    at: note.at,
    agent: note.agent,
    agentLabel: agentLabel(note.agent),
    note: note.note,
  }));
  const liveByAgent = readLiveLines(state, nowMs);
  const activityByAgent = readPageActivity(state);
  const pageCardById = new Map(pageCards.map((card) => [card.id, card]));
  let taskmasterLive: { note: string; since: string } | null = null;
  for (const id of [...TASKMASTER_IDS, 'advisor']) {
    const line = liveByAgent.get(id);
    if (line) { taskmasterLive = line; break; }
  }
  const taskmasterIds = new Set<string>([...TASKMASTER_IDS, 'advisor']);
  const taskmasterNotes = (state.notes ?? [])
    .filter((note) => taskmasterIds.has(note.agent))
    .slice(-3)
    .reverse()
    .map((note) => ({ at: note.at, note: note.note }));
  const createdCards: BoardPageTaskmaster['createdCards'] = [];
  const events: BoardPageEvent[] = [];
  for (const card of pageCards) {
    const task = state.tasks[card.id];
    if (card.status === 'accepted' && card.acceptedAt) {
      events.push({ at: card.acceptedAt, kind: 'finished', agent: task?.acceptedBy ?? 'advisor', cardId: card.id, title: card.title });
    }
    if (card.status === 'claimed' && card.claimAt && card.claimAgent) {
      events.push({ at: card.claimAt, kind: card.parked ? 'paused' : 'claimed', agent: card.claimAgent, cardId: card.id, title: card.title });
    }
    const history = task?.history ?? [];
    for (let i = 0; i < history.length; i++) {
      const entry = history[i];
      if (entry.agent && (taskmasterIds.has(entry.agent) || TASKMASTER_IDS.includes(entry.agent)) && entry.at && /\badd(ed)?\b/i.test(entry.note ?? '')) {
        createdCards.push({ id: card.id, title: card.title, at: entry.at });
      }
    }
  }
  events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  createdCards.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const recentCutoff = nowMs - RECENT_DONE_MS;
  // Notes for the agent detail panel: board check-ins plus card history notes.
  const allNotes: Array<{ at: string; agent: string; note: string }> = [];
  for (const note of state.notes ?? []) {
    if (note && note.agent && typeof note.note === 'string' && note.note.trim()) {
      allNotes.push({ at: note.at, agent: note.agent, note: note.note });
    }
  }
  for (const task of Object.values(state.tasks)) {
    for (const entry of task.history ?? []) {
      if (entry.agent && typeof entry.note === 'string' && entry.note.trim()) {
        allNotes.push({ at: entry.at ?? '', agent: entry.agent, note: entry.note });
      }
    }
  }
  // Newest notes for a detail panel, newest first; notes without a valid time or text are skipped.
  const recentNotesFor = (agentId: string): Array<{ at: string; note: string }> =>
    allNotes
      .filter((note) => note.agent === agentId && Number.isFinite(Date.parse(note.at)) && note.note.trim() !== '')
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 5)
      .map((note) => ({ at: note.at, note: note.note }));
  const stalled: BoardPageStall[] = [];
  const totalCards = pageCards.length;
  const totalAccepted = pageCards.filter((card) => card.status === 'accepted').length;
  const lastNoteByAgent = new Map<string, string>();
  for (const note of state.notes ?? []) {
    if (note && note.agent && typeof note.note === 'string' && note.note.trim()) lastNoteByAgent.set(note.agent, note.note);
  }
  const agents: BoardPageAgent[] = PAGE_AGENTS.map((def) => {
    const workingCards = pageCards.filter((card) => card.status === 'claimed' && !card.parked && card.claimAgent === def.id);
    const working = workingCards.map((card) => ({ id: card.id, title: card.title }));
    const paused = pageCards
      .filter((card) => card.status === 'claimed' && card.parked && card.claimAgent === def.id)
      .map((card) => ({ id: card.id, title: card.title, note: card.parkedNote }));
    // Every agent can pick up any ready card, so the ready queue is shared.
    const readyCount = readyIds.size;
    const doneCards = pageCards.filter((card) => card.status === 'accepted' && card.acceptedBy === def.id);
    const doneRecent = doneCards.filter((card) => card.acceptedAt && Date.parse(card.acceptedAt) >= recentCutoff).length;
    // Project progress shown on the agent sheet (lanes are not owned by agents).
    const live = liveByAgent.get(def.id) ?? null;
    const activity = activityByAgent.get(def.id) ?? null;
    let status: BoardPageAgent['status'];
    let doing: string | null = null;
    let special = false;
    let since: string | null = null;
    let startedAt: string | null = null;
    let lastActivityMs = 0;
    let updatedAt: string | null = null;
    let plainDoing: string | null = null;
    let currentCard: { id: string; title: string } | null = null;
    const activityForCard = (cardId: string): string | null =>
      activity && activity.cardId === cardId && activity.kind !== 'submitted' && activity.doing ? activity.doing : null;
    if (live) {
      // The agent's own live line is what it is doing now, card or no card.
      status = 'working';
      doing = live.note;
      special = true;
      since = live.since;
      startedAt = live.since;
      // Staleness counts from the last update or heartbeat, not from the line start.
      updatedAt = live.at;
      lastActivityMs = Date.parse(live.at);
      plainDoing = simplifyText(live.note);
      const liveCardId = live.cardId;
      if (liveCardId) {
        const card = pageCardById.get(liveCardId);
        currentCard = { id: liveCardId, title: card?.title ?? activity?.cardTitle ?? liveCardId };
      } else if (working.length) {
        currentCard = { id: working[0].id, title: working[0].title };
      }
    } else if (working.length) {
      status = 'working';
      doing = working[0].title;
      startedAt = workingCards[0]?.claimAt ?? null;
      const task = state.tasks[workingCards[0]?.id ?? ''];
      lastActivityMs = task ? lastActivityMsForPage(task) : startedAt ? Date.parse(startedAt) : 0;
      updatedAt = Number.isFinite(lastActivityMs) && lastActivityMs > 0 ? new Date(lastActivityMs).toISOString() : startedAt;
      currentCard = { id: working[0].id, title: working[0].title };
      plainDoing = activityForCard(working[0].id) ?? simplifyCardTitle(working[0].title);
    } else if (paused.length) {
      status = 'paused';
      doing = paused[0].title;
      currentCard = { id: paused[0].id, title: paused[0].title };
      // The pause reason is shown on its own; the plain line stays the card topic.
      plainDoing = simplifyCardTitle(paused[0].title);
    } else if (readyCount > 0) {
      status = 'idle';
    } else {
      status = 'finished';
    }
    // Last board report for this agent, kept after it goes idle.
    let lastSeenMs = 0;
    let lastActionKind: string | null = null;
    let lastActionText: string | null = null;
    const consider = (at: string | null | undefined, kind: string | null, text: string | null | undefined): void => {
      if (!at || !kind || !text) return;
      const ms = Date.parse(at);
      const clean = simplifyText(text);
      if (!Number.isFinite(ms) || !clean || ms <= lastSeenMs) return;
      lastSeenMs = ms;
      lastActionKind = kind;
      lastActionText = clean;
    };
    if (activity) consider(activity.at, activity.kind, activity.doing);
    if (live) consider(live.since, 'live', live.note);
    for (const card of workingCards) {
      const task = state.tasks[card.id];
      const atMs = Math.max(Date.parse(card.claimAt ?? '') || 0, task ? lastActivityMsForPage(task) : 0);
      if (atMs > 0) consider(new Date(atMs).toISOString(), 'claimed', simplifyCardTitle(card.title));
    }
    for (const card of paused) {
      const task = state.tasks[card.id];
      const atMs = Math.max(Date.parse(card.claimAt ?? '') || 0, task ? lastActivityMsForPage(task) : 0);
      if (atMs > 0) consider(new Date(atMs).toISOString(), 'parked', simplifyCardTitle(card.title));
    }
    for (const card of doneCards) {
      if (card.acceptedAt) consider(card.acceptedAt, 'submitted', `Finished ${card.id}`);
    }
    for (const entry of allNotes) {
      if (entry.agent === def.id) consider(entry.at, 'note', entry.note);
    }
    const lastSeenAt = lastSeenMs > 0 ? new Date(lastSeenMs).toISOString() : null;
    const isQuiet =
      status === 'working' && Number.isFinite(lastActivityMs) && lastActivityMs > 0 && nowMs - lastActivityMs > LIVE_QUIET_MS;
    const isStalled =
      status === 'working' && startedAt !== null && Number.isFinite(lastActivityMs) && nowMs - lastActivityMs > STALL_MS;
    if (isStalled && doing && startedAt) {
      stalled.push({
        agent: def.id,
        agentLabel: agentLabel(def.id),
        doing,
        since: startedAt,
        updatedAt: updatedAt ?? startedAt,
        ageMs: Math.max(0, nowMs - lastActivityMs),
      });
    }
    return {
      id: def.id,
      name: def.name,
      kind: def.kind,
      chat: def.chat,
      chatName: def.chatName,
      role: def.role,
      color: def.color,
      status,
      doing,
      special,
      since,
      startedAt,
      stalled: isStalled,
      quiet: isQuiet,
      updatedAt,
      liveNote: live ? live.note : null,
      liveSince: live ? live.since : null,
      plainDoing,
      currentCard,
      lastSeenAt,
      lastActionKind,
      lastActionText,
      working,
      paused,
      recentNotes: recentNotesFor(def.id),
      readyCount,
      doneCount: doneCards.length,
      categoryTotal: totalCards,
      categoryDone: totalAccepted,
      doneRecent,
      note: lastNoteByAgent.get(def.id) ?? null,
    };
  });
  const chats: BoardPageSwarmChat[] = CHAT_GROUPS.map((group) => {
    const chatAgents = agents.filter((agent) => agent.chat === group.chat);
    const leadDef = PAGE_LEADS.find((lead) => lead.chat === group.chat)!;
    const leadLive = liveByAgent.get(leadDef.id) ?? null;
    const leadActivity = activityByAgent.get(leadDef.id) ?? null;
    let leadCurrentCard: { id: string; title: string } | null = null;
    if (leadLive?.cardId) {
      const card = pageCardById.get(leadLive.cardId);
      leadCurrentCard = { id: leadLive.cardId, title: card?.title ?? leadActivity?.cardTitle ?? leadLive.cardId };
    }
    // Lead last seen: newest report from activity or the live line, like an agent.
    let leadLastSeenMs = 0;
    let leadLastActionKind: string | null = null;
    let leadLastActionText: string | null = null;
    const considerLead = (at: string | null | undefined, kind: string | null, text: string | null | undefined): void => {
      if (!at || !kind || !text) return;
      const ms = Date.parse(at);
      const clean = simplifyText(text);
      if (!Number.isFinite(ms) || !clean || ms <= leadLastSeenMs) return;
      leadLastSeenMs = ms;
      leadLastActionKind = kind;
      leadLastActionText = clean;
    };
    if (leadActivity) considerLead(leadActivity.at, leadActivity.kind, leadActivity.doing);
    if (leadLive) considerLead(leadLive.at, 'live', leadLive.note);
    const leadUpdatedAt = leadLive ? leadLive.at : null;
    const leadLastActivityMs = leadUpdatedAt ? Date.parse(leadUpdatedAt) : 0;
    const leadQuiet =
      leadLive !== null && Number.isFinite(leadLastActivityMs) && nowMs - leadLastActivityMs > LIVE_QUIET_MS;
    const leadStalled =
      leadLive !== null && Number.isFinite(leadLastActivityMs) && nowMs - leadLastActivityMs > STALL_MS;
    if (leadStalled && leadLive) {
      stalled.push({
        agent: leadDef.id,
        agentLabel: leadDef.name,
        doing: leadLive.note,
        since: leadLive.since,
        updatedAt: leadUpdatedAt,
        ageMs: Math.max(0, nowMs - leadLastActivityMs),
      });
    }
    const lead: BoardPageLead = {
      id: leadDef.id,
      name: leadDef.name,
      chat: leadDef.chat,
      chatName: leadDef.chatName,
      color: leadDef.color,
      status: leadLive ? 'working' : 'idle',
      doing: leadLive ? leadLive.note : null,
      plainDoing: leadLive ? simplifyText(leadLive.note) : null,
      since: leadLive ? leadLive.since : null,
      lastSeenAt: leadLastSeenMs > 0 ? new Date(leadLastSeenMs).toISOString() : null,
      lastActionKind: leadLastActionKind,
      lastActionText: leadLastActionText,
      liveNote: leadLive ? leadLive.note : null,
      liveSince: leadLive ? leadLive.since : null,
      updatedAt: leadUpdatedAt,
      stalled: leadStalled,
      quiet: leadQuiet,
      currentCard: leadLive ? leadCurrentCard : null,
      recentNotes: recentNotesFor(leadDef.id),
    };
    return {
      chat: group.chat,
      name: group.label,
      role: chatAgents[0]?.kind ?? (group.chat <= 2 ? 'taskmaster' : 'worker'),
      agents: chatAgents,
      lead,
      working: chatAgents.filter((agent) => agent.status === 'working').length,
    };
  });
  const progress = {
    total: progressForCards(pageCards),
    byCategory: PAGE_LANES.map((lane) => {
      const laneCards = pageCards.filter((card) => card.lane === lane.id);
      if (!laneCards.length) return null;
      return { id: lane.id, label: lane.label, ...progressForCards(laneCards) };
    }).filter((item): item is BoardPageCategoryProgress => item !== null),
  };
  return {
    generatedAt: new Date(nowMs).toISOString(),
    boardUpdatedAt: rawState ? rawState.updatedAt : new Date(nowMs).toISOString(),
    counts: {
      total: cards.length,
      planned,
      added: cards.length - planned,
      accepted,
      claimed,
      parked,
      ready,
      blocked,
    },
    cards: pageCards,
    readyByAgent,
    notes,
    lanes: PAGE_LANES,
    stages: STAGE_LABELS,
    agents,
    chats,
    progress,
    agentLabels: AGENT_LABELS,
    agentColors: AGENT_COLORS,
    taskmaster: {
      now: taskmasterLive ? taskmasterLive.note : null,
      since: taskmasterLive ? taskmasterLive.since : null,
      notes: taskmasterNotes,
      createdCards: createdCards.slice(0, 5),
    },
    events: events.slice(0, 8),
    stalled,
    requests: readAgentRequests(root),
  };
}

export interface BoardPageServerOptions {
  port: number;
  hostname?: string;
  getData: () => BoardPageData;
}

export function startBoardPageServer(options: BoardPageServerOptions): ReturnType<typeof Bun.serve> {
  const hostname = options.hostname ?? '127.0.0.1';
  return Bun.serve({
    hostname,
    port: options.port,
    fetch(req) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
      }
      const head = req.method === 'HEAD';
      const url = new URL(req.url);
      if (url.pathname === '/api/board') {
        try {
          const data = options.getData();
          return new Response(head ? null : JSON.stringify(data), {
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return new Response(head ? null : JSON.stringify({ error: message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
          });
        }
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return new Response(head ? null : BOARD_PAGE_HTML, {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
      return new Response(head ? null : 'Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    },
  });
}

export const DEFAULT_BOARD_PAGE_PORT = 5180;

export function boardPageUrl(port: number): string {
  return `http://127.0.0.1:${port}/`;
}

export interface BoardPageArgs {
  help: boolean;
  port?: number;
  explicitPort: boolean;
  open: boolean;
}

export function parseBoardPageArgs(argv: string[]): BoardPageArgs {
  let port: number | undefined;
  let open = true;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--no-open') {
      open = false;
    } else if (arg === '--open') {
      open = true;
    } else if (arg === '--port') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--') || !/^\d+$/.test(next.trim())) {
        throw new Error('Invalid --port. Use a whole number from 0 to 65535.');
      }
      port = Number(next.trim());
      i++;
    } else if (arg.startsWith('--port=')) {
      const value = arg.slice('--port='.length);
      if (!/^\d+$/.test(value.trim())) throw new Error('Invalid --port. Use a whole number from 0 to 65535.');
      port = Number(value.trim());
    } else {
      throw new Error(`Unknown option: ${arg}. Use --port <n>, --no-open or --help.`);
    }
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new Error('Invalid --port. Use a whole number from 0 to 65535.');
  }
  return { help, port, explicitPort: port !== undefined, open };
}

async function isLiveBoardPage(port: number): Promise<boolean> {
  if (port <= 0) return false;
  try {
    const res = await fetch(`${boardPageUrl(port)}api/board`, { signal: AbortSignal.timeout(600), cache: 'no-store' });
    if (!res.ok) return false;
    const data = (await res.json()) as { cards?: unknown; counts?: unknown };
    return Array.isArray(data.cards) && typeof data.counts === 'object' && data.counts !== null;
  } catch {
    return false;
  }
}

export interface BrowserOpenOptions {
  platform?: string;
  spawn?: (cmd: string[]) => { exited: Promise<number | null> };
  timeoutMs?: number;
}

export async function openInBrowser(url: string, options: BrowserOpenOptions = {}): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  const spawn = options.spawn ?? ((cmd: string[]) => Bun.spawn(cmd, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }));
  const cmd =
    platform === 'win32'
      ? ['cmd', '/c', 'start', '', url]
      : platform === 'darwin'
        ? ['open', url]
        : ['xdg-open', url];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = spawn(cmd);
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), options.timeoutMs ?? 4000);
    });
    // Wait for the opener to finish. On Windows, exiting before `cmd /c start`
    // runs stops the browser from opening.
    const result = await Promise.race([proc.exited, timeout]);
    if (timer) clearTimeout(timer);
    if (result === 'timeout') return true;
    return result === 0;
  } catch {
    if (timer) clearTimeout(timer);
    return false;
  }
}

export interface BoardPageCliOptions {
  root?: string;
  quiet?: boolean;
  open?: boolean;
  onServer?: (server: ReturnType<typeof Bun.serve>) => void;
  openUrl?: (url: string) => void | boolean | Promise<void | boolean>;
}

const BOARD_PAGE_HELP = `Tycoon 3D live board page (read-only)

Usage:
  bun packages/board/board-page.ts [--port <n>] [--no-open]
  live-board.cmd [--port <n>] [--no-open]

Options:
  --port <n>   Use this port. Default: first free port from 5180 to 5189.
  --no-open    Do not open the page in your browser.
  --help       Show this help.

If a live board page is already running, this opens it instead of starting a second one.`;

export async function runBoardPageCli(argv: string[], options: BoardPageCliOptions = {}): Promise<number> {
  let args: BoardPageArgs;
  try {
    args = parseBoardPageArgs(argv);
  } catch (error) {
    if (!options.quiet) console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  if (args.help) {
    if (!options.quiet) console.log(BOARD_PAGE_HELP);
    return 0;
  }
  const root = options.root ?? MODULE_ROOT;
  const shouldOpen = args.open && options.open !== false;
  const openUrl = options.openUrl ?? openInBrowser;
  const openPage = async (url: string): Promise<void> => {
    if (!shouldOpen) return;
    const opened = await openUrl(url);
    if (opened === false && !options.quiet) {
      console.log(`Could not open a browser. Open this address by hand: ${url}`);
    }
  };
  if (args.port === 0) {
    const server = startBoardPageServer({ port: 0, getData: () => buildBoardPageData(root) });
    options.onServer?.(server);
    const url = boardPageUrl(server.port);
    if (!options.quiet) {
      console.log(`Live board page: ${url}`);
      console.log('Read-only. Refreshes every 5 seconds. Press Ctrl+C to stop.');
    }
    await openPage(url);
    return 0;
  }
  const startPort = args.port ?? DEFAULT_BOARD_PAGE_PORT;
  const candidates = args.explicitPort
    ? [startPort]
    : Array.from({ length: 10 }, (_, index) => startPort + index).filter((port) => port <= 65535);
  for (const candidate of candidates) {
    if (await isLiveBoardPage(candidate)) {
      const url = boardPageUrl(candidate);
      if (!options.quiet) {
        console.log(`Live board page is already running: ${url}`);
        console.log(shouldOpen ? 'Opening it in your browser. Stop the old server with Ctrl+C when done.' : 'Stop the old server with Ctrl+C when done.');
      }
      await openPage(url);
      return 0;
    }
  }
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      const server = startBoardPageServer({ port: candidate, getData: () => buildBoardPageData(root) });
      options.onServer?.(server);
      const url = boardPageUrl(server.port);
      if (!options.quiet) {
        console.log(`Live board page: ${url}`);
        console.log('Read-only. Refreshes every 5 seconds. Press Ctrl+C to stop.');
      }
      await openPage(url);
      return 0;
    } catch (error) {
      lastError = error;
    }
  }
  if (!options.quiet) {
    const last = lastError instanceof Error ? ` (${lastError.message})` : '';
    console.error(`Error: could not start the live board page on port ${startPort}${args.explicitPort ? '' : `-${startPort + 9}`}${last}`);
  }
  return 1;
}

const isBoardPageCli =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isBoardPageCli) {
  const code = await runBoardPageCli(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
