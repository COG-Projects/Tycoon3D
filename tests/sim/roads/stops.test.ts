import { describe, expect, test } from 'bun:test';
import { loadGame, saveGame } from '../../../src/save';
import { computeCatchment } from '../../../src/sim/cargo/catchment';
import {
  MULTI_BAY_STOP_KINDS,
  STOP_BAY_RULES,
  STOP_KIND_DEFS,
  addStopBay,
  assertStopBays,
  createStopBaysState,
  ensureStopBaysState,
  getStopAt,
  getStopBayStats,
  getStopById,
  getStopLayout,
  isStopBayRecord,
  isStopBaysState,
  parseStopBaysState,
  placeStop,
  quoteStopPlacement,
  readStopBaysState,
  removeStop,
  removeStopAt,
  sanitizeStopBaysState,
  serializeStopBaysState,
  setStopBaysState,
  stopBuildCost,
  stopCargoCapacity,
  toFleetStop,
  type StopBayRecord,
} from '../../../src/sim/roads/stops';
import { SAVE_VERSION, Simulation } from '../../../src/sim/simulation';
import type { GameState, TileCoord } from '../../../src/sim/types';

function makeState(size = 12): GameState {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    nextId: 1,
  } as unknown as GameState;
}

function setWater(state: GameState, x: number, y: number): void {
  state.heights[y * state.mapSize + x] = 0;
}

function setHeight(state: GameState, x: number, y: number, height: number): void {
  state.heights[y * state.mapSize + x] = height;
}

function tileKey(tile: TileCoord): string {
  return `${tile.x},${tile.y}`;
}

function tileList(tiles: readonly Readonly<TileCoord>[]): TileCoord[] {
  return tiles.map((tile) => ({ x: tile.x, y: tile.y }));
}

function allTilesInBounds(size: number, tiles: readonly TileCoord[]): boolean {
  return tiles.every((tile) => tile.x >= 0 && tile.y >= 0 && tile.x < size && tile.y < size);
}

function expectFrozenTiles(tiles: readonly Readonly<TileCoord>[]): void {
  for (const tile of tiles) expect(Object.isFrozen(tile)).toBe(true);
}

interface MemoryStorage {
  restore: () => void;
}

function installMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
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

function findVerticalFreeLand(sim: Simulation): TileCoord {
  for (let y = 2; y < sim.size - 2; y++) {
    for (let x = 1; x < sim.size - 1; x++) {
      if (
        isFreeLand(sim, x, y) &&
        isFreeLand(sim, x, y - 1) &&
        isFreeLand(sim, x, y + 1)
      ) {
        return { x, y };
      }
    }
  }
  throw new Error('Generated map has no three-tile free land column');
}

describe('RD-008 multi-bay stops and terminals', () => {
  test('bay rules support 1-4 bays with scaling capacity, catchment and cost for all kinds', () => {
    expect(STOP_BAY_RULES).toEqual({ minBays: 1, maxBays: 4, capacityPerBay: 10 });
    expect(Object.isFrozen(STOP_BAY_RULES)).toBe(true);
    expect(MULTI_BAY_STOP_KINDS).toEqual(['truck_stop', 'rail_station', 'dock', 'airport']);
    expect(Object.isFrozen(MULTI_BAY_STOP_KINDS)).toBe(true);

    expect(Object.keys(STOP_KIND_DEFS).sort()).toEqual([...MULTI_BAY_STOP_KINDS].sort());
    expect(Object.isFrozen(STOP_KIND_DEFS)).toBe(true);
    for (const kind of MULTI_BAY_STOP_KINDS) {
      const def = STOP_KIND_DEFS[kind];
      expect(def.kind).toBe(kind);
      expect(Object.isFrozen(def)).toBe(true);
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.baseCost).toBeGreaterThan(0);
      expect(def.extraBayCost).toBeGreaterThan(0);
    }
    expect(STOP_KIND_DEFS.truck_stop).toMatchObject({
      footprint: 'single',
      footprintTileCount: 1,
      baseCost: 200,
      extraBayCost: 150,
    });
    expect(STOP_KIND_DEFS.rail_station).toMatchObject({
      footprint: 'platform',
      footprintTileCount: 3,
      baseCost: 1800,
      extraBayCost: 1200,
    });
    expect(STOP_KIND_DEFS.dock).toMatchObject({
      footprint: 'shore',
      footprintTileCount: 1,
      baseCost: 3000,
      extraBayCost: 2500,
    });
    expect(STOP_KIND_DEFS.airport).toMatchObject({
      footprint: 'airfield',
      footprintTileCount: 9,
      baseCost: 6000,
      extraBayCost: 4500,
    });

    // Capacity scales linearly by bay; catchment and road reach follow CRG-007.
    expect([1, 2, 3, 4].map(stopCargoCapacity)).toEqual([10, 20, 30, 40]);
    expect([1, 2, 3, 4].map((bays) => getStopBayStats(bays))).toEqual([
      { bays: 1, capacity: 10, catchmentRadius: 4, roadReach: 8 },
      { bays: 2, capacity: 20, catchmentRadius: 5, roadReach: 10 },
      { bays: 3, capacity: 30, catchmentRadius: 6, roadReach: 12 },
      { bays: 4, capacity: 40, catchmentRadius: 7, roadReach: 14 },
    ]);
    expect(Object.isFrozen(getStopBayStats(2))).toBe(true);
    for (const bad of [0, 5, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => stopCargoCapacity(bad)).toThrow('1 to 4');
      expect(() => getStopBayStats(bad)).toThrow('1 to 4');
      expect(() => stopBuildCost('truck_stop', bad)).toThrow('1 to 4');
      expect(() => assertStopBays(bad)).toThrow('1 to 4');
    }
    expect(() => assertStopBays(2)).not.toThrow();
    expect(() => stopBuildCost('magic' as never, 1)).toThrow('Unknown stop kind');

    expect(stopBuildCost('truck_stop')).toBe(200);
    expect(stopBuildCost('truck_stop', 2)).toBe(350);
    expect(stopBuildCost('truck_stop', 4)).toBe(650);
    expect(stopBuildCost('rail_station', 1)).toBe(1800);
    expect(stopBuildCost('rail_station', 2)).toBe(3000);
    expect(stopBuildCost('rail_station', 4)).toBe(5400);
    expect(stopBuildCost('dock', 1)).toBe(3000);
    expect(stopBuildCost('dock', 4)).toBe(10500);
    expect(stopBuildCost('airport', 1)).toBe(6000);
    expect(stopBuildCost('airport', 4)).toBe(19500);
  });

  test('layouts give every stop kind footprint, entry and exit tiles by orientation', () => {
    const truckEast = getStopLayout('truck_stop', { x: 5, y: 5 }, 1);
    expect(tileList(truckEast.tiles)).toEqual([{ x: 5, y: 5 }]);
    expect(truckEast.entry).toEqual({ x: 6, y: 5 });
    expect(truckEast.exit).toEqual({ x: 4, y: 5 });
    expect(truckEast.entry).not.toEqual(truckEast.exit);
    expect(Object.isFrozen(truckEast)).toBe(true);
    expect(Object.isFrozen(truckEast.tiles)).toBe(true);
    expect(Object.isFrozen(truckEast.entry)).toBe(true);
    expectFrozenTiles(truckEast.tiles);

    const truckNorth = getStopLayout('truck_stop', { x: 5, y: 5 }, 0);
    expect(truckNorth.entry).toEqual({ x: 5, y: 4 });
    expect(truckNorth.exit).toEqual({ x: 5, y: 6 });

    const railEast = getStopLayout('rail_station', { x: 5, y: 5 }, 1);
    expect(tileList(railEast.tiles)).toEqual([
      { x: 5, y: 4 },
      { x: 5, y: 5 },
      { x: 5, y: 6 },
    ]);
    expect(railEast.entry).toEqual({ x: 6, y: 6 });
    expect(railEast.exit).toEqual({ x: 6, y: 4 });

    const railNorth = getStopLayout('rail_station', { x: 5, y: 5 }, 0);
    expect(tileList(railNorth.tiles)).toEqual([
      { x: 4, y: 5 },
      { x: 5, y: 5 },
      { x: 6, y: 5 },
    ]);
    expect(railNorth.entry).toEqual({ x: 6, y: 4 });
    expect(railNorth.exit).toEqual({ x: 4, y: 4 });

    const dock = getStopLayout('dock', { x: 5, y: 5 }, 1);
    expect(tileList(dock.tiles)).toEqual([{ x: 5, y: 5 }]);
    expect(dock.entry).toEqual({ x: 6, y: 5 });
    expect(dock.exit).toEqual({ x: 6, y: 5 });

    const airportEast = getStopLayout('airport', { x: 5, y: 5 }, 1);
    expect(airportEast.tiles).toHaveLength(9);
    expect(tileList(airportEast.tiles)).toEqual([
      { x: 4, y: 4 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
      { x: 4, y: 5 },
      { x: 5, y: 5 },
      { x: 6, y: 5 },
      { x: 4, y: 6 },
      { x: 5, y: 6 },
      { x: 6, y: 6 },
    ]);
    expect(airportEast.entry).toEqual({ x: 7, y: 5 });
    expect(airportEast.exit).toEqual({ x: 3, y: 5 });
    expect(tileKey(airportEast.anchor)).toBe('5,5');
    expect(isInstanceStopLayout(airportEast.tiles.length, 9)).toBe(true);

    const airportNorth = getStopLayout('airport', { x: 5, y: 5 }, 0);
    expect(airportNorth.entry).toEqual({ x: 5, y: 3 });
    expect(airportNorth.exit).toEqual({ x: 5, y: 7 });

    expect(() => getStopLayout('magic' as never, { x: 1, y: 1 })).toThrow('Unknown stop kind');
    expect(() => getStopLayout('truck_stop', { x: 1.5, y: 1 })).toThrow('whole tile');
    expect(() => getStopLayout('truck_stop', { x: -1, y: 1 })).toThrow('whole tile');
    expect(() => getStopLayout('truck_stop', { x: 1, y: 1 }, 4 as never)).toThrow('orientation');
  });

  test('truck stop placement checks terrain, occupancy, bounds and entry/exit tiles', () => {
    const state = makeState();
    const quote = quoteStopPlacement(state, {
      kind: 'truck_stop',
      tile: { x: 5, y: 5 },
      orientation: 1,
      bays: 2,
      name: '  Central Depot  ',
      industryId: 7,
    });
    expect(quote).toMatchObject({
      ok: true,
      kind: 'truck_stop',
      tile: { x: 5, y: 5 },
      orientation: 1,
      bays: 2,
      tiles: [{ x: 5, y: 5 }],
      entry: { x: 6, y: 5 },
      exit: { x: 4, y: 5 },
      capacity: 20,
      catchmentRadius: 5,
      roadReach: 10,
      cost: 350,
    });
    expect(Object.isFrozen(quote)).toBe(true);
    expect(state.stopBays).toBeUndefined();
    expect(state.nextId).toBe(1);

    const placed = placeStop(state, {
      kind: 'truck_stop',
      tile: { x: 5, y: 5 },
      orientation: 1,
      bays: 2,
      name: '  Central Depot  ',
      industryId: 7,
    });
    expect(placed.ok).toBe(true);
    expect(placed.stop).toEqual({
      id: 1,
      kind: 'truck_stop',
      name: 'Central Depot',
      tile: { x: 5, y: 5 },
      orientation: 1,
      tiles: [{ x: 5, y: 5 }],
      entry: { x: 6, y: 5 },
      exit: { x: 4, y: 5 },
      bays: 2,
      industryId: 7,
    });
    expect(Object.isFrozen(placed.stop)).toBe(true);
    expect(Object.isFrozen(placed.stop!.tile)).toBe(true);
    expect(state.nextId).toBe(2);
    expect(state.stopBays).toEqual({ version: 1, stops: [placed.stop!] });
    expect(getStopById(state, 1)).toEqual(placed.stop!);
    expect(getStopAt(state, 5, 5)).toEqual(placed.stop!);
    expect(getStopAt(state, 6, 5)).toBeNull();
    expect(getStopById(state, 2)).toBeNull();
    expect(getStopById(state, 0)).toBeNull();
    expect(getStopAt(state, 5.5, 5)).toBeNull();

    const fleetStop = toFleetStop(placed.stop!);
    expect(fleetStop).toEqual({
      id: 1,
      kind: 'truck_stop',
      name: 'Central Depot',
      tile: { x: 5, y: 5 },
      orientation: 1,
      tiles: [{ x: 5, y: 5 }],
      bays: 2,
      industryId: 7,
    });
    expect('entry' in fleetStop).toBe(false);
    expect('exit' in fleetStop).toBe(false);
    expect(Object.keys(fleetStop).sort()).toEqual(
      ['bays', 'id', 'industryId', 'kind', 'name', 'orientation', 'tile', 'tiles'].sort(),
    );
    expect(() => toFleetStop({ ...placed.stop!, entry: { x: 9, y: 9 } } as never)).toThrow('Invalid stop record');

    // Default name and null industry.
    const second = placeStop(state, { kind: 'truck_stop', tile: { x: 8, y: 5 }, orientation: 1 });
    expect(second.ok).toBe(true);
    expect(second.stop).toMatchObject({
      id: 2,
      name: 'Truck Stop 2',
      bays: 1,
      industryId: null,
      entry: { x: 9, y: 5 },
      exit: { x: 7, y: 5 },
    });
    expect(second.quote).toMatchObject({ capacity: 10, catchmentRadius: 4, roadReach: 8, cost: 200 });

    // Entry/exit may be roads, but not water or occupied footprints.
    const roadAccess = makeState();
    roadAccess.roads[5 * 12 + 6] = true;
    expect(quoteStopPlacement(roadAccess, { kind: 'truck_stop', tile: { x: 5, y: 5 }, orientation: 1 }).ok).toBe(true);

    const before = JSON.stringify(state.stopBays);
    const nextIdBefore = state.nextId;
    const failures: Array<[Parameters<typeof quoteStopPlacement>[1], string, number?]> = [
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, orientation: 1 }, 'already in use'],
      [{ kind: 'truck_stop', tile: { x: 9, y: 5 }, orientation: 1 }, 'entry or exit tile is blocked'],
      [{ kind: 'truck_stop', tile: { x: -1, y: 5 } }, 'whole tile'],
      [{ kind: 'truck_stop', tile: { x: 12, y: 5 } }, 'Outside the map'],
      [{ kind: 'truck_stop', tile: { x: 0, y: 5 }, orientation: 3 }, 'entry or exit tile is outside the map'],
      [{ kind: 'truck_stop', tile: { x: 11, y: 5 }, orientation: 1 }, 'entry or exit tile is outside the map'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, bays: 0 }, '1 to 4'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, bays: 5 }, '1 to 4'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, bays: 1.5 }, '1 to 4'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, orientation: 9 as never }, 'orientation'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, name: '   ' }, 'name'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, name: 'x'.repeat(81) }, 'name'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, industryId: 0 }, 'Industry id'],
      [{ kind: 'truck_stop', tile: { x: 5, y: 5 }, industryId: -2 }, 'Industry id'],
      [{ kind: 'magic' as never, tile: { x: 4, y: 4 } }, 'Unknown stop kind'],
      [null as never, 'missing'],
    ];
    for (const [input, message] of failures) {
      const result = quoteStopPlacement(state, input);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(message);
      const placeResult = placeStop(state, input);
      expect(placeResult.ok).toBe(false);
    }
    expect(JSON.stringify(state.stopBays)).toBe(before);
    expect(state.nextId).toBe(nextIdBefore);

    const waterAnchor = makeState();
    setWater(waterAnchor, 5, 5);
    expect(quoteStopPlacement(waterAnchor, { kind: 'truck_stop', tile: { x: 5, y: 5 } }).error).toContain('water');

    const roadAnchor = makeState();
    roadAnchor.roads[5 * 12 + 5] = true;
    expect(quoteStopPlacement(roadAnchor, { kind: 'truck_stop', tile: { x: 5, y: 5 } }).error).toContain('road');

    const waterEntry = makeState();
    setWater(waterEntry, 6, 5);
    expect(
      quoteStopPlacement(waterEntry, { kind: 'truck_stop', tile: { x: 5, y: 5 }, orientation: 1 }).error,
    ).toContain('entry and exit tiles must be on land');

    const blockedExit = makeState();
    placeStop(blockedExit, { kind: 'truck_stop', tile: { x: 7, y: 5 }, orientation: 1 });
    expect(
      quoteStopPlacement(blockedExit, { kind: 'truck_stop', tile: { x: 8, y: 5 }, orientation: 1 }).error,
    ).toContain('entry or exit tile is blocked');

    // Existing world structures also block placement.
    const worldState = makeState();
    worldState.industries = [{ id: 1, typeId: 'farm', tile: { x: 5, y: 5 }, rotation: 0, tiles: [{ x: 5, y: 5 }], stock: 0, inputStock: 0 }];
    worldState.towns = [
      {
        id: 2,
        name: 'Town',
        kind: 'village',
        tile: { x: 8, y: 5 },
        buildings: [{ tile: { x: 8, y: 5 }, variant: 0, floors: 1, rotation: 0 }],
      },
    ];
    expect(quoteStopPlacement(worldState, { kind: 'truck_stop', tile: { x: 5, y: 5 } }).error).toContain('already in use');
    expect(quoteStopPlacement(worldState, { kind: 'truck_stop', tile: { x: 8, y: 5 }, orientation: 1 }).error).toContain('already in use');
    expect(quoteStopPlacement(worldState, { kind: 'truck_stop', tile: { x: 2, y: 2 } }).ok).toBe(true);
  });

  test('rail station, dock and airport placements enforce their terrain and access rules', () => {
    // Rail station: 1x3 platform beside a track tile.
    const railState = makeState();
    const railInput = { kind: 'rail_station' as const, tile: { x: 5, y: 5 }, orientation: 1 as const, bays: 2 };
    const noTrack = quoteStopPlacement(railState, railInput);
    expect(noTrack.ok).toBe(false);
    expect(noTrack.error).toContain('adjacent track tile');
    expect(quoteStopPlacement(railState, railInput, { trackTiles: [{ x: 8, y: 5 }] }).error).toContain(
      'adjacent track tile',
    );
    expect(quoteStopPlacement(railState, railInput, { trackTiles: 'bad' as never }).error).toContain('trackTiles');
    expect(quoteStopPlacement(railState, railInput, { trackTiles: [{ x: 99, y: 0 }] }).error).toContain('Track tile');
    const railQuote = quoteStopPlacement(railState, railInput, { trackTiles: [{ x: 6, y: 5 }] });
    expect(railQuote).toMatchObject({
      ok: true,
      kind: 'rail_station',
      tiles: [
        { x: 5, y: 4 },
        { x: 5, y: 5 },
        { x: 5, y: 6 },
      ],
      entry: { x: 6, y: 6 },
      exit: { x: 6, y: 4 },
      capacity: 20,
      catchmentRadius: 5,
      roadReach: 10,
      cost: 3000,
    });
    const rail = placeStop(railState, railInput, { trackTiles: [{ x: 6, y: 5 }] });
    expect(rail.ok).toBe(true);
    expect(rail.stop).toMatchObject({ id: 1, kind: 'rail_station', bays: 2 });
    expect(rail.stop!.tiles).toHaveLength(3);
    expect(getStopAt(railState, 5, 4)?.id).toBe(1);
    expect(getStopAt(railState, 5, 6)?.id).toBe(1);
    expect(getStopAt(railState, 6, 5)).toBeNull();
    expect(placeStop(railState, { kind: 'truck_stop', tile: { x: 5, y: 4 }, orientation: 1 }).ok).toBe(false);

    const railWater = makeState();
    setWater(railWater, 5, 4);
    expect(
      quoteStopPlacement(railWater, railInput, { trackTiles: [{ x: 6, y: 5 }] }).error,
    ).toContain('water');
    const railRoad = makeState();
    railRoad.roads[5 * 12 + 5] = true;
    expect(
      quoteStopPlacement(railRoad, railInput, { trackTiles: [{ x: 6, y: 5 }] }).error,
    ).toContain('road');
    const railEntryWater = makeState();
    setWater(railEntryWater, 6, 6);
    expect(
      quoteStopPlacement(railEntryWater, railInput, { trackTiles: [{ x: 6, y: 5 }] }).error,
    ).toContain('entry and exit tiles must be on land');

    // Dock: shore anchor facing water; entry and exit share the water access tile.
    const dockState = makeState();
    setWater(dockState, 6, 5);
    const dockInput = { kind: 'dock' as const, tile: { x: 5, y: 5 }, orientation: 1 as const, bays: 3 };
    const dockQuote = quoteStopPlacement(dockState, dockInput);
    expect(dockQuote).toMatchObject({
      ok: true,
      kind: 'dock',
      tiles: [{ x: 5, y: 5 }],
      entry: { x: 6, y: 5 },
      exit: { x: 6, y: 5 },
      capacity: 30,
      catchmentRadius: 6,
      roadReach: 12,
      cost: 8000,
    });
    expect(dockQuote.entry).toEqual(dockQuote.exit);
    const dock = placeStop(dockState, dockInput);
    expect(dock.ok).toBe(true);
    expect(dock.stop).toMatchObject({ kind: 'dock', bays: 3, entry: { x: 6, y: 5 }, exit: { x: 6, y: 5 } });
    expect(
      quoteStopPlacement(dockState, { kind: 'dock', tile: { x: 4, y: 5 }, orientation: 3 }).error,
    ).toContain('face a water tile');
    expect(
      quoteStopPlacement(dockState, { kind: 'dock', tile: { x: 6, y: 5 }, orientation: 1 }).error,
    ).toContain('water');
    expect(
      quoteStopPlacement(dockState, { kind: 'dock', tile: { x: 5, y: 5 }, orientation: 1 }).error,
    ).toContain('already in use');
    const dockRoad = makeState();
    setWater(dockRoad, 6, 5);
    dockRoad.roads[5 * 12 + 5] = true;
    expect(quoteStopPlacement(dockRoad, dockInput).error).toContain('road');
    const dockEdge = makeState();
    setWater(dockEdge, 11, 5);
    expect(
      quoteStopPlacement(dockEdge, { kind: 'dock', tile: { x: 11, y: 5 }, orientation: 1 }).error,
    ).toContain('entry or exit tile is outside the map');

    // Airport: 3x3 footprint with height step at most 1 and runway-side entry/exit tiles.
    const airportState = makeState(16);
    const airportInput = { kind: 'airport' as const, tile: { x: 5, y: 5 }, orientation: 1 as const, bays: 4 };
    const airportQuote = quoteStopPlacement(airportState, airportInput);
    expect(airportQuote.ok).toBe(true);
    expect(airportQuote.tiles).toHaveLength(9);
    expect(airportQuote.entry).toEqual({ x: 7, y: 5 });
    expect(airportQuote.exit).toEqual({ x: 3, y: 5 });
    expect(airportQuote).toMatchObject({
      capacity: 40,
      catchmentRadius: 7,
      roadReach: 14,
      cost: 19500,
    });
    expect(allTilesInBounds(16, airportQuote.tiles!)).toBe(true);
    const airport = placeStop(airportState, airportInput);
    expect(airport.ok).toBe(true);
    expect(airport.stop).toMatchObject({ id: 1, kind: 'airport', bays: 4 });
    expect(airport.stop!.tiles).toHaveLength(9);
    expect(airport.stop!.tiles).toContainEqual({ x: 4, y: 4 });
    expect(airport.stop!.tiles).toContainEqual({ x: 6, y: 6 });
    expect(getStopAt(airportState, 4, 6)?.id).toBe(1);
    expect(getStopAt(airportState, 7, 5)).toBeNull();
    expect(
      quoteStopPlacement(airportState, { kind: 'airport', tile: { x: 6, y: 6 }, orientation: 1 }).error,
    ).toContain('already in use');

    const airportStep1 = makeState(16);
    setHeight(airportStep1, 4, 4, 2);
    expect(quoteStopPlacement(airportStep1, airportInput).ok).toBe(true);
    const airportStep2 = makeState(16);
    setHeight(airportStep2, 4, 4, 3);
    expect(quoteStopPlacement(airportStep2, airportInput).error).toContain('nearly flat');
    const airportWater = makeState(16);
    setWater(airportWater, 6, 6);
    expect(quoteStopPlacement(airportWater, airportInput).error).toContain('water');
    const airportRoad = makeState(16);
    airportRoad.roads[5 * 16 + 5] = true;
    expect(quoteStopPlacement(airportRoad, airportInput).error).toContain('road');
    const airportWaterEntry = makeState(16);
    setWater(airportWaterEntry, 7, 5);
    expect(quoteStopPlacement(airportWaterEntry, airportInput).error).toContain('entry and exit tiles must be on land');
    const airportBlockedEntry = makeState(16);
    placeStop(airportBlockedEntry, { kind: 'truck_stop', tile: { x: 7, y: 5 }, orientation: 1 });
    expect(quoteStopPlacement(airportBlockedEntry, airportInput).error).toContain('entry or exit tile is blocked');
    expect(
      quoteStopPlacement(airportState, { kind: 'airport', tile: { x: 0, y: 0 }, orientation: 1 }).error,
    ).toContain('footprint is outside the map');
    expect(
      quoteStopPlacement(airportState, { kind: 'airport', tile: { x: 14, y: 8 }, orientation: 1 }).error,
    ).toContain('entry or exit tile is outside the map');
  });

  test('adding bays scales capacity and catchment up to four bays and rejects a fifth', () => {
    const state = makeState();
    const placed = placeStop(state, { kind: 'truck_stop', tile: { x: 5, y: 5 }, orientation: 1, bays: 1 });
    expect(placed.ok).toBe(true);
    expect(placed.stop).toMatchObject({ id: 1, bays: 1 });
    expect(getStopBayStats(1)).toEqual({ bays: 1, capacity: 10, catchmentRadius: 4, roadReach: 8 });

    const second = addStopBay(state, 1);
    expect(second.ok).toBe(true);
    expect(second.stop).toMatchObject({ id: 1, bays: 2 });
    expect(second).toMatchObject({
      addedCost: 150,
      capacity: 20,
      catchmentRadius: 5,
      roadReach: 10,
    });
    expect(getStopById(state, 1)).toMatchObject({ bays: 2 });

    const third = addStopBay(state, 1);
    expect(third.ok).toBe(true);
    expect(third).toMatchObject({ capacity: 30, catchmentRadius: 6, roadReach: 12 });
    expect(third.stop!.bays).toBe(3);

    const fourth = addStopBay(state, 1);
    expect(fourth.ok).toBe(true);
    expect(fourth).toMatchObject({ capacity: 40, catchmentRadius: 7, roadReach: 14 });
    expect(fourth.stop!.bays).toBe(4);
    expect(getStopById(state, 1)!.bays).toBe(4);

    const before = JSON.stringify(state.stopBays);
    const maxed = addStopBay(state, 1);
    expect(maxed.ok).toBe(false);
    expect(maxed.error).toContain('maximum of 4 bays');
    expect(JSON.stringify(state.stopBays)).toBe(before);
    expect(addStopBay(state, 99).error).toContain('Unknown stop 99');
    expect(addStopBay(state, 0).error).toContain('positive whole number');
    expect(addStopBay(state, 1.5).error).toContain('positive whole number');
    expect(addStopBay({ mapSize: 0 } as never, 1).error).toContain('Invalid map state');

    // Bay scaling for other kinds through placement quotes.
    const dockState = makeState();
    setWater(dockState, 6, 5);
    for (let bays = 1; bays <= 4; bays++) {
      const quote = quoteStopPlacement(dockState, {
        kind: 'dock',
        tile: { x: 5, y: 5 },
        orientation: 1,
        bays,
      });
      expect(quote.ok).toBe(true);
      expect(quote.capacity).toBe(10 * bays);
      expect(quote.catchmentRadius).toBe(4 + (bays - 1));
      expect(quote.roadReach).toBe(2 * (4 + (bays - 1)));
    }
    expect(
      quoteStopPlacement(dockState, { kind: 'dock', tile: { x: 5, y: 5 }, orientation: 1, bays: 5 }).ok,
    ).toBe(false);
  });

  test('removal frees footprints and ids without disturbing other stops', () => {
    const state = makeState();
    const truckA = placeStop(state, { kind: 'truck_stop', tile: { x: 2, y: 2 }, orientation: 1 });
    const truckB = placeStop(state, { kind: 'truck_stop', tile: { x: 6, y: 2 }, orientation: 1 });
    const rail = placeStop(
      state,
      { kind: 'rail_station', tile: { x: 2, y: 6 }, orientation: 1, bays: 2 },
      { trackTiles: [{ x: 3, y: 6 }] },
    );
    const airport = placeStop(state, { kind: 'airport', tile: { x: 7, y: 7 }, orientation: 1 });
    const waterState = state;
    setWater(waterState, 10, 2);
    const dock = placeStop(state, { kind: 'dock', tile: { x: 9, y: 2 }, orientation: 1, bays: 2 });
    expect([truckA.ok, truckB.ok, rail.ok, airport.ok, dock.ok]).toEqual([true, true, true, true, true]);
    expect(state.stopBays!.stops.map((stop) => stop.id)).toEqual([1, 2, 3, 4, 5]);
    expect(state.nextId).toBe(6);
    expect(state.stopBays!.stops.map((stop) => stop.kind)).toEqual([
      'truck_stop',
      'truck_stop',
      'rail_station',
      'airport',
      'dock',
    ]);

    const removedA = removeStop(state, 1);
    expect(removedA.ok).toBe(true);
    expect(removedA.removed).toMatchObject({ id: 1, kind: 'truck_stop', tile: { x: 2, y: 2 } });
    expect(removedA.freedTiles).toEqual([{ x: 2, y: 2 }]);
    expect(Object.isFrozen(removedA.freedTiles)).toBe(true);
    expect(state.stopBays!.stops.map((stop) => stop.id)).toEqual([2, 3, 4, 5]);
    expect(getStopAt(state, 2, 2)).toBeNull();
    expect(getStopAt(state, 6, 2)?.id).toBe(2);

    // The freed tile can be built on again, and the removed id is never reused.
    const rebuilt = placeStop(state, { kind: 'truck_stop', tile: { x: 2, y: 2 }, orientation: 1, bays: 2 });
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.stop!.id).toBe(6);
    expect(state.nextId).toBe(7);
    expect(state.stopBays!.stops.map((stop) => stop.id)).toEqual([2, 3, 4, 5, 6]);

    // Remove at tile for another truck stop and for the dock.
    const removedB = removeStopAt(state, 6, 2);
    expect(removedB.ok).toBe(true);
    expect(removedB.removed?.id).toBe(2);
    const removedDock = removeStopAt(state, 9, 2);
    expect(removedDock.ok).toBe(true);
    expect(removedDock.removed).toMatchObject({ id: 5, kind: 'dock', entry: { x: 10, y: 2 } });

    // Removing the airport frees all nine footprint tiles, not the entry/exit tiles.
    const removedAirport = removeStop(state, 4);
    expect(removedAirport.ok).toBe(true);
    expect(removedAirport.removed!.tiles).toHaveLength(9);
    expect(removedAirport.freedTiles).toHaveLength(9);
    for (const tile of removedAirport.freedTiles!) {
      expect(getStopAt(state, tile.x, tile.y)).toBeNull();
    }
    const airportAgain = placeStop(state, { kind: 'airport', tile: { x: 7, y: 7 }, orientation: 1, bays: 1 });
    expect(airportAgain.ok).toBe(true);
    expect(airportAgain.stop!.id).toBe(7);
    expect(state.stopBays!.stops.map((stop) => stop.id)).toEqual([3, 6, 7]);
    expect(getStopAt(state, 7, 7)?.id).toBe(7);

    const before = JSON.stringify(state.stopBays);
    expect(removeStop(state, 1).error).toContain('Unknown stop 1');
    expect(removeStop(state, 999).ok).toBe(false);
    expect(removeStop(state, 0).error).toContain('positive whole number');
    expect(removeStopAt(state, 0, 0).error).toContain('No stop on this tile');
    expect(removeStopAt(state, 1.5, 0).error).toContain('Invalid tile coordinate');
    expect(JSON.stringify(state.stopBays)).toBe(before);

    // Removing the last stops leaves an empty, valid state.
    expect(removeStop(state, 3).ok).toBe(true);
    expect(removeStop(state, 6).ok).toBe(true);
    expect(removeStop(state, 7).ok).toBe(true);
    expect(state.stopBays).toEqual({ version: 1, stops: [] });
    expect(readStopBaysState(state)).toEqual({ version: 1, stops: [] });
    expect(removeStop({ mapSize: 0 } as never, 1).error).toContain('Invalid map state');
  });

  test('state helpers validate, sanitize, sort and serialize bay records', () => {
    const state = makeState();
    expect(readStopBaysState(state)).toBeNull();
    expect(ensureStopBaysState(state)).toEqual({ version: 1, stops: [] });
    expect(Object.isFrozen(ensureStopBaysState(state))).toBe(true);
    expect(ensureStopBaysState(state).stops).toEqual([]);
    expect(state.stopBays).toEqual(createStopBaysState());
    expect(isStopBaysState(state.stopBays)).toBe(true);
    expect(isStopBaysState(state.stopBays, 12)).toBe(true);
    expect(isStopBaysState(null)).toBe(false);
    expect(isStopBaysState({ version: 2, stops: [] })).toBe(false);
    expect(isStopBaysState({ version: 1, stops: 'bad' })).toBe(false);
    expect(isStopBaysState({ version: 1, stops: [{ id: 1 }] })).toBe(false);
    expect(() => ensureStopBaysState({ mapSize: 0 } as never)).toThrow('Invalid map state');
    expect(readStopBaysState({ mapSize: 0 } as never)).toBeNull();

    const placed = placeStop(state, {
      kind: 'truck_stop',
      tile: { x: 5, y: 5 },
      orientation: 1,
      bays: 3,
      name: 'Hub 1',
      industryId: 2,
    });
    expect(placed.ok).toBe(true);
    const other = placeStop(state, { kind: 'truck_stop', tile: { x: 8, y: 5 }, orientation: 1 });
    expect(other.ok).toBe(true);
    const read = readStopBaysState(state)!;
    expect(read.stops.map((stop) => stop.id)).toEqual([1, 2]);
    expect(Object.isFrozen(read)).toBe(true);
    expect(Object.isFrozen(read.stops)).toBe(true);
    expect(Object.isFrozen(read.stops[0])).toBe(true);
    expect(Object.isFrozen(read.stops[0]!.tile)).toBe(true);
    expect(Object.isFrozen(read.stops[0]!.tiles)).toBe(true);
    expect(Object.isFrozen(read.stops[0]!.tiles[0])).toBe(true);
    expect(read.stops[0]!.tiles[0]).not.toBe(state.stopBays!.stops[0]!.tiles[0]);
    expect(serializeStopBaysState(state.stopBays!)).toBe(JSON.stringify(state.stopBays));
    expect(parseStopBaysState(serializeStopBaysState(state.stopBays!), 12)).toEqual(state.stopBays);
    expect(parseStopBaysState('not json', 12)).toBeNull();
    expect(parseStopBaysState(JSON.stringify({ version: 1, stops: 'bad' }), 12)).toBeNull();
    expect(parseStopBaysState(JSON.stringify(state.stopBays), 0)).toBeNull();

    expect(setStopBaysState(state, { version: 1, stops: 'no' })).toEqual({
      ok: false,
      error: 'Invalid stop bays state.',
    });
    expect(setStopBaysState(state, { version: 2, stops: [] })).toEqual({
      ok: false,
      error: 'Invalid stop bays state.',
    });
    expect(setStopBaysState({ mapSize: 0 } as never, { version: 1, stops: [] })).toEqual({
      ok: false,
      error: 'Invalid map state.',
    });
    expect(setStopBaysState(state, state.stopBays)).toEqual({ ok: true });

    const validRecord = state.stopBays!.stops[0]!;
    expect(isStopBayRecord(validRecord)).toBe(true);
    expect(isStopBayRecord(validRecord, 12)).toBe(true);
    expect(isStopBayRecord(validRecord, 4)).toBe(false);
    expect(isStopBayRecord({ ...validRecord, bays: 0 })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, bays: 5 })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, entry: { x: 9, y: 9 } })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, exit: { x: 5, y: 5 } })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, tile: { x: 5.5, y: 5 } })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, name: '' })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, name: 'x'.repeat(81) })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, kind: 'magic' })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, orientation: 4 })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, id: 0 })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, industryId: 0 })).toBe(false);
    expect(isStopBayRecord({ ...validRecord, industryId: null })).toBe(true);
    expect(isStopBayRecord({ ...validRecord, extra: true })).toBe(true);

    // Sanitize drops corrupt, overlapping and duplicate-id records; valid ones sort by id.
    const recordA = JSON.parse(JSON.stringify(validRecord)) as StopBayRecord;
    const recordB = JSON.parse(JSON.stringify(other.stop!)) as StopBayRecord;
    const overlapping = { ...JSON.parse(JSON.stringify(recordA)), id: 3, name: 'Overlap' };
    const corrupt = { ...JSON.parse(JSON.stringify(recordA)), id: 4, entry: { x: 9, y: 9 } };
    const outOfBounds = {
      ...JSON.parse(JSON.stringify(recordA)),
      id: 5,
      tile: { x: 99, y: 99 },
      tiles: [{ x: 99, y: 99 }],
      entry: { x: 100, y: 99 },
      exit: { x: 98, y: 99 },
    };
    const duplicateId = { ...JSON.parse(JSON.stringify(recordB)), id: 1 };
    const sanitized = sanitizeStopBaysState(
      { version: 1, stops: [recordB, recordA, overlapping, corrupt, outOfBounds, duplicateId] },
      12,
    );
    expect(sanitized).not.toBeNull();
    expect(sanitized!.stops.map((stop) => stop.id)).toEqual([1, 2]);
    expect(sanitized!.stops[0]).toEqual(recordA);
    expect(sanitized!.stops[1]).toEqual(recordB);
    expect(sanitizeStopBaysState({ version: 1, stops: [] }, 0)).toBeNull();
    expect(sanitizeStopBaysState(null, 12)).toBeNull();
    expect(sanitizeStopBaysState({ version: 2, stops: [] }, 12)).toBeNull();
    expect(isStopBaysState(sanitized, 12)).toBe(true);
    expect(isStopBaysState({ version: 1, stops: [recordA, overlapping] }, 12)).toBe(false);
    expect(JSON.parse(JSON.stringify(state.stopBays))).toEqual(state.stopBays);
  });

  test('bay rules cover all four stop kinds and convert to fleet stops for catchment', () => {
    const state = makeState(16);
    setWater(state, 12, 3);
    const truck = placeStop(state, {
      kind: 'truck_stop',
      tile: { x: 6, y: 8 },
      orientation: 0,
      bays: 2,
    });
    const rail = placeStop(
      state,
      { kind: 'rail_station', tile: { x: 3, y: 3 }, orientation: 1, bays: 3 },
      { trackTiles: [{ x: 4, y: 3 }] },
    );
    const dock = placeStop(state, {
      kind: 'dock',
      tile: { x: 11, y: 3 },
      orientation: 1,
      bays: 2,
    });
    const airport = placeStop(state, {
      kind: 'airport',
      tile: { x: 9, y: 10 },
      orientation: 1,
      bays: 4,
    });
    expect([truck.ok, rail.ok, dock.ok, airport.ok]).toEqual([true, true, true, true]);
    expect(state.stopBays!.stops.map((stop) => stop.kind)).toEqual([
      'truck_stop',
      'rail_station',
      'dock',
      'airport',
    ]);
    expect(state.stopBays!.stops.map((stop) => stop.entry)).toEqual([
      { x: 6, y: 7 },
      { x: 4, y: 4 },
      { x: 12, y: 3 },
      { x: 11, y: 10 },
    ]);
    expect(state.stopBays!.stops.map((stop) => stop.exit)).toEqual([
      { x: 6, y: 9 },
      { x: 4, y: 2 },
      { x: 12, y: 3 },
      { x: 7, y: 10 },
    ]);

    const world = { mapSize: state.mapSize, roads: state.roads };
    for (const record of state.stopBays!.stops) {
      const fleetStop = toFleetStop(record);
      const stats = getStopBayStats(record.bays);
      expect(fleetStop.kind).toBe(record.kind);
      expect(fleetStop.bays).toBe(record.bays);
      expect(catchmentRadiusOf(fleetStop, world)).toBe(stats.catchmentRadius);
      expect(fleetStop.tiles.length).toBe(STOP_KIND_DEFS[record.kind].footprintTileCount);
    }
    const catchments = state.stopBays!.stops.map((record) =>
      computeCatchment(toFleetStop(record), world),
    );
    expect(catchments.map((c) => [c.kind, c.bays, c.radius, c.roadReach])).toEqual([
      ['truck_stop', 2, 5, 10],
      ['rail_station', 3, 6, 12],
      ['dock', 2, 5, 10],
      ['airport', 4, 7, 14],
    ]);
  });

  test('saveGame and loadGame round-trip bay state on a live game', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(2024);
      const anchor = findVerticalFreeLand(sim);
      const placed = placeStop(
        sim.state,
        {
          kind: 'truck_stop',
          tile: anchor,
          orientation: 0,
          bays: 3,
          name: 'Save Test Terminal',
        },
      );
      expect(placed.ok).toBe(true);
      if (!placed.ok || !placed.stop) throw new Error('Placement failed');
      const stopId = placed.stop.id;
      const added = addStopBay(sim.state, stopId);
      expect(added.ok).toBe(true);
      expect(added.stop).toMatchObject({ id: stopId, bays: 4 });
      expect(sim.state.stopBays!.stops).toHaveLength(1);
      expect(sim.state.stopBays!.stops[0]).toMatchObject({
        id: stopId,
        kind: 'truck_stop',
        name: 'Save Test Terminal',
        bays: 4,
        industryId: null,
      });
      const savedRecord = JSON.parse(JSON.stringify(sim.state.stopBays!.stops[0])) as StopBayRecord;

      expect(saveGame(sim.state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const loadedState = loaded.state;
      expect(loadedState.stopBays).toEqual(sim.state.stopBays);
      expect(readStopBaysState(loadedState)).toEqual(readStopBaysState(sim.state));
      const loadedStop = getStopById(loadedState, stopId);
      expect(loadedStop).toEqual(savedRecord);
      expect(loadedStop).toMatchObject({
        bays: 4,
        entry: { x: anchor.x, y: anchor.y - 1 },
        exit: { x: anchor.x, y: anchor.y + 1 },
      });
      expect(Object.isFrozen(loadedStop)).toBe(true);
      expect(getStopBayStats(loadedStop!.bays)).toEqual({
        bays: 4,
        capacity: 40,
        catchmentRadius: 7,
        roadReach: 14,
      });
      expect(getStopAt(loadedState, anchor.x, anchor.y)?.id).toBe(stopId);
      expect(loadedState.nextId).toBe(sim.state.nextId);
      expect(loadedState.vehicles).toEqual(sim.state.vehicles);
      expect(loadedState.industries).toEqual(sim.state.industries);

      // The loaded save can add a bay (max check), remove the stop and place again.
      expect(addStopBay(loadedState, stopId).error).toContain('maximum of 4 bays');
      const removed = removeStopAt(loadedState, anchor.x, anchor.y);
      expect(removed.ok).toBe(true);
      expect(removed.removed?.bays).toBe(4);
      expect(loadedState.stopBays).toEqual({ version: 1, stops: [] });
      const rebuilt = placeStop(loadedState, {
        kind: 'truck_stop',
        tile: anchor,
        orientation: 0,
        bays: 2,
      });
      expect(rebuilt.ok).toBe(true);
      expect(rebuilt.stop!.id).toBeGreaterThan(stopId);
      expect(loadedState.stopBays!.stops).toHaveLength(1);
      expect(STORAGE_KEY_EXISTS()).toBe(true);
    } finally {
      storage.restore();
    }
  });
});

function isInstanceStopLayout(length: number, expected: number): boolean {
  return length === expected;
}

function catchmentRadiusOf(stop: Parameters<typeof computeCatchment>[0], world: Parameters<typeof computeCatchment>[1]): number {
  return computeCatchment(stop, world).radius;
}

function STORAGE_KEY_EXISTS(): boolean {
  return typeof localStorage !== 'undefined' && localStorage.getItem(`tycoon3d.save.v${SAVE_VERSION}`) !== null;
}
