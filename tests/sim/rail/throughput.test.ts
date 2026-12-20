import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { buildRailLine, buildRailTile, getRailGraph, type RailGraph } from '../../../src/sim/rail/graph';
import { findTrainPath } from '../../../src/sim/rail/path';
import { RailReservationQueue } from '../../../src/sim/rail/reservations';
import { buildRailSignal } from '../../../src/sim/rail/signals';
import {
  buildRailStation,
  listRailStations,
  type RailStationRecord,
} from '../../../src/sim/rail/stations';
import type { GameState, TileCoord } from '../../../src/sim/types';

// QA-050 rail throughput probe.
//
// Builds a headless rail network on a flat map and runs it for one game year:
// - a main line on row y=10 split into two signal blocks by one signal at (15, 10);
// - a Y junction at (12, 10): west arm, east arm and a north branch from (12, 4);
// - a 1-bay terminus at the west dead end (entry (2, 10), no track west of it);
// - a 2-bay through station on the east arm (entry (17, 10), exit (19, 10),
//   track continues on both sides).
//
// Trains leave the north branch, take the junction to one of the two stations,
// reserve tiles through RailReservationQueue (RD-030), and enter a station bay
// queue on arrival. Station bays serve trains for a fixed dwell time. The probe
// reports trains served per game day and cargo units moved per game day, so the
// station sizes and signalling layout give a repeatable baseline for G4 and G10.

const MAP_SIZE = 24;
const TRACK_Y = 10;
const JUNCTION: TileCoord = { x: 12, y: TRACK_Y };
const ORIGIN: TileCoord = { x: 12, y: 4 };
const SIGNAL_TILE: TileCoord = { x: 15, y: TRACK_Y };
const TERMINUS_ANCHOR: TileCoord = { x: 3, y: TRACK_Y - 1 };
const THROUGH_ANCHOR: TileCoord = { x: 18, y: TRACK_Y - 1 };

const GAME_DAYS = 365;
const TICKS_PER_DAY = SETTINGS.ticksPerDay;
const GAME_YEAR_TICKS = GAME_DAYS * TICKS_PER_DAY;

const TICKS_PER_TILE = 2;
const DISPATCH_INTERVAL_TICKS = 30;
const SERVICE_TICKS = 160;
const MIN_CARGO = 80;
const MAX_CARGO = 160;

export type StationKind = 'terminus' | 'through';

export interface StationThroughputReport {
  readonly name: string;
  readonly kind: StationKind;
  readonly bays: number;
  readonly entry: TileCoord;
  readonly exit: TileCoord;
  readonly trainsServed: number;
  readonly cargoMoved: number;
  readonly trainsPerGameDay: number;
  readonly cargoPerGameDay: number;
  readonly peakWaiting: number;
}

export interface RailThroughputReport {
  readonly seed: number;
  readonly days: number;
  readonly ticksPerDay: number;
  readonly ticks: number;
  readonly network: {
    readonly mapSize: number;
    readonly trackTiles: number;
    readonly blocks: number;
    readonly signals: number;
    readonly blockTileCounts: readonly number[];
    readonly junction: TileCoord;
    readonly junctionDegree: number;
  };
  readonly stations: {
    readonly terminus: StationThroughputReport;
    readonly through: StationThroughputReport;
  };
  readonly trainsDispatched: number;
  readonly trainsServed: number;
  readonly cargoMoved: number;
  readonly trainsPerGameDay: number;
  readonly cargoPerGameDay: number;
}

interface ProbeNetwork {
  readonly state: GameState;
  readonly graph: RailGraph;
  readonly terminus: Readonly<RailStationRecord>;
  readonly through: Readonly<RailStationRecord>;
}

interface Trip {
  readonly id: number;
  readonly target: StationKind;
  readonly cargo: number;
}

interface ActiveTrain {
  readonly trip: Trip;
  readonly path: readonly Readonly<TileCoord>[];
  index: number;
  moveTicks: number;
}

interface ServiceSlot {
  readonly trip: Trip;
  ticksLeft: number;
}

interface StationRuntime {
  readonly station: Readonly<RailStationRecord>;
  readonly kind: StationKind;
  readonly waiting: Trip[];
  readonly active: ServiceSlot[];
  trainsServed: number;
  cargoMoved: number;
  peakWaiting: number;
}

function makeState(size: number): GameState {
  return {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 1_000_000,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

function must(ok: boolean, error: string | undefined, label: string): void {
  if (!ok) throw new Error(`${label}: ${error ?? 'failed'}`);
}

function buildProbeNetwork(): ProbeNetwork {
  const state = makeState(MAP_SIZE);
  must(buildRailLine(state, { x: 2, y: TRACK_Y }, { x: 11, y: TRACK_Y }).ok, undefined, 'west arm');
  must(buildRailLine(state, { x: 13, y: TRACK_Y }, { x: 22, y: TRACK_Y }).ok, undefined, 'east arm');
  must(buildRailLine(state, ORIGIN, { x: 12, y: TRACK_Y - 1 }).ok, undefined, 'north branch');
  must(buildRailTile(state, JUNCTION.x, JUNCTION.y).ok, undefined, 'Y junction');

  const terminusResult = buildRailStation(state, {
    tile: TERMINUS_ANCHOR,
    orientation: 2,
    bays: 1,
    name: 'West Terminus',
  });
  must(terminusResult.ok, terminusResult.error, '1-bay terminus');
  const throughResult = buildRailStation(state, {
    tile: THROUGH_ANCHOR,
    orientation: 2,
    bays: 2,
    name: 'East Through',
  });
  must(throughResult.ok, throughResult.error, '2-bay through station');

  const signal = buildRailSignal(state, SIGNAL_TILE.x, SIGNAL_TILE.y, 'east', false);
  must(signal.ok, signal.error, 'block signal');

  const stations = listRailStations(state);
  const terminus = stations.find((station) => station.bays === 1);
  const through = stations.find((station) => station.bays === 2);
  if (!terminus || !through) throw new Error('Probe stations were not recorded.');
  return { state, graph: getRailGraph(state), terminus, through };
}

function tileKey(tile: Readonly<TileCoord>): string {
  return `${tile.x},${tile.y}`;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function cargoFor(random: () => number): number {
  return MIN_CARGO + Math.floor(random() * (MAX_CARGO - MIN_CARGO + 1));
}

function stationReport(runtime: StationRuntime): StationThroughputReport {
  return {
    name: runtime.station.name,
    kind: runtime.kind,
    bays: runtime.station.bays,
    entry: { x: runtime.station.entry.x, y: runtime.station.entry.y },
    exit: { x: runtime.station.exit.x, y: runtime.station.exit.y },
    trainsServed: runtime.trainsServed,
    cargoMoved: runtime.cargoMoved,
    trainsPerGameDay: round3(runtime.trainsServed / GAME_DAYS),
    cargoPerGameDay: round3(runtime.cargoMoved / GAME_DAYS),
    peakWaiting: runtime.peakWaiting,
  };
}

export function runRailThroughputProbe(seed: number): RailThroughputReport {
  const { graph, terminus, through } = buildProbeNetwork();
  const queue = new RailReservationQueue();
  const random = mulberry32(seed);
  const active: ActiveTrain[] = [];

  const terminusRuntime: StationRuntime = {
    station: terminus,
    kind: 'terminus',
    waiting: [],
    active: [],
    trainsServed: 0,
    cargoMoved: 0,
    peakWaiting: 0,
  };
  const throughRuntime: StationRuntime = {
    station: through,
    kind: 'through',
    waiting: [],
    active: [],
    trainsServed: 0,
    cargoMoved: 0,
    peakWaiting: 0,
  };
  const stations: Record<StationKind, StationRuntime> = {
    terminus: terminusRuntime,
    through: throughRuntime,
  };
  const stationEntries: Record<StationKind, Readonly<TileCoord>> = {
    terminus: terminus.entry,
    through: through.entry,
  };

  let nextTrainId = 1;
  let trainsDispatched = 0;
  let nextDispatchTick = 0;

  const tryLaunch = (trip: Trip): boolean => {
    const path = findTrainPath(graph, ORIGIN, stationEntries[trip.target], {
      reservations: queue.table,
      trainId: trip.id,
    });
    if (!path) return false;
    const requested = queue.request(trip.id, path);
    if (requested.status !== 'reserved') {
      queue.cancelWaiting(trip.id);
      return false;
    }
    active.push({ trip, path: path.path, index: 0, moveTicks: 0 });
    return true;
  };

  const moveActiveTrains = (): void => {
    for (let i = active.length - 1; i >= 0; i--) {
      const train = active[i]!;
      train.moveTicks += 1;
      if (train.moveTicks < TICKS_PER_TILE) continue;
      train.moveTicks = 0;

      const nextIndex = train.index + 1;
      if (nextIndex >= train.path.length) {
        queue.release(train.trip.id);
        stations[train.trip.target].waiting.push(train.trip);
        active.splice(i, 1);
        continue;
      }
      const leftTile = train.path[train.index]!;
      queue.releaseTiles(train.trip.id, [leftTile]);
      train.index = nextIndex;
      if (nextIndex === train.path.length - 1) {
        // Reached the station entry tile: leave the running line and join the bay queue.
        queue.release(train.trip.id);
        stations[train.trip.target].waiting.push(train.trip);
        active.splice(i, 1);
      }
    }
  };

  const serveStations = (): void => {
    for (const runtime of [terminusRuntime, throughRuntime]) {
      while (runtime.active.length < runtime.station.bays && runtime.waiting.length > 0) {
        const trip = runtime.waiting.shift()!;
        runtime.active.push({ trip, ticksLeft: SERVICE_TICKS });
      }
      runtime.peakWaiting = Math.max(
        runtime.peakWaiting,
        runtime.waiting.length + runtime.active.length,
      );
      for (let i = runtime.active.length - 1; i >= 0; i--) {
        const slot = runtime.active[i]!;
        slot.ticksLeft -= 1;
        if (slot.ticksLeft > 0) continue;
        runtime.trainsServed += 1;
        runtime.cargoMoved += slot.trip.cargo;
        runtime.active.splice(i, 1);
      }
    }
  };

  for (let tick = 0; tick < GAME_YEAR_TICKS; tick++) {
    if (tick >= nextDispatchTick) {
      const target: StationKind = trainsDispatched % 2 === 0 ? 'terminus' : 'through';
      const trip: Trip = { id: nextTrainId++, target, cargo: cargoFor(random) };
      if (tryLaunch(trip)) {
        trainsDispatched += 1;
        nextDispatchTick = tick + DISPATCH_INTERVAL_TICKS;
      } else {
        nextTrainId -= 1;
      }
    }
    moveActiveTrains();
    serveStations();
  }

  const junctionIndex = JUNCTION.y * MAP_SIZE + JUNCTION.x;
  const terminusReport = stationReport(terminusRuntime);
  const throughReport = stationReport(throughRuntime);
  const trainsServed = terminusReport.trainsServed + throughReport.trainsServed;
  const cargoMoved = terminusReport.cargoMoved + throughReport.cargoMoved;

  return {
    seed,
    days: GAME_DAYS,
    ticksPerDay: TICKS_PER_DAY,
    ticks: GAME_YEAR_TICKS,
    network: {
      mapSize: MAP_SIZE,
      trackTiles: graph.tiles.length,
      blocks: graph.blocks.length,
      signals: graph.signals.length,
      blockTileCounts: graph.blocks.map((block) => block.tiles.length),
      junction: { x: JUNCTION.x, y: JUNCTION.y },
      junctionDegree: graph.neighbors(junctionIndex).length,
    },
    stations: { terminus: terminusReport, through: throughReport },
    trainsDispatched,
    trainsServed,
    cargoMoved,
    trainsPerGameDay: round3(trainsServed / GAME_DAYS),
    cargoPerGameDay: round3(cargoMoved / GAME_DAYS),
  };
}

const PROBE_SEED = 50050;

describe('QA-050 rail throughput probe', () => {
  test('builds two signal blocks, a Y junction, a 1-bay terminus and a 2-bay through station', () => {
    const { graph, terminus, through } = buildProbeNetwork();

    // One two-way signal splits the connected line into two signal blocks.
    expect(graph.signals).toHaveLength(1);
    expect(graph.signals[0]).toEqual({ x: 15, y: 10, dir: 'east', oneWay: false });
    expect(graph.blocks).toHaveLength(2);
    expect(graph.blockAt(terminus.entry.x, terminus.entry.y)).not.toBe(
      graph.blockAt(through.entry.x, through.entry.y),
    );

    // The three arms meet at the Y junction.
    const junctionIndex = JUNCTION.y * MAP_SIZE + JUNCTION.x;
    expect(graph.neighbors(junctionIndex)).toHaveLength(3);
    expect(graph.hasRail(JUNCTION.x - 1, JUNCTION.y)).toBe(true);
    expect(graph.hasRail(JUNCTION.x + 1, JUNCTION.y)).toBe(true);
    expect(graph.hasRail(JUNCTION.x, JUNCTION.y - 1)).toBe(true);

    // The terminus is a 1-bay dead end; the through station has 2 bays and track on both sides.
    expect(terminus.bays).toBe(1);
    expect(terminus.entry).toEqual({ x: 2, y: 10 });
    expect(graph.hasRail(terminus.entry.x - 1, terminus.entry.y)).toBe(false);
    expect(graph.hasRail(terminus.exit.x, terminus.exit.y)).toBe(true);

    expect(through.bays).toBe(2);
    expect(through.entry).toEqual({ x: 17, y: 10 });
    expect(through.exit).toEqual({ x: 19, y: 10 });
    expect(graph.hasRail(through.entry.x, through.entry.y)).toBe(true);
    expect(graph.hasRail(through.exit.x, through.exit.y)).toBe(true);
    expect(graph.hasRail(through.exit.x + 1, through.exit.y)).toBe(true);

    // A through-station path crosses the signal boundary and stays deterministic.
    const path = findTrainPath(graph, ORIGIN, through.entry);
    expect(path).not.toBeNull();
    expect(path!.path[0]).toEqual(ORIGIN);
    expect(path!.path[path!.path.length - 1]).toEqual(through.entry);
    const blockIds = new Set(path!.path.map((tile) => graph.blockAt(tile.x, tile.y)));
    expect(blockIds.size).toBe(2);
  });

  test('runs one game year deterministically and the 2-bay station moves more cargo', () => {
    const first = runRailThroughputProbe(PROBE_SEED);
    const second = runRailThroughputProbe(PROBE_SEED);

    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(first.seed).toBe(PROBE_SEED);
    expect(first.days).toBe(365);
    expect(first.ticksPerDay).toBe(TICKS_PER_DAY);
    expect(first.ticks).toBe(365 * TICKS_PER_DAY);
    expect(first.network.blocks).toBe(2);
    expect(first.network.signals).toBe(1);
    expect(first.network.junctionDegree).toBe(3);

    expect(first.stations.terminus.kind).toBe('terminus');
    expect(first.stations.terminus.bays).toBe(1);
    expect(first.stations.through.kind).toBe('through');
    expect(first.stations.through.bays).toBe(2);

    expect(first.trainsServed).toBeGreaterThan(0);
    expect(first.cargoMoved).toBeGreaterThan(0);
    expect(first.trainsPerGameDay).toBeGreaterThan(0);
    expect(first.cargoPerGameDay).toBeGreaterThan(0);
    expect(first.trainsDispatched).toBeGreaterThanOrEqual(first.trainsServed);

    expect(first.stations.terminus.trainsServed).toBeGreaterThan(0);
    expect(first.stations.through.trainsServed).toBeGreaterThan(
      first.stations.terminus.trainsServed,
    );
    expect(first.stations.through.cargoMoved).toBeGreaterThan(
      first.stations.terminus.cargoMoved,
    );
    expect(first.stations.through.trainsPerGameDay).toBeGreaterThan(
      first.stations.terminus.trainsPerGameDay,
    );
    expect(first.stations.through.cargoPerGameDay).toBeGreaterThan(
      first.stations.terminus.cargoPerGameDay,
    );
    expect(first.trainsServed).toBe(
      first.stations.terminus.trainsServed + first.stations.through.trainsServed,
    );
    expect(first.cargoMoved).toBe(
      first.stations.terminus.cargoMoved + first.stations.through.cargoMoved,
    );

    console.log(`QA-050 rail throughput baseline: ${JSON.stringify(first)}`);
  });
});
