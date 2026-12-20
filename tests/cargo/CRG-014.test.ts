import { describe, expect, test } from 'bun:test';

import { CARGO_BY_ID } from '../../src/data/cargo/catalog';
import { COSTS, CARGO_CLASS_PAY_MULTIPLIERS, ECONOMY, PAYMENT_RULES } from '../../src/data/costs';
import { getRecipe } from '../../src/data/industries/catalog';
import { PRODUCTION_CHAINS, type ProductionChainDef } from '../../src/data/industries/chains';
import type { TruckVehicleType } from '../../src/data/vehicles/types';
import { calculatePayment, tripTotals } from '../../src/sim/cargo/payments';
import {
  advanceRecipeState,
  canRunRecipe,
  createRecipeState,
  PROGRESS_PER_BATCH,
  runRecipe,
  TICKS_PER_DAY,
  tickRecipeState,
} from '../../src/sim/cargo/recipes';
import {
  ageLot,
  ageLots,
  cargoValueFactor,
  loadLots,
  LOTS_SAVE_VERSION,
  mergeLots,
  saveLots,
  spoilTicksFor,
  valueFactorAtDays,
} from '../../src/sim/cargo/lots';
import {
  INDUSTRY_EVENT_SAVE_VERSION,
  advanceIndustryEvents,
  changeIndustryRecipes,
  closeIndustry,
  createIndustryEventWorld,
  expandIndustry,
  loadIndustryEvents,
  openIndustry,
  saveIndustryEvents,
  shrinkIndustry,
} from '../../src/sim/cargo/events';
import {
  ensureChainIndustriesOnMap,
  findProfitableChainRoutes,
} from '../../src/sim/cargo/chains';
import { createNewGameState } from '../../src/sim/core/state';
import { FLEET_VEHICLE_REGISTRY } from '../../src/sim/fleet/actions';

// Balance target: the best truck route of each chain pays back its truck, depot and two
// stops in at most this many game days (one day = 20 ticks = 2 s at 1x speed).
const MAX_PAYBACK_DAYS = 150;

function routeCapital(truckTypeId: string): number {
  const truck = FLEET_VEHICLE_REGISTRY.byId.get(truckTypeId) as TruckVehicleType | undefined;
  if (!truck) throw new Error(`Unknown truck type ${truckTypeId}`);
  return truck.purchaseCost + 2 * COSTS.stationBuild + COSTS.depotBuild;
}

describe('CRG-014 cargo and industry tests and balance', () => {
  test('balance harness: every chain is profitable with a reasonable payback', () => {
    const state = createNewGameState(2024);
    for (const chain of PRODUCTION_CHAINS) {
      ensureChainIndustriesOnMap(state, chain);
    }
    const reports = findProfitableChainRoutes(state);
    expect(reports.map((report) => report.chainId)).toEqual(PRODUCTION_CHAINS.map((chain) => chain.id));

    for (const report of reports) {
      const chain = PRODUCTION_CHAINS.find((item) => item.id === report.chainId) as ProductionChainDef;
      expect(report.routes.length).toBe(chain.links.length);
      for (const route of report.routes) {
        expect(route.profitPerDay).toBeGreaterThan(0);
        expect(route.profitable).toBe(true);
        expect(route.revenuePerDay).toBeGreaterThan(route.runningCostPerDay);
      }
      const best = report.bestProfitable;
      expect(best).not.toBeNull();
      if (!best) return;
      expect(best.profitPerDay).toBeGreaterThan(0);
      const paybackDays = routeCapital(best.truckTypeId) / best.profitPerDay;
      expect(paybackDays).toBeGreaterThan(0);
      expect(paybackDays).toBeLessThanOrEqual(MAX_PAYBACK_DAYS);
    }
  });

  test('recipe edge cases: forged recipes, missing inputs, caps and bad ticks', () => {
    const farm = createRecipeState('farm');
    const forged = {
      ...getRecipe('grow_grain'),
      outputs: [{ cargoId: 'bread', amount: 99 }],
    };
    runRecipe(farm, forged);
    expect(farm.stock).toEqual({ grain: 1 });
    expect(farm.stock.bread).toBeUndefined();

    expect(() => runRecipe(farm, getRecipe('mill_grain'))).toThrow();
    expect(() => advanceRecipeState(farm, -1)).toThrow();
    expect(() => createRecipeState('farm', { not_a_cargo: 1 })).toThrow();

    const steelMill = createRecipeState('steel_mill', { iron_ore: 5 });
    expect(canRunRecipe(steelMill, getRecipe('smelt_steel'))).toBe(false);
    expect(advanceRecipeState(steelMill, 2 * TICKS_PER_DAY)).toHaveLength(0);
    expect(steelMill.progress.smelt_steel).toBe(PROGRESS_PER_BATCH);
    expect(steelMill.stock).toEqual({ iron_ore: 5 });

    const mill = createRecipeState('mill', { grain: 100 });
    advanceRecipeState(mill, 30 * TICKS_PER_DAY);
    expect(mill.stock.flour).toBe(10);
    expect(mill.progress.mill_grain).toBe(PROGRESS_PER_BATCH);
    expect(tickRecipeState(mill)).toHaveLength(0);
  });

  test('industry event edge cases: closed industries, duplicate open, trims and saves', () => {
    const seed = {
      id: 'farm-1',
      typeId: 'farm',
      stock: { grain: 10 },
      outputCap: 10,
      inputCap: 4,
      catchmentRadius: 4,
    };
    const world = createIndustryEventWorld([seed], { seed: 3, day: 0 });

    expect(() =>
      openIndustry(world, { id: 'farm-1', typeId: 'farm', outputCap: 10, inputCap: 4 }),
    ).toThrow();
    expect(() => changeIndustryRecipes(world, 'farm-1', ['not_a_recipe'])).toThrow();
    expect(() => openIndustry(world, seed)).toThrow();

    shrinkIndustry(world, 'farm-1');
    const shrunk = world.industries[0]!;
    expect(shrunk.outputCap).toBe(8);
    expect(shrunk.stock.grain).toBe(8);
    expect(shrunk.catchmentRadius).toBe(3);

    closeIndustry(world, 'farm-1');
    expect(() => expandIndustry(world, 'farm-1')).toThrow();
    expect(() => shrinkIndustry(world, 'farm-1')).toThrow();
    expect(() => changeIndustryRecipes(world, 'farm-1', ['grow_grain'])).toThrow();
    expect(() => closeIndustry(world, 'farm-1')).toThrow();

    const a = createIndustryEventWorld([{ id: 'mill-1', typeId: 'mill', inputCap: 4 }], { seed: 5 });
    const b = createIndustryEventWorld([{ id: 'mill-1', typeId: 'mill', inputCap: 4 }], { seed: 5 });
    expect(advanceIndustryEvents(a, 14)).toEqual(advanceIndustryEvents(b, 14));

    const saved = saveIndustryEvents(world);
    expect(saved.version).toBe(INDUSTRY_EVENT_SAVE_VERSION);
    expect(loadIndustryEvents(saved).industries).toEqual(world.industries);
    expect(() => loadIndustryEvents({ ...saved, version: 99 })).toThrow();
    expect(() =>
      loadIndustryEvents({
        ...saved,
        industries: [{ ...saved.industries[0], stock: { grain: 999 } }],
      }),
    ).toThrow();
  });

  test('aging edge cases: fresh, decay, spoil and lot store round-trip', () => {
    // CRG-026: bread is fresh 4 days, decays 0.1 per day and spoils at 14 days.
    expect(cargoValueFactor('bread', 4 * TICKS_PER_DAY)).toBe(1);
    expect(cargoValueFactor('bread', 5 * TICKS_PER_DAY)).toBeCloseTo(0.9, 10);
    expect(cargoValueFactor('bread', 13 * TICKS_PER_DAY)).toBeCloseTo(0.1, 10);
    expect(cargoValueFactor('bread', 14 * TICKS_PER_DAY)).toBe(0);
    expect(cargoValueFactor('bread', spoilTicksFor('bread'))).toBe(0);
    expect(() => cargoValueFactor('bread', -1)).toThrow();
    expect(valueFactorAtDays({ freshDays: 0, decayPerDay: 1, spoilDays: 2 }, 1.5)).toBe(0);

    const lot = {
      id: 1,
      cargoId: 'bread',
      amount: 5,
      ageTicks: 0,
      sourceId: 2,
      stopId: 3,
      ownerCompanyId: 1,
    };
    const fresh = ageLot(lot, TICKS_PER_DAY);
    expect(fresh?.ageTicks).toBe(TICKS_PER_DAY);
    expect(ageLot(lot, 14 * TICKS_PER_DAY)).toBeNull();

    const lots = [
      { ...lot, id: 2, amount: 3 },
      { ...lot, id: 1, amount: 4 },
      { ...lot, id: 3, cargoId: 'milk', ageTicks: 13 * TICKS_PER_DAY },
    ];
    expect(ageLots(lots, 0).map((item) => item.id)).toEqual([1, 2]);
    const merged = mergeLots(lots);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.id).toBe(1);
    expect(merged[0]!.amount).toBe(7);

    const saved = saveLots(lots);
    expect(saved.version).toBe(LOTS_SAVE_VERSION);
    expect(loadLots(saved)).toEqual(merged);
    expect(() => loadLots({ version: 42, lots: [] })).toThrow();
  });

  test('payment edge cases: min distance, suitability, lateness, storage and spoilage', () => {
    const smallTruck = FLEET_VEHICLE_REGISTRY.byId.get('small_truck') as TruckVehicleType;
    const cityVan = FLEET_VEHICLE_REGISTRY.byId.get('city_van') as TruckVehicleType;
    const truck = { transport: 'truck' as const, unitTypes: [smallTruck] };

    expect(() =>
      calculatePayment({ cargoId: 'grain', amount: 0, distanceTiles: 10, tripTicks: 0, vehicle: truck }),
    ).toThrow();
    expect(() =>
      calculatePayment({ cargoId: 'grain', amount: 1, distanceTiles: -1, tripTicks: 0, vehicle: truck }),
    ).toThrow();
    expect(() =>
      calculatePayment({ cargoId: 'grain', amount: 1, distanceTiles: 1, tripTicks: 0, vehicle: truck }),
    ).not.toThrow();

    const short = calculatePayment({
      cargoId: 'grain',
      amount: 1,
      distanceTiles: 0,
      tripTicks: 0,
      vehicle: truck,
    });
    expect(short.effectiveDistance).toBe(PAYMENT_RULES.minDistanceTiles);
    expect(short.payment).toBeGreaterThan(0);

    const grain = CARGO_BY_ID.get('grain')!;
    const suitable = calculatePayment({
      cargoId: 'grain',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 0,
      vehicle: truck,
    });
    expect(suitable.suitable).toBe(true);
    expect(suitable.suitabilityMultiplier).toBe(PAYMENT_RULES.suitableMultiplier);
    expect(suitable.timeFactor).toBe(ECONOMY.timeFactorMax);
    const basePay =
      ECONOMY.deliveryFee + grain.payRatePerUnitPerTile * 10 * 10 * ECONOMY.timeFactorMax;
    const classPay = basePay * CARGO_CLASS_PAY_MULTIPLIERS[grain.cargoClass];
    const expectedSuitable = Math.round(classPay * PAYMENT_RULES.suitableMultiplier);
    expect(suitable.payment).toBe(expectedSuitable);

    const unsuitable = calculatePayment({
      cargoId: 'grain',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 0,
      vehicle: { transport: 'truck', unitTypes: [cityVan] },
    });
    expect(unsuitable.suitable).toBe(false);
    expect(unsuitable.suitabilityMultiplier).toBe(PAYMENT_RULES.unsuitableMultiplier);
    expect(unsuitable.payment).toBe(Math.round(classPay * PAYMENT_RULES.unsuitableMultiplier));

    const slow = calculatePayment({
      cargoId: 'grain',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 100_000,
      vehicle: truck,
    });
    expect(slow.timeFactor).toBe(ECONOMY.timeFactorMin);
    expect(slow.payment).toBeLessThan(suitable.payment);

    const spoiled = calculatePayment({
      cargoId: 'bread',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 0,
      ageTicks: spoilTicksFor('bread'),
      vehicle: { transport: 'truck', unitTypes: [smallTruck] },
    });
    expect(spoiled.freshnessFactor).toBe(0);
    expect(spoiled.payment).toBe(0);

    expect(
      tripTotals(
        [
          { distanceTiles: 10, tripTicks: 20 },
          { distanceTiles: 5, tripTicks: 10 },
        ],
        4,
      ),
    ).toEqual({ distanceTiles: 15, tripTicks: 34 });
    expect(() => tripTotals([], -1)).toThrow();
  });
});
