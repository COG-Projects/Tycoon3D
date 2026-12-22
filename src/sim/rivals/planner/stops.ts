// Stop site searches with catchment and placement checks for the rival planner.

import { getOrientation, type Orientation } from '../../../data/orientation';
import {
  CATCHMENT_RULES,
  catchmentRadius,
  computeCatchment,
  stopServesIndustry,
  stopServesTown,
  type StopCatchment,
} from '../../cargo/catchment';
import type { Stop, StopKind } from '../../fleet/types';
import type { TileCoord } from '../../types';
import { checkRoadBuild, checkStructureBuild } from '../../world/slopes';
import { inBounds, isFreeLand, waterDepths } from './context';
import {
  NEIGHBOR_OFFSETS,
  PLANNER_RULES,
  clamp,
  compareTiles,
  copyTile,
  minManhattanToTiles,
  type PlannerContext,
  type StopLookup,
  type StopSite,
  type Target,
} from './model';

function servesTarget(catchment: StopCatchment, target: Target): boolean {
  if (target.kind === 'industry' && target.industry) {
    return stopServesIndustry(catchment, target.industry);
  }
  if (target.kind === 'town' && target.town) {
    return stopServesTown(catchment, target.town);
  }
  return false;
}

function makeStop(
  kind: StopKind,
  name: string,
  tile: TileCoord,
  tiles: TileCoord[],
  orientation: Orientation,
  target: Target,
  bays = 1,
): Stop {
  return {
    id: 0,
    kind,
    name,
    tile: copyTile(tile),
    orientation,
    tiles: tiles.map(copyTile),
    bays,
    industryId: target.kind === 'industry' ? target.id : null,
  };
}

function minManhattanBetweenTiles(a: readonly TileCoord[], b: readonly TileCoord[]): number {
  let best = Infinity;
  for (const tile of a) {
    const distance = minManhattanToTiles(tile.x, tile.y, b);
    if (distance < best) best = distance;
  }
  return best;
}

export function truckStopSites(target: Target, ctx: PlannerContext): StopLookup {
  const cached = ctx.truckStopCache.get(target.key);
  if (cached) return cached;
  const failure = {
    reason: 'catchment' as const,
    detail: `No truck stop with a valid catchment serves ${target.name}.`,
  };
  const radius = CATCHMENT_RULES.baseRadius;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const tile of target.tiles) {
    minX = Math.min(minX, tile.x - radius);
    maxX = Math.max(maxX, tile.x + radius);
    minY = Math.min(minY, tile.y - radius);
    maxY = Math.max(maxY, tile.y + radius);
  }
  minX = Math.max(0, minX);
  maxX = Math.min(ctx.mapSize - 1, maxX);
  minY = Math.max(0, minY);
  maxY = Math.min(ctx.mapSize - 1, maxY);

  const raw: Array<{ x: number; y: number; orientation: Orientation; distance: number }> = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!isFreeLand(ctx, x, y)) continue;
      const distance = minManhattanToTiles(x, y, target.tiles);
      if (distance > radius) continue;
      for (const orientation of [0, 1, 2, 3] as const) {
        const direction = getOrientation(orientation);
        const ex = x + direction.dx;
        const ey = y + direction.dy;
        if (!ctx.graph.hasRoad(ex, ey)) continue;
        raw.push({ x, y, orientation, distance });
      }
    }
  }
  raw.sort(
    (a, b) =>
      a.distance - b.distance || a.y - b.y || a.x - b.x || a.orientation - b.orientation,
  );

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const tile = { x: item.x, y: item.y };
    const direction = getOrientation(item.orientation);
    const routeTile = { x: item.x + direction.dx, y: item.y + direction.dy };
    const stop = makeStop(
      'truck_stop',
      `${target.name} Truck Stop`,
      tile,
      [tile],
      item.orientation,
      target,
    );
    const catchment = computeCatchment(stop, ctx.world);
    if (!catchment.roadConnected) continue;
    if (!servesTarget(catchment, target)) continue;
    sites.push({
      stop,
      routeTile: copyTile(routeTile),
      roadConnected: catchment.roadConnected,
      tier: 0,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.truckStopCache.set(target.key, result);
  return result;
}

const RAIL_STATION_ORIENTATIONS: ReadonlyArray<{ width: number; height: number; orientation: Orientation }> = [
  { width: 3, height: 1, orientation: 0 },
  { width: 1, height: 3, orientation: 1 },
];

export function railStationSites(target: Target, ctx: PlannerContext): StopLookup {
  const cached = ctx.railStationCache.get(target.key);
  if (cached) return cached;
  const radius = CATCHMENT_RULES.baseRadius;
  const failure = {
    reason: 'placement' as const,
    detail: `No buildable 1x3 rail station with track access serves ${target.name}.`,
  };
  let minTX = Infinity;
  let maxTX = -Infinity;
  let minTY = Infinity;
  let maxTY = -Infinity;
  for (const tile of target.tiles) {
    minTX = Math.min(minTX, tile.x);
    maxTX = Math.max(maxTX, tile.x);
    minTY = Math.min(minTY, tile.y);
    maxTY = Math.max(maxTY, tile.y);
  }
  const minAnchorX = Math.max(0, minTX - radius - 2);
  const maxAnchorX = Math.min(ctx.mapSize - 1, maxTX + radius);
  const minAnchorY = Math.max(0, minTY - radius - 2);
  const maxAnchorY = Math.min(ctx.mapSize - 1, maxTY + radius);
  const raw: Array<{
    x: number;
    y: number;
    tiles: TileCoord[];
    trackTile: TileCoord;
    distance: number;
    orientation: Orientation;
  }> = [];
  for (let y = minAnchorY; y <= maxAnchorY; y++) {
    for (let x = minAnchorX; x <= maxAnchorX; x++) {
      for (const shape of RAIL_STATION_ORIENTATIONS) {
        if (x + shape.width - 1 >= ctx.mapSize || y + shape.height - 1 >= ctx.mapSize) continue;
        const tiles: TileCoord[] = [];
        let buildable = true;
        for (let dy = 0; dy < shape.height && buildable; dy++) {
          for (let dx = 0; dx < shape.width; dx++) {
            const tx = x + dx;
            const ty = y + dy;
            if (!isFreeLand(ctx, tx, ty)) {
              buildable = false;
              break;
            }
            if (!checkStructureBuild(ctx.heights, ctx.mapSize, tx, ty).ok) {
              buildable = false;
              break;
            }
            tiles.push({ x: tx, y: ty });
          }
        }
        if (!buildable) continue;
        const distance = minManhattanBetweenTiles(tiles, target.tiles);
        if (distance > radius) continue;
        const footprintKeys = new Set(tiles.map((tile) => `${tile.x},${tile.y}`));
        const trackCandidates: TileCoord[] = [];
        for (const tile of tiles) {
          for (const [dx, dy] of NEIGHBOR_OFFSETS) {
            const tx = tile.x + dx;
            const ty = tile.y + dy;
            if (!inBounds(ctx, tx, ty)) continue;
            if (footprintKeys.has(`${tx},${ty}`)) continue;
            if (!isFreeLand(ctx, tx, ty)) continue;
            if (!checkRoadBuild(ctx.heights, ctx.mapSize, tx, ty).ok) continue;
            trackCandidates.push({ x: tx, y: ty });
          }
        }
        if (trackCandidates.length === 0) continue;
        trackCandidates.sort(
          (a, b) =>
            minManhattanToTiles(a.x, a.y, target.tiles) -
              minManhattanToTiles(b.x, b.y, target.tiles) ||
            compareTiles(a, b),
        );
        raw.push({
          x,
          y,
          tiles,
          trackTile: trackCandidates[0],
          distance,
          orientation: shape.orientation,
        });
      }
    }
  }
  raw.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.y - b.y ||
      a.x - b.x ||
      a.orientation - b.orientation ||
      compareTiles(a.trackTile, b.trackTile),
  );

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const anchor = { x: item.x, y: item.y };
    const stop = makeStop(
      'rail_station',
      `${target.name} Rail Station`,
      anchor,
      item.tiles,
      item.orientation,
      target,
    );
    const catchment = computeCatchment(stop, ctx.world);
    if (!servesTarget(catchment, target)) continue;
    sites.push({
      stop,
      routeTile: copyTile(item.trackTile),
      roadConnected: catchment.roadConnected,
      tier: 0,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.railStationCache.set(target.key, result);
  return result;
}

function findWaterAccessFromTiles(
  ctx: PlannerContext,
  footprint: readonly TileCoord[],
  draft: number,
): TileCoord | null {
  const depths = waterDepths(ctx);
  const maxDistance = draft === 0 ? 1 : draft + 1;
  let best: { tile: TileCoord; distance: number } | null = null;
  for (const base of footprint) {
    for (let dy = -maxDistance; dy <= maxDistance; dy++) {
      const rest = maxDistance - Math.abs(dy);
      for (let dx = -rest; dx <= rest; dx++) {
        const distance = Math.abs(dx) + Math.abs(dy);
        if (distance === 0 || distance > maxDistance) continue;
        const x = base.x + dx;
        const y = base.y + dy;
        if (!inBounds(ctx, x, y)) continue;
        const index = y * ctx.mapSize + x;
        if (ctx.heights[index] > 0) continue;
        if (depths[index] < draft) continue;
        if (
          !best ||
          distance < best.distance ||
          (distance === best.distance &&
            (y < best.tile.y || (y === best.tile.y && x < best.tile.x)))
        ) {
          best = { tile: { x, y }, distance };
        }
      }
    }
  }
  return best ? best.tile : null;
}

function footprintTouchesWater(ctx: PlannerContext, tiles: readonly TileCoord[]): boolean {
  for (const tile of tiles) {
    for (const [dx, dy] of NEIGHBOR_OFFSETS) {
      const nx = tile.x + dx;
      const ny = tile.y + dy;
      if (!inBounds(ctx, nx, ny)) continue;
      if (ctx.heights[ny * ctx.mapSize + nx] <= 0) return true;
    }
  }
  return false;
}

export function dockSites(target: Target, draft: number, ctx: PlannerContext): StopLookup {
  const tier = clamp(Math.floor(draft), 0, 2);
  const key = `${target.key}@${draft}`;
  const cached = ctx.dockCache.get(key);
  if (cached) return cached;
  const size = PLANNER_RULES.dockFootprintSizes[tier] ?? 1;
  const bays = PLANNER_RULES.dockBays[tier] ?? 1;
  const radius = Math.max(CATCHMENT_RULES.baseRadius, catchmentRadius(bays));
  const failure = {
    reason: 'placement' as const,
    detail: `No water-adjacent dock footprint with draft ${tier} water access serves ${target.name}.`,
  };
  let minTX = Infinity;
  let maxTX = -Infinity;
  let minTY = Infinity;
  let maxTY = -Infinity;
  for (const tile of target.tiles) {
    minTX = Math.min(minTX, tile.x);
    maxTX = Math.max(maxTX, tile.x);
    minTY = Math.min(minTY, tile.y);
    maxTY = Math.max(maxTY, tile.y);
  }
  const minAnchorX = Math.max(0, minTX - radius - (size - 1));
  const maxAnchorX = Math.min(ctx.mapSize - size, maxTX + radius);
  const minAnchorY = Math.max(0, minTY - radius - (size - 1));
  const maxAnchorY = Math.min(ctx.mapSize - size, maxTY + radius);
  const raw: Array<{
    x: number;
    y: number;
    tiles: TileCoord[];
    distance: number;
    access: TileCoord;
  }> = [];
  for (let y = minAnchorY; y <= maxAnchorY; y++) {
    for (let x = minAnchorX; x <= maxAnchorX; x++) {
      const tiles: TileCoord[] = [];
      let ok = true;
      for (let dy = 0; dy < size && ok; dy++) {
        for (let dx = 0; dx < size; dx++) {
          const tx = x + dx;
          const ty = y + dy;
          if (!isFreeLand(ctx, tx, ty)) {
            ok = false;
            break;
          }
          tiles.push({ x: tx, y: ty });
        }
      }
      if (!ok) continue;
      if (!footprintTouchesWater(ctx, tiles)) continue;
      const distance = minManhattanBetweenTiles(tiles, target.tiles);
      if (distance > radius) continue;
      const access = findWaterAccessFromTiles(ctx, tiles, tier);
      if (!access) continue;
      raw.push({ x, y, tiles, distance, access });
    }
  }
  raw.sort(
    (a, b) =>
      a.distance - b.distance ||
      a.y - b.y ||
      a.x - b.x ||
      compareTiles(a.access, b.access),
  );

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const anchor = { x: item.x, y: item.y };
    const stop = makeStop(
      'dock',
      `${target.name} Dock`,
      anchor,
      item.tiles,
      0,
      target,
      bays,
    );
    const catchment = computeCatchment(stop, ctx.world);
    if (!servesTarget(catchment, target)) continue;
    sites.push({
      stop,
      routeTile: copyTile(item.access),
      roadConnected: catchment.roadConnected,
      tier,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.dockCache.set(key, result);
  return result;
}

export function airportSites(target: Target, tier: number, ctx: PlannerContext): StopLookup {
  const key = `${target.key}@${tier}`;
  const cached = ctx.airportCache.get(key);
  if (cached) return cached;
  const size = PLANNER_RULES.airportFootprintSizes[tier] ?? 3;
  const bays = PLANNER_RULES.airportBays[tier] ?? 1;
  const radius = Math.max(CATCHMENT_RULES.baseRadius, catchmentRadius(bays));
  const failure = {
    reason: 'placement' as const,
    detail: `No buildable ${size}x${size} airport footprint serves ${target.name}.`,
  };

  let minTX = Infinity;
  let maxTX = -Infinity;
  let minTY = Infinity;
  let maxTY = -Infinity;
  for (const tile of target.tiles) {
    minTX = Math.min(minTX, tile.x);
    maxTX = Math.max(maxTX, tile.x);
    minTY = Math.min(minTY, tile.y);
    maxTY = Math.max(maxTY, tile.y);
  }
  const minAnchorX = Math.max(0, minTX - radius - (size - 1));
  const maxAnchorX = Math.min(ctx.mapSize - size, maxTX + radius);
  const minAnchorY = Math.max(0, minTY - radius - (size - 1));
  const maxAnchorY = Math.min(ctx.mapSize - size, maxTY + radius);

  const raw: Array<{ x: number; y: number; distance: number }> = [];
  for (let y = minAnchorY; y <= maxAnchorY; y++) {
    for (let x = minAnchorX; x <= maxAnchorX; x++) {
      let ok = true;
      let minHeight = Infinity;
      let maxHeight = -Infinity;
      let distance = Infinity;
      for (let dy = 0; dy < size && ok; dy++) {
        for (let dx = 0; dx < size; dx++) {
          const tx = x + dx;
          const ty = y + dy;
          const index = ty * ctx.mapSize + tx;
          if (ctx.heights[index] <= 0 || ctx.occupied[index] || ctx.roads[index]) {
            ok = false;
            break;
          }
          if (!checkRoadBuild(ctx.heights, ctx.mapSize, tx, ty).ok) {
            ok = false;
            break;
          }
          const height = ctx.heights[index];
          minHeight = Math.min(minHeight, height);
          maxHeight = Math.max(maxHeight, height);
          if (maxHeight - minHeight > 1) {
            ok = false;
            break;
          }
          const tileDistance = minManhattanToTiles(tx, ty, target.tiles);
          if (tileDistance < distance) distance = tileDistance;
        }
      }
      if (!ok || distance > radius) continue;
      raw.push({ x, y, distance });
    }
  }
  raw.sort((a, b) => a.distance - b.distance || a.y - b.y || a.x - b.x);

  const sites: StopSite[] = [];
  for (const item of raw) {
    if (sites.length >= PLANNER_RULES.maxStopCandidates) break;
    const tiles: TileCoord[] = [];
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) tiles.push({ x: item.x + dx, y: item.y + dy });
    }
    tiles.sort(compareTiles);
    const anchor = { x: item.x, y: item.y };
    const stop = makeStop('airport', `${target.name} Airport`, anchor, tiles, 0, target, bays);
    const catchment = computeCatchment(stop, ctx.world);
    if (!servesTarget(catchment, target)) continue;
    const half = Math.floor((size - 1) / 2);
    sites.push({
      stop,
      routeTile: { x: item.x + half, y: item.y + half },
      roadConnected: catchment.roadConnected,
      tier,
    });
  }
  const result: StopLookup = { sites, failure: sites.length > 0 ? null : failure };
  ctx.airportCache.set(key, result);
  return result;
}
