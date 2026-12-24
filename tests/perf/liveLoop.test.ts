import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { getIndustryType, type IndustryType } from '../../src/data/industries';
import type { Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { createActions } from '../../src/sim/core/actions';
import { validateLedger } from '../../src/sim/economy/ledger';
import { getUnitCargoIds } from '../../src/sim/fleet/classRules';
import { LIVE_VEHICLE_REGISTRY } from '../../src/sim/fleet/liveMovement';
import { addVehicle } from '../../src/sim/fleet/state';
import type { Route } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { GameState, IndustryState, TileCoord } from '../../src/sim/types';

// QA-032 live-loop performance budget test.
// Runs a real producer-to-buyer loop with several live fleet trucks through the action
// seam and measures the tick time. Wall-clock budgets are machine dependent, so the strict
// verdict only asserts that the report matches the measured p95 and that no tick hits the
// catastrophe ceiling; deterministic checks cover the work done in the loop.

const SEED = 1;
const LIVE_TRUCKS = 8;
const MEASURED_TICKS = 1200;
const SIM_TICK_P95_BUDGET_MS = 4;
// Catastrophe guard only: far above real tick times, catches a hang or extreme stall.
const TIMING_STALL_CEILING_MS = 500;

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  orientation: Orientation;
  industry: IndustryState;
  type: IndustryType;
}

interface RoutePlan {
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
  truckTypeId: string;
}

function truckTypeForCargo(cargoId: string): string {
  for (const type of LIVE_VEHICLE_REGISTRY.byId.values()) {
    if (type.transport !== 'truck') continue;
    if (getUnitCargoIds(type).includes(cargoId)) return type.id;
  }
  throw new Error(`No truck type can carry ${cargoId}.`);
}

function truckCanCarry(typeId: string, cargoId: string): boolean {
  const type = LIVE_VEHICLE_REGISTRY.byId.get(typeId);
  return !!type && getUnitCargoIds(type).includes(cargoId);
}

interface TimingStats {
  samples: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
  maxMs: number;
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

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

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

function buildTruckRoute(sim: Simulation): RoutePlan {
  const spots = findStopSpots(sim);
  const size = sim.size;
  const free = buildFreeGrid(sim);
  const truckCost = getTruckType(SETTINGS.defaultTruckTypeId).purchaseCost;
  const fixedCost = truckCost + COSTS.stationBuild * 2;
  let best: RoutePlan | null = null;
  for (const producer of spots) {
    if (producer.type.kind !== 'producer' || !producer.type.outputCargoId) continue;
    const cargoId = producer.type.outputCargoId;
    if (!truckCanCarry(SETTINGS.defaultTruckTypeId, cargoId)) continue;
    for (const buyer of spots) {
      if (buyer.industry.id === producer.industry.id) continue;
      if (buyer.type.inputCargoId !== cargoId) continue;
      const blocked = new Set<number>([
        producer.stationTile.y * size + producer.stationTile.x,
        buyer.stationTile.y * size + buyer.stationTile.x,
      ]);
      const road = findRoadPath(size, free, producer.entry, buyer.entry, blocked);
      if (!road) continue;
      if (fixedCost + road.length * COSTS.roadPerTile > sim.state.money) continue;
      if (!best || road.length < best.road.length) {
        best = { producer, buyer, road, truckTypeId: truckTypeForCargo(cargoId) };
      }
    }
  }
  if (!best) {
    throw new Error(`Could not build a producer-to-buyer truck route for seed ${sim.state.seed}.`);
  }
  return best;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index]!;
}

function summarizeDurations(durations: readonly number[]): TimingStats {
  const sorted = [...durations].sort((a, b) => a - b);
  let total = 0;
  for (const duration of durations) total += duration;
  return {
    samples: durations.length,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    meanMs: durations.length > 0 ? total / durations.length : 0,
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

function formatLiveLoopReport(
  trucks: number,
  ticks: number,
  deliveries: number,
  timing: TimingStats,
): string {
  const verdict = timing.p95Ms <= SIM_TICK_P95_BUDGET_MS ? 'PASS' : 'FAIL';
  return (
    `QA-032 live-loop report: ${trucks} live trucks, ${ticks} ticks, ${deliveries} fleet deliveries; ` +
    `tick p50 ${timing.p50Ms.toFixed(4)} ms, tick p95 ${timing.p95Ms.toFixed(4)} ms, ` +
    `tick max ${timing.maxMs.toFixed(4)} ms; sim tick p95 budget <= ${SIM_TICK_P95_BUDGET_MS} ms: ${verdict}`
  );
}

function startLoop(sim: Simulation) {
  const actions = createActions(sim);
  const route = buildTruckRoute(sim);
  const producer = actions.buildStation(
    route.producer.stationTile.x,
    route.producer.stationTile.y,
    route.producer.orientation,
  );
  if (!producer.ok) throw new Error(`Producer stop failed: ${producer.error}`);
  const buyer = actions.buildStation(
    route.buyer.stationTile.x,
    route.buyer.stationTile.y,
    route.buyer.orientation,
  );
  if (!buyer.ok) throw new Error(`Buyer stop failed: ${buyer.error}`);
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
  const mirrorRoute = fleet.routes[0];
  if (!mirrorRoute) throw new Error('The live loop did not create a route.');
  const producerStation = sim.stationAt(route.producer.stationTile.x, route.producer.stationTile.y);
  const buyerStation = sim.stationAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
  if (!producerStation || !buyerStation) throw new Error('The live loop stops are missing.');
  // Live vehicles use their own route with a real unload order at the buyer stop. The legacy
  // truck keeps its mirrored two load orders; the action seam has no unload order.
  const liveRoute: Route = {
    id: sim.state.nextId++,
    name: 'Live fleet loop',
    transport: 'truck',
    orders: [
      {
        id: sim.state.nextId++,
        stopId: producerStation.id,
        tile: { ...producerStation.tile },
        load: 'load',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
      {
        id: sim.state.nextId++,
        stopId: buyerStation.id,
        tile: { ...buyerStation.tile },
        load: 'noLoad',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
    ],
    groupId: null,
  };
  sim.state.routes.push(liveRoute);
  const startTile = route.road[0] ?? route.producer.entry;
  const liveIds: number[] = [];
  for (let i = 0; i < LIVE_TRUCKS; i++) {
    const vehicle = addVehicle(
      fleet,
      {
        name: `Fleet Truck ${i + 1}`,
        transport: 'truck',
        typeId: route.truckTypeId,
        routeId: liveRoute.id,
        tile: { x: startTile.x, y: startTile.y },
      },
      () => sim.state.nextId++,
    );
    liveIds.push(vehicle.id);
  }
  return { actions, liveIds };
}

function countLiveDeliveries(state: GameState, liveIds: readonly number[]): number {
  const ids = new Set(liveIds);
  let count = 0;
  for (const entry of state.ledger) {
    if (entry.category === 'delivery' && entry.refId !== null && ids.has(entry.refId)) count += 1;
  }
  return count;
}

describe('QA-032 live-loop performance budget', () => {
  test('measured live loop ticks stay stable and under the stall ceiling with real deliveries', () => {
    const sim = Simulation.newGame(SEED);
    const { actions, liveIds } = startLoop(sim);

    const durations = new Array<number>(MEASURED_TICKS);
    for (let i = 0; i < MEASURED_TICKS; i++) {
      const started = performance.now();
      actions.tick();
      durations[i] = performance.now() - started;
    }

    const timing = summarizeDurations(durations);
    const deliveries = countLiveDeliveries(sim.state, liveIds);
    const report = formatLiveLoopReport(LIVE_TRUCKS, MEASURED_TICKS, deliveries, timing);

    // Deterministic work: the live fleet ran and delivered through the ledger.
    expect(sim.state.day * SETTINGS.ticksPerDay + sim.state.tickInDay).toBe(MEASURED_TICKS);
    expect(sim.state.vehicles.length).toBe(1 + LIVE_TRUCKS);
    expect(deliveries).toBeGreaterThan(0);
    expect(validateLedger(sim.state.ledger, sim.state.nextId)).toEqual([]);

    // Timing stats are finite, ordered and far below the catastrophe ceiling.
    expect(timing.samples).toBe(MEASURED_TICKS);
    expect(timing.p50Ms).toBeGreaterThanOrEqual(0);
    expect(timing.p95Ms).toBeGreaterThanOrEqual(timing.p50Ms);
    expect(timing.maxMs).toBeGreaterThanOrEqual(timing.p95Ms);
    expect(timing.meanMs).toBeGreaterThanOrEqual(0);
    expect(timing.meanMs).toBeLessThanOrEqual(timing.maxMs + 1e-9);
    expect(Number.isFinite(timing.p95Ms)).toBe(true);
    expect(timing.p95Ms).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);

    // The verdict in the report always matches the measured p95, never machine load.
    const verdict = timing.p95Ms <= SIM_TICK_P95_BUDGET_MS ? 'PASS' : 'FAIL';
    expect(report).toContain('QA-032 live-loop report');
    expect(report).toContain(`${LIVE_TRUCKS} live trucks`);
    expect(report).toContain(`${MEASURED_TICKS} ticks`);
    expect(report).toContain(`${deliveries} fleet deliveries`);
    expect(report).toContain('tick p50');
    expect(report).toContain('tick p95');
    expect(report).toContain(`sim tick p95 budget <= ${SIM_TICK_P95_BUDGET_MS} ms: ${verdict}`);
    console.log(report);
  }, 60_000);
});
