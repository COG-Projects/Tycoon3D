// Context and validation for the rival network planner.

import type { TransportKind } from '../../../data/vehicles/types';
import { VEHICLE_TRANSPORTS } from '../../../data/vehicles/types';
import { createRoadGraph } from '../../roads/graph';
import type { GameState, TileCoord } from '../../types';
import type { RivalCompanyState } from '../company';
import {
  DEFAULT_MODES,
  NEIGHBOR_OFFSETS,
  PLANNER_RULES,
  isWholeNumber,
  type PlannerContext,
  type PlannerOptions,
} from './model';

function buildOccupied(state: GameState, mapSize: number): Uint8Array {
  const occupied = new Uint8Array(mapSize * mapSize);
  const mark = (tile: TileCoord | undefined | null): void => {
    if (!tile) return;
    if (
      !isWholeNumber(tile.x) ||
      !isWholeNumber(tile.y) ||
      tile.x < 0 ||
      tile.y < 0 ||
      tile.x >= mapSize ||
      tile.y >= mapSize
    ) {
      return;
    }
    occupied[tile.y * mapSize + tile.x] = 1;
  };
  for (const industry of state.industries ?? []) {
    for (const tile of industry.tiles ?? []) mark(tile);
  }
  for (const town of state.towns ?? []) {
    for (const building of town.buildings ?? []) mark(building.tile);
  }
  for (const depot of state.depots ?? []) mark(depot.tile);
  for (const station of state.stations ?? []) mark(station.tile);
  return occupied;
}

export function createPlannerContext(
  state: GameState,
  company: RivalCompanyState | null | undefined,
  options: PlannerOptions,
): PlannerContext {
  if (!state || typeof state !== 'object') throw new Error('Planner state is missing.');
  const mapSize = state.mapSize;
  if (!isWholeNumber(mapSize) || mapSize < 1) {
    throw new Error('Planner map size must be a positive whole number.');
  }
  const tileCount = mapSize * mapSize;
  if (!Array.isArray(state.heights) || state.heights.length !== tileCount) {
    throw new Error('Planner heights must cover every map tile.');
  }
  if (!Array.isArray(state.roads) || state.roads.length !== tileCount) {
    throw new Error('Planner roads must cover every map tile.');
  }
  for (const height of state.heights) {
    if (typeof height !== 'number' || !Number.isFinite(height)) {
      throw new Error('Planner heights must be finite numbers.');
    }
  }

  const rawBudget = options.budget ?? company?.cash ?? state.money ?? 0;
  if (typeof rawBudget !== 'number' || !Number.isFinite(rawBudget)) {
    throw new Error('Planner budget must be a finite number.');
  }
  const reserveRaw = options.reserveCash ?? 0;
  if (typeof reserveRaw !== 'number' || !Number.isFinite(reserveRaw)) {
    throw new Error('Planner reserve cash must be a finite number.');
  }
  const budget = Math.max(0, Math.floor(rawBudget) - Math.max(0, Math.floor(reserveRaw)));

  const plansRaw = options.maxPlans ?? PLANNER_RULES.defaultMaxPlans;
  if (typeof plansRaw !== 'number' || !Number.isFinite(plansRaw)) {
    throw new Error('Planner maxPlans must be a finite number.');
  }
  const maxPlans = Math.max(0, Math.floor(plansRaw));

  const profitRaw = options.minProfitPerDay ?? PLANNER_RULES.defaultMinProfitPerDay;
  if (typeof profitRaw !== 'number' || !Number.isFinite(profitRaw)) {
    throw new Error('Planner minProfitPerDay must be a finite number.');
  }
  const minProfitPerDay = profitRaw;

  const requestedModes = options.modes ?? DEFAULT_MODES;
  if (!Array.isArray(requestedModes)) {
    throw new Error('Planner modes must be a list.');
  }
  const enabled = new Set<TransportKind>();
  for (const rawMode of requestedModes) {
    if (typeof rawMode !== 'string' || !(VEHICLE_TRANSPORTS as readonly string[]).includes(rawMode)) {
      throw new Error(`Unknown planner transport mode: ${String(rawMode)}.`);
    }
    enabled.add(rawMode as TransportKind);
  }
  const modes = DEFAULT_MODES.filter((mode) => enabled.has(mode));

  const graph = createRoadGraph(
    {
      state: { mapSize, heights: state.heights, roads: state.roads },
      graphVersion: 0,
    },
    {},
  );

  return {
    state,
    mapSize,
    heights: state.heights,
    roads: state.roads,
    graph,
    occupied: buildOccupied(state, mapSize),
    waterDepth: null,
    budget,
    minProfitPerDay,
    maxPlans,
    modes,
    world: { mapSize, roads: state.roads },
    truckStopCache: new Map(),
    railStationCache: new Map(),
    dockCache: new Map(),
    airportCache: new Map(),
    roadPathCache: new Map(),
    landPathCache: new Map(),
    waterPathCache: new Map(),
  };
}

export function inBounds(ctx: PlannerContext, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < ctx.mapSize && y < ctx.mapSize;
}

function isLand(ctx: PlannerContext, x: number, y: number): boolean {
  if (!inBounds(ctx, x, y)) return false;
  return ctx.heights[y * ctx.mapSize + x] > 0;
}

export function isFreeLand(ctx: PlannerContext, x: number, y: number, allowRoad = false): boolean {
  if (!isLand(ctx, x, y)) return false;
  const index = y * ctx.mapSize + x;
  if (ctx.occupied[index]) return false;
  if (!allowRoad && ctx.roads[index]) return false;
  return true;
}

export function waterDepths(ctx: PlannerContext): Int8Array {
  if (ctx.waterDepth) return ctx.waterDepth;
  const size = ctx.mapSize;
  const tileCount = size * size;
  const distance = new Int32Array(tileCount);
  distance.fill(-1);
  const queue: number[] = [];
  for (let i = 0; i < tileCount; i++) {
    if (ctx.heights[i] > 0) {
      distance[i] = 0;
      queue.push(i);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head];
    const x = index % size;
    const y = Math.floor(index / size);
    for (const [dx, dy] of NEIGHBOR_OFFSETS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (distance[next] !== -1) continue;
      distance[next] = distance[index] + 1;
      queue.push(next);
    }
  }
  const depths = new Int8Array(tileCount);
  for (let i = 0; i < tileCount; i++) {
    if (ctx.heights[i] > 0) continue;
    const d = distance[i];
    if (d === 1) depths[i] = 0;
    else if (d === 2) depths[i] = 1;
    else depths[i] = 2;
  }
  ctx.waterDepth = depths;
  return depths;
}
