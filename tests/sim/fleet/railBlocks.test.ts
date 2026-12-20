import { describe, expect, test } from 'bun:test';
import { RAIL_LOCO_TYPES } from '../../../src/data/vehicles/railRoster';
import { addVehicle } from '../../../src/sim/fleet/state';
import { DEFAULT_MOVEMENT_HANDLERS } from '../../../src/sim/fleet/stateMachine';
import type { TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { buildRailLine, buildRailTile, getRailGraph } from '../../../src/sim/rail/graph';
import { buildRailSignal } from '../../../src/sim/rail/signals';
import { buildRailStation } from '../../../src/sim/rail/stations';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { GameState, TileCoord } from '../../../src/sim/types';

const SEED = 31337;
const TRACK_Y = 5;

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

function addRoute(sim: Simulation, name: string, transport: TransportKind, inputs: { stopId: number; tile: TileCoord }[]): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = inputs.map((input) => ({
    id: sim.state.nextId++,
    stopId: input.stopId,
    tile: { x: input.tile.x, y: input.tile.y },
    load: 'noLoad',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  }));
  const route: Route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function addTrain(sim: Simulation, name: string, tile: TileCoord, routeId: number): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name,
      transport: 'train',
      typeId: 'yard_shunter',
      tile: { x: tile.x, y: tile.y },
      routeId,
      currentOrder: 0,
      status: 'idle',
      units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
    },
    () => sim.state.nextId++,
  );
}

interface RailSetup {
  sim: Simulation;
  bx: number;
  by: number;
  stationTile: TileCoord;
  entry: TileCoord;
  stationId: number;
  route: Route;
}

// Flat 10x7 block with a straight rail line on row by+5 and a 1-bay station facing it from
// by+4 (orientation 2 = south, so the entry tile is on the track at bx+7, by+5).
function setupRailLine(options: { trackTo?: number; stationOffset?: number; signalAt?: number } = {}): RailSetup {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 500_000;
  const base = findFreeRect(sim, 10, 7);
  flattenRect(sim, base, 10, 7, 2);
  const bx = base.x;
  const by = base.y;
  const trackTo = options.trackTo ?? 6;
  const stationOffset = options.stationOffset ?? 5;
  const trackY = by + TRACK_Y;
  expect(buildRailLine(sim.state, { x: bx + 1, y: trackY }, { x: bx + trackTo, y: trackY }).ok).toBe(true);
  const built = buildRailStation(sim.state, {
    tile: { x: bx + stationOffset, y: by + 4 },
    orientation: 2,
    bays: 1,
    name: 'Block Station',
  });
  expect(built.ok).toBe(true);
  if (!built.station) throw new Error('Rail station was not built');
  if (options.signalAt !== undefined) {
    expect(buildRailSignal(sim.state, bx + options.signalAt, trackY, 'east', false).ok).toBe(true);
  }
  const stationTile = { x: built.station.tile.x, y: built.station.tile.y };
  const entry = { x: built.station.entry.x, y: built.station.entry.y };
  const route = addRoute(sim, 'Rail block line', 'train', [{ stopId: built.station.id, tile: stationTile }]);
  return { sim, bx, by, stationTile, entry, stationId: built.station.id, route };
}

describe('FLT-036 rail blocks and rail path cache in live trains', () => {
  test('two trains on one single-track line: the second waits with an alert and proceeds after release', () => {
    const { sim, bx, entry, route } = setupRailLine();
    const trackY = entry.y;
    const lead = addTrain(sim, 'Lead Train', { x: bx + 2, y: trackY }, route.id);
    const follower = addTrain(sim, 'Follower Train', { x: bx + 1, y: trackY }, route.id);
    const graph = getRailGraph(sim.state);
    expect(graph.blocks.length).toBe(1);
    const blockId = graph.blocks[0]!.id;

    let sawWaitAlert = false;
    let movedBeforeRelease = false;
    let followerArrived = false;
    const followerStart = { x: bx + 1, y: trackY };
    for (let i = 0; i < 400 && !followerArrived; i++) {
      const leadWasDriving = lead.status === 'driving';
      sim.tick();
      const alert = follower.alert ?? '';
      if (alert.toLowerCase().includes('rail block')) {
        sawWaitAlert = true;
        expect(follower.tile).toEqual(followerStart);
      }
      if (leadWasDriving && lead.status !== 'dwelling' && follower.tile.x !== followerStart.x) {
        movedBeforeRelease = true;
      }
      if (
        follower.status === 'dwelling' &&
        follower.tile.x === entry.x &&
        follower.tile.y === entry.y
      ) {
        followerArrived = true;
      }
    }

    expect(sawWaitAlert).toBe(true);
    expect(movedBeforeRelease).toBe(false);
    expect(followerArrived).toBe(true);
    expect(lead.status === 'dwelling' || lead.tile.x === entry.x).toBe(true);
    // The leader released the block on arrival, so no holder is left behind.
    expect(sim.liveFleetRuntime.railBlocks.holder(blockId)).toBeNull();
  });

  test('a signal splits the line: the second train drives up to the block boundary and waits there', () => {
    const setup = setupRailLine({ trackTo: 8, stationOffset: 7, signalAt: 3 });
    const { sim, bx, entry, route } = setup;
    const trackY = entry.y;
    const graph = getRailGraph(sim.state);
    expect(graph.blocks.length).toBe(2);
    // Signal faces east: the west tiles are one block, the signal tile and east are the other.
    expect(graph.blockAt(bx + 2, trackY)).not.toBe(graph.blockAt(bx + 3, trackY));

    // The lead starts inside the second block and has three tiles to drive; the follower
    // reaches the block boundary in the first block after one tile and must wait.
    const lead = addTrain(sim, 'Lead Train', { x: bx + 3, y: trackY }, route.id);
    const follower = addTrain(sim, 'Follower Train', { x: bx + 1, y: trackY }, route.id);

    let sawBoundaryWait = false;
    let enteredHeldBlockEarly = false;
    let followerArrived = false;
    for (let i = 0; i < 500 && !followerArrived; i++) {
      sim.tick();
      const alert = follower.alert ?? '';
      if (alert.toLowerCase().includes('rail block')) {
        sawBoundaryWait = true;
        expect(follower.tile).toEqual({ x: bx + 2, y: trackY });
      }
      if (follower.tile.x >= bx + 3 && lead.status !== 'dwelling') {
        enteredHeldBlockEarly = true;
      }
      if (
        follower.status === 'dwelling' &&
        follower.tile.x === entry.x &&
        follower.tile.y === entry.y
      ) {
        followerArrived = true;
      }
    }

    expect(sawBoundaryWait).toBe(true);
    expect(enteredHeldBlockEarly).toBe(false);
    expect(followerArrived).toBe(true);
    expect(lead.status === 'dwelling' || lead.tile.x === entry.x).toBe(true);
  });

  test('rail paths use a path cache keyed by the rail version', () => {
    const { sim, bx, by, stationTile, entry, stationId, route } = setupRailLine();
    const trackY = entry.y;
    const train = addTrain(sim, 'Cache Train', { x: bx + 1, y: trackY }, route.id);
    const handler = DEFAULT_MOVEMENT_HANDLERS.train;
    expect(handler).toBeDefined();
    if (!handler) return;
    const runtime = sim.liveFleetRuntime;
    const stop = {
      id: stationId,
      kind: 'rail_station' as const,
      tile: { x: stationTile.x, y: stationTile.y },
      entryTile: { x: entry.x, y: entry.y },
      active: true,
    };
    const world = {
      mapSize: sim.size,
      roads: sim.state.roads,
      version: 0,
      data: { state: sim.state, rail: runtime },
    };
    const request = { vehicle: train, order: route.orders[0]!, stop, route, world };

    const first = handler.planLeg(request);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const graph = getRailGraph(sim.state);
    const hill = RAIL_LOCO_TYPES.find((type) => type.id === 'yard_shunter')!.hill;
    const from = { x: bx + 1, y: trackY };
    const to = { x: entry.x, y: entry.y };
    const key = runtime.railPaths.key(graph.graphVersion, from, to, hill, []);
    expect(runtime.railPaths.has(key)).toBe(true);
    expect(runtime.railPaths.size).toBe(1);

    // A second plan with the same rail version and route hits the cached entry.
    const cached = runtime.railPaths.get(key);
    expect(cached).not.toBeNull();
    if (!cached) return;
    const sentinel = Object.freeze([
      Object.freeze({ x: from.x, y: from.y }),
      Object.freeze({ x: bx + 4, y: trackY }),
      Object.freeze({ x: to.x, y: to.y }),
    ]);
    runtime.railPaths.set(key, { ...cached, path: sentinel });
    const second = handler.planLeg(request);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.path).toEqual(sentinel);

    // A rail edit bumps the rail version: old keys are dropped and the next plan caches
    // the fresh path under the new version.
    expect(buildRailTile(sim.state, bx + 1, by + 6).ok).toBe(true);
    const newGraph = getRailGraph(sim.state);
    expect(newGraph.graphVersion).toBe(graph.graphVersion + 1);
    const third = handler.planLeg(request);
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.path).toEqual(first.path);
    expect(runtime.railPaths.has(key)).toBe(false);
    expect(runtime.railPaths.size).toBe(1);
    const newKey = runtime.railPaths.key(newGraph.graphVersion, from, to, hill, []);
    expect(runtime.railPaths.has(newKey)).toBe(true);
  });

  test('a road edit does not replan trains', () => {
    const { sim, bx, by, entry, route } = setupRailLine();
    const trackY = entry.y;
    const train = addTrain(sim, 'Road Edit Train', { x: bx + 1, y: trackY }, route.id);

    for (let i = 0; i < 3; i++) sim.tick();
    const runtime = sim.liveFleetRuntime;
    const machine = runtime.machines.get(train.id);
    expect(machine).toBeDefined();
    if (!machine) return;
    expect(machine.planCount).toBe(1);
    expect(train.status).toBe('driving');
    const plansBefore = machine.planCount;
    const railVersionBefore = sim.state.rail?.graphVersion ?? 0;
    const roadVersionBefore = sim.graphVersion;
    const progressBefore = train.progress ?? 0;
    const tileBefore = { x: train.tile.x, y: train.tile.y };

    expect(sim.buildRoad(bx + 1, by + 1).ok).toBe(true);
    expect(sim.graphVersion).toBeGreaterThan(roadVersionBefore);
    expect(sim.state.rail?.graphVersion ?? 0).toBe(railVersionBefore);

    for (let i = 0; i < 3; i++) sim.tick();
    const after = runtime.machines.get(train.id);
    expect(after).toBeDefined();
    expect(after!.planCount).toBe(plansBefore);
    expect(after!.plannedVersion).toBe(railVersionBefore);
    expect(
      (train.progress ?? 0) !== progressBefore ||
        train.tile.x !== tileBefore.x ||
        train.tile.y !== tileBefore.y,
    ).toBe(true);
  });

  test('loading a saved state resets the rail block controller and path cache', () => {
    const { sim, bx, entry, route } = setupRailLine();
    const trackY = entry.y;
    addTrain(sim, 'Reset Train', { x: bx + 1, y: trackY }, route.id);
    for (let i = 0; i < 3; i++) sim.tick();
    expect(sim.liveFleetRuntime.railPaths.size).toBeGreaterThan(0);

    const loaded = Simulation.newGame(SEED);
    loaded.loadState(JSON.parse(JSON.stringify(sim.state)) as GameState);
    expect(loaded.liveFleetRuntime.railPaths.size).toBe(0);
    expect(loaded.liveFleetRuntime.railHeld.size).toBe(0);
    expect(loaded.liveFleetRuntime.railTrains.size).toBe(0);
    const graph = getRailGraph(loaded.state);
    for (const block of graph.blocks) {
      expect(loaded.liveFleetRuntime.railBlocks.holder(block.id)).toBeNull();
    }
  });
});
