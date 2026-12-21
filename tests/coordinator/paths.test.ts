import { describe, expect, test } from 'bun:test';
import {
  CARD_STATES,
  ERROR_HTTP,
  MAX_IN_FLIGHT,
  OUTBOX_ACTIONS,
  PROTOCOL_VERSION,
  TRANSITIONS,
  canTransition,
} from '../../packages/coordinator/contract';
import {
  duplicateCasePaths,
  foldPath,
  globToRegExp,
  isProtectedGatePath,
  manifestDigest,
  pathMatches,
  pathsOverlap,
  protectedGatePatternsIn,
  scopeCoveredFiles,
  scopeDigest,
  validateRepoPath,
  validateScopePattern,
} from '../../packages/coordinator/paths';

describe('v5 path and scope helper (C2)', () => {
  test('fold normalizes slashes, dot segments, trailing slashes, NFC and case', () => {
    expect(foldPath('./SRC//Sim\\Foo.ts/')).toBe('src/sim/foo.ts');
    expect(foldPath('A/B.ts')).toBe('a/b.ts');
    expect(foldPath('caf\u00e9/X.ts'.normalize('NFD'))).toBe(foldPath('CAF\u00c9/x.ts'));
    expect(foldPath('././a/./b/')).toBe('a/b');
  });

  test('validateRepoPath rejects absolute, drive, dot-dot, .git, reserved names, trailing dot/space', () => {
    expect(validateRepoPath('src/sim/foo.ts')).toBeNull();
    expect(validateRepoPath('docs/README.md')).toBeNull();
    for (const bad of [
      '/etc/passwd',
      'C:/Windows/system.ini',
      'c:relative',
      'src/../secret.ts',
      'src/./foo.ts',
      'src/.git/config',
      'src/a/.GIT/HEAD',
      'src/con.ts',
      'src/NUL',
      'src/COM1.txt',
      'src/LPT9',
      'src/foo.',
      'src/foo ',
      'src\\foo.ts',
      'src/foo:bar.ts',
      '',
    ]) {
      expect(validateRepoPath(bad)).not.toBeNull();
    }
  });

  test('validateScopePattern allows globs only at segment level with ** last', () => {
    expect(validateScopePattern('src/a.ts')).toBeNull();
    expect(validateScopePattern('src/sim/**')).toBeNull();
    expect(validateScopePattern('src/*.ts')).toBeNull();
    expect(validateScopePattern('src/**/x.ts')).not.toBeNull();
    expect(validateScopePattern('src/***')).not.toBeNull();
    expect(validateScopePattern('/src/**')).not.toBeNull();
    expect(validateScopePattern('src/../x')).not.toBeNull();
    expect(validateScopePattern('.git/**')).not.toBeNull();
  });

  test('glob matching and case-folded overlap', () => {
    expect(pathMatches('src/sim/**', 'src/sim/a/b.ts')).toBe(true);
    expect(pathMatches('src/sim/**', 'src/sim2/a.ts')).toBe(false);
    expect(pathMatches('src/*.ts', 'src/a.ts')).toBe(true);
    expect(pathMatches('src/*.ts', 'src/sub/a.ts')).toBe(false);
    expect(pathMatches('SRC/Sim/Foo.ts', 'src/sim/foo.ts')).toBe(true);
    expect(globToRegExp('src/a?.ts').test('src/ab.ts')).toBe(true);
    expect(pathsOverlap('src/sim/Foo.ts', 'SRC/SIM/foo.ts')).toBe(true);
    expect(pathsOverlap('src/sim/**', 'SRC/Sim/Foo.ts')).toBe(true);
    expect(pathsOverlap('src/**', 'src/sim/**')).toBe(true);
    expect(pathsOverlap('src/sim/**', 'src/sim2/**')).toBe(false);
    expect(pathsOverlap('src/a.ts', 'src/b.ts')).toBe(false);
    expect(pathsOverlap('tests/coordinator/**', 'tests/coordinator/helpers.ts')).toBe(true);
  });

  test('protected gate paths match the section 5.9 deny list', () => {
    for (const path of [
      '.github/workflows/ci.yml',
      '.github/actions/x/action.yml',
      'scripts/check.ts',
      'scripts/check-something.ts',
      'scripts/ci-scope.ts',
      'scripts/gen-registries.ts',
      'package.json',
      'bun.lock',
      'tsconfig.json',
      'playwright.config.ts',
      'tests/scripts/policy.test.ts',
      'tests/architecture/x.test.ts',
      'packages/board/policy.ts',
      'PACKAGE.JSON',
    ]) {
      expect(isProtectedGatePath(path)).toBe(true);
    }
    for (const path of ['src/sim/foo.ts', 'scripts/foo.ts', 'packages/coordinator/core.ts', 'tests/coordinator/paths.test.ts', 'docs/workflow-v5/CONTRACT.md']) {
      expect(isProtectedGatePath(path)).toBe(false);
    }
    expect(protectedGatePatternsIn(['scripts/**']).length).toBeGreaterThan(0);
    expect(protectedGatePatternsIn(['src/**', 'scripts/foo.ts'])).toEqual([]);
  });

  test('digests are stable across order and case', () => {
    expect(scopeDigest(['src/a.ts', 'src/b.ts'])).toBe(scopeDigest(['SRC/B.ts', './src/a.ts']));
    expect(scopeDigest(['src/a.ts'])).not.toBe(scopeDigest(['src/a.ts', 'src/b.ts']));
    const m1 = manifestDigest({ 'package.json': 'aa', 'scripts/check.ts': 'bb' });
    const m2 = manifestDigest({ 'scripts/check.ts': 'bb', 'package.json': 'aa' });
    expect(m1).toBe(m2);
    expect(m1).toMatch(/^[0-9a-f]{64}$/);
    expect(manifestDigest({ 'package.json': 'ab', 'scripts/check.ts': 'bb' })).not.toBe(m1);
  });

  test('scope coverage counts matched tracked files and duplicate-case detection works', () => {
    const tracked = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'tests/x.test.ts'];
    expect(scopeCoveredFiles(['src/a.ts', 'src/b.ts'], tracked)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(scopeCoveredFiles(['src/**'], tracked)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(duplicateCasePaths(['src/A.ts', 'src/a.ts', 'src/b.ts'])).toEqual([['src/A.ts', 'src/a.ts']]);
    expect(duplicateCasePaths(['src/a.ts', 'src/b.ts'])).toEqual([]);
  });

  test('contract constants match the plan and C1 fixes', () => {
    expect(PROTOCOL_VERSION).toBe('5.0');
    expect(MAX_IN_FLIGHT).toBe(20);
    expect(CARD_STATES).toEqual(['blocked', 'ready', 'claimed', 'submitting', 'in_review', 'queued', 'landing', 'accepted', 'changes']);
    for (const [from, to] of [
      ['ready', 'claimed'],
      ['changes', 'claimed'],
      ['claimed', 'submitting'],
      ['submitting', 'in_review'],
      ['in_review', 'queued'],
      ['in_review', 'changes'],
      ['queued', 'landing'],
      ['landing', 'queued'],
      ['landing', 'accepted'],
      ['queued', 'changes'],
      ['landing', 'changes'],
      ['claimed', 'ready'],
      ['claimed', 'changes'],
    ] as const) {
      expect(canTransition(from, to)).toBe(true);
      expect(TRANSITIONS.some(([a, b]) => a === from && b === to)).toBe(true);
    }
    expect(canTransition('accepted', 'ready')).toBe(false);
    expect(canTransition('ready', 'accepted')).toBe(false);
    expect(canTransition('blocked', 'accepted')).toBe(false);
    for (const action of ['push_branch', 'create_pr', 'enqueue_pr', 'dequeue_pr', 'sync_pr', 'accept_card']) {
      expect(OUTBOX_ACTIONS).toContain(action as never);
    }
    for (const code of [
      'STALE_EPOCH',
      'NOT_OWNER',
      'LEASE_EXPIRED',
      'AT_CAPACITY',
      'CARD_REVISION_MISMATCH',
      'MANIFEST_MISMATCH',
      'SCOPE_CONFLICT',
      'SCOPE_VIOLATION',
      'HEAD_MISMATCH',
      'PR_STATE',
      'EJECTED',
      'INTERNAL',
      'BUNDLE_REJECTED',
      'GATE_PATH_PROTECTED',
      'SYNC_PENDING',
      'COORDINATOR_FENCED',
      'INFRA_HOLD',
    ]) {
      expect(ERROR_HTTP[code]).toBeNumber();
    }
  });
});
