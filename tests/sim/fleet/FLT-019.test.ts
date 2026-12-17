import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { addVehicle, createFleetState } from '../../../src/sim/fleet/state';
import {
  listFleetAlerts,
  summarizeFleet,
  summarizeRoute,
  summarizeRoutes,
} from '../../../src/sim/fleet/summary';
import type { FleetState } from '../../../src/sim/fleet/types';

function addTestRoutes(fleet: FleetState): void {
  fleet.routes.push(
    { id: 30, name: 'Farm to mill', transport: 'truck', orders: [], groupId: null },
    { id: 31, name: 'Rail link', transport: 'train', orders: [], groupId: null },
    { id: 32, name: 'River run', transport: 'boat', orders: [], groupId: null },
    { id: 33, name: 'Air mail', transport: 'plane', orders: [], groupId: null },
    { id: 34, name: 'Empty route', transport: 'truck', orders: [], groupId: null },
  );
}

function mixedFleet(): { fleet: FleetState; nextId: () => number } {
  let next = 1000;
  const nextId = () => next++;
  const fleet = createFleetState();
  addTestRoutes(fleet);

  addVehicle(
    fleet,
    {
      name: 'Truck 1',
      transport: 'truck',
      typeId: 'small_truck',
      routeId: 30,
      tile: { x: 10, y: 10 },
      status: 'driving',
      path: [
        { x: 10, y: 10 },
        { x: 11, y: 10 },
      ],
      pathIndex: 0,
      progress: 0.5,
      incomeTotal: 100.4,
      runningCostTotal: 25.6,
    },
    nextId,
  );
  addVehicle(
    fleet,
    {
      name: 'Truck 2',
      transport: 'truck',
      typeId: 'small_truck',
      routeId: 30,
      tile: { x: 12, y: 10 },
      status: 'idle',
      alert: 'No route to stop.',
      incomeTotal: 40,
      runningCostTotal: 10,
    },
    nextId,
  );
  addVehicle(
    fleet,
    {
      name: 'Train 1',
      transport: 'train',
      typeId: 'freight_hauler',
      routeId: 31,
      tile: { x: 11, y: 10 },
      status: 'paused',
      units: [{ typeId: 'freight_hauler' }, { typeId: 'open_wagon' }, { typeId: 'van_wagon' }],
      incomeTotal: 300,
      runningCostTotal: 120,
    },
    nextId,
  );
  addVehicle(
    fleet,
    {
      name: 'Boat 1',
      transport: 'boat',
      typeId: 'river_barge',
      routeId: 32,
      tile: { x: 12, y: 12 },
      status: 'waitingForRoute',
      alert: 'Dock not connected.',
      incomeTotal: 70,
      runningCostTotal: 20,
    },
    nextId,
  );
  addVehicle(
    fleet,
    {
      name: 'Plane 1',
      transport: 'plane',
      typeId: 'sky_hopper',
      routeId: 33,
      tile: { x: 13, y: 13 },
      status: 'dwelling',
      dwellTicks: 5,
      dwellReason: 'dwell',
      alert: '   ',
      incomeTotal: 20,
      runningCostTotal: 5,
    },
    nextId,
  );
  return { fleet, nextId };
}

describe('FLT-019 fleet and route summary helpers', () => {
  test('empty fleet summary and routes have zero counts and no alerts', () => {
    const fleet = createFleetState();
    const summary = summarizeFleet(fleet);
    expect(summary.totalVehicles).toBe(0);
    expect(summary.totalUnits).toBe(0);
    expect(summary.byTransport).toEqual({ truck: 0, train: 0, plane: 0, boat: 0 });
    expect(summary.byStatus).toEqual({
      idle: 0,
      driving: 0,
      dwelling: 0,
      waitingForRoute: 0,
      queued: 0,
      servicing: 0,
      sold: 0,
      paused: 0,
    });
    expect(summary.incomeTotal).toBe(0);
    expect(summary.runningCostTotal).toBe(0);
    expect(summary.netTotal).toBe(0);
    expect(summary.alerted).toEqual([]);
    expect(listFleetAlerts(fleet)).toEqual([]);
    expect(summarizeRoutes(fleet)).toEqual([]);
    expect(summarizeRoute(fleet, 999)).toBeNull();
  });

  test('mixed fleet counts transports and statuses with whole money totals and alert list', () => {
    const { fleet } = mixedFleet();
    const before = JSON.stringify(fleet);
    const summary = summarizeFleet(fleet);

    expect(summary.totalVehicles).toBe(5);
    expect(summary.totalUnits).toBe(7);
    expect(summary.byTransport).toEqual({ truck: 2, train: 1, plane: 1, boat: 1 });
    expect(summary.byStatus).toEqual({
      idle: 1,
      driving: 1,
      dwelling: 1,
      waitingForRoute: 1,
      queued: 0,
      servicing: 0,
      sold: 0,
      paused: 1,
    });

    // 100.4 + 40 + 300 + 70 + 20 = 530.4 -> 530; 25.6 + 10 + 120 + 20 + 5 = 180.6 -> 181.
    expect(Number.isInteger(summary.incomeTotal)).toBe(true);
    expect(Number.isInteger(summary.runningCostTotal)).toBe(true);
    expect(summary.incomeTotal).toBe(530);
    expect(summary.runningCostTotal).toBe(181);
    expect(summary.netTotal).toBe(349);

    expect(summary.alerted).toEqual([
      {
        vehicleId: fleet.vehicles[1].id,
        name: 'Truck 2',
        transport: 'truck',
        status: 'idle',
        alert: 'No route to stop.',
      },
      {
        vehicleId: fleet.vehicles[3].id,
        name: 'Boat 1',
        transport: 'boat',
        status: 'waitingForRoute',
        alert: 'Dock not connected.',
      },
    ]);
    expect(listFleetAlerts(fleet)).toEqual(summary.alerted);
    expect(JSON.stringify(fleet)).toBe(before);
  });

  test('per-route summaries aggregate assigned vehicles and keep zero-vehicle routes', () => {
    const { fleet } = mixedFleet();
    const before = JSON.stringify(fleet);

    // Truck route: 100.4 + 40 = 140.4 -> 140; cost 25.6 + 10 = 35.6 -> 36; net 104.
    expect(summarizeRoute(fleet, 30)).toEqual({
      routeId: 30,
      name: 'Farm to mill',
      transport: 'truck',
      vehicleCount: 2,
      incomeTotal: 140,
      runningCostTotal: 36,
      netTotal: 104,
    });
    expect(summarizeRoute(fleet, 31)).toEqual({
      routeId: 31,
      name: 'Rail link',
      transport: 'train',
      vehicleCount: 1,
      incomeTotal: 300,
      runningCostTotal: 120,
      netTotal: 180,
    });
    expect(summarizeRoute(fleet, 32)).toEqual({
      routeId: 32,
      name: 'River run',
      transport: 'boat',
      vehicleCount: 1,
      incomeTotal: 70,
      runningCostTotal: 20,
      netTotal: 50,
    });
    expect(summarizeRoute(fleet, 33)).toEqual({
      routeId: 33,
      name: 'Air mail',
      transport: 'plane',
      vehicleCount: 1,
      incomeTotal: 20,
      runningCostTotal: 5,
      netTotal: 15,
    });
    expect(summarizeRoute(fleet, 34)).toEqual({
      routeId: 34,
      name: 'Empty route',
      transport: 'truck',
      vehicleCount: 0,
      incomeTotal: 0,
      runningCostTotal: 0,
      netTotal: 0,
    });
    expect(summarizeRoute(fleet, 999)).toBeNull();

    const all = summarizeRoutes(fleet);
    expect(all.map((r) => r.routeId)).toEqual([30, 31, 32, 33, 34]);
    expect(all.find((r) => r.routeId === 34)?.vehicleCount).toBe(0);
    expect(summarizeRoutes(fleet)).toEqual(all);
    expect(JSON.stringify(fleet)).toBe(before);
  });

  test('100-vehicle fleet totals stay deterministic and exact', () => {
    let next = 5000;
    const nextId = () => next++;
    const fleet = createFleetState();
    addTestRoutes(fleet);

    let expectedIncome = 0;
    let expectedCost = 0;
    for (let i = 0; i < 100; i++) {
      const routeId = i < 60 ? 30 : i < 80 ? 31 : i < 90 ? 33 : 32;
      const transport = i < 60 ? 'truck' : i < 80 ? 'train' : i < 90 ? 'plane' : 'boat';
      const typeId =
        transport === 'truck'
          ? 'small_truck'
          : transport === 'train'
            ? 'freight_hauler'
            : transport === 'plane'
              ? 'sky_hopper'
              : 'river_barge';
      const income = (i + 1) * 10;
      const cost = i * 3;
      expectedIncome += income;
      expectedCost += cost;
      addVehicle(
        fleet,
        {
          name: `${transport} ${i + 1}`,
          transport,
          typeId,
          routeId,
          tile: { x: i % 64, y: (i * 3) % 64 },
          status: i % 2 === 0 ? 'idle' : 'driving',
          ...(i % 2 === 1
            ? {
                path: [
                  { x: i % 64, y: (i * 3) % 64 },
                  { x: (i + 1) % 64, y: (i * 3) % 64 },
                ],
                pathIndex: 0,
                progress: 0.25,
              }
            : {}),
          alert: i % 25 === 0 ? `Alert ${i}` : null,
          incomeTotal: income,
          runningCostTotal: cost,
        },
        nextId,
      );
    }

    const summary = summarizeFleet(fleet);
    expect(summary.totalVehicles).toBe(100);
    expect(summary.byTransport).toEqual({ truck: 60, train: 20, plane: 10, boat: 10 });
    expect(summary.byStatus.idle).toBe(50);
    expect(summary.byStatus.driving).toBe(50);
    expect(summary.incomeTotal).toBe(expectedIncome);
    expect(summary.runningCostTotal).toBe(expectedCost);
    expect(summary.netTotal).toBe(expectedIncome - expectedCost);
    expect(summary.alerted.map((a) => a.alert)).toEqual(['Alert 0', 'Alert 25', 'Alert 50', 'Alert 75']);

    const route30 = summarizeRoute(fleet, 30)!;
    expect(route30.vehicleCount).toBe(60);
    expect(route30.incomeTotal).toBe(18300);
    expect(route30.runningCostTotal).toBe(5310);
    expect(summarizeRoutes(fleet).map((r) => r.vehicleCount)).toEqual([60, 20, 10, 10, 0]);
  });

  test('summary source is plain TypeScript with no Three.js or render imports', () => {
    const root = path.resolve(import.meta.dir, '../../..');
    const source = readFileSync(path.join(root, 'src/sim/fleet/summary.ts'), 'utf8');
    expect(source).not.toMatch(/\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/);
    expect(source).not.toMatch(/from\s+['"][^'"]*render[^'"]*['"]/);
  });
});
