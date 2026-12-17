import type { TileCoord } from '../types';
import { SLOPE_RULES, getTileHeight, readTileSlope } from './slopes';

// WLD-007 fair start placement for player companies and AI rivals.
//
// A start is a flat, buildable land tile (no water, shoreline, slope or steep ground) that
// is not covered by an industry or town building. Each start is scored by:
//   - flat land access: buildable flat tiles in a square around the tile (accessRadius)
//   - nearest industry: Euclidean distance to the closest industry footprint tile
//   - nearest town: Euclidean distance to the closest town center
// Starts must be at least minSeparation tiles apart. The first start takes the best quality
// site; each later company/rival takes the free site whose flat land, industry distance and
// town distance are closest to the first start, so every participant gets comparable access.
//
// Everything is deterministic for a world (map size, heights, industries, towns, seed) and
// options. Plain TypeScript, no Three.js.

export const START_PLACEMENT_RULES = Object.freeze({
  defaultCompanies: 1,
  defaultRivals: 1,
  // Square radius (Chebyshev) for counting flat land tiles around a start.
  accessRadius: 12,
  // Maximum Euclidean distance to the nearest industry footprint tile and town center.
  maxAccessDistance: 24,
  // Minimum buildable flat land tiles within accessRadius.
  minFlatLandTiles: 16,
  // Minimum Euclidean distance between two start tiles.
  minSeparation: 18,
  // Fairness limits compared across starts: min/max flat access and distance spreads.
  fairnessFlatRatio: 0.6,
  fairnessDistanceSpread: 8,
});

export interface StartIndustry {
  readonly id: number;
  readonly typeId: string;
  readonly tile: TileCoord;
  readonly tiles?: readonly TileCoord[];
}

export interface StartTown {
  readonly id: number;
  readonly name: string;
  readonly tile: TileCoord;
  readonly buildings?: readonly { readonly tile: TileCoord }[];
}

// Minimal world shape: generated worlds and generated maps both fit.
export interface StartWorld {
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly seed?: number;
  readonly industries?: readonly StartIndustry[];
  readonly towns?: readonly StartTown[];
}

export interface StartPlacementOptions {
  readonly companies?: number;
  readonly rivals?: number;
  readonly accessRadius?: number;
  readonly maxAccessDistance?: number;
  readonly minFlatLandTiles?: number;
  readonly minSeparation?: number;
  readonly fairnessFlatRatio?: number;
  readonly fairnessDistanceSpread?: number;
}

export interface StartAccess {
  readonly flatLandTiles: number;
  readonly industryId: number | null;
  readonly industryTypeId: string | null;
  readonly industryDistance: number | null;
  readonly townId: number | null;
  readonly townName: string | null;
  readonly townDistance: number | null;
}

export type StartKind = 'company' | 'rival';

export interface FairStartPlacement extends StartAccess {
  readonly id: number;
  readonly kind: StartKind;
  readonly name: string;
  readonly tile: TileCoord;
  readonly height: number;
  // flatLandTiles * 2 - industryDistance - townDistance (null distances count as 0).
  readonly quality: number;
}

export interface StartFairnessSummary {
  readonly flatLandRatio: number;
  readonly minFlatLandTiles: number;
  readonly maxFlatLandTiles: number;
  readonly industryDistanceSpread: number;
  readonly maxIndustryDistance: number;
  readonly townDistanceSpread: number;
  readonly maxTownDistance: number;
  readonly minimumPairDistance: number;
  readonly fair: boolean;
}

export interface FairStartPlan {
  readonly mapSize: number;
  readonly seed: number;
  readonly companies: number;
  readonly rivals: number;
  readonly accessRadius: number;
  readonly minSeparation: number;
  readonly starts: readonly FairStartPlacement[];
  readonly fairness: StartFairnessSummary;
}

interface NearestIndustry {
  id: number;
  typeId: string;
  distance: number;
}

interface NearestTown {
  id: number;
  name: string;
  distance: number;
}

interface Candidate extends StartAccess {
  readonly x: number;
  readonly y: number;
  readonly index: number;
  readonly height: number;
  readonly quality: number;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// True when a start may sit on this tile: whole-number land height above water and flat
// structure-buildable ground (slope 0, grade 0). Rejects water, shorelines and steep slopes.
export function isBuildableStartTile(
  heights: readonly number[],
  size: number,
  x: number,
  y: number,
): boolean {
  if (!Number.isInteger(size) || size < 1) return false;
  if (!Array.isArray(heights) || heights.length !== size * size) return false;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size) {
    return false;
  }
  const height = getTileHeight(heights, size, x, y);
  if (height === null || !Number.isInteger(height) || height <= SLOPE_RULES.waterHeight) {
    return false;
  }
  const slope = readTileSlope(heights, size, x, y);
  return slope !== null && slope.structureBuildable;
}

function nearestIndustry(
  industries: readonly StartIndustry[] | undefined,
  x: number,
  y: number,
): NearestIndustry | null {
  if (!Array.isArray(industries) || industries.length === 0) return null;
  let best: NearestIndustry | null = null;
  for (const industry of industries) {
    if (!isObj(industry) || !isFiniteCoord(industry.id) || typeof industry.typeId !== 'string') continue;
    const tiles =
      Array.isArray(industry.tiles) && industry.tiles.length > 0
        ? industry.tiles
        : [industry.tile];
    for (const tile of tiles) {
      if (!isObj(tile) || !isFiniteCoord(tile.x) || !isFiniteCoord(tile.y)) continue;
      const distance = Math.hypot(tile.x - x, tile.y - y);
      if (
        best === null ||
        distance < best.distance - 1e-9 ||
        (Math.abs(distance - best.distance) <= 1e-9 && industry.id < best.id)
      ) {
        best = { id: industry.id, typeId: industry.typeId, distance };
      }
    }
  }
  return best;
}

function nearestTown(
  towns: readonly StartTown[] | undefined,
  x: number,
  y: number,
): NearestTown | null {
  if (!Array.isArray(towns) || towns.length === 0) return null;
  let best: NearestTown | null = null;
  for (const town of towns) {
    if (!isObj(town) || !isFiniteCoord(town.id) || typeof town.name !== 'string') continue;
    const center = town.tile;
    if (!isObj(center) || !isFiniteCoord(center.x) || !isFiniteCoord(center.y)) continue;
    const distance = Math.hypot(center.x - x, center.y - y);
    if (
      best === null ||
      distance < best.distance - 1e-9 ||
      (Math.abs(distance - best.distance) <= 1e-9 && town.id < best.id)
    ) {
      best = { id: town.id, name: town.name, distance };
    }
  }
  return best;
}

function validateWorld(world: StartWorld): void {
  if (!isObj(world)) throw new TypeError('World is missing.');
  const size = world.mapSize;
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError('Map size must be a positive integer.');
  }
  if (!Array.isArray(world.heights) || world.heights.length !== size * size) {
    throw new Error('Heights must have mapSize * mapSize entries.');
  }
  if (world.industries !== undefined && !Array.isArray(world.industries)) {
    throw new TypeError('Industries must be an array when present.');
  }
  if (world.towns !== undefined && !Array.isArray(world.towns)) {
    throw new TypeError('Towns must be an array when present.');
  }
}

function readOptions(options: StartPlacementOptions): {
  companies: number;
  rivals: number;
  total: number;
  accessRadius: number;
  maxAccessDistance: number;
  minFlatLandTiles: number;
  minSeparation: number;
  fairnessFlatRatio: number;
  fairnessDistanceSpread: number;
} {
  if (typeof options !== 'object' || options === null) {
    throw new TypeError('Start placement options must be an object.');
  }
  const rules = START_PLACEMENT_RULES;
  const companies = options.companies ?? rules.defaultCompanies;
  const rivals = options.rivals ?? rules.defaultRivals;
  const accessRadius = options.accessRadius ?? rules.accessRadius;
  const maxAccessDistance = options.maxAccessDistance ?? rules.maxAccessDistance;
  const minFlatLandTiles = options.minFlatLandTiles ?? rules.minFlatLandTiles;
  const minSeparation = options.minSeparation ?? rules.minSeparation;
  const fairnessFlatRatio = options.fairnessFlatRatio ?? rules.fairnessFlatRatio;
  const fairnessDistanceSpread = options.fairnessDistanceSpread ?? rules.fairnessDistanceSpread;

  if (!Number.isInteger(companies) || companies < 0) {
    throw new RangeError('companies must be a non-negative integer.');
  }
  if (!Number.isInteger(rivals) || rivals < 0) {
    throw new RangeError('rivals must be a non-negative integer.');
  }
  const total = companies + rivals;
  if (total < 1) throw new RangeError('At least one company or rival start is required.');
  if (!Number.isInteger(accessRadius) || accessRadius < 1) {
    throw new RangeError('accessRadius must be a positive integer.');
  }
  if (!Number.isFinite(maxAccessDistance) || maxAccessDistance < 0) {
    throw new RangeError('maxAccessDistance must be zero or greater.');
  }
  if (!Number.isInteger(minFlatLandTiles) || minFlatLandTiles < 1) {
    throw new RangeError('minFlatLandTiles must be a positive integer.');
  }
  if (!Number.isFinite(minSeparation) || minSeparation < 0) {
    throw new RangeError('minSeparation must be zero or greater.');
  }
  if (!Number.isFinite(fairnessFlatRatio) || fairnessFlatRatio <= 0 || fairnessFlatRatio > 1) {
    throw new RangeError('fairnessFlatRatio must be greater than 0 and at most 1.');
  }
  if (!Number.isFinite(fairnessDistanceSpread) || fairnessDistanceSpread < 0) {
    throw new RangeError('fairnessDistanceSpread must be zero or greater.');
  }
  return {
    companies,
    rivals,
    total,
    accessRadius,
    maxAccessDistance,
    minFlatLandTiles,
    minSeparation,
    fairnessFlatRatio,
    fairnessDistanceSpread,
  };
}

function buildTileMask(world: StartWorld): {
  buildable: Uint8Array;
  prefix: Int32Array;
  occupied: Uint8Array;
} {
  const size = world.mapSize;
  const count = size * size;
  const buildable = new Uint8Array(count);
  const occupied = new Uint8Array(count);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (isBuildableStartTile(world.heights, size, x, y)) buildable[i] = 1;
    }
  }
  const markOccupied = (tile: unknown): void => {
    if (!isObj(tile) || !isFiniteCoord(tile.x) || !isFiniteCoord(tile.y)) return;
    const x = Math.trunc(tile.x);
    const y = Math.trunc(tile.y);
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    occupied[y * size + x] = 1;
  };
  for (const industry of world.industries ?? []) {
    if (!isObj(industry)) continue;
    if (Array.isArray(industry.tiles) && industry.tiles.length > 0) {
      for (const tile of industry.tiles) markOccupied(tile);
    } else {
      markOccupied(industry.tile);
    }
  }
  for (const town of world.towns ?? []) {
    if (!isObj(town)) continue;
    markOccupied(town.tile);
    if (Array.isArray(town.buildings)) {
      for (const building of town.buildings) if (isObj(building)) markOccupied(building.tile);
    }
  }
  const stride = size + 1;
  const prefix = new Int32Array(stride * stride);
  for (let y = 0; y < size; y++) {
    let row = 0;
    for (let x = 0; x < size; x++) {
      row += buildable[y * size + x]!;
      prefix[(y + 1) * stride + (x + 1)] = prefix[y * stride + (x + 1)]! + row;
    }
  }
  return { buildable, prefix, occupied };
}

function countSquare(
  prefix: Int32Array,
  size: number,
  cx: number,
  cy: number,
  radius: number,
): number {
  const stride = size + 1;
  const x0 = Math.max(0, cx - radius);
  const y0 = Math.max(0, cy - radius);
  const x1 = Math.min(size - 1, cx + radius);
  const y1 = Math.min(size - 1, cy + radius);
  return (
    prefix[(y1 + 1) * stride + (x1 + 1)]! -
    prefix[y0 * stride + (x1 + 1)]! -
    prefix[(y1 + 1) * stride + x0]! +
    prefix[y0 * stride + x0]!
  );
}

// Access metrics for one tile, or null when the tile cannot hold a start. Same definitions
// as placeFairStarts: square flat-land count, nearest industry footprint, nearest town center.
export function getStartAccess(
  world: StartWorld,
  tile: TileCoord,
  accessRadius: number = START_PLACEMENT_RULES.accessRadius,
): StartAccess | null {
  validateWorld(world);
  if (!isObj(tile) || !Number.isInteger(tile.x) || !Number.isInteger(tile.y)) return null;
  const size = world.mapSize;
  const radius =
    Number.isInteger(accessRadius) && accessRadius >= 1
      ? accessRadius
      : START_PLACEMENT_RULES.accessRadius;
  if (!isBuildableStartTile(world.heights, size, tile.x, tile.y)) return null;
  let flatLandTiles = 0;
  for (let oy = -radius; oy <= radius; oy++) {
    for (let ox = -radius; ox <= radius; ox++) {
      if (isBuildableStartTile(world.heights, size, tile.x + ox, tile.y + oy)) flatLandTiles++;
    }
  }
  const industry = nearestIndustry(world.industries, tile.x, tile.y);
  const town = nearestTown(world.towns, tile.x, tile.y);
  return Object.freeze({
    flatLandTiles,
    industryId: industry?.id ?? null,
    industryTypeId: industry?.typeId ?? null,
    industryDistance: industry?.distance ?? null,
    townId: town?.id ?? null,
    townName: town?.name ?? null,
    townDistance: town?.distance ?? null,
  });
}

function fairnessDeviation(candidate: Candidate, target: Candidate): number {
  let deviation =
    Math.abs(candidate.flatLandTiles - target.flatLandTiles) /
    Math.max(1, target.flatLandTiles);
  if (target.industryDistance !== null && candidate.industryDistance !== null) {
    deviation +=
      Math.abs(candidate.industryDistance - target.industryDistance) /
      Math.max(1, target.industryDistance);
  }
  if (target.townDistance !== null && candidate.townDistance !== null) {
    deviation +=
      Math.abs(candidate.townDistance - target.townDistance) /
      Math.max(1, target.townDistance);
  }
  return deviation;
}

function groupFairness(group: readonly Candidate[]): {
  flatRatio: number;
  industrySpread: number;
  townSpread: number;
} {
  const flatValues = group.map((candidate) => candidate.flatLandTiles);
  const minFlat = Math.min(...flatValues);
  const maxFlat = Math.max(...flatValues);
  const flatRatio = maxFlat > 0 ? minFlat / maxFlat : 1;
  const industryDistances = group
    .map((candidate) => candidate.industryDistance)
    .filter((value): value is number => value !== null);
  const townDistances = group
    .map((candidate) => candidate.townDistance)
    .filter((value): value is number => value !== null);
  const industrySpread =
    industryDistances.length > 0
      ? Math.max(...industryDistances) - Math.min(...industryDistances)
      : 0;
  const townSpread =
    townDistances.length > 0 ? Math.max(...townDistances) - Math.min(...townDistances) : 0;
  return { flatRatio, industrySpread, townSpread };
}

function groupIsFair(
  group: readonly Candidate[],
  opts: { fairnessFlatRatio: number; fairnessDistanceSpread: number },
): boolean {
  const metrics = groupFairness(group);
  return (
    metrics.flatRatio >= opts.fairnessFlatRatio - 1e-9 &&
    metrics.industrySpread <= opts.fairnessDistanceSpread + 1e-9 &&
    metrics.townSpread <= opts.fairnessDistanceSpread + 1e-9
  );
}

// Find a separated group of starts that stays inside the fairness limits. Anchors are
// tried from the best quality down; each partner minimizes access deviation from the
// anchor while the group stays fair.
function selectStartGroup(candidates: readonly Candidate[], opts: {
  total: number;
  minSeparation: number;
  fairnessFlatRatio: number;
  fairnessDistanceSpread: number;
}): Candidate[] | null {
  const sorted = candidates
    .slice()
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (let anchorIndex = 0; anchorIndex < sorted.length; anchorIndex++) {
    const anchor = sorted[anchorIndex]!;
    const group: Candidate[] = [anchor];
    let complete = true;
    while (group.length < opts.total) {
      let pick: Candidate | null = null;
      let bestDeviation = Number.POSITIVE_INFINITY;
      for (const candidate of sorted) {
        if (candidate.quality > anchor.quality + 1e-9) continue;
        if (group.some((member) => member.index === candidate.index)) continue;
        if (
          group.some(
            (member) =>
              Math.hypot(member.x - candidate.x, member.y - candidate.y) <
              opts.minSeparation - 1e-9,
          )
        ) {
          continue;
        }
        if (!groupIsFair([...group, candidate], opts)) continue;
        const deviation = fairnessDeviation(candidate, anchor);
        if (
          pick === null ||
          deviation < bestDeviation - 1e-9 ||
          (Math.abs(deviation - bestDeviation) <= 1e-9 &&
            (candidate.quality > pick.quality + 1e-9 ||
              (Math.abs(candidate.quality - pick.quality) <= 1e-9 &&
                candidate.index < pick.index)))
        ) {
          pick = candidate;
          bestDeviation = deviation;
        }
      }
      if (pick === null) {
        complete = false;
        break;
      }
      group.push(pick);
    }
    if (complete) return group;
  }
  return null;
}

export function placeFairStarts(
  world: StartWorld,
  options: StartPlacementOptions = {},
): FairStartPlan {
  validateWorld(world);
  const opts = readOptions(options);
  const size = world.mapSize;
  const { buildable, prefix, occupied } = buildTileMask(world);
  const hasIndustries = Array.isArray(world.industries) && world.industries.length > 0;
  const hasTowns = Array.isArray(world.towns) && world.towns.length > 0;

  const candidates: Candidate[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (buildable[i] !== 1 || occupied[i] === 1) continue;
      const flatLandTiles = countSquare(prefix, size, x, y, opts.accessRadius);
      if (flatLandTiles < opts.minFlatLandTiles) continue;
      const industry = nearestIndustry(world.industries, x, y);
      if (hasIndustries) {
        if (industry === null || industry.distance > opts.maxAccessDistance + 1e-9) continue;
      }
      const town = nearestTown(world.towns, x, y);
      if (hasTowns) {
        if (town === null || town.distance > opts.maxAccessDistance + 1e-9) continue;
      }
      const height = getTileHeight(world.heights, size, x, y) ?? 0;
      const industryDistance = industry?.distance ?? null;
      const townDistance = town?.distance ?? null;
      const quality = flatLandTiles * 2 - (industryDistance ?? 0) - (townDistance ?? 0);
      candidates.push({
        x,
        y,
        index: i,
        height,
        flatLandTiles,
        industryId: industry?.id ?? null,
        industryTypeId: industry?.typeId ?? null,
        industryDistance,
        townId: town?.id ?? null,
        townName: town?.name ?? null,
        townDistance,
        quality,
      });
    }
  }

  if (candidates.length < opts.total) {
    throw new Error(
      `Not enough fair start sites: found ${candidates.length}, need ${opts.total}.`,
    );
  }

  const chosen = selectStartGroup(candidates, opts);
  if (chosen === null) {
    const separationBlocked = opts.total > 1 && candidates.some((candidate) =>
      candidates.some(
        (other) =>
          other.index !== candidate.index &&
          Math.hypot(other.x - candidate.x, other.y - candidate.y) >= opts.minSeparation - 1e-9,
      ),
    );
    throw new Error(
      separationBlocked
        ? `Could not place ${opts.total} fair starts within the separation and fairness limits.`
        : `Could not place fair start 2 with separation ${opts.minSeparation}.`,
    );
  }

  const starts: FairStartPlacement[] = [];
  for (let slot = 0; slot < chosen.length; slot++) {
    const pick = chosen[slot]!;
    const kind: StartKind = slot < opts.companies ? 'company' : 'rival';
    const name =
      kind === 'company' ? `Company ${slot + 1}` : `Rival ${slot - opts.companies + 1}`;
    starts.push(
      Object.freeze({
        id: slot + 1,
        kind,
        name,
        tile: Object.freeze({ x: pick.x, y: pick.y }),
        height: pick.height,
        flatLandTiles: pick.flatLandTiles,
        industryId: pick.industryId,
        industryTypeId: pick.industryTypeId,
        industryDistance: pick.industryDistance,
        townId: pick.townId,
        townName: pick.townName,
        townDistance: pick.townDistance,
        quality: pick.quality,
      }),
    );
  }

  const flatValues = starts.map((start) => start.flatLandTiles);
  const minFlat = Math.min(...flatValues);
  const maxFlat = Math.max(...flatValues);
  const flatLandRatio = maxFlat > 0 ? minFlat / maxFlat : 1;
  const industryDistances = starts
    .map((start) => start.industryDistance)
    .filter((value): value is number => value !== null);
  const townDistances = starts
    .map((start) => start.townDistance)
    .filter((value): value is number => value !== null);
  const industryMin = industryDistances.length > 0 ? Math.min(...industryDistances) : 0;
  const industryMax = industryDistances.length > 0 ? Math.max(...industryDistances) : 0;
  const townMin = townDistances.length > 0 ? Math.min(...townDistances) : 0;
  const townMax = townDistances.length > 0 ? Math.max(...townDistances) : 0;
  let minimumPairDistance = 0;
  if (starts.length >= 2) {
    minimumPairDistance = Number.POSITIVE_INFINITY;
    for (let a = 0; a < starts.length; a++) {
      for (let b = a + 1; b < starts.length; b++) {
        const first = starts[a]!;
        const second = starts[b]!;
        const distance = Math.hypot(
          first.tile.x - second.tile.x,
          first.tile.y - second.tile.y,
        );
        if (distance < minimumPairDistance) minimumPairDistance = distance;
      }
    }
  }
  const industryDistanceSpread = industryMax - industryMin;
  const townDistanceSpread = townMax - townMin;
  const fair =
    flatLandRatio >= opts.fairnessFlatRatio - 1e-9 &&
    industryDistanceSpread <= opts.fairnessDistanceSpread + 1e-9 &&
    townDistanceSpread <= opts.fairnessDistanceSpread + 1e-9 &&
    (starts.length < 2 || minimumPairDistance >= opts.minSeparation - 1e-9);

  const seed = isFiniteCoord(world.seed) ? Math.trunc(world.seed) : 1;
  return Object.freeze({
    mapSize: size,
    seed,
    companies: opts.companies,
    rivals: opts.rivals,
    accessRadius: opts.accessRadius,
    minSeparation: opts.minSeparation,
    starts: Object.freeze(starts),
    fairness: Object.freeze({
      flatLandRatio,
      minFlatLandTiles: minFlat,
      maxFlatLandTiles: maxFlat,
      industryDistanceSpread,
      maxIndustryDistance: industryMax,
      townDistanceSpread,
      maxTownDistance: townMax,
      minimumPairDistance,
      fair,
    }),
  });
}
