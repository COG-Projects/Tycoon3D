import { COSTS } from './costs';

// Road surface definitions (RD-006). Dirt, paved and highway surfaces trade build and
// maintenance cost for higher speed limits. Dirt keeps the existing road price so old
// roads and costs stay compatible.
//
// upgradeCostPerTile is the cost per tile to upgrade from the previous tier into this one:
// dirt -> paved 250, paved -> highway 450 (dirt -> highway 700).
//
// maintenancePerTilePerDay is the one daily road upkeep rate table (ECO-024): dirt $0.05,
// paved $0.12 and highway $0.25 per tile per game day. These rates keep an 18-tile dirt
// lane inside the 5-15 minute payback window (docs/design/analysis-openttd-economy-
// reference.md section 5.6). The road maintenance helper reads this table for both the
// daily upkeep charge and the 30-day periodic maintenance charge. Build costs (200 / 450 /
// 900), upgrade costs (0 / 250 / 450) and speed limits (1.8 / 2.8 / 3.6) are unchanged.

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
  // Daily road upkeep for one tile of this surface: the one road upkeep rate table.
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
    maintenancePerTilePerDay: 0.05,
  }),
  Object.freeze({
    id: 'paved',
    name: 'Paved Road',
    buildCostPerTile: 450,
    upgradeCostPerTile: 250,
    speedLimitTilesPerSec: 2.8,
    maintenancePerTilePerDay: 0.12,
  }),
  Object.freeze({
    id: 'highway',
    name: 'Highway',
    buildCostPerTile: 900,
    upgradeCostPerTile: 450,
    speedLimitTilesPerSec: 3.6,
    maintenancePerTilePerDay: 0.25,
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
