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
// Air, boat and rail types come from the shared live vehicle registry, so rival plans pick
// the same vehicles the player can buy.

import { getCargo } from '../../../data/cargo/catalog';
import { getIndustry, getRecipe } from '../../../data/industries/catalog';
import type { Orientation } from '../../../data/orientation';
import type {
  CargoClass,
  TransportKind,
  VehicleType,
} from '../../../data/vehicles/types';
import type { Stop, StopKind } from '../../fleet/types';
import type { RoadGraph } from '../../roads/graph';
import type { GameState, IndustryState, TileCoord, TownState } from '../../types';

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

export const MAX_HILL_POWER = 99;
export const DEFAULT_MODES = PLANNER_RULES.modeOrder;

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

export type TargetKind = 'industry' | 'town';

export interface Target {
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

export interface Lane {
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

export interface StopSite {
  stop: Stop;
  routeTile: TileCoord;
  roadConnected: boolean;
  tier: number;
}

export interface StopLookup {
  sites: StopSite[];
  failure: { reason: PlannerSkipReason; detail: string } | null;
}

export interface VehicleOption {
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

export interface PathResult {
  path: TileCoord[] | null;
  reason: 'no_path' | 'grade' | null;
}

export interface ModeEvaluation {
  routes: PlannedRoute[];
  reasons: Map<PlannerSkipReason, string>;
}

export interface LaneEvaluation {
  lane: Lane;
  candidates: PlannedRoute[];
  reasons: Map<PlannerSkipReason, string>;
}

export interface PlannerContext {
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

export const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

export function isWholeNumber(value: number): boolean {
  return Number.isInteger(value);
}

export function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

export function compareTiles(a: TileCoord, b: TileCoord): number {
  return a.y - b.y || a.x - b.x;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function minManhattanToTiles(x: number, y: number, tiles: readonly TileCoord[]): number {
  let best = Infinity;
  for (const tile of tiles) {
    const distance = Math.abs(tile.x - x) + Math.abs(tile.y - y);
    if (distance < best) best = distance;
  }
  return best;
}

export function readIndustryDef(typeId: string) {
  try {
    return getIndustry(typeId);
  } catch {
    return null;
  }
}

export function readRecipe(id: string) {
  try {
    return getRecipe(id);
  } catch {
    return null;
  }
}

export function readCargo(id: string) {
  try {
    return getCargo(id);
  } catch {
    return null;
  }
}
