// Read-only live board page data and server (account model).
// This module never writes board state or task cards.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOARD_ROOT } from './root';
import { BOARD_PAGE_HTML } from './board-page-view';
export { BOARD_PAGE_HTML };
import { simplifyCardTitle, simplifyText, type AgentActivity } from './board-activity';
import { cpuStatusFor, type CpuStatus } from './cpu-monitor';
import {
  CLAIM_LEASE_MS,
  LIVE_LEASE_MS,
  STALL_MS,
  LANES,
  activeSlotEntries,
  extractPrUrl,
  isDeclinedProposal,
  isPendingProposal,
  loadCards,
  makeCtx,
  cardReady,
  type BoardState,
  type LiveEntry,
  type LiveLine,
  type Status,
  type TaskCard,
  type TaskState,
} from './board';
import { reviewMarkerState, type ReviewMarkerState } from './queries';
import {
  ACCOUNT_GROUPS,
  ACCOUNTS,
  AGENT_IDS,
  LEGACY_AGENT_IDS,
  ROSTER_AGENTS,
  agentColor,
  agentLabel as rosterAgentLabel,
  type AgentRole,
} from './roster';

export { LANES };

export const DEFAULT_BOARD_PAGE_PORT = 5180;
export const LIVE_QUIET_MS = 5 * 60 * 1000;

export interface BoardPageSlot {
  id: string;
  label: string;
  shortLabel: string;
  role: AgentRole;
  account: string;
  accountLabel: string;
  slot: string;
  slotNumber: number;
  color: string;
  open: boolean;
  openedAt: string | null;
  status: 'working' | 'parked' | 'idle';
  stalled: boolean;
  quiet: boolean;
  cardId: string | null;
  cardTitle: string | null;
  parkedCard: string | null;
  lastLane: string | null;
  live: string | null;
  doing: string | null;
  plainDoing: string | null;
  lastSeenAt: string | null;
  updatedAt: string | null;
  ageMs: number | null;
  lastActionKind: string | null;
  lastActionText: string | null;
  recentNotes: Array<{ at: string; kind: string; text: string }>;
  /** Latest advisory handoff note for this slot, not active work. */
  handoff: { at: string; note: string; cardId: string | null; cardTitle: string | null } | null;
}

export interface BoardPageHandoff {
  agent: string;
  agentLabel: string;
  at: string;
  note: string;
  cardId: string | null;
  cardTitle: string | null;
}

export interface BoardPageAccount {
  account: string;
  label: string;
  color: string;
  maxActiveChats: number;
  openCount: number;
  activeCount: number;
  /** Current CPU usage of this account's PC; null values until a fresh sample arrives. */
  cpu: CpuStatus;
  slots: BoardPageSlot[];
  taskmasters: BoardPageSlot[];
  agents: BoardPageSlot[];
}

export interface BoardPageCard {
  id: string;
  title: string;
  summary: string;
  stage: number;
  lane: string;
  laneLabel: string;
  size: string;
  integration: boolean;
  planned: boolean;
  status: Status;
  claimAgent: string | null;
  claimLabel: string | null;
  parked: boolean;
  claimedAt: string | null;
  /** Rough claim-time estimate in whole minutes, set by the claimer; null when unset. */
  etaMinutes: number | null;
  acceptedAt: string | null;
  acceptedBy: string | null;
  acceptedByLabel: string | null;
  prUrl: string | null;
  issueUrl: string | null;
  submittedAt: string | null;
  submittedBy: string | null;
  submittedByLabel: string | null;
  headSha: string | null;
  headBranch: string | null;
  mergedAt: string | null;
  mergeCommit: string | null;
  reviewRound: number;
  reviewingBy: string | null;
  reviewingByLabel: string | null;
  reviewStartedAt: string | null;
  reviewState: ReviewMarkerState;
  legacyAccepted: boolean;
  needsRefinement: boolean;
  parkedReason: string | null;
  deps: string[];
  blockedBy: string[];
  unlocks: number;
  writePaths: string[];
  acceptance: string[];
  latestNote: string | null;
  history: Array<{ at: string; event: string; agent: string; agentLabel: string; note: string }>;
  lastEventAt: string | null;
  lastEvent: string | null;
  proposed: boolean;
  proposal: { by: string; byLabel: string; at: string; why: string } | null;
  declined: { by: string; byLabel: string; at: string; note: string } | null;
  suggestions: Array<{
    at: string;
    agent: string;
    agentLabel: string;
    note: string;
    dismissed: boolean;
    dismissedAt: string | null;
    dismissedBy: string | null;
    dismissedByLabel: string | null;
  }>;
  file: string;
}

export interface BoardPageEvent {
  at: string;
  agent: string;
  agentLabel: string;
  kind: string;
  text: string;
  cardId: string | null;
  cardTitle: string | null;
  prUrl: string | null;
}

export interface BoardPageRequest {
  board: string;
  boardLabel: string;
  at: string;
  title: string;
  type: string;
}

export interface BoardPageQueueItem {
  id: string;
  title: string;
  agent: string;
  agentLabel: string;
  submittedAt: string;
  submittedBy: string;
  submittedByLabel: string;
  prUrl: string | null;
  headSha: string | null;
  headBranch: string | null;
  reviewRound: number;
  reviewingBy: string | null;
  reviewingByLabel: string | null;
  reviewStartedAt: string | null;
  reviewState: ReviewMarkerState;
}

export interface BoardPageProgress {
  total: number;
  accepted: number;
  claimed: number;
  inReview: number;
  ready: number;
  blocked: number;
  percent: number;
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
    inReview: number;
    parked: number;
    ready: number;
    blocked: number;
    proposed: number;
    declined: number;
  };
  activeSlots: { open: number; limit: number; perAccount: number };
  accounts: BoardPageAccount[];
  cards: BoardPageCard[];
  /** Median claim-to-complete minutes of recent completed cards; null with too few samples. */
  etaFallbackMinutes: number | null;
  ready: string[];
  readyByAgent: Record<string, string[]>;
  proposed: Array<{
    id: string;
    title: string;
    summary: string;
    lane: string;
    laneLabel: string;
    stage: number;
    by: string;
    byLabel: string;
    at: string;
    why: string;
    file: string;
  }>;
  lanes: Array<{ id: string; label: string }>;
  stages: Array<{ id: number; label: string }>;
  progress: {
    total: BoardPageProgress;
    byCategory: Array<{ id: string; label: string } & BoardPageProgress>;
  };
  taskmasterQueue: BoardPageQueueItem[];
  needsRefinement: string[];
  handoffs: BoardPageHandoff[];
  events: BoardPageEvent[];
  notes: Array<{ at: string; agent: string; agentLabel: string; note: string }>;
  stalled: Array<{ agent: string; agentLabel: string; doing: string; since: string | null; updatedAt: string | null; ageMs: number }>;
  github: { repoUrl: string | null };
  requests: BoardPageRequest[];
  agentLabels: Record<string, string>;
  agentColors: Record<string, string>;
  legacy: string[];
}

export const STAGE_LABELS: Array<{ id: number; label: string }> = [
  { id: 0, label: 'Foundation' },
  { id: 1, label: 'Core Systems' },
  { id: 2, label: 'World & Content' },
  { id: 3, label: 'Polish & Audio' },
  { id: 4, label: 'Release' },
];

const PAGE_LANES: Array<{ id: string; label: string }> = LANES.map((lane) => ({ id: lane.id, label: lane.label }));

export function agentLabel(name: string | null | undefined): string {
  if (!name) return 'Unassigned';
  return rosterAgentLabel(name);
}

function agentColorFor(name: string): string {
  return agentColor(name);
}

function agentLabelsMap(): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const id of LEGACY_AGENT_IDS) labels[id] = agentLabel(id);
  for (const agent of ROSTER_AGENTS) labels[agent.id] = agent.label;
  return labels;
}

function agentColorsMap(): Record<string, string> {
  const colors: Record<string, string> = {};
  for (const id of LEGACY_AGENT_IDS) colors[id] = '#94a3b8';
  for (const agent of ROSTER_AGENTS) colors[agent.id] = agent.color;
  return colors;
}

/** Read the Summary section of a card, strip markdown, fall back to the title. */
export function extractCardSummary(markdown: string, fallback: string): string {
  const text = markdown.replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^##\s+Summary\s*$/.test(line.trim()));
  if (start === -1) return fallback;
  const section: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break;
    section.push(lines[i]);
  }
  const paragraph = section.join('\n')
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split('\n')
        .map((line) => line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').trim())
        .filter(Boolean)
        .join(' '),
    )
    .filter(Boolean)
    .join(' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return paragraph || fallback;
}

function readRawState(root: string): { state: Partial<BoardState> | null; corrupt: boolean } {
  const file = path.join(root, '.agents', 'board', 'state.json');
  if (!existsSync(file)) return { state: null, corrupt: false };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BoardState>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { state: null, corrupt: true };
    return { state: parsed, corrupt: false };
  } catch {
    return { state: null, corrupt: true };
  }
}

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
        current = { board, boardLabel: agentLabel(board), at: heading[1], title: heading[2].trim(), type: 'request' };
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

function liveLineFor(state: Partial<BoardState>, agent: string, nowMs: number): LiveEntry | null {
  const line = (state.live as Record<string, LiveLine> | undefined)?.[agent];
  if (!line || typeof line !== 'object') return null;
  if (typeof line.note !== 'string' || !line.note.trim()) return null;
  const at = typeof line.at === 'string' && Number.isFinite(Date.parse(line.at)) ? line.at : typeof line.since === 'string' && Number.isFinite(Date.parse(line.since)) ? line.since : null;
  if (!at || nowMs - Date.parse(at) > LIVE_LEASE_MS) return null;
  const entry: LiveEntry = {
    agent,
    note: line.note,
    since: typeof line.since === 'string' && Number.isFinite(Date.parse(line.since)) ? line.since : at,
    at,
  };
  if (typeof line.cardId === 'string' && line.cardId.trim()) entry.cardId = line.cardId;
  return entry;
}

function activityLastSeenMs(state: Partial<BoardState>, agent: string): number {
  const stored = (state.activity as Record<string, AgentActivity> | undefined)?.[agent];
  const ms = stored?.at ? Date.parse(stored.at) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

function lastClaimActivityMs(task: TaskState): number {
  let max = 0;
  for (const entry of task.history ?? []) {
    const ms = Date.parse(entry.at);
    if (Number.isFinite(ms) && ms > max) max = ms;
  }
  const claimMs = task.claim?.at ? Date.parse(task.claim.at) : NaN;
  if (Number.isFinite(claimMs) && claimMs > max) max = claimMs;
  return max;
}

export const ETA_FALLBACK_SAMPLE = 80;
export const ETA_FALLBACK_MIN_SAMPLES = 5;

/**
 * Rough fallback estimate: median claim-to-complete minutes among the last
 * `limit` completed cards that have both claimed and accepted history events.
 * Uses the last claim before the last accept (so a reopen starts a new clock).
 * Returns null when fewer than ETA_FALLBACK_MIN_SAMPLES usable cards exist.
 */
export function recentCompletionMedianMinutes(
  tasks: Record<string, TaskState>,
  limit: number = ETA_FALLBACK_SAMPLE,
): number | null {
  const rows: Array<{ accepted: number; minutes: number }> = [];
  for (const task of Object.values(tasks)) {
    if (!task || task.status !== 'accepted') continue;
    const history = Array.isArray(task.history) ? task.history : [];
    let acceptedIdx = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].event === 'accepted') {
        acceptedIdx = i;
        break;
      }
    }
    if (acceptedIdx < 0) continue;
    const acceptedMs = Date.parse(history[acceptedIdx].at);
    if (!Number.isFinite(acceptedMs)) continue;
    let claimedMs = NaN;
    for (let i = acceptedIdx; i >= 0; i--) {
      if (history[i].event === 'claimed') {
        claimedMs = Date.parse(history[i].at);
        break;
      }
    }
    if (!Number.isFinite(claimedMs)) continue;
    const minutes = (acceptedMs - claimedMs) / 60000;
    if (!Number.isFinite(minutes) || minutes < 0) continue;
    rows.push({ accepted: acceptedMs, minutes });
  }
  rows.sort((a, b) => b.accepted - a.accepted);
  const recent = rows.slice(0, Math.max(0, limit));
  if (recent.length < ETA_FALLBACK_MIN_SAMPLES) return null;
  const sorted = recent.map((row) => row.minutes).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.max(1, Math.round(median));
}

export function buildBoardPageData(root: string = BOARD_ROOT): BoardPageData {
  const nowMs = Date.now();
  const ctx = makeCtx(root);
  const cards = loadCards(ctx);
  const { state: rawState } = readRawState(root);
  const state: Partial<BoardState> = rawState ?? { version: 3, updatedAt: new Date(nowMs).toISOString(), tasks: {}, notes: [] };
  const tasks = (state.tasks ?? {}) as Record<string, TaskState>;
  const laneLabel = new Map(PAGE_LANES.map((lane) => [lane.id, lane.label]));

  const depsAccepted = (card: TaskCard): boolean => card.deps.every((dep) => tasks[dep]?.status === 'accepted');
  const effective: Array<{
    card: TaskCard;
    task: TaskState | undefined;
    status: Status;
    claimAgent: string | null;
    parked: boolean;
    proposed: boolean;
    declined: boolean;
    needsRefinement: boolean;
  }> = [];
  for (const card of cards) {
    const task = tasks[card.id];
    let status: Status = task?.status ?? 'blocked';
    let claimAgent: string | null = null;
    let parked = false;
    let needsRefinement = false;
    const declined = isDeclinedProposal(task);
    const proposed = isPendingProposal(task);
    if (proposed || declined) {
      // Proposed and declined cards reuse blocked status but stay out of claims and counts.
      status = 'blocked';
    } else if (status === 'claimed' && task) {
      const fresh = !!task.claim && nowMs - lastClaimActivityMs(task) <= CLAIM_LEASE_MS;
      if (fresh) {
        claimAgent = task.claim?.agent ?? null;
        parked = task.claim?.parked === true;
      } else {
        status = depsAccepted(card) ? 'ready' : 'blocked';
        if (status === 'ready' && !cardReady(card)) {
          status = 'blocked';
          needsRefinement = true;
        }
      }
    } else if (status === 'accepted' || status === 'in_review') {
      // Keep submitted and completed status; never downgrade in_review.
      status = task?.status ?? status;
    } else if (depsAccepted(card)) {
      if (cardReady(card)) status = 'ready';
      else {
        status = 'blocked';
        needsRefinement = true;
      }
    } else {
      status = 'blocked';
    }
    effective.push({ card, task, status, claimAgent, parked, proposed, declined, needsRefinement });
  }

  // Unlock counts: how many blocked cards become ready when this card is accepted.
  // Proposed and declined cards add no unlocks and are not counted.
  const unlocks = new Map<string, number>();
  for (const { card, status, proposed, declined } of effective) {
    if (proposed || declined) continue;
    if (status !== 'accepted' && status !== 'ready' && status !== 'claimed' && status !== 'in_review') continue;
    let count = 0;
    for (const other of effective) {
      if (other.status !== 'blocked' || other.proposed || other.declined || other.card.id === card.id) continue;
      const remaining = other.card.deps.filter((dep) => dep !== card.id && tasks[dep]?.status !== 'accepted');
      if (remaining.length === 0 && other.card.deps.includes(card.id)) count++;
    }
    unlocks.set(card.id, count);
  }

  // GitHub links come from the ignored local mirror map; no API calls and no writes.
  let githubRepoUrl: string | null = null;
  const issueUrls = new Map<string, string>();
  try {
    const mapFile = path.join(root, '.agents', 'board', 'github-map.json');
    if (existsSync(mapFile)) {
      const raw = JSON.parse(readFileSync(mapFile, 'utf8')) as { repo?: unknown; cards?: Record<string, { issueUrl?: unknown }> };
      if (typeof raw.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(raw.repo)) githubRepoUrl = `https://github.com/${raw.repo}`;
      if (raw.cards && typeof raw.cards === 'object') {
        for (const [id, entry] of Object.entries(raw.cards)) {
          if (entry && typeof entry.issueUrl === 'string' && entry.issueUrl.startsWith('https://github.com/')) issueUrls.set(id, entry.issueUrl);
        }
      }
    }
  } catch {
    // A missing or broken mirror map is not an error for the live page.
  }

  const pageCards: BoardPageCard[] = effective.map(({ card, task, status, claimAgent, parked, proposed, declined, needsRefinement }) => {
    let summary = card.title;
    const file = path.join(root, 'docs', 'backlog', card.file);
    try {
      if (existsSync(file)) summary = extractCardSummary(readFileSync(file, 'utf8'), card.title);
    } catch {
      // Fall back to title.
    }
    const history = task?.history ?? [];
    const latestNoteEntry = [...history].reverse().find((entry) => typeof entry.note === 'string' && entry.note.trim());
    const parkedEntry = parked ? [...history].reverse().find((entry) => entry.event === 'parked' && entry.note) : undefined;
    const prUrl = task?.prUrl ?? extractPrUrl(latestNoteEntry?.note ?? '') ?? null;
    const markerState: ReviewMarkerState = task?.status === 'in_review' ? reviewMarkerState(task, state as BoardState, nowMs) : 'none';
    const reviewer = task?.reviewingBy ?? null;
    return {
      id: card.id,
      title: card.title,
      summary: simplifyText(summary),
      stage: card.stage,
      lane: card.lane,
      laneLabel: laneLabel.get(card.lane) ?? card.lane,
      size: card.size,
      integration: card.integration === true,
      planned: card.planned === true,
      status,
      claimAgent,
      claimLabel: claimAgent ? agentLabel(claimAgent) : null,
      parked,
      claimedAt: status === 'claimed' ? task?.claim?.at ?? null : null,
      etaMinutes:
        status === 'claimed' && task?.claim && typeof task.claim.etaMinutes === 'number' && Number.isFinite(task.claim.etaMinutes)
          ? task.claim.etaMinutes
          : null,
      acceptedAt: task?.acceptedAt ?? null,
      acceptedBy: task?.acceptedBy ?? null,
      acceptedByLabel: task?.acceptedBy ? agentLabel(task.acceptedBy) : null,
      prUrl,
      issueUrl: issueUrls.get(card.id) ?? null,
      submittedAt: task?.submittedAt ?? null,
      submittedBy: task?.submittedBy ?? null,
      submittedByLabel: task?.submittedBy ? agentLabel(task.submittedBy) : null,
      headSha: task?.headSha ?? null,
      headBranch: task?.headBranch ?? null,
      mergedAt: task?.mergedAt ?? null,
      mergeCommit: task?.mergeCommit ?? null,
      reviewRound: typeof task?.reviewRound === 'number' && Number.isFinite(task.reviewRound) ? task.reviewRound : 0,
      reviewingBy: reviewer,
      reviewingByLabel: reviewer ? agentLabel(reviewer) : null,
      reviewStartedAt: task?.reviewStartedAt ?? null,
      reviewState: markerState,
      legacyAccepted: task?.legacyAccepted === true,
      needsRefinement,
      parkedReason: parkedEntry?.note ?? null,
      deps: [...card.deps],
      blockedBy: card.deps.filter((dep) => tasks[dep]?.status !== 'accepted'),
      unlocks: unlocks.get(card.id) ?? 0,
      writePaths: [...card.writePaths],
      acceptance: [...card.acceptance],
      latestNote: latestNoteEntry?.note ?? null,
      history: history.slice(-24).map((entry) => ({
        at: entry.at,
        event: entry.event,
        agent: entry.agent ?? '',
        agentLabel: entry.agent ? agentLabel(entry.agent) : '',
        note: typeof entry.note === 'string' ? simplifyText(entry.note).slice(0, 200) : '',
      })),
      lastEventAt: history.length > 0 ? history[history.length - 1].at : null,
      lastEvent: history.length > 0 ? history[history.length - 1].event : null,
      proposed,
      proposal: task?.proposal
        ? {
            by: task.proposal.by,
            byLabel: agentLabel(task.proposal.by),
            at: task.proposal.at,
            why: String(task.proposal.why ?? '').slice(0, 300),
          }
        : null,
      declined: declined && task?.decline
        ? {
            by: task.decline.by,
            byLabel: agentLabel(task.decline.by),
            at: task.decline.at,
            note: String(task.decline.note ?? '').slice(0, 300),
          }
        : null,
      suggestions: (Array.isArray(task?.suggestions) ? task!.suggestions : [])
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({
          at: entry.at,
          agent: entry.agent,
          agentLabel: agentLabel(entry.agent),
          note: String(entry.note ?? '').slice(0, 300),
          dismissed: !!entry.dismissedAt,
          dismissedAt: entry.dismissedAt ?? null,
          dismissedBy: entry.dismissedBy ?? null,
          dismissedByLabel: entry.dismissedBy ? agentLabel(entry.dismissedBy) : null,
        })),
      file: `docs/backlog/${card.file}`,
    };
  });

  const byId = new Map(pageCards.map((card) => [card.id, card]));
  const counts = {
    total: cards.length,
    planned: cards.filter((card) => card.planned).length,
    added: cards.filter((card) => !card.planned).length,
    accepted: pageCards.filter((card) => card.status === 'accepted').length,
    claimed: pageCards.filter((card) => card.status === 'claimed').length,
    inReview: pageCards.filter((card) => card.status === 'in_review').length,
    parked: pageCards.filter((card) => card.status === 'claimed' && card.parked).length,
    ready: pageCards.filter((card) => card.status === 'ready' && !card.proposed && !card.declined).length,
    blocked: pageCards.filter((card) => card.status === 'blocked' && !card.proposed && !card.declined && !card.needsRefinement).length,
    proposed: pageCards.filter((card) => card.proposed).length,
    declined: pageCards.filter((card) => card.declined).length,
  };

  const readyCards = pageCards
    .filter((card) => card.status === 'ready' && !card.proposed && !card.declined)
    .sort((a, b) => b.unlocks - a.unlocks || a.stage - b.stage || a.id.localeCompare(b.id));
  const ready = readyCards.map((card) => card.id);
  const proposed = pageCards
    .filter((card) => card.proposed)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((card) => ({
      id: card.id,
      title: card.title,
      summary: card.summary,
      lane: card.lane,
      laneLabel: card.laneLabel,
      stage: card.stage,
      by: card.proposal?.by ?? '',
      byLabel: card.proposal?.byLabel ?? '',
      at: card.proposal?.at ?? '',
      why: card.proposal?.why ?? '',
      file: card.file,
    }));
  const readyByAgent: Record<string, string[]> = {};
  for (const agent of AGENT_IDS) readyByAgent[agent] = [...ready];

  const activeEntries = activeSlotEntries(state as BoardState, nowMs);
  const openAt = new Map(activeEntries.map((entry) => [entry.agent, entry.at]));
  const claimsByAgent = new Map<string, BoardPageCard[]>();
  const lastWorkByAgent = new Map<string, BoardPageCard>();
  for (const card of pageCards) {
    if (card.claimAgent) {
      const list = claimsByAgent.get(card.claimAgent) ?? [];
      list.push(card);
      claimsByAgent.set(card.claimAgent, list);
    }
    const stamp = card.acceptedAt ?? card.claimedAt ?? '';
    for (const id of [card.acceptedBy, card.claimAgent]) {
      if (!id) continue;
      const prev = lastWorkByAgent.get(id);
      if (!prev || stamp > (prev.acceptedAt ?? prev.claimedAt ?? '')) lastWorkByAgent.set(id, card);
    }
  }

  const stalled: BoardPageData['stalled'] = [];
  const slotFor = (agentDef: (typeof ROSTER_AGENTS)[number]): BoardPageSlot => {
    const claimed = claimsByAgent.get(agentDef.id) ?? [];
    const activeClaim = claimed.find((card) => !card.parked) ?? null;
    const parkedClaim = claimed.find((card) => card.parked) ?? null;
    const live = liveLineFor(state, agentDef.id, nowMs);
    const stored = (state.activity as Record<string, AgentActivity> | undefined)?.[agentDef.id] ?? null;
    const status: BoardPageSlot['status'] = activeClaim || live ? 'working' : parkedClaim ? 'parked' : 'idle';
    let lastActivity = 0;
    if (activeClaim) lastActivity = lastActivityMsForTask(tasks[activeClaim.id]);
    if (live) lastActivity = Math.max(lastActivity, Date.parse(live.at));
    const quiet = status === 'working' && lastActivity > 0 && nowMs - lastActivity > LIVE_QUIET_MS;
    const isStalled = status === 'working' && lastActivity > 0 && nowMs - lastActivity > STALL_MS;
    let currentCardId: string | null = activeClaim?.id ?? null;
    let currentCardTitle: string | null = activeClaim?.title ?? null;
    let plainDoing: string | null = null;
    if (live) {
      plainDoing = live.note;
      const liveCard = live.cardId ? byId.get(live.cardId) : undefined;
      if (liveCard) {
        currentCardId = liveCard.id;
        currentCardTitle = liveCard.title;
      } else if (live.cardId) {
        currentCardId = live.cardId;
        currentCardTitle = stored?.cardId === live.cardId ? stored.cardTitle ?? null : null;
      }
    } else if (activeClaim) {
      plainDoing = stored && stored.cardId === activeClaim.id && stored.doing ? stored.doing : simplifyCardTitle(activeClaim.title);
    } else if (parkedClaim) {
      currentCardId = parkedClaim.id;
      currentCardTitle = parkedClaim.title;
      plainDoing = simplifyCardTitle(parkedClaim.title);
    } else if (stored) {
      plainDoing = stored.doing ?? null;
      currentCardId = stored.cardId ?? null;
      currentCardTitle = stored.cardTitle ?? null;
    }
    const parts: string[] = [];
    if (activeClaim) parts.push(`${activeClaim.id} ${activeClaim.title}`);
    if (parkedClaim) parts.push(`parked ${parkedClaim.id} ${parkedClaim.title}`);
    if (live) parts.push(activeClaim ? `now: ${live.note}` : live.note);
    const updatedAt = live?.at ?? (activeClaim && lastActivityMsForTask(tasks[activeClaim.id]) ? new Date(lastActivityMsForTask(tasks[activeClaim.id])).toISOString() : parkedClaim?.claimedAt ?? null);
    const lastSeenMs = Math.max(
      activityLastSeenMs(state, agentDef.id),
      live ? Date.parse(live.at) : 0,
      activeClaim ? Date.parse(activeClaim.claimedAt ?? '') || 0 : 0,
      parkedClaim ? Date.parse(parkedClaim.claimedAt ?? '') || 0 : 0,
    );
    const lastSeenAt = lastSeenMs > 0 ? new Date(lastSeenMs).toISOString() : null;
    const recentNotes: BoardPageSlot['recentNotes'] = [];
    for (const card of claimed) {
      for (const entry of [...(tasks[card.id]?.history ?? [])].reverse()) {
        if (recentNotes.length >= 3) break;
        if (typeof entry.note === 'string' && entry.note.trim()) {
          recentNotes.push({ at: entry.at, kind: entry.event, text: simplifyText(entry.note).slice(0, 180) });
        }
      }
    }
    if (stored?.doing && recentNotes.length < 3) recentNotes.push({ at: stored.at, kind: 'activity', text: simplifyText(stored.doing).slice(0, 180) });
    const rawHandoff = (state.handoffs as Record<string, { at?: unknown; note?: unknown; cardId?: unknown }> | undefined)?.[agentDef.id];
    const handoff =
      rawHandoff && typeof rawHandoff.at === 'string' && typeof rawHandoff.note === 'string' && rawHandoff.note.trim()
        ? {
            at: rawHandoff.at,
            note: simplifyText(rawHandoff.note),
            cardId: typeof rawHandoff.cardId === 'string' ? rawHandoff.cardId : null,
            cardTitle: typeof rawHandoff.cardId === 'string' ? byId.get(rawHandoff.cardId)?.title ?? null : null,
          }
        : null;
    const slot: BoardPageSlot = {
      id: agentDef.id,
      label: agentDef.label,
      shortLabel: agentDef.shortLabel,
      role: agentDef.role,
      account: agentDef.account,
      accountLabel: agentDef.accountLabel,
      slot: agentDef.slot,
      slotNumber: agentDef.slotNumber,
      color: agentDef.color,
      open: openAt.has(agentDef.id),
      openedAt: openAt.get(agentDef.id) ?? null,
      status,
      stalled: isStalled,
      quiet,
      cardId: currentCardId,
      cardTitle: currentCardTitle,
      parkedCard: parkedClaim?.id ?? null,
      lastLane: (currentCardId ? byId.get(currentCardId)?.lane ?? null : null) ?? lastWorkByAgent.get(agentDef.id)?.lane ?? null,
      live: live?.note ?? null,
      doing: parts.length > 0 ? parts.join(' | ') : stored?.doing ?? null,
      plainDoing,
      lastSeenAt,
      updatedAt,
      ageMs: updatedAt && Number.isFinite(Date.parse(updatedAt)) ? Math.max(0, nowMs - Date.parse(updatedAt)) : null,
      lastActionKind: stored?.kind ?? (live ? 'live' : null),
      lastActionText: stored?.doing ? simplifyText(stored.doing) : live ? simplifyText(live.note) : null,
      recentNotes,
      handoff,
    };
    if (isStalled) {
      stalled.push({
        agent: agentDef.id,
        agentLabel: agentDef.label,
        doing: plainDoing ?? slot.doing ?? '',
        since: live?.since ?? activeClaim?.claimedAt ?? null,
        updatedAt,
        ageMs: updatedAt && Number.isFinite(Date.parse(updatedAt)) ? Math.max(0, nowMs - Date.parse(updatedAt)) : 0,
      });
    }
    return slot;
  };

  const accounts: BoardPageAccount[] = ACCOUNT_GROUPS.map((group) => {
    const slots = group.agents.map(slotFor);
    const openCount = slots.filter((slot) => slot.open).length;
    return {
      account: group.account,
      label: group.label,
      color: group.color,
      maxActiveChats: group.maxActiveChats,
      openCount,
      activeCount: openCount,
      cpu: cpuStatusFor(group.account, nowMs),
      slots,
      taskmasters: slots.filter((slot) => slot.role === 'taskmaster'),
      agents: slots.filter((slot) => slot.role === 'agent'),
    };
  });

  const allSlots = accounts.flatMap((account) => account.slots);
  // State-driven FIFO review queue: only in_review cards, oldest submission first.
  const taskmasterQueue: BoardPageQueueItem[] = pageCards
    .filter((card) => card.status === 'in_review' && !card.proposed && !card.declined)
    .sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? '') || a.id.localeCompare(b.id))
    .map((card) => ({
      id: card.id,
      title: card.title,
      agent: card.submittedBy ?? '',
      agentLabel: card.submittedByLabel ?? (card.submittedBy ? agentLabel(card.submittedBy) : 'Unassigned'),
      submittedAt: card.submittedAt ?? '',
      submittedBy: card.submittedBy ?? '',
      submittedByLabel: card.submittedByLabel ?? (card.submittedBy ? agentLabel(card.submittedBy) : 'Unassigned'),
      prUrl: card.prUrl,
      headSha: card.headSha,
      headBranch: card.headBranch,
      reviewRound: card.reviewRound,
      reviewingBy: card.reviewingBy,
      reviewingByLabel: card.reviewingByLabel,
      reviewStartedAt: card.reviewStartedAt,
      reviewState: card.reviewState,
    }));

  const handoffs: BoardPageHandoff[] = [];
  const rawHandoffs = (state.handoffs ?? {}) as Record<string, { at?: unknown; note?: unknown; cardId?: unknown }>;
  for (const [agent, raw] of Object.entries(rawHandoffs)) {
    if (!raw || typeof raw.at !== 'string' || !Number.isFinite(Date.parse(raw.at)) || typeof raw.note !== 'string' || !raw.note.trim()) continue;
    const cardId = typeof raw.cardId === 'string' ? raw.cardId : null;
    handoffs.push({
      agent,
      agentLabel: agentLabel(agent),
      at: raw.at,
      note: simplifyText(raw.note),
      cardId,
      cardTitle: cardId ? byId.get(cardId)?.title ?? null : null,
    });
  }
  handoffs.sort((a, b) => b.at.localeCompare(a.at));
  const needsRefinement = pageCards
    .filter((card) => card.status === 'blocked' && card.needsRefinement)
    .map((card) => card.id)
    .sort();

  const events: BoardPageEvent[] = [];
  const activity = (state.activity ?? {}) as Record<string, AgentActivity>;
  for (const [agent, entry] of Object.entries(activity)) {
    if (!entry || typeof entry !== 'object' || !entry.at) continue;
    const card = entry.cardId ? byId.get(entry.cardId) : undefined;
    events.push({
      at: entry.at,
      agent,
      agentLabel: agentLabel(agent),
      kind: entry.kind ?? 'activity',
      text: simplifyText(entry.doing ?? ''),
      cardId: entry.cardId ?? null,
      cardTitle: card?.title ?? entry.cardTitle ?? null,
      prUrl: card?.prUrl ?? null,
    });
  }
  events.sort((a, b) => b.at.localeCompare(a.at));
  const noteEvents = (state.notes ?? [])
    .filter((note) => note && note.note)
    .map((note) => ({
      at: note.at,
      agent: note.agent,
      agentLabel: agentLabel(note.agent),
      kind: 'check-in',
      text: simplifyText(note.note),
      cardId: null,
      cardTitle: null,
      prUrl: null,
    }));
  for (const event of noteEvents) events.push(event);
  for (const handoff of handoffs) {
    events.push({
      at: handoff.at,
      agent: handoff.agent,
      agentLabel: handoff.agentLabel,
      kind: 'handoff',
      text: simplifyText(`Handoff: ${handoff.note}`),
      cardId: handoff.cardId,
      cardTitle: handoff.cardTitle,
      prUrl: handoff.cardId ? byId.get(handoff.cardId)?.prUrl ?? null : null,
    });
  }
  events.sort((a, b) => b.at.localeCompare(a.at));

  const progressFor = (list: BoardPageCard[]): BoardPageProgress => {
    const total = list.length;
    const accepted = list.filter((card) => card.status === 'accepted').length;
    return {
      total,
      accepted,
      claimed: list.filter((card) => card.status === 'claimed').length,
      inReview: list.filter((card) => card.status === 'in_review').length,
      ready: list.filter((card) => card.status === 'ready' && !card.proposed && !card.declined).length,
      blocked: list.filter((card) => card.status === 'blocked' && !card.proposed && !card.declined && !card.needsRefinement).length,
      percent: total > 0 ? Math.round((accepted / total) * 100) : 0,
    };
  };
  const progress = {
    total: progressFor(pageCards),
    byCategory: PAGE_LANES.map((lane) => {
      const laneCards = pageCards.filter((card) => card.lane === lane.id);
      if (laneCards.length === 0) return null;
      return { id: lane.id, label: lane.label, ...progressFor(laneCards) };
    }).filter((item): item is { id: string; label: string } & BoardPageProgress => item !== null),
  };

  const notes = (state.notes ?? [])
    .slice(-12)
    .reverse()
    .map((note) => ({ at: note.at, agent: note.agent, agentLabel: agentLabel(note.agent), note: simplifyText(note.note) }));

  const activeLimit = ACCOUNTS.reduce((sum, account) => sum + account.maxActiveChats, 0);
  const etaFallbackMinutes = recentCompletionMedianMinutes(tasks);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    boardUpdatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : new Date(nowMs).toISOString(),
    counts,
    activeSlots: { open: allSlots.filter((slot) => slot.open).length, limit: activeLimit, perAccount: ACCOUNTS[0]?.maxActiveChats ?? 5 },
    accounts,
    cards: pageCards,
    etaFallbackMinutes,
    ready,
    readyByAgent,
    proposed,
    lanes: PAGE_LANES,
    stages: STAGE_LABELS,
    progress,
    taskmasterQueue,
    needsRefinement,
    handoffs,
    events: events.slice(0, 24),
    notes,
    stalled,
    github: { repoUrl: githubRepoUrl },
    requests: readAgentRequests(root),
    agentLabels: agentLabelsMap(),
    agentColors: agentColorsMap(),
    legacy: [...LEGACY_AGENT_IDS],
  };
}

function lastActivityMsForTask(task: TaskState | undefined): number {
  if (!task) return 0;
  let max = 0;
  for (const entry of task.history ?? []) {
    const ms = Date.parse(entry.at);
    if (Number.isFinite(ms) && ms > max) max = ms;
  }
  if (task.claim?.at) {
    const ms = Date.parse(task.claim.at);
    if (Number.isFinite(ms) && ms > max) max = ms;
  }
  if (task.acceptedAt) {
    const ms = Date.parse(task.acceptedAt);
    if (Number.isFinite(ms) && ms > max) max = ms;
  }
  return max;
}

export interface BoardPageServerOptions {
  port: number;
  hostname?: string;
  getData: () => BoardPageData;
  /** Keepalive comment interval for SSE, in ms. */
  heartbeatMs?: number;
  /** Called once with the broadcast function; the broker calls it after each board command. */
  subscribe?: (notify: () => void) => void;
}

/** Default SSE keepalive interval, in ms. */
export const DEFAULT_BOARD_PAGE_HEARTBEAT_MS = 25_000;

/**
 * Bun closes idle connections after 10 s by default, which drops SSE streams
 * between keepalives. Keep the idle window at least twice the heartbeat so the
 * live page stays connected; Bun's maximum is 255 s.
 */
export function pageServerIdleTimeoutSeconds(heartbeatMs: number): number {
  return Math.min(255, Math.max(30, Math.ceil((heartbeatMs * 2) / 1000)));
}

export function startBoardPageServer(options: BoardPageServerOptions): ReturnType<typeof Bun.serve> {
  const hostname = options.hostname ?? '127.0.0.1';
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_BOARD_PAGE_HEARTBEAT_MS;
  const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, chunk: string): void => {
    try {
      controller.enqueue(encoder.encode(chunk));
    } catch {
      clients.delete(controller);
    }
  };
  const broadcast = (): void => {
    const data = `event: update\ndata: {"at":"${new Date().toISOString()}"}\n\n`;
    for (const controller of clients) send(controller, data);
  };
  options.subscribe?.(broadcast);
  const heartbeat = setInterval(() => {
    for (const controller of clients) send(controller, ': keepalive\n\n');
  }, heartbeatMs);
  // Do not keep a short-lived test process alive only for the SSE keepalive.
  if (typeof (heartbeat as { unref?: () => void }).unref === 'function') (heartbeat as { unref: () => void }).unref();

  const server = Bun.serve({
    hostname,
    port: options.port,
    idleTimeout: pageServerIdleTimeoutSeconds(heartbeatMs),
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/api/events') {
        if (req.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
        let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllerRef = controller;
            clients.add(controller);
            controller.enqueue(encoder.encode('retry: 3000\nevent: hello\ndata: {}\n\n'));
          },
          cancel() {
            if (controllerRef) clients.delete(controllerRef);
          },
        });
        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          },
        });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
      }
      const head = req.method === 'HEAD';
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
  // Expose a test/broker hook to push an SSE update manually.
  (server as unknown as { notifyBoard?: () => void }).notifyBoard = broadcast;
  const originalStop = server.stop.bind(server);
  server.stop = ((...args: Parameters<typeof server.stop>) => {
    clearInterval(heartbeat);
    for (const controller of clients) {
      try {
        controller.close();
      } catch {
        // Already closed.
      }
    }
    clients.clear();
    return originalStop(...args);
  }) as typeof server.stop;
  return server;
}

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
    const data = (await res.json()) as { cards?: unknown; accounts?: unknown; counts?: unknown };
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
  const cmd = platform === 'win32' ? ['cmd', '/c', 'start', '', url] : platform === 'darwin' ? ['open', url] : ['xdg-open', url];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const proc = spawn(cmd);
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), options.timeoutMs ?? 4000);
    });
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
  bun run board:server [--port <n>] [--page-port <n>] [--no-open]
  live-board.cmd [--port <n>] [--no-open]

Options:
  --port <n>   Use this port. Default: first free port from 5180 to 5189.
  --no-open    Do not open the page in your browser.
  --help       Show this help.

For live updates from chat commands, run the board server: bun run board:server.
It serves the command API on 5181, this page with SSE on 5180, and mirrors
changed cards to GitHub Issues lazily.`;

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
  const root = options.root ?? BOARD_ROOT;
  const shouldOpen = args.open && options.open !== false;
  const openUrl = options.openUrl ?? openInBrowser;
  const openPage = async (url: string): Promise<void> => {
    if (!shouldOpen) return;
    const opened = await openUrl(url);
    if (opened === false && !options.quiet) console.log(`Could not open a browser. Open this address by hand: ${url}`);
  };
  if (args.port === 0) {
    const server = startBoardPageServer({ port: 0, getData: () => buildBoardPageData(root) });
    options.onServer?.(server);
    const url = boardPageUrl(server.port);
    if (!options.quiet) {
      console.log(`Live board page: ${url}`);
      console.log('Read-only page. Instant updates with the board server; polling fallback every 5 seconds.');
    }
    await openPage(url);
    return 0;
  }
  const startPort = args.port ?? DEFAULT_BOARD_PAGE_PORT;
  const candidates = args.explicitPort ? [startPort] : Array.from({ length: 10 }, (_, index) => startPort + index).filter((port) => port <= 65535);
  for (const candidate of candidates) {
    if (await isLiveBoardPage(candidate)) {
      const url = boardPageUrl(candidate);
      if (!options.quiet) {
        console.log(`Live board page is already running: ${url}`);
        console.log(shouldOpen ? 'Opening it in your browser.' : 'Use it in your browser.');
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
        console.log('Read-only page. Instant updates with the board server; polling fallback every 5 seconds.');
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

const isBoardPageCli = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isBoardPageCli) {
  const code = await runBoardPageCli(process.argv.slice(2));
  if (code !== 0) process.exit(code);
}
