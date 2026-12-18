#!/usr/bin/env bun
// Self-contained read-only live board page.
// Run this single file: `bun scripts/board-page.ts` (or double-click live-board.cmd).
// It reads docs/backlog and .agents/board/state.json, serves a small HTML page and
// a JSON snapshot, and never writes board state. The page polls every 5 seconds.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLAIM_LEASE_MS = 90 * 60 * 1000;
const LIVE_LEASE_MS = CLAIM_LEASE_MS;
// A working agent with no new step for this long shows a stall alert on the page.
const STALL_MS = 45 * 60 * 1000;
const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
  color: string;
  status: 'working' | 'paused' | 'idle' | 'finished';
  doing: string | null;
  /** True when `doing` is the agent's own live line (a special task), not a card. */
  special: boolean;
  /** Start time of the live line; null when the agent is not on a special task. */
  since: string | null;
  /** Start time of the current step: the live line, or the oldest active claim. */
  startedAt: string | null;
  /** True when the current step has no new activity for STALL_MS. */
  stalled: boolean;
  /** The agent's own short line about what it is doing now, card or no card. */
  liveNote: string | null;
  /** Start time of the live line; null when the agent has no live line. */
  liveSince: string | null;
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

export interface BoardPageAllHands {
  active: boolean;
  since: string | null;
  by: string | null;
  note: string | null;
}

export interface BoardPageStall {
  agent: string;
  agentLabel: string;
  doing: string;
  since: string;
  ageMs: number;
}

export interface BoardPageRequest {
  board: string;
  boardLabel: string;
  at: string;
  title: string;
  type: string;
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
  taskmaster: BoardPageTaskmaster;
  events: BoardPageEvent[];
  allHands: BoardPageAllHands;
  stalled: BoardPageStall[];
  requests: BoardPageRequest[];
}

export const AGENT_LABELS: Record<string, string> = {
  advisor: 'Agent 1 Taskmaster',
  'worker-systems': 'Agent 2 Systems',
  'worker-audio': 'Agent 3 Sound',
  'worker-industry': 'Agent 4 Industry',
  'worker-graphics': 'Agent 5 Graphics',
  'worker-fleet': 'Agent 6 Vehicles',
  seed: 'Seed',
  board: 'Board',
  foreman: 'Foreman',
  'worker-present': 'worker-present (old)',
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

// Human-facing agent list for the live page. The Taskmaster is always first.
const PAGE_AGENTS: Array<{ id: string; name: string; role: string; color: string; lanes: string[] }> = [
  { id: 'advisor', name: 'Taskmaster', role: 'Board, docs and tools', color: '#fb7185', lanes: [] },
  { id: 'worker-systems', name: 'Systems', role: 'Game logic, world and roads', color: '#fb923c', lanes: ['foundation', 'world', 'roads', 'qa'] },
  { id: 'worker-audio', name: 'Sound', role: 'Music and sound', color: '#facc15', lanes: ['audio'] },
  { id: 'worker-industry', name: 'Industry', role: 'Cargo, towns and rivals', color: '#a3e635', lanes: ['cargo', 'towns', 'rivals'] },
  { id: 'worker-graphics', name: 'Graphics', role: '3D visuals and interface', color: '#a78bfa', lanes: ['visuals', 'ui'] },
  { id: 'worker-fleet', name: 'Vehicles', role: 'Trucks, trains, planes, boats and money', color: '#38bdf8', lanes: ['vehicles', 'fleet', 'economy'] },
];
// Worker lanes come from the same list, so a lane move touches one place only.
const PAGE_WORKERS: Array<{ label: string; lanes: string[] }> = PAGE_AGENTS
  .filter((agent) => agent.lanes.length > 0)
  .map((agent) => ({ label: agentLabel(agent.id), lanes: agent.lanes }));
const RECENT_DONE_MS = 2 * 60 * 60 * 1000;

// Live lines from state.live (set with `board now`). The page never writes
// state; expired or malformed entries are ignored here, as on the next tool load.
function readLiveLines(state: PageState, nowMs: number): Map<string, { note: string; since: string }> {
  const result = new Map<string, { note: string; since: string }>();
  const live = state.live;
  if (!live || typeof live !== 'object' || Array.isArray(live)) return result;
  for (const def of PAGE_AGENTS) {
    const raw = live[def.id];
    if (!raw || typeof raw !== 'object') continue;
    const note = typeof raw.note === 'string' ? raw.note.trim() : '';
    const since = typeof raw.since === 'string' ? raw.since : '';
    const at = Date.parse(since);
    if (!note || !Number.isFinite(at) || nowMs - at > LIVE_LEASE_MS) continue;
    result.set(def.id, { note, since });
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
  live?: Record<string, { note?: unknown; since?: unknown }>;
  allHands?: { active?: unknown; since?: unknown; by?: unknown; note?: unknown };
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

function readAllHands(state: PageState): BoardPageAllHands {
  const ah = state.allHands;
  if (!ah || typeof ah !== 'object' || ah.active !== true) {
    return { active: false, since: null, by: null, note: null };
  }
  const since = typeof ah.since === 'string' && Number.isFinite(Date.parse(ah.since)) ? ah.since : null;
  const by = typeof ah.by === 'string' ? ah.by : null;
  const note = typeof ah.note === 'string' && ah.note.trim() ? ah.note.trim() : null;
  return { active: true, since, by, note };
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
  const allHands = readAllHands(state);
  const readyIds = new Set(pageCards.filter((card) => card.status === 'ready').map((card) => card.id));
  const readyByAgent = PAGE_WORKERS.map((worker) => ({
    label: worker.label,
    ids: allHands.active
      ? cards.filter((card) => readyIds.has(card.id)).map((card) => card.id)
      : cards.filter((card) => readyIds.has(card.id) && worker.lanes.includes(card.lane)).map((card) => card.id),
  }));
  const planned = cards.filter((card) => card.planned).length;
  const notes = (state.notes ?? []).slice(-12).reverse().map((note) => ({
    at: note.at,
    agent: note.agent,
    agentLabel: agentLabel(note.agent),
    note: note.note,
  }));
  const liveByAgent = readLiveLines(state, nowMs);
  const taskmasterLive = liveByAgent.get('advisor') ?? null;
  const taskmasterNotes = (state.notes ?? [])
    .filter((note) => note.agent === 'advisor')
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
      if (entry.agent === 'advisor' && entry.at && /\badd(ed)?\b/i.test(entry.note ?? '')) {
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
  const stalled: BoardPageStall[] = [];
  const agents: BoardPageAgent[] = PAGE_AGENTS.map((def) => {
    const workingCards = pageCards.filter((card) => card.status === 'claimed' && !card.parked && card.claimAgent === def.id);
    const working = workingCards.map((card) => ({ id: card.id, title: card.title }));
    const paused = pageCards
      .filter((card) => card.status === 'claimed' && card.parked && card.claimAgent === def.id)
      .map((card) => ({ id: card.id, title: card.title, note: card.parkedNote }));
    const laneReady = pageCards.filter((card) => card.status === 'ready' && def.lanes.includes(card.lane)).length;
    const readyCount = allHands.active ? readyIds.size : laneReady;
    const doneCards = pageCards.filter((card) => card.status === 'accepted' && card.acceptedBy === def.id);
    const doneRecent = doneCards.filter((card) => card.acceptedAt && Date.parse(card.acceptedAt) >= recentCutoff).length;
    // How far this agent is with its own category of cards (all cards in its lanes).
    const laneCards = def.lanes.length ? pageCards.filter((card) => def.lanes.includes(card.lane)) : [];
    const categoryDone = laneCards.filter((card) => card.status === 'accepted').length;
    const live = liveByAgent.get(def.id) ?? null;
    let status: BoardPageAgent['status'];
    let doing: string | null = null;
    let special = false;
    let since: string | null = null;
    let startedAt: string | null = null;
    let lastActivityMs = 0;
    if (live) {
      // The agent's own live line is what it is doing now, card or no card.
      status = 'working';
      doing = live.note;
      special = true;
      since = live.since;
      startedAt = live.since;
      lastActivityMs = Date.parse(live.since);
    } else if (def.id === 'advisor') {
      status = 'idle';
    } else if (working.length) {
      status = 'working';
      doing = working[0].title;
      startedAt = workingCards[0]?.claimAt ?? null;
      const task = state.tasks[workingCards[0]?.id ?? ''];
      lastActivityMs = task ? lastActivityMsForPage(task) : startedAt ? Date.parse(startedAt) : 0;
    } else if (paused.length) {
      status = 'paused';
      doing = paused[0].title;
    } else if (readyCount > 0) {
      status = 'idle';
    } else {
      status = 'finished';
    }
    const isStalled =
      status === 'working' && startedAt !== null && Number.isFinite(lastActivityMs) && nowMs - lastActivityMs > STALL_MS;
    if (isStalled && doing && startedAt) {
      stalled.push({
        agent: def.id,
        agentLabel: agentLabel(def.id),
        doing,
        since: startedAt,
        ageMs: Math.max(0, nowMs - lastActivityMs),
      });
    }
    return {
      id: def.id,
      name: def.name,
      role: def.role,
      color: def.color,
      status,
      doing,
      special,
      since,
      startedAt,
      stalled: isStalled,
      liveNote: live ? live.note : null,
      liveSince: live ? live.since : null,
      working,
      paused,
      recentNotes: allNotes
        .filter((note) => note.agent === def.id)
        .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
        .slice(0, 5)
        .map((note) => ({ at: note.at, note: note.note })),
      readyCount,
      doneCount: doneCards.length,
      categoryTotal: laneCards.length,
      categoryDone,
      doneRecent,
      note: def.id === 'advisor' ? (taskmasterNotes[0]?.note ?? null) : null,
    };
  });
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
    taskmaster: {
      now: taskmasterLive ? taskmasterLive.note : null,
      since: taskmasterLive ? taskmasterLive.since : null,
      notes: taskmasterNotes,
      createdCards: createdCards.slice(0, 5),
    },
    events: events.slice(0, 8),
    allHands,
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

export const BOARD_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tycoon 3D - Live board</title>
<style>
:root {
  --bg: #070b14;
  --panel: rgba(255, 255, 255, 0.045);
  --panel-2: rgba(255, 255, 255, 0.08);
  --border: rgba(255, 255, 255, 0.09);
  --text: #eef3ff;
  --muted: #9aa8c2;
  --faint: #7f8ea9;
  --blue: #5b9dff;
  --blue-soft: #8bbcff;
  --green: #34d399;
  --amber: #fbbf24;
  --teal: #2dd4bf;
  --gray: #94a3b8;
  --rose: #fb7185;
  --orange: #fb923c;
  --yellow: #facc15;
  --lime: #a3e635;
  --violet: #a78bfa;
  --sky: #38bdf8;
  --gray-bg: rgba(148, 163, 184, 0.12);
  --blue-bg: rgba(91, 157, 255, 0.14);
  --green-bg: rgba(52, 211, 153, 0.13);
  --amber-bg: rgba(251, 191, 36, 0.13);
  --teal-bg: rgba(45, 212, 191, 0.12);
}
* { box-sizing: border-box; }
html { color-scheme: dark; }
body {
  margin: 0;
  min-height: 100vh;
  background:
    radial-gradient(900px 520px at 12% -10%, rgba(91, 157, 255, 0.20), transparent 62%),
    radial-gradient(820px 480px at 92% 0%, rgba(45, 212, 191, 0.13), transparent 58%),
    var(--bg);
  color: var(--text);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
::selection { background: rgba(91, 157, 255, 0.35); }
button { font: inherit; }
.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: rgba(7, 11, 20, 0.78);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}
.topbar-inner {
  max-width: 1180px;
  margin: 0 auto;
  padding: 10px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.mark {
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  border-radius: 11px;
  background: linear-gradient(135deg, #5b9dff, #2dd4bf);
  display: grid;
  place-items: center;
  color: #06101f;
  font-weight: 800;
  font-size: 12px;
  letter-spacing: -0.02em;
  box-shadow: 0 0 22px rgba(91, 157, 255, 0.32);
}
.brand-text { min-width: 0; }
h1 { margin: 0; font-size: 17px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.15; }
.brand-sub { margin: 1px 0 0; color: var(--muted); font-size: 11.5px; line-height: 1.2; }
.top-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.lang {
  display: inline-flex;
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 2px;
}
.lang-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 700;
  padding: 5px 10px;
  min-height: 30px;
  border-radius: 999px;
  cursor: pointer;
  letter-spacing: 0.02em;
}
.lang-btn[aria-pressed="true"] { background: rgba(255, 255, 255, 0.14); color: var(--text); }
.lang-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.live-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 11px;
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--border);
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.live-pill.flash { border-color: rgba(52, 211, 153, 0.5); box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.12); }
.live-dot { width: 8px; height: 8px; border-radius: 50%; background: #64748b; flex: 0 0 8px; }
.live-dot.live { background: var(--green); animation: pulse 2s ease-in-out infinite; }
.live-dot.offline { background: #f87171; box-shadow: 0 0 0 4px rgba(248, 113, 113, 0.16); }
@keyframes pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.30); }
  50% { box-shadow: 0 0 0 5px rgba(52, 211, 153, 0); }
}
#live-text { color: var(--text); font-weight: 600; }
.sep { opacity: 0.4; }
#updated-at { font-variant-numeric: tabular-nums; }
.tabs {
  max-width: 1180px;
  margin: 0 auto;
  padding: 0 24px 10px;
  display: flex;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}
.tabs::-webkit-scrollbar { display: none; }
.tab {
  appearance: none;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 12px;
  min-height: 36px;
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.tab:hover { background: var(--panel-2); color: var(--text); }
.tab:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.tab-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--gray); flex: 0 0 7px; }
.tab-num { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--text); }
.tab[data-tab="progress"] .tab-dot { background: var(--blue); }
.tab[data-tab="ready"] .tab-dot { background: var(--teal); }
.tab[data-tab="done"] .tab-dot { background: var(--green); }
.tab[data-tab="blocked"] .tab-dot { background: var(--gray); }
.tab.active[data-tab="now"] { background: rgba(255, 255, 255, 0.11); border-color: rgba(255, 255, 255, 0.28); color: var(--text); }
.tab.active[data-tab="progress"] { background: rgba(91, 157, 255, 0.14); border-color: rgba(91, 157, 255, 0.55); color: var(--blue-soft); }
.tab.active[data-tab="ready"] { background: rgba(45, 212, 191, 0.12); border-color: rgba(45, 212, 191, 0.5); color: var(--teal); }
.tab.active[data-tab="done"] { background: rgba(52, 211, 153, 0.12); border-color: rgba(52, 211, 153, 0.5); color: var(--green); }
.tab.active[data-tab="blocked"] { background: rgba(148, 163, 184, 0.12); border-color: rgba(148, 163, 184, 0.45); color: #cbd5e1; }
.shell { max-width: 1180px; margin: 0 auto; padding: 16px 24px 40px; }
.offline {
  margin-bottom: 12px;
  padding: 10px 14px;
  border-radius: 12px;
  background: rgba(248, 113, 113, 0.12);
  border: 1px solid rgba(248, 113, 113, 0.3);
  color: #fecaca;
  font-size: 13px;
}
.banner {
  margin: 0 0 12px;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 13px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
}
.banner b { font-weight: 700; }
.banner-sub { color: var(--muted); font-size: 12px; }
.banner.allhands { background: rgba(91, 157, 255, 0.12); border-color: rgba(91, 157, 255, 0.4); }
.banner.stall { background: rgba(251, 191, 36, 0.12); border-color: rgba(251, 191, 36, 0.42); color: #fde68a; }
.now-extra { margin-top: 12px; }
.feed, .requests { display: flex; flex-direction: column; gap: 2px; }
.feed-row {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
  padding: 5px 6px;
  border-radius: 8px;
  font-size: 12.5px;
  line-height: 1.35;
}
.feed-row .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--agent-color, var(--gray)); margin-top: 5px; }
.feed-text { min-width: 0; color: var(--muted); }
.feed-text b { color: var(--agent-color, var(--text)); font-weight: 600; }
.feed-text strong { color: var(--text); font-weight: 600; }
.feed-meta { font-size: 11.5px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; padding-top: 1px; }
.request-row { display: flex; align-items: baseline; gap: 10px; padding: 6px 6px; font-size: 12.5px; }
.request-title { min-width: 0; flex: 1 1 auto; color: var(--text); }
.request-meta { flex: 0 0 auto; color: var(--muted); font-size: 11.5px; white-space: nowrap; }
.agent.stalled { border-color: rgba(251, 191, 36, 0.45); }
.agent { cursor: pointer; text-align: left; width: 100%; }
.agent:hover { background: rgba(255, 255, 255, 0.06); border-color: rgba(255, 255, 255, 0.18); }
.agent:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.agent-card-links { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; margin-top: 2px; font-size: 11.5px; color: var(--faint); }
.agent-card-link { appearance: none; border: 0; padding: 0; background: transparent; color: var(--blue-soft); font: inherit; cursor: pointer; text-align: left; text-decoration: underline; text-decoration-color: rgba(139, 188, 255, 0.35); text-underline-offset: 2px; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-card-link:hover { color: var(--text); }
.agent-card-link:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.agent-more { color: var(--muted); }
.ready-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.ready-row { appearance: none; display: flex; align-items: baseline; gap: 8px; width: 100%; text-align: left; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(45, 212, 191, 0.2); border-left: 3px solid var(--teal); border-radius: 9px; padding: 7px 10px; color: var(--text); font: inherit; font-size: 12.5px; cursor: pointer; }
.ready-row:hover { background: rgba(255, 255, 255, 0.07); }
.ready-row:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.ready-row-title { min-width: 0; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ready-row-lane { flex: 0 0 auto; font-size: 11px; color: var(--faint); white-space: nowrap; }
.filters { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.filter-btn { appearance: none; border: 1px solid var(--border); background: var(--panel); color: var(--muted); font-size: 11.5px; font-weight: 600; padding: 4px 10px; min-height: 28px; border-radius: 999px; cursor: pointer; }
.filter-btn:hover { background: var(--panel-2); color: var(--text); }
.filter-btn[aria-pressed="true"] { background: rgba(91, 157, 255, 0.16); border-color: rgba(91, 157, 255, 0.55); color: var(--blue-soft); }
.filter-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.group-head { display: flex; align-items: center; gap: 7px; margin: 14px 0 6px; font-size: 12.5px; font-weight: 700; color: var(--text); }
.group-head:first-child { margin-top: 0; }
.group-head .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--agent-color, var(--gray)); }
.group-count { color: var(--faint); font-weight: 500; font-size: 11.5px; }
.clickable { cursor: pointer; }
.clickable:hover { background: rgba(255, 255, 255, 0.05); }
.clickable:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
.sheet-section { margin-top: 14px; border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 10px; }
.sheet-section h3 { margin: 0 0 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.03em; text-transform: uppercase; color: var(--faint); }
.sheet-now { margin: 0 0 4px; font-size: 13.5px; color: var(--text); line-height: 1.45; }
.sheet-now b { color: var(--blue-soft); }
.sheet-muted { color: var(--muted); font-size: 12.5px; margin: 0; }
.sheet-cards { display: flex; flex-direction: column; gap: 6px; }
.sheet-card { appearance: none; display: block; width: 100%; text-align: left; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 8px 10px; color: var(--text); font: inherit; cursor: pointer; }
.sheet-card:hover { background: var(--panel-2); }
.sheet-card:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.sheet-card-title { display: block; font-size: 12.5px; font-weight: 600; line-height: 1.35; }
.sheet-card-meta { display: block; margin-top: 2px; font-size: 11.5px; color: var(--faint); }
.sheet-note-row { display: flex; gap: 10px; font-size: 12px; line-height: 1.4; padding: 3px 0; color: var(--muted); }
.sheet-note-row b { flex: 0 0 auto; color: var(--faint); font-weight: 600; font-variant-numeric: tabular-nums; }
.sheet-note-row span { min-width: 0; overflow-wrap: anywhere; }
.hero { margin: 0 0 14px; }
.hero-line { margin: 0; font-size: 19px; font-weight: 650; letter-spacing: -0.015em; line-height: 1.3; }
.hero-line strong { color: var(--blue-soft); font-weight: 700; }
.hero-sub { margin: 3px 0 0; color: var(--muted); font-size: 12.5px; }
.now-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: stretch; }
.panel {
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.025));
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 12px 14px;
  min-width: 0;
}
.panel-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.panel-title { margin: 0; font-size: 13px; font-weight: 700; letter-spacing: 0.02em; text-transform: uppercase; color: var(--muted); }
.panel-note { margin-left: auto; font-size: 11.5px; color: var(--faint); }
.agent-list { display: flex; flex-direction: column; gap: 6px; }
.agent {
  position: relative;
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr) auto;
  gap: 4px 10px;
  align-items: center;
  padding: 8px 10px 8px 12px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.06);
  overflow: hidden;
  transition: border-color 0.2s ease, background 0.2s ease, box-shadow 0.2s ease;
}
.agent:before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--agent-color, var(--gray));
  opacity: 0.85;
}
.agent.flash { border-color: var(--agent-color, var(--blue)); box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.05); background: rgba(255, 255, 255, 0.06); }
.agent-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--agent-color, var(--gray));
  box-shadow: 0 0 10px var(--agent-color, transparent);
}
.agent-dot.working { animation: agentPulse 1.8s ease-in-out infinite; }
@keyframes agentPulse {
  0%, 100% { box-shadow: 0 0 0 0 var(--agent-color, rgba(91, 157, 255, 0.5)); }
  50% { box-shadow: 0 0 0 5px transparent; }
}
.agent-main { min-width: 0; }
  .agent-name { font-size: 13.5px; font-weight: 700; letter-spacing: -0.01em; display: flex; align-items: baseline; gap: 6px; flex-wrap: nowrap; min-width: 0; }
  .agent-name > span:first-child { flex: 0 0 auto; }
  .agent-role { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.agent-role { font-size: 11.5px; color: var(--muted); font-weight: 500; }
.agent-status { font-size: 12px; color: var(--muted); white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.agent-status.working { color: var(--blue-soft); }
.agent-status.paused { color: var(--amber); }
.agent-status.idle { color: var(--teal); }
.agent-status.finished { color: var(--faint); }
.agent-status strong { color: var(--text); font-weight: 600; }
.agent-status .since { color: var(--muted); font-weight: 500; }
.agent-note { font-size: 11px; color: var(--faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-counts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 1px 6px; align-items: center; font-size: 11px; color: var(--faint); white-space: nowrap; font-variant-numeric: tabular-nums; }
.agent-counts b { color: var(--text); font-weight: 700; }
.agent-counts .c-done b { color: var(--green); }
.agent-counts .c-ready b { color: var(--teal); }
.finished-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.finished-num { font-size: 30px; font-weight: 800; letter-spacing: -0.03em; line-height: 1; color: var(--green); font-variant-numeric: tabular-nums; }
.finished-label { font-size: 13px; font-weight: 650; color: var(--text); }
.windows { margin-left: auto; display: inline-flex; gap: 2px; background: var(--panel); border: 1px solid var(--border); border-radius: 999px; padding: 2px; }
.win-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  font-weight: 700;
  padding: 4px 8px;
  min-height: 26px;
  border-radius: 999px;
  cursor: pointer;
}
.win-btn[aria-pressed="true"] { background: rgba(52, 211, 153, 0.16); color: var(--green); }
.win-btn:focus-visible { outline: 2px solid var(--green); outline-offset: 1px; }
.finished-list { display: flex; flex-direction: column; gap: 2px; flex: 1 1 0; min-height: 160px; overflow-y: auto; padding-right: 2px; }
.finished-list.expanded { flex: none; min-height: 0; }
.now-grid:has(.finished-list.expanded) { align-items: start; }
.finished-row {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
  padding: 5px 6px;
  border-radius: 8px;
  font-size: 12.5px;
  line-height: 1.35;
}
.finished-row.fresh { background: rgba(52, 211, 153, 0.10); animation: freshGlow 2.4s ease-out 1; }
@keyframes freshGlow {
  0% { background: rgba(52, 211, 153, 0.28); }
  100% { background: rgba(52, 211, 153, 0.10); }
}
.finished-row .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--agent-color, var(--gray)); margin-top: 5px; }
.finished-title { min-width: 0; color: var(--text); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.finished-meta { font-size: 11.5px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; padding-top: 1px; }
.finished-meta .who { color: var(--agent-color, var(--muted)); font-weight: 600; }
.finished-more { margin-top: 6px; }
.link-btn {
  appearance: none;
  border: 1px solid var(--border);
  background: var(--panel-2);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 600;
  padding: 5px 11px;
  min-height: 30px;
  border-radius: 999px;
  cursor: pointer;
}
.link-btn:hover { border-color: rgba(255, 255, 255, 0.25); background: rgba(255, 255, 255, 0.11); }
.link-btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.ticker {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 12px;
  border-radius: 12px;
  background: var(--panel);
  border: 1px solid var(--border);
  font-size: 12.5px;
  color: var(--muted);
  min-height: 40px;
}
.ticker-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--blue); flex: 0 0 7px; animation: pulse 2s ease-in-out infinite; }
.ticker-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ticker-text b { color: var(--text); font-weight: 600; }
.list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.card {
  position: relative;
  display: block;
  width: 100%;
  text-align: left;
  appearance: none;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.025));
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 12px 9px 15px;
  color: var(--text);
  cursor: pointer;
  overflow: hidden;
  transition: transform 0.15s ease, border-color 0.15s ease, background 0.15s ease;
}
.card:before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: #64748b; }
.card:hover { transform: translateY(-1px); background: linear-gradient(180deg, rgba(255, 255, 255, 0.075), rgba(255, 255, 255, 0.04)); }
.card:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.card.done { border-color: rgba(52, 211, 153, 0.18); }
.card.done:before { background: var(--green); }
.card.progress { border-color: rgba(91, 157, 255, 0.32); box-shadow: 0 10px 30px rgba(91, 157, 255, 0.07); }
.card.progress:before { background: var(--blue); }
.card.parked { border-color: rgba(251, 191, 36, 0.26); }
.card.parked:before { background: var(--amber); }
.card.ready { border-color: rgba(45, 212, 191, 0.2); }
.card.ready:before { background: var(--teal); }
.card.blocked { border-color: rgba(255, 255, 255, 0.07); background: linear-gradient(180deg, rgba(255, 255, 255, 0.03), rgba(255, 255, 255, 0.018)); }
.card.blocked .card-title { color: #c9d4e8; }
.card.blocked .card-summary { color: #8a98b2; }
.card.blocked:before { background: #64748b; }
.card-title {
  margin: 0 0 2px;
  font-size: 13.5px;
  line-height: 1.3;
  font-weight: 650;
  letter-spacing: -0.01em;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-summary { margin: 0; font-size: 12px; line-height: 1.4; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-foot { margin-top: 7px; padding-top: 6px; border-top: 1px solid rgba(255, 255, 255, 0.06); display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--faint); min-width: 0; }
.card-foot .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--agent-color, var(--gray)); flex: 0 0 7px; }
.card-foot .who { color: var(--agent-color, var(--muted)); font-weight: 600; white-space: nowrap; }
.card-foot .state { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card.progress .card-foot .state { color: var(--blue-soft); }
.card.parked .card-foot .state { color: var(--amber); }
.card.done .card-foot .state { color: #7dd3ae; }
.empty {
  padding: 22px 16px;
  border-radius: 14px;
  border: 1px dashed rgba(255, 255, 255, 0.14);
  color: var(--muted);
  font-size: 13px;
  text-align: center;
  background: rgba(255, 255, 255, 0.02);
}
.foot { margin: 22px 0 0; text-align: center; color: var(--faint); font-size: 11.5px; }
.sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: rgba(3, 6, 12, 0.62);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 16px;
}
.sheet-backdrop[hidden] { display: none; }
.sheet {
  width: min(560px, 100%);
  max-height: 80vh;
  overflow-y: auto;
  background: #0d1424;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 18px;
  padding: 16px 18px 18px;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
}
.sheet-top { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.sheet-badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; background: var(--gray-bg); color: #cbd5e1; }
.sheet-badge.done { background: var(--green-bg); color: var(--green); }
.sheet-badge.progress { background: var(--blue-bg); color: var(--blue-soft); }
.sheet-badge.parked { background: var(--amber-bg); color: var(--amber); }
.sheet-badge.ready { background: var(--teal-bg); color: var(--teal); }
.sheet-close {
  margin-left: auto;
  appearance: none;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--panel-2);
  color: var(--text);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.sheet-close:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.sheet-title { margin: 0 0 6px; font-size: 18px; font-weight: 700; letter-spacing: -0.015em; line-height: 1.3; }
.sheet-summary { margin: 0 0 12px; font-size: 13.5px; color: var(--muted); line-height: 1.55; }
.sheet-meta { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 12px; font-size: 12.5px; border-top: 1px solid rgba(255, 255, 255, 0.08); padding-top: 10px; }
.sheet-meta dt { color: var(--faint); }
.sheet-meta dd { margin: 0; color: var(--text); min-width: 0; overflow-wrap: anywhere; }
.sheet-meta .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--agent-color, var(--gray)); margin-right: 6px; }
@media (max-width: 1000px) {
  .now-grid { grid-template-columns: 1fr; }
  .finished-list { flex: none; min-height: 0; max-height: 200px; }
}
    @media (max-width: 640px) {
  .ready-list { grid-template-columns: 1fr; }
  .topbar-inner { padding: 9px 14px; }
  .tabs { padding: 0 14px 9px; }
  .shell { padding: 12px 14px 32px; }
  .hero-line { font-size: 16.5px; }
  .list { grid-template-columns: 1fr; }
  .finished-list { max-height: 168px; }
  .agent { padding: 8px 9px 8px 11px; }
  .agent-status { display: block; -webkit-line-clamp: none; overflow: visible; }
  .agent-note { white-space: nowrap; }
  .ticker-text { white-space: normal; }
  .agent-counts { max-width: 92px; }
  .finished-row { grid-template-columns: 8px minmax(0, 1fr); row-gap: 2px; }
  .finished-meta { grid-column: 2; white-space: normal; }
  .sheet-backdrop { padding: 0; align-items: flex-end; }
  .sheet { border-radius: 18px 18px 0 0; max-height: 86vh; }
  .tab { min-height: 40px; }
  .lang-btn { min-height: 36px; }
  .link-btn { min-height: 36px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *:before, *:after { animation: none !important; transition: none !important; }
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand">
      <div class="mark" aria-hidden="true">TB</div>
      <div class="brand-text">
        <h1>Tycoon 3D</h1>
        <p class="brand-sub" id="brand-sub">Live board</p>
      </div>
    </div>
    <div class="top-right">
      <div class="lang" role="group" aria-label="Language">
        <button type="button" class="lang-btn" id="lang-en" data-lang="en" aria-pressed="true">EN</button>
        <button type="button" class="lang-btn" id="lang-de" data-lang="de" aria-pressed="false">DE</button>
      </div>
      <div class="live-pill" id="live-pill">
        <span class="live-dot" id="live-dot" aria-hidden="true"></span>
        <span id="live-text" role="status" aria-live="polite">Connecting…</span>
        <span class="sep" aria-hidden="true">·</span>
        <span id="updated-at">loading board</span>
      </div>
    </div>
  </div>
  <nav id="tabs" class="tabs" aria-label="Board views"></nav>
</header>
<main class="shell">
  <div id="offline" class="offline" hidden>Connection lost. Retrying automatically…</div>
  <div id="hero" class="hero"></div>
  <div id="board"></div>
  <p class="foot" id="foot"></p>
</main>
<div class="sheet-backdrop" id="sheet-backdrop" hidden>
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" id="sheet"></div>
</div>
<script>
(function () {
  var data = null;
  var lastKey = null;
  var activeTab = 'now';
  var flashTimer = null;
  var lang = 'en';
  var winHours = 2;
  var showAllFinished = false;
  var openCardId = null;
  var openAgentId = null;
  var agentFilter = 'all';
  var prevStatus = {};
  var prevFinished = {};
  var freshIds = {};
  var freshTimer = null;
  var flashAgents = {};
  var flashAgentTimer = null;
  var lastRenderedLang = null;

  var tabsEl = document.getElementById('tabs');
  var boardEl = document.getElementById('board');
  var heroEl = document.getElementById('hero');
  var footEl = document.getElementById('foot');
  var livePill = document.getElementById('live-pill');
  var liveDot = document.getElementById('live-dot');
  var liveText = document.getElementById('live-text');
  var updatedEl = document.getElementById('updated-at');
  var offlineEl = document.getElementById('offline');
  var brandSub = document.getElementById('brand-sub');
  var langEn = document.getElementById('lang-en');
  var langDe = document.getElementById('lang-de');
  var sheetBackdrop = document.getElementById('sheet-backdrop');
  var sheetEl = document.getElementById('sheet');

  var AGENT_COLORS = {
    advisor: '#fb7185',
    'worker-systems': '#fb923c',
    'worker-audio': '#facc15',
    'worker-industry': '#a3e635',
    'worker-graphics': '#a78bfa',
    'worker-fleet': '#38bdf8'
  };
  var AGENT_ORDER = ['advisor', 'worker-systems', 'worker-audio', 'worker-industry', 'worker-graphics', 'worker-fleet'];

  var I18N = {
    en: {
      brandSub: 'Live board',
      connecting: 'Connecting…',
      loading: 'loading board',
      live: 'Live',
      offline: 'Offline',
      offlineBanner: 'Connection lost. Retrying automatically…',
      foot: 'Updates automatically every 5 seconds.',
      footLang: 'Task text stays in English.',
      hero: function (n, w, d, t) {
        return 'A team of ' + n + ' AI agents is building a 3D transport game. ' + w + ' ' + (w === 1 ? 'is' : 'are') + ' working now.';
      },
      heroDone: function (d, t) { return d + ' of ' + t + ' tasks done.'; },
      heroTaskmaster: 'Taskmaster is on a special job.',
      allHandsTitle: 'All-hands mode is ON',
      allHandsText: 'Any worker can claim any ready card.',
      allHandsNote: function (note) { return 'Note: ' + note; },
      stalledTitle: 'Stall alert',
      stalledLine: function (who, task, age) { return who + ' on "' + task + '" — last step ' + age; },
      feedTitle: 'Recent activity',
      feedNote: 'Claims, finishes and pauses',
      feedEmpty: 'No activity yet.',
      feedClaimed: 'started',
      feedFinished: 'finished',
      feedPaused: 'paused',
      requestsTitle: 'Card requests for review',
      requestsNote: function (n) { return n + ' waiting for the user'; },
      onCard: 'Card:',
      pausedReason: function (note) { return 'waiting: ' + note; },
      pausedShort: function (note) { return 'Paused: ' + note; },
      sheetNote: 'Note',
      doingNow: 'Doing now:',
      cardLinksMore: function (n) { return '+' + n + ' more'; },
      readyNow: 'Ready now',
      readyNowNote: 'Card names at a glance. Click one for details.',
      allAgents: 'All agents',
      workingCards: 'Working on',
      pausedCards: 'Paused cards',
      lastNotes: 'Last notes',
      noNotes: 'No notes yet.',
      doneRecently: 'Done recently',
      noDone: 'Nothing finished yet.',
      progressLabel: 'Category progress',
      waitsFor: 'Waits for',
      openAgentHint: 'Click an agent for details',
      agentBadges: { working: 'Working', paused: 'Paused', idle: 'Idle', finished: 'Finished for now' },
      tabs: { now: 'Now', progress: 'In progress', ready: 'Ready to start', done: 'Completed', blocked: 'Not started' },
      agents: 'Agents',
      agentsNote: 'What each agent is doing now',
      finished: 'Finished in the last ' + '{h}',
      finishedH: function (h) { return h === 1 ? 'hour' : h + ' hours'; },
      finishedNone: 'Nothing finished in the last ' + '{h}.',
      finishedNoneH: function (h) { return h === 1 ? 'hour' : h + ' hours'; },
      showAll: 'Show all',
      showLess: 'Show less',
      windows: { 1: '1h', 2: '2h', 24: '24h' },
      roles: {
        advisor: 'Board, docs and tools',
        'worker-systems': 'Game logic, world and roads',
        'worker-audio': 'Music and sound',
        'worker-industry': 'Cargo, towns and rivals',
        'worker-graphics': '3D visuals and interface',
        'worker-fleet': 'Trucks, trains, planes, boats and money'
      },
      names: {
        advisor: 'Taskmaster',
        'worker-systems': 'Systems',
        'worker-audio': 'Sound',
        'worker-industry': 'Industry',
        'worker-graphics': 'Graphics',
        'worker-fleet': 'Vehicles'
      },
      workingOn: 'Working on:',
      specialTask: 'Special task:',
      nowLabel: 'Now:',
      idle: 'Idle',
      idleReady: function (n) { return 'Idle · ' + n + ' ready to pick up'; },
      pausedOn: 'Paused on',
      pausedWait: 'waiting for another task',
      finishedForNow: 'Finished for now',
      readyWord: 'ready',
      catOf: function (total) { return 'of ' + total + ' done'; },
      catTitle: function (name, done, total, pct) { return name + ': ' + done + ' of ' + total + ' tasks done (' + pct + '%)'; },
      noNote: 'No active instruction',
      noTasks: 'No open tasks',
      created: 'New task:',
      startedAgo: function (t) { return 'Started ' + t; },
      doneAt: function (t) { return 'Done ' + t; },
      pausedState: 'Paused, waiting for another task',
      readyState: 'Ready to start',
      notStarted: 'Not started',
      by: 'by',
      ago: function (t) { return t + ' ago'; },
      justNow: 'just now',
      min: function (n) { return n + ' min'; },
      hour: function (n) { return n + ' h'; },
      day: function (n) { return n + ' d'; },
      today: 'Today',
      emptyProgress: 'All quiet right now. The agents are between tasks.',
      emptyReady: 'No tasks are ready to start right now.',
      emptyDone: 'No tasks are completed yet.',
      emptyBlocked: 'No tasks are waiting to start.',
      tickerClaimed: function (who, title, when) { return who + ' started "' + title + '" ' + when; },
      tickerFinished: function (who, title, when) { return who + ' finished "' + title + '" ' + when; },
      tickerPaused: function (who, title, when) { return who + ' paused "' + title + '" ' + when; },
      tickerIdle: 'All quiet right now. The agents are between tasks.',
      sheetStatus: 'Status',
      sheetAgent: 'Agent',
      sheetTime: 'Time',
      sheetId: 'Task ID',
      sheetClose: 'Close',
      statusLabels: { progress: 'In progress', parked: 'Paused', ready: 'Ready to start', done: 'Completed', blocked: 'Not started' }
    },
    de: {
      brandSub: 'Live-Board',
      connecting: 'Verbinde…',
      loading: 'Board wird geladen',
      live: 'Live',
      offline: 'Offline',
      offlineBanner: 'Verbindung verloren. Neuer Versuch läuft automatisch…',
      foot: 'Aktualisiert sich automatisch alle 5 Sekunden.',
      footLang: 'Aufgabentexte bleiben auf Englisch.',
      hero: function (n, w, d, t) {
        return 'Ein Team aus ' + n + ' KI-Agenten baut ein 3D-Transportspiel. ' + w + ' ' + (w === 1 ? 'arbeitet' : 'arbeiten') + ' gerade.';
      },
      heroDone: function (d, t) { return d + ' von ' + t + ' Aufgaben erledigt.'; },
      heroTaskmaster: 'Der Taskmaster hat einen Sonderauftrag.',
      allHandsTitle: 'All-Hands-Modus ist AN',
      allHandsText: 'Jeder Worker kann jede bereite Aufgabe übernehmen.',
      allHandsNote: function (note) { return 'Hinweis: ' + note; },
      stalledTitle: 'Stockungs-Warnung',
      stalledLine: function (who, task, age) { return who + ' bei „' + task + '“ — letzter Schritt ' + age; },
      feedTitle: 'Letzte Aktivität',
      feedNote: 'Übernahmen, Abschlüsse und Pausen',
      feedEmpty: 'Noch keine Aktivität.',
      feedClaimed: 'gestartet',
      feedFinished: 'erledigt',
      feedPaused: 'pausiert',
      requestsTitle: 'Kartenwünsche zur Prüfung',
      requestsNote: function (n) { return n + ' warten auf den Nutzer'; },
      onCard: 'Karte:',
      pausedReason: function (note) { return 'wartet: ' + note; },
      pausedShort: function (note) { return 'Pausiert: ' + note; },
      sheetNote: 'Notiz',
      doingNow: 'Macht gerade:',
      cardLinksMore: function (n) { return '+' + n + ' mehr'; },
      readyNow: 'Jetzt bereit',
      readyNowNote: 'Kartennamen auf einen Blick. Klicke für Details.',
      allAgents: 'Alle Agenten',
      workingCards: 'Arbeitet an',
      pausedCards: 'Pausierte Karten',
      lastNotes: 'Letzte Notizen',
      noNotes: 'Noch keine Notizen.',
      doneRecently: 'Kürzlich erledigt',
      noDone: 'Noch nichts erledigt.',
      progressLabel: 'Fortschritt der Kategorie',
      waitsFor: 'Wartet auf',
      openAgentHint: 'Klicke einen Agenten für Details',
      agentBadges: { working: 'Arbeitet', paused: 'Pausiert', idle: 'Leerlauf', finished: 'Vorerst fertig' },
      tabs: { now: 'Jetzt', progress: 'In Arbeit', ready: 'Bereit', done: 'Erledigt', blocked: 'Nicht gestartet' },
      agents: 'Agenten',
      agentsNote: 'Was jeder Agent gerade macht',
      finished: 'Erledigt in den letzten ' + '{h}',
      finishedH: function (h) { return h === 1 ? 'Stunde' : h + ' Stunden'; },
      finishedNone: 'In den letzten ' + '{h} nichts erledigt.',
      finishedNoneH: function (h) { return h === 1 ? 'Stunde' : h + ' Stunden'; },
      showAll: 'Alle anzeigen',
      showLess: 'Weniger anzeigen',
      windows: { 1: '1 Std', 2: '2 Std', 24: '24 Std' },
      roles: {
        advisor: 'Board, Doku und Werkzeuge',
        'worker-systems': 'Spiellogik, Welt und Straßen',
        'worker-audio': 'Musik und Sound',
        'worker-industry': 'Fracht, Städte und Rivalen',
        'worker-graphics': '3D-Optik und Oberfläche',
        'worker-fleet': 'LKW, Züge, Flugzeuge, Schiffe und Geld'
      },
      names: {
        advisor: 'Taskmaster',
        'worker-systems': 'Systems',
        'worker-audio': 'Sound',
        'worker-industry': 'Industry',
        'worker-graphics': 'Graphics',
        'worker-fleet': 'Vehicles'
      },
      workingOn: 'Arbeitet an:',
      specialTask: 'Sonderaufgabe:',
      nowLabel: 'Jetzt:',
      idle: 'Leerlauf',
      idleReady: function (n) { return 'Leerlauf · ' + n + ' bereit'; },
      pausedOn: 'Pausiert bei',
      pausedWait: 'wartet auf eine andere Aufgabe',
      finishedForNow: 'Vorerst fertig',
      readyWord: 'bereit',
      catOf: function (total) { return 'von ' + total + ' erledigt'; },
      catTitle: function (name, done, total, pct) { return name + ': ' + done + ' von ' + total + ' Aufgaben erledigt (' + pct + ' %)'; },
      noNote: 'Kein aktiver Auftrag',
      noTasks: 'Keine offenen Aufgaben',
      created: 'Neue Aufgabe:',
      startedAgo: function (t) { return 'Gestartet ' + t; },
      doneAt: function (t) { return 'Erledigt ' + t; },
      pausedState: 'Pausiert, wartet auf eine andere Aufgabe',
      readyState: 'Bereit zum Start',
      notStarted: 'Nicht gestartet',
      by: 'von',
      ago: function (t) { return 'vor ' + t; },
      justNow: 'gerade eben',
      min: function (n) { return n + ' Min.'; },
      hour: function (n) { return n + ' Std.'; },
      day: function (n) { return n + ' T.'; },
      today: 'Heute',
      emptyProgress: 'Gerade ist es ruhig. Die Agenten sind zwischen Aufgaben.',
      emptyReady: 'Gerade sind keine Aufgaben bereit.',
      emptyDone: 'Noch keine Aufgaben erledigt.',
      emptyBlocked: 'Keine Aufgaben warten auf den Start.',
      tickerClaimed: function (who, title, when) { return who + ' hat „' + title + '“ gestartet ' + when; },
      tickerFinished: function (who, title, when) { return who + ' hat „' + title + '“ erledigt ' + when; },
      tickerPaused: function (who, title, when) { return who + ' hat „' + title + '“ pausiert ' + when; },
      tickerIdle: 'Gerade ist es ruhig. Die Agenten sind zwischen Aufgaben.',
      sheetStatus: 'Status',
      sheetAgent: 'Agent',
      sheetTime: 'Zeit',
      sheetId: 'Aufgaben-ID',
      sheetClose: 'Schließen',
      statusLabels: { progress: 'In Arbeit', parked: 'Pausiert', ready: 'Bereit zum Start', done: 'Erledigt', blocked: 'Nicht gestartet' }
    }
  };

  function t(key) { return I18N[lang][key]; }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function parseDate(value) {
    if (!value) return null;
    var d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }

  function fmtClock(value) {
    var d = parseDate(value) || new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function fmtWhen(value) {
    var d = parseDate(value);
    if (!d) return '';
    var now = new Date();
    var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    var time = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    if (sameDay) return lang === 'de' ? t('today') + ' ' + time : time;
    var months = lang === 'de'
      ? ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.']
      : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return months[d.getMonth()] + ' ' + d.getDate() + ', ' + time;
  }

  function fmtAgo(value) {
    var d = parseDate(value);
    if (!d) return '';
    var sec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (sec < 45) return t('justNow');
    var min = Math.max(1, Math.round(sec / 60));
    if (min < 60) return t('ago')(t('min')(min));
    var hours = Math.round(min / 60);
    if (hours < 24) return t('ago')(t('hour')(hours));
    return t('ago')(t('day')(Math.round(hours / 24)));
  }

  function agentName(id) {
    var names = t('names');
    return names[id] || id || '';
  }

  function agentRole(id) {
    var roles = t('roles');
    return roles[id] || '';
  }

  function agentColor(id) {
    return AGENT_COLORS[id] || '#94a3b8';
  }

  function normText(value) {
    var text = String(value || '').toLowerCase();
    var out = '';
    var prevSpace = false;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code <= 32) {
        if (!prevSpace && out.length) out += ' ';
        prevSpace = true;
      } else {
        out += text.charAt(i);
        prevSpace = false;
      }
    }
    out = out.trim();
    while (out.length && '.!?:;'.indexOf(out.charAt(out.length - 1)) !== -1) out = out.slice(0, -1);
    return out.trim();
  }

  function statusInfo(card) {
    if (card.status === 'accepted') return { cls: 'done', label: t('statusLabels').done };
    if (card.status === 'ready') return { cls: 'ready', label: t('statusLabels').ready };
    if (card.status === 'claimed') {
      return card.parked ? { cls: 'parked', label: t('statusLabels').parked } : { cls: 'progress', label: t('statusLabels').progress };
    }
    return { cls: 'blocked', label: t('statusLabels').blocked };
  }

  function getBuckets() {
    var cards = data ? data.cards : [];
    var progress = cards.filter(function (card) { return card.status === 'claimed' && !card.parked; });
    var parked = cards.filter(function (card) { return card.status === 'claimed' && card.parked; });
    var ready = cards.filter(function (card) { return card.status === 'ready'; });
    var done = cards.filter(function (card) { return card.status === 'accepted'; });
    done.sort(function (a, b) {
      var ta = parseDate(a.acceptedAt);
      var tb = parseDate(b.acceptedAt);
      return (tb ? tb.getTime() : 0) - (ta ? ta.getTime() : 0);
    });
    var blocked = cards.filter(function (card) { return card.status === 'blocked'; });
    return { progress: progress, parked: parked, ready: ready, done: done, blocked: blocked };
  }

  // Short first line of a Taskmaster note for the tiny row under the Taskmaster.
  function shortNote(text) {
    var first = String(text || '').split(String.fromCharCode(10))[0].trim();
    var cut = first.indexOf('. ');
    if (cut > 12 && cut < 90) first = first.slice(0, cut);
    if (first.length > 96) first = first.slice(0, 95).trim() + '…';
    return first;
  }

  function agentRows() {
    var list = (data && data.agents) ? data.agents.slice() : [];
    list.sort(function (a, b) {
      var ia = AGENT_ORDER.indexOf(a.id);
      var ib = AGENT_ORDER.indexOf(b.id);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return list;
  }

  function workingCount() {
    var n = 0;
    agentRows().forEach(function (agent) { if (agent.status === 'working') n++; });
    return n;
  }

  function renderHero() {
    heroEl.textContent = '';
    if (!data) return;
    var total = data.counts.total || 0;
    var done = data.counts.accepted || 0;
    var agents = agentRows().length || 6;
    var working = workingCount();
    var line = el('p', 'hero-line');
    line.appendChild(document.createTextNode(t('hero')(agents, working, done, total) + ' '));
    var tm = data.taskmaster;
    if (tm && tm.now) {
      line.appendChild(document.createTextNode(t('heroTaskmaster')));
    }
    heroEl.appendChild(line);
    heroEl.appendChild(el('p', 'hero-sub', t('heroDone')(done, total)));
  }

  function renderTabs() {
    tabsEl.textContent = '';
    if (!data) return;
    var counts = data.counts;
    var tabs = [
      { id: 'now', label: t('tabs').now, num: '' },
      { id: 'progress', label: t('tabs').progress, num: String(counts.claimed + counts.parked) },
      { id: 'ready', label: t('tabs').ready, num: String(counts.ready) },
      { id: 'done', label: t('tabs').done, num: String(counts.accepted) },
      { id: 'blocked', label: t('tabs').blocked, num: String(counts.blocked) }
    ];
    tabs.forEach(function (tab) {
      var btn = el('button', 'tab' + (activeTab === tab.id ? ' active' : ''));
      btn.type = 'button';
      btn.setAttribute('data-tab', tab.id);
      btn.setAttribute('aria-pressed', activeTab === tab.id ? 'true' : 'false');
      if (tab.id !== 'now') btn.appendChild(el('span', 'tab-dot'));
      btn.appendChild(el('span', '', tab.label));
      if (tab.num !== '') btn.appendChild(el('span', 'tab-num', tab.num));
      btn.addEventListener('click', function () { setTab(tab.id); });
      tabsEl.appendChild(btn);
    });
  }

  function findCardById(cardId) {
    if (!data || !data.cards) return null;
    for (var i = 0; i < data.cards.length; i++) {
      if (data.cards[i].id === cardId) return data.cards[i];
    }
    return null;
  }

  function cardLinkEl(card) {
    var btn = el('button', 'agent-card-link', card.title || card.id);
    btn.type = 'button';
    btn.title = card.id + ' · ' + (card.title || '');
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      openSheet(card.id);
    });
    return btn;
  }

  function agentRowEl(agent) {
    var row = el('div', 'agent' + (flashAgents[agent.id] ? ' flash' : '') + (agent.stalled ? ' stalled' : ''));
    row.style.setProperty('--agent-color', agentColor(agent.id));
    row.setAttribute('role', 'button');
    row.setAttribute('tabindex', '0');
    row.title = t('openAgentHint');
    row.addEventListener('click', function () { openAgent(agent.id); });
    row.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openAgent(agent.id); }
    });
    var dot = el('span', 'agent-dot' + (agent.status === 'working' ? ' working' : ''));
    row.appendChild(dot);

    var main = el('div', 'agent-main');
    var nameLine = el('div', 'agent-name');
    nameLine.appendChild(el('span', '', agentName(agent.id)));
    nameLine.appendChild(el('span', 'agent-role', agentRole(agent.id)));
    main.appendChild(nameLine);

    var statusLine = el('div', 'agent-status ' + agent.status);
    if (agent.status === 'working') {
      var workLabel = agent.special
        ? t('doingNow')
        : (agent.id === 'advisor' ? t('nowLabel') : t('workingOn'));
      statusLine.appendChild(el('span', '', workLabel + ' '));
      var doing = agent.doing || '';
      if (doing) statusLine.appendChild(el('strong', '', doing));
      var started = agent.startedAt || agent.since;
      if (started) statusLine.appendChild(el('span', 'since', ' · ' + t('startedAgo')(fmtAgo(started))));
    } else if (agent.status === 'paused') {
      statusLine.appendChild(el('span', '', t('pausedOn') + ' '));
      statusLine.appendChild(el('strong', '', agent.doing || ''));
      var pausedNote = agent.paused && agent.paused[0] ? agent.paused[0].note : null;
      statusLine.appendChild(el('span', '', ' · ' + (pausedNote ? t('pausedReason')(shortNote(pausedNote)) : t('pausedWait'))));
    } else if (agent.status === 'idle') {
      statusLine.textContent = agent.readyCount > 0 ? t('idleReady')(agent.readyCount) : t('idle');
    } else {
      statusLine.textContent = t('finishedForNow');
    }
    main.appendChild(statusLine);
    statusLine.title = statusLine.textContent;

    if (agent.id === 'advisor') {
      var noteText = agent.note ? shortNote(agent.note) : t('noNote');
      main.appendChild(el('div', 'agent-note', noteText));
    }
    if (agent.status === 'working' && agent.working.length && (agent.special || agent.working.length > 1)) {
      var links = el('div', 'agent-card-links');
      agent.working.slice(0, 2).forEach(function (card, index) {
        if (index > 0) links.appendChild(el('span', 'agent-more', '·'));
        links.appendChild(cardLinkEl(card));
      });
      if (agent.working.length > 2) {
        links.appendChild(el('span', 'agent-more', t('cardLinksMore')(agent.working.length - 2)));
      }
      main.appendChild(links);
    }
    row.appendChild(main);

    var counts = el('div', 'agent-counts');
    if (agent.categoryTotal > 0) {
      var pct = Math.round((agent.categoryDone / agent.categoryTotal) * 100);
      var cDone = el('span', 'c-done');
      cDone.appendChild(el('b', '', String(agent.categoryDone)));
      cDone.appendChild(document.createTextNode(' ' + t('catOf')(agent.categoryTotal)));
      cDone.title = t('catTitle')(agentName(agent.id), agent.categoryDone, agent.categoryTotal, pct);
      counts.appendChild(cDone);
    }
    if (agent.readyCount > 0) {
      var cReady = el('span', 'c-ready');
      cReady.appendChild(el('b', '', String(agent.readyCount)));
      cReady.appendChild(document.createTextNode(' ' + t('readyWord')));
      counts.appendChild(cReady);
    }
    row.appendChild(counts);
    return row;
  }

  function finishedListEl() {
    var panel = el('section', 'panel');
    var buckets = getBuckets();
    var cutoff = Date.now() - winHours * 3600 * 1000;
    var recent = buckets.done.filter(function (card) {
      var d = parseDate(card.acceptedAt);
      return d && d.getTime() >= cutoff;
    });
    var head = el('div', 'finished-head');
    head.appendChild(el('span', 'finished-num', String(recent.length)));
    var label = t('finished').replace('{h}', t('finishedH')(winHours));
    head.appendChild(el('span', 'finished-label', label));
    var wins = el('div', 'windows');
    [1, 2, 24].forEach(function (h) {
      var b = el('button', 'win-btn', t('windows')[h]);
      b.type = 'button';
      b.setAttribute('aria-pressed', winHours === h ? 'true' : 'false');
      b.addEventListener('click', function () {
        winHours = h;
        showAllFinished = false;
        savePrefs();
        renderBoard();
      });
      wins.appendChild(b);
    });
    head.appendChild(wins);
    panel.appendChild(head);

    if (!recent.length) {
      panel.appendChild(el('div', 'empty', t('finishedNone').replace('{h}', t('finishedNoneH')(winHours))));
      return panel;
    }
    var list = el('div', 'finished-list' + (showAllFinished ? ' expanded' : ''));
    var shown = showAllFinished ? recent : recent.slice(0, 40);
    shown.forEach(function (card) {
      var row = el('div', 'finished-row clickable' + (freshIds[card.id] ? ' fresh' : ''));
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.title = t('openAgentHint');
      row.addEventListener('click', function () { openSheet(card.id); });
      row.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openSheet(card.id); }
      });
      var owner = card.claimAgent || card.acceptedBy || '';
      var dot = el('span', 'dot');
      dot.style.setProperty('--agent-color', agentColor(owner));
      row.appendChild(dot);
      var finTitle = el('span', 'finished-title', card.title || '');
      finTitle.title = card.title || '';
      row.appendChild(finTitle);
      var meta = el('span', 'finished-meta');
      var who = owner ? agentName(owner) : '';
      if (who) {
        var whoEl = el('span', 'who', who);
        whoEl.style.setProperty('--agent-color', agentColor(owner));
        meta.appendChild(whoEl);
        meta.appendChild(document.createTextNode(' · '));
      }
      meta.appendChild(document.createTextNode(fmtWhen(card.acceptedAt) + ' · ' + fmtAgo(card.acceptedAt)));
      row.appendChild(meta);
      list.appendChild(row);
    });
    panel.appendChild(list);
    if (recent.length > 6) {
      var more = el('div', 'finished-more');
      var btn = el('button', 'link-btn', showAllFinished ? t('showLess') : t('showAll') + ' (' + recent.length + ')');
      btn.type = 'button';
      btn.addEventListener('click', function () {
        showAllFinished = !showAllFinished;
        renderBoard();
      });
      more.appendChild(btn);
      panel.appendChild(more);
    }
    return panel;
  }

  function allHandsBanner() {
    var ah = data.allHands;
    var box = el('div', 'banner allhands');
    box.appendChild(el('b', '', t('allHandsTitle') + ': '));
    box.appendChild(document.createTextNode(t('allHandsText')));
    if (ah.since) box.appendChild(el('span', 'banner-sub', ' · ' + t('startedAgo')(fmtAgo(ah.since))));
    if (ah.note) box.appendChild(el('div', 'banner-sub', t('allHandsNote')(ah.note)));
    return box;
  }

  function stallBanner() {
    var box = el('div', 'banner stall');
    box.appendChild(el('b', '', t('stalledTitle') + ': '));
    data.stalled.forEach(function (item, index) {
      if (index > 0) box.appendChild(document.createTextNode(' · '));
      box.appendChild(document.createTextNode(t('stalledLine')(agentName(item.agent), item.doing || '', fmtAgo(item.since))));
    });
    return box;
  }

  function activityFeedEl() {
    var panel = el('section', 'panel now-extra');
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('feedTitle')));
    head.appendChild(el('span', 'panel-note', t('feedNote')));
    panel.appendChild(head);
    var events = (data && data.events) ? data.events : [];
    if (!events.length) {
      panel.appendChild(el('div', 'empty', t('feedEmpty')));
      return panel;
    }
    var list = el('div', 'feed');
    events.forEach(function (ev) {
      var eventCard = findCardById(ev.cardId);
      var row = el('div', 'feed-row' + (eventCard ? ' clickable' : ''));
      if (eventCard) {
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.title = t('openAgentHint');
        row.addEventListener('click', function () { openSheet(ev.cardId); });
        row.addEventListener('keydown', function (keyEv) {
          if (keyEv.key === 'Enter' || keyEv.key === ' ') { keyEv.preventDefault(); openSheet(ev.cardId); }
        });
      }
      var dot = el('span', 'dot');
      dot.style.setProperty('--agent-color', agentColor(ev.agent));
      row.appendChild(dot);
      var text = el('span', 'feed-text');
      text.appendChild(el('b', '', agentName(ev.agent)));
      var verb = ev.kind === 'finished' ? t('feedFinished') : ev.kind === 'paused' ? t('feedPaused') : t('feedClaimed');
      text.appendChild(document.createTextNode(' ' + verb + ' '));
      text.appendChild(el('strong', '', ev.title || ''));
      row.appendChild(text);
      row.appendChild(el('span', 'feed-meta', fmtWhen(ev.at) + ' · ' + fmtAgo(ev.at)));
      list.appendChild(row);
    });
    panel.appendChild(list);
    return panel;
  }

  function requestsPanel() {
    var panel = el('section', 'panel now-extra');
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('requestsTitle')));
    head.appendChild(el('span', 'panel-note', t('requestsNote')(data.requests.length)));
    panel.appendChild(head);
    var list = el('div', 'requests');
    data.requests.forEach(function (req) {
      var row = el('div', 'request-row');
      row.appendChild(el('span', 'request-title', req.title || ''));
      row.appendChild(el('span', 'request-meta', (req.boardLabel || req.board) + ' · ' + (req.type || '')));
      list.appendChild(row);
    });
    panel.appendChild(list);
    return panel;
  }

  function readyPanel() {
    var readyCards = getBuckets().ready;
    if (!readyCards.length) return null;
    var panel = el('section', 'panel now-extra');
    var head = el('div', 'panel-head');
    head.appendChild(el('h2', 'panel-title', t('readyNow')));
    head.appendChild(el('span', 'panel-note', t('readyNowNote')));
    panel.appendChild(head);
    var list = el('div', 'ready-list');
    readyCards.forEach(function (card) {
      var btn = el('button', 'ready-row');
      btn.type = 'button';
      btn.title = card.id + ' · ' + (card.summary || card.title || '');
      btn.appendChild(el('span', 'ready-row-title', card.title || card.id));
      btn.appendChild(el('span', 'ready-row-lane', card.laneLabel || card.lane || ''));
      btn.addEventListener('click', function () { openSheet(card.id); });
      list.appendChild(btn);
    });
    panel.appendChild(list);
    return panel;
  }

  function filterBar(cards, kind) {
    var key = kind === 'done' ? 'acceptedBy' : 'claimAgent';
    var counts = {};
    cards.forEach(function (card) {
      var owner = card[key];
      if (owner) counts[owner] = (counts[owner] || 0) + 1;
    });
    var bar = el('div', 'filters');
    var allBtn = el('button', 'filter-btn', t('allAgents'));
    allBtn.type = 'button';
    allBtn.setAttribute('aria-pressed', agentFilter === 'all' ? 'true' : 'false');
    allBtn.addEventListener('click', function () { agentFilter = 'all'; renderBoard(); });
    bar.appendChild(allBtn);
    AGENT_ORDER.forEach(function (id) {
      if (!counts[id]) return;
      var btn = el('button', 'filter-btn', agentName(id) + ' (' + counts[id] + ')');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', agentFilter === id ? 'true' : 'false');
      btn.addEventListener('click', function () { agentFilter = id; renderBoard(); });
      bar.appendChild(btn);
    });
    return bar;
  }

  function cardRowEl(card) {
    var info = statusInfo(card);
    var btn = el('button', 'card ' + info.cls);
    btn.type = 'button';
    var cardTitle = el('h3', 'card-title', card.title || '');
    cardTitle.title = card.title || '';
    btn.appendChild(cardTitle);
    var summary = card.summary || '';
    if (summary && normText(summary) !== normText(card.title || '')) {
      btn.appendChild(el('p', 'card-summary', summary));
    }
    var foot = el('div', 'card-foot');
    var owner = card.claimAgent || card.acceptedBy || '';
    var dot = el('span', 'dot');
    dot.style.setProperty('--agent-color', agentColor(owner));
    foot.appendChild(dot);
    if (owner) {
      var who = el('span', 'who', agentName(owner));
      who.style.setProperty('--agent-color', agentColor(owner));
      foot.appendChild(who);
    }
    var state = '';
    if (card.status === 'accepted') {
      state = t('doneAt')(fmtWhen(card.acceptedAt));
    } else if (card.status === 'claimed') {
      if (card.parked) state = card.parkedNote ? t('pausedShort')(shortNote(card.parkedNote)) : t('pausedState');
      else state = t('startedAgo')(fmtAgo(card.claimAt));
    } else if (card.status === 'ready') {
      state = t('readyState');
    } else {
      state = t('notStarted');
    }
    foot.appendChild(el('span', 'state', state));
    btn.appendChild(foot);
    btn.addEventListener('click', function () { openSheet(card.id); });
    return btn;
  }

  function listEl(cards, emptyText) {
    if (!cards.length) return el('div', 'empty', emptyText);
    var list = el('div', 'list');
    cards.forEach(function (card) { list.appendChild(cardRowEl(card)); });
    return list;
  }

  function renderBoard() {
    boardEl.textContent = '';
    if (!data) return;
    var buckets = getBuckets();

    if (activeTab === 'now') {
      if (data.allHands && data.allHands.active) boardEl.appendChild(allHandsBanner());
      if (data.stalled && data.stalled.length) boardEl.appendChild(stallBanner());
      var grid = el('div', 'now-grid');
      var agentsPanel = el('section', 'panel');
      var agentsHead = el('div', 'panel-head');
      agentsHead.appendChild(el('h2', 'panel-title', t('agents')));
      agentsHead.appendChild(el('span', 'panel-note', t('agentsNote')));
      agentsPanel.appendChild(agentsHead);
      var agentList = el('div', 'agent-list');
      agentRows().forEach(function (agent) { agentList.appendChild(agentRowEl(agent)); });
      agentsPanel.appendChild(agentList);
      grid.appendChild(agentsPanel);
      grid.appendChild(finishedListEl());
      boardEl.appendChild(grid);
      var ready = readyPanel();
      if (ready) boardEl.appendChild(ready);
      boardEl.appendChild(activityFeedEl());
      if (data.requests && data.requests.length) boardEl.appendChild(requestsPanel());
      return;
    }

    if (activeTab === 'progress') {
      var all = buckets.progress.concat(buckets.parked);
      if (!all.length) {
        boardEl.appendChild(el('div', 'empty', t('emptyProgress')));
        return;
      }
      boardEl.appendChild(filterBar(all, 'progress'));
      var shown = agentFilter === 'all' ? all : all.filter(function (card) { return card.claimAgent === agentFilter; });
      if (!shown.length) {
        boardEl.appendChild(el('div', 'empty', t('emptyProgress')));
        return;
      }
      var groupIds = agentFilter === 'all'
        ? AGENT_ORDER.filter(function (id) { return shown.some(function (card) { return card.claimAgent === id; }); })
        : [agentFilter];
      groupIds.forEach(function (id) {
        var groupCards = shown.filter(function (card) { return card.claimAgent === id; });
        if (!groupCards.length) return;
        var head = el('div', 'group-head');
        var dot = el('span', 'dot');
        dot.style.setProperty('--agent-color', agentColor(id));
        head.appendChild(dot);
        head.appendChild(el('span', '', agentName(id)));
        head.appendChild(el('span', 'group-count', String(groupCards.length)));
        boardEl.appendChild(head);
        boardEl.appendChild(listEl(groupCards, t('emptyProgress')));
      });
    } else if (activeTab === 'ready') {
      boardEl.appendChild(listEl(buckets.ready, t('emptyReady')));
    } else if (activeTab === 'done') {
      boardEl.appendChild(filterBar(buckets.done, 'done'));
      var doneShown = agentFilter === 'all' ? buckets.done : buckets.done.filter(function (card) { return card.acceptedBy === agentFilter; });
      boardEl.appendChild(listEl(doneShown, t('emptyDone')));
    } else if (activeTab === 'blocked') {
      boardEl.appendChild(listEl(buckets.blocked, t('emptyBlocked')));
    }
  }

  function renderFoot() {
    footEl.textContent = t('foot') + (lang === 'de' ? ' ' + t('footLang') : '');
  }

  function renderAll() {
    brandSub.textContent = t('brandSub');
    renderHero();
    renderTabs();
    renderBoard();
    renderFoot();
    if (openCardId || openAgentId) renderSheet();
  }

  function setTab(tabId) {
    if (activeTab === tabId) return;
    activeTab = tabId;
    renderTabs();
    renderBoard();
  }

  function openSheet(cardId) {
    openCardId = cardId;
    openAgentId = null;
    renderSheet();
    sheetBackdrop.hidden = false;
  }

  function openAgent(agentId) {
    openAgentId = agentId;
    openCardId = null;
    renderSheet();
    sheetBackdrop.hidden = false;
  }

  function closeSheet() {
    openCardId = null;
    openAgentId = null;
    sheetBackdrop.hidden = true;
    sheetEl.textContent = '';
  }

  function sheetTopBar(badgeCls, badgeText) {
    var top = el('div', 'sheet-top');
    top.appendChild(el('span', 'sheet-badge ' + badgeCls, badgeText));
    var close = el('button', 'sheet-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', t('sheetClose'));
    close.addEventListener('click', closeSheet);
    top.appendChild(close);
    return top;
  }

  function renderSheet() {
    if (!data) return;
    if (openAgentId) {
      renderAgentSheet(openAgentId);
      return;
    }
    if (openCardId) renderCardSheet(openCardId);
  }

  function renderCardSheet(cardId) {
    var card = findCardById(cardId);
    if (!card) { closeSheet(); return; }
    var info = statusInfo(card);
    sheetEl.textContent = '';
    sheetEl.appendChild(sheetTopBar(info.cls, info.label));
    var title = el('h2', 'sheet-title', card.title || '');
    title.id = 'sheet-title';
    sheetEl.appendChild(title);
    var summary = card.summary || '';
    if (summary && normText(summary) !== normText(card.title || '')) {
      sheetEl.appendChild(el('p', 'sheet-summary', summary));
    }
    var meta = el('dl', 'sheet-meta');
    function addRow(label, valueNode) {
      meta.appendChild(el('dt', '', label));
      var dd = el('dd');
      if (typeof valueNode === 'string') dd.textContent = valueNode;
      else dd.appendChild(valueNode);
      meta.appendChild(dd);
    }
    addRow(t('sheetStatus'), info.label);
    var owner = card.claimAgent || card.acceptedBy || '';
    if (owner) {
      var whoWrap = el('span');
      var dot = el('span', 'dot');
      dot.style.setProperty('--agent-color', agentColor(owner));
      whoWrap.appendChild(dot);
      whoWrap.appendChild(document.createTextNode(agentName(owner)));
      addRow(t('sheetAgent'), whoWrap);
    }
    var when = '';
    if (card.status === 'accepted') when = t('doneAt')(fmtWhen(card.acceptedAt)) + ' · ' + fmtAgo(card.acceptedAt);
    else if (card.status === 'claimed') when = card.parked ? t('pausedState') : t('startedAgo')(fmtAgo(card.claimAt));
    if (when) addRow(t('sheetTime'), when);
    if (card.parkedNote) addRow(t('sheetNote'), card.parkedNote);
    else if (card.latestNote) addRow(t('sheetNote'), card.latestNote);
    if (card.blockingDeps && card.blockingDeps.length) {
      addRow(t('waitsFor'), card.blockingDeps.map(function (depId) {
        var dep = findCardById(depId);
        return dep ? dep.id + ' · ' + dep.title : depId;
      }).join('; '));
    }
    addRow(t('sheetId'), card.id);
    sheetEl.appendChild(meta);
  }

  function renderAgentSheet(agentId) {
    var agent = null;
    for (var i = 0; i < data.agents.length; i++) {
      if (data.agents[i].id === agentId) { agent = data.agents[i]; break; }
    }
    if (!agent) { closeSheet(); return; }
    var badgeCls = agent.status === 'working' ? 'progress' : agent.status === 'paused' ? 'parked' : agent.status === 'idle' ? 'ready' : 'done';
    sheetEl.textContent = '';
    sheetEl.appendChild(sheetTopBar(badgeCls, t('agentBadges')[agent.status] || agent.status));
    var title = el('h2', 'sheet-title', agentName(agent.id));
    title.id = 'sheet-title';
    sheetEl.appendChild(title);
    sheetEl.appendChild(el('p', 'sheet-summary', agentRole(agent.id)));
    sheetEl.appendChild(el('p', 'sheet-now'));
    var nowLine = sheetEl.lastChild;
    if (agent.status === 'working' && agent.special) {
      nowLine.appendChild(el('b', '', t('doingNow') + ' '));
      nowLine.appendChild(document.createTextNode((agent.doing || '') + (agent.startedAt ? ' · ' + t('startedAgo')(fmtAgo(agent.startedAt)) : '')));
    } else if (agent.status === 'working') {
      nowLine.appendChild(el('b', '', t('workingOn') + ' '));
      nowLine.appendChild(document.createTextNode((agent.doing || '') + (agent.startedAt ? ' · ' + t('startedAgo')(fmtAgo(agent.startedAt)) : '')));
    } else if (agent.status === 'paused') {
      nowLine.appendChild(el('b', '', t('pausedOn') + ' '));
      nowLine.appendChild(document.createTextNode(agent.doing || ''));
    } else {
      nowLine.appendChild(document.createTextNode(agent.status === 'idle' ? (agent.readyCount > 0 ? t('idleReady')(agent.readyCount) : t('idle')) : t('finishedForNow')));
    }

    function addSection(heading, buildBody) {
      var section = el('section', 'sheet-section');
      section.appendChild(el('h3', '', heading));
      buildBody(section);
      sheetEl.appendChild(section);
    }
    function cardButton(card, metaText) {
      var btn = el('button', 'sheet-card');
      btn.type = 'button';
      btn.appendChild(el('span', 'sheet-card-title', card.title || card.id));
      btn.appendChild(el('span', 'sheet-card-meta', metaText));
      btn.addEventListener('click', function () { openSheet(card.id); });
      return btn;
    }

    if (agent.working.length) {
      addSection(t('workingCards') + ' (' + agent.working.length + ')', function (section) {
        var list = el('div', 'sheet-cards');
        agent.working.forEach(function (item) {
          var card = findCardById(item.id);
          var metaText = item.id + (card && card.claimAt ? ' · ' + t('startedAgo')(fmtAgo(card.claimAt)) : '');
          list.appendChild(cardButton(item, metaText));
        });
        section.appendChild(list);
      });
    }
    if (agent.paused.length) {
      addSection(t('pausedCards') + ' (' + agent.paused.length + ')', function (section) {
        var list = el('div', 'sheet-cards');
        agent.paused.forEach(function (item) {
          var metaText = item.id + (item.note ? ' · ' + t('pausedReason')(shortNote(item.note)) : ' · ' + t('pausedWait'));
          list.appendChild(cardButton(item, metaText));
        });
        section.appendChild(list);
      });
    }
    if (agent.categoryTotal > 0) {
      addSection(t('progressLabel'), function (section) {
        var pct = Math.round((agent.categoryDone / agent.categoryTotal) * 100);
        section.appendChild(el('p', 'sheet-muted', t('catTitle')(agentName(agent.id), agent.categoryDone, agent.categoryTotal, pct)));
      });
    }
    addSection(t('lastNotes'), function (section) {
      if (!agent.recentNotes.length) {
        section.appendChild(el('p', 'sheet-muted', t('noNotes')));
        return;
      }
      agent.recentNotes.forEach(function (note) {
        var row = el('div', 'sheet-note-row');
        row.appendChild(el('b', '', fmtWhen(note.at)));
        row.appendChild(el('span', '', shortNote(note.note)));
        row.title = note.note;
        section.appendChild(row);
      });
    });
    var doneCards = data.cards
      .filter(function (card) { return card.status === 'accepted' && card.acceptedBy === agent.id; })
      .sort(function (a, b) { return (Date.parse(b.acceptedAt) || 0) - (Date.parse(a.acceptedAt) || 0); })
      .slice(0, 5);
    addSection(t('doneRecently'), function (section) {
      if (!doneCards.length) {
        section.appendChild(el('p', 'sheet-muted', t('noDone')));
        return;
      }
      var list = el('div', 'sheet-cards');
      doneCards.forEach(function (card) {
        list.appendChild(cardButton(card, card.id + ' · ' + fmtWhen(card.acceptedAt) + ' · ' + fmtAgo(card.acceptedAt)));
      });
      section.appendChild(list);
    });
  }

  function flashLive() {
    if (flashTimer) clearTimeout(flashTimer);
    livePill.classList.add('flash');
    flashTimer = setTimeout(function () {
      livePill.classList.remove('flash');
      flashTimer = null;
    }, 700);
  }

  function savePrefs() {
    try {
      window.localStorage.setItem('tycoon3d.board.lang', lang);
      window.localStorage.setItem('tycoon3d.board.window', String(winHours));
    } catch (e) { /* storage may be blocked */ }
  }

  function loadPrefs() {
    try {
      var savedLang = window.localStorage.getItem('tycoon3d.board.lang');
      if (savedLang === 'de' || savedLang === 'en') lang = savedLang;
      var savedWin = Number(window.localStorage.getItem('tycoon3d.board.window'));
      if (savedWin === 1 || savedWin === 2 || savedWin === 24) winHours = savedWin;
    } catch (e) { /* storage may be blocked */ }
    try {
      var params = new URLSearchParams(window.location.search);
      var q = params.get('lang');
      if (q === 'de' || q === 'en') lang = q;
    } catch (e) { /* no query support */ }
  }

  function setLang(next) {
    if (next !== 'de' && next !== 'en') return;
    lang = next;
    savePrefs();
    langEn.setAttribute('aria-pressed', lang === 'en' ? 'true' : 'false');
    langDe.setAttribute('aria-pressed', lang === 'de' ? 'true' : 'false');
    document.documentElement.lang = lang;
    renderAll();
  }

  langEn.addEventListener('click', function () { setLang('en'); });
  langDe.addEventListener('click', function () { setLang('de'); });
  sheetBackdrop.addEventListener('click', function (ev) {
    if (ev.target === sheetBackdrop) closeSheet();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && (openCardId || openAgentId)) closeSheet();
  });
  // A poll must not rebuild the page while a button is pressed, or the click is lost.
  var pointerDown = false;
  var pointerTimer = null;
  document.addEventListener('pointerdown', function () {
    pointerDown = true;
    if (pointerTimer) clearTimeout(pointerTimer);
    pointerTimer = setTimeout(function () { pointerDown = false; pointerTimer = null; }, 1500);
  }, true);
  function pointerUp() {
    pointerDown = false;
    if (pointerTimer) { clearTimeout(pointerTimer); pointerTimer = null; }
  }
  document.addEventListener('pointerup', pointerUp, true);
  document.addEventListener('pointercancel', pointerUp, true);

  function detectChanges(next) {
    var nextStatus = {};
    var nextFinished = {};
    var changedAgents = {};
    var newFresh = {};
    (next.cards || []).forEach(function (card) {
      nextStatus[card.id] = card.status + (card.parked ? ':parked' : '');
      if (card.status === 'accepted') nextFinished[card.id] = true;
      var prev = prevStatus[card.id];
      if (prev !== undefined && prev !== nextStatus[card.id]) {
        var owner = card.claimAgent || card.acceptedBy || '';
        if (owner) changedAgents[owner] = true;
        if (nextStatus[card.id] === 'accepted') newFresh[card.id] = true;
      }
    });
    var hadPrev = Object.keys(prevStatus).length > 0;
    prevStatus = nextStatus;
    prevFinished = nextFinished;
    if (!hadPrev) return;
    freshIds = newFresh;
    flashAgents = changedAgents;
    if (Object.keys(newFresh).length) {
      if (freshTimer) clearTimeout(freshTimer);
      freshTimer = setTimeout(function () { freshIds = {}; freshTimer = null; }, 6000);
    }
    if (Object.keys(changedAgents).length) {
      if (flashAgentTimer) clearTimeout(flashAgentTimer);
      flashAgentTimer = setTimeout(function () { flashAgents = {}; flashAgentTimer = null; }, 1600);
    }
  }

  var inFlight = false;

  function validData(next) {
    if (!next || next.error || !Array.isArray(next.cards) || !next.counts || typeof next.counts !== 'object') return false;
    var keys = ['total', 'accepted', 'claimed', 'parked', 'ready', 'blocked'];
    for (var i = 0; i < keys.length; i++) {
      if (typeof next.counts[keys[i]] !== 'number') return false;
    }
    return true;
  }

  function load() {
    if (inFlight) return;
    inFlight = true;
    fetch('/api/board', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (next) {
        if (!validData(next)) throw new Error('Bad board data');
        offlineEl.hidden = true;
        liveDot.className = 'live-dot live';
        liveText.textContent = t('live');
        updatedEl.textContent = fmtClock(next.generatedAt);
        var key = JSON.stringify({ updated: next.boardUpdatedAt, counts: next.counts, cards: next.cards, agents: next.agents, taskmaster: next.taskmaster, events: next.events, allHands: next.allHands, stalled: next.stalled, requests: next.requests });
        if (key !== lastKey) {
          if (!pointerDown) {
            detectChanges(next);
            data = next;
            renderAll();
            lastKey = key;
            flashLive();
          }
          // While a pointer is down the next poll renders the change.
        } else {
          data = next;
        }
      })
      .catch(function () {
        liveDot.className = 'live-dot offline';
        liveText.textContent = t('offline');
        offlineEl.hidden = false;
      })
      .then(function () {
        inFlight = false;
      });
  }

  loadPrefs();
  langEn.setAttribute('aria-pressed', lang === 'en' ? 'true' : 'false');
  langDe.setAttribute('aria-pressed', lang === 'de' ? 'true' : 'false');
  document.documentElement.lang = lang;
  brandSub.textContent = t('brandSub');
  liveText.textContent = t('connecting');
  updatedEl.textContent = t('loading');
  offlineEl.textContent = t('offlineBanner');
  renderFoot();
  load();
  setInterval(load, 5000);
})();
</script>
</body>
</html>
`;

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
  bun scripts/board-page.ts [--port <n>] [--no-open]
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
