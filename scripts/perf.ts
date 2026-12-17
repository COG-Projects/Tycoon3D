import { SETTINGS } from '../src/data/settings';
import { Renderer } from '../src/render/renderer';
import { addVehicle } from '../src/sim/fleet/state';
import { Simulation } from '../src/sim/simulation';
import type { TileCoord } from '../src/sim/types';

// Headless performance budget harness. It measures simulation tick cost and render-frame
// cost (Renderer.sync + draw dispatch) for increasing truck counts. WebGL is stubbed in this
// process, so render timing covers CPU scene sync and draw-call dispatch, not GPU rasterization.

export const PERF_TRUCK_COUNTS: readonly number[] = [50, 150, 300];
export const SIM_P95_BUDGET_MS = 4;
export const PERF_SIM_TICKS = 300;
export const PERF_RENDER_FRAMES = 30;

export interface TimingStats {
  samples: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
  maxMs: number;
}

export type TickMeasurer = (sim: Simulation, ticks: number) => TimingStats;
export type RenderMeasurer = (sim: Simulation, frames: number) => TimingStats;

export interface PerfRow {
  trucks: number;
  simP50Ms: number;
  simP95Ms: number;
  renderP50Ms: number;
  renderP95Ms: number;
  budget: 'PASS' | 'FAIL' | '-';
}

export interface PerfResult {
  rows: PerfRow[];
  budgetMs: number;
  ok: boolean;
  failures: string[];
}

export interface PerfOptions {
  counts?: readonly number[];
  simTicks?: number;
  renderFrames?: number;
  seed?: number;
  measureTick?: TickMeasurer;
  measureRender?: RenderMeasurer;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index];
}

function statsFromDurations(durations: readonly number[]): TimingStats {
  const samples = durations.length;
  if (samples === 0) return { samples: 0, p50Ms: 0, p95Ms: 0, meanMs: 0, maxMs: 0 };
  let total = 0;
  let max = 0;
  for (const duration of durations) {
    total += duration;
    if (duration > max) max = duration;
  }
  const sorted = [...durations].sort((a, b) => a - b);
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
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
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
  throw new Error('Generated map has no free adjacent land tiles for the perf setup.');
}

// Build a simulation with exactly `trucks` trucks: one legacy truck on a short road plus
// fleet trucks assigned to the same mirror route. All trucks are ticked every step.
export function buildFleetSimulation(trucks: number, seed = 1): Simulation {
  if (!Number.isInteger(trucks) || trucks < 1) {
    throw new Error('trucks must be a positive integer.');
  }
  if (!Number.isInteger(seed) || seed < 0) {
    throw new Error('seed must be a non-negative integer.');
  }
  const sim = Simulation.newGame(seed);
  const [a, b] = findFreePair(sim);
  const roadA = sim.buildRoad(a.x, a.y);
  if (!roadA.ok) throw new Error(`Perf road setup failed: ${roadA.error}`);
  const roadB = sim.buildRoad(b.x, b.y);
  if (!roadB.ok) throw new Error(`Perf road setup failed: ${roadB.error}`);
  const bought = sim.buyTruck(a.x, a.y);
  if (!bought.ok) throw new Error(`Perf truck setup failed: ${bought.error}`);

  const routeId = sim.state.routes[0]?.id ?? null;
  const fleet = sim.fleet;
  for (let i = 1; i < trucks; i++) {
    addVehicle(
      fleet,
      {
        name: `Perf Truck ${i + 1}`,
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

export function measureSimTick(sim: Simulation, ticks: number): TimingStats {
  if (!Number.isInteger(ticks) || ticks < 1) throw new Error('ticks must be a positive integer.');
  const warmup = Math.min(5, ticks);
  for (let i = 0; i < warmup; i++) sim.tick();
  const durations = new Array<number>(ticks);
  for (let i = 0; i < ticks; i++) {
    const start = performance.now();
    sim.tick();
    durations[i] = performance.now() - start;
  }
  return statsFromDurations(durations);
}

interface WindowStub {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  addEventListener: (type: string, listener: unknown) => void;
}

interface FakeWebgl {
  renders: number;
  setPixelRatio: (ratio: number) => void;
  setSize: (width: number, height: number, updateStyle?: boolean) => void;
  render: (scene: unknown, camera: unknown) => void;
}

function makeFakeWebgl(): FakeWebgl {
  const fake: FakeWebgl = {
    renders: 0,
    setPixelRatio: () => {},
    setSize: () => {},
    render: () => {
      fake.renders++;
    },
  };
  return fake;
}

function makeRendererWithStub(): Renderer {
  const previous = (globalThis as { window?: unknown }).window;
  const stub: WindowStub = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
  };
  (globalThis as { window?: unknown }).window = stub;
  try {
    const webgl = makeFakeWebgl();
    return new Renderer({} as HTMLCanvasElement, webgl as unknown as import('three').WebGLRenderer);
  } finally {
    (globalThis as { window?: unknown }).window = previous;
  }
}

export function measureRenderFrames(sim: Simulation, frames: number): TimingStats {
  if (!Number.isInteger(frames) || frames < 1) throw new Error('frames must be a positive integer.');
  const renderer = makeRendererWithStub();
  renderer.rebuildWorld(sim);
  renderer.sync(sim, 0);
  renderer.render();

  const durations = new Array<number>(frames);
  for (let i = 0; i < frames; i++) {
    const timeSeconds = 0.1 + i * 0.05;
    const start = performance.now();
    renderer.sync(sim, timeSeconds);
    renderer.render();
    durations[i] = performance.now() - start;
  }
  return statsFromDurations(durations);
}

// Check the 300-truck sim tick p95 budget and label each row for the table.
export function evaluateBudget(
  rows: readonly Omit<PerfRow, 'budget'>[],
  budgetMs: number = SIM_P95_BUDGET_MS,
): PerfResult {
  const failures: string[] = [];
  const rows300 = rows.filter((row) => row.trucks === 300);
  if (rows300.length === 0) failures.push('Missing 300-truck row for the sim tick budget.');
  for (const row of rows300) {
    if (row.simP95Ms > budgetMs) {
      failures.push(
        `300-truck sim tick p95 ${row.simP95Ms.toFixed(4)} ms exceeds the ${budgetMs} ms budget.`,
      );
    }
  }
  const labeled: PerfRow[] = rows.map((row) => ({
    ...row,
    budget: row.trucks !== 300 ? '-' : row.simP95Ms > budgetMs ? 'FAIL' : 'PASS',
  }));
  return { rows: labeled, budgetMs, ok: failures.length === 0, failures };
}

export function runPerf(options: PerfOptions = {}): PerfResult {
  const counts = options.counts ?? PERF_TRUCK_COUNTS;
  const simTicks = options.simTicks ?? PERF_SIM_TICKS;
  const renderFrames = options.renderFrames ?? PERF_RENDER_FRAMES;
  const seed = options.seed ?? 1;
  if (!Array.isArray(counts) || counts.length === 0) {
    throw new Error('counts must be a non-empty list of truck counts.');
  }
  for (const count of counts) {
    if (!Number.isInteger(count) || count < 1) {
      throw new Error('truck counts must be positive integers.');
    }
  }
  if (!Number.isInteger(simTicks) || simTicks < 1) {
    throw new Error('simTicks must be a positive integer.');
  }
  if (!Number.isInteger(renderFrames) || renderFrames < 1) {
    throw new Error('renderFrames must be a positive integer.');
  }
  if (!Number.isInteger(seed) || seed < 0) {
    throw new Error('seed must be a non-negative integer.');
  }

  const measureTick = options.measureTick ?? measureSimTick;
  const measureRender = options.measureRender ?? measureRenderFrames;
  const unlabeled: Omit<PerfRow, 'budget'>[] = [];
  for (const trucks of counts) {
    const sim = buildFleetSimulation(trucks, seed);
    const tick = measureTick(sim, simTicks);
    const render = measureRender(sim, renderFrames);
    unlabeled.push({
      trucks,
      simP50Ms: tick.p50Ms,
      simP95Ms: tick.p95Ms,
      renderP50Ms: render.p50Ms,
      renderP95Ms: render.p95Ms,
    });
  }
  return evaluateBudget(unlabeled);
}

export function formatPerfTable(result: PerfResult): string {
  const header = [
    'trucks'.padEnd(6),
    'sim p50 (ms)'.padEnd(12),
    'sim p95 (ms)'.padEnd(12),
    'render p50 (ms)'.padEnd(15),
    'render p95 (ms)'.padEnd(15),
    'budget'.padEnd(6),
  ].join('  ');
  const separator = [
    '------',
    '------------',
    '------------',
    '---------------',
    '---------------',
    '------',
  ].join('  ');
  const lines = [
    `Performance budget (300-truck sim tick p95 <= ${result.budgetMs} ms)`,
    header.trimEnd(),
    separator,
  ];
  for (const row of result.rows) {
    lines.push(
      [
        String(row.trucks).padEnd(6),
        row.simP50Ms.toFixed(4).padEnd(12),
        row.simP95Ms.toFixed(4).padEnd(12),
        row.renderP50Ms.toFixed(4).padEnd(15),
        row.renderP95Ms.toFixed(4).padEnd(15),
        row.budget.padEnd(6),
      ]
        .join('  ')
        .trimEnd(),
    );
  }
  lines.push('Note: render frame time is Renderer.sync + render dispatch with a stub WebGL context (no GPU).');
  return lines.join('\n');
}

export function main(
  args: readonly string[] = Bun.argv.slice(2),
  run: () => PerfResult = () => runPerf(),
): number {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: bun scripts/perf.ts\nMeasures sim tick and render frame budgets for 50, 150 and 300 trucks.');
    return 0;
  }
  if (args.length > 0) {
    console.error(`Unknown option: ${args[0]}`);
    return 1;
  }
  const result = run();
  console.log(formatPerfTable(result));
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
