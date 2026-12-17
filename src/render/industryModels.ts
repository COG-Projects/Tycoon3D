import * as THREE from 'three';
import type { IndustryType } from '../data/industries';

// Low-poly industry buildings made in code. Each builder works in tile units around the
// industry anchor tile: offset (dx, dy) sits at local (dx, 0, dy). The footprint can have
// any connected irregular shape. The renderer rotates the whole group to match the state.

type RGB = number;

function box(w: number, h: number, d: number, color: RGB): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshLambertMaterial({ color }),
  );
}

function put(
  group: THREE.Group,
  mesh: THREE.Mesh,
  x: number,
  y: number,
  z: number,
  ry = 0,
  rz = 0,
  rx = 0,
): THREE.Mesh {
  mesh.position.set(x, y, z);
  mesh.rotation.set(rx, ry, rz);
  group.add(mesh);
  return mesh;
}

function addBox(
  group: THREE.Group,
  w: number,
  h: number,
  d: number,
  color: RGB,
  x: number,
  y: number,
  z: number,
  ry = 0,
  rz = 0,
  rx = 0,
): THREE.Mesh {
  return put(group, box(w, h, d, color), x, y, z, ry, rz, rx);
}

function cylinder(rTop: number, rBottom: number, h: number, seg: number, color: RGB): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.CylinderGeometry(rTop, rBottom, h, seg),
    new THREE.MeshLambertMaterial({ color }),
  );
}

// Pitched roof with the ridge along local X.
function gableRoof(width: number, depth: number, rise: number, color: RGB): THREE.Mesh {
  const w = width / 2;
  const d = depth / 2;
  const A: [number, number, number] = [-w, 0, d];
  const B: [number, number, number] = [w, 0, d];
  const C: [number, number, number] = [w, rise, 0];
  const D: [number, number, number] = [-w, rise, 0];
  const E: [number, number, number] = [-w, 0, -d];
  const F: [number, number, number] = [w, 0, -d];
  const tris = [A, B, C, A, C, D, E, D, C, E, C, F, B, F, C, E, A, D];
  const positions: number[] = [];
  for (const p of tris) positions.push(p[0], p[1], p[2]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return new THREE.Mesh(
    geo,
    new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }),
  );
}

function addRoof(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  width: number,
  depth: number,
  rise: number,
  color: RGB,
  ry = 0,
): THREE.Mesh {
  return put(group, gableRoof(width, depth, rise, color), x, y, z, ry);
}

function addSilo(
  group: THREE.Group,
  x: number,
  z: number,
  radius: number,
  height: number,
  bodyColor: RGB,
  capColor: RGB,
): void {
  put(group, cylinder(radius, radius, height, 12, bodyColor), x, 0.02 + height / 2, z);
  put(group, cylinder(0.02, radius * 1.12, radius * 0.95, 12, capColor), x, 0.02 + height + radius * 0.47, z);
  for (const t of [0.3, 0.68]) {
    put(group, cylinder(radius * 1.04, radius * 1.04, 0.04, 12, 0x7d8588), x, 0.02 + height * t, z);
  }
}

function addSack(group: THREE.Group, x: number, y: number, z: number, color: RGB): void {
  const geo = new THREE.SphereGeometry(0.13, 8, 6);
  geo.scale(1.15, 0.8, 0.85);
  const sack = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color }));
  put(group, sack, x, y, z);
  addBox(group, 0.06, 0.07, 0.06, 0x9a7b53, x, y + 0.1, z);
}

function addLog(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  length: number,
  radius: number,
  axis: 'x' | 'z',
  bark = 0x7a5234,
): void {
  const rx = axis === 'z' ? Math.PI / 2 : 0;
  const rz = axis === 'x' ? Math.PI / 2 : 0;
  put(group, cylinder(radius, radius, length, 10, bark), x, y, z, 0, rz, rx);
  for (const s of [-1, 1]) {
    const off = s * (length / 2 - 0.006);
    put(
      group,
      cylinder(radius * 0.82, radius * 0.82, 0.02, 10, 0xd9b27c),
      x + (axis === 'x' ? off : 0),
      y,
      z + (axis === 'z' ? off : 0),
      0,
      rz,
      rx,
    );
  }
}

function addTree(group: THREE.Group, x: number, z: number, scale = 1): void {
  put(group, cylinder(0.055 * scale, 0.075 * scale, 0.28 * scale, 7, 0x6e4b31), x, 0.15 * scale, z);
  const tiers: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.3, 0.36, 0.46, 0x2f6b3d],
    [0.24, 0.32, 0.7, 0x357646],
    [0.17, 0.28, 0.92, 0x2d6038],
  ];
  for (const [r, h, y, c] of tiers) {
    put(group, cylinder(0.01, r * scale, h * scale, 8, c), x, y * scale, z);
  }
}

function addRoundTree(group: THREE.Group, x: number, z: number, scale = 1): void {
  addBox(group, 0.3 * scale, 0.14 * scale, 0.3 * scale, 0xb9ad98, x, 0.09, z);
  put(group, cylinder(0.045 * scale, 0.06 * scale, 0.32 * scale, 7, 0x6b4b32), x, 0.27 * scale, z);
  const leafA = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.25 * scale, 0),
    new THREE.MeshLambertMaterial({ color: 0x4f9a52 }),
  );
  put(group, leafA, x, 0.58 * scale, z);
  const leafB = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.17 * scale, 0),
    new THREE.MeshLambertMaterial({ color: 0x65ad5c }),
  );
  put(group, leafB, x + 0.12 * scale, 0.72 * scale, z + 0.04 * scale);
}

function addStripedAwning(
  group: THREE.Group,
  x: number,
  y: number,
  z: number,
  width: number,
  depth: number,
  stripes: number,
  colorA: RGB,
  colorB: RGB,
  tilt = 0.24,
): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.x = tilt;
  const sw = width / stripes;
  for (let i = 0; i < stripes; i++) {
    const m = box(sw * 0.96, 0.035, depth, i % 2 === 0 ? colorA : colorB);
    m.position.set(-width / 2 + sw * (i + 0.5), 0, 0);
    g.add(m);
  }
  group.add(g);
}

function addPallet(group: THREE.Group, x: number, z: number, w = 0.66, d = 0.62): void {
  addBox(group, w, 0.045, d, 0xa57e52, x, 0.045, z);
  addBox(group, w * 0.9, 0.025, d * 0.9, 0x8a6540, x, 0.08, z);
}

function addPlankStack(
  group: THREE.Group,
  x: number,
  z: number,
  layers: number,
  size = 0.58,
  rot = 0,
): void {
  addPallet(group, x, z, size + 0.08, size + 0.08);
  for (let layer = 0; layer < layers; layer++) {
    const g = new THREE.Group();
    g.position.set(x, 0.1 + layer * 0.05, z);
    g.rotation.y = rot + (layer % 2) * (Math.PI / 2);
    const color = layer % 2 === 0 ? 0xe3c48f : 0xd6b47c;
    for (const off of [-size * 0.32, 0, size * 0.32]) {
      const p = box(size, 0.042, size * 0.29, color);
      p.position.set(0, 0.02, off);
      g.add(p);
    }
    group.add(g);
  }
}

function addMarketStall(
  group: THREE.Group,
  x: number,
  z: number,
  colorA: RGB,
  colorB: RGB,
  produce: readonly RGB[],
): void {
  for (const sx of [-0.34, 0.34]) {
    for (const sz of [-0.2, 0.2]) {
      addBox(group, 0.045, 0.6, 0.045, 0x6f533a, x + sx, 0.33, z + sz);
    }
  }
  addBox(group, 0.72, 0.27, 0.36, 0x845d3c, x, 0.18, z + 0.04);
  addBox(group, 0.76, 0.04, 0.4, 0xa27a4e, x, 0.33, z + 0.04);
  for (let i = 0; i < 3; i++) {
    addBox(group, 0.18, 0.1, 0.22, produce[i % produce.length], x - 0.22 + i * 0.22, 0.4, z + 0.06);
  }
  addStripedAwning(group, x, 0.67, z, 0.84, 0.54, 5, colorA, colorB, 0.26);
}

function buildFarm(g: THREE.Group, type: IndustryType): void {
  // Farmhouse on (-1, 0).
  addBox(g, 0.66, 0.4, 0.54, type.wallColor, -1.0, 0.22, -0.04);
  addRoof(g, -1.0, 0.42, -0.04, 0.78, 0.66, 0.24, type.roofColor);
  addBox(g, 0.1, 0.24, 0.1, 0x8f7d6b, -1.18, 0.63, -0.12);
  addBox(g, 0.14, 0.22, 0.03, 0x5a3d2b, -0.93, 0.13, 0.245);
  addBox(g, 0.12, 0.1, 0.03, 0xa9d5e6, -1.17, 0.26, 0.245);

  // Big red barn spanning (0, 0) and (1, 0).
  addBox(g, 1.84, 0.08, 0.84, 0x8a7d6a, 0.5, 0.06, -0.03);
  addBox(g, 1.8, 0.56, 0.8, 0xb4452f, 0.5, 0.36, -0.03);
  addRoof(g, 0.5, 0.64, -0.03, 1.94, 0.98, 0.36, 0x7c2c22);
  for (const s of [-1, 1]) {
    addBox(g, 0.32, 0.36, 0.035, 0x5f3322, 0.5 + s * 0.17, 0.27, 0.382);
    addBox(g, 0.035, 0.42, 0.02, 0xf3e8cf, 0.5 + s * 0.17, 0.27, 0.405, 0, 0.72);
    addBox(g, 0.035, 0.42, 0.02, 0xf3e8cf, 0.5 + s * 0.17, 0.27, 0.405, 0, -0.72);
    addBox(g, 0.045, 0.56, 0.045, 0xf3e8cf, 0.5 + s * 0.88, 0.36, 0.39);
  }

  // Silo on (1, 1).
  addSilo(g, 1.05, 1.02, 0.27, 1.12, 0xc9d1d4, 0x7d8b91);
  addBox(g, 0.16, 0.06, 0.12, 0x99a2a6, 0.78, 0.75, 1.02);
  put(g, cylinder(0.12, 0.12, 0.22, 10, 0xdcb853), 1.32, 0.14, 1.28, 0, Math.PI / 2);

  // Crop fields on (-1, 1), (0, 1) and (0, 2).
  const soil = 0x7d5b3b;
  addBox(g, 0.9, 0.035, 0.86, soil, -1.0, 0.045, 1.0);
  addBox(g, 0.9, 0.035, 0.86, soil, 0.0, 0.045, 1.0);
  addBox(g, 0.9, 0.035, 0.86, soil, 0.0, 0.045, 2.0);
  for (let i = 0; i < 4; i++) {
    const ox = -0.3 + i * 0.2;
    addBox(g, 0.12, 0.16, 0.76, i % 2 === 0 ? 0xdcb853 : 0xd0a844, -1.0 + ox, 0.13, 1.0);
    addBox(g, 0.1, 0.13, 0.76, i % 2 === 0 ? 0xdcb853 : 0xd0a844, 0.0 + ox, 0.115, 2.0);
  }
  for (let i = 0; i < 4; i++) {
    const oz = -0.28 + i * 0.185;
    addBox(g, 0.76, 0.14, 0.1, i % 2 === 0 ? 0x7aa84a : 0x6d9b43, 0.0, 0.12, 1.0 + oz);
  }
}

function buildMill(g: THREE.Group, type: IndustryType): void {
  // Windmill on (0, 0).
  put(g, cylinder(0.35, 0.36, 0.22, 12, 0xbfb199), 0, 0.13, 0);
  put(g, cylinder(0.22, 0.33, 1.0, 12, 0xe8dfcb), 0, 0.65, 0);
  put(g, cylinder(0.01, 0.3, 0.28, 12, type.roofColor), 0, 1.27, 0);
  addBox(g, 0.1, 0.1, 0.18, 0x5a4636, 0, 1.1, 0.32);
  const hub = new THREE.Group();
  hub.position.set(0, 1.1, 0.4);
  put(hub, cylinder(0.06, 0.06, 0.1, 8, 0x4c3a2d), 0, 0, 0, 0, 0, Math.PI / 2);
  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group();
    arm.rotation.z = i * (Math.PI / 2) + Math.PI / 4;
    const spar = box(0.055, 0.42, 0.025, 0x5a4636);
    spar.position.y = 0.23;
    arm.add(spar);
    const sail = box(0.15, 0.29, 0.018, 0xf2e8d0);
    sail.position.set(0.075, 0.29, 0.015);
    arm.add(sail);
    const bar = box(0.15, 0.025, 0.02, 0xb59b74);
    bar.position.set(0.06, 0.16, 0.018);
    arm.add(bar);
    hub.add(arm);
  }
  g.add(hub);

  // Grain silo on (1, 0).
  addSilo(g, 1.05, -0.02, 0.25, 1.3, 0xc7cfd2, type.roofColor);

  // Main mill building spanning (1, 1) and (2, 1).
  addBox(g, 1.86, 0.1, 0.86, 0xa99c86, 1.5, 0.07, 1.0);
  addBox(g, 1.82, 0.76, 0.82, type.wallColor, 1.5, 0.42, 1.0);
  addRoof(g, 1.5, 0.8, 1.0, 1.96, 1.0, 0.36, type.roofColor);
  addBox(g, 0.42, 0.42, 0.035, 0x4a3a2e, 1.36, 0.3, 1.428);
  addBox(g, 0.04, 0.44, 0.02, 0xe8dfcb, 1.36, 0.3, 1.45, 0, 0.82);
  addBox(g, 0.2, 0.2, 0.035, 0xa9d5e6, 1.84, 0.46, 1.428);
  addBox(g, 0.03, 0.22, 0.24, 0xa9d5e6, 2.414, 0.46, 1.2);

  // Miller's shed on (0, 1).
  addBox(g, 0.68, 0.42, 0.58, type.wallColor, 0.0, 0.24, 1.0);
  addRoof(g, 0.0, 0.45, 1.0, 0.78, 0.68, 0.22, type.roofColor);
  addBox(g, 0.14, 0.22, 0.03, 0x4a3a2e, 0.16, 0.14, 1.295);
  addBox(g, 0.12, 0.11, 0.03, 0xa9d5e6, -0.13, 0.28, 1.295);

  // Loading canopy and flour sacks on (1, 2) and (2, 2).
  for (const sx of [0.68, 2.32]) {
    for (const sz of [1.68, 2.32]) {
      addBox(g, 0.055, 0.6, 0.055, 0x6e5a47, sx, 0.33, sz);
    }
  }
  addBox(g, 1.84, 0.065, 0.8, type.roofColor, 1.5, 0.66, 2.0);
  addPallet(g, 1.16, 2.0, 0.62, 0.56);
  addSack(g, 1.02, 0.22, 1.94, 0xf3ead4);
  addSack(g, 1.27, 0.22, 1.94, 0xf3ead4);
  addSack(g, 1.14, 0.37, 2.0, 0xe9dcc0);
  addSack(g, 1.14, 0.22, 2.12, 0xf3ead4);
  addPallet(g, 1.84, 2.0, 0.62, 0.56);
  addSack(g, 1.72, 0.22, 1.96, 0xf3ead4);
  addSack(g, 1.96, 0.22, 2.05, 0xe9dcc0);
}

function buildBakery(g: THREE.Group, type: IndustryType): void {
  // Bakery shop spanning (-1, 0) and (0, 0).
  addBox(g, 1.86, 0.1, 0.88, 0xbfae94, -0.5, 0.07, -0.02);
  addBox(g, 1.82, 0.78, 0.84, type.wallColor, -0.5, 0.42, -0.02);
  addRoof(g, -0.5, 0.81, -0.02, 1.96, 1.02, 0.38, type.roofColor);
  addBox(g, 0.5, 0.3, 0.035, 0xb9e2ef, -0.36, 0.43, 0.418);
  addBox(g, 0.24, 0.38, 0.035, 0x5a3d2b, -0.83, 0.22, 0.418);
  addBox(g, 0.56, 0.04, 0.04, 0xf7ecd6, -0.36, 0.3, 0.44);
  addBox(g, 0.56, 0.04, 0.04, 0xf7ecd6, -0.36, 0.56, 0.44);
  addStripedAwning(g, -0.54, 0.68, 0.56, 1.24, 0.3, 7, type.accentColor, 0xfbf3df, 0.24);
  // Golden loaf sign on the roof ridge.
  addBox(g, 0.3, 0.12, 0.2, 0xf7ecd6, -0.5, 1.22, 0.02);
  const loaf = new THREE.Mesh(
    new THREE.SphereGeometry(0.13, 8, 6),
    new THREE.MeshLambertMaterial({ color: 0xd9933f }),
  );
  loaf.scale.set(1.45, 0.72, 0.85);
  put(g, loaf, -0.5, 1.34, 0.04);

  // Brick oven and chimney on (1, 0).
  addBox(g, 0.56, 0.62, 0.56, 0x9c5039, 1.0, 0.33, 0.0);
  put(g, cylinder(0.29, 0.29, 0.06, 12, 0x8a4532), 1.0, 0.66, 0.0);
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.27, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: 0xb36044 }),
  );
  put(g, dome, 1.0, 0.68, 0.0);
  addBox(g, 0.24, 0.74, 0.24, 0x8f4632, 1.08, 1.0, -0.08);
  addBox(g, 0.3, 0.07, 0.3, 0x50342b, 1.08, 1.4, -0.08);
  addBox(g, 0.24, 0.22, 0.035, 0x2e1f18, 1.0, 0.28, 0.288);
  addBox(g, 0.16, 0.1, 0.025, 0xff9f1c, 1.0, 0.22, 0.31);
  // Small firewood stack by the oven.
  addBox(g, 0.05, 0.24, 0.05, 0x6b4a30, 0.66, 0.14, 0.22);
  addBox(g, 0.05, 0.24, 0.05, 0x6b4a30, 0.76, 0.14, 0.22);
  addBox(g, 0.24, 0.05, 0.08, 0x7d5c3d, 0.71, 0.075, 0.22);

  // Loading yard with canopy on (-1, 1) and (0, 1).
  addBox(g, 1.9, 0.035, 0.86, 0xcdbb9b, -0.5, 0.04, 1.0);
  for (const sx of [-1.33, 0.33]) {
    for (const sz of [0.68, 1.32]) {
      addBox(g, 0.055, 0.56, 0.055, 0x6d5643, sx, 0.31, sz);
    }
  }
  addBox(g, 1.84, 0.06, 0.78, 0x7a4a3a, -0.5, 0.61, 1.0);
  addPallet(g, -0.84, 1.0, 0.62, 0.54);
  for (let i = 0; i < 2; i++) {
    addBox(g, 0.26, 0.14, 0.22, 0xa9744a, -0.97 + i * 0.26, 0.17, 1.0);
    addBox(g, 0.2, 0.07, 0.16, 0xd9933f, -0.97 + i * 0.26, 0.235, 1.0);
  }
  for (let i = 0; i < 2; i++) {
    addBox(g, 0.26, 0.14, 0.22, 0xa9744a, -0.97 + i * 0.26, 0.31, 1.0);
    addBox(g, 0.2, 0.07, 0.16, 0xd9933f, -0.97 + i * 0.26, 0.375, 1.0);
  }
  addPallet(g, -0.2, 1.0, 0.62, 0.54);
  for (let i = 0; i < 2; i++) {
    addBox(g, 0.26, 0.14, 0.22, 0xa9744a, -0.33 + i * 0.26, 0.17, 0.98);
    addBox(g, 0.2, 0.07, 0.16, 0xd9933f, -0.33 + i * 0.26, 0.23, 0.98);
  }
  addSack(g, -0.2, 0.33, 1.14, 0xf3ead4);

  // Tail tile (0, 2): sidewalk, flour sacks and bread crates.
  addBox(g, 0.88, 0.035, 0.84, 0xcdbb9b, 0.0, 0.04, 2.0);
  addSack(g, -0.2, 0.2, 1.94, 0xf3ead4);
  addSack(g, 0.06, 0.2, 1.92, 0xf3ead4);
  addSack(g, -0.08, 0.35, 1.97, 0xe9dcc0);
  addBox(g, 0.32, 0.15, 0.24, 0xa9744a, 0.22, 0.17, 2.16);
  addBox(g, 0.24, 0.07, 0.17, 0xd9933f, 0.22, 0.24, 2.16);
}

function buildMarket(g: THREE.Group, type: IndustryType): void {
  // Market hall across (0, 0), (1, 0), (2, 0).
  addBox(g, 2.88, 0.09, 0.88, 0xc2b294, 1.0, 0.07, -0.02);
  addBox(g, 2.84, 0.62, 0.84, type.wallColor, 1.0, 0.4, -0.02);
  addRoof(g, 1.0, 0.66, -0.02, 2.98, 1.04, 0.38, type.roofColor);
  addBox(g, 0.5, 0.44, 0.035, 0x3a2f26, 0.95, 0.28, 0.418);
  addBox(g, 0.44, 0.28, 0.035, 0xbfe5f0, 0.0, 0.42, 0.418);
  addBox(g, 0.44, 0.28, 0.035, 0xbfe5f0, 1.92, 0.42, 0.418);
  addStripedAwning(g, 0.95, 0.6, 0.58, 1.12, 0.32, 6, type.accentColor, 0xfbf3df, 0.24);
  // Cupola on the roof ridge.
  addBox(g, 0.3, 0.26, 0.3, 0xf2e6c8, 1.0, 1.13, -0.02);
  put(g, cylinder(0.01, 0.25, 0.3, 4, type.roofColor), 1.0, 1.41, -0.02, Math.PI / 4);
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.065, 8, 6),
    new THREE.MeshLambertMaterial({ color: type.accentColor }),
  );
  put(g, ball, 1.0, 1.6, -0.02);

  // Entrance plaza on (0, 1) and (1, 1).
  addBox(g, 0.9, 0.03, 0.86, 0xd8cbb2, 0.0, 0.035, 1.0);
  addBox(g, 0.9, 0.03, 0.86, 0xd8cbb2, 1.0, 0.035, 1.0);
  addRoundTree(g, -0.16, 1.08, 0.8);
  addRoundTree(g, 1.16, 1.08, 0.8);
  addBox(g, 0.34, 0.22, 0.32, 0xa5764a, 0.42, 0.16, 1.12);
  addBox(g, 0.26, 0.2, 0.26, 0xb88555, 0.7, 0.15, 1.16);
  addBox(g, 0.08, 0.08, 0.24, 0xd05a43, 0.42, 0.31, 1.12);
  addBox(g, 0.22, 0.12, 0.26, 0xbc8a58, 0.42, 0.32, 1.12);

  // Three open-air stalls on (0, 2), (1, 2) and (2, 2).
  addMarketStall(g, 0.0, 2.0, 0xc94b3f, 0xfaf1dc, [0xd94e3f, 0xe58b37, 0x7aa84a]);
  addMarketStall(g, 1.0, 2.0, 0x2f8f83, 0xfaf1dc, [0xe0b84f, 0x7aa84a, 0xd94e3f]);
  addMarketStall(g, 2.0, 2.0, 0xe0a43a, 0xfaf1dc, [0xd9853c, 0xc94b3f, 0x6a9b45]);
}

function buildLoggingCamp(g: THREE.Group, type: IndustryType): void {
  // Log cabin on (0, 0).
  addBox(g, 0.72, 0.42, 0.62, type.wallColor, -0.02, 0.24, -0.02);
  for (const y of [0.14, 0.26, 0.38]) {
    addBox(g, 0.74, 0.045, 0.64, 0x7c5538, -0.02, y, -0.02);
  }
  addRoof(g, -0.02, 0.46, -0.02, 0.84, 0.74, 0.28, type.roofColor);
  addBox(g, 0.12, 0.28, 0.12, 0x9a958c, -0.24, 0.75, -0.12);
  addBox(g, 0.18, 0.3, 0.03, 0x3e2d22, -0.12, 0.19, 0.292);
  addBox(g, 0.14, 0.12, 0.03, 0xa9d5e6, 0.17, 0.28, 0.292);

  // Big log pile across (1, 0) and (2, 0).
  addPallet(g, 1.5, 0.02, 0.92, 0.86);
  const pileZ = [-0.23, 0, 0.23];
  for (let i = 0; i < 3; i++) {
    addLog(g, 1.5, 0.19, 0.02 + pileZ[i], 0.84, 0.105, 'x', i % 2 === 0 ? 0x7a5234 : 0x855b3a);
  }
  addLog(g, 1.5, 0.37, 0.02 - 0.115, 0.82, 0.105, 'x', 0x805635);
  addLog(g, 1.5, 0.37, 0.02 + 0.115, 0.82, 0.105, 'x', 0x755034);
  addLog(g, 1.5, 0.55, 0.02, 0.8, 0.105, 'x', 0x7a5234);

  // Stumps and an axe on (0, 1).
  put(g, cylinder(0.32, 0.32, 0.02, 12, 0xcaa87a), -0.02, 0.04, 1.04);
  put(g, cylinder(0.2, 0.22, 0.24, 10, 0x6f4a30), -0.12, 0.17, 1.04);
  put(g, cylinder(0.185, 0.185, 0.026, 10, 0xd9b27c), -0.12, 0.3, 1.04);
  put(g, cylinder(0.14, 0.16, 0.18, 10, 0x6f4a30), 0.25, 0.14, 1.28);
  put(g, cylinder(0.13, 0.13, 0.026, 10, 0xd9b27c), 0.25, 0.245, 1.28);
  addBox(g, 0.035, 0.3, 0.035, 0x9b7248, -0.1, 0.42, 1.0, 0, -0.45);
  addBox(g, 0.14, 0.09, 0.035, 0xb8c0c6, -0.2, 0.55, 1.0, 0, -0.45);

  // Smaller log stack on (1, 1).
  addPallet(g, 1.02, 1.02, 0.58, 0.82);
  addLog(g, 0.92, 0.18, 1.02, 0.76, 0.095, 'z', 0x7a5234);
  addLog(g, 1.12, 0.18, 1.02, 0.76, 0.095, 'z', 0x855b3a);
  addLog(g, 1.02, 0.35, 1.02, 0.74, 0.095, 'z', 0x7f5636);

  // Standing trees on (0, 2) and (1, 2).
  addTree(g, -0.05, 2.02, 1.1);
  addTree(g, 0.98, 2.08, 0.86);
  addTree(g, 0.42, 2.28, 0.62);
}

function buildSawmill(g: THREE.Group, type: IndustryType): void {
  // Open saw shed on the 2x2 block (0,0), (1,0), (0,1), (1,1).
  addBox(g, 1.86, 0.04, 1.86, 0x9a8a74, 0.5, 0.045, 0.5);
  for (const sx of [-0.36, 1.36]) {
    for (const sz of [-0.36, 1.36]) {
      addBox(g, 0.075, 0.7, 0.075, 0x5f4a38, sx, 0.4, sz);
    }
  }
  addRoof(g, 0.5, 0.74, 0.5, 2.06, 2.06, 0.42, type.roofColor);
  // Saw bench, log and circular blade inside the shed.
  addBox(g, 1.3, 0.09, 0.44, 0x5b4636, 0.5, 0.32, 0.62);
  for (const sx of [-0.04, 1.04]) {
    for (const sz of [0.45, 0.79]) {
      addBox(g, 0.08, 0.26, 0.08, 0x4a382b, sx, 0.18, sz);
    }
  }
  addLog(g, 0.5, 0.52, 0.62, 1.34, 0.155, 'x', 0x7a5234);
  put(g, cylinder(0.27, 0.27, 0.03, 16, 0xc7d0d6), 0.55, 0.5, 0.94, 0, 0, Math.PI / 2);
  put(g, cylinder(0.07, 0.07, 0.045, 10, 0x3d4449), 0.55, 0.5, 0.955, 0, 0, Math.PI / 2);
  addBox(g, 0.55, 0.035, 0.16, 0xe3c48f, 1.0, 0.38, 0.62);
  addBox(g, 0.5, 0.035, 0.14, 0xdcb780, 1.0, 0.42, 0.7);

  // Raw log pile on (2, 1).
  addPallet(g, 2.02, 0.98, 0.72, 0.82);
  addLog(g, 1.83, 0.17, 0.98, 0.78, 0.095, 'z', 0x7a5234);
  addLog(g, 2.03, 0.17, 0.98, 0.78, 0.095, 'z', 0x855b3a);
  addLog(g, 2.23, 0.17, 0.98, 0.78, 0.095, 'z', 0x7c5435);
  addLog(g, 1.93, 0.34, 0.98, 0.76, 0.095, 'z', 0x805635);
  addLog(g, 2.13, 0.34, 0.98, 0.76, 0.095, 'z', 0x785033);
  addLog(g, 2.03, 0.51, 0.98, 0.74, 0.095, 'z', 0x7a5234);

  // Finished plank stacks on (2, 2) and (3, 2).
  addPlankStack(g, 2.14, 2.04, 4, 0.58, 0.08);
  addPlankStack(g, 2.84, 1.98, 3, 0.58, -0.06);
  addPlankStack(g, 2.5, 1.72, 2, 0.5, 1.55);
}

function buildFurnitureWorkshop(g: THREE.Group, type: IndustryType): void {
  // Brick workshop on the 2x2 block (0,0), (1,0), (0,1), (1,1).
  addBox(g, 1.88, 0.12, 1.88, 0x8f6a52, 0.5, 0.08, 0.5);
  addBox(g, 1.84, 0.72, 1.84, type.wallColor, 0.5, 0.4, 0.5);
  addBox(g, 1.86, 0.07, 1.86, 0xe5d2b8, 0.5, 0.76, 0.5);
  // Twin gable roof, ridges along Z.
  addRoof(g, 0.02, 0.79, 0.5, 1.98, 1.02, 0.3, type.roofColor, Math.PI / 2);
  addRoof(g, 0.98, 0.79, 0.5, 1.98, 1.02, 0.3, type.roofColor, Math.PI / 2);
  // Doors and windows on the visible south and east faces.
  addBox(g, 0.44, 0.5, 0.035, 0x3b3a3a, 0.74, 0.33, 1.43);
  addBox(g, 0.5, 0.05, 0.04, 0x8f6a52, 0.74, 0.6, 1.455);
  addBox(g, 0.28, 0.24, 0.035, 0xa9d5e6, 0.22, 0.48, 1.43);
  addBox(g, 0.035, 0.24, 0.28, 0xa9d5e6, 1.43, 0.48, 0.3);
  addBox(g, 0.035, 0.24, 0.28, 0xa9d5e6, 1.43, 0.48, 0.78);
  // Brick chimney on (2, 1).
  put(g, cylinder(0.16, 0.21, 1.38, 10, 0x9b5d49), 2.02, 0.71, 1.0);
  put(g, cylinder(0.21, 0.21, 0.08, 10, 0x5d4138), 2.02, 1.43, 1.0);
  put(g, cylinder(0.13, 0.13, 0.05, 10, 0x40322f), 2.02, 1.48, 1.0);

  // Outdoor furniture display on (0, 2): table and two chairs on a rug.
  addBox(g, 0.84, 0.025, 0.8, 0x7f8d9a, 0.0, 0.04, 2.0);
  addBox(g, 0.42, 0.045, 0.26, 0xd9b47c, 0.0, 0.3, 2.0);
  for (const sx of [-0.17, 0.17]) {
    for (const sz of [-0.09, 0.09]) {
      addBox(g, 0.035, 0.22, 0.035, 0x8a6540, sx, 0.18, 2.0 + sz);
    }
  }
  for (const s of [-1, 1]) {
    addBox(g, 0.16, 0.045, 0.16, 0xd9b47c, s * 0.32, 0.23, 2.02);
    addBox(g, 0.16, 0.24, 0.04, 0x8a6540, s * 0.32, 0.35, 2.1, 0, 0, -0.12);
    addBox(g, 0.035, 0.18, 0.035, 0x8a6540, s * 0.32, 0.13, 2.02);
  }
  addBox(g, 0.12, 0.08, 0.12, type.accentColor, 0.0, 0.37, 2.0);

  // Finished furniture crates on (1, 2).
  addBox(g, 0.56, 0.3, 0.42, 0xb98555, 1.0, 0.19, 2.08);
  addBox(g, 0.58, 0.045, 0.44, 0x8a6540, 1.0, 0.25, 2.08);
  addBox(g, 0.36, 0.24, 0.34, 0xc99564, 0.84, 0.47, 2.02, 0.3);
  addBox(g, 0.3, 0.22, 0.3, 0xb98555, 1.18, 0.46, 2.12, -0.25);
  addBox(g, 0.32, 0.08, 0.22, type.accentColor, 1.18, 0.61, 2.12, -0.25);

  // Raw plank stacks on (2, 2).
  addPlankStack(g, 2.02, 2.02, 3, 0.56, 0.05);
}

function buildFurnitureStore(g: THREE.Group, type: IndustryType): void {
  // Two-storey store spanning (0, 0) and (1, 0).
  addBox(g, 1.86, 0.1, 0.88, 0xb7b1a4, 0.5, 0.07, -0.02);
  addBox(g, 1.82, 0.96, 0.84, type.wallColor, 0.5, 0.52, -0.02);
  addBox(g, 1.9, 0.1, 0.92, type.roofColor, 0.5, 1.05, -0.02);
  addBox(g, 1.9, 0.12, 0.1, type.roofColor, 0.5, 1.15, -0.46);
  addBox(g, 0.9, 0.05, 0.9, 0xe3ddd2, 0.5, 1.12, -0.02);
  // Rooftop sign with a simple chair icon.
  addBox(g, 0.08, 0.28, 0.08, 0x34495e, 0.2, 1.29, -0.02);
  addBox(g, 0.08, 0.28, 0.08, 0x34495e, 0.8, 1.29, -0.02);
  addBox(g, 0.96, 0.3, 0.08, type.accentColor, 0.5, 1.52, -0.02);
  addBox(g, 0.34, 0.05, 0.1, 0xf7ecd6, 0.5, 1.65, 0.035);
  addBox(g, 0.34, 0.1, 0.1, 0xf7ecd6, 0.5, 1.54, 0.035);
  addBox(g, 0.06, 0.16, 0.1, 0xf7ecd6, 0.36, 1.5, 0.035);
  addBox(g, 0.06, 0.16, 0.1, 0xf7ecd6, 0.64, 1.5, 0.035);
  // Shopfront: glass windows, door and awning.
  addBox(g, 0.44, 0.34, 0.035, 0x9fd2e3, 0.16, 0.42, 0.418);
  addBox(g, 0.22, 0.34, 0.035, 0x9fd2e3, 0.98, 0.42, 0.418);
  addBox(g, 0.2, 0.46, 0.035, 0x3f4a54, 0.58, 0.29, 0.418);
  addBox(g, 0.5, 0.22, 0.035, 0x9fd2e3, 0.16, 0.82, 0.418);
  addBox(g, 0.5, 0.22, 0.035, 0x9fd2e3, 0.98, 0.82, 0.418);
  addStripedAwning(g, 0.5, 0.66, 0.58, 1.34, 0.34, 7, type.roofColor, 0xf5f1e8, 0.24);

  // Outdoor furniture display on (2, 0) and (2, 1).
  addBox(g, 0.84, 0.035, 1.7, 0xd4c5a9, 2.0, 0.045, 0.5);
  addBox(g, 0.62, 0.16, 0.7, 0x2f8f83, 2.0, 0.2, 0.05);
  addBox(g, 0.62, 0.34, 0.14, 0x2f8f83, 2.0, 0.42, -0.25);
  addBox(g, 0.12, 0.3, 0.7, 0x27786e, 1.69, 0.32, 0.05);
  addBox(g, 0.12, 0.3, 0.7, 0x27786e, 2.31, 0.32, 0.05);
  addBox(g, 0.24, 0.06, 0.24, 0xf0b13e, 1.94, 0.46, 0.03);
  addBox(g, 0.24, 0.06, 0.24, type.accentColor, 2.1, 0.46, 0.2);
  addBox(g, 0.4, 0.05, 0.4, 0xc9853f, 2.02, 0.36, 0.85);
  addBox(g, 0.08, 0.28, 0.08, 0x6b4a30, 2.02, 0.2, 0.85);

  // Delivery crates on (1, 2) and (2, 2).
  addPallet(g, 1.3, 2.0, 0.62, 0.58);
  addBox(g, 0.44, 0.3, 0.38, 0xc99564, 1.3, 0.23, 2.0);
  addBox(g, 0.32, 0.24, 0.3, 0xb98555, 1.3, 0.5, 2.0, 0.15);
  addPallet(g, 1.92, 2.12, 0.5, 0.46);
  addBox(g, 0.34, 0.26, 0.32, 0xc99564, 1.92, 0.21, 2.12, -0.2);
  addBox(g, 0.36, 0.07, 0.34, type.accentColor, 1.92, 0.37, 2.12, -0.2);
}

export function createIndustryMesh(type: IndustryType, rotation = 0): THREE.Group {
  const group = new THREE.Group();
  group.name = `industry:${type.id}`;
  switch (type.model) {
    case 'farm':
      buildFarm(group, type);
      break;
    case 'mill':
      buildMill(group, type);
      break;
    case 'bakery':
      buildBakery(group, type);
      break;
    case 'market':
      buildMarket(group, type);
      break;
    case 'logging_camp':
      buildLoggingCamp(group, type);
      break;
    case 'sawmill':
      buildSawmill(group, type);
      break;
    case 'furniture_workshop':
      buildFurnitureWorkshop(group, type);
      break;
    case 'furniture_store':
      buildFurnitureStore(group, type);
      break;
  }
  group.rotation.y = -((rotation & 3) * Math.PI) / 2;
  return group;
}
