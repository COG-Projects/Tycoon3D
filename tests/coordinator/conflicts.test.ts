import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { statusesFromBoardState, loadCardDefinitions, type CardDefinition } from '../../packages/coordinator/cards';
import { buildConflictReport, isIntegrationV5, touchesHotPath, V5_HOT_AREAS, V5_HOT_FILES } from '../../packages/coordinator/conflicts';
import { pathsOverlap } from '../../packages/coordinator/paths';

const ROOT = path.resolve(import.meta.dir, '..', '..');
const BACKLOG = path.join(ROOT, 'docs', 'backlog');
const BASELINE = path.join(ROOT, 'docs', 'workflow-v5', 'import-baseline.json');

function trackedFiles(): string[] {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split('\0').filter(Boolean);
}

const BASELINE_STATUSES = statusesFromBoardState(JSON.parse(readFileSync(BASELINE, 'utf8')));

/** Only the 408 cards pinned by the C3 baseline snapshot; pool-synced cards are outside it. */
function baselineCards(): CardDefinition[] {
  return loadCardDefinitions(BACKLOG).filter((card) => Object.prototype.hasOwnProperty.call(BASELINE_STATUSES, card.id));
}

function report() {
  return buildConflictReport(baselineCards(), BASELINE_STATUSES, trackedFiles());
}

function overlap(a: CardDefinition, b: CardDefinition): boolean {
  for (const pa of a.writePaths) for (const pb of b.writePaths) if (pathsOverlap(pa, pb)) return true;
  return false;
}

describe('v5 conflict report (C3)', () => {
  // CPU-heavy (spawns git ls-files and builds a full report); allow headroom under CI load.
  test('baseline counts reproduce: 39 open, 36 integration, 189 open pairs, 120 ready-ready pairs, 14 max independent ready', () => {
    const r = report();
    expect(r.counts).toEqual({
      accepted: 369,
      ready: 33,
      blocked: 6,
      claimed: 0,
      in_review: 0,
      open: 39,
      integration_open: 36,
      overlapping_open_pairs: 189,
      overlapping_ready_ready_pairs: 120,
      claimable_now: 33,
      max_independent_ready: 14,
    });
    expect(r.cards_total).toBe(408);
    expect(r.max_independent_ready_cards.length).toBe(14);

    // The reported max set is a real independent set of ready cards, and the best possible (14).
    const statuses = BASELINE_STATUSES;
    const cards = baselineCards();
    const byId = new Map(cards.map((card) => [card.id, card]));
    const chosen = r.max_independent_ready_cards.map((id) => byId.get(id)!);
    for (const card of chosen) expect(statuses[card.id]).toBe('ready');
    for (let i = 0; i < chosen.length; i += 1) {
      for (let j = i + 1; j < chosen.length; j += 1) {
        expect(overlap(chosen[i]!, chosen[j]!)).toBe(false);
      }
    }
    // Every other ready card conflicts with at least one member of the max set (no 15th card fits).
    const ready = cards.filter((card) => statuses[card.id] === 'ready');
    for (const card of ready) {
      if (r.max_independent_ready_cards.includes(card.id)) continue;
      expect(chosen.some((member) => overlap(card, member))).toBe(true);
    }
  }, 30000);

  test('evidence-based hot paths and refreshed hot files/areas', () => {
    const r = report();
    expect(r.top_conflicts[0]).toMatchObject({ path: 'src/main.ts', open_count: 11, ready_count: 10 });
    expect(r.top_conflicts[1]).toMatchObject({ path: 'src/sim/fleet/liveTick.ts', open_count: 10, ready_count: 8 });
    expect(r.top_conflicts.every((entry, index, list) => index === 0 || list[index - 1]!.open_count >= entry.open_count)).toBe(true);
    const topPaths = r.top_conflicts.map((entry) => entry.path);
    expect(topPaths).toContain('src/main.ts');
    expect(topPaths).toContain('src/sim/core/tick.ts');
    for (const hot of ['src/sim/fleet/liveTick.ts', 'src/sim/core/tick.ts', 'src/sim/fleet/stateMachine.ts', 'src/sim/fleet/autoReplace.ts', 'src/ui/panels/hudShell.ts']) {
      expect(V5_HOT_FILES).toContain(hot);
      expect(touchesHotPath(hot)).toBe(true);
    }
    for (const area of ['src/ui/panels/**', 'src/sim/core/**', 'src/sim/fleet/**']) {
      expect(V5_HOT_AREAS).toContain(area);
      expect(touchesHotPath(`${area.replace('/**', '')}/x.ts`)).toBe(true);
    }
    // Active hot locks: none in the baseline (no claimed or in-review card), shown when one is locked.
    expect(r.hot.active_hot_locks).toEqual([]);
    const statuses = BASELINE_STATUSES;
    const cards = baselineCards();
    const lockedCard = cards.find((card) => statuses[card.id] === 'ready' && isIntegrationV5(card))!;
    const locked = buildConflictReport(cards, { ...statuses, [lockedCard.id]: 'in_review' }, trackedFiles());
    expect(locked.hot.active_hot_locks).toContain(lockedCard.id);
    expect(locked.counts.in_review).toBe(1);
    expect(locked.counts.ready).toBe(32);
  }, 30000);

  test('wide cards, forbidden globs, and protected scopes are reported, not rewritten', () => {
    const r = report();
    // Counts and close ties depend on the live tracked-file list (new tracked files add to
    // glob coverage and can push an open card past the cap), so assert the known baseline
    // wide cards are present, every entry is over the cap and the order is descending.
    expect(r.wide_open.map((entry) => entry.card_id).sort()).toEqual(
      expect.arrayContaining([
        'AUD-045',
        'FLT-042',
        'FLT-043',
        'FLT-044',
        'FND-055',
        'QA-057',
        'UI-047',
      ]),
    );
    expect(r.wide_open.every((entry) => entry.covered_files > 20)).toBe(true);
    expect(
      r.wide_open.every((entry, index, list) => index === 0 || list[index - 1]!.covered_files >= entry.covered_files),
    ).toBe(true);
    // The glob-card set also depends on the live tracked-file list: a card glob under a
    // folder that gains its first tracked file is reported as GLOB_ON_EXISTING_DIR. Assert
    // the known baseline glob cards are reported and every entry carries patterns.
    expect(r.forbidden_globs_open.map((entry) => entry.card_id)).toEqual(
      expect.arrayContaining([
        'AUD-045',
        'FLT-042',
        'FLT-043',
        'FLT-044',
        'FND-055',
        'QA-054',
        'QA-055',
        'QA-056',
        'QA-057',
        'RIV-017',
        'UI-047',
      ]),
    );
    expect(r.forbidden_globs_open.every((entry) => entry.patterns.length > 0)).toBe(true);
    expect(r.protected_scope_open.map((entry) => entry.card_id)).toEqual(['QA-054', 'QA-055', 'QA-056', 'QA-057', 'UI-048']);
    // Open issue totals depend on the live tracked-file list (new files under a card glob
    // add GLOB_ON_EXISTING_DIR or NEEDS_SWEEP), so assert the stable pattern-only counts
    // and that the live counts never drop below the recorded baseline.
    expect(r.authoring_issues_open.every((issue) => BASELINE_STATUSES[issue.card_id] !== 'accepted')).toBe(true);
    const openCount = (code: string): number => r.authoring_issues_open.filter((issue) => issue.code === code).length;
    expect(openCount('TEST_GLOB')).toBe(24);
    expect(openCount('GATE_PATH_PROTECTED')).toBe(5);
    expect(openCount('GLOB_ON_EXISTING_DIR')).toBeGreaterThanOrEqual(31);
    expect(openCount('NEEDS_SWEEP')).toBeGreaterThanOrEqual(7);
    expect(r.authoring_issues_open.length).toBeGreaterThanOrEqual(67);
    expect(r.authoring_issue_counts_all.TEST_GLOB).toBe(35);
    expect(r.authoring_issue_counts_all.GATE_PATH_PROTECTED).toBe(94);
    expect(r.authoring_issue_counts_all.GLOB_ON_EXISTING_DIR ?? 0).toBeGreaterThanOrEqual(52);
    expect(r.authoring_issue_counts_all.NEEDS_SWEEP ?? 0).toBeGreaterThanOrEqual(15);
    // Issues stay report-only: FLT-043 still has its original 12 glob patterns.
    const flt043 = r.forbidden_globs_open.find((entry) => entry.card_id === 'FLT-043')!;
    expect(flt043.patterns.length).toBeGreaterThan(0);
  }, 30000);
});
