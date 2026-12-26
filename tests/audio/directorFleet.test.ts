import { describe, expect, test } from 'bun:test';
import type { AudioEngine } from '../../src/audio/audioEngine';
import { Director } from '../../src/audio/director';
import type { MusicEngine, MusicState } from '../../src/audio/music';
import type { SoundName, SoundPlayOptions } from '../../src/audio/synth';
import { getTruckType, TRUCK_TYPES } from '../../src/data/truckTypes';
import { unitTypeCapacity } from '../../src/sim/fleet/liveMovement';
import { addVehicle, getLiveTruckView } from '../../src/sim/fleet/state';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { VehicleState } from '../../src/sim/fleet/types';

// AUD-038 Director fleet tracking tests.
// The Director must follow every vehicle in state.vehicles, not only the legacy
// truck: cargo pickup and delivery cues, full-load chimes, music state, route
// and order changes and per-vehicle movement and alert cues. A truck and a train
// cover both the road cue path and the summed-unit capacity path.

interface Harness {
  sim: Simulation;
  director: Director;
  plays: Array<{ name: SoundName; opts?: SoundPlayOptions }>;
  musicStates: MusicState[];
  stingers: string[];
  names: () => SoundName[];
  count: (name: SoundName) => number;
}

function makeHarness(sim: Simulation = Simulation.newGame(1)): Harness {
  const plays: Array<{ name: SoundName; opts?: SoundPlayOptions }> = [];
  const musicStates: MusicState[] = [];
  const stingers: string[] = [];
  const engine = {
    play: (name: SoundName, opts?: SoundPlayOptions) => {
      plays.push({ name, opts });
    },
    setEngine: () => {},
    isMuted: () => false,
    isHidden: () => false,
  };
  const music = {
    setState: (state: MusicState) => {
      musicStates.push(state);
    },
    setPaused: () => {},
    playStinger: (kind: string) => {
      stingers.push(kind);
    },
  };
  const director = new Director(
    sim,
    engine as unknown as AudioEngine,
    music as unknown as MusicEngine,
  );
  const names = (): SoundName[] => plays.map((play) => play.name);
  return {
    sim,
    director,
    plays,
    musicStates,
    stingers,
    names,
    count: (name: SoundName) => names().filter((entry) => entry === name).length,
  };
}

function addFleetTruck(sim: Simulation, name = 'Fleet Truck'): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name,
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: 4, y: 4 },
    },
    () => sim.state.nextId++,
  );
}

function addFleetTrain(sim: Simulation): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: 'Fleet Train',
      transport: 'train',
      typeId: 'yard_shunter',
      tile: { x: 6, y: 6 },
      units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
    },
    () => sim.state.nextId++,
  );
}

function addRoute(sim: Simulation, transport: 'truck' | 'train'): Route {
  const order = (id: number): RouteOrder => ({
    id,
    stopId: sim.state.nextId++ as RouteOrder['stopId'],
    tile: { x: 2, y: 2 },
    load: 'load',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  });
  const route: Route = {
    id: sim.state.nextId++,
    name: `${transport} route`,
    transport,
    orders: [order(sim.state.nextId++), order(sim.state.nextId++)],
    groupId: null,
  };
  sim.state.routes.push(route);
  return route;
}

describe('AUD-038 Director fleet tracking', () => {
  test('fleet truck and train play pickup, full-load, delivery and per-vehicle cues', () => {
    const sim = Simulation.newGame(1);
    const h = makeHarness(sim);
    const truck = addFleetTruck(sim);
    const train = addFleetTrain(sim);
    const wagon = train.units[1]!;
    const truckCapacity = 10;
    const trainCapacity = unitTypeCapacity('open_wagon');
    expect(trainCapacity).toBeGreaterThan(0);

    // First frame captures the initial empty vehicles without any cues.
    h.director.update(false);
    expect(h.names()).toEqual([]);

    // Both vehicles pick up grain in the same frame: each gets its own cue key.
    truck.units[0]!.cargo = { typeId: 'grain', amount: 4 };
    wagon.cargo = { typeId: 'grain', amount: trainCapacity };
    h.director.update(false);
    const pickups = h.plays.filter((play) => play.name === 'cargoLoad');
    expect(pickups).toHaveLength(2);
    expect(pickups.map((play) => play.opts?.count).sort()).toEqual(
      [4, Math.min(12, trainCapacity)].sort(),
    );
    // The full train load adds its class accent layer; the partial truck does not.
    expect(h.names().filter((name) => name === 'orderLoad')).toHaveLength(1);

    // Full truck load: a fresh cargo type plays its accent, and the full-load
    // chime follows when the full-load wait finishes.
    truck.dwellReason = 'fullLoad';
    truck.units[0]!.cargo = { typeId: 'logs', amount: truckCapacity };
    h.director.update(false);
    expect(h.names().filter((name) => name === 'orderLoad')).toHaveLength(2);
    truck.dwellReason = null;
    h.plays.length = 0;
    h.director.update(false);
    expect(h.count('fullLoaded')).toBe(1);

    // Deliveries: each vehicle's trip increment plays a delivery coin cue.
    h.plays.length = 0;
    truck.units[0]!.cargo = null;
    truck.trips = 1;
    wagon.cargo = null;
    train.trips = 1;
    h.director.update(false);
    expect(h.count('coin')).toBe(2);
    // A second frame with the same state stays silent.
    h.plays.length = 0;
    h.director.update(false);
    expect(h.names()).toEqual([]);

    // Truck movement and alert cues follow the fleet truck only; the train uses
    // the transport voice path (AUD-027) and never plays truckStart.
    h.plays.length = 0;
    truck.status = 'driving';
    train.status = 'driving';
    h.director.update(false);
    expect(h.names().filter((name) => name === 'truckStart')).toHaveLength(1);
    h.plays.length = 0;
    truck.status = 'dwelling';
    train.status = 'dwelling';
    h.director.update(false);
    expect(h.names().filter((name) => name === 'truckArrive')).toHaveLength(1);
    h.plays.length = 0;
    truck.status = 'waitingForRoute';
    truck.alert = 'No route to stop.';
    h.director.update(false);
    expect(h.count('alert')).toBe(1);
    h.director.update(false);
    expect(h.count('alert')).toBe(1);
  });

  test('fleet route and order changes play planning cues and keep legacy truck compatible', () => {
    const sim = Simulation.newGame(1);
    const h = makeHarness(sim);
    const truck = addFleetTruck(sim);
    h.director.update(false);
    h.plays.length = 0;

    // Route assigned: orderMove once.
    const route = addRoute(sim, 'truck');
    truck.routeId = route.id;
    h.director.update(false);
    expect(h.count('orderMove')).toBe(1);

    // Order added on the route: orderAdd once; load change: orderLoad once.
    const extra: RouteOrder = {
      id: sim.state.nextId++,
      stopId: sim.state.nextId++ as RouteOrder['stopId'],
      tile: { x: 8, y: 8 },
      load: 'load',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    };
    route.orders.push(extra);
    h.director.update(false);
    expect(h.count('orderAdd')).toBe(1);
    extra.load = 'full';
    h.director.update(false);
    expect(h.count('orderLoad')).toBe(1);
    h.director.update(false);
    expect(h.count('orderLoad')).toBe(1);

    // Route cleared: ordersClear once and no duplicate on the next frame.
    truck.routeId = null;
    h.director.update(false);
    expect(h.count('ordersClear')).toBe(1);
    h.director.update(false);
    expect(h.count('ordersClear')).toBe(1);
  });

  test('music state follows fleet activity and the legacy truck mirror stays silent', async () => {
    // No vehicles: calm.
    const empty = Simulation.newGame(2);
    expect(makeHarness(empty).musicStates).toEqual(['calm']);

    // Fleet idle: work; fleet truck driving: drive; fleet alert: alert.
    const idleSim = Simulation.newGame(2);
    const idleTruck = addFleetTruck(idleSim);
    expect(makeHarness(idleSim).musicStates).toEqual(['work']);

    const driveSim = Simulation.newGame(2);
    const driveTruck = addFleetTruck(driveSim);
    driveTruck.status = 'driving';
    expect(makeHarness(driveSim).musicStates).toEqual(['drive']);

    const alertSim = Simulation.newGame(2);
    const alertTruck = addFleetTruck(alertSim);
    alertTruck.status = 'waitingForRoute';
    expect(makeHarness(alertSim).musicStates).toEqual(['alert']);

    // Live transition with the hold: a fleet vehicle and then driving change the
    // music once the 500 ms hold passes, so a quick stop does not flicker it.
    const liveSim = Simulation.newGame(3);
    const liveDirector = makeHarness(liveSim);
    const liveTruck = addFleetTruck(liveSim, 'Live Fleet Truck');
    liveDirector.director.update(false);
    expect(liveDirector.musicStates).toEqual(['calm']);
    await Bun.sleep(520);
    liveDirector.director.update(false);
    expect(liveDirector.musicStates).toEqual(['calm', 'work']);
    liveTruck.status = 'driving';
    liveDirector.director.update(false);
    await Bun.sleep(520);
    liveDirector.director.update(false);
    expect(liveDirector.musicStates).toEqual(['calm', 'work', 'drive']);

    // Legacy truck with its fleet mirror: one cargo cue, not two, and calm after sale.
    const legacySim = Simulation.newGame(4);
    legacySim.state.money = 500_000;
    let built = false;
    for (let y = 1; y < legacySim.size && !built; y++) {
      for (let x = 1; x < legacySim.size && !built; x++) {
        const i = legacySim.index(x, y);
        if (legacySim.state.heights[i] <= 0 || legacySim.state.roads[i]) continue;
        if (legacySim.industryAt(x, y) || legacySim.townBuildingAt(x, y)) continue;
        if (legacySim.buildRoad(x, y).ok && legacySim.buyTruck(x, y).ok) built = true;
      }
    }
    expect(built).toBe(true);
    const legacy = legacySim.state.truck;
    if (!legacy) throw new Error('Legacy truck missing');
    const legacyDirector = makeHarness(legacySim);
    expect(legacyDirector.musicStates).toEqual(['work']);
    legacyDirector.director.update(false);
    legacyDirector.plays.length = 0;
    legacy.cargo = { typeId: 'grain', amount: 3 };
    legacyDirector.director.update(false);
    expect(legacyDirector.count('cargoLoad')).toBe(1);
    legacyDirector.plays.length = 0;
    legacy.trips = 1;
    legacy.cargo = null;
    legacyDirector.director.update(false);
    expect(legacyDirector.count('coin')).toBe(1);
    expect(legacyDirector.stingers).toEqual(['first']);

    // Removing the legacy truck returns to calm even though its mirror remains in state.vehicles.
    legacyDirector.plays.length = 0;
    legacySim.state.truck = null;
    legacyDirector.director.update(false);
    // One sell coin cue for the removed legacy truck; the mirror adds no cargo cue.
    expect(legacyDirector.names()).toEqual(['coin']);
    await Bun.sleep(520);
    legacyDirector.director.update(false);
    const finalStates = legacyDirector.musicStates;
    expect(finalStates[finalStates.length - 1]).toBe('calm');

    // Direct player checks: per-vehicle keys allow same cargo, same kind, same frame.
    const both = makeHarness(Simulation.newGame(5));
    const a = addFleetTruck(both.sim, 'Truck A');
    const b = addFleetTrain(both.sim);
    both.director.update(false);
    both.plays.length = 0;
    a.units[0]!.cargo = { typeId: 'grain', amount: 2 };
    b.units[1]!.cargo = { typeId: 'grain', amount: 2 };
    both.director.update(false);
    expect(both.count('cargoLoad')).toBe(2);
  });
});

function buyLiveTruck(sim: Simulation): void {
  sim.state.money = 500_000;
  let built = false;
  for (let y = 1; y < sim.size && !built; y++) {
    for (let x = 1; x < sim.size && !built; x++) {
      const i = sim.index(x, y);
      if (sim.state.heights[i] <= 0 || sim.state.roads[i]) continue;
      if (sim.industryAt(x, y) || sim.townBuildingAt(x, y)) continue;
      if (sim.buildRoad(x, y).ok && sim.buyTruck(x, y).ok) built = true;
    }
  }
  expect(built).toBe(true);
}

describe('FLT-063 live truck view in the audio director callers', () => {
  test('live truck engine loop speed, driving state, load and transport snapshot follow the live truck view', () => {
    const sim = Simulation.newGame(11);
    buyLiveTruck(sim);
    const liveTruck = getLiveTruckView(sim.state);
    if (!liveTruck) throw new Error('Live truck missing');

    const engineCalls: Array<[boolean, boolean, number, number]> = [];
    const plays: SoundName[] = [];
    const engine = {
      play: (name: SoundName) => {
        plays.push(name);
      },
      setEngine: (active: boolean, loaded: boolean, speed = 1, load = 0) => {
        engineCalls.push([active, loaded, speed, load]);
      },
      isMuted: () => false,
      isHidden: () => false,
    };
    const music = { setState: () => {}, setPaused: () => {}, playStinger: () => {} };
    const director = new Director(
      sim,
      engine as unknown as AudioEngine,
      music as unknown as MusicEngine,
    );

    // Parked live truck: engine off, no road loop voice in the transport snapshot list.
    director.update(false);
    expect(engineCalls.at(-1)).toEqual([false, false, 0, 0]);
    expect(director.getTransportVoiceState().loops).toEqual([]);

    // Cargo load feeds the engine load ratio.
    liveTruck.cargo = { typeId: 'grain', amount: 3 };
    director.update(false);
    expect(engineCalls.at(-1)).toEqual([false, true, 0, 0.3]);

    // Driving live truck: speed comes from its type, load from its cargo ratio.
    plays.length = 0;
    liveTruck.status = 'driving';
    director.update(false);
    const maxSpeed = Math.max(...TRUCK_TYPES.map((type) => type.speedTilesPerSec));
    const expectedSpeed = getTruckType(liveTruck.typeId).speedTilesPerSec / maxSpeed;
    expect(expectedSpeed).toBeGreaterThan(0);
    expect(expectedSpeed).toBeLessThanOrEqual(1);
    expect(engineCalls.at(-1)).toEqual([true, true, expectedSpeed, 0.3]);
    expect(plays).toEqual(['truckStart']);
    expect(director.getTransportVoiceState().loops).toEqual([]);

    // Paused: engine stops while the load stays reported.
    director.update(true);
    expect(engineCalls.at(-1)).toEqual([false, true, 0, 0.3]);
  });

  test('a live truck plus a train keeps truck cues and a train loop with no road loop voice', () => {
    const sim = Simulation.newGame(12);
    buyLiveTruck(sim);
    const liveTruck = getLiveTruckView(sim.state);
    if (!liveTruck) throw new Error('Live truck missing');
    const train = addFleetTrain(sim);
    const h = makeHarness(sim);
    h.director.update(false);
    h.plays.length = 0;

    liveTruck.status = 'driving';
    train.status = 'driving';
    h.director.update(false);
    expect(h.count('truckStart')).toBe(1);
    const loops = h.director.getTransportVoiceState().loops;
    expect(loops.some((voice) => voice.profile.family === 'train')).toBe(true);
    expect(loops.some((voice) => voice.profile.family === ('road' as never))).toBe(false);
  });

  test('live truck delivery, payback, alert and route events read the live truck view', () => {
    const sim = Simulation.newGame(13);
    buyLiveTruck(sim);
    const liveTruck = getLiveTruckView(sim.state);
    if (!liveTruck) throw new Error('Live truck missing');
    const h = makeHarness(sim);

    // First delivery and payback resolve the live truck id, trips, capacity and profit.
    liveTruck.trips = 1;
    liveTruck.incomeTotal = 1_000_000;
    liveTruck.runningCostTotal = 0;
    h.plays.length = 0;
    h.director.handleSimEvent({
      type: 'deliveryPaid',
      tick: 1,
      payload: {
        vehicleId: liveTruck.id,
        cargoTypeId: 'grain',
        amount: 4,
        payment: 100,
        orderId: 7,
      },
    });
    expect(h.count('coin')).toBe(1);
    expect(h.stingers).toEqual(['first', 'payback']);
    // The frame diff shares the delivery claim and the stinger flags; no replay.
    h.director.update(false);
    expect(h.count('coin')).toBe(1);
    expect(h.stingers).toEqual(['first', 'payback']);

    // Alert without payload text falls back to the live truck alert and status.
    h.plays.length = 0;
    liveTruck.status = 'waitingForRoute';
    liveTruck.alert = 'No route to stop.';
    h.director.handleSimEvent({
      type: 'alertRaised',
      tick: 2,
      payload: { vehicleId: liveTruck.id },
    });
    expect(h.count('alert')).toBe(1);

    // Route cleared resolves the live truck id from currentTruckId and its orders.
    h.plays.length = 0;
    liveTruck.status = 'idle';
    liveTruck.alert = null;
    h.director.handleSimEvent({
      type: 'routeCleared',
      tick: 3,
      payload: { routeId: 'route-1' },
    });
    expect(h.names()).toEqual(['ordersClear']);
  });
});
