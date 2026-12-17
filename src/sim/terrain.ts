import { SETTINGS } from '../data/settings';
import type { TileCoord } from './types';

function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix + 1, 374761393) ^ Math.imul(iy + 1, 668265263) ^ Math.imul(seed + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function fbm(x: number, y: number, seed: number, octaves = 4): number {
  let value = 0;
  let amplitude = 0.5;
  let frequency = 1;
  let total = 0;
  for (let octave = 0; octave < octaves; octave++) {
    value += valueNoise(x * frequency, y * frequency, seed + octave * 101) * amplitude;
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return value / total;
}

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

// Size of the largest 4-connected group of land tiles. Used to make sure new water
// never cuts a piece of land off, so roads can still reach every industry and town.
function largestLandComponent(heights: number[], size: number): number {
  const count = size * size;
  const seen = new Uint8Array(count);
  const q = new Int32Array(count);
  let best = 0;
  for (let s = 0; s < count; s++) {
    if (heights[s] <= 0 || seen[s]) continue;
    let head = 0;
    let tail = 0;
    q[tail++] = s;
    seen[s] = 1;
    while (head < tail) {
      const c = q[head++];
      const cx = c % size;
      const cy = (c / size) | 0;
      for (const [dx, dy] of DIRS) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (heights[ni] <= 0 || seen[ni]) continue;
        seen[ni] = 1;
        q[tail++] = ni;
      }
    }
    if (tail > best) best = tail;
  }
  return best;
}

// Make an island heightmap. 0 is water (sea, lakes and rivers), land is 1..SETTINGS.maxLandHeight.
// Lowland is flat at height 1. Hills rise only inland, in broad regions chosen by a slow noise,
// so the island has open flat areas next to hilly areas.
export function generateHeights(size: number, seed: number): number[] {
  const count = size * size;
  const heights = new Array<number>(count).fill(0);
  const half = (size - 1) / 2;
  const maxH = SETTINGS.maxLandHeight;
  const idx = (x: number, y: number): number => y * size + x;
  const inBounds = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size;

  // 1. Island shape. Open sea around the edge, organic coastline.
  const land = new Uint8Array(count);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = fbm((x / size) * 4.2, (y / size) * 4.2, seed);
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const d = Math.sqrt(dx * dx + dy * dy);
      const fade = 1 - smoothstep(0.78, 1.0, d);
      const island = 1 - smoothstep(0.5, 0.95, d);
      const bump = Math.max(0, 1 - d / 0.45);
      const e = (n * (0.55 + 0.45 * island) + 0.1 * bump) * fade;
      if (e > SETTINGS.waterLine) land[idx(x, y)] = 1;
    }
  }

  // Keep only the largest land mass. Small detached pieces of the coast mask become open sea.
  {
    const seen = new Uint8Array(count);
    const q = new Int32Array(count);
    const keep = new Uint8Array(count);
    let bestStart = -1;
    let bestLen = 0;
    for (let s = 0; s < count; s++) {
      if (!land[s] || seen[s]) continue;
      let head = 0;
      let tail = 0;
      q[tail++] = s;
      seen[s] = 1;
      while (head < tail) {
        const c = q[head++];
        const cx = c % size;
        const cy = (c / size) | 0;
        for (const [dx, dy] of DIRS) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (!inBounds(nx, ny)) continue;
          const ni = idx(nx, ny);
          if (!land[ni] || seen[ni]) continue;
          seen[ni] = 1;
          q[tail++] = ni;
        }
      }
      if (tail > bestLen) {
        bestLen = tail;
        bestStart = s;
      }
    }
    if (bestStart >= 0) {
      // Walk the largest group again and mark it.
      let head = 0;
      let tail = 0;
      q[tail++] = bestStart;
      keep[bestStart] = 1;
      while (head < tail) {
        const c = q[head++];
        const cx = c % size;
        const cy = (c / size) | 0;
        for (const [dx, dy] of DIRS) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (!inBounds(nx, ny)) continue;
          const ni = idx(nx, ny);
          if (!land[ni] || keep[ni]) continue;
          keep[ni] = 1;
          q[tail++] = ni;
        }
      }
      for (let i = 0; i < count; i++) {
        if (land[i] && !keep[i]) land[i] = 0;
      }
    }
  }

  // 2. Distance to the nearest water or to the open sea at the map edge.
  const seaDist = new Int16Array(count).fill(-1);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = idx(x, y);
      if (!land[i]) {
        seaDist[i] = 0;
        queue[tail++] = i;
      } else if (x === 0 || y === 0 || x === size - 1 || y === size - 1) {
        seaDist[i] = 1;
        queue[tail++] = i;
      }
    }
  }
  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % size;
    const cy = (cur / size) | 0;
    const cd = seaDist[cur];
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!inBounds(nx, ny)) continue;
      const ni = idx(nx, ny);
      if (!land[ni] || seaDist[ni] !== -1) continue;
      seaDist[ni] = cd + 1;
      queue[tail++] = ni;
    }
  }

  // 3. Elevation. Flat plains at height 1 by default; hills only where a slow noise is high and
  // the land is well inland. Heights are rounded to whole levels, which gives flat tops and steps.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = idx(x, y);
      if (!land[i]) continue;
      const region = fbm((x / size) * 2.1 + 3.1, (y / size) * 2.1 + 7.7, seed + 401, 3);
      const hillMask = smoothstep(0.38, 0.54, region);
      const inland = smoothstep(1.5, 6.5, seaDist[i]);
      const peak = fbm((x / size) * 5.6 + 1.3, (y / size) * 5.6 + 2.9, seed + 733, 4);
      const rise = Math.max(0, peak - 0.36) / 0.34;
      const levels = Math.round(hillMask * inland * rise * (maxH - 1));
      heights[i] = Math.max(1, Math.min(maxH, 1 + levels));
    }
  }

  const rng = mulberry32(seed ^ 0x51ed270b);

  // 4. Rivers. A noisy cost field makes a river wind: each tile has a random dig cost, and the
  // river follows the cheapest way from a high inland source down to the sea. Width changes
  // along the river: narrow stretches, wider pools at some bends, a small pond at the source
  // and a wider mouth. Rivers keep a gap from each other, so the land stays connected.
  const riverTiles = new Uint8Array(count);
  const riverSources: TileCoord[] = [];
  const tileCost = (x: number, y: number): number =>
    1 + Math.pow(valueNoise(x * 0.14 + 1.7, y * 0.14 + 9.3, seed + 1234), 2) * 8;

  // Dijkstra from all sea tiles into the land. nextTile[t] points one step closer to the sea.
  const flowCost = new Float32Array(count).fill(Infinity);
  const nextTile = new Int32Array(count).fill(-1);
  const done = new Uint8Array(count);
  const heap: number[] = [];
  const heapPush = (i: number): void => {
    heap.push(i);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (flowCost[heap[p]] <= flowCost[heap[k]]) break;
      const tmp = heap[p];
      heap[p] = heap[k];
      heap[k] = tmp;
      k = p;
    }
  };
  const heapPop = (): number => {
    const top = heap[0];
    const last = heap.pop() as number;
    if (heap.length > 0) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = k * 2 + 1;
        const r = l + 1;
        let m = k;
        if (l < heap.length && flowCost[heap[l]] < flowCost[heap[m]]) m = l;
        if (r < heap.length && flowCost[heap[r]] < flowCost[heap[m]]) m = r;
        if (m === k) break;
        const tmp = heap[m];
        heap[m] = heap[k];
        heap[k] = tmp;
        k = m;
      }
    }
    return top;
  };
  for (let i = 0; i < count; i++) {
    if (!land[i]) {
      flowCost[i] = 0;
      heapPush(i);
    }
  }
  while (heap.length > 0) {
    const cur = heapPop();
    if (done[cur]) continue;
    done[cur] = 1;
    const cx = cur % size;
    const cy = (cur / size) | 0;
    const cd = flowCost[cur];
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!inBounds(nx, ny)) continue;
      const ni = idx(nx, ny);
      if (!land[ni] || done[ni]) continue;
      const nc = cd + tileCost(nx, ny);
      if (nc < flowCost[ni]) {
        flowCost[ni] = nc;
        nextTile[ni] = cur;
        heapPush(ni);
      }
    }
  }

  const pathIndex = new Int32Array(count).fill(-1);
  let rivers = 0;
  for (let attempt = 0; attempt < 240 && rivers < 3; attempt++) {
    const sx = Math.floor(rng() * size);
    const sy = Math.floor(rng() * size);
    if (!inBounds(sx, sy)) continue;
    const si = idx(sx, sy);
    if (!land[si] || seaDist[si] < 16 || heights[si] < 3) continue;
    if (riverSources.some((s) => Math.hypot(s.x - sx, s.y - sy) < 18)) continue;

    // Trace down the cost field to the sea.
    const path: number[] = [si];
    pathIndex[si] = 0;
    let cur = si;
    let ok = true;
    for (let step = 0; step < count; step++) {
      const nxt = nextTile[cur];
      if (nxt < 0) {
        ok = false;
        break;
      }
      if (!land[nxt]) break; // reaches the sea
      if (pathIndex[nxt] >= 0) {
        ok = false;
        break;
      }
      // Do not let the river touch itself or another river on a side or corner.
      const nx = nxt % size;
      const ny = (nxt / size) | 0;
      let pinches = false;
      for (let oy = -1; oy <= 1 && !pinches; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          const ax = nx + ox;
          const ay = ny + oy;
          if (!inBounds(ax, ay)) continue;
          const ai = idx(ax, ay);
          if (ai === cur) continue;
          if (riverTiles[ai] || (pathIndex[ai] >= 0 && ai !== cur)) {
            pinches = true;
            break;
          }
        }
      }
      if (pinches) {
        ok = false;
        break;
      }
      pathIndex[nxt] = path.length;
      path.push(nxt);
      cur = nxt;
    }
    // Clear the visited marks for this try.
    for (const t of path) pathIndex[t] = -1;

    // The last tile must sit next to the sea.
    if (!ok || path.length < 12) continue;
    const end = path[path.length - 1];
    const ex = end % size;
    const ey = (end / size) | 0;
    let reachesSea = false;
    for (const [dx, dy] of DIRS) {
      const nx = ex + dx;
      const ny = ey + dy;
      if (!inBounds(nx, ny) || !land[idx(nx, ny)]) reachesSea = true;
    }
    if (!reachesSea) continue;

    // Carve the river, but undo it if it would cut a piece of land off from the main island.
    const heightsBefore = heights.slice();
    const riverBefore = riverTiles.slice();
    for (const t of path) {
      heights[t] = 0;
      riverTiles[t] = 1;
    }

    // Widen some stretches into pools, make a small pond at the source and a wider mouth.
    for (let k = 0; k < path.length; k++) {
      const t = path[k];
      const tx = t % size;
      const ty = (t / size) | 0;
      const prev = k > 0 ? path[k - 1] : t;
      const next = k < path.length - 1 ? path[k + 1] : t;
      const flowX = k < path.length - 1 ? (next % size) - tx : tx - (prev % size);
      const poolNoise = valueNoise(k * 0.21 + 3.4, 5.1, seed + 2468);
      const nearMouth = k >= path.length - 3;
      const nearSource = k <= 1;
      const widen = nearMouth || nearSource || poolNoise > 0.6;
      if (!widen) continue;
      const sides: ReadonlyArray<readonly [number, number]> =
        flowX !== 0
          ? [
              [0, 1],
              [0, -1],
            ]
          : [
              [1, 0],
              [-1, 0],
            ];
      const sideOrder = poolNoise > 0.5 ? sides : [sides[1], sides[0]];
      const countSides = nearMouth ? (poolNoise > 0.55 ? 2 : 1) : 1;
      for (let s = 0; s < countSides; s++) {
        const [dx, dy] = sideOrder[s];
        const wx = tx + dx;
        const wy = ty + dy;
        if (!inBounds(wx, wy)) continue;
        const wi = idx(wx, wy);
        if (!land[wi] || heights[wi] <= 0 || riverTiles[wi]) continue;
        // Do not touch another river or a far part of this river.
        let conflict = false;
        for (let oy = -1; oy <= 1 && !conflict; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            if (ox === 0 && oy === 0) continue;
            const ax = wx + ox;
            const ay = wy + oy;
            if (!inBounds(ax, ay)) continue;
            const ai = idx(ax, ay);
            if (ai === t || !riverTiles[ai]) continue;
            let close = false;
            for (let q = Math.max(0, k - 2); q <= Math.min(path.length - 1, k + 2); q++) {
              if (path[q] === ai) {
                close = true;
                break;
              }
            }
            if (!close) {
              conflict = true;
              break;
            }
          }
        }
        if (conflict) continue;
        heights[wi] = 0;
        riverTiles[wi] = 1;
      }
    }

    let landCount = 0;
    for (let q = 0; q < count; q++) if (heights[q] > 0) landCount++;
    if (largestLandComponent(heights, size) < landCount) {
      for (let q = 0; q < count; q++) {
        heights[q] = heightsBefore[q];
        riverTiles[q] = riverBefore[q];
      }
      continue;
    }
    riverSources.push({ x: sx, y: sy });
    rivers++;
  }

  // Soften the land right next to a river by one level, so rivers sit in shallow valleys.
  const beforeBanks = heights.slice();
  for (let i = 0; i < count; i++) {
    if (!riverTiles[i]) continue;
    const cx = i % size;
    const cy = (i / size) | 0;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!inBounds(nx, ny)) continue;
      const ni = idx(nx, ny);
      if (beforeBanks[ni] > 1) heights[ni] = Math.max(1, beforeBanks[ni] - 1);
    }
  }

  // 5. Lakes. Enclosed ponds in flat lowland, kept apart from rivers and the open sea.
  const lakeCenters: TileCoord[] = [];
  let lakes = 0;
  for (let attempt = 0; attempt < 400 && lakes < 3; attempt++) {
    const cx = 5 + Math.floor(rng() * (size - 10));
    const cy = 5 + Math.floor(rng() * (size - 10));
    const ci = idx(cx, cy);
    if (!land[ci] || beforeBanks[ci] !== 1 || heights[ci] !== 1) continue;
    if (seaDist[ci] < 7) continue;
    if (lakeCenters.some((c) => Math.hypot(c.x - cx, c.y - cy) < 16)) continue;
    if (riverSources.some((s) => Math.hypot(s.x - cx, s.y - cy) < 12)) continue;

    const radius = 1.8 + rng() * 1.3;
    const carve: number[] = [];
    let ok = true;
    const r = Math.ceil(radius + 1);
    for (let oy = -r; oy <= r && ok; oy++) {
      for (let ox = -r; ox <= r; ox++) {
        const x = cx + ox;
        const y = cy + oy;
        if (!inBounds(x, y)) {
          ok = false;
          break;
        }
        const i = idx(x, y);
        const dist = Math.hypot(ox, oy) + (valueNoise(x * 0.45, y * 0.45, seed + 910) - 0.5) * 0.9;
        if (dist > radius) continue;
        if (!land[i] || seaDist[i] < 2) {
          ok = false;
          break;
        }
        // Reject if a lake tile would touch a river on a side or corner.
        let nearRiver = false;
        for (let qy = -1; qy <= 1 && !nearRiver; qy++) {
          for (let qx = -1; qx <= 1; qx++) {
            const ax = x + qx;
            const ay = y + qy;
            if (!inBounds(ax, ay)) continue;
            if (riverTiles[idx(ax, ay)]) {
              nearRiver = true;
              break;
            }
          }
        }
        if (nearRiver) {
          ok = false;
          break;
        }
        carve.push(i);
      }
    }
    if (!ok || carve.length < 5) continue;
    const heightsBefore = heights.slice();
    for (const i of carve) heights[i] = 0;
    let landCount = 0;
    for (let q = 0; q < count; q++) if (heights[q] > 0) landCount++;
    if (largestLandComponent(heights, size) < landCount) {
      for (const i of carve) heights[i] = heightsBefore[i];
      continue;
    }
    lakeCenters.push({ x: cx, y: cy });
    lakes++;
  }

  return heights;
}

// Pick a low land tile near the middle of the map for the start camera view.
export function findLandNearCenter(heights: number[], size: number): TileCoord {
  const half = (size - 1) / 2;
  let best: TileCoord = { x: Math.floor(size / 2), y: Math.floor(size / 2) };
  let bestScore = Infinity;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = heights[y * size + x];
      if (h <= 0) continue;
      const score = Math.hypot(x - half, y - half) + (h > 2 ? 8 : 0) + (h === 1 ? 0 : 0.5);
      if (score < bestScore) {
        bestScore = score;
        best = { x, y };
      }
    }
  }
  return best;
}
