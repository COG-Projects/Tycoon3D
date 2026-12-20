import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  BALANCE_LANES,
  GAME_DAYS_PER_MINUTE,
  MODE_SPLIT_LANES,
  PAYBACK_WINDOW_MINUTES,
  REAL_SECONDS_PER_GAME_DAY,
  VEHICLE_BALANCE_COUNTS,
  VEHICLE_BALANCE_ROSTER,
  bestOnLane,
  measureVehicleType,
  runVehicleBalance,
  type BalanceLane,
} from '../../src/data/vehicles/balance';
import type { TransportKind } from '../../src/data/vehicles/types';

const TRANSPORTS: readonly TransportKind[] = ['truck', 'train', 'plane', 'boat'];

describe('VEH-008 vehicle balance pass', () => {
  test('covers all 78 vehicle types across every mode, class and era', () => {
    expect(VEHICLE_BALANCE_ROSTER.length).toBe(78);
    expect(VEHICLE_BALANCE_COUNTS).toEqual({ total: 78, truck: 24, loco: 16, wagon: 6, plane: 16, boat: 16 });
    // VEH-019: the boat E-Tanker is e_ship_tanker, so every vehicle id is unique on its own.
    expect(new Set(VEHICLE_BALANCE_ROSTER.map((type) => type.id)).size).toBe(78);
    expect(new Set(VEHICLE_BALANCE_ROSTER.map((type) => `${type.transport}:${type.id}`)).size).toBe(78);

    const byTransport = VEHICLE_BALANCE_ROSTER.reduce<Record<TransportKind, number>>(
      (acc, type) => {
        acc[type.transport]++;
        return acc;
      },
      { truck: 0, train: 0, plane: 0, boat: 0 },
    );
    expect(byTransport).toEqual({ truck: 24, train: 22, plane: 16, boat: 16 });

    // Every transport, class and era has at least one type.
    const classEra = new Set<string>();
    for (const type of VEHICLE_BALANCE_ROSTER) {
      expect(type.id.length).toBeGreaterThan(0);
      expect(type.purchaseCost).toBeGreaterThan(0);
      expect(type.runningCostPerDay).toBeGreaterThan(0);
      expect(type.reliability).toBeGreaterThan(0);
      expect(type.reliability).toBeLessThanOrEqual(1);
      classEra.add(`${type.transport}:${type.vehicleClass}:${type.era}`);
    }
    for (const transport of TRANSPORTS) {
      const types = VEHICLE_BALANCE_ROSTER.filter((type) => type.transport === transport);
      const eras = new Set(types.map((type) => type.era));
      expect([...eras].sort()).toEqual([1, 2, 3, 4]);
      const classes = new Set(types.map((type) => type.vehicleClass));
      expect(classes.size).toBeGreaterThanOrEqual(4);
    }
    expect(classEra.size).toBeGreaterThanOrEqual(30);
  });

  test('every type has a viable route and payback window, with no above-target or never rows', () => {
    const result = runVehicleBalance();
    expect(result.failures).toEqual([]);
    expect(result.rows.length).toBe(78);
    expect(result.counts).toEqual(VEHICLE_BALANCE_COUNTS);

    const windows = { within: 0, below: 0, above: 0, never: 0 };
    for (const row of result.rows) {
      expect(row.viable, `${row.id} viable`).toBe(true);
      expect(row.dailyProfit, `${row.id} profit`).toBeGreaterThan(0);
      expect(row.revenuePerDay).toBeGreaterThan(row.runningCostPerDay);
      expect(row.paybackDays).not.toBeNull();
      expect(row.paybackMinutes).not.toBeNull();
      expect(row.paybackMinutes!, `${row.id} payback`).toBeGreaterThan(0);
      expect(row.paybackMinutes!, `${row.id} payback`).toBeLessThanOrEqual(PAYBACK_WINDOW_MINUTES.max);
      expect(row.paybackWindow === 'within' || row.paybackWindow === 'below', `${row.id} window`).toBe(true);
      expect(row.upfrontCost).toBe(row.purchaseCost + row.infrastructureCost);
      expect(row.payloadUnits).toBeGreaterThan(0);
      expect(row.payloadUnits).toBeLessThanOrEqual(row.capacity);
      expect(row.shippedUnitsPerDay).toBeGreaterThan(0);
      windows[row.paybackWindow]++;
    }
    expect(windows.above).toBe(0);
    expect(windows.never).toBe(0);
    expect(windows.within).toBeGreaterThan(0);
    expect(windows.within + windows.below).toBe(78);

    // Every class and era has at least one viable row, and every transport has at least one
    // type inside the 5-15 minute window.
    const groups = new Map<string, typeof result.rows[number][]>();
    for (const row of result.rows) {
      const key = `${row.transport}:${row.vehicleClass}:${row.era}`;
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
    for (const [key, rows] of groups) {
      expect(rows.some((row) => row.viable), `${key} viable`).toBe(true);
    }
    for (const transport of TRANSPORTS) {
      const rows = result.rows.filter((row) => row.transport === transport);
      expect(rows.some((row) => row.paybackWindow === 'within'), `${transport} within window`).toBe(true);
    }

    // Report text records the counts, window, winners and failures.
    expect(result.report).toContain('78 types');
    expect(result.report).toContain('24 trucks');
    expect(result.report).toContain('16 locos');
    expect(result.report).toContain('6 wagons');
    expect(result.report).toContain('16 planes');
    expect(result.report).toContain('16 boats');
    expect(result.report).toContain('payback window 5-15 min');
    expect(result.report).toContain('mode winners (era 1)');
    expect(result.report).toContain('failures 0');
    expect(REAL_SECONDS_PER_GAME_DAY).toBe(2);
    expect(GAME_DAYS_PER_MINUTE).toBe(30);
  });

  test('mode split matches section 11 and no single type dominates every lane', () => {
    const result = runVehicleBalance();
    expect(result.laneWinners.truck?.transport).toBe('truck');
    expect(result.laneWinners.train?.transport).toBe('train');
    expect(result.laneWinners.boat?.transport).toBe('boat');
    expect(result.laneWinners.plane?.transport).toBe('plane');
    expect(result.laneWinners.truck?.vehicleId).toBe('small_truck');

    // All-era lane winners differ across lanes: no one type wins every lane.
    const allWinners = Object.values(result.dominanceWinners).map((winner) => winner?.vehicleId);
    expect(allWinners.every((id) => typeof id === 'string')).toBe(true);
    expect(new Set(allWinners).size).toBeGreaterThanOrEqual(2);
    expect(result.dominanceWinners.truck?.vehicleId).not.toBe(result.dominanceWinners.train?.vehicleId);
    expect(result.dominanceWinners.boat?.vehicleId).not.toBe(result.dominanceWinners.plane?.vehicleId);

    // Lane targets: trucks win short, trains win long rail, boats win long water, planes win long air.
    const shortLane = MODE_SPLIT_LANES.truck;
    const railLane = MODE_SPLIT_LANES.train;
    const waterLane = MODE_SPLIT_LANES.boat;
    const airLane = MODE_SPLIT_LANES.plane;
    expect(shortLane.distanceTiles).toBeLessThan(30);
    expect(railLane.distanceTiles).toBeGreaterThan(40);
    expect(waterLane.distanceTiles).toBeGreaterThan(40);
    expect(airLane.distanceTiles).toBeGreaterThan(60);
    expect(bestOnLane(shortLane, ['truck'], 1)?.transport).toBe('truck');
    expect(bestOnLane(railLane, ['train'], 1)?.transport).toBe('train');
    expect(bestOnLane(waterLane, ['boat'], 1)?.transport).toBe('boat');
    expect(bestOnLane(airLane, ['plane'], 1)?.transport).toBe('plane');
    expect(bestOnLane(shortLane, [])).toBeNull();
  });

  test('electric types cost more to buy and offset that price with lower running cost', () => {
    let lowerRunClasses = 0;
    for (const transport of TRANSPORTS) {
      const types = VEHICLE_BALANCE_ROSTER.filter((type) => type.transport === transport);
      const classes = new Set(types.map((type) => type.vehicleClass));
      let transportHasLowerRun = false;
      for (const vehicleClass of classes) {
        const line = types.filter((type) => type.vehicleClass === vehicleClass).sort((a, b) => a.era - b.era);
        const latest = line[line.length - 1]!;
        if (latest.era !== 4) continue;
        const previous = line[line.length - 2]!;
        expect(latest.purchaseCost, `${latest.id} price vs ${previous.id}`).toBeGreaterThan(previous.purchaseCost);
        if (latest.runningCostPerDay < previous.runningCostPerDay) {
          lowerRunClasses += 1;
          transportHasLowerRun = true;
        }
      }
      expect(transportHasLowerRun, `${transport} electric running cost`).toBe(true);
    }
    // Most classes (all but the two tiny starter van/box lines) run cheaper in era 4.
    expect(lowerRunClasses).toBeGreaterThanOrEqual(14);

    // Specific electric examples: cheaper to run than the era 3 type in the same class.
    const eTipper = VEHICLE_BALANCE_ROSTER.find((type) => type.id === 'e_tipper')!;
    const heavyTipper = VEHICLE_BALANCE_ROSTER.find((type) => type.id === 'heavy_tipper')!;
    expect(eTipper.purchaseCost).toBeGreaterThan(heavyTipper.purchaseCost);
    expect(eTipper.runningCostPerDay).toBeLessThan(heavyTipper.runningCostPerDay);
    const eJumbo = VEHICLE_BALANCE_ROSTER.find((type) => type.id === 'e_jumbo')!;
    const jumbo = VEHICLE_BALANCE_ROSTER.find((type) => type.id === 'jumbo_freighter')!;
    expect(eJumbo.purchaseCost).toBeGreaterThan(jumbo.purchaseCost);
    expect(eJumbo.runningCostPerDay).toBeLessThan(jumbo.runningCostPerDay);
  });

  test('measureVehicleType handles custom lanes and the source stays plain TypeScript', () => {
    const smallTruck = VEHICLE_BALANCE_ROSTER.find((type) => type.id === 'small_truck')!;
    const lane: BalanceLane = { ...BALANCE_LANES.truck, distanceTiles: 10, supplyPerDay: 5 };
    const row = measureVehicleType(smallTruck, lane);
    expect(row.id).toBe('small_truck');
    expect(row.transport).toBe('truck');
    expect(row.role).toBe('truck');
    expect(row.cargoId).toBe('grain');
    expect(row.cargoClass).toBe('bulk');
    expect(row.viable).toBe(true);
    expect(Number.isFinite(row.paybackMinutes)).toBe(true);

    // A lane cargo the type cannot carry uses the unsuitable multiplier and still measures.
    const planeLane: BalanceLane = { ...BALANCE_LANES.plane, cargoId: 'grain' };
    const plane = VEHICLE_BALANCE_ROSTER.find((type) => type.id === 'sky_hopper')!;
    const planeRow = measureVehicleType(plane, planeLane, true);
    expect(planeRow.cargoId).toBe('grain');
    expect(planeRow.cargoClass).toBe('bulk');
    expect(planeRow.dailyProfit).toBeLessThan(measureVehicleType(plane, BALANCE_LANES.plane, true).dailyProfit);

    const source = readFileSync(fileURLToPath(new URL('../../src/data/vehicles/balance.ts', import.meta.url)), 'utf8');
    expect(source).not.toContain("from 'three'");
    expect(source).not.toContain('from "three"');
    expect(source).not.toContain('/render/');
    expect(source).not.toContain('/sim/');
  });
});
