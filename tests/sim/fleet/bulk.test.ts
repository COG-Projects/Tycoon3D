import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { getTruckType } from '../../../src/data/truckTypes';
import { AIRCRAFT_VEHICLE_TYPES } from '../../../src/data/vehicles/aircraft';
import { SHIP_VEHICLE_TYPES } from '../../../src/data/vehicles/ships';
import { loadGame, saveGame, validateGameState } from '../../../src/save';
import { FLEET_VEHICLE_REGISTRY } from '../../../src/sim/fleet/actions';
import { getAutoReplaceRules } from '../../../src/sim/fleet/autoReplace';
import {
  applyBulkFleetAction,
  previewBulkFleetAction,
  type BulkFleetOptions,
} from '../../../src/sim/fleet/bulk';
import { getRefitJobForVehicle } from '../../../src/sim/fleet/refit';
import {
  addVehicle,
  createDefaultSavedFleetView,
  getFleetFromGameState,
  getFleetViews,
  normalizeSavedFleetView,
  removeFleetView,
  saveFleetView,
  validateFleetViews,
  type SavedFleetView,
} from '../../../src/sim/fleet/state';
import type {
  Depot,
  TransportKind,
  VehicleState,
  VehicleStatus,
} from '../../../src/sim/fleet/types';
import type { Route, RouteGroup } from '../../../src/sim/routes/types';
import { SAVE_VERSION, Simulation } from '../../../src/sim/simulation';
import { createVehicleRegistry, type VehicleRegistry } from '../../../src/sim/unlocks/registry';
import type { GameState } from '../../../src/sim/types';
import {
  applySavedFleetView,
  describeSavedFleetView,
  filterVehiclesBySavedFleetView,
  matchesSavedFleetView,
} from '../../../src/ui/panels/fleetViews';

const SEED = 31337;

interface TestWorld {
  sim: Simulation;
  state: GameState;
  registry: VehicleRegistry;
  fleetDepots: Depot[];
}

function makeWorld(): TestWorld {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 5_000_000;
  const registry = createVehicleRegistry([
    ...FLEET_VEHICLE_REGISTRY.types,
    ...AIRCRAFT_VEHICLE_TYPES,
    ...SHIP_VEHICLE_TYPES,
  ]);
  const fleetDepots: Depot[] = [
    {
      id: 9101,
      kind: 'road_depot',
      tile: { x: 10, y: 10 },
      orientation: 1,
      tiles: [{ x: 10, y: 10 }],
    },
    {
      id: 9102,
      kind: 'rail_depot',
      tile: { x: 20, y: 20 },
      orientation: 1,
      tiles: [{ x: 20, y: 20 }],
    },
    {
      id: 9103,
      kind: 'boatyard',
      tile: { x: 30, y: 30 },
      orientation: 1,
      tiles: [{ x: 30, y: 30 }],
    },
    {
      id: 9104,
      kind: 'hangar',
      tile: { x: 40, y: 40 },
      orientation: 1,
      tiles: [{ x: 40, y: 40 }],
    },
  ];
  return { sim, state: sim.state, registry, fleetDepots };
}

function makeOptions(world: TestWorld): BulkFleetOptions {
  return { registry: world.registry, fleetDepots: world.fleetDepots };
}

interface AddVehicleExtra {
  tile?: { x: number; y: number };
  cargo?: { typeId: string; amount: number } | null;
  status?: VehicleStatus;
  alert?: string | null;
  income?: number;
  running?: number;
  routeId?: number | null;
  groupId?: number | null;
}

function addVehicleFor(
  state: GameState,
  transport: TransportKind,
  typeId: string,
  extra: AddVehicleExtra = {},
): VehicleState {
  const fleet = getFleetFromGameState(state);
  const units =
    transport === 'train'
      ? [{ typeId }, { typeId: 'open_wagon' }]
      : [{ typeId, cargo: extra.cargo ?? null }];
  const vehicle = addVehicle(
    fleet,
    {
      name: `${typeId} ${state.vehicles.length + 1}`,
      transport,
      typeId,
      units,
      tile: extra.tile ?? { x: 5, y: 60 },
      status: extra.status ?? 'idle',
      alert: extra.alert ?? null,
      incomeTotal: extra.income ?? 0,
      runningCostTotal: extra.running ?? 0,
    },
    () => state.nextId++,
  );
  vehicle.routeId = extra.routeId ?? null;
  vehicle.groupId = extra.groupId ?? null;
  vehicle.currentOrder = vehicle.routeId === null ? -1 : vehicle.currentOrder;
  return vehicle;
}

function addRoute(state: GameState, transport: TransportKind, name: string): Route {
  const route: Route = {
    id: state.nextId++,
    name,
    transport,
    orders: [],
    groupId: null,
  };
  state.routes.push(route);
  return route;
}

function addGroup(state: GameState, name: string): RouteGroup {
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

interface LargeWorld extends TestWorld {
  routes: Record<TransportKind, Route>;
  ids: Record<TransportKind, number[]>;
  mixed: RouteGroup;
  other: RouteGroup;
  allIds: number[];
}

function makeLargeWorld(): LargeWorld {
  const world = makeWorld();
  const { state } = world;
  const routes: Record<TransportKind, Route> = {
    truck: addRoute(state, 'truck', 'Road line'),
    train: addRoute(state, 'train', 'Rail line'),
    plane: addRoute(state, 'plane', 'Air line'),
    boat: addRoute(state, 'boat', 'Sea line'),
  };
  const mixed = addGroup(state, 'Chain');
  mixed.routeIds = [routes.truck.id, routes.train.id];
  const other = addGroup(state, 'Other');
  const ids: Record<TransportKind, number[]> = { truck: [], train: [], plane: [], boat: [] };
  for (let i = 0; i < 30; i++) {
    ids.truck.push(
      addVehicleFor(state, 'truck', 'small_truck', {
        tile: { x: 2 + i, y: 60 },
        cargo: { typeId: 'grain', amount: 2 },
      }).id,
    );
    ids.train.push(addVehicleFor(state, 'train', 'yard_shunter', { tile: { x: 2 + i, y: 61 } }).id);
    ids.plane.push(addVehicleFor(state, 'plane', 'sky_hopper', { tile: { x: 2 + i, y: 62 } }).id);
    ids.boat.push(addVehicleFor(state, 'boat', 'river_barge', { tile: { x: 2 + i, y: 63 } }).id);
  }
  const allIds = [...ids.truck, ...ids.train, ...ids.plane, ...ids.boat];
  return { ...world, routes, ids, mixed, other, allIds };
}

interface MemoryStorage {
  restore: () => void;
  store: Map<string, string>;
}

function installMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function cloneRaw(state: GameState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

describe('FLT-022 bulk fleet actions', () => {
  test('pause preview and apply work on 120 vehicles across modes and keep cargo', () => {
    const world = makeLargeWorld();
    const { state, ids, allIds } = world;
    const options = makeOptions(world);
    const truckCargo = state.vehicles.find((v) => v.id === ids.truck[0])!.units[0].cargo;
    expect(truckCargo).toEqual({ typeId: 'grain', amount: 2 });

    const preview = previewBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'pause' },
      options,
    );
    expect(preview.ok).toBe(true);
    expect(preview.total).toBe(120);
    expect(preview.done).toBe(120);
    expect(preview.skipped).toBe(0);
    expect(preview.failed).toBe(0);
    expect(preview.totalCost).toBe(0);
    expect(preview.totalResale).toBe(0);
    expect(preview.moneyAfter).toBe(state.money);
    expect(state.vehicles.every((v) => v.status === 'idle')).toBe(true);

    const applied = applyBulkFleetAction(state, { vehicleIds: allIds, action: 'pause' }, options);
    expect(applied.done).toBe(120);
    expect(applied.moneyAfter).toBe(applied.moneyBefore);
    expect(state.vehicles.every((v) => v.status === 'paused')).toBe(true);
    expect(state.money).toBe(applied.moneyBefore);
    expect(state.vehicles.find((v) => v.id === ids.truck[0])!.units[0].cargo).toEqual({
      typeId: 'grain',
      amount: 2,
    });

    // Pausing again skips every vehicle in both preview and apply.
    const secondPreview = previewBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'pause' },
      options,
    );
    expect(secondPreview.done).toBe(0);
    expect(secondPreview.skipped).toBe(120);
    expect(secondPreview.failed).toBe(0);
    const second = applyBulkFleetAction(state, { vehicleIds: allIds, action: 'pause' }, options);
    expect(second.skipped).toBe(120);

    const resumed = applyBulkFleetAction(state, { vehicleIds: allIds, action: 'resume' }, options);
    expect(resumed.done).toBe(120);
    expect(resumed.skipped).toBe(0);
    expect(state.vehicles.every((v) => v.status === 'idle')).toBe(true);
    expect(state.vehicles.find((v) => v.id === ids.truck[0])!.units[0].cargo).toEqual({
      typeId: 'grain',
      amount: 2,
    });
    const resumedAgain = applyBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'resume' },
      options,
    );
    expect(resumedAgain.skipped).toBe(120);
  });

  test('pause keeps the route slot, clears the live leg and halves the daily running cost', () => {
    const world = makeWorld();
    const { sim, state } = world;
    const route = addRoute(state, 'truck', 'Grain line');
    const parked = addVehicleFor(state, 'truck', 'small_truck', {
      tile: { x: 5, y: 60 },
      routeId: route.id,
      cargo: { typeId: 'grain', amount: 2 },
    });
    parked.path = [
      { x: 5, y: 60 },
      { x: 6, y: 60 },
    ];
    parked.pathIndex = 0;
    parked.progress = 0.4;
    parked.status = 'driving';
    const idle = addVehicleFor(state, 'truck', 'small_truck', {
      tile: { x: 7, y: 60 },
      routeId: route.id,
    });

    const applied = applyBulkFleetAction(
      state,
      { vehicleIds: [parked.id], action: 'pause' },
      makeOptions(world),
    );
    expect(applied.done).toBe(1);
    expect(parked.status).toBe('paused');
    expect(parked.routeId).toBe(route.id);
    expect(parked.currentOrder).toBe(-1);
    expect(parked.units[0].cargo).toEqual({ typeId: 'grain', amount: 2 });
    expect(parked.path).toEqual([]);
    expect(parked.pathIndex).toBe(0);
    expect(parked.progress).toBe(0);
    expect(idle.status).toBe('idle');

    const perDay = getTruckType('small_truck').runningCostPerDay;
    expect(perDay).toBeGreaterThan(0);
    const moneyBefore = state.money;
    for (let i = 0; i < SETTINGS.ticksPerDay; i++) sim.tick();
    expect(state.money).toBeCloseTo(moneyBefore - perDay - perDay / 2, 8);
    expect(idle.runningCostTotal).toBeCloseTo(perDay, 8);
    expect(parked.runningCostTotal).toBeCloseTo(perDay / 2, 8);
  });

  test('assignGroup and assignRoute handle 120 mixed vehicles with skips and partial failures', () => {
    const world = makeLargeWorld();
    const { state, routes, ids, mixed, other, allIds } = world;
    const options = makeOptions(world);

    const groupPreview = previewBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'assignGroup', groupId: mixed.id },
      options,
    );
    expect(groupPreview.done).toBe(120);
    expect(state.vehicles.every((v) => v.groupId === null)).toBe(true);

    const groupApplied = applyBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'assignGroup', groupId: mixed.id },
      options,
    );
    expect(groupApplied.done).toBe(120);
    expect(mixed.vehicleIds).toHaveLength(120);
    expect(state.vehicles.every((v) => v.groupId === mixed.id)).toBe(true);
    const groupAgain = applyBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'assignGroup', groupId: mixed.id },
      options,
    );
    expect(groupAgain.skipped).toBe(120);

    const moved = applyBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'assignGroup', groupId: other.id },
      options,
    );
    expect(moved.done).toBe(120);
    expect(mixed.vehicleIds).toHaveLength(0);
    expect(other.vehicleIds).toHaveLength(120);
    expect(state.vehicles.every((v) => v.groupId === other.id)).toBe(true);

    const cleared = applyBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'assignGroup', groupId: null },
      options,
    );
    expect(cleared.done).toBe(120);
    expect(other.vehicleIds).toHaveLength(0);
    expect(state.vehicles.every((v) => v.groupId === null)).toBe(true);

    for (const transport of ['truck', 'train', 'plane', 'boat'] as const) {
      const assigned = applyBulkFleetAction(
        state,
        { vehicleIds: ids[transport], action: 'assignRoute', routeId: routes[transport].id },
        options,
      );
      expect(assigned.done).toBe(30);
      expect(assigned.failed).toBe(0);
      expect(state.vehicles.filter((v) => ids[transport].includes(v.id)).every(
        (v) => v.routeId === routes[transport].id,
      )).toBe(true);
      const again = applyBulkFleetAction(
        state,
        { vehicleIds: ids[transport], action: 'assignRoute', routeId: routes[transport].id },
        options,
      );
      expect(again.skipped).toBe(30);
    }

    // A truck route rejects train vehicles item by item.
    const partialPreview = previewBulkFleetAction(
      state,
      {
        vehicleIds: [...ids.truck, ...ids.train],
        action: 'assignRoute',
        routeId: routes.boat.id,
      },
      options,
    );
    expect(partialPreview.done).toBe(0);
    expect(partialPreview.failed).toBe(60);
    expect(partialPreview.items[0].reason).toContain('truck route');

    const partial = applyBulkFleetAction(
      state,
      {
        vehicleIds: [...ids.truck, ...ids.train],
        action: 'assignRoute',
        routeId: routes.boat.id,
      },
      options,
    );
    expect(partial.done).toBe(0);
    expect(partial.failed).toBe(60);
    expect(partial.moneyAfter).toBe(partial.moneyBefore);
  });

  test('refit previews cost and applies only to done vehicles across all modes', () => {
    const world = makeWorld();
    const { state, fleetDepots } = world;
    const options = makeOptions(world);
    const road = fleetDepots.find((d) => d.kind === 'road_depot')!;
    const rail = fleetDepots.find((d) => d.kind === 'rail_depot')!;
    const yard = fleetDepots.find((d) => d.kind === 'boatyard')!;
    const hangar = fleetDepots.find((d) => d.kind === 'hangar')!;
    const truck = addVehicleFor(state, 'truck', 'small_truck', { tile: road.tile });
    const train = addVehicleFor(state, 'train', 'yard_shunter', { tile: rail.tile });
    const plane = addVehicleFor(state, 'plane', 'sky_hopper', { tile: hangar.tile });
    const boat = addVehicleFor(state, 'boat', 'river_barge', { tile: yard.tile });
    const moneyBefore = state.money;

    // Mixed depot kinds fail per item; only the matching vehicles are refittable.
    const truckOnly = previewBulkFleetAction(
      state,
      {
        vehicleIds: [truck.id, train.id, plane.id, boat.id],
        action: 'refit',
        depotId: road.id,
        targetTypeId: 'city_van',
      },
      options,
    );
    expect(truckOnly.done).toBe(1);
    expect(truckOnly.failed).toBe(3);
    expect(truckOnly.totalCost).toBe(200);
    expect(truckOnly.moneyAfter).toBe(moneyBefore - 200);

    const cases: Array<{ id: number; depotId: number; targetTypeId: string; wagonIndex?: number; cost: number }> = [
      { id: truck.id, depotId: road.id, targetTypeId: 'city_van', cost: 200 },
      { id: train.id, depotId: rail.id, targetTypeId: 'van_wagon', wagonIndex: 0, cost: 450 },
      { id: plane.id, depotId: hangar.id, targetTypeId: 'cargo_twin', cost: 14_600 },
      { id: boat.id, depotId: yard.id, targetTypeId: 'coastal_coaster', cost: 13_500 },
    ];
    let totalCost = 0;
    for (const entry of cases) {
      const request = {
        vehicleIds: [entry.id],
        action: 'refit' as const,
        depotId: entry.depotId,
        targetTypeId: entry.targetTypeId,
        ...(entry.wagonIndex === undefined ? {} : { wagonIndex: entry.wagonIndex }),
      };
      const preview = previewBulkFleetAction(state, request, options);
      expect(preview.done).toBe(1);
      expect(preview.failed).toBe(0);
      expect(preview.totalCost).toBe(entry.cost);
      expect(getRefitJobForVehicle(state, entry.id)).toBeNull();
      totalCost += entry.cost;
      const applied = applyBulkFleetAction(state, request, options);
      expect(applied.done).toBe(1);
      expect(applied.totalCost).toBe(entry.cost);
      expect(getRefitJobForVehicle(state, entry.id)).not.toBeNull();
      expect(state.vehicles.find((v) => v.id === entry.id)!.status).toBe('servicing');
    }
    expect(state.money).toBe(moneyBefore - totalCost);

    // Refitting the same vehicles again skips them instead of starting a second job.
    const repeats = previewBulkFleetAction(
      state,
      { vehicleIds: [truck.id], action: 'refit', depotId: road.id, targetTypeId: 'box_truck' },
      options,
    );
    expect(repeats.done).toBe(0);
    expect(repeats.skipped).toBe(1);
    expect(repeats.totalCost).toBe(0);
  });

  test('refit stops charging when the cash runs out and leaves the rest failed', () => {
    const world = makeWorld();
    const { state, fleetDepots } = world;
    const options = makeOptions(world);
    const road = fleetDepots.find((d) => d.kind === 'road_depot')!;
    const truckA = addVehicleFor(state, 'truck', 'small_truck', { tile: road.tile });
    const truckB = addVehicleFor(state, 'truck', 'small_truck', { tile: road.tile });
    const truckC = addVehicleFor(state, 'truck', 'small_truck', { tile: road.tile });
    state.money = 400;
    const request = {
      vehicleIds: [truckA.id, truckB.id, truckC.id],
      action: 'refit' as const,
      depotId: road.id,
      targetTypeId: 'city_van',
    };
    const preview = previewBulkFleetAction(state, request, options);
    expect(preview.done).toBe(2);
    expect(preview.failed).toBe(1);
    expect(preview.totalCost).toBe(400);
    expect(preview.moneyAfter).toBe(0);
    const applied = applyBulkFleetAction(state, request, options);
    expect(applied.done).toBe(2);
    expect(applied.failed).toBe(1);
    expect(applied.totalCost).toBe(400);
    expect(applied.moneyAfter).toBe(0);
    expect(state.money).toBe(0);
    expect(applied.items[2].reason).toContain('Not enough money');
  });

  test('sendToDepot moves 120 vehicles to the matching depot tiles and reports partial failures', () => {
    const world = makeLargeWorld();
    const { state, ids, allIds, fleetDepots } = world;
    const options = makeOptions(world);
    const byKind = {
      truck: fleetDepots.find((d) => d.kind === 'road_depot')!,
      train: fleetDepots.find((d) => d.kind === 'rail_depot')!,
      boat: fleetDepots.find((d) => d.kind === 'boatyard')!,
      plane: fleetDepots.find((d) => d.kind === 'hangar')!,
    };

    const truckOnly = previewBulkFleetAction(
      state,
      { vehicleIds: allIds, action: 'sendToDepot', depotId: byKind.truck.id },
      options,
    );
    expect(truckOnly.done).toBe(30);
    expect(truckOnly.failed).toBe(90);
    expect(truckOnly.items[30].reason).toContain('road_depot');

    let moved = 0;
    for (const transport of ['truck', 'train', 'plane', 'boat'] as const) {
      const depot = byKind[transport];
      const request = { vehicleIds: ids[transport], action: 'sendToDepot' as const, depotId: depot.id };
      const preview = previewBulkFleetAction(state, request, options);
      expect(preview.done).toBe(30);
      expect(preview.failed).toBe(0);
      const applied = applyBulkFleetAction(state, request, options);
      expect(applied.done).toBe(30);
      moved += applied.done;
      for (const id of ids[transport]) {
        const vehicle = state.vehicles.find((v) => v.id === id)!;
        expect(vehicle.tile).toEqual({ x: depot.tile.x + 1, y: depot.tile.y });
        expect(vehicle.status).toBe('idle');
        expect(vehicle.path).toEqual([]);
      }
    }
    expect(moved).toBe(120);
    const firstTruck = state.vehicles.find((v) => v.id === ids.truck[0])!;
    expect(firstTruck.units[0].cargo).toEqual({ typeId: 'grain', amount: 2 });

    const again = applyBulkFleetAction(
      state,
      { vehicleIds: ids.truck, action: 'sendToDepot', depotId: byKind.truck.id },
      options,
    );
    expect(again.skipped).toBe(30);
  });

  test('sell previews resale, credits only done items and counts bad or duplicate ids', () => {
    const world = makeLargeWorld();
    const { state, ids, allIds, fleetDepots } = world;
    const options = makeOptions(world);
    const road = fleetDepots.find((d) => d.kind === 'road_depot')!;
    const moneyBefore = state.money;

    const preview = previewBulkFleetAction(
      state,
      {
        vehicleIds: [...allIds, ids.truck[0], 0, -5, 999999],
        action: 'sell',
        depotId: road.id,
      },
      options,
    );
    expect(preview.total).toBe(124);
    expect(preview.done).toBe(30);
    expect(preview.failed).toBe(94);
    expect(preview.totalResale).toBeGreaterThan(0);
    expect(preview.moneyAfter).toBe(moneyBefore + preview.totalResale);
    expect(state.vehicles).toHaveLength(120);
    // The duplicate truck is failed after the first sale and the other modes fail depot kind.
    expect(preview.items[120].outcome).toBe('failed');
    expect(preview.items[121].outcome).toBe('failed');
    expect(preview.items[122].reason).toContain('positive integer');

    const applied = applyBulkFleetAction(
      state,
      {
        vehicleIds: [...allIds, ids.truck[0], 0, -5, 999999],
        action: 'sell',
        depotId: road.id,
      },
      options,
    );
    expect(applied.done).toBe(30);
    expect(applied.failed).toBe(94);
    expect(applied.totalResale).toBe(preview.totalResale);
    expect(applied.moneyAfter).toBe(moneyBefore + applied.totalResale);
    expect(state.money).toBe(applied.moneyAfter);
    expect(state.vehicles).toHaveLength(90);
    expect(state.vehicles.some((v) => v.transport === 'truck')).toBe(false);
    expect(state.vehicles.filter((v) => v.transport === 'train')).toHaveLength(30);
  });

  test('setAutoReplace previews without changing state and applies rules up to the company limit', () => {
    const world = makeLargeWorld();
    const { state, ids } = world;
    const options = makeOptions(world);
    const rulesBefore = getAutoReplaceRules(state);
    const nextIdBefore = state.nextId;
    const trigger = { kind: 'age' as const, minAgeTicks: 5000 };
    const targets: Record<TransportKind, { scope: 'vehicle'; typeId: string } | { scope: 'loco'; typeId: string }> = {
      truck: { scope: 'vehicle', typeId: 'small_truck' },
      train: { scope: 'loco', typeId: 'yard_shunter' },
      plane: { scope: 'vehicle', typeId: 'sky_hopper' },
      boat: { scope: 'vehicle', typeId: 'river_barge' },
    };
    const requests = (Object.keys(targets) as TransportKind[]).map((transport) => ({
      transport,
      request: {
        vehicleIds: ids[transport],
        action: 'setAutoReplace' as const,
        depotId: world.fleetDepots.find(
          (d) =>
            (transport === 'truck' && d.kind === 'road_depot') ||
            (transport === 'train' && d.kind === 'rail_depot') ||
            (transport === 'plane' && d.kind === 'hangar') ||
            (transport === 'boat' && d.kind === 'boatyard'),
        )!.id,
        trigger,
        target: targets[transport],
      },
    }));

    const previews = requests.slice(0, 3).map(({ request }) =>
      previewBulkFleetAction(state, request, options),
    );
    for (const preview of previews) {
      expect(preview.done).toBe(30);
      expect(preview.failed).toBe(0);
    }
    // Rules are capped per company; the boat batch predicts all 30 on an empty book.
    expect(previewBulkFleetAction(state, requests[3].request, options).done).toBe(30);
    expect(rulesBefore).toHaveLength(0);
    expect(getAutoReplaceRules(state)).toHaveLength(0);
    expect(state.nextId).toBe(nextIdBefore);

    let totalDone = 0;
    let totalFailed = 0;
    for (let i = 0; i < 3; i++) {
      const applied = applyBulkFleetAction(state, requests[i].request, options);
      expect(applied.done).toBe(previews[i].done);
      expect(applied.failed).toBe(previews[i].failed);
      totalDone += applied.done;
      totalFailed += applied.failed;
    }
    expect(totalDone).toBe(90);
    expect(totalFailed).toBe(0);
    expect(getAutoReplaceRules(state)).toHaveLength(90);

    // Now the book has 90 rules, so the boat preview and apply agree: 10 done, 20 failed.
    const boatPreview = previewBulkFleetAction(state, requests[3].request, options);
    expect(boatPreview.done).toBe(10);
    expect(boatPreview.failed).toBe(20);
    expect(getAutoReplaceRules(state)).toHaveLength(90);
    const boatApplied = applyBulkFleetAction(state, requests[3].request, options);
    expect(boatApplied.done).toBe(10);
    expect(boatApplied.failed).toBe(20);
    totalDone += boatApplied.done;
    totalFailed += boatApplied.failed;
    expect(totalDone).toBe(100);
    expect(totalFailed).toBe(20);
    expect(getAutoReplaceRules(state)).toHaveLength(100);
    expect(state.nextId).toBe(nextIdBefore + 100);

    // The same rules again are skipped, not duplicated.
    const repeat = applyBulkFleetAction(state, requests[0].request, options);
    expect(repeat.done).toBe(0);
    expect(repeat.skipped).toBe(30);
    expect(repeat.failed).toBe(0);
  });

  test('invalid requests return a clear error and change nothing', () => {
    const world = makeWorld();
    const { state } = world;
    const options = makeOptions(world);
    const vehicle = addVehicleFor(state, 'truck', 'small_truck');
    const moneyBefore = state.money;

    for (const request of [
      { vehicleIds: [vehicle.id], action: 'nope' },
      { vehicleIds: 'bad', action: 'pause' },
      { vehicleIds: [vehicle.id], action: 'sell' },
      { vehicleIds: [vehicle.id], action: 'assignRoute' },
      { vehicleIds: [vehicle.id], action: 'assignRoute', routeId: 999 },
      { vehicleIds: [vehicle.id], action: 'assignGroup', groupId: 999 },
      { vehicleIds: [vehicle.id], action: 'setAutoReplace', depotId: 9101 },
      { vehicleIds: [vehicle.id], action: 'refit', depotId: 9101, cargoClass: 'nope' },
    ]) {
      const result = applyBulkFleetAction(state, request, options);
      expect(result.ok).toBe(false);
      expect(typeof result.error).toBe('string');
      expect(result.done).toBe(0);
      expect(result.items).toHaveLength(0);
    }
    expect(state.money).toBe(moneyBefore);
    expect(vehicle.status).toBe('idle');
  });
});

describe('FLT-022 saved fleet views and save v14', () => {
  test('saved views filter by transport, class, status, alert, route, group and profit', () => {
    const world = makeWorld();
    const { state, registry } = world;
    const truckRoute = addRoute(state, 'truck', 'Road line');
    const trainRoute = addRoute(state, 'train', 'Rail line');
    const planeRoute = addRoute(state, 'plane', 'Air line');
    const chain = addGroup(state, 'Chain');
    const pausedAlertTruck = addVehicleFor(state, 'truck', 'small_truck', {
      status: 'paused',
      alert: 'Breakdown: needs service',
      routeId: truckRoute.id,
      groupId: chain.id,
      income: 600,
      running: 100,
    });
    const lossTrain = addVehicleFor(state, 'train', 'yard_shunter', {
      status: 'idle',
      routeId: trainRoute.id,
      income: 100,
      running: 500,
    });
    const pausedProfitPlane = addVehicleFor(state, 'plane', 'sky_hopper', {
      status: 'paused',
      alert: 'Low fuel',
      routeId: planeRoute.id,
      groupId: chain.id,
      income: 400,
      running: 100,
    });
    const zeroProfitBoat = addVehicleFor(state, 'boat', 'river_barge', {
      status: 'idle',
      income: 100,
      running: 100,
    });

    const pausedChain: SavedFleetView = {
      ...createDefaultSavedFleetView('Paused chain'),
      status: 'paused',
      alert: 'alert',
      groupId: chain.id,
      profit: 'profit',
    };
    expect(
      filterVehiclesBySavedFleetView(state.vehicles, pausedChain, { registry }).map((v) => v.id),
    ).toEqual([pausedAlertTruck.id, pausedProfitPlane.id]);
    expect(matchesSavedFleetView(lossTrain, pausedChain, { registry })).toBe(false);
    expect(matchesSavedFleetView(zeroProfitBoat, pausedChain, { registry })).toBe(false);

    const trains: SavedFleetView = {
      ...createDefaultSavedFleetView('Trains'),
      transport: 'train',
      vehicleClass: 'shunter',
    };
    expect(
      filterVehiclesBySavedFleetView(state.vehicles, trains, { registry }).map((v) => v.id),
    ).toEqual([lossTrain.id]);
    expect(matchesSavedFleetView(pausedProfitPlane, trains, { registry })).toBe(false);

    const losses: SavedFleetView = {
      ...createDefaultSavedFleetView('Losses'),
      profit: 'loss',
    };
    expect(
      filterVehiclesBySavedFleetView(state.vehicles, losses, { registry }).map((v) => v.id),
    ).toEqual([lossTrain.id]);

    const roadLine: SavedFleetView = {
      ...createDefaultSavedFleetView('Road line'),
      transport: 'truck',
      routeId: truckRoute.id,
      vehicleClass: 'box',
    };
    expect(
      filterVehiclesBySavedFleetView(state.vehicles, roadLine, { registry }).map((v) => v.id),
    ).toEqual([pausedAlertTruck.id]);

    const clearAlert: SavedFleetView = {
      ...createDefaultSavedFleetView('No alert'),
      alert: 'clear',
    };
    expect(
      filterVehiclesBySavedFleetView(state.vehicles, clearAlert, { registry }).map((v) => v.id),
    ).toEqual([lossTrain.id, zeroProfitBoat.id]);

    expect(describeSavedFleetView(pausedChain)).toContain('paused');
    expect(describeSavedFleetView(createDefaultSavedFleetView('All'))).toBe('All vehicles');
  });

  test('saved views save, replace, remove and filter through the state and panel helpers', () => {
    const world = makeWorld();
    const { state, registry } = world;
    const route = addRoute(state, 'train', 'Rail line');
    const train = addVehicleFor(state, 'train', 'yard_shunter', {
      status: 'paused',
      routeId: route.id,
      income: 200,
      running: 50,
    });
    addVehicleFor(state, 'truck', 'small_truck', { income: 100, running: 500 });

    const created = saveFleetView(state, {
      name: 'Busy trains',
      transport: 'train',
      vehicleClass: 'all',
      status: 'paused',
      alert: 'all',
      routeId: route.id,
      groupId: 'all',
      profit: 'profit',
    });
    expect(created.ok).toBe(true);
    expect(created.replaced).toBe(false);
    expect(state.fleetViews).toHaveLength(1);

    const replaced = saveFleetView(state, {
      name: 'busy trains',
      transport: 'train',
      vehicleClass: 'all',
      status: 'all',
      alert: 'all',
      routeId: 'all',
      groupId: 'all',
      profit: 'all',
    });
    expect(replaced.ok).toBe(true);
    expect(replaced.replaced).toBe(true);
    expect(getFleetViews(state)).toHaveLength(1);
    expect(getFleetViews(state)[0].name).toBe('busy trains');

    const applied = applySavedFleetView(state, 'BUSY TRAINS', { registry });
    expect(applied).not.toBeNull();
    expect(applied!.vehicles.map((v) => v.id)).toEqual([train.id]);
    expect(applySavedFleetView(state, 'missing', { registry })).toBeNull();

    const removed = removeFleetView(state, 'busy trains');
    expect(removed.ok).toBe(true);
    expect(state.fleetViews).toHaveLength(0);
    expect(removeFleetView(state, 'busy trains').ok).toBe(false);

    // Invalid names and filters are rejected.
    expect(saveFleetView(state, { name: '   ' }).ok).toBe(false);
    expect(saveFleetView(state, { ...createDefaultSavedFleetView('Bad'), transport: 'rocket' }).ok).toBe(false);
    expect(saveFleetView(state, { ...createDefaultSavedFleetView('Bad'), status: 'flying' }).ok).toBe(false);
    expect(validateFleetViews(state.fleetViews)).toEqual([]);
    expect(normalizeSavedFleetView({ name: ' Lenient ', transport: 'rocket', profit: 'loss' })).toMatchObject({
      name: 'Lenient',
      transport: 'all',
      profit: 'loss',
    });
    expect(normalizeSavedFleetView({ name: '' })).toBeNull();
  });

  test('saved views round-trip through save v14 and v13 and v5 saves migrate to v14', () => {
    expect(SAVE_VERSION).toBe(14);
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      expect(state.version).toBe(14);
      expect(state.fleetViews).toEqual([]);
      const saved = saveFleetView(state, {
        name: 'Paused trucks',
        transport: 'truck',
        vehicleClass: 'box',
        status: 'paused',
        alert: 'alert',
        routeId: 12,
        groupId: 34,
        profit: 'profit',
      });
      expect(saved.ok).toBe(true);
      expect(validateFleetViews(state.fleetViews)).toEqual([]);
      expect(validateGameState(cloneRaw(state))).not.toBeNull();

      expect(saveGame(state).ok).toBe(true);
      expect(storage.store.has('tycoon3d.save.v14')).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(14);
      expect(loaded.state.fleetViews).toEqual(state.fleetViews);
      expect(getFleetViews(loaded.state)).toEqual([
        {
          name: 'Paused trucks',
          transport: 'truck',
          vehicleClass: 'box',
          status: 'paused',
          alert: 'alert',
          routeId: 12,
          groupId: 34,
          profit: 'profit',
        },
      ]);

      // A v13 save has no fleetViews field and loads with an empty list.
      const v13 = cloneRaw(state);
      delete v13.fleetViews;
      v13.version = 13;
      const fromV13 = validateGameState(v13);
      expect(fromV13).not.toBeNull();
      if (fromV13) {
        expect(fromV13.version).toBe(14);
        expect(fromV13.fleetViews).toEqual([]);
      }

      // A v5 save migrates through the full chain to v14.
      const v5 = cloneRaw(state);
      for (const key of [
        'airports',
        'fleetViews',
        'docks',
        'rail',
        'railStations',
        'railDepots',
        'railBridges',
        'railTunnels',
        'railCrossings',
        'towns',
        'company',
        'vehicles',
        'routes',
        'groups',
        'unlocks',
        'ledger',
        'recipes',
        'consumerDemand',
      ]) {
        delete v5[key];
      }
      v5.version = 5;
      const fromV5 = validateGameState(v5);
      expect(fromV5).not.toBeNull();
      if (fromV5) {
        expect(fromV5.version).toBe(14);
        expect(fromV5.fleetViews).toEqual([]);
        expect(fromV5.industries.length).toBe(state.industries.length);
      }

      // Invalid fleetViews data is rejected by save validation.
      const badShape = cloneRaw(state);
      badShape.fleetViews = 'not a list';
      expect(validateGameState(badShape)).toBeNull();
      const duplicateNames = cloneRaw(state);
      duplicateNames.fleetViews = [
        { ...createDefaultSavedFleetView('Same') },
        { ...createDefaultSavedFleetView(' same ') },
      ];
      expect(validateGameState(duplicateNames)).toBeNull();
      const badFilter = cloneRaw(state);
      badFilter.fleetViews = [{ ...createDefaultSavedFleetView('Bad'), profit: 'maybe' }];
      expect(validateGameState(badFilter)).toBeNull();
    } finally {
      storage.restore();
    }
  });
});
