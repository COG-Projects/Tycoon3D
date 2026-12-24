import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { getRoadUpkeepCost } from '../../src/sim/roads/maintenance';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 9917;

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

// A free land tile with a free land tile directly north of it (for a north-facing depot).
function findSpotWithNorth(sim: Simulation, skip?: TileCoord): { tile: TileCoord; north: TileCoord } {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (skip && skip.x === x && skip.y === y) continue;
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      return { tile: { x, y }, north: { x, y: y - 1 } };
    }
  }
  throw new Error('No free spot found');
}

function findFreeTile(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

describe('Simulation truck buying and running costs', () => {
  test('buys a truck on a road tile and charges the purchase cost', () => {
    const sim = Simulation.newGame(SEED);
    const tile = findFreeTile(sim);
    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    const before = sim.state.money;
    const type = getTruckType(SETTINGS.defaultTruckTypeId);

    expect(sim.checkBuyTruck(tile.x, tile.y).ok).toBe(true);
    expect(sim.buyTruck(tile.x, tile.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    expect(truck.id).toBe(1);
    expect(truck.name).toBe('Truck 1');
    expect(truck.typeId).toBe(type.id);
    expect(truck.tile).toEqual(tile);
    expect(truck.status).toBe('idle');
    expect(truck.orders).toEqual([]);
    expect(truck.currentOrder).toBe(-1);
    expect(truck.path).toEqual([]);
    expect(truck.cargo).toBeNull();
    expect(sim.state.money).toBe(before - type.purchaseCost);

    // Only one truck for now.
    const other = findFreeTile(sim);
    expect(sim.buildRoad(other.x, other.y).ok).toBe(true);
    const money = sim.state.money;
    const second = sim.buyTruck(other.x, other.y);
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already have a truck/i);
    expect(sim.state.money).toBe(money);
  });

  test('rejects buying a truck off-road, out of bounds or without enough money', () => {
    const sim = Simulation.newGame(SEED);
    const tile = findFreeTile(sim);
    const offRoad = sim.checkBuyTruck(tile.x, tile.y);
    expect(offRoad.ok).toBe(false);
    expect(offRoad.error).toBe('Buy a truck on a road tile or at a connected depot.');
    expect(sim.checkBuyTruck(-1, 0).error).toBe('Outside the map.');

    const water = sim.state.heights.findIndex((h) => h === 0);
    expect(sim.checkBuyTruck(water % sim.size, (water / sim.size) | 0).ok).toBe(false);

    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    const type = getTruckType(SETTINGS.defaultTruckTypeId);
    sim.state.money = type.purchaseCost - 1;
    const poor = sim.checkBuyTruck(tile.x, tile.y);
    expect(poor.ok).toBe(false);
    expect(poor.error).toBe('Not enough money for a truck.');
    expect(sim.buyTruck(tile.x, tile.y).ok).toBe(false);
    expect(sim.state.truck).toBeNull();
  });

  test('buys a truck at a connected depot and spawns it on the entry tile', () => {
    const sim = Simulation.newGame(SEED);
    const spot = findSpotWithNorth(sim);
    expect(sim.buildRoad(spot.north.x, spot.north.y).ok).toBe(true);
    expect(sim.buildDepot(spot.tile.x, spot.tile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(spot.tile.x, spot.tile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    expect(sim.isDepotActive(depot)).toBe(true);
    expect(sim.checkBuyTruck(depot.tile.x, depot.tile.y).ok).toBe(true);

    const before = sim.state.money;
    expect(sim.buyTruck(depot.tile.x, depot.tile.y).ok).toBe(true);
    const type = getTruckType(SETTINGS.defaultTruckTypeId);
    expect(sim.state.money).toBe(before - type.purchaseCost);
    expect(sim.state.truck?.tile).toEqual(spot.north);
  });

  test('an unconnected depot cannot sell a truck', () => {
    const sim = Simulation.newGame(SEED);
    const first = findSpotWithNorth(sim);
    const spot = findSpotWithNorth(sim, first.tile);
    expect(sim.buildDepot(spot.tile.x, spot.tile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(spot.tile.x, spot.tile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    expect(sim.isDepotActive(depot)).toBe(false);
    const check = sim.checkBuyTruck(depot.tile.x, depot.tile.y);
    expect(check.ok).toBe(false);
    expect(check.error).toMatch(/not connected/i);
    expect(sim.buyTruck(depot.tile.x, depot.tile.y).ok).toBe(false);
  });

  test('charges daily running cost and reports pose and profit numbers', () => {
    const sim = Simulation.newGame(SEED);
    const tile = findFreeTile(sim);
    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    expect(sim.buyTruck(tile.x, tile.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const type = getTruckType(truck.typeId);

    const moneyBefore = sim.state.money;
    for (let k = 0; k < SETTINGS.ticksPerDay; k++) sim.tick();
    expect(sim.state.day).toBe(1);
    const upkeep = getRoadUpkeepCost('dirt', 1);
    expect(upkeep).toBe(0.05);
    expect(sim.state.money).toBeCloseTo(moneyBefore - type.runningCostPerDay - upkeep, 6);
    expect(truck.runningCostTotal).toBe(type.runningCostPerDay);
    const upkeepLines = sim.state.ledger.filter((entry) => entry.category === 'maintenance');
    expect(upkeepLines.length).toBe(1);
    expect(upkeepLines[0]).toMatchObject({ day: 1, category: 'maintenance', amount: -upkeep, refId: null });
    expect(truck.ticksActive).toBe(SETTINGS.ticksPerDay);

    const pose = sim.getTruckPose();
    expect(pose).not.toBeNull();
    if (pose) {
      expect(pose.x).toBe(tile.x);
      expect(pose.y).toBe(tile.y);
      expect(pose.progress).toBe(0);
      expect(pose.from).toEqual(tile);
      expect(pose.to).toEqual(tile);
    }

    const profit = sim.getTruckProfit(truck);
    const ticksPerMinute = SETTINGS.ticksPerSecond * 60;
    const expectedPerMinute = (type.runningCostPerDay * ticksPerMinute) / SETTINGS.ticksPerDay;
    expect(profit.trips).toBe(0);
    expect(profit.incomePerTrip).toBeNull();
    expect(profit.runningCostPerMinute).toBeCloseTo(expectedPerMinute, 6);
    expect(profit.incomePerMinute).toBe(0);
    expect(profit.netPerMinute).toBeCloseTo(-expectedPerMinute, 6);
    expect(profit.investedTotal).toBe(type.purchaseCost + sim.state.buildSpend);
    expect(profit.investedTotal).toBe(type.purchaseCost + COSTS.roadPerTile);
    expect(profit.paybackMinutes).toBeNull();
    expect(profit.paidBack).toBe(false);
  });
});
