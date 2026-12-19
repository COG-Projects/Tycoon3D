import { getOrientation } from '../../data/orientation';
import {
  cloneVehicle,
  sellVehicle,
} from '../../sim/fleet/actions';
import { recoverVehicle, type AlertRecoveryAction } from '../../sim/fleet/alerts';
import { applyBulkFleetAction } from '../../sim/fleet/bulk';
import {
  addRouteToGroup,
  addVehicleToGroup,
  createGroup,
  removeGroup,
  removeRouteFromGroup,
  removeVehicleFromGroup,
  renameGroup,
  setGroupColor,
  shareGroupOrdersFromRoute,
  stopGroupSharing,
  type GroupActionResult,
} from '../../sim/fleet/groups';
import { createMachineStore, DEFAULT_MOVEMENT_HANDLERS } from '../../sim/fleet/stateMachine';
import type { Depot, DepotKind, TransportKind, VehicleState } from '../../sim/fleet/types';
import type { StateMachineWorld, StopInfo } from '../../sim/fleet/stateMachine';
import type { RouteManagerSource } from '../../sim/routes/manager';
import type { Simulation } from '../../sim/simulation';
import type { VehicleRegistry } from '../../sim/unlocks/registry';
import {
  AlertCenterPanel,
  type AlertCenterInput,
  type AlertItem,
  type AlertTarget,
} from './alerts';
import { collectFleetDepots } from './buyVehicle';
import { DEALERSHIP_DEPOT_LABELS, DEALERSHIP_VEHICLE_REGISTRY } from './dealership';
import {
  FleetPanel,
  type FleetPanelMode,
  type FleetPanelOutcome,
} from './fleetPanel';
import {
  RoutePanel,
  type RouteGroupEdit,
  type RoutePanelActions,
  type RoutePanelOutcome,
} from './routePanel';

// UI-021 live wiring for the fleet manager, route manager/finance and alert center.
// The panels read live simulation state and call the real fleet/group/recovery actions.
// Errors come back to the panel message and to a short toast.

const DEPOT_KIND_FOR_TRANSPORT: Readonly<Record<TransportKind, DepotKind>> = Object.freeze({
  truck: 'road_depot',
  train: 'rail_depot',
  plane: 'hangar',
  boat: 'boatyard',
});

const DEPOT_LABEL: Readonly<Record<TransportKind, string>> = Object.freeze({
  truck: 'road depot',
  train: 'rail depot',
  plane: 'hangar',
  boat: 'boatyard',
});

const ROUTE_ORDER: Readonly<Record<TransportKind, number>> = Object.freeze({
  truck: 0,
  train: 1,
  plane: 2,
  boat: 3,
});

export interface FleetWiringHost {
  readonly sim: Simulation;
  readonly registry?: VehicleRegistry;
  readonly notify: (text: string, kind?: 'info' | 'error') => void;
  // Move the camera to the vehicle.
  readonly focusVehicle?: (vehicle: VehicleState) => void;
  // Follow the vehicle with the camera; returns an outcome or void.
  readonly followVehicle?: (vehicleId: number) => FleetPanelOutcome;
  // Open the orders/route view for a route.
  readonly openOrders?: (vehicleId: number, routeId: number) => void;
  // Open the routes/finance panel (cash and route alerts).
  readonly openRoutes?: () => void;
  // Open the buy panel (unlock alerts).
  readonly openBuy?: () => void;
}

export interface FleetActionOutcome {
  ok: boolean;
  error?: string;
}

function extraFleetDepots(state: Simulation['state']): Depot[] {
  return collectFleetDepots(state).filter((depot) => depot.kind !== 'road_depot');
}

function firstError(errors: readonly string[], fallback: string): string {
  return errors.find((error) => typeof error === 'string' && error.trim() !== '') ?? fallback;
}

function groupOutcome(result: GroupActionResult, fallback: string): RoutePanelOutcome {
  if (result.ok) return { ok: true };
  return { ok: false, error: firstError(result.errors, fallback) };
}

function bulletOutcome(outcome: FleetPanelOutcome, fallback: string): FleetActionOutcome {
  if (outcome === undefined) return { ok: true };
  if (outcome.ok === false) return { ok: false, error: outcome.error ?? fallback };
  return { ok: true };
}

// Stops the live fleet can serve, with the entry tile each movement handler plans to.
// Mirrors collectLiveStops in src/sim/fleet/liveTick.ts so recovery plans real paths for
// trucks, trains, boats and planes.
function recoveryStops(state: Simulation['state']): StopInfo[] {
  const stops: StopInfo[] = [];
  for (const st of state.stations) {
    const o = getOrientation(st.orientation);
    stops.push({
      id: st.id,
      kind: 'truck_stop',
      tile: { x: st.tile.x, y: st.tile.y },
      entryTile: { x: st.tile.x + o.dx, y: st.tile.y + o.dy },
      active: true,
    });
  }
  for (const record of state.railStations?.stations ?? []) {
    stops.push({
      id: record.id,
      kind: 'rail_station',
      tile: { x: record.tile.x, y: record.tile.y },
      entryTile: { x: record.entry.x, y: record.entry.y },
      active: true,
    });
  }
  for (const dock of state.docks?.docks ?? []) {
    stops.push({
      id: dock.id,
      kind: 'dock',
      tile: { x: dock.tile.x, y: dock.tile.y },
      entryTile: { x: dock.entry.x, y: dock.entry.y },
      active: true,
    });
  }
  for (const airport of state.airports?.airports ?? []) {
    stops.push({
      id: airport.id,
      kind: 'airport',
      tile: { x: airport.tile.x, y: airport.tile.y },
      entryTile: { x: airport.tile.x, y: airport.tile.y },
      active: true,
    });
  }
  return stops;
}

export class FleetWiringController {
  readonly fleetPanel: FleetPanel;
  readonly routePanel: RoutePanel;
  readonly alertPanel: AlertCenterPanel;

  private readonly sim: Simulation;
  private readonly registry: VehicleRegistry;
  private readonly notify: (text: string, kind?: 'info' | 'error') => void;
  private readonly host: FleetWiringHost;
  private fleetMode: FleetPanelMode = 'all';
  private selectedVehicleId: number | null = null;
  private selectedRouteId: number | null = null;
  private selectedGroupId: number | null = null;
  private readonly dismissedAlerts = new Set<string>();

  constructor(host: FleetWiringHost) {
    this.host = host;
    this.sim = host.sim;
    this.registry = host.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
    this.notify = host.notify;
    this.fleetPanel = new FleetPanel({
      onFocusVehicle: (vehicleId) => this.focusVehicle(vehicleId),
      onFollowVehicle: (vehicleId) => this.followVehicle(vehicleId),
      onOpenOrders: (vehicleId, routeId) => this.openOrders(vehicleId, routeId),
      onAssignRoute: (vehicleId, routeId) => this.assignRoute(vehicleId, routeId),
      onCloneVehicle: (vehicleId) => this.cloneVehicle(vehicleId),
      onSellVehicle: (vehicleId) => this.sellVehicle(vehicleId),
      onModeChange: (mode) => {
        this.fleetMode = mode;
      },
    });
    this.routePanel = new RoutePanel(this.routeActions());
    this.alertPanel = new AlertCenterPanel({
      onSelectAlert: (item, target) => this.handleAlertSelect(item, target),
      onDismiss: (alertId) => {
        if (typeof alertId !== 'string' || alertId.trim() === '') return;
        this.dismissedAlerts.add(alertId);
        this.refreshAlerts();
      },
    });
  }

  // --- Panel mounts / live updates ---

  mountFleet(root: HTMLElement): void {
    this.fleetPanel.mount(root);
    this.refreshFleet();
  }

  mountRoutes(root: HTMLElement): void {
    this.routePanel.mount(root);
    this.refreshRoutes();
  }

  mountAlerts(root: HTMLElement): void {
    this.alertPanel.mount(root);
    this.refreshAlerts();
  }

  refreshFleet(): void {
    this.fleetPanel.update({
      fleet: this.sim.fleet,
      registry: this.registry,
      mode: this.fleetMode,
      selectedId: this.selectedVehicleId,
    });
  }

  refreshRoutes(): void {
    this.routePanel.update({
      source: this.routeSource(),
      selectedRouteId: this.selectedRouteId,
      selectedGroupId: this.selectedGroupId,
    });
  }

  refreshAlerts(): void {
    this.alertPanel.update(this.alertInput());
  }

  // Called when a new game starts or a save loads: drop old selections and dismissals.
  reset(): void {
    this.fleetMode = 'all';
    this.selectedVehicleId = null;
    this.selectedRouteId = null;
    this.selectedGroupId = null;
    this.dismissedAlerts.clear();
  }

  selectRoute(routeId: number): void {
    if (!Number.isInteger(routeId) || routeId <= 0) return;
    this.selectedRouteId = routeId;
    if (this.routePanel.getView() !== null) this.refreshRoutes();
  }

  fleetInputDebug(): { vehicles: number; rows: number } {
    const view = this.fleetPanel.getView();
    return { vehicles: this.sim.state.vehicles.length, rows: view?.rows.length ?? 0 };
  }

  // --- Live data builders ---

  routeSource(): RouteManagerSource {
    const state = this.sim.state;
    const fleet = this.sim.fleet;
    return {
      day: state.day,
      tickInDay: state.tickInDay,
      vehicles: fleet.vehicles,
      routes: fleet.routes,
      groups: fleet.groups,
      ledger: state.ledger,
      stops: fleet.stops as never,
      cargoLots: fleet.cargoLots as never,
      registry: this.registry,
    };
  }

  alertInput(): AlertCenterInput {
    const state = this.sim.state;
    const fleet = this.sim.fleet;
    return {
      fleet: {
        vehicles: fleet.vehicles,
        routes: fleet.routes,
        groups: fleet.groups,
        stops: fleet.stops as never,
        registry: this.registry,
      },
      cash: { money: state.money, dailyNet: 0 },
      day: state.day,
      dismissed: [...this.dismissedAlerts],
    };
  }

  private findVehicle(vehicleId: number): VehicleState | null {
    return this.sim.fleet.vehicles.find((vehicle) => vehicle.id === vehicleId) ?? null;
  }

  private findVehicleForAction(vehicleId: number): { vehicle: VehicleState } | { error: string } {
    const vehicle = this.findVehicle(vehicleId);
    if (!vehicle) return { error: `Unknown vehicle: ${vehicleId}.` };
    return { vehicle };
  }

  private depotForVehicle(vehicle: VehicleState): Depot | null {
    const kind = DEPOT_KIND_FOR_TRANSPORT[vehicle.transport];
    const depots = collectFleetDepots(this.sim.state).filter((depot) => depot.kind === kind);
    depots.sort((a, b) => a.id - b.id);
    return depots[0] ?? null;
  }

  private fail(message: string): { ok: false; error: string } {
    this.notify(message, 'error');
    return { ok: false, error: message };
  }

  // --- Fleet panel actions ---

  focusVehicle(vehicleId: number): FleetPanelOutcome {
    const found = this.findVehicleForAction(vehicleId);
    if ('error' in found) return this.fail(found.error);
    this.selectedVehicleId = vehicleId;
    if (this.host.focusVehicle) {
      try {
        this.host.focusVehicle(found.vehicle);
      } catch (error) {
        return this.fail(error instanceof Error ? error.message : String(error));
      }
    } else {
      return this.fail('Camera focus is not connected.');
    }
    this.notify(`Focused ${found.vehicle.name}.`, 'info');
    return { ok: true };
  }

  followVehicle(vehicleId: number): FleetPanelOutcome {
    const found = this.findVehicleForAction(vehicleId);
    if ('error' in found) return this.fail(found.error);
    this.selectedVehicleId = vehicleId;
    if (!this.host.followVehicle) return this.fail('Camera follow is not connected.');
    let outcome: FleetActionOutcome;
    try {
      outcome = bulletOutcome(this.host.followVehicle(vehicleId), 'Follow failed.');
    } catch (error) {
      return this.fail(error instanceof Error ? error.message : String(error));
    }
    if (!outcome.ok) return this.fail(outcome.error ?? 'Follow failed.');
    return { ok: true };
  }

  openOrders(vehicleId: number, routeId: number): FleetPanelOutcome {
    const found = this.findVehicleForAction(vehicleId);
    if ('error' in found) return this.fail(found.error);
    const route = this.sim.fleet.routes.find((entry) => entry.id === routeId);
    if (!route) return this.fail(`Unknown route: ${routeId}.`);
    this.selectedRouteId = routeId;
    this.selectedVehicleId = vehicleId;
    if (!this.host.openOrders) return this.fail('Orders panel is not connected.');
    try {
      this.host.openOrders(vehicleId, routeId);
    } catch (error) {
      return this.fail(error instanceof Error ? error.message : String(error));
    }
    return { ok: true };
  }

  assignRoute(vehicleId: number, routeId: number | null): FleetPanelOutcome {
    const found = this.findVehicleForAction(vehicleId);
    if ('error' in found) return this.fail(found.error);
    if (routeId !== null) {
      const route = this.sim.fleet.routes.find((entry) => entry.id === routeId);
      if (!route) return this.fail(`Unknown route: ${routeId}.`);
    }
    const outcome = applyBulkFleetAction(
      this.sim.state,
      { vehicleIds: [vehicleId], action: 'assignRoute', routeId },
      { registry: this.registry, fleetDepots: extraFleetDepots(this.sim.state) },
    );
    if (!outcome.ok) return this.fail(outcome.error ?? 'Assign route failed.');
    const item = outcome.items[0];
    if (!item || item.outcome === 'failed') {
      return this.fail(item?.reason ?? 'Assign route failed.');
    }
    if (item.outcome === 'skipped') {
      this.notify(item.reason ?? 'Route unchanged.', 'info');
    } else {
      const label = routeId === null ? 'no route' : `Route ${routeId}`;
      this.notify(`Assigned ${found.vehicle.name} to ${label}.`, 'info');
    }
    this.refreshFleet();
    this.refreshRoutes();
    return { ok: true };
  }

  cloneVehicle(vehicleId: number): FleetPanelOutcome {
    const found = this.findVehicleForAction(vehicleId);
    if ('error' in found) return this.fail(found.error);
    if (found.vehicle.status === 'sold') return this.fail('The vehicle is sold.');
    const depot = this.depotForVehicle(found.vehicle);
    if (!depot) {
      return this.fail(`Cloning ${found.vehicle.name} needs a ${DEPOT_LABEL[found.vehicle.transport]}.`);
    }
    const result = cloneVehicle(
      this.sim.state,
      { vehicleId, depotId: depot.id },
      { registry: this.registry, fleetDepots: extraFleetDepots(this.sim.state) },
    );
    if (!result.ok) return this.fail(result.error ?? 'Clone failed.');
    this.notify(
      `Cloned ${found.vehicle.name} as ${result.vehicle?.name ?? 'a new vehicle'}.`,
      'info',
    );
    this.refreshFleet();
    this.refreshAlerts();
    return { ok: true };
  }

  sellVehicle(vehicleId: number): FleetPanelOutcome {
    const found = this.findVehicleForAction(vehicleId);
    if ('error' in found) return this.fail(found.error);
    if (found.vehicle.status === 'sold') return this.fail('The vehicle is sold.');
    const depot = this.depotForVehicle(found.vehicle);
    if (!depot) {
      return this.fail(`Selling ${found.vehicle.name} needs a ${DEPOT_LABEL[found.vehicle.transport]}.`);
    }
    const result = sellVehicle(
      this.sim.state,
      { vehicleId, depotId: depot.id },
      { registry: this.registry, fleetDepots: extraFleetDepots(this.sim.state) },
    );
    if (!result.ok) return this.fail(result.error ?? 'Sell failed.');
    this.notify(
      `Sold ${found.vehicle.name} for $${Math.round(result.resale ?? 0).toLocaleString('en-US')}.`,
      'info',
    );
    this.refreshFleet();
    this.refreshAlerts();
    return { ok: true };
  }

  // --- Recovery action (real fleet/alerts recoverVehicle) ---

  recoverVehicle(vehicleId: number, action: AlertRecoveryAction): FleetActionOutcome {
    const found = this.findVehicleForAction(vehicleId);
    if ('error' in found) return this.fail(found.error);
    const world: StateMachineWorld = {
      mapSize: this.sim.state.mapSize,
      roads: this.sim.state.roads,
      stops: recoveryStops(this.sim.state),
      version: this.sim.graphVersion,
      data: { state: this.sim.state },
    };
    try {
      const result = recoverVehicle(
        this.sim.fleet,
        createMachineStore(),
        world,
        { handlers: DEFAULT_MOVEMENT_HANDLERS },
        vehicleId,
        action,
      );
      if (!result.ok) return this.fail(result.message || 'Recovery failed.');
      this.notify(result.message, 'info');
      this.refreshFleet();
      this.refreshAlerts();
      return { ok: true };
    } catch (error) {
      return this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  // --- Route panel group actions (real FLT-005 group actions) ---

  private routeActions(): RoutePanelActions {
    return {
      onSelectRoute: (routeId) => {
        this.selectedRouteId = routeId;
      },
      onSelectGroup: (groupId) => {
        this.selectedGroupId = groupId;
      },
      onCreateGroup: (input) => {
        const result = createGroup(this.sim.fleet, { name: input?.name ?? '' }, () => this.sim.state.nextId++);
        if (!result.ok) return { ok: false, error: firstError(result.errors, 'Create group failed.') };
        this.selectedGroupId = result.group.id;
        this.refreshRoutes();
        this.notify(`Created group ${result.group.name}.`, 'info');
        return { ok: true, groupId: result.group.id };
      },
      onEditGroup: (groupId, edit: RouteGroupEdit) => {
        if (edit.name !== undefined) {
          const renamed = renameGroup(this.sim.fleet, groupId, edit.name);
          const out = groupOutcome(renamed, 'Rename group failed.');
          if (out && !out.ok) return out;
        }
        if (edit.color !== undefined) {
          const colored = setGroupColor(this.sim.fleet, groupId, edit.color);
          const out = groupOutcome(colored, 'Group color failed.');
          if (out && !out.ok) return out;
        }
        this.refreshRoutes();
        return { ok: true };
      },
      onRemoveGroup: (groupId) => {
        const result = removeGroup(this.sim.fleet, groupId);
        const out = groupOutcome(result, 'Remove group failed.');
        if (out && !out.ok) return out;
        if (this.selectedGroupId === groupId) this.selectedGroupId = null;
        this.refreshRoutes();
        this.notify(`Removed group ${groupId}.`, 'info');
        return { ok: true };
      },
      onAddRouteToGroup: (groupId, routeId) => {
        const out = groupOutcome(addRouteToGroup(this.sim.fleet, groupId, routeId), 'Add route failed.');
        if (out && !out.ok) return out;
        this.refreshRoutes();
        return { ok: true };
      },
      onRemoveRouteFromGroup: (groupId, routeId) => {
        const out = groupOutcome(removeRouteFromGroup(this.sim.fleet, groupId, routeId), 'Remove route failed.');
        if (out && !out.ok) return out;
        this.refreshRoutes();
        return { ok: true };
      },
      onAddVehicleToGroup: (groupId, vehicleId) => {
        const out = groupOutcome(addVehicleToGroup(this.sim.fleet, groupId, vehicleId), 'Add vehicle failed.');
        if (out && !out.ok) return out;
        this.refreshRoutes();
        this.refreshFleet();
        return { ok: true };
      },
      onRemoveVehicleFromGroup: (groupId, vehicleId) => {
        const out = groupOutcome(removeVehicleFromGroup(this.sim.fleet, groupId, vehicleId), 'Remove vehicle failed.');
        if (out && !out.ok) return out;
        this.refreshRoutes();
        this.refreshFleet();
        return { ok: true };
      },
      onShareOrders: (groupId, routeId) => {
        const out = groupOutcome(
          shareGroupOrdersFromRoute(this.sim.fleet, groupId, routeId, () => this.sim.state.nextId++),
          'Share orders failed.',
        );
        if (out && !out.ok) return out;
        this.refreshRoutes();
        this.notify('Group now shares orders.', 'info');
        return { ok: true };
      },
      onStopSharing: (groupId) => {
        const out = groupOutcome(
          stopGroupSharing(this.sim.fleet, groupId, () => this.sim.state.nextId++),
          'Stop sharing failed.',
        );
        if (out && !out.ok) return out;
        this.refreshRoutes();
        this.notify('Group stopped sharing orders.', 'info');
        return { ok: true };
      },
    };
  }

  // --- Alert panel actions ---

  private handleAlertSelect(item: AlertItem, target: AlertTarget): void {
    if (target.type === 'vehicle') {
      const vehicle = this.findVehicle(target.vehicleId);
      if (!vehicle) throw new Error('That vehicle is not in the fleet any more.');
      const focus = this.focusVehicle(target.vehicleId);
      if (focus && focus.ok === false) throw new Error(focus.error ?? 'Focus failed.');
      if (item.kind === 'broken_path') {
        const recovered = this.recoverVehicle(target.vehicleId, 'replan');
        if (!recovered.ok) throw new Error(recovered.error ?? 'Recovery failed.');
      } else if (item.kind === 'idle') {
        const recovered = this.recoverVehicle(target.vehicleId, 'release');
        if (!recovered.ok) throw new Error(recovered.error ?? 'Recovery failed.');
      } else if (item.kind === 'no_route') {
        this.notify(`${vehicle.name} needs a route. Assign one in the Fleet panel.`, 'info');
      }
      return;
    }
    if (target.type === 'route') {
      this.selectedRouteId = target.routeId;
      this.host.openRoutes?.();
      this.refreshRoutes();
      this.notify(`Opened route ${item.routeName || target.routeId}.`, 'info');
      return;
    }
    if (target.type === 'stop') {
      this.selectedRouteId = item.routeId;
      this.host.openRoutes?.();
      this.refreshRoutes();
      this.notify(`Showing stop ${item.stopName || target.stopId}.`, 'info');
      return;
    }
    if (target.type === 'cash') {
      this.host.openRoutes?.();
      this.refreshRoutes();
      this.notify('Opened route and finance for the cash warning.', 'info');
      return;
    }
    if (target.type === 'unlock') {
      this.host.openBuy?.();
      this.notify(`Unlocked ${item.title}. Open Buy to use it.`, 'info');
    }
  }
}

// Small helper used by tests to order depots by transport without depending on UI state.
export function transportOrderIndex(transport: TransportKind): number {
  return ROUTE_ORDER[transport] ?? 99;
}

export function depotLabelForTransport(transport: TransportKind): string {
  const kind = DEPOT_KIND_FOR_TRANSPORT[transport];
  return DEALERSHIP_DEPOT_LABELS[kind] ?? DEPOT_LABEL[transport];
}
