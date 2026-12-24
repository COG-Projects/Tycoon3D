import { describe, expect, test } from 'bun:test';
import { COSTS, ECONOMY } from '../../src/data/costs';
import { getIndustryType, type IndustryType } from '../../src/data/industries';
import type { Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { getTruckType } from '../../src/data/truckTypes';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { VEHICLE_STAT_RULES } from '../../src/data/vehicles/stats';
import { hasSave, loadGame, saveGame } from '../../src/save';
import {
  ageLot,
  cargoValueFactor,
  isLotSpoiled,
  loadLots,
  saveLots,
  spoilTicksFor,
} from '../../src/sim/cargo/lots';
import { calculatePayment, tripTotals } from '../../src/sim/cargo/payments';
import { getSimCargo } from '../../src/sim/cargo/types';
import {
  accrueDailyInterest,
  borrowLoan,
  checkBorrowLoan,
  getLoan,
  getLoans,
  LOAN_RULES,
  repayLoan,
  validateLoans,
} from '../../src/sim/economy/loans';
import {
  getBaseSpeed,
  getClimbGrade,
  getEffectiveSpeed,
  getHillSpeedFactor,
} from '../../src/sim/fleet/stats';
import { runHeadless } from '../../src/sim/headless';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { IndustryState, TileCoord } from '../../src/sim/types';

const SEED = 1;
const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeRun(sim: Simulation, length: number): TileCoord[] {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x + length <= sim.size; x++) {
      const tiles: TileCoord[] = [];
      let ok = true;
      for (let k = 0; k < length; k++) {
        if (!isFreeLand(sim, x + k, y)) {
          ok = false;
          break;
        }
        tiles.push({ x: x + k, y });
      }
      if (ok) return tiles;
    }
  }
  throw new Error('No free land run found');
}

interface StopSpot {
  stationTile: TileCoord;
  entry: TileCoord;
  orientation: Orientation;
  industry: IndustryState;
  type: IndustryType;
}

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

function findStopSpot(sim: Simulation, producerOnly: boolean): StopSpot {
  for (const spot of findStopSpots(sim)) {
    if (producerOnly && (spot.type.kind !== 'producer' || !spot.type.outputCargoId)) continue;
    return spot;
  }
  throw new Error('No stop spot found');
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

interface RoutePlan {
  producer: StopSpot;
  buyer: StopSpot;
  road: TileCoord[];
}

// Shortest affordable producer -> buyer truck route on the generated world.
function buildRoutePlan(sim: Simulation): RoutePlan {
  const spots = findStopSpots(sim);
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
  if (!best) throw new Error('No producer-to-buyer route found');
  return best;
}

function setupRoute(sim: Simulation): RoutePlan {
  const route = buildRoutePlan(sim);
  for (const spot of [route.producer, route.buyer]) {
    const built = sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation);
    if (!built.ok) throw new Error(`Station build failed: ${built.error}`);
  }
  for (const tile of route.road) {
    const built = sim.buildRoad(tile.x, tile.y);
    if (!built.ok) throw new Error(`Road build failed: ${built.error}`);
  }
  const truck = sim.buyTruck(route.producer.entry.x, route.producer.entry.y);
  if (!truck.ok) throw new Error(`Truck purchase failed: ${truck.error}`);
  const first = sim.addOrderAt(route.producer.stationTile.x, route.producer.stationTile.y);
  if (!first.ok) throw new Error(`Producer order failed: ${first.error}`);
  const second = sim.addOrderAt(route.buyer.stationTile.x, route.buyer.stationTile.y);
  if (!second.ok) throw new Error(`Buyer order failed: ${second.error}`);
  return route;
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

describe('QA-002 sim regression suite', () => {
  test('roads: build lines, charge money, reject blocked tiles and remove without refund', () => {
    const sim = Simulation.newGame(SEED);
    const run = findFreeRun(sim, 4);
    const from = run[0];
    const to = run[3];
    const plan = sim.checkRoadLine(from, to, 'build');
    expect(plan.ok).toBe(true);
    expect(plan.tiles).toEqual(run);
    expect(plan.cost).toBe(4 * COSTS.roadPerTile);

    const moneyBefore = sim.state.money;
    const roadsBefore = sim.roadVersion;
    const graphBefore = sim.graphVersion;
    expect(sim.buildRoadLine(from, to).ok).toBe(true);
    for (const tile of run) expect(sim.hasRoad(tile.x, tile.y)).toBe(true);
    expect(sim.state.money).toBe(moneyBefore - plan.cost);
    expect(sim.state.buildSpend).toBe(plan.cost);
    expect(sim.roadVersion).toBeGreaterThan(roadsBefore);
    expect(sim.graphVersion).toBeGreaterThan(graphBefore);

    // Water, existing roads and town buildings reject road builds without a charge.
    const water = sim.state.heights.findIndex((h) => h === 0);
    expect(sim.checkRoad(water % sim.size, (water / sim.size) | 0).ok).toBe(false);
    const occupied = sim.checkRoad(run[0].x, run[0].y);
    expect(occupied.ok).toBe(false);
    expect(occupied.error).toBe('There is already a road here.');
    const townTile = sim.state.towns[0].buildings[0].tile;
    expect(sim.checkRoad(townTile.x, townTile.y).ok).toBe(false);
    const moneyAfter = sim.state.money;
    expect(sim.buildRoad(water % sim.size, (water / sim.size) | 0).ok).toBe(false);
    expect(sim.state.money).toBe(moneyAfter);

    // Removing refunds nothing and bumps the road version.
    const versionsBeforeRemove = sim.roadVersion;
    expect(sim.removeRoadLine(from, to).ok).toBe(true);
    for (const tile of run) expect(sim.hasRoad(tile.x, tile.y)).toBe(false);
    expect(sim.state.money).toBe(moneyAfter);
    expect(sim.roadVersion).toBeGreaterThan(versionsBeforeRemove);
    expect(sim.removeRoadLine(from, to).ok).toBe(false);

    // A second free tile can be bulldozed after building.
    const other = findFreeRun(sim, 1)[0];
    expect(sim.buildRoad(other.x, other.y).ok).toBe(true);
    expect(sim.bulldoze(other.x, other.y).ok).toBe(true);
    expect(sim.hasRoad(other.x, other.y)).toBe(false);
  });

  test('ramps: height steps give climb grades and hill power changes speed on grades', () => {
    const small = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck');
    const box = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'box_truck');
    expect(small).toBeDefined();
    expect(box).toBeDefined();
    if (!small || !box) return;

    // Flat and downhill edges have grade 0. A ramp is a rising height step.
    expect(getClimbGrade(1, 1)).toBe(0);
    expect(getClimbGrade(2, 1)).toBe(0);
    expect(getClimbGrade(1, 2)).toBe(1);
    const step = VEHICLE_STAT_RULES.heightStepsPerGrade;
    expect(getClimbGrade(1, 1 + step * 2)).toBe(2);
    const rampGrade = getClimbGrade(1, 1 + step * 4);
    expect(rampGrade).toBe(4);

    // A grade within the hill rating keeps full speed; a steeper ramp slows the truck.
    expect(getHillSpeedFactor(small, 0)).toBe(1);
    expect(getHillSpeedFactor(small, small.hill)).toBe(1);
    const factor = getHillSpeedFactor(small, rampGrade);
    expect(factor).toBeLessThan(1);
    expect(factor).toBeGreaterThanOrEqual(VEHICLE_STAT_RULES.minHillSpeedFactor);
    expect(getEffectiveSpeed(small, 0)).toBeCloseTo(getBaseSpeed(small), 9);
    expect(getEffectiveSpeed(small, rampGrade)).toBeCloseTo(getBaseSpeed(small) * factor, 9);
    expect(getEffectiveSpeed(small, rampGrade)).toBeLessThan(getBaseSpeed(small));

    // More hill power keeps more speed on the same ramp; very steep ramps hit the floor.
    expect(getEffectiveSpeed(box, rampGrade)).toBeGreaterThan(getEffectiveSpeed(small, rampGrade));
    expect(getHillSpeedFactor(small, 100)).toBe(VEHICLE_STAT_RULES.minHillSpeedFactor);
    expect(getEffectiveSpeed(small, 100)).toBeCloseTo(
      getBaseSpeed(small) * VEHICLE_STAT_RULES.minHillSpeedFactor,
      9,
    );
  });

  test('orders: add, edit, move, remove, clear, ghost and rebuild a stop order', () => {
    const sim = Simulation.newGame(SEED);
    const spot = findStopSpot(sim, false);
    expect(sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation).ok).toBe(true);
    expect(sim.buildRoad(spot.entry.x, spot.entry.y).ok).toBe(true);
    expect(sim.buyTruck(spot.entry.x, spot.entry.y).ok).toBe(true);
    const station = sim.stationAt(spot.stationTile.x, spot.stationTile.y);
    expect(station).not.toBeNull();
    if (!station) return;
    expect(station.industryId).toBe(spot.industry.id);

    expect(sim.addOrderAt(spot.stationTile.x, spot.stationTile.y).ok).toBe(true);
    expect(sim.addOrderAt(spot.entry.x, spot.entry.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    expect(truck.orders).toHaveLength(2);
    expect(truck.orders[0].stopId).toBe(station.id);
    expect(truck.orders[0].status).toBe('active');
    expect(truck.orders[0].load).toBe('load');
    const firstId = truck.orders[0].id;
    const secondId = truck.orders[1].id;
    expect(truck.currentOrder).toBe(0);
    expect(truck.orders[truck.currentOrder].id).toBe(firstId);

    // Load toggles and setting a full load.
    expect(sim.toggleOrderLoad(0).ok).toBe(true);
    expect(truck.orders[0].load).toBe('full');
    expect(sim.toggleOrderLoad(0).ok).toBe(true);
    expect(truck.orders[0].load).toBe('load');
    expect(sim.setOrderLoad(1, 'full').ok).toBe(true);
    expect(truck.orders[1].load).toBe('full');

    // Move keeps the current order selected and rejects edge moves.
    expect(sim.moveOrder(0, 1).ok).toBe(true);
    expect(truck.orders[0].id).toBe(secondId);
    expect(truck.orders[1].id).toBe(firstId);
    expect(truck.currentOrder).toBe(1);
    expect(truck.orders[truck.currentOrder].id).toBe(firstId);
    expect(sim.moveOrder(0, -1).ok).toBe(false);
    expect(sim.moveOrder(1, 1).ok).toBe(false);

    // Remove the current order and clear the rest.
    expect(sim.removeOrder(1).ok).toBe(true);
    expect(truck.orders).toHaveLength(1);
    expect(truck.orders[0].id).toBe(secondId);
    expect(truck.currentOrder).toBe(0);
    expect(sim.removeOrder(5).error).toBe('No such order.');
    sim.clearOrders();
    expect(truck.orders).toEqual([]);
    expect(truck.currentOrder).toBe(-1);
    expect(truck.status).toBe('idle');

    // A bulldozed stop turns the order into a ghost; rebuilding it restores the order.
    expect(sim.addOrderAt(spot.stationTile.x, spot.stationTile.y).ok).toBe(true);
    expect(truck.orders).toHaveLength(1);
    expect(sim.bulldoze(spot.stationTile.x, spot.stationTile.y).ok).toBe(true);
    expect(truck.orders[0].status).toBe('ghost');
    expect(truck.orders[0].ghostTicks).toBe(SETTINGS.ghostGraceTicks);
    expect(truck.alert).toMatch(/Stop removed/);
    expect(sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation).ok).toBe(true);
    expect(truck.orders[0].status).toBe('active');
    expect(truck.orders[0].ghostTicks).toBe(0);
    expect(truck.alert).toBeNull();

    // Order actions fail cleanly without a truck.
    const empty = Simulation.newGame(SEED);
    expect(empty.addOrderAt(spot.stationTile.x, spot.stationTile.y).error).toBe('Buy a truck first.');
    expect(empty.removeOrder(0).ok).toBe(false);
    expect(empty.moveOrder(0, 1).ok).toBe(false);
    expect(empty.toggleOrderLoad(0).ok).toBe(false);
    empty.clearOrders();
  });

  test('cargo: trucks load from a producer stop and cargo lots age, spoil and save', () => {
    const sim = Simulation.newGame(SEED);
    const spot = findStopSpot(sim, true);
    expect(spot.type.outputCargoId).not.toBeNull();
    if (!spot.type.outputCargoId) return;
    expect(sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation).ok).toBe(true);
    expect(sim.buildRoad(spot.entry.x, spot.entry.y).ok).toBe(true);
    expect(sim.buyTruck(spot.entry.x, spot.entry.y).ok).toBe(true);
    expect(sim.addOrderAt(spot.stationTile.x, spot.stationTile.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const capacity = getTruckType(truck.typeId).capacity;
    const station = sim.stationAt(spot.stationTile.x, spot.stationTile.y);
    expect(station).not.toBeNull();

    sim.tick();
    expect(truck.cargo).not.toBeNull();
    if (!truck.cargo) return;
    expect(truck.cargo.typeId).toBe(spot.type.outputCargoId);
    expect(truck.cargo.amount).toBeGreaterThan(0);
    expect(truck.cargo.amount).toBeLessThanOrEqual(capacity);
    expect(station?.waiting ?? 0).toBeGreaterThanOrEqual(0);

    // Cargo age profile: fresh cargo pays full value and spoils at its spoil age.
    const cargoId = spot.type.outputCargoId;
    const spoilTicks = spoilTicksFor(cargoId);
    expect(cargoValueFactor(cargoId, 0)).toBe(1);
    expect(cargoValueFactor(cargoId, spoilTicks)).toBe(0);
    const lot = {
      id: 1,
      cargoId,
      amount: 4,
      ageTicks: 0,
      sourceId: spot.industry.id,
      stopId: station ? station.id : spot.industry.id,
      ownerCompanyId: null,
    };
    expect(isLotSpoiled(lot)).toBe(false);
    expect(isLotSpoiled({ ...lot, ageTicks: spoilTicks })).toBe(true);
    const aged = ageLot(lot, 1);
    expect(aged).not.toBeNull();
    expect(aged?.ageTicks).toBe(1);
    expect(ageLot(lot, spoilTicks)).toBeNull();
    expect(loadLots(saveLots([lot]))).toEqual([lot]);
  });

  test('payments: cargo payment formula and real delivery payment accounting', () => {
    const small = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck');
    expect(small).toBeDefined();
    if (!small) return;
    const vehicle = { transport: 'truck' as const, unitTypes: [small] };
    expect(getSimCargo('grain').id).toBe('grain');

    const onTime = calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 10,
      vehicle,
    });
    const late = calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 100_000,
      vehicle,
    });
    expect(onTime.payment).toBeGreaterThan(0);
    expect(onTime.suitable).toBe(true);
    expect(onTime.classMultiplier).toBeGreaterThan(0);
    expect(onTime.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 9);
    expect(late.timeFactor).toBeCloseTo(ECONOMY.timeFactorMin, 9);
    expect(late.payment).toBeLessThanOrEqual(onTime.payment);
    expect(late.payment).toBeGreaterThan(0);
    expect(calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 10,
      vehicle,
    })).toEqual(onTime);
    expect(
      tripTotals(
        [
          { distanceTiles: 10, tripTicks: 20 },
          { distanceTiles: 5, tripTicks: 10 },
        ],
        5,
      ),
    ).toEqual({ distanceTiles: 15, tripTicks: 35 });

    // Real producer -> buyer route: cargo loads, delivers, pays and charges running cost.
    const sim = Simulation.newGame(SEED);
    const route = setupRoute(sim);
    expect(route.road.length).toBeGreaterThan(0);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const moneyBefore = sim.state.money;
    let sawCargo = false;
    let ticks = 0;
    while (ticks < 4000 && truck.trips === 0) {
      sim.tick();
      ticks += 1;
      if (truck.cargo) sawCargo = true;
    }
    expect(ticks).toBeLessThan(4000);
    expect(sawCargo).toBe(true);
    expect(truck.trips).toBeGreaterThan(0);
    expect(truck.incomeTotal).toBeGreaterThan(0);
    // Daily road upkeep is charged once per game day rollover and booked as one
    // maintenance ledger entry per day (ECO-025).
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), sim.state.day);
    const upkeepLines = sim.state.ledger.filter((entry) => entry.category === 'maintenance');
    expect(upkeepLines.length).toBe(sim.state.day);
    expect(upkeepLines.every((entry) => entry.refId === null && entry.amount < 0)).toBe(true);
    const cents = (value: number): number => Math.round(value * 100) / 100;
    expect(cents(upkeepLines.reduce((sum, entry) => sum + entry.amount, 0))).toBe(cents(-upkeep));
    expect(cents(sim.state.money)).toBe(cents(moneyBefore + truck.incomeTotal - truck.runningCostTotal - upkeep));
  });

  test('loans: borrow limits, daily interest, repayments, ledger and validation', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    expect(state.money).toBe(SETTINGS.startingMoney);
    expect(state.company.debt).toBe(0);
    expect(checkBorrowLoan(state, { amount: LOAN_RULES.minLoan - 1 }).ok).toBe(false);
    expect(checkBorrowLoan(state, { amount: LOAN_RULES.maxLoan + 1 }).ok).toBe(false);
    expect(checkBorrowLoan(state, { amount: 2000 })).toEqual({ ok: true, amount: 2000 });

    const borrowed = borrowLoan(state, { amount: 2000 });
    expect(borrowed.ok).toBe(true);
    expect(borrowed.loan).toBeDefined();
    const loan = borrowed.loan!;
    expect(getLoans(state)).toEqual([loan]);
    expect(getLoan(state, loan.id)).toEqual(loan);
    expect(loan.balance).toBe(2000);
    expect(loan.interestPaid).toBe(0);
    expect(state.money).toBe(SETTINGS.startingMoney + 2000);
    expect(state.company.debt).toBe(2000);
    expect(state.ledger.at(-1)?.category).toBe('loan_received');

    // Two real game days pass, then daily interest is charged once for both days.
    for (let k = 0; k < SETTINGS.ticksPerDay * 2; k++) sim.tick();
    expect(state.day).toBe(2);
    const accrual = accrueDailyInterest(state);
    expect(accrual.charges).toEqual([{ loanId: loan.id, days: 2, amount: 4 }]);
    expect(accrual.totalInterest).toBe(4);
    expect(loan.interestPaid).toBe(4);
    expect(loan.lastInterestDay).toBe(2);
    expect(state.money).toBe(SETTINGS.startingMoney + 2000 - 4);
    expect(state.ledger.at(-1)?.category).toBe('loan_interest');
    expect(accrueDailyInterest(state).totalInterest).toBe(0);

    // Partial repayment, then full repayment closes the loan and clears company debt.
    expect(repayLoan(state, { loanId: loan.id, amount: 500 }).ok).toBe(true);
    expect(loan.balance).toBe(1500);
    expect(loan.principalRepaid).toBe(500);
    expect(state.company.debt).toBe(1500);
    expect(repayLoan(state, { loanId: loan.id, amount: 1500 }).ok).toBe(true);
    expect(loan.balance).toBe(0);
    expect(loan.status).toBe('paid');
    expect(loan.closedDay).toBe(2);
    expect(state.company.debt).toBe(0);
    expect(state.money).toBe(SETTINGS.startingMoney - 4);
    expect(repayLoan(state, { loanId: loan.id, amount: 1 }).ok).toBe(false);
    expect(state.ledger.map((entry) => entry.category)).toEqual([
      'loan_received',
      'loan_interest',
      'loan_repayment',
      'loan_repayment',
    ]);
    expect(validateLoans(state)).toEqual([]);
    const tampered = JSON.parse(JSON.stringify(state));
    tampered.company.debt = 1;
    expect(validateLoans(tampered).length).toBeGreaterThan(0);
  });

  test('save and load: played game with orders and loan round-trips, corrupt saves fail cleanly', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const spot = findStopSpot(sim, false);
      expect(sim.buildStation(spot.stationTile.x, spot.stationTile.y, spot.orientation).ok).toBe(true);
      expect(sim.buildRoad(spot.entry.x, spot.entry.y).ok).toBe(true);
      expect(sim.buyTruck(spot.entry.x, spot.entry.y).ok).toBe(true);
      expect(sim.addOrderAt(spot.stationTile.x, spot.stationTile.y).ok).toBe(true);
      const borrowed = borrowLoan(sim.state, { amount: 2000 });
      expect(borrowed.ok).toBe(true);
      for (let k = 0; k < 5; k++) sim.tick();

      const truck = sim.state.truck;
      expect(truck).not.toBeNull();
      expect(truck?.orders.length).toBe(1);
      expect(sim.state.roads.some((road) => road)).toBe(true);
      expect(hasSave()).toBe(false);
      const key = `tycoon3d.save.v${SAVE_VERSION}`;
      expect(saveGame(sim.state).ok).toBe(true);
      expect(hasSave()).toBe(true);
      expect(storage.store.has(key)).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const originalJson = JSON.stringify(sim.state);
      expect(JSON.stringify(loaded.state)).toBe(originalJson);
      expect(loaded.state.version).toBe(SAVE_VERSION);
      expect(loaded.state.roads).toEqual(sim.state.roads);
      expect(loaded.state.truck?.orders).toEqual(truck?.orders);
      expect(getLoan(loaded.state, borrowed.loan!.id)).toEqual(borrowed.loan!);
      expect(validateLoans(loaded.state)).toEqual([]);

      // A loaded simulation keeps ticking in step with the original.
      const restored = Simulation.newGame(SEED);
      restored.loadState(loaded.state);
      for (let k = 0; k < 25; k++) {
        sim.tick();
        restored.tick();
      }
      expect(restored.state).toEqual(sim.state);

      // Corrupt, truncated and missing saves fail without throwing.
      storage.store.delete(key);
      expect(loadGame()).toEqual({ ok: false, error: 'No saved game found.' });
      storage.store.set(key, '{not json');
      expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
      storage.store.set(key, originalJson.slice(0, Math.floor(originalJson.length / 2)));
      expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
      storage.store.set(key, JSON.stringify({ ...sim.state, version: SAVE_VERSION + 1 }));
      expect(loadGame()).toEqual({ ok: false, error: 'Saved game is not valid.' });
    } finally {
      storage.restore();
    }
  });

  test('headless runner reproduces a fixed 5-year summary', () => {
    const first = runHeadless({ seed: 1, years: 5, trucks: 1 });
    const second = runHeadless({ seed: 1, years: 5, trucks: 1 });
    // ECO-025: the 25 road tiles of the route pay $1.25 daily upkeep over 1,825 days
    // ($2,281.25), so the fixed ending cash includes the daily road upkeep charge.
    expect(first.summary).toEqual({
      seed: 1,
      years: 5,
      trucks: 1,
      ticks: 36_500,
      days: 1_825,
      money: 113_967.75,
      routes: 1,
      deliveries: 159,
      income: 78_299,
    });
    expect(second.summary).toEqual(first.summary);
    expect(first.timing.ticks).toBe(36_500);
    expect(second.timing.ticks).toBe(36_500);
  }, 30_000);
});

