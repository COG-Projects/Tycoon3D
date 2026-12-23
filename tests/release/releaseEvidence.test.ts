import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchmarkStatusSource } from '../../scripts/benchmark';
import {
  CHECKLIST_REQUIRED_TOKENS,
  CHECKLIST_RULES,
  checkEvidenceRules,
  STATUS_RULES,
} from '../../scripts/release-check';
import {
  countOpenP1Bugs,
  extractHumanGateLines,
  generateStatusReport,
  HUMAN_GATES,
  parseHumanGateStatuses,
  renderStatusReport,
  STATUS_REPORT_PATH,
  type StatusReportInput,
} from '../../scripts/status-report';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'tycoon-status-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const FAKE_BENCHMARK: BenchmarkStatusSource = {
  trucks: 300,
  mapSize: 256,
  hardware: { label: 'Test CPU 8-core, 16384 MB RAM, test (test), Bun test' },
  tick: { samples: 120, p50Ms: 0.02, p95Ms: 0.05 },
  frame: { samples: 60, p50Ms: 0.4, p95Ms: 0.6 },
  budgets: { simTickP95Ms: 4, frameP95Ms: 16.67, drawCalls: 180, triangles: 260000 },
  drawCalls: 12,
  triangles: 10128,
  fps: 2500,
  effectiveFps: 1666.7,
  targetFps: 60,
  ok: true,
  failures: [],
};

const FIXED_INPUT: StatusReportInput = {
  commitSha: '0123456789abcdef0123456789abcdef01234567',
  generatedAt: '2026-12-22T12:34:56.789Z',
  fullCheck: { command: 'bun run check', summary: '1820 pass, 0 fail on main' },
  e2e: { command: 'bun run test:e2e', summary: 'playwright suite passed' },
  openP1: { count: 3, source: 'counted from docs/qa/bug-bash.md triage table' },
  benchmark: {
    command: 'bun scripts/benchmark.ts',
    lines: ['Sim tick: p50 0.0200 ms, p95 0.0500 ms', 'Result: PASS'],
  },
};

const BUG_BASH_SAMPLE = [
  '| ID | Sev | Status | Area |',
  '|---|---|---|---|',
  '| P1-01 | P1 | Open | Network |',
  '| P1-02 | P1 | Fixed | Network |',
  '| P1-03 | P1 | Open | UI |',
  '| P2-01 | P2 | Open | Accessibility |',
  '| P1-04 | P1 | Open | Renderer |',
].join('\n');

describe('status report rendering', () => {
  test('renders dated commit, full check, E2E, open P1, benchmark and human gates', () => {
    const report = renderStatusReport(FIXED_INPUT);
    expect(report).toContain('Date: 2026-12-22 UTC');
    expect(report).toContain('Timestamp: 2026-12-22T12:34:56.789Z');
    expect(report).toContain(`Commit SHA: ${FIXED_INPUT.commitSha}`);
    expect(report).toContain('Latest full check command: `bun run check`');
    expect(report).toContain('Latest full check summary: 1820 pass, 0 fail on main');
    expect(report).toContain('E2E command: `bun run test:e2e`');
    expect(report).toContain('E2E result: playwright suite passed');
    expect(report).toContain('Open P1 count: 3 (counted from docs/qa/bug-bash.md triage table)');
    expect(report).toContain('Command: `bun scripts/benchmark.ts`');
    expect(report).toContain('- Sim tick: p50 0.0200 ms, p95 0.0500 ms');
    expect(report).toContain('- Result: PASS');
    expect(report).toContain('## Human gates');
    expect(report).toContain('never auto-fills a gate');

    const gateLines = extractHumanGateLines(report);
    expect(gateLines.length).toBe(HUMAN_GATES.length);
    for (const line of gateLines) {
      expect(line.endsWith(': PENDING')).toBe(true);
      expect(line).not.toContain('PASS');
    }
    expect(extractHumanGateLines(report).some((line) => line.endsWith(': PASS'))).toBe(false);
  });

  test('keeps a hand-written PASS from an existing report and never auto-fills other gates', () => {
    const playtestLabel = HUMAN_GATES.find((gate) => gate.id === 'playtest')!.label;
    const existing = [
      '# Tycoon 3D status report',
      '## Human gates',
      '',
      `- ${playtestLabel}: PASS`,
      '',
    ].join('\n');

    expect(parseHumanGateStatuses(existing).get('playtest')).toBe('PASS');
    expect(parseHumanGateStatuses(existing).size).toBe(1);

    const kept = renderStatusReport(FIXED_INPUT, existing);
    const lines = extractHumanGateLines(kept);
    expect(lines.find((line) => line.startsWith(`- ${playtestLabel}: `))).toBe(
      `- ${playtestLabel}: PASS`,
    );
    expect(lines.filter((line) => line.endsWith(': PASS')).length).toBe(1);
    expect(lines.filter((line) => line.endsWith(': PENDING')).length).toBe(HUMAN_GATES.length - 1);

    // A report without an explicit hand-written PASS stays PENDING even if other text says PASS.
    const unrelated = '# status\n\nAll checks PASS.\n';
    expect(parseHumanGateStatuses(unrelated).size).toBe(0);
    const unrelatedReport = renderStatusReport(FIXED_INPUT, unrelated);
    for (const line of extractHumanGateLines(unrelatedReport)) {
      expect(line.endsWith(': PENDING')).toBe(true);
    }
  });

  test('counts only P1 rows whose status is Open in the bug-bash table', () => {
    expect(countOpenP1Bugs(BUG_BASH_SAMPLE)).toBe(3);
    expect(countOpenP1Bugs('# no table\n')).toBe(0);
  });
});

describe('status report generator', () => {
  test('writes docs/status.md in the target root with recorded facts and human gates pending', () => {
    const dir = makeTempDir();
    mkdirSync(path.join(dir, 'docs', 'qa'), { recursive: true });
    writeFileSync(path.join(dir, 'docs', 'qa', 'bug-bash.md'), BUG_BASH_SAMPLE);
    let benchmarkCalls = 0;

    const result = generateStatusReport({
      root: dir,
      commitSha: 'abcdef0123456789abcdef0123456789abcdef01',
      now: new Date('2026-12-22T09:08:07.000Z'),
      fullCheckSummary: 'full check recorded by CI',
      e2eResult: 'perf spec passed',
      runBenchmark: () => {
        benchmarkCalls += 1;
        return FAKE_BENCHMARK;
      },
      log: () => {},
    });

    expect(result.path).toBe(path.join(dir, STATUS_REPORT_PATH));
    expect(benchmarkCalls).toBe(1);
    const written = readFileSync(result.path, 'utf8');
    expect(written).toBe(result.content);
    expect(written).toContain('Date: 2026-12-22 UTC');
    expect(written).toContain('Commit SHA: abcdef0123456789abcdef0123456789abcdef01');
    expect(written).toContain('Latest full check summary: full check recorded by CI');
    expect(written).toContain('E2E result: perf spec passed');
    expect(written).toContain('Open P1 count: 3');
    expect(written).toContain('Sim tick (n=120, budget p95 <= 4 ms): p50 0.0200 ms, p95 0.0500 ms');
    expect(written).toContain('Draw calls: 12 / 180 budget');
    expect(written).toContain('Triangles: 10128 / 260000 budget');
    expect(written).toContain('Result: PASS');
    for (const line of extractHumanGateLines(written)) expect(line.endsWith(': PENDING')).toBe(true);

    // An existing hand-written PASS survives regeneration; other gates stay PENDING.
    const playtestLabel = HUMAN_GATES.find((gate) => gate.id === 'playtest')!.label;
    writeFileSync(
      result.path,
      written.replace(`- ${playtestLabel}: PENDING`, `- ${playtestLabel}: PASS`),
    );
    const again = generateStatusReport({
      root: dir,
      commitSha: 'abcdef0123456789abcdef0123456789abcdef01',
      now: new Date('2026-12-23T00:00:00.000Z'),
      benchmark: FAKE_BENCHMARK,
      log: () => {},
    });
    const lines = extractHumanGateLines(again.content);
    expect(lines.find((line) => line.startsWith(`- ${playtestLabel}: `))).toBe(
      `- ${playtestLabel}: PASS`,
    );
    expect(lines.filter((line) => line.endsWith(': PASS')).length).toBe(1);
    expect(again.content).toContain('Date: 2026-12-23 UTC');
  });

  test('uses explicit defaults when no recorded full-check or E2E summary is given', () => {
    const dir = makeTempDir();
    const result = generateStatusReport({
      root: dir,
      commitSha: 'feedfacefeedfacefeedfacefeedfacefeedface',
      now: new Date('2026-12-22T00:00:00.000Z'),
      benchmark: FAKE_BENCHMARK,
      log: () => {},
    });
    expect(result.content).toContain('Latest full check command: `bun run check`');
    expect(result.content).toContain('not recorded in this run');
    expect(result.content).toContain('E2E command: `bun run test:e2e`');
    expect(result.content).toContain('Open P1 count: unknown (docs/qa/bug-bash.md not found)');
    expect(result.content).toContain('Result: PASS');
    for (const line of extractHumanGateLines(result.content)) expect(line.endsWith(': PENDING')).toBe(true);
  });
});

describe('release checklist, playtest and evidence files', () => {
  test('release status rules pass on the current tree', () => {
    const outcome = checkEvidenceRules(STATUS_RULES, ROOT);
    expect(outcome.ok, outcome.missing.join('; ')).toBe(true);
  });

  test('committed docs/status.md holds the required fields and valid human gate values', () => {
    const doc = read(STATUS_REPORT_PATH);
    expect(doc).toContain('Date: ');
    expect(doc).toMatch(/Commit SHA: [0-9a-f]{40}/);
    expect(doc).toContain('Latest full check command:');
    expect(doc).toContain('Latest full check summary:');
    expect(doc).toContain('E2E result:');
    expect(doc).toContain('Open P1 count:');
    expect(doc).toContain('Draw calls:');
    expect(doc).toContain('## Human gates');
    const gateLines = extractHumanGateLines(doc);
    expect(gateLines.length).toBe(HUMAN_GATES.length);
    for (const line of gateLines) expect(line).toMatch(/^- .+: (PENDING|PASS)$/);
  });

  test('playtest script covers the 15-minute steps without code knowledge', () => {
    const doc = read('docs/PLAYTEST.md');
    for (const step of [
      '15-minute',
      'New game',
      'First road',
      'Stop',
      'Depot and truck',
      'First delivery',
      'Save and reload',
      'Controls and camera',
      'Audio and settings',
      'What felt confusing?',
    ]) {
      expect(doc).toContain(step);
    }
  });

  test('release checklist points to the generator and evidence rules never tick human boxes', () => {
    const doc = read('docs/release-checklist.md');
    expect(doc).toContain('bun scripts/status-report.ts');
    expect(doc).toContain('docs/status.md');
    expect(doc).toContain('never auto-checked');
    expect(doc).toContain('## Human gates');

    const dir = makeTempDir();
    mkdirSync(path.join(dir, 'docs'), { recursive: true });
    const checklistPath = path.join(dir, 'docs', 'release-checklist.md');
    const humanOnly = [
      '# Release checklist',
      ...CHECKLIST_REQUIRED_TOKENS,
      '## Human gates',
      '- [ ] Human playtest — PENDING',
      '- [ ] Human release sign-off — PENDING',
      '',
    ].join('\n');
    writeFileSync(checklistPath, humanOnly);

    const outcome = checkEvidenceRules(CHECKLIST_RULES, dir);
    expect(outcome.ok, outcome.missing.join('; ')).toBe(true);
    // The checker reads evidence only: human boxes stay unchecked and the file is unchanged.
    const after = readFileSync(checklistPath, 'utf8');
    expect(after).toBe(humanOnly);
    expect(after).toContain('- [ ] Human playtest — PENDING');
    expect(after).not.toContain('- [x]');
  });
});

describe('status report CLI and benchmark status lines', () => {
  test('CLI help prints usage and exits 0', () => {
    const result = spawnSync(process.execPath, ['scripts/status-report.ts', '--help'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: bun scripts/status-report.ts');
    expect(result.stdout).toContain('--out <file>');
    expect(result.stdout).toContain('never auto-filled');
  });

  test('CLI rejects unknown options and bad P1 counts', () => {
    const unknown = spawnSync(process.execPath, ['scripts/status-report.ts', '--bad'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('Unknown option: --bad');

    const badP1 = spawnSync(process.execPath, ['scripts/status-report.ts', '--open-p1', 'many'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(badP1.status).toBe(1);
    expect(badP1.stderr).toContain('Invalid --open-p1 value');
  });

  test('CLI writes a dated report with real benchmark numbers to the requested output file', () => {
    const dir = makeTempDir();
    const outPath = path.join(dir, 'status.md');
    const result = spawnSync(
      process.execPath,
      [
        'scripts/status-report.ts',
        '--root',
        ROOT,
        '--out',
        outPath,
        '--commit',
        '1111111111111111111111111111111111111111',
        '--full-check-summary',
        'recorded full check summary',
        '--e2e-result',
        'recorded e2e result',
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Wrote ');
    const doc = readFileSync(outPath, 'utf8');
    expect(doc).toMatch(/Date: \d{4}-\d{2}-\d{2} UTC/);
    expect(doc).toContain('Commit SHA: 1111111111111111111111111111111111111111');
    expect(doc).toContain('Latest full check command: `bun run check`');
    expect(doc).toContain('Latest full check summary: recorded full check summary');
    expect(doc).toContain('E2E result: recorded e2e result');
    expect(doc).toMatch(/Open P1 count: \d+ /);
    expect(doc).toContain('Scene: 300 trucks on 256x256');
    expect(doc).toContain('Draw calls:');
    // The real benchmark's PASS/FAIL verdict depends on host load during the parallel full
    // check; the deterministic PASS assertion lives in the generator tests with a fake
    // benchmark. Here we only require the real run's benchmark fields and a verdict line.
    expect(doc).toMatch(/Result: (PASS|FAIL)/);
    for (const line of extractHumanGateLines(doc)) expect(line.endsWith(': PENDING')).toBe(true);
  });
});
