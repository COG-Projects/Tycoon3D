import { VEHICLE_STAT_RULES } from '../../data/vehicles/stats';
import type { TileCoord } from '../types';

// Slope and buildable grade rules shared by roads, vehicles, structures, terraforming and
// the renderer (WLD-006). Plain TypeScript, no Three.js.
//
// Heights are whole terrain levels: 0 is water, 1..maxLandHeight is land. The slope of a tile
// is the largest height difference to an in-bounds 4-neighbor. A ramp is one height step
// between neighboring tiles; anything above the road grade limit is too steep to build on.
// Grade points use the same heightStepsPerGrade as the vehicle hill power rules.

export const SLOPE_RULES = Object.freeze({
  // Height levels of rise that count as one grade point. Shared with vehicle hill rules.
  heightStepsPerGrade: VEHICLE_STAT_RULES.heightStepsPerGrade,
  // Highest grade a road tile or road edge may have. One height level per tile: a ramp.
  maxRoadGrade: 1,
  // Highest grade a building tile may have. Structures need flat ground.
  maxStructureGrade: 0,
  // Water height. Height 0 is water and never buildable.
  waterHeight: 0,
});

export type BuildKind = 'road' | 'structure';

export interface TileSlope {
  readonly x: number;
  readonly y: number;
  readonly height: number;
  // Largest height difference to an in-bounds 4-neighbor, in height levels. 0 on flat ground.
  readonly slope: number;
  // Grade points for this slope: floor(slope / heightStepsPerGrade).
  readonly grade: number;
  // True when a road may be placed on this tile.
  readonly roadBuildable: boolean;
  // True when a structure may be placed on this tile.
  readonly structureBuildable: boolean;
}

export interface SlopeGrid {
  readonly size: number;
  // Length size * size. Largest height difference to an in-bounds neighbor per tile.
  readonly slope: readonly number[];
  // Length size * size. Grade points per tile.
  readonly grade: readonly number[];
}

export interface GradeCheck {
  readonly ok: boolean;
  readonly error?: string;
  readonly kind: BuildKind;
  readonly height: number;
  readonly slope: number;
  readonly grade: number;
  readonly limit: number;
}

export interface RoadEdgeGrade {
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly fromHeight: number;
  readonly toHeight: number;
  // Signed height change from -> to in height levels.
  readonly heightDelta: number;
  // Absolute height change in height levels.
  readonly slope: number;
  readonly grade: number;
  readonly limit: number;
  readonly ok: boolean;
  readonly error?: string;
}

// 4-neighbor offsets. Keep in step with the core terrain and road rules.
const OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isValidSize(size: number): boolean {
  return Number.isInteger(size) && size >= 1;
}

function isWholeCoord(value: number): boolean {
  return Number.isInteger(value);
}

function heightAt(heights: readonly number[], size: number, x: number, y: number): number | null {
  if (!isValidSize(size) || !isWholeCoord(x) || !isWholeCoord(y)) return null;
  if (x < 0 || y < 0 || x >= size || y >= size) return null;
  const height = heights[y * size + x];
  return typeof height === 'number' && Number.isFinite(height) ? height : null;
}

// Grade points for a slope or height difference. Bad input and negative values give 0.
export function slopeToGrade(slope: number): number {
  if (!Number.isFinite(slope) || slope <= 0) return 0;
  const steps = SLOPE_RULES.heightStepsPerGrade;
  return Math.floor(slope / Math.max(1, steps));
}

// Height of one tile, or null when the coordinates are outside the map or the data is bad.
export function getTileHeight(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): number | null {
  return heightAt(heights, size, x, y);
}

// Largest height difference to an in-bounds 4-neighbor, or null outside the map.
// Water tiles are flat (slope 0). A land tile next to water measures that shoreline drop.
export function getTileSlope(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): number | null {
  const height = heightAt(heights, size, x, y);
  if (height === null) return null;
  if (height <= SLOPE_RULES.waterHeight) return 0;
  let slope = 0;
  for (const [dx, dy] of OFFSETS) {
    const neighbor = heightAt(heights, size, x + dx, y + dy);
    if (neighbor === null) continue;
    const diff = Math.abs(height - neighbor);
    if (diff > slope) slope = diff;
  }
  return slope;
}

// Grade points of one tile, or null outside the map.
export function getTileGrade(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): number | null {
  const slope = getTileSlope(heights, size, x, y);
  return slope === null ? null : slopeToGrade(slope);
}

// Narrow slope view for one tile: height, slope, grade and buildable flags.
export function readTileSlope(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): TileSlope | null {
  const height = heightAt(heights, size, x, y);
  if (height === null) return null;
  const slope = getTileSlope(heights, size, x, y);
  if (slope === null) return null;
  const grade = slopeToGrade(slope);
  const land = height > SLOPE_RULES.waterHeight;
  return Object.freeze({
    x,
    y,
    height,
    slope,
    grade,
    roadBuildable: land && grade <= SLOPE_RULES.maxRoadGrade,
    structureBuildable: land && grade <= SLOPE_RULES.maxStructureGrade,
  });
}

// Per-tile slope and grade grid for the road graph and renderer. Throws on bad map data.
export function computeSlopeGrid(heights: readonly number[], size: number): SlopeGrid {
  if (!isValidSize(size)) throw new Error('Map size must be a positive integer.');
  if (heights.length !== size * size) {
    throw new Error('Heights must have mapSize * mapSize entries.');
  }
  const count = size * size;
  const slope = new Array<number>(count).fill(0);
  const grade = new Array<number>(count).fill(0);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const height = heights[i];
      if (typeof height !== 'number' || !Number.isFinite(height)) continue;
      if (height <= SLOPE_RULES.waterHeight) continue;
      let maxDiff = 0;
      for (const [dx, dy] of OFFSETS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const neighbor = heights[ny * size + nx];
        if (typeof neighbor !== 'number' || !Number.isFinite(neighbor)) continue;
        const diff = Math.abs(height - neighbor);
        if (diff > maxDiff) maxDiff = diff;
      }
      slope[i] = maxDiff;
      grade[i] = slopeToGrade(maxDiff);
    }
  }
  return Object.freeze({
    size,
    slope: Object.freeze(slope),
    grade: Object.freeze(grade),
  });
}

function gradeCheck(
  kind: BuildKind,
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): GradeCheck {
  const limit = kind === 'road' ? SLOPE_RULES.maxRoadGrade : SLOPE_RULES.maxStructureGrade;
  const height = heightAt(heights, size, x, y);
  if (height === null) {
    return {
      ok: false,
      error: 'Outside the map.',
      kind,
      height: 0,
      slope: 0,
      grade: 0,
      limit,
    };
  }
  const slope = getTileSlope(heights, size, x, y) ?? 0;
  const grade = slopeToGrade(slope);
  if (height <= SLOPE_RULES.waterHeight) {
    return {
      ok: false,
      error: kind === 'road' ? 'Cannot build a road on water.' : 'Cannot build a structure on water.',
      kind,
      height,
      slope,
      grade,
      limit,
    };
  }
  if (grade > limit) {
    return {
      ok: false,
      error: kind === 'road' ? 'Grade too steep for a road.' : 'Grade too steep for a structure.',
      kind,
      height,
      slope,
      grade,
      limit,
    };
  }
  return { ok: true, kind, height, slope, grade, limit };
}

// Build rule for one tile as kind ('road' or 'structure'). Rejects water and tiles above
// the grade limit for that kind.
export function checkBuild(
  kind: BuildKind,
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): GradeCheck {
  if (kind !== 'road' && kind !== 'structure') {
    throw new Error(`Unknown build kind: ${String(kind)}.`);
  }
  return gradeCheck(kind, heights, size, x, y);
}

export function checkRoadBuild(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): GradeCheck {
  return gradeCheck('road', heights, size, x, y);
}

export function checkStructureBuild(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): GradeCheck {
  return gradeCheck('structure', heights, size, x, y);
}

export function isTileBuildable(
  kind: BuildKind,
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): boolean {
  return checkBuild(kind, heights, size, x, y).ok;
}

// Grade of one 4-neighbor road edge for the road graph. Returns null for bad data, out of
// bounds tiles or non-neighbor tiles. ok is false for water endpoints and grades above the
// road limit.
export function getRoadEdgeGrade(
  heights: readonly number[],
  size: number,
  from: TileCoord,
  to: TileCoord,
): RoadEdgeGrade | null {
  if (!from || !to) return null;
  if (!Number.isInteger(from.x) || !Number.isInteger(from.y)) return null;
  if (!Number.isInteger(to.x) || !Number.isInteger(to.y)) return null;
  const fromHeight = heightAt(heights, size, from.x, from.y);
  const toHeight = heightAt(heights, size, to.x, to.y);
  if (fromHeight === null || toHeight === null) return null;
  if (Math.abs(from.x - to.x) + Math.abs(from.y - to.y) !== 1) return null;
  const heightDelta = toHeight - fromHeight;
  const slope = Math.abs(heightDelta);
  const grade = slopeToGrade(slope);
  const limit = SLOPE_RULES.maxRoadGrade;
  const edge = { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } };
  if (fromHeight <= SLOPE_RULES.waterHeight || toHeight <= SLOPE_RULES.waterHeight) {
    return Object.freeze({
      ...edge,
      fromHeight,
      toHeight,
      heightDelta,
      slope,
      grade,
      limit,
      ok: false,
      error: 'Cannot build a road on water.',
    });
  }
  if (grade > limit) {
    return Object.freeze({
      ...edge,
      fromHeight,
      toHeight,
      heightDelta,
      slope,
      grade,
      limit,
      ok: false,
      error: 'Grade too steep for a road.',
    });
  }
  return Object.freeze({
    ...edge,
    fromHeight,
    toHeight,
    heightDelta,
    slope,
    grade,
    limit,
    ok: true,
  });
}
