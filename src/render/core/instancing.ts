import * as THREE from 'three';
import {
  DEFAULT_LOD_THRESHOLDS,
  LodSelector,
  type LodKind,
  type LodLevel,
  type LodThresholds,
} from './lod';

// VIS-011 instanced drawing for fleet vehicles and buildings. Geometry parts for each kind
// and LOD level are shared across every instance of that kind and level, so 300 trucks take a
// handful of draw calls instead of one or more meshes per truck. Per-instance matrices carry
// position, heading and scale; per-instance colors carry the company livery. Plain Three.js,
// the renderer reads plain instance data only.

export type InstancePartRole = 'primary' | 'secondary' | 'dark' | 'glass' | 'light';

export interface InstancePartSpec {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly role: InstancePartRole;
}

export interface InstanceColors {
  readonly primary: number;
  readonly secondary: number;
  readonly dark: number;
  readonly glass: number;
  readonly light: number;
}

export const DEFAULT_INSTANCE_COLORS: InstanceColors = Object.freeze({
  primary: 0xd6493a,
  secondary: 0xf1ede2,
  dark: 0x2a2d31,
  glass: 0x9fd4e8,
  light: 0xfff3c4,
});

export interface FleetInstance {
  readonly id: number | string;
  readonly kind: LodKind;
  readonly typeId?: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw?: number;
  readonly scale?: number;
  readonly visible?: boolean;
  readonly colors?: Partial<InstanceColors>;
  // Optional precomputed camera distance. When missing the renderer uses its camera position.
  readonly distance?: number;
}

function part(
  name: string,
  width: number,
  height: number,
  depth: number,
  x: number,
  y: number,
  z: number,
  role: InstancePartRole,
): InstancePartSpec {
  return Object.freeze({ name, width, height, depth, x, y, z, role });
}

const TRUCK_HIGH: readonly InstancePartSpec[] = Object.freeze([
  part('chassis', 0.42, 0.09, 0.8, 0, 0.17, 0, 'dark'),
  part('cab', 0.44, 0.34, 0.28, 0, 0.45, 0.26, 'primary'),
  part('cargo', 0.48, 0.4, 0.46, 0, 0.42, -0.15, 'secondary'),
  part('wheel-front-left', 0.12, 0.19, 0.19, -0.24, 0.1, 0.25, 'dark'),
  part('wheel-front-right', 0.12, 0.19, 0.19, 0.24, 0.1, 0.25, 'dark'),
  part('wheel-rear-left', 0.12, 0.19, 0.19, -0.24, 0.1, -0.22, 'dark'),
  part('wheel-rear-right', 0.12, 0.19, 0.19, 0.24, 0.1, -0.22, 'dark'),
]);

const TRUCK_MEDIUM: readonly InstancePartSpec[] = Object.freeze([
  part('chassis', 0.42, 0.1, 0.8, 0, 0.17, 0, 'dark'),
  part('cab', 0.44, 0.34, 0.28, 0, 0.45, 0.26, 'primary'),
  part('cargo', 0.48, 0.4, 0.46, 0, 0.42, -0.15, 'secondary'),
]);

const TRUCK_LOW: readonly InstancePartSpec[] = Object.freeze([
  part('cab', 0.46, 0.38, 0.32, 0, 0.4, 0.24, 'primary'),
  part('cargo', 0.48, 0.36, 0.44, 0, 0.4, -0.14, 'secondary'),
]);

const TRAIN_HIGH: readonly InstancePartSpec[] = Object.freeze([
  part('chassis', 0.4, 0.1, 1.0, 0, 0.15, 0, 'dark'),
  part('cab', 0.42, 0.34, 0.3, 0, 0.37, 0.28, 'primary'),
  part('cargo', 0.44, 0.34, 0.48, 0, 0.37, -0.18, 'secondary'),
  part('wheel-front', 0.46, 0.16, 0.16, 0, 0.09, 0.25, 'dark'),
  part('wheel-rear', 0.46, 0.16, 0.16, 0, 0.09, -0.25, 'dark'),
]);

const TRAIN_MEDIUM: readonly InstancePartSpec[] = Object.freeze([
  part('chassis', 0.4, 0.1, 1.0, 0, 0.15, 0, 'dark'),
  part('cab', 0.42, 0.34, 0.3, 0, 0.37, 0.28, 'primary'),
  part('cargo', 0.44, 0.34, 0.48, 0, 0.37, -0.18, 'secondary'),
]);

const TRAIN_LOW: readonly InstancePartSpec[] = Object.freeze([
  part('cab', 0.42, 0.38, 0.36, 0, 0.35, 0.22, 'primary'),
  part('cargo', 0.44, 0.36, 0.5, 0, 0.35, -0.18, 'secondary'),
]);

const SHIP_HIGH: readonly InstancePartSpec[] = Object.freeze([
  part('hull', 0.44, 0.2, 0.95, 0, 0.12, 0, 'primary'),
  part('deck', 0.36, 0.04, 0.7, 0, 0.24, 0, 'secondary'),
  part('cabin', 0.24, 0.22, 0.24, 0, 0.34, -0.18, 'primary'),
  part('funnel', 0.08, 0.18, 0.08, 0, 0.5, -0.22, 'secondary'),
]);

const SHIP_MEDIUM: readonly InstancePartSpec[] = Object.freeze([
  part('hull', 0.44, 0.22, 0.95, 0, 0.12, 0, 'primary'),
  part('cabin', 0.26, 0.24, 0.26, 0, 0.32, -0.18, 'secondary'),
]);

const SHIP_LOW: readonly InstancePartSpec[] = Object.freeze([
  part('hull', 0.44, 0.24, 0.95, 0, 0.12, 0, 'primary'),
]);

const AIRCRAFT_HIGH: readonly InstancePartSpec[] = Object.freeze([
  part('fuselage', 0.26, 0.22, 0.9, 0, 0.3, 0, 'primary'),
  part('wings', 1.0, 0.05, 0.26, 0, 0.3, 0.02, 'secondary'),
  part('tail', 0.36, 0.04, 0.16, 0, 0.42, -0.38, 'secondary'),
  part('cabin', 0.18, 0.1, 0.22, 0, 0.42, 0.25, 'glass'),
]);

const AIRCRAFT_MEDIUM: readonly InstancePartSpec[] = Object.freeze([
  part('fuselage', 0.26, 0.22, 0.9, 0, 0.3, 0, 'primary'),
  part('wings', 1.0, 0.05, 0.26, 0, 0.3, 0.02, 'secondary'),
]);

const AIRCRAFT_LOW: readonly InstancePartSpec[] = Object.freeze([
  part('fuselage', 0.28, 0.24, 0.9, 0, 0.3, 0, 'primary'),
]);

const BUILDING_HIGH: readonly InstancePartSpec[] = Object.freeze([
  part('walls', 0.84, 0.46, 0.74, 0, 0.23, 0, 'primary'),
  part('roof', 0.94, 0.12, 0.84, 0, 0.52, 0, 'secondary'),
  part('door', 0.3, 0.26, 0.04, 0, 0.13, 0.39, 'dark'),
  part('sign', 0.3, 0.08, 0.04, 0, 0.36, 0.39, 'light'),
]);

const BUILDING_MEDIUM: readonly InstancePartSpec[] = Object.freeze([
  part('walls', 0.84, 0.46, 0.74, 0, 0.23, 0, 'primary'),
  part('roof', 0.94, 0.12, 0.84, 0, 0.52, 0, 'secondary'),
]);

const BUILDING_LOW: readonly InstancePartSpec[] = Object.freeze([
  part('body', 0.88, 0.56, 0.78, 0, 0.28, 0, 'primary'),
]);

const PART_TABLE: Readonly<Record<LodKind, Readonly<Record<LodLevel, readonly InstancePartSpec[]>>>> =
  Object.freeze({
    truck: Object.freeze({ 0: TRUCK_HIGH, 1: TRUCK_MEDIUM, 2: TRUCK_LOW }),
    train: Object.freeze({ 0: TRAIN_HIGH, 1: TRAIN_MEDIUM, 2: TRAIN_LOW }),
    ship: Object.freeze({ 0: SHIP_HIGH, 1: SHIP_MEDIUM, 2: SHIP_LOW }),
    aircraft: Object.freeze({ 0: AIRCRAFT_HIGH, 1: AIRCRAFT_MEDIUM, 2: AIRCRAFT_LOW }),
    building: Object.freeze({ 0: BUILDING_HIGH, 1: BUILDING_MEDIUM, 2: BUILDING_LOW }),
  });

// Part specs for one fleet kind at one LOD level. High always has more parts than low.
export function getInstanceParts(
  kind: LodKind,
  level: LodLevel,
): readonly InstancePartSpec[] {
  const table = PART_TABLE[kind] ?? PART_TABLE.truck;
  return table[level] ?? table[2];
}

export function getInstancePartCount(kind: LodKind, level: LodLevel): number {
  return getInstanceParts(kind, level).length;
}

const MAX_INSTANCE_PARTS = Math.max(
  ...(['truck', 'train', 'ship', 'aircraft', 'building'] as const).flatMap((kind) =>
    ([0, 1, 2] as const).map((level) => getInstancePartCount(kind, level)),
  ),
);

export { MAX_INSTANCE_PARTS };

function resolveColor(role: InstancePartRole, colors: InstanceColors): number {
  switch (role) {
    case 'primary':
      return colors.primary;
    case 'secondary':
      return colors.secondary;
    case 'dark':
      return colors.dark;
    case 'glass':
      return colors.glass;
    case 'light':
      return colors.light;
  }
}

function mergeColors(colors?: Partial<InstanceColors>): InstanceColors {
  if (!colors) return DEFAULT_INSTANCE_COLORS;
  return {
    primary: Number.isFinite(colors.primary) ? (colors.primary as number) : DEFAULT_INSTANCE_COLORS.primary,
    secondary: Number.isFinite(colors.secondary)
      ? (colors.secondary as number)
      : DEFAULT_INSTANCE_COLORS.secondary,
    dark: Number.isFinite(colors.dark) ? (colors.dark as number) : DEFAULT_INSTANCE_COLORS.dark,
    glass: Number.isFinite(colors.glass) ? (colors.glass as number) : DEFAULT_INSTANCE_COLORS.glass,
    light: Number.isFinite(colors.light) ? (colors.light as number) : DEFAULT_INSTANCE_COLORS.light,
  };
}

interface Batch {
  readonly mesh: THREE.InstancedMesh;
  readonly key: string;
  readonly kind: LodKind;
  readonly level: LodLevel;
  readonly part: InstancePartSpec;
  capacity: number;
}

interface QueuedInstance {
  readonly instance: FleetInstance;
  readonly level: LodLevel;
  readonly colors: InstanceColors;
}

export interface InstancedFleetRendererOptions {
  readonly thresholds?: Partial<Record<LodKind, LodThresholds>>;
  readonly hysteresis?: number;
  readonly cameraX?: number;
  readonly cameraZ?: number;
}

export interface InstancedFleetStats {
  readonly visible: number;
  readonly drawCalls: number;
  readonly naiveDrawCalls: number;
  readonly high: number;
  readonly medium: number;
  readonly low: number;
  readonly batches: number;
}

// Instanced renderer for trucks, trains, ships, aircraft and buildings. Each part of each
// kind/LOD level is one shared InstancedMesh; instance matrices and colors update in place.
export class InstancedFleetRenderer {
  readonly group = new THREE.Group();
  private readonly selector: LodSelector;
  private readonly batches = new Map<string, Batch>();
  private readonly levels = new Map<string | number, LodLevel>();
  private cameraX = 0;
  private cameraZ = 0;
  private hasCamera = false;
  private lastStats: InstancedFleetStats = {
    visible: 0,
    drawCalls: 0,
    naiveDrawCalls: 0,
    high: 0,
    medium: 0,
    low: 0,
    batches: 0,
  };

  constructor(parent?: THREE.Group, options: InstancedFleetRendererOptions = {}) {
    this.group.name = 'instanced-fleet';
    if (parent) parent.add(this.group);
    this.selector = new LodSelector({
      ...(options.thresholds ? { thresholds: options.thresholds } : {}),
      ...(options.hysteresis !== undefined ? { hysteresis: options.hysteresis } : {}),
    });
    if (Number.isFinite(options.cameraX) && Number.isFinite(options.cameraZ)) {
      this.cameraX = options.cameraX as number;
      this.cameraZ = options.cameraZ as number;
      this.hasCamera = true;
    }
  }

  setCamera(x: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    this.cameraX = x;
    this.cameraZ = z;
    this.hasCamera = true;
  }

  clearCamera(): void {
    this.hasCamera = false;
  }

  get drawCalls(): number {
    return this.batches.size;
  }

  get instanceCount(): number {
    return this.lastStats.visible;
  }

  get stats(): InstancedFleetStats {
    return this.lastStats;
  }

  getLodFor(id: number | string): LodLevel | null {
    return this.levels.get(id) ?? null;
  }

  getBatchInfo(): Array<{ key: string; kind: LodKind; level: LodLevel; part: string; count: number }> {
    const out: Array<{ key: string; kind: LodKind; level: LodLevel; part: string; count: number }> = [];
    for (const batch of this.batches.values()) {
      out.push({
        key: batch.key,
        kind: batch.kind,
        level: batch.level,
        part: batch.part.name,
        count: batch.mesh.count,
      });
    }
    return out;
  }

  private distanceFor(instance: FleetInstance): number {
    if (typeof instance.distance === 'number' && Number.isFinite(instance.distance)) {
      return Math.max(0, instance.distance);
    }
    if (this.hasCamera) {
      const dx = instance.x - this.cameraX;
      const dz = instance.z - this.cameraZ;
      return Math.sqrt(dx * dx + dz * dz);
    }
    return 0;
  }

  sync(instances: readonly FleetInstance[]): InstancedFleetStats {
    const buckets = new Map<
      string,
      {
        kind: LodKind;
        level: LodLevel;
        part: InstancePartSpec;
        items: QueuedInstance[];
      }
    >();
    let visible = 0;
    let naive = 0;
    let high = 0;
    let medium = 0;
    let low = 0;
    const seenIds = new Set<string | number>();

    for (const instance of instances ?? []) {
      if (!instance || instance.visible === false) continue;
      if (typeof instance.x !== 'number' || !Number.isFinite(instance.x)) continue;
      if (typeof instance.y !== 'number' || !Number.isFinite(instance.y)) continue;
      if (typeof instance.z !== 'number' || !Number.isFinite(instance.z)) continue;
      const kind: LodKind = PART_TABLE[instance.kind] ? instance.kind : 'truck';
      const distance = this.distanceFor(instance);
      const level = this.selector.update(instance.id, kind, distance);
      this.levels.set(instance.id, level);
      seenIds.add(instance.id);
      visible += 1;
      if (level === 0) high += 1;
      else if (level === 1) medium += 1;
      else low += 1;
      const parts = getInstanceParts(kind, level);
      naive += parts.length;
      const colors = mergeColors(instance.colors);
      const queued: QueuedInstance = { instance, level, colors };
      for (const spec of parts) {
        const key = `${kind}|${level}|${spec.name}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { kind, level, part: spec, items: [] };
          buckets.set(key, bucket);
        }
        bucket.items.push(queued);
      }
    }

    // Forget LOD history for instances that left the scene.
    for (const key of [...this.levels.keys()]) {
      if (!seenIds.has(key)) {
        this.levels.delete(key);
        this.selector.forget(key);
      }
    }

    const matrix = new THREE.Matrix4();
    const local = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();

    for (const [key, bucket] of buckets) {
      let batch = this.batches.get(key);
      const count = bucket.items.length;
      if (!batch || batch.capacity !== count) {
        if (batch) this.disposeBatch(key, batch);
        const geometry = new THREE.BoxGeometry(
          bucket.part.width,
          bucket.part.height,
          bucket.part.depth,
        );
        const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
        const mesh = new THREE.InstancedMesh(geometry, material, count);
        mesh.name = `instanced:${key}`;
        mesh.frustumCulled = false;
        mesh.userData = { kind: bucket.kind, level: bucket.level, part: bucket.part.name };
        this.group.add(mesh);
        batch = {
          mesh,
          key,
          kind: bucket.kind,
          level: bucket.level,
          part: bucket.part,
          capacity: count,
        };
        this.batches.set(key, batch);
      }
      bucket.items.forEach((item, index) => {
        const instance = item.instance;
        const yaw = typeof instance.yaw === 'number' && Number.isFinite(instance.yaw) ? instance.yaw : 0;
        const s =
          typeof instance.scale === 'number' && Number.isFinite(instance.scale) && instance.scale > 0
            ? instance.scale
            : 1;
        position.set(instance.x, instance.y, instance.z);
        quaternion.setFromAxisAngle(up, yaw);
        scale.set(s, s, s);
        matrix.compose(position, quaternion, scale);
        local.makeTranslation(bucket.part.x, bucket.part.y, bucket.part.z);
        matrix.multiply(local);
        batch!.mesh.setMatrixAt(index, matrix);
        color.setHex(resolveColor(bucket.part.role, item.colors));
        batch!.mesh.setColorAt(index, color);
      });
      batch.mesh.count = count;
      batch.mesh.instanceMatrix.needsUpdate = true;
      if (batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
    }

    for (const [key, batch] of [...this.batches]) {
      if (buckets.has(key)) continue;
      this.disposeBatch(key, batch);
    }

    this.lastStats = {
      visible,
      drawCalls: this.batches.size,
      naiveDrawCalls: naive,
      high,
      medium,
      low,
      batches: this.batches.size,
    };
    return this.lastStats;
  }

  private disposeBatch(key: string, batch: Batch): void {
    this.group.remove(batch.mesh);
    batch.mesh.geometry?.dispose();
    const material = batch.mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry?.dispose();
    } else {
      material?.dispose();
    }
    if (this.batches.get(key) === batch) this.batches.delete(key);
  }

  reset(): void {
    for (const [key, batch] of [...this.batches]) this.disposeBatch(key, batch);
    this.batches.clear();
    this.levels.clear();
    this.selector.clear();
    this.lastStats = {
      visible: 0,
      drawCalls: 0,
      naiveDrawCalls: 0,
      high: 0,
      medium: 0,
      low: 0,
      batches: 0,
    };
  }
}

// Instance data helper for buildings, so building callers share the same instanced renderer.
export function makesBuildingInstance(
  id: number | string,
  x: number,
  y: number,
  z: number,
  colors?: Partial<InstanceColors>,
  yaw = 0,
  scale = 1,
): FleetInstance {
  return {
    id,
    kind: 'building',
    x,
    y,
    z,
    yaw,
    scale,
    colors,
  };
}

// Default thresholds re-exported for callers that tune the instanced renderer.
export { DEFAULT_LOD_THRESHOLDS };
