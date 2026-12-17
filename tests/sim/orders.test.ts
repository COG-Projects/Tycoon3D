import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { getIndustryType } from '../../src/data/industries';
import { getTruckType } from '../../src/data/truckTypes';
import { Simulation } from '../../src/sim/simulation';
import type { IndustryState, StationState, TileCoord } from '../../src/sim/types';

const SEED = 31337;

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

interface StopSpot {
  stationTile: TileCoord;
  // North of the station tile. A north-facing stop (orientation 0) uses it as its entry tile.
  entryTile: TileCoord;
  industry: IndustryState;
}

function findStopSpot(sim: Simulation, wantProducer: boolean): StopSpot {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      if (!industry) continue;
      const type = getIndustryType(industry.typeId);
      if (wantProducer && type.kind !== 'producer') continue;
      return { stationTile: { x, y }, entryTile: { x, y: y - 1 }, industry };
    }
  }
  throw new Error('No stop spot found');
}

interface StopSetup extends StopSpot {
  station: StationState;
}

// Builds a north-facing stop next to an industry, a road on its entry tile and a truck on that road.
function setupStop(sim: Simulation, wantProducer: boolean): StopSetup {
  const spot = findStopSpot(sim, wantProducer);
  const built = sim.buildStation(spot.stationTile.x, spot.stationTile.y, 0);
  if (!built.ok) throw new Error(`buildStation failed: ${built.error}`);
  const road = sim.buildRoad(spot.entryTile.x, spot.entryTile.y);
  if (!road.ok) throw new Error(`buildRoad failed: ${road.error}`);
  const truck = sim.buyTruck(spot.entryTile.x, spot.entryTile.y);
  if (!truck.ok) throw new Error(`buyTruck failed: ${truck.error}`);
  const station = sim.stationAt(spot.stationTile.x, spot.stationTile.y);
  if (!station) throw new Error('Station missing after build');
  return { ...spot, station };
}

function findFreeTile(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

describe('Simulation orders', () => {
  test('adds orders at a stop and starts the truck toward it', () => {
    const sim = Simulation.newGame(SEED);
    const setup = setupStop(sim, false);
    const { station, stationTile, entryTile } = setup;
    expect(station.industryId).toBe(setup.industry.id);
    expect(sim.addOrderAt(stationTile.x, stationTile.y).ok).toBe(true);

    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    expect(truck.orders.length).toBe(1);
    const first = truck.orders[0];
    expect(first.stopId).toBe(station.id);
    expect(first.tile).toEqual(stationTile);
    expect(first.load).toBe('load');
    expect(first.status).toBe('active');
    expect(first.ghostTicks).toBe(0);
    expect(first.id).toBeGreaterThan(0);
    expect(truck.currentOrder).toBe(0);
    // The truck already stands on the entry tile, so it arrives and starts its stop wait.
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellReason).toBe('dwell');
    expect(truck.dwellTicks).toBe(SETTINGS.stationDwellTicks);
    expect(truck.alert).toBeNull();

    // Clicking the road entry tile also finds the stop and adds a second order.
    expect(sim.addOrderAt(entryTile.x, entryTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(2);
    const secondId = truck.orders[1].id;
    expect(truck.orders[1].stopId).toBe(station.id);
    expect(secondId).toBeGreaterThan(first.id);

    // Load rules toggle between "load if available" and "full load".
    expect(sim.toggleOrderLoad(0).ok).toBe(true);
    expect(truck.orders[0].load).toBe('full');
    expect(sim.toggleOrderLoad(0).ok).toBe(true);
    expect(truck.orders[0].load).toBe('load');
    expect(sim.setOrderLoad(1, 'full').ok).toBe(true);
    expect(truck.orders[1].load).toBe('full');

    // Moving the current order keeps the truck pointed at the same order object.
    expect(sim.moveOrder(0, 1).ok).toBe(true);
    expect(truck.orders[0].id).toBe(secondId);
    expect(truck.orders[1].id).toBe(first.id);
    expect(truck.currentOrder).toBe(1);
    expect(truck.orders[truck.currentOrder].id).toBe(first.id);

    // Removing the current order moves the truck to the remaining order.
    expect(sim.removeOrder(1).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    expect(truck.orders[0].id).toBe(secondId);
    expect(truck.currentOrder).toBe(0);

    // Removing the last order stops the truck.
    expect(sim.removeOrder(0).ok).toBe(true);
    expect(truck.orders).toEqual([]);
    expect(truck.currentOrder).toBe(-1);
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBeNull();
    expect(truck.path).toEqual([]);
  });

  test('rejects order actions without a truck, a stop or a valid index and clears orders', () => {
    const sim = Simulation.newGame(SEED);
    const free = findFreeTile(sim);

    const noTruck = sim.addOrderAt(free.x, free.y);
    expect(noTruck.ok).toBe(false);
    expect(noTruck.error).toBe('Buy a truck first.');
    expect(sim.removeOrder(0).ok).toBe(false);
    expect(sim.moveOrder(0, 1).ok).toBe(false);
    expect(sim.toggleOrderLoad(0).ok).toBe(false);
    expect(sim.setOrderLoad(0, 'full').ok).toBe(false);
    sim.clearOrders(); // No truck: does nothing and does not throw.

    expect(sim.buildRoad(free.x, free.y).ok).toBe(true);
    expect(sim.buyTruck(free.x, free.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;

    const noStop = sim.addOrderAt(free.x, free.y);
    expect(noStop.ok).toBe(false);
    expect(noStop.error).toBe('Click a truck stop or its road entry tile to add an order.');
    expect(truck.orders).toEqual([]);

    expect(sim.removeOrder(0).error).toBe('No such order.');
    expect(sim.moveOrder(0, 1).error).toBe('Cannot move this order.');

    // A stop with no industry can still be an order target; the truck waits at it.
    let lonely: TileCoord | null = null;
    for (let y = 1; y < sim.size && !lonely; y++) {
      for (let x = 0; x < sim.size; x++) {
        if (!isFreeLand(sim, x, y)) continue;
        if (sim.adjacentIndustry(x, y)) continue;
        if (sim.isWater(x, y - 1)) {
          lonely = { x, y };
          break;
        }
      }
    }
    expect(lonely).not.toBeNull();
    if (!lonely) return;
    expect(sim.buildStation(lonely.x, lonely.y, 0).ok).toBe(true);
    expect(sim.addOrderAt(lonely.x, lonely.y).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    expect(truck.orders[0].status).toBe('active');
    expect(truck.currentOrder).toBe(0);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.alert).toMatch(/not connected/i);

    // Move a valid two-order list, then clear it.
    const free2 = findFreeTile(sim);
    const lonelier = { x: free2.x, y: free2.y };
    // Add a second order on the same stop by rebuilding? Simpler: add the same stop again.
    const st = sim.stationAt(lonely.x, lonely.y);
    expect(st).not.toBeNull();
    if (!st) return;
    expect(sim.addOrderAt(st.tile.x, st.tile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(2);
    expect(sim.moveOrder(1, -1).ok).toBe(true);
    expect(sim.moveOrder(0, -1).ok).toBe(false);
    expect(sim.moveOrder(1, 1).ok).toBe(false);
    sim.clearOrders();
    expect(truck.orders).toEqual([]);
    expect(truck.currentOrder).toBe(-1);
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBeNull();
    void lonelier;
  });

  test('a removed stop turns its orders into ghosts, and a rebuilt stop takes them back', () => {
    const sim = Simulation.newGame(SEED);
    const setup = setupStop(sim, false);
    const { station, stationTile } = setup;
    expect(sim.addOrderAt(stationTile.x, stationTile.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const order = truck.orders[0];
    const oldStopId = station.id;

    expect(sim.bulldoze(stationTile.x, stationTile.y).ok).toBe(true);
    expect(sim.stationAt(stationTile.x, stationTile.y)).toBeNull();
    expect(order.status).toBe('ghost');
    expect(order.ghostTicks).toBe(SETTINGS.ghostGraceTicks);
    expect(order.stopId).toBe(oldStopId);
    expect(truck.status).toBe('waitingForRoute');
    expect(truck.alert).toMatch(/Stop removed/);

    // Many ticks of ghost time do not harm a truck that keeps waiting.
    sim.tick();
    expect(order.status).toBe('ghost');
    expect(order.ghostTicks).toBe(SETTINGS.ghostGraceTicks - 1);

    // A rebuild on the same tile gives the order a live stop again.
    expect(sim.buildStation(stationTile.x, stationTile.y, 0).ok).toBe(true);
    const rebuilt = sim.stationAt(stationTile.x, stationTile.y);
    expect(rebuilt).not.toBeNull();
    if (!rebuilt) return;
    expect(rebuilt.id).toBeGreaterThan(oldStopId);
    expect(order.status).toBe('active');
    expect(order.ghostTicks).toBe(0);
    expect(order.stopId).toBe(rebuilt.id);
    expect(truck.status).toBe('dwelling');
    expect(truck.alert).toBeNull();
  });

  test('a ghost order expires after its grace time and stops the truck', () => {
    const sim = Simulation.newGame(SEED);
    const setup = setupStop(sim, false);
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    expect(sim.bulldoze(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    const order = truck.orders[0];

    for (let k = 0; k < SETTINGS.ghostGraceTicks - 1; k++) sim.tick();
    expect(order.status).toBe('ghost');
    expect(order.ghostTicks).toBe(1);
    expect(truck.status).toBe('waitingForRoute');

    sim.tick();
    expect(order.status).toBe('invalid');
    expect(order.ghostTicks).toBe(0);
    expect(truck.status).toBe('idle');
    expect(truck.currentOrder).toBe(-1);
    expect(truck.alert).toMatch(/All orders are invalid/);
    expect(truck.path).toEqual([]);
  });

  test('a truck loads cargo at a producer stop while it waits there', () => {
    const sim = Simulation.newGame(SEED);
    const setup = setupStop(sim, true);
    const type = getIndustryType(setup.industry.typeId);
    expect(type.outputCargoId).not.toBeNull();
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const truckType = getTruckType(truck.typeId);

    sim.tick();
    expect(truck.cargo).not.toBeNull();
    if (!truck.cargo) return;
    expect(truck.cargo.typeId).toBe(type.outputCargoId as string);
    expect(truck.cargo.amount).toBeGreaterThan(0);
    expect(truck.cargo.amount).toBeLessThanOrEqual(truckType.capacity);
    expect(truck.alert).toBeNull();

    // Production keeps feeding the stop, so the truck keeps topping up without errors.
    for (let k = 0; k < 6; k++) sim.tick();
    expect(truck.cargo).not.toBeNull();
    if (truck.cargo) {
      expect(truck.cargo.amount).toBeGreaterThanOrEqual(1);
      expect(truck.cargo.amount).toBeLessThanOrEqual(truckType.capacity);
    }
    expect(truck.status === 'dwelling' || truck.status === 'driving').toBe(true);
  });
});
