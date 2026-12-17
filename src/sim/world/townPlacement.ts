import { TOWN_NAMES, TOWN_PLAN, getTownType } from '../../data/towns';
import type { TileCoord, TownBuilding, TownState } from '../types';
import {
  SLOPE_RULES,
  getTileHeight,
  getTileSlope,
  readTileSlope,
} from './slopes';

// WLD-009 hardened town placement for slopes, rivers and shorelines.
//
// WLD-001 town generation only checked that building tiles had height 1. On maps with
// rivers, lakes and hills, a height-1 tile can still touch water or a hill (a shoreline or
// slope tile). WLD-006 structure rules require flat ground: a building may only sit where
// the tile is land, whole-number height and slope 0 (grade <= maxStructureGrade). This
// module provides:
//   - isTownBuildableTile: a safe foundation tile for town centers and buildings
//   - placeTowns: deterministic placement over buildable land only, keeping the planned
//     town kinds, town spacing, connected footprints and a clearance around industries
//   - checkTownPlacement: validation of centers, buildings, spacing and industry margins.
//
// Placement is standalone (like the slope rules) so map generators and previews can call it
// without changing the legacy generator module.

export const TOWN_PLACEMENT_RULES = Object.freeze({
  // Industry tiles block town centers and buildings within this Chebyshev distance.
  industryMargin: 2,
  // Centers keep this distance from the map edge when possible.
  centerMargin: 6,
  // Minimum extra gap between two town centers beyond their combined radii.
  townGap: 6,
  // Random candidate centers tried per planned town.
  placementAttempts: 500,
  // Footprint tiles within radius + 0.4 tiles of the center.
  radiusSlack: 0.4,
  // A town accepts a footprint down to this share of its planned buildings.
  minBuildingFraction: 0.7,
  minBuildings: 5,
  // Chance to leave a frontier tile open as a small lane.
  laneSkipChance: 0.16,
  // Structures need flat ground (slope 0 / grade 0) and never sit on water.
  waterHeight: SLOPE_RULES.waterHeight,
  maxStructureGrade: SLOPE_RULES.maxStructureGrade,
});

export interface TownPlacementCheck {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

function isValidSize(size: number): boolean {
  return Number.isInteger(size) && size >= 1;
}

function hasValidHeights(heights: unknown, size: number): heights is number[] {
  return Array.isArray(heights) && isValidSize(size) && heights.length === size * size;
}

function isWholeCoord(x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y);
}

function inBounds(size: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < size && y < size;
}

function heightIndex(size: number, x: number, y: number): number {
  return y * size + x;
}

// True when the tile is in bounds and is water (height <= waterHeight).
export function isTownWaterTile(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): boolean {
  if (!hasValidHeights(heights, size) || !isWholeCoord(x, y) || !inBounds(size, x, y)) {
    return false;
  }
  const height = getTileHeight(heights, size, x, y);
  return height !== null && height <= SLOPE_RULES.waterHeight;
}

// True when a town center or building may sit on this tile: whole-number land height,
// no water, flat ground (slope 0) and within the WLD-006 structure grade limit. Shoreline
// tiles next to water and slope tiles next to a different height are rejected.
export function isTownBuildableTile(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): boolean {
  if (!hasValidHeights(heights, size) || !isWholeCoord(x, y) || !inBounds(size, x, y)) {
    return false;
  }
  const height = getTileHeight(heights, size, x, y);
  if (height === null || !Number.isInteger(height) || height <= SLOPE_RULES.waterHeight) {
    return false;
  }
  const tile = readTileSlope(heights, size, x, y);
  return tile !== null && tile.structureBuildable;
}

// Base height of a building on this tile, or null when the tile cannot hold a building.
// A non-null value means the building sits flush on flat land (never floating or submerged).
export function getTownFoundationHeight(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): number | null {
  if (!isTownBuildableTile(heights, size, x, y)) return null;
  return getTileHeight(heights, size, x, y);
}

// True when a tile is within margin tiles (Chebyshev) of any reserved industry tile.
export function isReservedForIndustry(
  reserved: readonly TileCoord[],
  x: number,
  y: number,
  margin: number = TOWN_PLACEMENT_RULES.industryMargin,
): boolean {
  if (!Array.isArray(reserved)) return false;
  const reach = Math.max(0, Math.trunc(margin));
  for (const tile of reserved) {
    if (!tile || !Number.isFinite(tile.x) || !Number.isFinite(tile.y)) continue;
    if (Math.abs(tile.x - x) <= reach && Math.abs(tile.y - y) <= reach) return true;
  }
  return false;
}

function buildReservedMask(
  reserved: readonly TileCoord[],
  size: number,
  margin: number,
): Uint8Array {
  const mask = new Uint8Array(size * size);
  if (!Array.isArray(reserved)) return mask;
  for (const tile of reserved) {
    if (!tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) continue;
    for (let oy = -margin; oy <= margin; oy++) {
      for (let ox = -margin; ox <= margin; ox++) {
        const x = tile.x + ox;
        const y = tile.y + oy;
        if (inBounds(size, x, y)) mask[heightIndex(size, x, y)] = 1;
      }
    }
  }
  return mask;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

// Deterministic town placement on safe buildable tiles. Same seed, heights, reserved tiles
// and startId give the same towns. Centers sit on buildable land, buildings grow as one
// connected 4-neighbor footprint over buildable land only, and both centers and buildings
// keep the industry clearance margin.
export function placeTowns(
  heights: readonly number[],
  size: number,
  seed: number,
  reserved: readonly TileCoord[] = [],
  startId: number = 1,
): TownState[] {
  if (!isValidSize(size)) throw new RangeError('Map size must be a positive integer.');
  if (!hasValidHeights(heights, size)) {
    throw new Error('Heights must have mapSize * mapSize entries.');
  }
  if (!Array.isArray(reserved)) throw new TypeError('Reserved tiles must be an array.');
  if (!Number.isInteger(startId) || startId < 1) {
    throw new RangeError('startId must be a positive integer.');
  }
  const numericSeed = Number.isFinite(seed) ? Math.trunc(seed) : 1;
  const rng = mulberry32((numericSeed ^ 0x7f4a7c15) >>> 0);
  const count = size * size;
  const rules = TOWN_PLACEMENT_RULES;

  // Precompute safe building land once: no water, no slopes and no shoreline tiles.
  const buildable = new Uint8Array(count);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = heightIndex(size, x, y);
      if (isTownBuildableTile(heights, size, x, y)) buildable[i] = 1;
    }
  }
  const reservedMask = buildReservedMask(reserved, size, rules.industryMargin);
  const used = new Uint8Array(count);

  const isFree = (x: number, y: number): boolean => {
    if (!inBounds(size, x, y)) return false;
    const i = heightIndex(size, x, y);
    return buildable[i] === 1 && used[i] === 0 && reservedMask[i] === 0;
  };

  const names = TOWN_NAMES.slice();
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = names[i];
    names[i] = names[j];
    names[j] = tmp;
  }

  const towns: TownState[] = [];
  const centers: Array<{ x: number; y: number; radius: number }> = [];
  let nameIndex = 0;
  let nextId = startId;
  const margin = Math.min(rules.centerMargin, Math.max(0, Math.floor((size - 1) / 2)));
  const marginSpan = Math.max(1, size - margin * 2);

  for (const kind of TOWN_PLAN) {
    const type = getTownType(kind);
    let bestTiles: TileCoord[] | null = null;
    let bestCenter: TileCoord | null = null;

    for (let attempt = 0; attempt < rules.placementAttempts; attempt++) {
      const cx = margin + Math.floor(rng() * marginSpan);
      const cy = margin + Math.floor(rng() * marginSpan);
      if (!isFree(cx, cy)) continue;
      if (
        centers.some(
          (center) =>
            Math.hypot(center.x - cx, center.y - cy) <
            center.radius + type.radius + rules.townGap,
        )
      ) {
        continue;
      }

      // Enough free, flat, safe land inside the town radius.
      let freeTiles = 0;
      for (let oy = -type.radius; oy <= type.radius; oy++) {
        for (let ox = -type.radius; ox <= type.radius; ox++) {
          if (Math.hypot(ox, oy) > type.radius + rules.radiusSlack) continue;
          if (isFree(cx + ox, cy + oy)) freeTiles++;
        }
      }
      if (freeTiles < type.buildings + 5) continue;

      const tiles: TileCoord[] = [{ x: cx, y: cy }];
      const inTown = new Uint8Array(count);
      inTown[heightIndex(size, cx, cy)] = 1;
      const frontier: TileCoord[] = [];
      const addFrontier = (x: number, y: number): void => {
        if (!inBounds(size, x, y)) return;
        const i = heightIndex(size, x, y);
        if (inTown[i] === 1 || used[i] === 1) return;
        if (buildable[i] === 0 || reservedMask[i] === 1) return;
        if (Math.hypot(x - cx, y - cy) > type.radius + rules.radiusSlack) return;
        frontier.push({ x, y });
      };
      for (const [dx, dy] of DIRS) addFrontier(cx + dx, cy + dy);

      while (tiles.length < type.buildings && frontier.length > 0) {
        const pick = Math.floor(rng() * frontier.length);
        const tile = frontier[pick]!;
        frontier[pick] = frontier[frontier.length - 1]!;
        frontier.pop();
        const ti = heightIndex(size, tile.x, tile.y);
        if (inTown[ti] === 1 || used[ti] === 1) continue;
        if (buildable[ti] === 0 || reservedMask[ti] === 1) continue;
        // Some tiles stay open as small lanes.
        if (tiles.length > 2 && rng() < rules.laneSkipChance) continue;
        tiles.push(tile);
        inTown[ti] = 1;
        for (const [dx, dy] of DIRS) addFrontier(tile.x + dx, tile.y + dy);
      }

      if (tiles.length >= Math.max(rules.minBuildings, Math.floor(type.buildings * rules.minBuildingFraction))) {
        bestTiles = tiles;
        bestCenter = { x: cx, y: cy };
        break;
      }
    }
    if (!bestTiles || !bestCenter) continue;

    for (const tile of bestTiles) used[heightIndex(size, tile.x, tile.y)] = 1;
    const buildings: TownBuilding[] = bestTiles.map((tile) => ({
      tile,
      variant: Math.floor(rng() * 12),
      floors: type.floorsMin + Math.floor(rng() * (type.floorsMax - type.floorsMin + 1)),
      rotation: Math.floor(rng() * 4),
    }));
    towns.push({
      id: nextId++,
      name: names[nameIndex % names.length]!,
      kind,
      tile: bestCenter,
      buildings,
    });
    nameIndex++;
    centers.push({ x: bestCenter.x, y: bestCenter.y, radius: type.radius });
  }

  return towns;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readTile(value: unknown): TileCoord | null {
  if (!isRecord(value)) return null;
  const x = value.x;
  const y = value.y;
  if (typeof x !== 'number' || typeof y !== 'number' || !isWholeCoord(x, y)) return null;
  return { x, y };
}

// Validate town placement for slopes, water, shoreline foundations, connectivity, center
// buildability and spacing, and industry clearance. Reports every problem found.
export function checkTownPlacement(
  heights: readonly number[],
  size: number,
  towns: readonly TownState[],
  reserved: readonly TileCoord[] = [],
): TownPlacementCheck {
  const errors: string[] = [];
  if (!isValidSize(size)) {
    return Object.freeze({ ok: false, errors: Object.freeze(['Map size must be a positive integer.']) });
  }
  if (!hasValidHeights(heights, size)) {
    return Object.freeze({
      ok: false,
      errors: Object.freeze(['Heights must have mapSize * mapSize entries.']),
    });
  }
  if (!Array.isArray(towns)) {
    return Object.freeze({ ok: false, errors: Object.freeze(['Towns must be an array.']) });
  }
  if (!Array.isArray(reserved)) {
    return Object.freeze({ ok: false, errors: Object.freeze(['Reserved tiles must be an array.']) });
  }

  const rules = TOWN_PLACEMENT_RULES;
  const townIds = new Set<number>();
  const townNames = new Set<string>();
  const buildingOwners = new Map<number, number>();
  const spacingCenters: Array<{ index: number; x: number; y: number; radius: number }> = [];

  for (let index = 0; index < towns.length; index++) {
    const raw: unknown = towns[index];
    if (!isRecord(raw)) {
      errors.push(`Town ${index} is not an object.`);
      continue;
    }
    const townId = raw.id;
    if (typeof townId !== 'number' || !Number.isInteger(townId) || townId < 1) {
      errors.push(`Town ${index} needs a positive integer id.`);
    } else if (townIds.has(townId)) {
      errors.push(`Town ${index} has duplicate id ${townId}.`);
    } else {
      townIds.add(townId);
    }
    const townName = raw.name;
    if (typeof townName !== 'string' || townName.length === 0) {
      errors.push(`Town ${index} needs a name.`);
    } else if (townNames.has(townName)) {
      errors.push(`Town ${index} has duplicate name "${townName}".`);
    } else {
      townNames.add(townName);
    }

    let radius: number | null = null;
    let kindValid = false;
    try {
      const type = getTownType(typeof raw.kind === 'string' ? raw.kind : '');
      radius = type.radius;
      kindValid = true;
    } catch {
      errors.push(`Town ${index} has an unknown kind.`);
    }

    const center = readTile(raw.tile);
    if (!center || !inBounds(size, center.x, center.y)) {
      errors.push(`Town ${index} center is outside the map.`);
    } else {
      if (isTownWaterTile(heights, size, center.x, center.y)) {
        errors.push(`Town ${index} center is submerged on water.`);
      } else if (!isTownBuildableTile(heights, size, center.x, center.y)) {
        errors.push(`Town ${index} center is not on buildable land (slope or shoreline).`);
      }
      if (isReservedForIndustry(reserved, center.x, center.y, rules.industryMargin)) {
        errors.push(`Town ${index} center is too close to an industry.`);
      }
      if (kindValid && radius !== null) {
        spacingCenters.push({ index, x: center.x, y: center.y, radius });
      }
    }

    if (!Array.isArray(raw.buildings) || raw.buildings.length === 0) {
      errors.push(`Town ${index} needs at least one building.`);
      continue;
    }

    const buildingTiles = new Set<number>();
    let centerIsBuilding = false;
    for (let bi = 0; bi < raw.buildings.length; bi++) {
      const building: unknown = raw.buildings[bi];
      const tile = isRecord(building) ? readTile(building.tile) : null;
      if (!tile || !inBounds(size, tile.x, tile.y)) {
        errors.push(`Town ${index} building ${bi} is outside the map.`);
        continue;
      }
      if (isTownWaterTile(heights, size, tile.x, tile.y)) {
        errors.push(`Town ${index} building ${bi} is submerged on water.`);
      } else if (!isTownBuildableTile(heights, size, tile.x, tile.y)) {
        const slope = getTileSlope(heights, size, tile.x, tile.y);
        errors.push(
          slope !== null && slope > 0
            ? `Town ${index} building ${bi} sits on a slope or shoreline.`
            : `Town ${index} building ${bi} is not on buildable land.`,
        );
      }
      if (isReservedForIndustry(reserved, tile.x, tile.y, rules.industryMargin)) {
        errors.push(`Town ${index} building ${bi} is too close to an industry.`);
      }
      const tileIndex = heightIndex(size, tile.x, tile.y);
      const owner = buildingOwners.get(tileIndex);
      if (owner !== undefined) {
        errors.push(
          owner === index
            ? `Town ${index} has duplicate building tile (${tile.x}, ${tile.y}).`
            : `Town ${index} shares building tile (${tile.x}, ${tile.y}) with town ${owner}.`,
        );
      } else {
        buildingOwners.set(tileIndex, index);
      }
      if (buildingTiles.has(tileIndex)) {
        // Duplicate in the same town was reported above; keep the set stable.
      } else {
        buildingTiles.add(tileIndex);
      }
      if (center && tile.x === center.x && tile.y === center.y) centerIsBuilding = true;
      if (center && kindValid && radius !== null) {
        if (Math.hypot(tile.x - center.x, tile.y - center.y) > radius + rules.radiusSlack) {
          errors.push(`Town ${index} building ${bi} is outside its town radius.`);
        }
      }
    }

    if (center && inBounds(size, center.x, center.y) && !centerIsBuilding) {
      errors.push(`Town ${index} center is not one of its buildings.`);
    }

    // Every building must connect to the center through 4-neighbor building tiles.
    if (center && inBounds(size, center.x, center.y) && buildingTiles.size > 0) {
      const startIndex = heightIndex(size, center.x, center.y);
      if (buildingTiles.has(startIndex)) {
        const visited = new Set<number>([startIndex]);
        const queue: number[] = [startIndex];
        for (let head = 0; head < queue.length; head++) {
          const current = queue[head]!;
          const cx = current % size;
          const cy = (current - cx) / size;
          for (const [dx, dy] of DIRS) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (!inBounds(size, nx, ny)) continue;
            const ni = heightIndex(size, nx, ny);
            if (!buildingTiles.has(ni) || visited.has(ni)) continue;
            visited.add(ni);
            queue.push(ni);
          }
        }
        if (visited.size < buildingTiles.size) {
          errors.push(`Town ${index} has a building that is not connected to its center.`);
        }
      }
    }
  }

  for (let a = 0; a < spacingCenters.length; a++) {
    for (let b = a + 1; b < spacingCenters.length; b++) {
      const first = spacingCenters[a]!;
      const second = spacingCenters[b]!;
      const needed = first.radius + second.radius + rules.townGap;
      if (Math.hypot(first.x - second.x, first.y - second.y) < needed) {
        errors.push(
          `Town ${first.index} and town ${second.index} centers are too close (need ${needed} tiles).`,
        );
      }
    }
  }

  return Object.freeze({ ok: errors.length === 0, errors: Object.freeze(errors) });
}
