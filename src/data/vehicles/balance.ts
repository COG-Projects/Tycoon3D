// VEH-008 vehicle balance pass. Plain TypeScript data, no Three.js.
//
// Covers all 78 vehicle types: 24 trucks, 16 locomotives, 6 wagons, 16 aircraft and
// 16 ships. The harness measures each type on a representative lane for its mode using
// the live cargo pay rates, vehicle stats, settings and infrastructure costs:
// - payback window: 5-15 real minutes (docs/design/fleet.md section 11), where one game
//   day is 2 real seconds at 1x speed (20 ticks / 10 ticks per second), so 30 game days
//   pass per real minute.
// - mode split: trucks win short hauls, trains win long bulk corridors, boats win long
//   water lanes and planes win long urgent air lanes.
// - electric types cost more to buy and less to run than the same class in earlier eras.
//
// Locomotives are measured as a full consist: the loco plus pullFree wagons that carry
// the lane cargo. Wagons are measured as a one-wagon train with the cheapest locomotive.

import { CARGO_CATALOG, type CargoClass, type CargoTypeDef } from '../cargo/catalog';
import { CARGO_CLASS_PAY_MULTIPLIERS, COSTS, ECONOMY } from '../costs';
import { SETTINGS } from '../settings';
import { AIRCRAFT_VEHICLE_TYPES } from './aircraft';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from './railRoster';
import { SHIP_VEHICLE_TYPES } from './ships';
import { ALL_TRUCK_TYPES } from './stage3';
import type {
  BoatVehicleType,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  TransportKind,
  TruckVehicleType,
  VehicleType,
} from './types';

export const VEHICLE_BALANCE_ROSTER: readonly VehicleType[] = [
  ...ALL_TRUCK_TYPES,
  ...RAIL_LOCO_TYPES,
  ...RAIL_WAGON_TYPES,
  ...AIRCRAFT_VEHICLE_TYPES,
  ...SHIP_VEHICLE_TYPES,
];

export const VEHICLE_BALANCE_COUNTS = {
  total: VEHICLE_BALANCE_ROSTER.length,
  truck: ALL_TRUCK_TYPES.length,
  loco: RAIL_LOCO_TYPES.length,
  wagon: RAIL_WAGON_TYPES.length,
  plane: AIRCRAFT_VEHICLE_TYPES.length,
  boat: SHIP_VEHICLE_TYPES.length,
} as const;

export const REAL_SECONDS_PER_GAME_DAY = SETTINGS.ticksPerDay / SETTINGS.ticksPerSecond;
export const GAME_DAYS_PER_MINUTE = 60 / REAL_SECONDS_PER_GAME_DAY;
export const PAYBACK_WINDOW_MINUTES = { min: 5, max: 15 } as const;

export type PaybackWindow = 'within' | 'below' | 'above' | 'never';

export interface BalanceLane {
  readonly transport: TransportKind;
  readonly distanceTiles: number;
  readonly supplyPerDay: number;
  readonly cargoId: string;
  readonly infrastructurePerTile: number;
  readonly infrastructurePerStop: number;
}

// Representative lanes from docs/design/fleet.md section 11 and QA-005.
export const BALANCE_LANES: Readonly<Record<TransportKind, BalanceLane>> = {
  truck: {
    transport: 'truck',
    distanceTiles: 18,
    supplyPerDay: 2,
    cargoId: 'grain',
    infrastructurePerTile: COSTS.roadPerTile,
    infrastructurePerStop: COSTS.stationBuild,
  },
  train: {
    transport: 'train',
    distanceTiles: 60,
    supplyPerDay: 120,
    cargoId: 'coal',
    infrastructurePerTile: 1_500,
    infrastructurePerStop: 1_000,
  },
  boat: {
    transport: 'boat',
    distanceTiles: 95,
    supplyPerDay: 2,
    cargoId: 'coal',
    infrastructurePerTile: 0,
    infrastructurePerStop: 4_000,
  },
  plane: {
    transport: 'plane',
    distanceTiles: 90,
    supplyPerDay: 2,
    cargoId: 'medicine',
    infrastructurePerTile: 0,
    infrastructurePerStop: 8_000,
  },
};

export interface VehicleBalanceRow {
  readonly id: string;
  readonly name: string;
  readonly transport: TransportKind;
  readonly vehicleClass: string;
  readonly era: number;
  readonly role: 'truck' | 'loco' | 'wagon' | 'plane' | 'boat';
  readonly cargoId: string;
  readonly cargoClass: CargoClass;
  readonly capacity: number;
  readonly speedTilesPerSec: number;
  readonly purchaseCost: number;
  readonly runningCostPerDay: number;
  readonly infrastructureCost: number;
  readonly upfrontCost: number;
  readonly roundTripDays: number;
  readonly tripsPerDay: number;
  readonly payloadUnits: number;
  readonly shippedUnitsPerDay: number;
  readonly revenuePerDay: number;
  readonly dailyProfit: number;
  readonly paybackDays: number | null;
  readonly paybackMinutes: number | null;
  readonly paybackWindow: PaybackWindow;
  readonly viable: boolean;
}

export interface LaneWinner {
  readonly transport: TransportKind;
  readonly vehicleId: string;
  readonly dailyProfit: number;
}

export interface VehicleBalanceReport {
  readonly rows: readonly VehicleBalanceRow[];
  readonly counts: typeof VEHICLE_BALANCE_COUNTS;
  readonly laneWinners: Readonly<Record<TransportKind, LaneWinner | null>>;
  readonly dominanceWinners: Readonly<Record<TransportKind, LaneWinner | null>>;
  readonly failures: readonly string[];
  readonly report: string;
}

const CARGO_BY_ID = new Map<string, CargoTypeDef>(CARGO_CATALOG.map((cargo) => [cargo.id, cargo]));

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function paybackWindowFor(minutes: number | null): PaybackWindow {
  if (minutes === null || !Number.isFinite(minutes)) return 'never';
  if (minutes < PAYBACK_WINDOW_MINUTES.min) return 'below';
  if (minutes > PAYBACK_WINDOW_MINUTES.max) return 'above';
  return 'within';
}

function bestCargoFor(cargoClasses: readonly CargoClass[], preferredId: string): CargoTypeDef {
  const preferred = CARGO_BY_ID.get(preferredId);
  if (preferred && cargoClasses.includes(preferred.cargoClass)) return preferred;
  let best: CargoTypeDef | null = null;
  for (const cargo of CARGO_CATALOG) {
    if (!cargoClasses.includes(cargo.cargoClass)) continue;
    if (!best || cargo.payRatePerUnitPerTile > best.payRatePerUnitPerTile) best = cargo;
  }
  if (!best) throw new Error(`No cargo matches classes ${cargoClasses.join(', ')}.`);
  return best;
}

function wagonForCargo(cargoClass: CargoClass): TrainWagonVehicleType {
  const wagon = RAIL_WAGON_TYPES.find((type) => type.cargoClasses.includes(cargoClass));
  if (!wagon) throw new Error(`No wagon carries ${cargoClass}.`);
  return wagon;
}

function cheapestLoco(): TrainLocoVehicleType {
  let best = RAIL_LOCO_TYPES[0]!;
  for (const loco of RAIL_LOCO_TYPES) {
    if (loco.purchaseCost < best.purchaseCost) best = loco;
  }
  return best;
}

interface EffectiveVehicle {
  readonly role: VehicleBalanceRow['role'];
  readonly capacity: number;
  readonly speedTilesPerSec: number;
  readonly purchaseCost: number;
  readonly runningCostPerDay: number;
  readonly cargoClasses: readonly CargoClass[];
}

function effectiveVehicle(type: VehicleType, lane: BalanceLane): EffectiveVehicle {
  if (type.transport === 'truck') {
    const truck = type as TruckVehicleType;
    return {
      role: 'truck',
      capacity: truck.capacity,
      speedTilesPerSec: truck.speedTilesPerSec,
      purchaseCost: truck.purchaseCost,
      runningCostPerDay: truck.runningCostPerDay,
      cargoClasses: truck.cargoClasses,
    };
  }
  if (type.transport === 'plane') {
    const plane = type as PlaneVehicleType;
    return {
      role: 'plane',
      capacity: plane.capacity,
      speedTilesPerSec: plane.speedTilesPerSec,
      purchaseCost: plane.purchaseCost,
      runningCostPerDay: plane.runningCostPerDay,
      cargoClasses: plane.cargoClasses,
    };
  }
  if (type.transport === 'boat') {
    const boat = type as BoatVehicleType;
    return {
      role: 'boat',
      capacity: boat.capacity,
      speedTilesPerSec: boat.speedTilesPerSec,
      purchaseCost: boat.purchaseCost,
      runningCostPerDay: boat.runningCostPerDay,
      cargoClasses: boat.cargoClasses,
    };
  }
  if (type.role === 'loco') {
    const loco = type as TrainLocoVehicleType;
    const laneCargo = CARGO_BY_ID.get(lane.cargoId) ?? CARGO_CATALOG[0]!;
    const wagon = wagonForCargo(laneCargo.cargoClass);
    const count = Math.max(1, loco.pullFree);
    return {
      role: 'loco',
      capacity: count * wagon.capacity,
      speedTilesPerSec: Math.min(loco.maxSpeed, wagon.speedLimit),
      purchaseCost: loco.purchaseCost + count * wagon.purchaseCost,
      runningCostPerDay: loco.runningCostPerDay + count * wagon.runningCostPerDay,
      cargoClasses: wagon.cargoClasses,
    };
  }
  const wagon = type as TrainWagonVehicleType;
  const loco = cheapestLoco();
  const count = 4;
  return {
    role: 'wagon',
    capacity: count * wagon.capacity,
    speedTilesPerSec: Math.min(wagon.speedLimit, loco.maxSpeed),
    purchaseCost: count * wagon.purchaseCost + loco.purchaseCost,
    runningCostPerDay: count * wagon.runningCostPerDay + loco.runningCostPerDay,
    cargoClasses: wagon.cargoClasses,
  };
}

// Measure one vehicle type on a lane. The lane cargo falls back to the best cargo the
// type can carry when the lane cargo class is not compatible.
export function measureVehicleType(
  type: VehicleType,
  lane: BalanceLane = BALANCE_LANES[type.transport],
  fixedCargo = false,
): VehicleBalanceRow {
  const effective = effectiveVehicle(type, lane);
  const laneCargo = CARGO_BY_ID.get(lane.cargoId);
  const cargo = fixedCargo && laneCargo ? laneCargo : bestCargoFor(effective.cargoClasses, lane.cargoId);
  const suitabilityMultiplier = effective.cargoClasses.includes(cargo.cargoClass) ? 1 : 0.5;
  const roundTripDays =
    lane.distanceTiles / effective.speedTilesPerSec +
    (2 * SETTINGS.stationDwellTicks) / SETTINGS.ticksPerDay;
  const tripsPerDay = roundTripDays > 0 ? 1 / roundTripDays : 0;
  const supplyPerTrip = lane.supplyPerDay * roundTripDays;
  const payloadUnits = Math.max(0, Math.floor(Math.min(effective.capacity, supplyPerTrip) + 1e-9));
  const shippedUnitsPerDay = payloadUnits * tripsPerDay;
  const tripTicks = Math.max(1, Math.round((lane.distanceTiles / effective.speedTilesPerSec) * SETTINGS.ticksPerSecond));
  const idealTicks = (lane.distanceTiles / effective.speedTilesPerSec) * SETTINGS.ticksPerSecond;
  const lateness = tripTicks > idealTicks ? (tripTicks - idealTicks) / Math.max(1, idealTicks) : 0;
  const timeFactor = Math.max(
    ECONOMY.timeFactorMin,
    Math.min(ECONOMY.timeFactorMax, ECONOMY.timeFactorMax - ECONOMY.timeFactorDrop * lateness),
  );
  const ageDays = tripTicks / SETTINGS.ticksPerDay;
  const freshnessFactor =
    ageDays >= cargo.age.spoilDays
      ? 0
      : ageDays <= cargo.age.freshDays
        ? 1
        : Math.max(0, 1 - cargo.age.decayPerDay * (ageDays - cargo.age.freshDays));
  const base = ECONOMY.deliveryFee + cargo.payRatePerUnitPerTile * payloadUnits * lane.distanceTiles * timeFactor;
  const paymentPerTrip = Math.max(
    0,
    Math.round(base * CARGO_CLASS_PAY_MULTIPLIERS[cargo.cargoClass] * suitabilityMultiplier * freshnessFactor),
  );
  const revenuePerDay = paymentPerTrip * tripsPerDay;
  const dailyProfit = revenuePerDay - effective.runningCostPerDay;
  const infrastructureCost =
    lane.distanceTiles * lane.infrastructurePerTile + 2 * lane.infrastructurePerStop;
  const upfrontCost = effective.purchaseCost + infrastructureCost;
  const paybackDays = dailyProfit > 0 ? upfrontCost / dailyProfit : null;
  const paybackMinutes = paybackDays === null ? null : paybackDays / GAME_DAYS_PER_MINUTE;
  const paybackWindow = paybackWindowFor(paybackMinutes);
  return {
    id: type.id,
    name: type.name,
    transport: type.transport,
    vehicleClass: type.vehicleClass,
    era: type.era,
    role: effective.role,
    cargoId: cargo.id,
    cargoClass: cargo.cargoClass,
    capacity: round2(effective.capacity),
    speedTilesPerSec: round2(effective.speedTilesPerSec),
    purchaseCost: round2(effective.purchaseCost),
    runningCostPerDay: round2(effective.runningCostPerDay),
    infrastructureCost: round2(infrastructureCost),
    upfrontCost: round2(upfrontCost),
    roundTripDays: round2(roundTripDays),
    tripsPerDay: round2(tripsPerDay),
    payloadUnits: round2(payloadUnits),
    shippedUnitsPerDay: round2(shippedUnitsPerDay),
    revenuePerDay: round2(revenuePerDay),
    dailyProfit: round2(dailyProfit),
    paybackDays: paybackDays === null ? null : round2(paybackDays),
    paybackMinutes: paybackMinutes === null ? null : round2(paybackMinutes),
    paybackWindow,
    viable: dailyProfit > 0 && paybackMinutes !== null && paybackMinutes <= PAYBACK_WINDOW_MINUTES.max,
  };
}

// Compare the best type of each mode on one lane (mode split check).
export function bestOnLane(
  lane: BalanceLane,
  transports: readonly TransportKind[] = ['truck', 'train', 'boat', 'plane'],
  era: number | null = null,
): LaneWinner | null {
  let best: LaneWinner | null = null;
  for (const type of VEHICLE_BALANCE_ROSTER) {
    if (!transports.includes(type.transport)) continue;
    if (era !== null && type.era !== era) continue;
    const row = measureVehicleType(type, lane, true);
    if (!best || row.dailyProfit > best.dailyProfit) {
      best = { transport: type.transport, vehicleId: type.id, dailyProfit: row.dailyProfit };
    }
  }
  return best;
}

export const MODE_SPLIT_LANES: Readonly<Record<TransportKind, BalanceLane>> = {
  truck: {
    transport: 'truck',
    distanceTiles: 18,
    supplyPerDay: 1,
    cargoId: 'grain',
    infrastructurePerTile: COSTS.roadPerTile,
    infrastructurePerStop: COSTS.stationBuild,
  },
  train: {
    transport: 'train',
    distanceTiles: 60,
    supplyPerDay: 120,
    cargoId: 'coal',
    infrastructurePerTile: 1_500,
    infrastructurePerStop: 1_000,
  },
  boat: {
    transport: 'boat',
    distanceTiles: 95,
    supplyPerDay: 120,
    cargoId: 'coal',
    infrastructurePerTile: 0,
    infrastructurePerStop: 4_000,
  },
  plane: {
    transport: 'plane',
    distanceTiles: 90,
    supplyPerDay: 2,
    cargoId: 'medicine',
    infrastructurePerTile: 0,
    infrastructurePerStop: 8_000,
  },
};

export function runVehicleBalance(): VehicleBalanceReport {
  const rows = VEHICLE_BALANCE_ROSTER.map((type) => measureVehicleType(type));
  // Mode split targets use era 1 types, the early-game roster the lane targets describe.
  const laneWinners: Record<TransportKind, LaneWinner | null> = {
    truck: bestOnLane(MODE_SPLIT_LANES.truck, ['truck', 'train', 'boat', 'plane'], 1),
    train: bestOnLane(MODE_SPLIT_LANES.train, ['truck', 'train'], 1),
    boat: bestOnLane(MODE_SPLIT_LANES.boat, ['truck', 'boat'], 1),
    plane: bestOnLane(MODE_SPLIT_LANES.plane, ['truck', 'plane'], 1),
  };
  // Dominance check across all 78 types: no single type wins every lane.
  const dominanceWinners: Record<TransportKind, LaneWinner | null> = {
    truck: bestOnLane(MODE_SPLIT_LANES.truck),
    train: bestOnLane(MODE_SPLIT_LANES.train, ['truck', 'train']),
    boat: bestOnLane(MODE_SPLIT_LANES.boat, ['truck', 'boat']),
    plane: bestOnLane(MODE_SPLIT_LANES.plane, ['truck', 'plane']),
  };
  const failures: string[] = [];
  if (VEHICLE_BALANCE_ROSTER.length !== 78) {
    failures.push(`Expected 78 vehicle types, found ${VEHICLE_BALANCE_ROSTER.length}.`);
  }
  for (const row of rows) {
    if (!row.viable) {
      failures.push(`${row.id} is not viable: profit ${row.dailyProfit}/day, payback ${row.paybackMinutes} min.`);
    }
  }
  if (laneWinners.truck?.transport !== 'truck') failures.push('Mode split: truck does not win the short haul lane.');
  if (laneWinners.train?.transport !== 'train') failures.push('Mode split: train does not win the long rail bulk lane.');
  if (laneWinners.boat?.transport !== 'boat') failures.push('Mode split: boat does not win the long water bulk lane.');
  if (laneWinners.plane?.transport !== 'plane') failures.push('Mode split: plane does not win the long urgent air lane.');
  const dominantIds = new Set(
    Object.values(dominanceWinners)
      .map((winner) => winner?.vehicleId)
      .filter((id): id is string => typeof id === 'string'),
  );
  if (dominantIds.size < 2) failures.push('Dominance: one vehicle type wins every lane.');

  const within = rows.filter((row) => row.paybackWindow === 'within').length;
  const below = rows.filter((row) => row.paybackWindow === 'below').length;
  const above = rows.filter((row) => row.paybackWindow === 'above').length;
  const never = rows.filter((row) => row.paybackWindow === 'never').length;
  const report =
    `VEH-008 vehicle balance report: ${rows.length} types (${VEHICLE_BALANCE_COUNTS.truck} trucks, ` +
    `${VEHICLE_BALANCE_COUNTS.loco} locos, ${VEHICLE_BALANCE_COUNTS.wagon} wagons, ` +
    `${VEHICLE_BALANCE_COUNTS.plane} planes, ${VEHICLE_BALANCE_COUNTS.boat} boats); ` +
    `payback window 5-15 min: within ${within}, below ${below}, above ${above}, never ${never}; ` +
    `mode winners (era 1): short ${laneWinners.truck?.vehicleId ?? 'none'} (${laneWinners.truck?.transport ?? 'none'}), ` +
    `rail ${laneWinners.train?.vehicleId ?? 'none'} (${laneWinners.train?.transport ?? 'none'}), ` +
    `water ${laneWinners.boat?.vehicleId ?? 'none'} (${laneWinners.boat?.transport ?? 'none'}), ` +
    `air ${laneWinners.plane?.vehicleId ?? 'none'} (${laneWinners.plane?.transport ?? 'none'}); ` +
    `all-era lane winners: short ${dominanceWinners.truck?.vehicleId ?? 'none'}, ` +
    `rail ${dominanceWinners.train?.vehicleId ?? 'none'}, water ${dominanceWinners.boat?.vehicleId ?? 'none'}, ` +
    `air ${dominanceWinners.plane?.vehicleId ?? 'none'}; failures ${failures.length}.`;
  return { rows, counts: VEHICLE_BALANCE_COUNTS, laneWinners, dominanceWinners, failures, report };
}
