import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { RAIL_VEHICLE_TYPES } from '../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import type { BoatVehicleType, PlaneVehicleType } from '../../src/data/vehicles/types';
import { validateGameState } from '../../src/save';
import { buyVehicle } from '../../src/sim/fleet/actions';
import {
  REFIT_RULES,
  advanceRefits,
  checkRefitVehicle,
  getGameTick,
  getRefitJobForVehicle,
  getRefitJobs,
  getVehicleCargoFit,
  startRefit,
  validateRefits,
  type RefitOptions,
  type RefitVehicleRequest,
} from '../../src/sim/fleet/refit';
import { liveVehicleType } from '../../src/sim/fleet/liveMovement';
import { findTruckMirror, syncFleetFromTruck } from '../../src/sim/fleet/state';
import { canCarryCargoClass } from '../../src/sim/fleet/stats';
import type { Depot, TransportKind, VehicleState } from '../../src/sim/fleet/types';
import { DEPOT_KIND_FOR_TRANSPORT } from '../../src/sim/fleet/draftTypes';
import { ledgerTotals, reconcileCash, validateLedger } from '../../src/sim/economy/ledger';
import { Simulation } from '../../src/sim/simulation';
import { createVehicleRegistry, type VehicleRegistry } from '../../src/sim/unlocks/registry';
import type { GameState } from '../../src/sim/types';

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

const SKY_COLD: PlaneVehicleType = {
  id: 'sky_cold',
  name: 'Sky Cold',
  description: 'Test chilled plane.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_200,
  runningCostPerDay: 4.5,
  reliability: 0.87,
  unlock: { ...STARTER_UNLOCK },
  capacity: 10,
  speedTilesPerSec: 4.2,
  range: 22,
  minAirport: 'airstrip',
  cargoClasses: ['chilled'],
  primaryColor: 0x2f9e8f,
  secondaryColor: 0xe8f1ee,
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

const HARBOR_TANKER: BoatVehicleType = {
  id: 'harbor_tanker',
  name: 'Harbor Tanker',
  description: 'Test liquid tanker.',
  transport: 'boat',
  vehicleClass: 'tanker',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 4,
  reliability: 0.84,
  unlock: { ...STARTER_UNLOCK },
  capacity: 30,
  speedTilesPerSec: 1.6,
  draft: 1,
  cargoClasses: ['liquid'],
  primaryColor: 0x3b5b92,
  secondaryColor: 0xf0e6d2,
};

const TEST_REGISTRY: VehicleRegistry = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  ...RAIL_VEHICLE_TYPES,
  SKY_HOPPER,
  SKY_COLD,
  RIVER_BARGE,
  HARBOR_TANKER,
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

function refitOptions(extra: Partial<RefitOptions> = {}): RefitOptions {
  return { registry: TEST_REGISTRY, fleetDepots: ALL_DEPOTS, ...extra };
}

type PlainState = GameState & { refits?: unknown };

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
  wagonTypeIds?: string[],
): VehicleState {
  const request: Record<string, unknown> = { transport, typeId, depotId };
  if (wagonTypeIds !== undefined) request.wagonTypeIds = wagonTypeIds;
  const result = buyVehicle(
    state,
    request as unknown as Parameters<typeof buyVehicle>[1],
    refitOptions(),
  );
  expect(result.ok).toBe(true);
  expect(result.error).toBeUndefined();
  return result.vehicle!;
}

function tickN(sim: Simulation, ticks: number): void {
  for (let i = 0; i < ticks; i++) sim.tick();
}

// Mutate a vehicle for one rejected-refit scenario, then restore its saved fields.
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

describe('VEH-006 refit and cargo class compatibility', () => {
  test('refit rules, depot mapping and cargo fit helpers cover every transport', () => {
    expect(REFIT_RULES).toEqual({
      fees: { truck: 200, train: 250, plane: 600, boat: 500 },
      ticks: { truck: 10, train: 15, plane: 30, boat: 25 },
    });
    expect(DEPOT_KIND_FOR_TRANSPORT).toEqual({
      truck: 'road_depot',
      train: 'rail_depot',
      plane: 'hangar',
      boat: 'boatyard',
    });

    const sim = freshSim();
    expect(getRefitJobs(sim.state)).toEqual([]);
    expect(getRefitJobForVehicle(sim.state, 1)).toBeNull();
    expect(validateRefits(sim.state)).toEqual([]);
    expect(validateRefits({})).toEqual([]);

    const truck = buy(sim.state, 'truck', 'small_truck', DEPOTS.road.id);
    expect(truck.tile).toEqual({ x: 16, y: 9 });
    expect(getVehicleCargoFit(truck, TEST_REGISTRY)).toEqual({
      cargoClasses: ['general', 'bulk', 'chilled'],
      capacity: 10,
      capacityByClass: { general: 10, bulk: 10, liquid: 0, chilled: 10, heavy: 0, mail: 0 },
    });

    const train = buy(sim.state, 'train', 'yard_shunter', DEPOTS.rail.id, [
      'open_wagon',
      'van_wagon',
    ]);
    expect(train.tile).toEqual({ x: 11, y: 10 });
    expect(getVehicleCargoFit(train, TEST_REGISTRY)).toEqual({
      cargoClasses: ['general', 'bulk', 'heavy'],
      capacity: 74,
      capacityByClass: { general: 34, bulk: 40, liquid: 0, chilled: 0, heavy: 34, mail: 0 },
    });

    const plane = buy(sim.state, 'plane', 'sky_hopper', DEPOTS.plane.id);
    expect(getVehicleCargoFit(plane, TEST_REGISTRY)).toEqual({
      cargoClasses: ['general', 'mail'],
      capacity: 12,
      capacityByClass: { general: 12, bulk: 0, liquid: 0, chilled: 0, heavy: 0, mail: 12 },
    });

    const boat = buy(sim.state, 'boat', 'river_barge', DEPOTS.boat.id);
    expect(getVehicleCargoFit(boat, TEST_REGISTRY)).toEqual({
      cargoClasses: ['general', 'bulk'],
      capacity: 40,
      capacityByClass: { general: 40, bulk: 40, liquid: 0, chilled: 0, heavy: 0, mail: 0 },
    });

    expect(() => getVehicleCargoFit({ units: [{ ...truck.units[0], typeId: 'unknown' }] }, TEST_REGISTRY)).toThrow(
      'Unknown vehicle type: unknown.',
    );
    expect(getGameTick({ day: 2, tickInDay: 5 })).toBe(2 * SETTINGS.ticksPerDay + 5);
  });

  test('truck refits to a new cargo class at a road depot for cost and time', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    expect(truck.name).toBe('Small Truck 1');
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 3_000);
    const unitId = truck.units[0].id;
    const request: RefitVehicleRequest = {
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      cargoClass: 'liquid',
    };

    // Preview: cost = $200 fee + ($3,800 farm_tanker - $3,000 small_truck), 10 ticks.
    const checked = checkRefitVehicle(state, request, refitOptions());
    expect(checked.ok).toBe(true);
    expect(checked.error).toBeUndefined();
    expect(checked.quote).toEqual({
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      transport: 'truck',
      changes: [{ unitId, fromTypeId: 'small_truck', toTypeId: 'farm_tanker' }],
      cost: 1_000,
      durationTicks: 10,
      readyTick: 10,
    });
    expect(checked.cost).toBe(1_000);
    expect(checked.durationTicks).toBe(10);
    expect(checked.readyTick).toBe(10);
    expect(checked.job).toBeUndefined();
    expect(checked.entry).toBeUndefined();
    // The preview changes nothing.
    expect(state.money).toBe(opening);
    expect(state.ledger).toEqual([]);
    expect(state.vehicles).toEqual([truck]);
    expect(truck.status).toBe('idle');
    expect(truck.typeId).toBe('small_truck');
    expect(getRefitJobs(state)).toEqual([]);
    expect('refits' in state).toBe(false);

    const beforeNextId = state.nextId;
    const started = startRefit(state, request, refitOptions());
    expect(started.ok).toBe(true);
    expect(started.quote).toEqual(checked.quote);
    expect(started.cost).toBe(1_000);
    expect(started.durationTicks).toBe(10);
    expect(started.readyTick).toBe(10);
    const job = started.job!;
    expect(job).toEqual({
      id: beforeNextId,
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      transport: 'truck',
      changes: [{ unitId, fromTypeId: 'small_truck', toTypeId: 'farm_tanker' }],
      cost: 1_000,
      previousStatus: 'idle',
      startedTick: 0,
      readyTick: 10,
      durationTicks: 10,
    });
    // Job and ledger line both take IDs from GameState.nextId.
    expect(state.nextId).toBe(beforeNextId + 2);
    expect(started.entry).toEqual({
      id: beforeNextId + 1,
      day: 0,
      category: 'upgrade',
      amount: -1_000,
      refId: truck.id,
      note: 'Upgrade',
    });
    expect(state.ledger).toEqual([started.entry]);
    expect(state.money).toBe(opening - 1_000);
    expect(truck.status).toBe('servicing');
    // The unit type changes only when the refit finishes.
    expect(truck.typeId).toBe('small_truck');
    expect(truck.units[0].typeId).toBe('small_truck');
    expect(getRefitJobs(state)).toEqual([job]);
    expect(getRefitJobForVehicle(state, truck.id)).toBe(job);
    expect(getRefitJobForVehicle(state, 0)).toBeNull();
    expect(getRefitJobForVehicle(state, 999)).toBeNull();
    expect(validateRefits(state)).toEqual([]);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

    // Not ready at tick 0 or tick 9.
    expect(advanceRefits(state)).toEqual([]);
    tickN(sim, 9);
    expect(state.day).toBe(0);
    expect(state.tickInDay).toBe(9);
    expect(advanceRefits(state)).toEqual([]);
    expect(truck.status).toBe('servicing');
    expect(truck.typeId).toBe('small_truck');
    expect(getRefitJobs(state).length).toBe(1);

    // Tick 10 completes the job in the live tick: new type, capacity and cargo compatibility.
    sim.tick();
    expect(getGameTick(state)).toBe(10);
    expect(advanceRefits(state)).toEqual([]);
    expect(truck.typeId).toBe('farm_tanker');
    expect(truck.units.length).toBe(1);
    expect(truck.units[0].id).toBe(unitId);
    expect(truck.units[0].typeId).toBe('farm_tanker');
    expect(truck.units[0].condition).toBe(1);
    expect(truck.status).toBe('idle');
    expect(getRefitJobs(state)).toEqual([]);
    expect(getRefitJobForVehicle(state, truck.id)).toBeNull();
    expect(getVehicleCargoFit(truck, TEST_REGISTRY)).toEqual({
      cargoClasses: ['liquid'],
      capacity: 8,
      capacityByClass: { general: 0, bulk: 0, liquid: 8, chilled: 0, heavy: 0, mail: 0 },
    });
    const farmTanker = TEST_REGISTRY.byId.get('farm_tanker')!;
    expect(canCarryCargoClass(farmTanker, 'liquid')).toBe(true);
    expect(canCarryCargoClass(farmTanker, 'general')).toBe(false);
    expect(canCarryCargoClass(farmTanker, 'bulk')).toBe(false);

    // No running cost fell due (10 ticks, no day rollover) and cash reconciles with the ledger.
    expect(state.money).toBe(opening - 1_000);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 1,
      income: 0,
      expenses: 1_000,
      net: -1_000,
    });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateRefits(state)).toEqual([]);
    expect(advanceRefits(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // A second refit on the same truck can start right away at the depot.
    const again = checkRefitVehicle(
      state,
      { vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'general' },
      refitOptions(),
    );
    expect(again.ok).toBe(true);
    expect(again.quote!.cost).toBe(200);
    expect(again.quote!.changes[0].toTypeId).toBe('city_van');
  });

  test('truck refits accept a named target, keep fitting cargo and reject bad targets and cargo', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const unit = truck.units[0];
    const before = JSON.stringify(state);
    const nextIdBefore = state.nextId;
    const check = (request: Partial<RefitVehicleRequest> & { vehicleId: number; depotId: number }) =>
      checkRefitVehicle(state, request as RefitVehicleRequest, refitOptions());
    const start = (request: Partial<RefitVehicleRequest> & { vehicleId: number; depotId: number }) =>
      startRefit(state, request as RefitVehicleRequest, refitOptions());

    // Named target with a matching cargo class: small_truck -> ice_van (chilled), $1,200.
    const named = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'ice_van', cargoClass: 'chilled' });
    expect(named.ok).toBe(true);
    expect(named.quote).toEqual({
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      transport: 'truck',
      changes: [{ unitId: unit.id, fromTypeId: 'small_truck', toTypeId: 'ice_van' }],
      cost: 1_200,
      durationTicks: 10,
      readyTick: 10,
    });

    // A cheaper compatible target gives no refund: only the $200 fee is due.
    const cheaper = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'mail' });
    expect(cheaper.ok).toBe(true);
    expect(cheaper.quote).toEqual({
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      transport: 'truck',
      changes: [{ unitId: unit.id, fromTypeId: 'small_truck', toTypeId: 'city_van' }],
      cost: 200,
      durationTicks: 10,
      readyTick: 10,
    });

    // A named target needs no cargo class: small_truck -> quarry_tipper for $4,000.
    const namedNoClass = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'quarry_tipper' });
    expect(namedNoClass.ok).toBe(true);
    expect(namedNoClass.quote!.cost).toBe(4_000);
    expect(namedNoClass.quote!.changes[0].toTypeId).toBe('quarry_tipper');

    // Cargo on the unit: grain (bulk) fits a bulk wagon target but not a tanker.
    unit.cargo = { typeId: 'grain', amount: 8 };
    const loadedOk = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'quarry_tipper', cargoClass: 'bulk' });
    expect(loadedOk.ok).toBe(true);
    expect(loadedOk.quote!.cost).toBe(4_000);
    const loadedMail = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'mail' });
    expect(loadedMail).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 holds grain, which city_van cannot carry. Unload it before the refit.',
    });
    const loadedTanker = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'farm_tanker' });
    expect(loadedTanker).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 holds grain, which farm_tanker cannot carry. Unload it before the refit.',
    });
    const loadedTruckOk = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'small_truck' });
    expect(loadedTruckOk).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 is already a Small Truck.',
    });
    unit.cargo = { typeId: 'grain', amount: 10 };
    const tooFull = check({ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'mini_tipper' });
    expect(tooFull).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 load 10 exceeds mini_tipper capacity 9.',
    });
    unit.cargo = null;

    // Rejected targets and inputs.
    const badRequests: Array<[unknown, string]> = [
      [null, 'Refit request must be an object.'],
      [{ depotId: DEPOTS.road.id, cargoClass: 'liquid' }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 0, depotId: DEPOTS.road.id, cargoClass: 'liquid' }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 999_999, depotId: DEPOTS.road.id, cargoClass: 'liquid' }, 'Unknown vehicle: 999999.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'liquid', note: 42 }, 'Ledger note must be a string.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'liquid', note: 'x'.repeat(201) }, 'Ledger note must be 200 characters or fewer.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'frozen' }, 'Unknown cargo class: frozen.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: '' }, 'Target vehicle type must be a non-empty string.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 42 }, 'Target vehicle type must be a non-empty string.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'nope' }, 'Unknown vehicle type: nope.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id }, 'Refit needs a target vehicle type or a cargo class.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'small_truck' }, 'Vehicle Small Truck 1 is already a Small Truck.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'open_wagon' }, 'Type open_wagon is a train, not a truck.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, targetTypeId: 'farm_tanker', cargoClass: 'bulk' }, 'Type farm_tanker cannot carry bulk cargo.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'general' }, 'Vehicle Small Truck 1 already carries general cargo.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'heavy' }, 'No truck type can be refitted for heavy cargo.'],
      [{ vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'liquid', wagonIndex: 0 }, 'Only a train refit takes a wagon index.'],
    ];
    for (const [request, error] of badRequests) {
      const options = refitOptions();
      expect(checkRefitVehicle(state, request as RefitVehicleRequest, options)).toEqual({ ok: false, error });
      expect(startRefit(state, request as RefitVehicleRequest, options)).toEqual({ ok: false, error });
    }
    expect(JSON.stringify(state)).toBe(before);
    expect(state.nextId).toBe(nextIdBefore);
    expect(state.money).toBe(SETTINGS.startingMoney - 3_000);
    expect(state.ledger).toEqual([]);
    expect(getRefitJobs(state)).toEqual([]);

    // A target outside the transport is refused for planes and boats too.
    const plane = buy(state, 'plane', 'sky_hopper', DEPOTS.plane.id);
    const boat = buy(state, 'boat', 'river_barge', DEPOTS.boat.id);
    expect(
      checkRefitVehicle(state, { vehicleId: plane.id, depotId: DEPOTS.plane.id, targetTypeId: 'small_truck' }, refitOptions()),
    ).toEqual({ ok: false, error: 'Type small_truck is a truck, not a plane.' });
    expect(
      checkRefitVehicle(state, { vehicleId: boat.id, depotId: DEPOTS.boat.id, targetTypeId: 'sky_hopper' }, refitOptions()),
    ).toEqual({ ok: false, error: 'Type sky_hopper is a plane, not a boat.' });
  });

  test('refit rejects wrong or unknown depots, in-transit, busy and misplaced vehicles', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const before = JSON.stringify(state);
    const nextIdBefore = state.nextId;
    const base = { vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'liquid' as const };
    const check = (request: RefitVehicleRequest, options: RefitOptions = refitOptions()) =>
      checkRefitVehicle(state, request, options);

    // Depot kind must match the transport.
    expect(check({ ...base, depotId: DEPOTS.rail.id })).toEqual({
      ok: false,
      error: 'Refitting a truck needs a road_depot; depot 9001 is a rail_depot.',
    });
    expect(check({ ...base, depotId: DEPOTS.plane.id })).toEqual({
      ok: false,
      error: 'Refitting a truck needs a road_depot; depot 9003 is a hangar.',
    });
    expect(check({ ...base, depotId: DEPOTS.boat.id })).toEqual({
      ok: false,
      error: 'Refitting a truck needs a road_depot; depot 9002 is a boatyard.',
    });
    expect(check({ ...base, depotId: 0 })).toEqual({
      ok: false,
      error: 'Refitting a truck needs a road_depot.',
    });
    expect(check({ ...base, depotId: 999_999 })).toEqual({
      ok: false,
      error: 'Unknown depot: 999999.',
    });
    expect(check({ ...base, depotId: 'depot' as unknown as number })).toEqual({
      ok: false,
      error: 'Refitting a truck needs a road_depot.',
    });
    // Malformed extra depots are ignored, not thrown.
    expect(check(base, refitOptions({ fleetDepots: [{ id: 9004, kind: 'hangar' } as Depot] }))).toEqual({
      ok: false,
      error: 'Unknown depot: 9004.',
    });
    expect(check(base, refitOptions({ registry: { byId: null } as unknown as VehicleRegistry }))).toEqual({
      ok: false,
      error: 'Refit registry is not valid.',
    });

    // In-transit: driving, or any live path/progress, is rejected without changes.
    withVehicle(sim, truck.id, { status: 'driving', path: [{ x: 16, y: 9 }, { x: 16, y: 10 }], pathIndex: 0, progress: 0.25 }, () => {
      const snapshot = JSON.stringify(state);
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be refitted.',
      });
      expect(startRefit(state, base, refitOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be refitted.',
      });
      expect(JSON.stringify(state)).toBe(snapshot);
    });
    withVehicle(sim, truck.id, { status: 'idle', path: [{ x: 16, y: 9 }, { x: 16, y: 10 }], pathIndex: 0, progress: 0 }, () => {
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be refitted.',
      });
    });
    withVehicle(sim, truck.id, { status: 'idle', path: [], pathIndex: 0, progress: 0.5 }, () => {
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be refitted.',
      });
    });

    // Busy at a stop or already in service.
    withVehicle(sim, truck.id, { status: 'dwelling', dwellTicks: 6, dwellReason: 'dwell' }, () => {
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is busy at a stop and cannot be refitted.',
      });
    });
    withVehicle(sim, truck.id, { status: 'queued', path: [], pathIndex: 0, progress: 0 }, () => {
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is busy at a stop and cannot be refitted.',
      });
    });
    withVehicle(sim, truck.id, { status: 'servicing' }, () => {
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is already being serviced or refitted.',
      });
    });
    withVehicle(sim, truck.id, { status: 'sold' }, () => {
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 cannot be refitted while sold.',
      });
    });

    // Parked away from the depot, then parked on the depot anchor tile.
    withVehicle(sim, truck.id, { tile: { x: 0, y: 0 } }, () => {
      expect(check(base)).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 must be parked at depot 9004 to refit.',
      });
      expect(startRefit(state, base, refitOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 must be parked at depot 9004 to refit.',
      });
    });
    withVehicle(sim, truck.id, { tile: { x: 16, y: 10 } }, () => {
      expect(check(base).ok).toBe(true);
    });
    withVehicle(sim, truck.id, { status: 'waitingForRoute' }, () => {
      expect(check(base).ok).toBe(true);
    });
    expect(JSON.stringify(state)).toBe(before);
    expect(state.nextId).toBe(nextIdBefore);
    expect(state.ledger).toEqual([]);
    expect('refits' in state).toBe(false);

    // A vehicle already being refitted cannot start a second job.
    const started = startRefit(state, base, refitOptions());
    expect(started.ok).toBe(true);
    expect(check(base)).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 is already being refitted.',
    });
    expect(
      startRefit(state, { ...base, cargoClass: 'mail' }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Vehicle Small Truck 1 is already being refitted.',
    });
    expect(getRefitJobs(state).length).toBe(1);
  });

  test('train refit swaps a wagon at a rail depot for the price difference and time', () => {
    const sim = freshSim();
    const state = sim.state;
    const train = buy(state, 'train', 'yard_shunter', DEPOTS.rail.id, ['open_wagon', 'van_wagon']);
    expect(train.name).toBe('Yard Shunter 1');
    expect(train.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'open_wagon', 'van_wagon']);
    expect(state.money).toBe(SETTINGS.startingMoney - 12_600);
    const opening = state.money;
    const [locoUnit, openWagon, vanWagon] = train.units;

    // Wagon 0: open_wagon ($2,200, bulk 40) -> tank_wagon ($2,600, liquid 36).
    // Cost = $250 fee + $400 difference; 15 ticks.
    const request: RefitVehicleRequest = {
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      wagonIndex: 0,
      cargoClass: 'liquid',
    };
    const checked = checkRefitVehicle(state, request, refitOptions());
    expect(checked.ok).toBe(true);
    expect(checked.quote).toEqual({
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      transport: 'train',
      changes: [{ unitId: openWagon.id, fromTypeId: 'open_wagon', toTypeId: 'tank_wagon' }],
      cost: 650,
      durationTicks: 15,
      readyTick: 15,
    });
    expect(state.money).toBe(opening);
    expect(state.ledger).toEqual([]);
    expect(train.status).toBe('idle');

    const prevNextId = state.nextId;
    const started = startRefit(state, request, refitOptions());
    expect(started.ok).toBe(true);
    expect(started.job).toEqual({
      id: prevNextId,
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      transport: 'train',
      changes: [{ unitId: openWagon.id, fromTypeId: 'open_wagon', toTypeId: 'tank_wagon' }],
      cost: 650,
      previousStatus: 'idle',
      startedTick: 0,
      readyTick: 15,
      durationTicks: 15,
    });
    expect(started.entry).toEqual({
      id: prevNextId + 1,
      day: 0,
      category: 'upgrade',
      amount: -650,
      refId: train.id,
      note: 'Upgrade',
    });
    expect(state.money).toBe(opening - 650);
    expect(train.status).toBe('servicing');
    // Wagon types and cargo fit stay unchanged until the refit finishes.
    expect(train.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'open_wagon', 'van_wagon']);
    expect(getVehicleCargoFit(train, TEST_REGISTRY).cargoClasses).toEqual(['general', 'bulk', 'heavy']);
    expect(validateRefits(state)).toEqual([]);

    tickN(sim, 14);
    expect(advanceRefits(state)).toEqual([]);
    expect(openWagon.typeId).toBe('open_wagon');
    sim.tick();
    expect(getGameTick(state)).toBe(15);
    expect(advanceRefits(state)).toEqual([]);
    expect(train.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'tank_wagon', 'van_wagon']);
    expect(train.units[0].id).toBe(locoUnit.id);
    expect(train.units[1].id).toBe(openWagon.id);
    expect(train.units[2].id).toBe(vanWagon.id);
    // The train keeps its locomotive lead type and restores the idle status.
    expect(train.typeId).toBe('yard_shunter');
    expect(train.status).toBe('idle');
    expect(getRefitJobs(state)).toEqual([]);
    expect(getVehicleCargoFit(train, TEST_REGISTRY)).toEqual({
      cargoClasses: ['general', 'liquid', 'heavy'],
      capacity: 70,
      capacityByClass: { general: 34, bulk: 0, liquid: 36, chilled: 0, heavy: 34, mail: 0 },
    });
    const tankWagon = TEST_REGISTRY.byId.get('tank_wagon')!;
    expect(canCarryCargoClass(tankWagon, 'liquid')).toBe(true);
    expect(canCarryCargoClass(tankWagon, 'bulk')).toBe(false);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 1,
      income: 0,
      expenses: 650,
      net: -650,
    });
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateRefits(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Named wagon swaps: wagon 1 van_wagon ($2,400) -> reefer_wagon ($3,000) costs $850.
    const reefer = checkRefitVehicle(
      state,
      { vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 1, targetTypeId: 'reefer_wagon' },
      refitOptions(),
    );
    expect(reefer.ok).toBe(true);
    expect(reefer.quote).toEqual({
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      transport: 'train',
      changes: [{ unitId: vanWagon.id, fromTypeId: 'van_wagon', toTypeId: 'reefer_wagon' }],
      cost: 850,
      durationTicks: 15,
      readyTick: 30,
    });
    // Swap to a cheaper wagon: no refund, only the $250 fee.
    const mail = checkRefitVehicle(
      state,
      { vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 1, targetTypeId: 'mail_wagon' },
      refitOptions(),
    );
    expect(mail.ok).toBe(true);
    expect(mail.quote!.cost).toBe(250);
    expect(mail.quote!.changes[0].toTypeId).toBe('mail_wagon');
    // Auto pick for a cargo class the wagon cannot carry: mail -> cheapest mail wagon.
    const mailAuto = checkRefitVehicle(
      state,
      { vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 1, cargoClass: 'mail' },
      refitOptions(),
    );
    expect(mailAuto.ok).toBe(true);
    expect(mailAuto.quote!.cost).toBe(250);
    expect(mailAuto.quote!.changes[0].toTypeId).toBe('mail_wagon');

    // Train-specific rejections.
    const badTrainRequests: Array<[unknown, string]> = [
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, cargoClass: 'mail' }, 'Train refit needs a wagon index.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 1.5, cargoClass: 'mail' }, 'Wagon index must be a whole number.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: -1, cargoClass: 'mail' }, 'Wagon index -1 is out of range.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 2, cargoClass: 'mail' }, 'Wagon index 2 is out of range.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 0, targetTypeId: 'freight_hauler' }, 'Type freight_hauler is not a wagon.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 0, targetTypeId: 'small_truck' }, 'Type small_truck is not a wagon.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 0, targetTypeId: 'tank_wagon' }, 'Wagon 0 is already a Tank Wagon.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 0, cargoClass: 'liquid' }, 'Wagon 0 already carries liquid cargo.'],
      [{ vehicleId: train.id, depotId: DEPOTS.road.id, wagonIndex: 0, cargoClass: 'mail' }, 'Refitting a train needs a rail_depot; depot 9004 is a road_depot.'],
      [{ vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 0, cargoClass: 'frozen' }, 'Unknown cargo class: frozen.'],
    ];
    const trainSnapshot = JSON.stringify(state);
    for (const [request, error] of badTrainRequests) {
      expect(checkRefitVehicle(state, request as RefitVehicleRequest, refitOptions())).toEqual({ ok: false, error });
      expect(startRefit(state, request as RefitVehicleRequest, refitOptions())).toEqual({ ok: false, error });
    }
    expect(JSON.stringify(state)).toBe(trainSnapshot);

    // In-transit train is rejected like any other vehicle.
    withVehicle(sim, train.id, { status: 'driving', path: [{ x: 11, y: 10 }, { x: 12, y: 10 }], pathIndex: 0, progress: 0.5 }, () => {
      expect(
        checkRefitVehicle(state, { vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 0, cargoClass: 'mail' }, refitOptions()),
      ).toEqual({ ok: false, error: 'Vehicle Yard Shunter 1 is in transit and cannot be refitted.' });
    });

    // A lone locomotive has no wagon to refit.
    const lone = freshSim();
    const loco = buy(lone.state, 'train', 'yard_shunter', DEPOTS.rail.id);
    expect(
      checkRefitVehicle(lone.state, { vehicleId: loco.id, depotId: DEPOTS.rail.id, wagonIndex: 0, cargoClass: 'mail' }, refitOptions()),
    ).toEqual({ ok: false, error: 'A train refit needs at least one wagon.' });
  });

  test('train wagon refit keeps cargo that fits and rejects cargo that does not', () => {
    // Loaded van_wagon -> flat_wagon: furniture (general, 20) fits both (cap 34 -> 30).
    const sim = freshSim();
    const state = sim.state;
    const train = buy(state, 'train', 'yard_shunter', DEPOTS.rail.id, ['van_wagon']);
    const van = train.units[1];
    van.cargo = { typeId: 'furniture', amount: 20 };
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 10_400);
    const request: RefitVehicleRequest = {
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      wagonIndex: 0,
      targetTypeId: 'flat_wagon',
    };
    const checked = checkRefitVehicle(state, request, refitOptions());
    expect(checked.ok).toBe(true);
    expect(checked.quote).toEqual({
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      transport: 'train',
      changes: [{ unitId: van.id, fromTypeId: 'van_wagon', toTypeId: 'flat_wagon' }],
      cost: 250,
      durationTicks: 15,
      readyTick: 15,
    });
    const started = startRefit(state, request, refitOptions());
    expect(started.ok).toBe(true);
    expect(state.money).toBe(opening - 250);
    expect(van.cargo).toEqual({ typeId: 'furniture', amount: 20 });
    tickN(sim, 15);
    expect(advanceRefits(state)).toEqual([]);
    expect(van.typeId).toBe('flat_wagon');
    expect(van.cargo).toEqual({ typeId: 'furniture', amount: 20 });
    expect(getVehicleCargoFit(train, TEST_REGISTRY)).toEqual({
      cargoClasses: ['general', 'heavy'],
      capacity: 30,
      capacityByClass: { general: 30, bulk: 0, liquid: 0, chilled: 0, heavy: 30, mail: 0 },
    });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Cargo that the new wagon type cannot carry is refused.
    const sim2 = freshSim();
    const state2 = sim2.state;
    const train2 = buy(state2, 'train', 'yard_shunter', DEPOTS.rail.id, ['van_wagon', 'open_wagon']);
    const van2 = train2.units[1];
    const before = JSON.stringify(state2);
    van2.cargo = { typeId: 'furniture', amount: 20 };
    expect(
      checkRefitVehicle(state2, { vehicleId: train2.id, depotId: DEPOTS.rail.id, wagonIndex: 0, cargoClass: 'mail' }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Wagon 0 holds furniture, which mail_wagon cannot carry. Unload it before the refit.',
    });
    expect(
      startRefit(state2, { vehicleId: train2.id, depotId: DEPOTS.rail.id, wagonIndex: 0, cargoClass: 'mail' }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Wagon 0 holds furniture, which mail_wagon cannot carry. Unload it before the refit.',
    });

    // 32 units fit the van (34) but not the flat wagon (30).
    van2.cargo = { typeId: 'furniture', amount: 32 };
    expect(
      checkRefitVehicle(state2, { vehicleId: train2.id, depotId: DEPOTS.rail.id, wagonIndex: 0, targetTypeId: 'flat_wagon' }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Wagon 0 load 32 exceeds flat_wagon capacity 30.',
    });
    // The second wagon is untouched: a loaded open_wagon cannot become a van_wagon.
    train2.units[2].cargo = { typeId: 'grain', amount: 20 };
    expect(
      checkRefitVehicle(state2, { vehicleId: train2.id, depotId: DEPOTS.rail.id, wagonIndex: 1, targetTypeId: 'van_wagon' }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Wagon 1 holds grain, which van_wagon cannot carry. Unload it before the refit.',
    });
    van2.cargo = null;
    train2.units[2].cargo = null;
    expect(JSON.stringify(state2)).toBe(before);
    expect(state2.money).toBe(SETTINGS.startingMoney - 12_600);
    expect(state2.ledger).toEqual([]);
    expect(getRefitJobs(state2)).toEqual([]);
  });

  test('planes refit at hangars and boats refit at boatyards', () => {
    // Plane: sky_hopper ($8,000, general/mail, 12) -> sky_cold ($9,200, chilled, 10).
    // Cost = $600 fee + $1,200 difference = $1,800; 30 ticks.
    const planeSim = freshSim();
    const planeState = planeSim.state;
    const plane = buy(planeState, 'plane', 'sky_hopper', DEPOTS.plane.id);
    expect(plane.tile).toEqual({ x: 13, y: 10 });
    expect(planeState.money).toBe(SETTINGS.startingMoney - 8_000);
    const planeOpening = planeState.money;
    const planeUnitId = plane.units[0].id;
    const planeRequest: RefitVehicleRequest = {
      vehicleId: plane.id,
      depotId: DEPOTS.plane.id,
      cargoClass: 'chilled',
    };
    expect(
      checkRefitVehicle(planeState, { ...planeRequest, depotId: DEPOTS.road.id }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Refitting a plane needs a hangar; depot 9004 is a road_depot.',
    });
    expect(
      checkRefitVehicle(planeState, { ...planeRequest, depotId: DEPOTS.boat.id }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Refitting a plane needs a hangar; depot 9002 is a boatyard.',
    });
    const planeCheck = checkRefitVehicle(planeState, planeRequest, refitOptions());
    expect(planeCheck.ok).toBe(true);
    expect(planeCheck.quote).toEqual({
      vehicleId: plane.id,
      depotId: DEPOTS.plane.id,
      transport: 'plane',
      changes: [{ unitId: planeUnitId, fromTypeId: 'sky_hopper', toTypeId: 'sky_cold' }],
      cost: 1_800,
      durationTicks: 30,
      readyTick: 30,
    });
    const planeStart = startRefit(planeState, planeRequest, refitOptions());
    expect(planeStart.ok).toBe(true);
    expect(planeStart.job!.transport).toBe('plane');
    expect(planeStart.job!.startedTick).toBe(0);
    expect(planeStart.job!.readyTick).toBe(30);
    expect(planeStart.entry).toEqual({
      id: planeState.ledger[0].id,
      day: 0,
      category: 'upgrade',
      amount: -1_800,
      refId: plane.id,
      note: 'Upgrade',
    });
    expect(planeState.money).toBe(planeOpening - 1_800);
    expect(plane.status).toBe('servicing');
    expect(plane.typeId).toBe('sky_hopper');
    expect(getVehicleCargoFit(plane, TEST_REGISTRY).cargoClasses).toEqual(['general', 'mail']);
    // The live tick charges the plane's daily running cost at the day rollover while it waits
    // in the hangar. Running cost comes straight from cash, not from a ledger entry.
    const planeDailyCost = liveVehicleType('sky_hopper')?.runningCostPerDay ?? 0;
    expect(planeDailyCost).toBeGreaterThan(0);
    tickN(planeSim, 29);
    expect(planeState.day).toBe(1);
    expect(planeState.tickInDay).toBe(9);
    expect(advanceRefits(planeState)).toEqual([]);
    expect(plane.typeId).toBe('sky_hopper');
    planeSim.tick();
    expect(planeState.day).toBe(1);
    expect(planeState.tickInDay).toBe(10);
    expect(advanceRefits(planeState)).toEqual([]);
    expect(plane.typeId).toBe('sky_cold');
    expect(plane.units[0].typeId).toBe('sky_cold');
    expect(plane.units[0].id).toBe(planeUnitId);
    expect(plane.status).toBe('idle');
    expect(getVehicleCargoFit(plane, TEST_REGISTRY)).toEqual({
      cargoClasses: ['chilled'],
      capacity: 10,
      capacityByClass: { general: 0, bulk: 0, liquid: 0, chilled: 10, heavy: 0, mail: 0 },
    });
    expect(planeState.money).toBe(planeOpening - 1_800 - planeDailyCost);
    expect(plane.runningCostTotal).toBe(planeDailyCost);
    expect(
      reconcileCash(planeState.ledger, planeOpening - planeDailyCost, planeState.money).balanced,
    ).toBe(true);
    expect(validateRefits(planeState)).toEqual([]);
    expect(validateGameState(plain(planeSim))).not.toBeNull();

    // Boat: river_barge ($7,000, bulk/general, 40) -> harbor_tanker ($9,000, liquid, 30).
    // Cost = $500 fee + $2,000 difference = $2,500; 25 ticks.
    const boatSim = freshSim();
    const boatState = boatSim.state;
    const boat = buy(boatState, 'boat', 'river_barge', DEPOTS.boat.id);
    expect(boat.tile).toEqual({ x: 12, y: 11 });
    expect(boatState.money).toBe(SETTINGS.startingMoney - 7_000);
    const boatOpening = boatState.money;
    const boatUnitId = boat.units[0].id;
    const boatRequest: RefitVehicleRequest = {
      vehicleId: boat.id,
      depotId: DEPOTS.boat.id,
      cargoClass: 'liquid',
    };
    expect(
      checkRefitVehicle(boatState, { ...boatRequest, depotId: DEPOTS.road.id }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Refitting a boat needs a boatyard; depot 9004 is a road_depot.',
    });
    expect(
      checkRefitVehicle(boatState, { ...boatRequest, depotId: DEPOTS.rail.id }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'Refitting a boat needs a boatyard; depot 9001 is a rail_depot.',
    });
    const boatCheck = checkRefitVehicle(boatState, boatRequest, refitOptions());
    expect(boatCheck.ok).toBe(true);
    expect(boatCheck.quote).toEqual({
      vehicleId: boat.id,
      depotId: DEPOTS.boat.id,
      transport: 'boat',
      changes: [{ unitId: boatUnitId, fromTypeId: 'river_barge', toTypeId: 'harbor_tanker' }],
      cost: 2_500,
      durationTicks: 25,
      readyTick: 25,
    });
    const boatStart = startRefit(boatState, boatRequest, refitOptions());
    expect(boatStart.ok).toBe(true);
    expect(boatStart.job!.transport).toBe('boat');
    expect(boatStart.entry!.amount).toBe(-2_500);
    expect(boatStart.entry!.category).toBe('upgrade');
    expect(boatStart.entry!.refId).toBe(boat.id);
    expect(boatState.money).toBe(boatOpening - 2_500);
    expect(boat.status).toBe('servicing');
    const boatDailyCost = liveVehicleType('river_barge')?.runningCostPerDay ?? 0;
    expect(boatDailyCost).toBeGreaterThan(0);
    tickN(boatSim, 24);
    expect(advanceRefits(boatState)).toEqual([]);
    expect(boat.typeId).toBe('river_barge');
    boatSim.tick();
    expect(boatState.day).toBe(1);
    expect(boatState.tickInDay).toBe(5);
    expect(advanceRefits(boatState)).toEqual([]);
    expect(boat.typeId).toBe('harbor_tanker');
    expect(boat.units[0].typeId).toBe('harbor_tanker');
    expect(boat.status).toBe('idle');
    expect(getVehicleCargoFit(boat, TEST_REGISTRY)).toEqual({
      cargoClasses: ['liquid'],
      capacity: 30,
      capacityByClass: { general: 0, bulk: 0, liquid: 30, chilled: 0, heavy: 0, mail: 0 },
    });
    expect(boatState.money).toBe(boatOpening - 2_500 - boatDailyCost);
    expect(boat.runningCostTotal).toBe(boatDailyCost);
    expect(
      reconcileCash(boatState.ledger, boatOpening - boatDailyCost, boatState.money).balanced,
    ).toBe(true);
    expect(validateRefits(boatState)).toEqual([]);
    expect(validateGameState(plain(boatSim))).not.toBeNull();

    // Boat in transit is rejected.
    withVehicle(boatSim, boat.id, { status: 'driving', path: [{ x: 12, y: 11 }, { x: 12, y: 12 }], pathIndex: 0, progress: 0.2 }, () => {
      expect(checkRefitVehicle(boatState, { ...boatRequest, cargoClass: 'general' }, refitOptions())).toEqual({
        ok: false,
        error: 'Vehicle River Barge 1 is in transit and cannot be refitted.',
      });
    });
  });

  test('refit funds, ledger readiness and corrupt state are checked before any change', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const request: RefitVehicleRequest = {
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      cargoClass: 'liquid',
    };

    // Not enough cash: cost is still reported, nothing changes.
    state.money = 500;
    const poor = JSON.stringify(state);
    expect(checkRefitVehicle(state, request, refitOptions())).toEqual({
      ok: false,
      error: 'Not enough money for a refit.',
      cost: 1_000,
    });
    expect(startRefit(state, request, refitOptions())).toEqual({
      ok: false,
      error: 'Not enough money for a refit.',
      cost: 1_000,
    });
    expect(JSON.stringify(state)).toBe(poor);
    expect(state.ledger).toEqual([]);
    expect('refits' in state).toBe(false);
    expect(truck.status).toBe('idle');

    // Exact cash is enough.
    state.money = 1_000;
    const exact = startRefit(state, request, refitOptions());
    expect(exact.ok).toBe(true);
    expect(exact.cost).toBe(1_000);
    expect(state.money).toBe(0);
    expect(state.ledger.length).toBe(1);
    expect(truck.status).toBe('servicing');
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Custom ledger note is stored on the upgrade entry.
    const sim2 = freshSim();
    const state2 = sim2.state;
    const custom = buy(state2, 'truck', 'small_truck', DEPOTS.road.id);
    const noted = startRefit(
      state2,
      { vehicleId: custom.id, depotId: DEPOTS.road.id, cargoClass: 'liquid', note: 'Liquid conversion' },
      refitOptions(),
    );
    expect(noted.ok).toBe(true);
    expect(noted.entry!.note).toBe('Liquid conversion');
    expect(noted.entry!.category).toBe('upgrade');
    expect(noted.entry!.amount).toBe(-1_000);
    expect(noted.entry!.refId).toBe(custom.id);

    // Corrupt state is refused with clear errors and no changes.
    const base = plain(sim2);
    const corrupt: Array<[string, (raw: PlainState) => void, string]> = [
      ['ledger', (raw) => ((raw as { ledger?: unknown }).ledger = null), 'Game state needs a ledger list to record a refit.'],
      ['day', (raw) => (raw.day = -1), 'Game day must be a non-negative integer to record a ledger entry.'],
      ['tick', (raw) => (raw.tickInDay = -1), 'Game tick must be a non-negative integer to schedule a refit.'],
      ['nextId', (raw) => (raw.nextId = 0), 'Game nextId must be a positive integer to record a ledger entry.'],
      ['cash', (raw) => (raw.money = Number.NaN), 'Game cash must be a finite number to record a cash entry.'],
      ['refits', (raw) => (raw.refits = 'nope'), 'Refits must be a list.'],
    ];
    for (const [name, edit, error] of corrupt) {
      const raw = clone(base) as PlainState;
      edit(raw);
      const snapshot = JSON.stringify(raw);
      expect(checkRefitVehicle(raw, { vehicleId: custom.id, depotId: DEPOTS.road.id, cargoClass: 'mail' }, refitOptions()), name).toEqual({
        ok: false,
        error,
      });
      expect(startRefit(raw, { vehicleId: custom.id, depotId: DEPOTS.road.id, cargoClass: 'mail' }, refitOptions()), name).toEqual({
        ok: false,
        error,
      });
      expect(JSON.stringify(raw), name).toBe(snapshot);
    }

    // advanceRefits requires valid time and job data.
    const noTime = clone(base) as PlainState;
    noTime.day = -1;
    expect(() => advanceRefits(noTime)).toThrow('Game time must be valid to advance refits.');
    const badJobs = clone(base) as PlainState;
    badJobs.refits = 'nope';
    expect(() => advanceRefits(badJobs)).toThrow('Refits must be a list.');
    const badJob = clone(base) as PlainState;
    (badJob.refits as Array<Record<string, unknown>>)[0].readyTick = 'soon';
    expect(() => advanceRefits(badJob)).toThrow('Refit job is not valid.');
  });

  test('in-progress and finished refits round-trip through v8 JSON saves and Simulation.loadState', () => {
    const sim = freshSim();
    const state = sim.state;
    expect(validateRefits(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const train = buy(state, 'train', 'yard_shunter', DEPOTS.rail.id, ['open_wagon']);
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 3_000 - 10_200);
    expect(state.ledger).toEqual([]);

    const truckStart = startRefit(
      state,
      { vehicleId: truck.id, depotId: DEPOTS.road.id, cargoClass: 'liquid' },
      refitOptions(),
    );
    const trainStart = startRefit(
      state,
      { vehicleId: train.id, depotId: DEPOTS.rail.id, wagonIndex: 0, cargoClass: 'liquid' },
      refitOptions(),
    );
    expect(truckStart.ok).toBe(true);
    expect(trainStart.ok).toBe(true);
    expect(truckStart.job!.readyTick).toBe(10);
    expect(trainStart.job!.readyTick).toBe(15);
    expect(state.money).toBe(opening - 1_000 - 650);
    expect(state.ledger.length).toBe(2);
    expect(truck.status).toBe('servicing');
    expect(train.status).toBe('servicing');
    expect(getRefitJobs(state).length).toBe(2);
    expect(getRefitJobForVehicle(state, truck.id)).toEqual(truckStart.job!);
    expect(getRefitJobForVehicle(state, train.id)).toEqual(trainStart.job!);

    // Save mid-refit to JSON text like localStorage does, validate, then load into a fresh sim.
    const savedText = JSON.stringify(state);
    const raw = JSON.parse(savedText) as PlainState;
    expect(Array.isArray(raw.refits)).toBe(true);
    expect((raw.refits as unknown[]).length).toBe(2);
    const validated = validateGameState(raw);
    expect(validated).not.toBeNull();
    expect(validateRefits(validated)).toEqual([]);
    expect(validateLedger(validated!.ledger, validated!.nextId)).toEqual([]);
    expect(getRefitJobs(validated!)).toEqual([truckStart.job!, trainStart.job!]);
    expect(validated!.company.debt).toBe(0);

    const restored = freshSim();
    restored.loadState(validated!);
    expect(restored.state.money).toBe(35_150);
    expect(restored.state.ledger).toEqual(state.ledger);
    expect(getRefitJobs(restored.state).length).toBe(2);
    const restoredTruck = restored.state.vehicles.find((v) => v.id === truck.id)!;
    const restoredTrain = restored.state.vehicles.find((v) => v.id === train.id)!;
    expect(restoredTruck.status).toBe('servicing');
    expect(restoredTruck.typeId).toBe('small_truck');
    expect(restoredTrain.status).toBe('servicing');
    expect(restoredTrain.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'open_wagon']);
    expect(advanceRefits(restored.state)).toEqual([]);

    // The truck job finishes after 10 ticks; the train job still waits for 15.
    tickN(restored, 10);
    expect(getGameTick(restored.state)).toBe(10);
    expect(advanceRefits(restored.state)).toEqual([]);
    expect(restoredTruck.typeId).toBe('farm_tanker');
    expect(restoredTruck.units[0].typeId).toBe('farm_tanker');
    expect(restoredTruck.status).toBe('idle');
    expect(getVehicleCargoFit(restoredTruck, TEST_REGISTRY).cargoClasses).toEqual(['liquid']);
    expect(restoredTruck.units[0].typeId).toBe(restoredTruck.typeId);
    expect(restoredTrain.status).toBe('servicing');
    expect(restoredTrain.units[1].typeId).toBe('open_wagon');
    expect(getRefitJobs(restored.state)).toEqual([trainStart.job!]);
    expect(restored.state.money).toBe(35_150);

    // Five more ticks finish the train wagon swap.
    tickN(restored, 5);
    expect(getGameTick(restored.state)).toBe(15);
    expect(advanceRefits(restored.state)).toEqual([]);
    expect(restoredTrain.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'tank_wagon']);
    expect(restoredTrain.typeId).toBe('yard_shunter');
    expect(restoredTrain.status).toBe('idle');
    expect(getVehicleCargoFit(restoredTrain, TEST_REGISTRY)).toEqual({
      cargoClasses: ['liquid'],
      capacity: 36,
      capacityByClass: { general: 0, bulk: 0, liquid: 36, chilled: 0, heavy: 0, mail: 0 },
    });
    expect(getRefitJobs(restored.state)).toEqual([]);
    expect(advanceRefits(restored.state)).toEqual([]);
    expect(restored.state.money).toBe(35_150);
    expect(ledgerTotals(restored.state.ledger)).toEqual({
      count: 2,
      income: 0,
      expenses: 1_650,
      net: -1_650,
    });
    expect(reconcileCash(restored.state.ledger, opening, restored.state.money).balanced).toBe(true);
    expect(validateLedger(restored.state.ledger, restored.state.nextId)).toEqual([]);
    expect(validateRefits(restored.state)).toEqual([]);

    // The finished refits save and load again: new unit types, fit and ledger persist.
    const again = validateGameState(JSON.parse(JSON.stringify(restored.state)));
    expect(again).not.toBeNull();
    expect(validateRefits(again)).toEqual([]);
    expect(JSON.parse(JSON.stringify(restored.state)).vehicles).toEqual(restored.state.vehicles);
    const reloaded = freshSim();
    reloaded.loadState(again!);
    const reloadedTruck = reloaded.state.vehicles.find((v) => v.id === truck.id)!;
    const reloadedTrain = reloaded.state.vehicles.find((v) => v.id === train.id)!;
    expect(reloadedTruck.typeId).toBe('farm_tanker');
    expect(reloadedTrain.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'tank_wagon']);
    expect(getVehicleCargoFit(reloadedTruck, TEST_REGISTRY).capacity).toBe(8);
    expect(getVehicleCargoFit(reloadedTrain, TEST_REGISTRY).capacity).toBe(36);
    expect(getRefitJobs(reloaded.state)).toEqual([]);
    expect(reloaded.state.ledger).toEqual(restored.state.ledger);
    expect(reloaded.state.money).toBe(35_150);
    expect(validateLedger(reloaded.state.ledger, reloaded.state.nextId)).toEqual([]);
    expect(validateGameState(JSON.parse(JSON.stringify(reloaded.state)))).not.toBeNull();
  });

  test('the legacy single truck mirror is refused while fleet trucks refit', () => {
    const sim = freshSim();
    const state = sim.state;
    const roadTile = findFreeLandTile(sim);
    expect(sim.buildRoad(roadTile.x, roadTile.y).ok).toBe(true);
    expect(sim.buyTruck(roadTile.x, roadTile.y).ok).toBe(true);
    expect(state.truck).not.toBeNull();
    const mirror = syncFleetFromTruck(state);
    expect(mirror).not.toBeNull();
    expect(findTruckMirror(state)?.id).toBe(mirror!.id);
    const before = JSON.stringify(state);
    const result = checkRefitVehicle(
      state,
      { vehicleId: mirror!.id, depotId: DEPOTS.road.id, cargoClass: 'liquid' },
      refitOptions(),
    );
    expect(result).toEqual({
      ok: false,
      error: 'The legacy truck cannot be refitted; sell it and buy a fleet truck.',
    });
    expect(
      startRefit(state, { vehicleId: mirror!.id, depotId: DEPOTS.road.id, cargoClass: 'liquid' }, refitOptions()),
    ).toEqual({
      ok: false,
      error: 'The legacy truck cannot be refitted; sell it and buy a fleet truck.',
    });
    expect(JSON.stringify(state)).toBe(before);
    expect(state.ledger).toEqual([]);
    expect(getRefitJobs(state)).toEqual([]);
  });

  test('validateRefits reports corrupt job data and leaves valid state alone', () => {
    const sim = freshSim();
    const state = sim.state;
    const truckA = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const truckB = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    expect(startRefit(state, { vehicleId: truckA.id, depotId: DEPOTS.road.id, cargoClass: 'liquid' }, refitOptions()).ok).toBe(true);
    expect(startRefit(state, { vehicleId: truckB.id, depotId: DEPOTS.road.id, cargoClass: 'liquid' }, refitOptions()).ok).toBe(true);
    const valid = plain(sim);
    expect(validateRefits(valid)).toEqual([]);
    expect((valid.refits as unknown[]).length).toBe(2);

    const errorsOf = (edit: (raw: Record<string, any>) => void): string[] => {
      const raw = clone(valid) as Record<string, any>;
      edit(raw);
      return validateRefits(raw);
    };

    expect(validateRefits(null)).toEqual(['Game state must be an object.']);
    expect(validateRefits([])).toEqual(['Game state must be an object.']);
    expect(validateRefits({ refits: 'nope' })).toEqual(['Refits must be a list.']);
    expect(errorsOf((raw) => (raw.refits[0] = null))).toEqual(['Refit 0 must be an object.']);

    // IDs, vehicles and depots.
    expect(errorsOf((raw) => (raw.refits[0].id = 0))).toEqual(['Refit 0 needs a positive integer id.']);
    expect(errorsOf((raw) => (raw.refits[0].id = 1.5))).toEqual(['Refit 0 needs a positive integer id.']);
    expect(errorsOf((raw) => (raw.refits[1].id = raw.refits[0].id))).toEqual([
      `Refit 1 repeats id ${(valid.refits as Array<{ id: number }>)[0].id}.`,
    ]);
    expect(errorsOf((raw) => (raw.refits[0].id = raw.nextId))).toEqual([
      `Refit 0 id must be lower than nextId ${valid.nextId}.`,
    ]);
    expect(errorsOf((raw) => (raw.refits[0].vehicleId = 0))).toEqual([
      'Refit 0 vehicleId must be a positive integer.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].vehicleId = 999_999))).toEqual([
      'Refit 0 vehicle 999999 does not exist.',
    ]);
    expect(errorsOf((raw) => (raw.refits[1].vehicleId = raw.refits[0].vehicleId))).toEqual([
      `Vehicle ${truckA.id} has more than one refit job.`,
    ]);
    expect(errorsOf((raw) => (raw.refits[0].depotId = 0))).toEqual([
      'Refit 0 depotId must be a positive integer.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].transport = 'rocket'))).toEqual([
      'Refit 0 transport is not valid.',
    ]);

    // Cost, status and time.
    expect(errorsOf((raw) => (raw.refits[0].cost = -5))).toEqual([
      'Refit 0 cost must be a non-negative whole number of dollars.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].cost = 10.5))).toEqual([
      'Refit 0 cost must be a non-negative whole number of dollars.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].previousStatus = 'driving'))).toEqual([
      'Refit 0 previousStatus must be idle, paused or waitingForRoute.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].startedTick = -1))).toEqual([
      'Refit 0 startedTick must be a non-negative whole number.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].startedTick = 0.5))).toEqual([
      'Refit 0 startedTick must be a non-negative whole number.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].durationTicks = 0))).toEqual([
      'Refit 0 durationTicks must be a positive whole number.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].durationTicks = 1.5))).toEqual([
      'Refit 0 durationTicks must be a positive whole number.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].readyTick = -1))).toEqual([
      'Refit 0 readyTick must be a non-negative whole number.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].readyTick += 1))).toEqual([
      'Refit 0 readyTick must equal startedTick plus durationTicks.',
    ]);

    // Changes.
    expect(errorsOf((raw) => (raw.refits[0].changes = []))).toEqual([
      'Refit 0 needs at least one unit change.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].changes = 'swap'))).toEqual([
      'Refit 0 needs at least one unit change.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].changes[0] = null))).toEqual([
      'Refit 0 change 0 must be an object.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].changes[0].unitId = 0))).toEqual([
      'Refit 0 change 0 unitId must be a positive integer.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].changes[0].fromTypeId = ''))).toEqual([
      'Refit 0 change 0 fromTypeId must be a non-empty string.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].changes[0].toTypeId = 7))).toEqual([
      'Refit 0 change 0 toTypeId must be a non-empty string.',
    ]);
    expect(errorsOf((raw) => (raw.refits[0].changes[0].toTypeId = raw.refits[0].changes[0].fromTypeId))).toEqual([
      'Refit 0 change 0 must change the unit type.',
    ]);

    // The untouched state stays valid.
    expect(validateRefits(valid)).toEqual([]);
  });
});
