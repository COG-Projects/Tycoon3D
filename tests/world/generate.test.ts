import { describe, expect, test } from 'bun:test';
import { INDUSTRY_PLAN } from '../../src/data/industries';
import { MAP_SIZES, SETTINGS } from '../../src/data/settings';
import {
  WORLD_GENERATION_BUDGET_MS,
  WORLD_GENERATION_RULES,
  checkWorld,
  generate256World,
  generateWorld,
  generateWorldReport,
  getWorldHeight,
  isWorldWater,
  summarizeWorld,
  type GeneratedWorld,
} from '../../src/sim/world/generate';

const cache = new Map<string, GeneratedWorld>();
function cachedWorld(size: number, seed: number): GeneratedWorld {
  const key = `${size}:${seed}`;
  let world = cache.get(key);
  if (!world) {
    world = generateWorld(size, seed);
    cache.set(key, world);
  }
  return world;
}

describe('WLD-002 256x256 world generation', () => {
  test('generates valid 128x128 and 256x256 worlds with heights, industries and towns in bounds', () => {
    expect(WORLD_GENERATION_RULES).toEqual({
      supportedMapSizes: MAP_SIZES,
      maxGenerationMs: WORLD_GENERATION_BUDGET_MS,
      maxLandHeight: SETTINGS.maxLandHeight,
      waterHeight: 0,
      flatLowlandHeight: 1,
      plannedIndustryCount: INDUSTRY_PLAN.length,
      plannedTownCount: 6,
    });
    expect(Object.isFrozen(WORLD_GENERATION_RULES)).toBe(true);
    expect(WORLD_GENERATION_BUDGET_MS).toBeGreaterThan(0);
    expect([...MAP_SIZES]).toEqual([128, 256]);

    for (const size of MAP_SIZES) {
      const report = generateWorldReport(size, 2024);
      expect(Object.isFrozen(report)).toBe(true);
      expect(report.world.mapSize).toBe(size);
      expect(report.world.seed).toBe(2024);
      // Strict generation speed belongs to the benchmark tooling; the unit gate only checks
      // that the report is honest about its own elapsed time, so a busy machine cannot fail it.
      expect(Number.isFinite(report.elapsedMs)).toBe(true);
      expect(report.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(report.withinBudget).toBe(report.elapsedMs <= WORLD_GENERATION_BUDGET_MS);

      const world = report.world;
      const summary = summarizeWorld(world);
      expect(report.summary).toEqual(summary);
      expect(Object.isFrozen(summary)).toBe(true);
      expect(summary.mapSize).toBe(size);
      expect(summary.seed).toBe(2024);
      expect(summary.tileCount).toBe(size * size);
      expect(world.heights).toHaveLength(size * size);
      expect(summary.waterTiles).toBeGreaterThan(0);
      expect(summary.landTiles).toBeGreaterThan(0);
      expect(summary.flatLandTiles).toBeGreaterThan(0);
      expect(summary.waterTiles + summary.landTiles).toBe(summary.tileCount);
      expect(summary.flatLandTiles + summary.hillTiles).toBe(summary.landTiles);
      expect(summary.waterFraction).toBe(summary.waterTiles / summary.tileCount);
      expect(summary.waterFraction).toBeGreaterThan(0);
      expect(summary.waterFraction).toBeLessThan(1);
      expect(summary.hillTiles).toBeGreaterThan(0);

      // Heights are whole levels in 0..maxLandHeight and summary counts match the tiles.
      let water = 0;
      let flat = 0;
      let hills = 0;
      for (const height of world.heights) {
        expect(Number.isInteger(height)).toBe(true);
        expect(height).toBeGreaterThanOrEqual(0);
        expect(height).toBeLessThanOrEqual(SETTINGS.maxLandHeight);
        if (height === 0) water++;
        else if (height === 1) flat++;
        else hills++;
      }
      expect(water).toBe(summary.waterTiles);
      expect(flat).toBe(summary.flatLandTiles);
      expect(hills).toBe(summary.hillTiles);

      // Industries: all planned types placed, every footprint tile in bounds on flat pads.
      expect(world.industries).toHaveLength(INDUSTRY_PLAN.length);
      expect(summary.industryCount).toBe(world.industries.length);
      expect(summary.industryTileCount).toBeGreaterThan(0);
      expect(new Set(world.industries.map((industry) => industry.id)).size).toBe(
        world.industries.length,
      );
      const industryTiles = new Set<number>();
      let industryTileCount = 0;
      for (const industry of world.industries) {
        expect(INDUSTRY_PLAN).toContain(industry.typeId);
        expect(industry.tiles.length).toBeGreaterThan(0);
        expect(industry.tiles.some((tile) => tile.x === industry.tile.x && tile.y === industry.tile.y)).toBe(true);
        const padHeight = getWorldHeight(world, industry.tiles[0]!.x, industry.tiles[0]!.y);
        expect(padHeight).not.toBeNull();
        expect(padHeight!).toBeGreaterThan(0);
        for (const tile of industry.tiles) {
          expect(tile.x).toBeGreaterThanOrEqual(0);
          expect(tile.y).toBeGreaterThanOrEqual(0);
          expect(tile.x).toBeLessThan(size);
          expect(tile.y).toBeLessThan(size);
          expect(getWorldHeight(world, tile.x, tile.y)).toBe(padHeight);
          const index = tile.y * size + tile.x;
          expect(industryTiles.has(index)).toBe(false);
          industryTiles.add(index);
          industryTileCount++;
        }
      }
      expect(industryTileCount).toBe(summary.industryTileCount);

      // Towns: buildings on in-bounds flat lowland height 1, centers in their building list,
      // no building on water, on an industry tile or shared between towns.
      expect(world.towns.length).toBeGreaterThan(0);
      expect(world.towns.length).toBeLessThanOrEqual(6);
      expect(summary.townCount).toBe(world.towns.length);
      expect(new Set(world.towns.map((town) => town.name)).size).toBe(world.towns.length);
      expect(new Set(world.towns.map((town) => town.id)).size).toBe(world.towns.length);
      const townTiles = new Set<number>();
      let townBuildingCount = 0;
      for (const town of world.towns) {
        expect(town.buildings.length).toBeGreaterThan(0);
        const centerOnBuilding = town.buildings.some(
          (building) => building.tile.x === town.tile.x && building.tile.y === town.tile.y,
        );
        expect(centerOnBuilding).toBe(true);
        expect(getWorldHeight(world, town.tile.x, town.tile.y)).toBe(1);
        for (const building of town.buildings) {
          const { x, y } = building.tile;
          expect(x).toBeGreaterThanOrEqual(0);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThan(size);
          expect(y).toBeLessThan(size);
          expect(getWorldHeight(world, x, y)).toBe(1);
          expect(isWorldWater(world, x, y)).toBe(false);
          const index = y * size + x;
          expect(industryTiles.has(index)).toBe(false);
          expect(townTiles.has(index)).toBe(false);
          townTiles.add(index);
          townBuildingCount++;
        }
      }
      expect(townBuildingCount).toBe(summary.townBuildingCount);

      // Summary nextId is above every industry and town id.
      const maxId = Math.max(
        ...world.industries.map((industry) => industry.id),
        ...world.towns.map((town) => town.id),
      );
      expect(world.nextId).toBeGreaterThan(maxId);
      expect(summary.nextId).toBe(world.nextId);

      // Out-of-bounds and water helpers.
      expect(getWorldHeight(world, 0, 0)).toBe(world.heights[0] ?? null);
      expect(getWorldHeight(world, -1, 0)).toBeNull();
      expect(getWorldHeight(world, size, 0)).toBeNull();
      expect(getWorldHeight(world, 0, size)).toBeNull();
      const waterIndex = world.heights.findIndex((height) => height === 0);
      expect(waterIndex).toBeGreaterThanOrEqual(0);
      const waterX = waterIndex % size;
      const waterY = (waterIndex - waterX) / size;
      expect(isWorldWater(world, waterX, waterY)).toBe(true);
      expect(isWorldWater(world, -1, -1)).toBe(false);

      const check = checkWorld(world);
      expect(check.ok).toBe(true);
      expect(check.errors).toEqual([]);
      expect(Object.isFrozen(check)).toBe(true);
      expect(Object.isFrozen(check.errors)).toBe(true);
    }
    const world256 = generate256World(2024);
    expect(world256.mapSize).toBe(256);
    expect(world256.heights).toHaveLength(256 * 256);
  });

  test('generation is deterministic for a seed at both sizes and different seeds differ', () => {
    for (const size of MAP_SIZES) {
      const a = generateWorld(size, 777);
      const b = generateWorld(size, 777);
      expect(a.mapSize).toBe(size);
      expect(a.seed).toBe(777);
      expect(b.mapSize).toBe(size);
      expect(b.seed).toBe(777);
      expect(b.heights).toEqual(a.heights);
      expect(b.industries).toEqual(a.industries);
      expect(b.towns).toEqual(a.towns);
      expect(b.nextId).toBe(a.nextId);
      expect(checkWorld(b).ok).toBe(true);

      const other = generateWorld(size, 778);
      expect(other.mapSize).toBe(size);
      expect(other.seed).toBe(778);
      expect(other.heights).not.toEqual(a.heights);
      expect(checkWorld(other).ok).toBe(true);
    }
    expect(generateWorld(128, 5).heights).not.toEqual(cachedWorld(128, 2024).heights);
    expect(() => generateWorld(192, 1)).toThrow(RangeError);
    expect(() => generateWorld(64, 1)).toThrow('Unsupported map size');
    expect(() => generateWorld(Number.NaN, 1)).toThrow(RangeError);
  });

  test('256x256 generation reports budget status and produces a valid world', () => {
    const report = generateWorldReport(256, 999);
    expect(report.world.mapSize).toBe(256);
    expect(report.summary.tileCount).toBe(65536);
    expect(report.summary.waterTiles).toBeGreaterThan(0);
    expect(report.summary.landTiles).toBeGreaterThan(0);
    expect(report.summary.industryCount).toBe(INDUSTRY_PLAN.length);
    expect(report.summary.townCount).toBeGreaterThan(0);
    expect(report.summary.townBuildingCount).toBeGreaterThan(0);
    expect(Number.isFinite(report.elapsedMs)).toBe(true);
    expect(report.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(report.withinBudget).toBe(report.elapsedMs <= WORLD_GENERATION_BUDGET_MS);
    expect(checkWorld(report.world).ok).toBe(true);
  });

  test('checkWorld rejects bad heights, missing water, broken industry pads and bad town placement', () => {
    const base = cachedWorld(128, 2024);
    expect(checkWorld(base).ok).toBe(true);

    // Bad height value and wrong array length.
    const badHeight = { ...base, heights: base.heights.slice() };
    badHeight.heights[0] = SETTINGS.maxLandHeight + 1;
    const badHeightCheck = checkWorld(badHeight);
    expect(badHeightCheck.ok).toBe(false);
    expect(badHeightCheck.errors.some((error) => error.includes('Height at index 0'))).toBe(true);
    const shortCheck = checkWorld({ ...base, heights: base.heights.slice(0, 100) });
    expect(shortCheck.ok).toBe(false);
    expect(shortCheck.errors.some((error) => error.includes('Heights must have'))).toBe(true);

    // No water at all.
    const dry = { ...base, heights: new Array<number>(base.heights.length).fill(1) };
    const dryCheck = checkWorld(dry);
    expect(dryCheck.ok).toBe(false);
    expect(dryCheck.errors).toContain('The world must contain water.');

    // Find a water tile for placement errors.
    const size = base.mapSize;
    const waterIndex = base.heights.findIndex((height) => height === 0);
    const waterTile = { x: waterIndex % size, y: Math.floor(waterIndex / size) };

    // Industry on water and out of bounds; industry with mixed pad heights.
    const badIndustryWater = {
      ...base,
      industries: base.industries.map((industry, index) =>
        index === 0
          ? { ...industry, tiles: [{ ...waterTile }, ...industry.tiles.slice(1)] }
          : industry,
      ),
    };
    const badIndustryWaterCheck = checkWorld(badIndustryWater);
    expect(badIndustryWaterCheck.ok).toBe(false);
    expect(badIndustryWaterCheck.errors.some((error) => error.includes('Industry 0 sits on water'))).toBe(true);

    const badIndustryBounds = {
      ...base,
      industries: base.industries.map((industry, index) =>
        index === 0
          ? { ...industry, tiles: [{ x: size, y: 0 }, ...industry.tiles.slice(1)] }
          : industry,
      ),
    };
    const badIndustryBoundsCheck = checkWorld(badIndustryBounds);
    expect(badIndustryBoundsCheck.ok).toBe(false);
    expect(badIndustryBoundsCheck.errors.some((error) => error.includes('outside the 128x128 map'))).toBe(true);

    // Move an industry footprint tile to a different height than its pad.
    const firstIndustry = base.industries[0]!;
    const padHeight = base.heights[firstIndustry.tiles[0]!.y * size + firstIndustry.tiles[0]!.x]!;
    const otherHeightTileIndex = base.heights.findIndex(
      (height, index) =>
        height > 0 &&
        height !== padHeight &&
        !base.industries.some((ind) => ind.tiles.some((t) => t.y * size + t.x === index)),
    );
    expect(otherHeightTileIndex).toBeGreaterThanOrEqual(0);
    const otherTile = {
      x: otherHeightTileIndex % size,
      y: Math.floor(otherHeightTileIndex / size),
    };
    const badPad = {
      ...base,
      industries: base.industries.map((industry, index) =>
        index === 0
          ? { ...industry, tiles: [{ ...otherTile }, ...industry.tiles.slice(1)] }
          : industry,
      ),
    };
    expect(checkWorld(badPad).errors.some((error) => error.includes('flat pad height'))).toBe(true);

    // Town building on water, out of bounds, on an industry tile, duplicate tile, missing center.
    const badTownWater = {
      ...base,
      towns: base.towns.map((town, index) =>
        index === 0
          ? {
              ...town,
              buildings: town.buildings.map((building, bi) =>
                bi === 1 ? { ...building, tile: { ...waterTile } } : building,
              ),
            }
          : town,
      ),
    };
    const badTownWaterCheck = checkWorld(badTownWater);
    expect(badTownWaterCheck.ok).toBe(false);
    expect(badTownWaterCheck.errors.some((error) => error.includes('flat lowland height 1'))).toBe(true);

    const badTownBounds = {
      ...base,
      towns: base.towns.map((town, index) =>
        index === 0
          ? {
              ...town,
              buildings: town.buildings.map((building, bi) =>
                bi === 1 ? { ...building, tile: { x: -1, y: 0 } } : building,
              ),
            }
          : town,
      ),
    };
    expect(checkWorld(badTownBounds).errors.some((error) => error.includes('outside the 128x128 map'))).toBe(true);

    const badTownIndustry = {
      ...base,
      towns: base.towns.map((town, index) =>
        index === 0
          ? {
              ...town,
              buildings: town.buildings.map((building, bi) =>
                bi === 1 ? { ...building, tile: { ...firstIndustry.tiles[0]! } } : building,
              ),
            }
          : town,
      ),
    };
    const badTownIndustryCheck = checkWorld(badTownIndustry);
    expect(badTownIndustryCheck.ok).toBe(false);
    expect(badTownIndustryCheck.errors.some((error) => error.includes('on an industry footprint'))).toBe(true);

    const badTownDuplicate = {
      ...base,
      towns: base.towns.map((town, index) => {
        if (base.towns.length < 2) return town;
        if (index !== 1) return town;
        const otherTile = base.towns[0]!.buildings[0]!.tile;
        return {
          ...town,
          buildings: town.buildings.map((building, bi) =>
            bi === 1 ? { ...building, tile: { ...otherTile } } : building,
          ),
        };
      }),
    };
    if (base.towns.length >= 2) {
      expect(checkWorld(badTownDuplicate).errors.some((error) => error.includes('shares a building tile'))).toBe(true);
    }

    const badCenter = {
      ...base,
      towns: base.towns.map((town, index) => {
        if (index !== 0) return town;
        const moved = base.towns[1]?.buildings[0]?.tile ?? { ...waterTile };
        return { ...town, tile: moved };
      }),
    };
    const badCenterCheck = checkWorld(badCenter);
    expect(badCenterCheck.ok).toBe(false);
    expect(
      badCenterCheck.errors.some(
        (error) => error.includes('center is not one of its buildings') || error.includes('shares a building tile'),
      ),
    ).toBe(true);

    // Bad shape inputs are reported, never thrown.
    expect(checkWorld(null as never).ok).toBe(false);
    expect(checkWorld({ ...base, mapSize: 192 }).ok).toBe(false);
    expect(checkWorld({ ...base, heights: [] }).ok).toBe(false);
  });
});
