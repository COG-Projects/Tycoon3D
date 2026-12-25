// AI fleet manager for rival companies (RIV-003). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// The manager runs a rival fleet with the same actions and rules as the player:
// - Growth uses the RIV-002 network planner and creates a route with the RIV-001 route
//   action, then buys a vehicle for that route with the RIV-001 buy action. Costs, draft
//   checks, ledger entries and route rules come from those shared actions.
// - Assignment mirrors the player route assignment: the route must exist and match the
//   vehicle transport. The order index resets so the RIV-003 state machine plans the first
//   leg on its next tick.
// - Replacement buys a new vehicle of the same type, wagons, name, tile and route, then
//   sells the old vehicle through the RIV-001 sell action and the shared ECO-004 resale
//   model. If cash is short, it sells first and buys with the resale credit.
// - Loss response sells a vehicle whose running costs are above its delivery income.
// - Stuck response detects alerts, missing or mismatched routes, empty routes and reported
//   stuck vehicle IDs. It reassigns the vehicle to another route of the same transport when
//   one has a free slot, otherwise replaces it on its route, otherwise sells it.
// - Every transport kind (truck, train, boat and plane) uses the same actions. A caller can
//   pass a vehicle registry with the plane and boat types until their rosters are wired in.
//
// The manager is stateless: it reads the company state and changes it through the rival
// company actions. Options are validated before a call changes anything it can avoid.

import { COSTS } from '../../data/costs';
import { SETTINGS } from '../../data/settings';
import { buildAirport, type AirportKind } from '../air/airports';
import {
  computeCatchment,
  stopServesIndustry,
  stopServesTown,
} from '../cargo/catchment';
import { quoteVehicleResale } from '../economy/resale';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import type { Stop, TransportKind, VehicleState } from '../fleet/types';
import { buildRailTile } from '../rail/graph';
import { buildRailStation, getRailTrackTiles } from '../rail/stations';
import { getStopLayout } from '../roads/stops';
import type { GameState, TileCoord } from '../types';
import type { VehicleRegistry } from '../unlocks/registry';
import { buildDock, type DockKind } from '../water/docks';
import {
  addRivalRoute,
  buyRivalVehicle,
  recordRivalBuildExpense,
  sellRivalVehicle,
  type RivalCompanyState,
  type RivalRouteOrderInput,
} from './company';
import {
  planRivalNetwork,
  type PlannedRoute,
  type PlannedStop,
  type PlannerOptions,
} from './planner';

export const RIVAL_FLEET_RULES = Object.freeze({
  defaultReserveCash: 0,
  defaultMaxNewRoutes: 1,
  defaultMaxRoutes: 3,
  defaultMaxVehiclesPerRoute: 2,
  defaultMinProfitPerDay: 1,
  defaultReplaceCondition: 0.25,
  defaultReplaceAgeDays: 8 * 365,
  defaultLossTolerance: 0,
});

export interface RivalFleetOptions {
  // Vehicle type lookup. Default: FLEET_VEHICLE_REGISTRY (trucks and rail). Pass a registry
  // with plane and boat types to run those kinds too.
  registry?: VehicleRegistry;
  // Cash kept back from growth plans. Default 0.
  reserveCash?: number;
  // Most new routes to add in one growth call. Default 1.
  maxNewRoutes?: number;
  // Most routes the company will hold after growth. Default 3.
  maxRoutes?: number;
  // Planner cap for plans in one call. Default: the planned number of new routes.
  maxPlans?: number;
  // Lowest planned daily profit in whole dollars. Default 1.
  minProfitPerDay?: number;
  // Transport kinds growth can plan. Default: all four planner modes.
  modes?: readonly TransportKind[];
  // Optional override of the route stop IDs: [pickup stop ID, delivery stop ID]. When it
  // is set, growth uses these IDs and does not build world stops or charge infrastructure.
  // Default: build real world stops for the plan (RIV-013) and use their world IDs.
  stopIds?: (plan: PlannedRoute, index: number) => readonly [number, number];
  // Prefix for new route names. Default: the company name.
  routeNamePrefix?: string;
  // Most vehicles that one route can hold during stuck reassignment. Default 2.
  maxVehiclesPerRoute?: number;
  // Replace when the weakest unit condition is at most this value. Default 0.25.
  replaceCondition?: number;
  // Replace when the oldest unit reaches this age in days. Default 8 years.
  replaceAgeDays?: number;
  // Sell when running costs exceed income by more than this many dollars. Default 0.
  lossTolerance?: number;
  // Vehicle IDs reported stuck by an external movement check.
  stuckVehicleIds?: readonly number[];
}

export interface RivalFleetAction {
  kind:
    | 'add_route'
    | 'buy_vehicle'
    | 'assign_vehicle'
    | 'sell_vehicle'
    | 'replace_vehicle'
    | 'recover_vehicle';
  reason: string;
  ok: boolean;
  transport?: TransportKind;
  vehicleId?: number;
  replacementVehicleId?: number;
  routeId?: number | null;
  cost?: number;
  resale?: number;
  error?: string;
}

export interface RivalFleetReport {
  actions: RivalFleetAction[];
  routesAdded: number;
  bought: number;
  assigned: number;
  sold: number;
  replaced: number;
  recovered: number;
  // Growth infrastructure built through the rival ledger (RIV-013).
  stopsBuilt: number;
  trackTilesBuilt: number;
  infrastructureSpent: number;
}

export type RivalAssignVehicleResult =
  | { ok: true; vehicle: VehicleState; previousRouteId: number | null }
  | { ok: false; error: string };

export type RivalReplaceVehicleResult =
  | {
      ok: true;
      oldVehicle: VehicleState;
      newVehicle: VehicleState;
      cost: number;
      resale: number;
    }
  | { ok: false; error: string };

function emptyReport(): RivalFleetReport {
  return {
    actions: [],
    routesAdded: 0,
    bought: 0,
    assigned: 0,
    sold: 0,
    replaced: 0,
    recovered: 0,
    stopsBuilt: 0,
    trackTilesBuilt: 0,
    infrastructureSpent: 0,
  };
}

function mergeReport(target: RivalFleetReport, source: RivalFleetReport): void {
  target.actions.push(...source.actions);
  target.routesAdded += source.routesAdded;
  target.bought += source.bought;
  target.assigned += source.assigned;
  target.sold += source.sold;
  target.replaced += source.replaced;
  target.recovered += source.recovered;
  target.stopsBuilt += source.stopsBuilt;
  target.trackTilesBuilt += source.trackTilesBuilt;
  target.infrastructureSpent += source.infrastructureSpent;
}

function readNumberOption(
  value: number | undefined,
  fallback: number,
  name: string,
  min: number,
  max = Infinity,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(
      `Rival fleet ${name} must be a finite number from ${min} to ${String(max)}.`,
    );
  }
  return value;
}

function readCountOption(
  value: number | undefined,
  fallback: number,
  name: string,
  min: number,
): number {
  const number = readNumberOption(value, fallback, name, min);
  if (!Number.isInteger(number)) {
    throw new Error(`Rival fleet ${name} must be a whole number.`);
  }
  return number;
}

/** Deterministic positive stop ID for a planner stop tile. */
export function defaultRivalStopId(stop: Pick<PlannedStop, 'tile'>): number {
  return 1 + Math.max(0, stop.tile.y) * 1_000_000 + Math.max(0, stop.tile.x);
}

/**
 * Assign a rival vehicle to a route or clear its route. Mirrors the player assignment:
 * the route must exist and match the vehicle transport. Resets progress and the alert so
 * the route state machine starts the first valid order on its next tick.
 */
export function assignRivalVehicle(
  company: RivalCompanyState,
  vehicleId: number,
  routeId: number | null,
): RivalAssignVehicleResult {
  if (!Number.isInteger(vehicleId) || vehicleId < 1) {
    return { ok: false, error: 'Vehicle ID must be a positive integer.' };
  }
  const vehicle = company.vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) return { ok: false, error: `Unknown vehicle: ${vehicleId}.` };
  let ordersLength = 0;
  if (routeId !== null) {
    if (!Number.isInteger(routeId) || routeId < 1) {
      return { ok: false, error: 'Route ID must be a positive integer or null.' };
    }
    const route = company.routes.find((item) => item.id === routeId);
    if (!route) return { ok: false, error: `Unknown route: ${routeId}.` };
    if (route.transport !== vehicle.transport) {
      return {
        ok: false,
        error: `Route ${routeId} is a ${route.transport} route, not a ${vehicle.transport} route.`,
      };
    }
    ordersLength = route.orders.length;
  }

  const previousRouteId = vehicle.routeId;
  vehicle.routeId = routeId;
  vehicle.currentOrder = routeId !== null && ordersLength > 0 ? 0 : -1;
  vehicle.path = [];
  vehicle.pathIndex = 0;
  vehicle.progress = 0;
  vehicle.dwellTicks = 0;
  vehicle.dwellReason = null;
  vehicle.alert = null;
  vehicle.status = 'idle';
  return { ok: true, vehicle, previousRouteId };
}

// --- Infrastructure (RIV-013) ------------------------------------------------

// Rival stops are real world stops built with the same placement rules, records and prices
// as the player: truck stops in state.stations, rail stations in state.railStations plus
// real rail track tiles in state.rail, docks in state.docks and airports in state.airports.
// The rival pays every build cost through the shared ledger (station_build or
// infrastructure_build expense entries). Player cash and buildSpend are never charged.

const RIVAL_DOCK_KINDS: readonly DockKind[] = ['river_dock', 'cargo_harbour', 'deep_port'];
const RIVAL_AIRPORT_KINDS: readonly AirportKind[] = ['airstrip', 'regional', 'international'];

export interface RivalBuiltStop {
  id: number;
  kind: PlannedStop['kind'];
  name: string;
  tile: TileCoord;
  // World build cost charged to the rival for this stop, in dollars.
  cost: number;
}

export interface RivalInfrastructure {
  stops: [RivalBuiltStop, RivalBuiltStop];
  // New rail track tiles built for this route. Zero for other transports.
  trackTiles: number;
  // Total charged to the company through the ledger (stops plus rail track).
  cost: number;
  // Undo the world records and the company charges. Used when a later growth step fails.
  rollback(): void;
}

export type RivalInfrastructureResult =
  | { ok: true; infrastructure: RivalInfrastructure }
  | { ok: false; error: string };

function cloneWorldPart<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function clampTransportTier(value: number | null | undefined): 0 | 1 | 2 {
  const tier = Math.floor(typeof value === 'number' && Number.isFinite(value) ? value : 0);
  if (tier <= 0) return 0;
  if (tier === 1) return 1;
  return 2;
}

function stopNameForWorld(stop: PlannedStop): string {
  const name =
    typeof stop.name === 'string' && stop.name.trim().length > 0 ? stop.name.trim() : 'Rival stop';
  return name.length > 80 ? name.slice(0, 80) : name;
}

// World build functions charge state.money (the player). Rivals pay through their own
// ledger, so the build calls run with temporary funds and the player cash and buildSpend
// are restored afterwards.
function withWorldBuildFunds<T>(state: GameState, run: () => T): T {
  const money = state.money;
  const buildSpend = state.buildSpend;
  state.money = Math.max(
    typeof money === 'number' && Number.isFinite(money) ? money : 0,
    1_000_000_000,
  );
  try {
    return run();
  } finally {
    state.money = money;
    state.buildSpend = buildSpend;
  }
}

function nextWorldStopId(state: GameState): number {
  const taken = new Set<number>();
  for (const stop of state.stations ?? []) taken.add(stop.id);
  for (const stop of state.railStations?.stations ?? []) taken.add(stop.id);
  for (const stop of state.docks?.docks ?? []) taken.add(stop.id);
  for (const stop of state.airports?.airports ?? []) taken.add(stop.id);
  let id = Number.isInteger(state.nextId) && state.nextId > 0 ? state.nextId : 1;
  while (taken.has(id)) id += 1;
  state.nextId = id + 1;
  return id;
}

// Rail station records are anchored on the centre platform tile. Planner data lists the
// 3 platform tiles, so the world anchor is the middle tile of that row or column.
function railStationAnchor(stop: PlannedStop): TileCoord {
  if (stop.tiles.length !== 3) return { x: stop.tile.x, y: stop.tile.y };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const tile of stop.tiles) {
    minX = Math.min(minX, tile.x);
    maxX = Math.max(maxX, tile.x);
    minY = Math.min(minY, tile.y);
    maxY = Math.max(maxY, tile.y);
  }
  return { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) };
}

type PlacedRivalStop = { ok: true; stop: RivalBuiltStop } | { ok: false; error: string };

function placeRivalStop(state: GameState, plan: PlannedRoute, stop: PlannedStop): PlacedRivalStop {
  const name = stopNameForWorld(stop);
  if (stop.kind === 'truck_stop') {
    if (!Array.isArray(state.stations)) {
      return { ok: false, error: 'Game state has no truck stop list.' };
    }
    const taken = state.stations.some(
      (item) => item.tile.x === stop.tile.x && item.tile.y === stop.tile.y,
    );
    if (taken) {
      return { ok: false, error: `A truck stop already stands at ${stop.tile.x},${stop.tile.y}.` };
    }
    const id = nextWorldStopId(state);
    state.stations.push({
      id,
      tile: { x: stop.tile.x, y: stop.tile.y },
      orientation: stop.orientation,
      industryId: stop.industryId,
      waiting: 0,
    });
    return {
      ok: true,
      stop: { id, kind: stop.kind, name, tile: { ...stop.tile }, cost: COSTS.stationBuild },
    };
  }
  if (stop.kind === 'dock') {
    const kind = RIVAL_DOCK_KINDS[clampTransportTier(plan.vehicle.draft)] ?? 'river_dock';
    const built = withWorldBuildFunds(state, () => buildDock(state, kind, stop.tile, { name }));
    if (!built.ok || !built.dock) {
      return { ok: false, error: built.error ?? 'Cannot build the rival dock.' };
    }
    return {
      ok: true,
      stop: {
        id: built.dock.id,
        kind: stop.kind,
        name,
        tile: { ...stop.tile },
        cost: built.quote?.cost ?? 0,
      },
    };
  }
  if (stop.kind === 'airport') {
    const kind = RIVAL_AIRPORT_KINDS[clampTransportTier(plan.vehicle.minStopTier)] ?? 'airstrip';
    const built = withWorldBuildFunds(state, () => buildAirport(state, kind, stop.tile, { name }));
    if (!built.ok || !built.airport) {
      return { ok: false, error: built.error ?? 'Cannot build the rival airport.' };
    }
    return {
      ok: true,
      stop: {
        id: built.airport.id,
        kind: stop.kind,
        name,
        tile: { ...stop.tile },
        cost: built.quote?.cost ?? 0,
      },
    };
  }
  // Rail stations are placed together with their track in buildRivalRail.
  return { ok: false, error: `Unsupported rival stop kind: ${String(stop.kind)}.` };
}

interface RivalRailTrackWork {
  existing: Set<string>;
  tiles: number;
  cost: number;
}

// Tiles that already hold world objects (industry, town, depot, station, dock, airport
// or rail station). Rival road and rail builds cannot use them.
function rivalOccupiedKeys(state: GameState): Set<string> {
  const occupied = new Set<string>();
  const add = (tile: { x: number; y: number } | undefined): void => {
    if (tile) occupied.add(`${tile.x},${tile.y}`);
  };
  for (const industry of state.industries ?? []) {
    for (const tile of industry.tiles ?? []) add(tile);
  }
  for (const town of state.towns ?? []) {
    for (const building of town.buildings ?? []) add(building.tile);
  }
  for (const depot of state.depots ?? []) add(depot.tile);
  for (const station of state.stations ?? []) add(station.tile);
  for (const station of state.railStations?.stations ?? []) {
    for (const tile of station.tiles) add(tile);
  }
  for (const dock of state.docks?.docks ?? []) {
    for (const tile of dock.tiles ?? []) add(tile);
  }
  for (const airport of state.airports?.airports ?? []) {
    for (const tile of airport.tiles ?? []) add(tile);
  }
  return occupied;
}

function railCandidateServesTarget(
  state: GameState,
  plan: PlannedRoute,
  stopIndex: number,
  stop: PlannedStop,
  name: string,
  candidate: { anchor: TileCoord; orientation: number },
  layout: ReturnType<typeof getStopLayout>,
): boolean {
  const side = stopIndex === 0 ? plan.source : plan.destination;
  if (side.kind !== 'industry' && side.kind !== 'town') return true;
  const candidateStop: Stop = {
    id: 0,
    kind: 'rail_station',
    name,
    tile: { ...candidate.anchor },
    orientation: candidate.orientation as 0 | 1 | 2 | 3,
    tiles: layout.tiles.map((tile) => ({ ...tile })),
    bays: stop.bays,
    industryId: stop.industryId,
  };
  const catchment = computeCatchment(candidateStop, {
    mapSize: state.mapSize,
    roads: state.roads,
  });
  if (side.kind === 'industry') {
    const target = (state.industries ?? []).find((industry) => industry.id === side.id);
    return target ? stopServesIndustry(catchment, target) : true;
  }
  const target = (state.towns ?? []).find((town) => town.id === side.id);
  return target ? stopServesTown(catchment, target) : true;
}

function ensureRailStationTrack(
  state: GameState,
  tile: TileCoord,
  work: RivalRailTrackWork,
): boolean {
  const key = `${tile.x},${tile.y}`;
  if (work.existing.has(key)) return true;
  const built = withWorldBuildFunds(state, () => buildRailTile(state, tile.x, tile.y));
  if (!built.ok) return false;
  work.existing.add(key);
  work.tiles += 1;
  work.cost += built.cost ?? 0;
  return true;
}

// Rail station candidate placements: the planned anchor and orientation first, then nearby
// anchors and the other facing directions. A blocked entry or exit tile moves the placement
// to the next candidate.
function railStationCandidates(
  stop: PlannedStop,
): Array<{ anchor: TileCoord; orientation: number }> {
  const base = railStationAnchor(stop);
  const orientations: number[] = [];
  for (const orientation of [stop.orientation, (stop.orientation + 2) % 4, 1, 3, 0, 2]) {
    if (!orientations.includes(orientation)) orientations.push(orientation);
  }
  const anchors: TileCoord[] = [];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (Math.abs(dx) + Math.abs(dy) > 2) continue;
      anchors.push({ x: base.x + dx, y: base.y + dy });
    }
  }
  anchors.sort(
    (a, b) =>
      Math.abs(a.x - base.x) + Math.abs(a.y - base.y) -
        (Math.abs(b.x - base.x) + Math.abs(b.y - base.y)) ||
      a.y - b.y ||
      a.x - b.x,
  );
  const out: Array<{ anchor: TileCoord; orientation: number }> = [];
  for (const anchor of anchors) {
    for (const orientation of orientations) out.push({ anchor, orientation });
  }
  return out;
}

function placeRivalRailStation(
  state: GameState,
  plan: PlannedRoute,
  stopIndex: number,
  stop: PlannedStop,
  work: RivalRailTrackWork,
): PlacedRivalStop {
  const name = stopNameForWorld(stop);
  const size = state.mapSize;
  const occupied = rivalOccupiedKeys(state);
  let lastError = 'Cannot build the rival rail station.';
  for (const candidate of railStationCandidates(stop)) {
    let layout: ReturnType<typeof getStopLayout>;
    try {
      layout = getStopLayout('rail_station', candidate.anchor, candidate.orientation as 0 | 1 | 2 | 3);
    } catch {
      continue;
    }
    let valid = true;
    for (const tile of [...layout.tiles, layout.entry, layout.exit]) {
      if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) {
        valid = false;
        break;
      }
      const index = tile.y * size + tile.x;
      if (state.heights[index] <= 0 || state.roads[index] === true) {
        valid = false;
        break;
      }
      if (occupied.has(`${tile.x},${tile.y}`)) {
        valid = false;
        break;
      }
    }
    if (!valid) continue;
    if (!railCandidateServesTarget(state, plan, stopIndex, stop, name, candidate, layout)) {
      continue;
    }
    const beforeRail = state.rail === undefined ? undefined : cloneWorldPart(state.rail);
    const beforeNextId = state.nextId;
    const beforeExisting = new Set(work.existing);
    const beforeTiles = work.tiles;
    const beforeCost = work.cost;
    const entryKey = `${layout.entry.x},${layout.entry.y}`;
    const exitKey = `${layout.exit.x},${layout.exit.y}`;
    if (!work.existing.has(entryKey) && !work.existing.has(exitKey)) {
      if (!ensureRailStationTrack(state, layout.entry, work)) {
        if (!ensureRailStationTrack(state, layout.exit, work)) continue;
      }
    }
    const built = withWorldBuildFunds(state, () =>
      buildRailStation(state, {
        tile: candidate.anchor,
        orientation: candidate.orientation,
        bays: stop.bays,
        name,
      }),
    );
    if (!built.ok || !built.station) {
      // Do not keep track built for a candidate that could not place its station.
      state.nextId = beforeNextId;
      if (beforeRail === undefined) delete state.rail;
      else state.rail = beforeRail;
      work.existing = beforeExisting;
      work.tiles = beforeTiles;
      work.cost = beforeCost;
      lastError = built.error ?? lastError;
      continue;
    }
    return {
      ok: true,
      stop: {
        id: built.station.id,
        kind: 'rail_station',
        name,
        // The built station anchor is the real tile after any candidate retry.
        tile: { ...candidate.anchor },
        cost: built.quote?.cost ?? 0,
      },
    };
  }
  return { ok: false, error: lastError };
}

function buildRivalRail(
  state: GameState,
  plan: PlannedRoute,
):
  | { ok: true; stops: [RivalBuiltStop, RivalBuiltStop]; trackTiles: number; trackCost: number }
  | { ok: false; error: string } {
  // 1. Build real rail track along the planned route, one tile at a time. Skip station
  // footprints and tiles that already carry rail (player or earlier rival lines).
  const skip = new Set<string>();
  for (const stop of plan.stops) {
    for (const tile of stop.tiles) skip.add(`${tile.x},${tile.y}`);
  }
  const existing = new Set<string>();
  for (const tile of getRailTrackTiles(state)) existing.add(`${tile.x},${tile.y}`);
  const work: RivalRailTrackWork = { existing, tiles: 0, cost: 0 };
  for (const tile of plan.path) {
    const key = `${tile.x},${tile.y}`;
    if (skip.has(key) || existing.has(key)) continue;
    existing.add(key);
    const built = withWorldBuildFunds(state, () => buildRailTile(state, tile.x, tile.y));
    if (!built.ok) return { ok: false, error: built.error ?? 'Cannot build rival rail track.' };
    work.tiles += 1;
    work.cost += built.cost ?? 0;
  }
  // 2. Build both stations next to the fresh track and make sure their entry or exit
  // tile carries rail before the station placement check runs.
  const pickup = placeRivalRailStation(state, plan, 0, plan.stops[0], work);
  if (!pickup.ok) return pickup;
  const delivery = placeRivalRailStation(state, plan, 1, plan.stops[1], work);
  if (!delivery.ok) return delivery;
  return {
    ok: true,
    stops: [pickup.stop, delivery.stop],
    trackTiles: work.tiles,
    trackCost: work.cost,
  };
}

/**
 * Build the real world stops (and rail track for trains) for one planned rival route and
 * charge every build cost to the rival company through the shared ledger. All or nothing:
 * on failure the world records and the company ledger are restored. The returned rollback
 * handle undoes the whole build if a later growth step (route or vehicle) fails.
 */
export function buildRivalInfrastructure(
  state: GameState,
  company: RivalCompanyState,
  plan: PlannedRoute,
): RivalInfrastructureResult {
  if (!state || typeof state !== 'object') return { ok: false, error: 'Game state must be an object.' };
  if (!company || typeof company !== 'object') {
    return { ok: false, error: 'Rival company must be an object.' };
  }
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.stops) || plan.stops.length !== 2) {
    return { ok: false, error: 'Planned route must have two stops.' };
  }
  const world = {
    nextId: state.nextId,
    money: state.money,
    buildSpend: state.buildSpend,
    stations: Array.isArray(state.stations) ? state.stations.slice() : [],
    roads: Array.isArray(state.roads) ? state.roads.slice() : undefined,
    railStations: state.railStations === undefined ? undefined : cloneWorldPart(state.railStations),
    rail: state.rail === undefined ? undefined : cloneWorldPart(state.rail),
    docks: state.docks === undefined ? undefined : cloneWorldPart(state.docks),
    airports: state.airports === undefined ? undefined : cloneWorldPart(state.airports),
  };
  const companyBefore = {
    cash: company.cash,
    nextId: company.nextId,
    ledgerLength: company.ledger.length,
  };
  const rollback = (): void => {
    state.nextId = world.nextId;
    state.money = world.money;
    state.buildSpend = world.buildSpend;
    state.stations = world.stations;
    if (world.roads === undefined) delete (state as { roads?: boolean[] }).roads;
    else state.roads = world.roads;
    if (world.railStations === undefined) delete state.railStations;
    else state.railStations = cloneWorldPart(world.railStations);
    if (world.rail === undefined) delete state.rail;
    else state.rail = cloneWorldPart(world.rail);
    if (world.docks === undefined) delete state.docks;
    else state.docks = cloneWorldPart(world.docks);
    if (world.airports === undefined) delete state.airports;
    else state.airports = cloneWorldPart(world.airports);
    company.cash = companyBefore.cash;
    company.nextId = companyBefore.nextId;
    company.ledger.length = companyBefore.ledgerLength;
  };

  let placed: [RivalBuiltStop, RivalBuiltStop];
  let trackTiles = 0;
  let trackCost = 0;
  let roadTiles = 0;
  let roadCost = 0;
  if (plan.transport === 'train') {
    const rail = buildRivalRail(state, plan);
    if (!rail.ok) {
      rollback();
      return rail;
    }
    placed = rail.stops;
    trackTiles = rail.trackTiles;
    trackCost = rail.trackCost;
  } else {
    const pickup = placeRivalStop(state, plan, plan.stops[0]);
    if (!pickup.ok) {
      rollback();
      return pickup;
    }
    const delivery = placeRivalStop(state, plan, plan.stops[1]);
    if (!delivery.ok) {
      rollback();
      return delivery;
    }
    placed = [pickup.stop, delivery.stop];
    if (plan.transport === 'truck') {
      const roads = buildRivalRoads(state, plan);
      if (!roads.ok) {
        rollback();
        return roads;
      }
      roadTiles = roads.tiles;
      roadCost = roads.cost;
    }
  }

  let totalCost = 0;
  const charge = (
    kind: 'station' | 'infrastructure',
    amount: number,
    refId: number,
    note: string,
  ): string | null => {
    if (!(amount > 0)) return null;
    const charged = recordRivalBuildExpense(company, { kind, amount, refId, note });
    if (!charged.ok) return charged.error;
    totalCost += amount;
    return null;
  };
  for (const stop of placed) {
    const label = stop.kind === 'truck_stop' ? 'truck stop' : stop.kind.replace(/_/g, ' ');
    const error = charge(
      stop.kind === 'truck_stop' ? 'station' : 'infrastructure',
      stop.cost,
      stop.id,
      `Built rival ${label}`,
    );
    if (error) {
      rollback();
      return { ok: false, error };
    }
  }
  if (trackTiles > 0 && trackCost > 0) {
    const error = charge(
      'infrastructure',
      trackCost,
      placed[0].id,
      `Built ${trackTiles} rival rail track tile${trackTiles === 1 ? '' : 's'}`,
    );
    if (error) {
      rollback();
      return { ok: false, error };
    }
  }
  if (roadTiles > 0 && roadCost > 0) {
    const error = charge(
      'infrastructure',
      roadCost,
      placed[0].id,
      `Built ${roadTiles} rival road tile${roadTiles === 1 ? '' : 's'}`,
    );
    if (error) {
      rollback();
      return { ok: false, error };
    }
  }

  let undone = false;
  return {
    ok: true,
    infrastructure: {
      stops: placed,
      trackTiles,
      cost: totalCost,
      rollback: () => {
        if (undone) return;
        undone = true;
        rollback();
      },
    },
  };
}

// Build real road tiles along a planned truck path when the path is not already on road.
// The rival pays COSTS.roadPerTile through its own ledger, like the player road action.
function buildRivalRoads(
  state: GameState,
  plan: PlannedRoute,
): { ok: true; tiles: number; cost: number } | { ok: false; error: string } {
  if (plan.transport !== 'truck') return { ok: true, tiles: 0, cost: 0 };
  if (!Array.isArray(state.roads)) return { ok: false, error: 'Game state has no road grid.' };
  const size = state.mapSize;
  const occupied = rivalOccupiedKeys(state);
  // Build on a copy and assign it to the state once so road-graph caches that key on
  // the roads array identity (and world version listeners) see the new rival roads.
  const roads = state.roads.slice();
  const stopTiles = new Set<string>();
  for (const stop of plan.stops) {
    for (const tile of stop.tiles) stopTiles.add(`${tile.x},${tile.y}`);
  }
  let tiles = 0;
  let cost = 0;
  for (const tile of plan.path) {
    if (
      !Number.isInteger(tile.x) ||
      !Number.isInteger(tile.y) ||
      tile.x < 0 ||
      tile.y < 0 ||
      tile.x >= size ||
      tile.y >= size
    ) {
      return { ok: false, error: 'Planned rival road is outside the map.' };
    }
    const key = `${tile.x},${tile.y}`;
    const index = tile.y * size + tile.x;
    if (roads[index]) continue;
    if (state.heights[index] <= 0) {
      return { ok: false, error: 'Cannot build a rival road on water.' };
    }
    if (stopTiles.has(key) || occupied.has(key)) {
      return { ok: false, error: 'Cannot build a rival road on a blocked tile.' };
    }
    roads[index] = true;
    tiles += 1;
    cost += COSTS.roadPerTile;
  }
  if (tiles > 0) state.roads = roads;
  return { ok: true, tiles, cost };
}

// --- Growth ---

// Failed planner scans are cached by company and map/economy state key so a rival that
// cannot grow now does not repeat the expensive network scan on every expansion interval.
const failedGrowthScans = new WeakMap<GameState, Map<number, string>>();

function growthScanKey(
  state: GameState,
  company: RivalCompanyState,
  plannerOptions: PlannerOptions,
  customStopIds: boolean,
): string {
  const roadCount = Array.isArray(state.roads) ? state.roads.filter(Boolean).length : 0;
  const railTiles = (state.rail as { tiles?: unknown[] } | undefined)?.tiles?.length ?? 0;
  return [
    company.cash,
    company.routes.length,
    company.vehicles.length,
    plannerOptions.budget ?? '',
    plannerOptions.maxPlans ?? '',
    plannerOptions.minProfitPerDay ?? '',
    (plannerOptions.modes ?? []).join(','),
    customStopIds ? 'ids' : 'world',
    state.mapSize,
    state.nextId,
    roadCount,
    railTiles,
    state.stations?.length ?? 0,
    state.railStations?.stations?.length ?? 0,
    state.docks?.docks?.length ?? 0,
    state.airports?.airports?.length ?? 0,
    state.depots?.length ?? 0,
    state.industries?.length ?? 0,
    state.towns?.length ?? 0,
  ].join('|');
}

/**
 * Plan new trade routes with RIV-002 and open one vehicle for each route with the same
 * route and buy actions as the player. Each route builds real world stops and rail track
 * through buildRivalInfrastructure and charges them to the rival ledger (RIV-013), unless
 * a caller passes options.stopIds; then those IDs are used with no world build.
 */
export function growRivalFleet(
  state: GameState,
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const reserve = readNumberOption(
    options.reserveCash,
    RIVAL_FLEET_RULES.defaultReserveCash,
    'reserveCash',
    0,
  );
  const maxNewRoutes = readCountOption(
    options.maxNewRoutes,
    RIVAL_FLEET_RULES.defaultMaxNewRoutes,
    'maxNewRoutes',
    0,
  );
  const maxRoutes = readCountOption(
    options.maxRoutes,
    RIVAL_FLEET_RULES.defaultMaxRoutes,
    'maxRoutes',
    0,
  );
  const maxPlans = readCountOption(
    options.maxPlans,
    Math.max(maxNewRoutes, maxRoutes - company.routes.length),
    'maxPlans',
    0,
  );
  const remainingSlots = Math.max(0, maxRoutes - company.routes.length);
  const wanted = Math.min(maxNewRoutes, remainingSlots, maxPlans);
  if (wanted === 0) return report;

  const budget = Math.max(0, Math.floor(company.cash - reserve));
  if (budget < 1) return report;

  const plannerOptions: PlannerOptions = {
    budget,
    maxPlans: wanted,
  };
  if (options.minProfitPerDay !== undefined) {
    plannerOptions.minProfitPerDay = readNumberOption(
      options.minProfitPerDay,
      RIVAL_FLEET_RULES.defaultMinProfitPerDay,
      'minProfitPerDay',
      -Infinity,
    );
  } else {
    plannerOptions.minProfitPerDay = RIVAL_FLEET_RULES.defaultMinProfitPerDay;
  }
  if (options.modes !== undefined) plannerOptions.modes = options.modes;

  const scanKey = growthScanKey(state, company, plannerOptions, Boolean(options.stopIds));
  if (failedGrowthScans.get(state)?.get(company.id) === scanKey) return report;
  const network = planRivalNetwork(state, company, plannerOptions);
  if (network.plans.length === 0) {
    let cache = failedGrowthScans.get(state);
    if (!cache) {
      cache = new Map();
      failedGrowthScans.set(state, cache);
    }
    cache.set(company.id, scanKey);
    return report;
  }
  failedGrowthScans.get(state)?.delete(company.id);
  const prefix = options.routeNamePrefix ?? company.name;

  for (const plan of network.plans) {
    if (report.routesAdded >= wanted) break;
    const wagonTypeIds =
      plan.transport === 'train' ? plan.vehicle.unitTypeIds.slice(1) : [];

    let vehicleCost = 0;
    let specError: string | null = null;
    const leadType = registry.byId.get(plan.vehicle.typeId);
    if (!leadType) {
      specError = `Unknown vehicle type: ${plan.vehicle.typeId}.`;
    } else if (leadType.transport !== plan.transport) {
      specError = `Vehicle type ${plan.vehicle.typeId} is a ${leadType.transport}, not a ${plan.transport}.`;
    } else {
      vehicleCost = leadType.purchaseCost;
      for (const wagonId of wagonTypeIds) {
        const wagon = registry.byId.get(wagonId);
        if (!wagon) {
          specError = `Unknown wagon type: ${wagonId}.`;
          break;
        }
        vehicleCost += wagon.purchaseCost;
      }
    }
    if (specError !== null) {
      report.actions.push({
        kind: 'buy_vehicle',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        cost: vehicleCost,
        error: specError,
      });
      continue;
    }
    if (!Number.isFinite(company.cash) || vehicleCost > company.cash) {
      report.actions.push({
        kind: 'buy_vehicle',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        cost: vehicleCost,
        error: `Not enough money for a ${plan.transport}.`,
      });
      continue;
    }

    // Build the real world stops and rail track and charge them to the rival ledger.
    let ids: readonly [number, number];
    let infrastructure: RivalInfrastructure | null = null;
    if (options.stopIds) {
      ids = options.stopIds(plan, report.routesAdded);
    } else {
      const built = buildRivalInfrastructure(state, company, plan);
      if (!built.ok) {
        report.actions.push({
          kind: 'add_route',
          reason: 'growth',
          ok: false,
          transport: plan.transport,
          error: built.error,
        });
        continue;
      }
      infrastructure = built.infrastructure;
      ids = [infrastructure.stops[0].id, infrastructure.stops[1].id];
    }
    const pickupTile = infrastructure ? infrastructure.stops[0].tile : plan.stops[0].tile;
    const deliveryTile = infrastructure ? infrastructure.stops[1].tile : plan.stops[1].tile;
    const orders: RivalRouteOrderInput[] = [
      {
        stopId: ids[0],
        tile: pickupTile,
        load: 'load',
        cargoId: plan.cargoId,
      },
      {
        stopId: ids[1],
        tile: deliveryTile,
        load: 'noLoad',
      },
    ];
    const name = `${prefix} ${plan.cargoId} ${plan.source.name} to ${plan.destination.name}`;
    const routeResult = addRivalRoute(company, {
      name,
      transport: plan.transport,
      orders,
    });
    if (!routeResult.ok) {
      infrastructure?.rollback();
      report.actions.push({
        kind: 'add_route',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        error: routeResult.error,
      });
      continue;
    }
    const route = routeResult.route;
    const buyResult = buyRivalVehicle(
      company,
      {
        transport: plan.transport,
        typeId: plan.vehicle.typeId,
        wagonTypeIds: plan.transport === 'train' ? wagonTypeIds : undefined,
        tile: plan.stops[0].routeTile,
        routeId: route.id,
      },
      { registry },
    );
    if (!buyResult.ok) {
      const index = company.routes.findIndex((item) => item.id === route.id);
      if (index !== -1) company.routes.splice(index, 1);
      infrastructure?.rollback();
      report.actions.push({
        kind: 'add_route',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        routeId: route.id,
        error: 'Route removed after the vehicle purchase failed.',
      });
      report.actions.push({
        kind: 'buy_vehicle',
        reason: 'growth',
        ok: false,
        transport: plan.transport,
        routeId: route.id,
        cost: buyResult.cost,
        error: buyResult.error,
      });
      continue;
    }

    report.actions.push({
      kind: 'add_route',
      reason: 'growth',
      ok: true,
      transport: plan.transport,
      routeId: route.id,
      cost: infrastructure?.cost ?? 0,
    });
    report.actions.push({
      kind: 'buy_vehicle',
      reason: 'growth',
      ok: true,
      transport: plan.transport,
      vehicleId: buyResult.vehicle.id,
      routeId: route.id,
      cost: buyResult.cost,
    });
    report.routesAdded += 1;
    report.bought += 1;
    if (infrastructure) {
      report.stopsBuilt += infrastructure.stops.length;
      report.trackTilesBuilt += infrastructure.trackTiles;
      report.infrastructureSpent += infrastructure.cost;
    }
  }

  return report;
}

// --- Wear and replacement ---

/** Return the wear reason that triggers replacement, or null when the vehicle is fit. */
export function rivalVehicleWearReason(
  vehicle: VehicleState,
  options: RivalFleetOptions = {},
): 'condition' | 'age' | null {
  const replaceCondition = readNumberOption(
    options.replaceCondition,
    RIVAL_FLEET_RULES.defaultReplaceCondition,
    'replaceCondition',
    0,
    1,
  );
  const replaceAgeDays = readNumberOption(
    options.replaceAgeDays,
    RIVAL_FLEET_RULES.defaultReplaceAgeDays,
    'replaceAgeDays',
    0,
  );
  const replaceAgeTicks = replaceAgeDays * SETTINGS.ticksPerDay;
  let weakest = Infinity;
  let oldest = 0;
  for (const unit of vehicle.units) {
    if (unit.condition < weakest) weakest = unit.condition;
    if (unit.ageTicks > oldest) oldest = unit.ageTicks;
  }
  if (weakest <= replaceCondition) return 'condition';
  if (replaceAgeTicks > 0 && oldest >= replaceAgeTicks) return 'age';
  return null;
}

/**
 * Replace one rival vehicle with a new vehicle of the same transport, type, wagons, name,
 * tile and route. Uses the RIV-001 buy and sell actions only. When cash covers the new
 * vehicle, it buys first and sells second. Otherwise it sells first and buys with the
 * resale credit. Failed replacements restore the original state as far as the actions allow.
 */
export function replaceRivalVehicle(
  company: RivalCompanyState,
  vehicleId: number,
  options: RivalFleetOptions = {},
): RivalReplaceVehicleResult {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  if (!Number.isInteger(vehicleId) || vehicleId < 1) {
    return { ok: false, error: 'Vehicle ID must be a positive integer.' };
  }
  const vehicle = company.vehicles.find((item) => item.id === vehicleId);
  if (!vehicle) return { ok: false, error: `Unknown vehicle: ${vehicleId}.` };

  let cost = 0;
  for (const unit of vehicle.units) {
    const type = registry.byId.get(unit.typeId);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${unit.typeId}.` };
    cost += type.purchaseCost;
  }
  const quote = quoteVehicleResale(vehicle, registry);
  if (!quote.ok) return { ok: false, error: quote.error };
  const resale = quote.resale;

  const wagonTypeIds =
    vehicle.transport === 'train' ? vehicle.units.slice(1).map((unit) => unit.typeId) : undefined;
  const buyRequest = {
    transport: vehicle.transport,
    typeId: vehicle.typeId,
    wagonTypeIds,
    name: vehicle.name,
    tile: { x: vehicle.tile.x, y: vehicle.tile.y },
    routeId: vehicle.routeId,
  };
  const note = `Replaced ${vehicle.name}`;

  if (Number.isFinite(company.cash) && company.cash >= cost) {
    const bought = buyRivalVehicle(company, buyRequest, { registry });
    if (!bought.ok) return { ok: false, error: bought.error };
    const sold = sellRivalVehicle(company, { vehicleId, note }, { registry });
    if (!sold.ok) {
      sellRivalVehicle(
        company,
        { vehicleId: bought.vehicle.id, note: 'Replacement rollback' },
        { registry },
      );
      return { ok: false, error: sold.error };
    }
    return {
      ok: true,
      oldVehicle: sold.vehicle,
      newVehicle: bought.vehicle,
      cost: bought.cost,
      resale: sold.resale,
    };
  }

  if (!Number.isFinite(company.cash) || company.cash + resale < cost) {
    return { ok: false, error: `Not enough cash to replace ${vehicle.name}.` };
  }
  const sold = sellRivalVehicle(company, { vehicleId, note }, { registry });
  if (!sold.ok) return { ok: false, error: sold.error };
  const bought = buyRivalVehicle(company, buyRequest, { registry });
  if (!bought.ok) {
    const oldWagons =
      sold.vehicle.transport === 'train'
        ? sold.vehicle.units.slice(1).map((unit) => unit.typeId)
        : undefined;
    buyRivalVehicle(
      company,
      {
        transport: sold.vehicle.transport,
        typeId: sold.vehicle.typeId,
        wagonTypeIds: oldWagons,
        name: sold.vehicle.name,
        tile: { x: sold.vehicle.tile.x, y: sold.vehicle.tile.y },
        routeId: sold.vehicle.routeId,
      },
      { registry },
    );
    return { ok: false, error: bought.error };
  }
  return {
    ok: true,
    oldVehicle: sold.vehicle,
    newVehicle: bought.vehicle,
    cost: bought.cost,
    resale: sold.resale,
  };
}

/** Replace every rival vehicle that reaches the condition or age limit. */
export function replaceWornRivalVehicles(
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const vehicleIds = company.vehicles.map((vehicle) => vehicle.id);
  for (const vehicleId of vehicleIds) {
    const vehicle = company.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) continue;
    const reason = rivalVehicleWearReason(vehicle, options);
    if (reason === null) continue;
    const result = replaceRivalVehicle(company, vehicleId, options);
    if (result.ok) {
      report.actions.push({
        kind: 'replace_vehicle',
        reason,
        ok: true,
        transport: vehicle.transport,
        vehicleId,
        replacementVehicleId: result.newVehicle.id,
        routeId: result.newVehicle.routeId,
        cost: result.cost,
        resale: result.resale,
      });
      report.replaced += 1;
    } else {
      report.actions.push({
        kind: 'replace_vehicle',
        reason,
        ok: false,
        transport: vehicle.transport,
        vehicleId,
        routeId: vehicle.routeId,
        error: result.error,
      });
    }
  }
  return report;
}

// --- Loss response ---

/** Delivery income minus running costs for one vehicle, rounded to whole cents. */
export function rivalVehicleProfit(vehicle: VehicleState): number {
  return Math.round((vehicle.incomeTotal - vehicle.runningCostTotal) * 100) / 100;
}

/** True when a vehicle has running costs and its profit is below the loss tolerance. */
export function isRivalVehicleLosing(
  vehicle: VehicleState,
  options: RivalFleetOptions = {},
): boolean {
  const tolerance = readNumberOption(
    options.lossTolerance,
    RIVAL_FLEET_RULES.defaultLossTolerance,
    'lossTolerance',
    0,
  );
  if (!(vehicle.runningCostTotal > 0)) return false;
  return rivalVehicleProfit(vehicle) < -tolerance;
}

/** Sell every rival vehicle that lost money through the RIV-001 sell action. */
export function respondToRivalLosses(
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const vehicleIds = company.vehicles.map((vehicle) => vehicle.id);
  for (const vehicleId of vehicleIds) {
    const vehicle = company.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle || !isRivalVehicleLosing(vehicle, options)) continue;
    const result = sellRivalVehicle(
      company,
      { vehicleId, note: `Sold ${vehicle.name}: route loss` },
      { registry },
    );
    if (result.ok) {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'loss',
        ok: true,
        transport: vehicle.transport,
        vehicleId,
        routeId: vehicle.routeId,
        resale: result.resale,
      });
      report.sold += 1;
    } else {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'loss',
        ok: false,
        transport: vehicle.transport,
        vehicleId,
        routeId: vehicle.routeId,
        error: result.error,
      });
    }
  }
  return report;
}

// --- Stuck response ---

/** Return why a vehicle is stuck, or null when it can work or is simply idle. */
export function rivalVehicleStuckReason(
  company: RivalCompanyState,
  vehicle: VehicleState,
  stuckVehicleIds?: readonly number[],
): string | null {
  if (stuckVehicleIds && stuckVehicleIds.includes(vehicle.id)) {
    return 'Reported as stuck.';
  }
  if (typeof vehicle.alert === 'string' && vehicle.alert.length > 0) {
    return vehicle.alert;
  }
  if (vehicle.routeId === null) {
    return vehicle.status === 'waitingForRoute' ? 'Waiting for a route.' : null;
  }
  const route = company.routes.find((item) => item.id === vehicle.routeId);
  if (!route) return `Route ${vehicle.routeId} is missing.`;
  if (route.transport !== vehicle.transport) {
    return `Route ${route.id} is a ${route.transport} route, not a ${vehicle.transport} route.`;
  }
  if (route.orders.length === 0) return `Route ${route.id} has no orders.`;
  if (vehicle.status === 'waitingForRoute') return 'Vehicle is waiting for a route leg.';
  return null;
}

/**
 * Recover stuck rival vehicles. A stuck vehicle first moves to another route of the same
 * transport with a free slot, then is replaced on its own route, and finally is sold when
 * it has no usable route or replacement cannot be paid for.
 */
export function recoverStuckRivalVehicles(
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const maxPerRoute = readCountOption(
    options.maxVehiclesPerRoute,
    RIVAL_FLEET_RULES.defaultMaxVehiclesPerRoute,
    'maxVehiclesPerRoute',
    1,
  );
  const vehicleIds = company.vehicles.map((vehicle) => vehicle.id);
  for (const vehicleId of vehicleIds) {
    const vehicle = company.vehicles.find((item) => item.id === vehicleId);
    if (!vehicle) continue;
    const stuckReason = rivalVehicleStuckReason(
      company,
      vehicle,
      options.stuckVehicleIds,
    );
    if (stuckReason === null) continue;

    const candidates = company.routes
      .filter(
        (route) =>
          route.transport === vehicle.transport &&
          route.id !== vehicle.routeId &&
          route.orders.length > 0,
      )
      .map((route) => ({
        route,
        load: company.vehicles.filter(
          (item) => item.routeId === route.id && item.id !== vehicle.id,
        ).length,
      }))
      .filter((item) => item.load < maxPerRoute)
      .sort((a, b) => a.load - b.load || a.route.id - b.route.id);
    if (candidates.length > 0) {
      const target = candidates[0].route;
      const assigned = assignRivalVehicle(company, vehicle.id, target.id);
      if (assigned.ok) {
        report.actions.push({
          kind: 'recover_vehicle',
          reason: `Reassigned: ${stuckReason}`,
          ok: true,
          transport: vehicle.transport,
          vehicleId: vehicle.id,
          routeId: target.id,
        });
        report.assigned += 1;
        report.recovered += 1;
        continue;
      }
    }

    const route =
      vehicle.routeId === null
        ? null
        : (company.routes.find((item) => item.id === vehicle.routeId) ?? null);
    const routeUsable =
      route !== null && route.transport === vehicle.transport && route.orders.length > 0;
    if (routeUsable) {
      const replaced = replaceRivalVehicle(company, vehicle.id, options);
      if (replaced.ok) {
        report.actions.push({
          kind: 'recover_vehicle',
          reason: `Replaced: ${stuckReason}`,
          ok: true,
          transport: vehicle.transport,
          vehicleId: vehicle.id,
          replacementVehicleId: replaced.newVehicle.id,
          routeId: route.id,
          cost: replaced.cost,
          resale: replaced.resale,
        });
        report.replaced += 1;
        report.recovered += 1;
        continue;
      }
    }

    const sold = sellRivalVehicle(
      company,
      { vehicleId: vehicle.id, note: `Sold ${vehicle.name}: stuck` },
      { registry },
    );
    if (sold.ok) {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'recovery',
        ok: true,
        transport: vehicle.transport,
        vehicleId: vehicle.id,
        routeId: vehicle.routeId,
        resale: sold.resale,
      });
      report.sold += 1;
      report.recovered += 1;
    } else {
      report.actions.push({
        kind: 'sell_vehicle',
        reason: 'recovery',
        ok: false,
        transport: vehicle.transport,
        vehicleId: vehicle.id,
        routeId: vehicle.routeId,
        error: sold.error,
      });
    }
  }
  return report;
}

// --- Full turn ---

/**
 * Run one AI fleet turn: recover stuck vehicles, replace worn vehicles, sell losing
 * vehicles and grow with new profitable routes.
 */
export function manageRivalFleet(
  state: GameState,
  company: RivalCompanyState,
  options: RivalFleetOptions = {},
): RivalFleetReport {
  const report = emptyReport();
  mergeReport(report, recoverStuckRivalVehicles(company, options));
  mergeReport(report, replaceWornRivalVehicles(company, options));
  mergeReport(report, respondToRivalLosses(company, options));
  mergeReport(report, growRivalFleet(state, company, options));
  return report;
}
