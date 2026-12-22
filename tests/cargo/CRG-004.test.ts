import { describe, expect, test } from 'bun:test';
import { CARGO_CATALOG } from '../../src/data/cargo/catalog';
import {
  getIndustry,
  getRecipe,
  INDUSTRY_CATALOG,
  inputCargosForIndustry,
  outputCargosForIndustry,
  RECIPE_CATALOG,
  recipesForIndustry,
} from '../../src/data/industries/catalog';
import {
  runtimeInputCargos,
  runtimeOutputCargos,
  stationRecipeSupply,
  takeProductionOutput,
} from '../../src/sim/cargo/runtime';
import { Simulation } from '../../src/sim/simulation';
import type { StationState } from '../../src/sim/types';
import {
  advanceRecipeState,
  canRunRecipe,
  createRecipeState,
  PROGRESS_PER_BATCH,
  progressPerTick,
  productionRecipesFor,
  RECIPE_RATE_SCALE,
  runRecipe,
  TICKS_PER_DAY,
  tickRecipeState,
  type RecipeRuntimeState,
} from '../../src/sim/cargo/recipes';

function stockOf(state: RecipeRuntimeState, cargoId: string): number {
  return state.stock[cargoId] ?? 0;
}

describe('CRG-004 recipe engine', () => {
  test('runs simple producer and processor recipes at exact catalog rates', () => {
    // Farm: 1.5 grain per day. Two days make 3 grain.
    const farm = createRecipeState('farm');
    expect(advanceRecipeState(farm, 2 * TICKS_PER_DAY)).toHaveLength(3);
    expect(farm.stock).toEqual({ grain: 3 });
    expect(farm.progress.grow_grain).toBe(0);

    // One day makes 1 grain and leaves half a batch in progress.
    const farmDay = createRecipeState('farm');
    expect(advanceRecipeState(farmDay, TICKS_PER_DAY)).toHaveLength(1);
    expect(stockOf(farmDay, 'grain')).toBe(1);
    expect(farmDay.progress.grow_grain).toBe(PROGRESS_PER_BATCH / 2);

    // Mill: 1.4 flour per day. Five days use 7 grain and make exactly 7 flour.
    const mill = createRecipeState('mill', { grain: 7 });
    const millBatches = advanceRecipeState(mill, 5 * TICKS_PER_DAY);
    expect(millBatches).toHaveLength(7);
    expect(millBatches.every((batch) => batch.recipeId === 'mill_grain')).toBe(true);
    expect(mill.stock).toEqual({ flour: 7 });
    expect(mill.progress.mill_grain).toBe(0);

    // One day at 1.4 per day finishes 1 batch and leaves 0.4 batch of progress (8,000,000 steps).
    const oneDay = createRecipeState('mill', { grain: 5 });
    expect(advanceRecipeState(oneDay, TICKS_PER_DAY)).toHaveLength(1);
    expect(oneDay.progress.mill_grain).toBe(
      progressPerTick(getRecipe('mill_grain')) * TICKS_PER_DAY - PROGRESS_PER_BATCH,
    );
  });

  test('multi-input recipes need every input and pause when one is missing', () => {
    const steelMill = createRecipeState('steel_mill', { iron_ore: 2 });
    expect(advanceRecipeState(steelMill, 2 * TICKS_PER_DAY)).toHaveLength(0);
    expect(steelMill.stock).toEqual({ iron_ore: 2 });
    // Paused at one full batch of progress, not building up more.
    expect(steelMill.progress.smelt_steel).toBe(PROGRESS_PER_BATCH);
    expect(canRunRecipe(steelMill, getRecipe('smelt_steel'))).toBe(false);

    // Stone arrives. The paused batch runs on the next tick and progress restarts from one tick.
    steelMill.stock.stone = 1;
    expect(tickRecipeState(steelMill)).toHaveLength(1);
    expect(steelMill.stock).toEqual({ iron_ore: 1, steel: 1 });
    expect(steelMill.progress.smelt_steel).toBe(progressPerTick(getRecipe('smelt_steel')));

    // Stone is missing again, so the remaining iron ore waits.
    expect(advanceRecipeState(steelMill, 2 * TICKS_PER_DAY)).toHaveLength(0);
    expect(steelMill.stock).toEqual({ iron_ore: 1, steel: 1 });
    expect(steelMill.progress.smelt_steel).toBe(PROGRESS_PER_BATCH);

    // Factory: planks and steel make goods. One input alone is not enough.
    const factory = createRecipeState('factory', { planks: 1 });
    expect(advanceRecipeState(factory, 2 * TICKS_PER_DAY)).toHaveLength(0);
    expect(factory.stock).toEqual({ planks: 1 });
    factory.stock.steel = 1;
    expect(advanceRecipeState(factory, 2 * TICKS_PER_DAY)).toHaveLength(1);
    expect(factory.stock).toEqual({ goods: 1 });
  });

  test('by-product recipes make the main output and the by-product', () => {
    const refinery = createRecipeState('refinery', { crude_oil: 10 });

    // 0.75 batches per day. Two days make 1 batch: 2 crude oil into 1 fuel and 1 chemical.
    const firstDay = advanceRecipeState(refinery, 2 * TICKS_PER_DAY);
    expect(firstDay).toHaveLength(1);
    expect(firstDay[0].recipeId).toBe('refine_oil');
    expect(firstDay[0].byproducts).toEqual([{ cargoId: 'chemicals', amount: 1 }]);
    expect(refinery.stock).toEqual({ crude_oil: 8, fuel: 1, chemicals: 1 });
    expect(refinery.progress.refine_oil).toBe(PROGRESS_PER_BATCH / 2);

    // Two more days finish the other 2 batches: 6 crude oil into 3 fuel and 3 chemicals in total.
    expect(advanceRecipeState(refinery, 2 * TICKS_PER_DAY)).toHaveLength(2);
    expect(refinery.stock).toEqual({ crude_oil: 4, fuel: 3, chemicals: 3 });
    expect(refinery.progress.refine_oil).toBe(0);
  });

  test('output storage caps pause production until all outputs have room', () => {
    const refinery = createRecipeState('refinery', { crude_oil: 100 });
    // 20 days at 0.75/day would make 15 batches, but fuel and chemicals each cap at 10.
    expect(advanceRecipeState(refinery, 20 * TICKS_PER_DAY)).toHaveLength(10);
    expect(refinery.stock).toEqual({ crude_oil: 80, fuel: 10, chemicals: 10 });
    expect(refinery.progress.refine_oil).toBe(PROGRESS_PER_BATCH);
    expect(tickRecipeState(refinery)).toHaveLength(0);
    expect(stockOf(refinery, 'crude_oil')).toBe(80);

    // Freeing one fuel slot is not enough while chemicals is full.
    refinery.stock.fuel = 9;
    expect(tickRecipeState(refinery)).toHaveLength(0);
    expect(refinery.stock).toEqual({ crude_oil: 80, fuel: 9, chemicals: 10 });

    // Freeing both outputs lets one batch run again, then it pauses again.
    refinery.stock.chemicals = 9;
    expect(tickRecipeState(refinery)).toHaveLength(1);
    expect(refinery.stock).toEqual({ crude_oil: 78, fuel: 10, chemicals: 10 });
    expect(refinery.progress.refine_oil).toBe(progressPerTick(getRecipe('refine_oil')));
    // While both outputs stay full, progress climbs back to one full batch and holds there.
    expect(tickRecipeState(refinery)).toHaveLength(0);
    expect(refinery.progress.refine_oil).toBe(2 * progressPerTick(getRecipe('refine_oil')));
    expect(advanceRecipeState(refinery, 30)).toEqual([]);
    expect(refinery.progress.refine_oil).toBe(PROGRESS_PER_BATCH);
  });

  test('a recipe that cannot run throws without changing state', () => {
    const mill = createRecipeState('mill');
    const before = JSON.stringify(mill);
    expect(canRunRecipe(mill, getRecipe('mill_grain'))).toBe(false);
    expect(() => runRecipe(mill, getRecipe('mill_grain'))).toThrow('cannot run');
    expect(JSON.stringify(mill)).toBe(before);

    // A recipe owned by another industry cannot run.
    const farm = createRecipeState('farm');
    expect(canRunRecipe(farm, getRecipe('mill_grain'))).toBe(false);
    expect(() => runRecipe(farm, getRecipe('mill_grain'))).toThrow('cannot run');

    // Consumers have no production recipes.
    const market = createRecipeState('market');
    expect(productionRecipesFor('market')).toEqual([]);
    expect(market.progress).toEqual({});
    expect(advanceRecipeState(market, 2 * TICKS_PER_DAY)).toEqual([]);
    expect(market.stock).toEqual({});
  });

  test('runs only the canonical catalog recipe for a recipe id', () => {
    const mill = createRecipeState('mill', { grain: 1 });
    const real = getRecipe('mill_grain');
    // A forged recipe object with a real id must not change what the mill makes.
    const forged = { ...real, outputs: [{ cargoId: 'bread', amount: 10 }] };
    expect(forged).not.toBe(real);
    expect(canRunRecipe(mill, forged)).toBe(true);
    const batch = runRecipe(mill, forged);
    expect(batch.recipeId).toBe('mill_grain');
    expect(batch.outputs).toEqual([{ cargoId: 'flour', amount: 1 }]);
    expect(mill.stock).toEqual({ flour: 1 });
    expect(stockOf(mill, 'bread')).toBe(0);
  });

  test('is deterministic and survives a JSON save round-trip', () => {
    const stock = { iron_ore: 9, stone: 9 };
    const a = createRecipeState('steel_mill', stock);
    const b = createRecipeState('steel_mill', stock);
    const aBatches = advanceRecipeState(a, 90);
    const bBatches = advanceRecipeState(b, 90);
    expect(a).toEqual(b);
    expect(aBatches).toEqual(bBatches);
    expect(aBatches.length).toBeGreaterThan(0);

    const direct = createRecipeState('refinery', { crude_oil: 9 });
    const saved = createRecipeState('refinery', { crude_oil: 9 });
    advanceRecipeState(direct, 37);
    advanceRecipeState(saved, 37);
    const restored = JSON.parse(JSON.stringify(saved)) as RecipeRuntimeState;
    const directRest = advanceRecipeState(direct, 83);
    const restoredRest = advanceRecipeState(restored, 83);
    expect(restored).toEqual(direct);
    expect(restoredRest).toEqual(directRest);
  });

  test('every producer and processor in the catalog runs under its caps', () => {
    for (const recipe of RECIPE_CATALOG) {
      expect(Number.isInteger(progressPerTick(recipe))).toBe(true);
      expect(progressPerTick(recipe)).toBeGreaterThan(0);
      // One day of fixed-point ticks must equal the catalog rate at batch scale.
      expect(progressPerTick(recipe) * TICKS_PER_DAY).toBe(
        Math.round(recipe.batchesPerDay * PROGRESS_PER_BATCH),
      );
    }
    expect(RECIPE_RATE_SCALE).toBeGreaterThan(0);
    expect(PROGRESS_PER_BATCH).toBe(RECIPE_RATE_SCALE * TICKS_PER_DAY);

    let productionCount = 0;
    for (const industry of INDUSTRY_CATALOG) {
      if (industry.kind === 'consumer') {
        expect(productionRecipesFor(industry.id)).toEqual([]);
        continue;
      }
      productionCount++;
      const recipes = productionRecipesFor(industry.id);
      expect(recipes).toEqual(recipesForIndustry(industry.id));
      expect(recipes.length).toBeGreaterThan(0);

      const initialStock: Record<string, number> = {};
      for (const recipe of recipes) {
        for (const io of recipe.inputs) initialStock[io.cargoId] = 100;
      }
      const state = createRecipeState(industry.id, initialStock);
      expect(Object.keys(state.progress).sort()).toEqual(recipes.map((recipe) => recipe.id).sort());

      // Three game days is enough for the slowest catalog recipe (0.7 batches per day).
      const batches = advanceRecipeState(state, 3 * TICKS_PER_DAY);
      expect(batches.length).toBeGreaterThanOrEqual(1);
      for (const [cargoId, amount] of Object.entries(state.stock)) {
        expect(Number.isInteger(amount)).toBe(true);
        expect(amount).toBeGreaterThan(0);
        const isOutput = recipes.some((recipe) =>
          [...recipe.outputs, ...recipe.byproducts].some((io) => io.cargoId === cargoId),
        );
        if (isOutput) expect(amount).toBeLessThanOrEqual(industry.storage.outputCap);
      }
      for (const recipeId of Object.keys(state.progress)) {
        expect(state.progress[recipeId]).toBeGreaterThanOrEqual(0);
        expect(state.progress[recipeId]).toBeLessThanOrEqual(PROGRESS_PER_BATCH);
      }
      for (const batch of batches) {
        expect(batch.industryId).toBe(industry.id);
        expect(industry.recipeIds).toContain(batch.recipeId);
      }
    }
    expect(productionCount).toBe(
      INDUSTRY_CATALOG.filter((industry) => industry.kind !== 'consumer').length,
    );
    expect(productionCount).toBeGreaterThanOrEqual(12);
  });

  test('rejects bad stock, unknown ids and bad tick counts', () => {
    expect(() => createRecipeState('not_an_industry')).toThrow('Unknown industry');
    expect(() => createRecipeState('farm', { not_a_cargo: 1 })).toThrow('Unknown cargo');
    expect(() => createRecipeState('farm', { grain: -1 })).toThrow('whole number');
    expect(() => createRecipeState('farm', { grain: 1.5 })).toThrow('whole number');

    const farm = createRecipeState('farm');
    expect(advanceRecipeState(farm, 0)).toEqual([]);
    expect(() => advanceRecipeState(farm, -1)).toThrow('whole number');
    expect(() => advanceRecipeState(farm, 1.5)).toThrow('whole number');
    expect(farm.stock).toEqual({});
  });

  test('recipe engine runs on plain data without rendering imports', () => {
    const farm = getIndustry('farm');
    expect(farm.kind).toBe('producer');
    const state = createRecipeState('farm');
    const before = JSON.stringify(state);
    const batches = advanceRecipeState(state, TICKS_PER_DAY);
    expect(batches.length).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(batches))).toEqual(batches);
    const restored = JSON.parse(JSON.stringify(state)) as RecipeRuntimeState;
    expect(JSON.parse(before)).toEqual(createRecipeState('farm'));
    expect(advanceRecipeState(restored, 30)).toEqual(advanceRecipeState(state, 30));
  });
});

describe('CRG-004 live recipe supply', () => {
  test('recipe outputs, inputs and by-products cover all 19 cargos', () => {
    const cargoIds = CARGO_CATALOG.map((cargo) => cargo.id);
    expect(cargoIds).toHaveLength(19);
    const produced = new Set<string>();
    const consumed = new Set<string>();
    for (const industry of INDUSTRY_CATALOG) {
      for (const cargoId of outputCargosForIndustry(industry.id)) produced.add(cargoId);
      for (const cargoId of inputCargosForIndustry(industry.id)) consumed.add(cargoId);
    }
    for (const cargoId of cargoIds) {
      expect(produced.has(cargoId), `${cargoId} is produced`).toBe(true);
      expect(consumed.has(cargoId), `${cargoId} is consumed`).toBe(true);
    }
  });

  test('live stop supply lists recipe outputs and by-products and withdraws whole units', () => {
    expect(runtimeInputCargos('steel_mill')).toEqual(['iron_ore', 'stone']);
    expect(runtimeOutputCargos('refinery')).toEqual(['fuel', 'chemicals']);
    expect(runtimeOutputCargos('post_office')).toEqual(['mail', 'parcels']);
    expect(runtimeOutputCargos('market')).toEqual([]);

    const sim = Simulation.newGame(2024);
    const refinery = sim.state.industries.find((ind) => ind.typeId === 'refinery');
    expect(refinery).toBeDefined();
    if (!refinery) return;
    const station: StationState = {
      id: sim.state.nextId++,
      tile: { x: 0, y: 0 },
      orientation: 0,
      industryId: refinery.id,
      waiting: 0,
    };
    sim.state.stations.push(station);
    sim.state.recipes.refinery.stock = { crude_oil: 4, fuel: 3, chemicals: 2 };

    expect(stationRecipeSupply(sim.state, station.id)).toEqual([
      { cargoId: 'fuel', amount: 3 },
      { cargoId: 'chemicals', amount: 2 },
    ]);
    expect(takeProductionOutput(sim.state, 'refinery', 'chemicals', 2)).toBe(2);
    expect(sim.state.recipes.refinery.stock).toEqual({ crude_oil: 4, fuel: 3 });
    expect(takeProductionOutput(sim.state, 'refinery', 'fuel', 5)).toBe(3);
    expect(sim.state.recipes.refinery.stock.fuel).toBeUndefined();
  });
});
