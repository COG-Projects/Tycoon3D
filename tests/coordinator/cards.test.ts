import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ACTIVE_CARD_STATUSES,
  buildCardsLock,
  canReopenCard,
  cardFilesIn,
  coveredFiles,
  definitionIssues,
  freezeViolations,
  importCards,
  loadCardDefinitions,
  parseCardDefinition,
  parseCardsLock,
  renderCardDefinition,
  serializeCardsLock,
  statusesFromBoardState,
  validateAuthoring,
  verifyCardsLock,
  type CardDefinition,
} from '../../packages/coordinator/cards';
import { duplicateCasePaths, isGlob, pathsOverlap, scopeDigest, sha256Hex } from '../../packages/coordinator/paths';
import { loadCards } from '../../packages/board/cards';
import { validateCardsOnly } from '../../packages/board/validate';
import { tempDir } from './helpers';

const ROOT = path.resolve(import.meta.dir, '..', '..');
const BACKLOG = path.join(ROOT, 'docs', 'backlog');
const LOCK = path.join(ROOT, 'docs', 'workflow-v5', 'cards.lock.json');
const BASELINE = path.join(ROOT, 'docs', 'workflow-v5', 'import-baseline.json');

function trackedFiles(): string[] {
  const result = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr}`);
  return result.stdout.split('\0').filter(Boolean);
}

function syntheticCard(writePaths: string[], opts: { integration?: boolean; sweep?: boolean; id?: string } = {}): CardDefinition {
  const id = opts.id ?? 'TST-001';
  const lines = [
    '---',
    `id: ${id}`,
    'title: Synthetic card',
    'stage: 1',
    'lane: fleet',
    'size: S',
    'planned: false',
    'deps: []',
    'write_paths:',
    ...writePaths.map((entry) => `  - ${entry}`),
    'acceptance:',
    '  - ok',
  ];
  if (opts.integration) lines.push('integration: true');
  if (opts.sweep) lines.push('sweep: true');
  lines.push('---', '', `# ${id}`, '');
  return parseCardDefinition(lines.join('\n'), `${id}.md`);
}

describe('v5 card import, cards.lock.json and freeze rules (C3)', () => {
  test('all cards load and render byte for byte from the parser (golden round-trip)', () => {
    const files = cardFilesIn(BACKLOG);
    expect(files.length).toBeGreaterThanOrEqual(408);
    const cards = loadCardDefinitions(BACKLOG);
    const lock = parseCardsLock(readFileSync(LOCK, 'utf8'));
    expect(cards.length).toBe(files.length);
    expect(cards.length).toBe(lock.card_count);
    for (const card of cards) {
      const raw = readFileSync(path.join(BACKLOG, card.file), 'utf8');
      expect(renderCardDefinition(card)).toBe(raw);
      expect(card.sha256).toBe(sha256Hex(raw));
      expect(definitionIssues(card)).toEqual([]);
    }
    // Parser strictness: CRLF, unknown fields, and missing required fields are rejected.
    const sample = readFileSync(path.join(BACKLOG, 'AUD-001.md'), 'utf8');
    expect(() => parseCardDefinition(sample.replace(/\n/g, '\r\n'), 'AUD-001.md')).toThrow(/CRLF/);
    expect(() => parseCardDefinition(sample.replace('lane: audio', 'lane: audio\nowner: nobody'), 'AUD-001.md')).toThrow(/unknown frontmatter field owner/);
    expect(() => parseCardDefinition(sample.replace(/^title:.*\n/m, ''), 'AUD-001.md')).toThrow(/missing frontmatter field title/);
  });

  test('cards.lock.json is the golden file: all current cards regenerate it with zero diffs', () => {
    const cards = loadCardDefinitions(BACKLOG);
    const generated = serializeCardsLock(buildCardsLock(cards));
    expect(generated).toBe(readFileSync(LOCK, 'utf8'));
    const lock = parseCardsLock(readFileSync(LOCK, 'utf8'));
    const expectedCount = cards.length;
    expect(expectedCount).toBeGreaterThanOrEqual(408);
    expect(lock.card_count).toBe(expectedCount);
    expect(Object.keys(lock.cards).length).toBe(expectedCount);
    const check = verifyCardsLock(cards, lock);
    expect(check.ok).toBe(true);
    expect(check.diffs).toEqual([]);
    expect(check.current_count).toBe(expectedCount);
    expect(check.lock_count).toBe(expectedCount);
    // Lock entries carry the folded scope digest and file hash.
    const aud001 = cards.find((card) => card.id === 'AUD-001')!;
    expect(lock.cards['AUD-001']!.scope_digest).toBe(scopeDigest(aud001.writePaths));
    expect(lock.cards['AUD-001']!.sha256).toBe(aud001.sha256);
    // parseCardsLock rejects malformed locks.
    expect(() => parseCardsLock('{"version":2,"card_count":0,"cards":{}}')).toThrow(/version/);
    expect(() => parseCardsLock('{"version":1,"card_count":1,"cards":{}}')).toThrow(/card_count/);
    const broken = JSON.parse(readFileSync(LOCK, 'utf8')) as { cards: Record<string, { sha256: string; scope_digest: string }> };
    broken.cards['AUD-001']!.sha256 = 'not-a-hash';
    expect(() => parseCardsLock(JSON.stringify(broken))).toThrow(/invalid sha256/);
  });

  test('import matches the v4 baseline: zero unapproved diffs, zero frozen changes, v4 validations pass', () => {
    const tracked = trackedFiles();
    const lockText = readFileSync(LOCK, 'utf8');
    const statuses = statusesFromBoardState(JSON.parse(readFileSync(BASELINE, 'utf8')));
    expect(Object.keys(statuses).length).toBe(408);
    const lock = parseCardsLock(lockText);
    const result = importCards({ backlogDir: BACKLOG, trackedFiles: tracked, lockText, statuses });
    expect(result.cards.length).toBe(lock.card_count);
    expect(result.diffs).toEqual([]);
    expect(result.frozen).toEqual([]);
    expect(result.definition_errors).toEqual([]);
    expect(result.lock_text).toBe(lockText);

    // v4 still loads and validates all current cards (the import did not rewrite anything).
    const v4cards = loadCards({ backlogDir: BACKLOG } as never);
    expect(v4cards.length).toBe(lock.card_count);
    const v4 = validateCardsOnly(v4cards);
    expect(v4.errors).toEqual([]);
    for (const card of result.cards) {
      expect(sha256Hex(readFileSync(path.join(BACKLOG, card.file), 'utf8'))).toBe(parseCardsLock(lockText).cards[card.id]!.sha256);
    }
  });

  test('authoring rules report wide cards, forbidden globs, and protected scopes without changing files', () => {
    const tracked = trackedFiles();
    const statuses = statusesFromBoardState(JSON.parse(readFileSync(BASELINE, 'utf8')));
    const cards = loadCardDefinitions(BACKLOG);
    // Retired cards are blocked in the coordinator (`redefinition_required`) and replaced by new
    // cards. They must never be claimed or re-swept, so new tracked files do not make them wide.
    const retired = new Set(['ECO-023', 'FLT-040', 'FLT-058', 'FLT-059', 'FND-056', 'QA-051', 'RD-037']);
    const open = cards.filter((card) => statuses[card.id] !== 'accepted' && !retired.has(card.id));
    const issues = cards.flatMap((card) => validateAuthoring(card, { trackedFiles: tracked }));
    const openIssues = issues.filter((issue) => statuses[issue.card_id] !== 'accepted' && !retired.has(issue.card_id));

    // Wide cards that still need sweep approval: cards with sweep: true are approved wide
    // scopes, are not reported as NEEDS_SWEEP, and are not part of this list.
    const wide = open
      .filter((card) => !card.sweep)
      .map((card) => ({ card_id: card.id, covered_files: coveredFiles(card, tracked).length }))
      .filter((entry) => entry.covered_files > 20)
      .sort((a, b) => b.covered_files - a.covered_files || (a.card_id < b.card_id ? -1 : 1));
    // Counts and close ties depend on the live tracked-file list (new tracked files add to
    // glob coverage and can push an open card past the cap), so assert the known baseline
    // wide cards are present, every entry is over the cap and the order is descending.
    expect(wide.map((entry) => entry.card_id).sort()).toEqual(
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
    expect(wide.every((entry) => entry.covered_files > 20)).toBe(true);
    expect(wide.every((entry, index, list) => index === 0 || list[index - 1]!.covered_files >= entry.covered_files)).toBe(true);
    const needsSweep = [...new Set(openIssues.filter((issue) => issue.code === 'NEEDS_SWEEP').map((issue) => issue.card_id))].sort();
    expect(needsSweep).toEqual(wide.map((entry) => entry.card_id).sort());

    // The glob-card set also depends on the live tracked-file list: a card glob under a
    // folder that gains its first tracked file is reported as GLOB_ON_EXISTING_DIR. Assert
    // the known baseline glob cards are reported and every reported card has a glob scope.
    const globCards = [...new Set(openIssues.filter((issue) => ['TEST_GLOB', 'GLOB_ON_EXISTING_DIR', 'EXPLICIT_FILES_REQUIRED'].includes(issue.code)).map((issue) => issue.card_id))].sort();
    expect(globCards).toEqual(expect.arrayContaining(['AUD-045', 'FLT-042', 'FLT-043', 'FLT-044', 'FND-055', 'QA-054', 'QA-055', 'QA-056', 'QA-057', 'RIV-017', 'UI-047']));
    const cardsById = new Map(cards.map((card) => [card.id, card]));
    expect(globCards.every((id) => cardsById.get(id)!.writePaths.some((pattern) => isGlob(pattern)))).toBe(true);
    const protectedCards = [...new Set(openIssues.filter((issue) => issue.code === 'GATE_PATH_PROTECTED').map((issue) => issue.card_id))].sort();
    expect(protectedCards).toEqual(['QA-054', 'QA-055', 'QA-056', 'QA-057', 'UI-048']);
    const protectedPatterns = openIssues.filter((issue) => issue.card_id === 'QA-054' && issue.code === 'GATE_PATH_PROTECTED').map((issue) => issue.pattern);
    expect(protectedPatterns).toEqual(['playwright.config.ts']);

    // Report-only: no card file was auto-changed by validation (hashes still match the golden lock).
    const lock = parseCardsLock(readFileSync(LOCK, 'utf8'));
    for (const card of cards) expect(sha256Hex(readFileSync(path.join(BACKLOG, card.file), 'utf8'))).toBe(lock.cards[card.id]!.sha256);
  });

  test('authoring rules: explicit files, new-dir globs, test globs, sweep cap, protected paths, fold and case rules', () => {
    const tracked = ['src/a.ts', 'src/existing/one.ts', 'src/MixedCase.ts', 'tests/area/one.test.ts', 'docs/backlog/AUD-001.md', '.github/workflows/ci.yml'];
    const codes = (card: CardDefinition, files = tracked): string[] => validateAuthoring(card, { trackedFiles: files }).map((issue) => issue.code);

    expect(codes(syntheticCard(['src/a.ts']))).toEqual([]);
    expect(codes(syntheticCard(['src/*.ts']))).toContain('EXPLICIT_FILES_REQUIRED');
    expect(codes(syntheticCard(['tests/area/*.test.ts'], { integration: true }))).toEqual(expect.arrayContaining(['TEST_GLOB', 'GLOB_ON_EXISTING_DIR']));
    expect(codes(syntheticCard(['tests/area/**'], { integration: true }))).toEqual(expect.arrayContaining(['TEST_GLOB', 'GLOB_ON_EXISTING_DIR']));
    expect(codes(syntheticCard(['src/existing/**'], { integration: true }))).toEqual(['GLOB_ON_EXISTING_DIR']);
    expect(codes(syntheticCard(['src/newdir/**'], { integration: true }))).toEqual([]);
    expect(codes(syntheticCard(['src/a.ts', 'package.json']))).toEqual(['GATE_PATH_PROTECTED']);
    expect(codes(syntheticCard(['.github/workflows/**'], { integration: true }))).toEqual(expect.arrayContaining(['GATE_PATH_PROTECTED', 'GLOB_ON_EXISTING_DIR']));
    expect(codes(syntheticCard(['scripts/ci-scope.ts']))).toEqual(['GATE_PATH_PROTECTED']);
    expect(codes(syntheticCard(['docs/backlog/x.md']))).toEqual(['FORBIDDEN_WRITE_PREFIX']);
    expect(codes(syntheticCard(['../escape.ts']))).toEqual(['INVALID_PATH']);
    expect(codes(syntheticCard(['/absolute.ts']))).toEqual(['INVALID_PATH']);
    expect(codes(syntheticCard(['src/a.ts', 'SRC/A.TS']))).toEqual(['DUPLICATE_FOLD']);
    expect(codes(syntheticCard(['src/mixedcase.ts']))).toEqual(['CASE_COLLISION']);
    expect(codes(syntheticCard(['src/MixedCase.ts']))).toEqual([]);

    // 21 explicit tracked files: needs sweep; sweep: true clears the issue.
    const many = Array.from({ length: 21 }, (_, index) => `src/many/f${String(index).padStart(2, '0')}.ts`);
    expect(validateAuthoring(syntheticCard(many), { trackedFiles: many })).toEqual([
      expect.objectContaining({ code: 'NEEDS_SWEEP', covered_files: 21 }),
    ]);
    expect(validateAuthoring(syntheticCard(many, { sweep: true }), { trackedFiles: many })).toEqual([]);
    // 20 tracked files is within the cap.
    expect(codes(syntheticCard(many.slice(0, 20)), many)).toEqual([]);

    // Duplicate-case tracked files are reported by the shared helper.
    expect(duplicateCasePaths(['src/A.ts', 'src/a.ts', 'src/b.ts'])).toEqual([['src/A.ts', 'src/a.ts']]);

    // Render round-trips sweep: true and multi-line cards.
    const swept = syntheticCard(['src/a.ts'], { sweep: true });
    expect(renderCardDefinition(swept)).toBe(renderCardDefinition(parseCardDefinition(renderCardDefinition(swept), 'TST-001.md')));
    expect(renderCardDefinition(swept)).toContain('sweep: true');
  });

  test('freeze rules: active cards are frozen, accepted cards are immutable, ready cards change only with a new lock', () => {
    expect(ACTIVE_CARD_STATUSES).toEqual(['claimed', 'submitting', 'in_review', 'queued', 'landing', 'changes']);
    expect(canReopenCard('accepted')).toBe(false);
    expect(canReopenCard('ready')).toBe(true);

    const modified = { card_id: 'AUD-045', kind: 'modified' as const, lock_sha256: 'a'.repeat(64), current_sha256: 'b'.repeat(64) };
    const removed = { card_id: 'AUD-001', kind: 'removed' as const, lock_sha256: 'a'.repeat(64) };
    const added = { card_id: 'NEW-001', kind: 'added' as const, current_sha256: 'c'.repeat(64) };
    expect(freezeViolations([modified], { 'AUD-045': 'ready' })).toEqual([]);
    expect(freezeViolations([modified], { 'AUD-045': 'blocked' })).toEqual([]);
    expect(freezeViolations([added], { 'NEW-001': 'accepted' })).toEqual([]);
    for (const status of ACTIVE_CARD_STATUSES) {
      expect(freezeViolations([modified], { 'AUD-045': status })).toEqual([{ card_id: 'AUD-045', kind: 'modified', status, rule: 'CARD_FROZEN' }]);
    }
    expect(freezeViolations([modified], { 'AUD-045': 'accepted' })).toEqual([
      { card_id: 'AUD-045', kind: 'modified', status: 'accepted', rule: 'ACCEPTED_IMMUTABLE' },
    ]);
    expect(freezeViolations([removed], { 'AUD-001': 'accepted' })).toEqual([
      { card_id: 'AUD-001', kind: 'removed', status: 'accepted', rule: 'ACCEPTED_IMMUTABLE' },
    ]);
  });

  test('lock update flow on a temp backlog: ready card diff is allowed, active/accepted diffs are refused, new cards are added', () => {
    const dir = tempDir('v5-cards-');
    copyFileSync(path.join(BACKLOG, 'AUD-001.md'), path.join(dir, 'AUD-001.md'));
    copyFileSync(path.join(BACKLOG, 'AUD-045.md'), path.join(dir, 'AUD-045.md'));
    const tracked = trackedFiles();
    const statuses = { 'AUD-001': 'accepted', 'AUD-045': 'ready' };
    const initialDefs = loadCardDefinitions(dir);
    const lockText = serializeCardsLock(buildCardsLock(initialDefs));

    // Change a ready card: allowed diff, new lock text differs, no frozen violation.
    const readyPath = path.join(dir, 'AUD-045.md');
    const originalReady = readFileSync(readyPath, 'utf8');
    writeFileSync(readyPath, `${originalReady}\n<!-- scope note -->\n`, 'utf8');
    const changedReady = importCards({ backlogDir: dir, trackedFiles: tracked, lockText, statuses });
    expect(changedReady.diffs).toEqual([expect.objectContaining({ card_id: 'AUD-045', kind: 'modified' })]);
    expect(changedReady.frozen).toEqual([]);
    expect(changedReady.lock_text).not.toBe(lockText);
    expect(verifyCardsLock(changedReady.cards, parseCardsLock(changedReady.lock_text)).ok).toBe(true);

    // Same change while the card is active: frozen.
    const active = importCards({ backlogDir: dir, trackedFiles: tracked, lockText, statuses: { ...statuses, 'AUD-045': 'in_review' } });
    expect(active.frozen).toEqual([{ card_id: 'AUD-045', kind: 'modified', status: 'in_review', rule: 'CARD_FROZEN' }]);

    // Change an accepted card: immutable.
    const acceptedPath = path.join(dir, 'AUD-001.md');
    writeFileSync(acceptedPath, `${readFileSync(acceptedPath, 'utf8')}\n<!-- edit -->\n`, 'utf8');
    const accepted = importCards({ backlogDir: dir, trackedFiles: tracked, lockText, statuses });
    // AUD-045 is ready (its diff is allowed); only the accepted AUD-001 change is frozen.
    expect(accepted.frozen).toEqual([expect.objectContaining({ card_id: 'AUD-001', kind: 'modified', rule: 'ACCEPTED_IMMUTABLE' })]);
    expect(accepted.diffs.map((diff) => diff.card_id).sort()).toEqual(['AUD-001', 'AUD-045']);

    // Add a new card: an added diff is never a freeze violation.
    writeFileSync(
      path.join(dir, 'NEW-001.md'),
      [
        '---',
        'id: NEW-001',
        'title: New card after lock',
        'stage: 1',
        'lane: fleet',
        'size: S',
        'planned: false',
        'deps: []',
        'write_paths:',
        '  - src/newfile.ts',
        'acceptance:',
        '  - ok',
        '---',
        '',
        '# NEW-001',
        '',
      ].join('\n'),
      'utf8',
    );
    const withNew = importCards({ backlogDir: dir, trackedFiles: tracked, lockText: serializeCardsLock(buildCardsLock(initialDefs)), statuses: { 'AUD-001': 'accepted', 'AUD-045': 'ready' } });
    expect(withNew.diffs).toEqual(expect.arrayContaining([expect.objectContaining({ card_id: 'NEW-001', kind: 'added' })]));
    expect(withNew.frozen.filter((entry) => entry.card_id === 'NEW-001')).toEqual([]);
    expect(withNew.cards.length).toBe(3);
  });

  test('scope digest is order- and case-insensitive, and overlap is case-folded', () => {
    expect(scopeDigest(['src/B.ts', 'src/a.ts'])).toBe(scopeDigest(['SRC/A.TS', 'SRC/B.TS']));
    expect(pathsOverlap('src/App/**', 'SRC/app/main.ts')).toBe(true);
    expect(pathsOverlap('src/App/main.ts', 'src/app/MAIN.ts')).toBe(true);
    expect(pathsOverlap('src/app/a.ts', 'src/app/b.ts')).toBe(false);
  });
});
