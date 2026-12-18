import { describe, expect, test } from 'bun:test';
import { addVehicle } from '../../../src/sim/fleet/state';
import type { VehicleInput } from '../../../src/sim/fleet/state';
import { createVehicleRegistry } from '../../../src/sim/unlocks/registry';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import { Simulation } from '../../../src/sim/simulation';
import type { RouteDraft, RouteOrderDraft } from '../../../src/sim/fleet/draftTypes';
import type { Stop } from '../../../src/sim/fleet/types';
import { createFleetHudHook } from '../../../src/ui/hud';

const SEED = 31337;

function stop(id: number, kind: Stop['kind'], x: number, y: number): Stop {
  return {
    id,
    kind,
    name: `Stop ${id}`,
    tile: { x, y },
    orientation: 0,
    tiles: [{ x, y }],
    bays: 1,
    industryId: null,
  };
}

describe('FLT-024 live fleet integration', () => {
  test('exposes draft helpers, commits a route and reports summaries without changing single-truck play', () => {
    const sim = Simulation.newGame(SEED);
    expect(sim.state.truck).toBeNull();
    expect(sim.state.vehicles).toEqual([]);

    // Add a stop through a station so the fleet exposes it for route drafts.
    let stationTile: { x: number; y: number } | null = null;
    for (let y = 1; y < sim.size && !stationTile; y++) {
      for (let x = 0; x < sim.size; x++) {
        const built = sim.buildStation(x, y, 0);
        if (built.ok) {
          stationTile = { x, y };
          break;
        }
      }
    }
    if (!stationTile) throw new Error('No station tile found');
    const station = sim.stationAt(stationTile.x, stationTile.y);
    if (!station) throw new Error('Station missing after build');
    const stopId = station.id;
    const stopTile = { x: stationTile.x, y: stationTile.y };
    const draft: RouteDraft = {
      name: 'Live route',
      transport: 'truck',
      orders: [],
      groupId: null,
    };
    const call: RouteOrderDraft = {
      stopId,
      tile: stopTile,
      load: 'load',
      waitTicks: 0,
      cargoId: null,
    };
    const edited = sim.addStopCall(draft, call);
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(sim.isValidRouteDraft(edited.draft)).toBe(true);
    expect(sim.validateRouteDraft(edited.draft).ok).toBe(true);

    const routeResult = sim.commitRouteDraft(edited.draft, () => sim.state.nextId++);
    expect(routeResult.ok).toBe(true);
    if (!routeResult.ok) return;
    expect(routeResult.route.name).toBe('Live route');
    expect(routeResult.route.transport).toBe('truck');
    expect(routeResult.route.orders).toHaveLength(1);
    expect(routeResult.route.orders[0].load).toBe('load');
    expect(sim.state.routes).toHaveLength(1);
    expect(sim.routeSummaries()).toHaveLength(1);
    expect(sim.routeSummary(routeResult.route.id)).toMatchObject({
      routeId: routeResult.route.id,
      vehicleCount: 0,
      incomeTotal: 0,
      runningCostTotal: 0,
      netTotal: 0,
    });

    // Draft helpers are reachable through the liveFleet facade as well.
    expect(sim.liveFleet.isValidRouteDraft(edited.draft)).toBe(true);
    expect(sim.liveFleet.routeSummaries()).toHaveLength(1);

    // Vehicle drafts validate against the registry.
    const registry = createVehicleRegistry(STAGE1_VEHICLE_TYPES);
    const vehicleDraft = {
      name: 'Live truck',
      transport: 'truck',
      typeId: 'small_truck',
      depotId: null,
      routeId: null,
      groupId: null,
    };
    expect(sim.isValidVehicleDraft(vehicleDraft, registry)).toBe(true);
    expect(sim.validateVehicleDraft(vehicleDraft, registry).ok).toBe(true);
    const badDraft = { ...vehicleDraft, typeId: 'missing_truck' };
    expect(sim.isValidVehicleDraft(badDraft, registry)).toBe(false);
    expect(sim.validateVehicleDraft(badDraft, registry).ok).toBe(false);

    // Editing helpers reject invalid stop calls.
    const invalidCall = { ...call, load: 'bogus' };
    expect(sim.isValidStopCall(invalidCall)).toBe(false);
    const invalidEdit = sim.updateOrderLoad(edited.draft, 0, { load: 'bogus' });
    expect(invalidEdit.ok).toBe(false);

    // Summaries aggregate mixed fleet vehicles.
    const input: VehicleInput = {
      name: 'Fleet truck',
      transport: 'truck',
      typeId: 'small_truck',
      routeId: routeResult.route.id,
      tile: { x: 0, y: 0 },
      status: 'idle',
      incomeTotal: 120,
      runningCostTotal: 30,
      alert: 'Needs fuel.',
    };
    addVehicle(sim.fleet, input, () => sim.state.nextId++);
    const summary = sim.fleetSummary();
    expect(summary.totalVehicles).toBe(1);
    expect(summary.incomeTotal).toBe(120);
    expect(summary.runningCostTotal).toBe(30);
    expect(summary.netTotal).toBe(90);
    expect(summary.alerted).toHaveLength(1);
    expect(sim.fleetAlerts()).toHaveLength(1);
    const routeSummary = sim.routeSummary(routeResult.route.id);
    expect(routeSummary).not.toBeNull();
    expect(routeSummary!.vehicleCount).toBe(1);
    expect(routeSummary!.incomeTotal).toBe(120);
    expect(routeSummary!.runningCostTotal).toBe(30);
    expect(routeSummary!.netTotal).toBe(90);
  });

  test('HUD hook stays readable for 100+ vehicles and caps alert lines', () => {
    const sim = Simulation.newGame(SEED);
    for (let i = 0; i < 120; i++) {
      addVehicle(
        sim.fleet,
        {
          name: `Truck ${i}`,
          transport: 'truck',
          typeId: 'small_truck',
          routeId: null,
          tile: { x: 0, y: 0 },
          status: 'idle',
          incomeTotal: 10,
          runningCostTotal: 4,
          alert: i < 10 ? `Alert ${i}` : null,
        },
        () => sim.state.nextId++,
      );
    }

    const hook = createFleetHudHook({ maxAlerts: 3 });
    const view = hook.update(sim);
    expect(view.vehicleCount).toBe(120);
    expect(view.alertCount).toBe(10);
    expect(view.truncatedAlerts).toBe(7);
    expect(view.lines.length).toBeLessThanOrEqual(6);
    expect(view.text).toContain('Fleet: 120 vehicles');
    expect(view.text).toContain('Routes: 0');
    expect(view.text).toContain('Alert: Truck 0 - Alert 0');
    expect(view.text).toContain('+ 7 more alerts');
    expect(view.routeTotals).toEqual({ incomeTotal: 0, runningCostTotal: 0, netTotal: 0 });

    // Direct facade helper gives the same bounded output.
    const direct = sim.fleetHudView({ maxAlerts: 3 });
    expect(direct.lines).toEqual(view.lines);
    expect(direct.truncatedAlerts).toBe(7);

    // No alerts keeps the hook to a compact summary.
    for (const vehicle of sim.fleet.vehicles) vehicle.alert = null;
    const quiet = createFleetHudHook().update(sim);
    expect(quiet.alertCount).toBe(0);
    expect(quiet.lines).toContain('Alerts: none');
    expect(quiet.lines.length).toBeLessThanOrEqual(4);
  });
});
