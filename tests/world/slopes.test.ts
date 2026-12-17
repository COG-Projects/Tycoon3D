import { describe, expect, test } from 'bun:test';
import { Simulation } from '../../src/sim/simulation';
import {
  SLOPE_RULES,
  checkBuild,
  checkRoadBuild,
  checkStructureBuild,
  computeSlopeGrid,
  getRoadEdgeGrade,
  getTileGrade,
  getTileHeight,
  getTileSlope,
  isTileBuildable,
  readTileSlope,
  slopeToGrade,
} from '../../src/sim/world/slopes';

const SIZE = 4;

function flatMap(fill = 1): number[] {
  return new Array<number>(SIZE * SIZE).fill(fill);
}

function setTile(heights: number[], x: number, y: number, height: number): void {
  heights[y * SIZE + x] = height;
}

// Flat lowland at 1, a one-step ramp at (1, 1), a steep cliff at (2, 2) and water at (3, 3).
function mixedMap(): number[] {
  const heights = flatMap();
  setTile(heights, 1, 1, 2);
  setTile(heights, 2, 1, 2);
  setTile(heights, 2, 2, 4);
  setTile(heights, 3, 3, 0);
  return heights;
}

describe('WLD-006 slopes and buildable grade rules', () => {
  test('flat tiles expose height, slope 0 and grade 0 and allow roads and structures', () => {
    const heights = flatMap(2);
    expect(getTileHeight(heights, SIZE, 0, 0)).toBe(2);
    expect(getTileSlope(heights, SIZE, 0, 0)).toBe(0);
    expect(getTileGrade(heights, SIZE, 0, 0)).toBe(0);

    const tile = readTileSlope(heights, SIZE, 2, 2);
    expect(tile).toEqual({
      x: 2,
      y: 2,
      height: 2,
      slope: 0,
      grade: 0,
      roadBuildable: true,
      structureBuildable: true,
    });
    expect(Object.isFrozen(tile)).toBe(true);

    expect(checkRoadBuild(heights, SIZE, 0, 0)).toEqual({
      ok: true,
      kind: 'road',
      height: 2,
      slope: 0,
      grade: 0,
      limit: SLOPE_RULES.maxRoadGrade,
    });
    expect(checkStructureBuild(heights, SIZE, 0, 0).ok).toBe(true);
    expect(checkBuild('road', heights, SIZE, 0, 0).ok).toBe(true);
    expect(isTileBuildable('structure', heights, SIZE, 0, 0)).toBe(true);

    const grid = computeSlopeGrid(heights, SIZE);
    expect(grid.size).toBe(SIZE);
    expect(grid.slope).toHaveLength(SIZE * SIZE);
    expect(grid.grade).toHaveLength(SIZE * SIZE);
    expect(grid.slope.every((value) => value === 0)).toBe(true);
    expect(grid.grade.every((value) => value === 0)).toBe(true);
    expect(Object.isFrozen(grid)).toBe(true);
    expect(Object.isFrozen(grid.slope)).toBe(true);
  });

  test('ramps: one height step is grade 1, roads allow it and structures reject it', () => {
    const heights = mixedMap();
    // (1, 1) is height 2 next to height 1 tiles: a one-step ramp.
    const rampTile = readTileSlope(heights, SIZE, 1, 1);
    expect(rampTile).not.toBeNull();
    expect(rampTile?.height).toBe(2);
    expect(SLOPE_RULES.heightStepsPerGrade).toBeGreaterThanOrEqual(1);
    expect(rampTile?.slope).toBe(1);
    expect(rampTile?.grade).toBe(slopeToGrade(1));
    expect(rampTile?.grade).toBeLessThanOrEqual(SLOPE_RULES.maxRoadGrade);
    expect(rampTile?.roadBuildable).toBe(true);
    expect(rampTile?.structureBuildable).toBe(false);

    const road = checkRoadBuild(heights, SIZE, 1, 1);
    expect(road.ok).toBe(true);
    expect(road.error).toBeUndefined();
    expect(road.grade).toBe(1);
    expect(road.limit).toBe(SLOPE_RULES.maxRoadGrade);

    const structure = checkStructureBuild(heights, SIZE, 1, 1);
    expect(structure.ok).toBe(false);
    expect(structure.error).toBe('Grade too steep for a structure.');
    expect(structure.grade).toBe(1);
    expect(structure.limit).toBe(SLOPE_RULES.maxStructureGrade);
    expect(isTileBuildable('structure', heights, SIZE, 1, 1)).toBe(false);

    // Flat tile away from the ramp stays buildable for structures.
    expect(checkStructureBuild(heights, SIZE, 0, 0).ok).toBe(true);

    // Edge data for the road graph: both directions of the ramp are grade 1 and allowed.
    const uphill = getRoadEdgeGrade(heights, SIZE, { x: 0, y: 1 }, { x: 1, y: 1 });
    expect(uphill).toEqual({
      from: { x: 0, y: 1 },
      to: { x: 1, y: 1 },
      fromHeight: 1,
      toHeight: 2,
      heightDelta: 1,
      slope: 1,
      grade: 1,
      limit: SLOPE_RULES.maxRoadGrade,
      ok: true,
    });
    expect(Object.isFrozen(uphill)).toBe(true);
    const downhill = getRoadEdgeGrade(heights, SIZE, { x: 1, y: 1 }, { x: 0, y: 1 });
    expect(downhill).toMatchObject({
      heightDelta: -1,
      slope: 1,
      grade: 1,
      ok: true,
    });

    const grid = computeSlopeGrid(heights, SIZE);
    const rampIndex = 1 * SIZE + 1;
    expect(grid.slope[rampIndex]).toBe(1);
    expect(grid.grade[rampIndex]).toBe(1);
  });

  test('too-steep tiles and edges are rejected for roads and structures', () => {
    const heights = mixedMap();
    // (2, 2) is height 4 next to height 1 and height 2 tiles: slope 3, above the road limit.
    const steep = readTileSlope(heights, SIZE, 2, 2);
    expect(steep?.height).toBe(4);
    expect(steep?.slope).toBe(3);
    expect(steep?.grade).toBeGreaterThan(SLOPE_RULES.maxRoadGrade);
    expect(steep?.roadBuildable).toBe(false);
    expect(steep?.structureBuildable).toBe(false);

    const road = checkRoadBuild(heights, SIZE, 2, 2);
    expect(road.ok).toBe(false);
    expect(road.error).toBe('Grade too steep for a road.');
    expect(road.grade).toBe(steep?.grade ?? -1);
    expect(road.limit).toBe(SLOPE_RULES.maxRoadGrade);
    expect(checkStructureBuild(heights, SIZE, 2, 2).error).toBe(
      'Grade too steep for a structure.',
    );
    expect(isTileBuildable('road', heights, SIZE, 2, 2)).toBe(false);
    expect(() => checkBuild('bridge' as never, heights, SIZE, 0, 0)).toThrow('Unknown build kind');

    // A cliff edge from height 2 at (2, 1) to height 4 at (2, 2) is a grade 2 edge.
    const cliff = getRoadEdgeGrade(heights, SIZE, { x: 2, y: 1 }, { x: 2, y: 2 });
    expect(cliff).toMatchObject({
      fromHeight: 2,
      toHeight: 4,
      heightDelta: 2,
      slope: 2,
      grade: 2,
      limit: SLOPE_RULES.maxRoadGrade,
      ok: false,
      error: 'Grade too steep for a road.',
    });
    expect(cliff?.grade).toBeGreaterThan(cliff?.limit ?? -1);
    expect(checkRoadBuild(heights, SIZE, 2, 1).ok).toBe(false);

    const grid = computeSlopeGrid(heights, SIZE);
    const steepIndex = 2 * SIZE + 2;
    expect(grid.slope[steepIndex]).toBe(3);
    expect(grid.grade[steepIndex]).toBe(steep?.grade ?? -1);
  });

  test('water, out-of-bounds and non-neighbor tiles are rejected', () => {
    const heights = mixedMap();
    const water = readTileSlope(heights, SIZE, 3, 3);
    expect(water).toEqual({
      x: 3,
      y: 3,
      height: 0,
      slope: 0,
      grade: 0,
      roadBuildable: false,
      structureBuildable: false,
    });
    expect(getTileHeight(heights, SIZE, 3, 3)).toBe(0);
    expect(checkRoadBuild(heights, SIZE, 3, 3).error).toBe('Cannot build a road on water.');
    expect(checkStructureBuild(heights, SIZE, 3, 3).error).toBe(
      'Cannot build a structure on water.',
    );
    expect(isTileBuildable('road', heights, SIZE, 3, 3)).toBe(false);

    const waterEdge = getRoadEdgeGrade(heights, SIZE, { x: 2, y: 3 }, { x: 3, y: 3 });
    expect(waterEdge).toMatchObject({
      fromHeight: 1,
      toHeight: 0,
      heightDelta: -1,
      slope: 1,
      grade: 1,
      ok: false,
      error: 'Cannot build a road on water.',
    });

    // Out-of-bounds and bad coordinate inputs return null or a clear failed check.
    expect(getTileHeight(heights, SIZE, -1, 0)).toBeNull();
    expect(getTileHeight(heights, SIZE, SIZE, 0)).toBeNull();
    expect(getTileSlope(heights, SIZE, 0, SIZE)).toBeNull();
    expect(getTileGrade(heights, SIZE, 0, 0.5)).toBeNull();
    expect(readTileSlope(heights, SIZE, -1, -1)).toBeNull();
    const outside = checkRoadBuild(heights, SIZE, -1, 0);
    expect(outside.ok).toBe(false);
    expect(outside.error).toBe('Outside the map.');
    expect(checkStructureBuild(heights, SIZE, 0, SIZE).error).toBe('Outside the map.');

    // Road edges connect 4-neighbors only.
    expect(getRoadEdgeGrade(heights, SIZE, { x: 0, y: 0 }, { x: 2, y: 0 })).toBeNull();
    expect(getRoadEdgeGrade(heights, SIZE, { x: 0, y: 0 }, { x: 1, y: 1 })).toBeNull();
    expect(getRoadEdgeGrade(heights, SIZE, { x: -1, y: 0 }, { x: 0, y: 0 })).toBeNull();
    expect(getRoadEdgeGrade(heights, SIZE, { x: 0, y: 0 }, { x: 0, y: -1 })).toBeNull();

    // Bad heights data is rejected cleanly.
    const bad = flatMap();
    bad[0] = Number.NaN;
    expect(getTileHeight(bad, SIZE, 0, 0)).toBeNull();
    expect(getRoadEdgeGrade(bad, SIZE, { x: 0, y: 0 }, { x: 1, y: 0 })).toBeNull();
    expect(readTileSlope(bad, SIZE, 0, 0)).toBeNull();
  });

  test('slope grid matches tile queries on generated terrain and validates its inputs', () => {
    const sim = Simulation.newGame(1);
    const heights = sim.state.heights;
    const size = sim.size;
    const grid = computeSlopeGrid(heights, size);
    expect(grid.size).toBe(size);
    expect(grid.slope).toHaveLength(size * size);
    expect(grid.grade).toHaveLength(size * size);

    let flat = 0;
    let ramps = 0;
    let tooSteep = 0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const tile = readTileSlope(heights, size, x, y);
        expect(tile).not.toBeNull();
        if (!tile) return;
        expect(tile.slope).toBe(grid.slope[i]);
        expect(tile.grade).toBe(grid.grade[i]);
        expect(tile.height).toBe(heights[i]);
        if (tile.height > 0) {
          expect(checkRoadBuild(heights, size, x, y).ok).toBe(tile.roadBuildable);
          expect(checkStructureBuild(heights, size, x, y).ok).toBe(tile.structureBuildable);
        }
        if (tile.height > 0 && tile.slope === 0) flat++;
        if (tile.grade === SLOPE_RULES.maxRoadGrade && tile.slope > 0) ramps++;
        if (tile.grade > SLOPE_RULES.maxRoadGrade) tooSteep++;
      }
    }
    expect(flat).toBeGreaterThan(0);
    expect(ramps).toBeGreaterThan(0);
    expect(tooSteep).toBeGreaterThan(0);

    // A real adjacent land pair gives a road edge grade that agrees with the tile slopes.
    const rampEdge = getRoadEdgeGrade(
      heights,
      size,
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    );
    expect(rampEdge).not.toBeNull();
    expect(rampEdge?.slope).toBe(Math.abs(heights[0] - heights[1]));
    expect(rampEdge?.grade).toBe(slopeToGrade(rampEdge?.slope ?? 0));

    // slopeToGrade handles zero, fractional, negative and bad input.
    expect(slopeToGrade(0)).toBe(0);
    expect(slopeToGrade(-2)).toBe(0);
    expect(slopeToGrade(Number.NaN)).toBe(0);
    const steps = SLOPE_RULES.heightStepsPerGrade;
    expect(slopeToGrade(steps)).toBe(1);
    expect(slopeToGrade(steps * 3)).toBe(3);

    expect(() => computeSlopeGrid(heights, 0)).toThrow('Map size');
    expect(() => computeSlopeGrid(heights, 1.5)).toThrow('Map size');
    expect(() => computeSlopeGrid([1, 2, 3], SIZE)).toThrow('mapSize * mapSize');
  });
});
