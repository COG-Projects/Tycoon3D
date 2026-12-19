import { describe, expect, test } from 'bun:test';
import {
  TERRAIN_FEATURES_VERSION,
  TERRAIN_FEATURE_RULES,
  countHarvestableTreeTiles,
  generateTerrainFeatures,
  loadTerrainFeatures,
  saveTerrainFeatures,
  serializeTerrainFeatures,
  type FeatureWorld,
  type TerrainFeatures,
} from '../../src/sim/world/features';
import { generateMap } from '../../src/sim/world/generators';
import {
  TERRAIN_FEATURES_STYLE,
  buildTerrainFeaturesLayerData,
  createTerrainFeaturesLayer,
  disposeTerrainFeaturesLayer,
} from '../../src/render/layers/terrainFeatures';
import type { TileCoord } from '../../src/sim/types';

const SEED = 2024;
const GEN_IDS = ['lakes', 'valleys', 'islands'] as const;

function worldFromMap(id: (typeof GEN_IDS)[number], size: 128 | 256, seed = SEED): FeatureWorld {
  const map = generateMap(id, size, seed);
  return {
    mapSize: map.mapSize,
    seed: map.seed,
    heights: map.heights,
    industries: map.industries,
    towns: map.towns,
  };
}

function occupiedSet(world: FeatureWorld): Set<string> {
  const occupied = new Set<string>();
  for (const industry of world.industries ?? []) {
    for (const tile of industry.tiles) occupied.add(`${tile.x},${tile.y}`);
  }
  for (const town of world.towns ?? []) {
    occupied.add(`${town.tile.x},${town.tile.y}`);
    for (const building of town.buildings) occupied.add(`${building.tile.x},${building.tile.y}`);
  }
  return occupied;
}

function isFourConnected(tiles: readonly TileCoord[]): boolean {
  if (tiles.length === 0) return false;
  const keys = new Set(tiles.map((tile) => `${tile.x},${tile.y}`));
  const seen = new Set<string>();
  const queue = [tiles[0]!];
  seen.add(`${tiles[0]!.x},${tiles[0]!.y}`);
  while (queue.length > 0) {
    const cur = queue.pop()!;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const key = `${cur.x + dx},${cur.y + dy}`;
      if (!keys.has(key) || seen.has(key)) continue;
      seen.add(key);
      queue.push({ x: cur.x + dx, y: cur.y + dy });
    }
  }
  return seen.size === tiles.length;
}

// Water in the final terrain that is connected to original water or the map boundary.
function connectedWaterFromBase(
  original: readonly number[],
  features: TerrainFeatures,
): Set<string> {
  const size = features.mapSize;
  const seen = new Set<string>();
  const queue: TileCoord[] = [];
  const enqueue = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const key = `${x},${y}`;
    if (seen.has(key)) return;
    if (features.heights[y * size + x]! > 0) return;
    seen.add(key);
    queue.push({ x, y });
  };
  // Seed from original water and from water tiles on the map boundary, then flood the
  // final carved water network.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const baseOrEdge =
        original[y * size + x]! <= 0 ||
        x === 0 ||
        y === 0 ||
        x === size - 1 ||
        y === size - 1;
      if (baseOrEdge) enqueue(x, y);
    }
  }
  while (queue.length > 0) {
    const cur = queue.pop()!;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      enqueue(cur.x + dx, cur.y + dy);
    }
  }
  return seen;
}

describe('WLD-005 rivers and forests', () => {
  test('rivers carve connected water channels deterministically', () => {
    const world = worldFromMap('lakes', 128);
    const features = generateTerrainFeatures(world);
    const original = world.heights;
    expect(features.version).toBe(TERRAIN_FEATURES_VERSION);
    expect(features.seed).toBe(SEED);
    expect(features.mapSize).toBe(128);
    expect(features.heights).toHaveLength(128 * 128);
    expect(features.heights).not.toBe(original);
    expect(features.rivers.length).toBeGreaterThanOrEqual(1);
    expect(features.rivers.length).toBeLessThanOrEqual(TERRAIN_FEATURE_RULES.riverCount);
    const occupied = occupiedSet(world);
    const carvedFromLand = new Set<string>();
    for (let i = 0; i < original.length; i++) {
      if (original[i]! > 0 && features.heights[i] === 0) {
        carvedFromLand.add(`${i % 128},${Math.floor(i / 128)}`);
      }
      // Rivers only lower land to water; they never raise water into land.
      if (original[i]! <= 0) expect(features.heights[i]).toBe(0);
    }

    const reachableWater = connectedWaterFromBase(original, features);
    for (const [riverIndex, river] of features.rivers.entries()) {
      expect(river.id).toBe(riverIndex + 1);
      expect(river.name).toBe(`River ${river.id}`);
      expect(river.length).toBe(river.tiles.length);
      expect(river.tiles.length).toBeGreaterThanOrEqual(TERRAIN_FEATURE_RULES.minRiverLength);
      expect(river.source).toEqual(river.tiles[0]);
      expect(river.mouth).toEqual(river.tiles[river.tiles.length - 1]);
      expect(river.joinedExistingWater || river.reachedBoundary).toBe(true);
      expect(isFourConnected(river.tiles)).toBe(true);
      for (let i = 0; i < river.tiles.length; i++) {
        const tile = river.tiles[i]!;
        const index = tile.y * 128 + tile.x;
        expect(tile.x).toBeGreaterThanOrEqual(0);
        expect(tile.y).toBeGreaterThanOrEqual(0);
        expect(tile.x).toBeLessThan(128);
        expect(tile.y).toBeLessThan(128);
        expect(features.heights[index]).toBe(0);
        expect(occupied.has(`${tile.x},${tile.y}`)).toBe(false);
        expect(reachableWater.has(`${tile.x},${tile.y}`)).toBe(true);
        if (i > 0) {
          const prev = river.tiles[i - 1]!;
          expect(Math.abs(prev.x - tile.x) + Math.abs(prev.y - tile.y)).toBe(1);
        }
      }
      const sourceIndex = river.source.y * 128 + river.source.x;
      expect(original[sourceIndex]).toBeGreaterThan(0);
      expect(river.sourceHeight).toBe(original[sourceIndex]);
      expect(carvedFromLand.has(`${river.source.x},${river.source.y}`)).toBe(true);
    }
    // Every carved river tile belongs to a river path.
    const riverTileKeys = new Set(
      features.rivers.flatMap((river) => river.tiles.map((tile) => `${tile.x},${tile.y}`)),
    );
    for (const key of carvedFromLand) {
      expect(riverTileKeys.has(key)).toBe(true);
    }

    // Same seed and world are identical; a different seed changes features.
    const again = generateTerrainFeatures(world);
    expect(again).toEqual(features);
    expect(JSON.stringify(again)).toBe(JSON.stringify(features));
    const other = generateTerrainFeatures(worldFromMap('lakes', 128, SEED + 1));
    expect(other).not.toEqual(features);
    expect(
      JSON.stringify(other.heights) === JSON.stringify(features.heights) &&
        JSON.stringify(other.forests) === JSON.stringify(features.forests),
    ).toBe(false);
  });

  test('rivers work on all generators and sizes and stay away from occupied tiles', () => {
    for (const size of [128, 256] as const) {
      for (const id of GEN_IDS) {
        const world = worldFromMap(id, size);
        const features = generateTerrainFeatures(world);
        const occupied = occupiedSet(world);
        expect(features.rivers.length).toBeGreaterThanOrEqual(1);
        expect(features.rivers.length).toBeLessThanOrEqual(
          size >= TERRAIN_FEATURE_RULES.largeMapSize
            ? TERRAIN_FEATURE_RULES.riverCountLarge
            : TERRAIN_FEATURE_RULES.riverCount,
        );
        const reachable = connectedWaterFromBase(world.heights, features);
        for (const river of features.rivers) {
          expect(isFourConnected(river.tiles)).toBe(true);
          for (const tile of river.tiles) {
            expect(occupied.has(`${tile.x},${tile.y}`)).toBe(false);
            expect(features.heights[tile.y * size + tile.x]).toBe(0);
            expect(reachable.has(`${tile.x},${tile.y}`)).toBe(true);
          }
        }
        // Deterministic across repeated calls on the same world.
        expect(generateTerrainFeatures(world)).toEqual(features);
      }
    }
  }, 30_000);

  test('forests place connected harvestable tree tiles on free land', () => {
    const world = worldFromMap('valleys', 128);
    const features = generateTerrainFeatures(world);
    const occupied = occupiedSet(world);
    expect(features.forests.length).toBeGreaterThanOrEqual(2);
    expect(features.forests.length).toBeLessThanOrEqual(TERRAIN_FEATURE_RULES.maxForests);
    const riverTiles = new Set(
      features.rivers.flatMap((river) => river.tiles.map((tile) => `${tile.x},${tile.y}`)),
    );
    const allTreeTiles = new Set<string>();
    let totalTileCount = 0;
    let totalTreeCount = 0;
    let totalLogs = 0;
    for (const [forestIndex, forest] of features.forests.entries()) {
      expect(forest.id).toBe(forestIndex + 1);
      expect(forest.name).toBe(`Forest ${forest.id}`);
      expect(forest.harvestable).toBe(true);
      expect(forest.tileCount).toBe(forest.tiles.length);
      expect(forest.tileCount).toBeGreaterThanOrEqual(TERRAIN_FEATURE_RULES.minForestTiles);
      expect(forest.tileCount).toBeLessThanOrEqual(TERRAIN_FEATURE_RULES.maxForestTiles);
      expect(isFourConnected(forest.tiles)).toBe(true);
      expect(forest.tiles.some((tile) => tile.x === forest.center.x && tile.y === forest.center.y)).toBe(
        true,
      );
      const seenLogs = forest.tiles.reduce((sum, tile) => sum + tile.logs, 0);
      const seenTrees = forest.tiles.reduce((sum, tile) => sum + tile.trees, 0);
      expect(forest.totalLogs).toBe(seenLogs);
      expect(forest.treeCount).toBe(seenTrees);
      for (const tile of forest.tiles) {
        const key = `${tile.x},${tile.y}`;
        expect(allTreeTiles.has(key)).toBe(false);
        allTreeTiles.add(key);
        expect(tile.x).toBeGreaterThanOrEqual(0);
        expect(tile.y).toBeGreaterThanOrEqual(0);
        expect(tile.x).toBeLessThan(128);
        expect(tile.y).toBeLessThan(128);
        expect(tile.height).toBe(features.heights[tile.y * 128 + tile.x]);
        expect(tile.height).toBeGreaterThan(0);
        expect(tile.harvestable).toBe(true);
        expect(tile.forestId).toBe(forest.id);
        expect(tile.trees).toBeGreaterThanOrEqual(TERRAIN_FEATURE_RULES.treesPerTileMin);
        expect(tile.trees).toBeLessThanOrEqual(TERRAIN_FEATURE_RULES.treesPerTileMax);
        expect(tile.logs).toBe(tile.trees * TERRAIN_FEATURE_RULES.logsPerTree);
        expect(occupied.has(key)).toBe(false);
        expect(riverTiles.has(key)).toBe(false);
        expect(world.heights[tile.y * 128 + tile.x]).toBeGreaterThan(0);
      }
      totalTileCount += forest.tileCount;
      totalTreeCount += forest.treeCount;
      totalLogs += forest.totalLogs;
    }
    expect(countHarvestableTreeTiles(features)).toBe(totalTileCount);
    expect(totalTileCount).toBeGreaterThan(0);
    expect(totalTreeCount).toBeGreaterThanOrEqual(totalTileCount * TERRAIN_FEATURE_RULES.treesPerTileMin);
    expect(totalLogs).toBe(totalTreeCount * TERRAIN_FEATURE_RULES.logsPerTree);

    // Same seed gives the same forests; another seed gives different forest placement.
    const again = generateTerrainFeatures(world);
    expect(again.forests).toEqual(features.forests);
    const other = generateTerrainFeatures(worldFromMap('valleys', 128, SEED + 7));
    expect(other.forests).not.toEqual(features.forests);
  });

  test('forests work on all generators and sizes', () => {
    for (const size of [128, 256] as const) {
      for (const id of GEN_IDS) {
        const world = worldFromMap(id, size);
        const features = generateTerrainFeatures(world);
        expect(features.forests.length).toBeGreaterThanOrEqual(2);
        for (const forest of features.forests) {
          expect(isFourConnected(forest.tiles)).toBe(true);
          for (const tile of forest.tiles) {
            expect(features.heights[tile.y * size + tile.x]).toBe(tile.height);
            expect(tile.height).toBeGreaterThan(0);
            expect(tile.harvestable).toBe(true);
            expect(tile.trees).toBeGreaterThanOrEqual(TERRAIN_FEATURE_RULES.treesPerTileMin);
            expect(tile.logs).toBeGreaterThan(0);
          }
        }
      }
    }
  }, 30_000);

  test('flat map without water still cuts rivers to the map edge and plants forests', () => {
    const size = 48;
    const heights = new Array<number>(size * size).fill(1);
    const features = generateTerrainFeatures({ mapSize: size, seed: 5, heights });
    expect(features.rivers.length).toBeGreaterThanOrEqual(1);
    for (const river of features.rivers) {
      expect(isFourConnected(river.tiles)).toBe(true);
      expect(river.tiles.length).toBeGreaterThanOrEqual(TERRAIN_FEATURE_RULES.minRiverLength);
      const mouth = river.mouth;
      const atEdge =
        mouth.x === 0 || mouth.y === 0 || mouth.x === size - 1 || mouth.y === size - 1;
      expect(atEdge || river.joinedExistingWater).toBe(true);
      expect(features.heights[mouth.y * size + mouth.x]).toBe(0);
    }
    expect(features.forests.length).toBeGreaterThanOrEqual(1);
    expect(countHarvestableTreeTiles(features)).toBeGreaterThan(0);
  });

  test('rivers and forests survive save and load with validation', () => {
    const features = generateTerrainFeatures(worldFromMap('islands', 128));
    const saved = saveTerrainFeatures(features);
    expect(saved.version).toBe(TERRAIN_FEATURES_VERSION);
    expect(saved.rivers).toEqual(features.rivers);
    expect(saved.forests).toEqual(features.forests);
    expect(saved.heights).toEqual(features.heights);
    const serialized = serializeTerrainFeatures(features);
    expect(typeof serialized).toBe('string');
    const loaded = loadTerrainFeatures(serialized);
    expect(loaded).toEqual(features);
    expect(loaded.heights).toEqual(features.heights);
    expect(loaded.rivers).toEqual(features.rivers);
    expect(loaded.forests).toEqual(features.forests);
    expect(Object.isFrozen(loaded)).toBe(true);
    expect(Object.isFrozen(loaded.heights)).toBe(true);
    expect(Object.isFrozen(loaded.rivers)).toBe(true);
    expect(Object.isFrozen(loaded.rivers[0]!.tiles)).toBe(true);
    expect(Object.isFrozen(loaded.forests[0]!.tiles)).toBe(true);
    expect(loadTerrainFeatures(saved)).toEqual(features);
    expect(loadTerrainFeatures(serializeTerrainFeatures(loaded))).toEqual(features);

    // Saved data is plain JSON and loading does not regenerate or depend on live seed logic.
    const plain = JSON.parse(serialized) as Record<string, unknown>;
    expect(plain.version).toBe(1);
    expect(JSON.stringify(saveTerrainFeatures(loaded))).toBe(serialized);

    expect(() => loadTerrainFeatures('{not json')).toThrow('not valid JSON');
    expect(() => loadTerrainFeatures({ ...saved, version: 2 } as never)).toThrow('version');
    expect(() => loadTerrainFeatures({ ...saved, mapSize: 0 } as never)).toThrow('mapSize');
    expect(() => loadTerrainFeatures({ ...saved, heights: [1, 2] } as never)).toThrow('heights');
    const badRiver = JSON.parse(serialized) as {
      rivers: Array<{ tiles: Array<{ x: number; y: number }> }>;
    };
    badRiver.rivers[0]!.tiles[1] = { x: 1000, y: 1000 };
    expect(() => loadTerrainFeatures(badRiver as never)).toThrow();
    const badForest = JSON.parse(serialized) as {
      forests: Array<{ tiles: Array<{ x: number; y: number }> }>;
    };
    badForest.forests[0]!.tiles[0] = badForest.forests[0]!.tiles[1]!;
    expect(() => loadTerrainFeatures(badForest as never)).toThrow();
    const badVersion = saved as unknown as { version: number };
    expect(() => saveTerrainFeatures({ ...features, version: badVersion.version + 1 } as never)).toThrow(
      'Unsupported terrain feature version',
    );
  });

  test('render layer draws rivers and forests from features and disposes cleanly', () => {
    const features = generateTerrainFeatures(worldFromMap('lakes', 128));
    const data = buildTerrainFeaturesLayerData(features);
    expect(data.riverCount).toBe(features.rivers.length);
    expect(data.forestCount).toBe(features.forests.length);
    expect(data.riverTiles).toBe(features.rivers.reduce((sum, river) => sum + river.tiles.length, 0));
    expect(data.uniqueRiverTiles).toBeLessThanOrEqual(data.riverTiles);
    expect(data.uniqueRiverTiles).toBeGreaterThan(0);
    expect(data.forestTiles).toBe(countHarvestableTreeTiles(features));
    expect(data.harvestableTiles).toBe(data.forestTiles);
    expect(data.treeCount).toBe(features.forests.reduce((sum, forest) => sum + forest.treeCount, 0));
    expect(data.totalLogs).toBe(features.forests.reduce((sum, forest) => sum + forest.totalLogs, 0));
    expect(TERRAIN_FEATURES_STYLE.canopyColors.length).toBeGreaterThan(1);

    const group = createTerrainFeaturesLayer(features);
    expect(group.name).toBe('terrain-features');
    expect(group.children.map((child) => child.name)).toContain('terrain-features-rivers');
    expect(group.children.map((child) => child.name)).toContain('terrain-features-forests');
    expect(group.userData).toEqual({ ...data });
    for (const child of group.children) {
      const mesh = child as { geometry?: { getAttribute: (name: string) => { count: number } } };
      expect(mesh.geometry?.getAttribute('position').count).toBeGreaterThan(0);
    }
    expect(() => disposeTerrainFeaturesLayer(group)).not.toThrow();
    expect(group.children.length).toBe(0);

    const empty = createTerrainFeaturesLayer({
      version: 1,
      seed: 1,
      mapSize: 4,
      heights: new Array<number>(16).fill(1),
      rivers: [],
      forests: [],
    });
    expect(empty.children.length).toBe(0);
    expect(() => disposeTerrainFeaturesLayer(empty)).not.toThrow();
  });
});
