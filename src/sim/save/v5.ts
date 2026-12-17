import { generateTowns } from '../townGen';
import type { TileCoord } from '../types';
import { isFiniteNumber, isInt, isRecord, type SaveRecord } from './schema';

// v5 -> v6: add towns generated deterministically from the seed.
// Keeps the single truck, map, roads, industries, depots and stops.

function industryTiles(industries: unknown[]): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (const raw of industries) {
    if (!isRecord(raw)) continue;
    if (Array.isArray(raw.tiles)) {
      for (const tile of raw.tiles) {
        if (isRecord(tile) && isInt(tile.x) && isInt(tile.y)) tiles.push({ x: tile.x, y: tile.y });
      }
    } else if (isRecord(raw.tile) && isInt(raw.tile.x) && isInt(raw.tile.y)) {
      tiles.push({ x: raw.tile.x, y: raw.tile.y });
    }
  }
  return tiles;
}

function maxIndustryId(industries: unknown[]): number {
  let max = 0;
  for (const raw of industries) {
    if (isRecord(raw) && isInt(raw.id) && raw.id > max) max = raw.id;
  }
  return max;
}

export function migrateV5ToV6(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v5 save must be an object.');
  const seed = data.seed;
  const mapSize = data.mapSize;
  if (!isFiniteNumber(seed)) throw new Error('v5 save has no seed.');
  if (!isInt(mapSize) || mapSize < 1) throw new Error('v5 save has no map size.');
  if (!Array.isArray(data.heights) || data.heights.length !== mapSize * mapSize) {
    throw new Error('v5 save has no valid height map.');
  }
  const heights = data.heights.filter(isFiniteNumber);

  const industries = Array.isArray(data.industries) ? data.industries : [];
  let nextId = isInt(data.nextId) && data.nextId >= 1 ? data.nextId : 1;
  nextId = Math.max(nextId, maxIndustryId(industries) + 1);

  let towns = Array.isArray(data.towns) ? data.towns : [];
  if (towns.length === 0) {
    const generated = generateTowns(heights, mapSize, seed, industryTiles(industries), nextId);
    towns = generated;
    nextId += generated.length;
  }

  return { ...data, version: 6, towns, nextId };
}
