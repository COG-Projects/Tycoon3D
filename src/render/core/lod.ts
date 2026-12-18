// VIS-011 level-of-detail policy for fleet vehicles and buildings. Plain TypeScript, no
// Three.js. Thresholds are camera distances in world units (tiles).
//
// LOD levels: 0 high (near), 1 medium, 2 low (far). Each transition has a hysteresis band so
// an object near a threshold does not flip back and forth (no visible popping at normal zoom).
// The model specs cover trucks, trains, ships, aircraft and buildings (FLT-015 amendment).

export type LodKind = 'truck' | 'train' | 'ship' | 'aircraft' | 'building';
export type LodLevel = 0 | 1 | 2;
export type LodName = 'high' | 'medium' | 'low';
export type LodNameByLevel = Readonly<Record<LodLevel, LodName>>;

export const LOD_KINDS: readonly LodKind[] = Object.freeze([
  'truck',
  'train',
  'ship',
  'aircraft',
  'building',
]);

export const LOD_LEVELS: readonly LodLevel[] = Object.freeze([0, 1, 2]);
export const LOD_NAMES: LodNameByLevel = Object.freeze({ 0: 'high', 1: 'medium', 2: 'low' });

export interface LodThresholds {
  // Distance up to which the high detail model is used.
  readonly high: number;
  // Distance up to which the medium detail model is used. Beyond it is low detail.
  readonly medium: number;
  // Extra distance kept on each side of a threshold before the level changes.
  readonly hysteresis: number;
}

// Truck models are small, so they keep full detail longer. Buildings are large and readable
// at medium detail; trains, ships and aircraft have buffers between their detail steps.
export const DEFAULT_LOD_THRESHOLDS: Readonly<Record<LodKind, LodThresholds>> = Object.freeze({
  truck: Object.freeze({ high: 34, medium: 86, hysteresis: 3 }),
  train: Object.freeze({ high: 38, medium: 92, hysteresis: 4 }),
  ship: Object.freeze({ high: 44, medium: 104, hysteresis: 4 }),
  aircraft: Object.freeze({ high: 48, medium: 112, hysteresis: 4 }),
  building: Object.freeze({ high: 36, medium: 90, hysteresis: 4 }),
});

export function isLodKind(value: unknown): value is LodKind {
  return typeof value === 'string' && (LOD_KINDS as readonly string[]).includes(value);
}

export function isLodLevel(value: unknown): value is LodLevel {
  return value === 0 || value === 1 || value === 2;
}

export function lodName(level: LodLevel): LodName {
  return LOD_NAMES[level];
}

// Raw LOD for a distance without hysteresis. Invalid distances use the low detail level.
export function selectLodForDistance(
  kind: LodKind,
  distance: number,
  thresholds: Partial<Record<LodKind, LodThresholds>> = {},
): LodLevel {
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) return 2;
  const band = thresholds[kind] ?? DEFAULT_LOD_THRESHOLDS[kind] ?? DEFAULT_LOD_THRESHOLDS.truck;
  const high = Math.max(0, Number.isFinite(band.high) ? band.high : 0);
  const medium = Math.max(high, Number.isFinite(band.medium) ? band.medium : high);
  if (distance <= high) return 0;
  if (distance <= medium) return 1;
  return 2;
}

export interface LodDetailInfo {
  readonly level: LodLevel;
  readonly name: LodName;
  // Relative detail scale for geometry parts and animation updates.
  readonly detail: number;
  // Whether shadows, cargo fill, wheels and other small parts are built at this level.
  readonly fullParts: boolean;
}

export const LOD_DETAIL: Readonly<Record<LodLevel, LodDetailInfo>> = Object.freeze({
  0: Object.freeze({ level: 0, name: 'high', detail: 1, fullParts: true }),
  1: Object.freeze({ level: 1, name: 'medium', detail: 0.6, fullParts: false }),
  2: Object.freeze({ level: 2, name: 'low', detail: 0.3, fullParts: false }),
});

export function lodDetail(level: LodLevel): LodDetailInfo {
  return LOD_DETAIL[level] ?? LOD_DETAIL[2];
}

export interface LodSelectorOptions {
  readonly thresholds?: Partial<Record<LodKind, LodThresholds>>;
  readonly hysteresis?: number;
}

// Hysteresis uses the threshold band of the target transition. When hysteresis is set on the
// selector it overrides each kind's own value.
function thresholdsFor(
  kind: LodKind,
  options: LodSelectorOptions,
  level: LodLevel,
): Required<LodThresholds> {
  const source =
    options.thresholds?.[kind] ?? DEFAULT_LOD_THRESHOLDS[kind] ?? DEFAULT_LOD_THRESHOLDS.truck;
  const hysteresis =
    typeof options.hysteresis === 'number' && Number.isFinite(options.hysteresis)
      ? Math.max(0, options.hysteresis)
      : Math.max(0, Number.isFinite(source.hysteresis) ? source.hysteresis : 0);
  const high = Math.max(0, Number.isFinite(source.high) ? source.high : 0);
  const medium = Math.max(high, Number.isFinite(source.medium) ? source.medium : high);
  const band = level === 0 || level === 1 ? { high, medium, hysteresis } : { high, medium, hysteresis };
  return band;
}

// Per-entity LOD selector with hysteresis. Feed the current distance for an entity ID and get
// the kept level. The same ID keeps its level inside the hysteresis band.
export class LodSelector {
  private readonly options: LodSelectorOptions;
  private readonly levels = new Map<string | number, LodLevel>();
  private readonly kinds = new Map<string | number, LodKind>();

  constructor(options: LodSelectorOptions = {}) {
    this.options = options;
  }

  private key(id: string | number): string {
    return typeof id === 'number' ? `n:${id}` : `s:${id}`;
  }

  getLevel(id: string | number): LodLevel | null {
    return this.levels.get(this.key(id)) ?? null;
  }

  getKind(id: string | number): LodKind | null {
    return this.kinds.get(this.key(id)) ?? null;
  }

  // Compute and store the kept level for one entity.
  update(id: string | number, kind: LodKind, distance: number): LodLevel {
    const key = this.key(id);
    const raw = selectLodForDistance(kind, distance, this.options.thresholds);
    const previous = this.levels.get(key);
    const previousKind = this.kinds.get(key);
    if (previous === undefined || previousKind !== kind) {
      this.levels.set(key, raw);
      this.kinds.set(key, kind);
      return raw;
    }
    if (raw === previous) return previous;
    const hyst = thresholdsFor(kind, this.options, previous).hysteresis;
    const d = typeof distance === 'number' && Number.isFinite(distance) ? distance : Number.POSITIVE_INFINITY;
    const bands = thresholdsFor(kind, this.options, previous);
    let next = raw;
    if (previous === 0 && raw === 1 && d <= bands.high + hyst) next = 0;
    else if (previous === 1 && raw === 2 && d <= bands.medium + hyst) next = 1;
    else if (previous === 2 && raw === 1 && d >= bands.medium - hyst) next = 2;
    else if (previous === 1 && raw === 0 && d >= bands.high - hyst) next = 1;
    this.levels.set(key, next);
    this.kinds.set(key, kind);
    return next;
  }

  forget(id: string | number): void {
    const key = this.key(id);
    this.levels.delete(key);
    this.kinds.delete(key);
  }

  clear(): void {
    this.levels.clear();
    this.kinds.clear();
  }

  get size(): number {
    return this.levels.size;
  }
}

// Count how many entities land in each LOD without hysteresis (for budgeting and tests).
export function summarizeLodLevels(
  kinds: readonly LodKind[],
  distances: readonly number[],
  thresholds?: Partial<Record<LodKind, LodThresholds>>,
): Record<LodLevel, number> {
  const counts: Record<LodLevel, number> = { 0: 0, 1: 0, 2: 0 };
  for (let i = 0; i < kinds.length; i++) {
    const level = selectLodForDistance(kinds[i]!, distances[i] ?? Number.POSITIVE_INFINITY, thresholds);
    counts[level] += 1;
  }
  return counts;
}

// Stable model detail order for the renderer and tests.
export const FLEET_LOD_KINDS: readonly LodKind[] = LOD_KINDS;
