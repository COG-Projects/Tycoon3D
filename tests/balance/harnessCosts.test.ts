import { describe, expect, test } from 'bun:test';
import {
  BALANCE_INFRASTRUCTURE,
  BALANCE_LANES,
  airportCostForClass,
  dockCostForDraft,
  findDominance,
  formatBalanceReport,
  infrastructureForUnits,
  measureRoute,
  runBalance,
} from '../../scripts/balance';
import { COSTS } from '../../src/data/costs';
import { AIRCRAFT_VEHICLE_TYPES } from '../../src/data/vehicles/aircraft';
import {
  BALANCE_LANES as VEHICLE_LANES,
  LIVE_BUILD_COSTS,
  VEHICLE_BALANCE_ROSTER,
  runVehicleBalance,
} from '../../src/data/vehicles/balance';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../src/data/vehicles/railRoster';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import { ALL_TRUCK_TYPES } from '../../src/data/vehicles/stage3';
import type { AirportClass, TransportKind, VehicleType } from '../../src/data/vehicles/types';
import { AIRPORT_KIND_DEFS } from '../../src/sim/air/airports';
import { RAIL_RULES, railTileCost } from '../../src/sim/rail/graph';
import { RAIL_STATION_RULES } from '../../src/sim/rail/stations';
import { DOCK_KIND_DEFS, type DockKind } from '../../src/sim/water/docks';

// ECO-016: the balance harness reads live build costs and real roster types, the
// 5-15 minute payback report uses buyable types, and no dominant vehicle is reported.

const LIVE_ROSTER: readonly VehicleType[] = [
  ...ALL_TRUCK_TYPES,
  ...RAIL_LOCO_TYPES,
  ...RAIL_WAGON_TYPES,
  ...AIRCRAFT_VEHICLE_TYPES,
  ...SHIP_VEHICLE_TYPES,
];
const LIVE_BY_KEY = new Map<string, VehicleType>(
  LIVE_ROSTER.map((type) => [`${type.transport}:${type.id}`, type]),
);
const REFERENCE_IDS = new Set(['balance_coaster', 'balance_feeder_plane']);

function rosterType(transport: TransportKind, id: string): VehicleType {
  const type = LIVE_BY_KEY.get(`${transport}:${id}`);
  if (!type) throw new Error(`Not a live roster type: ${transport}:${id}`);
  return type;
}

function liveInfrastructureCost(
  transport: TransportKind,
  units: readonly VehicleType[],
  distanceTiles: number,
): number {
  if (transport === 'truck') {
    return distanceTiles * COSTS.roadPerTile + 2 * COSTS.stationBuild;
  }
  if (transport === 'train') {
    return distanceTiles * RAIL_RULES.baseCost + 2 * RAIL_STATION_RULES.baseCost;
  }
  if (transport === 'boat') {
    const ship = units[0]!;
    if (ship.transport !== 'boat') throw new Error('Expected a boat unit.');
    return 2 * dockCostForDraft(ship.draft);
  }
  const plane = units[0]!;
  if (plane.transport !== 'plane') throw new Error('Expected a plane unit.');
  return 2 * airportCostForClass(plane.minAirport);
}

describe('ECO-016 balance harness live costs and rosters', () => {
  test('harness infrastructure reads live road, rail, dock and airport build costs', () => {
    // Truck lane uses the live road and truck stop prices.
    expect(BALANCE_INFRASTRUCTURE.truck.perTile).toBe(COSTS.roadPerTile);
    expect(BALANCE_INFRASTRUCTURE.truck.perStop).toBe(COSTS.stationBuild);

    // Train lane uses the live flat rail tile cost and one-bay rail station cost.
    expect(BALANCE_INFRASTRUCTURE.train.perTile).toBe(RAIL_RULES.baseCost);
    expect(BALANCE_INFRASTRUCTURE.train.perTile).toBe(railTileCost(0));
    expect(BALANCE_INFRASTRUCTURE.train.perTile).toBe(80);
    expect(BALANCE_INFRASTRUCTURE.train.perStop).toBe(RAIL_STATION_RULES.baseCost);
    expect(BALANCE_INFRASTRUCTURE.train.perStop).toBe(1_800);

    // Boat lane uses the live dock price for the ship draft (0, 1, 2).
    expect(BALANCE_INFRASTRUCTURE.boat.perTile).toBe(0);
    expect(BALANCE_INFRASTRUCTURE.boat.perStop).toBe(DOCK_KIND_DEFS.river_dock.baseCost);
    const dockKinds: readonly DockKind[] = ['river_dock', 'cargo_harbour', 'deep_port'];
    for (const [draft, kind] of dockKinds.entries()) {
      expect(dockCostForDraft(draft)).toBe(DOCK_KIND_DEFS[kind].baseCost);
    }
    expect([0, 1, 2].map((draft) => dockCostForDraft(draft))).toEqual([3_000, 14_000, 40_000]);

    // Plane lane uses the live airport price for the aircraft minimum airport class.
    expect(BALANCE_INFRASTRUCTURE.plane.perTile).toBe(0);
    expect(BALANCE_INFRASTRUCTURE.plane.perStop).toBe(AIRPORT_KIND_DEFS.airstrip.baseCost);
    for (const kind of ['airstrip', 'regional', 'international'] as readonly AirportClass[]) {
      expect(airportCostForClass(kind)).toBe(AIRPORT_KIND_DEFS[kind].baseCost);
    }
    expect(
      (['airstrip', 'regional', 'international'] as readonly AirportClass[]).map((kind) =>
        airportCostForClass(kind),
      ),
    ).toEqual([6_000, 18_000, 45_000]);

    // The pure-data vehicle balance table mirrors the same live prices.
    expect(LIVE_BUILD_COSTS.roadPerTile).toBe(COSTS.roadPerTile);
    expect(LIVE_BUILD_COSTS.roadStop).toBe(COSTS.stationBuild);
    expect(LIVE_BUILD_COSTS.railTrackPerTile).toBe(RAIL_RULES.baseCost);
    expect(LIVE_BUILD_COSTS.railStation).toBe(RAIL_STATION_RULES.baseCost);
    expect([...LIVE_BUILD_COSTS.dockByDraft]).toEqual([
      DOCK_KIND_DEFS.river_dock.baseCost,
      DOCK_KIND_DEFS.cargo_harbour.baseCost,
      DOCK_KIND_DEFS.deep_port.baseCost,
    ]);
    for (const kind of ['airstrip', 'regional', 'international'] as readonly AirportClass[]) {
      expect(LIVE_BUILD_COSTS.airportByKind[kind]).toBe(AIRPORT_KIND_DEFS[kind].baseCost);
    }
  });

  test('route infrastructure charges the dock or airport the chosen live type needs', () => {
    const barge = rosterType('boat', 'river_barge');
    const liner = rosterType('boat', 'e_container_liner');
    const hopper = rosterType('plane', 'sky_hopper');
    const jumbo = rosterType('plane', 'e_jumbo');
    const smallTruck = rosterType('truck', 'small_truck');
    const titan = rosterType('train', 'e_titan');
    const openWagon = rosterType('train', 'open_wagon');

    expect(infrastructureForUnits('boat', [barge])).toEqual({ perTile: 0, perStop: 3_000 });
    expect(infrastructureForUnits('boat', [liner])).toEqual({ perTile: 0, perStop: 40_000 });
    expect(infrastructureForUnits('plane', [hopper])).toEqual({ perTile: 0, perStop: 6_000 });
    expect(infrastructureForUnits('plane', [jumbo])).toEqual({ perTile: 0, perStop: 45_000 });
    expect(infrastructureForUnits('truck', [smallTruck])).toEqual({
      perTile: COSTS.roadPerTile,
      perStop: COSTS.stationBuild,
    });
    expect(infrastructureForUnits('train', [titan, openWagon])).toEqual({
      perTile: RAIL_RULES.baseCost,
      perStop: RAIL_STATION_RULES.baseCost,
    });

    // 95-tile water lane: a draft-2 container ship pays two deep ports ($80,000).
    const linerRoute = measureRoute({
      id: 'eco016_liner',
      transport: 'boat',
      units: [liner],
      cargoId: 'coal',
      distanceTiles: 95,
      supplyPerDay: 120,
    });
    expect(linerRoute.purchaseCost).toBe((liner as { purchaseCost: number }).purchaseCost);
    expect(linerRoute.infrastructureCost).toBe(80_000);
    expect(linerRoute.upfrontCost).toBe(linerRoute.purchaseCost + 80_000);

    // 90-tile air lane: an international wide-body pays two international airports.
    const jumboRoute = measureRoute({
      id: 'eco016_jumbo',
      transport: 'plane',
      units: [jumbo],
      cargoId: 'medicine',
      distanceTiles: 90,
      supplyPerDay: 2.5,
    });
    expect(jumboRoute.infrastructureCost).toBe(90_000);

    // 90-tile rail lane: flat track per tile plus two one-bay stations. A locomotive
    // alone carries nothing, so the consist includes open wagons.
    const titanRoute = measureRoute({
      id: 'eco016_titan',
      transport: 'train',
      units: [titan, ...Array.from({ length: 10 }, () => openWagon)],
      cargoId: 'coal',
      distanceTiles: 90,
      supplyPerDay: 5,
    });
    expect(titanRoute.infrastructureCost).toBe(90 * 80 + 2 * 1_800);
  });

  test('every lane row and winner uses real buyable roster types with live infrastructure', () => {
    const result = runBalance();
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.lanes.length).toBe(4);
    expect(result.dominance.dominant).toBeNull();
    expect(result.dominance.distinctWinners).toBeGreaterThanOrEqual(2);

    for (const lane of result.lanes) {
      expect(lane.targetPassed, `${lane.id} target`).toBe(true);
      expect(lane.winner).toBe(lane.expectedWinner);
      for (const row of lane.rows) {
        expect(row.vehicleIds.length).toBeGreaterThan(0);
        for (const id of row.vehicleIds) {
          expect(REFERENCE_IDS.has(id), `${row.id} reference id ${id}`).toBe(false);
          const type = rosterType(row.mode, id);
          expect(type.id).toBe(id);
          expect(type.transport).toBe(row.mode);
        }
        const units = row.vehicleIds.map((id) => rosterType(row.mode, id));
        expect(row.infrastructureCost).toBe(
          liveInfrastructureCost(row.mode, units, row.distanceTiles),
        );
        expect(row.upfrontCost).toBe(row.purchaseCost + row.infrastructureCost);
      }
      const winnerRow = lane.rows.find((row) => row.mode === lane.winner)!;
      expect(winnerRow, `${lane.id} winner row`).toBeDefined();
      expect(winnerRow.paybackWindow, `${lane.id} winner payback`).toBe('within');
      expect(winnerRow.paybackMinutes).not.toBeNull();
      expect(winnerRow.paybackMinutes!).toBeGreaterThanOrEqual(5);
      expect(winnerRow.paybackMinutes!).toBeLessThanOrEqual(15);
      expect(winnerRow.profitable).toBe(true);
      // The winner is a live roster type, not a hard-coded reference profile.
      expect(row_hasLiveWinner(winnerRow)).toBe(true);
    }

    // Named lane winners are real buyable types from the live rosters.
    const winnerIds = Object.fromEntries(
      result.lanes.map((lane) => [
        lane.id,
        [...new Set(lane.rows.find((row) => row.mode === lane.winner)!.vehicleIds)],
      ]),
    );
    expect(winnerIds.short_haul).toEqual(['small_truck']);
    expect(winnerIds.long_rail_bulk).toEqual(['e_titan', 'open_wagon']);
    expect(winnerIds.long_water_bulk).toEqual(['coastal_coaster']);
    expect(winnerIds.long_air_urgent).toEqual(['freight_jet']);

    // No reference profile appears anywhere in the lane specs or the report.
    const specs = JSON.stringify(BALANCE_LANES);
    expect(specs).not.toContain('balance_coaster');
    expect(specs).not.toContain('balance_feeder_plane');
    const report = formatBalanceReport(result);
    expect(report).not.toContain('balance_coaster');
    expect(report).not.toContain('balance_feeder_plane');
    expect(report).toContain('Dominant vehicle: none');
    expect(report).toContain('Failures: none');
  });

  test('vehicle balance pass uses live costs and reports no dominant vehicle', () => {
    const result = runVehicleBalance();
    expect(result.failures).toEqual([]);
    expect(result.rows.length).toBe(VEHICLE_BALANCE_ROSTER.length);
    expect(result.rows.length).toBe(78);

    for (const row of result.rows) {
      const type = LIVE_BY_KEY.get(`${row.transport}:${row.id}`);
      expect(type, `${row.transport}:${row.id} live`).toBeDefined();
      expect(type!.name).toBe(row.name);
      const lane = VEHICLE_LANES[row.transport];
      expect(row.infrastructureCost).toBe(liveInfrastructureCost(row.transport, [type!], lane.distanceTiles));
      expect(row.upfrontCost).toBe(row.purchaseCost + row.infrastructureCost);
      expect(row.paybackWindow === 'within' || row.paybackWindow === 'below', `${row.id} window`).toBe(
        true,
      );
    }

    // Era 1 mode split winners match each lane's mode; era 1 rows are live types.
    expect(result.laneWinners.truck?.transport).toBe('truck');
    expect(result.laneWinners.train?.transport).toBe('train');
    expect(result.laneWinners.boat?.transport).toBe('boat');
    expect(result.laneWinners.plane?.transport).toBe('plane');
    for (const winner of [...Object.values(result.laneWinners), ...Object.values(result.dominanceWinners)]) {
      expect(winner).not.toBeNull();
      expect(LIVE_BY_KEY.has(`${winner!.transport}:${winner!.vehicleId}`)).toBe(true);
    }

    // All-era lane winners exist and no single type wins every lane.
    const winners = Object.values(result.dominanceWinners).map((winner) => winner?.vehicleId ?? null);
    expect(winners.every((id) => typeof id === 'string')).toBe(true);
    expect(new Set(winners).size).toBeGreaterThanOrEqual(2);
    expect(result.dominanceWinners.truck?.vehicleId).not.toBe(result.dominanceWinners.train?.vehicleId);
    expect(result.dominanceWinners.boat?.vehicleId).not.toBe(result.dominanceWinners.plane?.vehicleId);
    expect(result.report).toContain('failures 0');

    // The harness dominance summary uses the same all-era winners.
    const dominance = findDominance();
    expect(dominance.distinctWinners).toBe(new Set(winners).size);
    expect(dominance.dominant).toBeNull();
    expect(dominance.winners.truck).toBe(result.dominanceWinners.truck?.vehicleId ?? null);
    expect(dominance.winners.train).toBe(result.dominanceWinners.train?.vehicleId ?? null);
    expect(dominance.winners.boat).toBe(result.dominanceWinners.boat?.vehicleId ?? null);
    expect(dominance.winners.plane).toBe(result.dominanceWinners.plane?.vehicleId ?? null);
  });
});

function row_hasLiveWinner(row: { mode: TransportKind; vehicleIds: readonly string[] }): boolean {
  return row.vehicleIds.every((id) => LIVE_BY_KEY.has(`${row.mode}:${id}`));
}
