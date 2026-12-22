// Vehicle option builders for the rival network planner.

import type {
  BoatVehicleType,
  CargoClass,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  TransportKind,
  VehicleType,
} from '../../../data/vehicles/types';
import { FLEET_VEHICLE_REGISTRY } from '../../fleet/actions';
import { LIVE_VEHICLE_REGISTRY } from '../../fleet/liveMovement';
import { clamp, type Lane, type VehicleOption } from './model';

const PLANE_TYPES: readonly PlaneVehicleType[] = LIVE_VEHICLE_REGISTRY.types.filter(
  (type): type is PlaneVehicleType => type.transport === 'plane',
);

const BOAT_TYPES: readonly BoatVehicleType[] = LIVE_VEHICLE_REGISTRY.types.filter(
  (type): type is BoatVehicleType => type.transport === 'boat',
);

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
  return BOAT_TYPES.filter((type) => type.cargoClasses.includes(cargoClass)).map(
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
  return PLANE_TYPES.filter((type) => type.cargoClasses.includes(cargoClass)).map(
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

export function vehicleOptionsFor(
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
