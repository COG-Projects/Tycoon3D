import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import type {
  BoatVehicleType,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
} from '../../../src/data/vehicles/types';
import {
  commitRouteDraft,
  isValidDepotAssignment,
  isValidRouteDraft,
  isValidVehicleDraft,
  validateDepotAssignment,
  validateRouteDraft,
  validateVehicleDraft,
} from '../../../src/sim/fleet/drafts';
import {
  DEPOT_KIND_FOR_TRANSPORT,
  type BoatVehicleDraft,
  type DepotAssignment,
  type PlaneVehicleDraft,
  type RouteDraft,
  type TrainVehicleDraft,
  type TruckVehicleDraft,
} from '../../../src/sim/fleet/draftTypes';
import { addVehicle, createFleetState } from '../../../src/sim/fleet/state';
import type { FleetState } from '../../../src/sim/fleet/types';
import { createVehicleRegistry } from '../../../src/sim/unlocks/registry';

const STARTER_UNLOCK = { starter: true, year: null, milestones: [], contract: null } as const;

const FREIGHT_HAULER: TrainLocoVehicleType = {
  id: 'freight_hauler',
  name: 'Freight Hauler',
  description: 'Test locomotive.',
  transport: 'train',
  role: 'loco',
  vehicleClass: 'freight',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 5,
  reliability: 0.9,
  unlock: { ...STARTER_UNLOCK },
  maxSpeed: 3,
  hill: 3,
  pullFree: 2,
  maxWagons: 3,
  primaryColor: 0x2f6fb0,
  secondaryColor: 0xf2f5f8,
};

const OPEN_WAGON: TrainWagonVehicleType = {
  id: 'open_wagon',
  name: 'Open Wagon',
  description: 'Test open wagon.',
  transport: 'train',
  role: 'wagon',
  vehicleClass: 'wagon',
  era: 1,
  introYear: 2000,
  purchaseCost: 1_200,
  runningCostPerDay: 0.5,
  reliability: 0.9,
  unlock: { ...STARTER_UNLOCK },
  capacity: 20,
  speedLimit: 3,
  cargoClasses: ['bulk'],
  primaryColor: 0x3f7d4e,
  secondaryColor: 0xe8f0e3,
};

const VAN_WAGON: TrainWagonVehicleType = {
  ...OPEN_WAGON,
  id: 'van_wagon',
  name: 'Van Wagon',
  capacity: 15,
  cargoClasses: ['general', 'mail'],
};

const SKY_HOPPER: PlaneVehicleType = {
  id: 'sky_hopper',
  name: 'Sky Hopper',
  description: 'Test feeder plane.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 8_000,
  runningCostPerDay: 4,
  reliability: 0.88,
  unlock: { ...STARTER_UNLOCK },
  capacity: 12,
  speedTilesPerSec: 4,
  range: 24,
  minAirport: 'airstrip',
  cargoClasses: ['general', 'mail'],
  primaryColor: 0x2f9e8f,
  secondaryColor: 0xf3f0e4,
};

const RIVER_BARGE: BoatVehicleType = {
  id: 'river_barge',
  name: 'River Barge',
  description: 'Test river barge.',
  transport: 'boat',
  vehicleClass: 'barge',
  era: 1,
  introYear: 2000,
  purchaseCost: 7_000,
  runningCostPerDay: 3.5,
  reliability: 0.86,
  unlock: { ...STARTER_UNLOCK },
  capacity: 40,
  speedTilesPerSec: 1.8,
  draft: 1,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x6a4c93,
  secondaryColor: 0xf0e6d2,
};

const TEST_REGISTRY = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  FREIGHT_HAULER,
  OPEN_WAGON,
  VAN_WAGON,
  SKY_HOPPER,
  RIVER_BARGE,
]);

function truckDraft(overrides: Partial<TruckVehicleDraft> = {}): TruckVehicleDraft {
  return {
    name: 'Small Truck 1',
    transport: 'truck',
    typeId: 'small_truck',
    depotId: 20,
    routeId: null,
    groupId: null,
    ...overrides,
  };
}

function trainDraft(overrides: Partial<TrainVehicleDraft> = {}): TrainVehicleDraft {
  return {
    name: 'Freight Hauler 1',
    transport: 'train',
    typeId: 'freight_hauler',
    wagonTypeIds: ['open_wagon', 'van_wagon'],
    depotId: 21,
    routeId: null,
    groupId: null,
    ...overrides,
  };
}

function planeDraft(overrides: Partial<PlaneVehicleDraft> = {}): PlaneVehicleDraft {
  return {
    name: 'Sky Hopper 1',
    transport: 'plane',
    typeId: 'sky_hopper',
    depotId: 23,
    routeId: null,
    groupId: null,
    ...overrides,
  };
}

function boatDraft(overrides: Partial<BoatVehicleDraft> = {}): BoatVehicleDraft {
  return {
    name: 'River Barge 1',
    transport: 'boat',
    typeId: 'river_barge',
    depotId: 22,
    routeId: null,
    groupId: null,
    ...overrides,
  };
}

function makeFleet(): { fleet: FleetState; nextId: () => number } {
  let next = 100;
  const nextId = () => next++;
  const fleet = createFleetState();
  fleet.stops.push(
    { id: 10, kind: 'truck_stop', name: 'Farm stop', tile: { x: 10, y: 20 }, orientation: 0, tiles: [{ x: 10, y: 20 }], bays: 1, industryId: 1 },
    { id: 14, kind: 'truck_stop', name: 'Mill stop', tile: { x: 14, y: 20 }, orientation: 0, tiles: [{ x: 14, y: 20 }], bays: 1, industryId: 2 },
    { id: 11, kind: 'rail_station', name: 'Farm rail', tile: { x: 11, y: 20 }, orientation: 1, tiles: [{ x: 11, y: 20 }], bays: 2, industryId: null },
    { id: 12, kind: 'dock', name: 'River dock', tile: { x: 12, y: 20 }, orientation: 2, tiles: [{ x: 12, y: 20 }], bays: 1, industryId: null },
    { id: 13, kind: 'airport', name: 'Valley airstrip', tile: { x: 13, y: 20 }, orientation: 3, tiles: [{ x: 13, y: 20 }], bays: 2, industryId: null },
  );
  fleet.depots.push(
    { id: 20, kind: 'road_depot', tile: { x: 5, y: 5 }, orientation: 0, tiles: [{ x: 5, y: 5 }] },
    { id: 21, kind: 'rail_depot', tile: { x: 6, y: 5 }, orientation: 0, tiles: [{ x: 6, y: 5 }] },
    { id: 22, kind: 'boatyard', tile: { x: 8, y: 5 }, orientation: 0, tiles: [{ x: 8, y: 5 }] },
    { id: 23, kind: 'hangar', tile: { x: 9, y: 5 }, orientation: 0, tiles: [{ x: 9, y: 5 }] },
  );
  fleet.groups.push({
    id: 40,
    name: 'Grain chain',
    routeIds: [],
    vehicleIds: [],
    sharedOrders: null,
    color: null,
  });
  return { fleet, nextId };
}

function routeDraft(overrides: Partial<RouteDraft> = {}): RouteDraft {
  return {
    name: 'Farm to mill',
    transport: 'truck',
    orders: [
      { stopId: 10, tile: { x: 10, y: 20 }, load: 'full', waitTicks: 0, cargoId: null },
      { stopId: 14, tile: { x: 14, y: 20 }, load: 'wait', waitTicks: 25, cargoId: null },
    ],
    groupId: 40,
    ...overrides,
  };
}

describe('FLT-018 fleet draft validation and route creation', () => {
  test('valid vehicle drafts pass for trucks, trains, planes and boats', () => {
    const drafts = [truckDraft(), trainDraft(), planeDraft(), boatDraft()];
    expect(drafts.map((d) => d.transport)).toEqual(['truck', 'train', 'plane', 'boat']);
    for (const draft of drafts) {
      expect(validateVehicleDraft(draft, TEST_REGISTRY)).toEqual({ ok: true, errors: [] });
      expect(isValidVehicleDraft(draft, TEST_REGISTRY)).toBe(true);
    }

    // A lone locomotive and a max-length consist are valid.
    expect(isValidVehicleDraft(trainDraft({ wagonTypeIds: [] }), TEST_REGISTRY)).toBe(true);
    expect(
      isValidVehicleDraft(
        trainDraft({ wagonTypeIds: ['open_wagon', 'open_wagon', 'van_wagon'] }),
        TEST_REGISTRY,
      ),
    ).toBe(true);

    // The default registry accepts the starter truck and rejects types it does not hold.
    expect(isValidVehicleDraft(truckDraft())).toBe(true);
    const unknownByDefault = validateVehicleDraft(trainDraft(), TEST_REGISTRY);
    expect(unknownByDefault.ok).toBe(true);
    expect(validateVehicleDraft(trainDraft()).errors).toContain('Unknown vehicle type: freight_hauler.');
  });

  test('bad vehicle drafts are rejected with clear errors', () => {
    expect(validateVehicleDraft(null, TEST_REGISTRY).ok).toBe(false);
    expect(validateVehicleDraft({ ...truckDraft(), typeId: 'no_such_type' }, TEST_REGISTRY).errors).toContain(
      'Unknown vehicle type: no_such_type.',
    );
    expect(validateVehicleDraft({ ...truckDraft(), typeId: 'river_barge' }, TEST_REGISTRY).errors).toContain(
      'Vehicle type river_barge is a boat, not a truck.',
    );
    expect(validateVehicleDraft({ ...truckDraft(), typeId: 'freight_hauler' }, TEST_REGISTRY).errors).toContain(
      'Vehicle type freight_hauler is a train, not a truck.',
    );
    expect(validateVehicleDraft({ ...truckDraft(), typeId: '' }, TEST_REGISTRY).ok).toBe(false);
    expect(validateVehicleDraft({ ...truckDraft(), name: 42 }, TEST_REGISTRY).ok).toBe(false);
    expect(validateVehicleDraft({ ...truckDraft(), depotId: 0 }, TEST_REGISTRY).ok).toBe(false);
    expect(validateVehicleDraft({ ...truckDraft(), routeId: -2 }, TEST_REGISTRY).ok).toBe(false);
    expect(validateVehicleDraft({ ...truckDraft(), groupId: 1.5 }, TEST_REGISTRY).ok).toBe(false);
    expect(validateVehicleDraft({ ...truckDraft(), transport: 'spaceship' }, TEST_REGISTRY).ok).toBe(false);

    // Train lead must be a locomotive and every wagon must be a wagon type.
    expect(validateVehicleDraft(trainDraft({ typeId: 'open_wagon' }), TEST_REGISTRY).errors).toContain(
      'Train lead type open_wagon must be a locomotive.',
    );
    expect(
      validateVehicleDraft(trainDraft({ wagonTypeIds: ['open_wagon', 'small_truck'] }), TEST_REGISTRY).errors,
    ).toContain('Type small_truck is not a wagon.');
    expect(
      validateVehicleDraft(trainDraft({ wagonTypeIds: ['open_wagon', 'missing_wagon'] }), TEST_REGISTRY).errors,
    ).toContain('Unknown wagon type: missing_wagon.');
    expect(
      validateVehicleDraft(
        trainDraft({ wagonTypeIds: ['open_wagon', 'open_wagon', 'van_wagon', 'open_wagon'] }),
        TEST_REGISTRY,
      ).errors,
    ).toContain('Locomotive freight_hauler can pull at most 3 wagons.');
    expect(validateVehicleDraft({ ...trainDraft(), wagonTypeIds: 'open_wagon' }, TEST_REGISTRY).ok).toBe(false);
    expect(validateVehicleDraft({ ...truckDraft(), wagonTypeIds: [] }, TEST_REGISTRY).errors).toContain(
      'Only train drafts can list wagon type IDs.',
    );
  });

  test('depot assignments check transport depot kinds and vehicles', () => {
    const { fleet, nextId } = makeFleet();
    const truck = addVehicle(
      fleet,
      {
        name: 'Small Truck 1',
        transport: 'truck',
        typeId: 'small_truck',
        tile: { x: 5, y: 5 },
      },
      nextId,
    );

    expect(DEPOT_KIND_FOR_TRANSPORT).toEqual({
      truck: 'road_depot',
      train: 'rail_depot',
      plane: 'hangar',
      boat: 'boatyard',
    });

    const newAssignments: DepotAssignment[] = [
      { depotId: 20, depotKind: 'road_depot', transport: 'truck', vehicleId: null, vehicleDraft: truckDraft() },
      { depotId: 21, depotKind: 'rail_depot', transport: 'train', vehicleId: null, vehicleDraft: trainDraft() },
      { depotId: 23, depotKind: 'hangar', transport: 'plane', vehicleId: null, vehicleDraft: planeDraft() },
      { depotId: 22, depotKind: 'boatyard', transport: 'boat', vehicleId: null, vehicleDraft: boatDraft() },
    ];
    for (const assignment of newAssignments) {
      expect(validateDepotAssignment(assignment, fleet, TEST_REGISTRY)).toEqual({ ok: true, errors: [] });
      expect(isValidDepotAssignment(assignment, fleet, TEST_REGISTRY)).toBe(true);
    }

    const existing: DepotAssignment = {
      depotId: 20,
      depotKind: 'road_depot',
      transport: 'truck',
      vehicleId: truck.id,
      vehicleDraft: null,
    };
    expect(isValidDepotAssignment(existing, fleet, TEST_REGISTRY)).toBe(true);

    // Wrong depot kind for the transport.
    expect(
      validateDepotAssignment(
        { depotId: 20, depotKind: 'rail_depot', transport: 'truck', vehicleId: null, vehicleDraft: truckDraft() },
        fleet,
        TEST_REGISTRY,
      ).errors,
    ).toContain('Depot kind rail_depot does not fit transport truck; needs road_depot.');

    // The depot in the fleet must hold the claimed kind.
    expect(
      validateDepotAssignment(
        { depotId: 21, depotKind: 'road_depot', transport: 'truck', vehicleId: null, vehicleDraft: truckDraft() },
        fleet,
        TEST_REGISTRY,
      ).errors,
    ).toContain('Depot 21 is a rail_depot, not a road_depot.');

    // Exactly one of vehicleId or vehicleDraft.
    expect(
      validateDepotAssignment(
        { depotId: 20, depotKind: 'road_depot', transport: 'truck', vehicleId: null, vehicleDraft: null },
        fleet,
        TEST_REGISTRY,
      ).errors,
    ).toContain('Depot assignment needs exactly one of vehicleId or vehicleDraft.');
    expect(
      validateDepotAssignment(
        { ...existing, vehicleDraft: truckDraft() },
        fleet,
        TEST_REGISTRY,
      ).errors,
    ).toContain('Depot assignment needs exactly one of vehicleId or vehicleDraft.');

    // Draft transport and depot must match the assignment.
    expect(
      validateDepotAssignment(
        {
          depotId: 20,
          depotKind: 'road_depot',
          transport: 'truck',
          vehicleId: null,
          vehicleDraft: planeDraft({ depotId: 20 }),
        },
        fleet,
        TEST_REGISTRY,
      ).ok,
    ).toBe(false);
    expect(
      validateDepotAssignment(
        { ...newAssignments[0], vehicleDraft: truckDraft({ depotId: 99 }) },
        fleet,
        TEST_REGISTRY,
      ).errors,
    ).toContain('Vehicle draft depotId must match the assignment depotId.');

    // Unknown depot or vehicle in the fleet.
    expect(
      validateDepotAssignment(
        { ...existing, depotId: 999 },
        fleet,
        TEST_REGISTRY,
      ).errors,
    ).toContain('Unknown depot: 999.');
    expect(
      validateDepotAssignment(
        { ...existing, vehicleId: 9999 },
        fleet,
        TEST_REGISTRY,
      ).errors,
    ).toContain('Unknown vehicle: 9999.');
    expect(validateDepotAssignment(null, fleet, TEST_REGISTRY).ok).toBe(false);
  });

  test('commitRouteDraft creates routes with deterministic IDs and rejects bad drafts', () => {
    const { fleet } = makeFleet();
    const draft = routeDraft();
    const originalDraft = JSON.parse(JSON.stringify(draft));
    let next = 500;
    const nextId = () => next++;

    expect(isValidRouteDraft(draft, fleet)).toBe(true);
    const committed = commitRouteDraft(fleet, draft, nextId);
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    expect(committed.route.id).toBe(500);
    expect(committed.route.orders.map((o) => o.id)).toEqual([501, 502]);
    expect(committed.route.name).toBe('Farm to mill');
    expect(committed.route.transport).toBe('truck');
    expect(committed.route.groupId).toBe(40);
    expect(committed.route.orders.map((o) => o.stopId)).toEqual([10, 14]);
    expect(committed.route.orders.map((o) => o.tile)).toEqual([
      { x: 10, y: 20 },
      { x: 14, y: 20 },
    ]);
    expect(committed.route.orders.map((o) => o.load)).toEqual(['full', 'wait']);
    expect(committed.route.orders.map((o) => o.waitTicks)).toEqual([0, 25]);
    expect(committed.route.orders.every((o) => o.status === 'active' && o.ghostTicks === 0)).toBe(true);
    expect(fleet.routes).toEqual([committed.route]);
    expect(fleet.groups[0].routeIds).toEqual([500]);
    expect(draft).toEqual(originalDraft);

    // A second run with the same allocator produces the exact same route shape and IDs.
    const second = makeFleet();
    let next2 = 500;
    const committed2 = commitRouteDraft(second.fleet, draft, () => next2++);
    expect(committed2.ok).toBe(true);
    if (!committed2.ok) return;
    expect(committed2.route).toEqual(committed.route);
    expect(second.fleet).toEqual(fleet);

    // Trains, planes and boats validate against their stop kinds.
    const otherDrafts: RouteDraft[] = [
      {
        name: 'Rail link',
        transport: 'train',
        orders: [{ stopId: 11, tile: { x: 11, y: 20 }, load: 'load', waitTicks: 0, cargoId: 'grain' }],
        groupId: null,
      },
      {
        name: 'Air mail',
        transport: 'plane',
        orders: [{ stopId: 13, tile: { x: 13, y: 20 }, load: 'noLoad', waitTicks: 0, cargoId: null }],
        groupId: null,
      },
      {
        name: 'River run',
        transport: 'boat',
        orders: [{ stopId: 12, tile: { x: 12, y: 20 }, load: 'transfer', waitTicks: 0, cargoId: 'grain' }],
        groupId: null,
      },
    ];
    for (const other of otherDrafts) {
      expect(validateRouteDraft(other, fleet)).toEqual({ ok: true, errors: [] });
    }

    // Bad drafts leave the fleet unchanged.
    const before = JSON.parse(JSON.stringify(fleet));
    const badDrafts: unknown[] = [
      { ...draft, name: '  ' },
      { ...draft, transport: 'spaceship' },
      { ...draft, orders: 'none' },
      { ...draft, groupId: 999 },
      {
        ...draft,
        orders: [{ stopId: 999, tile: { x: 10, y: 20 }, load: 'full', waitTicks: 0, cargoId: null }],
      },
      {
        ...draft,
        orders: [{ stopId: 10, tile: { x: 99, y: 99 }, load: 'full', waitTicks: 0, cargoId: null }],
      },
      {
        ...draft,
        orders: [{ stopId: 11, tile: { x: 11, y: 20 }, load: 'full', waitTicks: 0, cargoId: null }],
      },
      {
        ...draft,
        orders: [{ stopId: 10, tile: { x: 10, y: 20 }, load: 'wait', waitTicks: 0, cargoId: null }],
      },
      {
        ...draft,
        orders: [{ stopId: 10, tile: { x: 10, y: 20 }, load: 'full', waitTicks: 10, cargoId: null }],
      },
      {
        ...draft,
        orders: [{ stopId: 10, tile: { x: 10, y: 20 }, load: 'full', waitTicks: 0, cargoId: 'grain' }],
      },
      {
        ...draft,
        orders: [{ stopId: 10, tile: { x: 10, y: 20 }, load: 'fly', waitTicks: 0, cargoId: null }],
      },
      {
        ...draft,
        orders: [{ stopId: 10, tile: { x: 10, y: 20 }, load: 'full', waitTicks: 0, cargoId: '' }],
      },
    ];
    for (const bad of badDrafts) {
      const result = commitRouteDraft(fleet, bad, nextId);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
    }
    expect(fleet).toEqual(before);

    // Bad allocators throw without leaving a partial route.
    expect(() => commitRouteDraft(fleet, draft, () => 0)).toThrow('positive integer');
    expect(() => commitRouteDraft(fleet, draft, () => 40)).toThrow('already used');
    expect(fleet).toEqual(before);
    expect(() => commitRouteDraft(fleet, draft, null as unknown as () => number)).toThrow('id allocator');
  });

  test('draft source is plain TypeScript with no Three.js or render imports', () => {
    const root = path.resolve(import.meta.dir, '../../..');
    const source = readFileSync(path.join(root, 'src/sim/fleet/drafts.ts'), 'utf8');
    expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*render[^'"]*['"]/);
  });
});
