// Workflow v5 card definitions, cards.lock.json golden file, freeze rules and
// v5 authoring rules (C3).
//
// Card files hold the definition only; the coordinator DB owns status and
// epochs. The parser and renderer round-trip every v4 card file byte for byte
// so the lock file is a true golden file: any change to a card file shows up
// as a lock diff until the lock is explicitly regenerated.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { MAX_SCOPE_FILES } from './contract';
import {
  foldPath,
  globToRegExp,
  isGlob,
  pathsOverlap,
  protectedGatePatternsIn,
  scopeDigest,
  sha256Hex,
  validateScopePattern,
} from './paths';

export const CARDS_LOCK_VERSION = 1;

export interface CardDefinition {
  id: string;
  title: string;
  stage: number;
  lane: string;
  size: string;
  /** Undefined when the card file has no `planned:` line (round-trip keeps it absent). */
  planned?: boolean;
  deps: string[];
  writePaths: string[];
  acceptance: string[];
  integration: boolean;
  seed: boolean;
  sweep: boolean;
  file: string;
  /** Everything after the closing frontmatter fence, byte for byte. */
  body: string;
  /** SHA-256 of the exact source bytes. */
  sha256: string;
}

const KNOWN_KEYS = new Set([
  'id',
  'title',
  'stage',
  'lane',
  'size',
  'planned',
  'deps',
  'write_paths',
  'acceptance',
  'integration',
  'seed',
  'sweep',
]);

const REQUIRED_KEYS = ['id', 'title', 'stage', 'lane', 'size', 'deps', 'write_paths', 'acceptance'] as const;

function unquote(raw: string): string {
  const text = raw.trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return text.slice(1, -1);
  }
  return text;
}

function parseInlineList(raw: string, label: string, key: string): string[] {
  const text = raw.trim();
  if (!text.startsWith('[') || !text.endsWith(']')) {
    throw new Error(`${label}: ${key} must be an inline list like [A, B] or a block list`);
  }
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  const items = inner.split(',').map((part) => unquote(part));
  if (items.some((item) => item.length === 0)) throw new Error(`${label}: ${key} has an empty list item`);
  return items;
}

/** Parse one card file (frontmatter + body). Strict LF-only format for exact round-trips. */
export function parseCardDefinition(text: string, file = ''): CardDefinition {
  const label = file || 'card';
  if (typeof text !== 'string' || text.length === 0) throw new Error(`${label}: empty card file`);
  if (text.includes('\r')) throw new Error(`${label}: CRLF line endings are not allowed`);
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!match) throw new Error(`${label}: missing frontmatter block`);
  const body = text.slice(match[0].length);
  const rawValues = new Map<string, string | string[]>();
  const blockKeys = new Set<string>();
  let blockKey: string | null = null;

  for (const line of match[1]!.split('\n')) {
    if (!line.trim()) throw new Error(`${label}: blank line in frontmatter`);
    const item = /^\s{2}-\s+(.*)$/.exec(line);
    if (item) {
      if (!blockKey) throw new Error(`${label}: list item without a list key: ${line}`);
      (rawValues.get(blockKey) as string[]).push(unquote(item[1]!));
      continue;
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_]*):[ \t]*(.*)$/.exec(line);
    if (!kv) throw new Error(`${label}: cannot parse frontmatter line: ${line}`);
    const key = kv[1]!;
    const value = kv[2]!.trim();
    if (!KNOWN_KEYS.has(key)) throw new Error(`${label}: unknown frontmatter field ${key}`);
    if (rawValues.has(key)) throw new Error(`${label}: duplicate frontmatter field ${key}`);
    if (value === '') {
      rawValues.set(key, []);
      blockKeys.add(key);
      blockKey = key;
    } else if (key === 'deps') {
      rawValues.set(key, parseInlineList(value, label, key));
      blockKey = null;
    } else {
      rawValues.set(key, value);
      blockKey = null;
    }
  }

  for (const key of REQUIRED_KEYS) {
    if (!rawValues.has(key)) throw new Error(`${label}: missing frontmatter field ${key}`);
  }
  if (blockKeys.has('deps')) throw new Error(`${label}: deps must be an inline list`);

  const scalar = (key: string): string => {
    const value = rawValues.get(key);
    if (typeof value !== 'string') throw new Error(`${label}: ${key} must be a single value`);
    return value;
  };
  const list = (key: string): string[] => {
    const value = rawValues.get(key);
    if (!Array.isArray(value)) throw new Error(`${label}: ${key} must be a list`);
    return value;
  };
  const bool = (key: string, fallback?: boolean): boolean | undefined => {
    if (!rawValues.has(key)) return fallback;
    const value = scalar(key);
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw new Error(`${label}: ${key} must be true or false`);
  };
  const stageRaw = scalar('stage');
  if (!/^-?\d+$/.test(stageRaw)) throw new Error(`${label}: stage must be an integer`);
  const planned = bool('planned', undefined);
  const integration = bool('integration', false) as boolean;
  const seed = bool('seed', false) as boolean;
  const sweep = bool('sweep', false) as boolean;
  const card: CardDefinition = {
    id: unquote(scalar('id')),
    title: unquote(scalar('title')),
    stage: Number(stageRaw),
    lane: unquote(scalar('lane')),
    size: unquote(scalar('size')),
    ...(planned === undefined ? {} : { planned }),
    deps: list('deps'),
    writePaths: list('write_paths'),
    acceptance: list('acceptance'),
    integration,
    seed,
    sweep,
    file,
    body,
    sha256: sha256Hex(text),
  };
  return card;
}

/** Canonical frontmatter + preserved body. parse -> render reproduces the original bytes. */
export function renderCardDefinition(card: CardDefinition): string {
  const lines: string[] = ['---', `id: ${card.id}`, `title: ${card.title}`, `stage: ${card.stage}`, `lane: ${card.lane}`, `size: ${card.size}`];
  if (card.planned !== undefined) lines.push(`planned: ${card.planned}`);
  lines.push(`deps: [${card.deps.join(', ')}]`);
  lines.push('write_paths:', ...card.writePaths.map((entry) => `  - ${entry}`));
  lines.push('acceptance:', ...card.acceptance.map((entry) => `  - ${entry}`));
  if (card.integration) lines.push('integration: true');
  if (card.seed) lines.push('seed: true');
  if (card.sweep) lines.push('sweep: true');
  lines.push('---', '');
  return `${lines.join('\n')}${card.body}`;
}

export function cardFilesIn(backlogDir: string): string[] {
  return readdirSync(backlogDir)
    .filter((file) => file.endsWith('.md'))
    .sort();
}

export function loadCardDefinitions(backlogDir: string): CardDefinition[] {
  return cardFilesIn(backlogDir).map((file) => parseCardDefinition(readFileSync(path.join(backlogDir, file), 'utf8'), file));
}

/** Basic definition shape checks (independent of scope rules). */
export function definitionIssues(card: CardDefinition): string[] {
  const errors: string[] = [];
  if (!/^[A-Z]+-\d{3}$/.test(card.id)) errors.push(`id ${card.id || '(empty)'} must match LANE-000`);
  if (card.file && card.file !== `${card.id}.md`) errors.push(`filename ${card.file} must be ${card.id}.md`);
  if (!card.title.trim()) errors.push('title is empty');
  if (!Number.isInteger(card.stage) || card.stage < 0 || card.stage > 4) errors.push('stage must be 0..4');
  if (!['S', 'M', 'L'].includes(card.size)) errors.push('size must be S, M, or L');
  if (!card.lane.trim()) errors.push('lane is empty');
  if (card.writePaths.length === 0) errors.push('write_paths is empty');
  if (card.acceptance.length === 0) errors.push('acceptance is empty');
  const seen = new Set<string>();
  for (const dep of card.deps) {
    if (!/^[A-Z]+-\d{3}$/.test(dep)) errors.push(`dependency ${dep} must match LANE-000`);
    if (dep === card.id) errors.push('depends on itself');
    if (seen.has(dep)) errors.push(`duplicate dependency ${dep}`);
    seen.add(dep);
  }
  return errors;
}

// ---------------------------------------------------------------------------
// cards.lock.json (golden file)
// ---------------------------------------------------------------------------

export interface CardsLockEntry {
  sha256: string;
  scope_digest: string;
}

export interface CardsLock {
  version: 1;
  card_count: number;
  cards: Record<string, CardsLockEntry>;
}

export function buildCardsLock(cards: readonly CardDefinition[]): CardsLock {
  const sorted = [...cards].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const map: Record<string, CardsLockEntry> = {};
  for (const card of sorted) {
    map[card.id] = { sha256: card.sha256, scope_digest: scopeDigest(card.writePaths) };
  }
  return { version: CARDS_LOCK_VERSION, card_count: sorted.length, cards: map };
}

export function serializeCardsLock(lock: CardsLock): string {
  const sortedCards: Record<string, CardsLockEntry> = {};
  for (const id of Object.keys(lock.cards).sort()) {
    const entry = lock.cards[id]!;
    sortedCards[id] = { sha256: entry.sha256, scope_digest: entry.scope_digest };
  }
  return `${JSON.stringify({ version: lock.version, card_count: lock.card_count, cards: sortedCards }, null, 2)}\n`;
}

export function parseCardsLock(text: string): CardsLock {
  const raw = JSON.parse(text) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('cards.lock.json must be a JSON object');
  const obj = raw as Record<string, unknown>;
  if (obj.version !== CARDS_LOCK_VERSION) throw new Error(`cards.lock.json version must be ${CARDS_LOCK_VERSION}`);
  if (typeof obj.card_count !== 'number' || !Number.isInteger(obj.card_count) || obj.card_count < 0) {
    throw new Error('cards.lock.json card_count must be a non-negative integer');
  }
  const cardsRaw = obj.cards;
  if (!cardsRaw || typeof cardsRaw !== 'object' || Array.isArray(cardsRaw)) throw new Error('cards.lock.json cards must be an object');
  const cards: Record<string, CardsLockEntry> = {};
  for (const [id, value] of Object.entries(cardsRaw as Record<string, unknown>)) {
    if (!/^[A-Z]+-\d{3}$/.test(id)) throw new Error(`cards.lock.json has an invalid card id ${id}`);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`cards.lock.json entry ${id} must be an object`);
    const entry = value as Record<string, unknown>;
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) throw new Error(`cards.lock.json entry ${id} has an invalid sha256`);
    if (typeof entry.scope_digest !== 'string' || !/^[0-9a-f]{64}$/.test(entry.scope_digest)) {
      throw new Error(`cards.lock.json entry ${id} has an invalid scope_digest`);
    }
    cards[id] = { sha256: entry.sha256, scope_digest: entry.scope_digest };
  }
  if (Object.keys(cards).length !== obj.card_count) throw new Error('cards.lock.json card_count does not match the number of cards');
  return { version: CARDS_LOCK_VERSION, card_count: obj.card_count, cards };
}

export interface CardsLockDiff {
  card_id: string;
  kind: 'added' | 'removed' | 'modified';
  lock_sha256?: string;
  current_sha256?: string;
}

export function verifyCardsLock(
  cards: readonly CardDefinition[],
  lock: CardsLock,
): { ok: boolean; diffs: CardsLockDiff[]; current_count: number; lock_count: number } {
  const current = new Map(cards.map((card) => [card.id, card]));
  const diffs: CardsLockDiff[] = [];
  for (const card of cards) {
    const locked = lock.cards[card.id];
    if (!locked) diffs.push({ card_id: card.id, kind: 'added', current_sha256: card.sha256 });
    else if (locked.sha256 !== card.sha256) {
      diffs.push({ card_id: card.id, kind: 'modified', lock_sha256: locked.sha256, current_sha256: card.sha256 });
    }
  }
  for (const id of Object.keys(lock.cards)) {
    if (!current.has(id)) diffs.push({ card_id: id, kind: 'removed', lock_sha256: lock.cards[id]!.sha256 });
  }
  diffs.sort((a, b) => (a.card_id < b.card_id ? -1 : a.card_id > b.card_id ? 1 : 0));
  return { ok: diffs.length === 0, diffs, current_count: cards.length, lock_count: lock.card_count };
}

// ---------------------------------------------------------------------------
// Freeze rules
// ---------------------------------------------------------------------------

/** States that freeze a card definition while work is in flight (PLAN 5.1, 5.5). */
export const ACTIVE_CARD_STATUSES: readonly string[] = Object.freeze([
  'claimed',
  'submitting',
  'in_review',
  'queued',
  'landing',
  'changes',
]);

export type FreezeRule = 'CARD_FROZEN' | 'ACCEPTED_IMMUTABLE';

export interface FreezeViolation {
  card_id: string;
  kind: CardsLockDiff['kind'];
  status: string;
  rule: FreezeRule;
}

/**
 * Freeze rules:
 * - a modified or removed card that is active (claimed/submitting/in_review/
 *   queued/landing/changes) is frozen: CARD_FROZEN;
 * - a modified or removed accepted card is immutable: ACCEPTED_IMMUTABLE
 *   (accepted cards never reopen; new work uses a new card);
 * - added cards and changes to ready/blocked/unknown-status cards are allowed
 *   but still need an explicit lock update (no silent drift).
 */
export function freezeViolations(diffs: readonly CardsLockDiff[], statuses: Readonly<Record<string, string>>): FreezeViolation[] {
  const out: FreezeViolation[] = [];
  for (const diff of diffs) {
    if (diff.kind === 'added') continue;
    const status = statuses[diff.card_id] ?? '';
    if (status === 'accepted') {
      out.push({ card_id: diff.card_id, kind: diff.kind, status, rule: 'ACCEPTED_IMMUTABLE' });
    } else if (ACTIVE_CARD_STATUSES.includes(status)) {
      out.push({ card_id: diff.card_id, kind: diff.kind, status, rule: 'CARD_FROZEN' });
    }
  }
  return out;
}

/** Accepted cards never reopen; new work uses a new card. */
export function canReopenCard(status: string): boolean {
  return status !== 'accepted';
}

/** Read statuses from a v4 board state ({tasks:{id:{status}}}) or a baseline snapshot ({tasks:{id:"status"}}). */
export function statusesFromBoardState(raw: unknown): Record<string, string> {
  const tasks = (raw as { tasks?: unknown } | null)?.tasks;
  if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) throw new Error('board state has no tasks object');
  const statuses: Record<string, string> = {};
  for (const [id, task] of Object.entries(tasks as Record<string, unknown>)) {
    const status = typeof task === 'string' ? task : (task as { status?: unknown } | null)?.status;
    if (typeof status === 'string') statuses[id] = status;
  }
  return statuses;
}

// ---------------------------------------------------------------------------
// v5 authoring rules
// ---------------------------------------------------------------------------

export type AuthoringIssueCode =
  | 'INVALID_PATH'
  | 'GATE_PATH_PROTECTED'
  | 'DUPLICATE_FOLD'
  | 'FORBIDDEN_WRITE_PREFIX'
  | 'EXPLICIT_FILES_REQUIRED'
  | 'TEST_GLOB'
  | 'GLOB_ON_EXISTING_DIR'
  | 'NEEDS_SWEEP'
  | 'CASE_COLLISION';

export interface AuthoringIssue {
  card_id: string;
  code: AuthoringIssueCode;
  pattern?: string;
  detail: string;
  covered_files?: number;
}

/** Card scope may never cover these read-only areas. */
export const FORBIDDEN_SCOPE_PREFIXES: readonly string[] = Object.freeze(['docs/backlog', '.agents/board', 'src/generated']);

function overlapsPrefix(pattern: string, prefix: string): boolean {
  const folded = foldPath(pattern);
  const fp = foldPath(prefix);
  if (folded === fp || folded.startsWith(`${fp}/`)) return true;
  if (isGlob(folded)) {
    try {
      if (globToRegExp(pattern).test(`${fp}/x`)) return true;
    } catch {
      // Invalid patterns are reported separately.
    }
  }
  return false;
}

/** Tracked files covered by a card scope (folded, glob-aware; literal paths match exactly). */
export function coveredFiles(card: Pick<CardDefinition, 'writePaths'>, trackedFiles: readonly string[]): string[] {
  const patterns = card.writePaths.map((pattern) => {
    const folded = foldPath(pattern);
    return { folded, glob: isGlob(folded), test: isGlob(folded) ? globToRegExp(pattern) : null };
  });
  const covered = new Set<string>();
  for (const file of trackedFiles) {
    const key = foldPath(file);
    for (const pattern of patterns) {
      if (pattern.glob) {
        if (pattern.test!.test(key)) covered.add(key);
      } else if (pattern.folded === key) {
        covered.add(key);
      }
    }
  }
  return [...covered].sort();
}

/**
 * v5 scope-shape rules (PLAN 5.5). Returns issues; never edits the card.
 * - non-integration cards list explicit files (no globs);
 * - integration globs only for new directories with no tracked files;
 * - test files named explicitly (no globs under tests/**);
 * - <= 20 covered tracked files, or sweep: true (reported as NEEDS_SWEEP);
 * - no protected gate paths, no invalid paths, no duplicate folded paths,
 *   no read-only prefixes, no new path that case-folds equal to a tracked path.
 */
export function validateAuthoring(card: CardDefinition, opts: { trackedFiles: readonly string[] }): AuthoringIssue[] {
  const issues: AuthoringIssue[] = [];
  const tracked = opts.trackedFiles;
  const foldedKeys: string[] = [];
  const keySet = new Set<string>();
  const exact = new Set<string>();
  const byFold = new Map<string, string[]>();
  for (const file of tracked) {
    exact.add(file);
    const key = foldPath(file);
    if (!keySet.has(key)) {
      keySet.add(key);
      foldedKeys.push(key);
    }
    const list = byFold.get(key) ?? [];
    list.push(file);
    byFold.set(key, list);
  }

  const seenFolded = new Set<string>();
  const coverage = new Set<string>();
  for (const pattern of card.writePaths) {
    const invalid = validateScopePattern(pattern);
    if (invalid) {
      issues.push({ card_id: card.id, code: 'INVALID_PATH', pattern, detail: invalid });
      continue;
    }
    const folded = foldPath(pattern);
    if (seenFolded.has(folded)) {
      issues.push({ card_id: card.id, code: 'DUPLICATE_FOLD', pattern, detail: `scope repeats ${pattern} after case folding` });
      continue;
    }
    seenFolded.add(folded);
    const protectedHits = protectedGatePatternsIn([pattern]);
    if (protectedHits.length > 0) {
      issues.push({
        card_id: card.id,
        code: 'GATE_PATH_PROTECTED',
        pattern,
        detail: `${pattern} overlaps protected gate path ${protectedHits[0]}`,
      });
    }
    for (const prefix of FORBIDDEN_SCOPE_PREFIXES) {
      if (overlapsPrefix(pattern, prefix)) {
        issues.push({ card_id: card.id, code: 'FORBIDDEN_WRITE_PREFIX', pattern, detail: `${pattern} covers read-only area ${prefix}` });
      }
    }
    if (isGlob(folded)) {
      if (!card.integration) {
        issues.push({
          card_id: card.id,
          code: 'EXPLICIT_FILES_REQUIRED',
          pattern,
          detail: `${pattern} uses a glob; non-integration cards must list explicit files`,
        });
      } else {
        if (folded.startsWith('tests/')) {
          issues.push({ card_id: card.id, code: 'TEST_GLOB', pattern, detail: `${pattern}: name test files explicitly; no globs under tests/` });
        }
        const wildcard = folded.search(/[*?]/);
        const head = folded.slice(0, wildcard);
        const slash = head.lastIndexOf('/');
        const dirPrefix = slash < 0 ? '' : head.slice(0, slash + 1);
        const hasTracked = dirPrefix === '' ? foldedKeys.length > 0 : foldedKeys.some((key) => key.startsWith(dirPrefix));
        if (hasTracked) {
          issues.push({
            card_id: card.id,
            code: 'GLOB_ON_EXISTING_DIR',
            pattern,
            detail: `${pattern}: glob is allowed only for a directory with no existing tracked files`,
          });
        }
      }
      const regex = globToRegExp(pattern);
      for (const key of foldedKeys) if (regex.test(key)) coverage.add(key);
    } else {
      if (keySet.has(folded)) coverage.add(folded);
      if (!exact.has(pattern)) {
        const originals = byFold.get(folded);
        const other = originals?.find((name) => name !== pattern);
        if (other) {
          issues.push({
            card_id: card.id,
            code: 'CASE_COLLISION',
            pattern,
            detail: `${pattern} case-folds equal to tracked path ${other}`,
          });
        }
      }
    }
  }

  if (coverage.size > MAX_SCOPE_FILES && !card.sweep) {
    issues.push({
      card_id: card.id,
      code: 'NEEDS_SWEEP',
      covered_files: coverage.size,
      detail: `covers ${coverage.size} tracked files (cap ${MAX_SCOPE_FILES}); split the card or set sweep: true with taskmaster approval`,
    });
  }
  return issues;
}

export interface CardsImportResult {
  cards: CardDefinition[];
  lock: CardsLock;
  lock_text: string;
  diffs: CardsLockDiff[];
  frozen: FreezeViolation[];
  definition_errors: Array<{ card_id: string; file: string; errors: string[] }>;
  issues: AuthoringIssue[];
}

/** Load all cards, build the lock, compare it with the old lock, apply freeze rules, and report authoring issues. */
export function importCards(opts: {
  backlogDir: string;
  trackedFiles: readonly string[];
  lockText?: string | null;
  statuses?: Readonly<Record<string, string>>;
}): CardsImportResult {
  const cards = loadCardDefinitions(opts.backlogDir);
  const seen = new Set<string>();
  const definition_errors: CardsImportResult['definition_errors'] = [];
  for (const card of cards) {
    const errors = definitionIssues(card);
    if (seen.has(card.id)) errors.push(`duplicate card id ${card.id}`);
    seen.add(card.id);
    if (errors.length > 0) definition_errors.push({ card_id: card.id, file: card.file, errors });
  }
  const lock = buildCardsLock(cards);
  const lock_text = serializeCardsLock(lock);
  const oldLock = opts.lockText == null ? { version: CARDS_LOCK_VERSION as const, card_count: 0, cards: {} } : parseCardsLock(opts.lockText);
  const verification = verifyCardsLock(cards, oldLock);
  const frozen = freezeViolations(verification.diffs, opts.statuses ?? {});
  const issues = cards.flatMap((card) => validateAuthoring(card, { trackedFiles: opts.trackedFiles }));
  return { cards, lock, lock_text, diffs: verification.diffs, frozen, definition_errors, issues };
}
