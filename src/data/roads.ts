import { COSTS } from './costs';

// Road surface definitions (RD-006). Dirt, paved and highway surfaces trade build and
// maintenance cost for higher speed limits. Dirt keeps the existing road price so old
// roads and costs stay compatible.
//
// upgradeCostPerTile is the cost per tile to upgrade from the previous tier into this one:
// dirt -> paved 250, paved -> highway 450 (dirt -> highway 700).

export const ROAD_SURFACE_IDS = ['dirt', 'paved', 'highway'] as const;
export type RoadSurfaceId = (typeof ROAD_SURFACE_IDS)[number];

export interface RoadSurfaceDef {
  readonly id: RoadSurfaceId;
  readonly name: string;
  // Cost per tile to build a new road of this surface.
  readonly buildCostPerTile: number;
  // Cost per tile to upgrade from the previous surface tier to this surface.
  readonly upgradeCostPerTile: number;
  // Maximum vehicle speed in tiles per second on this surface.
  readonly speedLimitTilesPerSec: number;
  // Daily upkeep for one tile of this surface.
  readonly maintenancePerTilePerDay: number;
}

export const DEFAULT_ROAD_SURFACE: RoadSurfaceId = 'dirt';

export const ROAD_SURFACE_DEFS: readonly RoadSurfaceDef[] = Object.freeze([
  Object.freeze({
    id: 'dirt',
    name: 'Dirt Road',
    buildCostPerTile: COSTS.roadPerTile,
    upgradeCostPerTile: 0,
    speedLimitTilesPerSec: 1.8,
    maintenancePerTilePerDay: 0.4,
  }),
  Object.freeze({
    id: 'paved',
    name: 'Paved Road',
    buildCostPerTile: 450,
    upgradeCostPerTile: 250,
    speedLimitTilesPerSec: 2.8,
    maintenancePerTilePerDay: 1,
  }),
  Object.freeze({
    id: 'highway',
    name: 'Highway',
    buildCostPerTile: 900,
    upgradeCostPerTile: 450,
    speedLimitTilesPerSec: 3.6,
    maintenancePerTilePerDay: 2.2,
  }),
]);

export const ROAD_SURFACE_BY_ID: Readonly<Record<RoadSurfaceId, RoadSurfaceDef>> =
  Object.freeze(
    ROAD_SURFACE_DEFS.reduce(
      (table, def) => {
        table[def.id] = def;
        return table;
      },
      {} as Record<RoadSurfaceId, RoadSurfaceDef>,
    ),
  );

export function isRoadSurfaceId(value: unknown): value is RoadSurfaceId {
  return (
    value === 'dirt' || value === 'paved' || value === 'highway'
  );
}

export function getRoadSurfaceDef(id: RoadSurfaceId): RoadSurfaceDef {
  if (!isRoadSurfaceId(id)) {
    throw new Error(`Unknown road surface: ${String(id)}.`);
  }
  return ROAD_SURFACE_BY_ID[id];
}

// Tier index 0 = dirt, 1 = paved, 2 = highway.
export function getRoadSurfaceTier(id: RoadSurfaceId): number {
  getRoadSurfaceDef(id);
  return ROAD_SURFACE_IDS.indexOf(id);
}

export function getNextRoadSurface(id: RoadSurfaceId): RoadSurfaceId | null {
  const tier = getRoadSurfaceTier(id);
  return tier + 1 < ROAD_SURFACE_IDS.length ? ROAD_SURFACE_IDS[tier + 1] : null;
}
