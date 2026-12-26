// QA-058 browser E2E test hooks. Hooks are installed only in development test
// mode: Vite dev build, a Playwright-driven page (navigator.webdriver) and an
// explicit `?e2e=1` query parameter. Normal dev/prod pages never get them.
import { COSTS } from '../data/costs';
import { getIndustryType, type IndustryType } from '../data/industries';
import type { Orientation } from '../data/orientation';
import { SETTINGS } from '../data/settings';
import { getTruckType } from '../data/truckTypes';
import type { SimActions } from '../sim/core/actions';
import { getLiveTruckView } from '../sim/fleet/state';
import type { Simulation } from '../sim/simulation';
import type { GameState, IndustryState, TileCoord } from '../sim/types';
import { loadGameFromSlot, saveGameToSlot } from '../ui/panels/menu';

export interface TestActionOutcome {
  readonly ok: boolean;
  readonly error?: string;
}

export interface TestLoopSpot {
  readonly stationTile: TileCoord;
  readonly entry: TileCoord;
  readonly orientation: Orientation;
  readonly industryTypeId: string;
}

export interface TestLoopPlan {
  readonly producer: TestLoopSpot;
  readonly buyer: TestLoopSpot;
  readonly road: TileCoord[];
  readonly depotTile: TileCoord;
  readonly depotOrientation: Orientation;
}

export interface TestSnapshot {
  readonly money: number;
  readonly day: number;
  readonly tickInDay: number;
  readonly totalTicks: number;
  readonly speed: number;
  readonly roads: number;
  readonly stations: Array<{ id: number; tile: TileCoord }>;
  readonly depots: Array<{ id: number; tile: TileCoord }>;
  readonly routes: number;
  readonly vehicles: number;
  readonly truck: {
    readonly status: string;
    readonly tile: TileCoord;
    readonly orderCount: number;
    readonly cargo: { typeId: string; amount: number } | null;
    readonly trips: number;
    readonly incomeTotal: number;
  } | null;
  readonly ledgerEntries: number;
  readonly deliveryIncome: number;
  readonly nextId: number;
}

export interface TestHooks {
  readonly version: 1;
  snapshot(): TestSnapshot;
  planLoop(): TestLoopPlan;
  buildStation(x: number, y: number, orientation: Orientation): TestActionOutcome;
  buildDepot(x: number, y: number, orientation: Orientation): TestActionOutcome;
  buildRoadTile(x: number, y: number): TestActionOutcome;
  buyTruck(x: number, y: number): TestActionOutcome;
  addOrder(x: number, y: number): TestActionOutcome;
  saveSlot(slot: number): TestActionOutcome;
  loadSlot(slot: number): TestActionOutcome;
}

export interface TestHookDeps {
  readonly sim: Simulation;
  readonly actions: SimActions;
  getSpeed(): number;
  applyLoadedState(state: GameState, message: string): void;
  onSaved(): void;
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isTestMode(): boolean {
  if (import.meta.env.DEV !== true) return false;
  if (typeof navigator === 'undefined' || navigator.webdriver !== true) return false;
  if (typeof location === 'undefined') return false;
  return new URLSearchParams(location.search).get('e2e') === '1';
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
    const cur = queue[head++]!;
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
    cur = prev[cur]!;
  }
  return path.reverse();
}

function toSpot(spot: StopSpot): TestLoopSpot {
  return {
    stationTile: spot.stationTile,
    entry: spot.entry,
    orientation: spot.orientation,
    industryTypeId: spot.industry.typeId,
  };
}

// Find the shortest producer -> buyer truck route on the current map plus a
// depot tile next to the road whose entry tile is a road tile.
function planLoop(sim: Simulation): TestLoopPlan {
  const spots = findStopSpots(sim);
  const size = sim.size;
  const free = buildFreeGrid(sim);
  const truckCost = getTruckType(SETTINGS.defaultTruckTypeId).purchaseCost;
  const fixedCost = truckCost + COSTS.stationBuild * 2 + COSTS.depotBuild;
  let best: { producer: StopSpot; buyer: StopSpot; road: TileCoord[] } | null = null;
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
  if (!best) throw new Error('No producer-to-buyer truck route is available.');
  const roadKeys = new Set(best.road.map((tile) => tile.y * size + tile.x));
  const stationKeys = new Set([
    best.producer.stationTile.y * size + best.producer.stationTile.x,
    best.buyer.stationTile.y * size + best.buyer.stationTile.x,
  ]);
  let depot: { tile: TileCoord; orientation: Orientation } | null = null;
  for (const roadTile of best.road) {
    for (const [dx, dy] of NEIGHBOURS) {
      const x = roadTile.x + dx;
      const y = roadTile.y + dy;
      if (!sim.inBounds(x, y)) continue;
      const key = y * size + x;
      if (roadKeys.has(key) || stationKeys.has(key)) continue;
      if (!isFreeLand(sim, x, y)) continue;
      const tile = { x, y };
      for (const orientation of [0, 1, 2, 3] as const) {
        const entry = sim.entryTile(tile, orientation);
        if (entry.x === roadTile.x && entry.y === roadTile.y) {
          depot = { tile, orientation };
          break;
        }
      }
      if (depot) break;
    }
    if (depot) break;
  }
  if (!depot) throw new Error('No depot tile next to the planned road is available.');
  return {
    producer: toSpot(best.producer),
    buyer: toSpot(best.buyer),
    road: best.road,
    depotTile: depot.tile,
    depotOrientation: depot.orientation,
  };
}

function outcome(result: { ok: boolean; error?: string }): TestActionOutcome {
  return result.ok ? { ok: true } : { ok: false, error: result.error ?? 'Action failed.' };
}

function snapshot(deps: TestHookDeps): TestSnapshot {
  const state = deps.sim.state;
  const truck = getLiveTruckView(state);
  const deliveryIncome = state.ledger.reduce(
    (sum, entry) => (entry.category === 'delivery' ? sum + entry.amount : sum),
    0,
  );
  const cargo =
    truck?.cargo && typeof truck.cargo === 'object' && 'typeId' in truck.cargo
      ? { typeId: String(truck.cargo.typeId), amount: Number(truck.cargo.amount) }
      : null;
  const totalTicks = Math.round(state.day) * SETTINGS.ticksPerDay + state.tickInDay;
  return {
    money: state.money,
    day: state.day,
    tickInDay: state.tickInDay,
    totalTicks,
    speed: deps.getSpeed(),
    roads: state.roads.filter(Boolean).length,
    stations: state.stations.map((station) => ({ id: station.id, tile: { ...station.tile } })),
    depots: state.depots.map((depot) => ({ id: depot.id, tile: { ...depot.tile } })),
    routes: state.routes.length,
    vehicles: state.vehicles.length,
    truck: truck
      ? {
          status: truck.status,
          tile: { ...truck.tile },
          orderCount: truck.orders.length,
          cargo,
          trips: truck.trips,
          incomeTotal: truck.incomeTotal,
        }
      : null,
    ledgerEntries: state.ledger.length,
    deliveryIncome,
    nextId: state.nextId,
  };
}

export function installTestHooks(deps: TestHookDeps): boolean {
  if (!isTestMode()) return false;
  const hooks: TestHooks = Object.freeze({
    version: 1 as const,
    snapshot: () => snapshot(deps),
    planLoop: () => planLoop(deps.sim),
    buildStation: (x: number, y: number, orientation: Orientation) =>
      outcome(deps.actions.buildStation(x, y, orientation)),
    buildDepot: (x: number, y: number, orientation: Orientation) =>
      outcome(deps.actions.buildDepot(x, y, orientation)),
    buildRoadTile: (x: number, y: number) => outcome(deps.actions.buildRoad(x, y)),
    buyTruck: (x: number, y: number) => outcome(deps.actions.buyTruck(x, y)),
    addOrder: (x: number, y: number) => outcome(deps.actions.addOrderAt(x, y)),
    saveSlot: (slot: number) => {
      const result = saveGameToSlot(slot, deps.sim.state);
      if (!result.ok) return { ok: false, error: result.error };
      deps.onSaved();
      return { ok: true };
    },
    loadSlot: (slot: number) => {
      const result = loadGameFromSlot(slot);
      if (!result.ok) return { ok: false, error: result.error };
      deps.applyLoadedState(result.state, 'Game loaded.');
      return { ok: true };
    },
  });
  (window as unknown as { __tycoonE2E?: TestHooks }).__tycoonE2E = hooks;
  return true;
}

