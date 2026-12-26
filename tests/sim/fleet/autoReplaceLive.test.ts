import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { addAutoReplaceRule, addMaintainCountRule } from '../../../src/sim/fleet/autoReplace';
import { getReliabilityRoll } from '../../../src/sim/fleet/service';
import { addVehicle } from '../../../src/sim/fleet/state';
import { validateFleetState } from '../../../src/sim/fleet/state';
import type { TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../../src/sim/roads/maintenance';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { TileCoord } from '../../../src/sim/types';
import { validateGameState } from '../../../src/save';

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

function findFreeRect(sim: Simulation, width: number, height: number): TileCoord {
  for (let y = 2; y <= sim.size - height - 2; y++) {
    for (let x = 2; x <= sim.size - width - 2; x++) {
      let ok = true;
      for (let dy = 0; dy < height && ok; dy++) {
        for (let dx = 0; dx < width; dx++) {
          if (!isFreeLand(sim, x + dx, y + dy)) {
            ok = false;
            break;
          }
        }
      }
      if (ok) return { x, y };
    }
  }
  throw new Error(`No free ${width}x${height} rectangle found`);
}

function flattenRect(sim: Simulation, origin: TileCoord, width: number, height: number, value = 2): void {
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      sim.state.heights[sim.index(origin.x + dx, origin.y + dy)] = value;
    }
  }
}

interface RoadLine {
  originX: number;
  originY: number;
  roadY: number;
}

// Finds a free flat rectangle and builds a straight road along row originY + 1.
function buildRoadLine(sim: Simulation, width = 7): RoadLine {
  const base = findFreeRect(sim, width, 4);
  flattenRect(sim, base, width, 4, 2);
  const roadY = base.y + 1;
  for (let x = base.x; x < base.x + width; x++) {
    expect(sim.buildRoad(x, roadY).ok).toBe(true);
  }
  return { originX: base.x, originY: base.y, roadY };
}

function addRoute(
  sim: Simulation,
  name: string,
  transport: TransportKind,
  inputs: { stopId: number; tile: TileCoord }[],
): Route {
  const orders: RouteOrder[] = inputs.map((input) => ({
    id: sim.state.nextId++,
    stopId: input.stopId,
    tile: { x: input.tile.x, y: input.tile.y },
    load: 'noLoad',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  }));
  const route: Route = { id: sim.state.nextId++, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function addTruck(
  sim: Simulation,
  input: {
    name: string;
    tile: TileCoord;
    routeId?: number | null;
    currentOrder?: number;
    condition?: number;
    ageTicks?: number;
  },
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: input.name,
      transport: 'truck',
      typeId: 'small_truck',
      units: [
        {
          typeId: 'small_truck',
          condition: input.condition ?? 1,
          ageTicks: input.ageTicks ?? 0,
        },
      ],
      tile: { x: input.tile.x, y: input.tile.y },
      routeId: input.routeId ?? null,
      currentOrder:
        input.currentOrder ?? (input.routeId === undefined || input.routeId === null ? -1 : 0),
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
}

// A day whose reliability roll for this vehicle is at least 0.75 never gives a breakdown or a
// delay, whatever the reliability is: the largest combined incident chance is 0.75 at 0.
function benignDayRun(seed: number, vehicleId: number, count: number): number {
  for (let start = 1; start < 5000; start++) {
    let ok = true;
    for (let offset = 0; offset < count; offset++) {
      if (getReliabilityRoll(seed, vehicleId, start + offset) < 0.75) {
        ok = false;
        break;
      }
    }
    if (ok) return start;
  }
  throw new Error(`No run of ${count} benign days found`);
}

// Jump to the last tick of the day before and tick once to roll the day over into `day`.
function rollToDay(sim: Simulation, day: number): void {
  sim.state.day = day - 1;
  sim.state.tickInDay = SETTINGS.ticksPerDay - 1;
  sim.tick();
}

describe('FLT-054 live day-rollover fleet maintenance', () => {
  test('day rollover runs auto-replace rules and a regular tick does not', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const line = buildRoadLine(sim);
    const depotTile = { x: line.originX + 2, y: line.originY + 2 };
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(depotTile.x, depotTile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    const entry = { x: depotTile.x, y: line.roadY };
    const oldTruck = addTruck(sim, { name: 'Old Hauler', tile: entry, ageTicks: 5_000 });

    const rule = addAutoReplaceRule(sim.state, {
      transport: 'truck',
      trigger: { kind: 'age', minAgeTicks: 4_000 },
      target: { scope: 'vehicle', typeId: 'small_truck' },
      depotId: depot.id,
    });
    expect(rule.ok).toBe(true);

    // A regular tick does not run auto-replace rules.
    sim.tick();
    expect(sim.state.day).toBe(0);
    expect(sim.state.vehicles.some((vehicle) => vehicle.id === oldTruck.id)).toBe(true);
    expect(sim.state.ledger).toHaveLength(0);

    const day = benignDayRun(sim.state.seed, oldTruck.id, 1);
    const moneyBefore = sim.state.money;
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    rollToDay(sim, day);
    expect(sim.state.day).toBe(day);

    // The old truck was sold at the depot and replaced by a fresh truck with the same name.
    expect(sim.state.vehicles.some((vehicle) => vehicle.id === oldTruck.id)).toBe(false);
    expect(sim.state.vehicles).toHaveLength(1);
    const replacement = sim.state.vehicles[0];
    expect(replacement.name).toBe('Old Hauler');
    expect(replacement.typeId).toBe('small_truck');
    expect(replacement.units[0].ageTicks).toBe(0);
    expect(replacement.units[0].condition).toBe(1);

    const purchases = sim.state.ledger.filter((entry) => entry.category === 'vehicle_purchase');
    const sales = sim.state.ledger.filter((entry) => entry.category === 'vehicle_sale');
    expect(purchases).toHaveLength(1);
    expect(sales).toHaveLength(1);
    expect(purchases[0].amount).toBe(-3_000);
    expect(purchases[0].refId).toBe(replacement.id);
    expect(sales[0].amount).toBeGreaterThan(0);
    // Day cash: running cost (2), road upkeep, the purchase and the resale credit.
    expect(sim.state.money).toBeCloseTo(
      moneyBefore - 2 - upkeep - 3_000 + sales[0].amount,
      6,
    );

    // The live fleet keeps ticking after the replacement.
    sim.tick();
    expect(sim.state.vehicles).toHaveLength(1);
    expect(sim.state.vehicles[0].id).toBe(replacement.id);
  });

  test('day rollover runs maintain-count and buys a missing vehicle on its route', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const line = buildRoadLine(sim);
    expect(sim.buildStation(line.originX + 6, line.originY + 2, 0).ok).toBe(true);
    const station = sim.state.stations[sim.state.stations.length - 1];
    expect(sim.buildDepot(line.originX + 2, line.originY + 2, 0).ok).toBe(true);
    const depot = sim.depotAt(line.originX + 2, line.originY + 2);
    expect(depot).not.toBeNull();
    if (!depot) return;
    const route = addRoute(sim, 'Feeder route', 'truck', [{ stopId: station.id, tile: station.tile }]);
    const rule = addMaintainCountRule(sim.state, {
      routeId: route.id,
      transport: 'truck',
      typeId: 'small_truck',
      count: 1,
      depotId: depot.id,
    });
    expect(rule.ok).toBe(true);

    // No purchase before the day rollover.
    sim.tick();
    expect(sim.state.vehicles).toHaveLength(0);

    rollToDay(sim, 1);
    expect(sim.state.day).toBe(1);
    expect(sim.state.vehicles).toHaveLength(1);
    const bought = sim.state.vehicles[0];
    expect(bought.typeId).toBe('small_truck');
    expect(bought.routeId).toBe(route.id);
    expect(bought.currentOrder).toBe(0);
    const purchases = sim.state.ledger.filter((entry) => entry.category === 'vehicle_purchase');
    expect(purchases).toHaveLength(1);
    expect(purchases[0].amount).toBe(-3_000);
    expect(purchases[0].refId).toBe(bought.id);

    // The kept count is met on the next rollover: no second vehicle and no second purchase.
    rollToDay(sim, 2);
    expect(sim.state.day).toBe(2);
    expect(sim.state.vehicles).toHaveLength(1);
    expect(sim.state.ledger.filter((entry) => entry.category === 'vehicle_purchase')).toHaveLength(1);
  });

  test('a vehicle past the service threshold heads to the nearest depot and resets on service', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const line = buildRoadLine(sim);
    expect(sim.buildStation(line.originX + 6, line.originY + 2, 0).ok).toBe(true);
    const station = sim.state.stations[sim.state.stations.length - 1];
    const nearDepotTile = { x: line.originX + 2, y: line.originY + 2 };
    const farDepotTile = { x: line.originX + 4, y: line.originY + 2 };
    expect(sim.buildDepot(nearDepotTile.x, nearDepotTile.y, 0).ok).toBe(true);
    expect(sim.buildDepot(farDepotTile.x, farDepotTile.y, 0).ok).toBe(true);
    const nearDepot = sim.depotAt(nearDepotTile.x, nearDepotTile.y);
    const farDepot = sim.depotAt(farDepotTile.x, farDepotTile.y);
    expect(nearDepot).not.toBeNull();
    expect(farDepot).not.toBeNull();
    if (!nearDepot || !farDepot) return;
    const stationEntry = { x: line.originX + 6, y: line.roadY };
    const nearEntry = { x: nearDepotTile.x, y: line.roadY };
    const farEntry = { x: farDepotTile.x, y: line.roadY };
    const route = addRoute(sim, 'Service line', 'truck', [{ stopId: station.id, tile: station.tile }]);
    const truck = addTruck(sim, {
      name: 'Worn Hauler',
      tile: { x: line.originX, y: line.roadY },
      routeId: route.id,
      condition: 0.3,
    });

    const day = benignDayRun(sim.state.seed, truck.id, 6);
    rollToDay(sim, day);
    expect(sim.state.day).toBe(day);

    // Past the 0.5 threshold: the truck heads to the nearest depot, not the farther one.
    expect(truck.units[0].condition).toBeLessThanOrEqual(0.5);
    expect(truck.status).toBe('driving');
    expect(truck.path.length).toBeGreaterThan(1);
    expect(truck.path[truck.path.length - 1]).toEqual(nearEntry);
    expect(truck.path.some((tile) => tile.x === farEntry.x && tile.y === farEntry.y)).toBe(false);

    // It arrives, parks at the depot, resets its units to like-new condition and resumes.
    let guard = 0;
    while (truck.units[0].condition < 1 && guard < 120) {
      sim.tick();
      guard += 1;
    }
    expect(truck.units[0].condition).toBe(1);
    expect(truck.alert).toBeNull();
    expect(truck.currentOrder).toBe(0);

    // Back on route: the next tick plans the leg to the station, and the truck arrives there.
    sim.tick();
    expect(truck.status).toBe('driving');
    expect(truck.path[truck.path.length - 1]).toEqual(stationEntry);
    guard = 0;
    while (
      !(
        truck.status === 'dwelling' &&
        truck.tile.x === stationEntry.x &&
        truck.tile.y === stationEntry.y
      ) &&
      guard < 120
    ) {
      sim.tick();
      guard += 1;
    }
    expect(guard).toBeLessThan(120);
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual(stationEntry);
    expect(truck.currentOrder).toBe(0);
  });

  test('a vehicle with no reachable depot gets an alert, keeps running, and recovers when a depot appears', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const line = buildRoadLine(sim);
    expect(sim.buildStation(line.originX + 6, line.originY + 2, 0).ok).toBe(true);
    const station = sim.state.stations[sim.state.stations.length - 1];
    const stationEntry = { x: line.originX + 6, y: line.roadY };
    const route = addRoute(sim, 'No depot line', 'truck', [{ stopId: station.id, tile: station.tile }]);
    const truck = addTruck(sim, {
      name: 'Alert Hauler',
      tile: { x: line.originX, y: line.roadY },
      routeId: route.id,
      condition: 0.3,
    });

    const day = benignDayRun(sim.state.seed, truck.id, 6);
    rollToDay(sim, day);
    expect(sim.state.day).toBe(day);
    expect(truck.alert ?? '').toContain('No reachable road_depot');
    expect(truck.status).toBe('driving');

    // The truck is not softlocked: it finishes its stop visit and keeps its service alert.
    let guard = 0;
    while (
      !(
        truck.status === 'dwelling' &&
        truck.tile.x === stationEntry.x &&
        truck.tile.y === stationEntry.y
      ) &&
      guard < 80
    ) {
      sim.tick();
      guard += 1;
    }
    expect(guard).toBeLessThan(80);
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual(stationEntry);
    expect(truck.alert ?? '').toContain('No reachable road_depot');

    // Extra ticks keep it working its route instead of getting stuck waiting for a route.
    for (let i = 0; i < 6; i++) {
      sim.tick();
      expect(truck.status).not.toBe('waitingForRoute');
      expect(truck.alert ?? '').toContain('No reachable road_depot');
    }

    // A reachable depot appears: the next rollover starts the depot trip and clears the alert.
    expect(sim.buildDepot(line.originX + 5, line.originY + 2, 0).ok).toBe(true);
    const depot = sim.depotAt(line.originX + 5, line.originY + 2);
    expect(depot).not.toBeNull();
    if (!depot) return;
    const depotEntry = { x: line.originX + 5, y: line.roadY };
    rollToDay(sim, day + 1);
    expect(sim.state.day).toBe(day + 1);
    expect(truck.status).toBe('driving');
    expect(truck.alert).toBeNull();
    expect(truck.path[truck.path.length - 1]).toEqual(depotEntry);

    guard = 0;
    while (truck.units[0].condition < 1 && guard < 60) {
      sim.tick();
      guard += 1;
    }
    expect(truck.units[0].condition).toBe(1);
    expect(truck.alert).toBeNull();
  });

  test('a service trip keeps the saved route order index and resumes that order after service', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const line = buildRoadLine(sim);
    expect(sim.buildStation(line.originX + 1, line.originY + 2, 0).ok).toBe(true);
    const stopA = sim.state.stations[sim.state.stations.length - 1];
    expect(sim.buildStation(line.originX + 6, line.originY + 2, 0).ok).toBe(true);
    const stopB = sim.state.stations[sim.state.stations.length - 1];
    const depotTile = { x: line.originX + 3, y: line.originY + 2 };
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(depotTile.x, depotTile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    const depotEntry = { x: depotTile.x, y: line.roadY };
    const stopAEntry = { x: line.originX + 1, y: line.roadY };
    const stopBEntry = { x: line.originX + 6, y: line.roadY };
    const route = addRoute(sim, 'Two stop line', 'truck', [
      { stopId: stopA.id, tile: stopA.tile },
      { stopId: stopB.id, tile: stopB.tile },
    ]);
    const truck = addTruck(sim, {
      name: 'Second Order Hauler',
      tile: { x: line.originX, y: line.roadY },
      routeId: route.id,
      currentOrder: 1,
      condition: 0.3,
    });

    const day = benignDayRun(sim.state.seed, truck.id, 6);
    rollToDay(sim, day);
    expect(truck.status).toBe('driving');
    expect(truck.path[truck.path.length - 1]).toEqual(depotEntry);
    expect(truck.path.some((tile) => tile.x === stopAEntry.x && tile.y === stopAEntry.y)).toBe(true);

    // While heading to the depot the saved route order index stays 1 and the state stays valid.
    expect(truck.currentOrder).toBe(1);
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    const plain = JSON.parse(JSON.stringify(sim.state)) as typeof sim.state;
    expect(validateGameState(plain)).not.toBeNull();

    let guard = 0;
    while (truck.units[0].condition < 1 && guard < 120) {
      sim.tick();
      guard += 1;
    }
    expect(truck.units[0].condition).toBe(1);
    expect(truck.currentOrder).toBe(1);

    // Resumes route order 1 (stop B), not order 0 (stop A).
    sim.tick();
    expect(truck.status).toBe('driving');
    expect(truck.path[truck.path.length - 1]).toEqual(stopBEntry);
  });

  test('a depot that disappears while the truck is heading releases it back to its route', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const line = buildRoadLine(sim);
    expect(sim.buildStation(line.originX + 6, line.originY + 2, 0).ok).toBe(true);
    const station = sim.state.stations[sim.state.stations.length - 1];
    const stationEntry = { x: line.originX + 6, y: line.roadY };
    const depotTile = { x: line.originX + 2, y: line.originY + 2 };
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const route = addRoute(sim, 'Vanishing depot line', 'truck', [
      { stopId: station.id, tile: station.tile },
    ]);
    const truck = addTruck(sim, {
      name: 'Released Hauler',
      tile: { x: line.originX, y: line.roadY },
      routeId: route.id,
      condition: 0.3,
    });

    const day = benignDayRun(sim.state.seed, truck.id, 6);
    rollToDay(sim, day);
    expect(truck.status).toBe('driving');
    expect(truck.path[truck.path.length - 1]).toEqual({ x: depotTile.x, y: line.roadY });

    // The only depot is removed before the truck arrives.
    sim.state.depots = [];
    rollToDay(sim, day + 1);
    expect(sim.state.day).toBe(day + 1);
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(truck.alert ?? '').toContain('No reachable road_depot');
    expect(truck.path[truck.path.length - 1]).toEqual(stationEntry);

    // It is not stuck: it reaches its stop and keeps the service alert.
    let guard = 0;
    while (
      !(
        truck.status === 'dwelling' &&
        truck.tile.x === stationEntry.x &&
        truck.tile.y === stationEntry.y
      ) &&
      guard < 80
    ) {
      sim.tick();
      guard += 1;
    }
    expect(guard).toBeLessThan(80);
    expect(truck.status).toBe('dwelling');
    expect(truck.alert ?? '').toContain('No reachable road_depot');
    expect(truck.units[0].condition).toBeLessThanOrEqual(0.5);
  });

  test('a malformed auto-replace book never breaks the live rollover', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const line = buildRoadLine(sim);
    expect(sim.buildStation(line.originX + 6, line.originY + 2, 0).ok).toBe(true);
    const station = sim.state.stations[sim.state.stations.length - 1];
    const route = addRoute(sim, 'Broken book line', 'truck', [{ stopId: station.id, tile: station.tile }]);
    const truck = addTruck(sim, {
      name: 'Healthy Hauler',
      tile: { x: line.originX, y: line.roadY },
      routeId: route.id,
    });
    (sim.state as unknown as { autoReplace: unknown }).autoReplace = {
      rules: 'not-a-list',
      maintain: 5,
    };

    const day = benignDayRun(sim.state.seed, truck.id, 1);
    rollToDay(sim, day);
    expect(sim.state.day).toBe(day);
    expect(truck.status).toBe('driving');
    expect(truck.alert).toBeNull();
    expect(sim.state.vehicles).toHaveLength(1);
  });
});
