import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CARGO_BY_ID } from '../../src/data/cargo/catalog';
import {
  INDUSTRY_CATALOG,
  getRecipe,
  type IndustryTypeDef,
} from '../../src/data/industries/catalog';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import {
  CONSUMER_STOCK_CAP,
  type ConsumerDemandState,
} from '../../src/sim/cargo/consumerDemand';
import {
  PRODUCTION_SAVE_VERSION,
  advanceProduction,
  advanceProductionDays,
  createProductionWorld,
  deliverCargoToIndustry,
  loadProduction,
  productionStock,
  saveProduction,
  takeIndustryStock,
  type ProductionWorld,
} from '../../src/sim/cargo/production';
import {
  PROGRESS_PER_BATCH,
  TICKS_PER_DAY,
  progressPerTick,
  type RecipeRuntimeState,
} from '../../src/sim/cargo/recipes';
import { createRngState, nextInt, type RngState } from '../../src/sim/rng';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';
import {
  advanceWorldProduction,
  deliverWorldCargo,
  ensureProductionWorld,
  loadWorldProduction,
  saveWorldProduction,
  takeWorldCargo,
  worldProductionStock,
} from '../../src/sim/world/industryProduction';

const SEED = 2024;
const CURRENT_KEY = 'tycoon3d.save.v11';
const ALL_SEEDS = INDUSTRY_CATALOG.map((industry) => ({ typeId: industry.id }));

function cloneRecord<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function recipeState(world: ProductionWorld, typeId: string): RecipeRuntimeState {
  return world.recipes[typeId] as RecipeRuntimeState;
}

function demandState(world: ProductionWorld, typeId: string): ConsumerDemandState {
  return world.consumerDemand[typeId] as ConsumerDemandState;
}

function inputCargosFor(industry: IndustryTypeDef): string[] {
  const cargos: string[] = [];
  for (const recipeId of industry.recipeIds) {
    for (const io of getRecipe(recipeId).inputs) {
      if (!cargos.includes(io.cargoId)) cargos.push(io.cargoId);
    }
  }
  return cargos;
}

function outputCargosFor(industry: IndustryTypeDef): string[] {
  const cargos: string[] = [];
  for (const recipeId of industry.recipeIds) {
    const recipe = getRecipe(recipeId);
    for (const io of [...recipe.outputs, ...recipe.byproducts]) {
      if (!cargos.includes(io.cargoId)) cargos.push(io.cargoId);
    }
  }
  return cargos;
}

function capForCargo(industry: IndustryTypeDef, cargoId: string): number | null {
  if (industry.kind === 'consumer') {
    return inputCargosFor(industry).includes(cargoId) ? CONSUMER_STOCK_CAP : null;
  }
  const isInput = inputCargosFor(industry).includes(cargoId);
  const isOutput = outputCargosFor(industry).includes(cargoId);
  if (isInput && isOutput) return Math.max(industry.storage.inputCap, industry.storage.outputCap);
  if (isInput) return industry.storage.inputCap;
  if (isOutput) return industry.storage.outputCap;
  return null;
}

interface MemoryStorage {
  restore: () => void;
  store: Map<string, string>;
}

function installMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

describe('CRG-011 industry stock and production simulation', () => {
  test('producers make stock per day at the catalog rate up to the output cap', () => {
    const world = createProductionWorld([{ typeId: 'farm' }]);
    expect(world.rng).toEqual(createRngState(0));
    const farm = recipeState(world, 'farm');
    expect(farm.progress.grow_grain).toBe(0);

    // Farm: 1.5 grain per day. One day makes 1 grain and leaves half a batch of progress.
    const oneDay = advanceProduction(world, TICKS_PER_DAY);
    expect(oneDay.batches).toHaveLength(1);
    expect(oneDay.batches[0]?.recipeId).toBe('grow_grain');
    expect(oneDay.produced).toEqual({ farm: { grain: 1 } });
    expect(oneDay.producedUnits).toBe(1);
    expect(oneDay.consumed).toEqual({});
    expect(oneDay.consumedUnits).toBe(0);
    expect(farm.stock).toEqual({ grain: 1 });
    expect(farm.progress.grow_grain).toBe(
      progressPerTick(getRecipe('grow_grain')) * TICKS_PER_DAY - PROGRESS_PER_BATCH,
    );

    // One more day makes 2 more grain: 3 grain in two days, progress back to 0.
    advanceProductionDays(world, 1);
    expect(farm.stock).toEqual({ grain: 3 });
    expect(farm.progress.grow_grain).toBe(0);

    // 18 more days would make 27 grain, but the output cap holds 10 and pauses progress.
    const capped = advanceProductionDays(world, 18);
    expect(capped.batches).toHaveLength(7);
    expect(capped.produced).toEqual({ farm: { grain: 7 } });
    expect(capped.producedUnits).toBe(7);
    expect(farm.stock).toEqual({ grain: 10 });
    expect(farm.progress.grow_grain).toBe(PROGRESS_PER_BATCH);
    expect(advanceProductionDays(world, 5).batches).toEqual([]);
    expect(farm.stock).toEqual({ grain: 10 });
    expect(farm.progress.grow_grain).toBe(PROGRESS_PER_BATCH);

    // Taking stock out opens room; the paused batch resumes on the next tick and the cap holds.
    expect(takeIndustryStock(world, 'farm', 'grain', 3)).toEqual({ taken: 3, remaining: 7 });
    expect(farm.stock).toEqual({ grain: 7 });
    const resumed = advanceProductionDays(world, 2);
    expect(resumed.batches).toHaveLength(3);
    expect(farm.stock).toEqual({ grain: 10 });
    expect(farm.progress.grow_grain).toBe(PROGRESS_PER_BATCH);
    expect(takeIndustryStock(world, 'farm', 'grain', 100)).toEqual({ taken: 10, remaining: 0 });
    expect(farm.stock).toEqual({});
    expect(productionStock(world, 'farm', 'grain')).toBe(0);

    // Ticks of zero do nothing and return an empty summary.
    expect(advanceProduction(world, 0)).toEqual({
      ticks: 0,
      batches: [],
      produced: {},
      producedUnits: 0,
      consumed: {},
      consumedUnits: 0,
      paused: [],
    });
    expect(advanceProductionDays(world, 0).ticks).toBe(0);
  });

  test('processors turn inputs into outputs, pause on missing inputs and respect caps', () => {
    // Mill: 1.4 flour per day. Five days use 7 grain and make exactly 7 flour.
    const millWorld = createProductionWorld([{ typeId: 'mill', stock: { grain: 7 } }]);
    const mill = recipeState(millWorld, 'mill');
    const fiveDays = advanceProductionDays(millWorld, 5);
    expect(fiveDays.batches).toHaveLength(7);
    expect(fiveDays.batches.every((batch) => batch.recipeId === 'mill_grain')).toBe(true);
    expect(fiveDays.produced).toEqual({ mill: { flour: 7 } });
    expect(fiveDays.producedUnits).toBe(7);
    expect(mill.stock).toEqual({ flour: 7 });
    expect(mill.progress.mill_grain).toBe(0);

    // Missing input pauses the recipe at one full batch; a delivery resumes it on the next tick.
    const pausedWorld = createProductionWorld([{ typeId: 'mill', stock: { grain: 2 } }]);
    const paused = recipeState(pausedWorld, 'mill');
    const dry = advanceProductionDays(pausedWorld, 3);
    expect(dry.batches).toHaveLength(2);
    expect(paused.stock).toEqual({ flour: 2 });
    expect(paused.progress.mill_grain).toBe(PROGRESS_PER_BATCH);
    expect(deliverCargoToIndustry(pausedWorld, 'mill', 'grain', 1)).toEqual({
      accepted: 1,
      rejected: 0,
    });
    expect(paused.stock).toEqual({ flour: 2, grain: 1 });
    const resumed = advanceProduction(pausedWorld, 1);
    expect(resumed.batches).toHaveLength(1);
    expect(paused.stock).toEqual({ flour: 3 });
    expect(paused.progress.mill_grain).toBe(progressPerTick(getRecipe('mill_grain')));

    // Processor input cap: the mill takes grain up to 10 and rejects the rest and other cargos.
    expect(deliverCargoToIndustry(pausedWorld, 'mill', 'grain', 20)).toEqual({
      accepted: 10,
      rejected: 10,
    });
    expect(paused.stock.grain).toBe(10);
    expect(deliverCargoToIndustry(pausedWorld, 'mill', 'flour', 2)).toEqual({
      accepted: 0,
      rejected: 2,
    });
    expect(deliverCargoToIndustry(pausedWorld, 'mill', 'bread', 2)).toEqual({
      accepted: 0,
      rejected: 2,
    });
    expect(deliverCargoToIndustry(pausedWorld, 'mill', 'grain', 1)).toEqual({
      accepted: 0,
      rejected: 1,
    });
    expect(deliverCargoToIndustry(pausedWorld, 'mill', 'grain', 0)).toEqual({
      accepted: 0,
      rejected: 0,
    });

    // Output cap pauses production when the output store is full and input remains.
    const fullWorld = createProductionWorld([{ typeId: 'mill', stock: { grain: 10, flour: 10 } }]);
    const full = recipeState(fullWorld, 'mill');
    expect(advanceProductionDays(fullWorld, 2).batches).toEqual([]);
    expect(full.stock).toEqual({ grain: 10, flour: 10 });
    expect(full.progress.mill_grain).toBe(PROGRESS_PER_BATCH);
    expect(takeIndustryStock(fullWorld, 'mill', 'flour', 1)).toEqual({ taken: 1, remaining: 9 });
    expect(advanceProduction(fullWorld, 1).batches).toHaveLength(1);
    expect(full.stock).toEqual({ grain: 9, flour: 10 });
  });

  test('multi-input and by-product recipes follow the recipe engine rules', () => {
    const steelWorld = createProductionWorld([{ typeId: 'steel_mill', stock: { iron_ore: 2 } }]);
    const steel = recipeState(steelWorld, 'steel_mill');
    expect(advanceProductionDays(steelWorld, 2).batches).toEqual([]);
    expect(steel.stock).toEqual({ iron_ore: 2 });
    expect(steel.progress.smelt_steel).toBe(PROGRESS_PER_BATCH);
    expect(deliverCargoToIndustry(steelWorld, 'steel_mill', 'stone', 1)).toEqual({
      accepted: 1,
      rejected: 0,
    });
    expect(deliverCargoToIndustry(steelWorld, 'steel_mill', 'iron_ore', 1)).toEqual({
      accepted: 1,
      rejected: 0,
    });
    const firstTick = advanceProduction(steelWorld, 1);
    expect(firstTick.batches).toHaveLength(1);
    expect(firstTick.batches[0]?.inputs).toEqual([
      { cargoId: 'iron_ore', amount: 1 },
      { cargoId: 'stone', amount: 1 },
    ]);
    expect(steel.stock).toEqual({ iron_ore: 2, steel: 1 });
    expect(steel.progress.smelt_steel).toBe(progressPerTick(getRecipe('smelt_steel')));

    // Refinery: 2 crude oil makes 1 fuel and 1 chemical by-product; missing crude pauses it.
    const refineryWorld = createProductionWorld([{ typeId: 'refinery', stock: { crude_oil: 5 } }]);
    const refinery = recipeState(refineryWorld, 'refinery');
    const fourDays = advanceProductionDays(refineryWorld, 4);
    expect(fourDays.batches).toHaveLength(2);
    expect(fourDays.produced).toEqual({ refinery: { fuel: 2, chemicals: 2 } });
    expect(fourDays.producedUnits).toBe(4);
    expect(refinery.stock).toEqual({ crude_oil: 1, fuel: 2, chemicals: 2 });
    expect(refinery.progress.refine_oil).toBe(PROGRESS_PER_BATCH);

    // Post office makes both mail and parcels from the same batch.
    const postWorld = createProductionWorld([{ typeId: 'post_office' }]);
    const postDay = advanceProductionDays(postWorld, 1);
    expect(postDay.produced).toEqual({ post_office: { mail: 1, parcels: 1 } });
    expect(postDay.producedUnits).toBe(2);
  });

  test('consumers accept only compatible cargo up to the stock cap and consume it over time', () => {
    const world = createProductionWorld([{ typeId: 'market' }]);
    const market = demandState(world, 'market');
    expect(deliverCargoToIndustry(world, 'market', 'bread', 7)).toEqual({
      accepted: 7,
      rejected: 0,
    });
    expect(deliverCargoToIndustry(world, 'market', 'bread', 5)).toEqual({
      accepted: 3,
      rejected: 2,
    });
    expect(market.stock.bread).toBe(CONSUMER_STOCK_CAP);
    expect(market.stock.bread).toBe(10);
    expect(market.delivered.bread).toBe(10);
    expect(deliverCargoToIndustry(world, 'market', 'bread', 1)).toEqual({
      accepted: 0,
      rejected: 1,
    });
    expect(deliverCargoToIndustry(world, 'market', 'grain', 4)).toEqual({
      accepted: 0,
      rejected: 4,
    });
    expect(deliverCargoToIndustry(world, 'market', 'not_a_cargo', 2)).toEqual({
      accepted: 0,
      rejected: 2,
    });
    expect(deliverCargoToIndustry(world, 'market', 'goods', 2)).toEqual({
      accepted: 2,
      rejected: 0,
    });
    expect(deliverCargoToIndustry(world, 'market', 'machinery', 1)).toEqual({
      accepted: 1,
      rejected: 0,
    });
    expect(deliverCargoToIndustry(world, 'market', 'bread', 0)).toEqual({
      accepted: 0,
      rejected: 0,
    });

    // Market: 2.0 bread, 1.2 goods and 0.9 machinery per day. Three days eat the bread and small supplies.
    const threeDays = advanceProductionDays(world, 3);
    expect(threeDays.batches).toEqual([]);
    expect(threeDays.consumed).toEqual({ market: { bread: 6, goods: 2, machinery: 1 } });
    expect(threeDays.consumedUnits).toBe(9);
    expect(threeDays.paused).toEqual(['market']);
    expect(market.stock.bread).toBe(4);
    expect(market.stock.goods).toBeUndefined();
    expect(market.stock.machinery).toBeUndefined();
    expect(market.consumed).toEqual({ bread: 6, goods: 2, machinery: 1 });
    expect(market.progress.sell_bread).toBe(0);
    expect(market.progress.sell_goods).toBe(PROGRESS_PER_BATCH);
    expect(market.progress.sell_machinery).toBe(PROGRESS_PER_BATCH);

    // Empty consumer: an accepted unit is eaten when its batch is due, then demand pauses.
    const emptyWorld = createProductionWorld([{ typeId: 'market' }]);
    const empty = demandState(emptyWorld, 'market');
    expect(deliverCargoToIndustry(emptyWorld, 'market', 'bread', 1)).toEqual({
      accepted: 1,
      rejected: 0,
    });
    const day = advanceProductionDays(emptyWorld, 1);
    expect(day.consumed).toEqual({ market: { bread: 1 } });
    expect(day.consumedUnits).toBe(1);
    expect(day.paused).toEqual(['market']);
    expect(empty.stock).toEqual({});
    expect(empty.progress.sell_bread).toBe(PROGRESS_PER_BATCH);

    // Other consumers: cold store takes milk only; sorting hub takes mail and parcels;
    // power plant takes coal and fuel with different daily rates.
    const coldWorld = createProductionWorld([{ typeId: 'cold_store' }]);
    expect(deliverCargoToIndustry(coldWorld, 'cold_store', 'milk', 12)).toEqual({
      accepted: 10,
      rejected: 2,
    });
    expect(deliverCargoToIndustry(coldWorld, 'cold_store', 'bread', 1)).toEqual({
      accepted: 0,
      rejected: 1,
    });
    expect(advanceProductionDays(coldWorld, 2).consumed).toEqual({ cold_store: { milk: 3 } });
    expect(demandState(coldWorld, 'cold_store').stock).toEqual({ milk: 7 });

    const hubWorld = createProductionWorld([
      { typeId: 'sorting_hub', stock: { mail: 10, parcels: 10 } },
    ]);
    expect(advanceProductionDays(hubWorld, 2).consumed).toEqual({
      sorting_hub: { mail: 3, parcels: 3 },
    });
    expect(demandState(hubWorld, 'sorting_hub').stock).toEqual({ mail: 7, parcels: 7 });

    const powerWorld = createProductionWorld([
      { typeId: 'power_plant', stock: { coal: 5, fuel: 2 } },
    ]);
    const powerTwoDays = advanceProductionDays(powerWorld, 2);
    expect(powerTwoDays.consumed).toEqual({ power_plant: { coal: 3, fuel: 1 } });
    expect(demandState(powerWorld, 'power_plant').stock).toEqual({ coal: 2, fuel: 1 });

    // Producers take no cargo; bad amounts and unknown ids are rejected.
    const farmWorld = createProductionWorld([{ typeId: 'farm' }]);
    expect(deliverCargoToIndustry(farmWorld, 'farm', 'grain', 5)).toEqual({
      accepted: 0,
      rejected: 5,
    });
    expect(() => deliverCargoToIndustry(world, 'market', 'bread', -1)).toThrow('whole number');
    expect(() => deliverCargoToIndustry(world, 'market', 'bread', 1.5)).toThrow('whole number');
    expect(() => deliverCargoToIndustry(world, 'not_an_industry', 'bread', 1)).toThrow(
      'Unknown industry type',
    );
    expect(() => productionStock(world, 'market', 'not_a_cargo')).toThrow('Unknown cargo');
    expect(() => takeIndustryStock(world, 'market', 'not_a_cargo', 1)).toThrow('Unknown cargo');
    expect(() => takeIndustryStock(world, 'market', 'bread', -1)).toThrow('whole number');
    expect(() => advanceProduction(world, -1)).toThrow('whole number');
    expect(() => advanceProduction(world, 1.5)).toThrow('whole number');
    expect(() => advanceProductionDays(world, -1)).toThrow('whole number');
    expect(() => advanceProductionDays(world, 1.5)).toThrow('whole number');
  });

  test('every catalog industry produces or consumes under its caps', () => {
    expect(INDUSTRY_CATALOG.length).toBe(24);
    let producedCount = 0;
    let consumedCount = 0;

    for (const industry of INDUSTRY_CATALOG) {
      const seedStock: Record<string, number> = {};
      if (industry.kind === 'consumer') {
        for (const cargoId of inputCargosFor(industry)) seedStock[cargoId] = CONSUMER_STOCK_CAP;
      } else if (industry.kind === 'processor') {
        for (const cargoId of inputCargosFor(industry)) seedStock[cargoId] = industry.storage.inputCap;
      }
      const world = createProductionWorld([{ typeId: industry.id, stock: seedStock }]);
      const result = advanceProductionDays(world, 5);
      const runtime =
        industry.kind === 'consumer' ? demandState(world, industry.id) : recipeState(world, industry.id);

      expect(Object.keys(runtime.progress).sort()).toEqual([...industry.recipeIds].sort());
      for (const recipeId of industry.recipeIds) {
        const progress = runtime.progress[recipeId] ?? -1;
        expect(Number.isInteger(progress)).toBe(true);
        expect(progress).toBeGreaterThanOrEqual(0);
        expect(progress).toBeLessThanOrEqual(PROGRESS_PER_BATCH);
      }
      for (const [cargoId, amount] of Object.entries(runtime.stock)) {
        expect(CARGO_BY_ID.has(cargoId)).toBe(true);
        expect(Number.isInteger(amount)).toBe(true);
        expect(amount).toBeGreaterThan(0);
        const cap = capForCargo(industry, cargoId);
        expect(cap).not.toBeNull();
        if (cap !== null) expect(amount).toBeLessThanOrEqual(cap);
      }

      if (industry.kind === 'consumer') {
        consumedCount++;
        const consumed = result.consumed[industry.id];
        expect(consumed).toBeDefined();
        if (consumed) {
          expect(Object.keys(consumed).sort()).toEqual([...inputCargosFor(industry)].sort());
          for (const [cargoId, amount] of Object.entries(consumed)) {
            expect(inputCargosFor(industry)).toContain(cargoId);
            expect(Number.isInteger(amount)).toBe(true);
            expect(amount).toBeGreaterThan(0);
          }
          const demand = runtime as ConsumerDemandState;
          for (const [cargoId, amount] of Object.entries(demand.consumed)) {
            expect(Number.isInteger(amount)).toBe(true);
            expect(amount).toBeGreaterThan(0);
            expect(consumed[cargoId]).toBe(amount);
          }
        }
        expect(result.consumedUnits).toBeGreaterThan(0);
        expect(result.batches).toEqual([]);
        expect(result.produced).toEqual({});
        expect(result.producedUnits).toBe(0);
      } else {
        producedCount++;
        const produced = result.produced[industry.id];
        expect(produced).toBeDefined();
        expect(result.batches.length).toBeGreaterThanOrEqual(1);
        expect(result.batches.every((batch) => batch.industryId === industry.id)).toBe(true);
        expect(result.producedUnits).toBeGreaterThan(0);
        if (produced) {
          for (const [cargoId, amount] of Object.entries(produced)) {
            expect(outputCargosFor(industry)).toContain(cargoId);
            expect(Number.isInteger(amount)).toBe(true);
            expect(amount).toBeGreaterThan(0);
          }
        }
        expect(result.consumed).toEqual({});
        expect(result.consumedUnits).toBe(0);
      }

      // Every world round-trips through its JSON save.
      const loaded = loadProduction(cloneRecord(saveProduction(world)));
      expect(loaded).toEqual(world);
    }
    expect(producedCount).toBe(17);
    expect(consumedCount).toBe(7);
  });

  test('seeded production starts recipes at seeded progress and same seed reproduces', () => {
    const worldA = createProductionWorld(ALL_SEEDS, { seed: 2024 });
    const worldB = createProductionWorld(ALL_SEEDS, { seed: 2024 });
    expect(worldA).toEqual(worldB);
    expect(worldA.rng.seed).toBe(2024);

    const probe = createRngState(2024);
    const host = { seed: probe.seed, rngState: probe } as unknown as GameState;
    for (let i = 0; i < 17; i++) nextInt(host, PROGRESS_PER_BATCH);
    expect(worldA.rng).toEqual(probe);
    expect(worldA.rng.draws).toBe(17);
    expect(worldA.rng.state).not.toBe(2024);

    let nonZero = 0;
    for (const industry of INDUSTRY_CATALOG) {
      const runtime =
        industry.kind === 'consumer' ? demandState(worldA, industry.id) : recipeState(worldA, industry.id);
      for (const recipeId of industry.recipeIds) {
        const progress = runtime.progress[recipeId] ?? -1;
        expect(Number.isInteger(progress)).toBe(true);
        expect(progress).toBeGreaterThanOrEqual(0);
        expect(progress).toBeLessThan(PROGRESS_PER_BATCH);
        if (industry.kind === 'consumer') expect(progress).toBe(0);
        else if (progress > 0) nonZero++;
      }
    }
    expect(nonZero).toBeGreaterThan(0);

    // A different seed gives a different batch phase and RNG state.
    const worldC = createProductionWorld(ALL_SEEDS, { seed: 2025 });
    expect(worldC.rng.seed).toBe(2025);
    expect(worldC).not.toEqual(worldA);

    // Seeded progress shifts batch timing but keeps the fixed-point rate exact.
    const farmWorld = createProductionWorld([{ typeId: 'farm' }], { seed: 2024 });
    const phase = recipeState(farmWorld, 'farm').progress.grow_grain ?? 0;
    expect(phase).toBeGreaterThanOrEqual(0);
    expect(phase).toBeLessThan(PROGRESS_PER_BATCH);
    const expectedBatches = Math.floor(
      (phase + TICKS_PER_DAY * progressPerTick(getRecipe('grow_grain'))) / PROGRESS_PER_BATCH,
    );
    const farmDay = advanceProductionDays(farmWorld, 1);
    expect(farmDay.batches).toHaveLength(expectedBatches);
    expect(recipeState(farmWorld, 'farm').stock.grain ?? 0).toBe(expectedBatches);

    // No seed starts every recipe at progress 0 with a zero seed RNG.
    const plain = createProductionWorld(ALL_SEEDS);
    expect(plain.rng).toEqual(createRngState(0));
    expect(plain.rng.draws).toBe(0);
    for (const industry of INDUSTRY_CATALOG) {
      const runtime =
        industry.kind === 'consumer' ? demandState(plain, industry.id) : recipeState(plain, industry.id);
      for (const recipeId of industry.recipeIds) expect(runtime.progress[recipeId]).toBe(0);
    }
  });

  test('factory checks industry types, stock and caps', () => {
    expect(() => createProductionWorld([{ typeId: 'not_an_industry' }])).toThrow(
      'Unknown industry type',
    );
    expect(() => createProductionWorld([{ typeId: 'farm' }, { typeId: 'farm' }])).toThrow(
      'repeated',
    );
    expect(() => createProductionWorld([{ typeId: 'farm' }], { seed: Number.NaN })).toThrow(
      'finite',
    );
    expect(() => createProductionWorld([{ typeId: 'farm', stock: { not_a_cargo: 1 } }])).toThrow(
      'unknown cargo',
    );
    expect(() => createProductionWorld([{ typeId: 'farm', stock: { bread: 1 } }])).toThrow(
      'does not store cargo',
    );
    expect(() => createProductionWorld([{ typeId: 'farm', stock: { grain: 11 } }])).toThrow('cap');
    expect(() => createProductionWorld([{ typeId: 'farm', stock: { grain: -1 } }])).toThrow(
      'whole number',
    );
    expect(() => createProductionWorld([{ typeId: 'farm', stock: { grain: 1.5 } }])).toThrow(
      'whole number',
    );
    expect(() => createProductionWorld([{ typeId: 'mill', stock: { grain: 11 } }])).toThrow('cap');
    expect(() => createProductionWorld([{ typeId: 'market', stock: { grain: 1 } }])).toThrow(
      'does not store cargo',
    );
    expect(() => createProductionWorld([{ typeId: 'market', stock: { bread: 11 } }])).toThrow(
      'cap',
    );
    expect(() => createProductionWorld('nope' as unknown as [])).toThrow('list');
    expect(() => createProductionWorld([{ typeId: 'farm' }], null as unknown as {})).toThrow();

    const world = createProductionWorld([{ typeId: 'farm' }]);
    expect(() => deliverCargoToIndustry(world, 'market', 'bread', 1)).toThrow(
      'no consumer industry',
    );
    expect(() => productionStock(world, 'mill', 'grain')).toThrow('no producing industry');
    expect(() => productionStock(world, 'not_an_industry', 'grain')).toThrow(
      'Unknown industry type',
    );
  });

  test('production world saves and loads with the seeded RNG and resumes identically', () => {
    const world = createProductionWorld(
      [
        { typeId: 'farm' },
        { typeId: 'mill', stock: { grain: 7 } },
        { typeId: 'refinery', stock: { crude_oil: 8 } },
        { typeId: 'market', stock: { bread: 4 } },
      ],
      { seed: 77 },
    );
    advanceProductionDays(world, 2);
    expect(deliverCargoToIndustry(world, 'market', 'goods', 3)).toEqual({
      accepted: 3,
      rejected: 0,
    });
    const save = saveProduction(world);
    expect(save.version).toBe(PRODUCTION_SAVE_VERSION);
    expect(save.version).toBe(1);
    expect(save.rng).toEqual(world.rng);
    expect(Object.keys(save.recipes).sort()).toEqual(['farm', 'mill', 'refinery']);
    expect(Object.keys(save.consumerDemand)).toEqual(['market']);

    // Reloading the snapshot matches the live world and validates.
    const snapshot = JSON.parse(JSON.stringify(save)) as typeof save;
    expect(loadProduction(snapshot)).toEqual(world);
    expect(loadProduction(JSON.parse(JSON.stringify(save)))).not.toBe(world);

    // Load returns fresh objects that share nothing with the input.
    const parsed = cloneRecord(snapshot);
    const parsedLoaded = loadProduction(parsed);
    recipeState(parsedLoaded, 'mill').stock.grain = 99;
    expect(parsed.recipes.mill.stock.grain).not.toBe(99);
    expect(recipeState(world, 'mill').stock.grain).not.toBe(99);

    // saveProduction returns a deep copy: changing the world after saving changes nothing.
    const deep = createProductionWorld([{ typeId: 'farm' }], { seed: 5 });
    const deepSave = saveProduction(deep);
    recipeState(deep, 'farm').stock.grain = 5;
    expect(deepSave.recipes.farm.stock.grain).toBeUndefined();
    recipeState(deep, 'farm').stock.grain = 0;
    expect(deepSave.rng).toEqual(deep.rng);

    // Loaded world and live world continue with identical production and stock.
    const control = loadProduction(cloneRecord(save));
    for (const w of [world, control]) {
      expect(advanceProductionDays(w, 3).batches.length).toBeGreaterThan(0);
      expect(deliverCargoToIndustry(w, 'market', 'bread', 5)).toEqual({
        accepted: 5,
        rejected: 0,
      });
      advanceProductionDays(w, 2);
    }
    expect(control).toEqual(world);
    expect(control.rng).toEqual(world.rng);
    expect(saveProduction(control)).toEqual(saveProduction(world));
  });

  test('corrupt production saves and worlds are rejected', () => {
    const world = createProductionWorld(
      [
        { typeId: 'farm' },
        { typeId: 'mill', stock: { grain: 4 } },
        { typeId: 'market', stock: { bread: 2 } },
      ],
      { seed: 9 },
    );
    advanceProductionDays(world, 1);
    const base = JSON.parse(JSON.stringify(saveProduction(world))) as Record<string, any>;
    const clone = (): Record<string, any> => JSON.parse(JSON.stringify(base));
    const reject = (raw: unknown): void => {
      expect(() => loadProduction(raw)).toThrow();
    };

    expect(loadProduction(clone())).toEqual(world);
    reject(null);
    reject(undefined);
    reject([]);
    reject('production');
    reject(7);
    reject(true);
    reject({});

    const wrongVersion = clone();
    wrongVersion.version = 2;
    expect(() => loadProduction(wrongVersion)).toThrow('version');
    const noVersion = clone();
    delete noVersion.version;
    reject(noVersion);

    const noRng = clone();
    delete noRng.rng;
    expect(() => loadProduction(noRng)).toThrow('RNG');
    const badRng = clone();
    badRng.rng.seed = -1;
    reject(badRng);
    const badRngDraws = clone();
    badRngDraws.rng.draws = 1.5;
    reject(badRngDraws);
    const badRngState = clone();
    badRngState.rng.state = 0x100000000;
    reject(badRngState);

    const noRecipes = clone();
    delete noRecipes.recipes;
    reject(noRecipes);
    const arrayRecipes = clone();
    arrayRecipes.recipes = [];
    reject(arrayRecipes);
    const noDemand = clone();
    delete noDemand.consumerDemand;
    reject(noDemand);
    const nullDemand = clone();
    nullDemand.consumerDemand = null;
    reject(nullDemand);

    const unknownType = clone();
    unknownType.recipes.not_an_industry = { industryId: 'not_an_industry', stock: {}, progress: {} };
    expect(() => loadProduction(unknownType)).toThrow('unknown industry');

    const consumerInRecipes = clone();
    consumerInRecipes.recipes.market = base.consumerDemand.market;
    delete consumerInRecipes.consumerDemand.market;
    expect(() => loadProduction(consumerInRecipes)).toThrow('recipes');
    const producerInDemand = clone();
    producerInDemand.consumerDemand.farm = base.recipes.farm;
    delete producerInDemand.recipes.farm;
    expect(() => loadProduction(producerInDemand)).toThrow('consumerDemand');

    const wrongRecipeId = clone();
    wrongRecipeId.recipes.mill.industryId = 'farm';
    reject(wrongRecipeId);
    const recipeNotObject = clone();
    recipeNotObject.recipes.mill = [];
    reject(recipeNotObject);
    const unknownStockCargo = clone();
    unknownStockCargo.recipes.mill.stock.not_a_cargo = 1;
    reject(unknownStockCargo);
    const wrongStockCargo = clone();
    wrongStockCargo.recipes.mill.stock.bread = 1;
    expect(() => loadProduction(wrongStockCargo)).toThrow('does not store cargo');
    const negativeStock = clone();
    negativeStock.recipes.mill.stock.grain = -1;
    reject(negativeStock);
    const fractionalStock = clone();
    fractionalStock.recipes.mill.stock.grain = 1.5;
    reject(fractionalStock);
    const overCapStock = clone();
    overCapStock.recipes.mill.stock.grain = 11;
    expect(() => loadProduction(overCapStock)).toThrow('cap');
    const nullStock = clone();
    nullStock.recipes.mill.stock = null;
    reject(nullStock);

    const missingProgress = clone();
    delete missingProgress.recipes.mill.progress.mill_grain;
    expect(() => loadProduction(missingProgress)).toThrow('progress');
    const extraProgress = clone();
    extraProgress.recipes.mill.progress.forged_recipe = 0;
    reject(extraProgress);
    const negativeProgress = clone();
    negativeProgress.recipes.mill.progress.mill_grain = -1;
    reject(negativeProgress);
    const hugeProgress = clone();
    hugeProgress.recipes.mill.progress.mill_grain = PROGRESS_PER_BATCH + 1;
    reject(hugeProgress);
    const fractionalProgress = clone();
    fractionalProgress.recipes.mill.progress.mill_grain = 1.5;
    reject(fractionalProgress);
    const nullProgress = clone();
    nullProgress.recipes.mill.progress = null;
    reject(nullProgress);

    const wrongDemandId = clone();
    wrongDemandId.consumerDemand.market.industryId = 'farm';
    reject(wrongDemandId);
    const overCapConsumer = clone();
    overCapConsumer.consumerDemand.market.stock.bread = CONSUMER_STOCK_CAP + 1;
    expect(() => loadProduction(overCapConsumer)).toThrow('cap');
    const wrongConsumerStock = clone();
    wrongConsumerStock.consumerDemand.market.stock.coal = 1;
    expect(() => loadProduction(wrongConsumerStock)).toThrow('does not take');
    const negativeConsumerStock = clone();
    negativeConsumerStock.consumerDemand.market.stock.bread = -1;
    reject(negativeConsumerStock);
    const fractionalConsumerStock = clone();
    fractionalConsumerStock.consumerDemand.market.stock.bread = 0.5;
    reject(fractionalConsumerStock);
    const wrongConsumed = clone();
    wrongConsumed.consumerDemand.market.consumed.coal = 1;
    reject(wrongConsumed);
    const badDelivered = clone();
    badDelivered.consumerDemand.market.delivered.bread = 1.5;
    reject(badDelivered);
    const badDemanded = clone();
    badDemanded.consumerDemand.market.demanded.bread = -1;
    reject(badDemanded);
    const missingConsumerProgress = clone();
    delete missingConsumerProgress.consumerDemand.market.progress.sell_goods;
    reject(missingConsumerProgress);
    const hugeConsumerProgress = clone();
    hugeConsumerProgress.consumerDemand.market.progress.sell_bread = PROGRESS_PER_BATCH + 1;
    reject(hugeConsumerProgress);
    const nullDemandCounts = clone();
    nullDemandCounts.consumerDemand.market.stock = null;
    reject(nullDemandCounts);

    // Saving a corrupt in-memory world is refused too.
    expect(() =>
      saveProduction({ ...world, rng: { seed: -1, state: 0, draws: 0 } }),
    ).toThrow('RNG');
    expect(() => saveProduction({ ...world, recipes: null as unknown as typeof world.recipes })).toThrow();
    expect(() => saveProduction(null as unknown as ProductionWorld)).toThrow();
  });

  test('production modules are plain TypeScript with no unseeded random', () => {
    const root = path.resolve(import.meta.dir, '../..');
    const read = (relative: string): string => readFileSync(path.join(root, relative), 'utf8');
    const cargo = read('src/sim/cargo/production.ts');
    const world = read('src/sim/world/industryProduction.ts');
    for (const source of [cargo, world]) {
      const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/\bMath\.random\b/);
      expect(source).not.toMatch(
        /\b(?:from|import|require)\s*\(?\s*['"](?:three|three\/[^'"]*)['"]/,
      );
      expect(source).not.toMatch(
        /\b(?:from|import)\s*\(?\s*['"][^'"]*(?:render\/|ui\/|audio\/)['"]/,
      );
    }
    // Seeded RNG comes from the FND-005 module, not a private generator.
    expect(cargo).toContain("from '../rng'");
    expect(cargo).toContain('nextInt');
    expect(cargo).toContain('createRngState');
    expect(world).toContain("from '../rng'");
    expect(world).toContain('createRngState');
    expect(cargo).not.toMatch(/mulberry/i);
    expect(world).not.toMatch(/mulberry/i);
  });
});

describe('CRG-011 world production adapter', () => {
  test('binds production state to GameState, advances it and keeps saves valid', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    expect(state.rngState).toBeUndefined();
    const world = ensureProductionWorld(state);
    expect(state.rngState).toEqual(createRngState(SEED));
    expect(world.rng).toBe(state.rngState as RngState);
    expect(world.recipes).toBe(state.recipes);
    expect(world.consumerDemand).toBe(state.consumerDemand);
    expect(Object.keys(state.recipes).length).toBe(17);
    expect(Object.keys(state.consumerDemand).length).toBe(7);
    expect(recipeState(world, 'farm').stock).toEqual({ grain: 3 });

    // Farm starts with 3 grain; two more days add 3 grain under the 10 cap.
    const result = advanceWorldProduction(state, 2 * TICKS_PER_DAY);
    expect(result.batches.length).toBeGreaterThanOrEqual(3);
    expect(state.recipes.farm.stock.grain).toBe(6);
    expect(state.rngState).toEqual(createRngState(SEED));
    expect(validateGameState(cloneRecord(state))).not.toBeNull();

    // Deliveries, withdrawals and the consumer stock cap work on the live state.
    expect(deliverWorldCargo(state, 'market', 'bread', 12)).toEqual({ accepted: 10, rejected: 2 });
    expect(deliverWorldCargo(state, 'market', 'grain', 1)).toEqual({ accepted: 0, rejected: 1 });
    const millGrainBefore = state.recipes.mill.stock.grain ?? 0;
    expect(deliverWorldCargo(state, 'mill', 'grain', 5)).toEqual({ accepted: 5, rejected: 0 });
    expect(state.recipes.mill.stock.grain).toBe(millGrainBefore + 5);
    expect(worldProductionStock(state, 'market', 'bread')).toBe(10);
    expect(takeWorldCargo(state, 'farm', 'grain', 2)).toEqual({ taken: 2, remaining: 4 });
    expect(worldProductionStock(state, 'farm', 'grain')).toBe(4);
    expect(takeWorldCargo(state, 'farm', 'grain', 100)).toEqual({ taken: 4, remaining: 0 });
    expect(state.recipes.farm.stock.grain).toBeUndefined();
    const marketDay = advanceWorldProduction(state, TICKS_PER_DAY);
    // Earlier idle ticks left partial demand progress, so this day consumes 3 bread.
    expect(marketDay.consumed.market?.bread).toBe(3);
    expect(state.consumerDemand.market.stock.bread).toBe(7);
    expect(validateGameState(cloneRecord(state))).not.toBeNull();

    // saveWorldProduction/loadWorldProduction round-trip the production and RNG state.
    const save = saveWorldProduction(state);
    const other = Simulation.newGame(SEED);
    const loadedWorld = loadWorldProduction(other.state, cloneRecord(save));
    expect(other.state.recipes).toBe(loadedWorld.recipes);
    expect(other.state.consumerDemand).toBe(loadedWorld.consumerDemand);
    expect(other.state.rngState).toEqual(state.rngState);
    expect(other.state.recipes).toEqual(state.recipes);
    expect(other.state.consumerDemand).toEqual(state.consumerDemand);
    advanceWorldProduction(state, 2 * TICKS_PER_DAY);
    deliverWorldCargo(state, 'market', 'goods', 2);
    advanceWorldProduction(other.state, 2 * TICKS_PER_DAY);
    deliverWorldCargo(other.state, 'market', 'goods', 2);
    expect(other.state.recipes).toEqual(state.recipes);
    expect(other.state.consumerDemand).toEqual(state.consumerDemand);
    expect(other.state.rngState).toEqual(state.rngState);

    // Bad arguments are rejected without changing stock.
    expect(() => advanceWorldProduction(state, -1)).toThrow('whole number');
    expect(() => advanceWorldProduction(state, 1.5)).toThrow('whole number');
    expect(() => deliverWorldCargo(state, 'market', 'bread', -1)).toThrow('whole number');
    expect(() => deliverWorldCargo(state, 'not_a_type', 'bread', 1)).toThrow(
      'Unknown industry type',
    );
    expect(() => takeWorldCargo(state, 'farm', 'not_a_cargo', 1)).toThrow('Unknown cargo');
  });

  test('ensureProductionWorld fills missing runtime maps from legacy stock and the game seed', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const farmLegacy = state.industries.find((ind) => ind.typeId === 'farm');
    const millLegacy = state.industries.find((ind) => ind.typeId === 'mill');
    expect(farmLegacy).toBeDefined();
    expect(millLegacy).toBeDefined();
    state.recipes = {} as Record<string, RecipeRuntimeState>;
    state.consumerDemand = {} as Record<string, ConsumerDemandState>;
    delete state.rngState;

    const world = ensureProductionWorld(state);
    expect(Object.keys(world.recipes).length).toBe(17);
    expect(Object.keys(world.consumerDemand).length).toBe(7);
    expect(world.rng).toEqual(createRngState(SEED));
    expect(world.recipes.farm?.industryId).toBe('farm');
    expect(world.recipes.farm?.stock.grain ?? 0).toBe(Math.floor((farmLegacy?.stock ?? 0) + 1e-9));
    expect(world.recipes.mill?.stock.flour ?? 0).toBe(Math.floor((millLegacy?.stock ?? 0) + 1e-9));
    expect(world.recipes.mill?.stock.grain ?? 0).toBe(
      Math.floor((millLegacy?.inputStock ?? 0) + 1e-9),
    );
    expect(world.consumerDemand.market?.industryId).toBe('market');
    expect(world.consumerDemand.market?.stock).toEqual({});

    // Existing entries are kept: a second call returns the same maps without changes.
    const again = ensureProductionWorld(state);
    expect(again.recipes).toBe(state.recipes);
    expect(again.consumerDemand).toBe(state.consumerDemand);
    expect(again.rng).toBe(world.rng);
    expect(validateGameState(cloneRecord(state))).not.toBeNull();
    expect(advanceWorldProduction(state, TICKS_PER_DAY).batches.length).toBeGreaterThan(0);
  });

  test('production state and seeded RNG survive saveGame and loadGame and resume the same', () => {
    const storage = installMemoryStorage();
    try {
      expect(SAVE_VERSION).toBe(11);
      expect(CURRENT_KEY).toBe(`tycoon3d.save.v${SAVE_VERSION}`);
      const sim = Simulation.newGame(SEED);
      advanceWorldProduction(sim.state, 30);
      expect(deliverWorldCargo(sim.state, 'market', 'bread', 3)).toEqual({
        accepted: 3,
        rejected: 0,
      });
      advanceWorldProduction(sim.state, 25);
      expect(sim.state.rngState).toEqual(createRngState(SEED));
      expect(sim.state.consumerDemand.market.stock.bread).toBeUndefined();
      expect(sim.state.consumerDemand.market.consumed.bread).toBe(3);
      const snapshot = cloneRecord(sim.state);

      expect(saveGame(sim.state)).toEqual({ ok: true });
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      expect(hasSave()).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(SAVE_VERSION);
      expect(loaded.state).toEqual(snapshot);
      expect(loaded.state.recipes).toEqual(snapshot.recipes);
      expect(loaded.state.consumerDemand).toEqual(snapshot.consumerDemand);
      expect(loaded.state.rngState).toEqual(createRngState(SEED));

      const restored = Simulation.newGame(99);
      restored.loadState(loaded.state);
      const originalResult = advanceWorldProduction(sim.state, 2 * TICKS_PER_DAY);
      const restoredResult = advanceWorldProduction(restored.state, 2 * TICKS_PER_DAY);
      expect(restoredResult).toEqual(originalResult);
      expect(deliverWorldCargo(sim.state, 'market', 'goods', 2)).toEqual({
        accepted: 2,
        rejected: 0,
      });
      expect(deliverWorldCargo(restored.state, 'market', 'goods', 2)).toEqual({
        accepted: 2,
        rejected: 0,
      });
      expect(restored.state.recipes).toEqual(sim.state.recipes);
      expect(restored.state.consumerDemand).toEqual(sim.state.consumerDemand);
      expect(restored.state.rngState).toEqual(sim.state.rngState);
      expect(validateGameState(cloneRecord(sim.state))).not.toBeNull();
      expect(validateGameState(cloneRecord(restored.state))).not.toBeNull();
    } finally {
      storage.restore();
    }
  });
});
