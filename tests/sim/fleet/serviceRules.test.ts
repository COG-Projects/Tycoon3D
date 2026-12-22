import { describe, expect, test } from 'bun:test';
import { AIRPORT_KIND_DEFS, buildAirport } from '../../../src/sim/air/airports';
import {
  BREAKDOWN_ALERT,
  SERVICE_THRESHOLD,
  applyServiceReset,
  findNearestServiceDepot,
  getServiceReset,
  getServiceThresholdStatus,
  isPastServiceThreshold,
} from '../../../src/sim/fleet/service';
import { addVehicle, createFleetState } from '../../../src/sim/fleet/state';
import type { TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { buildRailDepot } from '../../../src/sim/rail/depots';
import { buildRailLine } from '../../../src/sim/rail/graph';
import type { GameState, TileCoord } from '../../../src/sim/types';
import { DOCK_KIND_DEFS, buildDock } from '../../../src/sim/water/docks';

function makeVehicle(
  transport: TransportKind,
  typeId: string,
  options: {
    conditions?: number[];
    unitTypes?: string[];
    tile?: TileCoord;
    name?: string;
    status?: VehicleState['status'];
    alert?: string | null;
  } = {},
): VehicleState {
  const conditions = options.conditions ?? [1];
  const unitTypes = options.unitTypes ?? conditions.map(() => typeId);
  let nextId = 100;
  return addVehicle(
    createFleetState(),
    {
      name: options.name ?? 'Test Hauler',
      transport,
      typeId,
      units: conditions.map((condition, index) => ({
        typeId: unitTypes[index] ?? typeId,
        condition,
      })),
      tile: options.tile ?? { x: 1, y: 1 },
      status: options.status,
      alert: options.alert ?? null,
    },
    () => nextId++,
  );
}

function landState(size: number): GameState {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(2),
    roads: new Array<boolean>(size * size).fill(false),
    money: 1_000_000,
    buildSpend: 0,
    nextId: 1,
    depots: [],
    stations: [],
    industries: [],
    vehicles: [],
  } as unknown as GameState;
}

function coastState(): GameState {
  const size = 12;
  const heights = new Array<number>(size * size).fill(1);
  for (let y = 3; y <= 9; y++) {
    for (let x = 3; x <= 9; x++) heights[y * size + x] = 0;
  }
  return { ...landState(size), heights } as GameState;
}

describe('FLT-053 live service threshold, depot and reset helpers', () => {
  test('service threshold detects worn units at the boundary and supports a custom threshold', () => {
    expect(SERVICE_THRESHOLD).toBe(0.5);

    const fresh = makeVehicle('truck', 'small_truck');
    expect(getServiceThresholdStatus(fresh)).toEqual({
      vehicleId: fresh.id,
      condition: 1,
      threshold: 0.5,
      due: false,
      dueUnitIds: [],
    });
    expect(isPastServiceThreshold(fresh)).toBe(false);

    const half = makeVehicle('truck', 'small_truck', { conditions: [0.5] });
    expect(getServiceThresholdStatus(half)).toEqual({
      vehicleId: half.id,
      condition: 0.5,
      threshold: 0.5,
      due: true,
      dueUnitIds: [half.units[0].id],
    });
    expect(isPastServiceThreshold(half, { threshold: 0.49 })).toBe(false);
    expect(isPastServiceThreshold(makeVehicle('truck', 'small_truck', { conditions: [0.500001] }))).toBe(false);
    expect(
      isPastServiceThreshold(makeVehicle('truck', 'small_truck', { conditions: [0.25] }), { threshold: 0.25 }),
    ).toBe(true);

    // The weakest unit decides; only units at or below the threshold are listed.
    const train = makeVehicle('train', 'yard_shunter', {
      conditions: [0.9, 0.4, 0.5, 0.95],
      unitTypes: ['yard_shunter', 'open_wagon', 'van_wagon', 'open_wagon'],
    });
    expect(getServiceThresholdStatus(train)).toEqual({
      vehicleId: train.id,
      condition: 0.4,
      threshold: 0.5,
      due: true,
      dueUnitIds: [train.units[1].id, train.units[2].id],
    });

    // Sold vehicles and malformed data are never due; the helper does not change the vehicle.
    const sold = makeVehicle('truck', 'small_truck', { conditions: [0.1], status: 'sold' });
    expect(getServiceThresholdStatus(sold).due).toBe(false);
    expect(getServiceThresholdStatus(sold).dueUnitIds).toEqual([]);
    const broken = { ...fresh, units: [] } as VehicleState;
    expect(getServiceThresholdStatus(broken)).toEqual({
      vehicleId: fresh.id,
      condition: null,
      threshold: 0.5,
      due: false,
      dueUnitIds: [],
    });
    expect(isPastServiceThreshold({ ...fresh, units: undefined as unknown as VehicleState['units'] })).toBe(false);
    const noCondition = {
      ...fresh,
      units: [{ ...fresh.units[0], condition: Number.NaN }],
    } as VehicleState;
    expect(getServiceThresholdStatus(noCondition).condition).toBeNull();

    const before = JSON.stringify(half);
    expect(isPastServiceThreshold(half)).toBe(true);
    expect(JSON.stringify(half)).toBe(before);

    for (const threshold of [Number.NaN, -0.01, 1.01, Number.POSITIVE_INFINITY]) {
      expect(() => isPastServiceThreshold(fresh, { threshold })).toThrow(
        'Service threshold must be between 0 and 1.',
      );
    }
  });

  test('service reset data restores units and clears only a breakdown alert', () => {
    const truck = makeVehicle('truck', 'small_truck', {
      conditions: [0.35],
      alert: BREAKDOWN_ALERT,
    });
    const before = JSON.stringify(truck);
    const reset = getServiceReset(truck);
    expect(reset).toEqual({
      vehicleId: truck.id,
      units: [
        {
          unitId: truck.units[0].id,
          typeId: 'small_truck',
          conditionBefore: 0.35,
          conditionAfter: 1,
        },
      ],
      minConditionBefore: 0.35,
      minConditionAfter: 1,
      alertBefore: BREAKDOWN_ALERT,
      alertAfter: null,
      changed: true,
    });
    // getServiceReset is pure.
    expect(JSON.stringify(truck)).toBe(before);

    const train = makeVehicle('train', 'yard_shunter', {
      conditions: [0.8, 0.2, 1],
      unitTypes: ['yard_shunter', 'open_wagon', 'van_wagon'],
    });
    const trainReset = getServiceReset(train);
    expect(trainReset.units.map((unit) => [unit.unitId, unit.conditionBefore, unit.conditionAfter])).toEqual([
      [train.units[0].id, 0.8, 1],
      [train.units[1].id, 0.2, 1],
      [train.units[2].id, 1, 1],
    ]);
    expect(trainReset.minConditionBefore).toBe(0.2);
    expect(trainReset.minConditionAfter).toBe(1);
    expect(trainReset.changed).toBe(true);

    const otherAlert = makeVehicle('truck', 'small_truck', { conditions: [0.4], alert: 'Waiting for cargo' });
    expect(getServiceReset(otherAlert).alertAfter).toBe('Waiting for cargo');
    expect(getServiceReset(otherAlert).changed).toBe(true);

    const clean = makeVehicle('truck', 'small_truck', { conditions: [1], alert: 'Waiting for cargo' });
    expect(getServiceReset(clean).changed).toBe(false);
    expect(applyServiceReset(clean).changed).toBe(false);
    expect(clean.alert).toBe('Waiting for cargo');

    // applyServiceReset applies the reset data to the vehicle.
    const applied = applyServiceReset(truck);
    expect(applied.changed).toBe(true);
    expect(truck.units[0].condition).toBe(1);
    expect(truck.alert).toBeNull();
    const appliedTrain = applyServiceReset(train);
    expect(appliedTrain.changed).toBe(true);
    expect(train.units.map((unit) => unit.condition)).toEqual([1, 1, 1]);

    expect(getServiceReset({ units: [] } as unknown as VehicleState)).toMatchObject({
      vehicleId: 0,
      units: [],
      minConditionBefore: null,
      minConditionAfter: null,
      changed: false,
    });
  });

  test('nearest road depot picks the closest reachable road depot and ignores other depot kinds', () => {
    const state = landState(12);
    for (let x = 1; x <= 9; x++) state.roads[5 * 12 + x] = true;
    state.depots = [
      { id: 20, tile: { x: 3, y: 4 }, orientation: 2 },
      { id: 21, tile: { x: 7, y: 4 }, orientation: 2 },
      { id: 22, tile: { x: 10, y: 1 }, orientation: 2 },
    ];
    // A closer rail depot must be ignored for a truck.
    state.railDepots = {
      version: 1,
      depots: [
        {
          id: 30,
          name: 'Rail Yard',
          tile: { x: 2, y: 6 },
          tiles: [{ x: 2, y: 6 }],
          trackTiles: [{ x: 2, y: 5 }],
        },
      ],
    };
    const truck = makeVehicle('truck', 'small_truck', {
      tile: { x: 1, y: 5 },
      name: 'Freight Hauler 1',
    });
    const found = findNearestServiceDepot(state, truck);
    expect(found).toEqual({
      ok: true,
      vehicleId: truck.id,
      transport: 'truck',
      depot: {
        id: 20,
        kind: 'road_depot',
        tile: { x: 3, y: 4 },
        orientation: 2,
        tiles: [{ x: 3, y: 4 }],
      },
      entryTile: { x: 3, y: 5 },
      distance: 2,
    });

    // A vehicle already at the depot entry gets distance 0.
    const parked = findNearestServiceDepot(
      state,
      makeVehicle('truck', 'small_truck', { tile: { x: 7, y: 5 }, name: 'Parked Truck' }),
    );
    expect(parked.ok).toBe(true);
    if (parked.ok) {
      expect(parked.depot.id).toBe(21);
      expect(parked.entryTile).toEqual({ x: 7, y: 5 });
      expect(parked.distance).toBe(0);
    }

    // Extra depots passed in options work without legacy state depots.
    const extraState = landState(8);
    for (let x = 1; x <= 4; x++) extraState.roads[3 * 8 + x] = true;
    const withExtra = findNearestServiceDepot(
      extraState,
      makeVehicle('truck', 'small_truck', { tile: { x: 1, y: 3 }, name: 'Extra Depot Truck' }),
      {
        fleetDepots: [
          {
            id: 60,
            kind: 'road_depot',
            tile: { x: 3, y: 2 },
            orientation: 2,
            tiles: [{ x: 3, y: 2 }],
          },
        ],
      },
    );
    expect(withExtra.ok).toBe(true);
    if (withExtra.ok) {
      expect(withExtra.depot.id).toBe(60);
      expect(withExtra.entryTile).toEqual({ x: 3, y: 3 });
      expect(withExtra.distance).toBe(2);
    }

    // Equal-length routes pick the lower depot ID, whatever the list order.
    const tie = landState(12);
    for (let x = 1; x <= 9; x++) tie.roads[5 * 12 + x] = true;
    tie.depots = [
      { id: 42, tile: { x: 5, y: 4 }, orientation: 2 },
      { id: 41, tile: { x: 1, y: 4 }, orientation: 2 },
    ];
    const tieFound = findNearestServiceDepot(
      tie,
      makeVehicle('truck', 'small_truck', { tile: { x: 3, y: 5 }, name: 'Tie Truck' }),
    );
    expect(tieFound.ok).toBe(true);
    if (tieFound.ok) {
      expect(tieFound.depot.id).toBe(41);
      expect(tieFound.distance).toBe(2);
    }
  });

  test('a truck with no reachable road depot gets a clear no-depot result', () => {
    const truck = makeVehicle('truck', 'small_truck', {
      tile: { x: 1, y: 5 },
      name: 'Freight Hauler 1',
    });
    const none = landState(12);
    expect(findNearestServiceDepot(none, truck)).toEqual({
      ok: false,
      vehicleId: truck.id,
      transport: 'truck',
      reason: 'no_depot',
      detail: 'missing',
      error: 'No reachable road_depot for Freight Hauler 1: no road_depot exists.',
    });

    // Depots exist, but the roads to them are cut.
    const cut = landState(12);
    cut.depots = [
      { id: 20, tile: { x: 3, y: 4 }, orientation: 2 },
      { id: 21, tile: { x: 7, y: 4 }, orientation: 2 },
    ];
    cut.roads[5 * 12 + 1] = true;
    for (let x = 2; x <= 9; x++) cut.roads[5 * 12 + x] = false;
    expect(findNearestServiceDepot(cut, truck)).toEqual({
      ok: false,
      vehicleId: truck.id,
      transport: 'truck',
      reason: 'no_depot',
      detail: 'unreachable',
      error: 'No reachable road_depot for Freight Hauler 1.',
    });
  });

  test('nearest rail depot follows the rail graph and ignores disconnected depots', () => {
    const build = (): GameState => {
      const state = landState(12);
      state.money = 1_000_000;
      return state;
    };
    const state = build();
    expect(buildRailLine(state, { x: 1, y: 4 }, { x: 8, y: 4 }).ok).toBe(true);
    expect(buildRailLine(state, { x: 1, y: 10 }, { x: 3, y: 10 }).ok).toBe(true);
    const near = buildRailDepot(state, { tile: { x: 2, y: 5 }, name: 'Near Yard' });
    const far = buildRailDepot(state, { tile: { x: 6, y: 5 }, name: 'Far Yard' });
    const island = buildRailDepot(state, { tile: { x: 1, y: 8 }, name: 'Island Yard' });
    expect(near.ok && far.ok && island.ok).toBe(true);
    if (!near.depot || !far.depot || !island.depot) throw new Error('Rail depots were not built');
    expect(near.depot.trackTiles.length).toBeGreaterThan(0);
    expect(far.depot.trackTiles.length).toBeGreaterThan(0);
    expect(island.depot.trackTiles.length).toBeGreaterThan(0);

    const railVehicle = (tile: TileCoord, name: string): VehicleState =>
      makeVehicle('train', 'yard_shunter', {
        conditions: [1, 1],
        unitTypes: ['yard_shunter', 'open_wagon'],
        tile,
        name,
      });

    // From the west end of the main line the near yard is closest.
    const west = findNearestServiceDepot(state, railVehicle({ x: 1, y: 4 }, 'Grasshopper 1'));
    expect(west.ok).toBe(true);
    if (west.ok) {
      expect(west.transport).toBe('train');
      expect(west.depot.id).toBe(near.depot.id);
      expect(west.depot.kind).toBe('rail_depot');
      expect(west.entryTile).toEqual(near.depot.trackTiles[0]);
      expect(west.distance).toBe(1);
    }

    // From the east end the far yard is closest.
    const east = findNearestServiceDepot(state, railVehicle({ x: 8, y: 4 }, 'Grasshopper 2'));
    expect(east.ok).toBe(true);
    if (east.ok) {
      expect(east.depot.id).toBe(far.depot.id);
      expect(east.entryTile).toEqual(far.depot.trackTiles[0]);
      expect(east.distance).toBe(2);
    }

    // On the disconnected line only the island yard is reachable.
    const disconnected = findNearestServiceDepot(state, railVehicle({ x: 2, y: 10 }, 'Island Train'));
    expect(disconnected.ok).toBe(true);
    if (disconnected.ok) {
      expect(disconnected.depot.id).toBe(island.depot.id);
      expect(disconnected.entryTile).toEqual(island.depot.trackTiles[0]);
      expect(disconnected.distance).toBe(1);
    }

    // A train off the rails gets a clear no-depot result.
    const offRails = findNearestServiceDepot(state, railVehicle({ x: 11, y: 11 }, 'Lost Train'));
    expect(offRails).toEqual({
      ok: false,
      vehicleId: offRails.vehicleId,
      transport: 'train',
      reason: 'no_depot',
      detail: 'unreachable',
      error: 'No reachable rail_depot for Lost Train.',
    });

    // No rail depot exists yet.
    const noDepots = build();
    expect(buildRailLine(noDepots, { x: 1, y: 4 }, { x: 8, y: 4 }).ok).toBe(true);
    const missing = findNearestServiceDepot(noDepots, railVehicle({ x: 1, y: 4 }, 'Grasshopper 3'));
    expect(missing).toMatchObject({
      ok: false,
      transport: 'train',
      reason: 'no_depot',
      detail: 'missing',
      error: 'No reachable rail_depot for Grasshopper 3: no rail_depot exists.',
    });
  });

  test('nearest boatyard follows the water draft and reachable water', () => {
    const state = coastState();
    const west = buildDock(state, 'boatyard', { x: 1, y: 4 }, { name: 'West Yard' });
    const east = buildDock(state, 'boatyard', { x: 10, y: 4 }, { name: 'East Yard' });
    const riverStop = buildDock(state, 'river_dock', { x: 2, y: 7 }, { name: 'River Quay' });
    expect(west.ok && east.ok && riverStop.ok).toBe(true);
    if (!west.dock || !east.dock) throw new Error('Boatyards were not built');
    expect(DOCK_KIND_DEFS.boatyard.role).toBe('depot');

    const barge = (tile: TileCoord, name: string): VehicleState =>
      makeVehicle('boat', 'river_barge', { tile, name });

    const fromWest = findNearestServiceDepot(state, barge({ x: 4, y: 4 }, 'River Barge 1'));
    expect(fromWest.ok).toBe(true);
    if (fromWest.ok) {
      expect(fromWest.transport).toBe('boat');
      expect(fromWest.depot.id).toBe(west.dock.id);
      expect(fromWest.depot.kind).toBe('boatyard');
      expect(fromWest.entryTile).toEqual(west.dock.entry);
      expect(fromWest.distance).toBe(1);
    }

    const fromEast = findNearestServiceDepot(state, barge({ x: 8, y: 4 }, 'River Barge 2'));
    expect(fromEast.ok).toBe(true);
    if (fromEast.ok) {
      expect(fromEast.depot.id).toBe(east.dock.id);
      expect(fromEast.entryTile).toEqual(east.dock.entry);
      expect(fromEast.distance).toBe(1);
    }

    // A deep-draft ship starts on shallow water and cannot reach any boatyard.
    const deep = makeVehicle('boat', 'boxship', { tile: { x: 5, y: 3 }, name: 'Boxship 1' });
    expect(findNearestServiceDepot(state, deep)).toEqual({
      ok: false,
      vehicleId: deep.id,
      transport: 'boat',
      reason: 'no_depot',
      detail: 'unreachable',
      error: 'No reachable boatyard for Boxship 1.',
    });

    const dry = coastState();
    expect(findNearestServiceDepot(dry, barge({ x: 4, y: 4 }, 'Dry Barge'))).toMatchObject({
      ok: false,
      transport: 'boat',
      reason: 'no_depot',
      detail: 'missing',
      error: 'No reachable boatyard for Dry Barge: no boatyard exists.',
    });
  });

  test('nearest hangar respects aircraft range and ignores non-hangar airports', () => {
    const state = landState(50);
    const near = buildAirport(state, 'hangar', { x: 20, y: 1 }, { name: 'Near Hangar' });
    const far = buildAirport(state, 'hangar', { x: 45, y: 45 }, { name: 'Far Hangar' });
    const strip = buildAirport(state, 'airstrip', { x: 3, y: 1 }, { name: 'Near Strip' });
    expect(near.ok && far.ok && strip.ok).toBe(true);
    if (!near.airport || !far.airport) throw new Error('Hangars were not built');
    expect(AIRPORT_KIND_DEFS.hangar.role).toBe('hangar');

    const plane = makeVehicle('plane', 'sky_hopper', { tile: { x: 1, y: 1 }, name: 'Sky Hopper 1' });
    const found = findNearestServiceDepot(state, plane);
    expect(found.ok).toBe(true);
    if (found.ok) {
      expect(found.transport).toBe('plane');
      expect(found.depot.id).toBe(near.airport.id);
      expect(found.depot.kind).toBe('hangar');
      expect(found.entryTile).toEqual({ x: 20, y: 0 });
      expect(found.distance).toBeCloseTo(Math.sqrt(19 * 19 + 1), 10);
    }

    // The short-range plane cannot reach the far hangar.
    const onlyFar = landState(50);
    const farOnly = buildAirport(onlyFar, 'hangar', { x: 45, y: 45 }, { name: 'Far Hangar' });
    expect(farOnly.ok).toBe(true);
    expect(findNearestServiceDepot(onlyFar, plane)).toEqual({
      ok: false,
      vehicleId: plane.id,
      transport: 'plane',
      reason: 'no_depot',
      detail: 'unreachable',
      error: 'No reachable hangar for Sky Hopper 1.',
    });

    // A plane parked on the hangar tile is already at the depot.
    const parked = findNearestServiceDepot(
      state,
      makeVehicle('plane', 'sky_hopper', { tile: { x: 20, y: 1 }, name: 'Parked Plane' }),
    );
    expect(parked.ok).toBe(true);
    if (parked.ok) {
      expect(parked.depot.id).toBe(near.airport.id);
      expect(parked.distance).toBe(0);
    }
  });

  test('invalid vehicle or state data returns a no-depot result without throwing', () => {
    const truck = makeVehicle('truck', 'small_truck', { tile: { x: 1, y: 1 }, name: 'Broken Truck' });

    const badTile = { ...truck, tile: { x: Number.NaN, y: 1 } } as VehicleState;
    expect(findNearestServiceDepot(landState(8), badTile)).toEqual({
      ok: false,
      vehicleId: truck.id,
      transport: 'truck',
      reason: 'no_depot',
      detail: 'invalid',
      error: 'No reachable road_depot for Broken Truck: vehicle has no usable tile.',
    });

    const badTransport = { ...truck, transport: 'spaceship' } as unknown as VehicleState;
    expect(findNearestServiceDepot(landState(8), badTransport)).toEqual({
      ok: false,
      vehicleId: truck.id,
      transport: null,
      reason: 'no_depot',
      detail: 'invalid',
      error: 'No reachable depot for Broken Truck: unknown transport kind.',
    });

    expect(findNearestServiceDepot(null as unknown as GameState, truck)).toEqual({
      ok: false,
      vehicleId: truck.id,
      transport: 'truck',
      reason: 'no_depot',
      detail: 'invalid',
      error: 'No reachable road_depot for Broken Truck: game state is not available.',
    });

    const badRoads = landState(8);
    badRoads.depots = [{ id: 1, tile: { x: 2, y: 2 }, orientation: 2 }];
    badRoads.roads = [] as unknown as boolean[];
    expect(findNearestServiceDepot(badRoads, truck)).toMatchObject({
      ok: false,
      transport: 'truck',
      reason: 'no_depot',
      detail: 'unreachable',
    });
  });
});
