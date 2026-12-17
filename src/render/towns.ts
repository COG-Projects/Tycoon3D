import * as THREE from 'three';
import { getTownType, type TownType } from '../data/towns';
import type { TownState } from '../sim/types';
import { tileCenterX, tileCenterZ, tileTopY } from './coords';

// Low-poly town buildings made in code. One building per stored town tile.
// Villages get warm cottages with pitched roofs, towns add shops and a town hall, and
// cities get taller blocks and a landmark tower. Each town is one merged mesh with
// vertex colors, so a whole town costs one draw call.

type Vec3 = [number, number, number];

const HALF_PI = Math.PI / 2;
const BASE_Y = 0.045;
const VILLAGE_FLOOR = 0.3;
const TOWN_FLOOR = 0.29;
const CITY_FLOOR = 0.3;

const STONE = new THREE.Color(0x8f8c82);
const TRIM = new THREE.Color(0xf3ecd9);
const PATH = new THREE.Color(0xcabfa8);
const PAVE_EDGE = new THREE.Color(0x868b88);
const PAVE = new THREE.Color(0xb8b9b2);
const PAVE_LIGHT = new THREE.Color(0xcbcbc2);
const BOX_BROWN = new THREE.Color(0x6b4b34);
const LEAF_GREEN = new THREE.Color(0x4f7d3a);
const GLASS_WARM = new THREE.Color(0xf1d487);
const AWNING_LIGHT = new THREE.Color(0xf6eedb);
const ANTENNA = new THREE.Color(0x59636b);
const CROWN_GOLD = new THREE.Color(0xd39a3f);
const GLASS = [0x3c6078, 0x4d7b95, 0x6ba5bf, 0x2f4c60].map((hex) => new THREE.Color(hex));
const DOORS = [0x5c4131, 0x455660, 0x6c3f36, 0x3e5947].map((hex) => new THREE.Color(hex));
const AWNING_COLORS = [0xc9583f, 0x2f857c, 0xcf9636, 0x446f9c].map((hex) => new THREE.Color(hex));
const FLOWERS = [0xf2a0b3, 0xf7d867, 0xf6f0e4, 0xbd9fe0].map((hex) => new THREE.Color(hex));

interface BuildingSpec {
  variant: number;
  floors: number;
  center: boolean;
  type: TownType;
}

function paletteAt<T>(list: readonly T[], index: number): T {
  return list[((index % list.length) + list.length) % list.length];
}

function tint(color: THREE.Color, mul: number): THREE.Color {
  return color.clone().multiplyScalar(mul);
}

function wallFor(type: TownType, variant: number, shift = 0, mul = 1): THREE.Color {
  return new THREE.Color(paletteAt(type.wallColors, variant + shift)).multiplyScalar(mul);
}

function roofFor(type: TownType, variant: number, shift = 0, mul = 1): THREE.Color {
  return new THREE.Color(paletteAt(type.roofColors, variant + shift)).multiplyScalar(mul);
}

class TownBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private ox = 0;
  private oy = 0;
  private oz = 0;
  private cos = 1;
  private sin = 0;

  setOrigin(x: number, y: number, z: number, rotY: number): void {
    this.ox = x;
    this.oy = y;
    this.oz = z;
    this.cos = Math.cos(rotY);
    this.sin = Math.sin(rotY);
  }

  // A point in building-local space, rotated and moved into the world.
  private local(x: number, y: number, z: number): Vec3 {
    return [this.ox + x * this.cos + z * this.sin, this.oy + y, this.oz - x * this.sin + z * this.cos];
  }

  // A point around a local center (cx, cz) with an extra local rotation.
  private at(cx: number, cz: number, rot: number, lx: number, ly: number, lz: number): Vec3 {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    return this.local(cx + lx * c + lz * s, ly, cz - lx * s + lz * c);
  }

  private tri(a: Vec3, b: Vec3, c: Vec3, color: THREE.Color): void {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    this.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this.colors.push(color.r, color.g, color.b, color.r, color.g, color.b, color.r, color.g, color.b);
  }

  private quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color: THREE.Color): void {
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  // Axis-aligned box in building-local space, with its bottom at baseY.
  box(x: number, baseY: number, z: number, w: number, h: number, d: number, color: THREE.Color, rot = 0): void {
    const hx = w / 2;
    const hz = d / 2;
    const p = (lx: number, ly: number, lz: number): Vec3 => this.at(x, z, rot, lx, baseY + ly, lz);
    const A = p(-hx, 0, hz);
    const B = p(hx, 0, hz);
    const C = p(hx, h, hz);
    const D = p(-hx, h, hz);
    const E = p(-hx, 0, -hz);
    const F = p(hx, 0, -hz);
    const G = p(hx, h, -hz);
    const H = p(-hx, h, -hz);
    this.quad(A, B, C, D, color); // +Z
    this.quad(F, E, H, G, color); // -Z
    this.quad(B, F, G, C, color); // +X
    this.quad(E, A, D, H, color); // -X
    this.quad(D, C, G, H, color); // +Y
    this.quad(E, F, B, A, color); // -Y
  }

  // Pitched roof with closed gable ends. ridgeLen runs along X unless ridgeAlongZ is set.
  gableRoof(
    x: number,
    eaveBaseY: number,
    z: number,
    ridgeLen: number,
    span: number,
    rise: number,
    gableColor: THREE.Color,
    roofColor: THREE.Color,
    ridgeAlongZ = false,
  ): void {
    const overhang = 0.045;
    const rot = ridgeAlongZ ? HALF_PI : 0;
    const hw = ridgeLen / 2 + overhang;
    const halfSpan = span / 2;
    const hd = halfSpan + overhang;
    // The roof plane passes through the wall top at z = +-halfSpan and drops a little at the eave.
    const eaveY = eaveBaseY - (rise * overhang) / halfSpan;
    const ridgeY = eaveBaseY + rise;
    const p = (lx: number, ly: number, lz: number): Vec3 => this.at(x, z, rot, lx, ly, lz);

    this.quad(p(-hw, eaveY, hd), p(hw, eaveY, hd), p(hw, ridgeY, 0), p(-hw, ridgeY, 0), tint(roofColor, 0.98));
    this.quad(p(hw, eaveY, -hd), p(-hw, eaveY, -hd), p(-hw, ridgeY, 0), p(hw, ridgeY, 0), tint(roofColor, 0.91));

    const gable = tint(gableColor, 0.94);
    this.tri(p(ridgeLen / 2, eaveBaseY, halfSpan), p(ridgeLen / 2, eaveBaseY, -halfSpan), p(ridgeLen / 2, ridgeY, 0), gable);
    this.tri(p(-ridgeLen / 2, eaveBaseY, -halfSpan), p(-ridgeLen / 2, eaveBaseY, halfSpan), p(-ridgeLen / 2, ridgeY, 0), gable);

    this.box(x, ridgeY - 0.024, z, ridgeLen + overhang * 2 + 0.012, 0.046, 0.078, tint(roofColor, 0.8), rot);
  }

  // Four-sided hipped roof with a small cap at the peak.
  hipRoof(x: number, baseY: number, z: number, width: number, depth: number, rise: number, color: THREE.Color, rot = 0): void {
    const overhang = 0.048;
    const hw = width / 2 + overhang;
    const hd = depth / 2 + overhang;
    const apexY = baseY + rise;
    const p = (lx: number, ly: number, lz: number): Vec3 => this.at(x, z, rot, lx, ly, lz);
    this.tri(p(-hw, baseY, hd), p(hw, baseY, hd), p(0, apexY, 0), tint(color, 0.98));
    this.tri(p(hw, baseY, -hd), p(-hw, baseY, -hd), p(0, apexY, 0), tint(color, 0.91));
    this.tri(p(hw, baseY, hd), p(hw, baseY, -hd), p(0, apexY, 0), tint(color, 0.95));
    this.tri(p(-hw, baseY, -hd), p(-hw, baseY, hd), p(0, apexY, 0), tint(color, 0.89));
    this.box(x, apexY - 0.018, z, 0.08, 0.04, 0.08, tint(color, 0.78), rot + Math.PI / 4);
  }

  toMesh(): THREE.Mesh | null {
    if (this.positions.length === 0) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'town-buildings';
    return mesh;
  }
}

function addPlinth(b: TownBuilder, x: number, z: number, w: number, d: number): void {
  b.box(x, 0, z, w + 0.045, BASE_Y, d + 0.045, STONE);
}

function addPaving(b: TownBuilder, size: number, inner = PAVE): void {
  b.box(0, 0, 0, size, 0.024, size, PAVE_EDGE);
  b.box(0, 0.024, 0, size - 0.065, 0.014, size - 0.065, inner);
}

function addPath(b: TownBuilder, x: number, zFace: number): void {
  const len = Math.max(0.07, 0.465 - zFace);
  b.box(x, 0, zFace + len / 2 - 0.01, 0.14, 0.022, len, PATH);
}

function frontWindow(
  b: TownBuilder,
  x: number,
  baseY: number,
  zFace: number,
  w: number,
  h: number,
  glass: THREE.Color,
  frame = true,
): void {
  if (frame) b.box(x, baseY - 0.018, zFace + 0.005, w + 0.036, h + 0.036, 0.016, TRIM);
  b.box(x, baseY, zFace + 0.014, w, h, 0.022, glass);
}

function backWindow(
  b: TownBuilder,
  x: number,
  baseY: number,
  zFace: number,
  w: number,
  h: number,
  glass: THREE.Color,
  frame = true,
): void {
  if (frame) b.box(x, baseY - 0.018, zFace - 0.005, w + 0.036, h + 0.036, 0.016, TRIM);
  b.box(x, baseY, zFace - 0.014, w, h, 0.022, glass);
}

function sideWindow(
  b: TownBuilder,
  side: 1 | -1,
  xFace: number,
  z: number,
  baseY: number,
  w: number,
  h: number,
  glass: THREE.Color,
  frame = true,
): void {
  if (frame) b.box(xFace + side * 0.005, baseY - 0.018, z, 0.016, h + 0.036, w + 0.036, TRIM);
  b.box(xFace + side * 0.014, baseY, z, 0.022, h, w, glass);
}

function frontDoor(b: TownBuilder, x: number, baseY: number, zFace: number, width: number, height: number, color: THREE.Color): void {
  b.box(x, baseY - 0.012, zFace + 0.005, width + 0.045, height + 0.024, 0.016, TRIM);
  b.box(x, baseY, zFace + 0.014, width, height, 0.022, color);
  b.box(x + width * 0.28, baseY + height * 0.52, zFace + 0.028, 0.026, 0.026, 0.012, TRIM);
}

function stripedAwning(
  b: TownBuilder,
  x: number,
  zFace: number,
  baseY: number,
  width: number,
  colorA: THREE.Color,
  colorB: THREE.Color,
): void {
  const stripes = 5;
  const sw = width / stripes;
  for (let i = 0; i < stripes; i++) {
    b.box(x - width / 2 + sw * (i + 0.5), baseY, zFace + 0.072, sw * 0.94, 0.03, 0.145, i % 2 === 0 ? colorA : colorB);
  }
}

function flowerBox(b: TownBuilder, x: number, baseY: number, zFace: number, width: number, variant: number): void {
  b.box(x, baseY, zFace + 0.045, width, 0.05, 0.075, BOX_BROWN);
  b.box(x, baseY + 0.035, zFace + 0.047, width * 0.86, 0.03, 0.062, LEAF_GREEN);
  for (let i = 0; i < 3; i++) {
    b.box(
      x - width * 0.3 + i * width * 0.3,
      baseY + 0.05,
      zFace + 0.058,
      0.042,
      0.042,
      0.05,
      paletteAt(FLOWERS, variant + i),
    );
  }
}

function addChimney(b: TownBuilder, x: number, z: number, eaveY: number, rise: number, roofColor: THREE.Color): void {
  b.box(x, eaveY + rise * 0.25, z, 0.09, rise * 0.98, 0.09, tint(roofColor, 0.72));
  b.box(x, eaveY + rise * 1.23, z, 0.125, 0.03, 0.125, STONE);
}

function addRoofBox(b: TownBuilder, x: number, z: number, topY: number, w: number, d: number, color: THREE.Color): void {
  b.box(x, topY, z, w, 0.09, d, tint(color, 0.88));
  b.box(x, topY + 0.09, z, w + 0.025, 0.025, d + 0.025, tint(color, 1.04));
}

function addAntenna(b: TownBuilder, x: number, z: number, topY: number, height: number): void {
  b.box(x, topY, z, 0.028, height, 0.028, ANTENNA);
  b.box(x, topY + height * 0.68, z, 0.12, 0.022, 0.022, ANTENNA);
}

// Flat roof with a cornice, a low rim, a rooftop unit and (for some variants) an antenna.
function addFlatRoof(
  b: TownBuilder,
  x0: number,
  z0: number,
  w: number,
  d: number,
  topY: number,
  roofColor: THREE.Color,
  wallColor: THREE.Color,
  variant: number,
  clutter: number,
  antenna: boolean,
): number {
  b.box(x0, topY, z0, w + 0.045, 0.055, d + 0.045, tint(roofColor, 0.94));
  const top = topY + 0.055;
  const lip = tint(roofColor, 0.82);
  b.box(x0, top, z0 + d / 2 + 0.02, w + 0.055, 0.035, 0.04, lip);
  b.box(x0, top, z0 - d / 2 - 0.02, w + 0.055, 0.035, 0.04, lip);
  b.box(x0 + w / 2 + 0.02, top, z0, 0.04, 0.035, d + 0.03, lip);
  b.box(x0 - w / 2 - 0.02, top, z0, 0.04, 0.035, d + 0.03, lip);
  const acW = Math.max(0.12, Math.min(0.22, w * 0.32));
  const acD = Math.max(0.1, Math.min(0.18, d * 0.28));
  addRoofBox(b, x0 - w * 0.16, z0 - d * 0.14, top, acW, acD, tint(wallColor, 0.9));
  if (clutter >= 2) {
    addRoofBox(b, x0 + w * 0.19, z0 + d * 0.17, top, acW * 0.72, acD * 0.8, tint(roofColor, 1.2));
  }
  if (antenna && variant % 2 === 0) addAntenna(b, x0 + w * 0.25, z0 - d * 0.24, top, 0.26);
  return top;
}

function buildVillage(b: TownBuilder, spec: BuildingSpec): void {
  const { type, variant, center } = spec;
  const wall = wallFor(type, variant, 0, 0.97 + (variant % 3) * 0.02);
  const roof = roofFor(type, variant, 1);
  const glass = paletteAt(GLASS, variant + 1);
  const door = paletteAt(DOORS, variant);
  const pattern = center ? 1 : variant % 4;
  const base = BASE_Y;
  const top = base + VILLAGE_FLOOR;

  if (pattern === 0) {
    // Classic cottage with the roof ridge along the street side.
    const w = 0.68;
    const d = 0.56;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, VILLAGE_FLOOR, d, wall);
    b.gableRoof(0, top, 0, w, d, 0.27, wall, roof, false);
    addChimney(b, -0.17, 0.05, top, 0.27, roof);
    frontDoor(b, -0.18, base, d / 2, 0.14, 0.24, door);
    frontWindow(b, 0.14, base + 0.11, d / 2, 0.17, 0.14, glass);
    flowerBox(b, 0.14, base + 0.045, d / 2, 0.2, variant);
    sideWindow(b, 1, w / 2, 0.06, base + 0.11, 0.14, 0.14, glass);
    sideWindow(b, -1, -w / 2, -0.05, base + 0.11, 0.14, 0.14, glass);
    addPath(b, -0.18, d / 2);
    return;
  }

  if (pattern === 1) {
    // Front-gabled cottage with a small attic window. The town center gets this one.
    const w = 0.58;
    const d = 0.64;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, VILLAGE_FLOOR, d, wall);
    b.gableRoof(0, top, 0, d, w, 0.29, wall, roof, true);
    addChimney(b, 0.13, -0.16, top, 0.29, roof);
    frontDoor(b, -0.13, base, d / 2, 0.14, 0.24, door);
    frontWindow(b, 0.12, base + 0.11, d / 2, 0.16, 0.14, glass);
    flowerBox(b, 0.12, base + 0.045, d / 2, 0.19, variant);
    frontWindow(b, 0, top + 0.055, d / 2, 0.075, 0.075, glass);
    sideWindow(b, 1, w / 2, 0.1, base + 0.11, 0.15, 0.14, glass);
    sideWindow(b, -1, -w / 2, 0.1, base + 0.11, 0.15, 0.14, glass);
    addPath(b, -0.13, d / 2);
    return;
  }

  if (pattern === 2) {
    // Hip-roofed cottage with a small covered porch.
    const w = 0.66;
    const d = 0.58;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, VILLAGE_FLOOR, d, wall);
    b.hipRoof(0, top, 0, w, d, 0.25, roof);
    addChimney(b, -0.18, -0.08, top, 0.25, roof);
    frontDoor(b, 0, base, d / 2, 0.14, 0.24, door);
    frontWindow(b, -0.22, base + 0.11, d / 2, 0.13, 0.14, glass);
    frontWindow(b, 0.22, base + 0.11, d / 2, 0.13, 0.14, glass);
    flowerBox(b, -0.22, base + 0.045, d / 2, 0.16, variant);
    sideWindow(b, 1, w / 2, 0.02, base + 0.11, 0.15, 0.14, glass);
    sideWindow(b, -1, -w / 2, 0.02, base + 0.11, 0.15, 0.14, glass);
    for (const x of [-0.135, 0.135]) b.box(x, 0, d / 2 + 0.13, 0.045, top - 0.015, 0.045, TRIM);
    b.gableRoof(0, top - 0.05, d / 2 + 0.05, 0.33, 0.17, 0.09, wall, roof, false);
    addPath(b, 0, d / 2);
    return;
  }

  // L-shaped cottage: a gabled main room with a lower side wing.
  const x1 = -0.13;
  const z1 = -0.02;
  const w1 = 0.46;
  const d1 = 0.58;
  const x2 = 0.23;
  const z2 = 0.06;
  const w2 = 0.28;
  const d2 = 0.44;
  const top2 = base + VILLAGE_FLOOR * 0.82;
  addPlinth(b, x1, z1, w1, d1);
  b.box(x1, base, z1, w1, VILLAGE_FLOOR, d1, wall);
  b.gableRoof(x1, top, z1, d1, w1, 0.27, wall, roof, true);
  addChimney(b, x1 + 0.06, z1 - 0.16, top, 0.27, roof);
  frontDoor(b, x1 - 0.07, base, z1 + d1 / 2, 0.13, 0.24, door);
  frontWindow(b, x1 + 0.1, base + 0.11, z1 + d1 / 2, 0.12, 0.13, glass);
  flowerBox(b, x1 + 0.1, base + 0.05, z1 + d1 / 2, 0.15, variant);
  frontWindow(b, x1, top + 0.05, z1 + d1 / 2, 0.07, 0.07, glass);
  addPlinth(b, x2, z2, w2, d2);
  b.box(x2, base, z2, w2, VILLAGE_FLOOR * 0.82, d2, tint(wall, 0.97));
  b.hipRoof(x2, top2, z2, w2, d2, 0.17, tint(roof, 0.95));
  frontWindow(b, x2, base + 0.09, z2 + d2 / 2, 0.14, 0.12, glass);
  sideWindow(b, 1, x2 + w2 / 2, z2, base + 0.09, 0.13, 0.12, glass);
  addPath(b, x1 - 0.07, z1 + d1 / 2);
}

function buildTownHall(b: TownBuilder, spec: BuildingSpec): void {
  const { type, variant } = spec;
  const wall = wallFor(type, 0, 0, 1.02);
  const roof = roofFor(type, variant, 2);
  const glass = paletteAt(GLASS, variant + 1);
  const door = paletteAt(DOORS, variant + 1);
  const w = 0.72;
  const d = 0.64;
  const floors = 2;
  const base = BASE_Y;
  const top = base + floors * TOWN_FLOOR;

  addPaving(b, 0.87, PAVE_LIGHT);
  addPlinth(b, 0, 0, w, d);
  b.box(0, base, 0, w, floors * TOWN_FLOOR, d, wall);
  b.box(0, base + TOWN_FLOOR - 0.015, 0, w + 0.025, 0.03, d + 0.025, tint(wall, 0.9));
  b.hipRoof(0, top, 0, w, d, 0.24, roof);

  for (let f = 0; f < floors; f++) {
    const y = base + f * TOWN_FLOOR + 0.11;
    for (const x of [-0.255, 0.255]) frontWindow(b, x, y, d / 2, 0.12, 0.15, glass);
    for (const z of [-0.16, 0.16]) {
      sideWindow(b, 1, w / 2, z, y, 0.11, 0.15, glass);
      sideWindow(b, -1, -w / 2, z, y, 0.11, 0.15, glass);
    }
    for (const x of [-0.2, 0.2]) backWindow(b, x, y, -d / 2, 0.12, 0.15, glass);
  }

  // A clock tower over the front door makes the town center easy to spot.
  const tz = d / 2;
  const tzFace = tz + 0.08;
  const towerTop = top + 0.32;
  b.box(0, 0, tz, 0.22, towerTop, 0.16, tint(wall, 1.03));
  b.box(0, towerTop, tz, 0.26, 0.04, 0.2, TRIM);
  b.hipRoof(0, towerTop + 0.04, tz, 0.2, 0.16, 0.22, roof);
  frontDoor(b, 0, base, tzFace, 0.14, 0.24, door);
  frontWindow(b, 0, base + 0.39, tzFace, 0.11, 0.11, GLASS_WARM);
  sideWindow(b, 1, 0.11, tz, base + 0.37, 0.09, 0.09, glass);
  sideWindow(b, -1, -0.11, tz, base + 0.37, 0.09, 0.09, glass);
  b.box(0, 0.038, tzFace + 0.05, 0.3, 0.022, 0.09, STONE);
}

function buildTown(b: TownBuilder, spec: BuildingSpec): void {
  if (spec.center) {
    buildTownHall(b, spec);
    return;
  }
  const { type, variant } = spec;
  const floors = Math.max(1, Math.min(2, spec.floors));
  const pattern = variant % 5;
  const base = BASE_Y;
  const floorH = TOWN_FLOOR;
  const wall = wallFor(type, variant, 0, 0.97 + (variant % 3) * 0.02);
  const roof = roofFor(type, variant, 1);
  const glass = paletteAt(GLASS, variant + 2);
  const door = paletteAt(DOORS, variant + 1);

  if (pattern === 0) {
    // Gabled town house, one or two floors, roof ridge along the street.
    const w = 0.66;
    const d = 0.56;
    const H = floors * floorH;
    const top = base + H;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, H, d, wall);
    b.gableRoof(0, top, 0, w, d, 0.22, wall, roof, false);
    addChimney(b, 0.18, 0.05, top, 0.22, roof);
    frontDoor(b, -w * 0.25, base, d / 2, 0.15, 0.25, door);
    frontWindow(b, w * 0.15, base + 0.11, d / 2, 0.2, 0.15, glass);
    flowerBox(b, w * 0.15, base + 0.045, d / 2, 0.22, variant);
    for (let f = 1; f < floors; f++) {
      for (const x of [-w * 0.18, w * 0.18]) frontWindow(b, x, base + f * floorH + 0.105, d / 2, 0.14, 0.14, glass);
    }
    for (let f = 0; f < floors; f++) {
      const y = base + f * floorH + 0.11;
      sideWindow(b, 1, w / 2, 0.02, y, 0.15, 0.14, glass);
      sideWindow(b, -1, -w / 2, 0.02, y, 0.15, 0.14, glass);
    }
    addPath(b, -w * 0.25, d / 2);
    return;
  }

  if (pattern === 1) {
    // Front-gabled town house with an attic window.
    const w = 0.58;
    const d = 0.64;
    const H = floors * floorH;
    const top = base + H;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, H, d, wall);
    b.gableRoof(0, top, 0, d, w, 0.24, wall, roof, true);
    addChimney(b, -0.14, -0.12, top, 0.24, roof);
    frontDoor(b, -0.13, base, d / 2, 0.15, 0.25, door);
    frontWindow(b, 0.12, base + 0.11, d / 2, 0.17, 0.15, glass);
    flowerBox(b, 0.12, base + 0.045, d / 2, 0.2, variant);
    for (let f = 1; f < floors; f++) {
      for (const x of [-0.15, 0.15]) frontWindow(b, x, base + f * floorH + 0.105, d / 2, 0.13, 0.14, glass);
    }
    frontWindow(b, 0, top + 0.055, d / 2, 0.08, 0.08, glass);
    for (let f = 0; f < floors; f++) {
      const y = base + f * floorH + 0.11;
      sideWindow(b, 1, w / 2, 0.08, y, 0.15, 0.14, glass);
      sideWindow(b, -1, -w / 2, 0.08, y, 0.15, 0.14, glass);
    }
    addPath(b, -0.13, d / 2);
    return;
  }

  if (pattern === 2) {
    // Shop house: tall shop front, striped awning, flat roof and a rooftop unit.
    const w = 0.68;
    const d = 0.6;
    const groundH = 0.33;
    const H = groundH + (floors - 1) * floorH;
    const top = base + H;
    const accent = paletteAt(AWNING_COLORS, variant + 2);
    addPaving(b, 0.84);
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, H, d, wall);
    addFlatRoof(b, 0, 0, w, d, top, roof, wall, variant, 1, true);
    frontDoor(b, -w * 0.25, base, d / 2, 0.15, 0.25, door);
    frontWindow(b, w * 0.12, base + 0.09, d / 2, w * 0.42, 0.19, glass);
    stripedAwning(b, 0, d / 2, base + groundH - 0.045, w * 0.78, accent, AWNING_LIGHT);
    for (let f = 1; f < floors; f++) {
      const y = base + groundH + (f - 1) * floorH + 0.105;
      for (const x of [-w * 0.18, w * 0.18]) frontWindow(b, x, y, d / 2, 0.14, 0.14, glass);
    }
    for (let f = 1; f < floors; f++) {
      const y = base + groundH + (f - 1) * floorH + 0.11;
      sideWindow(b, 1, w / 2, 0.02, y, 0.15, 0.14, glass);
      sideWindow(b, -1, -w / 2, 0.02, y, 0.15, 0.14, glass);
    }
    sideWindow(b, 1, w / 2, 0.02, base + 0.11, 0.15, 0.14, glass);
    sideWindow(b, -1, -w / 2, 0.02, base + 0.11, 0.15, 0.14, glass);
    return;
  }

  if (pattern === 3) {
    // Hip-roofed town house.
    const w = 0.68;
    const d = 0.62;
    const H = floors * floorH;
    const top = base + H;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, H, d, wall);
    b.hipRoof(0, top, 0, w, d, 0.21, roof);
    addChimney(b, -0.19, -0.08, top, 0.21, roof);
    frontDoor(b, -0.18, base, d / 2, 0.15, 0.25, door);
    frontWindow(b, 0.13, base + 0.11, d / 2, 0.2, 0.15, glass);
    flowerBox(b, 0.13, base + 0.045, d / 2, 0.22, variant);
    for (let f = 1; f < floors; f++) {
      for (const x of [-0.17, 0.17]) frontWindow(b, x, base + f * floorH + 0.105, d / 2, 0.14, 0.14, glass);
    }
    for (let f = 0; f < floors; f++) {
      const y = base + f * floorH + 0.11;
      sideWindow(b, 1, w / 2, 0.02, y, 0.15, 0.14, glass);
      sideWindow(b, -1, -w / 2, 0.02, y, 0.15, 0.14, glass);
    }
    addPath(b, -0.18, d / 2);
    return;
  }

  // Balcony block: a flat-roofed home with a deep front balcony on the upper floor.
  const w = 0.66;
  const d = 0.62;
  const H = floors * floorH;
  const top = base + H;
  addPaving(b, 0.84);
  addPlinth(b, 0, 0, w, d);
  b.box(0, base, 0, w, H, d, wall);
  addFlatRoof(b, 0, 0, w, d, top, roof, wall, variant, 1, variant % 3 === 0);
  frontDoor(b, -w * 0.22, base, d / 2, 0.15, 0.25, door);
  frontWindow(b, w * 0.13, base + 0.105, d / 2, 0.22, 0.16, glass);
  if (floors >= 2) {
    const by = base + floorH - 0.015;
    const rail = tint(wall, 0.7);
    b.box(0, by, d / 2 + 0.07, w * 0.72, 0.035, 0.16, tint(wall, 0.84));
    b.box(0, by + 0.105, d / 2 + 0.145, w * 0.72, 0.025, 0.025, rail);
    for (const x of [-w * 0.34, -w * 0.17, 0, w * 0.17, w * 0.34]) {
      b.box(x, by + 0.035, d / 2 + 0.145, 0.025, 0.085, 0.025, rail);
    }
    frontWindow(b, 0, base + floorH + 0.09, d / 2, 0.3, 0.15, glass);
  }
  for (let f = 1; f < floors; f++) {
    const y = base + f * floorH + 0.11;
    sideWindow(b, 1, w / 2, 0.02, y, 0.15, 0.14, glass);
    sideWindow(b, -1, -w / 2, 0.02, y, 0.15, 0.14, glass);
  }
  sideWindow(b, 1, w / 2, 0.02, base + 0.11, 0.15, 0.14, glass);
  sideWindow(b, -1, -w / 2, 0.02, base + 0.11, 0.15, 0.14, glass);
}

// One floor of city window panes on every side of a block. skipFront leaves the ground
// floor's front wall free for the entrance and shop windows.
function cityWindowRow(
  b: TownBuilder,
  x0: number,
  z0: number,
  w: number,
  d: number,
  floorIndex: number,
  baseY: number,
  glass: THREE.Color,
  variant: number,
  skipFront: boolean,
): void {
  const y = baseY + floorIndex * CITY_FLOOR + 0.095;
  const paneH = 0.125;
  const gap = 0.05;

  const frontPanes = w >= 0.66 ? 3 : 2;
  const frontSpan = w * 0.72;
  const frontW = (frontSpan - gap * (frontPanes - 1)) / frontPanes;
  for (let i = 0; i < frontPanes; i++) {
    const x = x0 - frontSpan / 2 + frontW / 2 + i * (frontW + gap);
    if (!skipFront) {
      const lit = (variant * 5 + floorIndex * 3 + i * 7 + 1) % 11 === 0;
      frontWindow(b, x, y, z0 + d / 2, frontW, paneH, lit ? GLASS_WARM : glass, false);
    }
    const litBack = (variant * 7 + floorIndex * 5 + i * 3 + 2) % 13 === 0;
    backWindow(b, x, y, z0 - d / 2, frontW, paneH, litBack ? GLASS_WARM : glass, false);
  }

  const sidePanes = d >= 0.64 ? 3 : 2;
  const sideSpan = d * 0.72;
  const sideW = (sideSpan - gap * (sidePanes - 1)) / sidePanes;
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < sidePanes; i++) {
      const z = z0 - sideSpan / 2 + sideW / 2 + i * (sideW + gap);
      const lit = (variant * 3 + floorIndex * 7 + i * 5 + (side > 0 ? 1 : 4)) % 12 === 0;
      sideWindow(b, side, x0 + (side * w) / 2, z, y, sideW, paneH, lit ? GLASS_WARM : glass, false);
    }
  }
}

function cityEntrance(
  b: TownBuilder,
  x0: number,
  z0: number,
  w: number,
  d: number,
  baseY: number,
  glass: THREE.Color,
  doorColor: THREE.Color,
  variant: number,
  awning: THREE.Color | null,
): void {
  const zFace = z0 + d / 2;
  const doorX = x0 - w * 0.2;
  const winX = x0 + w * 0.12;
  frontDoor(b, doorX, baseY, zFace, 0.15, 0.23, doorColor);
  frontWindow(b, winX, baseY + 0.075, zFace, w * 0.36, 0.155, glass);
  if (awning) {
    if (variant % 2 === 0) stripedAwning(b, winX, zFace, baseY + 0.25, w * 0.46, awning, AWNING_LIGHT);
    else b.box(x0, baseY + 0.255, zFace + 0.065, w * 0.7, 0.035, 0.125, tint(awning, 0.95));
  }
}

function buildCity(b: TownBuilder, spec: BuildingSpec): void {
  const { type, variant, center } = spec;
  let floors = Math.max(2, Math.min(4, spec.floors));
  if (center) floors = Math.min(5, floors + 1);
  const pattern = center ? 1 : variant % 5;
  const base = BASE_Y;
  const floorH = CITY_FLOOR;
  const wall = wallFor(type, variant, 0, 0.98 + (variant % 3) * 0.015);
  const roof = roofFor(type, variant, 2);
  const glass = paletteAt(GLASS, variant + 1);
  const door = paletteAt(DOORS, variant + 2);
  const accent = paletteAt(AWNING_COLORS, variant);

  addPaving(b, 0.88);

  if (pattern === 0) {
    // Plain rectangular block.
    const w = 0.68;
    const d = 0.64;
    const H = floors * floorH;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, H, d, wall);
    for (let f = 0; f < floors; f++) cityWindowRow(b, 0, 0, w, d, f, base, glass, variant, f === 0);
    cityEntrance(b, 0, 0, w, d, base, glass, door, variant, accent);
    addFlatRoof(b, 0, 0, w, d, base + H, roof, wall, variant, 1, true);
    return;
  }

  if (pattern === 1) {
    // Setback tower: wide podium with a narrower tower above it. The city center gets a crown and mast.
    const podiumFloors = floors >= 4 ? 2 : 1;
    const towerFloors = floors - podiumFloors;
    const w1 = 0.76;
    const d1 = 0.7;
    const w2 = 0.56;
    const d2 = 0.54;
    const H1 = podiumFloors * floorH;
    const H2 = towerFloors * floorH;
    addPlinth(b, 0, 0, w1, d1);
    b.box(0, base, 0, w1, H1, d1, wall);
    for (let f = 0; f < podiumFloors; f++) cityWindowRow(b, 0, 0, w1, d1, f, base, glass, variant, f === 0);
    cityEntrance(b, 0, 0, w1, d1, base, glass, door, variant, accent);
    b.box(0, base + H1, 0, w1 + 0.04, 0.045, d1 + 0.04, tint(roof, 0.92));
    const towerBase = base + H1 + 0.045;
    b.box(0, towerBase, 0, w2, H2, d2, tint(wall, 1.02));
    for (let f = 0; f < towerFloors; f++) {
      cityWindowRow(b, 0, 0, w2, d2, f, towerBase, glass, variant + 3, false);
    }
    const towerTop = towerBase + H2;
    if (center) {
      // A gold band and crown mark the city landmark from across the map.
      b.box(0, towerTop - 0.025, 0, w2 + 0.06, 0.045, d2 + 0.06, CROWN_GOLD);
      b.box(0, towerTop + 0.02, 0, w2 + 0.05, 0.055, d2 + 0.05, tint(roof, 0.92));
      const crown = towerTop + 0.075;
      b.box(0, crown, 0, 0.42, 0.1, 0.4, tint(wall, 1.08));
      b.box(0, crown + 0.1, 0, 0.28, 0.1, 0.26, CROWN_GOLD);
      b.box(0, crown + 0.2, 0, 0.035, 0.46, 0.035, ANTENNA);
      b.box(0, crown + 0.66, 0, 0.075, 0.075, 0.075, GLASS_WARM);
    } else {
      addFlatRoof(b, 0, 0, w2, d2, towerTop, roof, wall, variant, 1, true);
    }
    return;
  }

  if (pattern === 2) {
    // Wide block with tall corner piers.
    const w = 0.76;
    const d = 0.58;
    const H = floors * floorH;
    addPlinth(b, 0, 0, w, d);
    b.box(0, base, 0, w, H, d, wall);
    for (let f = 0; f < floors; f++) cityWindowRow(b, 0, 0, w, d, f, base, glass, variant, f === 0);
    cityEntrance(b, 0, 0, w, d, base, glass, door, variant, null);
    const pier = tint(wall, 1.08);
    b.box(-w / 2 + 0.025, base, d / 2 + 0.012, 0.06, H, 0.035, pier);
    b.box(w / 2 - 0.025, base, d / 2 + 0.012, 0.06, H, 0.035, pier);
    addFlatRoof(b, 0, 0, w, d, base + H, roof, wall, variant, 2, true);
    return;
  }

  if (pattern === 3) {
    // L-shaped block: a tall main block with a lower side wing.
    const mainX = -0.08;
    const mainZ = -0.02;
    const mainW = 0.58;
    const mainD = 0.68;
    const wingX = 0.25;
    const wingZ = 0.1;
    const wingW = 0.24;
    const wingD = 0.42;
    const H = floors * floorH;
    const wingFloors = Math.max(1, floors - 1);
    const wingH = wingFloors * floorH;
    addPlinth(b, mainX, mainZ, mainW, mainD);
    b.box(mainX, base, mainZ, mainW, H, mainD, wall);
    for (let f = 0; f < floors; f++) cityWindowRow(b, mainX, mainZ, mainW, mainD, f, base, glass, variant, f === 0);
    cityEntrance(b, mainX, mainZ, mainW, mainD, base, glass, door, variant, accent);
    addFlatRoof(b, mainX, mainZ, mainW, mainD, base + H, roof, wall, variant, 2, true);
    addPlinth(b, wingX, wingZ, wingW, wingD);
    b.box(wingX, base, wingZ, wingW, wingH, wingD, tint(wall, 0.94));
    const wingGlass = paletteAt(GLASS, variant + 2);
    for (let f = 0; f < wingFloors; f++) cityWindowRow(b, wingX, wingZ, wingW, wingD, f, base, wingGlass, variant + 5, f === 0);
    addFlatRoof(b, wingX, wingZ, wingW, wingD, base + wingH, tint(roof, 0.9), tint(wall, 0.94), variant, 1, false);
    return;
  }

  // Slim tower with a taller rooftop unit.
  const w = 0.58;
  const d = 0.66;
  const H = floors * floorH;
  addPlinth(b, 0, 0, w, d);
  b.box(0, base, 0, w, H, d, wall);
  for (let f = 0; f < floors; f++) cityWindowRow(b, 0, 0, w, d, f, base, glass, variant, f === 0);
  cityEntrance(b, 0, 0, w, d, base, glass, door, variant, accent);
  const roofTop = addFlatRoof(b, 0, 0, w, d, base + H, roof, wall, variant, 2, false);
  addRoofBox(b, 0, 0, roofTop, 0.3, 0.26, tint(wall, 0.94));
  addAntenna(b, 0.1, -0.08, roofTop + 0.115, 0.3);
}

export function createTownMesh(town: TownState, heights: number[], size: number): THREE.Group {
  const type = getTownType(town.kind);
  const builder = new TownBuilder();
  const group = new THREE.Group();
  group.name = `town:${town.name}`;

  for (const b of town.buildings) {
    const h = heights[b.tile.y * size + b.tile.x];
    if (h <= 0) continue;
    const x = tileCenterX(b.tile.x, size);
    const z = tileCenterZ(b.tile.y, size);
    builder.setOrigin(x, tileTopY(h), z, (((b.rotation % 4) + 4) % 4) * HALF_PI);
    const spec: BuildingSpec = {
      variant: Math.abs(Math.floor(b.variant)),
      floors: b.floors,
      center: b.tile.x === town.tile.x && b.tile.y === town.tile.y,
      type,
    };
    if (town.kind === 'village') buildVillage(builder, spec);
    else if (town.kind === 'town') buildTown(builder, spec);
    else buildCity(builder, spec);
  }

  const mesh = builder.toMesh();
  if (mesh) group.add(mesh);
  return group;
}
