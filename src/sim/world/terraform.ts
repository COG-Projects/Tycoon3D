import { SETTINGS } from '../../data/settings';
import type { TileCoord } from '../types';
import { SLOPE_RULES, slopeToGrade } from './slopes';

// WLD-008 terraforming rules. Plain TypeScript, no Three.js, no render code.
//
// Raise and lower move a tile by one height level. Level sets a tile to a chosen target
// height. Every preview shows the exact cost and the safe road update before the player
// commits. Structures (industries, depots, truck stops and town buildings) are protected:
// a tile with a structure cannot be terraformed, and a change that would leave a nearby
// structure on too-steep ground is rejected. Road tiles that would end up under water or
// above the road grade limit are removed safely as part of the action.

export type TerraformAction = 'raise' | 'lower' | 'level';
export type TerraformRoadEffect = 'none' | 'kept' | 'removed';

export const TERRAFORM_RULES = Object.freeze({
  minHeight: 0,
  maxHeight: SETTINGS.maxLandHeight,
  raiseCostPerStep: 80,
  lowerCostPerStep: 60,
  levelBaseCost: 40,
  levelCostPerStep: 50,
});

// Narrow view of the game state needed by the tools. A full GameState (and Simulation)
// satisfies this shape, and tests can use a small state.
export interface TerraformState {
  mapSize: number;
  heights: number[];
  roads: boolean[];
  money: number;
  industries?: readonly { readonly tiles?: readonly TileCoord[] }[];
  towns?: readonly {
    readonly tile?: TileCoord;
    readonly buildings?: readonly { readonly tile?: TileCoord }[];
  }[];
  depots?: readonly { readonly tile: TileCoord }[];
  stations?: readonly { readonly tile: TileCoord }[];
}

export interface TerraformHost {
  readonly state: TerraformState;
  roadVersion: number;
  graphVersion: number;
}

export interface TerraformPreview {
  readonly ok: boolean;
  readonly error?: string;
  readonly action: TerraformAction;
  readonly x: number;
  readonly y: number;
  readonly fromHeight: number;
  readonly toHeight: number;
  readonly delta: number;
  readonly cost: number;
  readonly removedRoads: readonly TileCoord[];
  readonly roadEffect: TerraformRoadEffect;
}

export interface TerraformResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly cost?: number;
  readonly removedRoads?: readonly TileCoord[];
}

const NEIGHBOR_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function isValidState(state: TerraformState | null | undefined): state is TerraformState {
  if (!state || typeof state !== 'object') return false;
  if (!Number.isInteger(state.mapSize) || state.mapSize < 1) return false;
  const length = state.mapSize * state.mapSize;
  if (!Array.isArray(state.heights) || state.heights.length !== length) return false;
  if (!Array.isArray(state.roads) || state.roads.length !== length) return false;
  if (typeof state.money !== 'number' || !Number.isFinite(state.money)) return false;
  return true;
}

function freezeTiles(tiles: readonly TileCoord[]): readonly TileCoord[] {
  return Object.freeze(tiles.map((tile) => Object.freeze({ x: tile.x, y: tile.y })));
}

function makePreview(
  action: TerraformAction,
  x: number,
  y: number,
  fromHeight: number,
  toHeight: number,
  cost: number,
  removedRoads: readonly TileCoord[],
  roadEffect: TerraformRoadEffect,
  error?: string,
): TerraformPreview {
  const base = {
    ok: error === undefined,
    action,
    x,
    y,
    fromHeight,
    toHeight,
    delta: toHeight - fromHeight,
    cost,
    removedRoads: freezeTiles(removedRoads),
    roadEffect,
  };
  return Object.freeze(error === undefined ? base : { ...base, error });
}

function structureTiles(state: TerraformState): Set<number> {
  const size = state.mapSize;
  const tiles = new Set<number>();
  const add = (tile: TileCoord | undefined): void => {
    if (!tile || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return;
    if (tile.x < 0 || tile.y < 0 || tile.x >= size || tile.y >= size) return;
    tiles.add(tile.y * size + tile.x);
  };
  for (const industry of state.industries ?? []) {
    for (const tile of industry.tiles ?? []) add(tile);
  }
  for (const town of state.towns ?? []) {
    add(town.tile);
    for (const building of town.buildings ?? []) add(building.tile);
  }
  for (const depot of state.depots ?? []) add(depot.tile);
  for (const station of state.stations ?? []) add(station.tile);
  return tiles;
}

function neighborIndexes(size: number, index: number): number[] {
  const x = index % size;
  const y = (index - x) / size;
  const result: number[] = [];
  for (const [dx, dy] of NEIGHBOR_OFFSETS) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx >= 0 && ny >= 0 && nx < size && ny < size) result.push(ny * size + nx);
  }
  return result;
}

// Same rule as WLD-006 getTileSlope: water is flat, land measures its largest drop to an
// in-bounds 4-neighbor (so a land tile next to water measures that shoreline drop).
function slopeAt(index: number, heightFor: (i: number) => number, size: number): number {
  const own = heightFor(index);
  if (!Number.isFinite(own) || own <= SLOPE_RULES.waterHeight) return 0;
  let maxDiff = 0;
  for (const neighbor of neighborIndexes(size, index)) {
    const diff = Math.abs(own - heightFor(neighbor));
    if (diff > maxDiff) maxDiff = diff;
  }
  return maxDiff;
}

function buildPreview(
  host: TerraformHost,
  action: TerraformAction,
  x: number,
  y: number,
  requestedLevel: number | undefined,
): TerraformPreview {
  if (!host || !isValidState(host.state)) {
    return makePreview(action, x, y, 0, 0, 0, [], 'none', 'Invalid terrain state.');
  }
  const state = host.state;
  const size = state.mapSize;
  const minHeight = TERRAFORM_RULES.minHeight;
  const maxHeight = TERRAFORM_RULES.maxHeight;

  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size) {
    return makePreview(action, x, y, 0, 0, 0, [], 'none', 'Outside the map.');
  }
  const targetIndex = y * size + x;
  const fromHeight = state.heights[targetIndex];
  if (
    typeof fromHeight !== 'number' ||
    !Number.isInteger(fromHeight) ||
    fromHeight < minHeight ||
    fromHeight > maxHeight
  ) {
    return makePreview(action, x, y, 0, 0, 0, [], 'none', 'Invalid terrain state.');
  }

  let toHeight: number;
  if (action === 'raise') {
    if (fromHeight >= maxHeight) {
      return makePreview(action, x, y, fromHeight, fromHeight, 0, [], 'none',
        'Tile is already at the maximum height.');
    }
    toHeight = fromHeight + 1;
  } else if (action === 'lower') {
    if (fromHeight <= minHeight) {
      return makePreview(action, x, y, fromHeight, fromHeight, 0, [], 'none',
        'Tile is already at the lowest height.');
    }
    toHeight = fromHeight - 1;
  } else if (action === 'level') {
    if (
      requestedLevel === undefined ||
      !Number.isInteger(requestedLevel) ||
      requestedLevel < minHeight ||
      requestedLevel > maxHeight
    ) {
      return makePreview(action, x, y, fromHeight, fromHeight, 0, [], 'none',
        `Target height must be a whole number from ${minHeight} to ${maxHeight}.`);
    }
    if (requestedLevel === fromHeight) {
      return makePreview(action, x, y, fromHeight, fromHeight, 0, [], 'none',
        'Tile is already at this height.');
    }
    toHeight = requestedLevel;
  } else {
    return makePreview(action, x, y, fromHeight, fromHeight, 0, [], 'none',
      'Unknown terraform action.');
  }

  let cost: number;
  if (action === 'raise') {
    cost = (toHeight - fromHeight) * TERRAFORM_RULES.raiseCostPerStep;
  } else if (action === 'lower') {
    cost = (fromHeight - toHeight) * TERRAFORM_RULES.lowerCostPerStep;
  } else {
    cost =
      TERRAFORM_RULES.levelBaseCost +
      Math.abs(toHeight - fromHeight) * TERRAFORM_RULES.levelCostPerStep;
  }

  const affected = [targetIndex, ...neighborIndexes(size, targetIndex)].sort((a, b) => a - b);
  const checkedHeights = new Set<number>();
  for (const index of affected) {
    checkedHeights.add(index);
    for (const neighbor of neighborIndexes(size, index)) checkedHeights.add(neighbor);
  }
  for (const index of checkedHeights) {
    const height = state.heights[index];
    if (
      typeof height !== 'number' ||
      !Number.isInteger(height) ||
      height < minHeight ||
      height > maxHeight
    ) {
      return makePreview(action, x, y, fromHeight, toHeight, cost, [], 'none',
        'Invalid terrain state.');
    }
  }

  if (structureTiles(state).has(targetIndex)) {
    return makePreview(action, x, y, fromHeight, toHeight, cost, [], 'none',
      'Cannot terraform a tile with a structure on it.');
  }

  const heightFor = (index: number): number =>
    index === targetIndex ? toHeight : state.heights[index];
  const oldHeightFor = (index: number): number => state.heights[index];

  const removedIndexes: number[] = [];
  let affectedHasRoad = false;
  for (const index of affected) {
    if (!state.roads[index]) continue;
    affectedHasRoad = true;
    const ownHeight = heightFor(index);
    const newGrade = slopeToGrade(slopeAt(index, heightFor, size));
    if (ownHeight <= SLOPE_RULES.waterHeight || newGrade > SLOPE_RULES.maxRoadGrade) {
      removedIndexes.push(index);
    }
  }
  const removedRoads: TileCoord[] = removedIndexes.map((index) => ({
    x: index % size,
    y: (index - (index % size)) / size,
  }));
  const roadEffect: TerraformRoadEffect = !affectedHasRoad
    ? 'none'
    : removedRoads.length > 0
      ? 'removed'
      : 'kept';

  const structures = structureTiles(state);
  for (const index of affected) {
    if (!structures.has(index)) continue;
    const oldGrade = slopeToGrade(slopeAt(index, oldHeightFor, size));
    const newGrade = slopeToGrade(slopeAt(index, heightFor, size));
    if (newGrade > SLOPE_RULES.maxStructureGrade && newGrade > oldGrade) {
      return makePreview(action, x, y, fromHeight, toHeight, cost, [], 'none',
        'Terraforming would leave a structure on too-steep ground.');
    }
  }

  if (state.money < cost) {
    return makePreview(action, x, y, fromHeight, toHeight, cost, removedRoads, roadEffect,
      'Not enough money for terraforming.');
  }

  return makePreview(
    action,
    x,
    y,
    fromHeight,
    toHeight,
    cost,
    removedRoads,
    roadEffect,
  );
}

export function previewRaise(host: TerraformHost, x: number, y: number): TerraformPreview {
  return buildPreview(host, 'raise', x, y, undefined);
}

export function previewLower(host: TerraformHost, x: number, y: number): TerraformPreview {
  return buildPreview(host, 'lower', x, y, undefined);
}

export function previewLevel(
  host: TerraformHost,
  x: number,
  y: number,
  targetHeight: number,
): TerraformPreview {
  return buildPreview(host, 'level', x, y, targetHeight);
}

function fail(error: string): TerraformResult {
  return Object.freeze({ ok: false, error });
}

// Commit a preview. The action is rechecked against the live state so stale or forged plans
// can never charge twice or apply an invalid change. Road removals, height, money and
// render/graph versions update together.
export function applyTerraformPreview(
  host: TerraformHost,
  plan: TerraformPreview | null | undefined,
): TerraformResult {
  if (!host) return fail('Invalid terrain state.');
  if (!plan || typeof plan !== 'object' || plan.ok !== true) {
    return fail(plan?.error ?? 'Terraform plan is not valid.');
  }
  let fresh: TerraformPreview;
  if (plan.action === 'raise') {
    fresh = previewRaise(host, plan.x, plan.y);
  } else if (plan.action === 'lower') {
    fresh = previewLower(host, plan.x, plan.y);
  } else if (plan.action === 'level') {
    fresh = previewLevel(host, plan.x, plan.y, plan.toHeight);
  } else {
    return fail('Unknown terraform action.');
  }
  if (!fresh.ok) return fail(fresh.error ?? 'Terraform action is not allowed.');
  if (
    fresh.fromHeight !== plan.fromHeight ||
    fresh.toHeight !== plan.toHeight ||
    fresh.cost !== plan.cost
  ) {
    return fail('Terraform plan is stale.');
  }

  const state = host.state;
  const size = state.mapSize;
  const targetIndex = plan.y * size + plan.x;
  state.heights[targetIndex] = fresh.toHeight;
  for (const tile of fresh.removedRoads) {
    state.roads[tile.y * size + tile.x] = false;
  }
  state.money -= fresh.cost;
  host.roadVersion += 1;
  host.graphVersion += 1;

  return Object.freeze({
    ok: true,
    cost: fresh.cost,
    removedRoads: fresh.removedRoads,
  });
}
