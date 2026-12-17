import * as THREE from 'three';
import { TILE_SIZE, WATER_LEVEL } from '../constants';
import { tileCornerX, tileCornerZ, tileTopY } from '../coords';
import { mergeParts, part } from '../geometryUtils';

// VIS-001 road layer: grade-aware road decks, markings, edges, skirts and bridge supports.
//
// How the deck follows grades:
// Every road tile receives a 3x3 height patch with the tile center at its own tile height
// and the four corners shared by a grid of corner heights. Each grid corner is the average
// tile height of the road tiles around it. Shared corners therefore give both neighbours
// the exact same seam height, so flat roads stay crisp and a height step becomes a
// continuous sloped ramp instead of two disconnected plates. The tile centre stays at the
// real tile height so wheel and cargo placement keep matching the simulation.
//
// Layering:
// - road-layer-deck: sloped asphalt deck with a lighter tint on ramp tiles.
// - road-layer-markings: center lines that follow the deck height; ramp markings are amber.
// - road-layer-edges: light edge strips on exposed road borders, accent-coloured (blue
//   uphill, amber downhill) next to land at a different height.
// - road-layer-skirts: retaining walls under exposed edges above lower ground or water.
// - road-layer-piers: supports under elevated exposed edges, giving bridge-like spans next
//   to water or across a grade drop.
//
// The layer only reads roads and heights. It never changes simulation data.

export interface RoadDeckTile {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly baseY: number;
  readonly ramp: boolean;
  readonly north: boolean;
  readonly east: boolean;
  readonly south: boolean;
  readonly west: boolean;
}

export interface RoadRampEdge {
  readonly aIndex: number;
  readonly bIndex: number;
  readonly a: { readonly x: number; readonly y: number };
  readonly b: { readonly x: number; readonly y: number };
  readonly direction: 'east' | 'south';
  readonly aHeight: number;
  readonly bHeight: number;
  readonly heightDelta: number;
}

export interface RoadLayerData {
  readonly mapSize: number;
  readonly heights: readonly number[];
  readonly tiles: readonly RoadDeckTile[];
  readonly rampEdges: readonly RoadRampEdge[];
  readonly rampTileCount: number;
  readonly cornerStride: number;
  // (mapSize + 1) ^ 2 heights shared by road tiles. NaN where no road tile touches a corner.
  readonly cornerY: Float32Array;
}

export interface RoadLayerCounts {
  roadTiles: number;
  rampTiles: number;
  rampEdges: number;
  markingArms: number;
  edgeSides: number;
  skirts: number;
  piers: number;
}

export const ROAD_LAYER_STYLE = Object.freeze({
  deckColor: 0x4a5058,
  rampDeckColor: 0x5e6872,
  // Keeps the deck above the terrain flat pad so the two never z-fight.
  deckLift: 0.028,
  edgeColor: 0xe6e0d2,
  uphillColor: 0x78c4e6,
  downhillColor: 0xf0b24a,
  markingColor: 0xf0e8cf,
  rampMarkingColor: 0xf6d58f,
  skirtColor: 0x736d62,
  pierColor: 0x5d5850,
  edgeWidth: 0.055,
  edgeLift: 0.006,
  markingHalfWidth: 0.03,
  markingMargin: 0.11,
  markingLift: 0.014,
  skirtMinDrop: 0.06,
  pierMinDrop: 0.34,
  pierInset: 0.14,
  pierSize: 0.13,
  pierMinHeight: 0.14,
  waterBedY: WATER_LEVEL - 0.2,
});

function validateInput(
  roads: readonly boolean[],
  heights: readonly number[],
  size: number,
): void {
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error('Map size must be a positive integer.');
  }
  const count = size * size;
  if (!roads || roads.length !== count) {
    throw new Error('Roads must have mapSize * mapSize entries.');
  }
  if (!heights || heights.length !== count) {
    throw new Error('Heights must have mapSize * mapSize entries.');
  }
  for (let i = 0; i < count; i++) {
    const h = heights[i];
    if (typeof h !== 'number' || !Number.isFinite(h)) {
      throw new Error('Heights must be finite numbers.');
    }
  }
}

// Read the grade facts for every road tile and build the shared corner height grid.
export function buildRoadLayerData(
  roads: readonly boolean[],
  heights: readonly number[],
  size: number,
): RoadLayerData {
  validateInput(roads, heights, size);
  const stride = size + 1;
  const sums = new Float64Array(stride * stride);
  const cornerCounts = new Uint16Array(stride * stride);

  const isRoadLand = (x: number, y: number): boolean =>
    x >= 0 &&
    y >= 0 &&
    x < size &&
    y < size &&
    roads[y * size + x] === true &&
    heights[y * size + x] > 0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (roads[i] !== true || heights[i] <= 0) continue;
      const top = tileTopY(heights[i]) + ROAD_LAYER_STYLE.deckLift;
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const corner = (y + dy) * stride + (x + dx);
          sums[corner] += top;
          cornerCounts[corner] += 1;
        }
      }
    }
  }

  const cornerY = new Float32Array(stride * stride);
  for (let i = 0; i < cornerY.length; i++) {
    cornerY[i] = cornerCounts[i] > 0 ? sums[i] / cornerCounts[i] : Number.NaN;
  }

  const tiles: RoadDeckTile[] = [];
  const tileByIndex = new Map<number, RoadDeckTile>();
  let rampTileCount = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (roads[i] !== true || heights[i] <= 0) continue;
      const height = heights[i];
      const north = isRoadLand(x, y - 1);
      const east = isRoadLand(x + 1, y);
      const south = isRoadLand(x, y + 1);
      const west = isRoadLand(x - 1, y);
      const ramp =
        (north && heights[i - size] !== height) ||
        (east && heights[i + 1] !== height) ||
        (south && heights[i + size] !== height) ||
        (west && heights[i - 1] !== height);
      if (ramp) rampTileCount += 1;
      const tile = Object.freeze({
        index: i,
        x,
        y,
        height,
        baseY: tileTopY(height) + ROAD_LAYER_STYLE.deckLift,
        ramp,
        north,
        east,
        south,
        west,
      });
      tiles.push(tile);
      tileByIndex.set(i, tile);
    }
  }

  const rampEdges: RoadRampEdge[] = [];
  for (const tile of tiles) {
    if (tile.east) {
      const other = tileByIndex.get(tile.index + 1);
      if (other && other.height !== tile.height) {
        rampEdges.push(
          Object.freeze({
            aIndex: tile.index,
            bIndex: other.index,
            a: Object.freeze({ x: tile.x, y: tile.y }),
            b: Object.freeze({ x: other.x, y: other.y }),
            direction: 'east',
            aHeight: tile.height,
            bHeight: other.height,
            heightDelta: other.height - tile.height,
          }),
        );
      }
    }
    if (tile.south) {
      const other = tileByIndex.get(tile.index + size);
      if (other && other.height !== tile.height) {
        rampEdges.push(
          Object.freeze({
            aIndex: tile.index,
            bIndex: other.index,
            a: Object.freeze({ x: tile.x, y: tile.y }),
            b: Object.freeze({ x: other.x, y: other.y }),
            direction: 'south',
            aHeight: tile.height,
            bHeight: other.height,
            heightDelta: other.height - tile.height,
          }),
        );
      }
    }
  }

  return Object.freeze({
    mapSize: size,
    heights,
    tiles: Object.freeze(tiles),
    rampEdges: Object.freeze(rampEdges),
    rampTileCount,
    cornerStride: stride,
    cornerY,
  });
}

interface Vertex3 {
  x: number;
  y: number;
  z: number;
}

function pushTri(
  positions: number[],
  colors: number[],
  a: Vertex3,
  b: Vertex3,
  c: Vertex3,
  color: THREE.Color,
): void {
  positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let i = 0; i < 3; i++) colors.push(color.r, color.g, color.b);
}

function pushQuadUp(
  positions: number[],
  colors: number[],
  sw: Vertex3,
  se: Vertex3,
  ne: Vertex3,
  nw: Vertex3,
  color: THREE.Color,
): void {
  pushTri(positions, colors, sw, se, ne, color);
  pushTri(positions, colors, sw, ne, nw, color);
}

function cornerHeight(data: RoadLayerData, cx: number, cy: number): number {
  return data.cornerY[cy * data.cornerStride + cx];
}

function createDeckMesh(data: RoadLayerData): THREE.Mesh | null {
  if (data.tiles.length === 0) return null;
  const { size } = { size: data.mapSize };
  const positions: number[] = [];
  const colors: number[] = [];
  const base = new THREE.Color(ROAD_LAYER_STYLE.deckColor);
  const ramp = new THREE.Color(ROAD_LAYER_STYLE.rampDeckColor);
  const color = new THREE.Color();

  for (const tile of data.tiles) {
    const x0 = tileCornerX(tile.x, size);
    const z0 = tileCornerZ(tile.y, size);
    const x1 = x0 + TILE_SIZE;
    const z1 = z0 + TILE_SIZE;
    const xc = x0 + TILE_SIZE / 2;
    const zc = z0 + TILE_SIZE / 2;

    const yNW = cornerHeight(data, tile.x, tile.y);
    const yNE = cornerHeight(data, tile.x + 1, tile.y);
    const ySE = cornerHeight(data, tile.x + 1, tile.y + 1);
    const ySW = cornerHeight(data, tile.x, tile.y + 1);
    const yC = tile.baseY;

    const shade = 0.94 + (0.1 * (((tile.x * 73856093) ^ (tile.y * 19349663)) & 15)) / 15;
    color.copy(base);
    if (tile.ramp) color.lerp(ramp, 0.6);
    color.multiplyScalar(shade);

    const center: Vertex3 = { x: xc, y: yC, z: zc };
    // Ring order keeps every fan triangle up-facing: SW, S, SE, E, NE, N, NW, W.
    const ring: Vertex3[] = [
      { x: x0, y: ySW, z: z1 },
      { x: xc, y: (ySW + ySE) / 2, z: z1 },
      { x: x1, y: ySE, z: z1 },
      { x: x1, y: (ySE + yNE) / 2, z: zc },
      { x: x1, y: yNE, z: z0 },
      { x: xc, y: (yNE + yNW) / 2, z: z0 },
      { x: x0, y: yNW, z: z0 },
      { x: x0, y: (yNW + ySW) / 2, z: zc },
    ];
    for (let i = 0; i < 8; i++) {
      pushTri(positions, colors, center, ring[i], ring[(i + 1) % 8], color);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'road-layer-deck';
  return mesh;
}

function pushHorizontalMark(
  positions: number[],
  colors: number[],
  xMin: number,
  xMax: number,
  zCenter: number,
  halfWidth: number,
  yAtXMin: number,
  yAtXMax: number,
  color: THREE.Color,
): void {
  const zMin = zCenter - halfWidth;
  const zMax = zCenter + halfWidth;
  pushQuadUp(
    positions,
    colors,
    { x: xMin, y: yAtXMin, z: zMax },
    { x: xMax, y: yAtXMax, z: zMax },
    { x: xMax, y: yAtXMax, z: zMin },
    { x: xMin, y: yAtXMin, z: zMin },
    color,
  );
}

function pushVerticalMark(
  positions: number[],
  colors: number[],
  xCenter: number,
  halfWidth: number,
  zMin: number,
  zMax: number,
  yAtZMin: number,
  yAtZMax: number,
  color: THREE.Color,
): void {
  const xMin = xCenter - halfWidth;
  const xMax = xCenter + halfWidth;
  pushQuadUp(
    positions,
    colors,
    { x: xMin, y: yAtZMax, z: zMax },
    { x: xMax, y: yAtZMax, z: zMax },
    { x: xMax, y: yAtZMin, z: zMin },
    { x: xMin, y: yAtZMin, z: zMin },
    color,
  );
}

function createMarkingsMesh(data: RoadLayerData): { mesh: THREE.Mesh | null; arms: number } {
  if (data.tiles.length === 0) return { mesh: null, arms: 0 };
  const { size } = { size: data.mapSize };
  const positions: number[] = [];
  const colors: number[] = [];
  const plain = new THREE.Color(ROAD_LAYER_STYLE.markingColor);
  const rampColor = new THREE.Color(ROAD_LAYER_STYLE.rampMarkingColor);
  const half = ROAD_LAYER_STYLE.markingHalfWidth;
  const margin = ROAD_LAYER_STYLE.markingMargin;
  const lift = ROAD_LAYER_STYLE.markingLift;
  const halfTile = TILE_SIZE / 2;
  // Height interpolation fraction from the tile center to the inset arm end.
  const armT = 1 - margin / halfTile;
  let arms = 0;

  for (const tile of data.tiles) {
    const x0 = tileCornerX(tile.x, size);
    const z0 = tileCornerZ(tile.y, size);
    const x1 = x0 + TILE_SIZE;
    const z1 = z0 + TILE_SIZE;
    const xc = x0 + TILE_SIZE / 2;
    const zc = z0 + TILE_SIZE / 2;
    const yC = tile.baseY + lift;

    const yNW = cornerHeight(data, tile.x, tile.y);
    const yNE = cornerHeight(data, tile.x + 1, tile.y);
    const ySE = cornerHeight(data, tile.x + 1, tile.y + 1);
    const ySW = cornerHeight(data, tile.x, tile.y + 1);
    const yN = (yNW + yNE) / 2;
    const yE = (yNE + ySE) / 2;
    const yS = (ySW + ySE) / 2;
    const yW = (yNW + ySW) / 2;
    const color = tile.ramp ? rampColor : plain;

    if (!tile.north && !tile.east && !tile.south && !tile.west) {
      pushHorizontalMark(
        positions,
        colors,
        xc - 0.16,
        xc + 0.16,
        zc,
        half,
        yC,
        yC,
        color,
      );
      arms += 1;
      continue;
    }

    if (tile.north) {
      const endZ = z0 + margin;
      const yEnd = tile.baseY + (yN - tile.baseY) * armT + lift;
      pushVerticalMark(positions, colors, xc, half, endZ, zc, yEnd, yC, color);
      arms += 1;
    }
    if (tile.south) {
      const endZ = z1 - margin;
      const yEnd = tile.baseY + (yS - tile.baseY) * armT + lift;
      pushVerticalMark(positions, colors, xc, half, zc, endZ, yC, yEnd, color);
      arms += 1;
    }
    if (tile.west) {
      const endX = x0 + margin;
      const yEnd = tile.baseY + (yW - tile.baseY) * armT + lift;
      pushHorizontalMark(positions, colors, endX, xc, zc, half, yEnd, yC, color);
      arms += 1;
    }
    if (tile.east) {
      const endX = x1 - margin;
      const yEnd = tile.baseY + (yE - tile.baseY) * armT + lift;
      pushHorizontalMark(positions, colors, xc, endX, zc, half, yC, yEnd, color);
      arms += 1;
    }
  }

  if (positions.length === 0) return { mesh: null, arms };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.MeshBasicMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'road-layer-markings';
  return { mesh, arms };
}

type SideKey = 'north' | 'east' | 'south' | 'west';

interface SideSpec {
  readonly key: SideKey;
  readonly nx: number;
  readonly ny: number;
  // Edge endpoints A and B on the road deck, and the two matching corners for edge strips.
  readonly ax: number;
  readonly az: number;
  readonly ay: number;
  readonly bx: number;
  readonly bz: number;
  readonly by: number;
  // Inner edge strip endpoints (inset toward the tile center).
  readonly iax: number;
  readonly iaz: number;
  readonly iay: number;
  readonly ibx: number;
  readonly ibz: number;
  readonly iby: number;
  // Midpoint position and pier placement inset from the exposed edge.
  readonly mx: number;
  readonly mz: number;
  readonly pierX: number;
  readonly pierZ: number;
}

interface SidesResult {
  edges: THREE.Mesh | null;
  skirts: THREE.Mesh | null;
  piers: THREE.Mesh | null;
  edgeSides: number;
  skirtsCount: number;
  piersCount: number;
}

function createRoadSides(
  data: RoadLayerData,
  heights: readonly number[],
  tileByIndex: ReadonlyMap<number, RoadDeckTile>,
): SidesResult {
  const size = data.mapSize;
  const edgePositions: number[] = [];
  const edgeColors: number[] = [];
  const skirtPositions: number[] = [];
  const skirtColors: number[] = [];
  const pierParts: ReturnType<typeof part>[] = [];
  const plainEdge = new THREE.Color(ROAD_LAYER_STYLE.edgeColor);
  const uphill = new THREE.Color(ROAD_LAYER_STYLE.uphillColor);
  const downhill = new THREE.Color(ROAD_LAYER_STYLE.downhillColor);
  const skirtColor = new THREE.Color(ROAD_LAYER_STYLE.skirtColor);
  const waterBedY = ROAD_LAYER_STYLE.waterBedY;
  const width = ROAD_LAYER_STYLE.edgeWidth;
  const lift = ROAD_LAYER_STYLE.edgeLift;
  const k = (width / (TILE_SIZE / 2)) * 1;

  let edgeSides = 0;
  let skirtsCount = 0;
  let piersCount = 0;

  for (const tile of data.tiles) {
    const x0 = tileCornerX(tile.x, size);
    const z0 = tileCornerZ(tile.y, size);
    const x1 = x0 + TILE_SIZE;
    const z1 = z0 + TILE_SIZE;
    const xc = x0 + TILE_SIZE / 2;
    const zc = z0 + TILE_SIZE / 2;
    const yC = tile.baseY;
    const yNW = cornerHeight(data, tile.x, tile.y);
    const yNE = cornerHeight(data, tile.x + 1, tile.y);
    const ySE = cornerHeight(data, tile.x + 1, tile.y + 1);
    const ySW = cornerHeight(data, tile.x, tile.y + 1);

    const insetX = ROAD_LAYER_STYLE.pierInset;
    const sides: SideSpec[] = [
      {
        key: 'north',
        nx: tile.x,
        ny: tile.y - 1,
        ax: x0,
        az: z0,
        ay: yNW,
        bx: x1,
        bz: z0,
        by: yNE,
        iax: x0,
        iaz: z0 + width,
        iay: yNW + (yC - yNW) * k,
        ibx: x1,
        ibz: z0 + width,
        iby: yNE + (yC - yNE) * k,
        mx: xc,
        mz: z0,
        pierX: xc,
        pierZ: z0 + insetX,
      },
      {
        key: 'east',
        nx: tile.x + 1,
        ny: tile.y,
        ax: x1,
        az: z0,
        ay: yNE,
        bx: x1,
        bz: z1,
        by: ySE,
        iax: x1 - width,
        iaz: z0,
        iay: yNE + (yC - yNE) * k,
        ibx: x1 - width,
        ibz: z1,
        iby: ySE + (yC - ySE) * k,
        mx: x1,
        mz: zc,
        pierX: x1 - insetX,
        pierZ: zc,
      },
      {
        key: 'south',
        nx: tile.x,
        ny: tile.y + 1,
        ax: x0,
        az: z1,
        ay: ySW,
        bx: x1,
        bz: z1,
        by: ySE,
        iax: x0,
        iaz: z1 - width,
        iay: ySW + (yC - ySW) * k,
        ibx: x1,
        ibz: z1 - width,
        iby: ySE + (yC - ySE) * k,
        mx: xc,
        mz: z1,
        pierX: xc,
        pierZ: z1 - insetX,
      },
      {
        key: 'west',
        nx: tile.x - 1,
        ny: tile.y,
        ax: x0,
        az: z0,
        ay: yNW,
        bx: x0,
        bz: z1,
        by: ySW,
        iax: x0 + width,
        iaz: z0,
        iay: yNW + (yC - yNW) * k,
        ibx: x0 + width,
        ibz: z1,
        iby: ySW + (yC - ySW) * k,
        mx: x0,
        mz: zc,
        pierX: x0 + insetX,
        pierZ: zc,
      },
    ];

    for (const side of sides) {
      const inBounds =
        side.nx >= 0 && side.ny >= 0 && side.nx < size && side.ny < size;
      const neighborIndex = inBounds ? side.ny * size + side.nx : -1;
      const neighborIsRoad = inBounds && tileByIndex.has(neighborIndex);
      if (neighborIsRoad) continue;

      edgeSides += 1;
      const neighborHeight = inBounds ? heights[neighborIndex] : 0;
      const neighborLand = inBounds && neighborHeight > 0;
      const accent = neighborLand && neighborHeight !== tile.height;
      const color = accent ? (neighborHeight > tile.height ? uphill : downhill) : plainEdge;

      const a: Vertex3 = { x: side.ax, y: side.ay + lift, z: side.az };
      const b: Vertex3 = { x: side.bx, y: side.by + lift, z: side.bz };
      const ia: Vertex3 = { x: side.iax, y: side.iay + lift, z: side.iaz };
      const ib: Vertex3 = { x: side.ibx, y: side.iby + lift, z: side.ibz };

      if (side.key === 'north') {
        // z0 is north (zMin); inner strip lies south of the outer edge.
        pushQuadUp(edgePositions, edgeColors, ia, ib, b, a, color);
      } else if (side.key === 'south') {
        pushQuadUp(edgePositions, edgeColors, a, b, ib, ia, color);
      } else if (side.key === 'west') {
        pushQuadUp(edgePositions, edgeColors, b, ib, ia, a, color);
      } else {
        pushQuadUp(edgePositions, edgeColors, ib, b, a, ia, color);
      }

      // Out-of-bounds edges only get the top edge strip; no walls or supports off the map.
      if (!inBounds) continue;
      const ground = neighborLand ? tileTopY(neighborHeight) : waterBedY;
      const bottomA = Math.min(ground, side.ay) - (ground < side.ay ? 0.01 : 0);
      const bottomB = Math.min(ground, side.by) - (ground < side.by ? 0.01 : 0);
      const drop = Math.max(side.ay - ground, side.by - ground);

      if (drop > ROAD_LAYER_STYLE.skirtMinDrop) {
        skirtsCount += 1;
        const aTop: Vertex3 = { x: side.ax, y: side.ay, z: side.az };
        const bTop: Vertex3 = { x: side.bx, y: side.by, z: side.bz };
        const bBottom: Vertex3 = { x: side.bx, y: bottomB, z: side.bz };
        const aBottom: Vertex3 = { x: side.ax, y: bottomA, z: side.az };
        pushTri(skirtPositions, skirtColors, aTop, bTop, bBottom, skirtColor);
        pushTri(skirtPositions, skirtColors, aTop, bBottom, aBottom, skirtColor);
      }

      if ((!neighborLand || drop >= ROAD_LAYER_STYLE.pierMinDrop) && drop > ROAD_LAYER_STYLE.skirtMinDrop) {
        const top = (side.ay + side.by) / 2 - 0.02;
        const bottom = Math.min(ground, top) - 0.01;
        const height = top - bottom;
        if (height >= ROAD_LAYER_STYLE.pierMinHeight) {
          const sizeP = ROAD_LAYER_STYLE.pierSize;
          pierParts.push(
            part(
              new THREE.BoxGeometry(sizeP, height, sizeP),
              ROAD_LAYER_STYLE.pierColor,
              side.pierX,
              (top + bottom) / 2,
              side.pierZ,
            ),
          );
          piersCount += 1;
        }
      }
    }
  }

  let edges: THREE.Mesh | null = null;
  if (edgePositions.length > 0) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePositions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(edgeColors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    edges = new THREE.Mesh(geometry, material);
    edges.name = 'road-layer-edges';
  }

  let skirts: THREE.Mesh | null = null;
  if (skirtPositions.length > 0) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(skirtPositions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(skirtColors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const material = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    skirts = new THREE.Mesh(geometry, material);
    skirts.name = 'road-layer-skirts';
  }

  let piers: THREE.Mesh | null = null;
  if (pierParts.length > 0) {
    const geometry = mergeParts(pierParts);
    const material = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    piers = new THREE.Mesh(geometry, material);
    piers.name = 'road-layer-piers';
  }

  return { edges, skirts, piers, edgeSides, skirtsCount, piersCount };
}

// Build the grade-aware road layer group.
export function createRoadLayer(
  roads: readonly boolean[],
  heights: readonly number[],
  size: number,
): THREE.Group;
export function createRoadLayer(data: RoadLayerData): THREE.Group;
export function createRoadLayer(
  source: RoadLayerData | readonly boolean[],
  heights?: readonly number[],
  size?: number,
): THREE.Group {
  const data: RoadLayerData = Array.isArray(source)
    ? buildRoadLayerData(source as readonly boolean[], heights as readonly number[], size as number)
    : (source as RoadLayerData);

  const tileByIndex = new Map<number, RoadDeckTile>();
  for (const tile of data.tiles) tileByIndex.set(tile.index, tile);

  const group = new THREE.Group();
  group.name = 'road-layer';

  const deck = createDeckMesh(data);
  if (deck) group.add(deck);
  const markings = createMarkingsMesh(data);
  if (markings.mesh) group.add(markings.mesh);
  const sides = createRoadSides(data, data.heights, tileByIndex);
  if (sides.edges) group.add(sides.edges);
  if (sides.skirts) group.add(sides.skirts);
  if (sides.piers) group.add(sides.piers);

  const counts: RoadLayerCounts = {
    roadTiles: data.tiles.length,
    rampTiles: data.rampTileCount,
    rampEdges: data.rampEdges.length,
    markingArms: markings.arms,
    edgeSides: sides.edgeSides,
    skirts: sides.skirtsCount,
    piers: sides.piersCount,
  };
  group.userData = counts;
  return group;
}

// Free every geometry and material in a road layer group.
export function disposeRoadLayer(group: THREE.Group): void {
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const instanced = object as THREE.InstancedMesh;
    if (instanced.isInstancedMesh) instanced.dispose();
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else if (material) {
      material.dispose();
    }
  });
  group.clear();
}
