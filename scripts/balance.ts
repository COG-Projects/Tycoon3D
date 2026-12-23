import { CARGO_BY_ID } from '../src/data/cargo/catalog';
import { COSTS } from '../src/data/costs';
import { DEFAULT_ROAD_SURFACE, ROAD_SURFACE_IDS } from '../src/data/roads';
import { INDUSTRY_BY_ID, INDUSTRY_CHAINS, RECIPE_BY_ID } from '../src/data/industries/catalog';
import { SETTINGS } from '../src/data/settings';
import { AIRCRAFT_VEHICLE_TYPES } from '../src/data/vehicles/aircraft';
import { runVehicleBalance } from '../src/data/vehicles/balance';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../src/data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../src/data/vehicles/ships';
import { STAGE1_VEHICLE_TYPES } from '../src/data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../src/data/vehicles/stage2';
import { VEHICLE_TRANSPORTS } from '../src/data/vehicles/types';
import type {
  AirportClass,
  BoatVehicleType,
  PlaneVehicleType,
  TransportKind,
  TruckVehicleType,
  VehicleType,
} from '../src/data/vehicles/types';
import { AIRPORT_KIND_DEFS } from '../src/sim/air/airports';
import { calculatePayment, vehicleTopSpeed, type PaymentVehicle } from '../src/sim/cargo/payments';
import { getSimCargo } from '../src/sim/cargo/types';
import { getVehicleCapacity } from '../src/sim/fleet/stats';
import { RAIL_RULES } from '../src/sim/rail/graph';
import { RAIL_STATION_RULES } from '../src/sim/rail/stations';
import {
  calculateRoadUpkeepCost,
  estimateRoadPayback,
  getRoadUpkeepPerTilePerDay,
} from '../src/sim/roads/maintenance';
import { DOCK_KIND_DEFS } from '../src/sim/water/docks';

// Balance test harness for QA-005 (amended by FLT-015 section 12 and ECO-016).
// Runs headless from the terminal and measures:
// - route payback, route cash and 5-year profit for all four transport modes,
// - chain profit and cash over five years for every industry chain,
// - mode-split lane targets from docs/design/fleet.md section 11,
// - the VEH-008 per-vehicle report dominance check (no single type wins every lane).
// No DOM, Three.js, browser or simulation loop is needed: each route uses the live
// cargo payment engine, vehicle stats, cargo rates, industry recipe throughput and the
// live build costs for roads, rail track, rail stations, docks and airports. Lane rows
// use real buyable roster types for all four modes.

export const BALANCE_YEARS = 5;
export const DAYS_PER_YEAR = 365;
export const BALANCE_DAYS = BALANCE_YEARS * DAYS_PER_YEAR;
// One game day is 20 ticks at 10 ticks per second: 2 real seconds at 1x speed.
export const REAL_SECONDS_PER_GAME_DAY = SETTINGS.ticksPerDay / SETTINGS.ticksPerSecond;
export const GAME_DAYS_PER_MINUTE = 60 / REAL_SECONDS_PER_GAME_DAY;
export const PAYBACK_WINDOW_MINUTES = { min: 5, max: 15 } as const;
// Two station stops, each with SETTINGS.stationDwellTicks of loading or unloading.
export const ROUTE_DWELL_DAYS = (2 * SETTINGS.stationDwellTicks) / SETTINGS.ticksPerDay;
// Chain links use the starter truck on a short regional run, measured with live recipes.
export const CHAIN_LINK_DISTANCE = 18;
// Live infrastructure build costs: flat rail track per tile from RAIL_RULES, one-bay rail
// station from RAIL_STATION_RULES, road and truck stop from COSTS. Boats and planes pay
// the live dock or airport cost their chosen type needs (see infrastructureForUnits).
export const BALANCE_INFRASTRUCTURE: Readonly<
  Record<TransportKind, { readonly perTile: number; readonly perStop: number }>
> = {
  truck: { perTile: COSTS.roadPerTile, perStop: COSTS.stationBuild },
  train: { perTile: RAIL_RULES.baseCost, perStop: RAIL_STATION_RULES.baseCost },
  boat: { perTile: 0, perStop: DOCK_KIND_DEFS.river_dock.baseCost },
  plane: { perTile: 0, perStop: AIRPORT_KIND_DEFS.airstrip.baseCost },
};

export const DOCK_KIND_BY_DRAFT: Readonly<Record<0 | 1 | 2, 'river_dock' | 'cargo_harbour' | 'deep_port'>> =
  Object.freeze({ 0: 'river_dock', 1: 'cargo_harbour', 2: 'deep_port' });

/** Live dock build cost for one ship draft (river dock, cargo harbour, deep port). */
export function dockCostForDraft(draft: number): number {
  const clamped = Math.min(2, Math.max(0, Math.round(draft))) as 0 | 1 | 2;
  return DOCK_KIND_DEFS[DOCK_KIND_BY_DRAFT[clamped]].baseCost;
}

/** Live airport build cost for one aircraft minimum airport class. */
export function airportCostForClass(minAirport: AirportClass): number {
  return AIRPORT_KIND_DEFS[minAirport].baseCost;
}

// Infrastructure a route needs for its units: flat per-tile cost plus the largest stop cost
// among the units (boat draft maps to a dock kind, plane minAirport maps to an airport kind).
export function infrastructureForUnits(
  transport: TransportKind,
  units: readonly VehicleType[],
): { readonly perTile: number; readonly perStop: number } {
  const base = BALANCE_INFRASTRUCTURE[transport];
  if (transport === 'boat') {
    let perStop = base.perStop;
    for (const unit of units) {
      if (unit.transport === 'boat') perStop = Math.max(perStop, dockCostForDraft(unit.draft));
    }
    return { perTile: base.perTile, perStop };
  }
  if (transport === 'plane') {
    let perStop = base.perStop;
    for (const unit of units) {
      if (unit.transport === 'plane') perStop = Math.max(perStop, airportCostForClass(unit.minAirport));
    }
    return { perTile: base.perTile, perStop };
  }
  return { perTile: base.perTile, perStop: base.perStop };
}

// Reference boat and plane profiles from the original QA-005 lanes. Kept only for callers
// that import these names; BALANCE_LANES uses real buyable types from the live rosters.
export const REFERENCE_BOAT_TYPE: BoatVehicleType = Object.freeze({
  id: 'balance_coaster',
  name: 'Coastal Freighter',
  description: 'Reference bulk and liquid coaster for long water lane balance checks.',
  transport: 'boat',
  vehicleClass: 'coaster',
  era: 1,
  introYear: 2000,
  purchaseCost: 28_000,
  runningCostPerDay: 6,
  speedTilesPerSec: 2.2,
  capacity: 80,
  draft: 1,
  reliability: 0.88,
  cargoClasses: ['bulk', 'liquid'],
  primaryColor: 0x2f6f9a,
  secondaryColor: 0xe8eef2,
  unlock: { starter: true, year: null, milestones: [], contract: null },
});

export const REFERENCE_PLANE_TYPE: PlaneVehicleType = Object.freeze({
  id: 'balance_feeder_plane',
  name: 'Feeder Plane',
  description: 'Reference fast high-value feeder aircraft for long air lane balance checks.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 45_000,
  runningCostPerDay: 20,
  speedTilesPerSec: 10,
  capacity: 40,
  range: 160,
  minAirport: 'airstrip',
  reliability: 0.93,
  cargoClasses: ['general', 'chilled', 'mail'],
  primaryColor: 0xf1ede2,
  secondaryColor: 0x2f6fb0,
  unlock: { starter: true, year: null, milestones: [], contract: null },
});

export interface LaneSpec {
  id: string;
  title: string;
  target: string;
  cargoId: string;
  distanceTiles: number;
  supplyPerDay: number;
  eligible: readonly TransportKind[];
  expectedWinner: TransportKind;
  unitsByMode: Readonly<Partial<Record<TransportKind, readonly VehicleType[]>>>;
}

export interface RouteSpec {
  id: string;
  transport: TransportKind;
  units: readonly VehicleType[];
  cargoId: string;
  distanceTiles: number;
  supplyPerDay: number;
  label?: string;
}

export interface CashSimulation {
  dailyProfit: number;
  minCash: number;
  cashAfter5Years: number;
  yearlyCash: readonly number[];
  totalRevenue: number;
  totalRunningCost: number;
  netProfit: number;
  profitable: boolean;
  cashTrap: boolean;
}

export type PaybackWindow = 'within' | 'below' | 'above' | 'never';

export interface RouteBalance {
  id: string;
  label: string;
  mode: TransportKind;
  vehicleName: string;
  vehicleIds: readonly string[];
  cargoId: string;
  distanceTiles: number;
  supplyPerDay: number;
  capacityUnits: number;
  speedTilesPerSec: number;
  roundTripDays: number;
  payloadUnits: number;
  tripsPerDay: number;
  shippedUnitsPerDay: number;
  paymentPerTrip: number;
  revenuePerDay: number;
  purchaseCost: number;
  infrastructureCost: number;
  upfrontCost: number;
  // Vehicle running cost plus daily road upkeep.
  runningCostPerDay: number;
  // Vehicle running cost alone per game day, before road upkeep.
  vehicleRunningCostPerDay: number;
  // Daily road upkeep from the retuned ECO-022 rates (zero for non-road modes).
  roadUpkeepPerDay: number;
  dailyProfit: number;
  paybackDays: number | null;
  paybackMinutes: number | null;
  paybackWindow: PaybackWindow;
  totalRevenue: number;
  totalRunningCost: number;
  profit5Years: number;
  cashAfter5Years: number;
  minCash: number;
  yearlyCash: readonly number[];
  profitable: boolean;
  cashTrap: boolean;
}

export interface ChainInput {
  id: string;
  name: string;
  links: readonly RouteSpec[];
}

export interface ChainLinkBalance {
  from: string;
  to: string;
  sourceRatePerDay: number;
  buyerDemandPerDay: number;
  flowUnitsPerDay: number;
  route: RouteBalance;
}

export interface ChainBalance {
  id: string;
  name: string;
  links: readonly ChainLinkBalance[];
  upfrontCost: number;
  revenuePerDay: number;
  // Link running costs including daily road upkeep.
  runningCostPerDay: number;
  // Daily road upkeep summed over the chain links.
  roadUpkeepPerDay: number;
  dailyProfit: number;
  paybackDays: number | null;
  paybackMinutes: number | null;
  paybackWindow: PaybackWindow;
  totalRevenue: number;
  totalRunningCost: number;
  profit5Years: number;
  cashAfter5Years: number;
  minCash: number;
  yearlyCash: readonly number[];
  profitable: boolean;
  cashTrap: boolean;
}

export interface LaneBalance {
  id: string;
  title: string;
  target: string;
  cargoId: string;
  distanceTiles: number;
  supplyPerDay: number;
  eligible: readonly TransportKind[];
  expectedWinner: TransportKind;
  rows: readonly RouteBalance[];
  winner: TransportKind | null;
  tie: boolean;
  targetIssues: readonly string[];
  targetPassed: boolean;
}

export interface BalanceOptions {
  startingCash?: number;
}

export interface ResolvedBalanceOptions {
  startingCash: number;
}

export interface BalanceResult {
  startingCash: number;
  years: number;
  days: number;
  lanes: readonly LaneBalance[];
  chains: readonly ChainBalance[];
  modeCoverage: readonly TransportKind[];
  dominance: DominanceReport;
  failures: readonly string[];
  ok: boolean;
}

// All-era best type per lane from the VEH-008 pass. A dominant vehicle is one type
// that wins every lane; the report must never name one.
export interface DominanceReport {
  readonly winners: Readonly<Record<TransportKind, string | null>>;
  readonly distinctWinners: number;
  readonly dominant: string | null;
}

export function findDominance(): DominanceReport {
  const vehicleBalance = runVehicleBalance();
  const winners: Record<TransportKind, string | null> = {
    truck: vehicleBalance.dominanceWinners.truck?.vehicleId ?? null,
    train: vehicleBalance.dominanceWinners.train?.vehicleId ?? null,
    boat: vehicleBalance.dominanceWinners.boat?.vehicleId ?? null,
    plane: vehicleBalance.dominanceWinners.plane?.vehicleId ?? null,
  };
  const ids = VEHICLE_TRANSPORTS.map((mode) => winners[mode]).filter(
    (id): id is string => id !== null,
  );
  const distinctWinners = new Set(ids).size;
  const dominant =
    ids.length === VEHICLE_TRANSPORTS.length && distinctWinners === 1 ? ids[0]! : null;
  return { winners, distinctWinners, dominant };
}

export const BALANCE_DEFAULTS: ResolvedBalanceOptions = {
  startingCash: SETTINGS.startingMoney,
};

const USAGE = `Usage: bun scripts/balance.ts [options]
Options:
  --starting-cash <n>  starting cash for each measured route or chain (default ${BALANCE_DEFAULTS.startingCash})
  --help               show this help
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertFinite(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number.`);
  }
}

function assertNonNegative(value: unknown, label: string): asserts value is number {
  assertFinite(value, label);
  if (value < 0) throw new Error(`${label} must be zero or more.`);
}

function assertPositive(value: unknown, label: string): asserts value is number {
  assertFinite(value, label);
  if (value <= 0) throw new Error(`${label} must be greater than zero.`);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatMoney(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '';
  return `${sign}$${Math.abs(rounded).toLocaleString('en-US')}`;
}

function formatSignedMoney(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '-' : '+';
  return `${sign}$${Math.abs(rounded).toLocaleString('en-US')}`;
}

function formatMinutes(value: number | null): string {
  return value === null ? 'never' : `${value.toFixed(1)} min`;
}

function formatCents(value: number): string {
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

function paybackWindowFor(minutes: number | null): PaybackWindow {
  if (minutes === null) return 'never';
  if (minutes < PAYBACK_WINDOW_MINUTES.min) return 'below';
  if (minutes > PAYBACK_WINDOW_MINUTES.max) return 'above';
  return 'within';
}

function findTruck(id: string): TruckVehicleType {
  const type = [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES].find(
    (candidate) => candidate.id === id,
  );
  if (!type) throw new Error(`Balance harness truck type missing: ${id}.`);
  return type;
}

function findShip(id: string): BoatVehicleType {
  const type = SHIP_VEHICLE_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Balance harness ship type missing: ${id}.`);
  return type;
}

function findPlane(id: string): PlaneVehicleType {
  const type = AIRCRAFT_VEHICLE_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Balance harness plane type missing: ${id}.`);
  return type;
}

function findLoco(id: string) {
  const type = RAIL_LOCO_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Balance harness locomotive type missing: ${id}.`);
  return type;
}

function findWagon(id: string) {
  const type = RAIL_WAGON_TYPES.find((candidate) => candidate.id === id);
  if (!type) throw new Error(`Balance harness wagon type missing: ${id}.`);
  return type;
}

function repeatUnit<T>(unit: T, count: number): T[] {
  return Array.from({ length: count }, () => unit);
}

const SMALL_TRUCK = findTruck('small_truck');
const QUARRY_TIPPER = findTruck('quarry_tipper');
const HEAVY_TIPPER = findTruck('heavy_tipper');
const ARCTIC_REEFER = findTruck('arctic_reefer');
const RIVER_BARGE = findShip('river_barge');
const COASTAL_COASTER = findShip('coastal_coaster');
const CARGO_TWIN = findPlane('cargo_twin');
const FREIGHT_JET = findPlane('freight_jet');
const E_TITAN = findLoco('e_titan');

const TRUCK_SHORT_UNITS: readonly VehicleType[] = Object.freeze([SMALL_TRUCK]);
const TRUCK_RAIL_UNITS: readonly VehicleType[] = Object.freeze([QUARRY_TIPPER]);
const TRUCK_WATER_UNITS: readonly VehicleType[] = Object.freeze([HEAVY_TIPPER]);
const TRUCK_AIR_UNITS: readonly VehicleType[] = Object.freeze([ARCTIC_REEFER]);
const TRAIN_SHORT_UNITS: readonly VehicleType[] = Object.freeze([
  findLoco('yard_shunter'),
  ...repeatUnit(findWagon('open_wagon'), 3),
]);
const TRAIN_RAIL_UNITS: readonly VehicleType[] = Object.freeze([
  E_TITAN,
  ...repeatUnit(findWagon('open_wagon'), E_TITAN.maxWagons),
]);
const BOAT_SHORT_UNITS: readonly VehicleType[] = Object.freeze([RIVER_BARGE]);
const BOAT_WATER_UNITS: readonly VehicleType[] = Object.freeze([COASTAL_COASTER]);
const PLANE_SHORT_UNITS: readonly VehicleType[] = Object.freeze([CARGO_TWIN]);
const PLANE_AIR_UNITS: readonly VehicleType[] = Object.freeze([FREIGHT_JET]);

// Lane targets from docs/design/fleet.md section 11:
// - Trucks win short hauls under about 30 tiles and low-volume stops.
// - Trains win long hauls over about 40 tiles with 100+ units per trip and high supply.
// - Boats win long water lanes with bulk or liquid volume.
// - Planes win high-value, urgent cargo over 60+ tiles; low-value bulk stays off planes.
export const BALANCE_LANES: readonly LaneSpec[] = Object.freeze([
  Object.freeze({
    id: 'short_haul',
    title: 'Short regional haul (18 tiles, grain)',
    target: 'trucks win short hauls under about 30 tiles and low-volume stops',
    cargoId: 'grain',
    distanceTiles: 18,
    supplyPerDay: 1.5,
    eligible: ['truck', 'train', 'boat', 'plane'],
    expectedWinner: 'truck',
    unitsByMode: {
      truck: TRUCK_SHORT_UNITS,
      train: TRAIN_SHORT_UNITS,
      boat: BOAT_SHORT_UNITS,
      plane: PLANE_SHORT_UNITS,
    },
  }),
  Object.freeze({
    id: 'long_rail_bulk',
    title: 'Long bulk rail corridor (90 tiles, coal)',
    target: 'trains win hauls over about 40 tiles with 100+ units per trip and high supply',
    cargoId: 'coal',
    distanceTiles: 90,
    // Retuned for live rail costs ($80/tile flat track, $1,800 station): the train payload
    // stays above 100 units and the lane winner pays back inside 5-15 minutes.
    supplyPerDay: 5,
    eligible: ['truck', 'train'],
    expectedWinner: 'train',
    unitsByMode: {
      truck: TRUCK_RAIL_UNITS,
      train: TRAIN_RAIL_UNITS,
    },
  }),
  Object.freeze({
    id: 'long_water_bulk',
    title: 'Long water bulk lane (95 tiles, coal)',
    target: 'boats win long water lanes and bulk volume',
    cargoId: 'coal',
    distanceTiles: 95,
    supplyPerDay: 120,
    eligible: ['truck', 'boat'],
    expectedWinner: 'boat',
    unitsByMode: {
      truck: TRUCK_WATER_UNITS,
      boat: BOAT_WATER_UNITS,
    },
  }),
  Object.freeze({
    id: 'long_air_urgent',
    title: 'Long urgent air lane (90 tiles, medicine)',
    target: 'planes win urgent high-value cargo over 60+ tiles',
    cargoId: 'medicine',
    distanceTiles: 90,
    // 1.5 medicine/day fills the jet past the truck's 20-unit payload so the real jet
    // pays back inside 5-15 minutes and beats the truck on payback and 5-year profit.
    supplyPerDay: 1.5,
    eligible: ['truck', 'plane'],
    expectedWinner: 'plane',
    unitsByMode: {
      truck: TRUCK_AIR_UNITS,
      plane: PLANE_AIR_UNITS,
    },
  }),
]);

function unitsSummary(units: readonly VehicleType[]): string {
  const counts = new Map<string, { name: string; count: number }>();
  for (const unit of units) {
    const entry = counts.get(unit.id);
    if (entry) entry.count += 1;
    else counts.set(unit.id, { name: unit.name, count: 1 });
  }
  return [...counts.values()]
    .map((entry) => (entry.count > 1 ? `${entry.name} x${entry.count}` : entry.name))
    .join(' + ');
}

function makePaymentVehicle(transport: TransportKind, units: readonly VehicleType[]): PaymentVehicle {
  if (!Array.isArray(units) || units.length === 0) {
    throw new Error('A balance route needs at least one vehicle unit.');
  }
  for (const unit of units) {
    if (unit.transport !== transport) {
      throw new Error(`Vehicle unit ${unit.id} is not a ${transport}.`);
    }
  }
  return { transport, unitTypes: units };
}

function validateRouteSpec(spec: RouteSpec): void {
  if (!isRecord(spec)) throw new Error('Route spec is missing.');
  if (typeof spec.id !== 'string' || spec.id.trim().length === 0) {
    throw new Error('Route spec needs an id.');
  }
  if (typeof spec.transport !== 'string' || !(VEHICLE_TRANSPORTS as readonly string[]).includes(spec.transport)) {
    throw new Error(`Route ${spec.id} has unknown transport: ${String(spec.transport)}.`);
  }
  if (!Array.isArray(spec.units) || spec.units.length === 0) {
    throw new Error(`Route ${spec.id} needs at least one vehicle unit.`);
  }
  if (typeof spec.cargoId !== 'string' || !CARGO_BY_ID.has(spec.cargoId)) {
    throw new Error(`Route ${spec.id} has unknown cargo: ${String(spec.cargoId)}.`);
  }
  assertPositive(spec.distanceTiles, `Route ${spec.id} distanceTiles`);
  assertNonNegative(spec.supplyPerDay, `Route ${spec.id} supplyPerDay`);
}

/** Cash, revenue and profit for one route or chain over five years (1825 days). */
export function simulateFiveYearCash(
  startingCash: number,
  upfrontCost: number,
  revenuePerDay: number,
  runningCostPerDay: number,
): CashSimulation {
  assertNonNegative(startingCash, 'startingCash');
  assertNonNegative(upfrontCost, 'upfrontCost');
  assertNonNegative(revenuePerDay, 'revenuePerDay');
  assertNonNegative(runningCostPerDay, 'runningCostPerDay');
  const dailyProfit = revenuePerDay - runningCostPerDay;
  let cash = startingCash - upfrontCost;
  let minCash = cash;
  let totalRevenue = 0;
  let totalRunningCost = 0;
  const yearlyCash: number[] = [];
  for (let day = 1; day <= BALANCE_DAYS; day++) {
    cash += dailyProfit;
    totalRevenue += revenuePerDay;
    totalRunningCost += runningCostPerDay;
    if (cash < minCash) minCash = cash;
    if (day % DAYS_PER_YEAR === 0) yearlyCash.push(cash);
  }
  const netProfit = totalRevenue - totalRunningCost - upfrontCost;
  return {
    dailyProfit,
    minCash,
    cashAfter5Years: cash,
    yearlyCash,
    totalRevenue,
    totalRunningCost,
    netProfit,
    profitable: netProfit > 0,
    cashTrap: minCash < 0,
  };
}

/** Measure one lane route: payback, 5-year profit and cash for its vehicle set. */
export function measureRoute(spec: RouteSpec, startingCash: number = BALANCE_DEFAULTS.startingCash): RouteBalance {
  validateRouteSpec(spec);
  assertNonNegative(startingCash, 'startingCash');
  const paymentVehicle = makePaymentVehicle(spec.transport, spec.units);
  const fuel = getSimCargo(spec.cargoId);
  const speedTilesPerSec = vehicleTopSpeed(paymentVehicle);
  const capacityUnits = spec.units.reduce((total, unit) => total + getVehicleCapacity(unit), 0);
  if (capacityUnits <= 0) {
    throw new Error(`Route ${spec.id} vehicle set cannot carry cargo (capacity 0).`);
  }
  const roundTripDays = spec.distanceTiles / speedTilesPerSec + ROUTE_DWELL_DAYS;
  const supplyPerTrip = spec.supplyPerDay * roundTripDays;
  const payloadUnits = Math.max(0, Math.floor(Math.min(capacityUnits, supplyPerTrip) + 1e-9));
  const tripsPerDay = 1 / roundTripDays;
  const tripTicks = Math.max(1, Math.round((spec.distanceTiles / speedTilesPerSec) * SETTINGS.ticksPerSecond));
  const paymentPerTrip =
    payloadUnits > 0
      ? calculatePayment({
          cargoId: fuel.id,
          amount: payloadUnits,
          distanceTiles: spec.distanceTiles,
          tripTicks,
          ageTicks: tripTicks,
          vehicle: paymentVehicle,
        }).payment
      : 0;
  const shippedUnitsPerDay = payloadUnits * tripsPerDay;
  const revenuePerDay = paymentPerTrip * tripsPerDay;
  const purchaseCost = spec.units.reduce((total, unit) => total + unit.purchaseCost, 0);
  const infrastructure = infrastructureForUnits(spec.transport, spec.units);
  const infrastructureCost = spec.distanceTiles * infrastructure.perTile + 2 * infrastructure.perStop;
  const upfrontCost = purchaseCost + infrastructureCost;
  const vehicleRunningCostPerDay = spec.units.reduce(
    (total, unit) => total + unit.runningCostPerDay,
    0,
  );
  // Road modes pay daily upkeep on their lane tiles at the retuned ECO-022 rates; other
  // modes run no road tiles and pay none. The payback helper applies the same upkeep
  // numbers as the maintenance module and the live day-rollover charge.
  const roadTiles = spec.transport === 'truck' ? spec.distanceTiles : 0;
  const paybackQuote = estimateRoadPayback({
    upfrontCost,
    revenuePerDay,
    runningCostPerDay: vehicleRunningCostPerDay,
    roadTiles,
    surface: DEFAULT_ROAD_SURFACE,
  });
  const roadUpkeepPerDay = paybackQuote.upkeepPerDay;
  const runningCostPerDay = vehicleRunningCostPerDay + roadUpkeepPerDay;
  const cash = simulateFiveYearCash(startingCash, upfrontCost, revenuePerDay, runningCostPerDay);
  const paybackDays = cash.dailyProfit > 0 ? upfrontCost / cash.dailyProfit : null;
  const paybackMinutes = paybackDays === null ? null : paybackDays / GAME_DAYS_PER_MINUTE;
  return {
    id: spec.id,
    label: spec.label ?? spec.id,
    mode: spec.transport,
    vehicleName: unitsSummary(spec.units),
    vehicleIds: spec.units.map((unit) => unit.id),
    cargoId: spec.cargoId,
    distanceTiles: spec.distanceTiles,
    supplyPerDay: spec.supplyPerDay,
    capacityUnits,
    speedTilesPerSec,
    roundTripDays,
    payloadUnits,
    tripsPerDay,
    shippedUnitsPerDay,
    paymentPerTrip,
    revenuePerDay,
    purchaseCost,
    infrastructureCost,
    upfrontCost,
    runningCostPerDay,
    vehicleRunningCostPerDay,
    roadUpkeepPerDay,
    dailyProfit: cash.dailyProfit,
    paybackDays,
    paybackMinutes,
    paybackWindow: paybackWindowFor(paybackMinutes),
    totalRevenue: cash.totalRevenue,
    totalRunningCost: cash.totalRunningCost,
    profit5Years: cash.netProfit,
    cashAfter5Years: cash.cashAfter5Years,
    minCash: cash.minCash,
    yearlyCash: cash.yearlyCash,
    profitable: cash.profitable,
    cashTrap: cash.cashTrap,
  };
}

function recipeOutputRate(industryId: string, cargoId: string): number {
  const industry = INDUSTRY_BY_ID.get(industryId);
  if (!industry) throw new Error(`Unknown industry in chain: ${industryId}.`);
  let rate = 0;
  for (const recipeId of industry.recipeIds) {
    const recipe = RECIPE_BY_ID.get(recipeId);
    if (!recipe) continue;
    for (const output of recipe.outputs) {
      if (output.cargoId === cargoId) rate += output.amount * recipe.batchesPerDay;
    }
    for (const output of recipe.byproducts) {
      if (output.cargoId === cargoId) rate += output.amount * recipe.batchesPerDay;
    }
  }
  return rate;
}

function recipeInputDemand(industryId: string, cargoId: string): number {
  const industry = INDUSTRY_BY_ID.get(industryId);
  if (!industry) throw new Error(`Unknown industry in chain: ${industryId}.`);
  let demand = 0;
  for (const recipeId of industry.recipeIds) {
    const recipe = RECIPE_BY_ID.get(recipeId);
    if (!recipe) continue;
    for (const input of recipe.inputs) {
      if (input.cargoId === cargoId) demand += input.amount * recipe.batchesPerDay;
    }
  }
  return demand;
}

/** Measure a chain from route specs, summing its links into one 5-year cash profile. */
export function measureChain(
  chain: ChainInput,
  startingCash: number = BALANCE_DEFAULTS.startingCash,
): ChainBalance {
  if (!isRecord(chain)) throw new Error('Chain input is missing.');
  if (typeof chain.id !== 'string' || chain.id.trim().length === 0) {
    throw new Error('Chain input needs an id.');
  }
  if (typeof chain.name !== 'string' || chain.name.trim().length === 0) {
    throw new Error(`Chain ${chain.id} needs a name.`);
  }
  if (!Array.isArray(chain.links) || chain.links.length === 0) {
    throw new Error(`Chain ${chain.id} needs at least one link.`);
  }
  assertNonNegative(startingCash, 'startingCash');
  const links: ChainLinkBalance[] = [];
  let upfrontCost = 0;
  let revenuePerDay = 0;
  let runningCostPerDay = 0;
  let roadUpkeepPerDay = 0;
  for (const spec of chain.links) {
    const link = spec as RouteSpec & { from?: string; to?: string };
    const route = measureRoute(spec, startingCash);
    const sourceRatePerDay =
      typeof link.from === 'string' ? recipeOutputRate(link.from, spec.cargoId) : spec.supplyPerDay;
    const buyerDemandPerDay =
      typeof link.to === 'string' ? recipeInputDemand(link.to, spec.cargoId) : spec.supplyPerDay;
    links.push({
      from: link.from ?? '',
      to: link.to ?? '',
      sourceRatePerDay,
      buyerDemandPerDay,
      flowUnitsPerDay: route.shippedUnitsPerDay,
      route,
    });
    upfrontCost += route.upfrontCost;
    revenuePerDay += route.revenuePerDay;
    runningCostPerDay += route.runningCostPerDay;
    roadUpkeepPerDay += route.roadUpkeepPerDay;
  }
  const cash = simulateFiveYearCash(startingCash, upfrontCost, revenuePerDay, runningCostPerDay);
  const paybackDays = cash.dailyProfit > 0 ? upfrontCost / cash.dailyProfit : null;
  const paybackMinutes = paybackDays === null ? null : paybackDays / GAME_DAYS_PER_MINUTE;
  return {
    id: chain.id,
    name: chain.name,
    links,
    upfrontCost,
    revenuePerDay,
    runningCostPerDay,
    roadUpkeepPerDay,
    dailyProfit: cash.dailyProfit,
    paybackDays,
    paybackMinutes,
    paybackWindow: paybackWindowFor(paybackMinutes),
    totalRevenue: cash.totalRevenue,
    totalRunningCost: cash.totalRunningCost,
    profit5Years: cash.netProfit,
    cashAfter5Years: cash.cashAfter5Years,
    minCash: cash.minCash,
    yearlyCash: cash.yearlyCash,
    profitable: cash.profitable,
    cashTrap: cash.cashTrap,
  };
}

// Build the default chain inputs from the industry catalog: each link carries the
// minimum of source recipe output and buyer recipe demand, so throughput comes from data.
export function buildCatalogChainInputs(): ChainInput[] {
  return INDUSTRY_CHAINS.map((chain) => {
    const links: Array<RouteSpec & { from: string; to: string }> = chain.links.map((link) => {
      const sourceRate = recipeOutputRate(link.from, link.cargoId);
      const buyerDemand = recipeInputDemand(link.to, link.cargoId);
      const flow = Math.min(sourceRate, buyerDemand);
      if (!Number.isFinite(flow) || flow <= 0) {
        throw new Error(
          `Chain ${chain.id} link ${link.from}->${link.to} (${link.cargoId}) has no recipe flow.`,
        );
      }
      return {
        id: `${chain.id}:${link.from}->${link.to}:${link.cargoId}`,
        transport: 'truck' as const,
        units: [SMALL_TRUCK],
        cargoId: link.cargoId,
        distanceTiles: CHAIN_LINK_DISTANCE,
        supplyPerDay: flow,
        label: `${link.from} -> ${link.to}`,
        from: link.from,
        to: link.to,
      };
    });
    return { id: chain.id, name: chain.name, links };
  });
}

function laneTargetIssues(
  spec: LaneSpec,
  rows: readonly RouteBalance[],
  winner: TransportKind | null,
  tie: boolean,
): string[] {
  const issues: string[] = [];
  for (const mode of spec.eligible) {
    if (!rows.some((row) => row.mode === mode)) {
      issues.push(`no route measured for eligible mode ${mode}`);
    }
  }
  if (rows.length === 0 || winner === null) {
    issues.push('no route rows were measured');
    return issues;
  }
  if (tie) issues.push('tie for best 5-year profit');
  if (winner !== spec.expectedWinner) {
    issues.push(`expected ${spec.expectedWinner} to win, got ${winner}`);
  }
  const winnerRow = rows.find((row) => row.mode === winner);
  if (winnerRow && winnerRow.paybackWindow !== 'within') {
    issues.push(
      `winner ${winner} payback ${formatMinutes(winnerRow.paybackMinutes)} is outside the ${PAYBACK_WINDOW_MINUTES.min}-${PAYBACK_WINDOW_MINUTES.max} min target`,
    );
  }
  return issues;
}

/** Measure every eligible mode on a lane and evaluate its section 11 target. */
export function measureLane(spec: LaneSpec, startingCash: number = BALANCE_DEFAULTS.startingCash): LaneBalance {
  assertNonNegative(startingCash, 'startingCash');
  const rows: RouteBalance[] = [];
  for (const mode of spec.eligible) {
    const units = spec.unitsByMode[mode];
    if (!units) throw new Error(`Lane ${spec.id} needs vehicle units for mode ${mode}.`);
    rows.push(
      measureRoute(
        {
          id: `${spec.id}:${mode}`,
          transport: mode,
          units,
          cargoId: spec.cargoId,
          distanceTiles: spec.distanceTiles,
          supplyPerDay: spec.supplyPerDay,
          label: spec.title,
        },
        startingCash,
      ),
    );
  }
  const ranked = [...rows].sort(
    (a, b) => b.profit5Years - a.profit5Years || a.mode.localeCompare(b.mode),
  );
  const top = ranked[0] ?? null;
  const second = ranked[1] ?? null;
  const tie = top !== null && second !== null && Math.abs(top.profit5Years - second.profit5Years) <= 1e-6;
  const winner = top?.mode ?? null;
  const issues = laneTargetIssues(spec, rows, winner, tie);
  return {
    id: spec.id,
    title: spec.title,
    target: spec.target,
    cargoId: spec.cargoId,
    distanceTiles: spec.distanceTiles,
    supplyPerDay: spec.supplyPerDay,
    eligible: [...spec.eligible],
    expectedWinner: spec.expectedWinner,
    rows,
    winner,
    tie,
    targetIssues: issues,
    targetPassed: issues.length === 0,
  };
}

/** Collect failures for unprofitable chains, cash traps, lane targets and mode coverage. */
export function findBalanceFailures(
  chains: readonly ChainBalance[],
  lanes: readonly LaneBalance[],
): string[] {
  const failures: string[] = [];
  for (const chain of chains) {
    if (!chain.profitable || chain.profit5Years <= 0) {
      failures.push(
        `unprofitable chain ${chain.id} (${chain.name}): 5-year profit ${formatMoney(chain.profit5Years)}`,
      );
    }
    if (chain.cashTrap || chain.minCash < -1e-9) {
      failures.push(
        `cash trap in chain ${chain.id} (${chain.name}): cash reaches ${formatMoney(chain.minCash)} below $0 (after 5 years ${formatMoney(chain.cashAfter5Years)})`,
      );
    }
  }
  for (const lane of lanes) {
    for (const issue of lane.targetIssues) {
      failures.push(`lane ${lane.id} target missed: ${issue}`);
    }
  }
  const rowModes = new Set<TransportKind>();
  for (const lane of lanes) {
    for (const row of lane.rows) rowModes.add(row.mode);
  }
  const expectedWinners = new Set(lanes.map((lane) => lane.expectedWinner));
  const actualWinners = new Set(
    lanes.map((lane) => lane.winner).filter((mode): mode is TransportKind => mode !== null),
  );
  for (const mode of VEHICLE_TRANSPORTS) {
    if (!rowModes.has(mode)) {
      failures.push(`mode coverage missing: no lane route rows for ${mode}`);
    }
    if (!expectedWinners.has(mode)) {
      failures.push(`mode coverage missing: no lane target has ${mode} as expected winner`);
    }
    if (!actualWinners.has(mode)) {
      failures.push(`mode split failed: ${mode} wins no lane`);
    }
  }
  return failures;
}

export function resolveBalanceOptions(options: BalanceOptions = {}): ResolvedBalanceOptions {
  if (!isRecord(options)) throw new Error('Balance options must be an object.');
  const startingCash = options.startingCash ?? BALANCE_DEFAULTS.startingCash;
  assertNonNegative(startingCash, 'startingCash');
  return { startingCash };
}

/** Run the full balance harness: lanes, chains, 5-year cash and failures. */
export function runBalance(options: BalanceOptions = {}): BalanceResult {
  const { startingCash } = resolveBalanceOptions(options);
  const lanes = BALANCE_LANES.map((spec) => measureLane(spec, startingCash));
  const chains = buildCatalogChainInputs().map((chain) => measureChain(chain, startingCash));
  const dominance = findDominance();
  const failures = findBalanceFailures(chains, lanes);
  if (dominance.dominant !== null) {
    failures.push(`dominant vehicle: ${dominance.dominant} wins every lane`);
  }
  const modeCoverage = VEHICLE_TRANSPORTS.filter((mode) =>
    lanes.some((lane) => lane.rows.some((row) => row.mode === mode)),
  );
  return {
    startingCash,
    years: BALANCE_YEARS,
    days: BALANCE_DAYS,
    lanes,
    chains,
    modeCoverage,
    dominance,
    failures,
    ok: failures.length === 0,
  };
}

function laneRowLine(row: RouteBalance): string {
  const payback =
    row.paybackMinutes === null
      ? 'never'
      : `${row.paybackMinutes.toFixed(1)} min (${(row.paybackDays ?? 0).toFixed(0)} d)`;
  const units = `${row.payloadUnits}/${row.capacityUnits} units x ${row.tripsPerDay.toFixed(3)} trips/day`;
  return [
    `    ${row.mode.padEnd(5)} ${row.vehicleName}`,
    `upfront ${formatMoney(row.upfrontCost)}`.padEnd(18),
    `upkeep ${formatCents(row.roadUpkeepPerDay)}/day`.padEnd(20),
    `route payback ${payback}`.padEnd(30),
    `5y profit ${formatSignedMoney(row.profit5Years)}`.padEnd(24),
    `cash 5y ${formatMoney(row.cashAfter5Years)}`.padEnd(20),
    `${units} (${row.cargoId}, ${row.distanceTiles} tiles)`,
  ].join(' | ');
}

function chainLine(chain: ChainBalance): string {
  const payback =
    chain.paybackMinutes === null
      ? 'never'
      : `${chain.paybackMinutes.toFixed(1)} min (${(chain.paybackDays ?? 0).toFixed(0)} d)`;
  const status = chain.profitable && !chain.cashTrap ? 'PASS' : 'FAIL';
  return [
    `  ${chain.id.padEnd(14)} ${String(chain.links.length).padStart(1)} link(s)`.padEnd(24),
    `upfront ${formatMoney(chain.upfrontCost)}`.padEnd(18),
    `upkeep ${formatCents(chain.roadUpkeepPerDay)}/day`.padEnd(20),
    `payback ${payback}`.padEnd(26),
    `5y chain profit ${formatSignedMoney(chain.profit5Years)}`.padEnd(30),
    `5y cash ${formatMoney(chain.cashAfter5Years)}`.padEnd(22),
    `min cash ${formatMoney(chain.minCash)}`.padEnd(20),
    status,
  ].join(' | ');
}

/** Format the harness result as a readable terminal report. */
export function formatBalanceReport(result: BalanceResult): string {
  const lines: string[] = [];
  lines.push(
    `Balance harness (${result.years}-year horizon, ${result.days} game days, starting cash ${formatMoney(result.startingCash)})`,
  );
  // Road upkeep numbers come from the maintenance helper, so the report and the module agree.
  const shortLane = result.lanes.find((lane) => lane.id === 'short_haul');
  const dirtLaneTiles = shortLane?.distanceTiles ?? 0;
  lines.push(
    `Road upkeep rates (retuned, per tile per day): ${ROAD_SURFACE_IDS.map(
      (surface) => `${surface} ${formatCents(getRoadUpkeepPerTilePerDay(surface))}`,
    ).join(', ')} | ${dirtLaneTiles}-tile dirt lane ${formatCents(calculateRoadUpkeepCost({ dirt: dirtLaneTiles }, 1))}/day`,
  );
  lines.push('');
  lines.push('Route lanes (route payback = upfront / daily net):');
  for (const lane of result.lanes) {
    lines.push(
      `  ${lane.id}: ${lane.title} | cargo ${lane.cargoId} | supply ${lane.supplyPerDay}/day | eligible ${lane.eligible.join(', ')}`,
    );
    lines.push(`    target: ${lane.target} (expected winner: ${lane.expectedWinner})`);
    for (const row of lane.rows) lines.push(laneRowLine(row));
    lines.push(
      `    winner: ${lane.winner ?? 'none'} | target ${lane.targetPassed ? 'PASS' : 'FAIL'}${
        lane.targetIssues.length > 0 ? ` (${lane.targetIssues.join('; ')})` : ''
      }`,
    );
  }
  lines.push('');
  lines.push('Industry chains (platform recipe throughput, starter truck links, 5-year cash):');
  for (const chain of result.chains) {
    lines.push(chainLine(chain));
    const cashTrail = chain.yearlyCash
      .map((value, index) => `y${index + 1} ${formatMoney(value)}`)
      .join(' -> ');
    lines.push(
      `      revenue/day ${formatMoney(chain.revenuePerDay)}, running/day ${formatMoney(chain.runningCostPerDay)}, net/day ${formatSignedMoney(chain.dailyProfit)}, cash trail ${cashTrail}`,
    );
  }
  lines.push('');
  lines.push(`Mode coverage: ${result.modeCoverage.join(', ') || 'none'}`);
  const dominanceWinners = VEHICLE_TRANSPORTS.map(
    (mode) => `${mode} ${result.dominance.winners[mode] ?? 'none'}`,
  ).join(', ');
  lines.push(
    `Dominant vehicle: ${result.dominance.dominant ?? 'none'} (${result.dominance.distinctWinners} distinct lane winners: ${dominanceWinners})`,
  );
  if (result.failures.length === 0) {
    lines.push('Failures: none');
  } else {
    lines.push(`Failures (${result.failures.length}):`);
    for (const failure of result.failures) lines.push(`  FAIL ${failure}`);
  }
  return lines.join('\n');
}

export function parseBalanceArgs(args: readonly string[]): ResolvedBalanceOptions {
  const options = { ...BALANCE_DEFAULTS };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg !== '--starting-cash') {
      throw new Error(`Unknown option: ${arg}`);
    }
    const value = args[++i];
    if (value === undefined) throw new Error(`${arg} needs a value.`);
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`${arg} must be a non-negative number.`);
    }
    options.startingCash = parsed;
  }
  return resolveBalanceOptions(options);
}

export function main(args: readonly string[] = Bun.argv.slice(2)): number {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE.trimEnd());
    return 0;
  }
  try {
    const options = parseBalanceArgs(args);
    const result = runBalance(options);
    console.log(formatBalanceReport(result));
    if (!result.ok) {
      for (const failure of result.failures) console.error(failure);
      return 1;
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    console.error(USAGE.trimEnd());
    return 1;
  }
}

if (import.meta.main) {
  const code = main();
  if (code !== 0) process.exitCode = code;
}
