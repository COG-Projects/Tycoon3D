import { TOWN_PLAN, TOWN_TYPES, getTownType, type TownKind } from '../../data/towns';
import type { TownBuilding, TownState } from '../types';
import { isFiniteNumber, isInt, isRecord, type SaveRecord } from './schema';

// v6 -> v7: give every town the current town/city save shape (kind and building tiles).
// Older v6 towns hold only id, name and center tile. Buildings are rebuilt deterministically
// from the seed, the town id and the free flat land around the center.

const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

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

function isTownKind(v: unknown): v is TownKind {
  return typeof v === 'string' && TOWN_TYPES.some((t) => t.id === v);
}

function collectOccupied(data: SaveRecord, size: number): Set<number> {
  const occupied = new Set<number>();
  const mark = (t: unknown): void => {
    if (isRecord(t) && isInt(t.x) && isInt(t.y) && t.x >= 0 && t.y >= 0 && t.x < size && t.y < size) {
      occupied.add(t.y * size + t.x);
    }
  };
  for (const key of ['industries', 'depots', 'stations']) {
    const list = data[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isRecord(item)) continue;
      mark(item.tile);
      if (Array.isArray(item.tiles)) for (const tile of item.tiles) mark(tile);
    }
  }
  return occupied;
}

function isExistingTownShape(raw: SaveRecord, size: number): boolean {
  if (!isTownKind(raw.kind)) return false;
  if (!Array.isArray(raw.buildings) || raw.buildings.length === 0) return false;
  return raw.buildings.every(
    (b) =>
      isRecord(b) &&
      isRecord(b.tile) &&
      isInt(b.tile.x) &&
      isInt(b.tile.y) &&
      b.tile.x >= 0 &&
      b.tile.y >= 0 &&
      b.tile.x < size &&
      b.tile.y < size,
  );
}

function buildTownBuildings(
  center: { x: number; y: number },
  kind: TownKind,
  townId: number,
  seed: number,
  heights: number[],
  size: number,
  roads: boolean[],
  occupied: Set<number>,
): TownBuilding[] {
  const type = getTownType(kind);
  const rng = mulberry32((seed ^ Math.imul(townId, 0x9e3779b1)) >>> 0);
  const inBounds = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size;

  // Use the town center when it is free land; otherwise take the nearest free land tile.
  let anchor: { x: number; y: number } | null = null;
  let padHeight = 0;
  const ci = center.y * size + center.x;
  if (inBounds(center.x, center.y) && heights[ci] > 0 && roads[ci] !== true && !occupied.has(ci)) {
    anchor = center;
    padHeight = heights[ci];
  } else {
    for (let r = 1; r <= 8 && !anchor; r++) {
      for (let dy = -r; dy <= r && !anchor; dy++) {
        for (let dx = -r; dx <= r && !anchor; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const x = center.x + dx;
          const y = center.y + dy;
          if (!inBounds(x, y)) continue;
          const i = y * size + x;
          if (heights[i] > 0 && roads[i] !== true && !occupied.has(i)) {
            anchor = { x, y };
            padHeight = heights[i];
          }
        }
      }
    }
  }
  if (!anchor) throw new Error(`v6 town ${townId} has no free land for a building.`);

  const tiles: Array<{ x: number; y: number }> = [anchor];
  occupied.add(anchor.y * size + anchor.x);
  const inTown = new Set<number>([anchor.y * size + anchor.x]);
  const frontier: Array<{ x: number; y: number }> = [];
  const isBlocked = (i: number): boolean =>
    occupied.has(i) || roads[i] === true || heights[i] !== padHeight;
  const addFrontier = (x: number, y: number): void => {
    if (!inBounds(x, y)) return;
    const i = y * size + x;
    if (inTown.has(i) || isBlocked(i)) return;
    if (Math.hypot(x - anchor.x, y - anchor.y) > type.radius + 0.4) return;
    frontier.push({ x, y });
  };
  for (const [dx, dy] of NEIGHBORS) addFrontier(anchor.x + dx, anchor.y + dy);

  while (tiles.length < type.buildings && frontier.length > 0) {
    const pick = Math.floor(rng() * frontier.length);
    const t = frontier[pick];
    frontier[pick] = frontier[frontier.length - 1];
    frontier.pop();
    const ti = t.y * size + t.x;
    if (inTown.has(ti) || isBlocked(ti)) continue;
    if (tiles.length > 2 && rng() < 0.16) continue;
    tiles.push(t);
    inTown.add(ti);
    occupied.add(ti);
    for (const [dx, dy] of NEIGHBORS) addFrontier(t.x + dx, t.y + dy);
  }

  return tiles.map((tile) => ({
    tile,
    variant: Math.floor(rng() * 12),
    floors: type.floorsMin + Math.floor(rng() * (type.floorsMax - type.floorsMin + 1)),
    rotation: Math.floor(rng() * 4),
  }));
}

export function migrateV6ToV7(data: unknown): SaveRecord {
  if (!isRecord(data)) throw new Error('v6 save must be an object.');
  const seed = isFiniteNumber(data.seed) ? data.seed : 0;
  const mapSize = data.mapSize;
  if (!isInt(mapSize) || mapSize < 1) throw new Error('v6 save has no map size.');
  if (!Array.isArray(data.heights) || data.heights.length !== mapSize * mapSize) {
    throw new Error('v6 save has no valid height map.');
  }
  const heights = data.heights as number[];
  const size = mapSize;
  const roads = Array.isArray(data.roads) ? (data.roads as boolean[]) : [];
  const occupied = collectOccupied(data, size);

  const townsRaw = Array.isArray(data.towns) ? data.towns : [];
  const towns: TownState[] = townsRaw.map((raw, index) => {
    if (!isRecord(raw)) throw new Error('v6 town entry is not an object.');
    const id = isInt(raw.id) && raw.id >= 1 ? raw.id : index + 1;
    const name = typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : `Town ${id}`;
    const tile = isRecord(raw.tile) && isInt(raw.tile.x) && isInt(raw.tile.y)
      ? { x: raw.tile.x, y: raw.tile.y }
      : { x: 0, y: 0 };
    if (isExistingTownShape(raw, size)) {
      return {
        id,
        name,
        kind: raw.kind as TownKind,
        tile,
        buildings: raw.buildings as TownBuilding[],
      };
    }
    const kind = TOWN_PLAN[index % TOWN_PLAN.length];
    const buildings = buildTownBuildings(tile, kind, id, seed, heights, size, roads, occupied);
    const centerBuilding = buildings.find((b) => b.tile.x === tile.x && b.tile.y === tile.y);
    const anchorTile = centerBuilding ? tile : buildings[0].tile;
    return { id, name, kind, tile: anchorTile, buildings };
  });

  return { ...data, version: 7, towns };
}
