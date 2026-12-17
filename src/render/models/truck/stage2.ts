import type { Group } from 'three';
import { STAGE1_VEHICLE_TYPES } from '../../../data/vehicles/stage1';
import { STAGE2_VEHICLE_TYPES } from '../../../data/vehicles/stage2';
import type { TruckVehicleType } from '../../../data/vehicles/types';
import {
  buildTruckModel,
  disposeTruckModel,
  freezeTruckModelSpec,
  STAGE1_TRUCK_MODEL_SPECS,
  type TruckModelColors,
  type TruckModelSpec,
} from './chassis';

// VIS-002 Stage 2 truck models (8 types) and the full-roster model factory.
// Combined with the 12 Stage 1 models in chassis.ts, every truck type in the
// Stage 1 + Stage 2 registries has a distinct low-poly model matched to its class and era.

export { disposeTruckModel };

// Stage 2 truck model specs: 8 models across the articulated class and later eras,
// including the two heavy variants and the two Era 4 electric E-series models.
export const STAGE2_TRUCK_MODEL_SPECS: Readonly<Record<string, TruckModelSpec>> = Object.freeze({
  yard_tractor: freezeTruckModelSpec({
    id: 'yard_tractor',
    vehicleClass: 'articulated',
    era: 1,
    variant: 'standard',
    wheelRadius: 0.092,
    wheelWidth: 0.105,
    frontAxleZ: 0.26,
    rearAxles: [-0.14, -0.56],
    tractorRearAxleCount: 1,
    cabWidth: 0.42,
    cabHeight: 0.34,
    cabLength: 0.24,
    cabZ: 0.32,
    cargoWidth: 0.46,
    cargoHeight: 0.42,
    cargoLength: 0.62,
    cargoZ: -0.22,
    details: {},
  }),
  road_hauler: freezeTruckModelSpec({
    id: 'road_hauler',
    vehicleClass: 'articulated',
    era: 2,
    variant: 'standard',
    wheelRadius: 0.096,
    wheelWidth: 0.11,
    frontAxleZ: 0.3,
    rearAxles: [-0.14, -0.64],
    tractorRearAxleCount: 1,
    cabWidth: 0.46,
    cabHeight: 0.38,
    cabLength: 0.26,
    cabZ: 0.36,
    cargoWidth: 0.5,
    cargoHeight: 0.48,
    cargoLength: 0.82,
    cargoZ: -0.3,
    details: { trailerRibs: 1 },
  }),
  heavy_tipper: freezeTruckModelSpec({
    id: 'heavy_tipper',
    vehicleClass: 'tipper',
    era: 3,
    variant: 'heavy',
    wheelRadius: 0.1,
    wheelWidth: 0.115,
    frontAxleZ: 0.3,
    rearAxles: [-0.14, -0.42],
    cabWidth: 0.46,
    cabHeight: 0.38,
    cabLength: 0.26,
    cabZ: 0.34,
    cargoWidth: 0.52,
    cargoHeight: 0.46,
    cargoLength: 0.74,
    cargoZ: -0.21,
    details: { bedRibs: 2 },
  }),
  chem_tanker: freezeTruckModelSpec({
    id: 'chem_tanker',
    vehicleClass: 'tanker',
    era: 3,
    variant: 'standard',
    wheelRadius: 0.098,
    wheelWidth: 0.11,
    frontAxleZ: 0.3,
    rearAxles: [-0.14, -0.42],
    cabWidth: 0.44,
    cabHeight: 0.36,
    cabLength: 0.25,
    cabZ: 0.33,
    cargoWidth: 0.48,
    cargoHeight: 0.46,
    cargoLength: 0.7,
    cargoZ: -0.19,
    details: { tankRadius: 0.185, tankBands: 2, hazardStripe: true },
  }),
  arctic_reefer: freezeTruckModelSpec({
    id: 'arctic_reefer',
    vehicleClass: 'reefer',
    era: 3,
    variant: 'standard',
    wheelRadius: 0.096,
    wheelWidth: 0.11,
    frontAxleZ: 0.3,
    rearAxles: [-0.14, -0.42],
    cabWidth: 0.46,
    cabHeight: 0.36,
    cabLength: 0.25,
    cabZ: 0.33,
    cargoWidth: 0.5,
    cargoHeight: 0.52,
    cargoLength: 0.72,
    cargoZ: -0.21,
    details: { reeferVents: 2 },
  }),
  heavy_hauler: freezeTruckModelSpec({
    id: 'heavy_hauler',
    vehicleClass: 'articulated',
    era: 3,
    variant: 'heavy',
    wheelRadius: 0.102,
    wheelWidth: 0.115,
    frontAxleZ: 0.34,
    rearAxles: [-0.12, -0.38, -0.74],
    tractorRearAxleCount: 2,
    cabWidth: 0.5,
    cabHeight: 0.42,
    cabLength: 0.28,
    cabZ: 0.4,
    cargoWidth: 0.54,
    cargoHeight: 0.54,
    cargoLength: 0.92,
    cargoZ: -0.36,
    details: { trailerRibs: 2 },
  }),
  e_van: freezeTruckModelSpec({
    id: 'e_van',
    vehicleClass: 'van',
    era: 4,
    variant: 'electric',
    wheelRadius: 0.088,
    wheelWidth: 0.105,
    frontAxleZ: 0.27,
    rearAxles: [-0.27],
    cabWidth: 0.38,
    cabHeight: 0.31,
    cabLength: 0.22,
    cabZ: 0.3,
    cargoWidth: 0.42,
    cargoHeight: 0.4,
    cargoLength: 0.66,
    cargoZ: -0.09,
    details: { sideSkirts: true },
  }),
  e_box: freezeTruckModelSpec({
    id: 'e_box',
    vehicleClass: 'box',
    era: 4,
    variant: 'electric',
    wheelRadius: 0.092,
    wheelWidth: 0.105,
    frontAxleZ: 0.28,
    rearAxles: [-0.27],
    cabWidth: 0.44,
    cabHeight: 0.34,
    cabLength: 0.24,
    cabZ: 0.3,
    cargoWidth: 0.48,
    cargoHeight: 0.46,
    cargoLength: 0.7,
    cargoZ: -0.18,
    details: { sideSkirts: true },
  }),
});

// All 20 Stage 1 + Stage 2 truck models.
export const TRUCK_MODEL_SPECS: Readonly<Record<string, TruckModelSpec>> = Object.freeze({
  ...STAGE1_TRUCK_MODEL_SPECS,
  ...STAGE2_TRUCK_MODEL_SPECS,
});

export const TRUCK_MODEL_IDS: readonly string[] = Object.freeze([
  ...STAGE1_VEHICLE_TYPES.map((type) => type.id),
  ...STAGE2_VEHICLE_TYPES.map((type) => type.id),
]);

const TYPE_BY_ID = new Map<string, TruckVehicleType>(
  [...STAGE1_VEHICLE_TYPES, ...STAGE2_VEHICLE_TYPES].map((type) => [type.id, type]),
);

function resolveType(input: TruckVehicleType | string): TruckVehicleType {
  if (typeof input === 'string') {
    const type = TYPE_BY_ID.get(input);
    if (!type) throw new Error(`Unknown truck type: ${input}`);
    return type;
  }
  return input;
}

export function getTruckModelSpec(id: string): TruckModelSpec {
  const spec = TRUCK_MODEL_SPECS[id];
  if (!spec) throw new Error(`Unknown truck model: ${id}`);
  return spec;
}

// Build a Stage 2 truck model by type or id. Only the 8 Stage 2 types are accepted.
export function createStage2TruckModel(
  typeOrId: TruckVehicleType | string,
  colors: Partial<TruckModelColors> = {},
): Group {
  const id = typeof typeOrId === 'string' ? typeOrId : typeOrId.id;
  const spec = STAGE2_TRUCK_MODEL_SPECS[id];
  if (!spec) throw new Error(`Unknown Stage 2 truck model: ${id}`);
  const type = resolveType(typeOrId);
  return buildTruckModel(spec, {
    cabColor: colors.cabColor ?? type.cabColor,
    boxColor: colors.boxColor ?? type.boxColor,
  });
}

// Build the low-poly model for any truck in the full 20-truck roster (Stage 1 + Stage 2).
// Defaults to the type's registry colors; pass colors to override with livery colors.
export function createTruckModel(
  typeOrId: TruckVehicleType | string,
  colors: Partial<TruckModelColors> = {},
): Group {
  const id = typeof typeOrId === 'string' ? typeOrId : typeOrId.id;
  const spec = TRUCK_MODEL_SPECS[id];
  if (!spec) throw new Error(`Unknown truck model: ${id}`);
  const type = resolveType(typeOrId);
  return buildTruckModel(spec, {
    cabColor: colors.cabColor ?? type.cabColor,
    boxColor: colors.boxColor ?? type.boxColor,
  });
}
