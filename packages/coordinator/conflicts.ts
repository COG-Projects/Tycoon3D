// Conflict report for the workflow v5 card pool (C3, PLAN 5.5 and 7.5).
// Read-only analysis: counts, overlapping pairs, hot paths from evidence,
// claimable now, max independent ready set, wide cards and forbidden globs.

import { INTEGRATION_QUEUE_FILES, SHARED_AREAS, SHARED_FILES } from '../board/policy';
import { MAX_SCOPE_FILES } from './contract';
import { coveredFiles, validateAuthoring, type AuthoringIssue, type CardDefinition } from './cards';
import { foldPath, globToRegExp, isGlob, pathsOverlap } from './paths';

/** Hot files for routing (v4 shared/queue lists plus the PLAN 5.5 additions). */
export const V5_HOT_FILES: readonly string[] = Object.freeze([
  ...SHARED_FILES,
  ...INTEGRATION_QUEUE_FILES.map((entry) => entry.path),
  'src/sim/fleet/liveTick.ts',
  'src/sim/core/tick.ts',
  'src/sim/fleet/stateMachine.ts',
  'src/sim/fleet/autoReplace.ts',
  'src/ui/panels/hudShell.ts',
]);

/** Hot areas for routing only; locks stay per path. */
export const V5_HOT_AREAS: readonly string[] = Object.freeze([
  ...SHARED_AREAS.map((area) => `${area}/**`),
  'src/ui/panels/**',
  'src/sim/core/**',
  'src/sim/fleet/**',
]);

export function touchesHotPath(pattern: string): boolean {
  return [...V5_HOT_FILES, ...V5_HOT_AREAS].some((hot) => pathsOverlap(pattern, hot));
}

export function isIntegrationV5(card: Pick<CardDefinition, 'integration' | 'writePaths'>): boolean {
  return card.integration || card.writePaths.some((pattern) => touchesHotPath(pattern));
}

const LOCKED_STATUSES = new Set(['claimed', 'submitting', 'in_review', 'queued', 'landing', 'changes']);

export interface ConflictReport {
  cards_total: number;
  tracked_files: number;
  counts: {
    accepted: number;
    ready: number;
    blocked: number;
    claimed: number;
    in_review: number;
    open: number;
    integration_open: number;
    overlapping_open_pairs: number;
    overlapping_ready_ready_pairs: number;
    claimable_now: number;
    max_independent_ready: number;
  };
  max_independent_ready_cards: string[];
  top_conflicts: Array<{ path: string; open_count: number; ready_count: number; open_cards: string[]; ready_cards: string[] }>;
  hot: { files: string[]; areas: string[]; active_hot_locks: string[] };
  wide_open: Array<{ card_id: string; covered_files: number }>;
  forbidden_globs_open: Array<{ card_id: string; patterns: string[] }>;
  protected_scope_open: Array<{ card_id: string; patterns: string[] }>;
  authoring_issues_open: AuthoringIssue[];
  authoring_issue_counts_all: Record<string, number>;
}

function cardsOverlap(a: CardDefinition, b: CardDefinition): boolean {
  for (const pa of a.writePaths) for (const pb of b.writePaths) if (pathsOverlap(pa, pb)) return true;
  return false;
}

/** Exact maximum independent set for the ready set (branch and bound; ready sets are small). */
function maximumIndependentSet(vertices: string[], conflict: boolean[][]): string[] {
  let best: number[] = [];
  const expand = (current: number[], candidates: number[]): void => {
    if (current.length + candidates.length <= best.length) return;
    if (candidates.length === 0) {
      if (current.length > best.length) best = current.slice();
      return;
    }
    for (let k = 0; k < candidates.length; k += 1) {
      const v = candidates[k]!;
      const next: number[] = [];
      for (let j = k + 1; j < candidates.length; j += 1) {
        const u = candidates[j]!;
        if (!conflict[v]![u]) next.push(u);
      }
      current.push(v);
      expand(current, next);
      current.pop();
      if (current.length + (candidates.length - k - 1) <= best.length) return;
    }
  };
  expand([], vertices.map((_, index) => index));
  return best.map((index) => vertices[index]!);
}

export function buildConflictReport(cards: readonly CardDefinition[], statuses: Readonly<Record<string, string>>, trackedFiles: readonly string[]): ConflictReport {
  const statusOf = (id: string): string => statuses[id] ?? '';
  const open = cards.filter((card) => statusOf(card.id) !== 'accepted');
  const ready = cards.filter((card) => statusOf(card.id) === 'ready');
  const locked = cards.filter((card) => LOCKED_STATUSES.has(statusOf(card.id)));
  const counts = {
    accepted: cards.filter((card) => statusOf(card.id) === 'accepted').length,
    ready: ready.length,
    blocked: cards.filter((card) => statusOf(card.id) === 'blocked').length,
    claimed: cards.filter((card) => statusOf(card.id) === 'claimed').length,
    in_review: cards.filter((card) => statusOf(card.id) === 'in_review').length,
    open: open.length,
    integration_open: open.filter((card) => isIntegrationV5(card)).length,
    overlapping_open_pairs: 0,
    overlapping_ready_ready_pairs: 0,
    claimable_now: 0,
    max_independent_ready: 0,
  };

  for (let i = 0; i < open.length; i += 1) {
    for (let j = i + 1; j < open.length; j += 1) {
      if (cardsOverlap(open[i]!, open[j]!)) counts.overlapping_open_pairs += 1;
    }
  }
  for (let i = 0; i < ready.length; i += 1) {
    for (let j = i + 1; j < ready.length; j += 1) {
      if (cardsOverlap(ready[i]!, ready[j]!)) counts.overlapping_ready_ready_pairs += 1;
    }
  }
  counts.claimable_now = ready.filter((card) => !locked.some((other) => cardsOverlap(card, other))).length;

  const n = ready.length;
  const conflict: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (cardsOverlap(ready[i]!, ready[j]!)) {
        conflict[i]![j] = true;
        conflict[j]![i] = true;
      }
    }
  }
  const maxSet = maximumIndependentSet(
    ready.map((card) => card.id),
    conflict,
  );
  counts.max_independent_ready = maxSet.length;

  // Hot paths from evidence: count open and ready cards that cover each tracked file.
  const foldedTracked = trackedFiles.map((file) => ({ file, key: foldPath(file) }));
  const openPatterns = open.map((card) => ({
    id: card.id,
    ready: statusOf(card.id) === 'ready',
    patterns: card.writePaths.map((pattern) => {
      const folded = foldPath(pattern);
      return { folded, glob: isGlob(folded), test: isGlob(folded) ? globToRegExp(pattern) : null };
    }),
  }));
  const coverageByFile = new Map<string, { open: string[]; ready: string[] }>();
  for (const card of openPatterns) {
    for (const { file, key } of foldedTracked) {
      const hit = card.patterns.some((pattern) => (pattern.glob ? pattern.test!.test(key) : pattern.folded === key));
      if (!hit) continue;
      const entry = coverageByFile.get(file) ?? { open: [], ready: [] };
      entry.open.push(card.id);
      if (card.ready) entry.ready.push(card.id);
      coverageByFile.set(file, entry);
    }
  }
  const top_conflicts = [...coverageByFile.entries()]
    .map(([file, entry]) => ({ path: file, open_count: entry.open.length, ready_count: entry.ready.length, open_cards: entry.open.sort(), ready_cards: entry.ready.sort() }))
    .sort((a, b) => b.open_count - a.open_count || b.ready_count - a.ready_count || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, 12);

  const active_hot_locks = locked
    .filter((card) => card.writePaths.some((pattern) => touchesHotPath(pattern)))
    .map((card) => card.id)
    .sort();

  const allIssues = cards.flatMap((card) => validateAuthoring(card, { trackedFiles }));
  const issuesOpen = allIssues.filter((issue) => statusOf(issue.card_id) !== 'accepted');
  const issueCounts: Record<string, number> = {};
  for (const issue of allIssues) issueCounts[issue.code] = (issueCounts[issue.code] ?? 0) + 1;

  const wideIds = new Set<string>();
  const wide_open: ConflictReport['wide_open'] = [];
  for (const card of open) {
    const covered = coveredFiles(card, trackedFiles).length;
    if (covered > MAX_SCOPE_FILES) {
      wideIds.add(card.id);
      wide_open.push({ card_id: card.id, covered_files: covered });
    }
  }
  wide_open.sort((a, b) => b.covered_files - a.covered_files || (a.card_id < b.card_id ? -1 : 1));

  const groupPatterns = (codes: ReadonlyArray<AuthoringIssue['code']>): Array<{ card_id: string; patterns: string[] }> => {
    const map = new Map<string, string[]>();
    for (const issue of issuesOpen) {
      if (!issue.pattern || !codes.includes(issue.code)) continue;
      const list = map.get(issue.card_id) ?? [];
      if (!list.includes(issue.pattern)) list.push(issue.pattern);
      map.set(issue.card_id, list);
    }
    return [...map.entries()].map(([card_id, patterns]) => ({ card_id, patterns })).sort((a, b) => (a.card_id < b.card_id ? -1 : 1));
  };
  const forbidden_globs_open = groupPatterns(['TEST_GLOB', 'GLOB_ON_EXISTING_DIR', 'EXPLICIT_FILES_REQUIRED']);
  const protected_scope_open = groupPatterns(['GATE_PATH_PROTECTED']);

  return {
    cards_total: cards.length,
    tracked_files: trackedFiles.length,
    counts,
    max_independent_ready_cards: maxSet,
    top_conflicts,
    hot: { files: [...V5_HOT_FILES], areas: [...V5_HOT_AREAS], active_hot_locks },
    wide_open,
    forbidden_globs_open,
    protected_scope_open,
    authoring_issues_open: issuesOpen,
    authoring_issue_counts_all: issueCounts,
  };
}
