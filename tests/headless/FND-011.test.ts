import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, parseHeadlessArgs, USAGE } from '../../scripts/headless';
import {
  formatHeadlessResult,
  HEADLESS_DEFAULTS,
  resolveHeadlessOptions,
  runHeadless,
  ticksForYears,
  type HeadlessResult,
  type HeadlessSummary,
} from '../../src/sim/headless';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

interface SharedCliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
  summary: HeadlessSummary;
}

// One five-year seed 1, 100-truck run in process and one through the CLI script, shared by
// the acceptance test, the determinism check and the CLI test. The determinism check then
// compares two separate runs: the in-process summary and the CLI run result.
let sharedInProcessRun: HeadlessResult | null = null;
let sharedCliRun: SharedCliRun | null = null;

function fiveYearInProcessRun(): HeadlessResult {
  if (sharedInProcessRun === null) {
    sharedInProcessRun = runHeadless({ seed: 1, years: 5, trucks: 100 });
  }
  return sharedInProcessRun;
}

// Parse the CLI field lines into a summary with the same key order as runHeadless().summary,
// so the JSON string determinism check compares equal for equal values.
function parseCliSummary(stdout: string): HeadlessSummary {
  const fields = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const match = /^([a-z]+)\s+(-?\d+(?:\.\d+)?)$/.exec(line.trim());
    if (match) fields.set(match[1]!, match[2]!);
  }
  const numberField = (name: keyof HeadlessSummary): number => {
    const raw = fields.get(name);
    if (raw === undefined) throw new Error(`CLI output is missing the ${name} field.`);
    return Number(raw);
  };
  return {
    seed: numberField('seed'),
    years: numberField('years'),
    trucks: numberField('trucks'),
    ticks: numberField('ticks'),
    days: numberField('days'),
    money: numberField('money'),
    routes: numberField('routes'),
    deliveries: numberField('deliveries'),
    income: numberField('income'),
  };
}

function fiveYearCliRun(): SharedCliRun {
  if (sharedCliRun === null) {
    const run = Bun.spawnSync(
      ['bun', 'scripts/headless.ts', '--seed', '1', '--years', '5', '--trucks', '100'],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    );
    const stdout = run.stdout.toString();
    sharedCliRun = {
      exitCode: run.exitCode,
      stdout,
      stderr: run.stderr.toString(),
      summary: parseCliSummary(stdout),
    };
  }
  return sharedCliRun;
}

describe('FND-011 headless simulation runner', () => {
  test('acceptance command runs five years with 100 trucks and reports all fields', () => {
    const result = fiveYearInProcessRun();
    const s = result.summary;
    expect(s.seed).toBe(1);
    expect(s.years).toBe(5);
    expect(s.trucks).toBe(100);
    expect(s.ticks).toBe(5 * 365 * 20);
    expect(s.days).toBe(5 * 365);
    expect(s.routes).toBe(1);
    expect(s.deliveries).toBeGreaterThan(0);
    expect(s.income).toBeGreaterThan(0);
    expect(Number.isFinite(s.money)).toBe(true);

    const t = result.timing;
    expect(t.ticks).toBe(s.ticks);
    expect(t.totalMs).toBeGreaterThan(0);
    expect(t.meanMs).toBeGreaterThan(0);
    expect(t.p50Ms).toBeGreaterThanOrEqual(0);
    expect(t.p95Ms).toBeGreaterThanOrEqual(t.p50Ms);
    expect(t.maxMs).toBeGreaterThanOrEqual(t.p95Ms);
    for (const value of [t.totalMs, t.meanMs, t.p50Ms, t.p95Ms, t.maxMs]) {
      expect(Number.isFinite(value)).toBe(true);
    }
  }, 300_000);

  test('same seed and actions produce the same summary twice', () => {
    const a = fiveYearInProcessRun();
    const cli = fiveYearCliRun();
    expect(cli.exitCode).toBe(0);
    expect(cli.stderr).toBe('');
    const b = cli.summary;
    expect(a.summary).toEqual(b);
    expect(JSON.stringify(a.summary)).toBe(JSON.stringify(b));
    expect(a.summary.deliveries).toBeGreaterThan(0);
  }, 300_000);

  test('formatted output reports money, trucks, routes, deliveries and tick timing', () => {
    const result = runHeadless({ seed: 2, years: 0.05, trucks: 3 });
    const text = formatHeadlessResult(result);
    for (const label of ['money', 'trucks', 'routes', 'deliveries', 'tick timing', 'p50 (ms)', 'p95 (ms)']) {
      expect(text).toContain(label);
    }
    expect(text).toContain('trucks        3');
    expect(text).toContain('routes        1');
    expect(text).toContain('deliveries    ');
  });

  test('zero trucks runs with no route or deliveries', () => {
    const result = runHeadless({ seed: 1, years: 0.01, trucks: 0 });
    expect(result.summary.trucks).toBe(0);
    expect(result.summary.routes).toBe(0);
    expect(result.summary.deliveries).toBe(0);
    expect(result.summary.income).toBe(0);
    expect(result.summary.ticks).toBe(ticksForYears(0.01));
  });

  test('option resolution and tick conversion validate inputs', () => {
    expect(resolveHeadlessOptions()).toEqual(HEADLESS_DEFAULTS);
    expect(resolveHeadlessOptions({ seed: 0, years: 0, trucks: 0 })).toEqual({
      seed: 0,
      years: 0,
      trucks: 0,
    });
    expect(() => resolveHeadlessOptions({ seed: -1 })).toThrow('seed');
    expect(() => resolveHeadlessOptions({ seed: 1.5 })).toThrow('seed');
    expect(() => resolveHeadlessOptions({ years: -1 })).toThrow('years');
    expect(() => resolveHeadlessOptions({ years: Number.NaN })).toThrow('years');
    expect(() => resolveHeadlessOptions({ trucks: 2.5 })).toThrow('trucks');
    expect(ticksForYears(1)).toBe(365 * 20);
    expect(ticksForYears(0)).toBe(0);
  });

  test('CLI parses arguments and rejects invalid ones', () => {
    expect(parseHeadlessArgs([])).toEqual(HEADLESS_DEFAULTS);
    expect(parseHeadlessArgs(['--seed', '7', '--years', '2.5', '--trucks', '10'])).toEqual({
      seed: 7,
      years: 2.5,
      trucks: 10,
    });
    expect(() => parseHeadlessArgs(['--seed', 'abc'])).toThrow('--seed needs a number.');
    expect(() => parseHeadlessArgs(['--trucks', '-1'])).toThrow('trucks');
    expect(() => parseHeadlessArgs(['--seed'])).toThrow('--seed needs a value.');
    expect(() => parseHeadlessArgs(['--bogus'])).toThrow('Unknown option');
  });

  test('CLI entry point prints help and runs a small simulation', () => {
    const help = Bun.spawnSync(['bun', 'scripts/headless.ts', '--help'], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain('Usage: bun scripts/headless.ts');
    expect(main([])).toBe(0);
    expect(USAGE).toContain('--seed');
  }, 30_000);

  test('CLI runs the full acceptance command without a browser', () => {
    const run = fiveYearCliRun();
    const stdout = run.stdout;
    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe('');
    for (const label of ['money', 'trucks', 'routes', 'deliveries', 'tick timing']) {
      expect(stdout).toContain(label);
    }
    expect(stdout).toContain('trucks        100');
    expect(stdout).toContain('ticks         36500');
    const parsed = stdout
      .split('\n')
      .filter((line) => /^(seed|trucks|routes|deliveries|money|ticks)\b/.test(line))
      .join('\n');
    expect(parsed.length).toBeGreaterThan(0);
    expect(stdout).not.toContain('window');
  }, 300_000);
});
