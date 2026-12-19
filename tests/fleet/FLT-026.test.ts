import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addVehicle } from '../../src/sim/fleet/state';
import type { TransportKind, VehicleState } from '../../src/sim/fleet/types';
import { buildRailLine } from '../../src/sim/rail/graph';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { StationState, TileCoord } from '../../src/sim/types';
import { FleetWiringController } from '../../src/ui/panels/fleetWiring';

const SEED = 31337;
const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeRect(sim: Simulation, width: number, height: number): TileCoord {
  const size = sim.size;
  for (let y = 2; y <= size - height - 2; y++) {
    for (let x = 2; x <= size - width - 2; x++) {
      let ok = true;
      for (let dy = 0; dy < height && ok; dy++) {
        for (let dx = 0; dx < width; dx++) {
          if (!isFreeLand(sim, x + dx, y + dy)) {
            ok = false;
            break;
          }
        }
      }
      if (ok) return { x, y };
    }
  }
  throw new Error(`No free ${width}x${height} rectangle found`);
}

function flattenRect(sim: Simulation, origin: TileCoord, width: number, height: number, value = 2): void {
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      sim.state.heights[sim.index(origin.x + dx, origin.y + dy)] = value;
    }
  }
}

function makeStation(sim: Simulation, tile: TileCoord): StationState {
  const built = sim.buildStation(tile.x, tile.y, 0);
  expect(built.ok).toBe(true);
  const station = sim.stationAt(tile.x, tile.y);
  expect(station).not.toBeNull();
  if (!station) throw new Error('Station was not built.');
  return station;
}

function addRoute(
  sim: Simulation,
  name: string,
  transport: TransportKind,
  stop: { id: number; tile: TileCoord },
): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = [
    {
      id: sim.state.nextId++,
      stopId: stop.id,
      tile: { x: stop.tile.x, y: stop.tile.y },
      load: 'noLoad',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    },
  ];
  const route: Route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function addFleetVehicle(
  sim: Simulation,
  input: {
    name: string;
    transport: TransportKind;
    typeId: string;
    tile: TileCoord;
    routeId: number;
    units?: Array<{ typeId: string }>;
  },
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: input.name,
      transport: input.transport,
      typeId: input.typeId,
      tile: { x: input.tile.x, y: input.tile.y },
      routeId: input.routeId,
      currentOrder: 0,
      status: 'idle',
      units: input.units,
    },
    () => sim.state.nextId++,
  );
}

function makeWiring(sim: Simulation): { wiring: FleetWiringController; notes: string[] } {
  const notes: string[] = [];
  const wiring = new FleetWiringController({
    sim,
    notify: (text, kind) => notes.push(`${kind ?? 'info'}:${text}`),
  });
  return { wiring, notes };
}

function lastTile(vehicle: VehicleState): TileCoord {
  const path = vehicle.path;
  return path[path.length - 1] as TileCoord;
}

describe('FLT-026 fleet recovery movement handlers', () => {
  test('fleet recovery uses DEFAULT_MOVEMENT_HANDLERS and live stop data, not a truck-only handler', () => {
    const source = read('../../src/ui/panels/fleetWiring.ts');
    expect(source).toContain('DEFAULT_MOVEMENT_HANDLERS');
    expect(source).not.toContain('createTruckMovementHandler');
    expect(source).toContain('handlers: DEFAULT_MOVEMENT_HANDLERS');
    expect(source).toContain('stops: collectLiveStops(this.sim.state).infos');
    expect(source).not.toContain('function recoveryStops');
    expect(source).toContain('data: { state: this.sim.state }');
  });

  test('recovery replans a truck over the road network', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const base = findFreeRect(sim, 4, 3);
    flattenRect(sim, base, 4, 3, 2);
    const startTile = { x: base.x, y: base.y + 1 };
    const entryTile = { x: base.x + 2, y: base.y + 1 };
    const stationTile = { x: base.x + 2, y: base.y + 2 };
    const station = makeStation(sim, stationTile);
    for (const tile of [startTile, { x: base.x + 1, y: base.y + 1 }, entryTile]) {
      expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    }
    const route = addRoute(sim, 'Truck recovery', 'truck', station);
    const truck = addFleetVehicle(sim, {
      name: 'Recovery Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: startTile,
      routeId: route.id,
    });
    const { wiring, notes } = makeWiring(sim);

    const result = wiring.recoverVehicle(truck.id, 'replan');

    expect(result.ok).toBe(true);
    expect(truck.alert ?? '').not.toContain('No movement handler for truck.');
    expect(truck.status).toBe('driving');
    expect(truck.path.length).toBeGreaterThan(1);
    expect(lastTile(truck)).toEqual(entryTile);
    expect(notes.some((note) => note.startsWith('info:Replanned'))).toBe(true);
  });

  test('recovery replans a train over the rail network', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const base = findFreeRect(sim, 4, 3);
    flattenRect(sim, base, 4, 3, 2);
    const startTile = { x: base.x + 1, y: base.y + 1 };
    const entryTile = { x: base.x + 2, y: base.y + 1 };
    const stationTile = { x: base.x + 2, y: base.y + 2 };
    expect(buildRailLine(sim.state, startTile, entryTile).ok).toBe(true);
    const station = makeStation(sim, stationTile);
    const route = addRoute(sim, 'Train recovery', 'train', station);
    const train = addFleetVehicle(sim, {
      name: 'Recovery Train',
      transport: 'train',
      typeId: 'yard_shunter',
      tile: startTile,
      routeId: route.id,
      units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
    });
    const { wiring, notes } = makeWiring(sim);

    const result = wiring.recoverVehicle(train.id, 'replan');

    expect(result.ok).toBe(true);
    expect(train.alert ?? '').not.toContain('No movement handler for train.');
    expect(train.status).toBe('driving');
    expect(train.path.length).toBeGreaterThan(1);
    expect(lastTile(train)).toEqual(entryTile);
    expect(notes.some((note) => note.startsWith('info:Replanned'))).toBe(true);
  });

  test('recovery replans a boat over the water network', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const size = sim.size;
    const heights = sim.state.heights;
    let stationTile: TileCoord | null = null;
    let startTile: TileCoord | null = null;
    for (let y = 1; y < size && !stationTile; y++) {
      for (let x = 1; x < size; x++) {
        if (heights[y * size + x] <= 0) continue;
        if (heights[(y - 1) * size + x] !== 0) continue;
        if (heights[(y - 1) * size + x - 1] !== 0) continue;
        if (!isFreeLand(sim, x, y)) continue;
        stationTile = { x, y };
        startTile = { x: x - 1, y: y - 1 };
        break;
      }
    }
    expect(stationTile).not.toBeNull();
    expect(startTile).not.toBeNull();
    if (!stationTile || !startTile) return;
    const entryTile = { x: stationTile.x, y: stationTile.y - 1 };
    const station = makeStation(sim, stationTile);
    const route = addRoute(sim, 'Boat recovery', 'boat', station);
    const boat = addFleetVehicle(sim, {
      name: 'Recovery Boat',
      transport: 'boat',
      typeId: 'river_barge',
      tile: startTile,
      routeId: route.id,
    });
    const { wiring, notes } = makeWiring(sim);

    const result = wiring.recoverVehicle(boat.id, 'replan');

    expect(result.ok).toBe(true);
    expect(boat.alert ?? '').not.toContain('No movement handler for boat.');
    expect(boat.status).toBe('driving');
    expect(boat.path.length).toBeGreaterThan(1);
    expect(lastTile(boat)).toEqual(entryTile);
    expect(notes.some((note) => note.startsWith('info:Replanned'))).toBe(true);
  });

  test('recovery replans a plane on a direct line to the stop', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const base = findFreeRect(sim, 4, 3);
    const startTile = { x: base.x, y: base.y };
    const entryTile = { x: base.x + 2, y: base.y + 1 };
    const stationTile = { x: base.x + 2, y: base.y + 2 };
    const station = makeStation(sim, stationTile);
    const route = addRoute(sim, 'Plane recovery', 'plane', station);
    const plane = addFleetVehicle(sim, {
      name: 'Recovery Plane',
      transport: 'plane',
      typeId: 'sky_hopper',
      tile: startTile,
      routeId: route.id,
    });
    const { wiring, notes } = makeWiring(sim);

    const result = wiring.recoverVehicle(plane.id, 'replan');

    expect(result.ok).toBe(true);
    expect(plane.alert ?? '').not.toContain('No movement handler for plane.');
    expect(plane.status).toBe('driving');
    expect(plane.path.length).toBeGreaterThan(1);
    expect(lastTile(plane)).toEqual(entryTile);
    expect(notes.some((note) => note.startsWith('info:Replanned'))).toBe(true);
  });
});
