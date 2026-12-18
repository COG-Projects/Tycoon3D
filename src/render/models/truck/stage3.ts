import type { Group } from 'three';
import { STAGE1_VEHICLE_TYPES } from '../../../data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../../data/vehicles/stage2';
import { STAGE3_VEHICLE_TYPES } from '../../../data/vehicles/stage3';
import type { TruckVehicleType } from '../../../data/vehicles/types';
import {
  buildTruckModel,
  freezeTruckModelSpec,
  STAGE1_TRUCK_MODEL_SPECS,
  type TruckModelColors,
  type TruckModelSpec,
} from './chassis';
import { STAGE2_TRUCK_MODEL_SPECS } from './stage2';

// VEH-011 Stage 3 truck models: the final 4 Era 4 electric models across tipper, tanker,
// reefer and articulated classes. Combined with Stage 1 and Stage 2, all 24 trucks have a
// distinct low-poly model matched to class and era.
export const STAGE3_TRUCK_MODEL_SPECS: Readonly<Record<string, TruckModelSpec>> = Object.freeze({
  e_tipper: freezeTruckModelSpec({
    id: 'e_tipper',
    vehicleClass: 'tipper',
    era: 4,
    variant: 'electric',
    wheelRadius: 0.104,
    wheelWidth: 0.12,
    frontAxleZ: 0.32,
    rearAxles: [-0.16, -0.48],
    cabWidth: 0.5,
    cabHeight: 0.42,
    cabLength: 0.28,
    cabZ: 0.36,
    cargoWidth: 0.56,
    cargoHeight: 0.52,
    cargoLength: 0.76,
    cargoZ: -0.22,
    details: { bedRibs: 3, sideSkirts: true },
  }),
  e_tanker: freezeTruckModelSpec({
    id: 'e_tanker',
    vehicleClass: 'tanker',
    era: 4,
    variant: 'electric',
    wheelRadius: 0.102,
    wheelWidth: 0.118,
    frontAxleZ: 0.32,
    rearAxles: [-0.15, -0.46],
    cabWidth: 0.48,
    cabHeight: 0.4,
    cabLength: 0.27,
    cabZ: 0.34,
    cargoWidth: 0.52,
    cargoHeight: 0.5,
    cargoLength: 0.78,
    cargoZ: -0.2,
    details: { tankRadius: 0.215, tankBands: 3, sideSkirts: true },
  }),
  e_reefer: freezeTruckModelSpec({
    id: 'e_reefer',
    vehicleClass: 'reefer',
    era: 4,
    variant: 'electric',
    wheelRadius: 0.1,
    wheelWidth: 0.116,
    frontAxleZ: 0.31,
    rearAxles: [-0.15, -0.45],
    cabWidth: 0.48,
    cabHeight: 0.38,
    cabLength: 0.26,
    cabZ: 0.34,
    cargoWidth: 0.54,
    cargoHeight: 0.56,
    cargoLength: 0.8,
    cargoZ: -0.23,
    details: { reeferVents: 2, sideSkirts: true },
  }),
  e_hauler: freezeTruckModelSpec({
    id: 'e_hauler',
    vehicleClass: 'articulated',
    era: 4,
    variant: 'electric',
    wheelRadius: 0.106,
    wheelWidth: 0.12,
    frontAxleZ: 0.34,
    rearAxles: [-0.12, -0.4, -0.78],
    tractorRearAxleCount: 2,
    cabWidth: 0.52,
    cabHeight: 0.46,
    cabLength: 0.3,
    cabZ: 0.42,
    cargoWidth: 0.58,
    cargoHeight: 0.6,
    cargoLength: 1.02,
    cargoZ: -0.4,
    details: { trailerRibs: 2 },
  }),
});

export const STAGE3_TRUCK_MODEL_IDS: readonly string[] = Object.freeze(
  STAGE3_VEHICLE_TYPES.map((type) => type.id),
);

// All 24 Stage 1 + Stage 2 + Stage 3 truck models.
export const ALL_TRUCK_MODEL_SPECS: Readonly<Record<string, TruckModelSpec>> = Object.freeze({
  ...STAGE1_TRUCK_MODEL_SPECS,
  ...STAGE2_TRUCK_MODEL_SPECS,
  ...STAGE3_TRUCK_MODEL_SPECS,
});

export const ALL_TRUCK_MODEL_IDS: readonly string[] = Object.freeze([
  ...STAGE1_VEHICLE_TYPES.map((type) => type.id),
  ...STAGE2_VEHICLE_TYPES.map((type) => type.id),
  ...STAGE3_VEHICLE_TYPES.map((type) => type.id),
]);

const STAGE3_TYPE_BY_ID = new Map<string, TruckVehicleType>(
  STAGE3_VEHICLE_TYPES.map((type) => [type.id, type]),
);

const ALL_TYPE_BY_ID = new Map<string, TruckVehicleType>(
  [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES, ...STAGE3_VEHICLE_TYPES].map((type) => [
    type.id,
    type,
  ]),
);

function resolveStage3Type(input: TruckVehicleType | string): TruckVehicleType {
  if (typeof input !== 'string') return input;
  const type = STAGE3_TYPE_BY_ID.get(input);
  if (!type) throw new Error(`Unknown Stage 3 truck type: ${input}`);
  return type;
}

function resolveAnyType(input: TruckVehicleType | string): TruckVehicleType {
  if (typeof input !== 'string') return input;
  const type = ALL_TYPE_BY_ID.get(input);
  if (!type) throw new Error(`Unknown truck type: ${input}`);
  return type;
}

export function getStage3TruckModelSpec(id: string): TruckModelSpec {
  const spec = STAGE3_TRUCK_MODEL_SPECS[id];
  if (!spec) throw new Error(`Unknown Stage 3 truck model: ${id}`);
  return spec;
}

// Build a Stage 3 truck model by type or id. Only the 4 Stage 3 types are accepted.
export function createStage3TruckModel(
  typeOrId: TruckVehicleType | string,
  colors: Partial<TruckModelColors> = {},
): Group {
  const id = typeof typeOrId === 'string' ? typeOrId : typeOrId.id;
  const spec = STAGE3_TRUCK_MODEL_SPECS[id];
  if (!spec) throw new Error(`Unknown Stage 3 truck model: ${id}`);
  const type = resolveStage3Type(typeOrId);
  return buildTruckModel(spec, {
    cabColor: colors.cabColor ?? type.cabColor,
    boxColor: colors.boxColor ?? type.boxColor,
  });
}

// Build the low-poly model for any truck in the full 24-truck roster.
export function createFullTruckModel(
  typeOrId: TruckVehicleType | string,
  colors: Partial<TruckModelColors> = {},
): Group {
  const id = typeof typeOrId === 'string' ? typeOrId : typeOrId.id;
  const spec = ALL_TRUCK_MODEL_SPECS[id];
  if (!spec) throw new Error(`Unknown truck model: ${id}`);
  const type = resolveAnyType(typeOrId);
  return buildTruckModel(spec, {
    cabColor: colors.cabColor ?? type.cabColor,
    boxColor: colors.boxColor ?? type.boxColor,
  });
}
