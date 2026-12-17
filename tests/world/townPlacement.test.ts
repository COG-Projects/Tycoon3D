import { describe, expect, test } from 'bun:test';
import { TOWN_PLAN, getTownType } from '../../src/data/towns';
import { generateWorld } from '../../src/sim/world/generate';
import {
  TOWN_PLACEMENT_RULES,
  checkTownPlacement,
  getTownFoundationHeight,
  isReservedForIndustry,
  isTownBuildableTile,
  isTownWaterTile,
  placeTowns,
} from '../../src/sim/world/townPlacement';
import { getTileHeight, getTileSlope, readTileSlope } from '../../src/sim/world/slopes';
import type { TownState } from '../../src/sim/types';

function cloneTowns(towns: readonly TownState[]): TownState[] {
  return towns.map((town) => ({
    ...town,
    tile: { ...town.tile },
    buildings: town.buildings.map((building) => ({
      ...building,
      tile: { ...building.tile },
    })),
  }));
}

function waterTiles(heights: readonly number[]): number {
  return heights.reduce((total, height) => total + (height === 0 ? 1 : 0), 0);
}

function shorelineTiles(heights: readonly number[], size: number): number {
  let count = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const height = heights[y * size + x]!;
      if (height <= 0) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        if (heights[ny * size + nx] === 0) {
          count++;
          break;
        }
      }
    }
  }
  return count;
}

describe('WLD-009 town placement on slopes and water', () => {
  test('places connected towns on buildable land for 128x128 and 256x256 maps with rivers', () => {
    expect(Object.isFrozen(TOWN_PLACEMENT_RULES)).toBe(true);
    expect(TOWN_PLACEMENT_RULES.industryMargin).toBe(2);
    expect(TOWN_PLACEMENT_RULES.maxStructureGrade).toBe(0);
    expect(TOWN_PLACEMENT_RULES.waterHeight).toBe(0);

    for (const size of [128, 256] as const) {
      const world = generateWorld(size, 2024);
      const reserved = world.industries.flatMap((industry) => industry.tiles);
      expect(waterTiles(world.heights)).toBeGreaterThan(0);
      expect(shorelineTiles(world.heights, size)).toBeGreaterThan(0);

      const first = placeTowns(world.heights, size, 2024, reserved, world.firstTownId);
      const second = placeTowns(world.heights, size, 2024, reserved, world.firstTownId);
      expect(second).toEqual(first);
      expect(first.length).toBeGreaterThanOrEqual(4);
      expect(first.length).toBeLessThanOrEqual(TOWN_PLAN.length);

      const reservedSet = new Set(reserved.map((tile) => tile.y * size + tile.x));
      const buildingTiles = new Set<number>();
      const centers: Array<{ x: number; y: number; radius: number }> = [];
      let nextId = world.firstTownId;

      for (let index = 0; index < first.length; index++) {
        const town = first[index]!;
        const type = getTownType(town.kind);
        expect(town.kind).toBe(TOWN_PLAN[index]);
        expect(town.id).toBe(nextId++);
        expect(type.id).toBe(town.kind);
        expect(town.name.length).toBeGreaterThan(0);
        expect(town.buildings.length).toBeGreaterThanOrEqual(
          Math.max(TOWN_PLACEMENT_RULES.minBuildings, Math.floor(type.buildings * TOWN_PLACEMENT_RULES.minBuildingFraction)),
        );
        expect(town.buildings.length).toBeLessThanOrEqual(type.buildings);

        // Center is buildable, not water/slope, away from industry tiles and part of the buildings.
        const centerHeight = getTownFoundationHeight(world.heights, size, town.tile.x, town.tile.y);
        expect(centerHeight).not.toBeNull();
        expect(Number.isInteger(centerHeight)).toBe(true);
        expect(centerHeight!).toBeGreaterThan(0);
        expect(isTownWaterTile(world.heights, size, town.tile.x, town.tile.y)).toBe(false);
        expect(isTownBuildableTile(world.heights, size, town.tile.x, town.tile.y)).toBe(true);
        expect(readTileSlope(world.heights, size, town.tile.x, town.tile.y)?.structureBuildable).toBe(true);
        expect(getTileSlope(world.heights, size, town.tile.x, town.tile.y)).toBe(0);
        expect(isReservedForIndustry(reserved, town.tile.x, town.tile.y)).toBe(false);
        expect(
          town.buildings.some(
            (building) => building.tile.x === town.tile.x && building.tile.y === town.tile.y,
          ),
        ).toBe(true);

        // No floating or submerged buildings: every tile is safe flat land, connected to the center.
        const townTileSet = new Set<number>();
        for (const building of town.buildings) {
          const { x, y } = building.tile;
          expect(x).toBeGreaterThanOrEqual(0);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThan(size);
          expect(y).toBeLessThan(size);
          const height = getTileHeight(world.heights, size, x, y);
          expect(height).not.toBeNull();
          expect(Number.isInteger(height)).toBe(true);
          expect(height!).toBeGreaterThan(0);
          expect(isTownWaterTile(world.heights, size, x, y)).toBe(false);
          expect(isTownBuildableTile(world.heights, size, x, y)).toBe(true);
          expect(readTileSlope(world.heights, size, x, y)?.structureBuildable).toBe(true);
          expect(getTileSlope(world.heights, size, x, y)).toBe(0);
          expect(getTownFoundationHeight(world.heights, size, x, y)).toBe(height);
          // Flat foundation: every in-bounds 4-neighbor has the same height.
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
            expect(world.heights[ny * size + nx]).toBe(height);
          }
          // Industry clearance and no cross-town tile sharing.
          expect(isReservedForIndustry(reserved, x, y)).toBe(false);
          for (const r of reserved) {
            expect(Math.max(Math.abs(r.x - x), Math.abs(r.y - y))).toBeGreaterThan(TOWN_PLACEMENT_RULES.industryMargin);
          }
          const tileIndex = y * size + x;
          expect(reservedSet.has(tileIndex)).toBe(false);
          expect(buildingTiles.has(tileIndex)).toBe(false);
          expect(townTileSet.has(tileIndex)).toBe(false);
          buildingTiles.add(tileIndex);
          townTileSet.add(tileIndex);
          expect(Math.hypot(x - town.tile.x, y - town.tile.y)).toBeLessThanOrEqual(type.radius + 0.4);
        }

        // Footprint is one 4-connected cluster around the center.
        const start = town.tile.y * size + town.tile.x;
        const visited = new Set<number>([start]);
        const queue = [start];
        for (let head = 0; head < queue.length; head++) {
          const current = queue[head]!;
          const cx = current % size;
          const cy = (current - cx) / size;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
            const ni = ny * size + nx;
            if (townTileSet.has(ni) && !visited.has(ni)) {
              visited.add(ni);
              queue.push(ni);
            }
          }
        }
        expect(visited.size).toBe(townTileSet.size);

        // Town centers keep the gap beyond their combined radii.
        for (const other of centers) {
          expect(Math.hypot(other.x - town.tile.x, other.y - town.tile.y)).toBeGreaterThanOrEqual(
            other.radius + type.radius + TOWN_PLACEMENT_RULES.townGap,
          );
        }
        centers.push({ x: town.tile.x, y: town.tile.y, radius: type.radius });
      }

      const check = checkTownPlacement(world.heights, size, first, reserved);
      expect(check.ok).toBe(true);
      expect(check.errors).toEqual([]);
      expect(Object.isFrozen(check)).toBe(true);
      expect(Object.isFrozen(check.errors)).toBe(true);
    }
  });

  test('avoids synthetic rivers, slopes, shorelines and industry reserves while staying deterministic', () => {
    const size = 64;
    const heights = new Array<number>(size * size).fill(1);
    // Vertical river with shoreline banks on both sides.
    for (let y = 0; y < size; y++) heights[y * size + 32] = 0;
    // Flat-topped hill plateau with steep sloped edges (height 3 vs surrounding 1).
    for (let y = 6; y <= 12; y++) {
      for (let x = 8; x <= 16; x++) heights[y * size + x] = 3;
    }
    // Small pond in the lower-left.
    for (let y = 46; y <= 49; y++) {
      for (let x = 6; x <= 10; x++) heights[y * size + x] = 0;
    }
    const reserved = [
      { x: 14, y: 44 },
      { x: 48, y: 18 },
      { x: 44, y: 52 },
    ];

    // Sanity: the synthetic map has river, shoreline, steep slope and safe flat tiles.
    expect(isTownWaterTile(heights, size, 32, 10)).toBe(true);
    expect(isTownBuildableTile(heights, size, 31, 10)).toBe(false); // shoreline bank
    expect(isTownBuildableTile(heights, size, 33, 10)).toBe(false); // shoreline bank
    expect(isTownBuildableTile(heights, size, 7, 9)).toBe(false); // hill edge slope
    expect(isTownBuildableTile(heights, size, 12, 9)).toBe(true); // flat plateau top
    expect(isTownBuildableTile(heights, size, 12, 20)).toBe(true); // plain away from river
    expect(getTileSlope(heights, size, 31, 10)).toBe(1);
    expect(isTownWaterTile(heights, size, 6, 46)).toBe(true);
    expect(isReservedForIndustry(reserved, 16, 44)).toBe(true);
    expect(isReservedForIndustry(reserved, 17, 44)).toBe(false);

    const first = placeTowns(heights, size, 4242, reserved, 10);
    const second = placeTowns(heights, size, 4242, reserved, 10);
    expect(second).toEqual(first);
    expect(first.length).toBeGreaterThanOrEqual(4);
    expect(first[0]!.id).toBe(10);

    const expectedErrorFree = checkTownPlacement(heights, size, first, reserved);
    expect(expectedErrorFree.ok).toBe(true);
    expect(expectedErrorFree.errors).toEqual([]);

    // None of the buildings or centers sit on water, banks, slopes or industry reserves.
    for (const town of first) {
      expect(isTownBuildableTile(heights, size, town.tile.x, town.tile.y)).toBe(true);
      expect(isReservedForIndustry(reserved, town.tile.x, town.tile.y)).toBe(false);
      for (const building of town.buildings) {
        const { x, y } = building.tile;
        expect(isTownBuildableTile(heights, size, x, y)).toBe(true);
        expect(isTownWaterTile(heights, size, x, y)).toBe(false);
        expect(getTileSlope(heights, size, x, y)).toBe(0);
        expect(getTownFoundationHeight(heights, size, x, y)).toBe(heights[y * size + x]);
        expect(x).not.toBe(31);
        expect(x).not.toBe(33);
        expect(isReservedForIndustry(reserved, x, y)).toBe(false);
      }
    }

    // Different seeds can change the layout, and bad inputs fail loudly or report errors.
    const otherSeed = placeTowns(heights, size, 9999, reserved, 10);
    expect(otherSeed.length).toBeGreaterThanOrEqual(4);
    expect(checkTownPlacement(heights, size, otherSeed, reserved).ok).toBe(true);
    expect(() => placeTowns(heights, 0, 1)).toThrow(RangeError);
    expect(() => placeTowns([1, 2, 3], size, 1)).toThrow('Heights must have mapSize * mapSize entries.');
    expect(() => placeTowns(heights, size, 1, [], 0)).toThrow(RangeError);
    expect(() => placeTowns(heights, size, 1, null as never)).toThrow(TypeError);
  });

  test('checkTownPlacement reports water, slope/shoreline, spacing, connectivity and malformed town errors', () => {
    const size = 48;
    const heights = new Array<number>(size * size).fill(1);
    const towns = placeTowns(heights, size, 321, [{ x: 24, y: 24 }], 5);
    expect(towns.length).toBeGreaterThan(0);
    expect(checkTownPlacement(heights, size, towns, [{ x: 24, y: 24 }]).ok).toBe(true);

    const baseTown = towns[0]!;
    const baseBuildings = baseTown.buildings;
    expect(baseBuildings.length).toBeGreaterThan(2);
    const center = baseTown.tile;
    const nonCenterBuilding = baseBuildings.find(
      (building) => building.tile.x !== center.x || building.tile.y !== center.y,
    )!;
    expect(nonCenterBuilding).toBeDefined();
    const bTile = nonCenterBuilding.tile;

    // Submerged building: replace its tile with a water tile.
    const waterTown = cloneTowns(towns);
    const waterIndex = 40 * size + 40;
    heights[waterIndex] = 0;
    waterTown[0]!.buildings = waterTown[0]!.buildings.map((building, i) =>
      i === 1 ? { ...building, tile: { x: 40, y: 40 } } : building,
    );
    const waterCheck = checkTownPlacement(heights, size, waterTown, [{ x: 24, y: 24 }]);
    expect(waterCheck.ok).toBe(false);
    expect(waterCheck.errors.some((error) => error.includes('submerged on water'))).toBe(true);
    heights[waterIndex] = 1;
    expect(checkTownPlacement(heights, size, towns, [{ x: 24, y: 24 }]).ok).toBe(true);

    // Submerged center: set the center tile to water.
    const centerWaterHeights = heights.slice();
    centerWaterHeights[center.y * size + center.x] = 0;
    const centerWaterCheck = checkTownPlacement(centerWaterHeights, size, towns, [{ x: 24, y: 24 }]);
    expect(centerWaterCheck.ok).toBe(false);
    expect(centerWaterCheck.errors.some((error) => error.includes('center is submerged on water'))).toBe(true);

    // Slope/shoreline building: raise one neighbor so the building tile has slope 1.
    const slopeHeights = heights.slice();
    const neighborX = bTile.x + 1 < size ? bTile.x + 1 : bTile.x - 1;
    slopeHeights[bTile.y * size + neighborX] = 2;
    const slopeCheck = checkTownPlacement(slopeHeights, size, towns, [{ x: 24, y: 24 }]);
    expect(slopeCheck.ok).toBe(false);
    expect(slopeCheck.errors.some((error) => error.includes('slope or shoreline'))).toBe(true);
    expect(isTownBuildableTile(slopeHeights, size, bTile.x, bTile.y)).toBe(false);

    // Center not buildable: put a hill next to the center.
    const centerSlopeHeights = heights.slice();
    const centerNeighborX = center.x + 1 < size ? center.x + 1 : center.x - 1;
    centerSlopeHeights[center.y * size + centerNeighborX] = 2;
    expect(
      checkTownPlacement(centerSlopeHeights, size, towns, [{ x: 24, y: 24 }]).errors.some((error) =>
        error.includes('center is not on buildable land'),
      ),
    ).toBe(true);

    // Industry clearance: reserve a tile two tiles away from an existing building.
    const nearX = bTile.x + 2 < size ? bTile.x + 2 : bTile.x - 2;
    const nearReserved = [{ x: nearX, y: bTile.y }];
    expect(isReservedForIndustry(nearReserved, bTile.x, bTile.y)).toBe(true);
    const industryCheck = checkTownPlacement(heights, size, towns, nearReserved);
    expect(industryCheck.ok).toBe(false);
    expect(industryCheck.errors.some((error) => error.includes('too close to an industry'))).toBe(true);
    // A reserve far from every building and center (on the same all-flat map) is legal.
    let farReserved: Array<{ x: number; y: number }> | null = null;
    for (let y = 0; y < size && !farReserved; y++) {
      for (let x = 0; x < size; x++) {
        const clearOfAll = towns.every(
          (town) =>
            Math.max(Math.abs(town.tile.x - x), Math.abs(town.tile.y - y)) >
              TOWN_PLACEMENT_RULES.industryMargin &&
            town.buildings.every(
              (building) =>
                Math.max(Math.abs(building.tile.x - x), Math.abs(building.tile.y - y)) >
                TOWN_PLACEMENT_RULES.industryMargin,
            ),
        );
        if (clearOfAll) {
          farReserved = [{ x, y }];
          break;
        }
      }
    }
    expect(farReserved).not.toBeNull();
    if (farReserved) {
      expect(isReservedForIndustry(farReserved, bTile.x, bTile.y)).toBe(false);
      expect(checkTownPlacement(heights, size, towns, farReserved).ok).toBe(true);
    }

    // Duplicate ids and names.
    const duplicateMeta = cloneTowns(towns);
    if (duplicateMeta.length >= 2) {
      duplicateMeta[1]!.id = duplicateMeta[0]!.id;
      duplicateMeta[1]!.name = duplicateMeta[0]!.name;
      const metaCheck = checkTownPlacement(heights, size, duplicateMeta, [{ x: 24, y: 24 }]);
      expect(metaCheck.errors.some((error) => error.includes('duplicate id'))).toBe(true);
      expect(metaCheck.errors.some((error) => error.includes('duplicate name'))).toBe(true);
    }

    // Duplicate building tile within one town and across towns.
    const duplicateBuilding = cloneTowns(towns);
    duplicateBuilding[0]!.buildings[2]!.tile = { ...duplicateBuilding[0]!.buildings[1]!.tile };
    expect(
      checkTownPlacement(heights, size, duplicateBuilding, [{ x: 24, y: 24 }]).errors.some((error) =>
        error.includes('duplicate building tile'),
      ),
    ).toBe(true);
    if (towns.length >= 2) {
      const sharedTile = { ...towns[0]!.buildings[0]!.tile };
      const sharedTown = cloneTowns(towns);
      // Replace a non-center building of town 1, keeping its own center intact.
      const target = sharedTown[1]!.buildings.findIndex(
        (building) =>
          building.tile.x !== sharedTown[1]!.tile.x || building.tile.y !== sharedTown[1]!.tile.y,
      );
      sharedTown[1]!.buildings[target < 0 ? 0 : target]!.tile = sharedTile;
      expect(
        checkTownPlacement(heights, size, sharedTown, [{ x: 24, y: 24 }]).errors.some((error) =>
          error.includes('shares building tile'),
        ),
      ).toBe(true);
    }

    // Floating/disconnected building far from the center and outside town radius.
    const floating = cloneTowns(towns);
    const farCorner = { x: size - 1, y: size - 1 };
    const floatingTarget = floating[0]!.buildings.findIndex(
      (building) =>
        building.tile.x !== center.x &&
        building.tile.y !== center.y &&
        !(building.tile.x === farCorner.x && building.tile.y === farCorner.y),
    );
    expect(floatingTarget).toBeGreaterThanOrEqual(0);
    const originalFloatingTile = floating[0]!.buildings[floatingTarget]!.tile;
    floating[0]!.buildings[floatingTarget]!.tile = { ...farCorner };
    const floatingCheck = checkTownPlacement(heights, size, floating, [{ x: 24, y: 24 }]);
    expect(floatingCheck.ok).toBe(false);
    expect(floatingCheck.errors.some((error) => error.includes('outside its town radius'))).toBe(true);
    expect(floatingCheck.errors.some((error) => error.includes('not connected to its center'))).toBe(true);
    floating[0]!.buildings[floatingTarget]!.tile = originalFloatingTile;

    // Center removed from buildings list.
    const missingCenter = cloneTowns(towns);
    missingCenter[0]!.tile = {
      x: missingCenter[0]!.buildings[0]!.tile.x + 5,
      y: missingCenter[0]!.buildings[0]!.tile.y,
    };
    // Use an in-bounds shifted coordinate.
    missingCenter[0]!.tile = { x: 0, y: 0 };
    if (center.x === 0 && center.y === 0) missingCenter[0]!.tile = { x: 1, y: 1 };
    const missingCenterCheck = checkTownPlacement(heights, size, missingCenter, [{ x: 24, y: 24 }]);
    expect(missingCenterCheck.ok).toBe(false);
    expect(missingCenterCheck.errors.some((error) => error.includes('center is not one of its buildings'))).toBe(true);

    // Two centers too close together.
    if (towns.length >= 2) {
      const close = cloneTowns(towns);
      close[1]!.tile = { ...close[0]!.tile };
      const closeCheck = checkTownPlacement(heights, size, close, [{ x: 24, y: 24 }]);
      expect(closeCheck.errors.some((error) => error.includes('centers are too close'))).toBe(true);
    }

    // Malformed input is reported, never thrown.
    expect(checkTownPlacement(heights, 0, towns).ok).toBe(false);
    expect(checkTownPlacement([1, 2], size, towns).ok).toBe(false);
    expect(checkTownPlacement(heights, size, null as never).ok).toBe(false);
    expect(checkTownPlacement(heights, size, towns, null as never).ok).toBe(false);
    const malformed = checkTownPlacement(heights, size, [null as never, { kind: 'nope' } as never], []);
    expect(malformed.ok).toBe(false);
    expect(malformed.errors.length).toBeGreaterThan(0);
  });
});
