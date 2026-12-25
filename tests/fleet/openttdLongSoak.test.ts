// QA-067: live 20-year long-game soak with rivals, loans and contracts.
//
// Runs 20 game years on coastal-trade (normal, real map 128) with real Simulation.tick:
// - rivals earn income through the live rival runtime (no recordRivalDelivery calls here),
//   and every rival, every year: profit > 0, ledger reconciles with cash, every vehicle
//   has a valid route and no alert;
// - the player's live truck moves at most one tile per tick and keeps delivering every year
//   (grain at the mill, plus flour at the bakery and bread at the market, so the mill's
//   flour store never fills and blocks the grain route);
// - starter_contract completes through the live grain route and a live loan accrues interest;
// - tick time is measured for the full run and the p95 budget is asserted and reported;
// - save and load at mid-run (day 3,650) and at the end (day 7,300) keep rivals, loans,
//   contracts and scenarioRun, and the loaded game does not advance a rival twice for a day.

import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import { createActions } from '../../src/sim/core/actions';
import { acceptGameContract } from '../../src/sim/economy/contracts';
import { reconcileCash, validateLedger } from '../../src/sim/economy/ledger';
import {
  activateLiveLoans,
  borrowLoan,
  getActiveLoans,
  getLoanTotals,
  getLoans,
  validateLoans,
} from '../../src/sim/economy/loans';
import { getUnitCargoIds } from '../../src/sim/fleet/classRules';
import { LIVE_VEHICLE_REGISTRY } from '../../src/sim/fleet/liveMovement';
import { addVehicle } from '../../src/sim/fleet/state';
import { validateRivalCompany, type RivalCompanyState } from '../../src/sim/rivals/company';
import { advanceRivalRuntime } from '../../src/sim/rivals/runtime';
import type { Route } from '../../src/sim/routes/types';
import { startLiveScenario } from '../../src/sim/scenarios/live';
import { Simulation } from '../../src/sim/simulation';
import type { GameState, IndustryState, TileCoord } from '../../src/sim/types';

const SCENARIO_ID = 'coastal-trade';
const DIFFICULTY = 'normal';
const YEARS = 20;
const MID_DAY = 10 * 365;
const END_DAY = YEARS * 365;
const TOTAL_TICKS = END_DAY * SETTINGS.ticksPerDay;
const SIM_TICK_P95_BUDGET_MS = 4;
const LOAN_AMOUNT = 5_000;
const ALLOWED_RIVAL_CATEGORIES = new Set([
  'vehicle_purchase',
  'vehicle_sale',
  'running_cost',
  'delivery',
  'loan_received',
  'loan_repayment',
  'loan_interest',
  'station_build',
  'infrastructure_build',
]);

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  orientation: 0 | 1 | 2 | 3;
  industry: IndustryState;
}

interface TimingStats {
  samples: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

interface MemoryStorage {
  restore: () => void;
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
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function tickMany(sim: Simulation, ticks: number): void {
  for (let i = 0; i < ticks; i++) sim.tick();
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index]!;
}

function summarizeDurations(durations: Float64Array): TimingStats {
  const sorted = Array.from(durations).sort((a, b) => a - b);
  return {
    samples: sorted.length,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i]! <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findStopSpots(sim: Simulation): StopSpot[] {
  const spots: StopSpot[] = [];
  const seen = new Set<string>();
  for (const industry of sim.state.industries) {
    for (const tile of industry.tiles) {
      for (const [dx, dy] of NEIGHBOURS) {
        const x = tile.x + dx;
        const y = tile.y + dy;
        if (!isFreeLand(sim, x, y)) continue;
        if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        let orientation: 0 | 1 | 2 | 3 | null = null;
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
        spots.push({ stationTile: { x, y }, entry, orientation, industry });
      }
    }
  }
  return spots;
}

function buildFreeGrid(sim: Simulation): Uint8Array {
  const size = sim.size;
  const free = new Uint8Array(size * size);
  for (let i = 0; i < free.length; i++) {
    if (sim.state.heights[i]! > 0) free[i] = 1;
  }
  for (const industry of sim.state.industries) {
    for (const tile of industry.tiles) free[tile.y * size + tile.x] = 0;
  }
  for (const town of sim.state.towns) {
    for (const building of town.buildings) free[building.tile.y * size + building.tile.x] = 0;
  }
  return free;
}

function truckTypeForCargo(cargoId: string): string {
  for (const type of LIVE_VEHICLE_REGISTRY.byId.values()) {
    if (type.transport !== 'truck') continue;
    if (getUnitCargoIds(type).includes(cargoId)) return type.id;
  }
  throw new Error(`No truck type can carry ${cargoId}.`);
}

// Road path using free land or existing roads, avoiding stop anchors and height steps of
// more than one tile. Existing road tiles are skipped by the caller, so legs can share roads.
function roadPathAllowingRoads(
  sim: Simulation,
  from: TileCoord,
  to: TileCoord,
  blocked: Set<number>,
): TileCoord[] | null {
  const size = sim.size;
  const free = buildFreeGrid(sim);
  const heights = sim.state.heights;
  const start = from.y * size + from.x;
  const goal = to.y * size + to.x;
  const allowed = (i: number) =>
    i === start || i === goal || sim.state.roads[i] === true || (free[i] === 1 && !blocked.has(i));
  if (!allowed(start) || !allowed(goal)) return null;
  const prev = new Int32Array(size * size).fill(-1);
  const queue = new Int32Array(size * size);
  let head = 0;
  let tail = 0;
  prev[start] = start;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++]!;
    if (cur === goal) break;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (prev[ni] !== -1 || !allowed(ni)) continue;
      if (sim.state.roads[ni] !== true && Math.abs(heights[ni]! - heights[cur]!) > 1) continue;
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
    cur = prev[cur]!;
  }
  return path.reverse();
}

interface LoanSnapshot {
  loans: ReturnType<typeof getLoans>;
  totals: ReturnType<typeof getLoanTotals>;
  liveLoans: unknown;
  debt: number;
}

function loanSnapshot(state: GameState): LoanSnapshot {
  const holder = state as GameState & { liveLoans?: unknown };
  return {
    loans: getLoans(state),
    totals: getLoanTotals(state),
    liveLoans: holder.liveLoans ?? null,
    debt: state.company.debt,
  };
}

// All real world stops a rival route order may point to, by stop id.
function worldStopTiles(state: GameState): Map<number, TileCoord> {
  const stops = new Map<number, TileCoord>();
  const add = (list: ReadonlyArray<{ id: number; tile: TileCoord }> | undefined): void => {
    if (!list) return;
    for (const stop of list) stops.set(stop.id, { ...stop.tile });
  };
  add(state.stations);
  add(state.railStations?.stations);
  add(state.docks?.docks);
  add(state.airports?.airports);
  return stops;
}

interface RivalYearBaseline {
  openingCash: number;
  previousCash: number;
  previousLedgerLength: number;
  previousDeliveries: number;
}

// Yearly rival audit: profit, no free money, real routes and live deliveries.
function assertRivalYear(
  rival: RivalCompanyState,
  baseline: RivalYearBaseline,
  stops: ReadonlyMap<number, TileCoord>,
): RivalYearBaseline {
  const ledgerSum = rival.ledger.reduce((sum, entry) => sum + entry.amount, 0);
  expect(Math.abs(rival.cash - (baseline.openingCash + ledgerSum))).toBeLessThanOrEqual(0.01);
  expect(reconcileCash(rival.ledger, baseline.openingCash, rival.cash).balanced).toBe(true);
  expect(validateLedger(rival.ledger, rival.nextId)).toEqual([]);
  expect(validateRivalCompany(rival)).toEqual([]);
  for (const entry of rival.ledger) {
    expect(ALLOWED_RIVAL_CATEGORIES.has(entry.category)).toBe(true);
  }

  // Yearly profit: cash grew, and the year's ledger entries sum to that growth.
  const profit = rival.cash - baseline.previousCash;
  const yearEntries = rival.ledger.slice(baseline.previousLedgerLength);
  const yearNet = yearEntries.reduce((sum, entry) => sum + entry.amount, 0);
  expect(profit).toBeGreaterThan(0);
  expect(Math.abs(yearNet - profit)).toBeLessThanOrEqual(0.01);

  // Every rival keeps vehicles and routes moving, with no alert and a valid route.
  expect(rival.vehicles.length).toBeGreaterThan(0);
  expect(rival.routes.length).toBeGreaterThan(0);
  for (const vehicle of rival.vehicles) {
    expect(vehicle.alert).toBeNull();
    expect(vehicle.routeId).not.toBeNull();
    const route = rival.routes.find((entry) => entry.id === vehicle.routeId);
    expect(route).toBeDefined();
    expect(route?.transport).toBe(vehicle.transport);
    expect(route?.orders.length).toBeGreaterThan(0);
  }
  for (const route of rival.routes) {
    for (const order of route.orders) {
      expect(order.stopId).toBeGreaterThan(0);
      const stopTile = stops.get(order.stopId);
      if (!stopTile) throw new Error(`Route ${route.id} order points at missing stop ${order.stopId}.`);
      expect(order.tile).toEqual(stopTile);
    }
  }

  // Rivals earn income through live deliveries every year, never free money.
  const deliveryEntries = rival.ledger.filter((entry) => entry.category === 'delivery');
  expect(deliveryEntries.length).toBeGreaterThan(baseline.previousDeliveries);
  for (const entry of deliveryEntries.slice(baseline.previousDeliveries)) {
    expect(entry.amount).toBeGreaterThan(0);
  }

  return {
    openingCash: baseline.openingCash,
    previousCash: rival.cash,
    previousLedgerLength: rival.ledger.length,
    previousDeliveries: deliveryEntries.length,
  };
}

interface SoakSetup {
  sim: Simulation;
  truckId: number;
  millStationId: number;
  contractDeadlineDay: number;
}

function buildSoakWorld(): SoakSetup {
  const setup = startLiveScenario({ scenarioId: SCENARIO_ID, difficulty: DIFFICULTY });
  const state = setup.state;
  expect(state.mapSize).toBe(128);
  activateLiveLoans(state);
  const borrowed = borrowLoan(state, { amount: LOAN_AMOUNT, note: 'QA-067 soak loan' });
  expect(borrowed.ok).toBe(true);
  const accepted = acceptGameContract(state, 'starter_contract');
  if (accepted.type !== 'contract_accepted') throw new Error('starter_contract was not accepted.');
  const contractDeadlineDay = accepted.deadlineDay;

  const sim = Simulation.newGame(1);
  sim.loadState(state);
  const actions = createActions(sim);

  const spots = findStopSpots(sim);
  const farmSpots = spots.filter((spot) => spot.industry.typeId === 'farm');
  const millSpots = spots.filter((spot) => spot.industry.typeId === 'mill');
  const bakerySpots = spots.filter((spot) => spot.industry.typeId === 'bakery');
  const marketSpots = spots.filter((spot) => spot.industry.typeId === 'market');
  if (
    farmSpots.length === 0 ||
    millSpots.length === 0 ||
    bakerySpots.length === 0 ||
    marketSpots.length === 0
  ) {
    throw new Error(`Could not find the farm, mill, bakery and market chain for ${SCENARIO_ID}.`);
  }

  // Compact chain: the mill closest to the market, then the closest farm and bakery.
  const manhattan = (a: TileCoord, b: TileCoord) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
  const marketSpot = marketSpots[0]!;
  let millSpot = millSpots[0]!;
  for (const candidate of millSpots) {
    if (manhattan(candidate.entry, marketSpot.entry) < manhattan(millSpot.entry, marketSpot.entry)) {
      millSpot = candidate;
    }
  }
  let farmSpot = farmSpots[0]!;
  for (const candidate of farmSpots) {
    if (manhattan(candidate.entry, millSpot.entry) < manhattan(farmSpot.entry, millSpot.entry)) {
      farmSpot = candidate;
    }
  }
  let bakerySpot = bakerySpots[0]!;
  for (const candidate of bakerySpots) {
    if (manhattan(candidate.entry, millSpot.entry) < manhattan(bakerySpot.entry, millSpot.entry)) {
      bakerySpot = candidate;
    }
  }

  const builtStops = [farmSpot, millSpot, bakerySpot, marketSpot].map((spot) => {
    const built = actions.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation);
    if (!built.ok) throw new Error(`Station build failed: ${built.error}`);
    const station = sim.stationAt(spot.stationTile.x, spot.stationTile.y);
    if (!station) throw new Error('Built station is missing.');
    return station;
  });

  const blocked = new Set<number>([
    farmSpot.stationTile.y * sim.size + farmSpot.stationTile.x,
    millSpot.stationTile.y * sim.size + millSpot.stationTile.x,
    bakerySpot.stationTile.y * sim.size + bakerySpot.stationTile.x,
    marketSpot.stationTile.y * sim.size + marketSpot.stationTile.x,
  ]);
  for (const target of [farmSpot.entry, bakerySpot.entry, marketSpot.entry]) {
    const path = roadPathAllowingRoads(sim, millSpot.entry, target, blocked);
    if (!path) throw new Error(`No road path to ${target.x},${target.y}.`);
    for (const tile of path) {
      if (state.roads[tile.y * sim.size + tile.x]) continue;
      const built = actions.buildRoad(tile.x, tile.y);
      if (!built.ok) throw new Error(`Road build failed at ${tile.x},${tile.y}: ${built.error}`);
    }
  }

  // One live truck runs the whole grain chain so the mill's flour store and the bakery's
  // bread store stay clear: grain at the mill, flour at the bakery, bread at the market.
  const liveRoute: Route = {
    id: state.nextId++,
    name: 'Soak grain chain',
    transport: 'truck',
    orders: [
      {
        id: state.nextId++,
        stopId: builtStops[0]!.id,
        tile: { ...farmSpot.stationTile },
        load: 'load',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
      {
        id: state.nextId++,
        stopId: builtStops[1]!.id,
        tile: { ...millSpot.stationTile },
        load: 'wait',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 1,
        cargoId: null,
      },
      {
        id: state.nextId++,
        stopId: builtStops[2]!.id,
        tile: { ...bakerySpot.stationTile },
        load: 'wait',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 1,
        cargoId: null,
      },
      {
        id: state.nextId++,
        stopId: builtStops[3]!.id,
        tile: { ...marketSpot.stationTile },
        load: 'noLoad',
        status: 'active',
        ghostTicks: 0,
        waitTicks: 0,
        cargoId: null,
      },
    ],
    groupId: null,
  };
  state.routes.push(liveRoute);
  const truck = addVehicle(
    sim.fleet,
    {
      name: 'Soak Grain 1',
      transport: 'truck',
      typeId: truckTypeForCargo('grain'),
      routeId: liveRoute.id,
      tile: { ...farmSpot.entry },
    },
    () => state.nextId++,
  );

  return {
    sim,
    truckId: truck.id,
    millStationId: builtStops[1]!.id,
    contractDeadlineDay,
  };
}

function saveLoadRoundTrip(state: GameState): GameState {
  expect(saveGame(state)).toEqual({ ok: true });
  const loaded = loadGame();
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) throw new Error(`loadGame failed: ${loaded.error}`);
  const loadedState = loaded.state;
  expect(loadedState.day).toBe(state.day);
  expect(loadedState.tickInDay).toBe(0);
  expect(validateGameState(JSON.parse(JSON.stringify(loadedState)))).not.toBeNull();
  expect(loadedState.rivals).toEqual(state.rivals);
  expect(loadedState.rivalMarket).toEqual(state.rivalMarket);
  expect(loadedState.contracts).toEqual(state.contracts);
  expect(loadedState.scenarioRun).toEqual(state.scenarioRun);
  expect(getActiveLoans(loadedState)).toEqual(getActiveLoans(state));
  expect(loanSnapshot(loadedState)).toEqual(loanSnapshot(state));
  expect(validateLoans(loadedState)).toEqual([]);
  return loadedState;
}

// A loaded game must not advance a rival again on the saved day, and the next day must
// advance each rival by exactly one day.
function assertContinuesAfterLoad(loadedState: GameState, savedDay: number): Simulation {
  const reloaded = Simulation.newGame(2);
  reloaded.loadState(loadedState);
  for (const rival of reloaded.state.rivals ?? []) expect(rival.day).toBe(savedDay);
  const rivalsBeforeRepeat = JSON.stringify(reloaded.state.rivals);
  const repeat = advanceRivalRuntime(reloaded.state, { expand: false });
  expect(repeat.changed).toBe(false);
  expect(JSON.stringify(reloaded.state.rivals)).toBe(rivalsBeforeRepeat);

  tickMany(reloaded, SETTINGS.ticksPerDay);
  expect(reloaded.state.day).toBe(savedDay + 1);
  expect(reloaded.state.tickInDay).toBe(0);
  for (const rival of reloaded.state.rivals ?? []) expect(rival.day).toBe(savedDay + 1);
  expect(reloaded.state.scenarioRun?.ticks).toBe((savedDay + 1) * SETTINGS.ticksPerDay);
  return reloaded;
}

describe('QA-067 live 20-year long-game soak', () => {
  test('20 game years with rivals, loans, contracts, live truck deliveries and save/load stays green', () => {
    const storage = installMemoryStorage();
    try {
      const { sim, truckId, millStationId, contractDeadlineDay } = buildSoakWorld();
      const state = sim.state;
      const rivals = state.rivals ?? [];
      expect(rivals.length).toBeGreaterThan(0);
      const rivalBaselines = new Map<number, RivalYearBaseline>();
      for (const rival of rivals) {
        expect(rival.day).toBe(0);
        const ledgerSum = rival.ledger.reduce((sum, entry) => sum + entry.amount, 0);
        // Cash equal to opening cash plus every ledger entry proves no free money.
        rivalBaselines.set(rival.id, {
          openingCash: rival.cash - ledgerSum,
          previousCash: rival.cash,
          previousLedgerLength: rival.ledger.length,
          previousDeliveries: rival.ledger.filter((entry) => entry.category === 'delivery').length,
        });
        for (const entry of rival.ledger) {
          expect(ALLOWED_RIVAL_CATEGORIES.has(entry.category)).toBe(true);
        }
      }

      const startLoans = loanSnapshot(state);
      expect(startLoans.liveLoans).toBe(true);
      expect(startLoans.totals.activeCount).toBe(1);
      expect(startLoans.totals.principalOutstanding).toBe(LOAN_AMOUNT);
      expect(startLoans.debt).toBe(LOAN_AMOUNT);
      expect(validateLoans(state)).toEqual([]);

      let lastTile = { ...sim.state.vehicles.find((vehicle) => vehicle.id === truckId)!.tile };
      let maxJump = 0;
      let nextYear = 1;
      let previousLiveDeliveries = 0;
      let previousGrainDeliveries = 0;
      let contractCompletedDay: number | null = null;
      let midRunChecked = false;
      const grainNote = `Delivery at stop ${millStationId}`;
      const liveDeliveries = () =>
        state.ledger.filter((entry) => entry.category === 'delivery' && entry.refId === truckId).length;
      const grainDeliveries = () =>
        state.ledger.filter(
          (entry) =>
            entry.category === 'delivery' && entry.refId === truckId && entry.note === grainNote,
        ).length;

      const durations = new Float64Array(TOTAL_TICKS);
      for (let i = 0; i < TOTAL_TICKS; i++) {
        const tickStart = performance.now();
        sim.tick();
        durations[i] = performance.now() - tickStart;

        const current = state.vehicles.find((vehicle) => vehicle.id === truckId);
        if (!current) throw new Error(`Live truck ${truckId} is missing at tick ${i + 1}.`);
        const jump = Math.abs(current.tile.x - lastTile.x) + Math.abs(current.tile.y - lastTile.y);
        if (jump > maxJump) maxJump = jump;
        lastTile = { x: current.tile.x, y: current.tile.y };

        if (contractCompletedDay === null && state.contracts?.completed.includes('starter_contract')) {
          contractCompletedDay = state.day;
        }

        if (state.tickInDay === 0 && state.day === nextYear * 365) {
          const stops = worldStopTiles(state);
          for (const rival of rivals) {
            const baseline = rivalBaselines.get(rival.id);
            if (!baseline) throw new Error(`Rival ${rival.id} had no opening baseline.`);
            rivalBaselines.set(rival.id, assertRivalYear(rival, baseline, stops));
          }

          // The player's live grain route keeps delivering every year (no deadlock).
          const totalLiveDeliveries = liveDeliveries();
          const totalGrainDeliveries = grainDeliveries();
          expect(totalLiveDeliveries).toBeGreaterThan(previousLiveDeliveries);
          expect(totalGrainDeliveries).toBeGreaterThan(previousGrainDeliveries);
          previousLiveDeliveries = totalLiveDeliveries;
          previousGrainDeliveries = totalGrainDeliveries;
          nextYear += 1;
        }

        if (state.day === MID_DAY && state.tickInDay === 0) {
          const loadedState = saveLoadRoundTrip(state);
          assertContinuesAfterLoad(loadedState, MID_DAY);
          midRunChecked = true;
        }
      }

      expect(state.day).toBe(END_DAY);
      expect(state.tickInDay).toBe(0);
      expect(maxJump).toBeLessThanOrEqual(1);
      expect(contractCompletedDay).not.toBeNull();
      expect(contractCompletedDay!).toBeLessThanOrEqual(contractDeadlineDay);
      expect(state.contracts?.completed).toContain('starter_contract');
      expect(state.contracts?.failed).toEqual([]);
      expect(state.contracts?.active).toEqual([]);
      expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

      const endLoans = loanSnapshot(state);
      expect(endLoans.liveLoans).toBe(true);
      expect(endLoans.totals.activeCount).toBe(1);
      expect(endLoans.totals.principalOutstanding).toBe(LOAN_AMOUNT);
      expect(endLoans.totals.interestPaid).toBeGreaterThan(0);
      expect(endLoans.debt).toBe(LOAN_AMOUNT);
      expect(validateLoans(state)).toEqual([]);

      const timing = summarizeDurations(durations);
      expect(timing.samples).toBe(TOTAL_TICKS);
      expect(timing.p50Ms).toBeGreaterThanOrEqual(0);
      expect(timing.p95Ms).toBeGreaterThanOrEqual(timing.p50Ms);
      expect(timing.maxMs).toBeGreaterThanOrEqual(timing.p95Ms);
      expect(Number.isFinite(timing.p95Ms)).toBe(true);
      expect(midRunChecked).toBe(true);
      const verdict = timing.p95Ms <= SIM_TICK_P95_BUDGET_MS ? 'PASS' : 'FAIL';
      const totalRivalDeliveries = rivals.reduce(
        (sum, rival) => sum + rival.ledger.filter((entry) => entry.category === 'delivery').length,
        0,
      );
      const report =
        `QA-067 live soak report: ${YEARS} years, ${TOTAL_TICKS} ticks, ` +
        `${liveDeliveries()} live-truck deliveries (${grainDeliveries()} grain at the mill), ` +
        `${totalRivalDeliveries} rival deliveries, ${rivals.length} rival(s) ` +
        `(${rivals.map((rival) => `${rival.name} $${rival.cash.toFixed(0)}`).join(', ')}), ` +
        `player cash $${state.money.toFixed(0)}, max live-truck tile jump ${maxJump}; ` +
        `tick p50 ${timing.p50Ms.toFixed(4)} ms, tick p95 ${timing.p95Ms.toFixed(4)} ms, ` +
        `tick max ${timing.maxMs.toFixed(4)} ms; ` +
        `sim tick p95 budget <= ${SIM_TICK_P95_BUDGET_MS} ms: ${verdict}`;
      console.log(report);
      expect(timing.p95Ms).toBeLessThanOrEqual(SIM_TICK_P95_BUDGET_MS);
      expect(report).toContain('QA-067 live soak report');
      expect(report).toContain(`${TOTAL_TICKS} ticks`);
      expect(report).toContain('tick p95');
      expect(report).toContain(`sim tick p95 budget <= ${SIM_TICK_P95_BUDGET_MS} ms: ${verdict}`);

      const loadedEnd = saveLoadRoundTrip(state);
      const reloadedEnd = assertContinuesAfterLoad(loadedEnd, END_DAY);
      // The loaded game continues deterministically: one more day on both sides matches.
      tickMany(sim, SETTINGS.ticksPerDay);
      expect(sim.state.day).toBe(END_DAY + 1);
      expect(JSON.stringify(reloadedEnd.state.rivals)).toBe(JSON.stringify(sim.state.rivals));
      expect(JSON.stringify(reloadedEnd.state.rivalMarket)).toBe(
        JSON.stringify(sim.state.rivalMarket),
      );
      expect(JSON.stringify(reloadedEnd.state.scenarioRun)).toBe(
        JSON.stringify(sim.state.scenarioRun),
      );
    } finally {
      storage.restore();
    }
  }, 300_000);
});
