import { cpus, platform, release, totalmem } from 'node:os';
import { SETTINGS } from '../src/data/settings';
import { InstancedFleetRenderer, type FleetInstance } from '../src/render/core/instancing';
import { RenderPerfMonitor, createStubRenderStats, percentile } from '../src/render/core/perf';
import {
  FRAME_BUDGET_MS,
  STAGE4_300_BUDGET,
  TARGET_FPS,
  countInstancedTriangles,
  evaluateRendererBudget,
  formatBudgetReport,
  type BudgetEvaluation,
} from '../src/render/core/rendererBudget';
import { addVehicle } from '../src/sim/fleet/state';
import type { Simulation } from '../src/sim/simulation';
import { createNewGameWithMapSize } from '../src/sim/world/mapSize';
import type { TileCoord } from '../src/sim/types';

// QA-006 release performance benchmark.
//
// Runs 300 trucks on a 256x256 map:
//   - measures simulation tick durations and checks p95 against the 4 ms tick budget
//   - measures the headless instanced render scene sync per frame and checks the 60 fps target
//   - reports draw calls and triangles from the instanced batches against the VIS-014 budget
//   - reports the machine hardware, runtime and software versions
//
// WebGL is not available in this headless benchmark. Frame time covers CPU scene sync and
// instanced matrix/color upload preparation, not GPU rasterization. The report states this.

export const BENCHMARK_TRUCKS = 300;
export const BENCHMARK_MAP_SIZE = 256;
export const BENCHMARK_SIM_TICKS = 120;
export const BENCHMARK_FRAMES = 60;
export const SIM_TICK_P95_BUDGET_MS = 4;
export const FRAME_P95_BUDGET_MS = FRAME_BUDGET_MS;
export const DRAW_CALL_BUDGET = STAGE4_300_BUDGET.maxDrawCalls;
export const TRIANGLE_BUDGET = STAGE4_300_BUDGET.maxTriangles;

export interface BenchmarkBudgets {
  readonly simTickP95Ms: number;
  readonly frameP95Ms: number;
  readonly drawCalls: number;
  readonly triangles: number;
}

export const DEFAULT_BENCHMARK_BUDGETS: BenchmarkBudgets = Object.freeze({
  simTickP95Ms: SIM_TICK_P95_BUDGET_MS,
  frameP95Ms: FRAME_P95_BUDGET_MS,
  drawCalls: DRAW_CALL_BUDGET,
  triangles: TRIANGLE_BUDGET,
});

export interface HardwareInfo {
  readonly cpuModel: string;
  readonly cpuCount: number;
  readonly totalMemoryMb: number;
  readonly platform: string;
  readonly arch: string;
  readonly osRelease: string;
  readonly runtime: string;
  readonly label: string;
}

export interface BenchmarkStats {
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly meanMs: number;
  readonly maxMs: number;
}

export interface BenchmarkResult {
  readonly ok: boolean;
  readonly hardware: HardwareInfo;
  readonly trucks: number;
  readonly mapSize: number;
  readonly simTicks: number;
  readonly frameSamples: number;
  readonly tick: BenchmarkStats;
  readonly frame: BenchmarkStats;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly fps: number;
  readonly effectiveFps: number;
  readonly targetFps: number;
  readonly budgets: BenchmarkBudgets;
  readonly failures: readonly string[];
  readonly budgetEvaluation: BudgetEvaluation;
  readonly budgetReport: string;
}

export interface BenchmarkMeasurements {
  readonly hardware: HardwareInfo;
  readonly trucks: number;
  readonly mapSize: number;
  readonly simTicks: number;
  readonly frameSamples: number;
  readonly tick: BenchmarkStats;
  readonly frame: BenchmarkStats;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly budgets: BenchmarkBudgets;
}

export interface BenchmarkOptions {
  readonly trucks?: number;
  readonly mapSize?: number;
  readonly seed?: number;
  readonly simTicks?: number;
  readonly frames?: number;
  readonly budgets?: Partial<BenchmarkBudgets>;
  readonly hardware?: HardwareInfo;
}

export interface BenchmarkRun extends BenchmarkResult {
  readonly sim: Simulation;
}

function hardwareLabel(cpuModel: string, cpuCount: number, totalMemoryMb: number, plat: string, arch: string, runtime: string): string {
  return `${cpuModel} (${cpuCount} logical cores), ${totalMemoryMb} MB RAM, ${plat}/${arch}, ${runtime}`;
}

export function getHardwareInfo(): HardwareInfo {
  const cpuList = cpus();
  const cpuModel = cpuList[0]?.model?.trim() || 'unknown CPU';
  const cpuCount = Math.max(1, cpuList.length);
  const totalMemoryMb = Math.max(0, Math.round(totalmem() / (1024 * 1024)));
  const plat = platform();
  const arch = process.arch;
  const runtime = `Bun ${typeof Bun !== 'undefined' ? Bun.version : 'unknown'}`;
  return {
    cpuModel,
    cpuCount,
    totalMemoryMb,
    platform: plat,
    arch,
    osRelease: release(),
    runtime,
    label: hardwareLabel(cpuModel, cpuCount, totalMemoryMb, plat, arch, runtime),
  };
}

function statsFromDurations(durations: readonly number[]): BenchmarkStats {
  const valid = durations.filter((duration) => Number.isFinite(duration) && duration >= 0);
  const samples = valid.length;
  if (samples === 0) return { samples: 0, p50Ms: 0, p95Ms: 0, meanMs: 0, maxMs: 0 };
  let total = 0;
  let max = 0;
  for (const duration of valid) {
    total += duration;
    if (duration > max) max = duration;
  }
  const sorted = [...valid].sort((a, b) => a - b);
  return {
    samples,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    meanMs: total / samples,
    maxMs: max,
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const index = sim.index(x, y);
  if (sim.state.heights[index] <= 0) return false;
  if (sim.state.roads[index]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreePair(sim: Simulation): [TileCoord, TileCoord] {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size - 1; x++) {
      if (isFreeLand(sim, x, y) && isFreeLand(sim, x + 1, y)) {
        return [
          { x, y },
          { x: x + 1, y },
        ];
      }
    }
  }
  throw new Error('Generated map has no free adjacent land tiles for the benchmark setup.');
}

// Build a 256x256 (or chosen size) simulation with exactly `trucks` trucks ticking on a short
// road: one legacy truck plus fleet vehicles sharing its route.
export function buildBenchmarkSimulation(
  trucks: number = BENCHMARK_TRUCKS,
  mapSize: number = BENCHMARK_MAP_SIZE,
  seed = 1,
): Simulation {
  if (!Number.isInteger(trucks) || trucks < 1) throw new Error('trucks must be a positive integer.');
  if (!Number.isInteger(seed) || seed < 0) throw new Error('seed must be a non-negative integer.');
  const sim = createNewGameWithMapSize(mapSize, seed);
  const [a, b] = findFreePair(sim);
  const roadA = sim.buildRoad(a.x, a.y);
  if (!roadA.ok) throw new Error(`Benchmark road setup failed: ${roadA.error}`);
  const roadB = sim.buildRoad(b.x, b.y);
  if (!roadB.ok) throw new Error(`Benchmark road setup failed: ${roadB.error}`);
  const bought = sim.buyTruck(a.x, a.y);
  if (!bought.ok) throw new Error(`Benchmark truck setup failed: ${bought.error}`);
  const routeId = sim.state.routes[0]?.id ?? null;
  for (let i = 1; i < trucks; i++) {
    addVehicle(
      sim.fleet,
      {
        name: `Benchmark Truck ${i + 1}`,
        transport: 'truck',
        typeId: SETTINGS.defaultTruckTypeId,
        routeId,
        tile: { x: a.x, y: a.y },
      },
      () => sim.state.nextId++,
    );
  }
  if (sim.state.vehicles.length !== trucks) {
    throw new Error(`Expected ${trucks} trucks, built ${sim.state.vehicles.length}.`);
  }
  return sim;
}

// Count active fleet trucks (legacy vehicles plus fleet entries that represent trucks).
export function measureSimulationTicks(sim: Simulation, ticks: number): BenchmarkStats {
  if (!Number.isInteger(ticks) || ticks < 1) throw new Error('ticks must be a positive integer.');
  const warmup = Math.min(3, ticks);
  for (let i = 0; i < warmup; i++) sim.tick();
  const durations: number[] = [];
  for (let i = 0; i < ticks; i++) {
    const start = performance.now();
    sim.tick();
    durations.push(performance.now() - start);
  }
  return statsFromDurations(durations);
}

function makeInstances(trucks: number, mapSize: number): FleetInstance[] {
  const instances: FleetInstance[] = [];
  // Spread trucks deterministically across the map with distances from the camera target
  // (center of the map) so the renderer uses all three LOD levels.
  for (let i = 0; i < trucks; i++) {
    const gx = (i % 25) * 9 + Math.max(1, Math.round(mapSize * 0.03));
    const gy = Math.floor(i / 25) * 17 + Math.max(1, Math.round(mapSize * 0.04));
    const wrappedX = ((gx % Math.max(1, mapSize - 4)) + 2) - mapSize / 2 + 0.5;
    const wrappedY = ((gy % Math.max(1, mapSize - 4)) + 2) - mapSize / 2 + 0.5;
    const distance = Math.hypot(wrappedX, wrappedY);
    instances.push({
      id: i + 1,
      kind: 'truck',
      typeId: i % 2 === 0 ? 'yard_tractor' : 'box_truck',
      x: wrappedX,
      y: 0.45,
      z: wrappedY,
      yaw: (i % 8) * Math.PI * 0.25,
      distance,
      colors: { primary: i % 2 === 0 ? 0xd6493a : 0x2f6fb0, secondary: 0xf1ede2 },
    });
  }
  return instances;
}

export interface FrameMeasurement {
  readonly frame: BenchmarkStats;
  readonly drawCalls: number;
  readonly triangles: number;
}

// Measure headless instanced render sync for the 300 trucks. Each frame moves the fleet a
// little and runs InstancedFleetRenderer.sync; draw calls and triangles come from the final
// batch state. Includes the RenderPerfMonitor rolling report for parity with VIS-014.
export function measureRenderFrames(
  trucks: number,
  mapSize: number,
  frames: number,
  onMonitor?: (monitor: RenderPerfMonitor) => void,
): FrameMeasurement {
  if (!Number.isInteger(frames) || frames < 1) throw new Error('frames must be a positive integer.');
  const renderer = new InstancedFleetRenderer();
  const base = makeInstances(trucks, mapSize);
  renderer.sync(base);
  const monitor = new RenderPerfMonitor({ windowSize: Math.max(120, frames) });
  const durations: number[] = [];
  for (let frame = 0; frame < frames; frame++) {
    const moving = base.map((instance, index) => ({
      ...instance,
      x: instance.x + ((frame + index) % 11) * 0.01,
      z: instance.z - ((frame + index) % 7) * 0.01,
    }));
    const start = performance.now();
    renderer.sync(moving);
    const duration = performance.now() - start;
    durations.push(duration);
    monitor.recordDelta(
      Math.max(duration, 0.000001),
      createStubRenderStats(renderer.drawCalls, monitor.triangles, renderer.drawCalls, 2),
    );
  }
  const drawCalls = renderer.drawCalls;
  const triangles = countInstancedTriangles(renderer.group);
  monitor.recordDelta(
    Math.max(durations[durations.length - 1] ?? 0.000001, 0.000001),
    createStubRenderStats(drawCalls, triangles, drawCalls, 2),
  );
  onMonitor?.(monitor);
  return { frame: statsFromDurations(durations), drawCalls, triangles };
}

// Pure budget evaluation for benchmark measurements. Fails when any budget is exceeded.
export function evaluateBenchmark(measurements: BenchmarkMeasurements): BenchmarkResult {
  const budgets = measurements.budgets;
  const failures: string[] = [];
  if (measurements.trucks !== BENCHMARK_TRUCKS || measurements.mapSize !== BENCHMARK_MAP_SIZE) {
    failures.push(
      `Benchmark scene must be ${BENCHMARK_TRUCKS} trucks on a ${BENCHMARK_MAP_SIZE}x${BENCHMARK_MAP_SIZE} map; got ${measurements.trucks} trucks on ${measurements.mapSize}x${measurements.mapSize}.`,
    );
  }
  if (measurements.tick.samples === 0) failures.push('No simulation tick samples were recorded.');
  if (measurements.frame.samples === 0) failures.push('No render frame samples were recorded.');
  if (measurements.tick.p95Ms > budgets.simTickP95Ms) {
    failures.push(
      `Sim tick p95 ${measurements.tick.p95Ms.toFixed(4)} ms exceeds the ${budgets.simTickP95Ms} ms budget.`,
    );
  }
  if (measurements.frame.p95Ms > budgets.frameP95Ms) {
    failures.push(
      `Render frame p95 ${measurements.frame.p95Ms.toFixed(4)} ms exceeds the ${budgets.frameP95Ms.toFixed(2)} ms budget (${TARGET_FPS} fps target).`,
    );
  }
  if (measurements.drawCalls > budgets.drawCalls) {
    failures.push(`Draw calls ${measurements.drawCalls} exceed the ${budgets.drawCalls} budget.`);
  }
  if (measurements.triangles > budgets.triangles) {
    failures.push(`Triangles ${measurements.triangles} exceed the ${budgets.triangles} budget.`);
  }
  const fps = measurements.frame.meanMs > 0 ? 1000 / measurements.frame.meanMs : 0;
  const effectiveFps = measurements.frame.p95Ms > 0 ? 1000 / measurements.frame.p95Ms : 0;
  const budgetEvaluation = evaluateRendererBudget(
    {
      avgFrameTimeMs: measurements.frame.meanMs,
      p95FrameTimeMs: measurements.frame.p95Ms,
      drawCalls: measurements.drawCalls,
      triangles: measurements.triangles,
      vehicles: measurements.trucks,
      mapSize: measurements.mapSize,
    },
    {
      ...STAGE4_300_BUDGET,
      maxFrameTimeMs: budgets.frameP95Ms,
      maxP95FrameTimeMs: budgets.frameP95Ms,
      maxDrawCalls: budgets.drawCalls,
      maxTriangles: budgets.triangles,
    },
  );
  return {
    ok: failures.length === 0,
    hardware: measurements.hardware,
    trucks: measurements.trucks,
    mapSize: measurements.mapSize,
    simTicks: measurements.simTicks,
    frameSamples: measurements.frameSamples,
    tick: measurements.tick,
    frame: measurements.frame,
    drawCalls: measurements.drawCalls,
    triangles: measurements.triangles,
    fps,
    effectiveFps,
    targetFps: TARGET_FPS,
    budgets,
    failures,
    budgetEvaluation,
    budgetReport: formatBudgetReport({
      ...budgetEvaluation,
      summary: `${budgetEvaluation.summary}; benchmark ${failures.length === 0 ? 'PASS' : 'FAIL'}`,
    }),
  };
}

export function runBenchmark(options: BenchmarkOptions = {}): BenchmarkRun {
  const trucks = options.trucks ?? BENCHMARK_TRUCKS;
  const mapSize = options.mapSize ?? BENCHMARK_MAP_SIZE;
  const simTicks = options.simTicks ?? BENCHMARK_SIM_TICKS;
  const frames = options.frames ?? BENCHMARK_FRAMES;
  const seed = options.seed ?? 1;
  if (!Number.isInteger(simTicks) || simTicks < 1) throw new Error('simTicks must be a positive integer.');
  if (!Number.isInteger(frames) || frames < 1) throw new Error('frames must be a positive integer.');
  const budgets: BenchmarkBudgets = { ...DEFAULT_BENCHMARK_BUDGETS, ...options.budgets };
  const hardware = options.hardware ?? getHardwareInfo();
  const sim = buildBenchmarkSimulation(trucks, mapSize, seed);
  const tick = measureSimulationTicks(sim, simTicks);
  const { frame, drawCalls, triangles } = measureRenderFrames(trucks, mapSize, frames);
  const measurements: BenchmarkMeasurements = {
    hardware,
    trucks,
    mapSize,
    simTicks,
    frameSamples: frames,
    tick,
    frame,
    drawCalls,
    triangles,
    budgets,
  };
  return { ...evaluateBenchmark(measurements), sim };
}

export interface BenchmarkStatusSource {
  readonly trucks: number;
  readonly mapSize: number;
  readonly hardware: { readonly label: string };
  readonly tick: { readonly samples: number; readonly p50Ms: number; readonly p95Ms: number };
  readonly frame: { readonly samples: number; readonly p50Ms: number; readonly p95Ms: number };
  readonly budgets: {
    readonly simTickP95Ms: number;
    readonly frameP95Ms: number;
    readonly drawCalls: number;
    readonly triangles: number;
  };
  readonly drawCalls: number;
  readonly triangles: number;
  readonly fps: number;
  readonly effectiveFps: number;
  readonly targetFps: number;
  readonly ok: boolean;
  readonly failures: readonly string[];
}

// QA-063 compact status-report lines: the benchmark numbers a release status report needs.
export function formatBenchmarkStatusLines(result: BenchmarkStatusSource): string[] {
  const lines = [
    `Scene: ${result.trucks} trucks on ${result.mapSize}x${result.mapSize}; hardware: ${result.hardware.label}`,
    `Sim tick (n=${result.tick.samples}, budget p95 <= ${result.budgets.simTickP95Ms} ms): p50 ${result.tick.p50Ms.toFixed(4)} ms, p95 ${result.tick.p95Ms.toFixed(4)} ms`,
    `Render frame CPU scene sync (n=${result.frame.samples}, budget p95 <= ${result.budgets.frameP95Ms.toFixed(2)} ms, ${result.targetFps} fps target): p50 ${result.frame.p50Ms.toFixed(4)} ms, p95 ${result.frame.p95Ms.toFixed(4)} ms`,
    `Frame rate: ${result.fps.toFixed(1)} fps avg, ${result.effectiveFps.toFixed(1)} fps at p95 (headless CPU scene sync, stub GPU; not GPU rasterization)`,
    `Draw calls: ${result.drawCalls} / ${result.budgets.drawCalls} budget`,
    `Triangles: ${result.triangles} / ${result.budgets.triangles} budget`,
    `Result: ${result.ok ? 'PASS' : 'FAIL'}`,
  ];
  for (const failure of result.failures) lines.push(`  - ${failure}`);
  return lines;
}

export function formatBenchmarkReport(result: BenchmarkResult): string {
  const lines = [
    'Tycoon 3D 300-truck release benchmark',
    `Hardware: ${result.hardware.label}`,
    `Scene: ${result.trucks} trucks on ${result.mapSize}x${result.mapSize}`,
    `Sim tick (n=${result.tick.samples}, budget p95 <= ${result.budgets.simTickP95Ms} ms): p50 ${result.tick.p50Ms.toFixed(4)} ms, p95 ${result.tick.p95Ms.toFixed(4)} ms, mean ${result.tick.meanMs.toFixed(4)} ms, max ${result.tick.maxMs.toFixed(4)} ms`,
    `Render frame (n=${result.frame.samples}, CPU scene sync, stub GPU; budget p95 <= ${result.budgets.frameP95Ms.toFixed(2)} ms, ${result.targetFps} fps target): p50 ${result.frame.p50Ms.toFixed(4)} ms, p95 ${result.frame.p95Ms.toFixed(4)} ms, mean ${result.frame.meanMs.toFixed(4)} ms, max ${result.frame.maxMs.toFixed(4)} ms`,
    `Frame rate: ${result.fps.toFixed(1)} fps avg, ${result.effectiveFps.toFixed(1)} fps at p95`,
    `Draw calls: ${result.drawCalls} / ${result.budgets.drawCalls} budget`,
    `Triangles: ${result.triangles} / ${result.budgets.triangles} budget`,
    `Result: ${result.ok ? 'PASS' : 'FAIL'}`,
  ];
  for (const failure of result.failures) lines.push(`  - ${failure}`);
  lines.push('Note: headless benchmark measures CPU scene sync and instanced upload prep, not GPU rasterization.');
  return lines.join('\n');
}

export function main(
  args: readonly string[] = Bun.argv.slice(2),
  run: () => BenchmarkResult = () => runBenchmark(),
): number {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      'Usage: bun scripts/benchmark.ts\nRuns the 300-truck 256x256 benchmark (sim tick p95 <= 4 ms, 60 fps frame budget, draw calls) and exits 1 when a budget is exceeded.',
    );
    return 0;
  }
  if (args.length > 0) {
    console.error(`Unknown option: ${args[0]}`);
    return 1;
  }
  const result = run();
  console.log(formatBenchmarkReport(result));
  if (!result.ok) {
    for (const failure of result.failures) console.error(failure);
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  const code = main();
  if (code !== 0) process.exitCode = code;
}
