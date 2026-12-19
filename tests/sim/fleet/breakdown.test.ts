import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { buildAirport } from '../../../src/sim/air/airports';
import {
  FLEET_ALERT_KINDS,
  buildFleetAlerts,
  type AlertStopInfo,
} from '../../../src/sim/fleet/alerts';
import { addVehicle } from '../../../src/sim/fleet/state';
import { collectLiveAlertStops } from '../../../src/sim/fleet/liveTick';
import { LIVE_VEHICLE_REGISTRY } from '../../../src/sim/fleet/liveMovement';
import {
  BREAKDOWN_ALERT,
  SERVICE_RULES,
  applyReliabilityIncident,
  getIncidentDelayTicks,
  getReliabilityRoll,
  getVehicleReliability,
  resolveReliabilityIncident,
  runReliabilityCheck,
  serviceVehicle,
} from '../../../src/sim/fleet/service';
import type { CargoLot, TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { GameState, StationState, TileCoord } from '../../../src/sim/types';
import { buildAlertCenterView } from '../../../src/ui/panels/alerts';
import { FleetWiringController } from '../../../src/ui/panels/fleetWiring';
import { DOCK_KIND_DEFS, buildDock } from '../../../src/sim/water/docks';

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
  const size = sim.size;
  for (let y = 2; y <= size - height - 2; y++) {
    for (let x = 2; x <= size - width - 2; x++) {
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

interface OrderInput {
  stopId: number;
  tile: TileCoord;
  load: RouteOrder['load'];
}

function addRoute(sim: Simulation, name: string, transport: TransportKind, inputs: OrderInput[]): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = inputs.map((input) => ({
    id: sim.state.nextId++,
    stopId: input.stopId,
    tile: { x: input.tile.x, y: input.tile.y },
    load: input.load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  }));
  const route: Route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function addFleetVehicle(
  sim: Simulation,
  input: {
    name: string;
    transport: TransportKind;
    typeId: string;
    tile: TileCoord;
    routeId?: number | null;
  },
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: input.name,
      transport: input.transport,
      typeId: input.typeId,
      tile: { x: input.tile.x, y: input.tile.y },
      routeId: input.routeId ?? null,
      currentOrder: -1,
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
}

// Two truck stops one tile west and east of the start tile. Order 0 is the east stop (entryA)
// and order 1 is the west stop (entryB).
function setupTwoStopRoad(sim: Simulation): {
  stopA: StationState;
  stopB: StationState;
  entryA: TileCoord;
  entryB: TileCoord;
  startTile: TileCoord;
} {
  const base = findFreeRect(sim, 5, 4);
  flattenRect(sim, base, 5, 4, 2);
  const bx = base.x;
  const by = base.y;
  for (let x = bx; x <= bx + 2; x++) {
    expect(sim.buildRoad(x, by + 1).ok).toBe(true);
  }
  expect(sim.buildStation(bx + 2, by + 2, 0).ok).toBe(true);
  expect(sim.buildStation(bx, by + 2, 0).ok).toBe(true);
  const stopA = sim.stationAt(bx + 2, by + 2);
  const stopB = sim.stationAt(bx, by + 2);
  expect(stopA).not.toBeNull();
  expect(stopB).not.toBeNull();
  if (!stopA || !stopB) throw new Error('Truck stops were not built');
  return {
    stopA,
    stopB,
    entryA: { x: bx + 2, y: by + 1 },
    entryB: { x: bx, y: by + 1 },
    startTile: { x: bx + 1, y: by + 1 },
  };
}

function startDrivingToStopA(sim: Simulation): {
  truck: VehicleState;
  route: Route;
  entryA: TileCoord;
  entryB: TileCoord;
} {
  const setup = setupTwoStopRoad(sim);
  const route = addRoute(sim, 'Short truck line', 'truck', [
    { stopId: setup.stopA.id, tile: setup.stopA.tile, load: 'noLoad' },
    { stopId: setup.stopB.id, tile: setup.stopB.tile, load: 'noLoad' },
  ]);
  const truck = addFleetVehicle(sim, {
    name: 'Breakdown Truck',
    transport: 'truck',
    typeId: 'small_truck',
    tile: setup.startTile,
    routeId: route.id,
  });
  truck.currentOrder = 0;
  // Tick 1 plans the leg; tick 2 moves the truck part way along it.
  sim.tick();
  sim.tick();
  expect(truck.status).toBe('driving');
  expect(truck.currentOrder).toBe(0);
  return { truck, route, entryA: setup.entryA, entryB: setup.entryB };
}

function makeCoastState(): GameState {
  const size = 12;
  const heights = new Array<number>(size * size).fill(1);
  for (let y = 3; y <= 9; y++) {
    for (let x = 3; x <= 9; x++) heights[y * size + x] = 0;
  }
  return {
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money: 200_000,
    buildSpend: 0,
    nextId: 1,
    stations: [],
    industries: [],
  } as unknown as GameState;
}

function breakdownDayFor(sim: Simulation, truck: VehicleState, reliability: number): number {
  for (let day = 0; day < 2000; day++) {
    const roll = getReliabilityRoll(sim.state.seed, truck.id, day);
    if (resolveReliabilityIncident(reliability, roll).kind === 'breakdown') return day;
  }
  throw new Error('No deterministic breakdown day found');
}

describe('FLT-031 breakdown pause conflict, hold and recovery', () => {
  test('a paused vehicle stays paused after a reliability roll', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const setup = setupTwoStopRoad(sim);
    const route = addRoute(sim, 'Paused line', 'truck', [
      { stopId: setup.stopA.id, tile: setup.stopA.tile, load: 'noLoad' },
      { stopId: setup.stopB.id, tile: setup.stopB.tile, load: 'noLoad' },
    ]);
    const truck = addFleetVehicle(sim, {
      name: 'Paused Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: setup.startTile,
      routeId: route.id,
    });
    truck.currentOrder = 0;
    truck.status = 'paused';
    truck.units[0].condition = 0.2;
    truck.alert = null;
    truck.path = [];
    truck.dwellTicks = 0;
    truck.dwellReason = null;
    const tile = { x: truck.tile.x, y: truck.tile.y };

    // Direct incidents leave a paused vehicle alone.
    const direct = applyReliabilityIncident(truck, { kind: 'breakdown', delayTicks: 9 });
    expect(direct).toEqual({ ok: true, changed: false, tile });
    expect(truck.status).toBe('paused');
    expect(truck.alert).toBeNull();
    expect(truck.dwellTicks).toBe(0);

    const reliability = getVehicleReliability(truck, LIVE_VEHICLE_REGISTRY);
    const day = breakdownDayFor(sim, truck, reliability);
    expect(day).toBeGreaterThan(0);
    expect(
      resolveReliabilityIncident(
        reliability,
        getReliabilityRoll(sim.state.seed, truck.id, day),
      ).kind,
    ).toBe('breakdown');

    // Roll the live day over on a day whose roll breaks this vehicle down.
    sim.state.day = day - 1;
    sim.state.tickInDay = SETTINGS.ticksPerDay - 1;
    sim.tick();
    expect(sim.state.day).toBe(day);
    expect(
      resolveReliabilityIncident(
        getVehicleReliability(truck, LIVE_VEHICLE_REGISTRY),
        getReliabilityRoll(sim.state.seed, truck.id, day),
      ).kind,
    ).toBe('breakdown');

    expect(truck.status).toBe('paused');
    expect(truck.alert).toBeNull();
    expect(truck.tile).toEqual(tile);
    expect(truck.path).toEqual([]);
    expect(truck.dwellTicks).toBe(0);
    expect(truck.dwellReason).toBeNull();
  });

  test('a broken-down driving vehicle holds for a condition-scaled duration then resumes the same order', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const { truck, entryA } = startDrivingToStopA(sim);
    truck.units[0].condition = 0.2;
    const reliability = getVehicleReliability(truck, LIVE_VEHICLE_REGISTRY);
    const holdTicks = getIncidentDelayTicks(reliability, 'breakdown');
    expect(holdTicks).toBe(
      Math.max(1, Math.round(SERVICE_RULES.breakdownBaseTicks * (1 - reliability))),
    );

    // Worn vehicles hold longer than healthy ones with the same type.
    const healthyReliability = getVehicleReliability(
      { units: [{ ...truck.units[0], condition: 0.8 }] },
      LIVE_VEHICLE_REGISTRY,
    );
    expect(getIncidentDelayTicks(healthyReliability, 'breakdown')).toBeLessThan(holdTicks);

    const day = breakdownDayFor(sim, truck, reliability);
    const holdTile = { x: truck.tile.x, y: truck.tile.y };
    const check = runReliabilityCheck(sim.state, day, { registry: LIVE_VEHICLE_REGISTRY });
    expect(check.breakdowns).toBe(1);
    const entry = check.checks.find((item) => item.vehicleId === truck.id);
    expect(entry).toMatchObject({
      kind: 'breakdown',
      applied: true,
      delayTicks: holdTicks,
    });
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellTicks).toBe(holdTicks);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);
    expect(truck.tile).toEqual(holdTile);
    expect(truck.path).toEqual([]);
    expect(truck.currentOrder).toBe(0);

    // The hold ticks pass in place; the vehicle does not move or change order.
    for (let i = 0; i < holdTicks; i++) {
      sim.tick();
      expect(truck.status).toBe('dwelling');
      expect(truck.tile).toEqual(holdTile);
      expect(truck.currentOrder).toBe(0);
      expect(truck.path).toEqual([]);
    }
    expect(truck.dwellTicks).toBe(0);

    // The next tick resumes the same order from the hold tile.
    sim.tick();
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(truck.tile).toEqual(holdTile);
    expect(truck.path[truck.path.length - 1]).toEqual(entryA);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);
  });

  test('an idle vehicle holds for its breakdown before planning the order', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const setup = setupTwoStopRoad(sim);
    const route = addRoute(sim, 'Idle line', 'truck', [
      { stopId: setup.stopA.id, tile: setup.stopA.tile, load: 'noLoad' },
      { stopId: setup.stopB.id, tile: setup.stopB.tile, load: 'noLoad' },
    ]);
    const truck = addFleetVehicle(sim, {
      name: 'Idle Breakdown Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: setup.startTile,
      routeId: route.id,
    });
    truck.currentOrder = 0;
    const holdTile = { x: truck.tile.x, y: truck.tile.y };

    const incident = applyReliabilityIncident(truck, { kind: 'breakdown', delayTicks: 3 });
    expect(incident).toEqual({ ok: true, changed: true, tile: holdTile });
    expect(truck.status).toBe('dwelling');
    expect(truck.dwellTicks).toBe(3);

    for (let i = 0; i < 3; i++) {
      sim.tick();
      expect(truck.status).toBe('dwelling');
      expect(truck.tile).toEqual(holdTile);
      expect(truck.path).toEqual([]);
    }
    expect(truck.dwellTicks).toBe(0);

    sim.tick();
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(truck.tile).toEqual(holdTile);
    expect(truck.path[truck.path.length - 1]).toEqual(setup.entryA);
  });

  test('the breakdown alert uses the live alert kind and clears after recovery; skip survives the next tick', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const { truck, route, entryB } = startDrivingToStopA(sim);
    const incident = applyReliabilityIncident(truck, { kind: 'breakdown', delayTicks: 2 });
    expect(incident.changed).toBe(true);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);
    const holdTile = { x: truck.tile.x, y: truck.tile.y };

    expect(FLEET_ALERT_KINDS as readonly string[]).toContain('breakdown');
    const report = buildFleetAlerts({
      vehicles: sim.state.vehicles,
      routes: sim.state.routes,
      groups: sim.state.groups,
      stops: collectLiveAlertStops(sim.state),
      registry: LIVE_VEHICLE_REGISTRY,
    });
    const alert = report.alerts.find(
      (entry) => entry.vehicleId === truck.id && entry.kind === 'breakdown',
    );
    expect(alert).toBeDefined();
    expect(alert?.message).toBe(BREAKDOWN_ALERT);
    expect(alert?.fixes.map((fix) => fix.action)).toEqual(['skip', 'send_to_depot']);
    const group = report.groups.find((entry) => entry.kind === 'breakdown');
    expect(group?.label).toBe('Breakdown');
    expect(group?.title).toContain('broken down');
    expect(group?.fixes.map((fix) => fix.action)).toEqual(['skip', 'send_to_depot']);
    expect(report.counts.breakdown).toBe(1);

    const wiring = new FleetWiringController({ sim, notify: () => {} });
    const view = buildAlertCenterView(wiring.alertInput());
    const item = view.items.find(
      (entry) => entry.vehicleId === truck.id && entry.kind === 'breakdown',
    );
    expect(item).toBeDefined();
    expect(item?.title).toBe(`${truck.name}: Breakdown`);

    // The live tick machine already tracks order 0; recovery must use that same store.
    const machines = sim.liveFleetRuntime.machines;
    expect(machines.get(truck.id)?.currentOrderId).toBe(route.orders[0].id);

    const recovered = wiring.recoverVehicle(truck.id, 'skip');
    expect(recovered.ok).toBe(true);
    expect(truck.alert).toBeNull();
    expect(machines.get(truck.id)?.currentOrderId).toBeNull();
    expect(truck.currentOrder).toBe(1);

    // Recovery clears the live breakdown alert from the alert center.
    const after = buildAlertCenterView(wiring.alertInput());
    expect(
      after.items.some((entry) => entry.vehicleId === truck.id && entry.kind === 'breakdown'),
    ).toBe(false);

    // The skip sticks on the next live tick: the truck heads to order 1, not back to order 0.
    sim.tick();
    expect(truck.currentOrder).toBe(1);
    expect(truck.status).toBe('driving');
    expect(machines.get(truck.id)?.currentOrderId).toBe(route.orders[1].id);
    expect(truck.tile).toEqual(holdTile);
    expect(truck.path[truck.path.length - 1]).toEqual(entryB);
    expect(truck.alert).toBeNull();
  });

  test('depot service clears the live breakdown alert', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const depotRect = findFreeRect(sim, 3, 2);
    const depotTile = { x: depotRect.x + 1, y: depotRect.y };
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(depotTile.x, depotTile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;

    const truck = addFleetVehicle(sim, {
      name: 'Depot Breakdown Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: depot.tile.x, y: depot.tile.y },
    });
    truck.units[0].condition = 0.5;
    expect(
      applyReliabilityIncident(truck, { kind: 'breakdown', delayTicks: 4 }).changed,
    ).toBe(true);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);
    const before = buildFleetAlerts({
      vehicles: sim.state.vehicles,
      routes: sim.state.routes,
      stops: collectLiveAlertStops(sim.state),
      registry: LIVE_VEHICLE_REGISTRY,
    });
    expect(before.alerts.some((entry) => entry.kind === 'breakdown')).toBe(true);

    // Park the vehicle at the depot for service.
    truck.status = 'idle';
    truck.path = [];
    truck.dwellTicks = 0;
    truck.dwellReason = null;
    truck.tile = { x: depot.tile.x, y: depot.tile.y };
    const serviced = serviceVehicle(sim.state, { vehicleId: truck.id, depotId: depot.id });
    expect(serviced.ok).toBe(true);
    expect(truck.alert).toBeNull();

    const after = buildFleetAlerts({
      vehicles: sim.state.vehicles,
      routes: sim.state.routes,
      stops: collectLiveAlertStops(sim.state),
      registry: LIVE_VEHICLE_REGISTRY,
    });
    expect(after.alerts.some((entry) => entry.kind === 'breakdown')).toBe(false);
  });

  test('live alert stops carry mode and cargo data from real stops', () => {
    const state = makeCoastState();
    const river = buildDock(state, 'river_dock', { x: 10, y: 9 }, { name: 'River Quay' });
    const strip = buildAirport(state, 'airstrip', { x: 0, y: 0 }, { name: 'North Field' });
    expect(river.ok).toBe(true);
    expect(strip.ok).toBe(true);
    if (!river.ok || !strip.ok) return;

    state.railStations = {
      version: 1,
      stations: [
        {
          id: 41,
          name: 'Central Rail',
          tile: { x: 1, y: 4 },
          orientation: 0,
          tiles: [
            { x: 1, y: 4 },
            { x: 1, y: 5 },
            { x: 1, y: 6 },
          ],
          entry: { x: 0, y: 4 },
          exit: { x: 2, y: 4 },
          bays: 2,
          trackTiles: [{ x: 0, y: 4 }],
        },
      ],
    };
    state.stations.push({
      id: 51,
      tile: { x: 1, y: 1 },
      orientation: 0,
      industryId: null,
      waiting: 4,
    });
    const lot: CargoLot = {
      id: 1,
      cargoId: 'grain',
      amount: 3,
      ageTicks: 0,
      sourceId: null,
      stopId: river.dock.id,
      ownerCompanyId: 1,
    };
    const stops = collectLiveAlertStops(state, [lot]);
    const dockStop = stops.find((stop) => stop.id === river.dock.id);
    expect(dockStop).toMatchObject({
      name: 'River Quay',
      kind: 'dock',
      depth: DOCK_KIND_DEFS.river_dock.berthDepth,
      cargoWaiting: { grain: 3 },
    });
    const airportStop = stops.find((stop) => stop.id === strip.airport.id);
    expect(airportStop).toMatchObject({
      name: 'North Field',
      kind: 'airport',
      airportClass: 'airstrip',
    });
    const railStop = stops.find((stop) => stop.id === 41);
    expect(railStop).toMatchObject({ name: 'Central Rail', kind: 'rail_station' });
    const truckStop = stops.find((stop) => stop.id === 51);
    expect(truckStop).toMatchObject({
      name: 'Truck stop 51',
      kind: 'truck_stop',
      storageCapacity: SETTINGS.stopCargoCap,
      storedUnits: 4,
    });
  });

  test('the live alert wiring feeds rail, dock and airport mode data to the alert center', () => {
    const sim = Simulation.newGame(SEED);
    const airportTile = { x: 4, y: 4 };
    const dockTile = { x: 6, y: 6 };
    sim.state.airports = {
      version: 1,
      airports: [
        {
          id: 901,
          kind: 'airstrip',
          name: 'Live Strip',
          tile: airportTile,
          tiles: [airportTile],
          bays: 1,
        },
      ],
    };
    sim.state.docks = {
      version: 1,
      docks: [
        {
          id: 902,
          kind: 'cargo_harbour',
          name: 'Live Harbour',
          tile: dockTile,
          tiles: [dockTile],
          entry: { x: 7, y: 6 },
          accessTiles: [{ x: 7, y: 6 }],
          accessDepth: 2,
          maxDraft: 1,
          berthDepth: 1,
          bays: 2,
        },
      ],
    };
    const wiring = new FleetWiringController({ sim, notify: () => {} });
    const stops = (wiring.alertInput().fleet.stops ?? []) as readonly AlertStopInfo[];
    expect(stops.find((stop) => stop.id === 901)).toMatchObject({
      name: 'Live Strip',
      kind: 'airport',
      airportClass: 'airstrip',
    });
    expect(stops.find((stop) => stop.id === 902)).toMatchObject({
      name: 'Live Harbour',
      kind: 'dock',
      depth: 1,
    });
  });
});
