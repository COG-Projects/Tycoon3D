import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { RAIL_VEHICLE_TYPES } from '../../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import type { BoatVehicleType, PlaneVehicleType } from '../../../src/data/vehicles/types';
import { validateGameState } from '../../../src/save';
import { buyVehicle } from '../../../src/sim/fleet/actions';
import {
  BREAKDOWN_ALERT,
  SERVICE_RULES,
  applyReliabilityIncident,
  applyVehicleWear,
  checkServiceVehicle,
  getAgeMileageWear,
  getBreakdownChance,
  getDelayChance,
  getIncidentDelayTicks,
  getReliabilityRoll,
  getUnitReliability,
  getUnitServiceCost,
  getUsageWear,
  getVehicleReliability,
  resolveReliabilityIncident,
  runReliabilityCheck,
  serviceVehicle,
  wearUnit,
  type ReliabilityIncident,
  type ServiceOptions,
  type ServiceVehicleRequest,
} from '../../../src/sim/fleet/service';
import {
  advanceRefits,
  checkRefitVehicle,
  getRefitJobForVehicle,
  startRefit,
} from '../../../src/sim/fleet/refit';
import { syncFleetFromTruck } from '../../../src/sim/fleet/state';
import { getEffectiveReliability, getVehicleCapacity } from '../../../src/sim/fleet/stats';
import type { Depot, TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { DEPOT_KIND_FOR_TRANSPORT } from '../../../src/sim/fleet/draftTypes';
import { ledgerTotals, reconcileCash, validateLedger } from '../../../src/sim/economy/ledger';
import { Simulation } from '../../../src/sim/simulation';
import { createVehicleRegistry, type VehicleRegistry } from '../../../src/sim/unlocks/registry';
import type { GameState } from '../../../src/sim/types';

const SEED = 31337;

const STARTER_UNLOCK = { starter: true, year: null, milestones: [], contract: null } as const;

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

const TEST_REGISTRY: VehicleRegistry = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  ...RAIL_VEHICLE_TYPES,
  SKY_HOPPER,
  RIVER_BARGE,
]);

function makeFleetDepots(): { rail: Depot; boat: Depot; plane: Depot; road: Depot } {
  return {
    rail: {
      id: 9001,
      kind: 'rail_depot',
      tile: { x: 10, y: 10 },
      orientation: 1,
      tiles: [{ x: 10, y: 10 }],
    },
    boat: {
      id: 9002,
      kind: 'boatyard',
      tile: { x: 12, y: 10 },
      orientation: 2,
      tiles: [{ x: 12, y: 10 }],
    },
    plane: {
      id: 9003,
      kind: 'hangar',
      tile: { x: 14, y: 10 },
      orientation: 3,
      tiles: [{ x: 14, y: 10 }],
    },
    road: {
      id: 9004,
      kind: 'road_depot',
      tile: { x: 16, y: 10 },
      orientation: 0,
      tiles: [{ x: 16, y: 10 }],
    },
  };
}

const DEPOTS = makeFleetDepots();
const ALL_DEPOTS: Depot[] = [DEPOTS.road, DEPOTS.rail, DEPOTS.plane, DEPOTS.boat];

function serviceOptions(extra: Partial<ServiceOptions> = {}): ServiceOptions {
  return { registry: TEST_REGISTRY, fleetDepots: ALL_DEPOTS, ...extra };
}

type PlainState = GameState;

function plain(sim: Simulation): PlainState {
  return JSON.parse(JSON.stringify(sim.state)) as PlainState;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function freshSim(): Simulation {
  return Simulation.newGame(SEED);
}

function buy(
  state: GameState,
  transport: TransportKind,
  typeId: string,
  depotId: number,
  name?: string,
): VehicleState {
  const request: Record<string, unknown> = { transport, typeId, depotId };
  if (name !== undefined) request.name = name;
  const result = buyVehicle(
    state,
    request as unknown as Parameters<typeof buyVehicle>[1],
    serviceOptions(),
  );
  expect(result.ok).toBe(true);
  expect(result.error).toBeUndefined();
  return result.vehicle!;
}

function tickN(sim: Simulation, ticks: number): void {
  for (let i = 0; i < ticks; i++) sim.tick();
}

function withVehicle<T>(
  sim: Simulation,
  vehicleId: number,
  patch: Partial<VehicleState>,
  run: () => T,
): T {
  const vehicle = sim.state.vehicles.find((v) => v.id === vehicleId)!;
  const saved: Partial<VehicleState> = {
    status: vehicle.status,
    path: vehicle.path,
    pathIndex: vehicle.pathIndex,
    progress: vehicle.progress,
    tile: vehicle.tile,
    dwellTicks: vehicle.dwellTicks,
    dwellReason: vehicle.dwellReason,
    alert: vehicle.alert,
  };
  Object.assign(vehicle, patch);
  try {
    return run();
  } finally {
    Object.assign(vehicle, saved);
  }
}

function findFreeLandTile(sim: Simulation): { x: number; y: number } {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!sim.inBounds(x, y)) continue;
      const i = sim.index(x, y);
      if (sim.state.heights[i] <= 0 || sim.state.roads[i]) continue;
      if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) continue;
      if (sim.townBuildingAt(x, y)) continue;
      return { x, y };
    }
  }
  throw new Error('No free land tile found');
}

describe('FLT-010 depot service and reliability', () => {
  test('service rules and wear helpers follow the default tuning', () => {
    expect(SERVICE_RULES).toEqual({
      ageWearTicks: 58_400,
      mileageWearTiles: 8_000,
      ageWear: 0.25,
      mileageWear: 0.35,
      minCondition: 0.05,
      repairRate: 0.06,
      minServiceCost: 20,
      breakdownChanceScale: 0.25,
      delayChanceScale: 0.5,
      delayBaseTicks: 6,
      breakdownBaseTicks: 18,
    });
    expect(SERVICE_RULES.ageWearTicks).toBe(SETTINGS.ticksPerDay * 365 * 8);
    expect(DEPOT_KIND_FOR_TRANSPORT).toEqual({
      truck: 'road_depot',
      train: 'rail_depot',
      plane: 'hangar',
      boat: 'boatyard',
    });

    // Wear grows with age ticks and mileage tiles, and bad inputs count as no use.
    expect(getUsageWear(0, 0)).toBe(0);
    expect(getUsageWear(58_400, 0)).toBe(0.25);
    expect(getUsageWear(0, 8_000)).toBe(0.35);
    expect(getUsageWear(58_400, 8_000)).toBe(0.6);
    expect(getUsageWear(29_200, 4_000)).toBe(0.3);
    expect(getUsageWear(1_000, 0)).toBe(0.004281);
    expect(getUsageWear(0, 1_000)).toBe(0.04375);
    expect(getUsageWear(-100, -50)).toBe(0);
    expect(getUsageWear(Number.NaN, Number.POSITIVE_INFINITY)).toBe(0);
    expect(getUsageWear(10_000_000, 0)).toBe(1);
    expect(
      getUsageWear(10, 5, {
        ...SERVICE_RULES,
        ageWearTicks: 100,
        ageWear: 0.5,
        mileageWearTiles: 50,
        mileageWear: 0.5,
      }),
    ).toBe(0.1);

    const ageMileageUnit = { ageTicks: 29_200, mileage: 4_000 };
    expect(getAgeMileageWear(ageMileageUnit)).toBe(0.3);
    expect(ageMileageUnit).toEqual({ ageTicks: 29_200, mileage: 4_000 });

    // One truck unit loses condition with age, then mileage, and reliability drops with it.
    const sim = freshSim();
    const truck = buy(sim.state, 'truck', 'small_truck', DEPOTS.road.id);
    const unit = truck.units[0];
    expect(truck.status).toBe('idle');
    expect(getVehicleReliability(truck, TEST_REGISTRY)).toBeCloseTo(0.9, 10);
    expect(getUnitReliability(unit, TEST_REGISTRY.byId.get('small_truck')!)).toBeCloseTo(0.9, 10);

    const ageWear = wearUnit(unit, 58_400, 0);
    expect(ageWear).toEqual({
      unitId: unit.id,
      typeId: 'small_truck',
      conditionBefore: 1,
      conditionAfter: 0.75,
      wear: 0.25,
    });
    expect(unit.condition).toBe(0.75);
    expect(getUnitReliability(unit, TEST_REGISTRY.byId.get('small_truck')!)).toBeCloseTo(0.675, 10);
    expect(getVehicleReliability(truck, TEST_REGISTRY)).toBeCloseTo(0.675, 10);

    const mileageWear = wearUnit(unit, 0, 8_000);
    expect(mileageWear).toEqual({
      unitId: unit.id,
      typeId: 'small_truck',
      conditionBefore: 0.75,
      conditionAfter: 0.4,
      wear: 0.35,
    });
    expect(getVehicleReliability(truck, TEST_REGISTRY)).toBeCloseTo(0.36, 10);

    // Heavy wear stops at the condition floor; bad inputs change nothing.
    const floored = wearUnit(unit, 10_000_000, 10_000_000);
    expect(floored.conditionAfter).toBe(0.05);
    expect(floored.wear).toBe(0.35);
    expect(unit.condition).toBe(0.05);
    const kept = wearUnit(unit, -500, Number.NaN);
    expect(kept.conditionAfter).toBe(0.05);
    expect(kept.wear).toBe(0);
    expect(unit.condition).toBe(0.05);

    // Trains wear per unit: loco and wagons each lose their own condition.
    const trainSim = freshSim();
    const train = buy(trainSim.state, 'train', 'yard_shunter', DEPOTS.rail.id);
    // Buy a consist with one wagon by swapping in a fresh train through buyVehicle directly.
    const strong = freshSim();
    const consistResult = buyVehicle(
      strong.state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon'],
        depotId: DEPOTS.rail.id,
      },
      serviceOptions(),
    );
    expect(consistResult.ok).toBe(true);
    const consist = consistResult.vehicle!;
    const locoOnly = train;
    expect(locoOnly.units.length).toBe(1);
    const changes = applyVehicleWear(consist, 29_200, 4_000);
    expect(changes.length).toBe(2);
    expect(changes.map((c) => c.unitId)).toEqual(consist.units.map((u) => u.id));
    expect(changes.every((c) => c.conditionBefore === 1 && c.conditionAfter === 0.7 && c.wear === 0.3)).toBe(true);
    expect(consist.units.every((u) => u.condition === 0.7)).toBe(true);
    const locoType = TEST_REGISTRY.byId.get('yard_shunter')!;
    const wagonType = TEST_REGISTRY.byId.get('open_wagon')!;
    const expectedReliability = Math.min(
      getEffectiveReliability(locoType, 0.7),
      getEffectiveReliability(wagonType, 0.7),
    );
    expect(getVehicleReliability(consist, TEST_REGISTRY)).toBeCloseTo(expectedReliability, 10);
    expect(getVehicleReliability(consist, TEST_REGISTRY)).toBeLessThan(
      getVehicleReliability({ units: consist.units.map((u) => ({ ...u, condition: 1 })) }, TEST_REGISTRY),
    );
    expect(() => getVehicleReliability({ units: [] }, TEST_REGISTRY)).toThrow('Vehicle has no units.');
    expect(() =>
      getVehicleReliability({ units: [{ ...consist.units[0], typeId: 'unknown_type' }] }, TEST_REGISTRY),
    ).toThrow('Unknown vehicle type: unknown_type.');
  });

  test('truck wear lowers reliability and depot service restores it for a cost', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    expect(truck.name).toBe('Small Truck 1');
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 3_000);
    const unit = truck.units[0];

    // Age half an age horizon and half a mileage horizon: condition 1 -> 0.7.
    const changes = applyVehicleWear(truck, 29_200, 4_000);
    expect(changes).toEqual([
      {
        unitId: unit.id,
        typeId: 'small_truck',
        conditionBefore: 1,
        conditionAfter: 0.7,
        wear: 0.3,
      },
    ]);
    expect(unit.condition).toBe(0.7);
    expect(getVehicleReliability(truck, TEST_REGISTRY)).toBeCloseTo(0.63, 10);
    expect(validateGameState(plain(sim))).not.toBeNull();

    const request: ServiceVehicleRequest = { vehicleId: truck.id, depotId: DEPOTS.road.id };
    // Cost = round($3,000 * 0.06 * (1 - 0.7)) = $54.
    const checked = checkServiceVehicle(state, request, serviceOptions());
    expect(checked.ok).toBe(true);
    expect(checked.error).toBeUndefined();
    expect(checked.quote).toEqual({
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      transport: 'truck',
      units: [{ unitId: unit.id, typeId: 'small_truck', condition: 0.7, cost: 54 }],
      cost: 54,
    });
    expect(checked.cost).toBe(54);
    expect(checked.entry).toBeUndefined();
    // The preview changes nothing.
    expect(unit.condition).toBe(0.7);
    expect(state.money).toBe(opening);
    expect(state.ledger).toEqual([]);

    const nextIdBefore = state.nextId;
    const serviced = serviceVehicle(state, request, serviceOptions());
    expect(serviced.ok).toBe(true);
    expect(serviced.quote).toEqual(checked.quote);
    expect(serviced.cost).toBe(54);
    expect(serviced.entry).toEqual({
      id: nextIdBefore,
      day: 0,
      category: 'service',
      amount: -54,
      refId: truck.id,
      note: 'Vehicle service',
    });
    expect(state.ledger).toEqual([serviced.entry]);
    expect(state.nextId).toBe(nextIdBefore + 1);
    expect(state.money).toBe(opening - 54);
    expect(unit.condition).toBe(1);
    expect(getVehicleReliability(truck, TEST_REGISTRY)).toBeCloseTo(0.9, 10);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 1,
      income: 0,
      expenses: 54,
      net: -54,
    });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // A like-new vehicle needs no service and nothing changes.
    const after = JSON.stringify(state);
    expect(checkServiceVehicle(state, request, serviceOptions())).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 is already in like-new condition.',
    });
    expect(serviceVehicle(state, request, serviceOptions())).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 is already in like-new condition.',
    });
    expect(JSON.stringify(state)).toBe(after);

    // A tiny amount of wear still costs at least the $20 minimum charge.
    unit.condition = 0.99;
    const tiny = checkServiceVehicle(state, request, serviceOptions());
    expect(tiny.ok).toBe(true);
    expect(tiny.quote!.units[0].cost).toBe(20);
    expect(tiny.cost).toBe(20);
    expect(getUnitServiceCost(TEST_REGISTRY.byId.get('small_truck')!, 0.99)).toBe(20);

    // Fully worn unit: round($3,000 * 0.06 * 0.95) = $171.
    unit.condition = 0.05;
    const worn = checkServiceVehicle(state, request, serviceOptions());
    expect(worn.ok).toBe(true);
    expect(worn.cost).toBe(171);
    expect(worn.quote!.units[0].condition).toBe(0.05);
    expect(getUnitServiceCost(TEST_REGISTRY.byId.get('small_truck')!, 1)).toBe(0);
    expect(getUnitServiceCost(TEST_REGISTRY.byId.get('small_truck')!, 0.5)).toBe(90);
  });

  test('service is per unit: train units are quoted and restored individually at a rail depot', () => {
    const sim = freshSim();
    const state = sim.state;
    const trainResult = buyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        depotId: DEPOTS.rail.id,
      },
      serviceOptions(),
    );
    expect(trainResult.ok).toBe(true);
    const train = trainResult.vehicle!;
    expect(train.name).toBe('Yard Shunter 1');
    expect(train.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'open_wagon', 'van_wagon']);
    expect(state.money).toBe(SETTINGS.startingMoney - 12_600);
    const opening = state.money;
    const [loco, openWagon, vanWagon] = train.units;
    loco.condition = 0.8;
    openWagon.condition = 0.5;
    vanWagon.condition = 1;

    // Whole vehicle quote: the loco and the open wagon need service, the van wagon does not.
    // Loco: round($8,000 * 0.06 * 0.2) = $96. Open wagon: round($2,200 * 0.06 * 0.5) = $66.
    const wholeRequest: ServiceVehicleRequest = { vehicleId: train.id, depotId: DEPOTS.rail.id };
    const wholeQuote = checkServiceVehicle(state, wholeRequest, serviceOptions());
    expect(wholeQuote.ok).toBe(true);
    expect(wholeQuote.quote).toEqual({
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      transport: 'train',
      units: [
        { unitId: loco.id, typeId: 'yard_shunter', condition: 0.8, cost: 96 },
        { unitId: openWagon.id, typeId: 'open_wagon', condition: 0.5, cost: 66 },
        { unitId: vanWagon.id, typeId: 'van_wagon', condition: 1, cost: 0 },
      ],
      cost: 162,
    });
    expect(wholeQuote.cost).toBe(162);

    // Service only the open wagon by unit ID.
    const singleRequest: ServiceVehicleRequest = {
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      unitId: openWagon.id,
    };
    const singleCheck = checkServiceVehicle(state, singleRequest, serviceOptions());
    expect(singleCheck.ok).toBe(true);
    expect(singleCheck.quote).toEqual({
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      transport: 'train',
      units: [{ unitId: openWagon.id, typeId: 'open_wagon', condition: 0.5, cost: 66 }],
      cost: 66,
    });
    const nextIdBefore = state.nextId;
    const singleService = serviceVehicle(state, singleRequest, serviceOptions());
    expect(singleService.ok).toBe(true);
    expect(singleService.cost).toBe(66);
    expect(singleService.entry).toEqual({
      id: nextIdBefore,
      day: 0,
      category: 'service',
      amount: -66,
      refId: train.id,
      note: 'Vehicle service',
    });
    expect(openWagon.condition).toBe(1);
    expect(loco.condition).toBe(0.8);
    expect(vanWagon.condition).toBe(1);
    expect(state.money).toBe(opening - 66);
    expect(state.nextId).toBe(nextIdBefore + 1);

    // A full unit needs no work; bad unit IDs are refused.
    expect(
      serviceVehicle(state, { ...wholeRequest, unitId: vanWagon.id }, serviceOptions()),
    ).toEqual({ ok: false, error: `Unit ${vanWagon.id} is already in like-new condition.` });
    expect(checkServiceVehicle(state, { ...wholeRequest, unitId: vanWagon.id }, serviceOptions())).toEqual({
      ok: false,
      error: `Unit ${vanWagon.id} is already in like-new condition.`,
    });
    expect(checkServiceVehicle(state, { ...wholeRequest, unitId: 999_999 }, serviceOptions())).toEqual({
      ok: false,
      error: 'Unknown unit: 999999.',
    });
    expect(checkServiceVehicle(state, { ...wholeRequest, unitId: 0 }, serviceOptions())).toEqual({
      ok: false,
      error: 'Unit ID must be a positive integer.',
    });

    // Servicing the whole train now only charges for the loco ($96).
    const second = serviceVehicle(state, wholeRequest, serviceOptions());
    expect(second.ok).toBe(true);
    expect(second.quote!.units.map((unit) => unit.cost)).toEqual([96, 0, 0]);
    expect(second.cost).toBe(96);
    expect(loco.condition).toBe(1);
    expect(openWagon.condition).toBe(1);
    expect(vanWagon.condition).toBe(1);
    expect(state.money).toBe(opening - 66 - 96);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([-66, -96]);
    expect(state.ledger.every((entry) => entry.refId === train.id)).toBe(true);
    expect(state.ledger.every((entry) => entry.category === 'service')).toBe(true);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 2,
      income: 0,
      expenses: 162,
      net: -162,
    });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(getVehicleReliability(train, TEST_REGISTRY)).toBeCloseTo(
      Math.min(
        getEffectiveReliability(TEST_REGISTRY.byId.get('yard_shunter')!, 1),
        getEffectiveReliability(TEST_REGISTRY.byId.get('open_wagon')!, 1),
        getEffectiveReliability(TEST_REGISTRY.byId.get('van_wagon')!, 1),
      ),
      10,
    );
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Train service needs a rail depot, not a road depot.
    expect(
      checkServiceVehicle(state, { ...wholeRequest, depotId: DEPOTS.road.id }, serviceOptions()),
    ).toEqual({
      ok: false,
      error: 'Servicing a train needs a rail_depot; depot 9004 is a road_depot.',
    });

    // A train in transit cannot be serviced.
    withVehicle(
      sim,
      train.id,
      { status: 'driving', path: [{ x: 11, y: 10 }, { x: 12, y: 10 }], pathIndex: 0, progress: 0.4 },
      () => {
        expect(checkServiceVehicle(state, wholeRequest, serviceOptions())).toEqual({
          ok: false,
          error: 'Vehicle Yard Shunter 1 is in transit and cannot be serviced.',
        });
      },
    );
  });

  test('planes and boats are serviced at hangars and boatyards', () => {
    const sim = freshSim();
    const state = sim.state;
    const plane = buy(state, 'plane', 'sky_hopper', DEPOTS.plane.id);
    const boat = buy(state, 'boat', 'river_barge', DEPOTS.boat.id);
    expect(plane.name).toBe('Sky Hopper 1');
    expect(boat.name).toBe('River Barge 1');
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 8_000 - 7_000);
    plane.units[0].condition = 0.5;
    boat.units[0].condition = 0.2;

    // Wrong depot kinds are refused for planes and boats.
    expect(
      checkServiceVehicle(state, { vehicleId: plane.id, depotId: DEPOTS.road.id }, serviceOptions()),
    ).toEqual({
      ok: false,
      error: 'Servicing a plane needs a hangar; depot 9004 is a road_depot.',
    });
    expect(
      checkServiceVehicle(state, { vehicleId: plane.id, depotId: DEPOTS.boat.id }, serviceOptions()),
    ).toEqual({
      ok: false,
      error: 'Servicing a plane needs a hangar; depot 9002 is a boatyard.',
    });
    expect(
      checkServiceVehicle(state, { vehicleId: boat.id, depotId: DEPOTS.rail.id }, serviceOptions()),
    ).toEqual({
      ok: false,
      error: 'Servicing a boat needs a boatyard; depot 9001 is a rail_depot.',
    });
    expect(
      checkServiceVehicle(state, { vehicleId: boat.id, depotId: DEPOTS.plane.id }, serviceOptions()),
    ).toEqual({
      ok: false,
      error: 'Servicing a boat needs a boatyard; depot 9003 is a hangar.',
    });

    // Plane at hangar: round($8,000 * 0.06 * 0.5) = $240; 0.88 * 0.5 = 0.44 before service.
    expect(getVehicleReliability(plane, TEST_REGISTRY)).toBeCloseTo(0.44, 10);
    const planeCheck = checkServiceVehicle(state, { vehicleId: plane.id, depotId: DEPOTS.plane.id }, serviceOptions());
    expect(planeCheck.ok).toBe(true);
    expect(planeCheck.quote).toEqual({
      vehicleId: plane.id,
      depotId: DEPOTS.plane.id,
      transport: 'plane',
      units: [{ unitId: plane.units[0].id, typeId: 'sky_hopper', condition: 0.5, cost: 240 }],
      cost: 240,
    });
    const planeService = serviceVehicle(state, { vehicleId: plane.id, depotId: DEPOTS.plane.id }, serviceOptions());
    expect(planeService.ok).toBe(true);
    expect(planeService.entry).toEqual({
      id: planeService.entry!.id,
      day: 0,
      category: 'service',
      amount: -240,
      refId: plane.id,
      note: 'Vehicle service',
    });
    expect(plane.units[0].condition).toBe(1);
    expect(getVehicleReliability(plane, TEST_REGISTRY)).toBeCloseTo(0.88, 10);
    expect(state.money).toBe(opening - 240);

    // Boat at boatyard: round($7,000 * 0.06 * 0.8) = $336; 0.86 * 0.2 = 0.172 before service.
    expect(getVehicleReliability(boat, TEST_REGISTRY)).toBeCloseTo(0.172, 10);
    const boatCheck = checkServiceVehicle(state, { vehicleId: boat.id, depotId: DEPOTS.boat.id }, serviceOptions());
    expect(boatCheck.ok).toBe(true);
    expect(boatCheck.quote).toEqual({
      vehicleId: boat.id,
      depotId: DEPOTS.boat.id,
      transport: 'boat',
      units: [{ unitId: boat.units[0].id, typeId: 'river_barge', condition: 0.2, cost: 336 }],
      cost: 336,
    });
    const boatService = serviceVehicle(state, { vehicleId: boat.id, depotId: DEPOTS.boat.id }, serviceOptions());
    expect(boatService.ok).toBe(true);
    expect(boatService.entry).toEqual({
      id: boatService.entry!.id,
      day: 0,
      category: 'service',
      amount: -336,
      refId: boat.id,
      note: 'Vehicle service',
    });
    expect(boat.units[0].condition).toBe(1);
    expect(getVehicleReliability(boat, TEST_REGISTRY)).toBeCloseTo(0.86, 10);
    expect(state.money).toBe(opening - 240 - 336);

    expect(state.ledger.length).toBe(2);
    expect(state.ledger.map((entry) => entry.refId)).toEqual([plane.id, boat.id]);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([-240, -336]);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 2,
      income: 0,
      expenses: 576,
      net: -576,
    });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('service rejects wrong depots, transit, busy or misplaced vehicles and short cash without changes', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    truck.units[0].condition = 0.5;
    const before = JSON.stringify(state);
    const nextIdBefore = state.nextId;
    const base: ServiceVehicleRequest = { vehicleId: truck.id, depotId: DEPOTS.road.id };

    const badDepots: Array<[unknown, string]> = [
      [DEPOTS.rail.id, 'Servicing a truck needs a road_depot; depot 9001 is a rail_depot.'],
      [DEPOTS.plane.id, 'Servicing a truck needs a road_depot; depot 9003 is a hangar.'],
      [DEPOTS.boat.id, 'Servicing a truck needs a road_depot; depot 9002 is a boatyard.'],
      [0, 'Servicing a truck needs a road_depot.'],
      ['depot', 'Servicing a truck needs a road_depot.'],
      [999_999, 'Unknown depot: 999999.'],
    ];
    for (const [depotId, error] of badDepots) {
      expect(checkServiceVehicle(state, { ...base, depotId: depotId as number }, serviceOptions())).toEqual({
        ok: false,
        error,
      });
      expect(serviceVehicle(state, { ...base, depotId: depotId as number }, serviceOptions())).toEqual({
        ok: false,
        error,
      });
    }
    // Malformed extra depots are ignored, so only the legacy depots would be found.
    expect(
      checkServiceVehicle(state, base, serviceOptions({ fleetDepots: [{ id: 9004, kind: 'hangar' } as Depot] })),
    ).toEqual({ ok: false, error: 'Unknown depot: 9004.' });
    expect(
      checkServiceVehicle(state, base, serviceOptions({ registry: { byId: null } as unknown as VehicleRegistry })),
    ).toEqual({ ok: false, error: 'Service registry is not valid.' });

    const badRequests: Array<[unknown, string]> = [
      [null, 'Service request must be an object.'],
      [{ depotId: DEPOTS.road.id }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 0, depotId: DEPOTS.road.id }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 999_999, depotId: DEPOTS.road.id }, 'Unknown vehicle: 999999.'],
      [{ ...base, note: 42 }, 'Ledger note must be a string.'],
      [{ ...base, note: 'x'.repeat(201) }, 'Ledger note must be 200 characters or fewer.'],
      [{ ...base, unitId: 'one' }, 'Unit ID must be a positive integer.'],
      [{ ...base, unitId: 999_999 }, 'Unknown unit: 999999.'],
    ];
    for (const [request, error] of badRequests) {
      expect(checkServiceVehicle(state, request as ServiceVehicleRequest, serviceOptions())).toEqual({
        ok: false,
        error,
      });
      expect(serviceVehicle(state, request as ServiceVehicleRequest, serviceOptions())).toEqual({
        ok: false,
        error,
      });
    }

    // In-transit vehicles: driving, a live path or progress.
    withVehicle(sim, truck.id, { status: 'driving', path: [{ x: 16, y: 9 }, { x: 16, y: 10 }], pathIndex: 0, progress: 0.25 }, () => {
      const snapshot = JSON.stringify(state);
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be serviced.',
      });
      expect(serviceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be serviced.',
      });
      expect(JSON.stringify(state)).toBe(snapshot);
    });
    withVehicle(sim, truck.id, { status: 'idle', path: [{ x: 16, y: 9 }, { x: 16, y: 10 }], pathIndex: 0, progress: 0 }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be serviced.',
      });
    });
    withVehicle(sim, truck.id, { status: 'idle', path: [], pathIndex: 0, progress: 0.5 }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be serviced.',
      });
    });

    // Busy at a stop, in a depot job, or sold.
    withVehicle(sim, truck.id, { status: 'dwelling', dwellTicks: 4, dwellReason: 'dwell' }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is busy at a stop and cannot be serviced.',
      });
    });
    withVehicle(sim, truck.id, { status: 'queued', path: [], pathIndex: 0, progress: 0 }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is busy at a stop and cannot be serviced.',
      });
    });
    withVehicle(sim, truck.id, { status: 'servicing' }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is already being serviced or refitted.',
      });
    });
    withVehicle(sim, truck.id, { status: 'sold' }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 cannot be serviced while sold.',
      });
    });

    // Parked away from the depot; the depot anchor tile and paused status are allowed.
    withVehicle(sim, truck.id, { tile: { x: 0, y: 0 } }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 must be parked at depot 9004 to be serviced.',
      });
    });
    withVehicle(sim, truck.id, { tile: { x: 16, y: 10 } }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions()).ok).toBe(true);
    });
    withVehicle(sim, truck.id, { status: 'paused' }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions()).ok).toBe(true);
    });
    withVehicle(sim, truck.id, { status: 'waitingForRoute' }, () => {
      expect(checkServiceVehicle(state, base, serviceOptions()).ok).toBe(true);
    });

    expect(JSON.stringify(state)).toBe(before);
    expect(state.nextId).toBe(nextIdBefore);
    expect(state.money).toBe(SETTINGS.startingMoney - 3_000);
    expect(state.ledger).toEqual([]);
    expect(truck.units[0].condition).toBe(0.5);

    // Not enough cash: cost is reported and nothing changes.
    const cost = 90; // round($3,000 * 0.06 * 0.5)
    state.money = 10;
    const poor = JSON.stringify(state);
    expect(checkServiceVehicle(state, base, serviceOptions())).toEqual({
      ok: false,
      error: 'Not enough money for service.',
      cost,
    });
    expect(serviceVehicle(state, base, serviceOptions())).toEqual({
      ok: false,
      error: 'Not enough money for service.',
      cost,
    });
    expect(JSON.stringify(state)).toBe(poor);
    expect(truck.units[0].condition).toBe(0.5);
    expect(state.ledger).toEqual([]);
    expect(state.nextId).toBe(nextIdBefore);

    // Exact cash is enough.
    state.money = cost;
    const exact = serviceVehicle(state, base, serviceOptions());
    expect(exact.ok).toBe(true);
    expect(state.money).toBe(0);
    expect(truck.units[0].condition).toBe(1);
    expect(state.ledger.length).toBe(1);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('corrupt state and invalid service rules are refused before any change', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    truck.units[0].condition = 0.5;
    const base: ServiceVehicleRequest = { vehicleId: truck.id, depotId: DEPOTS.road.id };

    const basePlain = plain(sim);
    const corrupt: Array<[string, (raw: Record<string, any>) => void, string]> = [
      ['ledger', (raw) => (raw.ledger = null), 'Game state needs a ledger list to record a service.'],
      ['day', (raw) => (raw.day = -1), 'Game day must be a non-negative integer to record a ledger entry.'],
      ['nextId', (raw) => (raw.nextId = 0), 'Game nextId must be a positive integer to record a ledger entry.'],
      ['cash', (raw) => (raw.money = Number.NaN), 'Game cash must be a finite number to record a cash entry.'],
    ];
    for (const [name, edit, error] of corrupt) {
      const raw = clone(basePlain) as Record<string, any>;
      edit(raw);
      const snapshot = JSON.stringify(raw);
      expect(checkServiceVehicle(raw as GameState, base, serviceOptions()), name).toEqual({ ok: false, error });
      expect(serviceVehicle(raw as GameState, base, serviceOptions()), name).toEqual({ ok: false, error });
      expect(JSON.stringify(raw), name).toBe(snapshot);
    }

    const badRules: Array<[unknown, string]> = [
      [null, 'Service rules must be an object.'],
      ['rules', 'Service rules must be an object.'],
      [{ ageWearTicks: 'x' }, 'Service rules ageWearTicks must be a finite number.'],
      [{ ageWearTicks: 0 }, 'Service rules ageWearTicks must be a positive number.'],
      [{ mileageWearTiles: 0 }, 'Service rules mileageWearTiles must be a positive number.'],
      [{ ageWear: 2 }, 'Service rules ageWear must be between 0 and 1.'],
      [{ mileageWear: -0.1 }, 'Service rules mileageWear must be between 0 and 1.'],
      [{ minCondition: 1.5 }, 'Service rules minCondition must be between 0 and 1.'],
      [{ repairRate: 2 }, 'Service rules repairRate must be between 0 and 1.'],
      [{ breakdownChanceScale: 2 }, 'Service rules breakdownChanceScale must be between 0 and 1.'],
      [{ delayChanceScale: -1 }, 'Service rules delayChanceScale must be between 0 and 1.'],
      [{ minServiceCost: 1.5 }, 'Service rules minServiceCost must be a non-negative whole number.'],
      [{ minServiceCost: -1 }, 'Service rules minServiceCost must be a non-negative whole number.'],
      [{ delayBaseTicks: 0 }, 'Service rules delayBaseTicks must be a positive whole number.'],
      [{ breakdownBaseTicks: 1.5 }, 'Service rules breakdownBaseTicks must be a positive whole number.'],
    ];
    const beforeRules = JSON.stringify(state);
    for (const [rules, error] of badRules) {
      const options = serviceOptions({ rules: rules as Partial<typeof SERVICE_RULES> });
      expect(checkServiceVehicle(state, base, options)).toEqual({ ok: false, error });
      expect(serviceVehicle(state, base, options)).toEqual({ ok: false, error });
    }
    expect(JSON.stringify(state)).toBe(beforeRules);
    expect(state.ledger).toEqual([]);
    expect(truck.units[0].condition).toBe(0.5);
  });

  test('custom service rules set price and note; the legacy truck mirror is refused', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const opening = state.money;
    truck.units[0].condition = 0.9;
    // Custom rules: raw = $3,000 * 0.10 * 0.1 = $30, raised to the $50 minimum.
    const rules = { repairRate: 0.1, minServiceCost: 50 };
    const request: ServiceVehicleRequest = {
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      note: 'Annual service',
    };
    const checked = checkServiceVehicle(state, request, serviceOptions({ rules }));
    expect(checked.ok).toBe(true);
    expect(checked.quote!.units).toEqual([
      { unitId: truck.units[0].id, typeId: 'small_truck', condition: 0.9, cost: 50 },
    ]);
    expect(checked.cost).toBe(50);
    const serviced = serviceVehicle(state, request, serviceOptions({ rules }));
    expect(serviced.ok).toBe(true);
    expect(serviced.entry).toEqual({
      id: serviced.entry!.id,
      day: 0,
      category: 'service',
      amount: -50,
      refId: truck.id,
      note: 'Annual service',
    });
    expect(state.money).toBe(opening - 50);
    expect(truck.units[0].condition).toBe(1);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);

    // With minServiceCost 0 any damage still costs at least $1.
    truck.units[0].condition = 0.999;
    const cheap = checkServiceVehicle(
      state,
      { vehicleId: truck.id, depotId: DEPOTS.road.id },
      serviceOptions({ rules: { minServiceCost: 0 } }),
    );
    expect(cheap.ok).toBe(true);
    expect(cheap.cost).toBe(1);
    expect(getUnitServiceCost(TEST_REGISTRY.byId.get('small_truck')!, 0.999, { ...SERVICE_RULES, minServiceCost: 0 })).toBe(1);

    // The legacy single truck uses its own rules and is not serviced here.
    const legacySim = freshSim();
    const legacyState = legacySim.state;
    const roadTile = findFreeLandTile(legacySim);
    expect(legacySim.buildRoad(roadTile.x, roadTile.y).ok).toBe(true);
    expect(legacySim.buyTruck(roadTile.x, roadTile.y).ok).toBe(true);
    expect(legacyState.truck).not.toBeNull();
    const mirror = syncFleetFromTruck(legacyState);
    expect(mirror).not.toBeNull();
    const legacyBefore = JSON.stringify(legacyState);
    const legacyRequest: ServiceVehicleRequest = { vehicleId: mirror!.id, depotId: DEPOTS.road.id };
    expect(checkServiceVehicle(legacyState, legacyRequest, serviceOptions())).toEqual({
      ok: false,
      error: 'The legacy truck cannot be serviced; sell it and buy a fleet truck.',
    });
    expect(serviceVehicle(legacyState, legacyRequest, serviceOptions())).toEqual({
      ok: false,
      error: 'The legacy truck cannot be serviced; sell it and buy a fleet truck.',
    });
    expect(JSON.stringify(legacyState)).toBe(legacyBefore);
    expect(legacyState.ledger).toEqual([]);
  });

  test('low reliability resolves to deterministic delays and breakdowns', () => {
    expect(getBreakdownChance(1)).toBe(0);
    expect(getDelayChance(1)).toBe(0);
    expect(getBreakdownChance(0.5)).toBe(0.125);
    expect(getDelayChance(0.5)).toBe(0.25);
    expect(getBreakdownChance(0.2)).toBe(0.2);
    expect(getDelayChance(0.2)).toBe(0.4);
    expect(getBreakdownChance(0)).toBe(0.25);
    expect(getDelayChance(0)).toBe(0.5);
    expect(getBreakdownChance(0.18)).toBe(0.205);
    expect(getDelayChance(0.18)).toBe(0.41);
    expect(getBreakdownChance(2)).toBe(0);
    expect(getDelayChance(2)).toBe(0);
    expect(getBreakdownChance(-1)).toBe(0.25);
    expect(getDelayChance(-1)).toBe(0.5);
    expect(getBreakdownChance(Number.NaN)).toBe(0.25);
    expect(getDelayChance(Number.NaN)).toBe(0.5);

    expect(getIncidentDelayTicks(0.5, 'none')).toBe(0);
    expect(getIncidentDelayTicks(0.5, 'delay')).toBe(3);
    expect(getIncidentDelayTicks(0.5, 'breakdown')).toBe(9);
    expect(getIncidentDelayTicks(0.2, 'delay')).toBe(5);
    expect(getIncidentDelayTicks(0.2, 'breakdown')).toBe(14);
    expect(getIncidentDelayTicks(0, 'delay')).toBe(6);
    expect(getIncidentDelayTicks(0, 'breakdown')).toBe(18);

    // Reliability 0.5: breakdown up to 0.125, delay from 0.125 up to 0.375.
    expect(resolveReliabilityIncident(0.5, 0)).toEqual({ kind: 'breakdown', delayTicks: 9 });
    expect(resolveReliabilityIncident(0.5, 0.124)).toEqual({ kind: 'breakdown', delayTicks: 9 });
    expect(resolveReliabilityIncident(0.5, 0.125)).toEqual({ kind: 'delay', delayTicks: 3 });
    expect(resolveReliabilityIncident(0.5, 0.374)).toEqual({ kind: 'delay', delayTicks: 3 });
    expect(resolveReliabilityIncident(0.5, 0.375)).toEqual({ kind: 'none', delayTicks: 0 });
    expect(resolveReliabilityIncident(0.5, 0.9)).toEqual({ kind: 'none', delayTicks: 0 });
    expect(resolveReliabilityIncident(0.5, 1)).toEqual({ kind: 'none', delayTicks: 0 });

    // Reliability 0.2: breakdown up to 0.2, delay from 0.2 up to 0.6.
    expect(resolveReliabilityIncident(0.2, 0.1)).toEqual({ kind: 'breakdown', delayTicks: 14 });
    expect(resolveReliabilityIncident(0.2, 0.3)).toEqual({ kind: 'delay', delayTicks: 5 });
    expect(resolveReliabilityIncident(0.2, 0.7)).toEqual({ kind: 'none', delayTicks: 0 });

    // Full reliability never has an incident. Reliability 0 uses the full delays.
    for (const roll of [0, 0.001, 0.5, 0.999]) {
      expect(resolveReliabilityIncident(1, roll)).toEqual({ kind: 'none', delayTicks: 0 });
    }
    expect(resolveReliabilityIncident(0, 0.2)).toEqual({ kind: 'breakdown', delayTicks: 18 });
    expect(resolveReliabilityIncident(0, 0.3)).toEqual({ kind: 'delay', delayTicks: 6 });
    expect(resolveReliabilityIncident(0, 0.74)).toEqual({ kind: 'delay', delayTicks: 6 });
    expect(resolveReliabilityIncident(0, 0.75)).toEqual({ kind: 'none', delayTicks: 0 });

    // Out-of-range and non-finite rolls clamp; bad reliability counts as 0.
    expect(resolveReliabilityIncident(0.5, -1)).toEqual({ kind: 'breakdown', delayTicks: 9 });
    expect(resolveReliabilityIncident(0.5, 2)).toEqual({ kind: 'none', delayTicks: 0 });
    expect(resolveReliabilityIncident(0.5, Number.NaN)).toEqual({ kind: 'none', delayTicks: 0 });
    expect(resolveReliabilityIncident(Number.NaN, 0.1)).toEqual({ kind: 'breakdown', delayTicks: 18 });

    // Custom rules: no breakdowns, only delays, 4 base ticks at 0.5 reliability gives 2 ticks.
    const custom = {
      ...SERVICE_RULES,
      breakdownChanceScale: 0,
      delayChanceScale: 1,
      delayBaseTicks: 4,
      breakdownBaseTicks: 20,
    };
    expect(resolveReliabilityIncident(0.5, 0.05, custom)).toEqual({ kind: 'delay', delayTicks: 2 });
    expect(resolveReliabilityIncident(0.5, 0.49, custom)).toEqual({ kind: 'delay', delayTicks: 2 });
    expect(resolveReliabilityIncident(0.5, 0.5, custom)).toEqual({ kind: 'none', delayTicks: 0 });

    // Deterministic daily rolls: same inputs give the same roll, in [0, 1).
    const rollA = getReliabilityRoll(SEED, 5, 3);
    expect(rollA).toBe(getReliabilityRoll(SEED, 5, 3));
    expect(rollA).toBeGreaterThanOrEqual(0);
    expect(rollA).toBeLessThan(1);
    expect(getReliabilityRoll(SEED, 5, 4)).not.toBe(rollA);
    expect(getReliabilityRoll(SEED, 6, 3)).not.toBe(rollA);
    expect(getReliabilityRoll(SEED + 1, 5, 3)).not.toBe(rollA);
    for (let day = 0; day < 200; day++) {
      const roll = getReliabilityRoll(SEED, 11, day);
      expect(roll).toBeGreaterThanOrEqual(0);
      expect(roll).toBeLessThan(1);
    }
  });

  test('breakdowns and delays hold vehicles in place and never teleport them', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const unitBefore = clone(truck.units[0]);
    const moneyBefore = state.money;
    const ledgerBefore = clone(state.ledger);
    const lastDir = { dx: 0, dy: 1 };

    // Driving along a path with the truck on the tile it is leaving: path[pathIndex].
    withVehicle(
      sim,
      truck.id,
      {
        status: 'driving',
        tile: { x: 16, y: 10 },
        path: [{ x: 16, y: 9 }, { x: 16, y: 10 }, { x: 16, y: 11 }],
        pathIndex: 1,
        progress: 0.4,
        lastDir,
      },
      () => {
        expect(validateGameState(plain(sim))).not.toBeNull();
        const breakdown: ReliabilityIncident = { kind: 'breakdown', delayTicks: 9 };
        const result = applyReliabilityIncident(truck, breakdown);
        expect(result).toEqual({ ok: true, changed: true, tile: { x: 16, y: 10 } });
        // The truck stays on its tile: no teleport, no progress jump, no path movement.
        expect(truck.tile).toEqual({ x: 16, y: 10 });
        expect(truck.status).toBe('dwelling');
        expect(truck.path).toEqual([]);
        expect(truck.pathIndex).toBe(0);
        expect(truck.progress).toBe(0);
        expect(truck.dwellTicks).toBe(9);
        expect(truck.dwellReason).toBe('dwell');
        expect(truck.alert).toBe(BREAKDOWN_ALERT);
        expect(truck.lastDir).toEqual(lastDir);
        expect(truck.units).toEqual([unitBefore]);
        expect(state.money).toBe(moneyBefore);
        expect(state.ledger).toEqual(ledgerBefore);
        expect(validateGameState(plain(sim))).not.toBeNull();

        // Real simulation ticks during the hold do not move the truck.
        tickN(sim, 5);
        expect(truck.tile).toEqual({ x: 16, y: 10 });
        expect(truck.status).toBe('dwelling');
        expect(truck.path).toEqual([]);
        expect(truck.progress).toBe(0);
        expect(validateGameState(plain(sim))).not.toBeNull();

        // A delay extends an existing stop dwell and keeps its reason.
        truck.status = 'dwelling';
        truck.dwellTicks = 6;
        truck.dwellReason = 'fullLoad';
        truck.tile = { x: 16, y: 10 };
        const delayed = applyReliabilityIncident(truck, { kind: 'delay', delayTicks: 3 });
        expect(delayed).toEqual({ ok: true, changed: true, tile: { x: 16, y: 10 } });
        expect(truck.tile).toEqual({ x: 16, y: 10 });
        expect(truck.status).toBe('dwelling');
        expect(truck.dwellTicks).toBe(9);
        expect(truck.dwellReason).toBe('fullLoad');
        expect(truck.alert).toBe(BREAKDOWN_ALERT);

        // A delay on a driving vehicle stops it in place without a breakdown alert.
        truck.status = 'driving';
        truck.path = [{ x: 16, y: 10 }, { x: 16, y: 11 }];
        truck.pathIndex = 0;
        truck.progress = 0.5;
        truck.tile = { x: 16, y: 10 };
        truck.alert = null;
        truck.dwellTicks = 0;
        truck.dwellReason = null;
        const slowed = applyReliabilityIncident(truck, { kind: 'delay', delayTicks: 3 });
        expect(slowed).toEqual({ ok: true, changed: true, tile: { x: 16, y: 10 } });
        expect(truck.tile).toEqual({ x: 16, y: 10 });
        expect(truck.status).toBe('dwelling');
        expect(truck.path).toEqual([]);
        expect(truck.pathIndex).toBe(0);
        expect(truck.progress).toBe(0);
        expect(truck.dwellTicks).toBe(3);
        expect(truck.dwellReason).toBe('dwell');
        expect(truck.alert).toBeNull();

        // No incident changes nothing.
        const none = applyReliabilityIncident(truck, { kind: 'none', delayTicks: 0 });
        expect(none).toEqual({ ok: true, changed: false, tile: { x: 16, y: 10 } });
        expect(truck.status).toBe('dwelling');

        // Depot jobs and sold vehicles are left alone.
        truck.status = 'servicing';
        truck.dwellTicks = 0;
        truck.dwellReason = null;
        expect(applyReliabilityIncident(truck, { kind: 'breakdown', delayTicks: 9 })).toEqual({
          ok: true,
          changed: false,
          tile: { x: 16, y: 10 },
        });
        expect(truck.status).toBe('servicing');
        truck.status = 'sold';
        expect(applyReliabilityIncident(truck, { kind: 'delay', delayTicks: 3 }).changed).toBe(false);
        expect(truck.status).toBe('sold');

        // Bad incidents are refused without changes.
        expect(applyReliabilityIncident(truck, { kind: 'teleport', delayTicks: 1 } as unknown as ReliabilityIncident)).toEqual({
          ok: false,
          error: 'Reliability incident is not valid.',
          changed: false,
          tile: { x: 16, y: 10 },
        });
        expect(applyReliabilityIncident(truck, null as unknown as ReliabilityIncident)).toEqual({
          ok: false,
          error: 'Reliability incident is not valid.',
          changed: false,
          tile: { x: 16, y: 10 },
        });
        expect(applyReliabilityIncident(truck, { kind: 'delay', delayTicks: 0 })).toEqual({
          ok: false,
          error: 'Incident delay must be a positive whole number of ticks.',
          changed: false,
          tile: { x: 16, y: 10 },
        });
        expect(applyReliabilityIncident(truck, { kind: 'breakdown', delayTicks: 1.5 })).toEqual({
          ok: false,
          error: 'Incident delay must be a positive whole number of ticks.',
          changed: false,
          tile: { x: 16, y: 10 },
        });
        expect(truck.tile).toEqual({ x: 16, y: 10 });
        expect(truck.status).toBe('sold');
      },
    );
  });

  test('daily reliability checks use deterministic rolls and hold low-reliability vehicles', () => {
    const sim = freshSim();
    const state = sim.state;
    const truckA = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const truckB = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    expect(truckA.name).toBe('Small Truck 1');
    expect(truckB.name).toBe('Small Truck 2');
    truckA.units[0].condition = 0.2;
    expect(getVehicleReliability(truckA, TEST_REGISTRY)).toBeCloseTo(0.18, 10);
    expect(getVehicleReliability(truckB, TEST_REGISTRY)).toBeCloseTo(0.9, 10);

    // Find deterministic days for a breakdown and a delay on the worn truck.
    let breakdownDay = -1;
    let breakdownTicks = 0;
    let delayDay = -1;
    let delayTicks = 0;
    for (let day = 0; day < 500 && (breakdownDay < 0 || delayDay < 0); day++) {
      const roll = getReliabilityRoll(SEED, truckA.id, day);
      const incident = resolveReliabilityIncident(0.18, roll);
      if (incident.kind === 'breakdown' && breakdownDay < 0) {
        breakdownDay = day;
        breakdownTicks = incident.delayTicks;
      }
      if (incident.kind === 'delay' && delayDay < 0) {
        delayDay = day;
        delayTicks = incident.delayTicks;
      }
    }
    expect(breakdownDay).toBeGreaterThanOrEqual(0);
    expect(delayDay).toBeGreaterThanOrEqual(0);
    expect(breakdownTicks).toBe(Math.max(1, Math.round(18 * (1 - 0.18))));
    expect(delayTicks).toBe(Math.max(1, Math.round(6 * (1 - 0.18))));

    const driving: Partial<VehicleState> = {
      status: 'driving',
      tile: { x: 16, y: 9 },
      path: [{ x: 16, y: 9 }, { x: 16, y: 10 }],
      pathIndex: 0,
      progress: 0.3,
      dwellTicks: 0,
      dwellReason: null,
      alert: null,
    };
    Object.assign(truckA, driving);

    const breakdownResult = runReliabilityCheck(state, breakdownDay, serviceOptions());
    expect(breakdownResult.day).toBe(breakdownDay);
    expect(breakdownResult.checks.length).toBe(2);
    const entryA = breakdownResult.checks.find((entry) => entry.vehicleId === truckA.id)!;
    const entryB = breakdownResult.checks.find((entry) => entry.vehicleId === truckB.id)!;
    expect(entryA.reliability).toBeCloseTo(0.18, 10);
    expect(entryA.roll).toBe(getReliabilityRoll(SEED, truckA.id, breakdownDay));
    expect(entryA.kind).toBe('breakdown');
    expect(entryA.delayTicks).toBe(breakdownTicks);
    expect(entryA.applied).toBe(true);
    expect(entryB.roll).toBe(getReliabilityRoll(SEED, truckB.id, breakdownDay));
    const expectedB = resolveReliabilityIncident(0.9, entryB.roll);
    expect(entryB.kind).toBe(expectedB.kind);
    expect(entryB.delayTicks).toBe(expectedB.delayTicks);

    // The worn truck broke down on its tile: held in dwelling, path dropped, no teleport.
    expect(truckA.tile).toEqual({ x: 16, y: 9 });
    expect(truckA.status).toBe('dwelling');
    expect(truckA.path).toEqual([]);
    expect(truckA.pathIndex).toBe(0);
    expect(truckA.progress).toBe(0);
    expect(truckA.dwellTicks).toBe(breakdownTicks);
    expect(truckA.dwellReason).toBe('dwell');
    expect(truckA.alert).toBe(BREAKDOWN_ALERT);
    expect(breakdownResult.breakdowns).toBe(
      breakdownResult.checks.filter((entry) => entry.applied && entry.kind === 'breakdown').length,
    );
    expect(breakdownResult.breakdowns).toBeGreaterThanOrEqual(1);
    const savedBreakdown = validateGameState(plain(sim));
    expect(savedBreakdown).not.toBeNull();
    expect(savedBreakdown!.vehicles.find((v) => v.id === truckA.id)!.tile).toEqual({ x: 16, y: 9 });
    expect(savedBreakdown!.vehicles.find((v) => v.id === truckA.id)!.alert).toBe(BREAKDOWN_ALERT);

    // Reset the truck to driving and run the delay day: a delay holds it in place too.
    Object.assign(truckA, driving);
    const delayResult = runReliabilityCheck(state, delayDay, serviceOptions());
    const delayEntry = delayResult.checks.find((entry) => entry.vehicleId === truckA.id)!;
    expect(delayEntry.kind).toBe('delay');
    expect(delayEntry.delayTicks).toBe(delayTicks);
    expect(delayEntry.applied).toBe(true);
    expect(truckA.tile).toEqual({ x: 16, y: 9 });
    expect(truckA.status).toBe('dwelling');
    expect(truckA.path).toEqual([]);
    expect(truckA.dwellTicks).toBe(delayTicks);
    expect(truckA.alert).toBeNull();
    expect(delayResult.delays).toBeGreaterThanOrEqual(1);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Over 100 days the worn truck sees all three outcomes; the healthy truck mostly rests.
    const counts = { none: 0, delay: 0, breakdown: 0 };
    const healthyCounts = { none: 0, delay: 0, breakdown: 0 };
    for (let day = 0; day < 100; day++) {
      counts[resolveReliabilityIncident(0.18, getReliabilityRoll(SEED, truckA.id, day)).kind]++;
      healthyCounts[resolveReliabilityIncident(0.9, getReliabilityRoll(SEED, truckB.id, day)).kind]++;
    }
    expect(counts.breakdown).toBeGreaterThan(0);
    expect(counts.delay).toBeGreaterThan(0);
    expect(counts.none).toBeGreaterThan(0);
    expect(healthyCounts.none).toBeGreaterThan(50);
    expect(counts.breakdown).toBeGreaterThan(healthyCounts.breakdown);

    // Bad day, rules and registry inputs are refused.
    expect(() => runReliabilityCheck(state, -1)).toThrow(
      'Game day must be a non-negative whole number to check reliability.',
    );
    expect(() => runReliabilityCheck(state, 0.5)).toThrow(
      'Game day must be a non-negative whole number to check reliability.',
    );
    expect(() => runReliabilityCheck(state, 0, serviceOptions({ rules: { ageWearTicks: 0 } }))).toThrow(
      'Service rules ageWearTicks must be a positive number.',
    );
    expect(() => runReliabilityCheck(state, 0, serviceOptions({ rules: null as unknown as Partial<typeof SERVICE_RULES> }))).toThrow(
      'Service rules must be an object.',
    );
    expect(() => runReliabilityCheck(state, 0, serviceOptions({ registry: { byId: null } as unknown as VehicleRegistry }))).toThrow(
      'Service registry is not valid.',
    );
  });

  test('wear, breakdown and depot service agree, restore reliability and round-trip through v8 saves', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 3_000);
    const unit = truck.units[0];

    // Wear a full age horizon and a full mileage horizon: condition 1 -> 0.4, reliability 0.36.
    applyVehicleWear(truck, 58_400, 8_000);
    expect(unit.condition).toBe(0.4);
    expect(getVehicleReliability(truck, TEST_REGISTRY)).toBeCloseTo(0.36, 10);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Worn condition survives a v8 save and load.
    const wornRaw = JSON.parse(JSON.stringify(state)) as PlainState;
    const wornValidated = validateGameState(wornRaw);
    expect(wornValidated).not.toBeNull();
    expect(wornValidated!.vehicles[0].units[0].condition).toBe(0.4);
    expect(getVehicleReliability(wornValidated!.vehicles[0], TEST_REGISTRY)).toBeCloseTo(0.36, 10);

    // Find a day whose roll breaks down the worn truck (chance 0.16) but spares it at 0.9
    // reliability (breakdown 0.025 + delay 0.05 = 0.075): roll in [0.08, 0.15).
    let day = -1;
    for (let candidate = 0; candidate < 500; candidate++) {
      const roll = getReliabilityRoll(SEED, truck.id, candidate);
      if (roll >= 0.08 && roll < 0.15) {
        day = candidate;
        break;
      }
    }
    expect(day).toBeGreaterThanOrEqual(0);

    // The worn truck breaks down while driving: held on its tile, path dropped, alert set.
    Object.assign(truck, {
      status: 'driving',
      tile: { x: 16, y: 9 },
      path: [{ x: 16, y: 9 }, { x: 16, y: 10 }, { x: 16, y: 11 }],
      pathIndex: 0,
      progress: 0.8,
      dwellTicks: 0,
      dwellReason: null,
      alert: null,
    });
    const breakdownCheck = runReliabilityCheck(state, day, serviceOptions());
    expect(breakdownCheck.breakdowns).toBe(1);
    expect(breakdownCheck.checks.length).toBe(1);
    expect(breakdownCheck.checks[0]).toMatchObject({
      vehicleId: truck.id,
      kind: 'breakdown',
      applied: true,
      delayTicks: Math.max(1, Math.round(18 * (1 - 0.36))),
    });
    expect(truck.tile).toEqual({ x: 16, y: 9 });
    expect(truck.status).toBe('dwelling');
    expect(truck.path).toEqual([]);
    expect(truck.progress).toBe(0);
    expect(truck.dwellTicks).toBe(Math.max(1, Math.round(18 * (1 - 0.36))));
    expect(truck.alert).toBe(BREAKDOWN_ALERT);
    expect(state.money).toBe(opening);
    expect(state.ledger).toEqual([]);
    const brokenSave = validateGameState(plain(sim));
    expect(brokenSave).not.toBeNull();
    expect(brokenSave!.vehicles[0].tile).toEqual({ x: 16, y: 9 });
    expect(brokenSave!.vehicles[0].status).toBe('dwelling');
    expect(brokenSave!.vehicles[0].alert).toBe(BREAKDOWN_ALERT);

    // The truck is recovered to the depot (idle at its entry tile) and serviced.
    truck.status = 'idle';
    truck.path = [];
    truck.pathIndex = 0;
    truck.progress = 0;
    truck.dwellTicks = 0;
    truck.dwellReason = null;
    truck.tile = { x: 16, y: 9 };
    const request: ServiceVehicleRequest = { vehicleId: truck.id, depotId: DEPOTS.road.id };
    // Cost = round($3,000 * 0.06 * (1 - 0.4)) = $108; the breakdown alert does not block service.
    expect(checkServiceVehicle(state, request, serviceOptions()).cost).toBe(108);
    const nextIdBefore = state.nextId;
    const serviced = serviceVehicle(state, request, serviceOptions());
    expect(serviced.ok).toBe(true);
    expect(serviced.cost).toBe(108);
    expect(serviced.entry).toEqual({
      id: nextIdBefore,
      day: 0,
      category: 'service',
      amount: -108,
      refId: truck.id,
      note: 'Vehicle service',
    });
    expect(unit.condition).toBe(1);
    expect(truck.alert).toBeNull();
    expect(getVehicleReliability(truck, TEST_REGISTRY)).toBeCloseTo(0.9, 10);
    expect(state.money).toBe(opening - 108);
    expect(state.ledger).toEqual([serviced.entry]);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 1,
      income: 0,
      expenses: 108,
      net: -108,
    });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

    // The same day's roll no longer causes a breakdown after service.
    const afterService = runReliabilityCheck(state, day, serviceOptions());
    expect(afterService.checks.length).toBe(1);
    expect(afterService.checks[0]).toMatchObject({
      vehicleId: truck.id,
      kind: 'none',
      delayTicks: 0,
      applied: false,
    });
    expect(afterService.breakdowns).toBe(0);
    expect(afterService.delays).toBe(0);
    expect(truck.status).toBe('idle');
    expect(truck.tile).toEqual({ x: 16, y: 9 });
    expect(truck.dwellTicks).toBe(0);
    expect(truck.alert).toBeNull();
    expect(state.money).toBe(opening - 108);

    // The serviced truck saves and loads again with full condition, no alert and its ledger.
    const again = validateGameState(JSON.parse(JSON.stringify(state)));
    expect(again).not.toBeNull();
    const restored = freshSim();
    restored.loadState(again!);
    const restoredTruck = restored.state.vehicles.find((v) => v.id === truck.id)!;
    expect(restoredTruck.units[0].condition).toBe(1);
    expect(restoredTruck.alert).toBeNull();
    expect(getVehicleReliability(restoredTruck, TEST_REGISTRY)).toBeCloseTo(0.9, 10);
    expect(restored.state.money).toBe(opening - 108);
    expect(restored.state.ledger).toEqual(state.ledger);
    expect(validateLedger(restored.state.ledger, restored.state.nextId)).toEqual([]);
    expect(validateGameState(JSON.parse(JSON.stringify(restored.state)))).not.toBeNull();
  });
});

describe('FLT-033 live service and refit flows', () => {
  test('a parked truck services then refits with ledger rows, job state and restored status', () => {
    const sim = freshSim();
    const state = sim.state;
    state.money = 100_000;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const unit = truck.units[0];
    unit.condition = 0.5;
    const currentType = TEST_REGISTRY.byId.get(unit.typeId);
    if (!currentType) throw new Error('small_truck type missing');
    const targetType = TEST_REGISTRY.types.find(
      (type) =>
        type.transport === 'truck' &&
        type.id !== currentType.id &&
        getVehicleCapacity(type) > 0,
    );
    if (!targetType) throw new Error('no refit target truck type');

    const opening = state.money;
    const serviceCost = checkServiceVehicle(
      state,
      { vehicleId: truck.id, depotId: DEPOTS.road.id },
      serviceOptions(),
    ).cost;
    expect(serviceCost).toBeGreaterThan(0);
    const serviced = serviceVehicle(
      state,
      { vehicleId: truck.id, depotId: DEPOTS.road.id, note: 'Workshop visit' },
      serviceOptions(),
    );
    expect(serviced.ok).toBe(true);
    expect(serviced.cost).toBe(serviceCost);
    expect(serviced.entry).toMatchObject({
      category: 'service',
      amount: -serviceCost!,
      refId: truck.id,
      note: 'Workshop visit',
    });
    expect(unit.condition).toBe(1);
    expect(state.money).toBe(opening - serviceCost!);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

    const refitRequest = {
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      targetTypeId: targetType.id,
    };
    const refitCost = checkRefitVehicle(state, refitRequest, serviceOptions()).cost;
    expect(refitCost).toBeGreaterThanOrEqual(200);
    const started = startRefit(
      state,
      { ...refitRequest, note: 'Cargo refit' },
      serviceOptions(),
    );
    expect(started.ok).toBe(true);
    expect(started.cost).toBe(refitCost);
    expect(started.entry).toMatchObject({
      category: 'upgrade',
      amount: -refitCost!,
      refId: truck.id,
      note: 'Cargo refit',
    });
    expect(truck.status).toBe('servicing');
    expect(state.money).toBe(opening - serviceCost! - refitCost!);
    const job = getRefitJobForVehicle(state, truck.id);
    expect(job?.changes[0]?.toTypeId).toBe(targetType.id);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

    // A second refit while servicing fails and touches no money or ledger rows.
    const ledgerCount = state.ledger.length;
    const busy = startRefit(state, refitRequest, serviceOptions());
    expect(busy.ok).toBe(false);
    expect(state.ledger).toHaveLength(ledgerCount);
    expect(state.money).toBe(opening - serviceCost! - refitCost!);

    // Past the refit time the unit changes type and the truck status comes back.
    const readyTick = started.readyTick ?? job!.readyTick;
    const ticksPerDay = SETTINGS.ticksPerDay;
    state.day = Math.floor(readyTick / ticksPerDay);
    state.tickInDay = readyTick % ticksPerDay;
    const completed = advanceRefits(state);
    expect(completed).toHaveLength(1);
    expect(unit.typeId).toBe(targetType.id);
    expect(truck.status).toBe('idle');
    expect(getRefitJobForVehicle(state, truck.id)).toBeNull();
    const capacity = getVehicleCapacity(targetType);
    expect(capacity).toBeGreaterThan(0);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
  });
});
