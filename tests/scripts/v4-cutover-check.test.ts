import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCS_BUDGETS, runCutoverCheck, type CutoverCheck, type CutoverReport } from '../../scripts/v4-cutover-check';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'v4-cutover-check.ts');
const CHECK_IDS = [
  'policy-shape',
  'policy-tooling-paths',
  'legacy-removal',
  'state-untracked-ignored',
  'docs-budgets',
  'docs-retired',
  'docs-active-clean',
  'cards-ready',
  'cards-verify',
  'ci-e2e-wiring',
];

let fixtureRepo = '';

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function buildFixture(): string {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'tycoon3d-cutover-fixture-'));
  for (const rel of ['scripts', 'packages/board', 'docs', 'tests/e2e', '.github']) {
    cpSync(path.join(ROOT, rel), path.join(repo, rel), { recursive: true });
  }
  // The v4 cutover script checks the pre-v5 doc layout. The live repo archives
  // those files, so the fixture restores them at their active paths.
  for (const rel of [
    'agents/roles/agent.md',
    'agents/roles/taskmaster.md',
    'agents/prompts/account-agent.md',
    'agents/prompts/account-taskmaster.md',
    'agents/prompts/first-message.md',
  ]) {
    cpSync(path.join(repo, 'docs/archive', rel), path.join(repo, 'docs', rel));
  }
  for (const rel of ['AGENTS.md', 'README.md', 'package.json', 'playwright.config.ts', '.gitignore']) {
    cpSync(path.join(ROOT, rel), path.join(repo, rel));
  }
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Cutover Test']);
  git(repo, ['config', 'user.email', 'cutover@example.com']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '--no-gpg-sign', '-m', 'fixture']);
  return repo;
}

afterEach(() => {
  if (!fixtureRepo) return;
  git(fixtureRepo, ['reset', '--hard', 'HEAD']);
  git(fixtureRepo, ['clean', '-fd']);
  rmSync(path.join(fixtureRepo, '.agents'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}, 60_000);

afterAll(() => {
  if (fixtureRepo) rmSync(fixtureRepo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}, 60_000);

function newFixture(): string {
  if (!fixtureRepo) fixtureRepo = buildFixture();
  return fixtureRepo;
}

const TEST_TIMEOUT_MS = 60_000;
const testWithTimeout = (name: string, fn: () => Promise<void> | void): void => {
  test(name, fn, TEST_TIMEOUT_MS);
};

function read(repo: string, rel: string): string {
  return readFileSync(path.join(repo, rel), 'utf8');
}

function write(repo: string, rel: string, text: string): void {
  writeFileSync(path.join(repo, rel), text, 'utf8');
}

function replaceInFile(repo: string, rel: string, search: string, replacement: string): void {
  const text = read(repo, rel);
  if (!text.includes(search)) throw new Error(`fixture file ${rel} does not contain expected text`);
  write(repo, rel, text.replace(search, replacement));
}

function findCheck(report: CutoverReport, id: string): CutoverCheck {
  const found = report.checks.find((check) => check.id === id);
  if (!found) throw new Error(`missing check ${id}`);
  return found;
}

function runCli(cwd: string, args: string[] = ['--json']): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
  });
}

function checkWithCli(repo: string): { status: number | null; report: CutoverReport; stderr: string } {
  const cli = runCli(repo);
  if (cli.status !== 0 && cli.status !== 1) {
    throw new Error(`cutover CLI failed to run (status ${String(cli.status)}): ${cli.stderr}`);
  }
  return { status: cli.status, report: JSON.parse(cli.stdout) as CutoverReport, stderr: cli.stderr };
}

function addThinCard(repo: string, id: string): void {
  write(
    repo,
    `docs/backlog/${id}.md`,
    [
      '---',
      `id: ${id}`,
      'title: Thin fixture card',
      'stage: 4',
      'lane: qa',
      'size: S',
      'planned: false',
      'deps: []',
      'write_paths:',
      `  - src/${id.toLowerCase()}.ts`,
      'acceptance:',
      '  - fixture check',
      '---',
      '',
      `# ${id}`,
      '',
      'Thin fixture card without context or test command.',
      '',
    ].join('\n'),
  );
}

function addForbiddenWritePathCard(repo: string, id: string): void {
  write(
    repo,
    `docs/backlog/${id}.md`,
    [
      '---',
      `id: ${id}`,
      'title: Bad write path fixture card',
      'stage: 4',
      'lane: qa',
      'size: S',
      'planned: false',
      'deps: []',
      'write_paths:',
      `  - docs/backlog/${id}.md`,
      'acceptance:',
      '  - fixture check',
      '---',
      '',
      `# ${id}`,
      '',
      '## Context / Why',
      '',
      'This fixture card has enough real context words to pass the card readiness rule and it checks that board verify fails on a forbidden write path.',
      '',
      '## Test command',
      '',
      'bun test tests/scripts/v4-cutover-check.test.ts',
      '',
    ].join('\n'),
  );
}

describe('v4 cutover readiness check (FND-054)', () => {
  testWithTimeout('passing fixture: all checks pass, --json output is valid, exit 0, and nothing is written', async () => {
    const repo = newFixture();
    const before = git(repo, ['status', '--porcelain']);
    const report = checkWithCli(repo).report;
    expect(report.ok).toBe(true);
    expect(report.checks.map((check) => check.id)).toEqual(CHECK_IDS);
    for (const check of report.checks) {
      expect(check.ok, `${check.id}: ${check.detail}`).toBe(true);
      expect(typeof check.detail).toBe('string');
      expect(check.detail.length).toBeGreaterThan(0);
    }
    expect(git(repo, ['status', '--porcelain'])).toBe(before);

    const cli = runCli(repo);
    expect(cli.status, cli.stderr).toBe(0);
    const parsed = JSON.parse(cli.stdout) as CutoverReport;
    expect(parsed.ok).toBe(true);
    expect(parsed.checks.map((check) => check.id)).toEqual(CHECK_IDS);
    for (const check of parsed.checks) {
      expect(typeof check.id).toBe('string');
      expect(typeof check.ok).toBe('boolean');
      expect(typeof check.detail).toBe('string');
      expect(check.ok).toBe(true);
    }
    expect(git(repo, ['status', '--porcelain'])).toBe(before);

    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts['cutover:check']).toBe('bun scripts/v4-cutover-check.ts');
    expect(existsSync(path.join(repo, '.agents', 'board', 'state.json'))).toBe(false);
  });

  testWithTimeout('fails policy-shape when a policy flag or list is broken and --json exits 1', async () => {
    const repo = newFixture();
    replaceInFile(repo, 'packages/board/policy.ts', 'export const FULL_CHECK_ON_EVERY_PR = true;', 'export const FULL_CHECK_ON_EVERY_PR = false;');
    const { status, report } = checkWithCli(repo);
    expect(status).toBe(1);
    expect(report.ok).toBe(false);
    const check = findCheck(report, 'policy-shape');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('packages/board/policy.ts');
    expect(check.detail).toContain('FULL_CHECK_ON_EVERY_PR');
  });

  testWithTimeout('fails policy-tooling-paths when a required docs path is missing', async () => {
    const repo = newFixture();
    replaceInFile(repo, 'packages/board/policy.ts', "  'docs/archive/**',", '');
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'policy-tooling-paths');
    expect(report.ok).toBe(false);
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('packages/board/policy.ts');
    expect(check.detail).toContain('docs/archive/**');
  });

  testWithTimeout('fails policy-tooling-paths when a pattern overlaps src/**', async () => {
    const repo = newFixture();
    replaceInFile(
      repo,
      'packages/board/policy.ts',
      'export const TOOLING_PATHS: readonly string[] = Object.freeze([',
      "export const TOOLING_PATHS: readonly string[] = Object.freeze([\n  'src/**',",
    );
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'policy-tooling-paths');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('src/**');
    expect(check.detail).toContain('overlaps');
    expect(findCheck(report, 'policy-shape').ok).toBe(true);
  });

  testWithTimeout('fails legacy-removal when active code mentions the retired legacy command', async () => {
    const repo = newFixture();
    appendFileSync(path.join(repo, 'packages/board/board-page.ts'), `\nexport const legacyFixture = '${['all', 'hands'].join('')}';\n`);
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'legacy-removal');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('packages/board/board-page.ts');
    expect(check.detail).toContain('legacy');
  });

  testWithTimeout('fails legacy-removal when the retired camel-case state field leaks outside migration code', async () => {
    const repo = newFixture();
    appendFileSync(path.join(repo, 'packages/board/board-page.ts'), `\nexport const legacyFieldFixture = '${['all', 'Hands'].join('')}';\n`);
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'legacy-removal');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('packages/board/board-page.ts');
    expect(findCheck(report, 'policy-shape').ok).toBe(true);
  });

  testWithTimeout('fails legacy-removal when open-PR polling code returns', async () => {
    const repo = newFixture();
    const token = ['open', 'Prs'].join('');
    appendFileSync(path.join(repo, 'packages/board/board-server.ts'), `\nexport const legacyPollingFixture = '${token}';\n`);
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'legacy-removal');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('packages/board/board-server.ts');
    expect(check.detail).toContain('open-PR polling');
  });

  testWithTimeout('fails state-untracked-ignored when state.json is tracked', async () => {
    const repo = newFixture();
    mkdirSync(path.join(repo, '.agents', 'board'), { recursive: true });
    write(repo, '.agents/board/state.json', '{"version":3}\n');
    git(repo, ['add', '-f', '.agents/board/state.json']);
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'state-untracked-ignored');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('.agents/board/state.json');
    expect(check.detail.toLowerCase()).toContain('tracked');
  });

  testWithTimeout('fails state-untracked-ignored when state.json is not ignored', async () => {
    const repo = newFixture();
    replaceInFile(repo, '.gitignore', '.agents/board/state.json', '');
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'state-untracked-ignored');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('.agents/board/state.json');
    expect(check.detail).toContain('.gitignore');
  });

  testWithTimeout('fails docs-budgets when an active doc exceeds its byte budget', async () => {
    const repo = newFixture();
    appendFileSync(path.join(repo, 'AGENTS.md'), `\n${'x'.repeat(DOCS_BUDGETS['AGENTS.md'] ?? 12288)}\n`);
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'docs-budgets');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('AGENTS.md');
    expect(check.detail).toContain('12288');
  });

  testWithTimeout('fails docs-retired for an active retired file, active work dir, and missing archive file', async () => {
    const repo = newFixture();
    write(repo, 'docs/agents/roles/lead.md', 'retired role must not be active\n');
    mkdirSync(path.join(repo, 'docs', 'agents', 'work'), { recursive: true });
    write(repo, 'docs/agents/work/old-report.md', 'old report\n');
    unlinkSync(path.join(repo, 'docs', 'archive', 'agents', 'roles', 'lead.md'));
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'docs-retired');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('docs/agents/roles/lead.md');
    expect(check.detail).toContain('docs/agents/work');
    expect(check.detail).toContain('docs/archive/agents/roles/lead.md');
  });

  testWithTimeout('fails docs-active-clean for a personal machine path and the dummy copy name', async () => {
    const repo = newFixture();
    const personal = ['C:', 'Users', ['Crim', 'son'].join('')].join('\\');
    appendFileSync(path.join(repo, 'scripts', 'check.ts'), `\n// fixture ${personal}\n`);
    appendFileSync(path.join(repo, 'README.md'), `\n${['tycoon3d', 'HM'].join('')}\n`);
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'docs-active-clean');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('scripts/check.ts');
    expect(check.detail).toContain('README.md');
    expect(check.detail).toContain('personal Windows home path');
    expect(check.detail).toContain('dummy copy');
  });

  testWithTimeout('fails cards-ready when a card is thin via cardReady', async () => {
    const repo = newFixture();
    addThinCard(repo, 'QA-900');
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'cards-ready');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('docs/backlog/QA-900.md');
    expect(check.detail).toContain('cardReady failed');
  });

  testWithTimeout('fails cards-verify when verify --cards-only rejects an invalid card pool', async () => {
    const repo = newFixture();
    addForbiddenWritePathCard(repo, 'QA-901');
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'cards-verify');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('packages/board/board.ts verify --cards-only failed');
    expect(check.detail).toContain('QA-901');
    expect(check.detail).toContain('docs/backlog');
    expect(findCheck(report, 'cards-ready').ok).toBe(true);
  });

  testWithTimeout('fails ci-e2e-wiring when pull_request loses the workflow/v4 base', async () => {
    const repo = newFixture();
    replaceInFile(repo, '.github/workflows/ci.yml', 'branches: [main, workflow/v4]', 'branches: [main]');
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'ci-e2e-wiring');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('.github/workflows/ci.yml');
    expect(check.detail).toContain('workflow/v4');
  });

  testWithTimeout('fails ci-e2e-wiring for missing specs, wrong playwright testDir, and a missing E2E command', async () => {
    const repo = newFixture();
    unlinkSync(path.join(repo, 'tests', 'e2e', 'board.spec.ts'));
    unlinkSync(path.join(repo, 'tests', 'e2e', 'boot.spec.ts'));
    replaceInFile(repo, 'playwright.config.ts', "testDir: './tests/e2e'", "testDir: './wrong'");
    replaceInFile(repo, '.github/workflows/ci.yml', 'run: bun run test:e2e', 'run: echo skipped');
    const report = checkWithCli(repo).report;
    const check = findCheck(report, 'ci-e2e-wiring');
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('playwright.config.ts');
    expect(check.detail).toContain('tests/e2e');
    expect(check.detail).toContain('.github/workflows/ci.yml');
    expect(check.detail).toContain('test:e2e');
  });
});
