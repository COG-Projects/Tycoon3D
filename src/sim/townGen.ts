import { TOWN_NAMES, TOWN_PLAN, getTownType } from '../data/towns';
import type { TileCoord, TownBuilding, TownState } from './types';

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

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

// Place the planned towns on flat low land (height 1), apart from industries and from each other.
// Each town grows from its center over flat tiles only, leaving a few gaps for small lanes.
// Every building tile is stored in the game state, so the town is the same after a save load.
export function generateTowns(
  heights: number[],
  size: number,
  seed: number,
  reserved: TileCoord[],
  startId: number,
): TownState[] {
  const rng = mulberry32((seed ^ 0x7f4a7c15) >>> 0);
  const count = size * size;
  const used = new Uint8Array(count);
  const inBounds = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size;

  // Keep towns a little away from every industry tile.
  for (const r of reserved) {
    for (let oy = -2; oy <= 2; oy++) {
      for (let ox = -2; ox <= 2; ox++) {
        const x = r.x + ox;
        const y = r.y + oy;
        if (inBounds(x, y)) used[y * size + x] = 1;
      }
    }
  }

  const names = TOWN_NAMES.slice();
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = names[i];
    names[i] = names[j];
    names[j] = tmp;
  }

  const towns: TownState[] = [];
  const centers: Array<{ x: number; y: number; radius: number }> = [];
  let nameIndex = 0;
  let nextId = startId;

  for (const kind of TOWN_PLAN) {
    const type = getTownType(kind);
    let bestTiles: TileCoord[] | null = null;
    let bestCenter: TileCoord | null = null;
    const margin = 6;
    for (let attempt = 0; attempt < 500; attempt++) {
      const cx = margin + Math.floor(rng() * (size - margin * 2));
      const cy = margin + Math.floor(rng() * (size - margin * 2));
      const ci = cy * size + cx;
      if (heights[ci] !== 1 || used[ci]) continue;
      if (centers.some((c) => Math.hypot(c.x - cx, c.y - cy) < c.radius + type.radius + 6)) continue;

      // Enough free flat land inside the town radius.
      let flat = 0;
      for (let oy = -type.radius; oy <= type.radius; oy++) {
        for (let ox = -type.radius; ox <= type.radius; ox++) {
          if (Math.hypot(ox, oy) > type.radius + 0.4) continue;
          const x = cx + ox;
          const y = cy + oy;
          if (!inBounds(x, y)) continue;
          const i = y * size + x;
          if (heights[i] === 1 && !used[i]) flat++;
        }
      }
      if (flat < type.buildings + 5) continue;

      const tiles: TileCoord[] = [{ x: cx, y: cy }];
      const inTown = new Uint8Array(count);
      inTown[ci] = 1;
      const frontier: TileCoord[] = [];
      const addFrontier = (x: number, y: number): void => {
        if (!inBounds(x, y)) return;
        const i = y * size + x;
        if (inTown[i] || used[i] || heights[i] !== 1) return;
        if (Math.hypot(x - cx, y - cy) > type.radius + 0.4) return;
        frontier.push({ x, y });
      };
      for (const [dx, dy] of DIRS) addFrontier(cx + dx, cy + dy);

      while (tiles.length < type.buildings && frontier.length > 0) {
        const pick = Math.floor(rng() * frontier.length);
        const t = frontier[pick];
        frontier[pick] = frontier[frontier.length - 1];
        frontier.pop();
        const ti = t.y * size + t.x;
        if (inTown[ti] || used[ti] || heights[ti] !== 1) continue;
        // Some tiles stay open as small lanes.
        if (tiles.length > 2 && rng() < 0.16) continue;
        tiles.push(t);
        inTown[ti] = 1;
        for (const [dx, dy] of DIRS) addFrontier(t.x + dx, t.y + dy);
      }

      if (tiles.length >= Math.max(5, Math.floor(type.buildings * 0.7))) {
        bestTiles = tiles;
        bestCenter = { x: cx, y: cy };
        break;
      }
    }
    if (!bestTiles || !bestCenter) continue;

    for (const t of bestTiles) used[t.y * size + t.x] = 1;
    const buildings: TownBuilding[] = bestTiles.map((tile) => ({
      tile,
      variant: Math.floor(rng() * 12),
      floors: type.floorsMin + Math.floor(rng() * (type.floorsMax - type.floorsMin + 1)),
      rotation: Math.floor(rng() * 4),
    }));
    towns.push({
      id: nextId++,
      name: names[nameIndex % names.length],
      kind,
      tile: bestCenter,
      buildings,
    });
    nameIndex++;
    centers.push({ x: bestCenter.x, y: bestCenter.y, radius: type.radius });
  }

  return towns;
}
