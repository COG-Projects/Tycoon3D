import {
  DEFAULT_ROAD_SURFACE,
  ROAD_SURFACE_IDS,
  getNextRoadSurface,
  getRoadSurfaceDef,
  isRoadSurfaceId,
  type RoadSurfaceId,
} from '../../data/roads';
import { getSurfaceMaintenanceCost, getSurfaceMaintenancePerTilePerDay, getSurfaceUpgradeCost } from '../roads/surfaces';

// RD-014 road cost rules. Plain TypeScript, no Three.js.
//
// Surface maintenance and upgrade rates come from the RD-006 road surface tables
// (src/data/roads.ts): dirt, paved and highway have rising upkeep and speed. The billing
// period is 30 game days; maintenance can be charged periodically through maintenance.ts.
//
// Infrastructure maintenance is deliberately generic so FLT-015 modes plug in when their
// cards land. Road assets read the live surface tables. Track, station, depot, bridge,
// tunnel, dock and airport assets pass their own maintenancePerTilePerDay from their mode
// data; an asset with no rate yet costs zero, never deletes itself and stays covered by the
// same report shape.

export const ROAD_COST_RULES = Object.freeze({
  maintenancePeriodDays: 30,
  defaultSurface: DEFAULT_ROAD_SURFACE,
  upgradeTiers: Object.freeze([...ROAD_SURFACE_IDS]),
});

export const INFRASTRUCTURE_KINDS = [
  'road',
  'track',
  'station',
  'depot',
  'bridge',
  'tunnel',
  'dock',
  'airport',
] as const;
export type InfrastructureKind = (typeof INFRASTRUCTURE_KINDS)[number];

export interface InfrastructureAsset {
  readonly kind: InfrastructureKind;
  readonly tiles: number;
  // Road assets use RD-006 surfaces; defaults to dirt.
  readonly surface?: RoadSurfaceId;
  // Future mode assets supply their own daily per-tile upkeep from their data.
  readonly maintenancePerTilePerDay?: number;
}

export interface InfrastructureMaintenanceLine {
  readonly kind: InfrastructureKind;
  readonly tiles: number;
  readonly maintenancePerTilePerDay: number;
  readonly cost: number;
}

export interface InfrastructureMaintenanceReport {
  readonly days: number;
  readonly lines: readonly InfrastructureMaintenanceLine[];
  readonly total: number;
}

export interface RoadSurfaceCounts {
  readonly dirt: number;
  readonly paved: number;
  readonly highway: number;
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

export function isInfrastructureKind(value: unknown): value is InfrastructureKind {
  return typeof value === 'string' && (INFRASTRUCTURE_KINDS as readonly string[]).includes(value);
}

function assertRoadSurface(surface: unknown): RoadSurfaceId {
  if (!isRoadSurfaceId(surface)) {
    throw new Error(`Unknown road surface: ${String(surface)}.`);
  }
  return surface;
}

/** Daily maintenance for one tile of a road surface. */
export function getRoadMaintenancePerTilePerDay(surface: RoadSurfaceId = DEFAULT_ROAD_SURFACE): number {
  return getSurfaceMaintenancePerTilePerDay(assertRoadSurface(surface));
}

/** Maintenance cost for one road surface over a number of tiles and days, rounded to cents. */
export function getRoadMaintenanceCost(
  surface: RoadSurfaceId,
  tiles = 1,
  days = 1,
): number {
  return getSurfaceMaintenanceCost(assertRoadSurface(surface), tiles, days);
}

/** Maintenance cost for a whole road network's surface counts over a number of days. */
export function calculateRoadMaintenanceCost(
  counts: Partial<Record<RoadSurfaceId, number>>,
  days = 1,
): number {
  if (typeof counts !== 'object' || counts === null || Array.isArray(counts)) {
    throw new Error('Road surface counts must be an object.');
  }
  let total = 0;
  for (const surface of ROAD_SURFACE_IDS) {
    const tiles = normalizeCount(counts[surface]);
    if (tiles === 0) continue;
    total += getSurfaceMaintenanceCost(surface, tiles, days);
  }
  return roundCents(total);
}

/** Cost to upgrade a number of tiles to a higher road surface tier. */
export function getRoadUpgradeCost(
  from: RoadSurfaceId,
  to: RoadSurfaceId,
  tiles = 1,
): number {
  return getSurfaceUpgradeCost(assertRoadSurface(from), assertRoadSurface(to), tiles);
}

export function getRoadUpgradeCostPerTile(
  from: RoadSurfaceId,
  to: RoadSurfaceId,
): number {
  return getSurfaceUpgradeCost(assertRoadSurface(from), assertRoadSurface(to), 1);
}

/** Next higher surface for a road, or null when it is already a highway. */
export function getNextRoadUpgrade(surface: RoadSurfaceId): RoadSurfaceId | null {
  return getNextRoadSurface(assertRoadSurface(surface));
}

/** The name of a road surface, validated. */
export function getRoadSurfaceName(surface: RoadSurfaceId): string {
  return getRoadSurfaceDef(assertRoadSurface(surface)).name;
}

/** Daily upkeep for one infrastructure asset: roads use surfaces, future modes use their rate. */
export function getInfrastructureMaintenanceRate(asset: InfrastructureAsset): number {
  if (typeof asset !== 'object' || asset === null || Array.isArray(asset)) {
    throw new Error('Infrastructure asset must be an object.');
  }
  if (!isInfrastructureKind(asset.kind)) {
    throw new Error(`Unknown infrastructure kind: ${String(asset.kind)}.`);
  }
  if (asset.kind === 'road') {
    const surface = asset.surface ?? DEFAULT_ROAD_SURFACE;
    return getSurfaceMaintenancePerTilePerDay(assertRoadSurface(surface));
  }
  if (asset.maintenancePerTilePerDay !== undefined) {
    if (
      typeof asset.maintenancePerTilePerDay !== 'number' ||
      !Number.isFinite(asset.maintenancePerTilePerDay) ||
      asset.maintenancePerTilePerDay < 0
    ) {
      throw new Error('maintenancePerTilePerDay must be a non-negative finite number.');
    }
    return asset.maintenancePerTilePerDay;
  }
  // Future mode assets without a live rate yet cost zero and are still reported.
  return 0;
}

/** Maintenance report covering all infrastructure assets (roads plus future mode kinds). */
export function calculateInfrastructureMaintenance(
  assets: readonly InfrastructureAsset[],
  days = 1,
): InfrastructureMaintenanceReport {
  if (!Array.isArray(assets)) {
    throw new Error('Infrastructure assets must be a list.');
  }
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) {
    throw new Error('Maintenance days must be a non-negative finite number.');
  }
  const dayCount = Math.floor(days);
  const lines: InfrastructureMaintenanceLine[] = [];
  let total = 0;
  for (const asset of assets) {
    const tiles = normalizeCount(asset.tiles);
    const rate = getInfrastructureMaintenanceRate(asset);
    const cost = roundCents(rate * tiles * dayCount);
    lines.push(
      Object.freeze({
        kind: asset.kind,
        tiles,
        maintenancePerTilePerDay: rate,
        cost,
      }),
    );
    total += cost;
  }
  return Object.freeze({
    days: dayCount,
    lines: Object.freeze(lines),
    total: roundCents(total),
  });
}

export function createRoadSurfaceCounts(): RoadSurfaceCounts {
  return Object.freeze({ dirt: 0, paved: 0, highway: 0 });
}
