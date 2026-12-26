// Reviewer pool-work helpers (C7): canonical card draft content, authoring
// validation, unlock counts, and lock rebuilds for card sync. Pure functions;
// the Coordinator keeps state and role checks in core.ts.

import {
  definitionIssues,
  parseCardDefinition,
  renderCardDefinition,
  serializeCardsLock,
  validateAuthoring,
  type CardDefinition,
  type CardsLock,
} from './cards';
import { CoordinatorError } from './contract';
import { foldPath, globToRegExp, isGlob, scopeDigest } from './paths';

export const DRAFT_STATES = ['proposed', 'approved', 'rejected', 'synced', 'withdrawn'] as const;

export const MAX_DRAFT_BYTES = 64 * 1024;
export const CARD_ID_RE = /^[A-Z]+-\d{3}$/;

export interface CardDraftFields {
  card_id?: string;
  id?: string;
  title?: string;
  stage?: number;
  lane?: string;
  size?: string;
  planned?: boolean;
  deps?: string[];
  write_paths?: string[];
  acceptance?: string[];
  integration?: boolean;
  seed?: boolean;
  sweep?: boolean;
  body?: string;
}

export interface ValidatedDraft {
  definition: CardDefinition;
  content: string;
  sha256: string;
  scope_digest: string;
}

export interface LockEntry {
  card_id: string;
  sha256: string;
  scope_digest: string;
}

export interface WritePathOverlap {
  mine: string;
  theirs: string;
  /** The concrete shared path, or both patterns when both sides are globs. */
  shared: string;
}

function scopePathCovers(pattern: string, file: string): boolean {
  const foldedPattern = foldPath(pattern);
  const foldedFile = foldPath(file);
  if (!isGlob(foldedPattern)) return foldedFile === foldedPattern || foldedFile.startsWith(`${foldedPattern}/`);
  return globToRegExp(pattern).test(foldedFile);
}

function scopeStaticPrefix(pattern: string): string {
  const folded = foldPath(pattern);
  const wildcard = folded.search(/[*?]/);
  const prefix = wildcard === -1 ? folded : folded.slice(0, wildcard);
  return prefix.replace(/\/+$/, '');
}

/** Same overlap rule as board verify: equal paths, one path covering the other, or glob coverage. */
function scopePathsOverlap(a: string, b: string): boolean {
  const pa = foldPath(a);
  const pb = foldPath(b);
  if (pa === pb) return true;
  const ga = isGlob(pa);
  const gb = isGlob(pb);
  if (!ga && !gb) return pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`);
  if (ga && !gb) {
    if (scopePathCovers(pa, pb)) return true;
    const sa = scopeStaticPrefix(pa);
    return sa === pb || sa.startsWith(`${pb}/`);
  }
  if (!ga && gb) {
    if (scopePathCovers(pb, pa)) return true;
    const sb = scopeStaticPrefix(pb);
    return sb === pa || sb.startsWith(`${pa}/`);
  }
  const sa = scopeStaticPrefix(pa);
  const sb = scopeStaticPrefix(pb);
  if (sa === sb) return true;
  if (sa.startsWith(`${sb}/`) || sb.startsWith(`${sa}/`)) return true;
  return scopePathCovers(pa, sb) || scopePathCovers(pb, sa);
}

/**
 * First overlapping write-path pair between two scopes, using the board verify
 * overlap rule (equal path, one path covering the other, or glob coverage).
 * Used by pool approve to reject a non-integration draft that overlaps a
 * non-integration card or open draft.
 */
export function findWritePathOverlap(mine: readonly string[], theirs: readonly string[]): WritePathOverlap | null {
  for (const a of mine) {
    for (const b of theirs) {
      if (!scopePathsOverlap(a, b)) continue;
      const aGlob = isGlob(foldPath(a));
      const bGlob = isGlob(foldPath(b));
      let shared: string;
      if (!aGlob && !bGlob) shared = a.length >= b.length ? a : b;
      else if (!aGlob) shared = a;
      else if (!bGlob) shared = b;
      else shared = a === b ? a : `${a} and ${b}`;
      return { mine: a, theirs: b, shared };
    }
  }
  return null;
}

function textField(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CoordinatorError('INVALID_REQUEST', `${name} must be a non-empty string`);
  }
  return value.trim();
}

function lineField(value: unknown, name: string): string {
  const text = textField(value, name);
  if (/[\r\n]/.test(text)) throw new CoordinatorError('INVALID_REQUEST', `${name} must be one line`);
  return text;
}

function stringList(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    throw new CoordinatorError('INVALID_REQUEST', `${name} must be a list of non-empty strings`);
  }
  return (value as string[]).map((item) => item.trim());
}

/** Render canonical card file content from structured fields. */
export function renderCardContent(input: CardDraftFields): string {
  const id = textField(input.card_id ?? input.id, 'card_id');
  if (!CARD_ID_RE.test(id)) throw new CoordinatorError('INVALID_REQUEST', 'card_id must match LANE-000');
  const title = lineField(input.title, 'title');
  const stage = Number(input.stage);
  if (!Number.isInteger(stage) || stage < 0 || stage > 4) throw new CoordinatorError('INVALID_REQUEST', 'stage must be an integer 0..4');
  const lane = lineField(input.lane, 'lane');
  const size = textField(input.size, 'size');
  if (!['S', 'M', 'L'].includes(size)) throw new CoordinatorError('INVALID_REQUEST', 'size must be S, M, or L');
  const deps = input.deps === undefined ? [] : stringList(input.deps, 'deps');
  for (const dep of deps) {
    if (!CARD_ID_RE.test(dep)) throw new CoordinatorError('INVALID_REQUEST', `dependency ${dep} must match LANE-000`);
  }
  const writePaths = stringList(input.write_paths, 'write_paths');
  const acceptance = stringList(input.acceptance, 'acceptance');
  const body = input.body === undefined ? `\n# ${title}\n` : String(input.body);
  // Reuse the canonical renderer so draft files always match card file bytes.
  return renderCardDefinition({
    id,
    title,
    stage,
    lane,
    size,
    ...(input.planned === undefined ? {} : { planned: input.planned }),
    deps,
    writePaths,
    acceptance,
    integration: input.integration === true,
    seed: input.seed === true,
    sweep: input.sweep === true,
    file: '',
    body,
    sha256: '',
  });
}

/**
 * Validate one card file draft with the v5 definition and authoring rules.
 * Protected gate paths fail with GATE_PATH_PROTECTED; other scope-shape issues
 * fail with SCOPE_VIOLATION so a reviewer sees every problem at once.
 */
export function validateDraftContent(raw: string, trackedFiles: readonly string[] = []): ValidatedDraft {
  if (typeof raw !== 'string' || raw.length === 0) throw new CoordinatorError('INVALID_REQUEST', 'card content is required');
  if (raw.length > MAX_DRAFT_BYTES) throw new CoordinatorError('INVALID_REQUEST', `card draft is larger than ${MAX_DRAFT_BYTES} bytes`);
  let parsed: CardDefinition;
  try {
    const first = parseCardDefinition(raw, '');
    parsed = parseCardDefinition(raw, `${first.id}.md`);
  } catch (error) {
    throw new CoordinatorError('INVALID_REQUEST', `invalid card definition: ${error instanceof Error ? error.message : String(error)}`);
  }
  const definitionProblems = definitionIssues(parsed);
  if (definitionProblems.length > 0) {
    throw new CoordinatorError('INVALID_REQUEST', `invalid card definition: ${definitionProblems.join('; ')}`);
  }
  const issues = validateAuthoring(parsed, { trackedFiles });
  if (issues.length > 0) {
    const gateIssues = issues.filter((issue) => issue.code === 'GATE_PATH_PROTECTED');
    if (gateIssues.length > 0) {
      throw new CoordinatorError('GATE_PATH_PROTECTED', gateIssues.map((issue) => issue.detail).join('; '), { issues: gateIssues });
    }
    throw new CoordinatorError('SCOPE_VIOLATION', issues.map((issue) => `${issue.code}: ${issue.detail}`).join('; '), { issues });
  }
  return { definition: parsed, content: raw, sha256: parsed.sha256, scope_digest: scopeDigest(parsed.writePaths) };
}

/**
 * Unlock count per card: how many non-accepted cards list this card in `deps`.
 * Used by `nextClaimableForSlotLocked` for unlock-first ordering (PLAN 5.5).
 */
export function unlockCounts(cards: ReadonlyArray<{ id: string; deps: string[] | string; status: string }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const card of cards) {
    if (card.status === 'accepted') continue;
    let deps: string[] = [];
    if (Array.isArray(card.deps)) deps = card.deps;
    else if (typeof card.deps === 'string') {
      try {
        const parsed = JSON.parse(card.deps);
        if (Array.isArray(parsed)) deps = parsed.filter((dep): dep is string => typeof dep === 'string');
      } catch {
        deps = [];
      }
    }
    for (const dep of new Set(deps)) counts.set(dep, (counts.get(dep) ?? 0) + 1);
  }
  return counts;
}

/** Build canonical docs/workflow-v5/cards.lock.json text from DB card rows and drafts. */
export function buildLockText(entries: readonly LockEntry[]): string {
  const cards: CardsLock['cards'] = {};
  for (const entry of entries) {
    if (!CARD_ID_RE.test(entry.card_id)) throw new Error(`invalid card id for lock: ${entry.card_id}`);
    if (!/^[0-9a-f]{64}$/.test(entry.sha256)) throw new Error(`invalid sha256 for ${entry.card_id}`);
    if (!/^[0-9a-f]{64}$/.test(entry.scope_digest)) throw new Error(`invalid scope_digest for ${entry.card_id}`);
    if (cards[entry.card_id]) throw new Error(`duplicate card id for lock: ${entry.card_id}`);
    cards[entry.card_id] = { sha256: entry.sha256, scope_digest: entry.scope_digest };
  }
  const lock: CardsLock = { version: 1, card_count: Object.keys(cards).length, cards };
  return serializeCardsLock(lock);
}
