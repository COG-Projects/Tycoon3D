import { COSTS } from '../data/costs';
import { getIndustryType, type IndustryType } from '../data/industries';
import type { Orientation } from '../data/orientation';
import { SETTINGS } from '../data/settings';
import { getTruckType } from '../data/truckTypes';
import { createActions } from './core/actions';
import { addVehicle } from './fleet/state';
import { Simulation } from './simulation';
import type { IndustryState, TileCoord } from './types';

// Headless simulation runner for soaks, balance checks and timing budgets.
// Plain TypeScript only: no DOM, no rendering and no browser.

export interface HeadlessOptions {
  seed?: number;
  years?: number;
  trucks?: number;
}

export interface ResolvedHeadlessOptions {
  seed: number;
  years: number;
  trucks: number;
}

export interface HeadlessSummary {
  seed: number;
  years: number;
  trucks: number;
  ticks: number;
  days: number;
  money: number;
  routes: number;
  deliveries: number;
  income: number;
}

export interface TickTiming {
  ticks: number;
  totalMs: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface HeadlessResult {
  summary: HeadlessSummary;
  timing: TickTiming;
}

export const HEADLESS_DEFAULTS: ResolvedHeadlessOptions = { seed: 1, years: 1, trucks: 1 };

export function resolveHeadlessOptions(options: HeadlessOptions = {}): ResolvedHeadlessOptions {
  const seed = options.seed ?? HEADLESS_DEFAULTS.seed;
  const years = options.years ?? HEADLESS_DEFAULTS.years;
  const trucks = options.trucks ?? HEADLESS_DEFAULTS.trucks;
  if (!Number.isInteger(seed) || seed < 0) {
    throw new Error('seed must be a non-negative integer.');
  }
  if (typeof years !== 'number' || !Number.isFinite(years) || years < 0) {
    throw new Error('years must be a non-negative number.');
  }
  if (!Number.isInteger(trucks) || trucks < 0) {
    throw new Error('trucks must be a non-negative integer.');
  }
  return { seed, years, trucks };
}

export function ticksForYears(years: number): number {
  return Math.max(0, Math.round(years * 365 * SETTINGS.ticksPerDay));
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

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  orientation: Orientation;
  industry: IndustryState;
  type: IndustryType;
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

// One free stop site for each industry, with an orientation whose entry tile is free land.
function findStopSpots(sim: Simulation): StopSpot[] {
  const spots: StopSpot[] = [];
  const seen = new Set<string>();
  for (const industry of sim.state.industries) {
    const type = getIndustryType(industry.typeId);
    for (const tile of industry.tiles) {
      for (const [dx, dy] of NEIGHBOURS) {
        const x = tile.x + dx;
        const y = tile.y + dy;
        if (!isFreeLand(sim, x, y)) continue;
        if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        let orientation: Orientation | null = null;
        let entry: TileCoord | null = null;
        for (const candidate of [0, 1, 2, 3] as const) {
          const e = sim.entryTile({ x, y }, candidate);
          if (isFreeLand(sim, e.x, e.y)) {
            orientation = candidate;
            entry = e;
            break;
          }
        }
        if (orientation === null || !entry) continue;
        seen.add(key);
        spots.push({ stationTile: { x, y }, entry, orientation, industry, type });
      }
    }
  }
  return spots;
}

function buildFreeGrid(sim: Simulation): Uint8Array {
  const size = sim.size;
  const free = new Uint8Array(size * size);
  for (let i = 0; i < free.length; i++) {
    if (sim.state.heights[i] > 0) free[i] = 1;
  }
  for (const industry of sim.state.industries) {
    for (const tile of industry.tiles) free[tile.y * size + tile.x] = 0;
  }
  for (const town of sim.state.towns) {
    for (const building of town.buildings) free[building.tile.y * size + building.tile.x] = 0;
  }
  return free;
}

function findRoadPath(
  size: number,
  free: Uint8Array,
  from: TileCoord,
  to: TileCoord,
  blocked: Set<number>,
): TileCoord[] | null {
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  if (blocked.has(start) || blocked.has(goal)) return null;
  if (free[start] !== 1 || free[goal] !== 1) return null;
  const prev = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  prev[start] = start;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) break;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (free[ni] !== 1 || blocked.has(ni) || prev[ni] !== -1) continue;
      prev[ni] = cur;
      queue[tail++] = ni;
    }
  }
  if (prev[goal] === -1) return null;
  const path: TileCoord[] = [];
  let cur = goal;
  for (;;) {
    path.push({ x: cur % size, y: (cur / size) | 0 });
    if (cur === start) break;
    cur = prev[cur];
  }
  return path.reverse();
}

interface RoutePlan {
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
}

// Build a real producer -> buyer truck route using generated industries and land roads.
function buildTruckRoute(sim: Simulation): RoutePlan {
  const spots = findStopSpots(sim);
  const size = sim.size;
  const free = buildFreeGrid(sim);
  const truckCost = getTruckType(SETTINGS.defaultTruckTypeId).purchaseCost;
  const fixedCost = truckCost + COSTS.stationBuild * 2;
  let best: RoutePlan | null = null;

  for (const producer of spots) {
    if (producer.type.kind !== 'producer' || !producer.type.outputCargoId) continue;
    for (const buyer of spots) {
      if (buyer.industry.id === producer.industry.id) continue;
      if (buyer.type.inputCargoId !== producer.type.outputCargoId) continue;
      const blocked = new Set<number>([
        producer.stationTile.y * size + producer.stationTile.x,
        buyer.stationTile.y * size + buyer.stationTile.x,
      ]);
      const road = findRoadPath(size, free, producer.entry, buyer.entry, blocked);
      if (!road) continue;
      if (fixedCost + road.length * COSTS.roadPerTile > sim.state.money) continue;
      if (!best || road.length < best.road.length) best = { producer, buyer, road };
    }
  }
  if (!best) {
    throw new Error(`Could not build a producer-to-buyer truck route for seed ${sim.state.seed}.`);
  }
  return best;
}

function setupSimulation(sim: Simulation, trucks: number) {
  const actions = createActions(sim);
  let deliveries = 0;
  let income = 0;
  actions.events.subscribe('deliveryPaid', (event) => {
    deliveries += 1;
    income += event.payload.payment;
  });

  if (trucks > 0) {
    const route = buildTruckRoute(sim);
    const stationProducer = actions.buildStation(
      route.producer.stationTile.x,
      route.producer.stationTile.y,
      route.producer.orientation,
    );
    if (!stationProducer.ok) throw new Error(`Producer stop failed: ${stationProducer.error}`);
    const stationBuyer = actions.buildStation(
      route.buyer.stationTile.x,
      route.buyer.stationTile.y,
      route.buyer.orientation,
    );
    if (!stationBuyer.ok) throw new Error(`Buyer stop failed: ${stationBuyer.error}`);
    for (const tile of route.road) {
      const built = actions.buildRoad(tile.x, tile.y);
      if (!built.ok) throw new Error(`Road tile failed at (${tile.x},${tile.y}): ${built.error}`);
    }
    const bought = actions.buyTruck(route.producer.entry.x, route.producer.entry.y);
    if (!bought.ok) throw new Error(`Truck purchase failed: ${bought.error}`);
    const first = actions.addOrderAt(route.producer.stationTile.x, route.producer.stationTile.y);
    if (!first.ok) throw new Error(`Producer order failed: ${first.error}`);
    const second = actions.addOrderAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
    if (!second.ok) throw new Error(`Buyer order failed: ${second.error}`);

    const fleet = sim.fleet;
    const mirrorRoute = fleet.routes[0] ?? null;
    const startTile = route.road[0] ?? route.producer.entry;
    for (let i = 1; i < trucks; i++) {
      addVehicle(
        fleet,
        {
          name: `Truck ${i + 1}`,
          transport: 'truck',
          typeId: SETTINGS.defaultTruckTypeId,
          routeId: mirrorRoute ? mirrorRoute.id : null,
          tile: { x: startTile.x, y: startTile.y },
        },
        () => sim.state.nextId++,
      );
    }
  }

  return { actions, deliveryStats: () => ({ deliveries, income }) };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index];
}

function summarizeTiming(durations: readonly number[]): TickTiming {
  const ticks = durations.length;
  if (ticks === 0) {
    return { ticks: 0, totalMs: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  let total = 0;
  let max = 0;
  for (const duration of durations) {
    total += duration;
    if (duration > max) max = duration;
  }
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    ticks,
    totalMs: total,
    meanMs: total / ticks,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: max,
  };
}

export function runHeadless(options: HeadlessOptions = {}): HeadlessResult {
  const { seed, years, trucks } = resolveHeadlessOptions(options);
  const ticks = ticksForYears(years);
  const sim = Simulation.newGame(seed);
  const { actions, deliveryStats } = setupSimulation(sim, trucks);

  const durations = new Array<number>(ticks);
  for (let i = 0; i < ticks; i++) {
    const start = performance.now();
    actions.tick();
    durations[i] = performance.now() - start;
  }

  const stats = deliveryStats();
  const summary: HeadlessSummary = {
    seed,
    years,
    trucks: sim.state.vehicles.length,
    ticks,
    days: sim.state.day,
    money: sim.state.money,
    routes: sim.state.routes.length,
    deliveries: stats.deliveries,
    income: stats.income,
  };
  return { summary, timing: summarizeTiming(durations) };
}

export function formatHeadlessResult(result: HeadlessResult): string {
  const s = result.summary;
  const t = result.timing;
  return [
    'Headless simulation',
    `seed          ${s.seed}`,
    `years         ${s.years}`,
    `trucks        ${s.trucks}`,
    `ticks         ${s.ticks}`,
    `days          ${s.days}`,
    `routes        ${s.routes}`,
    `deliveries    ${s.deliveries}`,
    `money         ${s.money}`,
    `income        ${s.income}`,
    'tick timing',
    `  p50 (ms)    ${t.p50Ms.toFixed(4)}`,
    `  p95 (ms)    ${t.p95Ms.toFixed(4)}`,
    `  mean (ms)   ${t.meanMs.toFixed(4)}`,
    `  max (ms)    ${t.maxMs.toFixed(4)}`,
    `  total (ms)  ${t.totalMs.toFixed(2)}`,
  ].join('\n');
}
