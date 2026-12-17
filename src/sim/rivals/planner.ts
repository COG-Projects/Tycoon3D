// AI network planner for rival companies (RIV-002). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// The planner looks at every compatible cargo lane between industries and towns:
// - A source industry supplies the cargo through its recipes (outputs and byproducts).
// - A destination industry consumes the cargo through its recipes (inputs), or a town
//   accepts it when the cargo has a town demand category.
// For each lane it compares truck, train, boat and plane routes where the mode is enabled:
// - Stopping points must have a valid CRG-007 catchment that serves the source or destination,
//   and their footprints must meet the FLT-015 placement rules: truck stops on free land next
//   to a road, rail stations as a buildable 1x3 platform beside a track tile, docks as shore
//   footprints touching water with access to draft-depth water, and airports as buildable flat
//   footprints with a height step of at most 1.
// - Truck routes use the existing road graph and the vehicle hill rating with findRoadPath.
// - Rail routes lay track over land within the locomotive hill rating (FLT-015), validate the
//   outbound and return paths, and charge each distinct track tile of the full round trip.
// - Boat routes use water depth by ship draft and docks of the matching tier (FLT-015).
// - Plane routes fly direct between airports of the matching class and respect range (FLT-015).
// A route is only proposed when its estimated daily profit reaches the minimum. Routes are
// picked greedily by estimated daily profit within the company budget and plan limit.
// Payment estimates use the shared CRG-010 payment engine with fresh cargo. Full-trip loads
// are capped by vehicle capacity, source output storage, destination acceptance and the stop
// cargo cap so huge vehicles cannot quote loads the industry and stops cannot supply.
//
// Provisional air and boat types below mirror the FLT-015 fleet design numbers until the
// VEH-014 to VEH-016 rosters land; rail types come from the shared fleet registry.

import { getCargo } from '../../data/cargo/catalog';
import { COSTS } from '../../data/costs';
import { getIndustry, getRecipe } from '../../data/industries/catalog';
import { getOrientation, type Orientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import type {
  BoatVehicleType,
  CargoClass,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  TransportKind,
  VehicleType,
} from '../../data/vehicles/types';
import { VEHICLE_TRANSPORTS } from '../../data/vehicles/types';
import {
  CATCHMENT_RULES,
  catchmentRadius,
  computeCatchment,
  stopServesIndustry,
  stopServesTown,
  type StopCatchment,
} from '../cargo/catchment';
import { CONSUMER_STOCK_CAP } from '../cargo/consumerDemand';
import { calculatePayment } from '../cargo/payments';
import { FLEET_VEHICLE_REGISTRY } from '../fleet/actions';
import { getClimbGrade } from '../fleet/stats';
import type { Stop, StopKind } from '../fleet/types';
import { createRoadGraph, type RoadGraph } from '../roads/graph';
import { findRoadPath } from '../roads/pathfinding';
import type { GameState, IndustryState, TileCoord, TownState } from '../types';
import { checkRoadBuild, checkStructureBuild } from '../world/slopes';
import type { RivalCompanyState } from './company';

// Planner rules and infrastructure prices. Rail, dock and airport prices match the FLT-015
// fleet design (section 3.4); truck stops use the shared build cost.
export const PLANNER_RULES = Object.freeze({
  defaultMaxPlans: 3,
  defaultMinProfitPerDay: 1,
  maxStopCandidates: 3,
  railTrackCostPerTile: 450,
  railStationCost: 1_800,
  dockCosts: Object.freeze([3_000, 14_000, 40_000] as const),
  dockFootprintSizes: Object.freeze([1, 2, 3] as const),
  dockBays: Object.freeze([1, 2, 4] as const),
  airportCosts: Object.freeze([6_000, 18_000, 45_000] as const),
  airportFootprintSizes: Object.freeze([3, 5, 7] as const),
  airportBays: Object.freeze([1, 2, 4] as const),
  trainDwellBaseTicks: 20,
  trainDwellTicksPerWagon: 5,
  boatDwellTicks: 30,
  planeDwellTicks: 30,
  planeTakeoffTicks: 10,
  planeLandingTicks: 10,
  townDemandPerDay: Object.freeze({ village: 1, town: 2, city: 4 } as const),
  // Lowest to highest preference for ties between modes.
  modeOrder: Object.freeze(['truck', 'train', 'plane', 'boat'] as const),
});

const MAX_HILL_POWER = 99;
const DEFAULT_MODES = PLANNER_RULES.modeOrder;

function makeUnlock() {
  return { starter: true, year: null, milestones: [], contract: null };
}

// Representative air and boat types for planning until the full rosters are wired in.
const DEFAULT_PLANE_TYPES: readonly PlaneVehicleType[] = [
  {
    id: 'sky_hopper',
    name: 'Sky Hopper',
    description: 'A small feeder aircraft for short air cargo runs.',
    transport: 'plane',
    vehicleClass: 'feeder',
    era: 1,
    introYear: 2000,
    purchaseCost: 12_000,
    runningCostPerDay: 7,
    speedTilesPerSec: 3.5,
    capacity: 12,
    range: 32,
    minAirport: 'airstrip',
    reliability: 0.9,
    cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
    primaryColor: 0xf2f5f7,
    secondaryColor: 0x2f6fb0,
    unlock: makeUnlock(),
  },
  {
    id: 'cargo_twin',
    name: 'Cargo Twin',
    description: 'A twin-engine regional freighter.',
    transport: 'plane',
    vehicleClass: 'regional',
    era: 2,
    introYear: 2000,
    purchaseCost: 26_000,
    runningCostPerDay: 13,
    speedTilesPerSec: 4.2,
    capacity: 26,
    range: 64,
    minAirport: 'regional',
    reliability: 0.9,
    cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
    primaryColor: 0xe8eef2,
    secondaryColor: 0x1f5a94,
    unlock: makeUnlock(),
  },
  {
    id: 'freight_jet',
    name: 'Freight Jet',
    description: 'A fast jet freighter for long-haul cargo.',
    transport: 'plane',
    vehicleClass: 'jet',
    era: 3,
    introYear: 2000,
    purchaseCost: 52_000,
    runningCostPerDay: 24,
    speedTilesPerSec: 6,
    capacity: 48,
    range: 120,
    minAirport: 'international',
    reliability: 0.9,
    cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
    primaryColor: 0xdfe7ee,
    secondaryColor: 0xc0392b,
    unlock: makeUnlock(),
  },
  {
    id: 'sky_cruiser',
    name: 'Sky Cruiser',
    description: 'A wide-body freighter for the longest routes.',
    transport: 'plane',
    vehicleClass: 'wide_body',
    era: 4,
    introYear: 2000,
    purchaseCost: 95_000,
    runningCostPerDay: 42,
    speedTilesPerSec: 6.2,
    capacity: 90,
    range: 240,
    minAirport: 'international',
    reliability: 0.9,
    cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
    primaryColor: 0xd8e2ea,
    secondaryColor: 0x2c3e50,
    unlock: makeUnlock(),
  },
];

const DEFAULT_BOAT_TYPES: readonly BoatVehicleType[] = [
  {
    id: 'river_barge',
    name: 'River Barge',
    description: 'A shallow-draft barge for bulk and general cargo.',
    transport: 'boat',
    vehicleClass: 'barge',
    era: 1,
    introYear: 2000,
    purchaseCost: 9_000,
    runningCostPerDay: 4.5,
    speedTilesPerSec: 1.8,
    capacity: 30,
    draft: 0,
    reliability: 0.9,
    cargoClasses: ['bulk', 'general'],
    primaryColor: 0x8b5a2b,
    secondaryColor: 0x4a6f8a,
    unlock: makeUnlock(),
  },
  {
    id: 'coastal_coaster',
    name: 'Coastal Coaster',
    description: 'A coastal freighter for mixed cargo.',
    transport: 'boat',
    vehicleClass: 'coaster',
    era: 2,
    introYear: 2000,
    purchaseCost: 22_000,
    runningCostPerDay: 9,
    speedTilesPerSec: 2.4,
    capacity: 56,
    draft: 1,
    reliability: 0.9,
    cargoClasses: ['general', 'bulk', 'heavy'],
    primaryColor: 0x7f8c8d,
    secondaryColor: 0x2980b9,
    unlock: makeUnlock(),
  },
  {
    id: 'harbour_tanker',
    name: 'Harbour Tanker',
    description: 'A tanker for liquid cargo.',
    transport: 'boat',
    vehicleClass: 'tanker',
    era: 2,
    introYear: 2000,
    purchaseCost: 30_000,
    runningCostPerDay: 12,
    speedTilesPerSec: 2.2,
    capacity: 60,
    draft: 1,
    reliability: 0.9,
    cargoClasses: ['liquid'],
    primaryColor: 0x95a5a6,
    secondaryColor: 0xe67e22,
    unlock: makeUnlock(),
  },
  {
    id: 'container_coaster',
    name: 'Container Coaster',
    description: 'A deep-draft container ship.',
    transport: 'boat',
    vehicleClass: 'container',
    era: 3,
    introYear: 2000,
    purchaseCost: 48_000,
    runningCostPerDay: 20,
    speedTilesPerSec: 2.6,
    capacity: 110,
    draft: 2,
    reliability: 0.9,
    cargoClasses: ['general', 'heavy', 'chilled'],
    primaryColor: 0x566573,
    secondaryColor: 0xf39c12,
    unlock: makeUnlock(),
  },
];

export interface PlannerOptions {
  // Cash available for the plans. Default: the rival company cash, else state.money.
  budget?: number;
  // Cash kept in reserve and not spent on plans. Default 0.
  reserveCash?: number;
  // Most routes to propose. Default PLANNER_RULES.defaultMaxPlans.
  maxPlans?: number;
  // Lowest estimated daily profit in whole dollars for a route. Default 1.
  minProfitPerDay?: number;
  // Transport kinds to consider. Default all four.
  modes?: readonly TransportKind[];
}

export interface RouteEndpoint {
  kind: 'industry' | 'town';
  id: number;
  name: string;
  typeId: string | null;
  tile: TileCoord;
}

export interface PlannedVehicle {
  transport: TransportKind;
  // Lead type ID: truck type, locomotive, plane or boat.
  typeId: string;
  name: string;
  // Every unit type in the vehicle: one unit, or locomotive and wagons for a train.
  unitTypeIds: string[];
  purchaseCost: number;
  runningCostPerDay: number;
  capacity: number;
  speedTilesPerSec: number;
  hillPower: number | null;
  cargoClasses: CargoClass[];
  draft: number | null;
  range: number | null;
  minStopTier: number | null;
}

export interface PlannedStop {
  role: 'pickup' | 'delivery';
  kind: StopKind;
  name: string;
  tile: TileCoord;
  orientation: Orientation;
  tiles: TileCoord[];
  bays: number;
  industryId: number | null;
  // Tile where the route path starts or ends: the truck entry road, rail track tile next
  // to the station platform, dock water access tile, or airport footprint center.
  routeTile: TileCoord;
  buildCost: number;
  catchmentRadius: number;
  roadConnected: boolean;
  servesTarget: boolean;
}

export interface PlannedRoute {
  key: string;
  laneKey: string;
  transport: TransportKind;
  cargoId: string;
  source: RouteEndpoint;
  destination: RouteEndpoint;
  stops: [PlannedStop, PlannedStop];
  vehicle: PlannedVehicle;
  // Outbound road tiles for trucks, full round-trip track walk for trains (pickup track
  // tile -> delivery track tile -> pickup track tile), water tiles for boats, or the two
  // airport tiles for planes.
  path: TileCoord[];
  // One-way cargo distance used for payment.
  distanceTiles: number;
  // Outbound plus return travel distance used for the route cycle.
  roundTripDistanceTiles: number;
  // Whole cargo units loaded on a full trip, capped by source storage and stop cargo caps.
  loadPerTrip: number;
  // Distinct rail track tiles built for the outbound and return paths. Zero for non-rail.
  trackTiles: number;
  // Infrastructure cost: stops plus rail track. Excludes the vehicle.
  buildCost: number;
  vehicleCost: number;
  totalCost: number;
  availableUnitsPerDay: number;
  // Expected units moved per day at steady state (average, not a stock amount).
  unitsPerDay: number;
  estimatedRevenuePerDay: number;
  estimatedRunningCostPerDay: number;
  estimatedProfitPerDay: number;
  paybackDays: number | null;
}

export type PlannerSkipReason =
  | 'no_path'
  | 'grade'
  | 'catchment'
  | 'placement'
  | 'range'
  | 'unprofitable'
  | 'unsupported_cargo'
  | 'budget'
  | 'max_plans';

export interface SkippedLane {
  cargoId: string;
  source: RouteEndpoint;
  destination: RouteEndpoint;
  availableUnitsPerDay: number;
  reason: PlannerSkipReason;
  detail: string;
}

export interface NetworkPlanResult {
  budget: number;
  spent: number;
  remainingBudget: number;
  plans: PlannedRoute[];
  skipped: SkippedLane[];
  evaluatedLanes: number;
}

type TargetKind = 'industry' | 'town';

interface Target {
  key: string;
  kind: TargetKind;
  id: number;
  name: string;
  typeId: string | null;
  tiles: TileCoord[];
  industry: IndustryState | null;
  town: TownState | null;
  endpoint: RouteEndpoint;
}

interface Lane {
  key: string;
  cargoId: string;
  cargoClass: CargoClass;
  source: Target;
  destination: Target;
  availableUnitsPerDay: number;
  // Whole units the source output storage can hold for this cargo.
  sourceOutputCap: number;
  // Whole units the destination can accept in one delivery batch.
  destinationCap: number;
}

interface StopSite {
  stop: Stop;
  routeTile: TileCoord;
  roadConnected: boolean;
  tier: number;
}

interface StopLookup {
  sites: StopSite[];
  failure: { reason: PlannerSkipReason; detail: string } | null;
}

interface VehicleOption {
  leadId: string;
  name: string;
  transport: TransportKind;
  unitTypes: VehicleType[];
  unitTypeIds: string[];
  purchaseCost: number;
  runningCostPerDay: number;
  capacity: number;
  speedTilesPerSec: number;
  hillPower: number | null;
  cargoClasses: readonly CargoClass[];
  draft: number;
  range: number | null;
  minStopTier: number | null;
  wagonCount: number;
}

interface PathResult {
  path: TileCoord[] | null;
  reason: 'no_path' | 'grade' | null;
}

interface ModeEvaluation {
  routes: PlannedRoute[];
  reasons: Map<PlannerSkipReason, string>;
}

interface LaneEvaluation {
  lane: Lane;
  candidates: PlannedRoute[];
  reasons: Map<PlannerSkipReason, string>;
}

interface PlannerContext {
  state: GameState;
  mapSize: number;
  heights: readonly number[];
  roads: readonly boolean[];
  graph: RoadGraph;
  occupied: Uint8Array;
  waterDepth: Int8Array | null;
  budget: number;
  minProfitPerDay: number;
  maxPlans: number;
  modes: readonly TransportKind[];
  world: { mapSize: number; roads: readonly boolean[] };
  truckStopCache: Map<string, StopLookup>;
  railStationCache: Map<string, StopLookup>;
  dockCache: Map<string, StopLookup>;
  airportCache: Map<string, StopLookup>;
  roadPathCache: Map<string, PathResult>;
  landPathCache: Map<string, PathResult>;
  waterPathCache: Map<string, PathResult>;
}

const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

function isWholeNumber(value: number): boolean {
  return Number.isInteger(value);
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function compareTiles(a: TileCoord, b: TileCoord): number {
  return a.y - b.y || a.x - b.x;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function minManhattanToTiles(x: number, y: number, tiles: readonly TileCoord[]): number {
  let best = Infinity;
  for (const tile of tiles) {
    const distance = Math.abs(tile.x - x) + Math.abs(tile.y - y);
    if (distance < best) best = distance;
  }
  return best;
}

function readIndustryDef(typeId: string) {
  try {
    return getIndustry(typeId);
  } catch {
    return null;
  }
}

function readRecipe(id: string) {
  try {
    return getRecipe(id);
  } catch {
    return null;
  }
}

function readCargo(id: string) {
  try {
    return getCargo(id);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Context and validation

function buildOccupied(state: GameState, mapSize: number): Uint8Array {
  const occupied = new Uint8Array(mapSize * mapSize);
  const mark = (tile: TileCoord | undefined | null): void => {
    if (!tile) return;
    if (
      !isWholeNumber(tile.x) ||
      !isWholeNumber(tile.y) ||
      tile.x < 0 ||
      tile.y < 0 ||
      tile.x >= mapSize ||
      tile.y >= mapSize
    ) {
      return;
    }
    occupied[tile.y * mapSize + tile.x] = 1;
  };
  for (const industry of state.industries ?? []) {
    for (const tile of industry.tiles ?? []) mark(tile);
  }
  for (const town of state.towns ?? []) {
    for (const building of town.buildings ?? []) mark(building.tile);
  }
  for (const depot of state.depots ?? []) mark(depot.tile);
  for (const station of state.stations ?? []) mark(station.tile);
  return occupied;
}

function createPlannerContext(
  state: GameState,
  company: RivalCompanyState | null | undefined,
  options: PlannerOptions,
): PlannerContext {
  if (!state || typeof state !== 'object') throw new Error('Planner state is missing.');
  const mapSize = state.mapSize;
  if (!isWholeNumber(mapSize) || mapSize < 1) {
    throw new Error('Planner map size must be a positive whole number.');
  }
  const tileCount = mapSize * mapSize;
  if (!Array.isArray(state.heights) || state.heights.length !== tileCount) {
    throw new Error('Planner heights must cover every map tile.');
  }
  if (!Array.isArray(state.roads) || state.roads.length !== tileCount) {
    throw new Error('Planner roads must cover every map tile.');
  }
  for (const height of state.heights) {
    if (typeof height !== 'number' || !Number.isFinite(height)) {
      throw new Error('Planner heights must be finite numbers.');
    }
  }

  const rawBudget = options.budget ?? company?.cash ?? state.money ?? 0;
  if (typeof rawBudget !== 'number' || !Number.isFinite(rawBudget)) {
    throw new Error('Planner budget must be a finite number.');
  }
  const reserveRaw = options.reserveCash ?? 0;
  if (typeof reserveRaw !== 'number' || !Number.isFinite(reserveRaw)) {
    throw new Error('Planner reserve cash must be a finite number.');
  }
  const budget = Math.max(0, Math.floor(rawBudget) - Math.max(0, Math.floor(reserveRaw)));

  const plansRaw = options.maxPlans ?? PLANNER_RULES.defaultMaxPlans;
  if (typeof plansRaw !== 'number' || !Number.isFinite(plansRaw)) {
    throw new Error('Planner maxPlans must be a finite number.');
  }
  const maxPlans = Math.max(0, Math.floor(plansRaw));

  const profitRaw = options.minProfitPerDay ?? PLANNER_RULES.defaultMinProfitPerDay;
  if (typeof profitRaw !== 'number' || !Number.isFinite(profitRaw)) {
    throw new Error('Planner minProfitPerDay must be a finite number.');
  }
  const minProfitPerDay = profitRaw;

  const requestedModes = options.modes ?? DEFAULT_MODES;
  if (!Array.isArray(requestedModes)) {
    throw new Error('Planner modes must be a list.');
  }
  const enabled = new Set<TransportKind>();
  for (const rawMode of requestedModes) {
    if (typeof rawMode !== 'string' || !(VEHICLE_TRANSPORTS as readonly string[]).includes(rawMode)) {
      throw new Error(`Unknown planner transport mode: ${String(rawMode)}.`);
    }
    enabled.add(rawMode as TransportKind);
  }
  const modes = DEFAULT_MODES.filter((mode) => enabled.has(mode));

  const graph = createRoadGraph(
    {
      state: { mapSize, heights: state.heights, roads: state.roads },
      graphVersion: 0,
    },
    {},
  );

  return {
    state,
    mapSize,
    heights: state.heights,
    roads: state.roads,
    graph,
    occupied: buildOccupied(state, mapSize),
    waterDepth: null,
    budget,
    minProfitPerDay,
    maxPlans,
    modes,
    world: { mapSize, roads: state.roads },
    truckStopCache: new Map(),
    railStationCache: new Map(),
    dockCache: new Map(),
    airportCache: new Map(),
    roadPathCache: new Map(),
    landPathCache: new Map(),
    waterPathCache: new Map(),
  };
}

function inBounds(ctx: PlannerContext, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < ctx.mapSize && y < ctx.mapSize;
}

function isLand(ctx: PlannerContext, x: number, y: number): boolean {
  if (!inBounds(ctx, x, y)) return false;
  return ctx.heights[y * ctx.mapSize + x] > 0;
}

function isFreeLand(ctx: PlannerContext, x: number, y: number, allowRoad = false): boolean {
  if (!isLand(ctx, x, y)) return false;
  const index = y * ctx.mapSize + x;
  if (ctx.occupied[index]) return false;
  if (!allowRoad && ctx.roads[index]) return false;
  return true;
}

function waterDepths(ctx: PlannerContext): Int8Array {
  if (ctx.waterDepth) return ctx.waterDepth;
  const size = ctx.mapSize;
  const tileCount = size * size;
  const distance = new Int32Array(tileCount);
  distance.fill(-1);
  const queue: number[] = [];
  for (let i = 0; i < tileCount; i++) {
    if (ctx.heights[i] > 0) {
      distance[i] = 0;
      queue.push(i);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head];
    const x = index % size;
    const y = Math.floor(index / size);
    for (const [dx, dy] of NEIGHBOR_OFFSETS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (distance[next] !== -1) continue;
      distance[next] = distance[index] + 1;
      queue.push(next);
    }
  }
  const depths = new Int8Array(tileCount);
  for (let i = 0; i < tileCount; i++) {
    if (ctx.heights[i] > 0) continue;
    const d = distance[i];
    if (d === 1) depths[i] = 0;
    else if (d === 2) depths[i] = 1;
    else depths[i] = 2;
  }
  ctx.waterDepth = depths;
  return depths;
}

// ---------------------------------------------------------------------------
// Targets, lanes and flows

function collectTargets(ctx: PlannerContext): {
  industries: Target[];
  towns: Target[];
  byKey: Map<string, Target>;
} {
  const industries: Target[] = [];
  const towns: Target[] = [];
  const byKey = new Map<string, Target>();

  for (const industry of [...(ctx.state.industries ?? [])].sort((a, b) => a.id - b.id)) {
    const def = readIndustryDef(industry.typeId);
    if (!def) continue;
    const tiles = (industry.tiles ?? []).map(copyTile);
    if (tiles.length === 0) continue;
    const target: Target = {
      key: `industry:${industry.id}`,
      kind: 'industry',
      id: industry.id,
      name: def.name,
      typeId: industry.typeId,
      tiles,
      industry,
      town: null,
      endpoint: {
        kind: 'industry',
        id: industry.id,
        name: def.name,
        typeId: industry.typeId,
        tile: copyTile(industry.tile),
      },
    };
    industries.push(target);
    byKey.set(target.key, target);
  }

  for (const town of [...(ctx.state.towns ?? [])].sort((a, b) => a.id - b.id)) {
    const tiles = (town.buildings ?? []).map((building) => copyTile(building.tile));
    if (tiles.length === 0) continue;
    const target: Target = {
      key: `town:${town.id}`,
      kind: 'town',
      id: town.id,
      name: town.name || `Town ${town.id}`,
      typeId: null,
      tiles,
      industry: null,
      town,
      endpoint: {
        kind: 'town',
        id: town.id,
        name: town.name || `Town ${town.id}`,
        typeId: null,
        tile: copyTile(town.tile),
      },
    };
    towns.push(target);
    byKey.set(target.key, target);
  }
  return { industries, towns, byKey };
}

interface IndustryFlows {
  supply: Map<string, number>;
  demand: Map<string, number>;
}

function industryFlows(industry: IndustryState): IndustryFlows {
  const supply = new Map<string, number>();
  const demand = new Map<string, number>();
  const def = readIndustryDef(industry.typeId);
  if (!def) return { supply, demand };
  for (const recipeId of def.recipeIds) {
    const recipe = readRecipe(recipeId);
    if (!recipe) continue;
    const batches = recipe.batchesPerDay;
    if (!(batches > 0)) continue;
    for (const output of [...recipe.outputs, ...recipe.byproducts]) {
      supply.set(output.cargoId, (supply.get(output.cargoId) ?? 0) + output.amount * batches);
    }
    for (const input of recipe.inputs) {
      demand.set(input.cargoId, (demand.get(input.cargoId) ?? 0) + input.amount * batches);
    }
  }
  return { supply, demand };
}

function industryOutputCap(target: Target): number {
  if (!target.industry) return 0;
  const def = readIndustryDef(target.industry.typeId);
  if (!def) return 0;
  return Math.max(0, Math.floor(def.storage.outputCap));
}

function destinationAcceptanceCap(target: Target): number {
  if (!target.industry) return Math.max(0, Math.floor(SETTINGS.stopCargoCap));
  const def = readIndustryDef(target.industry.typeId);
  if (!def) return 0;
  if (def.kind === 'consumer') return CONSUMER_STOCK_CAP;
  return Math.max(0, Math.floor(def.storage.inputCap));
}

function buildLanes(ctx: PlannerContext): Lane[] {
  const { industries, towns, byKey } = collectTargets(ctx);
  const flows = new Map<number, IndustryFlows>();
  for (const target of industries) {
    if (target.industry) flows.set(target.id, industryFlows(target.industry));
  }
  const lanes: Lane[] = [];

  for (const source of industries) {
    const sourceFlow = flows.get(source.id);
    if (!sourceFlow) continue;
    const cargoIds = [...sourceFlow.supply.keys()].sort();
    for (const cargoId of cargoIds) {
      const supplyRate = sourceFlow.supply.get(cargoId) ?? 0;
      if (!(supplyRate > 0)) continue;
      const cargo = readCargo(cargoId);
      if (!cargo) continue;
      const sourceOutputCap = industryOutputCap(source);
      if (sourceOutputCap < 1) continue;

      for (const destination of industries) {
        if (destination.id === source.id) continue;
        const demandRate = flows.get(destination.id)?.demand.get(cargoId) ?? 0;
        if (!(demandRate > 0)) continue;
        const destinationCap = destinationAcceptanceCap(destination);
        if (destinationCap < 1) continue;
        const available = Math.min(supplyRate, demandRate);
        if (!(available > 0)) continue;
        const key = `${cargoId}:${source.key}->${destination.key}`;
        lanes.push({
          key,
          cargoId,
          cargoClass: cargo.cargoClass,
          source,
          destination: byKey.get(destination.key) ?? destination,
          availableUnitsPerDay: available,
          sourceOutputCap,
          destinationCap,
        });
      }

      if (cargo.townDemand !== null) {
        for (const destination of towns) {
          const townKind = destination.town?.kind ?? 'village';
          const demandRate = PLANNER_RULES.townDemandPerDay[townKind] ?? 1;
          const destinationCap = destinationAcceptanceCap(destination);
          if (destinationCap < 1) continue;
          const available = Math.min(supplyRate, demandRate);
          if (!(available > 0)) continue;
          const key = `${cargoId}:${source.key}->${destination.key}`;
          lanes.push({
            key,
            cargoId,
            cargoClass: cargo.cargoClass,
            source,
            destination: byKey.get(destination.key) ?? destination,
            availableUnitsPerDay: available,
            sourceOutputCap,
            destinationCap,
          });
        }
      }
    }
  }

  lanes.sort((a, b) => {
    if (a.source.id !== b.source.id) return a.source.id - b.source.id;
    if (a.source.kind !== b.source.kind) return a.source.kind < b.source.kind ? -1 : 1;
    if (a.cargoId !== b.cargoId) return a.cargoId < b.cargoId ? -1 : 1;
    if (a.destination.kind !== b.destination.kind) {
      return a.destination.kind < b.destination.kind ? -1 : 1;
    }
    return a.destination.id - b.destination.id;
  });
  return lanes;
}

// ---------------------------------------------------------------------------
// Stop sites with catchment checks

function servesTarget(catchment: StopCatchment, target: Target): boolean {
  if (target.kind === 'industry' && target.industry) {
    return stopServesIndustry(catchment, target.industry);
  }
  if (target.kind === 'town' && target.town) {
    return stopServesTown(catchment, target.town);
  }
  return false;
}

function makeStop(
  kind: StopKind,
  name: string,
  tile: TileCoord,
  tiles: TileCoord[],
  orientation: Orientation,
  target: Target,
  bays = 1,
): Stop {
  return {
    id: 0,
    kind,
    name,
    tile: copyTile(tile),
    orientation,
    tiles: tiles.map(copyTile),
    bays,
    industryId: target.kind === 'industry' ? target.id : null,
  };
}

function minManhattanBetweenTiles(a: readonly TileCoord[], b: readonly TileCoord[]): number {
  let best = Infinity;
  for (const tile of a) {
    const distance = minManhattanToTiles(tile.x, tile.y, b);
    if (distance < best) best = distance;
  }
  return best;
}

function truckStopSites(target: Target, ctx: PlannerContext): StopLookup {
  const cached = ctx.truckStopCache.get(target.key);
  if (cached) return cached;
  const failure = {
    reason: 'catchment' as const,
    detail: `No truck stop with a valid catchment serves ${target.name}.`,
  };
  const radius = CATCHMENT_RULES.baseRadius;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const tile of target.tiles) {
    minX = Math.min(minX, tile.x - radius);
    maxX = Math.max(maxX, tile.x + radius);
    minY = Math.min(minY, tile.y - radius);
    maxY = Math.max(maxY, tile.y + radius);
  }
  minX = Math.max(0, minX);
  maxX = Math.min(ctx.mapSize - 1, maxX);
  minY = Math.max(0, minY);
  maxY = Math.min(ctx.mapSize - 1, maxY);

  const raw: Array<{ x: number; y: number; orientation: Orientation; distance: number }> = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!isFreeLand(ctx, x, y)) continue;
      const distance = minManhattanToTiles(x, y, target.tiles);
      if (distance > radius) continue;
      for (const orientation of [0, 1, 2, 3] as const) {
        const direction = getOrientation(orientation);
        const ex = x + direction.dx;
        const ey = y + direction.dy;
        if (!ctx.graph.hasRoad(ex, ey)) continue;
        raw.push({ x, y, orientation, distance });
      }
    }
  }
  raw.sort(
    (a, b) =>
      a.distance - b.distance || a.y - b.y || a.x - b.x || a.orientation - b.orientation,
  );

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const tile = { x: item.x, y: item.y };
    const direction = getOrientation(item.orientation);
    const routeTile = { x: item.x + direction.dx, y: item.y + direction.dy };
    const stop = makeStop(
      'truck_stop',
      `${target.name} Truck Stop`,
      tile,
      [tile],
      item.orientation,
      target,
    );
    const catchment = computeCatchment(stop, ctx.world);
    if (!catchment.roadConnected) continue;
    if (!servesTarget(catchment, target)) continue;
    sites.push({
      stop,
      routeTile: copyTile(routeTile),
      roadConnected: catchment.roadConnected,
      tier: 0,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.truckStopCache.set(target.key, result);
  return result;
}

const RAIL_STATION_ORIENTATIONS: ReadonlyArray<{ width: number; height: number; orientation: Orientation }> = [
  { width: 3, height: 1, orientation: 0 },
  { width: 1, height: 3, orientation: 1 },
];

function railStationSites(target: Target, ctx: PlannerContext): StopLookup {
  const cached = ctx.railStationCache.get(target.key);
  if (cached) return cached;
  const radius = CATCHMENT_RULES.baseRadius;
  const failure = {
    reason: 'placement' as const,
    detail: `No buildable 1x3 rail station with track access serves ${target.name}.`,
  };
  let minTX = Infinity;
  let maxTX = -Infinity;
  let minTY = Infinity;
  let maxTY = -Infinity;
  for (const tile of target.tiles) {
    minTX = Math.min(minTX, tile.x);
    maxTX = Math.max(maxTX, tile.x);
    minTY = Math.min(minTY, tile.y);
    maxTY = Math.max(maxTY, tile.y);
  }
  const minAnchorX = Math.max(0, minTX - radius - 2);
  const maxAnchorX = Math.min(ctx.mapSize - 1, maxTX + radius);
  const minAnchorY = Math.max(0, minTY - radius - 2);
  const maxAnchorY = Math.min(ctx.mapSize - 1, maxTY + radius);
  const raw: Array<{
    x: number;
    y: number;
    tiles: TileCoord[];
    trackTile: TileCoord;
    distance: number;
    orientation: Orientation;
  }> = [];
  for (let y = minAnchorY; y <= maxAnchorY; y++) {
    for (let x = minAnchorX; x <= maxAnchorX; x++) {
      for (const shape of RAIL_STATION_ORIENTATIONS) {
        if (x + shape.width - 1 >= ctx.mapSize || y + shape.height - 1 >= ctx.mapSize) continue;
        const tiles: TileCoord[] = [];
        let buildable = true;
        for (let dy = 0; dy < shape.height && buildable; dy++) {
          for (let dx = 0; dx < shape.width; dx++) {
            const tx = x + dx;
            const ty = y + dy;
            if (!isFreeLand(ctx, tx, ty)) {
              buildable = false;
              break;
            }
            if (!checkStructureBuild(ctx.heights, ctx.mapSize, tx, ty).ok) {
              buildable = false;
              break;
            }
            tiles.push({ x: tx, y: ty });
          }
        }
        if (!buildable) continue;
        const distance = minManhattanBetweenTiles(tiles, target.tiles);
        if (distance > radius) continue;
        const footprintKeys = new Set(tiles.map((tile) => `${tile.x},${tile.y}`));
        const trackCandidates: TileCoord[] = [];
        for (const tile of tiles) {
          for (const [dx, dy] of NEIGHBOR_OFFSETS) {
            const tx = tile.x + dx;
            const ty = tile.y + dy;
            if (!inBounds(ctx, tx, ty)) continue;
            if (footprintKeys.has(`${tx},${ty}`)) continue;
            if (!isFreeLand(ctx, tx, ty)) continue;
            if (!checkRoadBuild(ctx.heights, ctx.mapSize, tx, ty).ok) continue;
            trackCandidates.push({ x: tx, y: ty });
          }
        }
        if (trackCandidates.length === 0) continue;
        trackCandidates.sort(
          (a, b) =>
            minManhattanToTiles(a.x, a.y, target.tiles) -
              minManhattanToTiles(b.x, b.y, target.tiles) ||
            compareTiles(a, b),
        );
        raw.push({
          x,
          y,
          tiles,
          trackTile: trackCandidates[0],
          distance,
          orientation: shape.orientation,
        });
      }
    }
  }
  raw.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.y - b.y ||
      a.x - b.x ||
      a.orientation - b.orientation ||
      compareTiles(a.trackTile, b.trackTile),
  );

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const anchor = { x: item.x, y: item.y };
    const stop = makeStop(
      'rail_station',
      `${target.name} Rail Station`,
      anchor,
      item.tiles,
      item.orientation,
      target,
    );
    const catchment = computeCatchment(stop, ctx.world);
    if (!servesTarget(catchment, target)) continue;
    sites.push({
      stop,
      routeTile: copyTile(item.trackTile),
      roadConnected: catchment.roadConnected,
      tier: 0,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.railStationCache.set(target.key, result);
  return result;
}

function findWaterAccessFromTiles(
  ctx: PlannerContext,
  footprint: readonly TileCoord[],
  draft: number,
): TileCoord | null {
  const depths = waterDepths(ctx);
  const maxDistance = draft === 0 ? 1 : draft + 1;
  let best: { tile: TileCoord; distance: number } | null = null;
  for (const base of footprint) {
    for (let dy = -maxDistance; dy <= maxDistance; dy++) {
      const rest = maxDistance - Math.abs(dy);
      for (let dx = -rest; dx <= rest; dx++) {
        const distance = Math.abs(dx) + Math.abs(dy);
        if (distance === 0 || distance > maxDistance) continue;
        const x = base.x + dx;
        const y = base.y + dy;
        if (!inBounds(ctx, x, y)) continue;
        const index = y * ctx.mapSize + x;
        if (ctx.heights[index] > 0) continue;
        if (depths[index] < draft) continue;
        if (
          !best ||
          distance < best.distance ||
          (distance === best.distance &&
            (y < best.tile.y || (y === best.tile.y && x < best.tile.x)))
        ) {
          best = { tile: { x, y }, distance };
        }
      }
    }
  }
  return best ? best.tile : null;
}

function footprintTouchesWater(ctx: PlannerContext, tiles: readonly TileCoord[]): boolean {
  for (const tile of tiles) {
    for (const [dx, dy] of NEIGHBOR_OFFSETS) {
      const nx = tile.x + dx;
      const ny = tile.y + dy;
      if (!inBounds(ctx, nx, ny)) continue;
      if (ctx.heights[ny * ctx.mapSize + nx] <= 0) return true;
    }
  }
  return false;
}

function dockSites(target: Target, draft: number, ctx: PlannerContext): StopLookup {
  const tier = clamp(Math.floor(draft), 0, 2);
  const key = `${target.key}@${draft}`;
  const cached = ctx.dockCache.get(key);
  if (cached) return cached;
  const size = PLANNER_RULES.dockFootprintSizes[tier] ?? 1;
  const bays = PLANNER_RULES.dockBays[tier] ?? 1;
  const radius = Math.max(CATCHMENT_RULES.baseRadius, catchmentRadius(bays));
  const failure = {
    reason: 'placement' as const,
    detail: `No water-adjacent dock footprint with draft ${tier} water access serves ${target.name}.`,
  };
  let minTX = Infinity;
  let maxTX = -Infinity;
  let minTY = Infinity;
  let maxTY = -Infinity;
  for (const tile of target.tiles) {
    minTX = Math.min(minTX, tile.x);
    maxTX = Math.max(maxTX, tile.x);
    minTY = Math.min(minTY, tile.y);
    maxTY = Math.max(maxTY, tile.y);
  }
  const minAnchorX = Math.max(0, minTX - radius - (size - 1));
  const maxAnchorX = Math.min(ctx.mapSize - size, maxTX + radius);
  const minAnchorY = Math.max(0, minTY - radius - (size - 1));
  const maxAnchorY = Math.min(ctx.mapSize - size, maxTY + radius);
  const raw: Array<{
    x: number;
    y: number;
    tiles: TileCoord[];
    distance: number;
    access: TileCoord;
  }> = [];
  for (let y = minAnchorY; y <= maxAnchorY; y++) {
    for (let x = minAnchorX; x <= maxAnchorX; x++) {
      const tiles: TileCoord[] = [];
      let ok = true;
      for (let dy = 0; dy < size && ok; dy++) {
        for (let dx = 0; dx < size; dx++) {
          const tx = x + dx;
          const ty = y + dy;
          if (!isFreeLand(ctx, tx, ty)) {
            ok = false;
            break;
          }
          tiles.push({ x: tx, y: ty });
        }
      }
      if (!ok) continue;
      if (!footprintTouchesWater(ctx, tiles)) continue;
      const distance = minManhattanBetweenTiles(tiles, target.tiles);
      if (distance > radius) continue;
      const access = findWaterAccessFromTiles(ctx, tiles, tier);
      if (!access) continue;
      raw.push({ x, y, tiles, distance, access });
    }
  }
  raw.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.y - b.y ||
      a.x - b.x ||
      compareTiles(a.access, b.access),
  );

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const anchor = { x: item.x, y: item.y };
    const stop = makeStop(
      'dock',
      `${target.name} Dock`,
      anchor,
      item.tiles,
      0,
      target,
      bays,
    );
    const catchment = computeCatchment(stop, ctx.world);
    if (!servesTarget(catchment, target)) continue;
    sites.push({
      stop,
      routeTile: copyTile(item.access),
      roadConnected: catchment.roadConnected,
      tier,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.dockCache.set(key, result);
  return result;
}

function airportSites(target: Target, tier: number, ctx: PlannerContext): StopLookup {
  const key = `${target.key}@${tier}`;
  const cached = ctx.airportCache.get(key);
  if (cached) return cached;
  const size = PLANNER_RULES.airportFootprintSizes[tier] ?? 3;
  const bays = PLANNER_RULES.airportBays[tier] ?? 1;
  const radius = Math.max(CATCHMENT_RULES.baseRadius, catchmentRadius(bays));
  const failure = {
    reason: 'placement' as const,
    detail: `No buildable ${size}x${size} airport footprint serves ${target.name}.`,
  };

  let minTX = Infinity;
  let maxTX = -Infinity;
  let minTY = Infinity;
  let maxTY = -Infinity;
  for (const tile of target.tiles) {
    minTX = Math.min(minTX, tile.x);
    maxTX = Math.max(maxTX, tile.x);
    minTY = Math.min(minTY, tile.y);
    maxTY = Math.max(maxTY, tile.y);
  }
  const minAnchorX = Math.max(0, minTX - radius - (size - 1));
  const maxAnchorX = Math.min(ctx.mapSize - size, maxTX + radius);
  const minAnchorY = Math.max(0, minTY - radius - (size - 1));
  const maxAnchorY = Math.min(ctx.mapSize - size, maxTY + radius);

  const raw: Array<{ x: number; y: number; distance: number }> = [];
  for (let y = minAnchorY; y <= maxAnchorY; y++) {
    for (let x = minAnchorX; x <= maxAnchorX; x++) {
      let ok = true;
      let minHeight = Infinity;
      let maxHeight = -Infinity;
      let distance = Infinity;
      for (let dy = 0; dy < size && ok; dy++) {
        for (let dx = 0; dx < size; dx++) {
          const tx = x + dx;
          const ty = y + dy;
          const index = ty * ctx.mapSize + tx;
          if (ctx.heights[index] <= 0 || ctx.occupied[index] || ctx.roads[index]) {
            ok = false;
            break;
          }
          if (!checkRoadBuild(ctx.heights, ctx.mapSize, tx, ty).ok) {
            ok = false;
            break;
          }
          const height = ctx.heights[index];
          minHeight = Math.min(minHeight, height);
          maxHeight = Math.max(maxHeight, height);
          if (maxHeight - minHeight > 1) {
            ok = false;
            break;
          }
          const tileDistance = minManhattanToTiles(tx, ty, target.tiles);
          if (tileDistance < distance) distance = tileDistance;
        }
      }
      if (!ok || distance > radius) continue;
      raw.push({ x, y, distance });
    }
  }
  raw.sort((a, b) => a.distance - b.distance || a.y - b.y || a.x - b.x);

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const tiles: TileCoord[] = [];
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) tiles.push({ x: item.x + dx, y: item.y + dy });
    }
    tiles.sort(compareTiles);
    const anchor = { x: item.x, y: item.y };
    const stop = makeStop('airport', `${target.name} Airport`, anchor, tiles, 0, target, bays);
    const catchment = computeCatchment(stop, ctx.world);
    if (!servesTarget(catchment, target)) continue;
    const half = Math.floor((size - 1) / 2);
    sites.push({
      stop,
      routeTile: { x: item.x + half, y: item.y + half },
      roadConnected: catchment.roadConnected,
      tier,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.airportCache.set(key, result);
  return result;
}

// ---------------------------------------------------------------------------
// Path searches

function roadPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${hillPower}`;
  const cached = ctx.roadPathCache.get(key);
  if (cached) return cached;
  const found = findRoadPath(ctx.graph, from, to, { hillPower });
  let result: PathResult;
  if (found) {
    result = { path: found.path.map(copyTile), reason: null };
  } else {
    const any = findRoadPath(ctx.graph, from, to, { hillPower: Infinity });
    result = { path: null, reason: any ? 'grade' : 'no_path' };
  }
  ctx.roadPathCache.set(key, result);
  return result;
}

class MinHeap {
  private readonly priorities: number[] = [];
  private readonly sequence: number[] = [];
  private readonly values: number[] = [];
  private counter = 0;

  private less(a: number, b: number): boolean {
    if (this.priorities[a] !== this.priorities[b]) {
      return this.priorities[a] < this.priorities[b];
    }
    return this.sequence[a] < this.sequence[b];
  }

  private swap(a: number, b: number): void {
    const p = this.priorities[a];
    this.priorities[a] = this.priorities[b];
    this.priorities[b] = p;
    const s = this.sequence[a];
    this.sequence[a] = this.sequence[b];
    this.sequence[b] = s;
    const v = this.values[a];
    this.values[a] = this.values[b];
    this.values[b] = v;
  }

  push(priority: number, value: number): void {
    this.priorities.push(priority);
    this.sequence.push(this.counter++);
    this.values.push(value);
    let i = this.values.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.less(i, parent)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): { priority: number; value: number } | null {
    const length = this.values.length;
    if (length === 0) return null;
    const top = { priority: this.priorities[0], value: this.values[0] };
    const last = length - 1;
    if (last > 0) {
      this.priorities[0] = this.priorities[last];
      this.sequence[0] = this.sequence[last];
      this.values[0] = this.values[last];
    }
    this.priorities.pop();
    this.sequence.pop();
    this.values.pop();
    let i = 0;
    const n = this.values.length;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.less(left, smallest)) smallest = left;
      if (right < n && this.less(right, smallest)) smallest = right;
      if (smallest === i) break;
      this.swap(i, smallest);
      i = smallest;
    }
    return top;
  }
}

function gridPath(
  ctx: PlannerContext,
  start: TileCoord,
  goal: TileCoord,
  passable: (index: number) => boolean,
  stepCost: (fromIndex: number, toIndex: number) => number | null,
): TileCoord[] | null {
  const size = ctx.mapSize;
  const startIndex = start.y * size + start.x;
  const goalIndex = goal.y * size + goal.x;
  if (!passable(startIndex) || !passable(goalIndex)) return null;
  if (startIndex === goalIndex) return [copyTile(start)];
  const tileCount = size * size;
  const gScore = new Float64Array(tileCount);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(tileCount);
  cameFrom.fill(-1);
  const closed = new Uint8Array(tileCount);
  gScore[startIndex] = 0;
  const open = new MinHeap();
  const heuristic = (index: number): number =>
    Math.abs((index % size) - goal.x) + Math.abs(Math.floor(index / size) - goal.y);
  open.push(heuristic(startIndex), startIndex);

  while (true) {
    const current = open.pop();
    if (!current) break;
    const index = current.value;
    if (closed[index]) continue;
    if (index === goalIndex) {
      const path: TileCoord[] = [];
      let cursor = goalIndex;
      while (cursor !== -1) {
        path.push({ x: cursor % size, y: Math.floor(cursor / size) });
        if (cursor === startIndex) break;
        cursor = cameFrom[cursor];
      }
      path.reverse();
      return path;
    }
    closed[index] = 1;
    const x = index % size;
    const y = Math.floor(index / size);
    for (const [dx, dy] of NEIGHBOR_OFFSETS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (closed[next] || !passable(next)) continue;
      const step = stepCost(index, next);
      if (step === null) continue;
      const tentative = gScore[index] + step;
      if (tentative >= gScore[next]) continue;
      gScore[next] = tentative;
      cameFrom[next] = index;
      open.push(tentative + heuristic(next), next);
    }
  }
  return null;
}

function landAstar(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): TileCoord[] | null {
  return gridPath(
    ctx,
    from,
    to,
    (index) => ctx.heights[index] > 0 && !ctx.occupied[index],
    (fromIndex, toIndex) => {
      const climb = getClimbGrade(ctx.heights[fromIndex], ctx.heights[toIndex]);
      if (climb > hillPower) return null;
      return 1 + climb;
    },
  );
}

function landPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${hillPower}`;
  const cached = ctx.landPathCache.get(key);
  if (cached) return cached;
  const found = landAstar(ctx, from, to, hillPower);
  let result: PathResult;
  if (found) {
    result = { path: found, reason: null };
  } else if (hillPower >= MAX_HILL_POWER) {
    result = { path: null, reason: 'no_path' };
  } else {
    const any = landPathBetween(ctx, from, to, MAX_HILL_POWER);
    result = { path: null, reason: any.path ? 'grade' : 'no_path' };
  }
  ctx.landPathCache.set(key, result);
  return result;
}

function waterPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  draft: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${draft}`;
  const cached = ctx.waterPathCache.get(key);
  if (cached) return cached;
  const depths = waterDepths(ctx);
  const found = gridPath(
    ctx,
    from,
    to,
    (index) => ctx.heights[index] <= 0 && depths[index] >= draft,
    () => 1,
  );
  const result: PathResult = { path: found, reason: found ? null : 'no_path' };
  ctx.waterPathCache.set(key, result);
  return result;
}

// ---------------------------------------------------------------------------
// Vehicle options

function truckVehicleOptions(cargoClass: CargoClass): VehicleOption[] {
  const options: VehicleOption[] = [];
  for (const type of FLEET_VEHICLE_REGISTRY.types) {
    if (type.transport !== 'truck') continue;
    if (!type.cargoClasses.includes(cargoClass)) continue;
    options.push({
      leadId: type.id,
      name: type.name,
      transport: 'truck',
      unitTypes: [type],
      unitTypeIds: [type.id],
      purchaseCost: type.purchaseCost,
      runningCostPerDay: type.runningCostPerDay,
      capacity: type.capacity,
      speedTilesPerSec: type.speedTilesPerSec,
      hillPower: type.hill,
      cargoClasses: type.cargoClasses,
      draft: 0,
      range: null,
      minStopTier: null,
      wagonCount: 0,
    });
  }
  return options;
}

function boatVehicleOptions(cargoClass: CargoClass): VehicleOption[] {
  return DEFAULT_BOAT_TYPES.filter((type) => type.cargoClasses.includes(cargoClass)).map(
    (type) => ({
      leadId: type.id,
      name: type.name,
      transport: 'boat' as const,
      unitTypes: [type],
      unitTypeIds: [type.id],
      purchaseCost: type.purchaseCost,
      runningCostPerDay: type.runningCostPerDay,
      capacity: type.capacity,
      speedTilesPerSec: type.speedTilesPerSec,
      hillPower: null,
      cargoClasses: type.cargoClasses,
      draft: type.draft,
      range: null,
      minStopTier: type.draft,
      wagonCount: 0,
    }),
  );
}

function airportTier(minAirport: PlaneVehicleType['minAirport']): number {
  if (minAirport === 'regional') return 1;
  if (minAirport === 'international') return 2;
  return 0;
}

function planeVehicleOptions(cargoClass: CargoClass): VehicleOption[] {
  return DEFAULT_PLANE_TYPES.filter((type) => type.cargoClasses.includes(cargoClass)).map(
    (type) => ({
      leadId: type.id,
      name: type.name,
      transport: 'plane' as const,
      unitTypes: [type],
      unitTypeIds: [type.id],
      purchaseCost: type.purchaseCost,
      runningCostPerDay: type.runningCostPerDay,
      capacity: type.capacity,
      speedTilesPerSec: type.speedTilesPerSec,
      hillPower: null,
      cargoClasses: type.cargoClasses,
      draft: 0,
      range: type.range,
      minStopTier: airportTier(type.minAirport),
      wagonCount: 0,
    }),
  );
}

function trainVehicleOptions(
  cargoClass: CargoClass,
  availableUnitsPerDay: number,
): VehicleOption[] {
  const locos: TrainLocoVehicleType[] = [];
  let bestWagon: TrainWagonVehicleType | null = null;
  for (const type of FLEET_VEHICLE_REGISTRY.types) {
    if (type.transport !== 'train') continue;
    if (type.role === 'wagon') {
      if (!type.cargoClasses.includes(cargoClass)) continue;
      if (
        !bestWagon ||
        type.purchaseCost < bestWagon.purchaseCost ||
        (type.purchaseCost === bestWagon.purchaseCost &&
          (type.runningCostPerDay < bestWagon.runningCostPerDay ||
            (type.runningCostPerDay === bestWagon.runningCostPerDay &&
              type.id < bestWagon.id)))
      ) {
        bestWagon = type;
      }
    } else {
      locos.push(type);
    }
  }
  if (!bestWagon) return [];
  const wagon: TrainWagonVehicleType = bestWagon;
  const options: VehicleOption[] = [];

  for (const loco of locos) {
    const counts = new Set<number>();
    counts.add(1);
    const needed = Math.ceil(Math.max(1, availableUnitsPerDay) / wagon.capacity);
    counts.add(clamp(needed, 1, loco.maxWagons));
    for (const wagonCount of [...counts].sort((a, b) => a - b)) {
      const wagonTypes: VehicleType[] = [];
      for (let i = 0; i < wagonCount; i++) wagonTypes.push(wagon);
      const unitTypes: VehicleType[] = [loco, ...wagonTypes];
      const unitTypeIds = [loco.id, ...wagonTypes.map((unit) => unit.id)];
      const loadedExcess = Math.max(0, wagonCount - loco.pullFree);
      const hillPower = Math.max(1, loco.hill - Math.ceil(loadedExcess / 4));
      const capacity = wagon.capacity * wagonCount;
      options.push({
        leadId: loco.id,
        name:
          wagonCount === 1
            ? `${loco.name} + ${wagon.name}`
            : `${loco.name} + ${wagonCount}x ${wagon.name}`,
        transport: 'train',
        unitTypes,
        unitTypeIds,
        purchaseCost: loco.purchaseCost + wagon.purchaseCost * wagonCount,
        runningCostPerDay: loco.runningCostPerDay + wagon.runningCostPerDay * wagonCount,
        capacity,
        speedTilesPerSec: Math.min(loco.maxSpeed, wagon.speedLimit),
        hillPower,
        cargoClasses: wagon.cargoClasses,
        draft: 0,
        range: null,
        minStopTier: null,
        wagonCount,
      });
    }
  }
  return options;
}

function vehicleOptionsFor(
  mode: TransportKind,
  lane: Lane,
): VehicleOption[] {
  switch (mode) {
    case 'truck':
      return truckVehicleOptions(lane.cargoClass);
    case 'train':
      return trainVehicleOptions(lane.cargoClass, lane.availableUnitsPerDay);
    case 'plane':
      return planeVehicleOptions(lane.cargoClass);
    case 'boat':
      return boatVehicleOptions(lane.cargoClass);
  }
}

// ---------------------------------------------------------------------------
// Quotes and route building

interface Quote {
  distanceTiles: number;
  roundTripDistanceTiles: number;
  loadPerTrip: number;
  travelTicks: number;
  roundTripTicks: number;
  revenuePerDay: number;
  runningCostPerDay: number;
  profitPerDay: number;
  unitsPerDay: number;
  paybackDays: number | null;
}

function routeLoadPerTrip(lane: Lane, vehicle: VehicleOption): number {
  return Math.max(
    0,
    Math.floor(
      Math.min(
        vehicle.capacity,
        lane.sourceOutputCap,
        lane.destinationCap,
        SETTINGS.stopCargoCap,
      ),
    ),
  );
}

function quoteRoute(
  lane: Lane,
  vehicle: VehicleOption,
  distanceTiles: number,
  returnDistanceTiles: number = distanceTiles,
): Quote {
  const speed = Math.max(0.0001, vehicle.speedTilesPerSec);
  const travelTicksFor = (tiles: number): number => {
    const base = Math.max(
      1,
      Math.ceil((tiles / speed) * SETTINGS.ticksPerSecond),
    );
    if (vehicle.transport === 'plane') {
      return base + PLANNER_RULES.planeTakeoffTicks + PLANNER_RULES.planeLandingTicks;
    }
    return base;
  };
  const travelTicks = travelTicksFor(distanceTiles);
  const returnTravelTicks = travelTicksFor(returnDistanceTiles);
  let dwellTicks: number;
  if (vehicle.transport === 'truck') {
    dwellTicks = SETTINGS.stationDwellTicks;
  } else if (vehicle.transport === 'train') {
    dwellTicks =
      PLANNER_RULES.trainDwellBaseTicks +
      PLANNER_RULES.trainDwellTicksPerWagon * vehicle.wagonCount;
  } else if (vehicle.transport === 'boat') {
    dwellTicks = PLANNER_RULES.boatDwellTicks;
  } else {
    dwellTicks = PLANNER_RULES.planeDwellTicks;
  }
  const roundTripTicks = travelTicks + returnTravelTicks + 2 * dwellTicks;
  const loadPerTrip = Math.max(1, routeLoadPerTrip(lane, vehicle));
  const payment = calculatePayment({
    cargoId: lane.cargoId,
    amount: loadPerTrip,
    distanceTiles,
    tripTicks: travelTicks,
    vehicle: { transport: vehicle.transport, unitTypes: vehicle.unitTypes },
  }).payment;
  // Steady-state full-load estimate: either the vehicle cycle or cargo supply limits trips.
  const tripsPerDay = Math.min(
    SETTINGS.ticksPerDay / Math.max(1, roundTripTicks),
    lane.availableUnitsPerDay / loadPerTrip,
  );
  const revenuePerDay = Math.round(payment * tripsPerDay);
  const runningCostPerDay = Math.round(vehicle.runningCostPerDay);
  const profitPerDay = revenuePerDay - runningCostPerDay;
  const unitsPerDay = Math.round(tripsPerDay * loadPerTrip * 100) / 100;
  return {
    distanceTiles,
    roundTripDistanceTiles: distanceTiles + returnDistanceTiles,
    loadPerTrip,
    travelTicks,
    roundTripTicks,
    revenuePerDay,
    runningCostPerDay,
    profitPerDay,
    unitsPerDay,
    paybackDays: null,
  };
}

function plannedStop(
  site: StopSite,
  role: 'pickup' | 'delivery',
  buildCost: number,
): PlannedStop {
  return {
    role,
    kind: site.stop.kind,
    name: site.stop.name,
    tile: copyTile(site.stop.tile),
    orientation: site.stop.orientation,
    tiles: site.stop.tiles.map(copyTile),
    bays: site.stop.bays,
    industryId: site.stop.industryId,
    routeTile: copyTile(site.routeTile),
    buildCost,
    catchmentRadius: catchmentRadius(site.stop.bays),
    roadConnected: site.roadConnected,
    servesTarget: true,
  };
}

function plannedVehicle(vehicle: VehicleOption): PlannedVehicle {
  return {
    transport: vehicle.transport,
    typeId: vehicle.leadId,
    name: vehicle.name,
    unitTypeIds: [...vehicle.unitTypeIds],
    purchaseCost: vehicle.purchaseCost,
    runningCostPerDay: vehicle.runningCostPerDay,
    capacity: vehicle.capacity,
    speedTilesPerSec: vehicle.speedTilesPerSec,
    hillPower: vehicle.hillPower,
    cargoClasses: [...vehicle.cargoClasses],
    draft: vehicle.transport === 'boat' ? vehicle.draft : null,
    range: vehicle.transport === 'plane' ? vehicle.range : null,
    minStopTier: vehicle.transport === 'plane' ? vehicle.minStopTier : null,
  };
}

function buildPlannedRoute(
  lane: Lane,
  mode: TransportKind,
  vehicle: VehicleOption,
  quote: Quote,
  path: TileCoord[],
  sourceSite: StopSite,
  destinationSite: StopSite,
  pickupCost: number,
  deliveryCost: number,
  extraBuildCost: number,
  trackTiles: number,
): PlannedRoute {
  const buildCost = pickupCost + deliveryCost + extraBuildCost;
  const vehicleCost = Math.round(vehicle.purchaseCost);
  const totalCost = buildCost + vehicleCost;
  const pickup = plannedStop(sourceSite, 'pickup', pickupCost);
  const delivery = plannedStop(destinationSite, 'delivery', deliveryCost);
  const profit = quote.profitPerDay;
  const paybackDays = profit > 0 ? Math.round((totalCost / profit) * 10) / 10 : null;
  const key = `${lane.key}:${mode}:${vehicle.unitTypeIds.join('+')}:${sourceSite.routeTile.x},${sourceSite.routeTile.y}>${destinationSite.routeTile.x},${destinationSite.routeTile.y}`;
  return {
    key,
    laneKey: lane.key,
    transport: mode,
    cargoId: lane.cargoId,
    source: {
      ...lane.source.endpoint,
      tile: copyTile(lane.source.endpoint.tile),
    },
    destination: {
      ...lane.destination.endpoint,
      tile: copyTile(lane.destination.endpoint.tile),
    },
    stops: [pickup, delivery],
    vehicle: plannedVehicle(vehicle),
    path: path.map(copyTile),
    distanceTiles: quote.distanceTiles,
    roundTripDistanceTiles: quote.roundTripDistanceTiles,
    loadPerTrip: quote.loadPerTrip,
    trackTiles,
    buildCost,
    vehicleCost,
    totalCost,
    availableUnitsPerDay: Math.round(lane.availableUnitsPerDay * 100) / 100,
    unitsPerDay: quote.unitsPerDay,
    estimatedRevenuePerDay: quote.revenuePerDay,
    estimatedRunningCostPerDay: quote.runningCostPerDay,
    estimatedProfitPerDay: quote.profitPerDay,
    paybackDays,
  };
}

// ---------------------------------------------------------------------------
// Lane evaluation per mode

function noteReason(
  reasons: Map<PlannerSkipReason, string>,
  reason: PlannerSkipReason,
  detail: string,
): void {
  if (!reasons.has(reason)) reasons.set(reason, detail);
}

function betterCandidate(a: PlannedRoute, b: PlannedRoute | null): boolean {
  if (!b) return true;
  if (a.estimatedProfitPerDay !== b.estimatedProfitPerDay) {
    return a.estimatedProfitPerDay > b.estimatedProfitPerDay;
  }
  if (a.totalCost !== b.totalCost) return a.totalCost < b.totalCost;
  return a.key < b.key;
}

function evaluateMode(
  ctx: PlannerContext,
  lane: Lane,
  mode: TransportKind,
): ModeEvaluation {
  const reasons = new Map<PlannerSkipReason, string>();
  const routes: PlannedRoute[] = [];
  const vehicles = vehicleOptionsFor(mode, lane);
  if (vehicles.length === 0) {
    noteReason(
      reasons,
      'unsupported_cargo',
      `No ${mode} vehicle can carry ${lane.cargoId} (${lane.cargoClass}).`,
    );
    return { routes, reasons };
  }

  let cachedSourceLookup: StopLookup | null = null;
  let cachedDestLookup: StopLookup | null = null;
  const sitesForVehicle = (
    vehicle: VehicleOption,
  ): { source: StopLookup; destination: StopLookup } => {
    if (mode === 'truck' || mode === 'train') {
      if (!cachedSourceLookup) {
        cachedSourceLookup =
          mode === 'truck'
            ? truckStopSites(lane.source, ctx)
            : railStationSites(lane.source, ctx);
      }
      if (!cachedDestLookup) {
        cachedDestLookup =
          mode === 'truck'
            ? truckStopSites(lane.destination, ctx)
            : railStationSites(lane.destination, ctx);
      }
      return { source: cachedSourceLookup, destination: cachedDestLookup };
    }
    if (mode === 'boat') {
      return {
        source: dockSites(lane.source, vehicle.draft, ctx),
        destination: dockSites(lane.destination, vehicle.draft, ctx),
      };
    }
    const tier = vehicle.minStopTier ?? 0;
    return {
      source: airportSites(lane.source, tier, ctx),
      destination: airportSites(lane.destination, tier, ctx),
    };
  };

  for (const vehicle of vehicles) {
    const lookups = sitesForVehicle(vehicle);
    const label = mode === 'truck' ? 'truck stop' : mode === 'train' ? 'rail station' : mode === 'boat' ? 'dock' : 'airport';
    if (lookups.source.sites.length === 0) {
      const failure = lookups.source.failure ?? {
        reason: 'catchment' as const,
        detail: `No ${label} with a valid catchment serves ${lane.source.name}.`,
      };
      noteReason(reasons, failure.reason, failure.detail);
      continue;
    }
    if (lookups.destination.sites.length === 0) {
      const failure = lookups.destination.failure ?? {
        reason: 'catchment' as const,
        detail: `No ${label} with a valid catchment serves ${lane.destination.name}.`,
      };
      noteReason(reasons, failure.reason, failure.detail);
      continue;
    }
    const sites = { source: lookups.source.sites, destination: lookups.destination.sites };

    let bestForVehicle: PlannedRoute | null = null;
    let sawFeasibleButUnprofitable: number | null = null;

    for (const sourceSite of sites.source) {
      for (const destinationSite of sites.destination) {
        let distanceTiles: number;
        let returnDistanceTiles: number;
        let path: TileCoord[];
        let trackTiles = 0;
        if (mode === 'truck') {
          const hill = vehicle.hillPower ?? 1;
          const forward = roadPathBetween(ctx, sourceSite.routeTile, destinationSite.routeTile, hill);
          if (!forward.path) {
            noteReason(
              reasons,
              forward.reason ?? 'no_path',
              forward.reason === 'grade'
                ? `No road route within hill power ${hill} for ${vehicle.name}.`
                : 'No road path between the pickup and delivery stops.',
            );
            continue;
          }
          const back = roadPathBetween(
            ctx,
            destinationSite.routeTile,
            sourceSite.routeTile,
            hill,
          );
          if (!back.path) {
            const backReason = back.reason ?? 'no_path';
            noteReason(
              reasons,
              backReason,
              backReason === 'grade'
                ? `The return road route exceeds hill power ${hill} for ${vehicle.name}.`
                : 'No return road path between the delivery and pickup stops.',
            );
            continue;
          }
          path = forward.path;
          distanceTiles = Math.max(1, forward.path.length - 1);
          returnDistanceTiles = Math.max(1, back.path.length - 1);
        } else if (mode === 'train') {
          const hill = vehicle.hillPower ?? 1;
          const forward = landPathBetween(ctx, sourceSite.routeTile, destinationSite.routeTile, hill);
          if (!forward.path) {
            noteReason(
              reasons,
              forward.reason ?? 'no_path',
              forward.reason === 'grade'
                ? `No rail track within hill power ${hill} for ${vehicle.name}.`
                : 'No land path for the rail track between the stations.',
            );
            continue;
          }
          const back = landPathBetween(
            ctx,
            destinationSite.routeTile,
            sourceSite.routeTile,
            hill,
          );
          if (!back.path) {
            const backReason = back.reason ?? 'no_path';
            noteReason(
              reasons,
              backReason,
              backReason === 'grade'
                ? `The return rail track exceeds hill power ${hill} for ${vehicle.name}.`
                : 'No return land path for the rail track between the stations.',
            );
            continue;
          }
          const footprintKeys = new Set<string>();
          for (const tile of [...sourceSite.stop.tiles, ...destinationSite.stop.tiles]) {
            footprintKeys.add(`${tile.x},${tile.y}`);
          }
          const crossesStation = (tiles: readonly TileCoord[]): boolean =>
            tiles.some((tile) => footprintKeys.has(`${tile.x},${tile.y}`));
          if (crossesStation(forward.path) || crossesStation(back.path)) {
            noteReason(
              reasons,
              'placement',
              `Rail track would cross a station platform footprint for ${vehicle.name}.`,
            );
            continue;
          }
          distanceTiles = Math.max(1, forward.path.length - 1);
          returnDistanceTiles = Math.max(1, back.path.length - 1);
          // Full round-trip walk: pickup -> delivery on the outbound track, then back to
          // pickup on the return track. Skip the repeated delivery junction tile.
          path = [...forward.path.map(copyTile), ...back.path.slice(1).map(copyTile)];
          const uniqueTrack = new Set<string>();
          for (const tile of forward.path) uniqueTrack.add(`${tile.x},${tile.y}`);
          for (const tile of back.path) uniqueTrack.add(`${tile.x},${tile.y}`);
          trackTiles = uniqueTrack.size;
        } else if (mode === 'boat') {
          const forward = waterPathBetween(
            ctx,
            sourceSite.routeTile,
            destinationSite.routeTile,
            vehicle.draft,
          );
          if (!forward.path) {
            noteReason(
              reasons,
              'no_path',
              `No water path for draft ${vehicle.draft} between the docks.`,
            );
            continue;
          }
          path = forward.path;
          distanceTiles = Math.max(1, path.length - 1);
          returnDistanceTiles = distanceTiles;
        } else {
          const dx = destinationSite.routeTile.x - sourceSite.routeTile.x;
          const dy = destinationSite.routeTile.y - sourceSite.routeTile.y;
          distanceTiles = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
          if (vehicle.range !== null && distanceTiles > vehicle.range) {
            noteReason(
              reasons,
              'range',
              `Distance ${distanceTiles} exceeds the ${vehicle.range}-tile range of ${vehicle.name}.`,
            );
            continue;
          }
          returnDistanceTiles = distanceTiles;
          path = [copyTile(sourceSite.routeTile), copyTile(destinationSite.routeTile)];
        }

        if (routeLoadPerTrip(lane, vehicle) < 1) {
          noteReason(
            reasons,
            'unprofitable',
            `Source storage and stop cargo caps allow no whole load for ${vehicle.name}.`,
          );
          continue;
        }
        const quote = quoteRoute(lane, vehicle, distanceTiles, returnDistanceTiles);
        if (quote.profitPerDay < ctx.minProfitPerDay) {
          sawFeasibleButUnprofitable =
            sawFeasibleButUnprofitable === null
              ? quote.profitPerDay
              : Math.max(sawFeasibleButUnprofitable, quote.profitPerDay);
          continue;
        }

        let pickupCost: number = COSTS.stationBuild;
        let deliveryCost: number = COSTS.stationBuild;
        let extraBuildCost = 0;
        if (mode === 'train') {
          pickupCost = PLANNER_RULES.railStationCost;
          deliveryCost = PLANNER_RULES.railStationCost;
          extraBuildCost = trackTiles * PLANNER_RULES.railTrackCostPerTile;
        } else if (mode === 'boat') {
          pickupCost = PLANNER_RULES.dockCosts[clamp(vehicle.draft, 0, 2)];
          deliveryCost = pickupCost;
        } else if (mode === 'plane') {
          const tier = clamp(vehicle.minStopTier ?? 0, 0, 2);
          pickupCost = PLANNER_RULES.airportCosts[tier];
          deliveryCost = pickupCost;
        }

        const route = buildPlannedRoute(
          lane,
          mode,
          vehicle,
          quote,
          path,
          sourceSite,
          destinationSite,
          pickupCost,
          deliveryCost,
          extraBuildCost,
          trackTiles,
        );
        if (betterCandidate(route, bestForVehicle)) bestForVehicle = route;
      }
    }

    if (bestForVehicle) routes.push(bestForVehicle);
    else if (sawFeasibleButUnprofitable !== null) {
      noteReason(
        reasons,
        'unprofitable',
        `Best ${vehicle.name} route earns $${sawFeasibleButUnprofitable} per day, below the minimum of $${ctx.minProfitPerDay}.`,
      );
    }
  }

  return { routes, reasons };
}

function reasonPriority(reason: PlannerSkipReason): number {
  switch (reason) {
    case 'unprofitable':
      return 0;
    case 'range':
      return 1;
    case 'grade':
      return 2;
    case 'no_path':
      return 3;
    case 'catchment':
      return 4;
    case 'placement':
      return 5;
    case 'unsupported_cargo':
      return 6;
    default:
      return 7;
  }
}

function chooseFailureReason(reasons: Map<PlannerSkipReason, string>): {
  reason: PlannerSkipReason;
  detail: string;
} {
  let bestReason: PlannerSkipReason = 'unsupported_cargo';
  let detail = 'No transport mode can serve this lane.';
  let bestPriority = Infinity;
  for (const [reason, text] of reasons) {
    const priority = reasonPriority(reason);
    if (priority < bestPriority) {
      bestPriority = priority;
      bestReason = reason;
      detail = text;
    }
  }
  return { reason: bestReason, detail };
}

function evaluateLane(ctx: PlannerContext, lane: Lane): LaneEvaluation {
  const candidates: PlannedRoute[] = [];
  const reasons = new Map<PlannerSkipReason, string>();
  if (ctx.modes.length === 0) {
    noteReason(reasons, 'unsupported_cargo', 'No transport mode is enabled.');
    return { lane, candidates, reasons };
  }
  for (const mode of ctx.modes) {
    const result = evaluateMode(ctx, lane, mode);
    for (const [reason, detail] of result.reasons) noteReason(reasons, reason, detail);
    for (const route of result.routes) candidates.push(route);
  }
  return { lane, candidates, reasons };
}

// ---------------------------------------------------------------------------
// Public planner entry point

function compareRouteCandidates(a: PlannedRoute, b: PlannedRoute): number {
  if (a.estimatedProfitPerDay !== b.estimatedProfitPerDay) {
    return b.estimatedProfitPerDay - a.estimatedProfitPerDay;
  }
  const paybackA = a.paybackDays ?? Infinity;
  const paybackB = b.paybackDays ?? Infinity;
  if (paybackA !== paybackB) return paybackA - paybackB;
  if (a.totalCost !== b.totalCost) return a.totalCost - b.totalCost;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * Plan a rival company's next routes.
 * Optional company cash sets the budget unless options.budget overrides it. The state is
 * read only and never changed.
 */
export function planRivalNetwork(
  state: GameState,
  company: RivalCompanyState | null = null,
  options: PlannerOptions = {},
): NetworkPlanResult {
  if (options === null || typeof options !== 'object') {
    throw new Error('Planner options must be an object.');
  }
  const ctx = createPlannerContext(state, company, options);
  const lanes = buildLanes(ctx);
  const evaluations: LaneEvaluation[] = [];
  const allCandidates: PlannedRoute[] = [];
  for (const lane of lanes) {
    const evaluation = evaluateLane(ctx, lane);
    evaluations.push(evaluation);
    for (const candidate of evaluation.candidates) allCandidates.push(candidate);
  }
  allCandidates.sort(compareRouteCandidates);

  const plans: PlannedRoute[] = [];
  const plannedLanes = new Set<string>();
  let remainingBudget = ctx.budget;
  let spent = 0;
  for (const candidate of allCandidates) {
    if (plans.length >= ctx.maxPlans) break;
    if (plannedLanes.has(candidate.laneKey)) continue;
    if (candidate.totalCost > remainingBudget) continue;
    plans.push(candidate);
    plannedLanes.add(candidate.laneKey);
    remainingBudget -= candidate.totalCost;
    spent += candidate.totalCost;
  }

  const skipped: SkippedLane[] = [];
  for (const evaluation of evaluations) {
    const { lane, candidates, reasons } = evaluation;
    if (plannedLanes.has(lane.key)) continue;
    let reason: PlannerSkipReason;
    let detail: string;
    if (candidates.length === 0) {
      const failure = chooseFailureReason(reasons);
      reason = failure.reason;
      detail = failure.detail;
    } else {
      const minCost = Math.min(...candidates.map((candidate) => candidate.totalCost));
      const anyAffordable = candidates.some((candidate) => candidate.totalCost <= ctx.budget);
      if (plans.length >= ctx.maxPlans && minCost <= remainingBudget) {
        reason = 'max_plans';
        detail = `Plan limit ${ctx.maxPlans} reached.`;
      } else if (!anyAffordable || candidates.every((candidate) => candidate.totalCost > remainingBudget)) {
        reason = 'budget';
        detail = `Cheapest route costs $${minCost}; remaining budget is $${remainingBudget}.`;
      } else {
        reason = plans.length >= ctx.maxPlans ? 'max_plans' : 'budget';
        detail =
          reason === 'max_plans'
            ? `Plan limit ${ctx.maxPlans} reached.`
            : `Cheapest route costs $${minCost}; remaining budget is $${remainingBudget}.`;
      }
    }
    skipped.push({
      cargoId: lane.cargoId,
      source: {
        ...lane.source.endpoint,
        tile: copyTile(lane.source.endpoint.tile),
      },
      destination: {
        ...lane.destination.endpoint,
        tile: copyTile(lane.destination.endpoint.tile),
      },
      availableUnitsPerDay: Math.round(lane.availableUnitsPerDay * 100) / 100,
      reason,
      detail,
    });
  }

  return {
    budget: ctx.budget,
    spent,
    remainingBudget,
    plans,
    skipped,
    evaluatedLanes: lanes.length,
  };
}
