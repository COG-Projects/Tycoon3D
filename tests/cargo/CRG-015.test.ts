import { describe, expect, test } from 'bun:test';
import {
  CARGO_AGE_PROFILES,
  CARGO_BY_ID,
  CARGO_CATALOG,
  TOWN_DEMAND,
  TOWN_DEMAND_TYPES,
  getCargo,
  getTownDemandCargos,
} from '../../src/data/cargo/catalog';
import {
  CARGO_TYPES,
} from '../../src/data/cargoTypes';
import {
  INDUSTRY_CATALOG,
  INDUSTRY_CHAINS,
  RECIPE_CATALOG,
  getChain,
  getIndustry,
  getRecipe,
  recipesForIndustry,
  rotateOffset,
} from '../../src/data/industries/catalog';
import {
  INDUSTRY_CHAINS as LEGACY_CHAINS,
  INDUSTRY_MODEL_BUILDERS,
  INDUSTRY_TYPES,
  rotateOffset as legacyRotateOffset,
} from '../../src/data/industries';
import type { CargoClass, TownDemandCategory } from '../../src/data/cargo/catalog';
import type { IndustryKind, RecipeIo } from '../../src/data/industries/catalog';

const CARGO_CLASSES: readonly CargoClass[] = ['general', 'bulk', 'liquid', 'chilled', 'heavy', 'mail'];
const TOWN_CATEGORIES: readonly TownDemandCategory[] = ['food', 'goods', 'fuel', 'mail'];
const INDUSTRY_KINDS: readonly IndustryKind[] = ['producer', 'processor', 'consumer'];
const LANDSCAPES = ['flat', 'hills', 'forest', 'town'] as const;
const LIVE_INDUSTRY_MODELS = [
  'farm',
  'mill',
  'bakery',
  'market',
  'logging_camp',
  'sawmill',
  'furniture_workshop',
  'furniture_store',
] as const;

function footprintConnected(footprint: readonly (readonly [number, number])[]): boolean {
  const key = (x: number, y: number): string => `${x},${y}`;
  const set = new Set(footprint.map(([x, y]) => key(x, y)));
  if (!set.has('0,0')) return false;
  const seen = new Set<string>(['0,0']);
  const queue: Array<[number, number]> = [[0, 0]];
  for (let i = 0; i < queue.length; i++) {
    const [x, y] = queue[i];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const next = key(x + dx, y + dy);
      if (set.has(next) && !seen.has(next)) {
        seen.add(next);
        queue.push([x + dx, y + dy]);
      }
    }
  }
  return seen.size === set.size;
}

function outputsPerDay(industryId: string, cargoId: string): number {
  let total = 0;
  for (const recipe of recipesForIndustry(industryId)) {
    for (const io of [...recipe.outputs, ...recipe.byproducts]) {
      if (io.cargoId === cargoId) total += io.amount * recipe.batchesPerDay;
    }
  }
  return total;
}

function inputsPerDay(industryId: string, cargoId: string): number {
  let total = 0;
  for (const recipe of recipesForIndustry(industryId)) {
    for (const io of recipe.inputs) {
      if (io.cargoId === cargoId) total += io.amount * recipe.batchesPerDay;
    }
  }
  return total;
}

describe('CRG-015 cargo catalog', () => {
  test('defines at least 8 cargos with unique ids and valid stats', () => {
    expect(CARGO_CATALOG.length).toBeGreaterThanOrEqual(8);
    const ids = CARGO_CATALOG.map((cargo) => cargo.id);
    expect(new Set(ids).size).toBe(ids.length);
    const seenClasses = new Set<CargoClass>();

    for (const cargo of CARGO_CATALOG) {
      expect(cargo.id.length).toBeGreaterThan(0);
      expect(cargo.name.length).toBeGreaterThan(0);
      expect(cargo.description.length).toBeGreaterThan(0);
      expect(CARGO_CLASSES).toContain(cargo.cargoClass);
      seenClasses.add(cargo.cargoClass);
      expect(cargo.payRatePerUnitPerTile).toBeGreaterThan(0);
      expect(Number.isInteger(cargo.color)).toBe(true);
      expect(cargo.color).toBeGreaterThanOrEqual(0);
      expect(cargo.color).toBeLessThanOrEqual(0xffffff);
      if (cargo.townDemand !== null) expect(TOWN_CATEGORIES).toContain(cargo.townDemand);

      const age = cargo.age;
      expect(Number.isInteger(age.freshDays)).toBe(true);
      expect(age.freshDays).toBeGreaterThanOrEqual(0);
      expect(age.decayPerDay).toBeGreaterThan(0);
      expect(age.decayPerDay).toBeLessThanOrEqual(1);
      expect(Number.isInteger(age.spoilDays)).toBe(true);
      expect(age.spoilDays).toBeGreaterThan(age.freshDays);
      // Value reaches zero at or before the spoil day.
      expect(age.freshDays + 1 / age.decayPerDay).toBeLessThanOrEqual(age.spoilDays + 1e-9);
      expect(CARGO_BY_ID.get(cargo.id)).toBe(cargo);
      expect(getCargo(cargo.id)).toBe(cargo);
    }

    expect(seenClasses.size).toBe(CARGO_CLASSES.length);
    for (const profile of Object.values(CARGO_AGE_PROFILES)) {
      expect(profile.spoilDays).toBeGreaterThan(profile.freshDays);
      expect(profile.decayPerDay).toBeGreaterThan(0);
    }
    expect(() => getCargo('not_a_cargo')).toThrow();
  });

  test('live cargo types in cargoTypes.ts cover the catalog in order', () => {
    expect(CARGO_TYPES.length).toBe(CARGO_CATALOG.length);
    expect(CARGO_TYPES.length).toBeGreaterThanOrEqual(6);
    expect(CARGO_CATALOG.map((cargo) => cargo.id)).toEqual(CARGO_TYPES.map((cargo) => cargo.id));
    // The first six keep the original live cargo order.
    expect(CARGO_TYPES.slice(0, 6).map((cargo) => cargo.id)).toEqual([
      'grain',
      'flour',
      'bread',
      'logs',
      'planks',
      'furniture',
    ]);
    for (const legacy of CARGO_TYPES) {
      const cargo = getCargo(legacy.id);
      expect(cargo.name).toBe(legacy.name);
      expect(cargo.description).toBe(legacy.description);
      expect(cargo.payRatePerUnitPerTile).toBe(legacy.payRatePerUnitPerTile);
      expect(cargo.color).toBe(legacy.color);
    }
  });

  test('town demand covers food, goods, fuel and mail', () => {
    expect(TOWN_DEMAND_TYPES.map((demand) => demand.category)).toEqual(TOWN_CATEGORIES);
    for (const demand of TOWN_DEMAND_TYPES) {
      expect(demand.name.length).toBeGreaterThan(0);
      expect(demand.description.length).toBeGreaterThan(0);
      expect(demand.growthPerUnit).toBeGreaterThan(0);
      const cargos = TOWN_DEMAND[demand.category];
      expect(cargos.length).toBeGreaterThan(0);
      expect(getTownDemandCargos(demand.category)).toEqual([...cargos]);
      for (const cargo of cargos) expect(cargo.townDemand).toBe(demand.category);
    }
    expect(TOWN_DEMAND.food.map((cargo) => cargo.id)).toEqual(expect.arrayContaining(['bread', 'milk']));
    expect(TOWN_DEMAND.goods.map((cargo) => cargo.id)).toContain('goods');
    expect(TOWN_DEMAND.fuel.map((cargo) => cargo.id)).toContain('fuel');
    expect(TOWN_DEMAND.mail.map((cargo) => cargo.id)).toEqual(expect.arrayContaining(['mail', 'parcels']));
    for (const cargo of CARGO_CATALOG) {
      if (cargo.townDemand !== null) expect(TOWN_DEMAND[cargo.townDemand]).toContain(cargo);
    }
  });
});

describe('CRG-015 industry, recipe and chain catalog', () => {
  test('defines at least 12 industries with unique ids, models and valid footprints', () => {
    expect(INDUSTRY_CATALOG.length).toBeGreaterThanOrEqual(12);
    const ids = INDUSTRY_CATALOG.map((industry) => industry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(INDUSTRY_CATALOG.map((industry) => industry.model)).size).toBe(INDUSTRY_CATALOG.length);

    for (const industry of INDUSTRY_CATALOG) {
      expect(industry.name.length).toBeGreaterThan(0);
      expect(industry.description.length).toBeGreaterThan(0);
      expect(INDUSTRY_KINDS).toContain(industry.kind);
      expect(industry.recipeIds.length).toBeGreaterThan(0);
      for (const color of [industry.wallColor, industry.roofColor, industry.accentColor]) {
        expect(Number.isInteger(color)).toBe(true);
        expect(color).toBeGreaterThanOrEqual(0);
        expect(color).toBeLessThanOrEqual(0xffffff);
      }
      expect(Number.isInteger(industry.storage.inputCap)).toBe(true);
      expect(Number.isInteger(industry.storage.outputCap)).toBe(true);
      expect(industry.storage.inputCap).toBeGreaterThanOrEqual(0);
      expect(industry.storage.outputCap).toBeGreaterThanOrEqual(0);
      if (industry.kind === 'producer') {
        expect(industry.storage.inputCap).toBe(0);
        expect(industry.storage.outputCap).toBeGreaterThan(0);
      } else if (industry.kind === 'processor') {
        expect(industry.storage.inputCap).toBeGreaterThan(0);
        expect(industry.storage.outputCap).toBeGreaterThan(0);
      } else {
        expect(industry.storage.inputCap).toBe(0);
        expect(industry.storage.outputCap).toBe(0);
      }
      expect(LANDSCAPES).toContain(industry.placement.landscape);
      expect(Number.isInteger(industry.placement.minTownDistance)).toBe(true);
      expect(industry.placement.minTownDistance).toBeGreaterThanOrEqual(0);
      expect(typeof industry.placement.nearWater).toBe('boolean');

      const footprint = industry.footprint;
      expect(footprint.length).toBeGreaterThanOrEqual(6);
      expect(footprint.length).toBeLessThanOrEqual(8);
      expect(footprint).toContainEqual([0, 0]);
      const keys = new Set(footprint.map(([dx, dy]) => `${dx},${dy}`));
      expect(keys.size).toBe(footprint.length);
      for (const [dx, dy] of footprint) {
        expect(Number.isInteger(dx)).toBe(true);
        expect(Number.isInteger(dy)).toBe(true);
      }
      expect(footprintConnected(footprint)).toBe(true);
    }
  });

  test('recipes use valid cargos and match their industry kind', () => {
    const recipeIds = RECIPE_CATALOG.map((recipe) => recipe.id);
    expect(new Set(recipeIds).size).toBe(recipeIds.length);
    expect(RECIPE_CATALOG.length).toBeGreaterThanOrEqual(INDUSTRY_CATALOG.length);

    const checkIo = (io: RecipeIo): void => {
      expect(CARGO_BY_ID.has(io.cargoId)).toBe(true);
      expect(Number.isInteger(io.amount)).toBe(true);
      expect(io.amount).toBeGreaterThan(0);
    };

    const ownerOfRecipe = new Map<string, string>();
    for (const industry of INDUSTRY_CATALOG) {
      for (const recipeId of industry.recipeIds) {
        const recipe = getRecipe(recipeId);
        expect(recipe.id).toBe(recipeId);
        expect(recipe.name.length).toBeGreaterThan(0);
        expect(ownerOfRecipe.has(recipeId)).toBe(false);
        ownerOfRecipe.set(recipeId, industry.id);
        expect(recipe.batchesPerDay).toBeGreaterThan(0);
        for (const io of recipe.inputs) checkIo(io);
        for (const io of recipe.outputs) checkIo(io);
        for (const io of recipe.byproducts) checkIo(io);

        if (industry.kind === 'producer') {
          expect(recipe.inputs.length).toBe(0);
          expect(recipe.outputs.length + recipe.byproducts.length).toBeGreaterThan(0);
        } else if (industry.kind === 'processor') {
          expect(recipe.inputs.length).toBeGreaterThan(0);
          expect(recipe.outputs.length).toBeGreaterThan(0);
        } else {
          expect(recipe.inputs.length).toBeGreaterThan(0);
          expect(recipe.outputs.length).toBe(0);
          expect(recipe.byproducts.length).toBe(0);
        }

        const allCargos = [...recipe.inputs, ...recipe.outputs, ...recipe.byproducts].map(
          (io) => io.cargoId,
        );
        expect(new Set(allCargos).size).toBe(allCargos.length);
        expect(recipesForIndustry(industry.id)).toContain(recipe);
      }
    }
    for (const recipe of RECIPE_CATALOG) expect(ownerOfRecipe.has(recipe.id)).toBe(true);
    expect(() => getRecipe('not_a_recipe')).toThrow();
    expect(() => getIndustry('not_an_industry')).toThrow();
  });

  test('every cargo is produced and consumed, and by-products and multi-input recipes exist', () => {
    const produced = new Set<string>();
    const consumed = new Set<string>();
    for (const recipe of RECIPE_CATALOG) {
      for (const io of [...recipe.outputs, ...recipe.byproducts]) produced.add(io.cargoId);
      for (const io of recipe.inputs) consumed.add(io.cargoId);
    }
    for (const cargo of CARGO_CATALOG) {
      expect(produced.has(cargo.id)).toBe(true);
      expect(consumed.has(cargo.id)).toBe(true);
    }

    const refinery = getRecipe('refine_oil');
    expect(refinery.outputs).toEqual([{ cargoId: 'fuel', amount: 1 }]);
    expect(refinery.byproducts).toEqual([{ cargoId: 'chemicals', amount: 1 }]);
    expect(refinery.inputs).toEqual([{ cargoId: 'crude_oil', amount: 2 }]);
    expect(getRecipe('make_medicine').inputs).toEqual([{ cargoId: 'chemicals', amount: 1 }]);
    expect(RECIPE_CATALOG.filter((recipe) => recipe.byproducts.length > 0).length).toBeGreaterThanOrEqual(1);
    expect(RECIPE_CATALOG.filter((recipe) => recipe.inputs.length >= 2).length).toBeGreaterThanOrEqual(2);
  });

  test('live industries in industries.ts cover the catalog with legacy-compatible fields', () => {
    expect(INDUSTRY_TYPES.length).toBe(INDUSTRY_CATALOG.length);
    expect(INDUSTRY_TYPES.length).toBeGreaterThanOrEqual(8);
    expect(INDUSTRY_CATALOG.map((industry) => industry.id)).toEqual(
      INDUSTRY_TYPES.map((industry) => industry.id),
    );
    // The first eight keep the original live industry order.
    expect(INDUSTRY_TYPES.slice(0, 8).map((industry) => industry.id)).toEqual([
      'farm',
      'mill',
      'bakery',
      'market',
      'logging_camp',
      'sawmill',
      'furniture_workshop',
      'furniture_store',
    ]);

    for (const legacy of INDUSTRY_TYPES) {
      const industry = getIndustry(legacy.id);
      expect(industry.name).toBe(legacy.name);
      expect(industry.description).toBe(legacy.description);
      expect(industry.kind).toBe(legacy.kind);
      // New catalog models reuse an existing live model builder.
      expect(LIVE_INDUSTRY_MODELS).toContain(legacy.model);
      expect(INDUSTRY_MODEL_BUILDERS[industry.model]).toBe(legacy.model);
      if (INDUSTRY_CATALOG.indexOf(industry) < 8) expect(industry.model).toBe(legacy.model);
      expect(industry.footprint).toEqual(legacy.footprint);
      expect(industry.wallColor).toBe(legacy.wallColor);
      expect(industry.roofColor).toBe(legacy.roofColor);
      expect(industry.accentColor).toBe(legacy.accentColor);
      expect(industry.storage.outputCap).toBe(legacy.maxStock);
      expect(industry.storage.inputCap).toBe(legacy.inputCap);

      const recipes = recipesForIndustry(legacy.id);
      if (legacy.outputCargoId === null) {
        expect(legacy.productionPerDay).toBe(0);
        expect(legacy.kind).toBe('consumer');
      } else {
        expect(legacy.productionPerDay).toBeGreaterThan(0);
        // Daily rate is the primary output rate across the catalog recipes.
        let primaryOutputRate = 0;
        for (const recipe of recipes) {
          for (const io of [...recipe.outputs, ...recipe.byproducts]) {
            if (io.cargoId !== legacy.outputCargoId) continue;
            primaryOutputRate += io.amount * recipe.batchesPerDay;
          }
        }
        expect(primaryOutputRate).toBeCloseTo(legacy.productionPerDay, 10);
      }

      const inputs = recipes.flatMap((recipe) => recipe.inputs.map((io) => io.cargoId));
      const outputs = recipes.flatMap((recipe) =>
        [...recipe.outputs, ...recipe.byproducts].map((io) => io.cargoId),
      );
      if (legacy.inputCargoId !== null) expect(inputs).toContain(legacy.inputCargoId);
      else expect(legacy.kind).toBe('producer');
      if (legacy.outputCargoId !== null) expect(outputs).toContain(legacy.outputCargoId);
      else expect(outputs).toEqual([]);
    }

    for (let rotation = 0; rotation < 4; rotation++) {
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [-2, 3],
      ] as const) {
        expect(rotateOffset(dx, dy, rotation)).toEqual(legacyRotateOffset(dx, dy, rotation));
      }
    }
  });

  test('chains link valid industries and cover every cargo handoff', () => {
    expect(INDUSTRY_CHAINS.length).toBeGreaterThanOrEqual(5);
    const chainIds = INDUSTRY_CHAINS.map((chain) => chain.id);
    expect(new Set(chainIds).size).toBe(chainIds.length);
    const industryIds = new Set(INDUSTRY_CATALOG.map((industry) => industry.id));
    const cargoIds = new Set(CARGO_CATALOG.map((cargo) => cargo.id));
    const linkedHandoffs = new Set<string>();

    for (const chain of INDUSTRY_CHAINS) {
      expect(chain.name.length).toBeGreaterThan(0);
      expect(chain.description.length).toBeGreaterThan(0);
      expect(chain.links.length).toBeGreaterThan(0);
      for (const link of chain.links) {
        expect(industryIds.has(link.from)).toBe(true);
        expect(industryIds.has(link.to)).toBe(true);
        expect(link.from).not.toBe(link.to);
        expect(cargoIds.has(link.cargoId)).toBe(true);
        // A link must match a real handoff: the source makes the cargo and the buyer takes it.
        expect(outputsPerDay(link.from, link.cargoId)).toBeGreaterThan(0);
        expect(inputsPerDay(link.to, link.cargoId)).toBeGreaterThan(0);
        linkedHandoffs.add(`${link.from}>${link.to}:${link.cargoId}`);
      }
      expect(getChain(chain.id)).toBe(chain);
    }
    expect(() => getChain('not_a_chain')).toThrow();

    // Every handoff a recipe implies must appear in a chain.
    const producersByCargo = new Map<string, Set<string>>();
    for (const industry of INDUSTRY_CATALOG) {
      for (const recipe of recipesForIndustry(industry.id)) {
        for (const io of [...recipe.outputs, ...recipe.byproducts]) {
          const set = producersByCargo.get(io.cargoId) ?? new Set<string>();
          set.add(industry.id);
          producersByCargo.set(io.cargoId, set);
        }
      }
    }
    for (const industry of INDUSTRY_CATALOG) {
      for (const recipe of recipesForIndustry(industry.id)) {
        for (const io of recipe.inputs) {
          for (const producerId of producersByCargo.get(io.cargoId) ?? []) {
            if (producerId === industry.id) continue;
            expect(linkedHandoffs.has(`${producerId}>${industry.id}:${io.cargoId}`)).toBe(true);
          }
        }
      }
    }

    for (const industry of INDUSTRY_CATALOG) {
      const inChain = INDUSTRY_CHAINS.some((chain) =>
        chain.links.some((link) => link.from === industry.id || link.to === industry.id),
      );
      expect(inChain).toBe(true);
    }

    expect(chainIds).toEqual(
      expect.arrayContaining(['food', 'dairy', 'timber', 'manufacturing', 'goods', 'fuel', 'medicine', 'mail']),
    );
    const legacyById = new Map(INDUSTRY_TYPES.map((industry) => [industry.id, industry]));
    for (const legacy of LEGACY_CHAINS) {
      const chain = getChain(legacy.id);
      for (let i = 0; i < legacy.steps.length - 1; i++) {
        const from = legacy.steps[i];
        const to = legacy.steps[i + 1];
        const cargoId = legacyById.get(from)?.outputCargoId;
        expect(cargoId).toBeTruthy();
        expect(chain.links).toContainEqual({ from, to, cargoId: cargoId ?? '' });
      }
    }
  });

  test('design supply and demand numbers agree', () => {
    // Exact matches stated in docs/design/industry-chains.md.
    expect(outputsPerDay('post_office', 'mail')).toBeCloseTo(inputsPerDay('sorting_hub', 'mail'), 10);
    expect(outputsPerDay('post_office', 'parcels')).toBeCloseTo(
      inputsPerDay('sorting_hub', 'parcels'),
      10,
    );
    expect(outputsPerDay('quarry', 'stone')).toBeCloseTo(inputsPerDay('steel_mill', 'stone'), 10);
    expect(outputsPerDay('mine', 'iron_ore')).toBeCloseTo(inputsPerDay('steel_mill', 'iron_ore'), 10);
    expect(outputsPerDay('steel_mill', 'steel')).toBeCloseTo(
      inputsPerDay('machine_works', 'steel') + inputsPerDay('factory', 'steel'),
      10,
    );
    expect(outputsPerDay('oil_well', 'crude_oil')).toBeCloseTo(
      inputsPerDay('refinery', 'crude_oil'),
      10,
    );
    expect(outputsPerDay('refinery', 'chemicals')).toBeCloseTo(
      inputsPerDay('chemical_plant', 'chemicals'),
      10,
    );
    expect(outputsPerDay('coal_mine', 'coal')).toBeCloseTo(inputsPerDay('power_plant', 'coal'), 10);
    expect(outputsPerDay('dairy', 'milk')).toBeCloseTo(inputsPerDay('cold_store', 'milk'), 10);
    // Deliberate shortages.
    expect(outputsPerDay('sawmill', 'planks')).toBeLessThan(
      inputsPerDay('furniture_workshop', 'planks') + inputsPerDay('factory', 'planks'),
    );
    expect(outputsPerDay('refinery', 'fuel')).toBeLessThan(
      inputsPerDay('fuel_depot', 'fuel') + inputsPerDay('power_plant', 'fuel'),
    );
  });

  test('cargo and industry catalogs expose complete, JSON-safe runtime data', () => {
    for (const cargo of CARGO_CATALOG) {
      expect(CARGO_BY_ID.get(cargo.id)).toBe(cargo);
      expect(getCargo(cargo.id)).toBe(cargo);
      expect(JSON.parse(JSON.stringify(cargo))).toEqual(cargo);
    }
    for (const industry of INDUSTRY_CATALOG) {
      expect(getIndustry(industry.id)).toBe(industry);
      const recipes = recipesForIndustry(industry.id);
      expect(recipes.map((recipe) => recipe.id)).toEqual([...industry.recipeIds]);
      for (const recipe of recipes) {
        expect(getRecipe(recipe.id)).toBe(recipe);
        expect(JSON.parse(JSON.stringify(recipe))).toEqual(recipe);
      }
      expect(JSON.parse(JSON.stringify(industry))).toEqual(industry);
    }
    for (const recipe of RECIPE_CATALOG) {
      expect(getRecipe(recipe.id)).toBe(recipe);
    }
  });
});
