// World context, cargo lanes and path searches for the rival network planner.

import { SETTINGS } from '../../../data/settings';
import type { TransportKind } from '../../../data/vehicles/types';
import { VEHICLE_TRANSPORTS } from '../../../data/vehicles/types';
import { CONSUMER_STOCK_CAP } from '../../cargo/consumerDemand';
import { getClimbGrade } from '../../fleet/stats';
import { createRoadGraph } from '../../roads/graph';
import { findRoadPath } from '../../roads/pathfinding';
import type { GameState, IndustryState, TileCoord } from '../../types';
import type { RivalCompanyState } from '../company';
import {
  DEFAULT_MODES,
  MAX_HILL_POWER,
  NEIGHBOR_OFFSETS,
  PLANNER_RULES,
  copyTile,
  isWholeNumber,
  readCargo,
  readIndustryDef,
  readRecipe,
  type Lane,
  type PathResult,
  type PlannerContext,
  type PlannerOptions,
  type Target,
} from './model';

// ---------------------------------------------------------------------------
// Context and validation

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

// ---------------------------------------------------------------------------
// Targets, lanes and flows

function collectTargets(ctx: PlannerContext): {
  industries: Target[];
  towns: Target[];
  byKey: Map<string, Target>;
} {
  const industries: Target[] = [];
  const towns: Target[] = [];
  const byKey = new Map<string, Target>();

  for (const industry of [...(ctx.state.industries ?? [])].sort((a, b) => a.id - b.id)) {
    const def = readIndustryDef(industry.typeId);
    if (!def) continue;
    const tiles = (industry.tiles ?? []).map(copyTile);
    if (tiles.length === 0) continue;
    const target: Target = {
      key: `industry:${industry.id}`,
      kind: 'industry',
      id: industry.id,
      name: def.name,
      typeId: industry.typeId,
      tiles,
      industry,
      town: null,
      endpoint: {
        kind: 'industry',
        id: industry.id,
        name: def.name,
        typeId: industry.typeId,
        tile: copyTile(industry.tile),
      },
    };
    industries.push(target);
    byKey.set(target.key, target);
  }

  for (const town of [...(ctx.state.towns ?? [])].sort((a, b) => a.id - b.id)) {
    const tiles = (town.buildings ?? []).map((building) => copyTile(building.tile));
    if (tiles.length === 0) continue;
    const target: Target = {
      key: `town:${town.id}`,
      kind: 'town',
      id: town.id,
      name: town.name || `Town ${town.id}`,
      typeId: null,
      tiles,
      industry: null,
      town,
      endpoint: {
        kind: 'town',
        id: town.id,
        name: town.name || `Town ${town.id}`,
        typeId: null,
        tile: copyTile(town.tile),
      },
    };
    towns.push(target);
    byKey.set(target.key, target);
  }
  return { industries, towns, byKey };
}

interface IndustryFlows {
  supply: Map<string, number>;
  demand: Map<string, number>;
}

function industryFlows(industry: IndustryState): IndustryFlows {
  const supply = new Map<string, number>();
  const demand = new Map<string, number>();
  const def = readIndustryDef(industry.typeId);
  if (!def) return { supply, demand };
  for (const recipeId of def.recipeIds) {
    const recipe = readRecipe(recipeId);
    if (!recipe) continue;
    const batches = recipe.batchesPerDay;
    if (!(batches > 0)) continue;
    for (const output of [...recipe.outputs, ...recipe.byproducts]) {
      supply.set(output.cargoId, (supply.get(output.cargoId) ?? 0) + output.amount * batches);
    }
    for (const input of recipe.inputs) {
      demand.set(input.cargoId, (demand.get(input.cargoId) ?? 0) + input.amount * batches);
    }
  }
  return { supply, demand };
}

function industryOutputCap(target: Target): number {
  if (!target.industry) return 0;
  const def = readIndustryDef(target.industry.typeId);
  if (!def) return 0;
  return Math.max(0, Math.floor(def.storage.outputCap));
}

function destinationAcceptanceCap(target: Target): number {
  if (!target.industry) return Math.max(0, Math.floor(SETTINGS.stopCargoCap));
  const def = readIndustryDef(target.industry.typeId);
  if (!def) return 0;
  if (def.kind === 'consumer') return CONSUMER_STOCK_CAP;
  return Math.max(0, Math.floor(def.storage.inputCap));
}

export function buildLanes(ctx: PlannerContext): Lane[] {
  const { industries, towns, byKey } = collectTargets(ctx);
  const flows = new Map<number, IndustryFlows>();
  for (const target of industries) {
    if (target.industry) flows.set(target.id, industryFlows(target.industry));
  }
  const lanes: Lane[] = [];

  for (const source of industries) {
    const sourceFlow = flows.get(source.id);
    if (!sourceFlow) continue;
    const cargoIds = [...sourceFlow.supply.keys()].sort();
    for (const cargoId of cargoIds) {
      const supplyRate = sourceFlow.supply.get(cargoId) ?? 0;
      if (!(supplyRate > 0)) continue;
      const cargo = readCargo(cargoId);
      if (!cargo) continue;
      const sourceOutputCap = industryOutputCap(source);
      if (sourceOutputCap < 1) continue;

      for (const destination of industries) {
        if (destination.id === source.id) continue;
        const demandRate = flows.get(destination.id)?.demand.get(cargoId) ?? 0;
        if (!(demandRate > 0)) continue;
        const destinationCap = destinationAcceptanceCap(destination);
        if (destinationCap < 1) continue;
        const available = Math.min(supplyRate, demandRate);
        if (!(available > 0)) continue;
        const key = `${cargoId}:${source.key}->${destination.key}`;
        lanes.push({
          key,
          cargoId,
          cargoClass: cargo.cargoClass,
          source,
          destination: byKey.get(destination.key) ?? destination,
          availableUnitsPerDay: available,
          sourceOutputCap,
          destinationCap,
        });
      }

      if (cargo.townDemand !== null) {
        for (const destination of towns) {
          const townKind = destination.town?.kind ?? 'village';
          const demandRate = PLANNER_RULES.townDemandPerDay[townKind] ?? 1;
          const destinationCap = destinationAcceptanceCap(destination);
          if (destinationCap < 1) continue;
          const available = Math.min(supplyRate, demandRate);
          if (!(available > 0)) continue;
          const key = `${cargoId}:${source.key}->${destination.key}`;
          lanes.push({
            key,
            cargoId,
            cargoClass: cargo.cargoClass,
            source,
            destination: byKey.get(destination.key) ?? destination,
            availableUnitsPerDay: available,
            sourceOutputCap,
            destinationCap,
          });
        }
      }
    }
  }

  lanes.sort((a, b) => {
    if (a.source.id !== b.source.id) return a.source.id - b.source.id;
    if (a.source.kind !== b.source.kind) return a.source.kind < b.source.kind ? -1 : 1;
    if (a.cargoId !== b.cargoId) return a.cargoId < b.cargoId ? -1 : 1;
    if (a.destination.kind !== b.destination.kind) {
      return a.destination.kind < b.destination.kind ? -1 : 1;
    }
    return a.destination.id - b.destination.id;
  });
  return lanes;
}

// ---------------------------------------------------------------------------
// Path searches

export function roadPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${hillPower}`;
  const cached = ctx.roadPathCache.get(key);
  if (cached) return cached;
  const found = findRoadPath(ctx.graph, from, to, { hillPower });
  let result: PathResult;
  if (found) {
    result = { path: found.path.map(copyTile), reason: null };
  } else {
    const any = findRoadPath(ctx.graph, from, to, { hillPower: Infinity });
    result = { path: null, reason: any ? 'grade' : 'no_path' };
  }
  ctx.roadPathCache.set(key, result);
  return result;
}

class MinHeap {
  private readonly priorities: number[] = [];
  private readonly sequence: number[] = [];
  private readonly values: number[] = [];
  private counter = 0;

  private less(a: number, b: number): boolean {
    if (this.priorities[a] !== this.priorities[b]) {
      return this.priorities[a] < this.priorities[b];
    }
    return this.sequence[a] < this.sequence[b];
  }

  private swap(a: number, b: number): void {
    const p = this.priorities[a];
    this.priorities[a] = this.priorities[b];
    this.priorities[b] = p;
    const s = this.sequence[a];
    this.sequence[a] = this.sequence[b];
    this.sequence[b] = s;
    const v = this.values[a];
    this.values[a] = this.values[b];
    this.values[b] = v;
  }

  push(priority: number, value: number): void {
    this.priorities.push(priority);
    this.sequence.push(this.counter++);
    this.values.push(value);
    let i = this.values.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.less(i, parent)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): { priority: number; value: number } | null {
    const length = this.values.length;
    if (length === 0) return null;
    const top = { priority: this.priorities[0], value: this.values[0] };
    const last = length - 1;
    if (last > 0) {
      this.priorities[0] = this.priorities[last];
      this.sequence[0] = this.sequence[last];
      this.values[0] = this.values[last];
    }
    this.priorities.pop();
    this.sequence.pop();
    this.values.pop();
    let i = 0;
    const n = this.values.length;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.less(left, smallest)) smallest = left;
      if (right < n && this.less(right, smallest)) smallest = right;
      if (smallest === i) break;
      this.swap(i, smallest);
      i = smallest;
    }
    return top;
  }
}

function gridPath(
  ctx: PlannerContext,
  start: TileCoord,
  goal: TileCoord,
  passable: (index: number) => boolean,
  stepCost: (fromIndex: number, toIndex: number) => number | null,
): TileCoord[] | null {
  const size = ctx.mapSize;
  const startIndex = start.y * size + start.x;
  const goalIndex = goal.y * size + goal.x;
  if (!passable(startIndex) || !passable(goalIndex)) return null;
  if (startIndex === goalIndex) return [copyTile(start)];
  const tileCount = size * size;
  const gScore = new Float64Array(tileCount);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(tileCount);
  cameFrom.fill(-1);
  const closed = new Uint8Array(tileCount);
  gScore[startIndex] = 0;
  const open = new MinHeap();
  const heuristic = (index: number): number =>
    Math.abs((index % size) - goal.x) + Math.abs(Math.floor(index / size) - goal.y);
  open.push(heuristic(startIndex), startIndex);

  while (true) {
    const current = open.pop();
    if (!current) break;
    const index = current.value;
    if (closed[index]) continue;
    if (index === goalIndex) {
      const path: TileCoord[] = [];
      let cursor = goalIndex;
      while (cursor !== -1) {
        path.push({ x: cursor % size, y: Math.floor(cursor / size) });
        if (cursor === startIndex) break;
        cursor = cameFrom[cursor];
      }
      path.reverse();
      return path;
    }
    closed[index] = 1;
    const x = index % size;
    const y = Math.floor(index / size);
    for (const [dx, dy] of NEIGHBOR_OFFSETS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const next = ny * size + nx;
      if (closed[next] || !passable(next)) continue;
      const step = stepCost(index, next);
      if (step === null) continue;
      const tentative = gScore[index] + step;
      if (tentative >= gScore[next]) continue;
      gScore[next] = tentative;
      cameFrom[next] = index;
      open.push(tentative + heuristic(next), next);
    }
  }
  return null;
}

function landAstar(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): TileCoord[] | null {
  return gridPath(
    ctx,
    from,
    to,
    (index) => ctx.heights[index] > 0 && !ctx.occupied[index],
    (fromIndex, toIndex) => {
      const climb = getClimbGrade(ctx.heights[fromIndex], ctx.heights[toIndex]);
      if (climb > hillPower) return null;
      return 1 + climb;
    },
  );
}

export function landPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  hillPower: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${hillPower}`;
  const cached = ctx.landPathCache.get(key);
  if (cached) return cached;
  const found = landAstar(ctx, from, to, hillPower);
  let result: PathResult;
  if (found) {
    result = { path: found, reason: null };
  } else if (hillPower >= MAX_HILL_POWER) {
    result = { path: null, reason: 'no_path' };
  } else {
    const any = landPathBetween(ctx, from, to, MAX_HILL_POWER);
    result = { path: null, reason: any.path ? 'grade' : 'no_path' };
  }
  ctx.landPathCache.set(key, result);
  return result;
}

export function waterPathBetween(
  ctx: PlannerContext,
  from: TileCoord,
  to: TileCoord,
  draft: number,
): PathResult {
  if (from.x === to.x && from.y === to.y) return { path: [copyTile(from)], reason: null };
  const key = `${from.x},${from.y}>${to.x},${to.y}@${draft}`;
  const cached = ctx.waterPathCache.get(key);
  if (cached) return cached;
  const depths = waterDepths(ctx);
  const found = gridPath(
    ctx,
    from,
    to,
    (index) => ctx.heights[index] <= 0 && depths[index] >= draft,
    () => 1,
  );
  const result: PathResult = { path: found, reason: found ? null : 'no_path' };
  ctx.waterPathCache.set(key, result);
  return result;
}
