import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { getIndustryType, type IndustryType } from '../../src/data/industries';
import type { Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { getRenderSeam } from '../../src/render/seams';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import {
  findTruckMirror,
  getFleetFromGameState,
  syncFleetTruck,
  validateFleetState,
} from '../../src/sim/fleet/state';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type {
  GameState,
  IndustryState,
  StationState,
  TileCoord,
  TruckState,
} from '../../src/sim/types';
import { getUiSeam, readUiState } from '../../src/ui/seams';

// FLT-041 characterization tests for the legacy single-truck path before FLT-042
// removes the state.truck mirror. These tests pin the current behavior of the single
// truck, the fleet mirror (vehicles, route, group, orders and cargo) and the public
// single-truck facade used by UI and render. No production code is changed.
//
// The complete src inventory of `state.truck` and `syncFleetTruck` uses is recorded
// in the FLT-041 submit note for FLT-042.

const SEED = 1;
const ORDER_SEED = 31337;
const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeTile(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

function findFreeRun(sim: Simulation, length: number): TileCoord[] {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x + length <= sim.size; x++) {
      const tiles: TileCoord[] = [];
      let ok = true;
      for (let k = 0; k < length; k++) {
        if (!isFreeLand(sim, x + k, y)) {
          ok = false;
          break;
        }
        tiles.push({ x: x + k, y });
      }
      if (ok) return tiles;
    }
  }
  throw new Error('No free land run found');
}

function findSpotWithNorth(sim: Simulation): { tile: TileCoord; north: TileCoord } {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      return { tile: { x, y }, north: { x, y: y - 1 } };
    }
  }
  throw new Error('No free spot with north tile found');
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
      for (const [dx, dy] of NEIGHBORS) {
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

function findStopSpot(sim: Simulation, producerOnly = false): StopSpot {
  for (const spot of findStopSpots(sim)) {
    if (producerOnly && (spot.type.kind !== 'producer' || !spot.type.outputCargoId)) continue;
    return spot;
  }
  throw new Error('No stop spot found');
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
    for (const [dx, dy] of NEIGHBORS) {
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

interface DeliveryRouteSetup {
  producerStation: StationState;
  buyerStation: StationState;
}

// Shortest affordable producer -> buyer truck route on the generated world.
function buildRoutePlan(sim: Simulation): RoutePlan {
  const spots = findStopSpots(sim);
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
  if (!best) throw new Error('No producer-to-buyer route found');
  return best;
}

// Builds two industry stops, the shortest road between their entry tiles, the legacy
// truck on the producer entry road and one order at each stop.
function setupDeliveryRoute(sim: Simulation, route: RoutePlan): DeliveryRouteSetup {
  for (const spot of [route.producer, route.buyer]) {
    const built = sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation);
    if (!built.ok) throw new Error(`Station build failed: ${built.error}`);
  }
  for (const tile of route.road) {
    const built = sim.buildRoad(tile.x, tile.y);
    if (!built.ok) throw new Error(`Road build failed: ${built.error}`);
  }
  const truck = sim.buyTruck(route.producer.entry.x, route.producer.entry.y);
  if (!truck.ok) throw new Error(`Truck purchase failed: ${truck.error}`);
  const first = sim.addOrderAt(route.producer.stationTile.x, route.producer.stationTile.y);
  if (!first.ok) throw new Error(`Producer order failed: ${first.error}`);
  const second = sim.addOrderAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
  if (!second.ok) throw new Error(`Buyer order failed: ${second.error}`);
  const producerStation = sim.stationAt(route.producer.stationTile.x, route.producer.stationTile.y);
  const buyerStation = sim.stationAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
  if (!producerStation || !buyerStation) throw new Error('Stations missing after build');
  return { producerStation, buyerStation };
}

interface OrderStopSetup extends StopSpot {
  station: StationState;
}

// Builds a north-facing stop next to an industry, a road on its entry tile and a truck
// on that road. The truck starts on the stop entry tile, so its first order dwells there.
function setupOrderStop(sim: Simulation, wantProducer: boolean): OrderStopSetup {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      if (!industry) continue;
      const type = getIndustryType(industry.typeId);
      if (wantProducer && type.kind !== 'producer') continue;
      const stationTile = { x, y };
      const entry = { x, y: y - 1 };
      const built = sim.buildStation(stationTile.x, stationTile.y, 0);
      if (!built.ok) throw new Error(`buildStation failed: ${built.error}`);
      const road = sim.buildRoad(entry.x, entry.y);
      if (!road.ok) throw new Error(`buildRoad failed: ${road.error}`);
      const truck = sim.buyTruck(entry.x, entry.y);
      if (!truck.ok) throw new Error(`buyTruck failed: ${truck.error}`);
      const station = sim.stationAt(stationTile.x, stationTile.y);
      if (!station) throw new Error('Station missing after build');
      return { stationTile, entry, orientation: 0, industry, type, station };
    }
  }
  throw new Error('No stop spot found');
}

interface MemoryStorage {
  restore: () => void;
  store: Map<string, string>;
}

function installMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function requireTruck(sim: Simulation): TruckState {
  const truck = sim.state.truck;
  if (!truck) throw new Error('Legacy truck was not created');
  return truck;
}

describe('FLT-041 legacy single-truck characterization', () => {
  test('new game state is the current save version with no legacy truck and an empty synced fleet', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;

    expect(SAVE_VERSION).toBe(15);
    expect(state.version).toBe(SAVE_VERSION);
    expect(state.truck).toBeNull();
    expect(state.vehicles).toEqual([]);
    expect(state.routes).toEqual([]);
    expect(state.groups).toEqual([]);
    expect(state.depots).toEqual([]);
    expect(state.stations).toEqual([]);
    expect(state.ledger).toEqual([]);
    expect(syncFleetTruck(state)).toBeNull();

    const fleet = sim.fleet;
    expect(fleet.vehicles).toBe(state.vehicles);
    expect(fleet.routes).toBe(state.routes);
    expect(fleet.groups).toBe(state.groups);
    expect(fleet.unlocks).toBe(state.unlocks);
    expect(fleet.stops).toEqual([]);
    expect(fleet.depots).toEqual([]);
    expect(fleet.cargoLots).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();
    expect(validateFleetState(fleet, sim.size)).not.toBeNull();

    // Public facade: no truck means no pose, no profit, no render truck and no UI truck.
    expect(sim.getTruckPose()).toBeNull();
    expect(sim.describeTile(0, 0)).not.toContain('Truck');
    const render = getRenderSeam(sim);
    expect(render.state.truck).toBeNull();
    expect(render.state.truckPose()).toBeNull();
    const ui = readUiState(sim);
    expect(ui.truck).toBeNull();
    expect(ui.profit).toBeNull();
    expect(ui.counts.vehicles).toBe(0);
  });

  test('builds roads, stops and depots with costs recorded in buildSpend', () => {
    const sim = Simulation.newGame(SEED);
    const startMoney = sim.state.money;
    expect(sim.state.buildSpend).toBe(0);

    // Roads: build a run, charge each tile, refuse a duplicate.
    const run = findFreeRun(sim, 3);
    for (const tile of run) {
      const before = sim.state.buildSpend;
      expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
      expect(sim.state.buildSpend - before).toBe(COSTS.roadPerTile);
      expect(sim.hasRoad(tile.x, tile.y)).toBe(true);
    }
    expect(sim.state.buildSpend).toBe(COSTS.roadPerTile * run.length);
    expect(sim.state.money).toBe(startMoney - COSTS.roadPerTile * run.length);
    expect(sim.buildRoad(run[0].x, run[0].y)).toEqual({
      ok: false,
      error: 'There is already a road here.',
    });

    // Truck stop: linked to the adjacent industry, active when its entry tile is a road.
    const spot = findStopSpot(sim);
    const stationBefore = sim.state.buildSpend;
    expect(sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation).ok).toBe(true);
    expect(sim.state.buildSpend - stationBefore).toBe(COSTS.stationBuild);
    const station = sim.stationAt(spot.stationTile.x, spot.stationTile.y);
    expect(station).not.toBeNull();
    if (!station) return;
    expect(station.industryId).toBe(spot.industry.id);
    expect(station.orientation).toBe(spot.orientation);
    expect(station.waiting).toBe(0);
    expect(sim.stationEntry(station)).toEqual(spot.entry);
    expect(sim.stationName(station)).toContain(getIndustryType(spot.industry.typeId).name);
    expect(sim.describeTile(station.tile.x, station.tile.y)).toContain('Truck stop');
    expect(sim.isStationActive(station)).toBe(false);
    if (!sim.hasRoad(spot.entry.x, spot.entry.y)) {
      const entryBefore = sim.state.buildSpend;
      expect(sim.buildRoad(spot.entry.x, spot.entry.y).ok).toBe(true);
      expect(sim.state.buildSpend - entryBefore).toBe(COSTS.roadPerTile);
    }
    expect(sim.isStationActive(station)).toBe(true);

    // Depot: placed on free land, inactive until its entry tile is a road.
    const depotSpot = findSpotWithNorth(sim);
    const depotBefore = sim.state.buildSpend;
    const depotOrientation: Orientation = 0;
    expect(sim.buildDepot(depotSpot.tile.x, depotSpot.tile.y, depotOrientation).ok).toBe(true);
    expect(sim.state.buildSpend - depotBefore).toBe(COSTS.depotBuild);
    const depot = sim.depotAt(depotSpot.tile.x, depotSpot.tile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    expect(depot.orientation).toBe(depotOrientation);
    expect(sim.depotEntry(depot)).toEqual(depotSpot.north);
    expect(sim.describeTile(depot.tile.x, depot.tile.y)).toContain('Road depot');
    expect(sim.isDepotActive(depot)).toBe(false);
    if (!sim.hasRoad(depotSpot.north.x, depotSpot.north.y)) {
      const northBefore = sim.state.buildSpend;
      expect(sim.buildRoad(depotSpot.north.x, depotSpot.north.y).ok).toBe(true);
      expect(sim.state.buildSpend - northBefore).toBe(COSTS.roadPerTile);
    }
    expect(sim.isDepotActive(depot)).toBe(true);

    // All building spend came out of money and matches buildSpend.
    expect(sim.state.money).toBe(startMoney - sim.state.buildSpend);
    expect(sim.state.ledger).toEqual([]);
    expect(validateGameState(sim.state)).not.toBeNull();
  });

  test('buys one truck on a road or connected depot and creates the fleet mirror on demand', () => {
    const sim = Simulation.newGame(SEED);
    const run = findFreeRun(sim, 2);
    expect(sim.buildRoad(run[0].x, run[0].y).ok).toBe(true);
    expect(sim.buildRoad(run[1].x, run[1].y).ok).toBe(true);
    const beforeMoney = sim.state.money;
    const beforeNext = sim.state.nextId;
    const type = getTruckType(SETTINGS.defaultTruckTypeId);

    expect(sim.checkBuyTruck(run[0].x, run[0].y)).toEqual({ ok: true });
    expect(sim.buyTruck(run[0].x, run[0].y).ok).toBe(true);
    const truck = requireTruck(sim);
    expect(truck).toEqual({
      id: 1,
      name: 'Truck 1',
      typeId: type.id,
      tile: run[0],
      lastDir: { dx: 0, dy: 1 },
      orders: [],
      currentOrder: -1,
      path: [],
      pathIndex: 0,
      progress: 0,
      status: 'idle',
      dwellTicks: 0,
      dwellReason: null,
      cargo: null,
      tripDistance: 0,
      tripTicks: 0,
      alert: null,
      ticksActive: 0,
      trips: 0,
      incomeTotal: 0,
      runningCostTotal: 0,
    });
    expect(sim.state.money).toBe(beforeMoney - type.purchaseCost);
    expect(sim.state.buildSpend).toBe(COSTS.roadPerTile * 2);

    // One truck only: a second purchase is refused and changes nothing.
    const other = findFreeTile(sim);
    expect(sim.buildRoad(other.x, other.y).ok).toBe(true);
    const beforeSecond = sim.state.money;
    expect(sim.buyTruck(other.x, other.y)).toEqual({
      ok: false,
      error: 'You already have a truck. One truck for now.',
    });
    expect(sim.state.money).toBe(beforeSecond);
    expect(sim.state.truck).toBe(truck);

    // Reading the fleet fields creates the mirror vehicle, route and group on demand.
    expect(sim.state.vehicles.length).toBe(1);
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    if (!mirror) return;
    expect(syncFleetTruck(sim.state)).toBe(mirror);
    expect(mirror.name).toBe('Truck 1');
    expect(mirror.transport).toBe('truck');
    expect(mirror.typeId).toBe(truck.typeId);
    expect(mirror.tile).toEqual(truck.tile);
    expect(mirror.lastDir).toEqual(truck.lastDir);
    expect(mirror.status).toBe('idle');
    expect(mirror.currentOrder).toBe(-1);
    expect(mirror.routeId).not.toBeNull();
    expect(mirror.groupId).not.toBeNull();
    expect(mirror.units.length).toBe(1);
    expect(mirror.units[0].typeId).toBe(truck.typeId);
    expect(mirror.units[0].cargo).toBeNull();
    expect(mirror.id).toBeGreaterThanOrEqual(beforeNext);

    expect(sim.state.routes.length).toBe(1);
    const route = sim.state.routes[0];
    expect(route.name).toBe('Route 1');
    expect(route.transport).toBe('truck');
    expect(route.orders).toEqual([]);
    expect(route.groupId).toBe(mirror.groupId);
    expect(mirror.routeId).toBe(route.id);
    expect(sim.state.groups.length).toBe(1);
    const group = sim.state.groups[0];
    expect(group.name).toBe('Group 1');
    expect(group.routeIds).toEqual([route.id]);
    expect(group.vehicleIds).toEqual([mirror.id]);
    expect(mirror.groupId).toBe(group.id);

    const ids = [mirror.id, mirror.units[0].id, route.id, group.id];
    expect(new Set(ids).size).toBe(ids.length);
    expect(sim.state.nextId).toBeGreaterThan(Math.max(...ids));
    expect(validateGameState(sim.state)).not.toBeNull();
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();

    // A connected depot sells a truck and spawns it on the depot entry tile.
    const depotSim = Simulation.newGame(SEED);
    const spot = findSpotWithNorth(depotSim);
    expect(depotSim.buildRoad(spot.north.x, spot.north.y).ok).toBe(true);
    expect(depotSim.buildDepot(spot.tile.x, spot.tile.y, 0).ok).toBe(true);
    const depot = depotSim.depotAt(spot.tile.x, spot.tile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    expect(depotSim.isDepotActive(depot)).toBe(true);
    const depotBefore = depotSim.state.money;
    expect(depotSim.buyTruck(depot.tile.x, depot.tile.y).ok).toBe(true);
    expect(requireTruck(depotSim).tile).toEqual(spot.north);
    expect(depotSim.state.money).toBe(depotBefore - type.purchaseCost);

    // Off-road and poor purchases are refused.
    const offSim = Simulation.newGame(SEED);
    const free = findFreeTile(offSim);
    expect(offSim.checkBuyTruck(free.x, free.y)).toEqual({
      ok: false,
      error: 'Buy a truck on a road tile or at a connected depot.',
    });
    expect(offSim.buyTruck(free.x, free.y).ok).toBe(false);
    expect(offSim.state.truck).toBeNull();
    const poorSim = Simulation.newGame(SEED);
    const poorRun = findFreeRun(poorSim, 1);
    expect(poorSim.buildRoad(poorRun[0].x, poorRun[0].y).ok).toBe(true);
    poorSim.state.money = type.purchaseCost - 1;
    expect(poorSim.checkBuyTruck(poorRun[0].x, poorRun[0].y)).toEqual({
      ok: false,
      error: 'Not enough money for a truck.',
    });
    expect(poorSim.buyTruck(poorRun[0].x, poorRun[0].y).ok).toBe(false);
    expect(poorSim.state.truck).toBeNull();
  });

  test('order add, remove, move and load rules keep the truck and mirror route in sync', () => {
    const sim = Simulation.newGame(ORDER_SEED);
    const setup = setupOrderStop(sim, true);
    const truck = requireTruck(sim);

    // Add two orders at the same stop: one by the stop tile and one by its entry road.
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    expect(truck.currentOrder).toBe(0);
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellReason).toBe('dwell');
    expect(truck.dwellTicks).toBe(SETTINGS.stationDwellTicks);
    expect(truck.alert).toBeNull();
    const first = truck.orders[0];
    expect(first.stopId).toBe(setup.station.id);
    expect(first.tile).toEqual(setup.stationTile);
    expect(first.load).toBe('load');
    expect(first.status).toBe('active');
    expect(first.ghostTicks).toBe(0);

    expect(sim.addOrderAt(setup.entry.x, setup.entry.y).ok).toBe(true);
    expect(truck.orders.length).toBe(2);
    const second = truck.orders[1];
    expect(second.id).toBeGreaterThan(first.id);
    expect(second.stopId).toBe(setup.station.id);
    expect(second.tile).toEqual(setup.stationTile);

    const route = sim.state.routes[0];
    expect(route.orders.length).toBe(2);
    expect(route.orders[0].stopId).toBe(first.stopId);
    expect(route.orders[0].tile).toEqual(first.tile);
    expect(route.orders[0].load).toBe('load');
    expect(route.orders[0].status).toBe('active');
    expect(route.orders[0].ghostTicks).toBe(0);
    expect(route.orders[0].waitTicks).toBe(0);
    expect(route.orders[0].cargoId).toBeNull();
    expect(route.orders[0].id).not.toBe(first.id);
    expect(route.orders[0].id).toBeGreaterThan(first.id);
    expect(route.orders[1].tile).toEqual(second.tile);
    const routeOrderIds = route.orders.map((o) => o.id);

    // Load rules: load -> full -> load, mirrored in place on the route order.
    expect(sim.setOrderLoad(0, 'full').ok).toBe(true);
    expect(truck.orders[0].load).toBe('full');
    expect(route.orders[0].load).toBe('full');
    expect(route.orders[0].id).toBe(routeOrderIds[0]);
    expect(truck.dwellReason).toBe('fullLoad');
    expect(truck.dwellTicks).toBe(0);
    expect(sim.toggleOrderLoad(0).ok).toBe(true);
    expect(truck.orders[0].load).toBe('load');
    expect(route.orders[0].load).toBe('load');
    expect(truck.dwellReason).toBe('dwell');
    expect(truck.dwellTicks).toBe(SETTINGS.stationDwellTicks);
    expect(sim.setOrderLoad(0, 'wait' as never)).toEqual({
      ok: false,
      error: 'Unknown load condition.',
    });
    expect(sim.setOrderLoad(5, 'full').ok).toBe(false);

    // Move: the current order keeps pointing at the same order object and its route ID.
    expect(sim.moveOrder(0, 1).ok).toBe(true);
    expect(truck.orders.map((o) => o.id)).toEqual([second.id, first.id]);
    expect(truck.currentOrder).toBe(1);
    expect(truck.orders[truck.currentOrder].id).toBe(first.id);
    expect(route.orders.map((o) => o.id)).toEqual([routeOrderIds[1], routeOrderIds[0]]);
    expect(route.orders.map((o) => o.tile)).toEqual([setup.stationTile, setup.stationTile]);
    expect(sim.moveOrder(0, -1)).toEqual({ ok: false, error: 'Cannot move this order.' });
    expect(sim.moveOrder(1, 1)).toEqual({ ok: false, error: 'Cannot move this order.' });

    // Remove the current order: the truck resumes the remaining order with its old ID.
    expect(sim.removeOrder(1).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    expect(truck.orders[0].id).toBe(second.id);
    expect(truck.currentOrder).toBe(0);
    expect(route.orders.length).toBe(1);
    expect(route.orders[0].id).toBe(routeOrderIds[1]);
    expect(sim.removeOrder(9)).toEqual({ ok: false, error: 'No such order.' });

    // Removing the last order stops the truck and empties the mirror route.
    expect(sim.removeOrder(0).ok).toBe(true);
    expect(truck.orders).toEqual([]);
    expect(truck.currentOrder).toBe(-1);
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBeNull();
    expect(truck.path).toEqual([]);
    expect(route.orders).toEqual([]);

    // Clear orders with a live order list.
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    expect(route.orders.length).toBe(1);
    sim.clearOrders();
    expect(truck.orders).toEqual([]);
    expect(truck.currentOrder).toBe(-1);
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBeNull();
    expect(route.orders).toEqual([]);

    // Bulldozing the stop turns the order into a ghost in truck and route, and a rebuild
    // on the same tile takes it back with the same order ID.
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    const liveOrder = truck.orders[0];
    const liveRouteOrderId = route.orders[0].id;
    const oldStopId = setup.station.id;
    expect(sim.bulldoze(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(sim.stationAt(setup.stationTile.x, setup.stationTile.y)).toBeNull();
    expect(liveOrder.status).toBe('ghost');
    expect(liveOrder.ghostTicks).toBe(SETTINGS.ghostGraceTicks);
    expect(liveOrder.stopId).toBe(oldStopId);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.alert).toMatch(/Stop removed/);
    expect(route.orders[0].status).toBe('ghost');
    expect(route.orders[0].ghostTicks).toBe(SETTINGS.ghostGraceTicks);
    expect(route.orders[0].id).toBe(liveRouteOrderId);

    sim.tick();
    expect(liveOrder.status).toBe('ghost');
    expect(liveOrder.ghostTicks).toBe(SETTINGS.ghostGraceTicks - 1);
    expect(route.orders[0].ghostTicks).toBe(SETTINGS.ghostGraceTicks - 1);

    expect(sim.buildStation(setup.stationTile.x, setup.stationTile.y, 0).ok).toBe(true);
    const rebuilt = sim.stationAt(setup.stationTile.x, setup.stationTile.y);
    expect(rebuilt).not.toBeNull();
    if (!rebuilt) return;
    expect(rebuilt.id).toBeGreaterThan(oldStopId);
    expect(liveOrder.status).toBe('active');
    expect(liveOrder.ghostTicks).toBe(0);
    expect(liveOrder.stopId).toBe(rebuilt.id);
    expect(truck.status).toBe('dwelling');
    expect(truck.alert).toBeNull();
    expect(route.orders[0].status).toBe('active');
    expect(route.orders[0].stopId).toBe(rebuilt.id);
    expect(route.orders[0].id).toBe(liveRouteOrderId);
    expect(validateGameState(sim.state)).not.toBeNull();
  });

  test('ticks a loaded truck from producer to buyer stop with a paid delivery, ledger entry and cash', () => {
    const sim = Simulation.newGame(SEED);
    const route = buildRoutePlan(sim);
    const { buyerStation } = setupDeliveryRoute(sim, route);
    const truck = requireTruck(sim);
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    if (!mirror) return;

    expect(truck.orders.length).toBe(2);
    expect(truck.orders[0].stopId).toBe(sim.stationAt(route.producer.stationTile.x, route.producer.stationTile.y)?.id);
    expect(truck.orders[1].stopId).toBe(buyerStation.id);
    expect(truck.currentOrder).toBe(0);

    const moneyBefore = sim.state.money;
    let sawCargo = false;
    let sawCargoWhileDriving = false;
    let ticks = 0;
    while (ticks < 8000 && truck.trips === 0) {
      sim.tick();
      ticks += 1;
      if (truck.cargo && truck.cargo.amount > 0) {
        sawCargo = true;
        if (truck.status === 'driving') sawCargoWhileDriving = true;
      }
    }
    expect(ticks).toBeLessThan(8000);
    expect(sawCargo).toBe(true);
    expect(sawCargoWhileDriving).toBe(true);
    expect(truck.trips).toBe(1);
    expect(truck.incomeTotal).toBeGreaterThan(0);
    expect(truck.ticksActive).toBe(ticks);

    // Delivery is booked once in the ledger with the legacy truck ID as refId.
    const deliveries = sim.state.ledger.filter(
      (entry) => entry.category === 'delivery' && entry.refId === truck.id,
    );
    expect(deliveries.length).toBe(1);
    expect(deliveries[0].amount).toBe(truck.incomeTotal);
    expect(deliveries[0].amount).toBeGreaterThan(0);
    expect(deliveries[0].day).toBe(sim.state.day);
    expect(deliveries[0].id).toBeGreaterThan(0);

    // Cash equals the opening cash plus delivery income minus daily running costs and the
    // daily road upkeep charged on each day rollover through the ECO-022 helper (ECO-025).
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), sim.state.day);
    const upkeepLines = sim.state.ledger.filter((entry) => entry.category === 'maintenance');
    expect(upkeepLines.length).toBe(sim.state.day);
    expect(upkeepLines.every((entry) => entry.refId === null && entry.amount < 0)).toBe(true);
    const cents = (value: number): number => Math.round(value * 100) / 100;
    expect(cents(upkeepLines.reduce((sum, entry) => sum + entry.amount, 0))).toBe(cents(-upkeep));
    expect(cents(sim.state.money)).toBe(cents(moneyBefore + truck.incomeTotal - truck.runningCostTotal - upkeep));
    expect(sim.state.company.cash).toBe(SETTINGS.startingMoney);

    // The mirror route, order states, cargo and counters follow the legacy truck.
    expect(mirror.trips).toBe(truck.trips);
    expect(mirror.incomeTotal).toBe(truck.incomeTotal);
    expect(mirror.runningCostTotal).toBe(truck.runningCostTotal);
    expect(mirror.ticksActive).toBe(truck.ticksActive);
    expect(mirror.units[0].cargo).toEqual(truck.cargo);
    expect(mirror.units[0].ageTicks).toBe(truck.ticksActive);
    const routeOrders = sim.state.routes[0].orders;
    expect(routeOrders.length).toBe(2);
    expect(routeOrders[0].status).toBe(truck.orders[0].status);
    expect(routeOrders[1].status).toBe(truck.orders[1].status);
    expect(validateGameState(sim.state)).not.toBeNull();
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
  });

  test('current save round-trip with a legacy truck preserves truck, orders, cargo and play', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const route = buildRoutePlan(sim);
      setupDeliveryRoute(sim, route);
      const truck = requireTruck(sim);
      for (let k = 0; k < 3; k++) sim.tick();
      expect(truck.orders.length).toBe(2);
      expect(truck.cargo).not.toBeNull();
      expect(truck.cargo?.amount ?? 0).toBeGreaterThan(0);
      expect(sim.state.vehicles.length).toBe(1);
      expect(sim.state.routes.length).toBe(1);
      expect(sim.state.groups.length).toBe(1);
      expect(sim.state.version).toBe(15);

      const original = JSON.parse(JSON.stringify(sim.state)) as GameState;
      expect(original.truck).not.toBeNull();
      expect(saveGame(sim.state)).toEqual({ ok: true });
      expect(hasSave()).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(15);
      expect(loaded.state).toEqual(original);
      expect(loaded.state.truck).toEqual(original.truck);
      expect(loaded.state.truck?.orders).toEqual(original.truck?.orders);
      expect(loaded.state.truck?.cargo).toEqual(original.truck?.cargo);
      expect(loaded.state.vehicles).toEqual(original.vehicles);
      expect(loaded.state.routes).toEqual(original.routes);
      expect(loaded.state.groups).toEqual(original.groups);
      expect(loaded.state.ledger).toEqual(original.ledger);
      expect(validateGameState(loaded.state)).not.toBeNull();
      const loadedFleet = getFleetFromGameState(loaded.state);
      expect(validateFleetState(loadedFleet, sim.size)).not.toBeNull();

      // The restored simulation keeps the legacy truck and mirror in step with the original.
      const restored = Simulation.newGame(SEED);
      restored.loadState(loaded.state);
      expect(restored.state.truck).not.toBeNull();
      expect(findTruckMirror(restored.state)).not.toBeNull();
      for (let k = 0; k < 25; k++) {
        sim.tick();
        restored.tick();
      }
      expect(restored.state).toEqual(sim.state);
      expect(validateGameState(restored.state)).not.toBeNull();
      expect(validateFleetState(restored.fleet, restored.size)).not.toBeNull();
    } finally {
      storage.restore();
    }
  });

  test('public single-truck facade used by UI and render reads state.truck, pose, profit and labels', () => {
    const sim = Simulation.newGame(SEED);
    const route = buildRoutePlan(sim);
    const { producerStation } = setupDeliveryRoute(sim, route);
    const truck = requireTruck(sim);

    // Idle pose is the truck tile with zero progress.
    const idlePose = sim.getTruckPose();
    expect(idlePose).not.toBeNull();
    if (!idlePose) return;
    expect(idlePose.x).toBe(truck.tile.x);
    expect(idlePose.y).toBe(truck.tile.y);
    expect(idlePose.dirX).toBe(truck.lastDir.dx);
    expect(idlePose.dirY).toBe(truck.lastDir.dy);
    expect(idlePose.from).toEqual(truck.tile);
    expect(idlePose.to).toEqual(truck.tile);
    expect(idlePose.progress).toBe(0);

    // Render seam exposes a frozen truck view with the pose and no game-state handle.
    const render = getRenderSeam(sim);
    const view = render.state.truck;
    expect(view).not.toBeNull();
    if (!view) return;
    expect(Object.isFrozen(view)).toBe(true);
    // FLT-056: the render seam truck view comes from the truck's fleet vehicle, so its id is the fleet vehicle id.
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    expect(view.id).toBe(mirror!.id);
    expect(view.typeId).toBe(truck.typeId);
    expect(view.tile).toEqual(truck.tile);
    expect(view.cargoTypeId).toBeNull();
    expect(view.cargoAmount).toBe(0);
    expect(view.alert).toBe(truck.alert);
    expect(view.pose).toEqual(render.state.truckPose());
    expect(view.pose).toMatchObject({
      x: idlePose.x,
      y: idlePose.y,
      dirX: idlePose.dirX,
      dirY: idlePose.dirY,
      progress: 0,
    });

    // UI seam snapshot reads truck, order labels, profit and counts through the facade.
    const uiSeam = getUiSeam(sim);
    expect(Object.isFrozen(uiSeam.actions)).toBe(true);
    expect(typeof uiSeam.actions.buyTruck).toBe('function');
    expect(typeof uiSeam.actions.addOrderAt).toBe('function');
    const ui = uiSeam.state.snapshot();
    expect(ui.truck).not.toBeNull();
    if (!ui.truck) return;
    expect(Object.isFrozen(ui.truck)).toBe(true);
    expect(ui.truck.id).toBe(truck.id);
    expect(ui.truck.name).toBe(truck.name);
    expect(ui.truck.typeId).toBe(truck.typeId);
    expect(ui.truck.tile).toEqual(truck.tile);
    expect(ui.truck.status).toBe(truck.status);
    expect(ui.truck.currentOrder).toBe(truck.currentOrder);
    expect(ui.truck.orderCount).toBe(2);
    expect(ui.truck.orders.length).toBe(2);
    const producerOrder = truck.orders[0];
    const described = sim.describeOrder(producerOrder);
    expect(ui.truck.orders[0].label).toBe(described.label);
    expect(ui.truck.orders[0].detail).toBe(described.detail);
    expect(ui.truck.orders[0].label).toBe(sim.orderLabel(producerOrder));
    expect(ui.truck.orders[0].label).toBe(sim.stationName(producerStation));
    expect(ui.truck.orders[0].stopId).toBe(producerStation.id);
    expect(ui.truck.orders[0].load).toBe('load');
    expect(ui.profit).toEqual(sim.getTruckProfit(truck));
    expect(ui.counts.vehicles).toBe(sim.state.vehicles.length);
    expect(ui.counts.routes).toBe(sim.state.routes.length);

    // Profit numbers follow the legacy truck counters and build spend.
    const type = getTruckType(truck.typeId);
    const profit = sim.getTruckProfit(truck);
    const ticksPerMinute = SETTINGS.ticksPerSecond * 60;
    const elapsedMinutes = truck.ticksActive / ticksPerMinute;
    expect(profit.trips).toBe(truck.trips);
    expect(profit.investedTotal).toBe(type.purchaseCost + sim.state.buildSpend);
    expect(profit.runningCostPerMinute).toBeCloseTo(
      (type.runningCostPerDay * ticksPerMinute) / SETTINGS.ticksPerDay,
      6,
    );
    expect(profit.incomePerMinute).toBeCloseTo(
      elapsedMinutes > 0 ? truck.incomeTotal / elapsedMinutes : 0,
      6,
    );
    expect(profit.netPerMinute).toBeCloseTo(
      profit.incomePerMinute - profit.runningCostPerMinute,
      6,
    );

    // Tick until the truck loads cargo and drives; render and pose follow the live truck.
    let sawCargo = false;
    let sawDriving = false;
    for (let k = 0; k < 120 && (!sawCargo || !sawDriving); k++) {
      sim.tick();
      const liveView = getRenderSeam(sim).state.truck;
      expect(liveView).not.toBeNull();
      if (!liveView) return;
      if (truck.cargo && truck.cargo.amount > 0) {
        sawCargo = true;
        expect(liveView.cargoTypeId).toBe(truck.cargo.typeId);
        expect(liveView.cargoAmount).toBe(truck.cargo.amount);
      }
      if (truck.status === 'driving') {
        sawDriving = true;
        const pose = sim.getTruckPose();
        expect(pose).not.toBeNull();
        if (pose) {
          expect(pose.progress).toBeGreaterThanOrEqual(0);
          expect(pose.progress).toBeLessThan(1);
          expect(pose.dirX).toBe(pose.to.x - pose.from.x);
          expect(pose.dirY).toBe(pose.to.y - pose.from.y);
          expect(pose.x).toBeCloseTo(pose.from.x + (pose.to.x - pose.from.x) * pose.progress, 6);
          expect(pose.y).toBeCloseTo(pose.from.y + (pose.to.y - pose.from.y) * pose.progress, 6);
        }
        expect(liveView.pose).not.toBeNull();
        if (liveView.pose) {
          expect(liveView.pose.progress).toBe(pose?.progress ?? 0);
          expect(liveView.pose.from).toEqual(pose?.from ?? truck.tile);
          expect(liveView.pose.to).toEqual(pose?.to ?? truck.tile);
        }
      }
    }
    expect(sawCargo).toBe(true);
    expect(sawDriving).toBe(true);

    // Tile and order text helpers describe the legacy truck world.
    expect(sim.describeTile(route.road[0].x, route.road[0].y)).toBe('Road');
    expect(sim.describeTile(route.producer.stationTile.x, route.producer.stationTile.y)).toContain(
      'Truck stop',
    );
    expect(sim.describeTile(producerOrder.tile.x, producerOrder.tile.y)).toContain('Truck stop');
    expect(validateGameState(sim.state)).not.toBeNull();
  });
});
