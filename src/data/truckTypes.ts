import { STAGE1_VEHICLE_TYPES } from './vehicles/stage1';
import type { TruckVehicleType } from './vehicles/types';

export interface TruckType {
  id: string;
  name: string;
  description: string;
  purchaseCost: number;
  runningCostPerDay: number;
  speedTilesPerSec: number;
  // Cargo units the truck can carry.
  capacity: number;
  cabColor: number;
  boxColor: number;
}

// The live truck roster comes from the accepted Stage 1 vehicle registry.
// small_truck stays first and keeps its exact starter fields, so old saves and
// getTruckType('small_truck') keep working.
function toTruckType(type: TruckVehicleType): TruckType {
  return {
    id: type.id,
    name: type.name,
    description: type.description,
    purchaseCost: type.purchaseCost,
    runningCostPerDay: type.runningCostPerDay,
    speedTilesPerSec: type.speedTilesPerSec,
    capacity: type.capacity,
    cabColor: type.cabColor,
    boxColor: type.boxColor,
  };
}

// Truck types. Add a new entry to src/data/vehicles/stage1.ts to add a new truck to the game.
export const TRUCK_TYPES: TruckType[] = STAGE1_VEHICLE_TYPES.map(toTruckType);

export function getTruckType(id: string): TruckType {
  const type = TRUCK_TYPES.find((t) => t.id === id);
  if (!type) throw new Error(`Unknown truck type: ${id}`);
  return type;
}
