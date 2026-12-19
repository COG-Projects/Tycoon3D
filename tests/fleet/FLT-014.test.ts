import { describe, expect, test } from 'bun:test';
import {
  FLEET_VEHICLE_REGISTRY,
  buyVehicle,
  cloneVehicle,
  sellVehicle,
  type VehicleActionOptions,
} from '../../src/sim/fleet/actions';
import { replaceVehicle, type AutoReplaceOptions } from '../../src/sim/fleet/autoReplace';
import { listFleetAlerts, summarizeFleet, summarizeRoutes } from '../../src/sim/fleet/summary';
import type { Depot } from '../../src/sim/fleet/types';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

// FLT-014 fleet action performance test (FLT-015 amendment: mixed fleet and train units).
//
// Measures buy, sell, clone, replace and list actions on a fleet of 120 trucks plus 10
// train consists (loco + 3 wagons each). The test reports p50, p95 and max for each action
// and checks finite ordering invariants plus a generous stall ceiling. The strict 16 ms
// frame budget is enforced by the perf benchmarks (scripts/benchmark.ts, scripts/perf.ts),
// not by the shared gate: a busy machine must not fail unit tests.

const SEED = 31337;
const FRAME_BUDGET_MS = 16;
// Catastrophe guard only: far above real action times, catches a hang or extreme stall.
const TIMING_STALL_CEILING_MS = 500;
const TRUCK_COUNT = 120;
const TRAIN_COUNT = 10;
const WAGON_TYPES = ['open_wagon', 'van_wagon', 'tank_wagon'] as const;

const ROAD_DEPOT: Depot = {
  id: 9001,
  kind: 'road_depot',
  tile: { x: 4, y: 4 },
  orientation: 0,
  tiles: [{ x: 4, y: 4 }],
};
const RAIL_DEPOT: Depot = {
  id: 9002,
  kind: 'rail_depot',
  tile: { x: 8, y: 4 },
  orientation: 0,
  tiles: [{ x: 8, y: 4 }],
};
const DEPOTS: readonly Depot[] = [ROAD_DEPOT, RAIL_DEPOT];
const ACTION_OPTIONS: VehicleActionOptions = { registry: FLEET_VEHICLE_REGISTRY, fleetDepots: DEPOTS };
const REPLACE_OPTIONS: AutoReplaceOptions = { registry: FLEET_VEHICLE_REGISTRY, fleetDepots: DEPOTS, depotBays: 500 };

interface TimingSummary {
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

interface ActionReport {
  readonly buy: TimingSummary;
  readonly list: TimingSummary;
  readonly sell: TimingSummary;
  readonly replace: TimingSummary;
  readonly clone: TimingSummary;
  readonly trainReplace: TimingSummary;
  readonly report: string;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? 0;
}

function summarize(durations: readonly number[]): TimingSummary {
  const sorted = [...durations].sort((a, b) => a - b);
  let total = 0;
  for (const duration of durations) total += duration;
  return {
    samples: durations.length,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: durations.length > 0 ? total / durations.length : 0,
  };
}

function measure(run: () => void): number {
  const started = performance.now();
  run();
  return performance.now() - started;
}

function makeGame(): GameState {
  const sim = Simulation.newGame(SEED);
  const state = JSON.parse(JSON.stringify(sim.state)) as GameState;
  state.money = 50_000_000;
  return state;
}

function runActionBenchmark(): ActionReport {
  const state = makeGame();
  const buyDurations: number[] = [];
  const truckIds: number[] = [];
  const trainIds: number[] = [];

  // Buy 120 trucks.
  for (let index = 0; index < TRUCK_COUNT; index++) {
    let vehicleId = 0;
    buyDurations.push(
      measure(() => {
        const result = buyVehicle(
          state,
          { transport: 'truck', typeId: 'small_truck', depotId: ROAD_DEPOT.id, name: `Perf Truck ${index + 1}` },
          ACTION_OPTIONS,
        );
        if (!result.ok || !result.vehicle) throw new Error(`Truck buy failed: ${result.error}`);
        vehicleId = result.vehicle.id;
      }),
    );
    truckIds.push(vehicleId);
  }

  // Buy 10 train consists with three wagons each.
  for (let index = 0; index < TRAIN_COUNT; index++) {
    let vehicleId = 0;
    buyDurations.push(
      measure(() => {
        const result = buyVehicle(
          state,
          {
            transport: 'train',
            typeId: 'yard_shunter',
            wagonTypeIds: [...WAGON_TYPES],
            depotId: RAIL_DEPOT.id,
            name: `Perf Train ${index + 1}`,
          },
          ACTION_OPTIONS,
        );
        if (!result.ok || !result.vehicle) throw new Error(`Train buy failed: ${result.error}`);
        vehicleId = result.vehicle.id;
      }),
    );
    trainIds.push(vehicleId);
  }

  // List actions: fleet summary, alerts and route summaries over the whole fleet.
  const listDurations: number[] = [];
  for (let index = 0; index < 60; index++) {
    listDurations.push(
      measure(() => {
        const summary = summarizeFleet(state);
        const alerts = listFleetAlerts(state);
        const routes = summarizeRoutes(state);
        if (summary.totalVehicles !== TRUCK_COUNT + TRAIN_COUNT) throw new Error('Fleet summary count mismatch.');
        if (alerts.length !== 0) throw new Error('Unexpected fleet alerts.');
        if (routes.length !== 0) throw new Error('Unexpected route summaries.');
      }),
    );
  }

  // Clone 10 trucks.
  const cloneDurations: number[] = [];
  for (let index = 0; index < 10; index++) {
    const sourceId = truckIds[index]!;
    cloneDurations.push(
      measure(() => {
        const result = cloneVehicle(
          state,
          { vehicleId: sourceId, depotId: ROAD_DEPOT.id, name: `Perf Clone ${index + 1}` },
          ACTION_OPTIONS,
        );
        if (!result.ok || !result.vehicle) throw new Error(`Clone failed: ${result.error}`);
      }),
    );
  }

  // Sell 20 trucks.
  const sellDurations: number[] = [];
  for (let index = 0; index < 20; index++) {
    const vehicleId = truckIds[TRUCK_COUNT - 1 - index]!;
    sellDurations.push(
      measure(() => {
        const result = sellVehicle(state, { vehicleId, depotId: ROAD_DEPOT.id }, ACTION_OPTIONS);
        if (!result.ok) throw new Error(`Sell failed: ${result.error}`);
      }),
    );
  }

  // Replace 20 trucks with a city van (whole vehicle replacement).
  const replaceDurations: number[] = [];
  for (let index = 0; index < 20; index++) {
    const vehicleId = truckIds[index]!;
    replaceDurations.push(
      measure(() => {
        const result = replaceVehicle(
          state,
          { vehicleId, depotId: ROAD_DEPOT.id, target: { scope: 'vehicle', typeId: 'city_van' } },
          REPLACE_OPTIONS,
        );
        if (!result.ok) throw new Error(`Replace failed: ${result.error}`);
      }),
    );
  }

  // Train unit replacements: swap 5 locos and 5 wagons in place on the same vehicle.
  const trainReplaceDurations: number[] = [];
  for (let index = 0; index < 5; index++) {
    const vehicleId = trainIds[index]!;
    trainReplaceDurations.push(
      measure(() => {
        const result = replaceVehicle(
          state,
          { vehicleId, depotId: RAIL_DEPOT.id, target: { scope: 'loco', typeId: 'freight_hauler' } },
          REPLACE_OPTIONS,
        );
        if (!result.ok) throw new Error(`Loco replace failed: ${result.error}`);
      }),
    );
    trainReplaceDurations.push(
      measure(() => {
        const result = replaceVehicle(
          state,
          { vehicleId, depotId: RAIL_DEPOT.id, target: { scope: 'wagon', typeId: 'flat_wagon', wagonIndex: 0 } },
          REPLACE_OPTIONS,
        );
        if (!result.ok) throw new Error(`Wagon replace failed: ${result.error}`);
      }),
    );
  }

  const buy = summarize(buyDurations);
  const list = summarize(listDurations);
  const sell = summarize(sellDurations);
  const replace = summarize(replaceDurations);
  const clone = summarize(cloneDurations);
  const trainReplace = summarize(trainReplaceDurations);
  const report =
    `FLT-014 fleet action report: ${TRUCK_COUNT} trucks + ${TRAIN_COUNT} train consists (${WAGON_TYPES.length} wagons each), ` +
    `${state.vehicles.length} vehicles after actions; frame budget ${FRAME_BUDGET_MS} ms; ` +
    `buy p50 ${buy.p50Ms.toFixed(3)} p95 ${buy.p95Ms.toFixed(3)} max ${buy.maxMs.toFixed(3)} ms; ` +
    `list p50 ${list.p50Ms.toFixed(3)} p95 ${list.p95Ms.toFixed(3)} max ${list.maxMs.toFixed(3)} ms; ` +
    `sell p50 ${sell.p50Ms.toFixed(3)} p95 ${sell.p95Ms.toFixed(3)} max ${sell.maxMs.toFixed(3)} ms; ` +
    `replace p50 ${replace.p50Ms.toFixed(3)} p95 ${replace.p95Ms.toFixed(3)} max ${replace.maxMs.toFixed(3)} ms; ` +
    `clone p50 ${clone.p50Ms.toFixed(3)} p95 ${clone.p95Ms.toFixed(3)} max ${clone.maxMs.toFixed(3)} ms; ` +
    `train unit replace p50 ${trainReplace.p50Ms.toFixed(3)} p95 ${trainReplace.p95Ms.toFixed(3)} max ${trainReplace.maxMs.toFixed(3)} ms.`;
  return { buy, list, sell, replace, clone, trainReplace, report };
}

describe('FLT-014 fleet action performance', () => {
  test('buy, sell, clone, replace and list measure finite action timings on a mixed fleet', () => {
    const result = runActionBenchmark();
    console.log(result.report);

    expect(result.buy.samples).toBe(TRUCK_COUNT + TRAIN_COUNT);
    expect(result.list.samples).toBe(60);
    expect(result.sell.samples).toBe(20);
    expect(result.replace.samples).toBe(20);
    expect(result.clone.samples).toBe(10);
    expect(result.trainReplace.samples).toBe(10);

    // Real action times depend on machine load, so check finite ordering invariants and a
    // generous stall ceiling instead of the 16 ms frame budget.
    for (const [label, timing] of [
      ['buy', result.buy],
      ['list', result.list],
      ['sell', result.sell],
      ['replace', result.replace],
      ['clone', result.clone],
      ['train replace', result.trainReplace],
    ] as const) {
      expect(Number.isFinite(timing.p50Ms), `${label} p50 finite`).toBe(true);
      expect(Number.isFinite(timing.p95Ms), `${label} p95 finite`).toBe(true);
      expect(Number.isFinite(timing.maxMs), `${label} max finite`).toBe(true);
      expect(Number.isFinite(timing.meanMs), `${label} mean finite`).toBe(true);
      expect(timing.p50Ms, `${label} p50`).toBeGreaterThanOrEqual(0);
      expect(timing.meanMs, `${label} mean`).toBeLessThanOrEqual(timing.maxMs + 1e-9);
      expect(timing.p50Ms, `${label} p50`).toBeLessThanOrEqual(timing.p95Ms);
      expect(timing.maxMs, `${label} max`).toBeGreaterThanOrEqual(timing.p95Ms);
      expect(timing.p95Ms, `${label} p95 stall ceiling`).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);
      expect(timing.maxMs, `${label} max stall ceiling`).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);
    }

    // The list action stays bounded by the stall ceiling (not the 16 ms frame budget).
    expect(result.list.maxMs, 'list max').toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);

    // Report includes p95 for list update and replace actions.
    expect(result.report).toContain('FLT-014 fleet action report');
    expect(result.report).toContain('list p50');
    expect(result.report).toContain('replace p50');
    expect(result.report).toContain('train unit replace');
    expect(result.report).toContain('frame budget 16 ms');
  }, 30000);
});
