import * as THREE from 'three';
import { TILE_SIZE } from './constants';
import { tileCornerX, tileCornerZ, tileTopY } from './coords';

// Build one mesh for all road tiles. Rebuild it when roads change.
export function createRoadsMesh(roads: boolean[], heights: number[], size: number): THREE.Mesh | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const asphaltBase = new THREE.Color(0x4a5058);
  const marking = new THREE.Color(0xe8e0c8);
  const tmp = new THREE.Color();

  const pushVertex = (x: number, y: number, z: number, c: THREE.Color): void => {
    positions.push(x, y, z);
    normals.push(0, 1, 0);
    colors.push(c.r, c.g, c.b);
  };
  // Flat quad that faces up. (x0, z0) to (x1, z1).
  const quad = (x0: number, z0: number, x1: number, z1: number, y: number, c: THREE.Color): void => {
    pushVertex(x0, y, z1, c);
    pushVertex(x1, y, z1, c);
    pushVertex(x1, y, z0, c);
    pushVertex(x0, y, z1, c);
    pushVertex(x1, y, z0, c);
    pushVertex(x0, y, z0, c);
  };

  const isRoad = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < size && y < size && roads[y * size + x];

  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      if (!roads[ty * size + tx]) continue;
      const h = heights[ty * size + tx];
      if (h <= 0) continue;

      const x0 = tileCornerX(tx, size);
      const z0 = tileCornerZ(ty, size);
      const x1 = x0 + TILE_SIZE;
      const z1 = z0 + TILE_SIZE;
      const y = tileTopY(h) + 0.03;

      const shade = 0.94 + (0.1 * (((tx * 73856093) ^ (ty * 19349663)) & 15)) / 15;
      tmp.copy(asphaltBase).multiplyScalar(shade);
      quad(x0, z0, x1, z1, y, tmp);

      const hasN = isRoad(tx, ty - 1);
      const hasS = isRoad(tx, ty + 1);
      const hasW = isRoad(tx - 1, ty);
      const hasE = isRoad(tx + 1, ty);
      const cx = x0 + 0.5;
      const cz = z0 + 0.5;
      const my = y + 0.012;
      const halfLen = 0.36;
      const halfW = 0.045;

      if (hasW || hasE) quad(cx - halfLen, cz - halfW, cx + halfLen, cz + halfW, my, marking);
      if (hasN || hasS) quad(cx - halfW, cz - halfLen, cx + halfW, cz + halfLen, my, marking);
      if (!hasW && !hasE && !hasN && !hasS) quad(cx - 0.16, cz - halfW, cx + 0.16, cz + halfW, my, marking);
    }
  }

  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'roads';
  return mesh;
}
