import * as THREE from 'three';

// Small helpers for merging colored low-poly parts into one flat-shaded geometry.

export interface GeoPart {
  geometry: THREE.BufferGeometry;
  color: number;
}

export interface InstanceRecord {
  x: number;
  y: number;
  z: number;
  rot: number;
  sx: number;
  sy: number;
  sz: number;
  color: THREE.Color;
}

// Build one instanced layer from records. Returns null and frees the geometry when empty.
export function buildInstancedLayer(
  geometry: THREE.BufferGeometry,
  records: InstanceRecord[],
  name: string,
): THREE.InstancedMesh | null {
  if (records.length === 0) {
    geometry.dispose();
    return null;
  }
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.InstancedMesh(geometry, material, records.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    dummy.position.set(r.x, r.y, r.z);
    dummy.rotation.set(0, r.rot, 0);
    dummy.scale.set(r.sx, r.sy, r.sz);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    mesh.setColorAt(i, r.color);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.name = name;
  // The layer spans the whole island, so there is nothing small to cull.
  mesh.frustumCulled = false;
  return mesh;
}

export function part(
  geometry: THREE.BufferGeometry,
  color: number,
  x: number,
  y: number,
  z: number,
  sx = 1,
  sy = 1,
  sz = 1,
): GeoPart {
  geometry.scale(sx, sy, sz);
  geometry.translate(x, y, z);
  return { geometry, color };
}

export function mergeParts(parts: GeoPart[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  for (const p of parts) {
    const src = p.geometry.index ? p.geometry.toNonIndexed() : p.geometry;
    if (src !== p.geometry) p.geometry.dispose();
    src.computeVertexNormals();
    const pos = src.getAttribute('position') as THREE.BufferAttribute;
    const nor = src.getAttribute('normal') as THREE.BufferAttribute;
    const c = new THREE.Color(p.color);
    for (let i = 0; i < pos.count; i++) {
      positions.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      normals.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      colors.push(c.r, c.g, c.b);
    }
    src.dispose();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
