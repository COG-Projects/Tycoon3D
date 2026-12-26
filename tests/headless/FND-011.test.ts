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
} from '../../src/sim/headless';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('FND-011 headless simulation runner', () => {
  test('acceptance command runs five years with 100 trucks and reports all fields', () => {
    const result = runHeadless({ seed: 1, years: 5, trucks: 100 });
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
    const a = runHeadless({ seed: 1, years: 5, trucks: 100 });
    const b = runHeadless({ seed: 1, years: 5, trucks: 100 });
    expect(a.summary).toEqual(b.summary);
    expect(JSON.stringify(a.summary)).toBe(JSON.stringify(b.summary));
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
    const run = Bun.spawnSync(
      ['bun', 'scripts/headless.ts', '--seed', '1', '--years', '5', '--trucks', '100'],
      { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
    );
    const stdout = run.stdout.toString();
    expect(run.exitCode).toBe(0);
    expect(run.stderr.toString()).toBe('');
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
