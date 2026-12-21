import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluatePrScope, parseBasePolicy, scopeFromEnv } from '../../scripts/ci-scope';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function cardMarkdown(id: string, writePaths: string[]): string {
  return [
    '---',
    `id: ${id}`,
    'title: Scope test card',
    'stage: 4',
    'lane: foundation',
    'size: S',
    'planned: false',
    'deps: []',
    'write_paths:',
    ...writePaths.map((entry) => `  - ${entry}`),
    'acceptance:',
    '  - scope test',
    '---',
    '',
    `# ${id}`,
    '',
  ].join('\n');
}

const BASE_TOOLING = [
  'packages/board/**',
  'scripts/**',
  'tests/scripts/**',
  'docs/backlog/**',
  'tests/e2e/**',
  'tests/architecture/**',
  'docs/archive/**',
  'docs/agent-requests/**',
  'docs/gates/**',
  'docs/handoff.md',
  'AGENTS.md',
  'README.md',
  'package.json',
  'playwright.config.ts',
];

function policyText(toolingPaths: string[] = BASE_TOOLING, requiredChecks: string[] = ['PR check', 'E2E smoke']): string {
  return [
    '// fixture base policy',
    'export const TOOLING_PATHS: readonly string[] = Object.freeze([',
    ...toolingPaths.map((entry) => `  '${entry}',`),
    ']);',
    `export const REQUIRED_CHECKS: readonly string[] = Object.freeze([${requiredChecks.map((entry) => `'${entry}'`).join(', ')}]);`,
    '',
  ].join('\n');
}

function makeRepo(
  cardId = 'FND-047',
  writePaths = ['scripts/ci-scope.ts', 'tests/scripts/**', 'packages/board/policy.ts'],
  policy: string | false = policyText(),
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-ci-scope-'));
  temps.push(dir);
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Scope Test']);
  git(dir, ['config', 'user.email', 'scope@example.com']);
  mkdirSync(path.join(dir, 'docs', 'backlog'), { recursive: true });
  writeFileSync(path.join(dir, 'docs', 'backlog', `${cardId}.md`), cardMarkdown(cardId, writePaths), 'utf8');
  writeFileSync(path.join(dir, 'README.md'), '# fixture\n', 'utf8');
  const baseFiles = ['docs/backlog', 'README.md'];
  if (policy !== false) {
    mkdirSync(path.join(dir, 'packages', 'board'), { recursive: true });
    writeFileSync(path.join(dir, 'packages', 'board', 'policy.ts'), policy, 'utf8');
    baseFiles.push('packages/board/policy.ts');
  }
  git(dir, ['add', ...baseFiles]);
  git(dir, ['commit', '-m', 'base']);
  git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return dir;
}

function startBranch(dir: string, branch: string): void {
  git(dir, ['checkout', '-b', branch]);
}

function commitFile(dir: string, file: string, content = 'fixture\n', message = `change ${file}`): void {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  git(dir, ['add', file]);
  git(dir, ['commit', '-m', message]);
}

function scope(dir: string, body: string, headRef: string, baseRef = 'main') {
  return evaluatePrScope({ body, headRef, baseRef, cwd: dir });
}

describe('PR scope check (FND-047)', () => {
  test('passes a card PR whose branch matches and every changed file is in the card write_paths', () => {
    const dir = makeRepo();
    startBranch(dir, 'card/FND-047-taskmaster-a1');
    commitFile(dir, 'scripts/ci-scope.ts', '// scope\n');
    commitFile(dir, 'tests/scripts/ci-scope.test.ts', '// test\n');
    const result = scope(dir, 'Card: FND-047 — Enforce PR scope\n\n## Evidence\n\nfull check passed', 'card/FND-047-taskmaster-a1');
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('card');
    expect(result.cardId).toBe('FND-047');
    expect(result.files.sort()).toEqual(['scripts/ci-scope.ts', 'tests/scripts/ci-scope.test.ts']);
    expect(result.errors).toEqual([]);
  });

  test('passes a card PR on a fresh -q<epoch> branch from a quarantined claim', () => {
    const dir = makeRepo();
    startBranch(dir, 'card/FND-047-agent-a1-q3');
    commitFile(dir, 'scripts/ci-scope.ts', '// scope\n');
    const result = scope(dir, 'Card: FND-047 — Fresh branch', 'card/FND-047-agent-a1-q3');
    expect(result.ok).toBe(true);
    expect(result.branch).toBe('card/FND-047-agent-a1-q3');
  });

  test('fails a card PR with an out-of-scope file', () => {
    const dir = makeRepo();
    startBranch(dir, 'card/FND-047-agent-a1');
    commitFile(dir, 'scripts/ci-scope.ts', '// scope\n');
    commitFile(dir, 'src/sim/not-allowed.ts', '// out of scope\n');
    const result = scope(dir, 'Card: FND-047 — Enforce PR scope', 'card/FND-047-agent-a1');
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/Out-of-scope file\(s\) for card FND-047: src\/sim\/not-allowed\.ts/);
  });

  test('fails when the card file is missing from the base ref', () => {
    const dir = makeRepo();
    startBranch(dir, 'card/FND-999-agent-a1');
    commitFile(dir, 'scripts/ci-scope.ts', '// scope\n');
    const result = scope(dir, 'Card: FND-999 — Missing base card', 'card/FND-999-agent-a1');
    expect(result.ok).toBe(false);
    expect(result.cardId).toBe('FND-999');
    expect(result.errors.join('\n')).toMatch(/missing from origin\/main/);
  });

  test('fails a card PR with a wrong branch name or a branch ID that does not match the Card line', () => {
    const dir = makeRepo();
    startBranch(dir, 'card/FND-047-agent-c1');
    commitFile(dir, 'scripts/ci-scope.ts', '// scope\n');
    const wrongPattern = scope(dir, 'Card: FND-047 — Wrong branch', 'card/FND-047-agent-c1');
    expect(wrongPattern.ok).toBe(false);
    expect(wrongPattern.errors.join('\n')).toMatch(/must match card\/<ID>-\(agent\|taskmaster\)-\[ab\]\[1-5\]/);

    const mismatch = scope(dir, 'Card: FND-047 — Wrong ID', 'card/FND-048-taskmaster-a1');
    expect(mismatch.ok).toBe(false);
    expect(mismatch.errors.join('\n')).toMatch(/does not match Card: FND-047/);

    const feature = scope(dir, 'Card: FND-047 — Feature branch', 'feature/scope');
    expect(feature.ok).toBe(false);
    expect(feature.errors.join('\n')).toMatch(/must match card\/<ID>/);
  });

  test('fails a PR with an empty diff', () => {
    const dir = makeRepo();
    startBranch(dir, 'card/FND-047-taskmaster-a1');
    const result = scope(dir, 'Card: FND-047 — Empty diff', 'card/FND-047-taskmaster-a1');
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/empty/);
  });

  test('passes a tooling PR when every changed file is inside TOOLING_PATHS', () => {
    const dir = makeRepo();
    startBranch(dir, 'workflow/tooling-scope');
    commitFile(dir, 'packages/board/policy.ts', '// policy\n');
    commitFile(dir, 'tests/scripts/ci-scope.test.ts', '// test\n');
    commitFile(dir, 'docs/backlog/FND-047.md', 'note\n');
    const result = scope(dir, 'Workflow: tooling\n\nTooling only.', 'workflow/tooling-scope');
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('tooling');
    expect(result.files.sort()).toEqual(['docs/backlog/FND-047.md', 'packages/board/policy.ts', 'tests/scripts/ci-scope.test.ts']);
  });

  test('fails a tooling PR with a file outside the allowlist', () => {
    const dir = makeRepo();
    startBranch(dir, 'workflow/tooling-scope');
    commitFile(dir, 'docs/design/notes.md', 'outside\n');
    const result = scope(dir, 'Workflow: tooling', 'workflow/tooling-scope');
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/outside TOOLING_PATHS: docs\/design\/notes\.md/);
  });

  test('loads TOOLING_PATHS and REQUIRED_CHECKS from base policy, not the PR head', () => {
    const dir = makeRepo('FND-053', ['scripts/ci-scope.ts', 'tests/scripts/**', 'packages/board/policy.ts'], policyText(BASE_TOOLING, ['Base check', 'Other check']));
    startBranch(dir, 'workflow/tooling-scope');
    commitFile(dir, 'packages/board/policy.ts', policyText([...BASE_TOOLING, 'docs/design/**'], ['PR check', 'E2E smoke']));
    commitFile(dir, 'docs/design/notes.md', 'widened in the PR head\n');
    const result = scope(dir, 'Workflow: tooling', 'workflow/tooling-scope');
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/outside TOOLING_PATHS: docs\/design\/notes\.md/);
    expect(result.requiredChecks).toEqual(['Base check', 'Other check']);
    expect(result.toolingPaths).not.toContain('docs/design/**');
  });

  test('fails clearly when the base policy cannot be read', () => {
    const dir = makeRepo('FND-053', ['scripts/ci-scope.ts', 'tests/scripts/**', 'packages/board/policy.ts'], false);
    startBranch(dir, 'workflow/tooling-scope');
    commitFile(dir, 'tests/scripts/foo.test.ts', '// change\n');
    const result = scope(dir, 'Workflow: tooling', 'workflow/tooling-scope');
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/Could not read base policy packages\/board\/policy\.ts from origin\/main/);
    expect(result.files).toEqual([]);
  });

  test('parses base policy arrays and rejects a policy that allows src/**', () => {
    const parsed = parseBasePolicy(policyText(['scripts/**', 'AGENTS.md'], ['PR check', 'E2E smoke']));
    expect(parsed).toEqual({ toolingPaths: ['scripts/**', 'AGENTS.md'], requiredChecks: ['PR check', 'E2E smoke'] });
    expect(() => parseBasePolicy(policyText(['scripts/**', 'src/**']))).toThrow(/src/);
    expect(() => parseBasePolicy('export const TOOLING_PATHS = [];')).toThrow(/TOOLING_PATHS/);
    expect(() => parseBasePolicy("export const TOOLING_PATHS = ['scripts/**'];\nexport const REQUIRED_CHECKS = [];")).toThrow(/REQUIRED_CHECKS/);
  });

  test('supports local env overrides for tooling paths and required checks', () => {
    const dir = makeRepo();
    startBranch(dir, 'workflow/tooling-scope');
    commitFile(dir, 'docs/design/notes.md', 'override path\n');
    const base = scope(dir, 'Workflow: tooling', 'workflow/tooling-scope');
    expect(base.ok).toBe(false);
    const overridden = scopeFromEnv(
      {
        PR_BODY: 'Workflow: tooling',
        PR_HEAD_REF: 'workflow/tooling-scope',
        PR_BASE_REF: 'main',
        CI_SCOPE_TOOLING_PATHS: 'docs/design/**,packages/board/**',
        CI_SCOPE_REQUIRED_CHECKS: '["Local check"]',
      },
      { cwd: dir },
    );
    expect(overridden.ok).toBe(true);
    expect(overridden.requiredChecks).toEqual(['Local check']);
    expect(overridden.toolingPaths).toEqual(['docs/design/**', 'packages/board/**']);
  });

  test('fails a tooling PR that changes src/** and names the source file', () => {
    const dir = makeRepo();
    startBranch(dir, 'workflow/tooling-scope');
    commitFile(dir, 'src/sim/not-allowed.ts', '// game code\n');
    const result = scope(dir, 'Workflow: tooling', 'workflow/tooling-scope');
    expect(result.ok).toBe(false);
    const text = result.errors.join('\n');
    expect(text).toMatch(/Tooling PR cannot change src\/\*\*: src\/sim\/not-allowed\.ts/);
    expect(text).not.toMatch(/outside TOOLING_PATHS: src\/sim\/not-allowed\.ts/);
  });

  test('fails a game PR with no Card line and no Workflow: tooling marker with guidance', () => {
    const dir = makeRepo();
    startBranch(dir, 'feature/game-change');
    commitFile(dir, 'tests/scripts/foo.test.ts', '// change\n');
    const noMarker = scope(dir, 'Update the game', 'feature/game-change');
    expect(noMarker.ok).toBe(false);
    expect(noMarker.errors.join('\n')).toMatch(/Card: <CARD-ID>.*Workflow: tooling/);

    const badWorkflow = scope(dir, 'Workflow: game', 'feature/game-change');
    expect(badWorkflow.ok).toBe(false);
    expect(badWorkflow.errors.join('\n')).toMatch(/Card: <CARD-ID>.*Workflow: tooling/);
  });

  test('reads PR_BODY, PR_HEAD_REF and PR_BASE_REF from env and never shell-interpolates PR text', () => {
    const dir = makeRepo();
    startBranch(dir, 'card/FND-047-taskmaster-a1');
    commitFile(dir, 'scripts/ci-scope.ts', '// scope\n');
    const body = 'Card: FND-047 — Scope test\n\nEvidence $(touch injected.txt) and `touch injected2.txt`';
    const fromEnv = scopeFromEnv(
      { PR_BODY: body, PR_HEAD_REF: 'card/FND-047-taskmaster-a1', PR_BASE_REF: 'main' },
      { cwd: dir },
    );
    expect(fromEnv.ok).toBe(true);
    expect(fromEnv.files).toEqual(['scripts/ci-scope.ts']);

    const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ci-scope.ts')], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PR_BODY: body, PR_HEAD_REF: 'card/FND-047-taskmaster-a1', PR_BASE_REF: 'main' },
    });
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain('PR scope OK (card FND-047, 1 changed file(s), base main)');
    expect(existsSync(path.join(dir, 'injected.txt'))).toBe(false);
    expect(existsSync(path.join(dir, 'injected2.txt'))).toBe(false);
  });

  test('reports missing env values clearly', () => {
    const result = scopeFromEnv({});
    expect(result.ok).toBe(false);
    const text = result.errors.join('\n');
    expect(text).toMatch(/PR_BASE_REF is required/);
    expect(text).toMatch(/PR_HEAD_REF is required/);
    expect(text).toMatch(/Card: <CARD-ID>.*Workflow: tooling/);
  });
});

describe('CI workflow and package wiring (FND-047)', () => {
  test('package.json defines ci:scope', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['ci:scope']).toBe('bun scripts/ci-scope.ts');
  });

  test('ci.yml runs scope and full check on PRs to main and workflow/v4 with timeout 20', () => {
    const ci = readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const prSection = ci.slice(ci.indexOf('pull_request:'), ci.indexOf('workflow_dispatch:'));
    expect(prSection).toContain('branches: [main, workflow/v4]');
    const prJob = ci.slice(ci.indexOf('  pr-check:'), ci.indexOf('  full-check:'));
    expect(prJob).toContain('name: PR check');
    expect(prJob).toContain('timeout-minutes: 20');
    expect(prJob).toContain('run: bun run ci:scope');
    expect(prJob).toContain('run: bun run check');
    expect(prJob).toContain('PR_BODY: ${{ github.event.pull_request.body }}');
    expect(prJob).toContain('PR_HEAD_REF: ${{ github.head_ref }}');
    expect(prJob).toContain('PR_BASE_REF: ${{ github.base_ref }}');
    expect(prJob.indexOf('run: bun run ci:scope')).toBeLessThan(prJob.indexOf('run: bun run check'));
    expect(prJob).not.toContain('check:fast');
    expect(prJob).not.toContain('Choose gate');
    expect(prJob).not.toContain('mode=full');
    expect(prJob).not.toContain('grep -Eq');
  });

  test('Full check (main) stays on push to main and workflow_dispatch only', () => {
    const ci = readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const fullJob = ci.slice(ci.indexOf('  full-check:'));
    expect(fullJob).toContain('name: Full check (main)');
    expect(fullJob).toContain("if: github.event_name == 'push' || github.event_name == 'workflow_dispatch'");
    expect(fullJob).toContain('run: bun run check');
    expect(fullJob).not.toContain('bun run ci:scope');
  });
});
