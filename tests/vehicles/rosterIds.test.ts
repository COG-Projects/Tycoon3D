import { describe, expect, test } from 'bun:test';
import { AIRCRAFT_VEHICLE_TYPES } from '../../src/data/vehicles/aircraft';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../src/data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import { ALL_TRUCK_TYPES } from '../../src/data/vehicles/stage3';
import type { VehicleType } from '../../src/data/vehicles/types';
import { buyVehicle, checkBuyVehicle, type VehicleActionOptions } from '../../src/sim/fleet/actions';
import { LIVE_VEHICLE_REGISTRY, liveVehicleType } from '../../src/sim/fleet/liveMovement';
import type { Depot } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import {
  computeUnlockProgress,
  createUnlockState,
  createVehicleRegistry,
  getVehicleType,
} from '../../src/sim/unlocks/registry';

const SEED = 31337;
const OLD_SHIP_ID = 'e_tanker';
const NEW_SHIP_ID = 'e_ship_tanker';

const ALL_VEHICLE_TYPES: readonly VehicleType[] = [
  ...ALL_TRUCK_TYPES,
  ...RAIL_LOCO_TYPES,
  ...RAIL_WAGON_TYPES,
  ...AIRCRAFT_VEHICLE_TYPES,
  ...SHIP_VEHICLE_TYPES,
];

describe('VEH-019 vehicle roster ids', () => {
  test('78 vehicle entries produce 78 unique ids', () => {
    expect(ALL_VEHICLE_TYPES.length).toBe(78);
    const ids = ALL_VEHICLE_TYPES.map((type) => type.id);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    expect(duplicates).toEqual([]);
    expect(new Set(ids).size).toBe(78);

    // The ship E-Tanker now has its own id; only the truck keeps e_tanker.
    const ships = SHIP_VEHICLE_TYPES.map((type) => type.id);
    expect(ships).toContain(NEW_SHIP_ID);
    expect(ships).not.toContain(OLD_SHIP_ID);
    expect(SHIP_VEHICLE_TYPES.length).toBe(16);
    expect(new Set(ships).size).toBe(16);
    expect(ALL_VEHICLE_TYPES.filter((type) => type.id === OLD_SHIP_ID).map((type) => type.transport)).toEqual(['truck']);
    expect(ALL_VEHICLE_TYPES.filter((type) => type.id === NEW_SHIP_ID).map((type) => type.transport)).toEqual(['boat']);
    const ship = ALL_VEHICLE_TYPES.find((type) => type.id === NEW_SHIP_ID);
    expect(ship?.name).toBe('E-Tanker');
    expect(ship?.transport).toBe('boat');
    if (ship && 'purchaseCost' in ship) expect(ship.purchaseCost).toBe(130_000);

    const registry = createVehicleRegistry(ALL_VEHICLE_TYPES);
    expect(registry.types.length).toBe(78);
    expect(registry.byId.size).toBe(78);
    expect(registry.byId.has(OLD_SHIP_ID)).toBe(true);
    expect(registry.byId.has(NEW_SHIP_ID)).toBe(true);

    // The live registry keeps both the truck and the ship.
    expect(LIVE_VEHICLE_REGISTRY.types.length).toBe(78);
    expect(LIVE_VEHICLE_REGISTRY.byId.size).toBe(78);
    expect(liveVehicleType(NEW_SHIP_ID)?.transport).toBe('boat');
    expect(liveVehicleType(OLD_SHIP_ID)?.transport).toBe('truck');
  });

  test('the registry rejects duplicate ids in tests', () => {
    const good = createVehicleRegistry(ALL_VEHICLE_TYPES);
    expect(good.byId.size).toBe(78);

    const ship = SHIP_VEHICLE_TYPES.find((type) => type.id === NEW_SHIP_ID);
    expect(ship).toBeDefined();
    if (!ship) return;

    // Same id twice within one transport.
    expect(() => createVehicleRegistry([...SHIP_VEHICLE_TYPES, SHIP_VEHICLE_TYPES[0]])).toThrow(
      'Duplicate vehicle type id: river_barge',
    );
    // Same id across two transports must also be rejected.
    expect(() => createVehicleRegistry([...ALL_VEHICLE_TYPES, { ...ship, id: OLD_SHIP_ID }])).toThrow(
      `Duplicate vehicle type id: ${OLD_SHIP_ID}`,
    );
    expect(() => createVehicleRegistry([ship, { ...ship }])).toThrow(
      `Duplicate vehicle type id: ${NEW_SHIP_ID}`,
    );
  });

  test('the renamed ship is unlockable and buyable by its new id', () => {
    const registry = createVehicleRegistry(ALL_VEHICLE_TYPES);
    const ship = getVehicleType(NEW_SHIP_ID, registry);
    expect(ship.transport).toBe('boat');
    expect(ship.name).toBe('E-Tanker');
    expect(ship.purchaseCost).toBe(130_000);

    // Locked at its intro year with no milestones, unlocked by its liquid-haul milestone.
    const fresh = createUnlockState();
    expect(computeUnlockProgress(ship, fresh, 2015).unlocked).toBe(false);
    expect(computeUnlockProgress(ship, fresh, 2014).unlocked).toBe(false);
    const ready = createUnlockState();
    ready.milestones['unitsByCargoClass.liquid'] = 1_000;
    const unlocked = computeUnlockProgress(ship, ready, 2015);
    expect(unlocked.unlocked).toBe(true);
    expect(unlocked.via).toBe('requirements');
    expect(computeUnlockProgress(getVehicleType(NEW_SHIP_ID, LIVE_VEHICLE_REGISTRY), ready, 2015).unlocked).toBe(
      true,
    );

    // Live buy action with the live registry: the new ship id works, the old boat id does not.
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const tile = { x: 2, y: 2 };
    const boatyard: Depot = {
      id: 9002,
      kind: 'boatyard',
      tile: { ...tile },
      orientation: 2,
      tiles: [{ ...tile }],
    };
    const options: VehicleActionOptions = {
      registry: LIVE_VEHICLE_REGISTRY,
      fleetDepots: [boatyard],
    };
    const request = { transport: 'boat' as const, typeId: NEW_SHIP_ID, depotId: boatyard.id };
    expect(checkBuyVehicle(sim.state, request, options)).toEqual({ ok: true, cost: 130_000 });
    const beforeMoney = sim.state.money;
    const bought = buyVehicle(sim.state, request, options);
    expect(bought.ok).toBe(true);
    expect(bought.cost).toBe(130_000);
    expect(bought.vehicle?.transport).toBe('boat');
    expect(bought.vehicle?.typeId).toBe(NEW_SHIP_ID);
    expect(bought.vehicle?.units.map((unit) => unit.typeId)).toEqual([NEW_SHIP_ID]);
    expect(sim.state.money).toBe(beforeMoney - 130_000);

    const oldIdBoat = checkBuyVehicle(
      sim.state,
      { transport: 'boat', typeId: OLD_SHIP_ID, depotId: boatyard.id },
      options,
    );
    expect(oldIdBoat.ok).toBe(false);
  });
});
