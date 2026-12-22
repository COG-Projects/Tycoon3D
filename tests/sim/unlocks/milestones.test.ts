import { describe, expect, test } from 'bun:test';
import { AIRCRAFT_VEHICLE_TYPES } from '../../../src/data/vehicles/aircraft';
import { RAIL_VEHICLE_TYPES } from '../../../src/data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../../../src/data/vehicles/ships';
import { ALL_TRUCK_TYPES } from '../../../src/data/vehicles/stage3';
import { MilestoneUnlockHooks } from '../../../src/sim/fleet/milestoneHooks';
import { CARGO_CLASSES } from '../../../src/data/vehicles/types';
import type { GameState } from '../../../src/sim/types';
import {
  MILESTONE_VEHICLE_REGISTRY,
  collectCompanyMilestoneStats,
} from '../../../src/sim/unlocks/milestones';
import { createUnlockState } from '../../../src/sim/unlocks/registry';

function rosterTypes() {
  return [
    ...ALL_TRUCK_TYPES,
    ...RAIL_VEHICLE_TYPES,
    ...AIRCRAFT_VEHICLE_TYPES,
    ...SHIP_VEHICLE_TYPES,
  ];
}

describe('VEH-021 milestone vehicle registry and live delivery unlocks', () => {
  test('registry covers every vehicle type in all rosters exactly once', () => {
    const roster = rosterTypes();
    const uniqueIds = new Set(roster.map((type) => type.id));
    expect(roster.length).toBe(uniqueIds.size);
    expect(uniqueIds.size).toBe(78);
    expect(MILESTONE_VEHICLE_REGISTRY.types.length).toBe(uniqueIds.size);
    for (const id of uniqueIds) {
      expect(MILESTONE_VEHICLE_REGISTRY.byId.has(id)).toBe(true);
    }
    for (const transport of ['truck', 'train', 'plane', 'boat'] as const) {
      expect(MILESTONE_VEHICLE_REGISTRY.types.some((type) => type.transport === transport)).toBe(true);
    }
  });

  test('a live delivery of every cargo class unlocks truck, boat and plane types once', () => {
    const cargoUnits = CARGO_CLASSES.map((cargoClass) => {
      const type = MILESTONE_VEHICLE_REGISTRY.types.find(
        (candidate) => candidate.transport === 'truck' && candidate.cargoClasses.includes(cargoClass),
      );
      if (!type) throw new Error(`no truck for ${cargoClass}`);
      return { typeId: type.id };
    });
    const game = {
      day: 0,
      money: 1_000_000,
      vehicles: [
        {
          id: 1,
          name: 'Hauler',
          transport: 'truck',
          typeId: 'small_truck',
          status: 'idle',
          routeId: null,
          groupId: null,
          tile: { x: 1, y: 1 },
          lastDir: { dx: 1, dy: 0 },
          orders: [],
          units: cargoUnits.map((unit, index) => ({
            id: index + 1,
            typeId: unit.typeId,
            condition: 1,
            cargo: null,
          })),
          currentOrder: -1,
          path: [],
          pathIndex: 0,
          progress: 0,
          dwellTicks: 0,
          dwellReason: null,
          alert: null,
        },
      ],
      routes: [],
      ledger: [{ id: 1, day: 0, category: 'delivery', amount: 500, refId: null, note: 'live' }],
      company: {
        id: 1,
        name: 'Tycoon Transport',
        cash: 1_000_000,
        debt: 0,
        stats: {
          deliveries: 1000,
          routes: 100,
          vehiclesOwned: 100,
          companyValue: 10_000_000,
          'ownedByTransport.truck': 100,
          'ownedByTransport.train': 100,
          'ownedByTransport.plane': 100,
          'ownedByTransport.boat': 100,
          'unitsByCargoClass.general': 5000,
          'unitsByCargoClass.bulk': 5000,
          'unitsByCargoClass.liquid': 5000,
          'unitsByCargoClass.chilled': 5000,
          'unitsByCargoClass.heavy': 5000,
          'unitsByCargoClass.mail': 5000,
          contractsCompleted: 20,
        },
      },
      unlocks: createUnlockState(),
    } as unknown as GameState;
    const stats = collectCompanyMilestoneStats(game, MILESTONE_VEHICLE_REGISTRY);
    expect(stats.deliveries).toBe(1000);
    expect(stats.unitsByCargoClass.general).toBeGreaterThan(0);

    const hooks = new MilestoneUnlockHooks({ year: 2015 });
    const first = hooks.apply(game);
    expect(first).not.toBeNull();
    const unlocked = new Set(first!.unlockedTypeIds);
    for (const [transport, id] of [
      ['truck', 'city_van'],
      ['boat', 'river_barge'],
      ['plane', 'sky_hopper'],
    ] as const) {
      expect(MILESTONE_VEHICLE_REGISTRY.byId.get(id)!.transport).toBe(transport);
      expect(unlocked.has(id)).toBe(true);
    }
    expect(unlocked.size).toBe(first!.unlockedTypeIds.length);
    expect(first!.events.length).toBe(first!.unlockedTypeIds.length);

    const second = hooks.apply(game);
    expect(second).not.toBeNull();
    expect(second!.unlockedTypeIds).toEqual([]);
    expect(second!.events).toEqual([]);
  });
});
