import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCardDefinition, type CardDefinition } from '../../packages/coordinator/cards';
import { evaluateV5Scope, type V5ScopeInput } from '../../packages/coordinator/ci-scope';
import { scopeV5FromEnv } from '../../scripts/ci-scope-v5';

const ROOT = path.resolve(import.meta.dir, '..', '..');

const TRACKED = [
  'AGENTS.md',
  'src/a.ts',
  'src/b.ts',
  'src/main.ts',
  'src/other.ts',
  'tests/foo/a.test.ts',
  'docs/backlog/FND-001.md',
  'scripts/check.ts',
  'scripts/ci-scope.ts',
  'package.json',
  '.github/workflows/ci.yml',
  'packages/board/policy.ts',
  'packages/coordinator/cards.ts',
  'tests/coordinator/cards.test.ts',
];

const TOOLING = ['.github/**', 'packages/coordinator/**', 'scripts/**', 'tests/coordinator/**', 'docs/**', 'package.json', 'AGENTS.md'];

function cardText(id: string, writePaths: string[], extra: { integration?: boolean; sweep?: boolean } = {}): string {
  const lines = [
    '---',
    `id: ${id}`,
    'title: Scope test card',
    'stage: 1',
    'lane: foundation',
    'size: S',
    'planned: false',
    'deps: []',
    'write_paths:',
    ...writePaths.map((entry) => `  - ${entry}`),
    'acceptance:',
    '  - focused test passes',
  ];
  if (extra.integration) lines.push('integration: true');
  if (extra.sweep) lines.push('sweep: true');
  lines.push('---', '', `# ${id}`, '');
  return lines.join('\n');
}

function card(writePaths: string[], extra: { integration?: boolean; sweep?: boolean } = {}): CardDefinition {
  return parseCardDefinition(cardText('FND-001', writePaths, extra), 'FND-001.md');
}

function input(overrides: Partial<V5ScopeInput> = {}): V5ScopeInput {
  return {
    body: 'Card: FND-001 — Scope test card',
    headRef: 'card/FND-001-agent-a1',
    baseRef: 'main',
    changedFiles: ['src/a.ts'],
    card: card(['src/a.ts', 'src/b.ts']),
    trackedFiles: TRACKED,
    toolingPaths: TOOLING,
    ...overrides,
  };
}

function codes(result: ReturnType<typeof evaluateV5Scope>): string[] {
  return result.errors.map((error) => error.code);
}

describe('v5 CI scope helper (C3)', () => {
  test('card PR passes with folded scope matching, accepts fresh epoch branches, and reports authoring warnings', () => {
    const ok = evaluateV5Scope(input());
    expect(ok.ok).toBe(true);
    expect(ok.kind).toBe('card');
    expect(ok.card_id).toBe('FND-001');
    expect(ok.auto_enqueue).toBe(true);
    expect(ok.errors).toEqual([]);
    expect(ok.files).toEqual(['src/a.ts']);

    // Fresh branch after a new epoch carries the -q<epoch> suffix.
    expect(evaluateV5Scope(input({ headRef: 'card/FND-001-agent-b2-q3' })).ok).toBe(true);
    // Tooling PRs are never auto-enqueued; gate changes never are either (below).
    const tooling = evaluateV5Scope(input({ body: 'Workflow: tooling', headRef: 'workflow/x', changedFiles: ['scripts/ci-scope-v5.ts'] }));
    expect(tooling.kind).toBe('tooling');
    expect(tooling.auto_enqueue).toBe(false);
    expect(tooling.ok).toBe(false);
    expect(tooling.errors.map((error: any) => error.code)).toContain('GATE_PATH_PROTECTED');

    // Case-folded scope coverage: card scope written in another case still covers the tracked file (warning only).
    const folded = evaluateV5Scope(input({ card: card(['SRC/A.TS']) }));
    expect(folded.ok).toBe(true);
    expect(folded.errors).toEqual([]);
    expect(folded.warnings.some((warning) => warning.code === 'CASE_COLLISION')).toBe(true);

    // Authoring issues on the card scope are reported as warnings, not silent.
    const globCard = card(['tests/foo/**'], { integration: true });
    const glob = evaluateV5Scope(input({ card: globCard, changedFiles: ['tests/foo/a.test.ts'] }));
    expect(glob.ok).toBe(true);
    expect(glob.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining(['TEST_GLOB', 'GLOB_ON_EXISTING_DIR']));
    const wideCard = card(['src/a.ts', 'src/b.ts', 'src/main.ts', 'src/other.ts'], {});
    expect(wideCard.writePaths.length).toBe(4);
    expect(evaluateV5Scope(input({ card: wideCard, changedFiles: ['src/a.ts', 'src/b.ts'] })).ok).toBe(true);
  });

  test('card PR rejects out-of-scope files, protected gate paths, bad branches, and missing cards', () => {
    expect(codes(evaluateV5Scope(input({ changedFiles: ['src/other.ts'] })))).toEqual(['OUT_OF_SCOPE']);
    expect(codes(evaluateV5Scope(input({ changedFiles: ['src/a.ts', 'src/other.ts'] })))).toEqual(['OUT_OF_SCOPE']);
    expect(codes(evaluateV5Scope(input({ changedFiles: ['package.json'] })))).toEqual(['GATE_PATH_PROTECTED']);
    expect(codes(evaluateV5Scope(input({ changedFiles: ['src/a.ts', '.github/workflows/ci.yml'] })))).toEqual(['GATE_PATH_PROTECTED']);
    // A card definition whose scope includes a protected path is rejected.
    expect(codes(evaluateV5Scope(input({ card: card(['src/a.ts', 'package.json']) })))).toContain('GATE_PATH_PROTECTED');
    expect(codes(evaluateV5Scope(input({ card: card(['src/a.ts', 'scripts/ci-scope.ts']) })))).toContain('GATE_PATH_PROTECTED');
    // Branch rules.
    expect(codes(evaluateV5Scope(input({ headRef: 'feature/scope' })))).toContain('BRANCH_INVALID');
    expect(codes(evaluateV5Scope(input({ headRef: 'workflow/c2-core' })))).toContain('BRANCH_INVALID');
    expect(codes(evaluateV5Scope(input({ headRef: 'card/FND-002-agent-a1' })))).toContain('BRANCH_MISMATCH');
    expect(codes(evaluateV5Scope(input({ headRef: 'card/FND-001-agent-a1-q2' })))).toEqual([]);
    // Missing card definition on the base ref.
    const missing = evaluateV5Scope(input({ card: null }));
    expect(missing.ok).toBe(false);
    expect(codes(missing)).toContain('CARD_MISSING');
    // Card with an id mismatch or invalid definition.
    const otherCard = parseCardDefinition(cardText('FND-002', ['src/a.ts']), 'FND-002.md');
    expect(codes(evaluateV5Scope(input({ card: otherCard })))).toContain('CARD_INVALID');
  });

  test('markers: missing, ambiguous, invalid, and empty diffs fail closed', () => {
    expect(codes(evaluateV5Scope(input({ body: 'no marker here' })))).toEqual(['MISSING_MARKER']);
    expect(codes(evaluateV5Scope(input({ body: 'Card: FND-001 — x\nWorkflow: tooling' })))).toEqual(['AMBIGUOUS_MARKER']);
    expect(codes(evaluateV5Scope(input({ body: 'Workflow: something-else', headRef: 'workflow/x' })))).toEqual(['INVALID_MARKER']);
    expect(codes(evaluateV5Scope(input({ body: 'Card: not-an-id' })))).toEqual(['INVALID_MARKER']);
    expect(codes(evaluateV5Scope(input({ changedFiles: [] })))).toEqual(['EMPTY_DIFF']);
    expect(codes(evaluateV5Scope(input({ baseRef: '' })))).toContain('INVALID_REF');
    expect(codes(evaluateV5Scope(input({ headRef: '' })))).toContain('INVALID_REF');
  });

  test('tooling PR: base TOOLING_PATHS only, never src/**, never protected gate paths', () => {
    const run = (changedFiles: string[]) => evaluateV5Scope(input({ body: 'Workflow: tooling', headRef: 'workflow/tool', changedFiles }));
    const ok = run(['scripts/helper.ts', 'packages/coordinator/cards.ts', 'tests/coordinator/cards.test.ts', 'docs/workflow-v5/PLAN.md']);
    expect(ok.ok).toBe(true);
    expect(ok.kind).toBe('tooling');
    expect(codes(run(['src/a.ts']))).toEqual(['TOOLING_SRC']);
    expect(codes(run(['package.json']))).toEqual(['GATE_PATH_PROTECTED']);
    expect(codes(run(['.github/workflows/ci.yml']))).toEqual(['GATE_PATH_PROTECTED']);
    expect(codes(run(['packages/board/policy.ts']))).toEqual(['GATE_PATH_PROTECTED']);
    expect(codes(run(['lib/other.ts']))).toEqual(['OUTSIDE_TOOLING']);
    expect(codes(run(['README.md']))).toEqual(['OUTSIDE_TOOLING']);
    expect(codes(evaluateV5Scope(input({ body: 'Workflow: tooling', headRef: 'workflow/tool', changedFiles: ['docs/x.md'], toolingPaths: [] })))).toEqual(['POLICY_MISSING']);
  });

  test('gate-maintenance PR: Gate-Change reason, protected gate paths only, never auto-enqueued', () => {
    const run = (body: string, changedFiles: string[]) => evaluateV5Scope(input({ body, headRef: 'workflow/gate', changedFiles }));
    const ok = run('Gate-Change: raise CI timeout and keep gate scripts aligned', ['.github/workflows/ci.yml', 'scripts/check.ts', 'package.json']);
    expect(ok.ok).toBe(true);
    expect(ok.kind).toBe('gate-maintenance');
    expect(ok.auto_enqueue).toBe(false);
    expect(codes(run('Gate-Change: x', ['src/a.ts']))).toEqual(['GATE_PR_SRC']);
    expect(codes(run('Gate-Change: x', ['docs/workflow-v5/PLAN.md']))).toEqual(['GATE_PR_SCOPE']);
    expect(codes(run('Gate-Change: x', ['src/a.ts', 'docs/backlog/FND-001.md', 'scripts/ci-scope.ts']))).toEqual(['GATE_PR_SRC', 'GATE_PR_SCOPE']);
    expect(codes(run('Gate-Change:   ', ['scripts/check.ts']))).toEqual(['GATE_REASON_REQUIRED']);
    expect(codes(run('Gate-Change: x\nCard: FND-001 — x', ['scripts/check.ts']))).toEqual(['AMBIGUOUS_MARKER']);
    expect(codes(run('Gate-Change: x\nWorkflow: tooling', ['scripts/check.ts']))).toEqual(['AMBIGUOUS_MARKER']);
    // The v5 scope helper is on the protected gate path deny list (C5 part 1): gate-maintenance PRs may change it, tooling PRs may not.
    const helper = run('Gate-Change: x', ['scripts/ci-scope-v5.ts']);
    expect(helper.ok).toBe(true);
    expect(helper.kind).toBe('gate-maintenance');
    expect(helper.auto_enqueue).toBe(false);
  });

  test('case collisions, case-only renames, duplicate folds, and duplicate-case tracked files are rejected', () => {
    // Case-only rename: old tracked path modified/deleted plus new path differing only by case.
    const rename = evaluateV5Scope(input({ changedFiles: ['src/a.ts', 'src/A.ts'] }));
    expect(rename.ok).toBe(false);
    expect(codes(rename)).toEqual(expect.arrayContaining(['CASE_COLLISION', 'DUPLICATE_FOLD']));
    // New file that case-folds equal to an existing tracked path.
    const newCollision = evaluateV5Scope(input({ body: 'Workflow: tooling', headRef: 'workflow/tool', changedFiles: ['docs/backlog/fnd-001.md'] }));
    expect(codes(newCollision)).toEqual(['CASE_COLLISION']);
    // Duplicate-case tracked files on the base ref fail closed.
    const dupTracked = evaluateV5Scope(input({ body: 'Workflow: tooling', headRef: 'workflow/tool', changedFiles: ['docs/x.md'], trackedFiles: [...TRACKED, 'src/A.ts'] }));
    expect(codes(dupTracked)).toEqual(['DUPLICATE_CASE_TRACKED']);
    // Invalid changed file paths.
    expect(codes(evaluateV5Scope(input({ body: 'Workflow: tooling', headRef: 'workflow/tool', changedFiles: ['../outside.ts'] })))).toEqual(['INVALID_PATH']);
  });

  test('scopeV5FromEnv loads diff, tracked files, policy and card from origin/<base> through the git runner', () => {
    const policySource = readFileSync(path.join(ROOT, 'packages/board/policy.ts'), 'utf8');
    const aud045 = readFileSync(path.join(ROOT, 'docs/backlog/AUD-045.md'), 'utf8');
    const calls: string[] = [];
    const runner = (args: string[]) => {
      const key = args.join(' ');
      calls.push(key);
      if (key === 'diff --name-only --no-renames origin/main...HEAD') return { status: 0, stdout: 'src/audio/musicTracks/theme.ts\n', stderr: '' };
      if (key === 'ls-tree -r --name-only origin/main') return { status: 0, stdout: 'src/audio/musicTracks/theme.ts\nsrc/other.ts\n', stderr: '' };
      if (key === 'show origin/main:packages/board/policy.ts') return { status: 0, stdout: policySource, stderr: '' };
      if (key === 'show origin/main:docs/backlog/AUD-045.md') return { status: 0, stdout: aud045, stderr: '' };
      return { status: 1, stdout: '', stderr: `unexpected git call: ${key}` };
    };
    const result = scopeV5FromEnv(
      { PR_BODY: 'Card: AUD-045 — tune audio mix', PR_HEAD_REF: 'card/AUD-045-agent-a1-q2', PR_BASE_REF: 'main' },
      { cwd: ROOT, gitRunner: runner },
    );
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('card');
    expect(result.card_id).toBe('AUD-045');
    expect(result.files).toEqual(['src/audio/musicTracks/theme.ts']);
    expect(result.warnings.some((warning) => warning.code === 'TEST_GLOB')).toBe(true);
    // The diff and tree were read from origin/main, never from the working tree or PR head.
    expect(calls).toContain('show origin/main:docs/backlog/AUD-045.md');
    expect(calls.some((call) => call.includes('origin/main...HEAD'))).toBe(true);

    // A failed diff read is a hard error (fail closed).
    const failing = scopeV5FromEnv(
      { PR_BODY: 'Workflow: tooling', PR_HEAD_REF: 'workflow/tool', PR_BASE_REF: 'main' },
      { cwd: ROOT, gitRunner: (args) => (args[0] === 'diff' ? { status: 1, stdout: '', stderr: 'no such ref' } : runner(args)) },
    );
    expect(failing.ok).toBe(false);
    expect(codes(failing)).toContain('DIFF_FAILED');

    // Missing env fails closed before any git call.
    const missing = scopeV5FromEnv({}, { cwd: ROOT, gitRunner: runner });
    expect(missing.ok).toBe(false);
    expect(codes(missing)).toEqual(['INVALID_REF', 'INVALID_REF', 'MISSING_MARKER']);
  });

  test('CLI entrypoint fails closed with a clear message', () => {
    const cli = spawnSync(process.execPath, ['scripts/ci-scope-v5.ts'], {
      cwd: ROOT,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      env: { ...process.env, PR_BODY: '', PR_HEAD_REF: '', PR_BASE_REF: '' },
    });
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain('PR scope check failed (v5)');
    // The helper runs as a direct script; package.json is a protected gate path and stays v4.
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['ci:scope:v5']).toBeUndefined();
    expect(pkg.scripts['ci:scope']).toBe('bun scripts/ci-scope.ts');
  });
});
