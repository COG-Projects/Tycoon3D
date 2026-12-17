import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { RAIL_VEHICLE_TYPES } from '../../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import type { BoatVehicleType, PlaneVehicleType } from '../../../src/data/vehicles/types';
import { validateGameState } from '../../../src/save';
import { ledgerTotals, reconcileCash, validateLedger } from '../../../src/sim/economy/ledger';
import { getVehicleResaleValue, sellVehicleWithResale } from '../../../src/sim/economy/resale';
import { buyVehicle, type BuyVehicleRequest } from '../../../src/sim/fleet/actions';
import {
  AUTO_REPLACE_RULES,
  AUTO_REPLACE_SCOPES,
  addAutoReplaceRule,
  addMaintainCountRule,
  checkReplaceVehicle,
  evaluateAutoReplaceTrigger,
  getAutoReplaceRules,
  getMaintainCountRules,
  isReplaceDue,
  parseAutoReplaceTrigger,
  removeAutoReplaceRule,
  removeMaintainCountRule,
  replaceVehicle,
  runAutoReplace,
  runMaintainCount,
  validateAutoReplace,
  type AutoReplaceOptions,
  type AutoReplaceRuleInput,
  type AutoReplaceTarget,
  type MaintainCountRuleInput,
  type ReplaceVehicleRequest,
} from '../../../src/sim/fleet/autoReplace';
import { syncFleetFromTruck } from '../../../src/sim/fleet/state';
import type { Depot, TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import type { Route, RouteGroup } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { GameState } from '../../../src/sim/types';
import { createVehicleRegistry, type VehicleRegistry } from '../../../src/sim/unlocks/registry';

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

const SKY_CARGO: PlaneVehicleType = {
  id: 'sky_cargo',
  name: 'Sky Cargo',
  description: 'Test regional cargo plane.',
  transport: 'plane',
  vehicleClass: 'regional',
  era: 2,
  introYear: 2005,
  purchaseCost: 12_000,
  runningCostPerDay: 6,
  reliability: 0.9,
  unlock: { ...STARTER_UNLOCK },
  capacity: 26,
  speedTilesPerSec: 4.2,
  range: 64,
  minAirport: 'regional',
  cargoClasses: ['general', 'mail'],
  primaryColor: 0x2f6fb0,
  secondaryColor: 0xf0f4f8,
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
  draft: 0,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x6a4c93,
  secondaryColor: 0xf0e6d2,
};

const RIVER_COASTER: BoatVehicleType = {
  id: 'river_coaster',
  name: 'River Coaster',
  description: 'Test coastal freighter.',
  transport: 'boat',
  vehicleClass: 'coaster',
  era: 2,
  introYear: 2005,
  purchaseCost: 12_000,
  runningCostPerDay: 5,
  reliability: 0.88,
  unlock: { ...STARTER_UNLOCK },
  capacity: 56,
  speedTilesPerSec: 2.4,
  draft: 1,
  cargoClasses: ['general', 'bulk', 'heavy'],
  primaryColor: 0x3f6f8a,
  secondaryColor: 0xe8eef2,
};

const TEST_REGISTRY: VehicleRegistry = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  ...RAIL_VEHICLE_TYPES,
  SKY_HOPPER,
  SKY_CARGO,
  RIVER_BARGE,
  RIVER_COASTER,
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

function autoOptions(extra: Partial<AutoReplaceOptions> = {}): AutoReplaceOptions {
  return { registry: TEST_REGISTRY, fleetDepots: ALL_DEPOTS, ...extra };
}

function plain(sim: Simulation): GameState {
  return JSON.parse(JSON.stringify(sim.state)) as GameState;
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
  extra: Partial<BuyVehicleRequest> = {},
): VehicleState {
  const result = buyVehicle(state, { transport, typeId, depotId, ...extra }, autoOptions());
  expect(result.ok).toBe(true);
  expect(result.error).toBeUndefined();
  return result.vehicle!;
}

function addRoute(state: GameState, transport: TransportKind, orders = 0, name = `${transport} route`): Route {
  const route: Route = { id: state.nextId++, name, transport, orders: [], groupId: null };
  for (let i = 0; i < orders; i++) {
    route.orders.push({
      id: state.nextId++,
      stopId: 1,
      tile: { x: 1, y: 1 },
      load: 'load',
      status: 'invalid',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    });
  }
  state.routes.push(route);
  return route;
}

function addGroup(state: GameState, name = 'Group 1'): RouteGroup {
  const group: RouteGroup = {
    id: state.nextId++,
    name,
    routeIds: [],
    vehicleIds: [],
    sharedOrders: null,
    color: null,
  };
  state.groups.push(group);
  return group;
}

function withVehicle<T>(
  sim: Simulation,
  vehicleId: number,
  patch: Record<string, unknown>,
  run: () => T,
): T {
  const vehicle = sim.state.vehicles.find((v) => v.id === vehicleId)! as unknown as Record<string, unknown>;
  const saved: Record<string, unknown> = {};
  for (const key of Object.keys(patch)) saved[key] = clone(vehicle[key]);
  Object.assign(vehicle, patch);
  try {
    return run();
  } finally {
    for (const key of Object.keys(patch)) vehicle[key] = saved[key];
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

describe('FLT-009 auto-replace and maintain-count', () => {
  test('auto-replace constants and trigger parsing follow the rule book', () => {
    expect(AUTO_REPLACE_RULES).toEqual({
      maxRulesPerCompany: 100,
      maxMaintainCount: 50,
      defaultDepotBays: 8,
    });
    expect(AUTO_REPLACE_SCOPES).toEqual(['vehicle', 'loco', 'consist', 'wagons', 'wagon']);

    expect(parseAutoReplaceTrigger({ kind: 'age', minAgeTicks: 100 })).toEqual({
      ok: true,
      trigger: { kind: 'age', minAgeTicks: 100 },
    });
    expect(parseAutoReplaceTrigger({ kind: 'condition', maxCondition: 0.5 })).toEqual({
      ok: true,
      trigger: { kind: 'condition', maxCondition: 0.5 },
    });
    expect(parseAutoReplaceTrigger({ kind: 'condition', maxCondition: 0 })).toEqual({
      ok: true,
      trigger: { kind: 'condition', maxCondition: 0 },
    });
    expect(parseAutoReplaceTrigger({ kind: 'condition', maxCondition: 1 })).toEqual({
      ok: true,
      trigger: { kind: 'condition', maxCondition: 1 },
    });
    expect(parseAutoReplaceTrigger({ kind: 'reliability', maxReliability: 0.4 })).toEqual({
      ok: true,
      trigger: { kind: 'reliability', maxReliability: 0.4 },
    });
    expect(parseAutoReplaceTrigger({ kind: 'era', maxEra: 2 })).toEqual({
      ok: true,
      trigger: { kind: 'era', maxEra: 2 },
    });
    expect(parseAutoReplaceTrigger({ kind: 'age', minAgeTicks: 5, extra: true })).toEqual({
      ok: true,
      trigger: { kind: 'age', minAgeTicks: 5 },
    });

    const badTriggers: Array<[unknown, string]> = [
      [null, 'Auto-replace trigger must be an object.'],
      ['age', 'Auto-replace trigger must be an object.'],
      [{}, 'Unknown auto-replace trigger: undefined.'],
      [{ kind: 'speed' }, 'Unknown auto-replace trigger: speed.'],
      [{ kind: 'age' }, 'Age trigger needs a positive whole number of ticks.'],
      [{ kind: 'age', minAgeTicks: 0 }, 'Age trigger needs a positive whole number of ticks.'],
      [{ kind: 'age', minAgeTicks: 1.5 }, 'Age trigger needs a positive whole number of ticks.'],
      [{ kind: 'age', minAgeTicks: 'ten' }, 'Age trigger needs a positive whole number of ticks.'],
      [{ kind: 'condition' }, 'Condition trigger needs a max condition between 0 and 1.'],
      [{ kind: 'condition', maxCondition: -0.1 }, 'Condition trigger needs a max condition between 0 and 1.'],
      [{ kind: 'condition', maxCondition: 1.1 }, 'Condition trigger needs a max condition between 0 and 1.'],
      [{ kind: 'reliability', maxReliability: 'low' }, 'Reliability trigger needs a max reliability between 0 and 1.'],
      [{ kind: 'reliability', maxReliability: -1 }, 'Reliability trigger needs a max reliability between 0 and 1.'],
      [{ kind: 'reliability', maxReliability: 1.5 }, 'Reliability trigger needs a max reliability between 0 and 1.'],
      [{ kind: 'era', maxEra: 0 }, 'Era trigger needs a max era from 1 to 4.'],
      [{ kind: 'era', maxEra: 5 }, 'Era trigger needs a max era from 1 to 4.'],
      [{ kind: 'era', maxEra: 1.5 }, 'Era trigger needs a max era from 1 to 4.'],
    ];
    for (const [value, error] of badTriggers) {
      expect(parseAutoReplaceTrigger(value)).toEqual({ ok: false, error });
    }
  });

  test('triggers measure age, condition, reliability and era on each vehicle', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const unit = truck.units[0];
    expect(truck.units.length).toBe(1);
    expect(unit.ageTicks).toBe(0);
    expect(unit.condition).toBe(1);

    // Age reads the oldest unit on the vehicle.
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'age', minAgeTicks: 1 }, TEST_REGISTRY)).toEqual({
      due: false,
      value: 0,
    });
    unit.ageTicks = 500;
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'age', minAgeTicks: 500 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 500,
    });
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'age', minAgeTicks: 501 }, TEST_REGISTRY)).toEqual({
      due: false,
      value: 500,
    });
    expect(isReplaceDue(truck, { trigger: { kind: 'age', minAgeTicks: 500 } }, TEST_REGISTRY)).toBe(true);
    expect(isReplaceDue(truck, { trigger: { kind: 'age', minAgeTicks: 501 } }, TEST_REGISTRY)).toBe(false);
    expect(() =>
      isReplaceDue(truck, null as unknown as { trigger: { kind: 'age'; minAgeTicks: number } }, TEST_REGISTRY),
    ).toThrow('Auto-replace rule must be an object.');

    // Condition reads the weakest unit and clamps to 0..1.
    unit.ageTicks = 0;
    unit.condition = 0.7;
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'condition', maxCondition: 0.7 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 0.7,
    });
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'condition', maxCondition: 0.69 }, TEST_REGISTRY)).toEqual({
      due: false,
      value: 0.7,
    });
    unit.condition = 1.4;
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'condition', maxCondition: 1 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 1,
    });
    unit.condition = -1;
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'condition', maxCondition: 0 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 0,
    });

    // Reliability is the vehicle reliability: base 0.9 times weakest condition 0.5 = 0.45.
    unit.condition = 0.5;
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'reliability', maxReliability: 0.45 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 0.45,
    });
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'reliability', maxReliability: 0.44 }, TEST_REGISTRY)).toEqual({
      due: false,
      value: 0.45,
    });
    unit.condition = 1;
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'reliability', maxReliability: 0.89 }, TEST_REGISTRY)).toEqual({
      due: false,
      value: 0.9,
    });

    // Era reads the lead type era.
    expect(evaluateAutoReplaceTrigger(truck, { kind: 'era', maxEra: 1 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 1,
    });
    const liner = buy(state, 'truck', 'freight_liner', DEPOTS.road.id);
    expect(evaluateAutoReplaceTrigger(liner, { kind: 'era', maxEra: 2 }, TEST_REGISTRY)).toEqual({
      due: false,
      value: 3,
    });

    // Multi-unit trains use their oldest unit for age and weakest unit for condition.
    const train = buy(state, 'train', 'yard_shunter', DEPOTS.rail.id, { wagonTypeIds: ['open_wagon'] });
    train.units[0].ageTicks = 40;
    train.units[1].ageTicks = 900;
    expect(evaluateAutoReplaceTrigger(train, { kind: 'age', minAgeTicks: 900 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 900,
    });
    train.units[0].condition = 1;
    train.units[1].condition = 0.6;
    expect(evaluateAutoReplaceTrigger(train, { kind: 'condition', maxCondition: 0.6 }, TEST_REGISTRY)).toEqual({
      due: true,
      value: 0.6,
    });
    expect(evaluateAutoReplaceTrigger(train, { kind: 'condition', maxCondition: 0.59 }, TEST_REGISTRY)).toEqual({
      due: false,
      value: 0.6,
    });

    // Bad triggers, registries and vehicles are refused.
    expect(() =>
      evaluateAutoReplaceTrigger(truck, { kind: 'nope' } as unknown as never, TEST_REGISTRY),
    ).toThrow('Unknown auto-replace trigger: nope.');
    expect(() =>
      evaluateAutoReplaceTrigger(truck, { kind: 'age', minAgeTicks: 10 }, { byId: null } as unknown as VehicleRegistry),
    ).toThrow('Auto-replace registry is not valid.');
    expect(() =>
      evaluateAutoReplaceTrigger({ units: [] } as unknown as VehicleState, { kind: 'age', minAgeTicks: 10 }, TEST_REGISTRY),
    ).toThrow('Vehicle has no units.');
    expect(() =>
      evaluateAutoReplaceTrigger(
        { units: [{ typeId: 'ghost_type', condition: 1, mileage: 0, ageTicks: 0, id: 1 }] } as unknown as VehicleState,
        { kind: 'era', maxEra: 2 },
        TEST_REGISTRY,
      ),
    ).toThrow('Unknown vehicle type: ghost_type.');
    expect(() =>
      evaluateAutoReplaceTrigger(
        { units: [{ typeId: '', condition: 0, mileage: 0, ageTicks: 0, id: 1 }] } as unknown as VehicleState,
        { kind: 'era', maxEra: 2 },
        TEST_REGISTRY,
      ),
    ).toThrow('Vehicle unit needs a type ID.');
  });

  test('age rule replaces a truck, keeps its route, group and order index, and records cost', () => {
    const sim = freshSim();
    const state = sim.state;
    const route = addRoute(state, 'truck', 2);
    const group = addGroup(state, 'Truck group');
    route.groupId = group.id;
    group.routeIds.push(route.id);
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id, {
      routeId: route.id,
      groupId: group.id,
    });
    expect(truck.name).toBe('Small Truck 1');
    expect(truck.currentOrder).toBe(0);
    truck.currentOrder = 1;
    truck.units[0].ageTicks = 100;
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 3_000);
    expect(opening).toBe(47_000);

    const added = addAutoReplaceRule(
      state,
      {
        transport: 'truck',
        trigger: { kind: 'age', minAgeTicks: 100 },
        target: { scope: 'vehicle', typeId: 'box_truck' },
        depotId: DEPOTS.road.id,
      },
      autoOptions(),
    );
    expect(added.ok).toBe(true);
    expect(added.error).toBeUndefined();
    const ruleId = added.rule!.id;
    expect(added.rule).toEqual({
      id: ruleId,
      vehicleId: null,
      transport: 'truck',
      trigger: { kind: 'age', minAgeTicks: 100 },
      target: { scope: 'vehicle', typeId: 'box_truck' },
      depotId: DEPOTS.road.id,
    });
    expect(getAutoReplaceRules(state)).toEqual([added.rule!]);
    expect(getMaintainCountRules(state)).toEqual([]);
    expect((state as GameState & { autoReplace?: unknown }).autoReplace).toEqual({
      rules: [added.rule!],
      maintain: [],
    });

    // Preview: cost $6,000, small_truck resale $2,999 (100 ticks of age wear), net $3,001.
    const request: ReplaceVehicleRequest = {
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      target: { scope: 'vehicle', typeId: 'box_truck' },
    };
    const snapshot = JSON.stringify(state);
    const checked = checkReplaceVehicle(state, request, autoOptions());
    const quote = {
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      transport: 'truck',
      scope: 'vehicle',
      cost: 6_000,
      resale: 2_999,
      netCost: 3_001,
      targetTypeId: 'box_truck',
      wagonTypeIds: [],
      changes: [],
      replacesVehicle: true,
    };
    expect(checked).toEqual({ ok: true, quote, cost: 6_000, resale: 2_999, netCost: 3_001 });
    expect(JSON.stringify(state)).toBe(snapshot);

    // Run the rule: one replacement, money and ledger in balance.
    const run = runAutoReplace(state, autoOptions());
    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error('run failed');
    expect(run.replaced).toBe(1);
    expect(run.failed).toBe(0);
    expect(run.totalCost).toBe(6_000);
    expect(run.totalResale).toBe(2_999);
    expect(run.results).toEqual([
      {
        ruleId,
        vehicleId: truck.id,
        replaced: true,
        resultVehicleId: state.vehicles[0].id,
        scope: 'vehicle',
        cost: 6_000,
        resale: 2_999,
      },
    ]);

    expect(state.vehicles.length).toBe(1);
    const fresh = state.vehicles[0];
    expect(fresh.id).not.toBe(truck.id);
    expect(fresh.name).toBe('Small Truck 1');
    expect(fresh.typeId).toBe('box_truck');
    expect(fresh.transport).toBe('truck');
    expect(fresh.routeId).toBe(route.id);
    expect(fresh.groupId).toBe(group.id);
    expect(fresh.currentOrder).toBe(1);
    expect(fresh.status).toBe('idle');
    expect(fresh.tile).toEqual({ x: 16, y: 9 });
    expect(fresh.units.length).toBe(1);
    expect(fresh.units[0].typeId).toBe('box_truck');
    expect(fresh.units[0].condition).toBe(1);
    expect(fresh.units[0].mileage).toBe(0);
    expect(fresh.units[0].ageTicks).toBe(0);
    expect(fresh.units[0].id).not.toBe(truck.units[0].id);
    expect(state.money).toBe(opening - 6_000 + 2_999);
    expect(state.money).toBe(43_999);

    expect(state.ledger.length).toBe(2);
    expect(state.ledger[0]).toEqual({
      id: state.ledger[0].id,
      day: 0,
      category: 'vehicle_purchase',
      amount: -6_000,
      refId: fresh.id,
      note: 'Auto-replace purchase',
    });
    expect(state.ledger[1]).toEqual({
      id: state.ledger[1].id,
      day: 0,
      category: 'vehicle_sale',
      amount: 2_999,
      refId: truck.id,
      note: 'Auto-replace sale of Small Truck 1',
    });
    expect(state.ledger[1].id).toBe(state.ledger[0].id + 1);
    expect(ledgerTotals(state.ledger)).toEqual({ count: 2, income: 2_999, expenses: 6_000, net: -3_001 });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Second run: the new truck is not due, so nothing changes.
    const after = JSON.stringify(state);
    expect(runAutoReplace(state, autoOptions())).toEqual({
      ok: true,
      results: [],
      replaced: 0,
      failed: 0,
      totalCost: 0,
      totalResale: 0,
    });
    expect(JSON.stringify(state)).toBe(after);
  });

  test('no rules do nothing; reliability, condition and era rules pick their vehicles', () => {
    // No-rule case: both runs report nothing and change nothing.
    const emptySim = freshSim();
    const emptyState = emptySim.state;
    const emptyBefore = JSON.stringify(emptyState);
    expect(runAutoReplace(emptyState, autoOptions())).toEqual({
      ok: true,
      results: [],
      replaced: 0,
      failed: 0,
      totalCost: 0,
      totalResale: 0,
    });
    expect(runMaintainCount(emptyState, autoOptions())).toEqual({
      ok: true,
      results: [],
      bought: 0,
      failed: 0,
      totalCost: 0,
    });
    expect(getAutoReplaceRules(emptyState)).toEqual([]);
    expect(getMaintainCountRules(emptyState)).toEqual([]);
    expect(JSON.stringify(emptyState)).toBe(emptyBefore);
    expect((emptyState as GameState & { autoReplace?: unknown }).autoReplace).toBeUndefined();

    // Reliability rule with an explicit vehicle: condition 0.5 gives 0.45 reliability.
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    truck.units[0].condition = 0.5;
    const rel = addAutoReplaceRule(
      state,
      {
        vehicleId: truck.id,
        transport: 'truck',
        trigger: { kind: 'reliability', maxReliability: 0.45 },
        target: { scope: 'vehicle', typeId: 'box_truck' },
        depotId: DEPOTS.road.id,
      },
      autoOptions(),
    );
    expect(rel.ok).toBe(true);
    expect(rel.rule!.vehicleId).toBe(truck.id);
    const relRun = runAutoReplace(state, autoOptions());
    expect(relRun.ok).toBe(true);
    if (!relRun.ok) throw new Error('run failed');
    expect(relRun.replaced).toBe(1);
    expect(relRun.totalCost).toBe(6_000);
    expect(relRun.totalResale).toBe(2_625);
    expect(state.vehicles.length).toBe(1);
    expect(state.vehicles[0].typeId).toBe('box_truck');
    expect(state.vehicles[0].name).toBe('Small Truck 1');
    expect(state.money).toBe(47_000 - 6_000 + 2_625);
    expect(state.money).toBe(43_625);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([-6_000, 2_625]);

    // Condition rule with no vehicle ID: only the weak truck is due.
    const condSim = freshSim();
    const condState = condSim.state;
    const strong = buy(condState, 'truck', 'small_truck', DEPOTS.road.id);
    const weak = buy(condState, 'truck', 'small_truck', DEPOTS.road.id);
    expect(weak.name).toBe('Small Truck 2');
    strong.units[0].condition = 0.9;
    weak.units[0].condition = 0.3;
    const cond = addAutoReplaceRule(
      condState,
      {
        transport: 'truck',
        trigger: { kind: 'condition', maxCondition: 0.5 },
        target: { scope: 'vehicle', typeId: 'box_truck' },
        depotId: DEPOTS.road.id,
      },
      autoOptions(),
    );
    expect(cond.ok).toBe(true);
    const condRun = runAutoReplace(condState, autoOptions());
    expect(condRun.ok).toBe(true);
    if (!condRun.ok) throw new Error('run failed');
    expect(condRun.results).toEqual([
      {
        ruleId: cond.rule!.id,
        vehicleId: weak.id,
        replaced: true,
        resultVehicleId: condState.vehicles.find((v) => v.typeId === 'box_truck')!.id,
        scope: 'vehicle',
        cost: 6_000,
        resale: 2_475,
      },
    ]);
    expect(condState.vehicles.length).toBe(2);
    expect(condState.vehicles.some((v) => v.id === strong.id && v.typeId === 'small_truck')).toBe(true);
    const condNew = condState.vehicles.find((v) => v.typeId === 'box_truck')!;
    expect(condNew.name).toBe('Small Truck 2');
    expect(condState.money).toBe(44_000 - 6_000 + 2_475);
    expect(condState.money).toBe(40_475);

    // Era rule: both era 1 and era 2 trucks move to the era 3 Freight Liner.
    const eraSim = freshSim();
    const eraState = eraSim.state;
    const oldTruck = buy(eraState, 'truck', 'small_truck', DEPOTS.road.id);
    const midTruck = buy(eraState, 'truck', 'box_truck', DEPOTS.road.id);
    expect(midTruck.name).toBe('Box Truck 1');
    expect(eraState.money).toBe(41_000);
    const eraRule = addAutoReplaceRule(
      eraState,
      {
        transport: 'truck',
        trigger: { kind: 'era', maxEra: 2 },
        target: { scope: 'vehicle', typeId: 'freight_liner' },
        depotId: DEPOTS.road.id,
      },
      autoOptions(),
    );
    expect(eraRule.ok).toBe(true);
    const eraRun = runAutoReplace(eraState, autoOptions());
    expect(eraRun.ok).toBe(true);
    if (!eraRun.ok) throw new Error('run failed');
    expect(eraRun.replaced).toBe(2);
    expect(eraRun.failed).toBe(0);
    expect(eraRun.totalCost).toBe(21_000);
    expect(eraRun.totalResale).toBe(9_000);
    expect(eraRun.results.map((outcome) => outcome.vehicleId)).toEqual([oldTruck.id, midTruck.id]);
    expect(eraState.vehicles.length).toBe(2);
    expect(eraState.vehicles.map((v) => v.typeId)).toEqual(['freight_liner', 'freight_liner']);
    expect(eraState.vehicles.map((v) => v.name)).toEqual(['Small Truck 1', 'Box Truck 1']);
    expect(eraState.money).toBe(41_000 - 21_000 + 9_000);
    expect(eraState.money).toBe(29_000);
    expect(validateGameState(plain(eraSim))).not.toBeNull();
    expect(runAutoReplace(eraState, autoOptions())).toEqual({
      ok: true,
      results: [],
      replaced: 0,
      failed: 0,
      totalCost: 0,
      totalResale: 0,
    });

    // Era rules need a target that is actually newer than the trigger era.
    const eraErrors: Array<[AutoReplaceRuleInput, string]> = [
      [
        {
          transport: 'truck',
          trigger: { kind: 'era', maxEra: 3 },
          target: { scope: 'vehicle', typeId: 'box_truck' },
          depotId: DEPOTS.road.id,
        },
        'Era trigger needs a target type newer than era 3.',
      ],
      [
        {
          transport: 'truck',
          trigger: { kind: 'era', maxEra: 1 },
          target: { scope: 'vehicle', typeId: 'small_truck' },
          depotId: DEPOTS.road.id,
        },
        'Era trigger needs a target type newer than era 1.',
      ],
      [
        {
          transport: 'train',
          trigger: { kind: 'era', maxEra: 1 },
          target: { scope: 'wagons', wagonTypeIds: ['van_wagon'] },
          depotId: DEPOTS.rail.id,
        },
        'Era rules need a target that raises the vehicle era (vehicle, loco or consist).',
      ],
    ];
    for (const [input, error] of eraErrors) {
      const attempt = addAutoReplaceRule(state, input, autoOptions());
      expect(attempt.ok).toBe(false);
      expect(attempt.error).toBe(error);
    }
  });

  test('replace checks cash, depot kind, status, cargo and bad requests without changes', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const base: ReplaceVehicleRequest = {
      vehicleId: truck.id,
      depotId: DEPOTS.road.id,
      target: { scope: 'vehicle', typeId: 'box_truck' },
    };
    const snapshot = JSON.stringify(state);

    const badRequests: Array<[unknown, string]> = [
      [null, 'Auto-replace request must be an object.'],
      [{ ...base, vehicleId: 0 }, 'Vehicle ID must be a positive integer.'],
      [{ ...base, vehicleId: 'one' }, 'Vehicle ID must be a positive integer.'],
      [{ ...base, vehicleId: 999_999 }, 'Unknown vehicle: 999999.'],
      [{ ...base, note: 42 }, 'Ledger note must be a string.'],
      [{ ...base, note: 'x'.repeat(201) }, 'Ledger note must be 200 characters or fewer.'],
      [{ ...base, target: null }, 'Auto-replace target must be an object.'],
      [{ ...base, target: {} }, 'Unknown auto-replace target scope: undefined.'],
      [{ ...base, target: { scope: 'loco', typeId: 'branch_shunter' } }, 'A truck target needs the vehicle scope.'],
      [{ ...base, target: { scope: 'vehicle', typeId: 42 } }, 'Target vehicle type must be a non-empty string.'],
      [{ ...base, target: { scope: 'vehicle', typeId: 'nope' } }, 'Unknown vehicle type: nope.'],
      [
        { ...base, target: { scope: 'vehicle', typeId: 'sky_hopper' } },
        'Type sky_hopper is a plane, not a truck.',
      ],
    ];
    for (const [request, error] of badRequests) {
      expect(checkReplaceVehicle(state, request as ReplaceVehicleRequest, autoOptions())).toEqual({
        ok: false,
        error,
      });
      expect(replaceVehicle(state, request as ReplaceVehicleRequest, autoOptions())).toEqual({
        ok: false,
        error,
      });
    }

    const badDepots: Array<[unknown, string]> = [
      [DEPOTS.rail.id, 'Auto-replacing a truck needs a road_depot; depot 9001 is a rail_depot.'],
      [DEPOTS.plane.id, 'Auto-replacing a truck needs a road_depot; depot 9003 is a hangar.'],
      [DEPOTS.boat.id, 'Auto-replacing a truck needs a road_depot; depot 9002 is a boatyard.'],
      [0, 'Auto-replacing a truck needs a road_depot.'],
      ['depot', 'Auto-replacing a truck needs a road_depot.'],
      [999_999, 'Unknown depot: 999999.'],
    ];
    for (const [depotId, error] of badDepots) {
      const request = { ...base, depotId: depotId as number };
      expect(checkReplaceVehicle(state, request, autoOptions())).toEqual({ ok: false, error });
      expect(replaceVehicle(state, request, autoOptions())).toEqual({ ok: false, error });
    }
    // Malformed extra depots are ignored, so depot 9004 disappears and is unknown.
    expect(
      checkReplaceVehicle(
        state,
        base,
        autoOptions({ fleetDepots: [{ id: 9004, kind: 'nope' } as unknown as Depot] }),
      ),
    ).toEqual({ ok: false, error: 'Unknown depot: 9004.' });
    // Extra depots override legacy depots with the same ID.
    expect(
      checkReplaceVehicle(state, base, autoOptions({ fleetDepots: [{ ...DEPOTS.road, kind: 'hangar' }] })),
    ).toEqual({ ok: false, error: 'Auto-replacing a truck needs a road_depot; depot 9004 is a hangar.' });

    expect(checkReplaceVehicle(state, base, null as unknown as AutoReplaceOptions)).toEqual({
      ok: false,
      error: 'Auto-replace options must be an object.',
    });
    expect(replaceVehicle(state, base, null as unknown as AutoReplaceOptions)).toEqual({
      ok: false,
      error: 'Auto-replace options must be an object.',
    });
    const badOptions: Array<[unknown, string]> = [
      [{ registry: { byId: null } }, 'Auto-replace registry is not valid.'],
      [{ fleetDepots: 'x' }, 'Auto-replace depots must be a list.'],
      [{ depotBays: 0 }, 'Auto-replace depot bays must be a positive whole number.'],
      [{ depotBays: 1.5 }, 'Auto-replace depot bays must be a positive whole number.'],
    ];
    for (const [options, error] of badOptions) {
      expect(checkReplaceVehicle(state, base, options as AutoReplaceOptions)).toEqual({ ok: false, error });
      expect(replaceVehicle(state, base, options as AutoReplaceOptions)).toEqual({ ok: false, error });
    }

    // Corrupt state is refused before anything changes.
    const basePlain = plain(sim);
    const corrupt: Array<[string, (raw: Record<string, any>) => void, string]> = [
      ['vehicles', (raw) => (raw.vehicles = null), 'Game state needs a vehicle list to auto-replace.'],
      ['ledger', (raw) => (raw.ledger = null), 'Game state needs a ledger list to record an auto-replace.'],
      ['day', (raw) => (raw.day = -1), 'Game day must be a non-negative integer to record a ledger entry.'],
      ['nextId', (raw) => (raw.nextId = 0), 'Game nextId must be a positive integer to record a ledger entry.'],
      ['cash', (raw) => (raw.money = Number.NaN), 'Game cash must be a finite number to record a cash entry.'],
    ];
    for (const [name, edit, error] of corrupt) {
      const raw = clone(basePlain) as Record<string, any>;
      edit(raw);
      const rawSnap = JSON.stringify(raw);
      expect(checkReplaceVehicle(raw as GameState, base, autoOptions()), name).toEqual({ ok: false, error });
      expect(replaceVehicle(raw as GameState, base, autoOptions()), name).toEqual({ ok: false, error });
      expect(JSON.stringify(raw), name).toBe(rawSnap);
    }
    expect(checkReplaceVehicle(null as unknown as GameState, base, autoOptions())).toEqual({
      ok: false,
      error: 'Game state is not valid.',
    });

    // In-transit: driving, a live path or progress.
    withVehicle(
      sim,
      truck.id,
      { status: 'driving', path: [{ x: 16, y: 9 }, { x: 16, y: 10 }], pathIndex: 0, progress: 0.25 },
      () => {
        const expected = { ok: false, error: 'Vehicle Small Truck 1 is in transit and cannot be replaced.' };
        expect(checkReplaceVehicle(state, base, autoOptions())).toEqual(expected);
        expect(replaceVehicle(state, base, autoOptions())).toEqual(expected);
      },
    );
    withVehicle(
      sim,
      truck.id,
      { status: 'idle', path: [{ x: 16, y: 9 }, { x: 16, y: 10 }], pathIndex: 0, progress: 0 },
      () => {
        expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
          ok: false,
          error: 'Vehicle Small Truck 1 is in transit and cannot be replaced.',
        });
      },
    );
    withVehicle(sim, truck.id, { status: 'idle', path: [], pathIndex: 0, progress: 0.5 }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is in transit and cannot be replaced.',
      });
    });

    // Busy at a stop, in a depot job, sold, or any other status.
    withVehicle(sim, truck.id, { status: 'dwelling', dwellTicks: 4, dwellReason: 'dwell' }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is busy at a stop and cannot be replaced.',
      });
    });
    withVehicle(sim, truck.id, { status: 'queued', path: [], pathIndex: 0, progress: 0 }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is busy at a stop and cannot be replaced.',
      });
    });
    withVehicle(sim, truck.id, { status: 'servicing' }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is already being serviced or refitted.',
      });
    });
    withVehicle(sim, truck.id, { status: 'sold' }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 cannot be replaced while sold.',
      });
    });
    withVehicle(sim, truck.id, { status: 'loading' }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 cannot be replaced while loading.',
      });
    });

    // Carrying cargo blocks replacement; an empty cargo load does not.
    const cargoUnits = clone(truck.units);
    cargoUnits[0].cargo = { typeId: 'grain', amount: 5 };
    withVehicle(sim, truck.id, { units: cargoUnits }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Small Truck 1 is carrying cargo; unload it before replacement.',
      });
    });
    const emptyCargoUnits = clone(truck.units);
    emptyCargoUnits[0].cargo = { typeId: 'grain', amount: 0 };
    withVehicle(sim, truck.id, { units: emptyCargoUnits }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions()).ok).toBe(true);
    });

    // The vehicle must be parked at the depot; the anchor tile and entry tile both count.
    withVehicle(sim, truck.id, { tile: { x: 0, y: 0 } }, () => {
      const expected = {
        ok: false,
        error: 'Vehicle Small Truck 1 must be parked at depot 9004 to be auto-replaced.',
      };
      expect(checkReplaceVehicle(state, base, autoOptions())).toEqual(expected);
      expect(replaceVehicle(state, base, autoOptions())).toEqual(expected);
    });
    withVehicle(sim, truck.id, { tile: { x: 16, y: 10 } }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions()).ok).toBe(true);
    });
    withVehicle(sim, truck.id, { tile: { x: 16, y: 9 } }, () => {
      expect(checkReplaceVehicle(state, base, autoOptions()).ok).toBe(true);
    });

    // All refused checks left the state untouched.
    expect(JSON.stringify(state)).toBe(snapshot);

    // Not enough cash: no trade-in financing; the old vehicle sale cannot fund the buy.
    state.money = 100;
    const poor = JSON.stringify(state);
    const short = { ok: false, error: 'Not enough money for auto-replace.', cost: 6_000, resale: 3_000, netCost: 3_000 };
    expect(checkReplaceVehicle(state, base, autoOptions())).toEqual(short);
    expect(replaceVehicle(state, base, autoOptions())).toEqual(short);
    expect(JSON.stringify(state)).toBe(poor);

    // Exact cash is enough; a custom note labels both ledger entries.
    state.money = 6_000;
    const replaced = replaceVehicle(state, { ...base, note: 'Refresh fleet' }, autoOptions());
    expect(replaced.ok).toBe(true);
    expect(replaced.error).toBeUndefined();
    expect(replaced.soldVehicle).toEqual(truck);
    expect(replaced.cost).toBe(6_000);
    expect(replaced.resale).toBe(3_000);
    expect(replaced.netCost).toBe(3_000);
    expect(replaced.vehicle!.name).toBe('Small Truck 1');
    expect(replaced.vehicle!.typeId).toBe('box_truck');
    expect(replaced.entries!.length).toBe(2);
    expect(replaced.entries!.map((entry) => entry.note)).toEqual(['Refresh fleet', 'Refresh fleet']);
    expect(replaced.entries!.map((entry) => entry.category)).toEqual(['vehicle_purchase', 'vehicle_sale']);
    expect(state.money).toBe(3_000);
    expect(state.ledger).toEqual(replaced.entries!);
    expect(state.vehicles.length).toBe(1);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('the legacy single-truck mirror is refused and cannot be auto-replaced', () => {
    const sim = freshSim();
    const state = sim.state;
    const roadTile = findFreeLandTile(sim);
    expect(sim.buildRoad(roadTile.x, roadTile.y).ok).toBe(true);
    expect(sim.buyTruck(roadTile.x, roadTile.y).ok).toBe(true);
    expect(state.truck).not.toBeNull();
    const mirror = syncFleetFromTruck(state);
    expect(mirror).not.toBeNull();
    const request: ReplaceVehicleRequest = {
      vehicleId: mirror!.id,
      depotId: DEPOTS.road.id,
      target: { scope: 'vehicle', typeId: 'city_van' },
    };
    const moneyBefore = state.money;
    const ledgerBefore = JSON.stringify(state.ledger);
    const vehiclesBefore = JSON.stringify(state.vehicles);
    const expected = {
      ok: false,
      error: 'The legacy truck cannot be auto-replaced; sell it and buy a fleet truck.',
    };
    expect(checkReplaceVehicle(state, request, autoOptions())).toEqual(expected);
    expect(replaceVehicle(state, request, autoOptions())).toEqual(expected);
    expect(state.money).toBe(moneyBefore);
    expect(JSON.stringify(state.ledger)).toBe(ledgerBefore);
    expect(JSON.stringify(state.vehicles)).toBe(vehiclesBefore);
    expect(state.truck).not.toBeNull();
  });

  test('train unit scopes swap the loco, one wagon or every wagon of a type in place', () => {
    const sim = freshSim();
    const state = sim.state;
    const route = addRoute(state, 'train', 2);
    const group = addGroup(state, 'Rail group');
    route.groupId = group.id;
    group.routeIds.push(route.id);
    const train = buy(state, 'train', 'yard_shunter', DEPOTS.rail.id, {
      wagonTypeIds: ['open_wagon', 'van_wagon'],
      routeId: route.id,
      groupId: group.id,
    });
    expect(train.name).toBe('Yard Shunter 1');
    expect(train.units.map((unit) => unit.typeId)).toEqual(['yard_shunter', 'open_wagon', 'van_wagon']);
    const unitIds = train.units.map((unit) => unit.id);
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 12_600);
    expect(opening).toBe(37_400);
    train.currentOrder = 1;

    // Loco swap: Branch Shunter $16,000, fresh Yard Shunter trade-in $8,000.
    const locoRequest: ReplaceVehicleRequest = {
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      target: { scope: 'loco', typeId: 'branch_shunter' },
    };
    // Unit swaps also need the train parked at the rail depot.
    withVehicle(sim, train.id, { tile: { x: 0, y: 0 } }, () => {
      expect(checkReplaceVehicle(state, locoRequest, autoOptions())).toEqual({
        ok: false,
        error: 'Vehicle Yard Shunter 1 must be parked at depot 9001 to be auto-replaced.',
      });
    });
    const beforeLoco = JSON.stringify(state);
    const locoCheck = checkReplaceVehicle(state, locoRequest, autoOptions());
    expect(locoCheck).toEqual({
      ok: true,
      quote: {
        vehicleId: train.id,
        depotId: DEPOTS.rail.id,
        transport: 'train',
        scope: 'loco',
        cost: 16_000,
        resale: 8_000,
        netCost: 8_000,
        targetTypeId: 'branch_shunter',
        wagonTypeIds: [],
        changes: [
          {
            unitIndex: 0,
            unitId: unitIds[0],
            fromTypeId: 'yard_shunter',
            toTypeId: 'branch_shunter',
            cost: 16_000,
            resale: 8_000,
          },
        ],
        replacesVehicle: false,
      },
      cost: 16_000,
      resale: 8_000,
      netCost: 8_000,
    });
    expect(JSON.stringify(state)).toBe(beforeLoco);

    const loco = replaceVehicle(state, locoRequest, autoOptions());
    expect(loco.ok).toBe(true);
    expect(loco.vehicle).toBe(train);
    expect(loco.soldVehicle).toBeUndefined();
    expect(loco.cost).toBe(16_000);
    expect(loco.resale).toBe(8_000);
    expect(loco.netCost).toBe(8_000);
    expect(loco.entries!.length).toBe(2);
    expect(loco.entries!.map((entry) => entry.category)).toEqual(['vehicle_sale', 'vehicle_purchase']);
    expect(loco.entries!.map((entry) => entry.amount)).toEqual([8_000, -16_000]);
    expect(loco.entries!.map((entry) => entry.note)).toEqual([
      'Auto-replace trade-in for Yard Shunter 1',
      'Auto-replace purchase',
    ]);
    expect(loco.entries!.every((entry) => entry.refId === train.id)).toBe(true);
    expect(state.money).toBe(opening + 8_000 - 16_000);
    expect(state.money).toBe(29_400);
    expect(train.typeId).toBe('branch_shunter');
    expect(train.units.map((unit) => unit.id)).toEqual(unitIds);
    expect(train.units.map((unit) => unit.typeId)).toEqual(['branch_shunter', 'open_wagon', 'van_wagon']);
    expect(train.units[0].condition).toBe(1);
    expect(train.units[0].mileage).toBe(0);
    expect(train.units[0].ageTicks).toBe(0);
    expect(train.routeId).toBe(route.id);
    expect(train.groupId).toBe(group.id);
    expect(train.currentOrder).toBe(1);
    expect(state.vehicles.length).toBe(1);

    // Wagon by index: wagon 1 (van_wagon) becomes a flat_wagon.
    const indexRequest: ReplaceVehicleRequest = {
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      target: { scope: 'wagon', typeId: 'flat_wagon', wagonIndex: 1 },
    };
    const indexCheck = checkReplaceVehicle(state, indexRequest, autoOptions());
    expect(indexCheck.ok).toBe(true);
    expect(indexCheck.quote!.scope).toBe('wagon');
    expect(indexCheck.quote!.cost).toBe(1_900);
    expect(indexCheck.quote!.resale).toBe(2_400);
    expect(indexCheck.quote!.netCost).toBe(-500);
    expect(indexCheck.quote!.targetTypeId).toBe('flat_wagon');
    expect(indexCheck.quote!.wagonTypeIds).toEqual([]);
    expect(indexCheck.quote!.changes).toEqual([
      {
        unitIndex: 2,
        unitId: unitIds[2],
        fromTypeId: 'van_wagon',
        toTypeId: 'flat_wagon',
        cost: 1_900,
        resale: 2_400,
      },
    ]);
    const indexed = replaceVehicle(state, indexRequest, autoOptions());
    expect(indexed.ok).toBe(true);
    expect(state.money).toBe(29_400 + 2_400 - 1_900);
    expect(state.money).toBe(29_900);
    expect(train.units.map((unit) => unit.typeId)).toEqual(['branch_shunter', 'open_wagon', 'flat_wagon']);
    expect(train.units.map((unit) => unit.id)).toEqual(unitIds);
    expect(train.units[2].condition).toBe(1);
    expect(train.units[2].mileage).toBe(0);
    expect(train.units[2].ageTicks).toBe(0);

    // Every wagon of one source type: the open_wagon becomes a tank_wagon.
    const fromRequest: ReplaceVehicleRequest = {
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      target: { scope: 'wagon', typeId: 'tank_wagon', fromTypeId: 'open_wagon' },
    };
    const fromCheck = checkReplaceVehicle(state, fromRequest, autoOptions());
    expect(fromCheck.ok).toBe(true);
    expect(fromCheck.quote!.cost).toBe(2_600);
    expect(fromCheck.quote!.resale).toBe(2_200);
    expect(fromCheck.quote!.netCost).toBe(400);
    expect(fromCheck.quote!.changes).toEqual([
      {
        unitIndex: 1,
        unitId: unitIds[1],
        fromTypeId: 'open_wagon',
        toTypeId: 'tank_wagon',
        cost: 2_600,
        resale: 2_200,
      },
    ]);
    const swapped = replaceVehicle(state, fromRequest, autoOptions());
    expect(swapped.ok).toBe(true);
    expect(state.money).toBe(29_900 + 2_200 - 2_600);
    expect(state.money).toBe(29_500);
    expect(train.units.map((unit) => unit.typeId)).toEqual(['branch_shunter', 'tank_wagon', 'flat_wagon']);
    expect(train.units.map((unit) => unit.id)).toEqual(unitIds);
    expect(train.units[1].condition).toBe(1);
    expect(train.units[1].mileage).toBe(0);
    expect(train.units[1].ageTicks).toBe(0);
    expect(train.typeId).toBe('branch_shunter');
    expect(train.currentOrder).toBe(1);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([8_000, -16_000, 2_400, -1_900, 2_200, -2_600]);
    expect(state.ledger.every((entry) => entry.refId === train.id)).toBe(true);
    expect(ledgerTotals(state.ledger)).toEqual({ count: 6, income: 12_600, expenses: 20_500, net: -7_900 });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Whole wagon set and every wagon of one source type on a second train.
    const simB = freshSim();
    const stateB = simB.state;
    const routeB = addRoute(stateB, 'train', 2);
    const groupB = addGroup(stateB, 'Rail group B');
    routeB.groupId = groupB.id;
    groupB.routeIds.push(routeB.id);
    const trainB = buy(stateB, 'train', 'yard_shunter', DEPOTS.rail.id, {
      wagonTypeIds: ['open_wagon', 'open_wagon'],
      routeId: routeB.id,
      groupId: groupB.id,
    });
    expect(trainB.name).toBe('Yard Shunter 1');
    const unitIdsB = trainB.units.map((unit) => unit.id);
    const openingB = stateB.money;
    expect(openingB).toBe(SETTINGS.startingMoney - 12_400);
    expect(openingB).toBe(37_600);
    trainB.currentOrder = 1;

    const pairRequest: ReplaceVehicleRequest = {
      vehicleId: trainB.id,
      depotId: DEPOTS.rail.id,
      target: { scope: 'wagon', typeId: 'tank_wagon', fromTypeId: 'open_wagon' },
    };
    const pairCheck = checkReplaceVehicle(stateB, pairRequest, autoOptions());
    expect(pairCheck.ok).toBe(true);
    expect(pairCheck.quote!.cost).toBe(5_200);
    expect(pairCheck.quote!.resale).toBe(4_400);
    expect(pairCheck.quote!.netCost).toBe(800);
    expect(pairCheck.quote!.changes.map((change) => change.unitIndex)).toEqual([1, 2]);
    expect(pairCheck.quote!.changes.map((change) => change.unitId)).toEqual([unitIdsB[1], unitIdsB[2]]);
    const pair = replaceVehicle(stateB, pairRequest, autoOptions());
    expect(pair.ok).toBe(true);
    expect(pair.entries!.map((entry) => entry.amount)).toEqual([4_400, -5_200]);
    expect(stateB.money).toBe(openingB + 4_400 - 5_200);
    expect(stateB.money).toBe(36_800);
    expect(trainB.units.map((unit) => unit.typeId)).toEqual(['yard_shunter', 'tank_wagon', 'tank_wagon']);
    expect(trainB.units.map((unit) => unit.id)).toEqual(unitIdsB);

    const setRequest: ReplaceVehicleRequest = {
      vehicleId: trainB.id,
      depotId: DEPOTS.rail.id,
      target: { scope: 'wagons', wagonTypeIds: ['van_wagon', 'reefer_wagon'] },
    };
    const setCheck = checkReplaceVehicle(stateB, setRequest, autoOptions());
    expect(setCheck).toEqual({
      ok: true,
      quote: {
        vehicleId: trainB.id,
        depotId: DEPOTS.rail.id,
        transport: 'train',
        scope: 'wagons',
        cost: 5_400,
        resale: 5_200,
        netCost: 200,
        targetTypeId: null,
        wagonTypeIds: ['van_wagon', 'reefer_wagon'],
        changes: [
          {
            unitIndex: 1,
            unitId: unitIdsB[1],
            fromTypeId: 'tank_wagon',
            toTypeId: 'van_wagon',
            cost: 2_400,
            resale: 2_600,
          },
          {
            unitIndex: 2,
            unitId: unitIdsB[2],
            fromTypeId: 'tank_wagon',
            toTypeId: 'reefer_wagon',
            cost: 3_000,
            resale: 2_600,
          },
        ],
        replacesVehicle: false,
      },
      cost: 5_400,
      resale: 5_200,
      netCost: 200,
    });
    const set = replaceVehicle(stateB, setRequest, autoOptions());
    expect(set.ok).toBe(true);
    expect(stateB.money).toBe(36_800 + 5_200 - 5_400);
    expect(stateB.money).toBe(36_600);
    expect(trainB.units.map((unit) => unit.typeId)).toEqual(['yard_shunter', 'van_wagon', 'reefer_wagon']);
    expect(trainB.units.map((unit) => unit.id)).toEqual(unitIdsB);
    expect(stateB.ledger.map((entry) => entry.amount)).toEqual([4_400, -5_200, 5_200, -5_400]);
    expect(ledgerTotals(stateB.ledger)).toEqual({ count: 4, income: 9_600, expenses: 10_600, net: -1_000 });
    expect(reconcileCash(stateB.ledger, openingB, stateB.money).balanced).toBe(true);
    expect(validateLedger(stateB.ledger, stateB.nextId)).toEqual([]);
    expect(validateGameState(plain(simB))).not.toBeNull();

    // Wagon set size, wagon index and source type errors.
    const mismatch = { ok: false, error: 'Wagon set needs 2 wagon type(s) to match this train.' };
    expect(
      checkReplaceVehicle(
        stateB,
        { vehicleId: trainB.id, depotId: DEPOTS.rail.id, target: { scope: 'wagons', wagonTypeIds: ['van_wagon'] } },
        autoOptions(),
      ),
    ).toEqual(mismatch);
    expect(
      replaceVehicle(
        stateB,
        { vehicleId: trainB.id, depotId: DEPOTS.rail.id, target: { scope: 'wagons', wagonTypeIds: ['van_wagon'] } },
        autoOptions(),
      ),
    ).toEqual(mismatch);
    expect(
      checkReplaceVehicle(
        stateB,
        {
          vehicleId: trainB.id,
          depotId: DEPOTS.rail.id,
          target: { scope: 'wagon', typeId: 'flat_wagon', wagonIndex: 2 },
        },
        autoOptions(),
      ),
    ).toEqual({ ok: false, error: 'Wagon index 2 is out of range.' });
    expect(
      checkReplaceVehicle(
        stateB,
        {
          vehicleId: trainB.id,
          depotId: DEPOTS.rail.id,
          target: { scope: 'wagon', typeId: 'flat_wagon', fromTypeId: 'open_wagon' },
        },
        autoOptions(),
      ),
    ).toEqual({ ok: false, error: 'Vehicle Yard Shunter 1 has no open_wagon wagons.' });

    // A lone locomotive has no wagons to swap.
    const simC = freshSim();
    const stateC = simC.state;
    const lone = buy(stateC, 'train', 'yard_shunter', DEPOTS.rail.id);
    expect(lone.units.length).toBe(1);
    const loneTargets: AutoReplaceTarget[] = [
      { scope: 'wagons', wagonTypeIds: ['open_wagon'] },
      { scope: 'wagon', typeId: 'flat_wagon', wagonIndex: 0 },
      { scope: 'wagon', typeId: 'flat_wagon', fromTypeId: 'open_wagon' },
    ];
    for (const target of loneTargets) {
      expect(
        checkReplaceVehicle(stateC, { vehicleId: lone.id, depotId: DEPOTS.rail.id, target }, autoOptions()),
      ).toEqual({ ok: false, error: 'Vehicle Yard Shunter 1 has no wagons.' });
    }

    // A loco that cannot pull the current wagon count is refused.
    const simD = freshSim();
    const stateD = simD.state;
    const heavyTrain = buy(stateD, 'train', 'branch_shunter', DEPOTS.rail.id, {
      wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'],
    });
    expect(heavyTrain.units.length).toBe(5);
    const openingD = stateD.money;
    expect(openingD).toBe(SETTINGS.startingMoney - 24_800);
    expect(openingD).toBe(25_200);
    const weakLoco: ReplaceVehicleRequest = {
      vehicleId: heavyTrain.id,
      depotId: DEPOTS.rail.id,
      target: { scope: 'loco', typeId: 'yard_shunter' },
    };
    const beforeWeak = JSON.stringify(stateD);
    const weakExpected = {
      ok: false,
      error: 'Locomotive yard_shunter can pull at most 3 wagons; this train has 4.',
    };
    expect(checkReplaceVehicle(stateD, weakLoco, autoOptions())).toEqual(weakExpected);
    expect(replaceVehicle(stateD, weakLoco, autoOptions())).toEqual(weakExpected);
    expect(JSON.stringify(stateD)).toBe(beforeWeak);

    // Unit swaps count the trade-in toward the cost, but still need the rest in cash.
    const reeferSet: ReplaceVehicleRequest = {
      vehicleId: heavyTrain.id,
      depotId: DEPOTS.rail.id,
      target: {
        scope: 'wagons',
        wagonTypeIds: ['reefer_wagon', 'reefer_wagon', 'reefer_wagon', 'reefer_wagon'],
      },
    };
    stateD.money = 100;
    const poorD = JSON.stringify(stateD);
    const shortD = {
      ok: false,
      error: 'Not enough money for auto-replace.',
      cost: 12_000,
      resale: 8_800,
      netCost: 3_200,
    };
    expect(checkReplaceVehicle(stateD, reeferSet, autoOptions())).toEqual(shortD);
    expect(replaceVehicle(stateD, reeferSet, autoOptions())).toEqual(shortD);
    expect(JSON.stringify(stateD)).toBe(poorD);

    // Exact trade-in cash ($3,200) is enough.
    stateD.money = 3_200;
    const exactD = replaceVehicle(stateD, reeferSet, autoOptions());
    expect(exactD.ok).toBe(true);
    expect(exactD.cost).toBe(12_000);
    expect(exactD.resale).toBe(8_800);
    expect(exactD.netCost).toBe(3_200);
    expect(stateD.money).toBe(0);
    expect(heavyTrain.units.map((unit) => unit.typeId)).toEqual([
      'branch_shunter',
      'reefer_wagon',
      'reefer_wagon',
      'reefer_wagon',
      'reefer_wagon',
    ]);
    expect(stateD.ledger.map((entry) => entry.amount)).toEqual([8_800, -12_000]);
    expect(reconcileCash(stateD.ledger, 3_200, stateD.money).balanced).toBe(true);
    expect(validateLedger(stateD.ledger, stateD.nextId)).toEqual([]);
    expect(validateGameState(plain(simD))).not.toBeNull();
  });

  test('consist scope replaces the whole train and a train rule can swap only its loco', () => {
    const sim = freshSim();
    const state = sim.state;
    const route = addRoute(state, 'train', 2);
    const group = addGroup(state, 'Rail group');
    route.groupId = group.id;
    group.routeIds.push(route.id);
    const train = buy(state, 'train', 'yard_shunter', DEPOTS.rail.id, {
      wagonTypeIds: ['open_wagon'],
      routeId: route.id,
      groupId: group.id,
    });
    expect(train.name).toBe('Yard Shunter 1');
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 10_200);
    expect(opening).toBe(39_800);
    train.currentOrder = 1;

    const request: ReplaceVehicleRequest = {
      vehicleId: train.id,
      depotId: DEPOTS.rail.id,
      target: { scope: 'consist', typeId: 'freight_hauler', wagonTypeIds: ['van_wagon', 'mail_wagon'] },
    };
    const before = JSON.stringify(state);
    const checked = checkReplaceVehicle(state, request, autoOptions());
    expect(checked).toEqual({
      ok: true,
      quote: {
        vehicleId: train.id,
        depotId: DEPOTS.rail.id,
        transport: 'train',
        scope: 'consist',
        cost: 16_400,
        resale: 10_200,
        netCost: 6_200,
        targetTypeId: 'freight_hauler',
        wagonTypeIds: ['van_wagon', 'mail_wagon'],
        changes: [],
        replacesVehicle: true,
      },
      cost: 16_400,
      resale: 10_200,
      netCost: 6_200,
    });
    expect(JSON.stringify(state)).toBe(before);

    const replaced = replaceVehicle(state, request, autoOptions());
    expect(replaced.ok).toBe(true);
    expect(replaced.soldVehicle).toEqual(train);
    expect(state.vehicles.length).toBe(1);
    const newTrain = state.vehicles[0];
    expect(newTrain.id).not.toBe(train.id);
    expect(newTrain.name).toBe('Yard Shunter 1');
    expect(newTrain.typeId).toBe('freight_hauler');
    expect(newTrain.transport).toBe('train');
    expect(newTrain.routeId).toBe(route.id);
    expect(newTrain.groupId).toBe(group.id);
    expect(newTrain.currentOrder).toBe(1);
    expect(newTrain.status).toBe('idle');
    expect(newTrain.tile).toEqual({ x: 11, y: 10 });
    expect(newTrain.units.map((unit) => unit.typeId)).toEqual(['freight_hauler', 'van_wagon', 'mail_wagon']);
    expect(newTrain.units.every((unit) => unit.condition === 1 && unit.mileage === 0 && unit.ageTicks === 0)).toBe(true);
    expect(state.money).toBe(opening - 16_400 + 10_200);
    expect(state.money).toBe(33_600);
    expect(state.ledger.length).toBe(2);
    expect(state.ledger[0]).toEqual({
      id: state.ledger[0].id,
      day: 0,
      category: 'vehicle_purchase',
      amount: -16_400,
      refId: newTrain.id,
      note: 'Auto-replace purchase',
    });
    expect(state.ledger[1]).toEqual({
      id: state.ledger[1].id,
      day: 0,
      category: 'vehicle_sale',
      amount: 10_200,
      refId: train.id,
      note: 'Auto-replace sale of Yard Shunter 1',
    });
    expect(ledgerTotals(state.ledger)).toEqual({ count: 2, income: 10_200, expenses: 16_400, net: -6_200 });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Consist target shape errors.
    const consistErrors: Array<[AutoReplaceTarget, string]> = [
      [
        { scope: 'consist', typeId: 'yard_shunter', wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'] },
        'A yard_shunter can pull at most 3 wagons.',
      ],
      [
        { scope: 'consist', typeId: 'yard_shunter', wagonTypeIds: ['small_truck'] },
        'Type small_truck is not a wagon.',
      ],
      [
        { scope: 'consist', typeId: 'yard_shunter', wagonTypeIds: ['branch_shunter'] },
        'Type branch_shunter is not a wagon.',
      ],
      [
        { scope: 'consist', typeId: 'open_wagon', wagonTypeIds: [] },
        'Type open_wagon is not a locomotive.',
      ],
    ];
    for (const [target, error] of consistErrors) {
      expect(
        checkReplaceVehicle(state, { vehicleId: newTrain.id, depotId: DEPOTS.rail.id, target }, autoOptions()),
      ).toEqual({ ok: false, error });
    }

    // A train rule with a loco target swaps the loco in place when the oldest unit is due.
    newTrain.units[1].ageTicks = 100;
    const rule = addAutoReplaceRule(
      state,
      {
        transport: 'train',
        trigger: { kind: 'age', minAgeTicks: 100 },
        target: { scope: 'loco', typeId: 'branch_shunter' },
        depotId: DEPOTS.rail.id,
      },
      autoOptions(),
    );
    expect(rule.ok).toBe(true);
    const run = runAutoReplace(state, autoOptions());
    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error('run failed');
    expect(run.replaced).toBe(1);
    expect(run.failed).toBe(0);
    expect(run.totalCost).toBe(16_000);
    expect(run.totalResale).toBe(12_000);
    expect(run.results).toEqual([
      {
        ruleId: rule.rule!.id,
        vehicleId: newTrain.id,
        replaced: true,
        resultVehicleId: newTrain.id,
        scope: 'loco',
        cost: 16_000,
        resale: 12_000,
      },
    ]);
    expect(state.vehicles.length).toBe(1);
    expect(newTrain.typeId).toBe('branch_shunter');
    expect(newTrain.units.map((unit) => unit.typeId)).toEqual(['branch_shunter', 'van_wagon', 'mail_wagon']);
    expect(newTrain.routeId).toBe(route.id);
    expect(newTrain.groupId).toBe(group.id);
    expect(newTrain.currentOrder).toBe(1);
    expect(state.money).toBe(33_600 + 12_000 - 16_000);
    expect(state.money).toBe(29_600);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([-16_400, 10_200, 12_000, -16_000]);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Whole-train replacement needs the full purchase price in cash.
    // Cost $16,400; resale is Branch Shunter $16,000 + aged Box Wagon $2,399 + Mail Wagon $2,000.
    state.money = 100;
    const poor = JSON.stringify(state);
    const cashRequest: ReplaceVehicleRequest = { ...request, vehicleId: newTrain.id };
    const short = { ok: false, error: 'Not enough money for auto-replace.', cost: 16_400, resale: 20_399, netCost: -3_999 };
    expect(checkReplaceVehicle(state, cashRequest, autoOptions())).toEqual(short);
    expect(replaceVehicle(state, cashRequest, autoOptions())).toEqual(short);
    expect(JSON.stringify(state)).toBe(poor);
  });

  test('planes and boats auto-replace at hangars and boatyards', () => {
    const sim = freshSim();
    const state = sim.state;
    const plane = buy(state, 'plane', 'sky_hopper', DEPOTS.plane.id);
    const boat = buy(state, 'boat', 'river_barge', DEPOTS.boat.id);
    expect(plane.name).toBe('Sky Hopper 1');
    expect(boat.name).toBe('River Barge 1');
    const opening = state.money;
    expect(opening).toBe(SETTINGS.startingMoney - 8_000 - 7_000);
    expect(opening).toBe(35_000);
    plane.units[0].ageTicks = 1_000;
    boat.units[0].condition = 0.4;
    expect(getVehicleResaleValue(plane, TEST_REGISTRY)).toBe(7_973);
    expect(getVehicleResaleValue(boat, TEST_REGISTRY)).toBe(5_950);

    // Wrong depot kinds and cross-transport targets are refused.
    const planeRequest: ReplaceVehicleRequest = {
      vehicleId: plane.id,
      depotId: DEPOTS.plane.id,
      target: { scope: 'vehicle', typeId: 'sky_cargo' },
    };
    const boatRequest: ReplaceVehicleRequest = {
      vehicleId: boat.id,
      depotId: DEPOTS.boat.id,
      target: { scope: 'vehicle', typeId: 'river_coaster' },
    };
    expect(checkReplaceVehicle(state, { ...planeRequest, depotId: DEPOTS.road.id }, autoOptions())).toEqual({
      ok: false,
      error: 'Auto-replacing a plane needs a hangar; depot 9004 is a road_depot.',
    });
    expect(checkReplaceVehicle(state, { ...planeRequest, depotId: DEPOTS.boat.id }, autoOptions())).toEqual({
      ok: false,
      error: 'Auto-replacing a plane needs a hangar; depot 9002 is a boatyard.',
    });
    expect(checkReplaceVehicle(state, { ...boatRequest, depotId: DEPOTS.plane.id }, autoOptions())).toEqual({
      ok: false,
      error: 'Auto-replacing a boat needs a boatyard; depot 9003 is a hangar.',
    });
    expect(checkReplaceVehicle(state, { ...boatRequest, depotId: DEPOTS.road.id }, autoOptions())).toEqual({
      ok: false,
      error: 'Auto-replacing a boat needs a boatyard; depot 9004 is a road_depot.',
    });
    expect(
      checkReplaceVehicle(
        state,
        { ...planeRequest, target: { scope: 'vehicle', typeId: 'small_truck' } },
        autoOptions(),
      ),
    ).toEqual({ ok: false, error: 'Type small_truck is a truck, not a plane.' });
    expect(
      checkReplaceVehicle(
        state,
        { ...boatRequest, target: { scope: 'vehicle', typeId: 'sky_cargo' } },
        autoOptions(),
      ),
    ).toEqual({ ok: false, error: 'Type sky_cargo is a plane, not a boat.' });
    expect(
      checkReplaceVehicle(
        state,
        { ...planeRequest, target: { scope: 'vehicle', typeId: 'river_barge' } },
        autoOptions(),
      ),
    ).toEqual({ ok: false, error: 'Type river_barge is a boat, not a plane.' });

    const planeRule = addAutoReplaceRule(
      state,
      {
        transport: 'plane',
        trigger: { kind: 'age', minAgeTicks: 1_000 },
        target: { scope: 'vehicle', typeId: 'sky_cargo' },
        depotId: DEPOTS.plane.id,
      },
      autoOptions(),
    );
    expect(planeRule.ok).toBe(true);
    const boatRule = addAutoReplaceRule(
      state,
      {
        transport: 'boat',
        trigger: { kind: 'condition', maxCondition: 0.4 },
        target: { scope: 'vehicle', typeId: 'river_coaster' },
        depotId: DEPOTS.boat.id,
      },
      autoOptions(),
    );
    expect(boatRule.ok).toBe(true);

    const run = runAutoReplace(state, autoOptions());
    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error('run failed');
    expect(run.replaced).toBe(2);
    expect(run.failed).toBe(0);
    expect(run.totalCost).toBe(24_000);
    expect(run.totalResale).toBe(13_923);
    expect(run.results).toEqual([
      {
        ruleId: planeRule.rule!.id,
        vehicleId: plane.id,
        replaced: true,
        resultVehicleId: state.vehicles.find((v) => v.transport === 'plane')!.id,
        scope: 'vehicle',
        cost: 12_000,
        resale: 7_973,
      },
      {
        ruleId: boatRule.rule!.id,
        vehicleId: boat.id,
        replaced: true,
        resultVehicleId: state.vehicles.find((v) => v.transport === 'boat')!.id,
        scope: 'vehicle',
        cost: 12_000,
        resale: 5_950,
      },
    ]);
    const newPlane = state.vehicles.find((v) => v.transport === 'plane')!;
    const newBoat = state.vehicles.find((v) => v.transport === 'boat')!;
    expect(newPlane.id).not.toBe(plane.id);
    expect(newPlane.name).toBe('Sky Hopper 1');
    expect(newPlane.typeId).toBe('sky_cargo');
    expect(newPlane.units.map((unit) => unit.typeId)).toEqual(['sky_cargo']);
    expect(newPlane.units[0].condition).toBe(1);
    expect(newPlane.units[0].mileage).toBe(0);
    expect(newPlane.units[0].ageTicks).toBe(0);
    expect(newPlane.tile).toEqual({ x: 13, y: 10 });
    expect(newBoat.id).not.toBe(boat.id);
    expect(newBoat.name).toBe('River Barge 1');
    expect(newBoat.typeId).toBe('river_coaster');
    expect(newBoat.units.map((unit) => unit.typeId)).toEqual(['river_coaster']);
    expect(newBoat.units[0].condition).toBe(1);
    expect(newBoat.tile).toEqual({ x: 12, y: 11 });
    expect(state.money).toBe(opening - 24_000 + 13_923);
    expect(state.money).toBe(24_923);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([-12_000, 7_973, -12_000, 5_950]);
    expect(state.ledger.map((entry) => entry.category)).toEqual([
      'vehicle_purchase',
      'vehicle_sale',
      'vehicle_purchase',
      'vehicle_sale',
    ]);
    expect(ledgerTotals(state.ledger)).toEqual({ count: 4, income: 13_923, expenses: 24_000, net: -10_077 });
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
    expect(runAutoReplace(state, autoOptions())).toEqual({
      ok: true,
      results: [],
      replaced: 0,
      failed: 0,
      totalCost: 0,
      totalResale: 0,
    });
  });

  test('maintain-count fills missing template vehicles on a route within cash and depot bays', () => {
    const sim = freshSim();
    const state = sim.state;
    const route = addRoute(state, 'truck', 1);
    const group = addGroup(state, 'Truck group');
    route.groupId = group.id;
    group.routeIds.push(route.id);
    const rule = addMaintainCountRule(
      state,
      { routeId: route.id, transport: 'truck', typeId: 'box_truck', count: 2, depotId: DEPOTS.road.id },
      autoOptions(),
    );
    expect(rule.ok).toBe(true);
    expect(rule.rule).toEqual({
      id: rule.rule!.id,
      routeId: route.id,
      transport: 'truck',
      typeId: 'box_truck',
      wagonTypeIds: [],
      count: 2,
      depotId: DEPOTS.road.id,
    });
    expect(getMaintainCountRules(state)).toEqual([rule.rule!]);
    const ruleId = rule.rule!.id;

    const run = runMaintainCount(state, autoOptions());
    expect(run.ok).toBe(true);
    if (!run.ok) throw new Error('run failed');
    expect(run.bought).toBe(2);
    expect(run.failed).toBe(0);
    expect(run.totalCost).toBe(12_000);
    expect(state.money).toBe(SETTINGS.startingMoney - 12_000);
    expect(state.money).toBe(38_000);
    expect(state.vehicles.length).toBe(2);
    const [first, second] = state.vehicles;
    expect(run.results).toEqual([
      { ruleId, routeId: route.id, bought: true, vehicleId: first.id, cost: 6_000 },
      { ruleId, routeId: route.id, bought: true, vehicleId: second.id, cost: 6_000 },
    ]);
    expect(first.name).toBe('Box Truck 1');
    expect(second.name).toBe('Box Truck 2');
    for (const vehicle of [first, second]) {
      expect(vehicle.transport).toBe('truck');
      expect(vehicle.typeId).toBe('box_truck');
      expect(vehicle.routeId).toBe(route.id);
      expect(vehicle.groupId).toBe(group.id);
      expect(vehicle.status).toBe('idle');
      expect(vehicle.tile).toEqual({ x: 16, y: 9 });
      expect(vehicle.units.map((unit) => unit.typeId)).toEqual(['box_truck']);
      expect(vehicle.units[0].condition).toBe(1);
    }
    expect(state.ledger).toEqual([
      {
        id: state.ledger[0].id,
        day: 0,
        category: 'vehicle_purchase',
        amount: -6_000,
        refId: first.id,
        note: 'Maintain-count purchase',
      },
      {
        id: state.ledger[1].id,
        day: 0,
        category: 'vehicle_purchase',
        amount: -6_000,
        refId: second.id,
        note: 'Maintain-count purchase',
      },
    ]);
    expect(ledgerTotals(state.ledger)).toEqual({ count: 2, income: 0, expenses: 12_000, net: -12_000 });
    expect(reconcileCash(state.ledger, SETTINGS.startingMoney, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // A full template does nothing.
    const full = JSON.stringify(state);
    expect(runMaintainCount(state, autoOptions())).toEqual({
      ok: true,
      results: [],
      bought: 0,
      failed: 0,
      totalCost: 0,
    });
    expect(JSON.stringify(state)).toBe(full);

    // Selling one truck makes a slot missing again; the replacement gets the next name.
    const sold = sellVehicleWithResale(
      state,
      { vehicleId: first.id, depotId: DEPOTS.road.id },
      { registry: TEST_REGISTRY, fleetDepots: ALL_DEPOTS },
    );
    expect(sold.ok).toBe(true);
    expect(sold.resale).toBe(6_000);
    expect(state.money).toBe(44_000);
    const refill = runMaintainCount(state, autoOptions());
    expect(refill.ok).toBe(true);
    if (!refill.ok) throw new Error('run failed');
    expect(refill.bought).toBe(1);
    expect(refill.failed).toBe(0);
    expect(refill.totalCost).toBe(6_000);
    expect(state.money).toBe(38_000);
    expect(state.vehicles.length).toBe(2);
    const third = state.vehicles.find((v) => v.id !== second.id)!;
    expect(third.name).toBe('Box Truck 3');
    expect(refill.results).toEqual([
      { ruleId, routeId: route.id, bought: true, vehicleId: third.id, cost: 6_000 },
    ]);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([-6_000, -6_000, 6_000, -6_000]);

    // Not enough cash: one failed outcome, nothing bought or recorded.
    const soldThird = sellVehicleWithResale(
      state,
      { vehicleId: third.id, depotId: DEPOTS.road.id },
      { registry: TEST_REGISTRY, fleetDepots: ALL_DEPOTS },
    );
    expect(soldThird.ok).toBe(true);
    expect(state.money).toBe(44_000);
    expect(state.ledger.length).toBe(5);
    state.money = 100;
    const poor = JSON.stringify(state);
    expect(runMaintainCount(state, autoOptions())).toEqual({
      ok: true,
      results: [
        {
          ruleId,
          routeId: route.id,
          bought: false,
          cost: 6_000,
          error: 'Not enough money for a truck.',
        },
      ],
      bought: 0,
      failed: 1,
      totalCost: 0,
    });
    expect(JSON.stringify(state)).toBe(poor);

    // Free-bay limit: the parked Box Truck 2 holds the only bay when depotBays is 1.
    state.money = 44_000;
    const bayPoor = JSON.stringify(state);
    expect(runMaintainCount(state, autoOptions({ depotBays: 1 }))).toEqual({
      ok: true,
      results: [{ ruleId, routeId: route.id, bought: false, error: 'Depot 9004 has no free bay.' }],
      bought: 0,
      failed: 1,
      totalCost: 0,
    });
    expect(JSON.stringify(state)).toBe(bayPoor);

    // With two bays the missing truck is bought.
    const bayRun = runMaintainCount(state, autoOptions({ depotBays: 2 }));
    expect(bayRun.ok).toBe(true);
    if (!bayRun.ok) throw new Error('run failed');
    expect(bayRun.bought).toBe(1);
    expect(bayRun.failed).toBe(0);
    expect(bayRun.totalCost).toBe(6_000);
    expect(state.money).toBe(38_000);
    expect(state.vehicles.length).toBe(2);
    expect(state.ledger.length).toBe(6);
    expect(state.ledger.map((entry) => entry.amount)).toEqual([-6_000, -6_000, 6_000, -6_000, 6_000, -6_000]);
    expect(ledgerTotals(state.ledger)).toEqual({ count: 6, income: 12_000, expenses: 24_000, net: -12_000 });
    expect(reconcileCash(state.ledger, SETTINGS.startingMoney, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('maintain-count buys train templates, planes and boats at their depots', () => {
    // Train template: the loco and exact wagon recipe count; a different recipe does not.
    const trainSim = freshSim();
    const trainState = trainSim.state;
    const trainRoute = addRoute(trainState, 'train', 1);
    const trainGroup = addGroup(trainState, 'Rail group');
    trainRoute.groupId = trainGroup.id;
    trainGroup.routeIds.push(trainRoute.id);
    const existing = buy(trainState, 'train', 'yard_shunter', DEPOTS.rail.id, {
      wagonTypeIds: ['open_wagon'],
      routeId: trainRoute.id,
      groupId: trainGroup.id,
    });
    expect(existing.name).toBe('Yard Shunter 1');
    const trainOpening = trainState.money;
    expect(trainOpening).toBe(SETTINGS.startingMoney - 10_200);
    expect(trainOpening).toBe(39_800);
    const trainRule = addMaintainCountRule(
      trainState,
      {
        routeId: trainRoute.id,
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'open_wagon'],
        count: 1,
        depotId: DEPOTS.rail.id,
      },
      autoOptions(),
    );
    expect(trainRule.ok).toBe(true);
    expect(trainRule.rule!.wagonTypeIds).toEqual(['open_wagon', 'open_wagon']);
    const trainRun = runMaintainCount(trainState, autoOptions());
    expect(trainRun.ok).toBe(true);
    if (!trainRun.ok) throw new Error('run failed');
    expect(trainRun.bought).toBe(1);
    expect(trainRun.failed).toBe(0);
    expect(trainRun.totalCost).toBe(12_400);
    expect(trainState.money).toBe(trainOpening - 12_400);
    expect(trainState.money).toBe(27_400);
    expect(trainState.vehicles.length).toBe(2);
    const boughtTrain = trainState.vehicles.find((v) => v.id !== existing.id)!;
    expect(boughtTrain.name).toBe('Yard Shunter 2');
    expect(boughtTrain.typeId).toBe('yard_shunter');
    expect(boughtTrain.units.map((unit) => unit.typeId)).toEqual(['yard_shunter', 'open_wagon', 'open_wagon']);
    expect(boughtTrain.routeId).toBe(trainRoute.id);
    expect(boughtTrain.groupId).toBe(trainGroup.id);
    expect(boughtTrain.tile).toEqual({ x: 11, y: 10 });
    expect(trainState.ledger).toEqual([
      {
        id: trainState.ledger[0].id,
        day: 0,
        category: 'vehicle_purchase',
        amount: -12_400,
        refId: boughtTrain.id,
        note: 'Maintain-count purchase',
      },
    ]);
    expect(validateGameState(plain(trainSim))).not.toBeNull();
    expect(runMaintainCount(trainState, autoOptions())).toEqual({
      ok: true,
      results: [],
      bought: 0,
      failed: 0,
      totalCost: 0,
    });

    // Plane and boat routes keep one aircraft and one ship.
    const multiSim = freshSim();
    const multiState = multiSim.state;
    const planeRoute = addRoute(multiState, 'plane', 1);
    const boatRoute = addRoute(multiState, 'boat', 1);
    const planeRule = addMaintainCountRule(
      multiState,
      {
        routeId: planeRoute.id,
        transport: 'plane',
        typeId: 'sky_hopper',
        count: 1,
        depotId: DEPOTS.plane.id,
      },
      autoOptions(),
    );
    expect(planeRule.ok).toBe(true);
    const boatRule = addMaintainCountRule(
      multiState,
      {
        routeId: boatRoute.id,
        transport: 'boat',
        typeId: 'river_barge',
        count: 1,
        depotId: DEPOTS.boat.id,
      },
      autoOptions(),
    );
    expect(boatRule.ok).toBe(true);
    const multiRun = runMaintainCount(multiState, autoOptions());
    expect(multiRun.ok).toBe(true);
    if (!multiRun.ok) throw new Error('run failed');
    expect(multiRun.bought).toBe(2);
    expect(multiRun.failed).toBe(0);
    expect(multiRun.totalCost).toBe(15_000);
    expect(multiState.money).toBe(SETTINGS.startingMoney - 15_000);
    expect(multiState.money).toBe(35_000);
    const planeVehicle = multiState.vehicles.find((v) => v.transport === 'plane')!;
    const boatVehicle = multiState.vehicles.find((v) => v.transport === 'boat')!;
    expect(planeVehicle.name).toBe('Sky Hopper 1');
    expect(planeVehicle.typeId).toBe('sky_hopper');
    expect(planeVehicle.routeId).toBe(planeRoute.id);
    expect(planeVehicle.tile).toEqual({ x: 13, y: 10 });
    expect(boatVehicle.name).toBe('River Barge 1');
    expect(boatVehicle.typeId).toBe('river_barge');
    expect(boatVehicle.routeId).toBe(boatRoute.id);
    expect(boatVehicle.tile).toEqual({ x: 12, y: 11 });
    expect(multiState.ledger.map((entry) => entry.amount)).toEqual([-8_000, -7_000]);
    expect(multiState.ledger.map((entry) => entry.refId)).toEqual([planeVehicle.id, boatVehicle.id]);
    expect(ledgerTotals(multiState.ledger)).toEqual({ count: 2, income: 0, expenses: 15_000, net: -15_000 });
    expect(reconcileCash(multiState.ledger, SETTINGS.startingMoney, multiState.money).balanced).toBe(true);
    expect(validateLedger(multiState.ledger, multiState.nextId)).toEqual([]);
    expect(validateGameState(plain(multiSim))).not.toBeNull();
  });

  test('rule book add and remove validate inputs, limits and stored rules', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const truckRoute = addRoute(state, 'truck', 1);
    const trainRoute = addRoute(state, 'train', 1);
    const validTarget: AutoReplaceTarget = { scope: 'vehicle', typeId: 'box_truck' };
    const baseRule: AutoReplaceRuleInput = {
      transport: 'truck',
      trigger: { kind: 'age', minAgeTicks: 100 },
      target: validTarget,
      depotId: DEPOTS.road.id,
    };

    const badRules: Array<[unknown, string]> = [
      [null, 'Auto-replace rule must be an object.'],
      [{ ...baseRule, transport: 'spaceship' }, 'Unknown vehicle transport: spaceship.'],
      [{ ...baseRule, trigger: null }, 'Auto-replace trigger must be an object.'],
      [{ ...baseRule, trigger: { kind: 'age', minAgeTicks: 0 } }, 'Age trigger needs a positive whole number of ticks.'],
      [{ ...baseRule, target: null }, 'Auto-replace target must be an object.'],
      [{ ...baseRule, target: { scope: 'flight' } }, 'Unknown auto-replace target scope: flight.'],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'vehicle', typeId: 'yard_shunter' },
          depotId: DEPOTS.rail.id,
        },
        'A train target needs the loco, consist, wagons or wagon scope.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'loco', typeId: 'open_wagon' },
          depotId: DEPOTS.rail.id,
        },
        'Type open_wagon is not a locomotive.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: {
            scope: 'consist',
            typeId: 'yard_shunter',
            wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'],
          },
          depotId: DEPOTS.rail.id,
        },
        'A yard_shunter can pull at most 3 wagons.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'wagon', typeId: 'yard_shunter', wagonIndex: 0 },
          depotId: DEPOTS.rail.id,
        },
        'Type yard_shunter is not a wagon.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'wagon', typeId: 'open_wagon' },
          depotId: DEPOTS.rail.id,
        },
        'Wagon target needs either a wagon index or a source wagon type ID.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'wagon', typeId: 'open_wagon', wagonIndex: -1 },
          depotId: DEPOTS.rail.id,
        },
        'Wagon index must be a non-negative whole number.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'wagon', typeId: 'open_wagon', fromTypeId: 'nope' },
          depotId: DEPOTS.rail.id,
        },
        'Unknown vehicle type: nope.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'wagons', wagonTypeIds: [] },
          depotId: DEPOTS.rail.id,
        },
        'Wagon target needs at least one wagon type.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'consist', typeId: 'yard_shunter', wagonTypeIds: 'x' },
          depotId: DEPOTS.rail.id,
        },
        'Wagon types must be a list.',
      ],
      [
        {
          transport: 'train',
          trigger: baseRule.trigger,
          target: { scope: 'consist', typeId: 'yard_shunter', wagonTypeIds: ['small_truck'] },
          depotId: DEPOTS.rail.id,
        },
        'Type small_truck is not a wagon.',
      ],
      [{ ...baseRule, target: { scope: 'vehicle', typeId: 'missing_type' } }, 'Unknown vehicle type: missing_type.'],
      [{ ...baseRule, target: { scope: 'vehicle', typeId: 'sky_hopper' } }, 'Type sky_hopper is a plane, not a truck.'],
      [{ ...baseRule, depotId: DEPOTS.rail.id }, 'Auto-replacing a truck needs a road_depot; depot 9001 is a rail_depot.'],
      [{ ...baseRule, depotId: 'x' }, 'Auto-replacing a truck needs a road_depot.'],
      [{ ...baseRule, depotId: 999 }, 'Unknown depot: 999.'],
      [{ ...baseRule, vehicleId: 'x' }, 'Vehicle ID must be a positive integer or null.'],
      [{ ...baseRule, vehicleId: 999_999 }, 'Unknown vehicle: 999999.'],
      [
        {
          ...baseRule,
          vehicleId: truck.id,
          transport: 'train',
          target: { scope: 'loco', typeId: 'branch_shunter' },
          depotId: DEPOTS.rail.id,
        },
        'Vehicle Small Truck 1 is a truck, not a train.',
      ],
    ];
    const beforeRules = JSON.stringify(state);
    const nextIdBefore = state.nextId;
    for (const [input, error] of badRules) {
      const result = addAutoReplaceRule(state, input as AutoReplaceRuleInput, autoOptions());
      expect(result.ok).toBe(false);
      expect(result.error).toBe(error);
    }
    expect(JSON.stringify(state)).toBe(beforeRules);
    expect(state.nextId).toBe(nextIdBefore);

    const first = addAutoReplaceRule(state, baseRule, autoOptions());
    expect(first.ok).toBe(true);
    expect(first.rule!.id).toBe(nextIdBefore);
    expect(state.nextId).toBe(nextIdBefore + 1);
    const copy = getAutoReplaceRules(state);
    expect(copy.length).toBe(1);
    copy.push({ ...copy[0], id: 9999 });
    expect(getAutoReplaceRules(state).length).toBe(1);

    expect(removeAutoReplaceRule(state, 0)).toEqual({ ok: false, error: 'Rule ID must be a positive integer.' });
    expect(removeAutoReplaceRule(state, 'x' as unknown as number)).toEqual({
      ok: false,
      error: 'Rule ID must be a positive integer.',
    });
    expect(removeAutoReplaceRule(state, 999_999)).toEqual({
      ok: false,
      error: 'Unknown auto-replace rule: 999999.',
    });
    const removed = removeAutoReplaceRule(state, first.rule!.id);
    expect(removed.ok).toBe(true);
    expect(removed.rule).toEqual(first.rule);
    expect(getAutoReplaceRules(state)).toEqual([]);
    expect(removeAutoReplaceRule(state, first.rule!.id)).toEqual({
      ok: false,
      error: `Unknown auto-replace rule: ${first.rule!.id}.`,
    });
    expect(removeAutoReplaceRule(null as unknown as GameState, 1)).toEqual({
      ok: false,
      error: 'Game state is not valid.',
    });
    expect(addAutoReplaceRule(null as unknown as GameState, baseRule, autoOptions())).toEqual({
      ok: false,
      error: 'Game state is not valid.',
    });

    // No book yet: removals report unknown IDs.
    const bare = freshSim().state;
    expect(removeAutoReplaceRule(bare, 1)).toEqual({ ok: false, error: 'Unknown auto-replace rule: 1.' });
    expect(removeMaintainCountRule(bare, 1)).toEqual({ ok: false, error: 'Unknown maintain-count rule: 1.' });

    // Maintain-count input errors, in validation order.
    const baseMaintain: MaintainCountRuleInput = {
      routeId: truckRoute.id,
      transport: 'truck',
      typeId: 'box_truck',
      count: 1,
      depotId: DEPOTS.road.id,
    };
    const badMaintain: Array<[unknown, string]> = [
      [null, 'Maintain rule must be an object.'],
      [{ ...baseMaintain, transport: 'spaceship' }, 'Unknown vehicle transport: spaceship.'],
      [{ ...baseMaintain, routeId: 0 }, 'Route ID must be a positive integer.'],
      [{ ...baseMaintain, routeId: 999_999 }, 'Unknown route: 999999.'],
      [
        { ...baseMaintain, transport: 'train', typeId: 'yard_shunter', depotId: DEPOTS.rail.id },
        `Route ${truckRoute.id} is a truck route, not a train route.`,
      ],
      [{ ...baseMaintain, typeId: '' }, 'Target vehicle type must be a non-empty string.'],
      [{ ...baseMaintain, typeId: 'missing_type' }, 'Unknown vehicle type: missing_type.'],
      [{ ...baseMaintain, typeId: 'sky_hopper' }, 'Type sky_hopper is a plane, not a truck.'],
      [{ ...baseMaintain, wagonTypeIds: ['open_wagon'] }, 'Only a train template takes wagon type IDs.'],
      [{ ...baseMaintain, count: 0 }, 'Maintain count must be a positive whole number.'],
      [{ ...baseMaintain, count: 1.5 }, 'Maintain count must be a positive whole number.'],
      [{ ...baseMaintain, count: 51 }, 'Maintain count must be at most 50.'],
      [
        { ...baseMaintain, depotId: DEPOTS.rail.id },
        'Auto-replacing a truck needs a road_depot; depot 9001 is a rail_depot.',
      ],
      [
        {
          ...baseMaintain,
          routeId: trainRoute.id,
          transport: 'train',
          typeId: 'open_wagon',
          depotId: DEPOTS.rail.id,
        },
        'Type open_wagon is not a locomotive.',
      ],
      [
        {
          ...baseMaintain,
          routeId: trainRoute.id,
          transport: 'train',
          typeId: 'yard_shunter',
          wagonTypeIds: 'x',
          depotId: DEPOTS.rail.id,
        },
        'Wagon types must be a list.',
      ],
      [
        {
          ...baseMaintain,
          routeId: trainRoute.id,
          transport: 'train',
          typeId: 'yard_shunter',
          wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'],
          depotId: DEPOTS.rail.id,
        },
        'A yard_shunter can pull at most 3 wagons.',
      ],
    ];
    const beforeMaintain = JSON.stringify(state);
    for (const [input, error] of badMaintain) {
      const result = addMaintainCountRule(state, input as MaintainCountRuleInput, autoOptions());
      expect(result.ok).toBe(false);
      expect(result.error).toBe(error);
    }
    expect(JSON.stringify(state)).toBe(beforeMaintain);
    expect(state.nextId).toBe(nextIdBefore + 1);
    expect(addMaintainCountRule(null as unknown as GameState, baseMaintain, autoOptions())).toEqual({
      ok: false,
      error: 'Game state is not valid.',
    });

    const addedMaintain = addMaintainCountRule(state, baseMaintain, autoOptions());
    expect(addedMaintain.ok).toBe(true);
    expect(addedMaintain.rule).toEqual({
      id: addedMaintain.rule!.id,
      routeId: truckRoute.id,
      transport: 'truck',
      typeId: 'box_truck',
      wagonTypeIds: [],
      count: 1,
      depotId: DEPOTS.road.id,
    });
    expect(getMaintainCountRules(state)).toEqual([addedMaintain.rule!]);
    const trainMaintain = addMaintainCountRule(
      state,
      {
        routeId: trainRoute.id,
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        count: 3,
        depotId: DEPOTS.rail.id,
      },
      autoOptions(),
    );
    expect(trainMaintain.ok).toBe(true);
    expect(trainMaintain.rule!.wagonTypeIds).toEqual(['open_wagon', 'van_wagon']);

    expect(removeMaintainCountRule(state, 0)).toEqual({ ok: false, error: 'Rule ID must be a positive integer.' });
    expect(removeMaintainCountRule(state, 999_999)).toEqual({
      ok: false,
      error: 'Unknown maintain-count rule: 999999.',
    });
    const removedMaintain = removeMaintainCountRule(state, addedMaintain.rule!.id);
    expect(removedMaintain).toEqual({ ok: true, rule: addedMaintain.rule });
    expect(getMaintainCountRules(state)).toEqual([trainMaintain.rule!]);

    // Rule book limits: 100 auto-replace rules and 100 maintain-count rules.
    const limitState = freshSim().state;
    const limitHolder = limitState as GameState & { autoReplace?: unknown };
    limitHolder.autoReplace = {
      rules: Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        vehicleId: null,
        transport: 'truck',
        trigger: { kind: 'age', minAgeTicks: 1 },
        target: { scope: 'vehicle', typeId: 'small_truck' },
        depotId: DEPOTS.road.id,
      })),
      maintain: Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        routeId: 1,
        transport: 'truck',
        typeId: 'small_truck',
        wagonTypeIds: [],
        count: 1,
        depotId: DEPOTS.road.id,
      })),
    };
    expect(addAutoReplaceRule(limitState, baseRule, autoOptions())).toEqual({
      ok: false,
      error: 'Auto-replace rules are limited to 100.',
    });
    expect(addMaintainCountRule(limitState, baseMaintain, autoOptions())).toEqual({
      ok: false,
      error: 'Maintain rules are limited to 100.',
    });

    // Malformed books are refused by getters, adders and runs.
    const corruptState = freshSim().state;
    const corruptHolder = corruptState as GameState & { autoReplace?: unknown };
    for (const raw of [null, 'bad', { rules: [] }, { rules: [], maintain: 'x' }]) {
      corruptHolder.autoReplace = raw;
      expect(() => getAutoReplaceRules(corruptState)).toThrow('Auto-replace book is not valid.');
      expect(() => getMaintainCountRules(corruptState)).toThrow('Auto-replace book is not valid.');
      expect(addAutoReplaceRule(corruptState, baseRule, autoOptions())).toEqual({
        ok: false,
        error: 'Auto-replace book is not valid.',
      });
      expect(addMaintainCountRule(corruptState, baseMaintain, autoOptions())).toEqual({
        ok: false,
        error: 'Auto-replace book is not valid.',
      });
      expect(runAutoReplace(corruptState, autoOptions())).toEqual({
        ok: false,
        error: 'Auto-replace book is not valid.',
      });
      expect(runMaintainCount(corruptState, autoOptions())).toEqual({
        ok: false,
        error: 'Auto-replace book is not valid.',
      });
    }

    // A book that fails validation stops a run with its first error.
    corruptHolder.autoReplace = { rules: [{ id: 0 }], maintain: [] };
    expect(runAutoReplace(corruptState, autoOptions())).toEqual({
      ok: false,
      error: 'Auto-replace rule 0 needs a positive integer id.',
    });
    expect(runMaintainCount(corruptState, autoOptions())).toEqual({
      ok: false,
      error: 'Auto-replace rule 0 needs a positive integer id.',
    });

    // A rule ID needs a usable nextId.
    const noId = freshSim().state;
    const originalNextId = noId.nextId;
    noId.nextId = 0;
    expect(addAutoReplaceRule(noId, baseRule, autoOptions())).toEqual({
      ok: false,
      error: 'Game nextId must be a positive integer to assign a rule ID.',
    });
    expect(addMaintainCountRule(noId, baseMaintain, autoOptions())).toEqual({
      ok: false,
      error: 'Game nextId must be a positive integer to assign a rule ID.',
    });
    noId.nextId = originalNextId;

    // Run errors for bad state, missing vehicles and bad options.
    expect(runAutoReplace(null as unknown as GameState, autoOptions())).toEqual({
      ok: false,
      error: 'Game state is not valid.',
    });
    expect(runMaintainCount(null as unknown as GameState, autoOptions())).toEqual({
      ok: false,
      error: 'Game state is not valid.',
    });
    const broken = plain(sim) as unknown as Record<string, any>;
    broken.vehicles = null;
    expect(runAutoReplace(broken as GameState, autoOptions())).toEqual({
      ok: false,
      error: 'Game state needs a vehicle list to auto-replace.',
    });
    expect(runMaintainCount(broken as GameState, autoOptions())).toEqual({
      ok: false,
      error: 'Game state needs a vehicle list to auto-replace.',
    });
    expect(runAutoReplace(state, null as unknown as AutoReplaceOptions)).toEqual({
      ok: false,
      error: 'Auto-replace options must be an object.',
    });
    expect(runMaintainCount(state, null as unknown as AutoReplaceOptions)).toEqual({
      ok: false,
      error: 'Auto-replace options must be an object.',
    });
  });

  test('auto-replace runs report explicit rules for missing or mismatched vehicles', () => {
    const sim = freshSim();
    const state = sim.state;
    const truck = buy(state, 'truck', 'small_truck', DEPOTS.road.id);
    const holder = state as GameState & { autoReplace?: unknown };
    holder.autoReplace = {
      rules: [
        {
          id: 1,
          vehicleId: truck.id,
          transport: 'train',
          trigger: { kind: 'age', minAgeTicks: 1 },
          target: { scope: 'loco', typeId: 'branch_shunter' },
          depotId: DEPOTS.rail.id,
        },
        {
          id: 2,
          vehicleId: 999_999,
          transport: 'truck',
          trigger: { kind: 'age', minAgeTicks: 1 },
          target: { scope: 'vehicle', typeId: 'box_truck' },
          depotId: DEPOTS.road.id,
        },
      ],
      maintain: [],
    };
    expect(validateAutoReplace(state)).toEqual([]);
    const before = JSON.stringify(state);
    expect(runAutoReplace(state, autoOptions())).toEqual({
      ok: true,
      results: [
        {
          ruleId: 1,
          vehicleId: truck.id,
          replaced: false,
          error: 'Vehicle Small Truck 1 is a truck, not a train.',
        },
        { ruleId: 2, vehicleId: 999_999, replaced: false, error: 'Unknown vehicle: 999999.' },
      ],
      replaced: 0,
      failed: 2,
      totalCost: 0,
      totalResale: 0,
    });
    expect(JSON.stringify(state)).toBe(before);
  });

  test('validateAutoReplace checks rule ids, fields and shapes and the book round-trips saves', () => {
    // Valid book with one auto-replace and one maintain-count rule.
    const sim = freshSim();
    const state = sim.state;
    const route = addRoute(state, 'truck', 1);
    const auto = addAutoReplaceRule(
      state,
      {
        transport: 'truck',
        trigger: { kind: 'age', minAgeTicks: 10 },
        target: { scope: 'vehicle', typeId: 'box_truck' },
        depotId: DEPOTS.road.id,
      },
      autoOptions(),
    );
    expect(auto.ok).toBe(true);
    const maintain = addMaintainCountRule(
      state,
      { routeId: route.id, transport: 'truck', typeId: 'box_truck', count: 2, depotId: DEPOTS.road.id },
      autoOptions(),
    );
    expect(maintain.ok).toBe(true);
    expect(validateAutoReplace(state)).toEqual([]);
    const holder = state as GameState & { autoReplace?: unknown };
    expect(holder.autoReplace).toBeDefined();

    // The book survives a JSON save round trip and still validates.
    const savedPlain = plain(sim);
    expect(validateGameState(savedPlain)).not.toBeNull();
    const reloaded = validateGameState(savedPlain)!;
    expect((reloaded as GameState & { autoReplace?: unknown }).autoReplace).toEqual(holder.autoReplace);
    expect(getAutoReplaceRules(reloaded)).toEqual([auto.rule!]);
    expect(getMaintainCountRules(reloaded)).toEqual([maintain.rule!]);
    expect(validateAutoReplace(reloaded)).toEqual([]);

    // Bare states and books.
    expect(validateAutoReplace(null)).toEqual(['Game state must be an object.']);
    expect(validateAutoReplace('state')).toEqual(['Game state must be an object.']);
    expect(validateAutoReplace(freshSim().state)).toEqual([]);
    const checkBook = (book: unknown, errors: string[], nextId = 10): void => {
      expect(validateAutoReplace({ nextId, autoReplace: book })).toEqual(errors);
    };
    checkBook(null, ['Auto-replace book must be an object.']);
    checkBook('bad', ['Auto-replace book must be an object.']);
    checkBook({ rules: null, maintain: [] }, ['Auto-replace rules must be a list.']);
    checkBook({ rules: [], maintain: null }, ['Maintain rules must be a list.']);
    checkBook({ rules: [null], maintain: [] }, ['Auto-replace rule 0 must be an object.']);
    checkBook({ rules: [{}], maintain: [] }, [
      'Auto-replace rule 0 needs a positive integer id.',
      'Auto-replace rule 0 vehicleId must be a positive integer or null.',
      'Auto-replace rule 0 transport is not valid.',
      'Auto-replace rule 0: Auto-replace trigger must be an object.',
      'Auto-replace rule 0: Auto-replace target must be an object.',
      'Auto-replace rule 0 depotId must be a positive integer.',
    ]);
    checkBook(null, ['Auto-replace book must be an object.'], 0);

    const validRule = {
      id: 1,
      vehicleId: null,
      transport: 'truck',
      trigger: { kind: 'age', minAgeTicks: 10 },
      target: { scope: 'vehicle', typeId: 'small_truck' },
      depotId: 9004,
    };
    const validMaintain = {
      id: 2,
      routeId: 5,
      transport: 'truck',
      typeId: 'small_truck',
      wagonTypeIds: [],
      count: 1,
      depotId: 9004,
    };
    checkBook({ rules: [validRule], maintain: [validMaintain] }, []);
    const manyRules = Array.from({ length: 101 }, (_, i) => ({ ...validRule, id: i + 1 }));
    checkBook({ rules: manyRules, maintain: [] }, ['Auto-replace rules are limited to 100.'], 200);
    const manyMaintain = Array.from({ length: 101 }, (_, i) => ({ ...validMaintain, id: i + 1 }));
    checkBook({ rules: [], maintain: manyMaintain }, ['Maintain rules are limited to 100.'], 200);
    checkBook({ rules: [{ ...validRule, id: 5 }], maintain: [] }, ['Auto-replace rule 0 id must be lower than nextId 5.'], 5);
    checkBook({ rules: [{ ...validRule, vehicleId: 0 }], maintain: [] }, [
      'Auto-replace rule 0 vehicleId must be a positive integer or null.',
    ]);
    checkBook({ rules: [{ ...validRule, transport: 'spaceship' }], maintain: [] }, [
      'Auto-replace rule 0 transport is not valid.',
    ]);
    checkBook({ rules: [{ ...validRule, trigger: { kind: 'age', minAgeTicks: 0 } }], maintain: [] }, [
      'Auto-replace rule 0: Age trigger needs a positive whole number of ticks.',
    ]);
    checkBook({ rules: [{ ...validRule, depotId: 0 }], maintain: [] }, [
      'Auto-replace rule 0 depotId must be a positive integer.',
    ]);
    checkBook({ rules: [validRule, { ...validRule, id: 2 }], maintain: [] }, []);
    checkBook({ rules: [validRule, { ...validRule, id: 2 }], maintain: [] }, [
      'Auto-replace rule 1 id must be lower than nextId 2.',
    ], 2);
    checkBook(
      { rules: [validRule], maintain: [{ ...validMaintain, id: 1, count: 2 }] },
      ['Maintain rule 0 repeats id 1.'],
    );
    checkBook({ rules: [], maintain: [null] }, ['Maintain rule 0 must be an object.']);
    checkBook(
      {
        rules: [],
        maintain: [{ id: 0, routeId: 'x', transport: 'spaceship', typeId: '', wagonTypeIds: 'x', count: 51, depotId: 0 }],
      },
      [
        'Maintain rule 0 needs a positive integer id.',
        'Maintain rule 0 routeId must be a positive integer.',
        'Maintain rule 0 transport is not valid.',
        'Maintain rule 0 typeId must be a non-empty string.',
        'Maintain rule 0 wagonTypeIds must be a list of type IDs.',
        'Maintain rule 0 count must be at most 50.',
        'Maintain rule 0 depotId must be a positive integer.',
      ],
    );
    checkBook(
      { rules: [], maintain: [{ ...validMaintain, wagonTypeIds: ['open_wagon'] }] },
      ['Maintain rule 0 only a train template takes wagon type IDs.'],
    );
    checkBook({ rules: [], maintain: [{ ...validMaintain, count: 0 }] }, [
      'Maintain rule 0 count must be a positive whole number.',
    ]);
    checkBook(
      {
        rules: [
          {
            id: 1,
            vehicleId: 2,
            transport: 'train',
            trigger: { kind: 'reliability', maxReliability: 0.3 },
            target: { scope: 'wagon', typeId: 'open_wagon' },
            depotId: 9001,
          },
        ],
        maintain: [],
      },
      ['Auto-replace rule 0: Wagon target needs either a wagon index or a source wagon type ID.'],
    );
    checkBook(
      {
        rules: [{ ...validRule, target: { scope: 'bleh' } }],
        maintain: [],
      },
      ['Auto-replace rule 0: Unknown auto-replace target scope: bleh.'],
    );
  });
});
