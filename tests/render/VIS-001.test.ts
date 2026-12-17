import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { WATER_LEVEL } from '../../src/render/constants';
import { tileCornerX, tileCornerZ, tileTopY } from '../../src/render/coords';
import {
  ROAD_LAYER_STYLE,
  buildRoadLayerData,
  createRoadLayer,
  disposeRoadLayer,
} from '../../src/render/layers/roadLayer';
import {
  TERRAIN_LAYER_STYLE,
  buildTerrainLayerData,
  createTerrainLayer,
  disposeTerrainLayer,
} from '../../src/render/layers/terrainLayer';
import { createTerrainSurface, type TerrainSurface } from '../../src/render/terrain';

function flatMap(size: number, fill: number): { roads: boolean[]; heights: number[]; flat: Uint8Array } {
  return {
    roads: new Array<boolean>(size * size).fill(false),
    heights: new Array<number>(size * size).fill(fill),
    flat: new Uint8Array(size * size),
  };
}

function meshNamed(group: THREE.Group, name: string): THREE.Mesh | null {
  const obj = group.getObjectByName(name);
  return obj ? (obj as THREE.Mesh) : null;
}

function colorCount(attribute: THREE.BufferAttribute, hex: number, tolerance = 4): number {
  const expected = new THREE.Color(hex);
  let count = 0;
  for (let i = 0; i < attribute.count; i++) {
    if (
      Math.abs(attribute.getX(i) - expected.r) < 1e-3 &&
      Math.abs(attribute.getY(i) - expected.g) < 1e-3 &&
      Math.abs(attribute.getZ(i) - expected.b) < 1e-3
    ) {
      count++;
    }
  }
  void tolerance;
  return count;
}

function uniqueVertices(mesh: THREE.Mesh, precision = 5): THREE.Vector3[] {
  const attr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  const map = new Map<string, THREE.Vector3>();
  for (let i = 0; i < attr.count; i++) {
    const x = attr.getX(i);
    const y = attr.getY(i);
    const z = attr.getZ(i);
    const key = `${x.toFixed(precision)},${y.toFixed(precision)},${z.toFixed(precision)}`;
    if (!map.has(key)) map.set(key, new THREE.Vector3(x, y, z));
  }
  return [...map.values()];
}

function yRange(mesh: THREE.Mesh): { min: number; max: number } {
  const attr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < attr.count; i++) {
    const y = attr.getY(i);
    if (y < min) min = y;
    if (y > max) max = y;
  }
  return { min, max };
}

function collectResources(group: THREE.Group): {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
} {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const addMaterial = (material: THREE.Material | THREE.Material[]): void => {
    if (Array.isArray(material)) {
      for (const entry of material) materials.add(entry);
    } else if (material) {
      materials.add(material);
    }
  };
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      if (mesh.geometry) geometries.add(mesh.geometry);
      addMaterial(mesh.material);
    } else if ((obj as THREE.LineSegments).isLineSegments) {
      const line = obj as THREE.LineSegments;
      if (line.geometry) geometries.add(line.geometry);
      addMaterial(line.material);
    }
  });
  return { geometries, materials };
}

function expectDisposed(group: THREE.Group, dispose: (group: THREE.Group) => void): void {
  const { geometries, materials } = collectResources(group);
  let disposed = 0;
  for (const geometry of geometries) geometry.addEventListener('dispose', () => disposed++);
  for (const material of materials) material.addEventListener('dispose', () => disposed++);
  dispose(group);
  expect(disposed).toBe(geometries.size + materials.size);
  expect(group.children.length).toBe(0);
}

function makeRampMap(): {
  size: number;
  roads: boolean[];
  heights: number[];
  flat: Uint8Array;
} {
  const size = 4;
  const roads = new Array<boolean>(size * size).fill(false);
  const heights = new Array<number>(size * size).fill(0);
  // A straight road climbing one level: (1,1) height 1 -> (2,1) height 2 -> (3,1) height 2.
  heights[1 * size + 1] = 1;
  heights[1 * size + 2] = 2;
  heights[1 * size + 3] = 2;
  roads[1 * size + 1] = true;
  roads[1 * size + 2] = true;
  roads[1 * size + 3] = true;
  return { size, roads, heights, flat: new Uint8Array(size * size) };
}

describe('VIS-001 terrain and road grade layers', () => {
  test('terrain data marks flat pads, uphill/downhill ramp edges and height contours', () => {
    const size = 3;
    // 0 = water. Row 0: [water, natural h1, natural h2]
    //              Row 1: [water, flat h1,   flat h2]
    //              Row 2: [natural h1, natural h1, natural h2]
    const heights = [0, 1, 2, 0, 1, 2, 1, 1, 2];
    const flat = new Uint8Array(size * size);
    flat[1 * size + 1] = 1;
    flat[1 * size + 2] = 1;
    const heightsBefore = [...heights];
    const flatBefore = [...flat];
    const surface = createTerrainSurface(heights, size, flat);
    const data = buildTerrainLayerData(surface);

    expect(data.flatTiles).toBe(2);
    expect(data.slopedTiles).toBe(4);
    expect(data.padBoundaries.length).toBe(8);
    expect(data.rampEdges.length).toBe(2);
    expect(data.gradeChangeEdges).toBe(3);
    expect(data.contourEdges.length).toBe(2);
    expect(Object.isFrozen(data)).toBe(true);
    expect(Object.isFrozen(data.padBoundaries)).toBe(true);

    const findBoundary = (x: number, y: number, side: string) =>
      data.padBoundaries.find((b) => b.x === x && b.y === y && b.side === side);
    const lowerEast = findBoundary(1, 1, 'east');
    expect(lowerEast).toMatchObject({
      height: 1,
      neighborLand: true,
      neighborFlat: true,
      neighborHeight: 2,
      heightDelta: 1,
      gradeChange: true,
      ramp: true,
    });
    const upperWest = findBoundary(2, 1, 'west');
    expect(upperWest).toMatchObject({
      height: 2,
      neighborLand: true,
      neighborFlat: true,
      neighborHeight: 1,
      heightDelta: -1,
      gradeChange: true,
      ramp: true,
    });
    expect(findBoundary(1, 1, 'west')).toMatchObject({
      neighborLand: false,
      neighborHeight: null,
      heightDelta: 0,
      gradeChange: false,
      ramp: false,
    });
    expect(findBoundary(1, 1, 'north')).toMatchObject({
      neighborLand: true,
      neighborFlat: false,
      neighborHeight: 1,
      heightDelta: 0,
      gradeChange: false,
      ramp: false,
    });
    expect(data.rampEdges.every((b) => b.ramp)).toBe(true);
    expect(data.rampEdges.map((b) => `${b.x},${b.y},${b.side}`).sort()).toEqual([
      '1,1,east',
      '2,1,west',
    ]);

    // Contours cover natural height edges, but not the two flat pads edge (curbs mark that one).
    expect(
      data.contourEdges.map((edge) => `${edge.a.x},${edge.a.y}>${edge.b.x},${edge.b.y}`).sort(),
    ).toEqual(['1,0>2,0', '1,2>2,2']);
    for (const edge of data.contourEdges) {
      expect(edge.aFlat).toBe(false);
      expect(edge.bFlat).toBe(false);
      expect(Math.abs(edge.heightDelta)).toBe(1);
    }
    expect(heights).toEqual(heightsBefore);
    expect([...flat]).toEqual(flatBefore);
    expect(() => buildTerrainLayerData({ size: 0 } as unknown as TerrainSurface)).toThrow(
      'positive map size',
    );

    // A surface with no flat pads has no curbs, but contours still describe the hills.
    const naturalSurface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const naturalData = buildTerrainLayerData(naturalSurface);
    expect(naturalData.flatTiles).toBe(0);
    expect(naturalData.padBoundaries.length).toBe(0);
    expect(naturalData.rampEdges.length).toBe(0);
    expect(naturalData.contourEdges.length).toBeGreaterThan(0);
  });

  test('terrain layer draws pad curbs, colored grade edges and contours and frees resources', () => {
    const size = 3;
    const heights = [0, 1, 2, 0, 1, 2, 1, 1, 2];
    const flat = new Uint8Array(size * size);
    flat[1 * size + 1] = 1;
    flat[1 * size + 2] = 1;
    const surface = createTerrainSurface(heights, size, flat);
    const data = buildTerrainLayerData(surface);
    const group = createTerrainLayer(surface, 12345);
    expect(group.name).toBe('terrain-layer');
    expect(group.children.map((child) => child.name)).toEqual([
      'terrain-layer-base',
      'terrain-layer-pad-curbs',
      'terrain-layer-contours',
    ]);
    expect(group.userData).toEqual({
      flatTiles: 2,
      slopedTiles: 4,
      padBoundaries: 8,
      rampEdges: 2,
      contourEdges: 2,
      gradeChangeEdges: 3,
    });

    const base = meshNamed(group, 'terrain-layer-base');
    expect(base).not.toBeNull();
    expect(base!.geometry.getAttribute('position').count).toBeGreaterThanOrEqual(size * size * 6);
    expect(base!.material).toBeInstanceOf(THREE.MeshLambertMaterial);

    // Pad curbs: 6 vertices per boundary edge, all facing up, lifted above the pad top.
    const curbs = meshNamed(group, 'terrain-layer-pad-curbs');
    expect(curbs).not.toBeNull();
    const curbPos = curbs!.geometry.getAttribute('position') as THREE.BufferAttribute;
    const curbCol = curbs!.geometry.getAttribute('color') as THREE.BufferAttribute;
    const curbNormal = curbs!.geometry.getAttribute('normal') as THREE.BufferAttribute;
    expect(curbPos.count).toBe(8 * 6);
    expect(curbCol.count).toBe(curbPos.count);
    expect(colorCount(curbCol, TERRAIN_LAYER_STYLE.uphillColor)).toBe(6);
    expect(colorCount(curbCol, TERRAIN_LAYER_STYLE.downhillColor)).toBe(6);
    expect(colorCount(curbCol, TERRAIN_LAYER_STYLE.curbColor)).toBe(36);
    const lowY = tileTopY(1) + TERRAIN_LAYER_STYLE.curbLift;
    const highY = tileTopY(2) + TERRAIN_LAYER_STYLE.curbLift;
    let lowCount = 0;
    let highCount = 0;
    for (let i = 0; i < curbPos.count; i++) {
      if (Math.abs(curbPos.getY(i) - lowY) < 1e-6) lowCount++;
      if (Math.abs(curbPos.getY(i) - highY) < 1e-6) highCount++;
      expect(curbNormal.getY(i)).toBeGreaterThan(0.99);
    }
    expect(lowCount).toBe(24);
    expect(highCount).toBe(24);
    const curbBox = new THREE.Box3().setFromObject(curbs!);
    expect(curbBox.min.y).toBeGreaterThan(tileTopY(1));
    expect(curbBox.max.y).toBeLessThan(tileTopY(2) + 0.1);

    // Contour lines follow the two shared natural edges at the lifted surface height.
    const contours = group.getObjectByName('terrain-layer-contours') as THREE.LineSegments | undefined;
    expect(contours).toBeDefined();
    expect(contours!.isLineSegments).toBe(true);
    expect(contours!.renderOrder).toBe(1);
    const contourPos = contours!.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(contourPos.count).toBe(2 * 2);
    const contourLift = TERRAIN_LAYER_STYLE.contourLift;
    for (let i = 0; i < contourPos.count; i++) {
      expect(Number.isFinite(contourPos.getX(i))).toBe(true);
      expect(Number.isFinite(contourPos.getY(i))).toBe(true);
      expect(contourPos.getY(i)).toBeGreaterThan(WATER_LEVEL - TERRAIN_LAYER_STYLE.curbLift);
    }
    // Contours follow the higher side of every shared edge, lifted by the style offset.
    const cornerOf = (tx: number, ty: number, corner: number): number =>
      surface.tileY[(ty * size + tx) * 4 + corner];
    data.contourEdges.forEach((edge, edgeIndex) => {
      const vertex = edgeIndex * 2;
      if (edge.direction === 'east') {
        const yNorth =
          Math.max(cornerOf(edge.a.x, edge.a.y, 1), cornerOf(edge.b.x, edge.b.y, 0)) +
          contourLift;
        const ySouth =
          Math.max(cornerOf(edge.a.x, edge.a.y, 3), cornerOf(edge.b.x, edge.b.y, 2)) +
          contourLift;
        expect(contourPos.getY(vertex)).toBeCloseTo(yNorth, 5);
        expect(contourPos.getY(vertex + 1)).toBeCloseTo(ySouth, 5);
      } else {
        const yWest =
          Math.max(cornerOf(edge.a.x, edge.a.y, 2), cornerOf(edge.b.x, edge.b.y, 0)) +
          contourLift;
        const yEast =
          Math.max(cornerOf(edge.a.x, edge.a.y, 3), cornerOf(edge.b.x, edge.b.y, 1)) +
          contourLift;
        expect(contourPos.getY(vertex)).toBeCloseTo(yWest, 5);
        expect(contourPos.getY(vertex + 1)).toBeCloseTo(yEast, 5);
      }
    });
    const contourMat = contours!.material as THREE.LineBasicMaterial;
    expect(contourMat.transparent).toBe(true);
    expect(contourMat.opacity).toBe(TERRAIN_LAYER_STYLE.contourOpacity);
    expect(contourMat.depthWrite).toBe(false);
    expect(contourMat.color.getHex()).toBe(TERRAIN_LAYER_STYLE.contourColor);

    // The visual layer is deterministic and disposal releases all geometry and materials.
    const again = createTerrainLayer(surface, 12345);
    const againCurbs = meshNamed(again, 'terrain-layer-pad-curbs')!;
    const againPos = againCurbs.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(againPos.count).toBe(curbPos.count);
    for (let i = 0; i < curbPos.count; i++) {
      expect(againPos.getY(i)).toBe(curbPos.getY(i));
    }
    expectDisposed(group, disposeTerrainLayer);
    expectDisposed(again, disposeTerrainLayer);

    // Natural-only surface: base and contours, no curbs.
    const naturalSurface = createTerrainSurface(heights, size, new Uint8Array(size * size));
    const naturalGroup = createTerrainLayer(naturalSurface, 7);
    expect(naturalGroup.children.map((c) => c.name)).toEqual([
      'terrain-layer-base',
      'terrain-layer-contours',
    ]);
    expectDisposed(naturalGroup, disposeTerrainLayer);
  });

  test('road data builds shared ramp corners and leaves flat roads unmarked as ramps', () => {
    const { size, roads, heights } = makeRampMap();
    const roadsBefore = [...roads];
    const heightsBefore = [...heights];
    const data = buildRoadLayerData(roads, heights, size);

    expect(data.mapSize).toBe(size);
    expect(data.cornerStride).toBe(size + 1);
    expect(data.tiles.length).toBe(3);
    expect(data.rampTileCount).toBe(2);
    expect(data.rampEdges.length).toBe(1);
    expect(data.rampEdges[0]).toMatchObject({
      a: { x: 1, y: 1 },
      b: { x: 2, y: 1 },
      direction: 'east',
      aHeight: 1,
      bHeight: 2,
      heightDelta: 1,
    });
    const at = (x: number, y: number) => data.tiles.find((tile) => tile.x === x && tile.y === y)!;
    expect(at(1, 1)).toMatchObject({ height: 1, ramp: true, east: true, west: false, north: false, south: false });
    expect(at(2, 1)).toMatchObject({ height: 2, ramp: true, east: true, west: true, north: false, south: false });
    expect(at(3, 1)).toMatchObject({ height: 2, ramp: false, east: false, west: true, north: false, south: false });

    const stride = data.cornerStride;
    const c = (cx: number, cy: number): number => data.cornerY[cy * stride + cx];
    const lift = ROAD_LAYER_STYLE.deckLift;
    // Shared corners average the two road tile heights and include the deck lift.
    expect(c(2, 1)).toBeCloseTo((tileTopY(1) + tileTopY(2)) / 2 + lift, 6);
    expect(c(2, 2)).toBeCloseTo((tileTopY(1) + tileTopY(2)) / 2 + lift, 6);
    // Outer corners take the single touching tile's height.
    expect(c(1, 1)).toBeCloseTo(tileTopY(1) + lift, 6);
    expect(c(1, 2)).toBeCloseTo(tileTopY(1) + lift, 6);
    expect(c(3, 1)).toBeCloseTo(tileTopY(2) + lift, 6);
    expect(c(4, 2)).toBeCloseTo(tileTopY(2) + lift, 6);
    // A corner not touched by a road tile is empty.
    expect(Number.isNaN(c(0, 0))).toBe(true);
    expect(Number.isNaN(c(4, 0))).toBe(true);
    expect(Number.isNaN(c(4, 4))).toBe(true);

    // No mutation of simulation arrays.
    expect(roads).toEqual(roadsBefore);
    expect(heights).toEqual(heightsBefore);
    expect(() => buildRoadLayerData(roads, heights, size + 1)).toThrow('mapSize * mapSize');
    expect(() => buildRoadLayerData(roads, heights, 0)).toThrow('positive integer');
    expect(() =>
      buildRoadLayerData(roads, heights.map((h, i) => (i === 0 ? Number.NaN : h)), size),
    ).toThrow('finite numbers');
    expect(() => createRoadLayer(new Array<boolean>(15).fill(true), heights, 4)).toThrow(
      'mapSize * mapSize',
    );
  });

  test('road layer renders a continuous ramp deck, amber ramp markings, edges and bridge supports', () => {
    const { size, roads, heights } = makeRampMap();
    const group = createRoadLayer(roads, heights, size);
    expect(group.name).toBe('road-layer');
    expect(group.children.map((child) => child.name)).toEqual([
      'road-layer-deck',
      'road-layer-markings',
      'road-layer-edges',
      'road-layer-skirts',
      'road-layer-piers',
    ]);
    expect(group.userData).toEqual({
      roadTiles: 3,
      rampTiles: 2,
      rampEdges: 1,
      markingArms: 4,
      edgeSides: 8,
      // Seven exposed sides face in-bounds water; the east border side has no walls off the map.
      skirts: 7,
      piers: 7,
    });

    const lift = ROAD_LAYER_STYLE.deckLift;
    const y1 = tileTopY(1) + lift;
    const y2 = tileTopY(2) + lift;
    const seam = (tileTopY(1) + tileTopY(2)) / 2 + lift;

    const deck = meshNamed(group, 'road-layer-deck')!;
    expect(deck).not.toBeNull();
    const deckPos = deck.geometry.getAttribute('position') as THREE.BufferAttribute;
    const deckCol = deck.geometry.getAttribute('color') as THREE.BufferAttribute;
    const deckNor = deck.geometry.getAttribute('normal') as THREE.BufferAttribute;
    expect(deckPos.count).toBe(3 * 8 * 3);
    expect(deckCol.count).toBe(deckPos.count);
    expect(deck.geometry.getIndex()).toBeNull();
    for (let i = 0; i < deckNor.count; i++) expect(deckNor.getY(i)).toBeGreaterThan(0);
    const deckY = yRange(deck);
    expect(deckY.min).toBeCloseTo(y1, 5);
    expect(deckY.max).toBeCloseTo(y2, 5);

    // Tile centers stay at their real tile heights: lower ramp tile, upper ramp tile, flat tile.
    const unique = uniqueVertices(deck);
    const hasVertex = (x: number, y: number, z: number): boolean =>
      unique.some(
        (v) => Math.abs(v.x - x) < 1e-5 && Math.abs(v.y - y) < 1e-5 && Math.abs(v.z - z) < 1e-5,
      );
    expect(hasVertex(tileCornerX(1, size) + 0.5, y1, tileCornerZ(1, size) + 0.5)).toBe(true);
    expect(hasVertex(tileCornerX(2, size) + 0.5, y2, tileCornerZ(1, size) + 0.5)).toBe(true);
    expect(hasVertex(tileCornerX(3, size) + 0.5, y2, tileCornerZ(1, size) + 0.5)).toBe(true);

    // The seam between the lower and upper ramp tiles is shared at the averaged height.
    const seamX = tileCornerX(2, size);
    const seamZ0 = tileCornerZ(1, size);
    const seamZ1 = tileCornerZ(2, size);
    const seamVerts = unique.filter(
      (v) => Math.abs(v.x - seamX) < 1e-5 && v.z >= seamZ0 - 1e-5 && v.z <= seamZ1 + 1e-5,
    );
    expect(seamVerts.length).toBeGreaterThanOrEqual(3);
    for (const v of seamVerts) expect(v.y).toBeCloseTo(seam, 5);

    // The flat upper tile is completely level.
    const flatTileVerts = unique.filter(
      (v) => v.x >= tileCornerX(3, size) - 1e-5 && v.z >= seamZ0 - 1e-5 && v.z <= seamZ1 + 1e-5,
    );
    expect(flatTileVerts.length).toBeGreaterThan(3);
    for (const v of flatTileVerts) expect(v.y).toBeCloseTo(y2, 5);

    // Ramp tiles are tinted lighter than plain asphalt tiles.
    let rampLum = 0;
    let rampCount = 0;
    let flatLum = 0;
    let flatCount = 0;
    for (let i = 0; i < deckPos.count; i++) {
      const lum = deckCol.getX(i) + deckCol.getY(i) + deckCol.getZ(i);
      if (deckPos.getX(i) < tileCornerX(2, size) - 1e-5) {
        rampLum += lum;
        rampCount++;
      } else if (deckPos.getX(i) > tileCornerX(3, size) + 1e-5) {
        flatLum += lum;
        flatCount++;
      }
    }
    expect(rampCount).toBeGreaterThan(0);
    expect(flatCount).toBeGreaterThan(0);
    expect(rampLum / rampCount).toBeGreaterThan(flatLum / flatCount);

    // Markings: 4 arms along the road, amber on ramp tiles and cream on the flat tile.
    const markings = meshNamed(group, 'road-layer-markings')!;
    expect(markings).not.toBeNull();
    const markPos = markings.geometry.getAttribute('position') as THREE.BufferAttribute;
    const markCol = markings.geometry.getAttribute('color') as THREE.BufferAttribute;
    expect(markPos.count).toBe(4 * 6);
    expect(colorCount(markCol, ROAD_LAYER_STYLE.rampMarkingColor)).toBe(18);
    expect(colorCount(markCol, ROAD_LAYER_STYLE.markingColor)).toBe(6);
    const markLift = ROAD_LAYER_STYLE.markingLift;
    const markUnique = uniqueVertices(markings);
    const centerLow = markUnique.find(
      (v) => Math.abs(v.x - (tileCornerX(1, size) + 0.5)) < 1e-5,
    );
    expect(centerLow).toBeDefined();
    expect(centerLow!.y).toBeCloseTo(y1 + markLift, 5);
    // The east arm ends inside the next tile, higher up the ramp than the center.
    const lowArmHigh = markUnique
      .filter(
        (v) => v.x > tileCornerX(1, size) + 0.51 && v.x < tileCornerX(2, size) - 1e-5,
      )
      .reduce((best, v) => Math.max(best, v.y), -Infinity);
    expect(lowArmHigh).toBeGreaterThan(y1 + markLift);
    expect(lowArmHigh).toBeLessThan(seam + markLift);
    const centerHigh = markUnique.find(
      (v) => Math.abs(v.x - (tileCornerX(2, size) + 0.5)) < 1e-5,
    );
    expect(centerHigh).toBeDefined();
    expect(centerHigh!.y).toBeCloseTo(y2 + markLift, 5);

    // Edges: light border strips around all exposed sides (8 sides, 6 vertices each).
    const edges = meshNamed(group, 'road-layer-edges')!;
    expect(edges).not.toBeNull();
    expect(edges.geometry.getAttribute('position').count).toBe(8 * 6);
    expect(
      colorCount(edges.geometry.getAttribute('color') as THREE.BufferAttribute, ROAD_LAYER_STYLE.edgeColor),
    ).toBe(48);
    const edgeRange = yRange(edges);
    expect(edgeRange.min).toBeGreaterThanOrEqual(y1 + ROAD_LAYER_STYLE.edgeLift - 1e-5);
    expect(edgeRange.max).toBeLessThanOrEqual(y2 + ROAD_LAYER_STYLE.edgeLift + 1e-5);

    // Skirts and piers drop from the elevated road edge into the water bed (bridge supports).
    const skirts = meshNamed(group, 'road-layer-skirts')!;
    expect(skirts).not.toBeNull();
    const skirtRange = yRange(skirts);
    expect(skirtRange.min).toBeLessThan(ROAD_LAYER_STYLE.waterBedY + 0.01);
    expect(skirtRange.max).toBeCloseTo(y2, 3);
    const skirtMat = skirts.material as THREE.MeshLambertMaterial;
    expect(skirtMat.side).toBe(THREE.DoubleSide);
    const piers = meshNamed(group, 'road-layer-piers')!;
    expect(piers).not.toBeNull();
    const pierRange = yRange(piers);
    expect(pierRange.min).toBeLessThan(ROAD_LAYER_STYLE.waterBedY + 0.02);
    expect(pierRange.max).toBeLessThan(y2);
    expect(pierRange.max).toBeGreaterThan(y1);
    expect(colorCount(piers.geometry.getAttribute('color') as THREE.BufferAttribute, ROAD_LAYER_STYLE.pierColor)).toBe(
      piers.geometry.getAttribute('position').count,
    );

    // Rebuilding from raw arrays or from prebuilt data gives the same deck.
    const again = createRoadLayer(roads, heights, size);
    const againDeck = meshNamed(again, 'road-layer-deck')!;
    const againPos = againDeck.geometry.getAttribute('position') as THREE.BufferAttribute;
    expect(againPos.count).toBe(deckPos.count);
    for (let i = 0; i < deckPos.count; i++) {
      expect(againPos.getX(i)).toBeCloseTo(deckPos.getX(i), 6);
      expect(againPos.getY(i)).toBeCloseTo(deckPos.getY(i), 6);
      expect(againPos.getZ(i)).toBeCloseTo(deckPos.getZ(i), 6);
    }
    const data = buildRoadLayerData(roads, heights, size);
    const fromData = createRoadLayer(data);
    expect(fromData.userData).toEqual(group.userData);
    const fromDataDeck = meshNamed(fromData, 'road-layer-deck')!;
    const fromDataPos = fromDataDeck.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < deckPos.count; i++) {
      expect(fromDataPos.getY(i)).toBeCloseTo(deckPos.getY(i), 6);
    }
    expectDisposed(group, disposeRoadLayer);
    expectDisposed(again, disposeRoadLayer);
    expectDisposed(fromData, disposeRoadLayer);
  });

  test('flat road block has a level deck, accent edges, no false ramps and clean empty/isolated cases', () => {
    const size = 4;
    const heights = new Array<number>(size * size).fill(2);
    const roads = new Array<boolean>(size * size).fill(false);
    const flat = new Uint8Array(size * size);
    // 2x2 flat road block at heights 2. West neighbour is one level lower; north neighbour is one higher.
    heights[1 * size + 0] = 1;
    heights[0 * size + 1] = 3;
    for (const [x, y] of [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
    ] as const) {
      roads[y * size + x] = true;
      flat[y * size + x] = 1;
    }
    const data = buildRoadLayerData(roads, heights, size);
    expect(data.rampTileCount).toBe(0);
    expect(data.rampEdges.length).toBe(0);
    expect(data.tiles.every((tile) => !tile.ramp)).toBe(true);
    const surface = createTerrainSurface(heights, size, flat);
    // Terrain layer also sees the flat block: only flat pads, no height steps inside it.
    const terrain = buildTerrainLayerData(surface);
    expect(terrain.flatTiles).toBe(4);
    const roadGroup = createRoadLayer(roads, heights, size);
    const lift = ROAD_LAYER_STYLE.deckLift;
    const y = tileTopY(2) + lift;
    expect(roadGroup.userData).toEqual({
      roadTiles: 4,
      rampTiles: 0,
      rampEdges: 0,
      markingArms: 8,
      edgeSides: 8,
      skirts: 1,
      piers: 1,
    });
    expect(roadGroup.children.map((c) => c.name)).toEqual([
      'road-layer-deck',
      'road-layer-markings',
      'road-layer-edges',
      'road-layer-skirts',
      'road-layer-piers',
    ]);
    const deck = meshNamed(roadGroup, 'road-layer-deck')!;
    const deckRange = yRange(deck);
    expect(deckRange.min).toBeCloseTo(y, 6);
    expect(deckRange.max).toBeCloseTo(y, 6);
    const markings = meshNamed(roadGroup, 'road-layer-markings')!;
    const markCol = markings.geometry.getAttribute('color') as THREE.BufferAttribute;
    expect(colorCount(markCol, ROAD_LAYER_STYLE.markingColor)).toBe(markCol.count);
    expect(colorCount(markCol, ROAD_LAYER_STYLE.rampMarkingColor)).toBe(0);
    const markRange = yRange(markings);
    expect(markRange.min).toBeCloseTo(y + ROAD_LAYER_STYLE.markingLift, 6);
    expect(markRange.max).toBeCloseTo(y + ROAD_LAYER_STYLE.markingLift, 6);

    const edges = meshNamed(roadGroup, 'road-layer-edges')!;
    const edgeCol = edges.geometry.getAttribute('color') as THREE.BufferAttribute;
    expect(edges.geometry.getAttribute('position').count).toBe(8 * 6);
    // One uphill edge (blue, north of tile 1,1), one downhill edge (amber, west of tile 1,1).
    expect(colorCount(edgeCol, ROAD_LAYER_STYLE.uphillColor)).toBe(6);
    expect(colorCount(edgeCol, ROAD_LAYER_STYLE.downhillColor)).toBe(6);
    expect(colorCount(edgeCol, ROAD_LAYER_STYLE.edgeColor)).toBe(36);

    // Only the downhill side to the lower neighbour gets a retaining skirt and pier.
    const skirts = meshNamed(roadGroup, 'road-layer-skirts')!;
    const skirtRange = yRange(skirts);
    expect(skirtRange.min).toBeCloseTo(tileTopY(1) - 0.01, 5);
    expect(skirtRange.max).toBeCloseTo(y, 5);
    const piers = meshNamed(roadGroup, 'road-layer-piers')!;
    const pierRange = yRange(piers);
    expect(pierRange.min).toBeCloseTo(tileTopY(1) - 0.01, 5);
    expect(pierRange.max).toBeCloseTo(y - 0.02, 5);
    expectDisposed(roadGroup, disposeRoadLayer);

    // Isolated flat road tile: one short dash, four edges, no skirts or piers.
    const isoSize = 3;
    const isoHeights = new Array<number>(isoSize * isoSize).fill(1);
    const isoRoads = new Array<boolean>(isoSize * isoSize).fill(false);
    isoRoads[1 * isoSize + 1] = true;
    const iso = createRoadLayer(isoRoads, isoHeights, isoSize);
    expect(iso.userData).toEqual({
      roadTiles: 1,
      rampTiles: 0,
      rampEdges: 0,
      markingArms: 1,
      edgeSides: 4,
      skirts: 0,
      piers: 0,
    });
    expect(iso.children.map((c) => c.name)).toEqual([
      'road-layer-deck',
      'road-layer-markings',
      'road-layer-edges',
    ]);
    const isoMarkings = meshNamed(iso, 'road-layer-markings')!;
    expect(isoMarkings.geometry.getAttribute('position').count).toBe(6);
    expect(yRange(isoMarkings).min).toBeCloseTo(
      tileTopY(1) + lift + ROAD_LAYER_STYLE.markingLift,
      6,
    );
    expectDisposed(iso, disposeRoadLayer);

    // No roads: clean empty layer with zero counts.
    const none = createRoadLayer(new Array<boolean>(isoSize * isoSize).fill(false), isoHeights, isoSize);
    expect(none.name).toBe('road-layer');
    expect(none.children.length).toBe(0);
    expect(none.userData).toEqual({
      roadTiles: 0,
      rampTiles: 0,
      rampEdges: 0,
      markingArms: 0,
      edgeSides: 0,
      skirts: 0,
      piers: 0,
    });
    expectDisposed(none, disposeRoadLayer);
  });
});
