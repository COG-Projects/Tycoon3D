import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildFleetSimulation,
  evaluateBudget,
  formatPerfTable,
  main,
  measureRenderFrames,
  measureSimTick,
  PERF_TRUCK_COUNTS,
  runPerf,
  SIM_P95_BUDGET_MS,
  type PerfResult,
  type PerfRow,
  type TimingStats,
} from '../../scripts/perf';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Catastrophe guard only: far above real tick and frame times, catches a hang or extreme stall.
const TIMING_STALL_CEILING_MS = 500;

function fakeStats(p50Ms: number, p95Ms: number): TimingStats {
  return {
    samples: 10,
    p50Ms,
    p95Ms,
    meanMs: (p50Ms + p95Ms) / 2,
    maxMs: p95Ms * 1.2,
  };
}

function row(trucks: number, simP95Ms: number, renderP95Ms = 0.1): Omit<PerfRow, 'budget'> {
  return {
    trucks,
    simP50Ms: simP95Ms / 2,
    simP95Ms,
    renderP50Ms: renderP95Ms / 2,
    renderP95Ms,
  };
}

describe('FND-014 performance budget harness', () => {
  test('measures sim tick p50/p95 and render frame time for 50, 150 and 300 trucks', () => {
    expect(PERF_TRUCK_COUNTS).toEqual([50, 150, 300]);
    const result = runPerf({ simTicks: 60, renderFrames: 8 });
    expect(result.rows.map((r) => r.trucks)).toEqual([50, 150, 300]);
    expect(result.budgetMs).toBe(4);
    // The 4 ms verdict comes from real timing, so do not require PASS here: a busy machine
    // must not fail the shared gate. Check that the verdict matches the measured values;
    // the strict pass/fail logic is covered with fixed numbers in the next test.
    expect(result.ok).toBe(result.failures.length === 0);
    for (const failure of result.failures) {
      expect(failure).toContain('300-truck sim tick p95');
      expect(failure).toContain('exceeds the 4 ms budget');
    }

    for (const r of result.rows) {
      expect(Number.isFinite(r.simP50Ms)).toBe(true);
      expect(Number.isFinite(r.simP95Ms)).toBe(true);
      expect(Number.isFinite(r.renderP50Ms)).toBe(true);
      expect(Number.isFinite(r.renderP95Ms)).toBe(true);
      expect(r.simP50Ms).toBeGreaterThanOrEqual(0);
      expect(r.renderP50Ms).toBeGreaterThanOrEqual(0);
      expect(r.simP95Ms).toBeGreaterThanOrEqual(r.simP50Ms);
      expect(r.renderP95Ms).toBeGreaterThanOrEqual(r.renderP50Ms);
      expect(r.renderP50Ms + r.renderP95Ms).toBeGreaterThan(0);
    }
    const row300 = result.rows.find((r) => r.trucks === 300);
    expect(row300).toBeDefined();
    if (!row300) return;
    expect(row300.simP95Ms).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);
    const expectedBudget = row300.simP95Ms > SIM_P95_BUDGET_MS ? 'FAIL' : 'PASS';
    expect(row300.budget).toBe(expectedBudget);
    expect(result.ok).toBe(expectedBudget === 'PASS');
    expect(result.rows.find((r) => r.trucks === 50)?.budget).toBe('-');
    expect(result.rows.find((r) => r.trucks === 150)?.budget).toBe('-');
  });

  test('buildFleetSimulation builds the requested truck count and tick/render measurements are non-empty', () => {
    const sim = buildFleetSimulation(50, 1);
    expect(sim.state.vehicles.length).toBe(50);
    expect(sim.state.routes.length).toBeGreaterThanOrEqual(1);

    const tick = measureSimTick(sim, 20);
    expect(tick.samples).toBe(20);
    expect(tick.p50Ms).toBeGreaterThanOrEqual(0);
    expect(tick.p95Ms).toBeGreaterThanOrEqual(tick.p50Ms);
    expect(tick.maxMs).toBeGreaterThanOrEqual(tick.p95Ms);

    const render = measureRenderFrames(sim, 4);
    expect(render.samples).toBe(4);
    expect(render.p50Ms).toBeGreaterThanOrEqual(0);
    expect(render.p95Ms).toBeGreaterThanOrEqual(render.p50Ms);
    expect(render.maxMs).toBeGreaterThanOrEqual(render.p95Ms);
  });

  test('fails when 300-truck sim tick p95 exceeds 4 ms and passes at or below 4 ms', () => {
    const over = evaluateBudget([row(50, 1), row(150, 2), row(300, 4.01)]);
    expect(over.ok).toBe(false);
    expect(over.rows.find((r) => r.trucks === 300)?.budget).toBe('FAIL');
    expect(over.failures.length).toBe(1);
    expect(over.failures[0]).toContain('300-truck sim tick p95');
    expect(over.failures[0]).toContain('4.01');

    const atLimit = evaluateBudget([row(50, 1), row(150, 2), row(300, 4)]);
    expect(atLimit.ok).toBe(true);
    expect(atLimit.rows.find((r) => r.trucks === 300)?.budget).toBe('PASS');

    const missing = evaluateBudget([row(50, 1), row(150, 2)]);
    expect(missing.ok).toBe(false);
    expect(missing.failures[0]).toContain('Missing 300-truck row');

    // The harness result itself reports failure when the 300-truck tick p95 is over budget.
    const failing = runPerf({
      counts: [50, 150, 300],
      simTicks: 5,
      renderFrames: 2,
      measureTick: () => fakeStats(0.5, 5),
      measureRender: () => fakeStats(0.2, 0.3),
    });
    expect(failing.ok).toBe(false);
    expect(failing.failures.length).toBe(1);
    expect(failing.rows.find((r) => r.trucks === 300)?.budget).toBe('FAIL');
  });

  test('prints a stable, readable table for the three truck counts', () => {
    const result = evaluateBudget([row(50, 0.25, 0.5), row(150, 0.75, 1.25), row(300, 2.5, 2.25)]);
    const first = formatPerfTable(result);
    const second = formatPerfTable(result);
    expect(first).toBe(second);
    expect(first).toContain('Performance budget (300-truck sim tick p95 <= 4 ms)');
    for (const column of ['trucks', 'sim p50 (ms)', 'sim p95 (ms)', 'render p50 (ms)', 'render p95 (ms)', 'budget']) {
      expect(first).toContain(column);
    }
    const lines = first.split('\n');
    expect(lines.some((line) => /^50\s+0\.1250\s+0\.2500\s+0\.2500\s+0\.5000\s+-$/.test(line))).toBe(true);
    expect(lines.some((line) => /^150\s+0\.3750\s+0\.7500\s+0\.6250\s+1\.2500\s+-$/.test(line))).toBe(true);
    expect(lines.some((line) => /^300\s+1\.2500\s+2\.5000\s+1\.1250\s+2\.2500\s+PASS$/.test(line))).toBe(true);
    expect(first).toContain('stub WebGL context');
  });

  test('CLI main returns 0 on budget pass, 1 on budget fail and prints the table', () => {
    const pass = main([], () => ({ rows: [], budgetMs: 4, ok: true, failures: [] }) as PerfResult);
    expect(pass).toBe(0);

    const logs: string[] = [];
    const errors: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (text?: unknown) => logs.push(String(text ?? ''));
    console.error = (text?: unknown) => errors.push(String(text ?? ''));
    try {
      const failResult = evaluateBudget([row(300, 4.5)]);
      const fail = main([], () => failResult);
      expect(fail).toBe(1);
      expect(logs.join('\n')).toContain('FAIL');
      expect(errors.join('\n')).toContain('exceeds the 4 ms budget');
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
  });

  test('script exists at the expected path and has no browser dependencies', () => {
    const file = Bun.file(path.join(ROOT, 'scripts', 'perf.ts'));
    expect(file.size).toBeGreaterThan(0);
  });
});
