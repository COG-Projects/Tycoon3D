import { describe, expect, test } from 'bun:test';

import {
  INDUSTRY_CATALOG,
  getIndustry,
  getRecipe,
} from '../../src/data/industries/catalog';
import {
  STAGE2_INDUSTRY_KINDS,
  STAGE2_INDUSTRY_LANDSCAPES,
  STAGE2_INDUSTRY_MODEL_IDS,
  STAGE2_INDUSTRY_BY_ID,
  STAGE2_INDUSTRY_ROSTER,
  STAGE2_INDUSTRY_ROSTER_IDS,
  STAGE2_MIN_INDUSTRY_TYPES,
  getStage2IndustryData,
  stage2ChainsForIndustry,
  stage2IndustriesForCargo,
  stage2IndustriesForLandscape,
  stage2IndustriesInChain,
  stage2IndustriesInKind,
  stage2IndustriesNearWater,
  stage2IndustriesWithModel,
  stage2IndustriesWithRecipe,
  toStage2IndustryData,
} from '../../src/data/industries/stage2';
import {
  STAGE2_INDUSTRY_INFOS,
  getStage2IndustryInfo,
  meetsStage2IndustryPlacement,
  stage2IndustryFootprint,
  stage2IndustryPlacementHint,
  stage2IndustryStats,
  validateStage2IndustryChainCoverage,
  validateStage2IndustryData,
  validateStage2IndustryPlacement,
} from '../../src/sim/cargo/industries';

describe('CRG-003 expanded industry roster', () => {
  test('at least 18 industry types exist with distinct kinds, models and recipes', () => {
    expect(STAGE2_MIN_INDUSTRY_TYPES).toBe(18);
    expect(STAGE2_INDUSTRY_ROSTER.length).toBeGreaterThanOrEqual(STAGE2_MIN_INDUSTRY_TYPES);
    expect(STAGE2_INDUSTRY_ROSTER).toHaveLength(INDUSTRY_CATALOG.length);
    expect(STAGE2_INDUSTRY_ROSTER_IDS).toEqual(INDUSTRY_CATALOG.map((industry) => industry.id));
    expect(validateStage2IndustryData()).toEqual([]);

    const ids = STAGE2_INDUSTRY_ROSTER.map((industry) => industry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Object.isFrozen(STAGE2_INDUSTRY_ROSTER)).toBe(true);
    expect(STAGE2_INDUSTRY_ROSTER.every((industry) => Object.isFrozen(industry))).toBe(true);

    expect([...STAGE2_INDUSTRY_KINDS].sort()).toEqual(['consumer', 'processor', 'producer'].sort());
    for (const kind of STAGE2_INDUSTRY_KINDS) {
      expect(stage2IndustriesInKind(kind).length).toBeGreaterThan(0);
    }
    expect(STAGE2_INDUSTRY_MODEL_IDS.length).toBeGreaterThan(8);

    const stats = stage2IndustryStats();
    expect(stats.industryCount).toBe(INDUSTRY_CATALOG.length);
    expect(stats.kindCounts.producer).toBeGreaterThan(0);
    expect(stats.kindCounts.processor).toBeGreaterThan(0);
    expect(stats.kindCounts.consumer).toBeGreaterThan(0);
    expect(stats.recipeCount).toBeGreaterThan(STAGE2_INDUSTRY_ROSTER.length);
    expect(stats.producedCargoCount).toBeGreaterThan(0);
    expect(stats.consumedCargoCount).toBeGreaterThan(0);
    expect(stats.chainCoveredCount).toBe(STAGE2_INDUSTRY_ROSTER.length);

    for (const industry of STAGE2_INDUSTRY_ROSTER) {
      const catalog = getIndustry(industry.id);
      expect(industry.name).toBe(catalog.name);
      expect(industry.kind).toBe(catalog.kind);
      expect(industry.model).toBe(catalog.model);
      expect(industry.recipeIds).toEqual(catalog.recipeIds);
      expect(industry.footprint).toEqual(catalog.footprint);
      expect(industry.storage).toEqual(catalog.storage);
      expect(industry.placement).toEqual(catalog.placement);
      expect(STAGE2_INDUSTRY_BY_ID.get(industry.id)).toBe(industry);
      expect(getStage2IndustryData(industry.id)).toBe(industry);
    }
  });

  test('data helpers group industries by kind, landscape, model and recipe', () => {
    expect(stage2IndustriesInKind('producer').every((industry) => industry.kind === 'producer')).toBe(true);
    expect(stage2IndustriesForLandscape('hills').every((industry) => industry.placement.landscape === 'hills')).toBe(true);
    expect(stage2IndustriesNearWater(true).every((industry) => industry.placement.nearWater)).toBe(true);
    expect(stage2IndustriesWithModel(STAGE2_INDUSTRY_MODEL_IDS[0]).length).toBeGreaterThan(0);
    expect(stage2IndustriesWithRecipe(INDUSTRY_CATALOG[0].recipeIds[0]).map((industry) => industry.id)).toContain(
      INDUSTRY_CATALOG[0].id,
    );
    expect(stage2IndustriesInChain('food').map((industry) => industry.id)).toContain('farm');
    expect(stage2ChainsForIndustry('farm').map((chain) => chain.id)).toContain('food');
    expect(stage2IndustriesForCargo('grain', 'make').map((industry) => industry.id)).toContain('farm');
    expect(stage2IndustriesForCargo('grain', 'take').map((industry) => industry.id)).toContain('mill');
  });

  test('all industries have valid recipes and catalog chain coverage', () => {
    expect(validateStage2IndustryChainCoverage()).toEqual([]);

    for (const info of STAGE2_INDUSTRY_INFOS) {
      expect(info.recipes.length).toBe(info.recipeIds.length);
      for (const recipe of info.recipes) {
        expect(getRecipe(recipe.id)).toBe(recipe);
      }
      if (info.kind !== 'consumer') {
        expect(info.producedCargoIds.length).toBeGreaterThan(0);
        expect(info.primaryOutput).not.toBeNull();
        expect(info.productionPerDay).toBeGreaterThan(0);
      }
      if (info.kind !== 'producer') {
        expect(info.consumedCargoIds.length).toBeGreaterThan(0);
        expect(info.primaryInput).not.toBeNull();
      }
      expect(info.modelBuilder.length).toBeGreaterThan(0);
      expect(info.chains.length).toBeGreaterThan(0);
    }
  });

  test('placement helpers validate terrain and footprint rules', () => {
    const size = 8;
    const flatHeights = new Array(size * size).fill(2);
    const farmFootprint = stage2IndustryFootprint('farm', 0);
    const farmTiles = farmFootprint.map(([dx, dy]) => ({ x: dx + 1, y: dy }));
    expect(meetsStage2IndustryPlacement('farm', flatHeights, size, farmTiles)).toBe(true);
    expect(validateStage2IndustryPlacement('farm', flatHeights, size, farmTiles)).toEqual([]);
    expect(stage2IndustryPlacementHint('farm').landscape).toBe('flat');

    const waterHeights = [...flatHeights];
    waterHeights[1 * size + 1] = 0;
    const invalidTiles = [{ x: 1, y: 1 }];
    expect(validateStage2IndustryPlacement('farm', waterHeights, size, invalidTiles).length).toBeGreaterThan(0);
  });
});

