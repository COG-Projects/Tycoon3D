import { describe, expect, test } from 'bun:test';
import type { Orientation } from '../../src/data/orientation';
import {
  CATCHMENT_RULES,
  catchmentOverlap,
  catchmentRadius,
  computeCatchment,
  computeStopCoverage,
  coveredTileAt,
  findStopHubs,
  hubForStop,
  hubServesIndustry,
  hubServesTown,
  servedIndustries,
  servedTowns,
  stopAccessTiles,
  stopDistance,
  stopRoadReach,
  stopServesIndustry,
  stopServesTown,
  type CatchmentWorld,
  type CoveredTile,
  type StopCatchment,
  type StopHub,
} from '../../src/sim/cargo/catchment';
import { getFleetFromGameState } from '../../src/sim/fleet/state';
import type { CargoLot, Stop, StopKind } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import type { IndustryState, StationState, TileCoord, TownState } from '../../src/sim/types';

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function tileKey(tile: TileCoord): string {
  return `${tile.x},${tile.y}`;
}

function makeWorld(size: number, roads: readonly TileCoord[] = []): CatchmentWorld {
  const grid = new Array<boolean>(size * size).fill(false);
  for (const tile of roads) grid[tile.y * size + tile.x] = true;
  return { mapSize: size, roads: grid };
}

function horizontalRoad(fromX: number, toX: number, y: number): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let x = fromX; x <= toX; x++) tiles.push({ x, y });
  return tiles;
}

interface StopOverrides {
  id: number;
  tile: TileCoord;
  kind?: StopKind;
  orientation?: Orientation;
  tiles?: TileCoord[];
  bays?: number;
  industryId?: number | null;
}

function makeStop(overrides: StopOverrides): Stop {
  return {
    id: overrides.id,
    kind: overrides.kind ?? 'truck_stop',
    name: `Stop ${overrides.id}`,
    tile: overrides.tile,
    orientation: overrides.orientation ?? 0,
    tiles: overrides.tiles ?? [overrides.tile],
    bays: overrides.bays ?? 1,
    industryId: overrides.industryId ?? null,
  };
}

type IndustryLike = Pick<IndustryState, 'id' | 'tiles'>;
type TownLike = Pick<TownState, 'id' | 'buildings'>;

function makeIndustry(id: number, tiles: readonly TileCoord[]): IndustryLike {
  return { id, tiles: tiles.map((tile) => ({ x: tile.x, y: tile.y })) };
}

function makeTown(id: number, tiles: readonly TileCoord[]): TownLike {
  return {
    id,
    buildings: tiles.map((tile, index) => ({
      tile: { x: tile.x, y: tile.y },
      variant: index,
      floors: 1,
      rotation: 0,
    })),
  };
}

function makeLot(
  id: number,
  cargoId: string,
  amount: number,
  stopId: number | null,
  ownerCompanyId: number | null,
): CargoLot {
  return { id, cargoId, amount, ageTicks: 0, sourceId: 10, stopId, ownerCompanyId };
}

function sortedScanOrder(tiles: readonly CoveredTile[]): CoveredTile[] {
  return [...tiles].sort((a, b) => a.y - b.y || a.x - b.x);
}

function unionOfCatchments(catchments: readonly StopCatchment[]): CoveredTile[] {
  const priority: Record<CoveredTile['via'], number> = { stop: 0, road: 1, radius: 2 };
  const merged = new Map<string, CoveredTile>();
  for (const catchment of catchments) {
    for (const tile of catchment.tiles) {
      const key = tileKey(tile);
      const current = merged.get(key);
      if (
        !current ||
        tile.distance < current.distance ||
        (tile.distance === current.distance && priority[tile.via] < priority[current.via])
      ) {
        merged.set(key, { ...tile });
      }
    }
  }
  return sortedScanOrder([...merged.values()]);
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const index = sim.index(x, y);
  if (sim.state.heights[index] <= 0) return false;
  if (sim.state.roads[index]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

interface StopSpot {
  stationTile: TileCoord;
  entryTile: TileCoord;
  orientation: Orientation;
}

function findStopSpots(sim: Simulation, industry: IndustryState): StopSpot[] {
  const spots: StopSpot[] = [];
  const seen = new Set<string>();
  for (const tile of industry.tiles) {
    for (const [dx, dy] of NEIGHBOURS) {
      const x = tile.x + dx;
      const y = tile.y + dy;
      if (!isFreeLand(sim, x, y)) continue;
      if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
      const key = tileKey({ x, y });
      if (seen.has(key)) continue;
      seen.add(key);
      for (const orientation of [0, 1, 2, 3] as const) {
        const entry = sim.entryTile({ x, y }, orientation);
        if (!isFreeLand(sim, entry.x, entry.y)) continue;
        spots.push({ stationTile: { x, y }, entryTile: entry, orientation });
      }
    }
  }
  return spots;
}

describe('CRG-007 catchment and station coverage', () => {
  test('rules and radius scale with bay count', () => {
    expect(CATCHMENT_RULES).toEqual({
      baseRadius: 4,
      radiusPerExtraBay: 1,
      roadReachMultiplier: 2,
      hubLinkDistance: 4,
    });
    expect(catchmentRadius(1)).toBe(4);
    expect(catchmentRadius(2)).toBe(5);
    expect(catchmentRadius(4)).toBe(7);
    expect(stopRoadReach(1)).toBe(8);
    expect(stopRoadReach(2)).toBe(10);
    expect(stopRoadReach(4)).toBe(14);
    expect(() => catchmentRadius(0)).toThrow();
    expect(() => catchmentRadius(-1)).toThrow();
    expect(() => catchmentRadius(1.5)).toThrow();
    expect(() => catchmentRadius(Number.NaN)).toThrow();
    expect(() => stopRoadReach(0)).toThrow();
  });

  test('local radius covers every stop kind and widens with bays', () => {
    const world = makeWorld(24);
    const stop = makeStop({ id: 1, tile: { x: 5, y: 5 } });
    const catchment = computeCatchment(stop, world);

    expect(catchment.stopId).toBe(1);
    expect(catchment.kind).toBe('truck_stop');
    expect(catchment.bays).toBe(1);
    expect(catchment.radius).toBe(4);
    expect(catchment.roadReach).toBe(8);
    expect(catchment.roadConnected).toBe(false);
    expect(catchment.accessTiles).toEqual([]);
    // Diamond of radius 4: 1 + 2 * 4 * 5 = 41 tiles.
    expect(catchment.tiles.length).toBe(41);
    expect(new Set(catchment.tiles.map(tileKey)).size).toBe(41);
    expect(catchment.tiles).toEqual(sortedScanOrder(catchment.tiles));
    expect(coveredTileAt(catchment, 5, 5)).toEqual({ x: 5, y: 5, distance: 0, via: 'stop' });
    for (const tile of catchment.tiles) {
      const manhattan = Math.abs(tile.x - 5) + Math.abs(tile.y - 5);
      expect(manhattan).toBeLessThanOrEqual(4);
      expect(tile.distance).toBe(manhattan);
      expect(tile.via).toBe(manhattan === 0 ? 'stop' : 'radius');
    }
    for (let distance = 1; distance <= 4; distance++) {
      expect(catchment.tiles.filter((tile) => tile.distance === distance).length).toBe(4 * distance);
    }
    expect(coveredTileAt(catchment, 9, 5)?.distance).toBe(4);
    expect(coveredTileAt(catchment, 10, 5)).toBeNull();
    expect(coveredTileAt(catchment, 9, 6)).toBeNull();

    // Two bays: radius 5, 1 + 2 * 5 * 6 = 61 tiles.
    const wide = computeCatchment(makeStop({ id: 2, tile: { x: 5, y: 5 }, bays: 2 }), world);
    expect(wide.radius).toBe(5);
    expect(wide.roadReach).toBe(10);
    expect(wide.tiles.length).toBe(61);
    expect(coveredTileAt(wide, 10, 5)).toEqual({ x: 10, y: 5, distance: 5, via: 'radius' });
    expect(coveredTileAt(wide, 11, 5)).toBeNull();

    // Every stop kind covers its local radius the same way.
    const kinds: StopKind[] = ['truck_stop', 'rail_station', 'dock', 'airport'];
    for (const kind of kinds) {
      const single = computeCatchment(makeStop({ id: 4, kind, tile: { x: 5, y: 5 } }), world);
      expect(single.kind).toBe(kind);
      expect(single.roadConnected).toBe(false);
      expect(single.tiles).toEqual(catchment.tiles);
    }

    // A multi-tile rail station covers the union of the diamonds of all its tiles.
    const rail = makeStop({
      id: 3,
      kind: 'rail_station',
      tile: { x: 10, y: 10 },
      orientation: 1,
      tiles: [
        { x: 10, y: 10 },
        { x: 10, y: 11 },
        { x: 10, y: 12 },
      ],
    });
    const railCatchment = computeCatchment(rail, world);
    expect(railCatchment.roadConnected).toBe(false);
    expect(railCatchment.accessTiles).toEqual([]);
    for (const tile of rail.tiles) {
      expect(coveredTileAt(railCatchment, tile.x, tile.y)).toEqual({
        x: tile.x,
        y: tile.y,
        distance: 0,
        via: 'stop',
      });
    }
    expect(railCatchment.tiles.length).toBe(59);
    expect(coveredTileAt(railCatchment, 10, 7)?.distance).toBe(3);
    expect(coveredTileAt(railCatchment, 10, 8)?.distance).toBe(2);
    expect(coveredTileAt(railCatchment, 10, 14)?.distance).toBe(2);
    expect(coveredTileAt(railCatchment, 14, 10)?.distance).toBe(4);
    expect(coveredTileAt(railCatchment, 14, 11)?.distance).toBe(4);
    expect(coveredTileAt(railCatchment, 14, 12)?.distance).toBe(4);
    expect(coveredTileAt(railCatchment, 14, 13)).toBeNull();
    expect(coveredTileAt(railCatchment, 14, 9)).toBeNull();
    expect(coveredTileAt(railCatchment, 6, 11)?.distance).toBe(4);

    // Bad world and stop data fails clearly.
    expect(() => computeCatchment(stop, { mapSize: 0, roads: [] })).toThrow();
    expect(() => computeCatchment(stop, { mapSize: 2, roads: [false] })).toThrow();
    expect(() => computeCatchment({ ...stop, bays: 0 }, world)).toThrow();
    expect(() => computeCatchment({ ...stop, tiles: [] }, world)).toThrow();
  });

  test('roads extend coverage from the stop access road', () => {
    const size = 24;
    const roads = horizontalRoad(6, 14, 5);
    const world = makeWorld(size, roads);
    const stop = makeStop({ id: 1, tile: { x: 5, y: 5 }, orientation: 1 });
    const catchment = computeCatchment(stop, world);

    expect(catchment.roadConnected).toBe(true);
    expect(catchment.accessTiles).toEqual([{ x: 6, y: 5 }]);
    expect(stopAccessTiles(stop, world)).toEqual([{ x: 6, y: 5 }]);
    // Entry road tile is step 1; road reach is 8 steps, so the road tile at x=14 is too far.
    for (let x = 6; x <= 13; x++) {
      expect(coveredTileAt(catchment, x, 5)).toEqual({
        x,
        y: 5,
        distance: x - 5,
        via: 'road',
      });
    }
    expect(coveredTileAt(catchment, 14, 5)).toBeNull();
    // Tiles next to the road take the step of that road tile.
    expect(coveredTileAt(catchment, 13, 6)).toEqual({ x: 13, y: 6, distance: 8, via: 'road' });
    expect(coveredTileAt(catchment, 13, 4)).toEqual({ x: 13, y: 4, distance: 8, via: 'road' });
    expect(coveredTileAt(catchment, 13, 7)).toBeNull();
    // Road coverage reaches tiles outside the local radius.
    expect(coveredTileAt(catchment, 10, 6)).toEqual({ x: 10, y: 6, distance: 5, via: 'road' });
    expect(coveredTileAt(catchment, 9, 6)).toEqual({ x: 9, y: 6, distance: 4, via: 'road' });
    expect(Math.abs(10 - 5) + Math.abs(6 - 5)).toBeGreaterThan(catchment.radius);
    // A smaller road distance wins over the local radius on the same tile.
    expect(coveredTileAt(catchment, 6, 6)).toEqual({ x: 6, y: 6, distance: 1, via: 'road' });
    expect(coveredTileAt(catchment, 8, 6)).toEqual({ x: 8, y: 6, distance: 3, via: 'road' });
    // Tiles away from roads keep local radius coverage.
    expect(coveredTileAt(catchment, 2, 5)).toEqual({ x: 2, y: 5, distance: 3, via: 'radius' });
    expect(coveredTileAt(catchment, 5, 6)).toEqual({ x: 5, y: 6, distance: 1, via: 'radius' });
    expect(coveredTileAt(catchment, 5, 5)).toEqual({ x: 5, y: 5, distance: 0, via: 'stop' });

    // A gap in the road stops the road walk; the far road tiles are not covered.
    const gapWorld = makeWorld(size, [...horizontalRoad(6, 7, 5), ...horizontalRoad(9, 14, 5)]);
    const gap = computeCatchment(stop, gapWorld);
    expect(gap.roadConnected).toBe(true);
    expect(coveredTileAt(gap, 6, 5)).toEqual({ x: 6, y: 5, distance: 1, via: 'road' });
    expect(coveredTileAt(gap, 7, 5)).toEqual({ x: 7, y: 5, distance: 2, via: 'road' });
    // The missing tile is free land next to the road end, so it is covered at step 2.
    expect(coveredTileAt(gap, 8, 5)).toEqual({ x: 8, y: 5, distance: 2, via: 'road' });
    // (9,5) is a road tile that the walk does not reach; only the local radius covers it.
    expect(coveredTileAt(gap, 9, 5)).toEqual({ x: 9, y: 5, distance: 4, via: 'radius' });
    expect(coveredTileAt(gap, 10, 5)).toBeNull();
    expect(coveredTileAt(gap, 10, 6)).toBeNull();
    expect(coveredTileAt(gap, 13, 6)).toBeNull();

    // A truck stop with no road on its entry tile has local coverage only, even with side roads.
    const noEntryWorld = makeWorld(size, [
      { x: 6, y: 6 },
      ...horizontalRoad(10, 14, 5),
    ]);
    const noEntry = computeCatchment(stop, noEntryWorld);
    expect(noEntry.roadConnected).toBe(false);
    expect(noEntry.accessTiles).toEqual([]);
    expect(noEntry.tiles.length).toBe(41);
    expect(coveredTileAt(noEntry, 10, 5)).toBeNull();
    expect(coveredTileAt(noEntry, 10, 6)).toBeNull();
    expect(coveredTileAt(noEntry, 6, 6)).toEqual({ x: 6, y: 6, distance: 2, via: 'radius' });

    // A non-truck stop uses any road next to its footprint.
    const railTile = { x: 10, y: 10 };
    const rail = makeStop({ id: 2, kind: 'rail_station', tile: railTile });
    const railWorld = makeWorld(size, horizontalRoad(11, 19, 10));
    const railCatchment = computeCatchment(rail, railWorld);
    expect(railCatchment.roadConnected).toBe(true);
    expect(railCatchment.accessTiles).toEqual([{ x: 11, y: 10 }]);
    expect(coveredTileAt(railCatchment, 11, 10)).toEqual({ x: 11, y: 10, distance: 1, via: 'road' });
    expect(coveredTileAt(railCatchment, 18, 10)).toEqual({ x: 18, y: 10, distance: 8, via: 'road' });
    expect(coveredTileAt(railCatchment, 19, 10)).toBeNull();
    expect(coveredTileAt(railCatchment, 15, 11)).toEqual({ x: 15, y: 11, distance: 5, via: 'road' });
    expect(coveredTileAt(railCatchment, 18, 9)).toEqual({ x: 18, y: 9, distance: 8, via: 'road' });
    expect(coveredTileAt(railCatchment, 18, 12)).toBeNull();

    // Two adjacent roads are both access tiles, in scan order.
    const dock = makeStop({ id: 3, kind: 'dock', tile: { x: 10, y: 10 } });
    const dockWorld = makeWorld(size, [{ x: 10, y: 9 }, { x: 11, y: 10 }]);
    const dockCatchment = computeCatchment(dock, dockWorld);
    expect(dockCatchment.accessTiles).toEqual([
      { x: 10, y: 9 },
      { x: 11, y: 10 },
    ]);
    expect(coveredTileAt(dockCatchment, 10, 9)).toEqual({ x: 10, y: 9, distance: 1, via: 'road' });
    expect(coveredTileAt(dockCatchment, 11, 10)).toEqual({ x: 11, y: 10, distance: 1, via: 'road' });

    // A road that does not touch the non-truck stop does not connect it.
    const airport = makeStop({ id: 4, kind: 'airport', tile: { x: 10, y: 10 } });
    const airportWorld = makeWorld(size, horizontalRoad(12, 19, 10));
    const airportCatchment = computeCatchment(airport, airportWorld);
    expect(airportCatchment.roadConnected).toBe(false);
    expect(airportCatchment.accessTiles).toEqual([]);
    expect(coveredTileAt(airportCatchment, 14, 10)?.via).toBe('radius');
    expect(coveredTileAt(airportCatchment, 15, 11)).toBeNull();
  });

  test('catchment decides which industries and towns a stop serves', () => {
    const size = 24;
    const localOnlyWorld = makeWorld(size);
    const roadWorld = makeWorld(size, horizontalRoad(6, 13, 5));
    const stop = makeStop({ id: 1, tile: { x: 5, y: 5 }, orientation: 1 });

    const industries: IndustryLike[] = [
      makeIndustry(3, [{ x: 5, y: 8 }]), // local radius, south of the stop
      makeIndustry(1, [{ x: 10, y: 6 }]), // outside the radius, covered by the road
      makeIndustry(5, [{ x: 9, y: 9 }]), // outside both coverages
      makeIndustry(7, [{ x: 20, y: 20 }, { x: 5, y: 2 }]), // one tile is in the radius
      makeIndustry(9, [{ x: 20, y: 20 }]), // far away
    ];
    const towns: TownLike[] = [
      makeTown(2, [{ x: 13, y: 6 }, { x: 20, y: 20 }]), // building next to the road end
      makeTown(1, [{ x: 13, y: 4 }]), // building next to the road end
      makeTown(4, [{ x: 15, y: 15 }, { x: 16, y: 16 }]), // far away
      makeTown(3, [{ x: 9, y: 10 }]), // outside both coverages
      makeTown(5, [{ x: 5, y: 1 }]), // local radius, north of the stop
    ];

    const coverage = computeStopCoverage(stop, roadWorld, industries, towns);
    expect(coverage.catchment).toEqual(computeCatchment(stop, roadWorld));
    const catchment = coverage.catchment;

    expect(stopServesIndustry(catchment, industries[0])).toBe(true);
    expect(stopServesIndustry(catchment, industries[1])).toBe(true);
    expect(stopServesIndustry(catchment, industries[2])).toBe(false);
    expect(stopServesIndustry(catchment, industries[3])).toBe(true);
    expect(stopServesIndustry(catchment, industries[4])).toBe(false);
    expect(coverage.industryIds).toEqual([1, 3, 7]);
    expect(servedIndustries(catchment, industries)).toEqual([1, 3, 7]);

    expect(stopServesTown(catchment, towns[0])).toBe(true);
    expect(stopServesTown(catchment, towns[1])).toBe(true);
    expect(stopServesTown(catchment, towns[2])).toBe(false);
    expect(stopServesTown(catchment, towns[3])).toBe(false);
    expect(stopServesTown(catchment, towns[4])).toBe(true);
    expect(coverage.townIds).toEqual([1, 2, 5]);
    expect(servedTowns(catchment, towns)).toEqual([1, 2, 5]);

    // Without the access road the road-side industry and towns are not served.
    const dryCoverage = computeStopCoverage(stop, localOnlyWorld, industries, towns);
    expect(dryCoverage.catchment.roadConnected).toBe(false);
    expect(dryCoverage.industryIds).toEqual([3, 7]);
    expect(dryCoverage.townIds).toEqual([5]);
    expect(stopServesIndustry(dryCoverage.catchment, industries[1])).toBe(false);
    expect(stopServesTown(dryCoverage.catchment, towns[0])).toBe(false);
  });

  test('overlap lists shared tiles for nearby stops', () => {
    const size = 24;
    const world = makeWorld(size);
    const stopA = makeStop({ id: 1, tile: { x: 5, y: 5 } });
    const stopB = makeStop({ id: 2, tile: { x: 8, y: 5 } });
    const stopC = makeStop({ id: 3, tile: { x: 20, y: 20 } });
    const a = computeCatchment(stopA, world);
    const b = computeCatchment(stopB, world);
    const c = computeCatchment(stopC, world);

    const expected: TileCoord[] = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (Math.abs(x - 5) + Math.abs(y - 5) <= 4 && Math.abs(x - 8) + Math.abs(y - 5) <= 4) {
          expected.push({ x, y });
        }
      }
    }
    expect(expected.length).toBe(18);
    expect(catchmentOverlap(a, b)).toEqual(expected);
    expect(catchmentOverlap(b, a)).toEqual(expected);
    expect(catchmentOverlap(a, c)).toEqual([]);
    for (const tile of catchmentOverlap(a, b)) {
      expect(coveredTileAt(a, tile.x, tile.y)).not.toBeNull();
      expect(coveredTileAt(b, tile.x, tile.y)).not.toBeNull();
    }
    expect(catchmentOverlap(a, b)).toContainEqual({ x: 5, y: 5 });
    expect(catchmentOverlap(a, b)).toContainEqual({ x: 8, y: 5 });

    // Road coverage of one stop overlaps the local radius of another stop.
    const roadWorld = makeWorld(size, horizontalRoad(6, 13, 5));
    const roadStop = makeStop({ id: 4, tile: { x: 5, y: 5 }, orientation: 1 });
    const farStop = makeStop({ id: 5, tile: { x: 12, y: 5 } });
    const roadCatchment = computeCatchment(roadStop, roadWorld);
    const farCatchment = computeCatchment(farStop, roadWorld);
    const shared = roadCatchment.tiles
      .filter((tile) => coveredTileAt(farCatchment, tile.x, tile.y) !== null)
      .map((tile) => ({ x: tile.x, y: tile.y }));
    expect(catchmentOverlap(roadCatchment, farCatchment)).toEqual(shared);
    expect(catchmentOverlap(roadCatchment, farCatchment)).toContainEqual({ x: 12, y: 6 });
    expect(coveredTileAt(roadCatchment, 12, 6)?.via).toBe('road');
    expect(coveredTileAt(farCatchment, 12, 6)?.via).toBe('radius');
  });

  test('hubs join stops of different kinds within four tiles and merge stores', () => {
    const world = makeWorld(60);
    const s1 = makeStop({ id: 1, tile: { x: 5, y: 5 } });
    const s2 = makeStop({
      id: 2,
      kind: 'rail_station',
      tile: { x: 8, y: 5 },
      tiles: [
        { x: 8, y: 5 },
        { x: 8, y: 6 },
      ],
    });
    const s3 = makeStop({ id: 3, tile: { x: 11, y: 6 } });
    const s4 = makeStop({ id: 4, kind: 'dock', tile: { x: 30, y: 30 } });
    const s5 = makeStop({ id: 5, tile: { x: 40, y: 40 } });
    const s6 = makeStop({ id: 6, tile: { x: 42, y: 40 } });
    const s7 = makeStop({ id: 7, kind: 'rail_station', tile: { x: 42, y: 43 } });
    const stops = [s1, s2, s3, s4, s5, s6, s7];

    expect(stopDistance(s1, s2)).toBe(3);
    expect(stopDistance(s1, s3)).toBe(7);
    expect(stopDistance(s2, s3)).toBe(3);

    const lots: CargoLot[] = [
      makeLot(1, 'grain', 4, 1, 1),
      makeLot(2, 'flour', 3, 2, 1),
      makeLot(3, 'grain', 2, 2, 1),
      makeLot(4, 'grain', 5, 1, null), // public supply, not hub store stock
      makeLot(5, 'grain', 7, 4, 1), // held at a stop outside any hub
      makeLot(6, 'bread', 1, null, 1), // in transit, not at a stop
      makeLot(7, 'planks', 6, 7, 2),
      makeLot(8, 'grain', 9, 6, 1),
    ];

    const hubs = findStopHubs(stops, world, lots);
    expect(hubs.map((hub) => hub.stopIds)).toEqual([
      [1, 2, 3],
      [5, 6, 7],
    ]);
    expect(hubs.map((hub) => hub.kinds)).toEqual([
      ['truck_stop', 'rail_station'],
      ['truck_stop', 'rail_station'],
    ]);

    const first = hubs[0];
    expect(hubForStop(1, hubs)).toBe(first);
    expect(hubForStop(2, hubs)).toBe(first);
    expect(hubForStop(3, hubs)).toBe(first);
    expect(hubForStop(4, hubs)).toBeNull();
    expect(hubForStop(5, hubs)).toBe(hubs[1]);
    expect(hubForStop(7, hubs)).toBe(hubs[1]);

    // Same-kind pair 5 and 6 is not a hub by itself; rail stop 7 makes the group a hub.
    const pairOnly = findStopHubs([s5, s6], world);
    expect(pairOnly).toEqual([]);
    expect(hubForStop(5, pairOnly)).toBeNull();

    // Hub tiles are the union of member catchments, once per tile, smallest distance wins.
    const c1 = computeCatchment(s1, world);
    const c2 = computeCatchment(s2, world);
    const c3 = computeCatchment(s3, world);
    expect(first.tiles).toEqual(unionOfCatchments([c1, c2, c3]));
    expect(sortedScanOrder(first.tiles)).toEqual(first.tiles);
    expect(new Set(first.tiles.map(tileKey)).size).toBe(first.tiles.length);
    // (8,8) is outside the truck stops' radius but inside the rail station catchment.
    expect(coveredTileAt(c1, 8, 8)).toBeNull();
    expect(coveredTileAt(c3, 8, 8)).toBeNull();
    expect(coveredTileAt({ tiles: first.tiles }, 8, 8)).toEqual({
      x: 8,
      y: 8,
      distance: 2,
      via: 'radius',
    });
    // (7,5) is covered by both stop 1 and stop 2; the smaller distance wins.
    expect(coveredTileAt({ tiles: first.tiles }, 7, 5)).toEqual({
      x: 7,
      y: 5,
      distance: 1,
      via: 'radius',
    });
    // Chain member 3 adds coverage even though it is 7 tiles from stop 1.
    expect(coveredTileAt({ tiles: first.tiles }, 11, 10)).toEqual({
      x: 11,
      y: 10,
      distance: 4,
      via: 'radius',
    });

    // Hub store keeps only company-owned lots at member stops, summed by cargo id.
    expect(first.storeLots.map((lot) => lot.id)).toEqual([1, 2, 3]);
    expect(first.store).toEqual({ grain: 6, flour: 3 });
    expect(hubs[1].storeLots.map((lot) => lot.id)).toEqual([7, 8]);
    expect(hubs[1].store).toEqual({ planks: 6, grain: 9 });
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
    expect(JSON.parse(JSON.stringify(hubs))).toEqual(hubs);

    // Hubs are plain data and the lot list is optional.
    const noLots = findStopHubs([s1, s2], world);
    expect(noLots.length).toBe(1);
    expect(noLots[0].storeLots).toEqual([]);
    expect(noLots[0].store).toEqual({});

    // Hub coverage serves industries and towns covered by any member stop.
    expect(hubServesIndustry(first, makeIndustry(1, [{ x: 8, y: 8 }]))).toBe(true);
    expect(hubServesIndustry(first, makeIndustry(2, [{ x: 50, y: 50 }]))).toBe(false);
    expect(hubServesTown(first, makeTown(1, [{ x: 11, y: 9 }]))).toBe(true);
    expect(hubServesTown(first, makeTown(2, [{ x: 50, y: 50 }]))).toBe(false);

    // Distance boundary: distance 4 joins, distance 5 does not.
    const railAt4 = makeStop({ id: 10, kind: 'rail_station', tile: { x: 9, y: 5 } });
    const joined = findStopHubs([s1, railAt4], world);
    expect(joined.length).toBe(1);
    expect(joined[0].stopIds).toEqual([1, 10]);

    const railAt5 = makeStop({ id: 11, kind: 'rail_station', tile: { x: 10, y: 5 } });
    expect(findStopHubs([s1, railAt5], world)).toEqual([]);

    // Closest tiles decide hub links, not anchor tiles.
    const longRail = makeStop({
      id: 12,
      kind: 'rail_station',
      tile: { x: 9, y: 8 },
      tiles: [
        { x: 9, y: 8 },
        { x: 9, y: 7 },
        { x: 9, y: 6 },
        { x: 9, y: 5 },
      ],
    });
    expect(stopDistance(s1, longRail)).toBe(4);
    const longHubs = findStopHubs([s1, longRail], world);
    expect(longHubs.length).toBe(1);
    expect(longHubs[0].stopIds).toEqual([1, 12]);

    // Bad input fails clearly.
    expect(() => findStopHubs([s1], { mapSize: 1, roads: [] })).toThrow();
    const invalid = { ...s1, bays: 0 };
    expect(() => findStopHubs([invalid], world)).toThrow();
  });

  test('live truck stops produce catchment data from game state', () => {
    const sim = Simulation.newGame(2024);
    let station: StationState | null = null;
    let spot: StopSpot | null = null;
    let industry: IndustryState | null = null;
    for (const candidate of sim.state.industries) {
      for (const candidateSpot of findStopSpots(sim, candidate)) {
        const result = sim.buildStation(
          candidateSpot.stationTile.x,
          candidateSpot.stationTile.y,
          candidateSpot.orientation,
        );
        if (!result.ok) continue;
        const road = sim.buildRoad(candidateSpot.entryTile.x, candidateSpot.entryTile.y);
        if (!road.ok) throw new Error(`buildRoad failed: ${road.error}`);
        station = sim.stationAt(candidateSpot.stationTile.x, candidateSpot.stationTile.y);
        if (!station) throw new Error('buildStation did not create a station');
        spot = candidateSpot;
        industry = candidate;
        break;
      }
      if (station) break;
    }
    if (!station || !spot || !industry) throw new Error('No stop spot found for integration test');

    const world: CatchmentWorld = { mapSize: sim.state.mapSize, roads: sim.state.roads };
    const fleet = getFleetFromGameState(sim.state);
    const stop = fleet.stops.find((candidate) => candidate.id === station.id);
    expect(stop).toBeDefined();
    if (!stop) return;
    expect(stop.kind).toBe('truck_stop');
    expect(stop.tile).toEqual(spot.stationTile);
    expect(stop.industryId).toBe(industry.id);

    const coverage = computeStopCoverage(stop, world, sim.state.industries, sim.state.towns);
    const catchment = coverage.catchment;
    expect(catchment.stopId).toBe(station.id);
    expect(catchment.radius).toBe(4);
    expect(catchment.roadConnected).toBe(true);
    expect(catchment.accessTiles).toEqual([spot.entryTile]);
    expect(catchment.accessTiles).toEqual([sim.entryTile(spot.stationTile, spot.orientation)]);
    expect(coveredTileAt(catchment, spot.entryTile.x, spot.entryTile.y)).toEqual({
      x: spot.entryTile.x,
      y: spot.entryTile.y,
      distance: 1,
      via: 'road',
    });
    expect(coveredTileAt(catchment, spot.stationTile.x, spot.stationTile.y)).toEqual({
      x: spot.stationTile.x,
      y: spot.stationTile.y,
      distance: 0,
      via: 'stop',
    });
    expect(catchment.tiles).toEqual(sortedScanOrder(catchment.tiles));

    // The linked industry is served, and service lists match a direct tile scan.
    expect(stopServesIndustry(catchment, industry)).toBe(true);
    expect(coverage.industryIds).toContain(industry.id);
    const expectedIndustries = sim.state.industries
      .filter((candidate) => stopServesIndustry(catchment, candidate))
      .map((candidate) => candidate.id)
      .sort((a, b) => a - b);
    expect(coverage.industryIds).toEqual(expectedIndustries);
    const expectedTowns = sim.state.towns
      .filter((candidate) => stopServesTown(catchment, candidate))
      .map((candidate) => candidate.id)
      .sort((a, b) => a - b);
    expect(coverage.townIds).toEqual(expectedTowns);

    const outside = sim.state.industries.find(
      (candidate) => !coverage.industryIds.includes(candidate.id),
    );
    expect(outside).toBeDefined();
    if (outside) expect(stopServesIndustry(catchment, outside)).toBe(false);

    // A synthetic rail station within 4 tiles of the live truck stop forms a hub with it.
    const offset = spot.stationTile.x + 3 < world.mapSize ? 3 : -3;
    const railTile = { x: spot.stationTile.x + offset, y: spot.stationTile.y };
    const railStop = makeStop({
      id: 9001,
      kind: 'rail_station',
      tile: railTile,
      tiles: [railTile],
      bays: 2,
    });
    const hubs: StopHub[] = findStopHubs([stop, railStop], world);
    expect(hubs.length).toBe(1);
    expect(hubs[0].stopIds).toEqual([stop.id, 9001]);
    expect(hubs[0].kinds).toEqual(['truck_stop', 'rail_station']);
    const railCatchment = computeCatchment(railStop, world);
    expect(railCatchment.radius).toBe(5);
    expect(railCatchment.roadConnected).toBe(false);
    expect(coveredTileAt(railCatchment, railTile.x, railTile.y)).toEqual({
      x: railTile.x,
      y: railTile.y,
      distance: 0,
      via: 'stop',
    });
    expect(hubs[0].tiles).toEqual(unionOfCatchments([catchment, railCatchment]));
    expect(hubServesIndustry(hubs[0], industry)).toBe(true);
  });
});
