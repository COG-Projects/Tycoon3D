import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { getTruckType } from '../../../src/data/truckTypes';
import { addVehicle, createFleetState } from '../../../src/sim/fleet/state';
import {
  createMachineStore,
  DEFAULT_MOVEMENT_HANDLERS,
  tickFleet,
  type StateMachineOptions,
  type StateMachineWorld,
  type StopInfo,
} from '../../../src/sim/fleet/stateMachine';
import { fleetVehicleSpeed } from '../../../src/sim/fleet/liveMovement';
import type { FleetState, VehicleState } from '../../../src/sim/fleet/types';
import { buildRailCrossing, crossingStatus, isRailCrossing } from '../../../src/sim/rail/crossings';
import { buildRailLine } from '../../../src/sim/rail/graph';
import type { Route } from '../../../src/sim/routes/types';
import type { GameState, TileCoord } from '../../../src/sim/types';

const SIZE = 9;
const CROSSING: TileCoord = { x: 4, y: 4 };
const TRUCK_STOP_ID = 11;
const RAIL_STOP_ID = 12;
const TRUCK_ENTRY: TileCoord = { x: 7, y: 4 };
const RAIL_ENTRY: TileCoord = { x: 4, y: 7 };
const TICKS_PER_SECOND = SETTINGS.ticksPerSecond;

// Road along row y=4 and rail along column x=4 meet at the crossing tile (4,4).
function makeState(): GameState {
  const heights = new Array<number>(SIZE * SIZE).fill(1);
  const roads = new Array<boolean>(SIZE * SIZE).fill(false);
  for (let x = 0; x < SIZE; x++) roads[4 * SIZE + x] = true;
  const state = {
    mapSize: SIZE,
    heights,
    roads,
    money: 100_000,
    buildSpend: 0,
    nextId: 100,
  } as unknown as GameState;
  expect(buildRailLine(state, { x: 4, y: 1 }, { x: 4, y: 3 }).ok).toBe(true);
  expect(buildRailLine(state, { x: 4, y: 5 }, { x: 4, y: 7 }).ok).toBe(true);
  expect(buildRailCrossing(state, CROSSING.x, CROSSING.y).ok).toBe(true);
  expect(isRailCrossing(state, CROSSING.x, CROSSING.y)).toBe(true);
  return state;
}

function linePath(from: TileCoord, to: TileCoord): TileCoord[] {
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  const path: TileCoord[] = [{ ...from }];
  let x = from.x;
  let y = from.y;
  while (x !== to.x || y !== to.y) {
    x += dx;
    y += dy;
    path.push({ x, y });
  }
  return path;
}

function makeRoute(
  allocateId: () => number,
  transport: 'truck' | 'train',
  stopId: number,
  stopTile: TileCoord,
): Route {
  return {
    id: allocateId(),
    name: `${transport} crossing route`,
    transport,
    groupId: null,
    orders: [
      {
        id: allocateId(),
        stopId,
        tile: { ...stopTile },
        load: 'noLoad',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
    ],
  };
}

interface Fixture {
  state: GameState;
  world: StateMachineWorld;
  fleet: FleetState;
  options: StateMachineOptions;
  truck1: VehicleState;
  truck2: VehicleState;
  train1: VehicleState;
  train2: VehicleState;
}

// Four vehicles approach the crossing from both kinds:
// - truck1 and train1 reach the crossing tile on tick 1 (truck1 ticks first).
// - train2 reaches the crossing on tick 4 and waits behind train1.
// - truck2 reaches the crossing on tick 6 while train1 (rail) holds it.
// Both road and rail wait when train1 releases, so alternation picks the road side.
function makeFixture(): Fixture {
  const state = makeState();
  const allocateId = (): number => state.nextId++;
  const fleet = createFleetState();
  const truckRoute = makeRoute(allocateId, 'truck', TRUCK_STOP_ID, TRUCK_ENTRY);
  const trainRoute = makeRoute(allocateId, 'train', RAIL_STOP_ID, RAIL_ENTRY);
  fleet.routes.push(truckRoute, trainRoute);

  const truckPath = linePath({ x: 1, y: 4 }, TRUCK_ENTRY);
  const trainPath = linePath({ x: 4, y: 1 }, RAIL_ENTRY);
  const truckStep = getTruckType('small_truck').speedTilesPerSec / TICKS_PER_SECOND;

  const addTruck = (name: string, pathIndex: number): VehicleState => {
    const vehicle = addVehicle(
      fleet,
      {
        name,
        transport: 'truck',
        typeId: 'small_truck',
        routeId: truckRoute.id,
        tile: { ...truckPath[pathIndex] },
        currentOrder: 0,
      },
      allocateId,
    );
    vehicle.status = 'driving';
    vehicle.path = truckPath.map((tile) => ({ ...tile }));
    vehicle.pathIndex = pathIndex;
    // Just under one truck step short of the next tile: the next tick enters it.
    vehicle.progress = 1 - truckStep / 2;
    return vehicle;
  };

  const addTrain = (name: string, pathIndex: number, progress: number): VehicleState => {
    const vehicle = addVehicle(
      fleet,
      {
        name,
        transport: 'train',
        typeId: 'yard_shunter',
        routeId: trainRoute.id,
        tile: { ...trainPath[pathIndex] },
        currentOrder: 0,
        units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
      },
      allocateId,
    );
    vehicle.status = 'driving';
    vehicle.path = trainPath.map((tile) => ({ ...tile }));
    vehicle.pathIndex = pathIndex;
    vehicle.progress = progress;
    return vehicle;
  };

  const truck1 = addTruck('Truck 1', 2);
  const truck2 = addTruck('Truck 2', 1);
  const train1 = addTrain('Train 1', 2, 0);
  const train2 = addTrain('Train 2', 1, 0);
  const trainStep = fleetVehicleSpeed(train1) / TICKS_PER_SECOND;
  train1.progress = 1 - trainStep / 2;
  // Arrives at the crossing approach 3 ticks after train1 (tick 4).
  train2.progress = 1 - trainStep + 0.2;
  expect(truck1.progress).toBeLessThan(1);
  expect(train2.progress).toBeGreaterThan(0);

  const stops: StopInfo[] = [
    { id: TRUCK_STOP_ID, tile: { ...TRUCK_ENTRY }, entryTile: { ...TRUCK_ENTRY } },
    { id: RAIL_STOP_ID, tile: { ...RAIL_ENTRY }, entryTile: { ...RAIL_ENTRY } },
  ];
  const world: StateMachineWorld = {
    mapSize: SIZE,
    roads: state.roads,
    stops,
    version: 0,
    data: { state },
  };
  const options: StateMachineOptions = {
    handlers: DEFAULT_MOVEMENT_HANDLERS,
    ticksPerSecond: TICKS_PER_SECOND,
  };
  return { state, world, fleet, options, truck1, truck2, train1, train2 };
}

describe('RD-031 live rail crossing wiring', () => {
  test('one road and one rail vehicle reach the crossing on the same tick and only one enters', () => {
    const { state, world, fleet, options, truck1, truck2, train1, train2 } = makeFixture();
    const machines = createMachineStore();
    const order = [truck1, truck2, train1, train2];

    tickFleet(order, fleet, machines, world, options);

    // Truck 1 drives first and takes the crossing; train 1 reaches it on the same tick and waits.
    expect(truck1.tile).toEqual({ ...CROSSING });
    expect(truck1.status).toBe('driving');
    expect(truck1.progress).toBeGreaterThan(0);
    expect(train1.tile).toEqual({ x: 4, y: 3 });
    expect(train1.pathIndex).toBe(2);
    expect(train1.progress).toBe(0);
    expect(train1.status).toBe('driving');
    expect(train1.alert).toBe('Waiting at the crossing at (4,4).');

    const status = crossingStatus(state, CROSSING.x, CROSSING.y);
    expect(status).not.toBeNull();
    expect(status?.holder).toBe('road');
    expect(status?.holderVehicle).toBe(String(truck1.id));
    expect(status?.waiting.some((w) => w.kind === 'rail' && w.vehicleId === String(train1.id))).toBe(true);
  });

  test('crossing alternation holds across two rounds and no lock stays held', () => {
    const { state, world, fleet, options, truck1, truck2, train1, train2 } = makeFixture();
    const machines = createMachineStore();
    const vehicles = [truck1, truck2, train1, train2];
    const kinds = new Map<number, 'road' | 'rail'>([
      [truck1.id, 'road'],
      [truck2.id, 'road'],
      [train1.id, 'rail'],
      [train2.id, 'rail'],
    ]);

    const entries: { id: number; kind: 'road' | 'rail' }[] = [];
    const entered = new Set<number>();
    let sawAlternatingGrant = false;

    for (let tick = 0; tick < 80; tick++) {
      const before = crossingStatus(state, CROSSING.x, CROSSING.y);
      tickFleet(vehicles, fleet, machines, world, options);
      const after = crossingStatus(state, CROSSING.x, CROSSING.y);
      expect(after).not.toBeNull();
      if (!after) return;

      const onCrossing = vehicles.filter((v) => v.tile.x === CROSSING.x && v.tile.y === CROSSING.y);
      // Never more than one vehicle on the crossing, and it must hold the lock.
      expect(onCrossing.length).toBeLessThanOrEqual(1);
      if (onCrossing.length === 1) {
        expect(after.holderVehicle).toBe(String(onCrossing[0].id));
        expect(after.holder).toBe(kinds.get(onCrossing[0].id) ?? null);
      }

      // Round 2: train 2 (rail) waits ahead of truck 2 (road) while train 1 holds the lock.
      // When train 1 leaves, rail went last, so the road waiter (truck 2) is granted first.
      if (
        before?.holderVehicle === String(train1.id) &&
        before.waiting[0]?.vehicleId === String(train2.id) &&
        before.waiting.some((w) => w.kind === 'road' && w.vehicleId === String(truck2.id)) &&
        after.holderVehicle === String(truck2.id)
      ) {
        sawAlternatingGrant = true;
      }

      for (const vehicle of vehicles) {
        if (onCrossing.includes(vehicle) && !entered.has(vehicle.id)) {
          entered.add(vehicle.id);
          entries.push({ id: vehicle.id, kind: kinds.get(vehicle.id) ?? 'road' });
        }
      }
      if (entries.length === vehicles.length) break;
    }

    expect(entries).toEqual([
      { id: truck1.id, kind: 'road' },
      { id: train1.id, kind: 'rail' },
      { id: truck2.id, kind: 'road' },
      { id: train2.id, kind: 'rail' },
    ]);
    expect(sawAlternatingGrant).toBe(true);

    // Let every vehicle leave the crossing and reach its stop: the lock must end free.
    for (let tick = 0; tick < 80; tick++) {
      tickFleet(vehicles, fleet, machines, world, options);
      const status = crossingStatus(state, CROSSING.x, CROSSING.y);
      if (status && status.holder === null && status.waiting.length === 0) break;
    }
    const finalStatus = crossingStatus(state, CROSSING.x, CROSSING.y);
    expect(finalStatus?.holder).toBeNull();
    expect(finalStatus?.holderVehicle).toBeNull();
    expect(finalStatus?.waiting).toEqual([]);
    expect(finalStatus?.last).toBe('rail');
    for (const vehicle of vehicles) {
      expect(vehicle.tile.x === CROSSING.x && vehicle.tile.y === CROSSING.y).toBe(false);
    }
  });
});
