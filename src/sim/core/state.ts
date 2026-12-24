import { SETTINGS } from '../../data/settings';
import { TRUCK_TYPES } from '../../data/truckTypes';
import { createCompanyLivery, validateCompanyLivery } from '../../data/vehicles/liveries';
import { createIndustryRuntimeMaps } from '../cargo/runtime';
import { createFleetState, installTruckProjection } from '../fleet/state';
import { createLiveFleetRuntime, type LiveFleetRuntime } from '../fleet/liveTick';
import { generateIndustries } from '../industryGen';
import { normalizeSeed } from '../rng';
import { generateHeights } from '../terrain';
import { generateTowns } from '../townGen';
import type { GameState, TileCoord, TruckOrder, TruckState } from '../types';

export const SAVE_VERSION = 15;

export const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export function sameTile(a: TileCoord, b: TileCoord): boolean {
  return a.x === b.x && a.y === b.y;
}

// Shared mutable state for the simulation modules. The Simulation class is a thin facade over this.
export interface SimContext {
  state: GameState;
  // Goes up each time roads change. The renderer watches it to rebuild road meshes.
  roadVersion: number;
  // Goes up each time industries, depots or truck stops change.
  structureVersion: number;
  // Goes up each time the road graph or a building entry changes. Trucks replan on a new version.
  graphVersion: number;
  // Cached road component labels, rebuilt when graphVersion changes.
  compVersion: number;
  comps: Int32Array;
  // Runtime-only live fleet state (order machines, hub transfer world, visit records, rail
  // blocks and the rail path cache). It is never saved and starts empty when a state is loaded.
  fleet?: LiveFleetRuntime;
}

export function createSimContext(state: GameState): SimContext {
  return {
    state,
    roadVersion: 0,
    structureVersion: 0,
    graphVersion: 0,
    compVersion: -1,
    comps: new Int32Array(0),
    fleet: createLiveFleetRuntime(state),
  };
}

export function createNewGameState(seed?: number): GameState {
  // Normalise every explicit seed through the shared RNG seed rule (unsigned 32-bit; NaN
  // and other non-finite values become 0). No seed still gives a fresh random seed.
  const raw = seed === undefined ? (Math.random() * 0xffffffff) >>> 0 : seed;
  const s = normalizeSeed(raw);
  const size = SETTINGS.mapSize;
  const heights = generateHeights(size, s);
  const industries = generateIndustries(heights, size, s);
  const industryTiles = industries.flatMap((ind) => ind.tiles);
  const firstTownId = industries.reduce((max, ind) => Math.max(max, ind.id), 0) + 1;
  const towns = generateTowns(heights, size, s, industryTiles, firstTownId);
  const nextId = firstTownId + towns.length;
  const runtime = createIndustryRuntimeMaps(industries);
  const fleet = createFleetState();
  const state: GameState = {
    version: SAVE_VERSION,
    seed: s,
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money: SETTINGS.startingMoney,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId,
    industries,
    towns,
    depots: [],
    stations: [],
    truck: null,
    company: {
      id: 1,
      name: 'Tycoon Transport',
      cash: SETTINGS.startingMoney,
      debt: 0,
      stats: {},
      livery: createCompanyLivery('company_red'),
    },
    vehicles: fleet.vehicles,
    routes: fleet.routes,
    groups: fleet.groups,
    unlocks: fleet.unlocks,
    ledger: [],
    recipes: runtime.recipes,
    consumerDemand: runtime.consumerDemand,
    fleetViews: [],
  };
  installTruckProjection(state);
  return state;
}

// Legacy single-truck view built from the fleet truck vehicle. Used when a loaded state
// has no legacy truck field (a migrated v15 save or a v15 save made from one). A fleet
// with no truck, more than one truck, or a vehicle that the legacy truck shape cannot hold
// (non-legacy truck type, non-classic load rules, status outside the legacy set) stays
// fleet-only and gets no legacy view.
function legacyTruckFromFleet(state: GameState): TruckState | null {
  const trucks = state.vehicles.filter((v) => v.transport === 'truck');
  if (trucks.length !== 1) return null;
  const vehicle = trucks[0]!;
  const type = TRUCK_TYPES.find((t) => t.id === vehicle.typeId);
  if (!type) return null;
  const status = vehicle.status;
  if (status !== 'idle' && status !== 'driving' && status !== 'dwelling' && status !== 'waitingForRoute') {
    return null;
  }
  const route = vehicle.routeId !== null ? state.routes.find((r) => r.id === vehicle.routeId) ?? null : null;
  const routeOrders = route?.orders ?? [];
  // The legacy truck field only holds the classic load rules and the ghost grace limit.
  if (
    routeOrders.some(
      (o) =>
        (o.load !== 'load' && o.load !== 'full') ||
        !Number.isInteger(o.ghostTicks) ||
        o.ghostTicks < 0 ||
        o.ghostTicks > SETTINGS.ghostGraceTicks,
    )
  ) {
    return null;
  }
  const unit = vehicle.units[0];
  const cargo = unit?.cargo ? { typeId: unit.cargo.typeId, amount: unit.cargo.amount } : null;
  if (cargo && cargo.amount > type.capacity) return null;
  return {
    // The legacy single-truck field always has id 1 (the save validator enforces it).
    id: 1,
    name: vehicle.name,
    typeId: vehicle.typeId,
    tile: { x: vehicle.tile.x, y: vehicle.tile.y },
    lastDir: { dx: vehicle.lastDir.dx, dy: vehicle.lastDir.dy },
    orders: routeOrders.map((o) => ({
      // Legacy order ids are separate from the route order ids so both stay unique in a save.
      id: state.nextId++,
      stopId: o.stopId,
      tile: { x: o.tile.x, y: o.tile.y },
      load: o.load as TruckOrder['load'],
      status: o.status,
      ghostTicks: o.ghostTicks,
    })),
    currentOrder: vehicle.currentOrder,
    path: vehicle.path.map((p) => ({ x: p.x, y: p.y })),
    pathIndex: vehicle.pathIndex,
    progress: vehicle.progress,
    status,
    dwellTicks: vehicle.dwellTicks,
    dwellReason: vehicle.dwellReason,
    cargo,
    tripDistance: vehicle.tripDistance,
    tripTicks: vehicle.tripTicks,
    alert: vehicle.alert,
    ticksActive: vehicle.ticksActive,
    trips: vehicle.trips,
    incomeTotal: vehicle.incomeTotal,
    runningCostTotal: vehicle.runningCostTotal,
  };
}

export function loadSimState(ctx: SimContext, state: GameState): void {
  // Older or hand-edited saves without a valid typed livery fall back to company_red.
  if (state.company && !validateCompanyLivery(state.company.livery)) {
    state.company = { ...state.company, livery: createCompanyLivery('company_red') };
  }
  // A migrated v15 save has no legacy truck field. Rebuild the legacy view from the fleet
  // truck vehicle before the projection is installed so the single-truck view stays live.
  if (!Object.prototype.hasOwnProperty.call(state, 'truck')) {
    const legacy = legacyTruckFromFleet(state);
    if (legacy) state.truck = legacy;
  }
  installTruckProjection(state);
  ctx.state = state;
  ctx.fleet = createLiveFleetRuntime(state);
  ctx.roadVersion++;
  ctx.structureVersion++;
  ctx.graphVersion++;
}
