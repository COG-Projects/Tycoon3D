import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEPOT_KIND_FOR_TRANSPORT,
  type BoatVehicleDraft,
  type DepotAssignment,
  type PlaneVehicleDraft,
  type RouteDraft,
  type RouteOrderDraft,
  type TrainVehicleDraft,
  type TruckVehicleDraft,
  type VehicleDraft,
} from '../../../src/sim/fleet/draftTypes';
import { isDepotKind, isTransportKind } from '../../../src/sim/fleet/types';

function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function truckDraft(): TruckVehicleDraft {
  return {
    name: 'Small Truck 21',
    transport: 'truck',
    typeId: 'small_truck',
    depotId: 20,
    routeId: 30,
    groupId: null,
  };
}

function trainDraft(): TrainVehicleDraft {
  return {
    name: 'Freight Hauler 1',
    transport: 'train',
    typeId: 'freight_hauler',
    wagonTypeIds: ['open_wagon', 'van_wagon', 'open_wagon'],
    depotId: 21,
    routeId: 31,
    groupId: 40,
  };
}

function planeDraft(): PlaneVehicleDraft {
  return {
    name: 'Sky Hopper 1',
    transport: 'plane',
    typeId: 'sky_hopper',
    depotId: 23,
    routeId: 33,
    groupId: null,
  };
}

function boatDraft(): BoatVehicleDraft {
  return {
    name: 'River Barge 1',
    transport: 'boat',
    typeId: 'river_barge',
    depotId: 22,
    routeId: 32,
    groupId: null,
  };
}

function order(
  stopId: number,
  tile: { x: number; y: number },
  load: RouteOrderDraft['load'],
  waitTicks = 0,
  cargoId: string | null = null,
): RouteOrderDraft {
  return { stopId, tile, load, waitTicks, cargoId };
}

describe('FLT-016 fleet draft types', () => {
  test('vehicle drafts describe trucks, trains, planes and boats as plain JSON', () => {
    const drafts: VehicleDraft[] = [truckDraft(), trainDraft(), planeDraft(), boatDraft()];
    expect(drafts.length).toBe(4);
    expect([...new Set(drafts.map((d) => d.transport))].sort()).toEqual(['boat', 'plane', 'train', 'truck']);

    for (const draft of drafts) {
      expect(isTransportKind(draft.transport)).toBe(true);
      expect(draft.typeId.length).toBeGreaterThan(0);
      expect(typeof draft.name).toBe('string');
      expect(draft.depotId).not.toBeNull();
      expect(isDepotKind(DEPOT_KIND_FOR_TRANSPORT[draft.transport])).toBe(true);
      expect(roundTrip(draft)).toEqual(draft);
    }

    // The train draft carries its consist recipe in wagon order.
    const train = trainDraft();
    expect(train.transport).toBe('train');
    expect(train.typeId).toBe('freight_hauler');
    expect(train.wagonTypeIds).toEqual(['open_wagon', 'van_wagon', 'open_wagon']);
    expect(roundTrip(train).wagonTypeIds).toEqual(train.wagonTypeIds);

    // A draft may start before a depot, route or group is chosen.
    const bare = truckDraft();
    bare.depotId = null;
    bare.routeId = null;
    bare.groupId = null;
    expect(roundTrip(bare)).toEqual(bare);
    expect(bare.depotId).toBeNull();
    expect(bare.routeId).toBeNull();
    expect(bare.groupId).toBeNull();
  });

  test('route drafts describe stop call plans for all four transport kinds', () => {
    const routes: RouteDraft[] = [
      {
        name: 'Farm to hub',
        transport: 'truck',
        orders: [order(10, { x: 10, y: 20 }, 'full'), order(11, { x: 11, y: 20 }, 'transfer', 0, 'grain')],
        groupId: 40,
      },
      {
        name: 'Hub to market',
        transport: 'train',
        orders: [order(11, { x: 11, y: 20 }, 'load'), order(10, { x: 10, y: 20 }, 'noLoad')],
        groupId: 40,
      },
      {
        name: 'River grain',
        transport: 'boat',
        orders: [order(12, { x: 12, y: 20 }, 'wait', 40), order(10, { x: 10, y: 20 }, 'skip')],
        groupId: null,
      },
      {
        name: 'Air mail',
        transport: 'plane',
        orders: [order(13, { x: 13, y: 20 }, 'load'), order(12, { x: 12, y: 20 }, 'noLoad')],
        groupId: null,
      },
    ];

    expect(routes.map((r) => r.transport)).toEqual(['truck', 'train', 'boat', 'plane']);
    for (const route of routes) {
      expect(isTransportKind(route.transport)).toBe(true);
      expect(route.orders.length).toBeGreaterThanOrEqual(2);
      expect(new Set(route.orders.map((o) => o.stopId)).size).toBe(2);
      for (const call of route.orders) {
        expect(call.stopId).toBeGreaterThan(0);
        expect(Number.isInteger(call.tile.x)).toBe(true);
        expect(Number.isInteger(call.tile.y)).toBe(true);
        if (call.load === 'wait') expect(call.waitTicks).toBeGreaterThan(0);
        else expect(call.waitTicks).toBe(0);
      }
      expect(roundTrip(route)).toEqual(route);
    }

    const transfer = routes[0].orders[1];
    expect(transfer.load).toBe('transfer');
    expect(transfer.cargoId).toBe('grain');
    expect(roundTrip(routes[0]).orders[1]).toEqual(transfer);
  });

  test('depot assignments cover new vehicle drafts and existing vehicles for all transports', () => {
    expect(DEPOT_KIND_FOR_TRANSPORT).toEqual({
      truck: 'road_depot',
      train: 'rail_depot',
      plane: 'hangar',
      boat: 'boatyard',
    });

    const newAssignments: DepotAssignment[] = [
      {
        depotId: 20,
        depotKind: DEPOT_KIND_FOR_TRANSPORT.truck,
        transport: 'truck',
        vehicleId: null,
        vehicleDraft: truckDraft(),
      },
      {
        depotId: 21,
        depotKind: DEPOT_KIND_FOR_TRANSPORT.train,
        transport: 'train',
        vehicleId: null,
        vehicleDraft: trainDraft(),
      },
      {
        depotId: 23,
        depotKind: DEPOT_KIND_FOR_TRANSPORT.plane,
        transport: 'plane',
        vehicleId: null,
        vehicleDraft: planeDraft(),
      },
      {
        depotId: 22,
        depotKind: DEPOT_KIND_FOR_TRANSPORT.boat,
        transport: 'boat',
        vehicleId: null,
        vehicleDraft: boatDraft(),
      },
    ];

    expect(newAssignments.map((a) => a.transport)).toEqual(['truck', 'train', 'plane', 'boat']);
    for (const assignment of newAssignments) {
      expect(assignment.depotKind).toBe(DEPOT_KIND_FOR_TRANSPORT[assignment.transport]);
      expect(isDepotKind(assignment.depotKind)).toBe(true);
      expect(assignment.vehicleId).toBeNull();
      expect(assignment.vehicleDraft).not.toBeNull();
      expect(assignment.vehicleDraft?.transport).toBe(assignment.transport);
      expect(assignment.vehicleDraft?.depotId).toBe(assignment.depotId);
      expect(roundTrip(assignment)).toEqual(assignment);
    }

    const existingByTransport: DepotAssignment[] = [
      { depotId: 20, depotKind: 'road_depot', transport: 'truck', vehicleId: 100, vehicleDraft: null },
      { depotId: 21, depotKind: 'rail_depot', transport: 'train', vehicleId: 200, vehicleDraft: null },
      { depotId: 23, depotKind: 'hangar', transport: 'plane', vehicleId: 300, vehicleDraft: null },
      { depotId: 22, depotKind: 'boatyard', transport: 'boat', vehicleId: 400, vehicleDraft: null },
    ];
    for (const assignment of existingByTransport) {
      expect(assignment.vehicleId).not.toBeNull();
      expect(assignment.vehicleDraft).toBeNull();
      expect(assignment.depotKind).toBe(DEPOT_KIND_FOR_TRANSPORT[assignment.transport]);
      expect(roundTrip(assignment)).toEqual(assignment);
    }
  });

  test('draft type source is type-only and has no Three.js or render imports', () => {
    const root = path.resolve(import.meta.dir, '../../..');
    const source = readFileSync(path.join(root, 'src/sim/fleet/draftTypes.ts'), 'utf8');
    expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*render[^'"]*['"]/);
    const valueImports = source
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('import ') && !line.startsWith('import type '));
    expect(valueImports).toEqual([]);
  });
});
