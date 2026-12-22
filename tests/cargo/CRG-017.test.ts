import { describe, expect, test } from 'bun:test';
import {
  CARGO_AGE_PROFILES,
  CARGO_BY_ID,
  CARGO_CATALOG,
  TOWN_DEMAND,
  TOWN_DEMAND_TYPES,
  getCargo,
  type CargoClass,
  type TownDemandCategory,
} from '../../src/data/cargo/catalog';
import {
  LIVE_CARGO_IDS,
  STAGE1_CARGO_BY_ID,
  STAGE1_CARGO_CATALOG,
  STAGE1_CARGO_ROUTES,
  STAGE1_NEW_CARGO_IDS,
  getStage1Cargo,
  isStage1CargoPlayable,
  stage1CargoRoute,
} from '../../src/data/cargo/stage1Catalog';
import { CARGO_TYPES } from '../../src/data/cargoTypes';
import {
  INDUSTRY_CATALOG,
  INDUSTRY_CHAINS,
  RECIPE_CATALOG,
  getChain,
  getIndustry,
  getRecipe,
  recipesForIndustry,
} from '../../src/data/industries/catalog';

const CARGO_CLASSES: readonly CargoClass[] = ['general', 'bulk', 'liquid', 'chilled', 'heavy', 'mail'];
const TOWN_CATEGORIES: readonly TownDemandCategory[] = ['food', 'goods', 'fuel', 'mail'];

describe('CRG-017 Stage 1 cargo catalog', () => {
  test('adds Stage 1 cargo entries beyond the live routes with rate, class and age profile', () => {
    expect(STAGE1_NEW_CARGO_IDS.length).toBeGreaterThanOrEqual(5);
    expect(STAGE1_CARGO_CATALOG.length).toBe(STAGE1_NEW_CARGO_IDS.length);
    const ids = STAGE1_CARGO_CATALOG.map((cargo) => cargo.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...STAGE1_NEW_CARGO_IDS]);
    for (const liveId of LIVE_CARGO_IDS) expect(ids).not.toContain(liveId);
    expect(new Set(LIVE_CARGO_IDS).size).toBe(6);

    const classes = new Set<CargoClass>();
    const categories = new Set<TownDemandCategory>();
    for (const cargo of STAGE1_CARGO_CATALOG) {
      // Each entry is the canonical object from the accepted cargo catalog.
      expect(getCargo(cargo.id)).toBe(cargo);
      expect(CARGO_BY_ID.get(cargo.id)).toBe(cargo);
      expect(CARGO_CATALOG).toContain(cargo);
      expect(STAGE1_CARGO_BY_ID.get(cargo.id)).toBe(cargo);
      expect(getStage1Cargo(cargo.id)).toBe(cargo);

      expect(cargo.name.length).toBeGreaterThan(0);
      expect(cargo.description.length).toBeGreaterThan(0);
      expect(cargo.payRatePerUnitPerTile).toBeGreaterThan(0);
      expect(Number.isFinite(cargo.payRatePerUnitPerTile)).toBe(true);
      expect(Number.isInteger(cargo.color)).toBe(true);
      expect(cargo.color).toBeGreaterThanOrEqual(0);
      expect(cargo.color).toBeLessThanOrEqual(0xffffff);
      expect(CARGO_CLASSES).toContain(cargo.cargoClass);
      classes.add(cargo.cargoClass);

      // Age profile: full value for freshDays, steady decay after, zero by spoilDays.
      const age = cargo.age;
      expect(Object.values(CARGO_AGE_PROFILES)).toContain(age);
      expect(Number.isInteger(age.freshDays)).toBe(true);
      expect(age.freshDays).toBeGreaterThanOrEqual(0);
      expect(age.decayPerDay).toBeGreaterThan(0);
      expect(age.decayPerDay).toBeLessThanOrEqual(1);
      expect(Number.isInteger(age.spoilDays)).toBe(true);
      expect(age.spoilDays).toBeGreaterThan(age.freshDays);
      expect(age.freshDays + 1 / age.decayPerDay).toBeLessThanOrEqual(age.spoilDays + 1e-9);

      if (cargo.townDemand !== null) {
        expect(TOWN_CATEGORIES).toContain(cargo.townDemand);
        expect(TOWN_DEMAND[cargo.townDemand]).toContain(cargo);
        expect(TOWN_DEMAND_TYPES.map((demand) => demand.category)).toContain(cargo.townDemand);
        categories.add(cargo.townDemand);
      }
    }

    // Stage 1 additions cover every cargo class and every town demand category.
    expect([...classes].sort()).toEqual(['bulk', 'chilled', 'general', 'heavy', 'liquid', 'mail']);
    expect([...categories].sort()).toEqual(['food', 'fuel', 'goods', 'mail']);

    // Live entries are not Stage 1 additions.
    expect(STAGE1_CARGO_BY_ID.has('grain')).toBe(false);
    expect(() => getStage1Cargo('grain')).toThrow('Unknown Stage 1 cargo');
    expect(() => getStage1Cargo('not_a_cargo')).toThrow('Unknown Stage 1 cargo');
  });

  test('every Stage 1 cargo can be produced, bought and carried through the catalog chains', () => {
    expect(STAGE1_CARGO_ROUTES.length).toBe(STAGE1_CARGO_CATALOG.length);
    const industryIds = new Set(INDUSTRY_CATALOG.map((industry) => industry.id));
    const recipeIds = new Set(RECIPE_CATALOG.map((recipe) => recipe.id));
    const chainIds = new Set(INDUSTRY_CHAINS.map((chain) => chain.id));

    for (const route of STAGE1_CARGO_ROUTES) {
      const cargo = getStage1Cargo(route.cargoId);
      expect(isStage1CargoPlayable(cargo.id)).toBe(true);
      expect(route.producedBy.length).toBeGreaterThan(0);
      expect(route.consumedBy.length).toBeGreaterThan(0);
      expect(route.producerRecipes.length).toBeGreaterThan(0);
      expect(route.consumerRecipes.length).toBeGreaterThan(0);
      expect(route.chains.length).toBeGreaterThan(0);

      // Producers really make this cargo; buyers really take it.
      for (const industryId of route.producedBy) {
        expect(industryIds.has(industryId)).toBe(true);
        const makes = recipesForIndustry(industryId).some((recipe) =>
          [...recipe.outputs, ...recipe.byproducts].some((io) => io.cargoId === cargo.id),
        );
        expect(makes).toBe(true);
      }
      for (const industryId of route.consumedBy) {
        expect(industryIds.has(industryId)).toBe(true);
        const takes = recipesForIndustry(industryId).some((recipe) =>
          recipe.inputs.some((io) => io.cargoId === cargo.id),
        );
        expect(takes).toBe(true);
      }
      for (const recipeId of [...route.producerRecipes, ...route.consumerRecipes]) {
        expect(recipeIds.has(recipeId)).toBe(true);
      }
      for (const chainId of route.chains) {
        expect(chainIds.has(chainId)).toBe(true);
        expect(getChain(chainId).links.some((link) => link.cargoId === cargo.id)).toBe(true);
      }

      // At least one chain link is a real handoff from a maker to a buyer of this cargo.
      const handoffs = INDUSTRY_CHAINS.flatMap((chain) => chain.links).filter(
        (link) =>
          link.cargoId === cargo.id &&
          route.producedBy.includes(link.from) &&
          route.consumedBy.includes(link.to),
      );
      expect(handoffs.length).toBeGreaterThan(0);
    }

    expect(stage1CargoRoute('milk')).toMatchObject({
      producedBy: ['dairy'],
      consumedBy: ['cold_store'],
      chains: ['dairy'],
    });
    expect(stage1CargoRoute('steel')).toMatchObject({
      producedBy: ['steel_mill'],
      consumedBy: ['machine_works', 'factory'],
    });
    expect(stage1CargoRoute('goods')).toMatchObject({
      producedBy: ['factory'],
      consumedBy: ['market'],
      chains: ['goods'],
    });
    expect(stage1CargoRoute('fuel').consumedBy).toEqual(['fuel_depot', 'power_plant']);
    expect(stage1CargoRoute('chemicals')).toMatchObject({
      producedBy: ['refinery'],
      consumedBy: ['chemical_plant'],
      chains: ['medicine'],
    });
    expect(stage1CargoRoute('medicine')).toMatchObject({
      producedBy: ['chemical_plant'],
      consumedBy: ['pharmacy'],
      chains: ['medicine'],
    });
    expect(stage1CargoRoute('mail')).toMatchObject({
      producedBy: ['post_office'],
      consumedBy: ['sorting_hub'],
      chains: ['mail'],
    });
    expect(stage1CargoRoute('parcels')).toMatchObject({
      producedBy: ['post_office'],
      consumedBy: ['sorting_hub'],
      chains: ['mail'],
    });

    // Only Stage 1 additions have routes; live and unknown ids are rejected.
    expect(isStage1CargoPlayable('grain')).toBe(false);
    expect(isStage1CargoPlayable('not_a_cargo')).toBe(false);
    expect(() => stage1CargoRoute('grain')).toThrow('Unknown Stage 1 cargo');
  });

  test('existing goods routes still work and live cargo data covers the catalog', () => {
    // The live cargo table starts with the six original entries and now covers the full catalog.
    expect(CARGO_TYPES.length).toBe(CARGO_CATALOG.length);
    expect(CARGO_TYPES.slice(0, LIVE_CARGO_IDS.length).map((cargo) => cargo.id)).toEqual([
      ...LIVE_CARGO_IDS,
    ]);
    const liveIds = new Set(CARGO_TYPES.map((cargo) => cargo.id));
    for (const legacy of CARGO_TYPES) {
      const cargo = getCargo(legacy.id);
      expect(cargo.name).toBe(legacy.name);
      expect(cargo.description).toBe(legacy.description);
      expect(cargo.payRatePerUnitPerTile).toBe(legacy.payRatePerUnitPerTile);
      expect(cargo.color).toBe(legacy.color);
    }
    // The original six were never Stage 1 additions; the 13 Stage 1 cargos are now live too.
    for (const id of LIVE_CARGO_IDS) {
      expect(STAGE1_CARGO_BY_ID.has(id)).toBe(false);
      expect(liveIds.has(id)).toBe(true);
    }
    for (const cargo of STAGE1_CARGO_CATALOG) {
      expect(STAGE1_CARGO_BY_ID.has(cargo.id)).toBe(true);
      expect(liveIds.has(cargo.id)).toBe(true);
    }

    // The original food and timber routes keep their handoffs.
    const hasLink = (chainId: string, from: string, to: string, cargoId: string): boolean =>
      getChain(chainId).links.some(
        (link) => link.from === from && link.to === to && link.cargoId === cargoId,
      );
    expect(hasLink('food', 'farm', 'mill', 'grain')).toBe(true);
    expect(hasLink('food', 'mill', 'bakery', 'flour')).toBe(true);
    expect(hasLink('food', 'bakery', 'market', 'bread')).toBe(true);
    expect(hasLink('timber', 'logging_camp', 'sawmill', 'logs')).toBe(true);
    expect(hasLink('timber', 'sawmill', 'furniture_workshop', 'planks')).toBe(true);
    expect(hasLink('timber', 'furniture_workshop', 'furniture_store', 'furniture')).toBe(true);

    // The live industries and recipes still exist and make the live cargos.
    expect(getIndustry('farm').recipeIds).toContain('grow_grain');
    expect(getRecipe('grow_grain').outputs).toEqual([{ cargoId: 'grain', amount: 1 }]);
    expect(getIndustry('mill').recipeIds).toContain('mill_grain');
    expect(getRecipe('mill_grain').inputs).toEqual([{ cargoId: 'grain', amount: 1 }]);
    expect(getRecipe('mill_grain').outputs).toEqual([{ cargoId: 'flour', amount: 1 }]);
    expect(getIndustry('bakery').recipeIds).toContain('bake_bread');
    expect(getRecipe('bake_bread').outputs).toEqual([{ cargoId: 'bread', amount: 1 }]);
    expect(getIndustry('market').recipeIds).toContain('sell_bread');
  });

  test('stage 1 catalog data has stable runtime lookups and plain JSON routes', () => {
    expect(STAGE1_CARGO_CATALOG.length).toBe(STAGE1_NEW_CARGO_IDS.length);
    for (const cargo of STAGE1_CARGO_CATALOG) {
      expect(getStage1Cargo(cargo.id)).toBe(cargo);
      expect(STAGE1_CARGO_BY_ID.get(cargo.id)).toBe(cargo);
      expect(getCargo(cargo.id)).toBe(cargo);
      expect(CARGO_BY_ID.get(cargo.id)).toBe(cargo);
      expect(JSON.parse(JSON.stringify(cargo))).toEqual(cargo);
      expect(isStage1CargoPlayable(cargo.id)).toBe(true);
    }
    expect(STAGE1_CARGO_ROUTES).toHaveLength(STAGE1_CARGO_CATALOG.length);
    for (const route of STAGE1_CARGO_ROUTES) {
      expect(stage1CargoRoute(route.cargoId)).toEqual(route);
      expect(JSON.parse(JSON.stringify(route))).toEqual(route);
      expect(route.producedBy.length + route.consumedBy.length + route.chains.length).toBeGreaterThan(0);
    }
  });
});
