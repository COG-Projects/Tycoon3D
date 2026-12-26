import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { quoteVehicleResale } from '../../src/sim/economy/resale';
import { LIVE_VEHICLE_REGISTRY } from '../../src/sim/fleet/liveMovement';
import {
  addVehicle,
  findTruckMirror,
  getFleetFromGameState,
  getLiveTruckView,
} from '../../src/sim/fleet/state';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { Simulation } from '../../src/sim/simulation';

// ECO-011 insolvency rule: forced sale, with daily costs stopping at zero.
// - When cash cannot cover a vehicle's daily running cost, the vehicle is sold at its
//   wear-based resale value without needing a depot. The resale is credited to cash with one
//   vehicle_sale ledger entry, the vehicle leaves the fleet and its groups, and the running
//   cost is waived.
// - Road upkeep stops at zero, so daily costs never take cash below zero.
// The resale cash is the recovery path: the player can build and buy again instead of being
// stuck with negative cash that keeps draining and no way to earn.

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function freeLandSpot(sim: Simulation): { x: number; y: number } {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free land tile found.');
}

function tickDays(sim: Simulation, days: number): void {
  for (let k = 0; k < SETTINGS.ticksPerDay * days; k++) sim.tick();
}

describe('ECO-011 insolvency rule: forced sale with costs stopping at zero', () => {
  test('an idle truck with no depot is force-sold at resale value when cash hits zero and the cash is usable again', () => {
    const sim = Simulation.newGame(42);
    const spot = freeLandSpot(sim);
    expect(sim.buildRoad(spot.x, spot.y)).toEqual({ ok: true });
    expect(sim.buyTruck(spot.x, spot.y)).toEqual({ ok: true });
    const truck = getLiveTruckView(sim.state);
    const mirror = findTruckMirror(sim.state);
    expect(truck).not.toBeNull();
    expect(mirror).not.toBeNull();
    if (!truck || !mirror) return;
    // No depot exists, so the truck cannot be sold through the normal depot sale action.
    expect(sim.state.depots).toHaveLength(0);
    expect(getTruckType(truck.typeId).runningCostPerDay).toBeGreaterThan(0);
    const quote = quoteVehicleResale(mirror, LIVE_VEHICLE_REGISTRY);
    expect(quote.ok).toBe(true);
    if (!quote.ok) return;
    expect(quote.resale).toBeGreaterThan(0);

    // Spend every dollar. The truck is idle and there is no depot.
    sim.state.money = 0;
    const ledgerBefore = sim.state.ledger.length;

    // On the day rollover the running cost cannot be paid, so the truck is force-sold.
    tickDays(sim, 1);

    const entries = sim.state.ledger.slice(ledgerBefore);
    const sale = entries.find((entry) => entry.category === 'vehicle_sale');
    expect(sale).toMatchObject({
      category: 'vehicle_sale',
      amount: quote.resale,
      refId: mirror.id,
    });
    expect(getLiveTruckView(sim.state)).toBeNull();
    expect(findTruckMirror(sim.state)).toBeNull();
    expect(sim.state.vehicles).toHaveLength(0);
    // The unpaid running cost is not charged; the day's road upkeep is paid from the resale
    // instead of pushing cash negative.
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    expect(sim.state.money).toBeCloseTo(quote.resale - upkeep, 6);
    expect(sim.state.money).toBeGreaterThan(0);

    // The recovery path: the resale cash spends like any other cash.
    const nextSpot = freeLandSpot(sim);
    const beforeBuild = sim.state.money;
    expect(sim.buildRoad(nextSpot.x, nextSpot.y)).toEqual({ ok: true });
    expect(sim.state.money).toBeCloseTo(beforeBuild - 200, 6);

    // More days without a truck never take cash below zero.
    tickDays(sim, 2);
    expect(sim.state.money).toBeGreaterThanOrEqual(0);
  });

  test('a fleet vehicle that cannot pay its running cost is force-sold without a depot', () => {
    const sim = Simulation.newGame(43);
    const spot = freeLandSpot(sim);
    const typeId = SETTINGS.defaultTruckTypeId;
    const purchaseCost = getTruckType(typeId).purchaseCost;
    const vehicle = addVehicle(
      getFleetFromGameState(sim.state),
      { name: 'Fleet Truck', transport: 'truck', typeId, tile: spot },
      () => sim.state.nextId++,
    );
    expect(getLiveTruckView(sim.state)).toBeNull();
    expect(sim.state.depots).toHaveLength(0);
    expect(sim.state.vehicles).toHaveLength(1);
    sim.state.money = 0;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim, 1);

    expect(sim.state.vehicles).toHaveLength(0);
    const entries = sim.state.ledger.slice(ledgerBefore);
    expect(entries).toHaveLength(1);
    const sale = entries[0]!;
    expect(sale).toMatchObject({ category: 'vehicle_sale', refId: vehicle.id });
    expect(sale.amount).toBeGreaterThan(0);
    expect(sale.amount).toBeLessThanOrEqual(purchaseCost);
    // Cash equals the resale credit: the running cost was waived, not charged.
    expect(sim.state.money).toBe(sale.amount);
    // The recovered cash lets the player build again.
    expect(sim.buildRoad(spot.x, spot.y)).toEqual({ ok: true });
    expect(sim.state.money).toBeLessThan(sale.amount);
  });

  test('road upkeep stops at zero so daily costs never take cash below zero', () => {
    const sim = Simulation.newGame(44);
    const spot = freeLandSpot(sim);
    expect(sim.buildRoad(spot.x, spot.y)).toEqual({ ok: true });
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    expect(upkeep).toBeGreaterThan(0);
    sim.state.money = 0;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim, 3);

    expect(sim.state.day).toBe(3);
    expect(sim.state.money).toBe(0);
    expect(sim.state.ledger).toHaveLength(ledgerBefore);
  });

  test('a partly funded upkeep day charges only the cash on hand and keeps the ledger balanced', () => {
    const sim = Simulation.newGame(45);
    let built = 0;
    for (let y = 0; y < sim.size && built < 60; y++) {
      for (let x = 0; x < sim.size && built < 60; x++) {
        if (!isFreeLand(sim, x, y)) continue;
        if (!sim.buildRoad(x, y).ok) continue;
        built++;
      }
    }
    expect(built).toBe(60);
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    expect(upkeep).toBeGreaterThan(1);
    sim.state.money = 1;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim, 1);

    expect(sim.state.money).toBe(0);
    expect(sim.state.ledger).toHaveLength(ledgerBefore + 1);
    expect(sim.state.ledger.at(-1)).toMatchObject({ category: 'maintenance', amount: -1 });
  });
});
