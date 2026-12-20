// Lazy, coalesced GitHub Issues mirror for the local board.
//
// Rules:
// - Local broker state is the operational source of truth.
// - One Issue per card, created/edited only when the card changed.
// - No bulk backfill: cards untouched since the mirror started are ignored.
// - No polling: sync runs only after board commands, debounced and throttled.
// - Failures never block the board; they set an exponential backoff.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BoardState, TaskCard, TaskState } from './board';
import { defaultRunner, parseRepoSlug, runGh, type CommandRunner, type RunnerResult } from './gh';

export const GITHUB_MAP_PATH = '.agents/board/github-map.json';
export const GITHUB_SYNC_DEBOUNCE_MS = 4_000;
export const GITHUB_SYNC_MIN_INTERVAL_MS = 15_000;
export const GITHUB_SYNC_MAX_CARDS_PER_RUN = 2;
export const GITHUB_ISSUE_NOTE_MAX = 280;

export interface GitHubMapEntry {
  issueNumber: number;
  issueUrl: string;
  hash: string;
  closed: boolean;
  updatedAt: string;
}

export interface GitHubMapFailures {
  count: number;
  nextAttemptAt: string | null;
  message?: string;
}

export interface GitHubMap {
  version: 1;
  repo: string;
  startedAt: string;
  cards: Record<string, GitHubMapEntry>;
  failures: GitHubMapFailures;
  lastSyncAt?: string;
}

export function githubMapPath(root: string): string {
  return path.join(root, ...GITHUB_MAP_PATH.split('/'));
}

export function createGitHubMap(startedAt: string, repo = ''): GitHubMap {
  return {
    version: 1,
    repo,
    startedAt,
    cards: {},
    failures: { count: 0, nextAttemptAt: null },
  };
}

export function loadGitHubMapFile(file: string, now = new Date().toISOString()): GitHubMap {
  if (!existsSync(file)) return createGitHubMap(now);
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<GitHubMap>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return createGitHubMap(now);
    return {
      version: 1,
      repo: typeof parsed.repo === 'string' ? parsed.repo : '',
      startedAt: typeof parsed.startedAt === 'string' && Number.isFinite(Date.parse(parsed.startedAt)) ? parsed.startedAt : now,
      cards: parsed.cards && typeof parsed.cards === 'object' && !Array.isArray(parsed.cards) ? (parsed.cards as Record<string, GitHubMapEntry>) : {},
      failures: {
        count: typeof parsed.failures?.count === 'number' && parsed.failures.count >= 0 ? parsed.failures.count : 0,
        nextAttemptAt: typeof parsed.failures?.nextAttemptAt === 'string' ? parsed.failures.nextAttemptAt : null,
        message: typeof parsed.failures?.message === 'string' ? parsed.failures.message : undefined,
      },
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : undefined,
    };
  } catch {
    // A corrupt map must not break the board. Keep a backup and start fresh;
    // existing Issues are found again only when those cards change.
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      // Ignore backup errors.
    }
    return createGitHubMap(now);
  }
}

export function saveGitHubMapFile(file: string, map: GitHubMap): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(map, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

export function loadGitHubMap(root: string, now = new Date().toISOString()): GitHubMap {
  return loadGitHubMapFile(githubMapPath(root), now);
}

export function saveGitHubMap(root: string, map: GitHubMap): void {
  saveGitHubMapFile(githubMapPath(root), map);
}

/**
 * Persist the mirror baseline before any card changes are flushed, so the very
 * first sync pass includes cards changed after the broker started. Returns the
 * existing map when one is already saved (old accepted cards stay ignored).
 */
export function ensureGitHubMap(root: string, startedAt = new Date().toISOString()): GitHubMap {
  const file = githubMapPath(root);
  const map = loadGitHubMapFile(file, startedAt);
  if (!existsSync(file)) saveGitHubMapFile(file, map);
  return map;
}

/** Stable hash of the card fields the Issue mirrors. */
export function cardMirrorHash(card: TaskCard, task: TaskState): string {
  const lastAccepted = [...task.history].reverse().find((entry) => entry.event === 'accepted');
  const payload = {
    id: card.id,
    title: card.title,
    stage: card.stage,
    lane: card.lane,
    status: task.status,
    claimAgent: task.claim?.agent ?? null,
    parked: task.claim?.parked === true,
    prUrl: task.prUrl ?? null,
    acceptedAt: task.acceptedAt ?? null,
    acceptedBy: task.acceptedBy ?? null,
    acceptedNote: lastAccepted?.note ? lastAccepted.note.slice(0, 400) : null,
  };
  return createHash('sha1').update(JSON.stringify(payload)).digest('hex');
}

/** True when the card has any board event at or after the mirror start time. */
export function cardTouchedSince(task: TaskState, sinceIso: string): boolean {
  const since = Date.parse(sinceIso);
  if (!Number.isFinite(since)) return true;
  return task.history.some((entry) => {
    const at = Date.parse(entry.at);
    return Number.isFinite(at) && at >= since;
  });
}

export interface SyncCandidate {
  card: TaskCard;
  task: TaskState;
  existing?: GitHubMapEntry;
  hash: string;
  reason: 'new' | 'changed';
}

/** Cards that need a GitHub Issue create or edit. Never returns untouched legacy cards. */
export function collectSyncCandidates(
  cards: TaskCard[],
  state: BoardState,
  map: GitHubMap,
  options: { since?: string; limit?: number; ignoreBackoff?: boolean } = {},
): SyncCandidate[] {
  const since = options.since ?? map.startedAt;
  const out: SyncCandidate[] = [];
  for (const card of cards) {
    const task = state.tasks[card.id];
    if (!task) continue;
    // Proposed and declined cards stay off GitHub (no Issue) until approved.
    if (task.proposal || task.decline) continue;
    const existing = map.cards[card.id];
    const hash = cardMirrorHash(card, task);
    if (existing) {
      if (existing.hash !== hash) out.push({ card, task, existing, hash, reason: 'changed' });
      continue;
    }
    if (cardTouchedSince(task, since)) out.push({ card, task, hash, reason: 'new' });
  }
  const latest = (candidate: SyncCandidate): number => {
    let max = 0;
    for (const entry of candidate.task.history) {
      const ms = Date.parse(entry.at);
      if (Number.isFinite(ms) && ms > max) max = ms;
    }
    return max;
  };
  out.sort((a, b) => latest(b) - latest(a) || a.card.id.localeCompare(b.card.id));
  const limit = options.limit ?? GITHUB_SYNC_MAX_CARDS_PER_RUN;
  return limit > 0 ? out.slice(0, limit) : out;
}

export function buildIssueTitle(card: TaskCard, task: TaskState): string {
  const prefix = task.status === 'accepted' ? '[completed]' : task.status === 'claimed' ? '[claimed]' : task.status === 'blocked' ? '[blocked]' : '[ready]';
  return `${prefix} ${card.id}: ${card.title}`;
}

export function buildIssueBody(card: TaskCard, task: TaskState, agentLabelFor: (id: string) => string = (id) => id): string {
  const lines: string[] = [];
  lines.push(`<!-- tycoon-card:${card.id} -->`);
  lines.push(`Card: ${card.id} — ${card.title}`);
  lines.push(`Status: **${task.status === 'accepted' ? 'completed' : task.status}**`);
  if (task.claim) {
    lines.push(`Claim: ${agentLabelFor(task.claim.agent)} (\`${task.claim.agent}\`) since ${task.claim.at}${task.claim.parked ? ' — parked' : ''}`);
  }
  if (task.prUrl) lines.push(`PR: ${task.prUrl}`);
  lines.push(`Stage: ${card.stage} | Lane: ${card.lane} | Size: ${card.size}${card.integration ? ' | integration' : ''}`);
  lines.push(`Write paths: ${card.writePaths.map((item) => `\`${item}\``).join(', ')}`);
  lines.push('');
  lines.push('## Acceptance checks');
  lines.push(...card.acceptance.map((check) => `- ${check}`));
  const notes = task.history
    .filter((entry) => entry.note && (entry.event === 'accepted' || entry.event === 'note' || entry.event === 'released' || entry.event === 'reopened' || entry.event === 'parked'))
    .slice(-3);
  if (notes.length > 0) {
    lines.push('');
    lines.push('## Recent board notes');
    for (const entry of notes) {
      const note = entry.note.replace(/\s+/g, ' ').trim().slice(0, GITHUB_ISSUE_NOTE_MAX);
      lines.push(`- ${entry.at} — ${agentLabelFor(entry.agent)} (${entry.event}): ${note}`);
    }
  }
  lines.push('');
  lines.push('_Mirror of the local Tycoon 3D board. The local broker state is the operational source of truth._');
  return `${lines.join('\n')}\n`;
}

export function computeBackoffMs(failureCount: number): number {
  const count = Math.max(1, failureCount);
  const minutes = Math.min(30, 2 ** (count - 1));
  return minutes * 60_000;
}

function isRateLimitError(text: string): boolean {
  return /rate limit|secondary rate|429|abuse detection|too many requests/i.test(text);
}

export interface GitHubSyncOptions {
  root: string;
  cards: TaskCard[];
  state: BoardState;
  /** owner/name; if omitted, read from `git remote get-url origin`. */
  repo?: string;
  runner?: CommandRunner;
  gitRunner?: CommandRunner;
  ghPath?: string | null;
  now?: () => number;
  since?: string;
  /** Baseline for a missing map. The broker persists the map at startup and passes this too. */
  startedAt?: string;
  maxCards?: number;
  mapPath?: string;
  dryRun?: boolean;
}

export interface GitHubSyncResult {
  ok: boolean;
  synced: string[];
  created: string[];
  edited: string[];
  skipped: 'no-repo' | 'backoff' | 'nothing' | 'busy' | 'dry-run' | null;
  error?: string;
  nextAttemptAt?: string | null;
  map: GitHubMap;
}

function resolveRepo(options: GitHubSyncOptions, map: GitHubMap): string {
  if (options.repo && parseRepoSlug(options.repo)) return parseRepoSlug(options.repo)!.slug;
  if (map.repo && parseRepoSlug(map.repo)) return parseRepoSlug(map.repo)!.slug;
  const remote = (options.gitRunner ?? defaultRunner)('git', ['remote', 'get-url', 'origin'], { cwd: options.root });
  if (remote.status === 0) {
    const parsed = parseRepoSlug(remote.stdout);
    if (parsed) return parsed.slug;
  }
  return '';
}

function parseIssueUrl(stdout: string): { url: string; number: number } | null {
  const match = /https:\/\/github\.com\/[^\s]+\/issues\/(\d+)/.exec(stdout);
  if (!match) return null;
  const number = Number.parseInt(match[1], 10);
  if (!Number.isInteger(number) || number < 1) return null;
  return { url: match[0], number };
}

/**
 * Run one throttled sync pass. Never throws for network/API failures: it
 * records them with backoff and returns `ok: false`.
 */
export function runGitHubSync(options: GitHubSyncOptions): GitHubSyncResult {
  const now = options.now ?? Date.now;
  const mapFile = options.mapPath ?? githubMapPath(options.root);
  const atIso = new Date(now()).toISOString();
  const map = loadGitHubMapFile(mapFile, options.startedAt ?? atIso);
  return finishSync(options, map, mapFile, now);
}

function persistMap(mapFile: string, map: GitHubMap): void {
  try {
    saveGitHubMapFile(mapFile, map);
  } catch {
    // Map write failure is non-fatal for the board.
  }
}

function finishSync(options: GitHubSyncOptions, map: GitHubMap, mapFile: string, now: () => number): GitHubSyncResult {
  const at = now();
  const atIso = new Date(at).toISOString();
  const result = (partial: Partial<GitHubSyncResult>): GitHubSyncResult => ({
    ok: true,
    synced: [],
    created: [],
    edited: [],
    skipped: null,
    map,
    ...partial,
  });
  if (map.failures.nextAttemptAt) {
    const next = Date.parse(map.failures.nextAttemptAt);
    if (Number.isFinite(next) && at < next) {
      return result({ ok: false, skipped: 'backoff', error: map.failures.message, nextAttemptAt: map.failures.nextAttemptAt });
    }
  }
  const repo = resolveRepo(options, map);
  if (!repo) {
    if (!options.dryRun) persistMap(mapFile, map);
    return result({ skipped: 'no-repo' });
  }
  map.repo = repo;
  const candidates = collectSyncCandidates(options.cards, options.state, map, {
    since: options.since ?? options.startedAt,
    limit: options.maxCards ?? GITHUB_SYNC_MAX_CARDS_PER_RUN,
  });
  if (candidates.length === 0) {
    if (!options.dryRun) persistMap(mapFile, map);
    return result({ skipped: 'nothing' });
  }
  if (options.dryRun) return result({ skipped: 'dry-run', synced: candidates.map((candidate) => candidate.card.id) });

  const synced: string[] = [];
  const created: string[] = [];
  const edited: string[] = [];
  const ghOpts = { cwd: options.root, runner: options.runner, ghPath: options.ghPath };
  const run = (args: string[]): RunnerResult => runGh(args, ghOpts);
  for (const candidate of candidates) {
    const { card, task, existing } = candidate;
    const title = buildIssueTitle(card, task);
    const body = buildIssueBody(card, task);
    let entry: GitHubMapEntry | undefined = existing ? { ...existing } : undefined;
    try {
      if (entry) {
        const edit = run(['issue', 'edit', String(entry.issueNumber), '--repo', repo, '--title', title, '--body', body]);
        if (edit.status !== 0) throw new Error((edit.stderr || edit.stdout || 'gh issue edit failed').trim());
        if (task.status === 'accepted' && !entry.closed) {
          const close = run(['issue', 'close', String(entry.issueNumber), '--repo', repo]);
          if (close.status !== 0) throw new Error((close.stderr || close.stdout || 'gh issue close failed').trim());
          entry.closed = true;
        } else if (task.status !== 'accepted' && entry.closed) {
          const reopen = run(['issue', 'reopen', String(entry.issueNumber), '--repo', repo]);
          if (reopen.status !== 0) throw new Error((reopen.stderr || reopen.stdout || 'gh issue reopen failed').trim());
          entry.closed = false;
        }
        entry.hash = candidate.hash;
        entry.updatedAt = atIso;
        map.cards[card.id] = entry;
        edited.push(card.id);
      } else {
        const create = run(['issue', 'create', '--repo', repo, '--title', title, '--body', body]);
        if (create.status !== 0) throw new Error((create.stderr || create.stdout || 'gh issue create failed').trim());
        const parsed = parseIssueUrl(create.stdout);
        if (!parsed) throw new Error(`gh issue create returned no issue URL: ${create.stdout.trim().slice(0, 200)}`);
        entry = {
          issueNumber: parsed.number,
          issueUrl: parsed.url,
          hash: candidate.hash,
          closed: task.status === 'accepted',
          updatedAt: atIso,
        };
        if (task.status === 'accepted') {
          const close = run(['issue', 'close', String(parsed.number), '--repo', repo]);
          if (close.status === 0) entry.closed = true;
        }
        map.cards[card.id] = entry;
        created.push(card.id);
      }
      synced.push(card.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      map.failures = {
        count: map.failures.count + 1,
        nextAttemptAt: new Date(at + computeBackoffMs(map.failures.count + 1)).toISOString(),
        message: isRateLimitError(message) ? `GitHub rate limit/abuse guard: ${message}` : message,
      };
      persistMap(mapFile, map);
      return {
        ok: false,
        synced,
        created,
        edited,
        skipped: null,
        error: map.failures.message,
        nextAttemptAt: map.failures.nextAttemptAt,
        map,
      };
    }
  }
  map.failures = { count: 0, nextAttemptAt: null };
  map.lastSyncAt = atIso;
  persistMap(mapFile, map);
  return result({ synced, created, edited });
}

/**
 * Coalesces bursts of board commands into one sync run after a debounce, with
 * a minimum gap between runs. No timers run while the board is idle.
 */
export class GitHubSyncScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private pending = false;
  private lastRunAt = 0;
  private lastResult: GitHubSyncResult | null = null;

  constructor(
    private readonly task: () => GitHubSyncResult | Promise<GitHubSyncResult>,
    private readonly options: { debounceMs?: number; minIntervalMs?: number; now?: () => number } = {},
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  get last(): GitHubSyncResult | null {
    return this.lastResult;
  }

  /** Request a sync soon. Repeated calls coalesce into one pending run. */
  schedule(): void {
    if (this.running) {
      this.pending = true;
      return;
    }
    if (this.timer) return;
    const now = (this.options.now ?? Date.now)();
    const debounce = this.options.debounceMs ?? GITHUB_SYNC_DEBOUNCE_MS;
    const minInterval = this.options.minIntervalMs ?? GITHUB_SYNC_MIN_INTERVAL_MS;
    const wait = Math.max(debounce, this.lastRunAt ? Math.max(0, this.lastRunAt + minInterval - now) : 0);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, wait);
  }

  async flush(): Promise<GitHubSyncResult | null> {
    if (this.running) {
      this.pending = true;
      return null;
    }
    this.running = true;
    this.pending = false;
    try {
      const result = await this.task();
      this.lastResult = result;
      this.lastRunAt = (this.options.now ?? Date.now)();
      return result;
    } catch (error) {
      this.lastResult = {
        ok: false,
        synced: [],
        created: [],
        edited: [],
        skipped: null,
        error: error instanceof Error ? error.message : String(error),
        map: createGitHubMap(new Date().toISOString()),
      };
      this.lastRunAt = (this.options.now ?? Date.now)();
      return this.lastResult;
    } finally {
      this.running = false;
      if (this.pending) {
        this.pending = false;
        this.schedule();
      }
    }
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = false;
  }
}

// Open PR cache for the live board "Review & merge" column.
// One cheap `gh pr list` call per minute (never a poll loop in the page), cached
// in an ignored file so the read-only page builder needs no network access.
export const OPEN_PRS_PATH = '.agents/board/open-prs.json';
export const OPEN_PRS_MAX = 100;

export interface OpenPrEntry {
  number: number;
  title: string;
  headRefName: string;
}

export interface OpenPrsFile {
  version: 1;
  repo: string;
  updatedAt: string;
  prs: OpenPrEntry[];
}

export function openPrsPath(root: string): string {
  return path.join(root, ...OPEN_PRS_PATH.split('/'));
}

/** Parse `gh pr list --json number,title,headRefName` output. Returns null on bad JSON. */
export function parseOpenPrsJson(stdout: string): OpenPrEntry[] | null {
  try {
    const parsed = JSON.parse(stdout) as unknown;
    if (!Array.isArray(parsed)) return null;
    const out: OpenPrEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const row = item as { number?: unknown; title?: unknown; headRefName?: unknown };
      const number = typeof row.number === 'number' ? row.number : Number.parseInt(String(row.number ?? ''), 10);
      if (!Number.isInteger(number) || number < 1) continue;
      out.push({
        number,
        title: typeof row.title === 'string' ? row.title.slice(0, 200) : '',
        headRefName: typeof row.headRefName === 'string' ? row.headRefName.slice(0, 200) : '',
      });
    }
    return out;
  } catch {
    return null;
  }
}

/** Load the ignored open-PR cache. Returns null when missing or unreadable. */
export function loadOpenPrs(root: string): OpenPrsFile | null {
  const file = openPrsPath(root);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<OpenPrsFile>;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || !Array.isArray(parsed.prs)) return null;
    const prs = parseOpenPrsJson(JSON.stringify(parsed.prs)) ?? [];
    return {
      version: 1,
      repo: typeof parsed.repo === 'string' ? parsed.repo : '',
      updatedAt: typeof parsed.updatedAt === 'string' && Number.isFinite(Date.parse(parsed.updatedAt)) ? parsed.updatedAt : '',
      prs,
    };
  } catch {
    return null;
  }
}

export interface RefreshOpenPrsOptions {
  root: string;
  repo?: string;
  runner?: CommandRunner;
  gitRunner?: CommandRunner;
  ghPath?: string | null;
  now?: () => number;
  max?: number;
}

export interface RefreshOpenPrsResult {
  ok: boolean;
  skipped: 'no-repo' | 'error' | null;
  count: number;
  updatedAt?: string;
  error?: string;
}

function resolveOpenPrsRepo(options: RefreshOpenPrsOptions): string {
  if (options.repo && parseRepoSlug(options.repo)) return parseRepoSlug(options.repo)!.slug;
  const existing = loadOpenPrs(options.root);
  if (existing?.repo && parseRepoSlug(existing.repo)) return parseRepoSlug(existing.repo)!.slug;
  const map = loadGitHubMap(options.root);
  if (map.repo && parseRepoSlug(map.repo)) return parseRepoSlug(map.repo)!.slug;
  const remote = (options.gitRunner ?? defaultRunner)('git', ['remote', 'get-url', 'origin'], { cwd: options.root });
  if (remote.status === 0) {
    const parsed = parseRepoSlug(remote.stdout);
    if (parsed) return parsed.slug;
  }
  return '';
}

/** Refresh the open-PR cache with one `gh pr list` call. Never throws for API failures. */
export function refreshOpenPrs(options: RefreshOpenPrsOptions): RefreshOpenPrsResult {
  const now = options.now ?? Date.now;
  const repo = resolveOpenPrsRepo(options);
  if (!repo) return { ok: false, skipped: 'no-repo', count: 0 };
  const limit = Math.max(1, options.max ?? OPEN_PRS_MAX);
  const res = runGh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', 'number,title,headRefName'], {
    cwd: options.root,
    runner: options.runner,
    ghPath: options.ghPath,
  });
  if (res.status !== 0) {
    return { ok: false, skipped: 'error', count: 0, error: (res.stderr || res.stdout || 'gh pr list failed').trim().slice(0, 300) };
  }
  const prs = parseOpenPrsJson(res.stdout);
  if (!prs) return { ok: false, skipped: 'error', count: 0, error: 'gh pr list returned unexpected JSON' };
  const file: OpenPrsFile = { version: 1, repo, updatedAt: new Date(now()).toISOString(), prs };
  try {
    const target = openPrsPath(options.root);
    mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
    renameSync(tmp, target);
  } catch (error) {
    return { ok: false, skipped: 'error', count: 0, error: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true, skipped: null, count: prs.length, updatedAt: file.updatedAt };
}
