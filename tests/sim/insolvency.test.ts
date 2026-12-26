import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { recordDeliveryIncome } from '../../src/sim/economy/ledger';
import {
  addVehicle,
  findTruckMirror,
  getFleetFromGameState,
  getLiveTruckView,
} from '../../src/sim/fleet/state';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { Simulation } from '../../src/sim/simulation';

// ECO-011 insolvency rule: daily costs stop at zero; there is no forced sale.
// - On the day rollover, a vehicle's daily running cost charge is capped at the cash on hand
//   (charge = min(cost, max(0, money))) and only that amount is added to runningCostTotal.
// - Road upkeep is capped the same way, so daily costs never take cash below zero.
// - No day rollover removes a vehicle: the truck or fleet vehicle stays with zero cash and
//   with no depot.
// - The recovery path: new income adds to cash as usual, the next rollover charges the
//   normal daily cost from that cash, and more days never push cash below zero.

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

describe('ECO-011 insolvency rule: daily costs stop at zero', () => {
  test('an idle legacy truck with no depot and zero cash stays, cash stays at zero, and income restores normal charges', () => {
    const sim = Simulation.newGame(42);
    const spot = freeLandSpot(sim);
    expect(sim.buildRoad(spot.x, spot.y)).toEqual({ ok: true });
    expect(sim.buyTruck(spot.x, spot.y)).toEqual({ ok: true });
    const mirror = findTruckMirror(sim.state);
    const view = getLiveTruckView(sim.state);
    expect(mirror).not.toBeNull();
    expect(view).not.toBeNull();
    if (!mirror || !view) return;
    // No depot exists: the truck cannot be sold through the normal depot sale action.
    expect(sim.state.depots).toHaveLength(0);
    const cost = getTruckType(view.typeId).runningCostPerDay;
    expect(cost).toBeGreaterThan(0);
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    expect(upkeep).toBeGreaterThan(0);
    const runningBefore = view.runningCostTotal;

    // Spend every dollar. Two days pass with no cash.
    sim.state.money = 0;
    const ledgerBefore = sim.state.ledger.length;
    tickDays(sim, 2);

    // Costs stop at zero: no charge, no upkeep entry and no vehicle sale.
    expect(sim.state.money).toBe(0);
    expect(sim.state.ledger).toHaveLength(ledgerBefore);
    expect(sim.state.ledger.some((entry) => entry.category === 'vehicle_sale')).toBe(false);
    // The truck is still there and no day rollover removed it.
    expect(sim.state.vehicles.some((vehicle) => vehicle.id === mirror.id)).toBe(true);
    expect(findTruckMirror(sim.state)?.id).toBe(mirror.id);
    const stillThere = getLiveTruckView(sim.state);
    expect(stillThere).not.toBeNull();
    expect(stillThere!.runningCostTotal).toBe(runningBefore);

    // The recovery path: income arrives and adds to cash as usual.
    recordDeliveryIncome(sim.state, { amount: 100, refId: mirror.id, note: 'Test delivery' });
    expect(sim.state.money).toBe(100);

    // The next rollover charges the normal running cost and road upkeep from that cash.
    tickDays(sim, 1);
    expect(sim.state.money).toBeCloseTo(100 - cost - upkeep, 6);
    const afterIncome = getLiveTruckView(sim.state);
    expect(afterIncome).not.toBeNull();
    expect(afterIncome!.runningCostTotal).toBeCloseTo(runningBefore + cost, 6);
    expect(sim.state.vehicles.some((vehicle) => vehicle.id === mirror.id)).toBe(true);

    // Small income that cannot cover the full cost is used without going negative.
    sim.state.money = 1;
    tickDays(sim, 1);
    expect(sim.state.money).toBe(0);
    const afterPartial = getLiveTruckView(sim.state);
    expect(afterPartial).not.toBeNull();
    expect(afterPartial!.runningCostTotal).toBeCloseTo(runningBefore + cost + 1, 6);

    // More days without income never take cash below zero and keep the truck.
    tickDays(sim, 3);
    expect(sim.state.money).toBe(0);
    expect(findTruckMirror(sim.state)?.id).toBe(mirror.id);
  });

  test('a fleet vehicle with no depot and zero cash stays, running costs stop at zero, and income restores normal charges', () => {
    const sim = Simulation.newGame(43);
    const spot = freeLandSpot(sim);
    const typeId = SETTINGS.defaultTruckTypeId;
    const cost = getTruckType(typeId).runningCostPerDay;
    expect(cost).toBeGreaterThan(0);
    const vehicle = addVehicle(
      getFleetFromGameState(sim.state),
      { name: 'Fleet Truck', transport: 'truck', typeId, tile: spot },
      () => sim.state.nextId++,
    );
    expect(getLiveTruckView(sim.state)).toBeNull();
    expect(sim.state.depots).toHaveLength(0);
    expect(sim.state.vehicles).toHaveLength(1);

    // Spend every dollar. Two days pass with no cash.
    sim.state.money = 0;
    const ledgerBefore = sim.state.ledger.length;
    tickDays(sim, 2);

    // Costs stop at zero: no charge, no ledger entry and no vehicle sale.
    expect(sim.state.money).toBe(0);
    expect(sim.state.ledger).toHaveLength(ledgerBefore);
    expect(sim.state.ledger.some((entry) => entry.category === 'vehicle_sale')).toBe(false);
    // The vehicle is still in the fleet and nothing was added to its running cost total.
    expect(sim.state.vehicles.some((v) => v.id === vehicle.id)).toBe(true);
    expect(vehicle.runningCostTotal).toBe(0);

    // The recovery path: income arrives and adds to cash as usual.
    recordDeliveryIncome(sim.state, { amount: 20, refId: vehicle.id, note: 'Test delivery' });
    expect(sim.state.money).toBe(20);

    // The next rollover charges the full daily running cost from that cash.
    tickDays(sim, 1);
    expect(sim.state.money).toBeCloseTo(20 - cost, 6);
    expect(vehicle.runningCostTotal).toBeCloseTo(cost, 6);
    expect(sim.state.vehicles.some((v) => v.id === vehicle.id)).toBe(true);

    // Cash below the daily cost: only the cash on hand is charged and added to the total.
    sim.state.money = 1;
    tickDays(sim, 1);
    expect(sim.state.money).toBe(0);
    expect(vehicle.runningCostTotal).toBeCloseTo(cost + 1, 6);
    expect(sim.state.vehicles.some((v) => v.id === vehicle.id)).toBe(true);

    // A paused vehicle pays half the daily cost when cash allows.
    vehicle.status = 'paused';
    sim.state.money = 100;
    tickDays(sim, 1);
    expect(sim.state.money).toBeCloseTo(100 - cost / 2, 6);
    expect(vehicle.runningCostTotal).toBeCloseTo(cost + 1 + cost / 2, 6);
    expect(sim.state.vehicles.some((v) => v.id === vehicle.id)).toBe(true);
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
