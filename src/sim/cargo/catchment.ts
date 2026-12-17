// Catchment and station coverage for stops of all kinds.
// Plain TypeScript, no Three.js. All results are plain JSON data.
//
// A stop covers:
// 1. Its own tiles and every tile within the stop radius of them (Manhattan distance).
//    The radius is 4 tiles for one bay and grows by 1 tile per extra bay.
// 2. Road-connected tiles: from each access road tile, every road tile up to the road
//    reach (twice the radius) and the tiles next to those road tiles. A truck stop uses the
//    road tile in front of it (its entry tile). Rail stations, docks and airports use any
//    road tile next to their footprint. A stop with no access road has local radius coverage
//    only. A gap in the road stops the road walk.
// 3. Hub coverage: stops within 4 tiles of each other (closest tiles, Manhattan distance)
//    belong to one group. A group with at least two stop kinds is a hub: it covers the
//    union of its member catchments and the company-owned cargo lots held at its member
//    stops (the shared hub store). Hub membership comes from stop positions only.
//
// Distances in CoveredTile: 0 on a stop tile, 1..radius for the local radius (Manhattan
// steps from the nearest stop tile) and 1..roadReach for the road walk (the access road
// tile is step 1, each road step adds 1, and a tile next to a road tile takes that road
// tile's step). If a tile is covered more than once, the smallest distance wins; on a tie
// the order stop > road > radius picks the source.

import { getOrientation } from '../../data/orientation';
import type { CargoLot, Stop, StopId, StopKind } from '../fleet/types';
import type { IndustryState, TileCoord, TownState } from '../types';

export interface CatchmentRules {
  /** Local radius in tiles for a stop with one bay. */
  baseRadius: number;
  /** Extra local radius in tiles for each bay above one. */
  radiusPerExtraBay: number;
  /** Road reach as a multiple of the local radius. */
  roadReachMultiplier: number;
  /** Stops this many tiles apart or less belong to the same hub group. */
  hubLinkDistance: number;
}

export const CATCHMENT_RULES: CatchmentRules = {
  baseRadius: 4,
  radiusPerExtraBay: 1,
  roadReachMultiplier: 2,
  hubLinkDistance: 4,
};

export type CatchmentSource = 'stop' | 'radius' | 'road';

export interface CoveredTile {
  x: number;
  y: number;
  /** Smallest distance to the stop: 0 on a stop tile, 1..roadReach otherwise. */
  distance: number;
  /** How the tile is covered. */
  via: CatchmentSource;
}

export interface CatchmentWorld {
  mapSize: number;
  /** Length mapSize * mapSize. true means a road tile. */
  roads: readonly boolean[];
}

export interface StopCatchment {
  stopId: StopId;
  kind: StopKind;
  bays: number;
  /** Local radius in tiles. */
  radius: number;
  /** Road steps covered from an access road tile. */
  roadReach: number;
  /** True when at least one access tile is a road the stop can reach. */
  roadConnected: boolean;
  /** Road tiles where road coverage starts, in scan order. */
  accessTiles: TileCoord[];
  /** Every covered tile, once, sorted by y then x. */
  tiles: CoveredTile[];
}

export interface StopCoverage {
  catchment: StopCatchment;
  /** Ids of industries with at least one tile in the catchment, ascending. */
  industryIds: number[];
  /** Ids of towns with at least one building tile in the catchment, ascending. */
  townIds: number[];
}

export interface StopHub {
  /** Member stop ids in stop list order. */
  stopIds: StopId[];
  /** Distinct stop kinds in the hub, in member order. */
  kinds: StopKind[];
  /** Union of member catchments, once per tile, sorted by y then x. */
  tiles: CoveredTile[];
  /** Company-owned hub store lots held at member stops, in lot list order. */
  storeLots: CargoLot[];
  /** Whole cargo units in the hub store, summed by cargo id. */
  store: Record<string, number>;
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const VIA_PRIORITY: Readonly<Record<CatchmentSource, number>> = {
  stop: 0,
  road: 1,
  radius: 2,
};

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

function isPositiveInt(value: number): boolean {
  return Number.isInteger(value) && value >= 1;
}

function assertWorld(world: CatchmentWorld): void {
  if (!world || typeof world !== 'object') throw new Error('Catchment world is missing.');
  if (!isPositiveInt(world.mapSize)) {
    throw new Error('Catchment map size must be a positive whole number.');
  }
  if (!Array.isArray(world.roads) || world.roads.length !== world.mapSize * world.mapSize) {
    throw new Error('Catchment roads must cover every map tile.');
  }
}

function assertBays(bays: number): void {
  if (!isPositiveInt(bays)) {
    throw new Error('Stop bays must be a whole number that is at least 1.');
  }
}

/** Local radius in tiles for a stop with this many bays. */
export function catchmentRadius(bays: number): number {
  assertBays(bays);
  return CATCHMENT_RULES.baseRadius + (bays - 1) * CATCHMENT_RULES.radiusPerExtraBay;
}

/** Road steps covered from an access road tile for a stop with this many bays. */
export function stopRoadReach(bays: number): number {
  return catchmentRadius(bays) * CATCHMENT_RULES.roadReachMultiplier;
}

/**
 * Tiles where road coverage can start, in scan order.
 * A truck stop uses the entry tile in front of it. Other stop kinds use every tile
 * next to their footprint.
 */
export function stopAccessTiles(stop: Stop, world: CatchmentWorld): TileCoord[] {
  assertWorld(world);
  const size = world.mapSize;
  const seen = new Set<string>();
  const tiles: TileCoord[] = [];
  const add = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const key = tileKey(x, y);
    if (seen.has(key)) return;
    seen.add(key);
    tiles.push({ x, y });
  };
  if (stop.kind === 'truck_stop') {
    const direction = getOrientation(stop.orientation);
    add(stop.tile.x + direction.dx, stop.tile.y + direction.dy);
  } else {
    for (const tile of stop.tiles) {
      for (const [dx, dy] of NEIGHBOURS) add(tile.x + dx, tile.y + dy);
    }
  }
  tiles.sort((a, b) => a.y - b.y || a.x - b.x);
  return tiles;
}

/** Coverage of one stop: local radius plus road-connected tiles. */
export function computeCatchment(stop: Stop, world: CatchmentWorld): StopCatchment {
  assertWorld(world);
  if (!stop || typeof stop !== 'object') throw new Error('Stop is missing.');
  assertBays(stop.bays);
  if (!Array.isArray(stop.tiles) || stop.tiles.length === 0) {
    throw new Error('Stop must cover at least one tile.');
  }

  const size = world.mapSize;
  const radius = catchmentRadius(stop.bays);
  const roadReach = stopRoadReach(stop.bays);
  const inBounds = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size;
  const covered = new Map<string, CoveredTile>();
  const offer = (x: number, y: number, distance: number, via: CatchmentSource): void => {
    if (!inBounds(x, y)) return;
    const key = tileKey(x, y);
    const current = covered.get(key);
    if (
      !current ||
      distance < current.distance ||
      (distance === current.distance && VIA_PRIORITY[via] < VIA_PRIORITY[current.via])
    ) {
      covered.set(key, { x, y, distance, via });
    }
  };

  // 1. Local radius around every stop tile.
  for (const tile of stop.tiles) {
    offer(tile.x, tile.y, 0, 'stop');
    for (let dy = -radius; dy <= radius; dy++) {
      const rest = radius - Math.abs(dy);
      for (let dx = -rest; dx <= rest; dx++) {
        const distance = Math.abs(dx) + Math.abs(dy);
        if (distance === 0) continue;
        offer(tile.x + dx, tile.y + dy, distance, 'radius');
      }
    }
  }

  // 2. Road walk over connected road tiles from the access road tiles.
  const candidates = stopAccessTiles(stop, world);
  const accessTiles = candidates.filter((tile) => world.roads[tile.y * size + tile.x]);
  if (accessTiles.length > 0) {
    const steps = new Map<string, number>();
    const queue: TileCoord[] = [];
    for (const tile of accessTiles) {
      const key = tileKey(tile.x, tile.y);
      if (steps.has(key)) continue;
      steps.set(key, 1);
      queue.push({ x: tile.x, y: tile.y });
    }
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      const step = steps.get(tileKey(cur.x, cur.y)) as number;
      offer(cur.x, cur.y, step, 'road');
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (!inBounds(nx, ny)) continue;
        if (world.roads[ny * size + nx]) continue;
        offer(nx, ny, step, 'road');
      }
      if (step >= roadReach) continue;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (!inBounds(nx, ny)) continue;
        const nextIndex = ny * size + nx;
        if (!world.roads[nextIndex]) continue;
        const key = tileKey(nx, ny);
        if (steps.has(key)) continue;
        steps.set(key, step + 1);
        queue.push({ x: nx, y: ny });
      }
    }
  }

  const tiles = [...covered.values()].sort((a, b) => a.y - b.y || a.x - b.x);
  return {
    stopId: stop.id,
    kind: stop.kind,
    bays: stop.bays,
    radius,
    roadReach,
    roadConnected: accessTiles.length > 0,
    accessTiles,
    tiles,
  };
}

/** The coverage entry for a tile, or null when the tile is outside the catchment. */
export function coveredTileAt(
  catchment: Pick<StopCatchment, 'tiles'>,
  x: number,
  y: number,
): CoveredTile | null {
  return catchment.tiles.find((tile) => tile.x === x && tile.y === y) ?? null;
}

function tilesCover(catchment: Pick<StopCatchment, 'tiles'>, tiles: readonly TileCoord[]): boolean {
  return tiles.some((tile) => coveredTileAt(catchment, tile.x, tile.y) !== null);
}

/** True when any tile of the industry is in the stop catchment. */
export function stopServesIndustry(
  catchment: Pick<StopCatchment, 'tiles'>,
  industry: Pick<IndustryState, 'id' | 'tiles'>,
): boolean {
  return tilesCover(catchment, industry.tiles);
}

/** True when any building tile of the town is in the stop catchment. */
export function stopServesTown(
  catchment: Pick<StopCatchment, 'tiles'>,
  town: Pick<TownState, 'id' | 'buildings'>,
): boolean {
  return tilesCover(
    catchment,
    town.buildings.map((building) => building.tile),
  );
}

/** Ids of industries the stop serves, ascending. */
export function servedIndustries(
  catchment: Pick<StopCatchment, 'tiles'>,
  industries: readonly Pick<IndustryState, 'id' | 'tiles'>[],
): number[] {
  return industries
    .filter((industry) => stopServesIndustry(catchment, industry))
    .map((industry) => industry.id)
    .sort((a, b) => a - b);
}

/** Ids of towns the stop serves, ascending. */
export function servedTowns(
  catchment: Pick<StopCatchment, 'tiles'>,
  towns: readonly Pick<TownState, 'id' | 'buildings'>[],
): number[] {
  return towns
    .filter((town) => stopServesTown(catchment, town))
    .map((town) => town.id)
    .sort((a, b) => a - b);
}

/** Catchment plus the industries and towns one stop serves. */
export function computeStopCoverage(
  stop: Stop,
  world: CatchmentWorld,
  industries: readonly Pick<IndustryState, 'id' | 'tiles'>[],
  towns: readonly Pick<TownState, 'id' | 'buildings'>[],
): StopCoverage {
  const catchment = computeCatchment(stop, world);
  return {
    catchment,
    industryIds: servedIndustries(catchment, industries),
    townIds: servedTowns(catchment, towns),
  };
}

/** Tiles covered by both catchments, in scan order. */
export function catchmentOverlap(
  a: Pick<StopCatchment, 'tiles'>,
  b: Pick<StopCatchment, 'tiles'>,
): TileCoord[] {
  const inB = new Set(b.tiles.map((tile) => tileKey(tile.x, tile.y)));
  return a.tiles
    .filter((tile) => inB.has(tileKey(tile.x, tile.y)))
    .map((tile) => ({ x: tile.x, y: tile.y }));
}

/** Smallest Manhattan distance between any tile of one stop and any tile of another. */
export function stopDistance(a: Pick<Stop, 'tiles'>, b: Pick<Stop, 'tiles'>): number {
  let best = Infinity;
  for (const ta of a.tiles) {
    for (const tb of b.tiles) {
      const distance = Math.abs(ta.x - tb.x) + Math.abs(ta.y - tb.y);
      if (distance < best) best = distance;
    }
  }
  return best;
}

/**
 * Hub groups for a list of stops of any kind.
 * Stops within hubLinkDistance tiles of each other form one group. A group becomes a hub
 * when it holds at least two stop kinds; member catchments and company-owned hub store
 * lots are merged into the hub. Hubs are ordered by their first stop in the input list.
 */
export function findStopHubs(
  stops: readonly Stop[],
  world: CatchmentWorld,
  lots: readonly CargoLot[] = [],
): StopHub[] {
  assertWorld(world);
  if (!Array.isArray(stops)) throw new Error('Stops must be a list.');
  if (!Array.isArray(lots)) throw new Error('Cargo lots must be a list.');

  const catchments = stops.map((stop) => computeCatchment(stop, world));
  const parent = stops.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root];
    let cur = index;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  const union = (a: number, b: number): void => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return;
    if (rootA < rootB) parent[rootB] = rootA;
    else parent[rootA] = rootB;
  };

  for (let i = 0; i < stops.length; i++) {
    for (let j = i + 1; j < stops.length; j++) {
      if (stopDistance(stops[i], stops[j]) <= CATCHMENT_RULES.hubLinkDistance) union(i, j);
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < stops.length; i++) {
    const root = find(i);
    const members = groups.get(root) ?? [];
    members.push(i);
    groups.set(root, members);
  }

  const hubs: StopHub[] = [];
  for (const indices of [...groups.values()].sort((a, b) => a[0] - b[0])) {
    const members = indices.map((index) => stops[index]);
    const kinds: StopKind[] = [];
    for (const stop of members) {
      if (!kinds.includes(stop.kind)) kinds.push(stop.kind);
    }
    if (kinds.length < 2) continue;

    const covered = new Map<string, CoveredTile>();
    for (const index of indices) {
      for (const tile of catchments[index].tiles) {
        const key = tileKey(tile.x, tile.y);
        const current = covered.get(key);
        if (
          !current ||
          tile.distance < current.distance ||
          (tile.distance === current.distance &&
            VIA_PRIORITY[tile.via] < VIA_PRIORITY[current.via])
        ) {
          covered.set(key, { x: tile.x, y: tile.y, distance: tile.distance, via: tile.via });
        }
      }
    }
    const tiles = [...covered.values()].sort((a, b) => a.y - b.y || a.x - b.x);

    const stopIds = members.map((stop) => stop.id);
    const memberIds = new Set(stopIds);
    const storeLots = lots.filter(
      (lot) =>
        lot.stopId !== null && memberIds.has(lot.stopId) && lot.ownerCompanyId !== null,
    );
    const store: Record<string, number> = {};
    for (const lot of storeLots) {
      store[lot.cargoId] = (store[lot.cargoId] ?? 0) + lot.amount;
    }
    hubs.push({ stopIds, kinds, tiles, storeLots, store });
  }
  return hubs;
}

/** The hub that holds this stop, or null when the stop is not in a hub. */
export function hubForStop(stopId: StopId, hubs: readonly StopHub[]): StopHub | null {
  return hubs.find((hub) => hub.stopIds.includes(stopId)) ?? null;
}

/** True when any tile of the industry is in the hub catchment. */
export function hubServesIndustry(
  hub: Pick<StopHub, 'tiles'>,
  industry: Pick<IndustryState, 'id' | 'tiles'>,
): boolean {
  return tilesCover(hub, industry.tiles);
}

/** True when any building tile of the town is in the hub catchment. */
export function hubServesTown(
  hub: Pick<StopHub, 'tiles'>,
  town: Pick<TownState, 'id' | 'buildings'>,
): boolean {
  return tilesCover(
    hub,
    town.buildings.map((building) => building.tile),
  );
}
