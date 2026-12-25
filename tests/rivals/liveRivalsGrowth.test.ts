import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { reconcileCash, validateLedger } from '../../src/sim/economy/ledger';
import { LIVE_VEHICLE_REGISTRY } from '../../src/sim/fleet/liveMovement';
import { getRailTrackTiles } from '../../src/sim/rail/stations';
import { getStopLayout } from '../../src/sim/roads/stops';
import { validateRivalCompany, type RivalCompanyState } from '../../src/sim/rivals/company';
import {
  buildRivalInfrastructure,
  growRivalFleet,
  manageRivalFleet,
} from '../../src/sim/rivals/fleet';
import { planRivalNetwork, type PlannedStop } from '../../src/sim/rivals/planner';
import { advanceRivalRuntime } from '../../src/sim/rivals/runtime';
import { startLiveScenario } from '../../src/sim/scenarios/live';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';
import { loadGame, saveGame, validateGameState } from '../../src/save';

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
    clear: () => store.clear(),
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

function tickDays(sim: Simulation, days: number): void {
  const ticks = days * SETTINGS.ticksPerDay;
  for (let i = 0; i < ticks; i++) sim.tick();
}

function deliveryEntries(company: RivalCompanyState) {
  return company.ledger.filter((entry) => entry.category === 'delivery');
}

function stationAnchor(stop: PlannedStop): TileCoord {
  const xs = stop.tiles.map((tile) => tile.x);
  const ys = stop.tiles.map((tile) => tile.y);
  return { x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2), y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2) };
}

function marketUnits(companyId: number, cargoId: string, delivered: Record<string, unknown>): number {
  let total = 0;
  for (const bucket of Object.values(delivered)) {
    if (bucket && typeof bucket === 'object') {
      const units = (bucket as Record<string, unknown>)[String(companyId)];
      if (typeof units === 'number' && Number.isFinite(units)) total += units;
    }
  }
  return total;
}

describe('RIV-018 live rival deliveries and real-map growth', () => {
  test('live rival vehicles make due trips through the shared payment engine and market', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const state = setup.state;
    const rival = state.rivals![0]!;
    const openingCash = rival.cash;

    const grown = growRivalFleet(state, rival, {
      registry: LIVE_VEHICLE_REGISTRY,
      modes: ['truck'],
      maxNewRoutes: 1,
    });
    expect(grown.routesAdded).toBe(1);
    expect(grown.bought).toBe(1);
    expect(rival.routes).toHaveLength(1);
    expect(rival.vehicles).toHaveLength(1);
    const route = rival.routes[0]!;
    const vehicle = rival.vehicles[0]!;
    const cargoId = route.orders[0]!.cargoId;
    expect(typeof cargoId).toBe('string');
    if (!cargoId) return;

    const sim = Simulation.newGame(7);
    sim.loadState(state);

    // Day 1: the first trip is due immediately and books one delivery ledger row.
    tickDays(sim, 1);
    expect(state.day).toBe(1);
    expect(deliveryEntries(rival)).toHaveLength(1);
    expect(deliveryEntries(rival)[0]!.refId).toBe(vehicle.id);
    expect(deliveryEntries(rival)[0]!.amount).toBeGreaterThan(0);
    expect(vehicle.trips).toBe(1);
    expect(vehicle.incomeTotal).toBeGreaterThan(0);
    expect(Math.abs(vehicle.incomeTotal - deliveryEntries(rival)[0]!.amount)).toBeLessThan(0.011);
    expect(vehicle.tripTicks).toBeGreaterThan(0);

    // Day 2: the trip timer is still counting down, so no second delivery yet.
    tickDays(sim, 1);
    expect(state.day).toBe(2);
    expect(deliveryEntries(rival)).toHaveLength(1);
    expect(vehicle.trips).toBe(1);

    // Later days: more trips are due and each one updates the vehicle and the market.
    tickDays(sim, 45);
    const entries = deliveryEntries(rival);
    expect(entries.length).toBeGreaterThan(1);
    const ownEntries = entries.filter((entry) => entry.refId === vehicle.id);
    expect(ownEntries).toHaveLength(vehicle.trips);
    const deliverySum =
      Math.round(ownEntries.reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100;
    expect(Math.abs(vehicle.incomeTotal - deliverySum)).toBeLessThan(0.011);
    for (const entry of entries) expect(entry.amount).toBeGreaterThan(0);

    // Cash equals opening cash plus the sum of every ledger entry: no free money.
    expect(reconcileCash(rival.ledger, openingCash, rival.cash).balanced).toBe(true);
    const ledgerSum = rival.ledger.reduce((sum, entry) => sum + entry.amount, 0);
    expect(Math.abs(rival.cash - (openingCash + ledgerSum))).toBeLessThan(0.011);
    expect(validateLedger(rival.ledger, rival.nextId)).toEqual([]);
    expect(validateRivalCompany(rival)).toEqual([]);

    // Market share at the delivery tile records the rival company units.
    const delivered = state.rivalMarket?.delivered[cargoId] ?? {};
    expect(marketUnits(rival.id, cargoId, delivered)).toBeGreaterThan(0);
  }, 60_000);

  test('manageRivalFleet adds routes and vehicles on real scenario maps, including rail entry track and alternate placement', () => {
    for (const scenarioId of ['coastal-trade', 'mountain-pass']) {
      // Truck planner finds a valid plan on a real map with no roads.
      const plannedState = startLiveScenario({ scenarioId, difficulty: 'normal' }).state;
      const plannedRival = plannedState.rivals![0]!;
      const network = planRivalNetwork(plannedState, plannedRival, {
        budget: Math.min(plannedRival.cash, 55000),
        maxPlans: 1,
        modes: ['truck'],
      });
      expect(network.plans).toHaveLength(1);
      const truckPlan = network.plans[0]!;
      expect(truckPlan.transport).toBe('truck');
      expect(truckPlan.stops.every((stop) => stop.kind === 'truck_stop')).toBe(true);
      expect(truckPlan.path.length).toBeGreaterThan(1);
      expect(plannedState.roads.filter(Boolean)).toHaveLength(0);

      // Default fleet turn grows a working route and vehicle.
      const state = startLiveScenario({ scenarioId, difficulty: 'normal' }).state;
      const rival = state.rivals![0]!;
      const openingCash = rival.cash;
      const roadsBefore = state.roads;
      const grown = manageRivalFleet(state, rival, { registry: LIVE_VEHICLE_REGISTRY });
      expect(grown.routesAdded).toBe(1);
      expect(grown.bought).toBe(1);
      expect(rival.routes).toHaveLength(1);
      expect(rival.vehicles).toHaveLength(1);
      const route = rival.routes[0]!;
      const vehicle = rival.vehicles[0]!;
      expect(vehicle.routeId).toBe(route.id);
      expect(vehicle.transport).toBe(route.transport);
      expect(route.orders.length).toBeGreaterThanOrEqual(2);
      expect(typeof route.orders[0]!.cargoId).toBe('string');
      expect(validateRivalCompany(rival)).toEqual([]);
      expect(validateLedger(rival.ledger, rival.nextId)).toEqual([]);
      expect(reconcileCash(rival.ledger, openingCash, rival.cash).balanced).toBe(true);
      if (route.transport === 'truck') {
        // The truck route is a real working route: its path is on road and each stop entry
        // tile carries road, paid by the rival ledger.
        expect(state.roads.filter(Boolean).length).toBeGreaterThan(0);
        // Road builds replace the roads array instead of editing it in place, so caches
        // keyed on array identity (the live truck road graph) see the new rival roads.
        expect(state.roads).not.toBe(roadsBefore);
        expect(roadsBefore.filter(Boolean)).toHaveLength(0);
        for (const order of route.orders) {
          const index = order.tile.y * state.mapSize + order.tile.x;
          const direction = [
            { dx: 0, dy: -1 },
            { dx: 1, dy: 0 },
            { dx: 0, dy: 1 },
            { dx: -1, dy: 0 },
          ][state.stations.find((station) => station.id === order.stopId)!.orientation]!;
          const entry = { x: order.tile.x + direction.dx, y: order.tile.y + direction.dy };
          expect(state.roads[entry.y * state.mapSize + entry.x]).toBe(true);
          expect(index).toBeGreaterThanOrEqual(0);
        }
        expect(
          rival.ledger.some(
            (entry) => entry.category === 'infrastructure_build' && entry.note.includes('road tile'),
          ),
        ).toBe(true);
      }

      // Train-only growth builds track whose station entry or exit tile carries rail, and
      // moves to the next station candidate when the planned entry or exit tile is blocked.
      const railState = startLiveScenario({ scenarioId, difficulty: 'normal' }).state;
      const railRival = railState.rivals![0]!;
      const railOpeningCash = railRival.cash;
      const railReport = manageRivalFleet(railState, railRival, {
        registry: LIVE_VEHICLE_REGISTRY,
        modes: ['train'],
      });
      expect(railReport.routesAdded).toBe(1);
      expect(railReport.bought).toBe(1);
      expect(railReport.trackTilesBuilt).toBeGreaterThan(0);
      expect(railReport.stopsBuilt).toBe(2);
      expect(railRival.routes[0]!.transport).toBe('train');
      expect(railRival.vehicles[0]!.routeId).toBe(railRival.routes[0]!.id);
      const stations = railState.railStations?.stations ?? [];
      expect(stations).toHaveLength(2);
      const track = new Set(getRailTrackTiles(railState).map((tile) => `${tile.x},${tile.y}`));
      for (const station of stations) {
        const entryKey = `${station.entry.x},${station.entry.y}`;
        const exitKey = `${station.exit.x},${station.exit.y}`;
        expect(track.has(entryKey) || track.has(exitKey)).toBe(true);
      }
      expect(validateRivalCompany(railRival)).toEqual([]);
      expect(validateLedger(railRival.ledger, railRival.nextId)).toEqual([]);
      expect(reconcileCash(railRival.ledger, railOpeningCash, railRival.cash).balanced).toBe(true);
    }
  }, 60_000);

  test('rail placement tries the next candidate when the planned entry or exit tile is blocked', () => {
    for (const scenarioId of ['coastal-trade', 'mountain-pass']) {
      const state = startLiveScenario({ scenarioId, difficulty: 'normal' }).state;
      const rival = state.rivals![0]!;
      const network = planRivalNetwork(state, rival, {
        budget: Math.min(rival.cash, 55000),
        maxPlans: 1,
        modes: ['train'],
      });
      expect(network.plans).toHaveLength(1);
      const plan = network.plans[0]!;
      const stop = plan.stops[0]!;
      const anchor = stationAnchor(stop);
      const pathKeys = new Set(plan.path.map((tile) => `${tile.x},${tile.y}`));
      let blocked: TileCoord | null = null;
      for (const orientation of [stop.orientation, (stop.orientation + 2) % 4]) {
        const layout = getStopLayout('rail_station', anchor, orientation as 0 | 1 | 2 | 3);
        for (const tile of [layout.entry, layout.exit]) {
          if (!pathKeys.has(`${tile.x},${tile.y}`)) {
            blocked = { ...tile };
            break;
          }
        }
        if (blocked) break;
      }
      expect(blocked).not.toBeNull();
      if (!blocked) continue;
      const blockedKey = `${blocked.x},${blocked.y}`;
      state.industries.push({
        id: 9999,
        typeId: 'farm',
        tile: { ...blocked },
        rotation: 0,
        tiles: [{ ...blocked }],
        stock: 0,
        inputStock: 0,
      });

      const result = buildRivalInfrastructure(state, rival, plan);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const stations = state.railStations?.stations ?? [];
      expect(stations).toHaveLength(2);
      expect(result.infrastructure.stops[0]!.tile).not.toEqual(blocked);
      expect(stations[0]!.tiles.some((tile) => `${tile.x},${tile.y}` === blockedKey)).toBe(false);
      const track = new Set(getRailTrackTiles(state).map((tile) => `${tile.x},${tile.y}`));
      expect(
        track.has(`${stations[0]!.entry.x},${stations[0]!.entry.y}`) ||
          track.has(`${stations[0]!.exit.x},${stations[0]!.exit.y}`),
      ).toBe(true);
      expect(validateRivalCompany(rival)).toEqual([]);
    }
  }, 30_000);

  test('save and load keep rival delivery timers and never repeat a day', () => {
    const storage = installMemoryStorage();
    try {
      const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
      const state = setup.state;
      const rival = state.rivals![0]!;
      expect(
        growRivalFleet(state, rival, {
          registry: LIVE_VEHICLE_REGISTRY,
          modes: ['truck'],
          maxNewRoutes: 1,
        }).routesAdded,
      ).toBe(1);
      const sim = Simulation.newGame(8);
      sim.loadState(state);
      tickDays(sim, 2);
      expect(state.day).toBe(2);
      expect(deliveryEntries(rival)).toHaveLength(1);
      const savedTrips = rival.vehicles[0]!.trips;
      const savedTimer = rival.vehicles[0]!.tripTicks;

      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(validateGameState(JSON.parse(JSON.stringify(loaded.state)))).not.toBeNull();
      expect(loaded.state.rivals).toEqual(state.rivals);
      expect(loaded.state.rivalMarket).toEqual(state.rivalMarket);

      const reloaded = Simulation.newGame(9);
      reloaded.loadState(loaded.state);
      const loadedRival = reloaded.state.rivals![0]!;
      expect(loadedRival.vehicles[0]!.trips).toBe(savedTrips);
      expect(loadedRival.vehicles[0]!.tripTicks).toBe(savedTimer);

      // Same day after load: a repeat runtime call and more ticks do not advance or deliver again.
      const repeat = advanceRivalRuntime(reloaded.state, {
        registry: LIVE_VEHICLE_REGISTRY,
        expand: false,
      });
      expect(repeat.changed).toBe(false);
      const remainingDayTicks = SETTINGS.ticksPerDay - 1;
      for (let i = 0; i < remainingDayTicks; i++) reloaded.tick();
      expect(reloaded.state.day).toBe(2);
      expect(loadedRival.vehicles[0]!.trips).toBe(savedTrips);
      expect(deliveryEntries(loadedRival)).toHaveLength(1);

      // The next day advances both copies by exactly one rival day with the same deliveries.
      reloaded.tick();
      tickDays(sim, 1);
      expect(reloaded.state.day).toBe(3);
      expect(loadedRival.day).toBe(3);
      expect(JSON.stringify(reloaded.state.rivals)).toBe(JSON.stringify(sim.state.rivals));
      expect(JSON.stringify(reloaded.state.rivalMarket)).toBe(JSON.stringify(sim.state.rivalMarket));
    } finally {
      storage.restore();
    }
  }, 30_000);

  test('20-year live tick run with active rivals stays fast and p95 stays in budget', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const state = setup.state;
    const openingCash = state.rivals!.map((rival) => rival.cash);
    const sim = Simulation.newGame(11);
    sim.loadState(state);

    const years = 20;
    const totalTicks = years * 365 * SETTINGS.ticksPerDay;
    const durations = new Float64Array(totalTicks);
    const started = performance.now();
    for (let i = 0; i < totalTicks; i++) {
      const tickStarted = performance.now();
      sim.tick();
      durations[i] = performance.now() - tickStarted;
    }
    const elapsed = performance.now() - started;

    expect(state.day).toBe(years * 365);
    for (const [index, rival] of (state.rivals ?? []).entries()) {
      expect(rival.day).toBe(years * 365);
      expect(rival.routes.length).toBeGreaterThan(0);
      expect(rival.vehicles.length).toBeGreaterThan(0);
      expect(rival.ledger.filter((entry) => entry.category === 'delivery').length).toBeGreaterThan(0);
      expect(rival.cash).toBeGreaterThan(openingCash[index]!);
      expect(validateRivalCompany(rival)).toEqual([]);
    }
    expect(elapsed).toBeLessThan(60_000);
    const sorted = Array.from(durations).sort((a, b) => a - b);
    const p95 = sorted[Math.floor(totalTicks * 0.95)]!;
    const max = sorted[sorted.length - 1]!;
    console.log(
      `RIV-018 20-year live tick: ${elapsed.toFixed(1)} ms total, p95 ${p95.toFixed(3)} ms, max ${max.toFixed(3)} ms (${totalTicks} ticks)`,
    );
    expect(Number.isFinite(p95)).toBe(true);
    expect(p95).toBeLessThanOrEqual(4);
  }, 120_000);

  test('failed growth scan is cached across expansion intervals', () => {
    const setup = startLiveScenario({ scenarioId: 'coastal-trade', difficulty: 'normal' });
    const state = setup.state;
    for (const rival of state.rivals ?? []) rival.cash = 100;
    const sim = Simulation.newGame(12);
    sim.loadState(state);

    const years = 2;
    const totalTicks = years * 365 * SETTINGS.ticksPerDay;
    const started = performance.now();
    for (let i = 0; i < totalTicks; i++) sim.tick();
    const elapsed = performance.now() - started;

    expect(state.day).toBe(years * 365);
    for (const rival of state.rivals ?? []) {
      expect(rival.day).toBe(years * 365);
      expect(rival.routes).toHaveLength(0);
      expect(rival.vehicles).toHaveLength(0);
      expect(rival.cash).toBe(100);
      expect(rival.ledger).toHaveLength(0);
    }
    // Without the cache the planner scan runs every 10 days (about 73 scans).
    expect(elapsed).toBeLessThan(15_000);
  }, 60_000);
});
