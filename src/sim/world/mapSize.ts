import {
  DEFAULT_MAP_SIZE,
  MAP_SIZE_LARGE,
  MAP_SIZE_SMALL,
  MAP_SIZES,
  type MapSizeSetting,
} from '../../data/settings';
import { createIndustryRuntimeMaps } from '../cargo/runtime';
import { createNewGameState } from '../core/state';
import { generateIndustries } from '../industryGen';
import { createRngState, normalizeSeed } from '../rng';
import { Simulation } from '../simulation';
import { generateHeights } from '../terrain';
import { generateTowns } from '../townGen';
import type { GameState, IndustryState, TileCoord, TownState } from '../types';

// FND-009 map size support for 128x128 and 256x256 games (FND-035 save paths).
//
// World generation (heights, industries, towns), indexing helpers and renderer seams all use
// the mapSize carried by the state instead of a hard-coded constant. New games can choose
// either size. Saves store mapSize, and the normal save API (src/save.ts) validates both
// supported sizes directly; no SETTINGS.mapSize mutation is needed.

export type { MapSizeSetting as MapSize } from '../../data/settings';
export {
  DEFAULT_MAP_SIZE,
  MAP_SIZE_LARGE,
  MAP_SIZE_SMALL,
  MAP_SIZES,
} from '../../data/settings';

export const MAP_SIZE_OPTIONS = MAP_SIZES;

export function isSupportedMapSize(value: unknown): value is MapSizeSetting {
  return value === MAP_SIZE_SMALL || value === MAP_SIZE_LARGE;
}

export function normalizeMapSize(value: unknown): MapSizeSetting {
  if (isSupportedMapSize(value)) return value;
  throw new RangeError(
    `Unsupported map size: ${String(value)}. Choose ${MAP_SIZE_SMALL} or ${MAP_SIZE_LARGE}.`,
  );
}

// --- Indexing on any mapSize (no 128 constant) ---

function requirePositiveSize(mapSize: number): number {
  if (!Number.isInteger(mapSize) || mapSize < 1) {
    throw new RangeError('mapSize must be a positive integer.');
  }
  return mapSize;
}

export function mapTileCount(mapSize: number): number {
  const size = requirePositiveSize(mapSize);
  return size * size;
}

export function inMapBounds(mapSize: number, x: number, y: number): boolean {
  if (!Number.isInteger(mapSize) || mapSize < 1) return false;
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < mapSize && y < mapSize;
}

// Row-major tile index for (x, y), or null when the tile is outside the map.
export function tileIndexAt(mapSize: number, x: number, y: number): number | null {
  if (!inMapBounds(mapSize, x, y)) return null;
  return y * mapSize + x;
}

// Tile coordinates for a row-major index, or null when the index is outside the map.
export function tileCoordAt(mapSize: number, index: number): TileCoord | null {
  if (!Number.isInteger(mapSize) || mapSize < 1) return null;
  if (!Number.isInteger(index) || index < 0 || index >= mapSize * mapSize) return null;
  const x = index % mapSize;
  return { x, y: (index - x) / mapSize };
}

export function tileIndex(mapSize: number, x: number, y: number): number {
  const index = tileIndexAt(mapSize, x, y);
  if (index === null) {
    throw new RangeError(`Tile (${x}, ${y}) is outside the ${mapSize}x${mapSize} map.`);
  }
  return index;
}

// --- World generation using the chosen mapSize ---

export interface GeneratedWorld {
  readonly mapSize: MapSizeSetting;
  readonly seed: number;
  readonly heights: number[];
  readonly industries: IndustryState[];
  readonly towns: TownState[];
  readonly firstTownId: number;
  readonly nextId: number;
}

function buildWorld(size: MapSizeSetting, seed: number): GeneratedWorld {
  const heights = generateHeights(size, seed);
  const industries = generateIndustries(heights, size, seed);
  const industryTiles = industries.flatMap((ind) => ind.tiles);
  const firstTownId = industries.reduce((max, ind) => Math.max(max, ind.id), 0) + 1;
  const towns = generateTowns(heights, size, seed, industryTiles, firstTownId);
  const nextId = firstTownId + towns.length;
  return { mapSize: size, seed, heights, industries, towns, firstTownId, nextId };
}

// Generate a full deterministic world for either supported map size. The same seed gives
// the same heights, industries and towns for that map size.
export function generateWorld(mapSize: number = DEFAULT_MAP_SIZE, seed: number = 1): GeneratedWorld {
  const size = normalizeMapSize(mapSize);
  return buildWorld(size, normalizeSeed(seed));
}

function applyWorld(state: GameState, size: MapSizeSetting, seed: number): GameState {
  const world = buildWorld(size, seed);
  const runtime = createIndustryRuntimeMaps(world.industries);
  state.mapSize = size;
  state.heights = world.heights;
  state.roads = new Array<boolean>(size * size).fill(false);
  state.industries = world.industries;
  state.towns = world.towns;
  state.nextId = world.nextId;
  state.recipes = runtime.recipes;
  state.consumerDemand = runtime.consumerDemand;
  state.rngState = createRngState(seed);
  return state;
}

function resolveSeed(seed: number | undefined): number {
  // Explicit seeds are deterministic. With no seed, time gives a fresh seed without calling
  // Math.random (the simulation RNG lives in src/sim/rng.ts).
  return seed === undefined ? normalizeSeed(Date.now()) : normalizeSeed(seed);
}

// Create a new game state for 128x128 or 256x256. Uses the canonical state factory for the
// base shape (fleet links, company, unlocks) and swaps in the generated world when the size
// differs from the default 128 map.
export function createNewGameStateWithMapSize(
  mapSize: number = DEFAULT_MAP_SIZE,
  seed?: number,
): GameState {
  const size = normalizeMapSize(mapSize);
  const effectiveSeed = resolveSeed(seed);
  const base = createNewGameState(effectiveSeed);
  if (base.mapSize === size) {
    base.rngState = createRngState(effectiveSeed);
    return base;
  }
  return applyWorld(base, size, effectiveSeed);
}

// Create a playable Simulation with the chosen map size. All systems read state.mapSize, so
// the returned simulation has the matching size, tiles, renderer seams and save shape.
export function createNewGameWithMapSize(
  mapSize: number = DEFAULT_MAP_SIZE,
  seed?: number,
): Simulation {
  const size = normalizeMapSize(mapSize);
  const effectiveSeed = resolveSeed(seed);
  const sim = Simulation.newGame(effectiveSeed);
  if (sim.state.mapSize === size) {
    sim.state.rngState = createRngState(effectiveSeed);
    return sim;
  }
  applyWorld(sim.state, size, effectiveSeed);
  return sim;
}

