import { INDUSTRY_PLAN, getIndustryType, rotateOffset, type IndustryType } from '../data/industries';
import { SETTINGS } from '../data/settings';
import {
  checkPlacementHint,
  footprintPadHeight,
  placementHintFor,
  type PlacementHint,
} from './industryPlacement';
import type { IndustryState, TileCoord } from './types';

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

function centroid(tiles: readonly TileCoord[]): TileCoord {
  let x = 0;
  let y = 0;
  for (const t of tiles) {
    x += t.x;
    y += t.y;
  }
  return { x: x / tiles.length, y: y / tiles.length };
}

interface Placement {
  tiles: TileCoord[];
  rotation: number;
}

interface AnchorChoice {
  ax: number;
  ay: number;
  rotation: number;
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const RANDOM_ATTEMPTS = 500;

// Place every planned industry on flat, connected multi-tile footprints, spread apart.
// Every footprint can be rotated in quarter turns. All tiles of one industry share a height,
// so the industry stands on one flat pad. Catalog placement hints steer hills types onto
// pads above height 1 and near-water types next to water; if a hint cannot be met the
// industry falls back to any valid site so no type is dropped. Placement is deterministic
// per seed.
export function generateIndustries(heights: number[], size: number, seed: number): IndustryState[] {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const margin = SETTINGS.industryEdgeMargin;
  const minDist = SETTINGS.industryMinDistance;
  const occupied = new Uint8Array(size * size);
  const result: IndustryState[] = [];
  const placedCentroids: TileCoord[] = [];
  let nextId = 1;

  const inBounds = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size;
  let totalLand = 0;
  for (let i = 0; i < heights.length; i++) if (heights[i] > 0) totalLand++;

  // Terrain targets for the placement hints, in fixed scan order.
  const hillTiles: TileCoord[] = [];
  const shoreTiles: TileCoord[] = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = heights[y * size + x];
      if (h <= 0) continue;
      if (h >= 2) hillTiles.push({ x, y });
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        if (heights[ny * size + nx] <= 0) {
          shoreTiles.push({ x, y });
          break;
        }
      }
    }
  }

  // Scratch arrays for the land connectivity check, reused across attempts.
  const blocked = new Uint8Array(size * size);
  const seen = new Int32Array(size * size);
  const queue = new Int32Array(size * size);
  let stamp = 0;

  // The terrain is one connected land mass. A large footprint on a narrow strip of land
  // (between a river and the coast) must not cut a piece of land off from the rest.
  const keepsLandConnected = (tiles: TileCoord[]): boolean => {
    const count = size * size;
    let blockedLand = 0;
    for (const ind of result) {
      for (const t of ind.tiles) {
        blocked[t.y * size + t.x] = 1;
        blockedLand++;
      }
    }
    for (const t of tiles) {
      blocked[t.y * size + t.x] = 1;
      blockedLand++;
    }
    const expected = totalLand - blockedLand;
    let connected = true;
    if (expected > 0) {
      stamp++;
      let start = -1;
      for (let i = 0; i < count; i++) {
        if (heights[i] > 0 && !blocked[i]) {
          start = i;
          break;
        }
      }
      if (start >= 0) {
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        seen[start] = stamp;
        let reached = 1;
        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % size;
          const cy = (cur - cx) / size;
          for (const [dx, dy] of NEIGHBOURS) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
            const ni = ny * size + nx;
            if (seen[ni] === stamp || blocked[ni] || heights[ni] <= 0) continue;
            seen[ni] = stamp;
            reached++;
            queue[tail++] = ni;
          }
        }
        connected = reached === expected;
      }
    }
    for (const ind of result) {
      for (const t of ind.tiles) blocked[t.y * size + t.x] = 0;
    }
    for (const t of tiles) blocked[t.y * size + t.x] = 0;
    return connected;
  };

  const fits = (tiles: TileCoord[], spacing: number): boolean => {
    for (const t of tiles) {
      if (!inBounds(t.x, t.y)) return false;
      const i = t.y * size + t.x;
      if (occupied[i] || heights[i] <= 0) return false;
    }
    if (spacing > 0) {
      const center = centroid(tiles);
      for (const c of placedCentroids) {
        if (Math.hypot(c.x - center.x, c.y - center.y) < spacing) return false;
      }
    }
    return true;
  };

  const buildCandidate = (
    type: IndustryType,
    ax: number,
    ay: number,
    rotation: number,
    hint: PlacementHint | null,
    maxHeight: number,
    spacing: number,
  ): Placement | null => {
    const tiles: TileCoord[] = [];
    for (const [dx, dy] of type.footprint) {
      const [rx, ry] = rotateOffset(dx, dy, rotation);
      const x = ax + rx;
      const y = ay + ry;
      if (x < 0 || y < 0 || x >= size || y >= size) return null;
      tiles.push({ x, y });
    }
    const padHeight = footprintPadHeight(heights, size, tiles);
    if (padHeight <= 0 || padHeight > maxHeight) return null;
    if (hint && !checkPlacementHint(hint, heights, size, tiles)) return null;
    if (!fits(tiles, spacing)) return null;
    if (!keepsLandConnected(tiles)) return null;
    return { tiles, rotation };
  };

  const uniformAnchor = (): AnchorChoice => ({
    ax: margin + Math.floor(rng() * Math.max(1, size - margin * 2)),
    ay: margin + Math.floor(rng() * Math.max(1, size - margin * 2)),
    rotation: Math.floor(rng() * 4),
  });

  // Aim a footprint tile at a hill or shore tile so the hint is likely to hold.
  const hintedAnchor = (type: IndustryType, hint: PlacementHint): AnchorChoice => {
    const useHills = hint.minPadHeight > 1 && hillTiles.length > 0;
    const useShore = hint.nearWater && shoreTiles.length > 0;
    if (useHills !== useShore) {
      const pool = useHills ? hillTiles : shoreTiles;
      const target = pool[Math.floor(rng() * pool.length)] as TileCoord;
      const rotation = Math.floor(rng() * 4);
      const [dx, dy] = type.footprint[Math.floor(rng() * type.footprint.length)] as readonly [
        number,
        number,
      ];
      const [rx, ry] = rotateOffset(dx, dy, rotation);
      return { ax: target.x - rx, ay: target.y - ry, rotation };
    }
    return uniformAnchor();
  };

  const heightSteps = [2, 3, SETTINGS.maxLandHeight];
  const spacingSteps = [minDist, Math.max(5, minDist - 2), 4, 2, 0];

  const canMeetHint = (hint: PlacementHint): boolean => {
    if (hint.minPadHeight > 1 && hillTiles.length === 0) return false;
    if (hint.nearWater && shoreTiles.length === 0) return false;
    return true;
  };

  const tryRandom = (type: IndustryType, hint: PlacementHint | null): Placement | null => {
    for (const maxH of heightSteps) {
      for (const spacing of spacingSteps) {
        for (let attempt = 0; attempt < RANDOM_ATTEMPTS; attempt++) {
          const anchor = hint ? hintedAnchor(type, hint) : uniformAnchor();
          const chosen = buildCandidate(
            type,
            anchor.ax,
            anchor.ay,
            anchor.rotation,
            hint,
            maxH,
            spacing,
          );
          if (chosen) return chosen;
        }
      }
    }
    return null;
  };

  // Deterministic scan of every hint-satisfying anchor, used when random sampling misses.
  const tryHintScan = (type: IndustryType, hint: PlacementHint): Placement | null => {
    if (!canMeetHint(hint)) return null;
    for (const spacing of spacingSteps) {
      if (hint.minPadHeight > 1) {
        // The anchor tile is part of the footprint, so a hills pad needs a hill anchor.
        for (const anchor of hillTiles) {
          for (let rotation = 0; rotation < 4; rotation++) {
            const chosen = buildCandidate(
              type,
              anchor.x,
              anchor.y,
              rotation,
              hint,
              SETTINGS.maxLandHeight,
              spacing,
            );
            if (chosen) return chosen;
          }
        }
      } else if (hint.nearWater) {
        // Every near-water site has one footprint tile on a shore tile.
        for (let rotation = 0; rotation < 4; rotation++) {
          for (const shore of shoreTiles) {
            for (const [dx, dy] of type.footprint) {
              const [rx, ry] = rotateOffset(dx, dy, rotation);
              const chosen = buildCandidate(
                type,
                shore.x - rx,
                shore.y - ry,
                rotation,
                hint,
                SETTINGS.maxLandHeight,
                spacing,
              );
              if (chosen) return chosen;
            }
          }
        }
      } else {
        break;
      }
    }
    return null;
  };

  // Last resort: scan the whole map and relax spacing until a valid site is found.
  const tryFullScan = (type: IndustryType): Placement | null => {
    for (const spacing of spacingSteps) {
      for (let rotation = 0; rotation < 4; rotation++) {
        for (let ay = 0; ay < size; ay++) {
          for (let ax = 0; ax < size; ax++) {
            const chosen = buildCandidate(
              type,
              ax,
              ay,
              rotation,
              null,
              SETTINGS.maxLandHeight,
              spacing,
            );
            if (chosen) return chosen;
          }
        }
      }
    }
    return null;
  };

  for (const typeId of INDUSTRY_PLAN) {
    const type = getIndustryType(typeId);
    const hint = placementHintFor(typeId);
    const anchorIndex = type.footprint.findIndex(([dx, dy]) => dx === 0 && dy === 0);
    if (anchorIndex < 0) throw new Error(`Industry footprint has no anchor tile: ${typeId}`);

    let chosen: Placement | null = null;
    if (hint.minPadHeight > 1 || hint.nearWater) {
      chosen = tryRandom(type, hint) ?? tryHintScan(type, hint);
    }
    if (!chosen) chosen = tryRandom(type, null) ?? tryFullScan(type);
    if (!chosen) throw new Error(`No valid site for industry: ${typeId}`);

    for (const t of chosen.tiles) occupied[t.y * size + t.x] = 1;
    placedCentroids.push(centroid(chosen.tiles));
    const stock =
      type.kind === 'producer'
        ? Math.min(type.maxStock, type.productionPerDay * 2)
        : type.kind === 'processor'
          ? Math.min(type.maxStock, type.productionPerDay)
          : 0;
    const inputStock = type.kind === 'processor' ? Math.min(type.inputCap, 3) : 0;
    result.push({
      id: nextId++,
      typeId,
      tile: { x: chosen.tiles[anchorIndex].x, y: chosen.tiles[anchorIndex].y },
      rotation: chosen.rotation,
      tiles: chosen.tiles,
      stock,
      inputStock,
    });
  }
  return result;
}
