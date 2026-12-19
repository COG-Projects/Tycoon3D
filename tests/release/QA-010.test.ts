import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCESSIBILITY_RULES,
  BROWSER_RULES,
  CHECKLIST_REQUIRED_TOKENS,
  CHECKLIST_RULES,
  checkEvidenceRules,
  DEFAULT_RELEASE_COMMAND,
  PERFORMANCE_RULES,
  RELEASE_CHECKLIST_PATH,
  runReleaseCheck,
  SAVE_RULES,
  parseArgs,
  type ReleaseCheckOptions,
  type ReleaseCommandInfo,
} from '../../scripts/release-check';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'tycoon-release-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function fakeEvidenceFs(files: Record<string, string>): Pick<ReleaseCheckOptions, 'exists' | 'isFile' | 'readTextFile'> {
  const normalized = new Map<string, string>();
  for (const [rel, content] of Object.entries(files)) {
    normalized.set(path.resolve('/fake', rel), content);
  }
  return {
    exists: (absPath) => normalized.has(path.resolve(absPath)),
    isFile: (absPath) => normalized.has(path.resolve(absPath)),
    readTextFile: (absPath) => normalized.get(path.resolve(absPath)) ?? null,
  };
}

function allEvidenceFiles(overrides: Record<string, string | null> = {}): Record<string, string> {
  const files: Record<string, string> = {};
  const addRule = (rule: { path: string; mustContain?: readonly string[] }, fallback: string): void => {
    const override = overrides[rule.path];
    if (override === null) return;
    files[rule.path] = override ?? [fallback, ...(rule.mustContain ?? [])].join('\n');
  };
  for (const rule of CHECKLIST_RULES) {
    addRule(rule, '# Release checklist\nSigned off: test');
  }
  for (const rule of SAVE_RULES) addRule(rule, 'export const save = true;');
  for (const rule of BROWSER_RULES) addRule(rule, 'matrix content');
  for (const rule of ACCESSIBILITY_RULES) addRule(rule, 'audit content');
  for (const rule of PERFORMANCE_RULES) addRule(rule, 'performance content');
  return files;
}

describe('QA-010 release checklist document', () => {
  test('covers build, tests, board verify, saves, browsers, accessibility and performance and is signed off', () => {
    const doc = read(RELEASE_CHECKLIST_PATH);
    for (const token of CHECKLIST_REQUIRED_TOKENS) {
      expect(doc).toContain(token);
    }
    for (const phrase of [
      'bun run typecheck',
      'bun run build',
      'bun run check',
      'bun packages/board/board.ts verify',
      'docs/qa/browser-matrix.md',
      'docs/qa/accessibility.md',
      'tests/save/FND-015.test.ts',
      'tests/save/QA-007.test.ts',
      'tests/browser/QA-008.test.ts',
      'tests/a11y/QA-009.test.ts',
      'scripts/benchmark.ts',
      'tests/perf/QA-006.test.ts',
      'bun scripts/release-check.ts',
      'P0/P1',
      'Signed off:',
    ]) {
      expect(doc).toContain(phrase);
    }
    // Signed off with a date and owner, and the checklist references the recorded pass.
    expect(doc).toMatch(/Signed off: \d{4}-\d{2}-\d{2} UTC — worker-industry/);
    expect(doc).toContain('1720 pass, 0 fail');
    expect(doc).toContain('Sim tick (n=120, budget p95 ≤ 4 ms)');
    expect(doc).toContain('Draw calls: 12 / 180 budget');
    expect(doc).toContain('No P0/P1 browser issues remain open');
    expect(doc).toContain('No P0/P1 accessibility issues remain open');
    // Ticked items only; no open unchecked boxes on a signed-off checklist.
    expect(doc).not.toContain('- [ ]');
    expect(doc).toContain('- [x]');
  });
});

describe('QA-010 evidence rules', () => {
  test('all release evidence exists on the current tree', () => {
    for (const [name, rules] of [
      ['checklist', CHECKLIST_RULES],
      ['saves', SAVE_RULES],
      ['browsers', BROWSER_RULES],
      ['accessibility', ACCESSIBILITY_RULES],
      ['performance', PERFORMANCE_RULES],
    ] as const) {
      const outcome = checkEvidenceRules(rules, ROOT);
      expect(outcome.ok, `${name}: ${outcome.missing.join('; ')}`).toBe(true);
      expect(outcome.missing).toEqual([]);
    }
    expect(DEFAULT_RELEASE_COMMAND).toEqual(['bun', 'run', 'check']);
  });

  test('reports missing files, empty files and missing required tokens', () => {
    const missing = checkEvidenceRules(BROWSER_RULES, path.join(makeTempDir(), 'nowhere'));
    expect(missing.ok).toBe(false);
    expect(missing.missing.length).toBe(BROWSER_RULES.length);
    expect(missing.missing[0]).toContain('missing docs/qa/browser-matrix.md');

    const dir = makeTempDir();
    mkdirSync(path.join(dir, 'docs', 'qa'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'qa', 'browser-matrix.md'), '# Matrix\nChromium only\n');
    writeFileSync(path.join(dir, 'tests-browser-empty'), '');
    const partial = checkEvidenceRules(BROWSER_RULES, dir);
    expect(partial.ok).toBe(false);
    expect(partial.missing.some((line) => line.includes('Firefox'))).toBe(true);
    expect(partial.missing.some((line) => line.includes('WebKit'))).toBe(true);
    expect(partial.missing.some((line) => line.includes('P0/P1 issues: none'))).toBe(true);
    expect(partial.missing.some((line) => line.includes('tests/browser/QA-008.test.ts'))).toBe(true);

    const emptyChecklistDir = makeTempDir();
    mkdirSync(path.join(emptyChecklistDir, 'docs'), { recursive: true });
    writeFileSync(path.join(emptyChecklistDir, 'docs', 'release-checklist.md'), '   \n');
    const empty = checkEvidenceRules(CHECKLIST_RULES, emptyChecklistDir);
    expect(empty.ok).toBe(false);
    expect(empty.missing[0]).toContain('empty or unreadable');

    const unsignedDir = makeTempDir();
    mkdirSync(path.join(unsignedDir, 'docs'), { recursive: true });
    writeFileSync(
      path.join(unsignedDir, 'docs', 'release-checklist.md'),
      [...CHECKLIST_REQUIRED_TOKENS].filter((token) => token !== 'Signed off:').join('\n'),
    );
    const unsigned = checkEvidenceRules(CHECKLIST_RULES, unsignedDir);
    expect(unsigned.ok).toBe(false);
    expect(unsigned.missing.some((line) => line.includes('Signed off:'))).toBe(true);
  });

  test('uses injected fs hooks so each evidence group is checked independently', () => {
    const files = allEvidenceFiles();
    const ok = runReleaseCheck({
      cwd: '/fake',
      evidenceOnly: true,
      ...fakeEvidenceFs(files),
      log: () => {},
    });
    expect(ok.ok).toBe(true);
    expect(ok.results.map((entry) => entry.name)).toEqual([
      'evidence:checklist',
      'evidence:saves',
      'evidence:browsers',
      'evidence:accessibility',
      'evidence:performance',
    ]);
    expect(ok.results.every((entry) => entry.ok)).toBe(true);

    const broken = allEvidenceFiles({ 'docs/qa/accessibility.md': 'no sign-off here' });
    const failed = runReleaseCheck({
      cwd: '/fake',
      evidenceOnly: true,
      ...fakeEvidenceFs(broken),
      log: () => {},
    });
    expect(failed.ok).toBe(false);
    const a11y = failed.results.find((entry) => entry.name === 'evidence:accessibility')!;
    expect(a11y.ok).toBe(false);
    expect(a11y.detail).toContain('Sign-off');
    expect(failed.results.find((entry) => entry.name === 'evidence:saves')!.ok).toBe(true);

    const emptySave = allEvidenceFiles({ 'tests/save/QA-007.test.ts': '' });
    const failedEmpty = runReleaseCheck({
      cwd: '/fake',
      evidenceOnly: true,
      ...fakeEvidenceFs(emptySave),
      log: () => {},
    });
    expect(failedEmpty.ok).toBe(false);
    expect(failedEmpty.results.find((entry) => entry.name === 'evidence:saves')!.detail).toContain('empty');
  });
});

describe('QA-010 release check runner', () => {
  test('full run checks evidence then runs bun run check and logs a pass', () => {
    const calls: Array<{ command: readonly string[]; info: ReleaseCommandInfo }> = [];
    const logs: string[] = [];
    const report = runReleaseCheck({
      cwd: '/fake',
      ...fakeEvidenceFs(allEvidenceFiles()),
      runCommand: (command, info) => {
        calls.push({ command, info });
        return { status: 0 };
      },
      log: (line) => logs.push(line),
    });
    expect(report.ok).toBe(true);
    expect(report.evidenceOnly).toBe(false);
    expect(calls.length).toBe(1);
    expect(calls[0]!.command).toEqual(['bun', 'run', 'check']);
    expect(calls[0]!.info.cwd).toBe('/fake');
    expect(calls[0]!.info.timeoutMs).toBeGreaterThan(60_000);
    expect(report.results.length).toBe(6);
    expect(report.results[5]).toEqual({ name: 'command:bun run check', ok: true, detail: 'exit 0' });
    expect(logs.filter((line) => line.startsWith('PASS ')).length).toBe(6);
    expect(logs[logs.length - 1]).toBe('Release check passed.');
  });

  test('non-zero command exit, thrown runner and custom command fail the release check', () => {
    const base: ReleaseCheckOptions = {
      cwd: '/fake',
      ...fakeEvidenceFs(allEvidenceFiles()),
      log: () => {},
    };
    const exitTwo = runReleaseCheck({
      ...base,
      runCommand: () => ({ status: 2 }),
    });
    expect(exitTwo.ok).toBe(false);
    expect(exitTwo.results[5]).toEqual({ name: 'command:bun run check', ok: false, detail: 'exit 2' });

    const nullExit = runReleaseCheck({
      ...base,
      runCommand: () => ({ status: null, error: 'timed out' }),
    });
    expect(nullExit.ok).toBe(false);
    expect(nullExit.results[5]!.detail).toContain('timed out');

    const thrown = runReleaseCheck({
      ...base,
      runCommand: () => {
        throw new Error('spawn failed');
      },
    });
    expect(thrown.ok).toBe(false);
    expect(thrown.results[5]!.detail).toContain('spawn failed');

    const custom: string[][] = [];
    const customReport = runReleaseCheck({
      ...base,
      command: ['bun', 'test', 'tests/release'],
      runCommand: (command) => {
        custom.push([...command]);
        return { status: 0 };
      },
    });
    expect(customReport.ok).toBe(true);
    expect(custom).toEqual([['bun', 'test', 'tests/release']]);
    expect(customReport.results[5]!.name).toBe('command:bun test tests/release');
  });

  test('evidence-only run skips the release command and still fails on missing evidence', () => {
    let called = 0;
    const logs: string[] = [];
    const report = runReleaseCheck({
      cwd: '/fake',
      evidenceOnly: true,
      ...fakeEvidenceFs(allEvidenceFiles()),
      runCommand: () => {
        called += 1;
        return { status: 0 };
      },
      log: (line) => logs.push(line),
    });
    expect(called).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.results.length).toBe(5);

    const missing = runReleaseCheck({
      cwd: '/fake',
      evidenceOnly: true,
      ...fakeEvidenceFs(allEvidenceFiles({ 'docs/release-checklist.md': null })),
      log: () => {},
    });
    expect(missing.ok).toBe(false);
    expect(missing.results[0]!.ok).toBe(false);
    expect(missing.results[0]!.detail).toContain('missing docs/release-checklist.md');

    const failedLogs: string[] = [];
    const failing = runReleaseCheck({
      cwd: '/fake',
      evidenceOnly: true,
      ...fakeEvidenceFs({}),
      log: (line) => failedLogs.push(line),
    });
    expect(failing.ok).toBe(false);
    expect(failedLogs.some((line) => line.startsWith('FAIL evidence:save'))).toBe(true);
    expect(failedLogs[failedLogs.length - 1]).toBe('Release check failed.');
  });

  test('parseArgs reads --evidence, --root and --help', () => {
    const defaults = parseArgs([]);
    expect(defaults.evidenceOnly).toBe(false);
    expect(defaults.help).toBe(false);
    expect(defaults.root).toBe(ROOT);

    const parsed = parseArgs(['--evidence', '--root', path.join(ROOT, 'docs')]);
    expect(parsed.evidenceOnly).toBe(true);
    expect(parsed.root).toBe(path.join(ROOT, 'docs'));

    expect(parseArgs(['--help']).help).toBe(true);
    expect(parseArgs(['-h']).help).toBe(true);
    // --root without a value falls back to the repository root.
    expect(parseArgs(['--root']).root).toBe(ROOT);
  });
});

describe('QA-010 release check CLI', () => {
  test('runs evidence checks and exits 0 on the current repository', () => {
    const result = spawnSync(process.execPath, ['scripts/release-check.ts', '--evidence'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status).toBe(0);
    for (const group of ['checklist', 'saves', 'browsers', 'accessibility', 'performance']) {
      expect(result.stdout).toContain(`PASS evidence:${group}`);
    }
    expect(result.stdout).toContain('Release check passed.');
    expect(result.stdout).not.toContain('command:bun run check');
  });

  test('help flag prints usage and exits 0', () => {
    const result = spawnSync(process.execPath, ['scripts/release-check.ts', '--help'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: bun scripts/release-check.ts');
    expect(result.stdout).toContain('--evidence');
    expect(result.stdout).toContain('--root <dir>');
  });

  test('exits non-zero when checklist or evidence is missing', () => {
    const emptyRoot = makeTempDir();
    const result = spawnSync(
      process.execPath,
      [path.join(ROOT, 'scripts', 'release-check.ts'), '--evidence', '--root', emptyRoot],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('FAIL evidence:checklist');
    expect(result.stdout).toContain('Release check failed.');
    expect(result.stdout).toContain(`missing ${RELEASE_CHECKLIST_PATH}`);
  });

  test('script has no browser or three.js dependencies and exports the release check API', () => {
    const src = read('scripts/release-check.ts');
    expect(src).not.toContain("from 'three'");
    expect(src).not.toContain('document.');
    expect(src).not.toContain('window.');
    expect(src).toContain('export function runReleaseCheck');
    expect(src).toContain('export function checkEvidenceRules');
    expect(src).toContain('export function main');
    expect(src).toContain('process.exit(');
  });
});
