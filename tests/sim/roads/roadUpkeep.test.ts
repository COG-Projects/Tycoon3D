import { describe, expect, test } from 'bun:test';
import { ROAD_SURFACE_DEFS, ROAD_SURFACE_IDS, getRoadSurfaceDef } from '../../../src/data/roads';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import {
  ROAD_GAME_DAYS_PER_MINUTE,
  ROAD_PAYBACK_WINDOW_MINUTES,
  calculateRoadUpkeepCost,
  estimateRoadPayback,
  getRoadPaybackWindow,
  getRoadUpkeepCost,
  getRoadUpkeepPerTilePerDay,
} from '../../../src/sim/roads/maintenance';
import {
  GAME_DAYS_PER_MINUTE,
  PAYBACK_WINDOW_MINUTES,
  formatBalanceReport,
  runBalance,
} from '../../../scripts/balance';

// ECO-022: road upkeep rates live in src/data/roads.ts and are applied by the maintenance
// helper. The retuned rates keep an 18-tile dirt lane inside the 5-15 minute payback
// window, and scripts/balance.ts reports the same upkeep numbers as the helper.

const SMALL_TRUCK = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck')!;
const RETUNED_RATES = { dirt: 0.05, paved: 0.12, highway: 0.25 } as const;

describe('ECO-022 road upkeep rates and payback helper', () => {
  test('retuned road upkeep rates are defined in data/roads.ts and applied by the helper', () => {
    // The data table carries the retuned daily upkeep rates.
    expect(ROAD_SURFACE_DEFS.map((def) => def.upkeepPerTilePerDay)).toEqual([
      RETUNED_RATES.dirt,
      RETUNED_RATES.paved,
      RETUNED_RATES.highway,
    ]);
    expect(Object.isFrozen(ROAD_SURFACE_DEFS[0])).toBe(true);

    // The maintenance helper applies exactly the rates from the data table.
    expect(getRoadUpkeepPerTilePerDay()).toBe(RETUNED_RATES.dirt);
    for (const surface of ROAD_SURFACE_IDS) {
      expect(getRoadUpkeepPerTilePerDay(surface)).toBe(getRoadSurfaceDef(surface).upkeepPerTilePerDay);
      expect(getRoadUpkeepPerTilePerDay(surface)).toBe(RETUNED_RATES[surface]);
    }
    expect(() => getRoadUpkeepPerTilePerDay('gravel' as never)).toThrow('Unknown road surface');

    // Rates rise from dirt to highway and stay far below the RD-006 maintenance table.
    expect(RETUNED_RATES.dirt).toBeLessThan(RETUNED_RATES.paved);
    expect(RETUNED_RATES.paved).toBeLessThan(RETUNED_RATES.highway);
    for (const def of ROAD_SURFACE_DEFS) {
      expect(def.upkeepPerTilePerDay).toBeLessThan(def.maintenancePerTilePerDay);
      expect(def.upkeepPerTilePerDay).toBeGreaterThan(0);
    }
  });

  test('upkeep costs follow tiles, surface and days and stay in cents', () => {
    // An 18-tile dirt lane costs $0.90 per day and $27.00 per 30-day month.
    expect(getRoadUpkeepCost('dirt', 18)).toBe(0.9);
    expect(getRoadUpkeepCost('dirt', 18, 1)).toBe(0.9);
    expect(getRoadUpkeepCost('dirt', 18, 30)).toBe(27);
    expect(getRoadUpkeepCost('paved', 18)).toBe(2.16);
    expect(getRoadUpkeepCost('highway', 18)).toBe(4.5);
    expect(getRoadUpkeepCost('dirt', 10, 30)).toBe(15);
    expect(getRoadUpkeepCost('paved', 10, 30)).toBe(36);
    expect(getRoadUpkeepCost('highway', 10, 30)).toBe(75);

    // Zero or negative tiles and zero days cost nothing; bad input still throws.
    expect(getRoadUpkeepCost('dirt', 0)).toBe(0);
    expect(getRoadUpkeepCost('dirt', -3)).toBe(0);
    expect(getRoadUpkeepCost('dirt', 18, 0)).toBe(0);
    expect(getRoadUpkeepCost('dirt', 3)).toBe(0.15);
    expect(() => getRoadUpkeepCost('dirt', 1, -1)).toThrow('non-negative finite');
    expect(() => getRoadUpkeepCost('dirt', 1, Number.NaN)).toThrow('non-negative finite');
    expect(() => getRoadUpkeepCost('gravel' as never, 1, 1)).toThrow('Unknown road surface');

    // Whole-network upkeep uses the same rates per surface count.
    expect(calculateRoadUpkeepCost({ dirt: 18 }, 1)).toBe(0.9);
    expect(calculateRoadUpkeepCost({ dirt: 18 }, 30)).toBe(27);
    expect(calculateRoadUpkeepCost({ dirt: 18, paved: 10, highway: 4 }, 1)).toBe(0.9 + 1.2 + 1);
    expect(calculateRoadUpkeepCost({ dirt: 0, paved: 0, highway: 0 }, 30)).toBe(0);
    expect(calculateRoadUpkeepCost({}, 30)).toBe(0);
    expect(calculateRoadUpkeepCost({ dirt: 2.9 }, 1)).toBe(0.1);
    expect(() => calculateRoadUpkeepCost(null as never, 1)).toThrow('Road surface counts');
    expect(() => calculateRoadUpkeepCost({ dirt: 18 }, -5)).toThrow('non-negative finite');
  });

  test('payback helper adds road upkeep and classifies the 5-15 minute window', () => {
    expect(ROAD_GAME_DAYS_PER_MINUTE).toBe(GAME_DAYS_PER_MINUTE);
    expect(ROAD_PAYBACK_WINDOW_MINUTES).toEqual(PAYBACK_WINDOW_MINUTES);
    expect(ROAD_PAYBACK_WINDOW_MINUTES).toEqual({ min: 5, max: 15 });

    const quote = estimateRoadPayback({
      upfrontCost: 7_000,
      revenuePerDay: 45,
      runningCostPerDay: 2,
      roadTiles: 18,
      surface: 'dirt',
    });
    expect(quote.surface).toBe('dirt');
    expect(quote.roadTiles).toBe(18);
    expect(quote.upkeepPerTilePerDay).toBe(RETUNED_RATES.dirt);
    expect(quote.upkeepPerDay).toBe(0.9);
    expect(quote.dailyRunningCost).toBe(2.9);
    expect(quote.dailyProfit).toBeCloseTo(42.1, 10);
    expect(quote.paybackDays).toBeCloseTo(7_000 / 42.1, 10);
    expect(quote.paybackMinutes).toBeCloseTo(7_000 / 42.1 / 30, 10);
    expect(quote.paybackWindow).toBe('within');

    // The surface changes upkeep and payback; the default surface is dirt.
    const defaultSurface = estimateRoadPayback({
      upfrontCost: 7_000,
      revenuePerDay: 45,
      runningCostPerDay: 2,
      roadTiles: 18,
    });
    expect(defaultSurface).toEqual(quote);
    const highway = estimateRoadPayback({
      upfrontCost: 7_000,
      revenuePerDay: 45,
      runningCostPerDay: 2,
      roadTiles: 18,
      surface: 'highway',
    });
    expect(highway.upkeepPerDay).toBe(4.5);
    expect(highway.dailyProfit).toBeCloseTo(38.5, 10);
    expect(highway.paybackMinutes!).toBeGreaterThan(quote.paybackMinutes!);
    expect(highway.paybackWindow).toBe('within');

    // Modes without road tiles pay no upkeep.
    const noRoad = estimateRoadPayback({
      upfrontCost: 15_000,
      revenuePerDay: 45,
      runningCostPerDay: 4,
      roadTiles: 0,
    });
    expect(noRoad.upkeepPerDay).toBe(0);
    expect(noRoad.dailyRunningCost).toBe(4);
    expect(noRoad.dailyProfit).toBeCloseTo(41, 10);

    // A lane that cannot cover its costs never pays back.
    const loss = estimateRoadPayback({
      upfrontCost: 7_000,
      revenuePerDay: 2.5,
      runningCostPerDay: 2,
      roadTiles: 18,
    });
    expect(loss.dailyProfit).toBeLessThan(0);
    expect(loss.paybackDays).toBeNull();
    expect(loss.paybackMinutes).toBeNull();
    expect(loss.paybackWindow).toBe('never');

    // Window edges: 5 and 15 minutes are inside, outside values are not.
    expect(getRoadPaybackWindow(null)).toBe('never');
    expect(getRoadPaybackWindow(4.9)).toBe('below');
    expect(getRoadPaybackWindow(5)).toBe('within');
    expect(getRoadPaybackWindow(15)).toBe('within');
    expect(getRoadPaybackWindow(15.1)).toBe('above');

    // Bad inputs are rejected instead of producing NaN payback numbers.
    expect(() =>
      estimateRoadPayback({ upfrontCost: -1, revenuePerDay: 50, runningCostPerDay: 2, roadTiles: 18 }),
    ).toThrow('upfrontCost');
    expect(() =>
      estimateRoadPayback({ upfrontCost: 7_000, revenuePerDay: Number.NaN, runningCostPerDay: 2, roadTiles: 18 }),
    ).toThrow('revenuePerDay');
    expect(() =>
      estimateRoadPayback({ upfrontCost: 7_000, revenuePerDay: 50, runningCostPerDay: Infinity, roadTiles: 18 }),
    ).toThrow('runningCostPerDay');
    expect(() =>
      estimateRoadPayback({ upfrontCost: 7_000, revenuePerDay: 50, runningCostPerDay: 2, roadTiles: -1 }),
    ).toThrow('roadTiles');
    expect(() =>
      estimateRoadPayback({
        upfrontCost: 7_000,
        revenuePerDay: 50,
        runningCostPerDay: 2,
        roadTiles: 18,
        surface: 'gravel' as never,
      }),
    ).toThrow('Unknown road surface');
    expect(() => estimateRoadPayback(null as never)).toThrow('payback input');
  });

  test('an 18-tile dirt lane stays inside the payback window with the retuned rates', () => {
    const result = runBalance();
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    const shortHaul = result.lanes.find((lane) => lane.id === 'short_haul')!;
    expect(shortHaul.distanceTiles).toBe(18);
    expect(shortHaul.winner).toBe('truck');

    const truck = shortHaul.rows.find((row) => row.mode === 'truck')!;
    expect(truck.distanceTiles).toBe(18);
    expect(truck.vehicleIds).toEqual(['small_truck']);
    expect(truck.vehicleRunningCostPerDay).toBe(SMALL_TRUCK.runningCostPerDay);
    expect(truck.roadUpkeepPerDay).toBe(0.9);
    expect(truck.runningCostPerDay).toBeCloseTo(SMALL_TRUCK.runningCostPerDay + 0.9, 10);
    expect(truck.dailyProfit).toBeCloseTo(truck.revenuePerDay - truck.runningCostPerDay, 10);

    // The balance row and the payback helper agree on every payback number.
    const quote = estimateRoadPayback({
      upfrontCost: truck.upfrontCost,
      revenuePerDay: truck.revenuePerDay,
      runningCostPerDay: truck.vehicleRunningCostPerDay,
      roadTiles: truck.distanceTiles,
      surface: 'dirt',
    });
    expect(quote.upkeepPerDay).toBe(truck.roadUpkeepPerDay);
    expect(quote.paybackDays).toBeCloseTo(truck.paybackDays!, 10);
    expect(quote.paybackMinutes).toBeCloseTo(truck.paybackMinutes!, 10);
    expect(quote.paybackWindow).toBe(truck.paybackWindow);

    // The retuned dirt rate keeps the lane inside 5-15 minutes and keeps trucks winning.
    expect(truck.paybackWindow).toBe('within');
    expect(truck.paybackMinutes!).toBeGreaterThanOrEqual(5);
    expect(truck.paybackMinutes!).toBeLessThanOrEqual(15);
    expect(truck.profitable).toBe(true);
    for (const other of shortHaul.rows.filter((row) => row.mode !== 'truck')) {
      expect(truck.profit5Years).toBeGreaterThan(other.profit5Years);
    }
  });

  test('scripts/balance.ts reports the same upkeep numbers as the maintenance helper', () => {
    const result = runBalance();
    const expectedDirt18 = calculateRoadUpkeepCost({ dirt: 18 }, 1);
    expect(expectedDirt18).toBe(getRoadUpkeepCost('dirt', 18));

    for (const lane of result.lanes) {
      for (const row of lane.rows) {
        if (row.mode === 'truck') {
          // Road modes pay upkeep for their lane tiles at the helper rates.
          expect(row.roadUpkeepPerDay).toBe(getRoadUpkeepCost('dirt', row.distanceTiles));
          expect(row.roadUpkeepPerDay).toBe(calculateRoadUpkeepCost({ dirt: row.distanceTiles }, 1));
          expect(row.runningCostPerDay).toBeCloseTo(row.vehicleRunningCostPerDay + row.roadUpkeepPerDay, 10);
        } else {
          // Train, boat and plane rows run no road tiles.
          expect(row.roadUpkeepPerDay).toBe(0);
          expect(row.runningCostPerDay).toBeCloseTo(row.vehicleRunningCostPerDay, 10);
        }
        expect(row.dailyProfit).toBeCloseTo(row.revenuePerDay - row.runningCostPerDay, 10);
      }
    }

    // Every chain link is an 18-tile dirt truck link; chain upkeep sums the link upkeep.
    for (const chain of result.chains) {
      let linkUpkeep = 0;
      let linkRunning = 0;
      for (const link of chain.links) {
        expect(link.route.mode).toBe('truck');
        expect(link.route.distanceTiles).toBe(18);
        expect(link.route.roadUpkeepPerDay).toBe(expectedDirt18);
        linkUpkeep += link.route.roadUpkeepPerDay;
        linkRunning += link.route.runningCostPerDay;
      }
      expect(chain.roadUpkeepPerDay).toBeCloseTo(linkUpkeep, 10);
      expect(chain.roadUpkeepPerDay).toBeCloseTo(expectedDirt18 * chain.links.length, 10);
      expect(chain.runningCostPerDay).toBeCloseTo(linkRunning, 10);
      expect(chain.dailyProfit).toBeCloseTo(chain.revenuePerDay - chain.runningCostPerDay, 10);
    }

    // The printed report shows the retuned rates and the same upkeep numbers.
    const report = formatBalanceReport(result);
    expect(report).toContain('Road upkeep rates (retuned, per tile per day): dirt $0.05, paved $0.12, highway $0.25');
    expect(report).toContain(`18-tile dirt lane $${expectedDirt18.toFixed(2)}/day`);
    expect(report).toContain(`upkeep $${expectedDirt18.toFixed(2)}/day`);
    expect(report).toContain('Dominant vehicle: none');
    expect(report).toContain('Failures: none');
  });
});
