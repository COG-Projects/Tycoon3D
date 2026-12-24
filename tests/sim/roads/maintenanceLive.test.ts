import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../../src/data/costs';
import { SETTINGS } from '../../../src/data/settings';
import { getTruckType } from '../../../src/data/truckTypes';
import { ledgerTotals, reconcileCash, validateLedger } from '../../../src/sim/economy/ledger';
import {
  ROAD_PAYBACK_WINDOW_MINUTES,
  calculateRoadUpkeepCost,
  estimateRoadPayback,
  getRoadPaybackWindow,
  getRoadSurfaceCounts,
  getRoadUpkeepCost,
} from '../../../src/sim/roads/maintenance';
import { Simulation } from '../../../src/sim/simulation';
import type { TileCoord } from '../../../src/sim/types';

// ECO-025: the live tick charges one game day of road upkeep on every day rollover through
// the ECO-022 helper, books one `maintenance` ledger expense per day and takes the cash from
// state.money. No roads or a zero charge means no money change and no ledger entry.

const SEED = 1;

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
  for (let x = 0; x < sim.size; x++) {
    for (let y = 0; y + length <= sim.size; y++) {
      const tiles: TileCoord[] = [];
      let ok = true;
      for (let k = 0; k < length; k++) {
        if (!isFreeLand(sim, x, y + k)) {
          ok = false;
          break;
        }
        tiles.push({ x, y: y + k });
      }
      if (ok) return tiles;
    }
  }
  throw new Error(`No free land run of ${length} tiles found`);
}

function buildRoadRun(sim: Simulation, length: number): TileCoord[] {
  const tiles = findFreeRun(sim, length);
  for (const tile of tiles) {
    const built = sim.buildRoad(tile.x, tile.y);
    if (!built.ok) throw new Error(`Road build failed: ${built.error}`);
  }
  return tiles;
}

function maintenanceLines(sim: Simulation) {
  return sim.state.ledger.filter((entry) => entry.category === 'maintenance');
}

describe('ECO-025 live road upkeep on day rollover', () => {
  test('live tick charges road upkeep once per day with one maintenance ledger entry', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const road = buildRoadRun(sim, 4);
    expect(road.length).toBe(4);
    const opening = state.money;
    const daily = calculateRoadUpkeepCost(getRoadSurfaceCounts(state), 1);
    expect(daily).toBe(getRoadUpkeepCost('dirt', 4));
    expect(daily).toBe(0.2);

    // One full day: one charge and one ledger entry with the negative amount.
    for (let k = 0; k < SETTINGS.ticksPerDay; k++) sim.tick();
    expect(state.day).toBe(1);
    expect(maintenanceLines(sim).length).toBe(1);
    expect(maintenanceLines(sim)[0]).toMatchObject({
      day: 1,
      category: 'maintenance',
      amount: -daily,
      refId: null,
    });
    expect(state.money).toBeCloseTo(opening - daily, 6);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);

    // Part of day 2 adds nothing; the next rollover adds exactly one more entry.
    for (let k = 0; k < 5; k++) sim.tick();
    expect(state.day).toBe(1);
    expect(maintenanceLines(sim).length).toBe(1);
    for (let k = 5; k < SETTINGS.ticksPerDay; k++) sim.tick();
    expect(state.day).toBe(2);
    expect(maintenanceLines(sim).length).toBe(2);
    expect(maintenanceLines(sim).map((entry) => entry.day)).toEqual([1, 2]);
    expect(maintenanceLines(sim).every((entry) => entry.amount === -daily)).toBe(true);
    expect(state.money).toBeCloseTo(opening - 2 * daily, 6);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(ledgerTotals(state.ledger).expenses).toBeCloseTo(2 * daily, 6);
  });

  test('an 18-tile dirt lane is charged daily in the live tick and stays inside the 5-15 minute payback window', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const lane = buildRoadRun(sim, 18);
    expect(lane.length).toBe(18);
    const opening = state.money;
    const daily = calculateRoadUpkeepCost(getRoadSurfaceCounts(state), 1);
    expect(daily).toBe(getRoadUpkeepCost('dirt', 18));
    expect(daily).toBe(0.9);

    const days = 5;
    for (let k = 0; k < SETTINGS.ticksPerDay * days; k++) sim.tick();
    expect(state.day).toBe(days);
    const lines = maintenanceLines(sim);
    expect(lines.length).toBe(days);
    expect(lines.every((entry) => entry.amount === -daily && entry.refId === null)).toBe(true);
    const liveDailyUpkeep = Math.round(-lines[0]!.amount * 100) / 100;
    expect(liveDailyUpkeep).toBe(0.9);
    expect(state.money).toBeCloseTo(opening - days * daily, 6);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);

    // Feed the live daily upkeep into the payback helper with a small truck on the lane.
    const truck = getTruckType('small_truck');
    const upfrontCost = truck.purchaseCost + lane.length * COSTS.roadPerTile;
    expect(upfrontCost).toBe(6_600);
    const quote = estimateRoadPayback({
      upfrontCost,
      revenuePerDay: 45,
      runningCostPerDay: 2,
      roadTiles: lane.length,
      surface: 'dirt',
    });
    expect(quote.upkeepPerDay).toBe(liveDailyUpkeep);
    expect(quote.dailyRunningCost).toBe(2 + liveDailyUpkeep);
    expect(quote.paybackWindow).toBe('within');
    expect(getRoadPaybackWindow(quote.paybackMinutes)).toBe('within');
    if (quote.paybackMinutes === null) throw new Error('Expected a payback time');
    expect(quote.paybackMinutes).toBeGreaterThanOrEqual(ROAD_PAYBACK_WINDOW_MINUTES.min);
    expect(quote.paybackMinutes).toBeLessThanOrEqual(ROAD_PAYBACK_WINDOW_MINUTES.max);
    expect(quote.paybackDays).toBeCloseTo(upfrontCost / (45 - (2 + liveDailyUpkeep)), 10);
  });

  test('a map with no roads has no upkeep charge and no maintenance ledger entry', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    expect(state.roads.every((road) => road === false)).toBe(true);
    for (let k = 0; k < SETTINGS.ticksPerDay * 3; k++) sim.tick();
    expect(state.day).toBe(3);
    expect(maintenanceLines(sim).length).toBe(0);
    expect(state.ledger.length).toBe(0);
    expect(state.money).toBe(opening);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
  });
});
