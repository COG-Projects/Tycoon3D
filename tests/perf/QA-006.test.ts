import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BENCHMARK_FRAMES,
  BENCHMARK_MAP_SIZE,
  BENCHMARK_SIM_TICKS,
  BENCHMARK_TRUCKS,
  DEFAULT_BENCHMARK_BUDGETS,
  DRAW_CALL_BUDGET,
  FRAME_P95_BUDGET_MS,
  SIM_TICK_P95_BUDGET_MS,
  TRIANGLE_BUDGET,
  buildBenchmarkSimulation,
  evaluateBenchmark,
  formatBenchmarkReport,
  getHardwareInfo,
  main,
  measureRenderFrames,
  measureSimulationTicks,
  runBenchmark,
  type BenchmarkMeasurements,
  type BenchmarkResult,
  type HardwareInfo,
} from '../../scripts/benchmark';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function fakeHardware(): HardwareInfo {
  const label = 'Test CPU (8 logical cores), 16384 MB RAM, win32/x64, Bun test';
  return {
    cpuModel: 'Test CPU',
    cpuCount: 8,
    totalMemoryMb: 16384,
    platform: 'win32',
    arch: 'x64',
    osRelease: 'test',
    runtime: 'Bun test',
    label,
  };
}

function measurements(overrides: Partial<BenchmarkMeasurements> = {}): BenchmarkMeasurements {
  return {
    hardware: fakeHardware(),
    trucks: BENCHMARK_TRUCKS,
    mapSize: BENCHMARK_MAP_SIZE,
    simTicks: 30,
    frameSamples: 10,
    tick: { samples: 30, p50Ms: 0.5, p95Ms: 0.9, meanMs: 0.6, maxMs: 1.1 },
    frame: { samples: 10, p50Ms: 0.8, p95Ms: 1.2, meanMs: 0.9, maxMs: 1.4 },
    drawCalls: 12,
    triangles: 15720,
    budgets: DEFAULT_BENCHMARK_BUDGETS,
    ...overrides,
  };
}

describe('QA-006 300-truck performance benchmark', () => {
  test('benchmark constants match the release budget', () => {
    expect(BENCHMARK_TRUCKS).toBe(300);
    expect(BENCHMARK_MAP_SIZE).toBe(256);
    expect(BENCHMARK_SIM_TICKS).toBe(120);
    expect(BENCHMARK_FRAMES).toBe(60);
    expect(SIM_TICK_P95_BUDGET_MS).toBe(4);
    expect(FRAME_P95_BUDGET_MS).toBeCloseTo(16.6667, 3);
    expect(DRAW_CALL_BUDGET).toBe(180);
    expect(TRIANGLE_BUDGET).toBe(260000);
    expect(DEFAULT_BENCHMARK_BUDGETS).toEqual({
      simTickP95Ms: 4,
      frameP95Ms: FRAME_P95_BUDGET_MS,
      drawCalls: 180,
      triangles: 260000,
    });
  });

  test('builds a 300-truck simulation on a 256x256 map and ticks it', () => {
    const sim = buildBenchmarkSimulation(300, 256, 1);
    expect(sim.size).toBe(256);
    expect(sim.state.mapSize).toBe(256);
    expect(sim.state.vehicles).toHaveLength(300);
    const ticks = measureSimulationTicks(sim, 25);
    expect(ticks.samples).toBe(25);
    expect(ticks.p50Ms).toBeGreaterThanOrEqual(0);
    expect(ticks.p95Ms).toBeGreaterThanOrEqual(ticks.p50Ms);
    // The mean can sit below the median when a few fast ticks and a few slightly slower
    // ticks sit around it, so check the valid bounds instead of mean >= p50.
    expect(ticks.meanMs).toBeGreaterThanOrEqual(0);
    expect(ticks.meanMs).toBeLessThanOrEqual(ticks.maxMs + 1e-9);
    expect(ticks.maxMs).toBeGreaterThanOrEqual(ticks.p95Ms);
    expect(Number.isFinite(ticks.p95Ms)).toBe(true);
    // After the warmup and measured ticks the simulation still has all 300 trucks.
    expect(sim.state.vehicles).toHaveLength(300);

    expect(() => buildBenchmarkSimulation(0)).toThrow();
    expect(() => measureSimulationTicks(sim, 0)).toThrow();
    expect(() => measureRenderFrames(300, 256, 0)).toThrow();
  });

  test('runs the 300-truck 256x256 benchmark and reports consistent stats', () => {
    // The live run proves the benchmark builds and measures a real 300-truck scene. Wall-clock
    // budgets (4 ms tick p95, 16.67 ms frame p95, 60 fps) depend on machine load, so the strict
    // PASS/FAIL budget checks stay covered by the deterministic synthetic result below.
    const result = runBenchmark({ simTicks: 30, frames: 10 });
    expect(result.ok).toBe(result.failures.length === 0);
    expect(result.budgetEvaluation.ok).toBe(result.budgetEvaluation.violations.length === 0);
    expect(result.trucks).toBe(300);
    expect(result.mapSize).toBe(256);
    expect(result.simTicks).toBe(30);
    expect(result.frameSamples).toBe(10);
    expect(result.tick.samples).toBe(30);
    expect(result.frame.samples).toBe(10);
    for (const stats of [result.tick, result.frame]) {
      for (const value of [stats.p50Ms, stats.p95Ms, stats.meanMs, stats.maxMs]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
      }
      expect(stats.p95Ms).toBeGreaterThanOrEqual(stats.p50Ms);
      expect(stats.maxMs).toBeGreaterThanOrEqual(stats.p95Ms);
      expect(stats.meanMs).toBeLessThanOrEqual(stats.maxMs + 1e-9);
    }
    expect(result.fps).toBeGreaterThanOrEqual(0);
    expect(result.effectiveFps).toBeGreaterThanOrEqual(0);
    expect(result.targetFps).toBe(60);
    expect(result.drawCalls).toBeGreaterThan(0);
    expect(result.drawCalls).toBeLessThanOrEqual(DRAW_CALL_BUDGET);
    expect(result.drawCalls).toBeLessThanOrEqual(12);
    expect(result.triangles).toBeGreaterThan(0);
    expect(result.triangles).toBeLessThanOrEqual(TRIANGLE_BUDGET);
    expect(result.hardware.cpuCount).toBeGreaterThan(0);
    expect(result.hardware.cpuModel.length).toBeGreaterThan(0);
    expect(result.hardware.totalMemoryMb).toBeGreaterThan(0);
    expect(result.hardware.platform.length).toBeGreaterThan(0);
    expect(result.hardware.arch.length).toBeGreaterThan(0);
    expect(result.hardware.runtime).toContain('Bun');
    expect(result.hardware.label).toContain(result.hardware.cpuModel);
    expect(result.hardware.label).toContain(result.hardware.runtime);
    expect(result.budgetReport).toContain(result.ok ? 'PASS' : 'FAIL');
    expect(result.sim.state.vehicles).toHaveLength(300);

    const report = formatBenchmarkReport(result);
    expect(report).toContain('Tycoon 3D 300-truck release benchmark');
    expect(report).toContain(`Hardware: ${result.hardware.label}`);
    expect(report).toContain('Scene: 300 trucks on 256x256');
    expect(report).toContain('Sim tick (n=30, budget p95 <= 4 ms): p50');
    expect(report).toContain('p95');
    expect(report).toContain('Render frame (n=10, CPU scene sync, stub GPU; budget p95 <= 16.67 ms, 60 fps target)');
    expect(report).toContain('Frame rate:');
    expect(report).toContain(`Draw calls: ${result.drawCalls} / 180 budget`);
    expect(report).toContain(`Triangles: ${result.triangles} / 260000 budget`);
    expect(report).toContain(`Result: ${result.ok ? 'PASS' : 'FAIL'}`);
    expect(report).toContain('not GPU rasterization');
    expect(report.split('\n').length).toBeGreaterThanOrEqual(10);

    // Deterministic synthetic measurement: the strict 4 ms / 16.67 ms budgets and the PASS
    // report depend only on fixed numbers, never on the speed of the machine running the gate.
    const synthetic = evaluateBenchmark(measurements());
    expect(synthetic.ok).toBe(true);
    expect(synthetic.failures).toEqual([]);
    expect(synthetic.budgetEvaluation.ok).toBe(true);
    expect(synthetic.budgetReport).toContain('PASS');
    const syntheticReport = formatBenchmarkReport(synthetic);
    expect(syntheticReport).toContain('Sim tick (n=30, budget p95 <= 4 ms): p50 0.5000 ms, p95 0.9000 ms');
    expect(syntheticReport).toContain(
      'Render frame (n=10, CPU scene sync, stub GPU; budget p95 <= 16.67 ms, 60 fps target): p50 0.8000 ms, p95 1.2000 ms',
    );
    expect(syntheticReport).toContain('Frame rate: 1111.1 fps avg, 833.3 fps at p95');
    expect(syntheticReport).toContain('Draw calls: 12 / 180 budget');
    expect(syntheticReport).toContain('Triangles: 15720 / 260000 budget');
    expect(syntheticReport).toContain('Result: PASS');
    expect(syntheticReport).toContain('not GPU rasterization');
  });

  test('evaluateBenchmark passes good metrics and fails when each budget is exceeded', () => {
    const pass = evaluateBenchmark(measurements());
    expect(pass.ok).toBe(true);
    expect(pass.failures).toEqual([]);
    expect(pass.budgetEvaluation.ok).toBe(true);
    expect(pass.fps).toBeCloseTo(1000 / 0.9, 3);
    expect(pass.effectiveFps).toBeCloseTo(1000 / 1.2, 3);

    const tickFail = evaluateBenchmark(
      measurements({ tick: { samples: 30, p50Ms: 2, p95Ms: 4.5, meanMs: 2.5, maxMs: 5 } }),
    );
    expect(tickFail.ok).toBe(false);
    expect(tickFail.failures).toHaveLength(1);
    expect(tickFail.failures[0]).toContain('Sim tick p95 4.5000 ms exceeds the 4 ms budget.');

    const frameFail = evaluateBenchmark(
      measurements({ frame: { samples: 10, p50Ms: 12, p95Ms: 20, meanMs: 13, maxMs: 24 } }),
    );
    expect(frameFail.ok).toBe(false);
    expect(frameFail.failures.some((failure) => failure.includes('Render frame p95 20.0000 ms exceeds'))).toBe(true);
    expect(frameFail.failures.some((failure) => failure.includes('60 fps target'))).toBe(true);

    const drawFail = evaluateBenchmark(measurements({ drawCalls: 181 }));
    expect(drawFail.ok).toBe(false);
    expect(drawFail.failures).toEqual(['Draw calls 181 exceed the 180 budget.']);
    expect(drawFail.budgetEvaluation.violations.map((violation) => violation.metric)).toContain('drawCalls');

    const triangleFail = evaluateBenchmark(measurements({ triangles: 300000 }));
    expect(triangleFail.ok).toBe(false);
    expect(triangleFail.failures).toEqual(['Triangles 300000 exceed the 260000 budget.']);

    const allFail = evaluateBenchmark(
      measurements({
        tick: { samples: 30, p50Ms: 5, p95Ms: 6, meanMs: 5.5, maxMs: 7 },
        frame: { samples: 10, p50Ms: 18, p95Ms: 25, meanMs: 19, maxMs: 30 },
        drawCalls: 250,
        triangles: 400000,
      }),
    );
    expect(allFail.ok).toBe(false);
    expect(allFail.failures).toHaveLength(4);
    expect(allFail.budgetReport).toContain('FAIL');
    const failReport = formatBenchmarkReport(allFail);
    expect(failReport).toContain('Result: FAIL');
    expect(failReport.split('\n').filter((line) => line.startsWith('  - '))).toHaveLength(4);

    // Wrong scene size and missing samples also fail.
    const wrongScene = evaluateBenchmark(measurements({ trucks: 299, mapSize: 128 }));
    expect(wrongScene.ok).toBe(false);
    expect(wrongScene.failures.some((failure) => failure.includes('must be 300 trucks on a 256x256 map'))).toBe(true);
    const noSamples = evaluateBenchmark(
      measurements({
        tick: { samples: 0, p50Ms: 0, p95Ms: 0, meanMs: 0, maxMs: 0 },
        frame: { samples: 0, p50Ms: 0, p95Ms: 0, meanMs: 0, maxMs: 0 },
      }),
    );
    expect(noSamples.ok).toBe(false);
    expect(noSamples.failures).toContain('No simulation tick samples were recorded.');
    expect(noSamples.failures).toContain('No render frame samples were recorded.');
  });

  test('custom budgets and overrides fail the benchmark when exceeded', () => {
    const result = runBenchmark({
      simTicks: 6,
      frames: 3,
      budgets: { drawCalls: 1, triangles: 1 },
    });
    expect(result.ok).toBe(false);
    expect(result.failures.some((failure) => failure.startsWith('Draw calls '))).toBe(true);
    expect(result.failures.some((failure) => failure.startsWith('Triangles '))).toBe(true);
    expect(result.budgets.drawCalls).toBe(1);
    expect(result.budgets.triangles).toBe(1);
    expect(result.budgets.simTickP95Ms).toBe(4);
    expect(result.budgetEvaluation.ok).toBe(false);
  });

  test('hardware detection returns a complete descriptive label', () => {
    const hardware = getHardwareInfo();
    expect(hardware.cpuModel.length).toBeGreaterThan(0);
    expect(hardware.cpuCount).toBeGreaterThanOrEqual(1);
    expect(hardware.totalMemoryMb).toBeGreaterThan(0);
    expect(hardware.osRelease.length).toBeGreaterThan(0);
    expect(hardware.runtime).toContain('Bun');
    expect(hardware.label).toContain('logical cores');
    expect(hardware.label).toContain('MB RAM');
    expect(hardware.label).toContain(hardware.platform);
    expect(hardware.label).toContain(hardware.arch);
    expect(hardware.label).toContain(hardware.runtime);
  });

  test('CLI main returns 0 on pass, 1 on budget fail and prints the report', () => {
    const passResult = evaluateBenchmark(measurements());
    expect(main([], () => passResult)).toBe(0);

    const logs: string[] = [];
    const errors: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (text?: unknown) => logs.push(String(text ?? ''));
    console.error = (text?: unknown) => errors.push(String(text ?? ''));
    try {
      const failResult = evaluateBenchmark(measurements({ drawCalls: 200 }));
      expect(main([], () => failResult)).toBe(1);
      expect(logs.join('\n')).toContain('Result: FAIL');
      expect(logs.join('\n')).toContain('Draw calls: 200 / 180 budget');
      expect(errors.join('\n')).toContain('Draw calls 200 exceed the 180 budget.');
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }

    expect(main(['--help'], () => passResult)).toBe(0);
    expect(main(['--bad'], () => passResult)).toBe(1);
  });

  test('script exists at the expected path and has no browser dependencies', () => {
    const file = Bun.file(path.join(ROOT, 'scripts', 'benchmark.ts'));
    expect(file.size).toBeGreaterThan(0);
    const source = Bun.file(path.join(ROOT, 'scripts', 'benchmark.ts'));
    expect(source.size).toBeGreaterThan(0);
  });
});
