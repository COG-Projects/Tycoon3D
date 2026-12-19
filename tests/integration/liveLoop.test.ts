import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { getIndustryType, type IndustryType } from '../../src/data/industries';
import type { Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import type { ScenarioDef } from '../../src/data/scenarios/framework';
import { createActions } from '../../src/sim/core/actions';
import type { GameEvent } from '../../src/sim/core/events';
import { ledgerTotals, validateLedger } from '../../src/sim/economy/ledger';
import { addVehicle } from '../../src/sim/fleet/state';
import { refreshScenarioState, setupScenario } from '../../src/sim/scenarios/framework';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, IndustryState, TileCoord } from '../../src/sim/types';
import { evaluateUnlock } from '../../src/sim/unlocks/rules';
import { MILESTONE_VEHICLE_REGISTRY } from '../../src/sim/unlocks/milestones';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';

// QA-032 live-loop regression tests.
// These tests drive Simulation.newGame through real ticks and the action seam:
// build roads and stops, buy a truck, open a route, deliver cargo, save and load.
// They check milestone unlocks, ledger income for live fleet deliveries and scenario
// goal progress on the same loop, so a regression in any live wiring shows up here.

const SEED = 1;
const LIVE_TRUCK_COUNT = 1;
const MAX_LOOP_TICKS = 4000;

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  orientation: Orientation;
  industry: IndustryState;
  type: IndustryType;
}

interface RoutePlan {
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
}

interface LiveLoop {
  actions: ReturnType<typeof createActions>;
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
  mirrorRouteId: number;
  legacyTruckId: number;
  liveTruckIds: number[];
  deliveryEvents: Array<{ vehicleId: number; payment: number; amount: number }>;
}

function installFakeStorage(): {
  getItem(key: string): string | null;
  restore(): void;
} {
  const store = new Map<string, string>();
  const storage = {
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    key(index: number): string | null {
      return [...store.keys()][index] ?? null;
    },
    get length(): number {
      return store.size;
    },
  };
  const holder = globalThis as { localStorage?: unknown };
  const previous = holder.localStorage;
  holder.localStorage = storage;
  return {
    getItem: (key: string) => storage.getItem(key),
    restore(): void {
      holder.localStorage = previous;
    },
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function findStopSpots(sim: Simulation): StopSpot[] {
  const spots: StopSpot[] = [];
  const seen = new Set<string>();
  for (const industry of sim.state.industries) {
    const type = getIndustryType(industry.typeId);
    for (const tile of industry.tiles) {
      for (const [dx, dy] of NEIGHBOURS) {
        const x = tile.x + dx;
        const y = tile.y + dy;
        if (!isFreeLand(sim, x, y)) continue;
        if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        let orientation: Orientation | null = null;
        let entry: TileCoord | null = null;
        for (const candidate of [0, 1, 2, 3] as const) {
          const e = sim.entryTile({ x, y }, candidate);
          if (isFreeLand(sim, e.x, e.y)) {
            orientation = candidate;
            entry = e;
            break;
          }
        }
        if (orientation === null || !entry) continue;
        seen.add(key);
        spots.push({ stationTile: { x, y }, entry, orientation, industry, type });
      }
    }
  }
  return spots;
}

function buildFreeGrid(sim: Simulation): Uint8Array {
  const size = sim.size;
  const free = new Uint8Array(size * size);
  for (let i = 0; i < free.length; i++) {
    if (sim.state.heights[i] > 0) free[i] = 1;
  }
  for (const industry of sim.state.industries) {
    for (const tile of industry.tiles) free[tile.y * size + tile.x] = 0;
  }
  for (const town of sim.state.towns) {
    for (const building of town.buildings) free[building.tile.y * size + building.tile.x] = 0;
  }
  return free;
}

function findRoadPath(
  size: number,
  free: Uint8Array,
  from: TileCoord,
  to: TileCoord,
  blocked: Set<number>,
): TileCoord[] | null {
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  if (blocked.has(start) || blocked.has(goal)) return null;
  if (free[start] !== 1 || free[goal] !== 1) return null;
  const prev = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  prev[start] = start;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    if (cur === goal) break;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (free[ni] !== 1 || blocked.has(ni) || prev[ni] !== -1) continue;
      prev[ni] = cur;
      queue[tail++] = ni;
    }
  }
  if (prev[goal] === -1) return null;
  const path: TileCoord[] = [];
  let cur = goal;
  for (;;) {
    path.push({ x: cur % size, y: (cur / size) | 0 });
    if (cur === start) break;
    cur = prev[cur];
  }
  return path.reverse();
}

function buildTruckRoute(sim: Simulation): RoutePlan {
  const spots = findStopSpots(sim);
  const size = sim.size;
  const free = buildFreeGrid(sim);
  const truckCost = getTruckType(SETTINGS.defaultTruckTypeId).purchaseCost;
  const fixedCost = truckCost + COSTS.stationBuild * 2;
  let best: RoutePlan | null = null;

  for (const producer of spots) {
    if (producer.type.kind !== 'producer' || !producer.type.outputCargoId) continue;
    for (const buyer of spots) {
      if (buyer.industry.id === producer.industry.id) continue;
      if (buyer.type.inputCargoId !== producer.type.outputCargoId) continue;
      const blocked = new Set<number>([
        producer.stationTile.y * size + producer.stationTile.x,
        buyer.stationTile.y * size + buyer.stationTile.x,
      ]);
      const road = findRoadPath(size, free, producer.entry, buyer.entry, blocked);
      if (!road) continue;
      if (fixedCost + road.length * COSTS.roadPerTile > sim.state.money) continue;
      if (!best || road.length < best.road.length) best = { producer, buyer, road };
    }
  }
  if (!best) {
    throw new Error(`Could not build a producer-to-buyer truck route for seed ${sim.state.seed}.`);
  }
  return best;
}

function startLiveLoop(sim: Simulation, liveTrucks = LIVE_TRUCK_COUNT): LiveLoop {
  const actions = createActions(sim);
  const deliveryEvents: LiveLoop['deliveryEvents'] = [];
  actions.events.subscribe('deliveryPaid', (event: GameEvent) => {
    const payload = event.payload as { vehicleId: number; payment: number; amount: number };
    deliveryEvents.push({
      vehicleId: payload.vehicleId,
      payment: payload.payment,
      amount: payload.amount,
    });
  });

  const route = buildTruckRoute(sim);
  const producerStop = actions.buildStation(
    route.producer.stationTile.x,
    route.producer.stationTile.y,
    route.producer.orientation,
  );
  expect(producerStop.ok, producerStop.error ?? 'producer stop').toBe(true);
  const buyerStop = actions.buildStation(
    route.buyer.stationTile.x,
    route.buyer.stationTile.y,
    route.buyer.orientation,
  );
  expect(buyerStop.ok, buyerStop.error ?? 'buyer stop').toBe(true);
  for (const tile of route.road) {
    const built = actions.buildRoad(tile.x, tile.y);
    expect(built.ok, `road at (${tile.x},${tile.y}): ${built.error ?? ''}`).toBe(true);
  }
  const bought = actions.buyTruck(route.producer.entry.x, route.producer.entry.y);
  expect(bought.ok, bought.error ?? 'buy truck').toBe(true);
  const firstOrder = actions.addOrderAt(route.producer.stationTile.x, route.producer.stationTile.y);
  expect(firstOrder.ok, firstOrder.error ?? 'producer order').toBe(true);
  const secondOrder = actions.addOrderAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
  expect(secondOrder.ok, secondOrder.error ?? 'buyer order').toBe(true);

  const fleet = sim.fleet;
  const mirrorRoute = fleet.routes[0] ?? null;
  if (!mirrorRoute) throw new Error('The live loop did not create a fleet route.');
  const legacyTruck = sim.state.truck;
  if (!legacyTruck) throw new Error('The live loop did not buy the legacy truck.');

  const startTile = route.road[0] ?? route.producer.entry;
  const liveTruckIds: number[] = [];
  for (let i = 0; i < liveTrucks; i++) {
    const vehicle = addVehicle(
      fleet,
      {
        name: `Fleet Truck ${i + 1}`,
        transport: 'truck',
        typeId: SETTINGS.defaultTruckTypeId,
        routeId: mirrorRoute.id,
        tile: { x: startTile.x, y: startTile.y },
      },
      () => sim.state.nextId++,
    );
    liveTruckIds.push(vehicle.id);
  }

  return {
    actions,
    producer: route.producer,
    buyer: route.buyer,
    road: route.road,
    mirrorRouteId: mirrorRoute.id,
    legacyTruckId: legacyTruck.id,
    liveTruckIds,
    deliveryEvents,
  };
}

function liveDeliveryEntries(state: GameState, liveTruckIds: readonly number[]) {
  const ids = new Set(liveTruckIds);
  return state.ledger.filter(
    (entry) =>
      entry.category === 'delivery' && entry.refId !== null && ids.has(entry.refId),
  );
}

describe('QA-032 live-loop progression and save regression', () => {
  test('newGame runs build, buy, route, deliver, save and load through real ticks', () => {
    const sim = Simulation.newGame(SEED);
    expect(sim.state.day).toBe(0);
    expect(sim.state.tickInDay).toBe(0);
    expect(sim.state.vehicles).toHaveLength(0);

    const loop = startLiveLoop(sim);
    expect(sim.state.stations.length).toBeGreaterThanOrEqual(2);
    expect(sim.state.roads.some((tile) => tile)).toBe(true);
    expect(sim.state.routes.length).toBeGreaterThanOrEqual(1);
    expect(sim.state.vehicles.length).toBe(1 + loop.liveTruckIds.length);

    let legacyDeliveries = 0;
    let liveDeliveries = 0;
    let ticks = 0;
    while (ticks < MAX_LOOP_TICKS) {
      loop.actions.tick();
      ticks += 1;
      legacyDeliveries = loop.deliveryEvents.filter((e) => e.vehicleId === loop.legacyTruckId).length;
      liveDeliveries = liveDeliveryEntries(sim.state, loop.liveTruckIds).length;
      if (legacyDeliveries > 0 && liveDeliveries > 0) break;
    }

    // Real ticks advanced the clock and both the legacy truck and the live fleet delivered.
    expect(ticks).toBeLessThan(MAX_LOOP_TICKS);
    expect(sim.state.day * SETTINGS.ticksPerDay + sim.state.tickInDay).toBe(ticks);
    expect(legacyDeliveries).toBeGreaterThan(0);
    expect(liveDeliveries).toBeGreaterThan(0);
    expect(loop.deliveryEvents.some((e) => e.vehicleId === loop.legacyTruckId && e.amount > 0)).toBe(
      true,
    );

    // Ledger income for fleet deliveries: valid entries that match the live vehicle totals.
    expect(validateLedger(sim.state.ledger, sim.state.nextId)).toEqual([]);
    const entries = liveDeliveryEntries(sim.state, loop.liveTruckIds);
    const ledgerIncome = entries.reduce((sum, entry) => sum + entry.amount, 0);
    const liveVehicleIncome = sim.state.vehicles
      .filter((vehicle) => loop.liveTruckIds.includes(vehicle.id))
      .reduce((sum, vehicle) => sum + vehicle.incomeTotal, 0);
    expect(ledgerIncome).toBeGreaterThan(0);
    expect(liveVehicleIncome).toBe(ledgerIncome);
    expect(entries.every((entry) => entry.amount > 0 && entry.day >= 0)).toBe(true);
    const totals = ledgerTotals(sim.state.ledger);
    expect(totals.income).toBeGreaterThanOrEqual(ledgerIncome);
    expect(totals.count).toBe(sim.state.ledger.length);

    // Save and load round-trips the live loop state, including ledger, fleet and unlocks.
    const storage = installFakeStorage();
    try {
      expect(hasSave()).toBe(false);
      expect(saveGame(sim.state)).toEqual({ ok: true });
      expect(hasSave()).toBe(true);
      const savedRaw = storage.getItem(`tycoon3d.save.v${SAVE_VERSION}`);
      expect(savedRaw).not.toBeNull();
      expect(validateGameState(JSON.parse(savedRaw ?? '{}'))).not.toBeNull();

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(SAVE_VERSION);
      expect(loaded.state.money).toBe(sim.state.money);
      expect(loaded.state.day).toBe(sim.state.day);
      expect(loaded.state.tickInDay).toBe(sim.state.tickInDay);
      expect(loaded.state.ledger).toEqual(sim.state.ledger);
      expect(loaded.state.vehicles.length).toBe(sim.state.vehicles.length);
      expect(loaded.state.routes.length).toBe(sim.state.routes.length);
      expect(loaded.state.stations.length).toBe(sim.state.stations.length);
      expect(loaded.state.unlocks).toEqual(sim.state.unlocks);
      expect(loaded.state.roads.filter(Boolean).length).toBe(
        sim.state.roads.filter(Boolean).length,
      );

      // The loaded state keeps ticking in a fresh simulation without losing the loop.
      const resumed = Simulation.newGame(SEED + 1);
      resumed.loadState(loaded.state);
      const resumedActions = createActions(resumed);
      const dayBefore = resumed.state.day;
      const tickBefore = resumed.state.day * SETTINGS.ticksPerDay + resumed.state.tickInDay;
      for (let i = 0; i < 30; i++) resumedActions.tick();
      const tickAfter = resumed.state.day * SETTINGS.ticksPerDay + resumed.state.tickInDay;
      expect(tickAfter).toBe(tickBefore + 30);
      expect(resumed.state.day).toBeGreaterThanOrEqual(dayBefore);
      expect(resumed.state.vehicles.length).toBe(loaded.state.vehicles.length);
      expect(validateLedger(resumed.state.ledger, resumed.state.nextId)).toEqual([]);
    } finally {
      storage.restore();
    }
  });

  test('milestone unlocks follow live-tick deliveries and announce each vehicle type once', () => {
    const sim = Simulation.newGame(SEED);
    const loop = startLiveLoop(sim);
    const startYear = SETTINGS.startYear;
    const cityVan = MILESTONE_VEHICLE_REGISTRY.byId.get('city_van');
    if (!cityVan) throw new Error('Missing city_van vehicle type.');

    // No deliveries yet: the milestone-unlocked city van stays locked.
    expect(sim.state.unlocks.milestones.deliveries ?? 0).toBe(0);
    expect(evaluateUnlock(cityVan, sim.state.unlocks, startYear).unlocked).toBe(false);

    // The live tick applies the session milestone hooks on delivery (FND-034).
    const hooks = sim.liveFleetRuntime.milestones;
    const announced: string[] = [];
    hooks.onUnlock((event) => announced.push(event.typeId));

    let ticks = 0;
    while (ticks < MAX_LOOP_TICKS && liveDeliveryEntries(sim.state, loop.liveTruckIds).length === 0) {
      // Tick the simulation facade directly so it uses the same live runtime hooks.
      sim.tick();
      ticks += 1;
    }
    expect(ticks).toBeLessThan(MAX_LOOP_TICKS);
    expect(liveDeliveryEntries(sim.state, loop.liveTruckIds).length).toBeGreaterThan(0);

    // Right after the delivery tick, before any manual milestone sync, the live
    // state already holds the delivery counter and the unlocked city van.
    expect(sim.state.unlocks.milestones.deliveries).toBeGreaterThanOrEqual(1);
    const progress = evaluateUnlock(cityVan, sim.state.unlocks, startYear);
    expect(progress.unlocked).toBe(true);
    expect(progress.via).toBe('requirements');
    expect(announced.filter((id) => id === 'city_van')).toHaveLength(1);
    expect(hooks.events.map((event) => event.typeId).filter((id) => id === 'city_van')).toHaveLength(
      1,
    );
    const deliveriesAfterFirst = sim.state.unlocks.milestones.deliveries ?? 0;

    // More live ticks add deliveries but never announce a type twice.
    for (let i = 0; i < 60; i++) sim.tick();
    expect(sim.state.unlocks.milestones.deliveries).toBeGreaterThanOrEqual(deliveriesAfterFirst);
    const announcedAgain = hooks.events.map((event) => event.typeId);
    expect(new Set(announcedAgain).size).toBe(announcedAgain.length);
    expect(announcedAgain.filter((id) => id === 'city_van')).toHaveLength(1);
    expect(new Set(announced).size).toBe(announced.length);
    expect(announced.filter((id) => id === 'city_van')).toHaveLength(1);
    expect(evaluateUnlock(cityVan, sim.state.unlocks, startYear).unlocked).toBe(true);
  });

  test('scenario goals progress on the live loop and the scenario run survives save and load', () => {
    const opening = 60_000;
    const def: ScenarioDef = {
      id: 'live-loop-scenario',
      name: 'Live Loop Scenario',
      description: 'Open one route, buy one vehicle and grow cash by one delivery.',
      startMoney: opening,
      mapSize: 128,
      seed: 10_101,
      goals: [
        { id: 'live-route', name: 'Open one route', type: 'routes', target: 1 },
        { id: 'live-vehicle', name: 'Buy one vehicle', type: 'vehicles', target: 1 },
        { id: 'live-cash', name: 'Grow cash', type: 'cash', target: opening + 1 },
      ],
      rivals: [],
      unlocks: { unlockedTypeIds: ['box_truck'] },
    };
    const setup = setupScenario(def);
    const sim = Simulation.newGame(def.seed);
    sim.loadState(setup.state);
    const state = sim.state;
    expect(state.money).toBe(opening);

    const initial = refreshScenarioState(def, state);
    expect(initial.status).toBe('running');
    expect(initial.goals.map((goal) => goal.complete)).toEqual([false, false, false]);

    const loop = startLiveLoop(sim);
    // After build, buy and orders the route and vehicle goals are met on the live state.
    const partial = refreshScenarioState(def, state);
    expect(partial.status).toBe('running');
    expect(partial.goals.find((goal) => goal.id === 'live-route')).toMatchObject({
      value: 1,
      complete: true,
    });
    expect(partial.goals.find((goal) => goal.id === 'live-vehicle')).toMatchObject({
      value: 1 + LIVE_TRUCK_COUNT,
      complete: true,
    });

    // Set the cash target just above current cash, then let live deliveries push it over.
    const cashBefore = state.money;
    const cashGoal = {
      id: 'live-cash',
      name: 'Grow cash by one delivery',
      type: 'cash' as const,
      target: Math.floor(cashBefore) + 1,
    };
    const liveDef: ScenarioDef = { ...def, goals: [def.goals[0]!, def.goals[1]!, cashGoal] };
    const beforeDelivery = refreshScenarioState(liveDef, state);
    expect(beforeDelivery.goals.find((goal) => goal.id === 'live-cash')?.complete).toBe(false);

    let ticks = 0;
    while (
      ticks < MAX_LOOP_TICKS &&
      (state.money < cashGoal.target || liveDeliveryEntries(state, loop.liveTruckIds).length === 0)
    ) {
      loop.actions.tick();
      ticks += 1;
    }
    expect(ticks).toBeLessThan(MAX_LOOP_TICKS);
    expect(state.money).toBeGreaterThanOrEqual(cashGoal.target);
    expect(liveDeliveryEntries(state, loop.liveTruckIds).length).toBeGreaterThan(0);

    const won = refreshScenarioState(liveDef, state);
    expect(won.status).toBe('won');
    expect(won.finishedAtTick).toBe(state.day * SETTINGS.ticksPerDay + state.tickInDay);
    expect(won.goals.every((goal) => goal.complete)).toBe(true);
    expect(won.goals.find((goal) => goal.id === 'live-cash')?.value).toBe(state.money);
    expect(state.scenarioRun).toEqual(won);

    // Save and load keeps the scenario run and the progress measured on the live loop.
    const storage = installFakeStorage();
    try {
      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.scenarioRun).toEqual(won);
      const after = refreshScenarioState(liveDef, loaded.state);
      expect(after).toEqual(won);
    } finally {
      storage.restore();
    }
  });
});
