import * as THREE from 'three';
import {
  DOCK_KIND_DEFS,
  listDocks,
  type DockKind,
  type DockRecord,
} from '../sim/water/docks';
import type { GameState, TileCoord } from '../sim/types';
import { WATER_LEVEL } from './constants';
import { tileCenterX, tileCenterZ, tileTopY } from './coords';

// VIS-022 dock, boatyard and quay models. Low-poly meshes built from the RD-019 dock state
// only. River dock, cargo harbour, deep-water port and boatyard have distinct shapes; the
// berth side faces the dock entry water tile.

export interface DockVisualSpec {
  readonly id: number;
  readonly kind: DockKind;
  readonly name: string;
  readonly label: string;
  readonly tiles: readonly TileCoord[];
  readonly entry: TileCoord;
  readonly bays: number;
  readonly footprintSize: number;
  readonly width: number;
  readonly depth: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly yaw: number;
  readonly accessDepth: number;
  readonly maxDraft: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function inBounds(mapSize: number, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < mapSize && y < mapSize;
}

function readTile(value: unknown): TileCoord | null {
  if (!value || typeof value !== 'object') return null;
  const tile = value as TileCoord;
  if (!isWhole(tile.x) || !isWhole(tile.y)) return null;
  return { x: tile.x, y: tile.y };
}

// Read render data from sim state. Malformed records or tiles outside the map are skipped.
export function readDockVisuals(state: GameState): DockVisualSpec[] {
  if (!state || !isWhole(state.mapSize) || state.mapSize < 1) return [];
  const size = state.mapSize;
  const heights = state.heights;
  const entries = Array.isArray(state.docks?.docks) ? state.docks.docks : null;
  const records: readonly Readonly<DockRecord>[] = entries ? listDocks(state) : [];
  const out: DockVisualSpec[] = [];
  for (const record of records) {
    if (!record || !DOCK_KIND_DEFS[record.kind]) continue;
    const tiles: TileCoord[] = [];
    for (const raw of record.tiles) {
      const tile = readTile(raw);
      if (tile && inBounds(size, tile.x, tile.y)) tiles.push(tile);
    }
    if (tiles.length === 0) continue;
    const entry = readTile(record.entry) ?? tiles[0];
    if (!entry) continue;
    let minX = tiles[0]!.x;
    let maxX = tiles[0]!.x;
    let minY = tiles[0]!.y;
    let maxY = tiles[0]!.y;
    let sumX = 0;
    let sumZ = 0;
    let maxYh = 0;
    for (const tile of tiles) {
      minX = Math.min(minX, tile.x);
      maxX = Math.max(maxX, tile.x);
      minY = Math.min(minY, tile.y);
      maxY = Math.max(maxY, tile.y);
      sumX += tileCenterX(tile.x, size);
      sumZ += tileCenterZ(tile.y, size);
      const h = Array.isArray(heights) ? heights[tile.y * size + tile.x] : 0;
      if (isFiniteNumber(h) && h > maxYh) maxYh = h;
    }
    const worldX = sumX / tiles.length;
    const worldZ = sumZ / tiles.length;
    const entryX = tileCenterX(entry.x, size);
    const entryZ = tileCenterZ(entry.y, size);
    const dx = entryX - worldX;
    const dz = entryZ - worldZ;
    const yaw = dx !== 0 || dz !== 0 ? Math.atan2(dx, dz) : 0;
    const def = DOCK_KIND_DEFS[record.kind];
    const width = (maxX - minX + 1) * 1;
    const depth = (maxY - minY + 1) * 1;
    out.push({
      id: record.id,
      kind: record.kind,
      name: record.name,
      label: def.label,
      tiles,
      entry,
      bays: record.bays,
      footprintSize: def.footprintSize,
      width,
      depth,
      worldX,
      worldY: worldHeight(maxYh),
      worldZ,
      yaw,
      accessDepth: record.accessDepth,
      maxDraft: record.maxDraft,
    });
  }
  out.sort((a, b) => a.id - b.id);
  return out;
}

function worldHeight(height: number): number {
  if (!isFiniteNumber(height)) return 0;
  return height > 0 ? tileTopY(height) : 0;
}

export interface DockMeshOptions {
  readonly width?: number;
  readonly depth?: number;
  readonly bays?: number;
}

function addBox(
  parent: THREE.Group,
  name: string,
  width: number,
  height: number,
  depth: number,
  x: number,
  y: number,
  z: number,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.name = name;
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function addCylinder(
  parent: THREE.Group,
  name: string,
  radiusTop: number,
  radiusBottom: number,
  height: number,
  segments: number,
  x: number,
  y: number,
  z: number,
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments),
    material,
  );
  mesh.name = name;
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function addCrane(
  parent: THREE.Group,
  name: string,
  x: number,
  z: number,
  color: number,
  reach: number,
): void {
  const material = new THREE.MeshLambertMaterial({ color });
  const dark = new THREE.MeshLambertMaterial({ color: 0x3f4650 });
  addBox(parent, `${name}-post`, 0.1, reach * 0.9, 0.1, x, reach * 0.45 + 0.08, z, material);
  addBox(parent, `${name}-boom`, 0.09, 0.07, reach, x, reach * 0.9 + 0.08, z + reach * 0.35, material);
  addBox(parent, `${name}-cable`, 0.025, reach * 0.35, 0.025, x, reach * 0.7, z + reach * 0.7, dark);
  addBox(parent, `${name}-hook`, 0.08, 0.06, 0.06, x, reach * 0.5, z + reach * 0.7, dark);
}

function addContainerStack(
  parent: THREE.Group,
  name: string,
  x: number,
  z: number,
  colors: readonly number[],
  levels = 2,
): void {
  const w = 0.22;
  const h = 0.12;
  const d = 0.36;
  for (let level = 0; level < levels; level++) {
    const color = colors[level % colors.length] ?? 0x2f6fb0;
    const material = new THREE.MeshLambertMaterial({ color });
    const count = level === 0 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      addBox(
        parent,
        `${name}-${level}-${i}`,
        w,
        h,
        d,
        x + (i === 0 ? -w / 2 : w / 2) * (level === 0 ? 1 : 0),
        0.1 + h / 2 + level * h,
        z + (level > 0 && count > 1 ? i * d : 0),
        material,
      );
    }
  }
}

// Build one low-poly dock or boatyard group centered on its footprint, local +Z facing water.
export function createDockMesh(
  kind: DockKind,
  options: DockMeshOptions = {},
): THREE.Group {
  const def = DOCK_KIND_DEFS[kind];
  const footprint = def ? def.footprintSize : 1;
  const width = Math.max(0.45, options.width ?? footprint);
  const depth = Math.max(0.45, options.depth ?? footprint);
  const group = new THREE.Group();
  group.name = `dock-${kind}`;
  const concrete = new THREE.MeshLambertMaterial({ color: 0x8d99a6 });
  const concreteDark = new THREE.MeshLambertMaterial({ color: 0x5f6b76 });
  const wood = new THREE.MeshLambertMaterial({ color: 0x9a6f45 });
  const woodDark = new THREE.MeshLambertMaterial({ color: 0x6f4e31 });
  const wall = new THREE.MeshLambertMaterial({ color: 0xe4dccb });
  const roof = new THREE.MeshLambertMaterial({ color: 0x6c4a3a });
  const metal = new THREE.MeshLambertMaterial({ color: 0x4b5563 });
  const yellow = new THREE.MeshLambertMaterial({ color: 0xe0b84a });
  const waterFront = depth / 2;

  if (kind === 'river_dock') {
    addBox(group, 'dock-platform', width * 0.8, 0.08, depth * 0.8, 0, 0.04, 0, wood);
    addBox(group, 'dock-planks', width * 0.86, 0.025, depth * 0.86, 0, 0.09, 0, woodDark);
    // Small pier reaching toward the berth water tile (+Z).
    addBox(group, 'dock-pier', 0.26, 0.05, 0.55, 0, 0.06, waterFront + 0.2, wood);
    for (const x of [-0.15, 0.15]) {
      addCylinder(group, 'dock-post', 0.025, 0.025, 0.26, 6, x, 0.13, waterFront + 0.44, woodDark);
    }
    addBox(group, 'dock-crate-a', 0.16, 0.14, 0.16, -0.14, 0.17, -0.12, yellow);
    addBox(group, 'dock-crate-b', 0.13, 0.11, 0.13, 0.04, 0.155, -0.18, woodDark);
    addBox(group, 'dock-lamp-post', 0.035, 0.42, 0.035, 0.28, 0.21, -0.26, metal);
    addBox(group, 'dock-lamp', 0.09, 0.07, 0.09, 0.28, 0.45, -0.26, new THREE.MeshBasicMaterial({ color: 0xfff3c4 }));
  } else if (kind === 'cargo_harbour') {
    addBox(group, 'dock-apron', width * 0.88, 0.1, depth * 0.88, 0, 0.05, 0, concrete);
    addBox(group, 'dock-edge', width * 0.88, 0.06, 0.12, 0, 0.11, waterFront - 0.08, yellow);
    addBox(group, 'dock-warehouse', width * 0.5, 0.32, depth * 0.42, -width * 0.15, 0.26, -depth * 0.16, wall);
    addBox(group, 'dock-warehouse-roof', width * 0.54, 0.08, depth * 0.46, -width * 0.15, 0.46, -depth * 0.16, roof);
    addBox(group, 'dock-warehouse-door', width * 0.22, 0.2, 0.025, -width * 0.15, 0.19, -depth * 0.16 + depth * 0.21 + 0.013, concreteDark);
    addContainerStack(group, 'dock-container', width * 0.26, -depth * 0.12, [0x2f6fb0, 0xd97a2b, 0x3f7d4e], 2);
    addCrane(group, 'dock-crane', width * 0.24, waterFront - 0.28, 0xe0b84a, 0.62);
    addBox(group, 'dock-berth-light', 0.07, 0.2, 0.07, -width * 0.38, 0.2, waterFront - 0.18, metal);
    addBox(group, 'dock-berth-light-top', 0.1, 0.06, 0.1, -width * 0.38, 0.33, waterFront - 0.18, new THREE.MeshBasicMaterial({ color: 0x4ade80 }));
  } else if (kind === 'deep_port') {
    addBox(group, 'dock-apron', width * 0.92, 0.12, depth * 0.92, 0, 0.06, 0, concrete);
    addBox(group, 'dock-deck', width * 0.94, 0.04, 0.18, 0, 0.14, waterFront - 0.12, concreteDark);
    addBox(group, 'dock-edge', width * 0.94, 0.05, 0.1, 0, 0.155, waterFront - 0.05, yellow);
    addBox(group, 'dock-warehouse', width * 0.42, 0.34, depth * 0.34, -width * 0.2, 0.29, -depth * 0.26, wall);
    addBox(group, 'dock-warehouse-roof', width * 0.46, 0.09, depth * 0.38, -width * 0.2, 0.505, -depth * 0.26, roof);
    addContainerStack(group, 'dock-container-left', width * 0.16, -depth * 0.06, [0x2f6fb0, 0xd97a2b, 0x3f7d4e], 3);
    addContainerStack(group, 'dock-container-right', width * 0.28, -depth * 0.06, [0x2b7a6f, 0xd6493a, 0x6a4c93], 3);
    addCrane(group, 'dock-crane-north', -width * 0.18, waterFront - 0.32, 0xe0b84a, 0.82);
    addCrane(group, 'dock-crane-south', width * 0.2, waterFront - 0.32, 0xd97a2b, 0.82);
    addBox(group, 'dock-control-tower', 0.22, 0.62, 0.22, width * 0.32, 0.43, -depth * 0.32, concrete);
    addBox(group, 'dock-control-glass', 0.24, 0.14, 0.24, width * 0.32, 0.7, -depth * 0.32, new THREE.MeshLambertMaterial({ color: 0x9fd4e8 }));
    addBox(group, 'dock-control-roof', 0.27, 0.05, 0.27, width * 0.32, 0.79, -depth * 0.32, metal);
    addBox(group, 'dock-beacon', 0.06, 0.08, 0.06, width * 0.32, 0.85, -depth * 0.32, new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
  } else {
    // Boatyard: slipway ramp down toward the water, shed and hull cradle.
    addBox(group, 'dock-apron', width * 0.86, 0.1, depth * 0.86, 0, 0.05, 0, concrete);
    addBox(group, 'dock-shed', width * 0.42, 0.34, depth * 0.34, -width * 0.22, 0.27, -depth * 0.2, wall);
    addBox(group, 'dock-shed-roof', width * 0.46, 0.08, depth * 0.38, -width * 0.22, 0.48, -depth * 0.2, roof);
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(width * 0.32, 0.05, depth * 0.55), wood);
    ramp.name = 'dock-slipway';
    ramp.position.set(0, 0.06, waterFront + 0.1);
    ramp.rotation.x = 0.16;
    group.add(ramp);
    for (const x of [-width * 0.12, width * 0.12]) {
      addBox(group, 'dock-slip-rail', 0.035, 0.035, depth * 0.55, x, 0.115, waterFront + 0.1, metal);
    }
    addBox(group, 'dock-cradle-keel', 0.3, 0.045, 0.18, width * 0.26, 0.15, 0.06, woodDark);
    addBox(group, 'dock-cradle-left', 0.045, 0.16, 0.18, width * 0.26 - 0.16, 0.22, 0.06, woodDark);
    addBox(group, 'dock-cradle-right', 0.045, 0.16, 0.18, width * 0.26 + 0.16, 0.22, 0.06, woodDark);
    addBox(group, 'dock-boat-hull', 0.28, 0.1, 0.4, width * 0.26, 0.25, 0.06, new THREE.MeshLambertMaterial({ color: 0x2f6f8f }));
    addBox(group, 'dock-yard-lamp', 0.035, 0.4, 0.035, -width * 0.38, 0.2, waterFront - 0.22, metal);
    addBox(group, 'dock-yard-lamp-top', 0.08, 0.06, 0.08, -width * 0.38, 0.43, waterFront - 0.22, new THREE.MeshBasicMaterial({ color: 0xfff3c4 }));
  }

  // Waterline post for every dock so the mesh reads as a berth from above.
  if (kind !== 'river_dock') {
    addCylinder(group, 'dock-fender', 0.04, 0.04, 0.16, 6, -width * 0.42, 0.1, waterFront - 0.02, concreteDark);
    addCylinder(group, 'dock-fender', 0.04, 0.04, 0.16, 6, width * 0.42, 0.1, waterFront - 0.02, concreteDark);
  }

  group.userData = {
    dockKind: kind,
    dockLabel: def ? def.label : kind,
    footprintSize: footprint,
    bays: options.bays ?? (def ? def.bays : 1),
  };
  return group;
}

export function disposeDockGroup(group: THREE.Object3D): void {
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry?.dispose();
    } else {
      material?.dispose();
    }
  });
}

interface DockEntry {
  readonly group: THREE.Group;
  key: string;
}

// Live dock renderer: syncs from sim dock state only and rebuilds a dock when its record or
// footprint changes.
export class DockRenderer {
  readonly group = new THREE.Group();
  private readonly entries = new Map<number, DockEntry>();
  private lastKey = '';

  constructor(parent?: THREE.Group) {
    this.group.name = 'docks';
    if (parent) parent.add(this.group);
  }

  sync(state: GameState): void {
    const specs = readDockVisuals(state);
    const seen = new Set<number>();
    for (const spec of specs) {
      seen.add(spec.id);
      const key = [
        spec.kind,
        spec.name,
        spec.tiles.map((tile) => `${tile.x},${tile.y}`).join(';'),
        `${spec.entry.x},${spec.entry.y}`,
        spec.bays,
      ].join('|');
      let entry = this.entries.get(spec.id);
      if (!entry || entry.key !== key) {
        if (entry) {
          this.group.remove(entry.group);
          disposeDockGroup(entry.group);
        }
        const group = createDockMesh(spec.kind, {
          width: spec.width,
          depth: spec.depth,
          bays: spec.bays,
        });
        group.position.set(spec.worldX, spec.worldY, spec.worldZ);
        group.rotation.y = spec.yaw;
        group.userData.dockId = spec.id;
        group.userData.dockName = spec.name;
        this.group.add(group);
        entry = { group, key };
        this.entries.set(spec.id, entry);
      }
    }
    for (const [id, entry] of this.entries) {
      if (seen.has(id)) continue;
      this.group.remove(entry.group);
      disposeDockGroup(entry.group);
      this.entries.delete(id);
    }
    this.lastKey = specs.map((spec) => `${spec.id}:${spec.kind}`).join(',');
  }

  getCount(): number {
    return this.entries.size;
  }

  getDockGroup(id: number): THREE.Group | null {
    return this.entries.get(id)?.group ?? null;
  }

  getSnapshotKey(): string {
    return this.lastKey;
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.group.remove(entry.group);
      disposeDockGroup(entry.group);
    }
    this.entries.clear();
    this.lastKey = '';
  }
}

// Convenience one-shot model group for all docks in a game state.
export function createDocksFromState(state: GameState): THREE.Group {
  const renderer = new DockRenderer();
  renderer.sync(state);
  return renderer.group;
}

export function dockMeshWaterOffset(): number {
  return WATER_LEVEL;
}
